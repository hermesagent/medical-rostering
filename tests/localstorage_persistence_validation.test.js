/**
 * medRoster — localStorage Persistence QA Validation
 * ====================================================
 * Task:   localstorage_persistence_validation
 * Role:   QA
 * Dep IDs: 01KMJ3X21Q7P44R3AQG0B39HW1,
 *          01KMJ3X21Q7P44R3AQG0B39HW2,
 *          01KMJ3X21Q7P44R3AQG0B39HW3
 *
 * Covered scenarios
 * -----------------
 *   [S1] close_reopen_cycle
 *        Simulates a full browser close / reopen by saving state to a fresh
 *        localStorage instance, then loading it into a second fresh instance.
 *        Verifies that every top-level field survives the cycle intact.
 *
 *   [S2] corrupt_data_graceful_handling
 *        Injects invalid / malformed content into the localStorage keys used
 *        by the application and confirms that loadState() never throws, always
 *        returns a structurally valid default state, and supplies a human-
 *        readable error message.
 *
 *   [S3] missing_data_graceful_handling
 *        Starts with an empty localStorage (first-visit condition) and confirms
 *        that loadState() returns source='default', error=null, and a fully
 *        usable AppState with all required keys.
 *
 * Run:
 *   node tests/localstorage_persistence_validation.test.js
 *
 * Exit code 0 = all QA tests passed.
 * Exit code 1 = one or more QA tests failed.
 */

'use strict';

// ─── Environment Bootstrap ────────────────────────────────────────────────────

var isNode = typeof module !== 'undefined' && typeof module.exports !== 'undefined';

/** Minimal in-memory localStorage mock (self-contained, no external deps). */
function createLocalStorageMock() {
  var _store = {};
  return {
    get length() { return Object.keys(_store).length; },
    key:        function(i)    { return Object.keys(_store)[i] || null; },
    getItem:    function(k)    { return Object.prototype.hasOwnProperty.call(_store, k) ? _store[k] : null; },
    setItem:    function(k, v) { _store[k] = String(v); },
    removeItem: function(k)    { delete _store[k]; },
    clear:      function()     { _store = {}; },
    /** Helpers for QA scenarios */
    _raw:       function()     { return _store; },
    _inject:    function(k, v) { _store[k] = v; },     // inject arbitrary raw string
    _simulateCorrupt: function(k) { _store[k] = '{INVALID_JSON:::'; },
    _simulateNull:    function(k) { delete _store[k]; },
    _simulateFull:    function() {
      var orig = this.setItem.bind(this);
      this.setItem = function() {
        var e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e;
      };
      this._origSetItem = orig;
    },
    _restoreFull: function() {
      if (this._origSetItem) { this.setItem = this._origSetItem; delete this._origSetItem; }
    },
  };
}

if (isNode) {
  global.localStorage = createLocalStorageMock();
  global.window       = { addEventListener: function() {} };
  global.crypto       = {
    randomUUID: function() {
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
        var r = Math.random() * 16 | 0;
        return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
      });
    },
  };

  var fs   = require('fs');
  var path = require('path');
  var src  = fs.readFileSync(path.join(__dirname, '../src/persistence.js'), 'utf8');
  var srcNoStrict = src.replace(/^['"]use strict['"];\s*/m, '');
  // eslint-disable-next-line no-eval
  eval(srcNoStrict + '\nglobal.Persistence = Persistence;\n');
}

if (typeof Persistence === 'undefined') {
  throw new Error('Persistence global not found — ensure persistence.js is loaded before this file.');
}

// ─── Minimal Test Framework ───────────────────────────────────────────────────

var _passed = 0;
var _failed = 0;
var _skipped = 0;
var _currentSuite = '';
var _results = [];

function describe(name, fn) {
  _currentSuite = name;
  console.log('\n  ▸ ' + name);
  fn();
}

function it(desc, fn) {
  var testName = _currentSuite + ' › ' + desc;
  try {
    fn();
    console.log('    ✔ ' + desc);
    _passed++;
    _results.push({ test: testName, status: 'pass' });
  } catch (err) {
    var msg = err && err.message ? err.message : String(err);
    console.error('    ✘ ' + desc);
    console.error('        ' + msg);
    _failed++;
    _results.push({ test: testName, status: 'fail', error: msg });
  }
}

function assert(condition, message) {
  if (!condition) { throw new Error('Assertion failed: ' + (message || '')); }
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      (message || 'assertEqual') +
      '\n        Expected: ' + JSON.stringify(expected) +
      '\n        Actual:   ' + JSON.stringify(actual)
    );
  }
}

function assertNotNull(val, message) {
  if (val === null || val === undefined) {
    throw new Error('assertNotNull failed: ' + (message || 'value is null/undefined'));
  }
}

function assertNull(val, message) {
  if (val !== null) {
    throw new Error('assertNull failed: ' + (message || 'Expected null, got ' + JSON.stringify(val)));
  }
}

function assertContains(haystack, needle, message) {
  if (typeof haystack === 'string' && haystack.indexOf(needle) === -1) {
    throw new Error((message || 'assertContains') + ': "' + needle + '" not found in "' + haystack + '"');
  }
}

function assertIsObject(val, message) {
  assert(val !== null && typeof val === 'object' && !Array.isArray(val),
    (message || 'Expected plain object, got ') + typeof val);
}

function assertIsArray(val, message) {
  assert(Array.isArray(val), message || 'Expected array');
}

/** Resets the active localStorage mock to an empty state. */
function resetStorage() {
  localStorage.clear();
  if (isNode) { global.localStorage = localStorage; }
}

/**
 * Simulate a "second browser session" by:
 *  1. Capturing the raw string values written by saveState()
 *  2. Swapping to a brand-new mock pre-seeded with those strings
 *  3. Returning the loaded result
 *
 * This is the closest approximation to a close/reopen cycle available
 * in a synchronous, zero-dependency test harness.
 */
function simulateReopenCycle(savedRaw) {
  var freshMock = createLocalStorageMock();
  // Pre-seed with exactly what the previous session persisted
  Object.keys(savedRaw).forEach(function(k) {
    freshMock._inject(k, savedRaw[k]);
  });
  // Swap the global so loadState() reads from the new store
  if (isNode) { global.localStorage = freshMock; }
  var result = Persistence.loadState();
  // Restore the original mock reference for the next test
  if (isNode) { global.localStorage = localStorage; }
  return result;
}

/** Captures all raw localStorage strings set by the persistence module. */
function captureRaw() {
  var raw = {};
  var stateStr = localStorage.getItem(Persistence.STORAGE_KEY_STATE);
  var metaStr  = localStorage.getItem(Persistence.STORAGE_KEY_META);
  if (stateStr !== null) { raw[Persistence.STORAGE_KEY_STATE] = stateStr; }
  if (metaStr  !== null) { raw[Persistence.STORAGE_KEY_META]  = metaStr;  }
  return raw;
}

// ─────────────────────────────────────────────────────────────────────────────
// SCENARIO S1 — close_reopen_cycle
// ─────────────────────────────────────────────────────────────────────────────

console.log('\nmedRoster — localStorage Persistence QA Validation');
console.log('====================================================');
console.log('Scenario: close_reopen_cycle | corrupt_data_graceful_handling | missing_data_graceful_handling');

describe('[S1] close_reopen_cycle › region setting is restored', function() {
  it('all four supported regions survive a close/reopen cycle', function() {
    var regions = ['England/Wales', 'Scotland', 'Northern Ireland', 'Ireland'];
    regions.forEach(function(region) {
      resetStorage();
      var state = Persistence.createDefaultState();
      state.region = region;
      Persistence.saveState(state);
      var raw    = captureRaw();
      var loaded = simulateReopenCycle(raw);
      assertEqual(loaded.source, 'storage', 'source should be "storage" for region: ' + region);
      assertEqual(loaded.state.region, region, 'region should be restored for: ' + region);
    });
  });

  it('region is not reset to default on reopen when a custom value was saved', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.region = 'Scotland';
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assert(loaded.state.region !== 'England/Wales', 'region should not revert to England/Wales');
    assertEqual(loaded.state.region, 'Scotland');
  });
});

describe('[S1] close_reopen_cycle › shift configuration is restored', function() {
  it('shiftType "24h-rolling" survives a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.shiftConfig.shiftType = '24h-rolling';
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.shiftConfig.shiftType, '24h-rolling');
  });

  it('shiftType "sub-divided" survives a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.shiftConfig.shiftType = 'sub-divided';
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.shiftConfig.shiftType, 'sub-divided');
  });

  it('shiftType "12h-split" survives a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.shiftConfig.shiftType = '12h-split';
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.shiftConfig.shiftType, '12h-split');
  });

  it('referencePeriodStart and referencePeriodEnd survive a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.shiftConfig.referencePeriodStart = '2026-01-05';
    state.shiftConfig.referencePeriodEnd   = '2026-05-03';
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.shiftConfig.referencePeriodStart, '2026-01-05');
    assertEqual(loaded.state.shiftConfig.referencePeriodEnd,   '2026-05-03');
  });

  it('referencePeriodWeeks survives a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.shiftConfig.referencePeriodWeeks = 26;
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.shiftConfig.referencePeriodWeeks, 26);
  });

  it('restDayLogicEnabled=true survives a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.shiftConfig.restDayLogicEnabled = true;
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.shiftConfig.restDayLogicEnabled, true);
  });

  it('restCriteria (postNightRecoveryHours, maxConsecutiveShifts) survive a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.shiftConfig.restCriteria.postNightRecoveryHours = 13;
    state.shiftConfig.restCriteria.maxConsecutiveShifts   = 4;
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.shiftConfig.restCriteria.postNightRecoveryHours, 13);
    assertEqual(loaded.state.shiftConfig.restCriteria.maxConsecutiveShifts,   4);
  });

  it('handoverMinutes survives a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.shiftConfig.handoverMinutes = 30;
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.shiftConfig.handoverMinutes, 30);
  });

  it('twelveHourShifts custom start/end times survive a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.shiftConfig.twelveHourShifts.dayStart   = '08:00';
    state.shiftConfig.twelveHourShifts.dayEnd     = '20:00';
    state.shiftConfig.twelveHourShifts.nightStart = '20:00';
    state.shiftConfig.twelveHourShifts.nightEnd   = '08:00';
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.shiftConfig.twelveHourShifts.dayStart, '08:00');
    assertEqual(loaded.state.shiftConfig.twelveHourShifts.nightEnd, '08:00');
  });

  it('subDividedPortions custom labels and times survive a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.shiftConfig.subDividedPortions = [
      { label: 'Early', startTime: '07:00', endTime: '12:00' },
      { label: 'Late',  startTime: '12:00', endTime: '19:00' },
    ];
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.shiftConfig.subDividedPortions.length, 2);
    assertEqual(loaded.state.shiftConfig.subDividedPortions[0].label, 'Early');
    assertEqual(loaded.state.shiftConfig.subDividedPortions[1].startTime, '12:00');
  });
});

describe('[S1] close_reopen_cycle › per-member constraints are restored', function() {
  it('basic staff member fields (name, role, contracted hours) survive a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.staff.push(Persistence.createStaffMember({
      name:                  'Dr Evelyn Carter',
      role:                  'Registrar',
      contractedHoursPerWeek: 37.5,
    }));
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.staff.length, 1);
    var m = loaded.state.staff[0];
    assertEqual(m.name,                   'Dr Evelyn Carter');
    assertEqual(m.role,                   'Registrar');
    assertEqual(m.contractedHoursPerWeek,  37.5);
  });

  it('optOut48h flag survives a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.staff.push(Persistence.createStaffMember({ name: 'Dr A', optOut48h: true }));
    state.staff.push(Persistence.createStaffMember({ name: 'Dr B', optOut48h: false }));
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    var a = loaded.state.staff.find(function(m) { return m.name === 'Dr A'; });
    var b = loaded.state.staff.find(function(m) { return m.name === 'Dr B'; });
    assertEqual(a.optOut48h, true,  'Dr A optOut48h should be true after reopen');
    assertEqual(b.optOut48h, false, 'Dr B optOut48h should be false after reopen');
  });

  it('shiftRestrictions array survives a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.staff.push(Persistence.createStaffMember({
      name:             'Dr Restricted',
      shiftRestrictions: ['12h-day'],
    }));
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    var m = loaded.state.staff[0];
    assertIsArray(m.shiftRestrictions, 'shiftRestrictions should be an array');
    assertEqual(m.shiftRestrictions.length, 1);
    assertEqual(m.shiftRestrictions[0], '12h-day');
  });

  it('multiple shiftRestrictions survive a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.staff.push(Persistence.createStaffMember({
      name:             'Dr Multi',
      shiftRestrictions: ['12h-day', '12h-night'],
    }));
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.staff[0].shiftRestrictions.length, 2);
    assert(loaded.state.staff[0].shiftRestrictions.indexOf('12h-night') !== -1,
      '12h-night should be in shiftRestrictions');
  });

  it('absenceRanges (start and end dates) survive a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.staff.push(Persistence.createStaffMember({
      name:         'Dr Absent',
      absenceRanges: [
        { startDate: '2026-04-01', endDate: '2026-04-07' },
        { startDate: '2026-07-14', endDate: '2026-07-14' },
      ],
    }));
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    var m = loaded.state.staff[0];
    assertEqual(m.absenceRanges.length, 2);
    assertEqual(m.absenceRanges[0].startDate, '2026-04-01');
    assertEqual(m.absenceRanges[0].endDate,   '2026-04-07');
    assertEqual(m.absenceRanges[1].startDate, '2026-07-14');
  });

  it('leavePeriods survive a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.staff.push(Persistence.createStaffMember({
      name:        'Dr On Leave',
      leavePeriods: [
        { startDate: '2026-08-01', endDate: '2026-08-21' },
      ],
    }));
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    var m = loaded.state.staff[0];
    assertEqual(m.leavePeriods.length, 1);
    assertEqual(m.leavePeriods[0].startDate, '2026-08-01');
    assertEqual(m.leavePeriods[0].endDate,   '2026-08-21');
  });

  it('notes field survives a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.staff.push(Persistence.createStaffMember({
      name:  'Dr Notes',
      notes: 'Prefers morning handovers; avoid back-to-back nights.',
    }));
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.staff[0].notes, 'Prefers morning handovers; avoid back-to-back nights.');
  });

  it('staff IDs are preserved across a close/reopen cycle (no re-generation)', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    var member = Persistence.createStaffMember({ name: 'Dr ID Stable' });
    var originalId = member.id;
    state.staff.push(member);
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.staff[0].id, originalId, 'Staff ID must not change on reopen');
  });

  it('all constraints for 10-member roster survive a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    for (var i = 0; i < 10; i++) {
      state.staff.push(Persistence.createStaffMember({
        name:                  'Dr Member ' + i,
        role:                  i % 2 === 0 ? 'Consultant' : 'Registrar',
        contractedHoursPerWeek: 40 - i,
        optOut48h:             i % 3 === 0,
        shiftRestrictions:     i % 2 === 0 ? ['12h-day'] : [],
        absenceRanges:         i % 4 === 0
          ? [{ startDate: '2026-05-0' + (i + 1), endDate: '2026-05-0' + (i + 1) }]
          : [],
      }));
    }
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.staff.length, 10, 'all 10 staff members must survive');
    for (var j = 0; j < 10; j++) {
      var m = loaded.state.staff[j];
      assertEqual(m.name,                   'Dr Member ' + j);
      assertEqual(m.contractedHoursPerWeek,  40 - j);
      assertEqual(m.optOut48h,               j % 3 === 0);
      assertEqual(m.shiftRestrictions.length, j % 2 === 0 ? 1 : 0);
    }
  });
});

describe('[S1] close_reopen_cycle › roster data is restored', function() {
  it('roster assignments survive a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.roster.generatedAt = '2026-03-25T09:00:00.000Z';
    state.roster.assignments['2026-03-25'] = { 'staff-a': 'day', 'staff-b': 'night' };
    state.roster.assignments['2026-03-26'] = { 'staff-a': 'REST', 'staff-b': 'day' };
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.roster.assignments['2026-03-25']['staff-a'], 'day');
    assertEqual(loaded.state.roster.assignments['2026-03-25']['staff-b'], 'night');
    assertEqual(loaded.state.roster.assignments['2026-03-26']['staff-a'], 'REST');
  });

  it('manual overrides survive a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.roster.manualOverrides['staff-x:2026-04-01'] = 'ABSENT';
    state.roster.manualOverrides['staff-y:2026-04-01'] = 'night';
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.roster.manualOverrides['staff-x:2026-04-01'], 'ABSENT');
    assertEqual(loaded.state.roster.manualOverrides['staff-y:2026-04-01'], 'night');
  });

  it('roster generatedAt timestamp survives a close/reopen cycle', function() {
    resetStorage();
    var ts = '2026-03-25T14:30:00.000Z';
    var state = Persistence.createDefaultState();
    state.roster.generatedAt = ts;
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.roster.generatedAt, ts);
  });

  it('EWTD violations array survives a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.roster.violations = [
      { staffId: 'staff-a', date: '2026-03-20', rule: 'minimum 11-hour rest not met', severity: 'error' },
    ];
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.roster.violations.length, 1);
    assertEqual(loaded.state.roster.violations[0].rule, 'minimum 11-hour rest not met');
    assertEqual(loaded.state.roster.violations[0].staffId, 'staff-a');
  });

  it('distributionSummary survives a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.roster.distributionSummary['staff-a'] = {
      nightsWorked: 3, weekendsWorked: 2, publicHolidaysWorked: 1, totalHours: 96, restDebts: 0,
    };
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    var summary = loaded.state.roster.distributionSummary['staff-a'];
    assertNotNull(summary, 'distributionSummary entry should exist');
    assertEqual(summary.nightsWorked,        3);
    assertEqual(summary.totalHours,          96);
    assertEqual(summary.publicHolidaysWorked, 1);
  });
});

describe('[S1] close_reopen_cycle › UI state is restored', function() {
  it('activePanel survives a close/reopen cycle', function() {
    var panels = ['staff', 'shift-config', 'calendar', 'violations', 'export', 'help'];
    panels.forEach(function(panel) {
      resetStorage();
      var state = Persistence.createDefaultState();
      state.ui.activePanel = panel;
      Persistence.saveState(state);
      var loaded = simulateReopenCycle(captureRaw());
      assertEqual(loaded.state.ui.activePanel, panel, 'activePanel should be restored: ' + panel);
    });
  });

  it('calendarYear and calendarMonth survive a close/reopen cycle', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.ui.calendarYear  = 2027;
    state.ui.calendarMonth = 9;
    Persistence.saveState(state);
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.state.ui.calendarYear,  2027);
    assertEqual(loaded.state.ui.calendarMonth, 9);
  });

  it('metadata (staffCount, schemaVersion, lastSavedAt) is correctly restored on reopen', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.staff.push(Persistence.createStaffMember({ name: 'Dr Meta' }));
    state.staff.push(Persistence.createStaffMember({ name: 'Dr Meta 2' }));
    Persistence.saveState(state);
    var raw = captureRaw();

    // Simulate reopening — swap to fresh mock
    var freshMock = createLocalStorageMock();
    Object.keys(raw).forEach(function(k) { freshMock._inject(k, raw[k]); });
    if (isNode) { global.localStorage = freshMock; }

    var meta = Persistence.getStorageMeta();
    assertNotNull(meta, 'metadata should be readable after reopen');
    assertEqual(meta.staffCount,     2);
    assertEqual(meta.schemaVersion,  Persistence.CURRENT_SCHEMA_VERSION);
    assert(typeof meta.lastSavedAt === 'string' && meta.lastSavedAt.length > 0,
      'lastSavedAt should be a non-empty ISO string');

    if (isNode) { global.localStorage = localStorage; }
  });
});

describe('[S1] close_reopen_cycle › loadState source tagging', function() {
  it('source is "storage" (not "default") when saved data is present on reopen', function() {
    resetStorage();
    Persistence.saveState(Persistence.createDefaultState());
    var loaded = simulateReopenCycle(captureRaw());
    assertEqual(loaded.source, 'storage');
  });

  it('error is null when valid data is restored on reopen', function() {
    resetStorage();
    Persistence.saveState(Persistence.createDefaultState());
    var loaded = simulateReopenCycle(captureRaw());
    assertNull(loaded.error, 'error should be null for valid stored data');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SCENARIO S2 — corrupt_data_graceful_handling
// ─────────────────────────────────────────────────────────────────────────────

describe('[S2] corrupt_data_graceful_handling › invalid JSON in appState key', function() {
  it('does not throw on completely invalid JSON', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, '{INVALID_JSON:::');
    var loaded;
    assert((function() { try { loaded = Persistence.loadState(); return true; } catch(_) { return false; } })(),
      'loadState() must not throw when appState contains invalid JSON');
    assertNotNull(loaded, 'loadState() must return a result object');
  });

  it('returns source=fallback on corrupted appState key', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, '{CORRUPT');
    var loaded = Persistence.loadState();
    assertEqual(loaded.source, 'fallback');
  });

  it('returns a non-null, non-empty error string on corrupted appState key', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, 'NOT JSON AT ALL');
    var loaded = Persistence.loadState();
    assert(typeof loaded.error === 'string' && loaded.error.length > 0,
      'error should be a non-empty string describing the problem');
  });

  it('returns a structurally complete AppState even when data is corrupted', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, '}}invalid{{');
    var loaded = Persistence.loadState();
    assertIsObject(loaded.state, 'state should be a plain object');
    assertIsArray(loaded.state.staff,   'staff should be an array even after corruption');
    assertIsObject(loaded.state.shiftConfig, 'shiftConfig should be present');
    assertIsObject(loaded.state.roster,      'roster should be present');
    assertIsObject(loaded.state.ui,          'ui should be present');
    assert(typeof loaded.state.region === 'string', 'region should be a string');
  });

  it('state passes integrity check after corrupt-data recovery', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, 'null');
    var loaded = Persistence.loadState();
    var integrity = Persistence.validateStateIntegrity(loaded.state);
    assert(integrity.valid, 'recovered state must pass integrity check: ' + JSON.stringify(integrity.issues));
  });
});

describe('[S2] corrupt_data_graceful_handling › truncated / partial JSON', function() {
  it('handles truncated JSON object without throwing', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, '{"schemaVersion":1,"region":"Scotlan');
    var loaded = Persistence.loadState();
    assertEqual(loaded.source, 'fallback', 'truncated JSON should produce source=fallback');
    assertIsArray(loaded.state.staff, 'staff should default to [] after truncated JSON');
  });

  it('handles JSON array at top level without throwing', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, '[1,2,3]');
    var loaded = Persistence.loadState();
    assertEqual(loaded.source, 'fallback', 'array at top-level should produce source=fallback');
  });

  it('handles JSON string primitive at top level without throwing', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, '"just a string"');
    var loaded = Persistence.loadState();
    assertEqual(loaded.source, 'fallback');
  });

  it('handles JSON number at top level without throwing', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, '42');
    var loaded = Persistence.loadState();
    assertEqual(loaded.source, 'fallback');
  });

  it('handles JSON null at top level without throwing', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, 'null');
    var loaded = Persistence.loadState();
    assertEqual(loaded.source, 'fallback');
  });
});

describe('[S2] corrupt_data_graceful_handling › schema version anomalies', function() {
  it('handles future schema version gracefully (source=fallback, error describes newer version)', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, JSON.stringify({
      schemaVersion: 9999,
      region:        'England/Wales',
      staff:         [],
    }));
    var loaded = Persistence.loadState();
    assertEqual(loaded.source, 'fallback');
    assertNotNull(loaded.error, 'error should describe the newer schema version problem');
    assertContains(loaded.error, 'newer', 'error message should mention "newer version"');
    assert(loaded.state !== null && typeof loaded.state === 'object',
      'state should still be usable after future-version fallback');
  });

  it('handles non-integer schemaVersion without throwing', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, JSON.stringify({
      schemaVersion: 'banana',
      region:        'Ireland',
      staff:         [],
    }));
    var loaded;
    assert(
      (function() { try { loaded = Persistence.loadState(); return true; } catch(_) { return false; } })(),
      'loadState() must not throw on non-integer schemaVersion'
    );
    assertIsObject(loaded.state, 'state must still be returned');
  });

  it('handles negative schemaVersion without throwing', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, JSON.stringify({
      schemaVersion: -5,
      region:        'England/Wales',
      staff:         [],
    }));
    var loaded;
    assert(
      (function() { try { loaded = Persistence.loadState(); return true; } catch(_) { return false; } })(),
      'loadState() must not throw on negative schemaVersion'
    );
  });
});

describe('[S2] corrupt_data_graceful_handling › partial/corrupt staff records', function() {
  it('handles staff as a non-array (object) without throwing', function() {
    // When staff is stored as a plain object instead of an array, deepMergeWithDefaults
    // does NOT coerce it to an array (it only fills undefined keys from defaults).
    // The correct graceful-handling contract is: no throw, source=fallback, error is set.
    // The integrity violation is surfaced to the user via the error field.
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, JSON.stringify({
      schemaVersion: Persistence.CURRENT_SCHEMA_VERSION,
      region:        'England/Wales',
      staff:         { 0: { id: 'x', name: 'Bad' } }, // object, not array
      shiftConfig:   Persistence.createDefaultShiftConfig(),
      roster:        Persistence.createDefaultRoster(),
      ui:            { calendarYear: 2026, calendarMonth: 3, activePanel: 'staff' },
    }));
    var loaded;
    assert(
      (function() { try { loaded = Persistence.loadState(); return true; } catch(_) { return false; } })(),
      'loadState() must not throw on staff-as-object'
    );
    assertNotNull(loaded, 'loadState() must return a result even when staff is not an array');
    assertEqual(loaded.source, 'fallback', 'source should be fallback when staff is stored as an object');
    assert(typeof loaded.error === 'string' && loaded.error.length > 0,
      'error must be set to inform the user of the structural problem');
    // Region is unaffected by the bad staff field and should be preserved
    assertEqual(loaded.state.region, 'England/Wales', 'valid region should be preserved in partial recovery');
    // shiftConfig and roster are structurally intact
    assertIsObject(loaded.state.shiftConfig, 'shiftConfig should be present after partial recovery');
    assertIsObject(loaded.state.roster,      'roster should be present after partial recovery');
  });

  it('handles staff members with duplicate IDs without throwing', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, JSON.stringify({
      schemaVersion: Persistence.CURRENT_SCHEMA_VERSION,
      region:        'England/Wales',
      staff: [
        { id: 'dup', name: 'Alice', role: '', contractedHoursPerWeek: 40, shiftRestrictions: [], absenceRanges: [], leavePeriods: [], optOut48h: false, notes: '' },
        { id: 'dup', name: 'Bob',   role: '', contractedHoursPerWeek: 40, shiftRestrictions: [], absenceRanges: [], leavePeriods: [], optOut48h: false, notes: '' },
      ],
      shiftConfig: Persistence.createDefaultShiftConfig(),
      roster:      Persistence.createDefaultRoster(),
      ui:          { calendarYear: 2026, calendarMonth: 3, activePanel: 'staff' },
    }));
    var loaded;
    assert(
      (function() { try { loaded = Persistence.loadState(); return true; } catch(_) { return false; } })(),
      'loadState() must not throw on duplicate staff IDs'
    );
    assertEqual(loaded.source, 'fallback', 'duplicate IDs should trigger fallback with error');
  });

  it('handles staff member with missing required fields without throwing', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, JSON.stringify({
      schemaVersion: Persistence.CURRENT_SCHEMA_VERSION,
      region:        'England/Wales',
      staff: [
        { /* id missing */ name: 'Broken', role: '', contractedHoursPerWeek: 40 },
      ],
      shiftConfig: Persistence.createDefaultShiftConfig(),
      roster:      Persistence.createDefaultRoster(),
      ui:          { calendarYear: 2026, calendarMonth: 3, activePanel: 'staff' },
    }));
    var loaded;
    assert(
      (function() { try { loaded = Persistence.loadState(); return true; } catch(_) { return false; } })(),
      'loadState() must not throw on staff member with missing id'
    );
  });
});

describe('[S2] corrupt_data_graceful_handling › corrupt metadata key', function() {
  it('getStorageMeta() returns null (not throw) when meta key is corrupted', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_META, '{CORRUPT_META');
    var meta;
    assert(
      (function() { try { meta = Persistence.getStorageMeta(); return true; } catch(_) { return false; } })(),
      'getStorageMeta() must not throw on corrupted meta key'
    );
    assertNull(meta, 'getStorageMeta() should return null for corrupted meta');
  });

  it('getLastSavedLabel() returns null (not throw) when meta key is corrupted', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_META, 'NOT JSON');
    var label;
    assert(
      (function() { try { label = Persistence.getLastSavedLabel(); return true; } catch(_) { return false; } })(),
      'getLastSavedLabel() must not throw on corrupted meta key'
    );
    assertNull(label, 'getLastSavedLabel() should return null for corrupted meta');
  });

  it('corrupt meta key does not prevent a valid appState from loading correctly', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.staff.push(Persistence.createStaffMember({ name: 'Dr Survive' }));
    Persistence.saveState(state);
    // Now corrupt only the meta key
    localStorage._inject(Persistence.STORAGE_KEY_META, '{BROKEN_META}');
    var loaded = Persistence.loadState();
    // appState is intact, so load should succeed normally
    assertEqual(loaded.source, 'storage', 'valid appState should still load as source=storage');
    assertEqual(loaded.state.staff.length, 1, 'staff should be intact despite broken meta key');
  });
});

describe('[S2] corrupt_data_graceful_handling › quota exceeded on save', function() {
  it('saveState() returns false (does not throw) when localStorage is full', function() {
    resetStorage();
    localStorage._simulateFull();
    var result;
    assert(
      (function() { try { result = Persistence.saveState(Persistence.createDefaultState()); return true; } catch(_) { return false; } })(),
      'saveState() must not throw on quota exceeded'
    );
    localStorage._restoreFull();
    assertEqual(result, false, 'saveState() should return false when quota is exceeded');
  });

  it('state in memory is unaffected when save fails due to quota', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.region = 'Scotland';
    state.staff.push(Persistence.createStaffMember({ name: 'Dr Quota' }));
    localStorage._simulateFull();
    Persistence.saveState(state);
    localStorage._restoreFull();
    // In-memory state must still be correct; only persistence was affected
    assertEqual(state.region, 'Scotland', 'in-memory region should not be mutated by save failure');
    assertEqual(state.staff.length, 1, 'in-memory staff should not be mutated by save failure');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SCENARIO S3 — missing_data_graceful_handling
// ─────────────────────────────────────────────────────────────────────────────

describe('[S3] missing_data_graceful_handling › first-visit (empty localStorage)', function() {
  it('loadState() does not throw when localStorage is empty', function() {
    resetStorage();
    assert(
      (function() { try { Persistence.loadState(); return true; } catch(_) { return false; } })(),
      'loadState() must not throw on empty localStorage'
    );
  });

  it('returns source="default" when localStorage is empty', function() {
    resetStorage();
    var loaded = Persistence.loadState();
    assertEqual(loaded.source, 'default');
  });

  it('returns error=null when localStorage is empty (first-visit is not an error)', function() {
    resetStorage();
    var loaded = Persistence.loadState();
    assertNull(loaded.error, 'error should be null on first visit — missing data is not an error');
  });

  it('returns a fully formed AppState with all required top-level keys on first visit', function() {
    resetStorage();
    var loaded = Persistence.loadState();
    assertIsObject(loaded.state, 'state must be a plain object');
    assert('schemaVersion' in loaded.state, 'schemaVersion must be present');
    assert('region'        in loaded.state, 'region must be present');
    assert('staff'         in loaded.state, 'staff must be present');
    assert('shiftConfig'   in loaded.state, 'shiftConfig must be present');
    assert('roster'        in loaded.state, 'roster must be present');
    assert('ui'            in loaded.state, 'ui must be present');
  });

  it('default state has an empty staff list on first visit', function() {
    resetStorage();
    var loaded = Persistence.loadState();
    assertIsArray(loaded.state.staff, 'staff should be an array');
    assertEqual(loaded.state.staff.length, 0, 'staff should be empty on first visit');
  });

  it('default state has valid shiftConfig on first visit', function() {
    resetStorage();
    var loaded = Persistence.loadState();
    assertIsObject(loaded.state.shiftConfig, 'shiftConfig must be a plain object');
    assert(
      ['24h-rolling', '12h-split', 'sub-divided'].indexOf(loaded.state.shiftConfig.shiftType) !== -1,
      'shiftType must be one of the three valid values'
    );
  });

  it('default state has valid roster structure on first visit', function() {
    resetStorage();
    var loaded = Persistence.loadState();
    assertIsObject(loaded.state.roster, 'roster must be a plain object');
    assertIsObject(loaded.state.roster.assignments,        'roster.assignments must be an object');
    assertIsArray( loaded.state.roster.violations,         'roster.violations must be an array');
    assertIsObject(loaded.state.roster.manualOverrides,    'roster.manualOverrides must be an object');
    assertIsObject(loaded.state.roster.distributionSummary,'roster.distributionSummary must be an object');
  });

  it('default state passes validateStateIntegrity on first visit', function() {
    resetStorage();
    var loaded    = Persistence.loadState();
    var integrity = Persistence.validateStateIntegrity(loaded.state);
    assert(integrity.valid, 'default state must pass integrity check: ' + JSON.stringify(integrity.issues));
  });

  it('default schemaVersion matches CURRENT_SCHEMA_VERSION on first visit', function() {
    resetStorage();
    var loaded = Persistence.loadState();
    assertEqual(loaded.state.schemaVersion, Persistence.CURRENT_SCHEMA_VERSION);
  });
});

describe('[S3] missing_data_graceful_handling › only one key missing', function() {
  it('appState key absent but meta present — does not throw and returns source=default', function() {
    resetStorage();
    // Write only the meta key; simulate a partial corruption or aborted save
    localStorage._inject(Persistence.STORAGE_KEY_META, JSON.stringify({
      schemaVersion: Persistence.CURRENT_SCHEMA_VERSION,
      lastSavedAt:   new Date().toISOString(),
      staffCount:    5,
      rosterGenerated: false,
    }));
    var loaded;
    assert(
      (function() { try { loaded = Persistence.loadState(); return true; } catch(_) { return false; } })(),
      'loadState() must not throw when appState key is missing'
    );
    assertEqual(loaded.source, 'default', 'source should be "default" when appState key is absent');
    assertNull(loaded.error,   'error should be null — this is a clean first-visit condition');
  });

  it('meta key absent but valid appState present — loads normally as source=storage', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.staff.push(Persistence.createStaffMember({ name: 'Dr NoMeta' }));
    Persistence.saveState(state);
    // Remove only the meta key
    localStorage.removeItem(Persistence.STORAGE_KEY_META);
    var loaded = Persistence.loadState();
    assertEqual(loaded.source, 'storage', 'valid appState should still load as source=storage without meta');
    assertEqual(loaded.state.staff.length, 1, 'staff should be intact when only meta key is missing');
    assertEqual(loaded.state.staff[0].name, 'Dr NoMeta');
  });

  it('getStorageMeta() returns null (not throw) when only appState is stored', function() {
    resetStorage();
    localStorage._inject(Persistence.STORAGE_KEY_STATE, JSON.stringify(Persistence.createDefaultState()));
    // meta key deliberately absent
    var meta;
    assert(
      (function() { try { meta = Persistence.getStorageMeta(); return true; } catch(_) { return false; } })(),
      'getStorageMeta() must not throw when meta key is missing'
    );
    assertNull(meta, 'getStorageMeta() should return null when meta key is absent');
  });
});

describe('[S3] missing_data_graceful_handling › clearAllStoredData followed by reload', function() {
  it('loadState() returns source=default after clearAllStoredData()', function() {
    resetStorage();
    var state = Persistence.createDefaultState();
    state.staff.push(Persistence.createStaffMember({ name: 'Dr Before Clear' }));
    Persistence.saveState(state);
    Persistence.clearAllStoredData();
    var loaded = Persistence.loadState();
    assertEqual(loaded.source, 'default', 'after clearAll, load should return source=default');
    assertEqual(loaded.state.staff.length, 0, 'staff should be empty after clearAll');
  });

  it('clearAllStoredData() does not affect unrelated localStorage keys', function() {
    resetStorage();
    localStorage.setItem('someOtherApp_config', 'preserved-value');
    Persistence.saveState(Persistence.createDefaultState());
    Persistence.clearAllStoredData();
    assertEqual(localStorage.getItem('someOtherApp_config'), 'preserved-value',
      'clearAll must not remove keys outside the medRoster_ namespace');
  });

  it('save() works correctly after clearAllStoredData()', function() {
    resetStorage();
    Persistence.saveState(Persistence.createDefaultState());
    Persistence.clearAllStoredData();
    var state = Persistence.createDefaultState();
    state.region = 'Northern Ireland';
    var ok = Persistence.saveState(state);
    assertEqual(ok, true, 'saveState should succeed after clearAll');
    var loaded = Persistence.loadState();
    assertEqual(loaded.state.region, 'Northern Ireland', 're-saved data should load correctly after clearAll');
  });
});

describe('[S3] missing_data_graceful_handling › isStorageAvailable', function() {
  it('isStorageAvailable() returns a boolean', function() {
    assert(typeof Persistence.isStorageAvailable() === 'boolean',
      'isStorageAvailable() must return a boolean');
  });

  it('isStorageAvailable() returns true with a functional mock', function() {
    assertEqual(Persistence.isStorageAvailable(), true,
      'isStorageAvailable() should return true when localStorage mock is functional');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Results
// ─────────────────────────────────────────────────────────────────────────────

console.log('\n─────────────────────────────────────────');
console.log('QA Results: ' + _passed + ' passed, ' + _failed + ' failed');

if (_failed > 0) {
  console.error('FAILED');
  if (isNode) { process.exit(1); }
} else {
  console.log('ALL QA TESTS PASSED');
  if (isNode) { process.exit(0); }
}
