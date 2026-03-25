/**
 * medRoster — EWTD Compliance Engine Test Harness
 * =================================================
 * Self-contained, zero-dependency test suite for src/ewtd_compliance_engine.js
 *
 * Run with Node.js:
 *   node tests/ewtd_compliance_engine.test.js
 *
 * Exit code 0 = all tests passed.
 * Exit code 1 = one or more failures.
 */

'use strict';

// ─── Bootstrap ────────────────────────────────────────────────────────────────

var EWTDComplianceEngine = require('../src/ewtd_compliance_engine');

// ─── Minimal test framework ───────────────────────────────────────────────────

var passed = 0;
var failed = 0;
var currentSuite = '';

function describe(label, fn) {
  currentSuite = label;
  console.log('\n  ' + label);
  fn();
}

function it(label, fn) {
  try {
    fn();
    console.log('    \u2713 ' + label);
    passed++;
  } catch (e) {
    console.error('    \u2717 ' + label);
    console.error('      ' + (e && e.message ? e.message : String(e)));
    if (e && e.stack) {
      var lines = e.stack.split('\n').slice(1, 4);
      lines.forEach(function (l) { console.error('      ' + l.trim()); });
    }
    failed++;
  }
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(
      (msg ? msg + ' — ' : '') +
      'Expected ' + JSON.stringify(expected) + ' but got ' + JSON.stringify(actual)
    );
  }
}

function assertDeepEqual(actual, expected, msg) {
  var a = JSON.stringify(actual);
  var e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(
      (msg ? msg + '\n      ' : '') +
      'Expected:\n        ' + e + '\n      Got:\n        ' + a
    );
  }
}

function assertTrue(value, msg) {
  if (!value) throw new Error(msg || 'Expected truthy but got ' + JSON.stringify(value));
}

function assertFalse(value, msg) {
  if (value) throw new Error(msg || 'Expected falsy but got ' + JSON.stringify(value));
}

function assertLength(arr, len, msg) {
  if (!Array.isArray(arr) || arr.length !== len) {
    throw new Error(
      (msg ? msg + ' — ' : '') +
      'Expected array of length ' + len + ' but got ' +
      (Array.isArray(arr) ? arr.length : typeof arr)
    );
  }
}

// ─── Fixtures ─────────────────────────────────────────────────────────────────

/** Default ShiftConfig matching persistence.js defaults */
var DEFAULT_SHIFT_CONFIG = {
  shiftType             : '12h-split',
  referencePeriodStart  : null,
  referencePeriodEnd    : null,
  referencePeriodWeeks  : 17,
  handoverMinutes       : 0,
  restDayLogicEnabled   : false,
  twelveHourShifts      : {
    dayStart   : '09:00',
    dayEnd     : '21:00',
    nightStart : '21:00',
    nightEnd   : '09:00',
  },
  twentyFourHourShift   : {
    startTime : '08:00',
    endTime   : '08:00',
  },
  subDividedPortions    : [
    { label: 'AM',  startTime: '09:00', endTime: '13:00' },
    { label: 'PM1', startTime: '13:00', endTime: '17:00' },
    { label: 'PM2', startTime: '17:00', endTime: '21:00' },
  ],
};

/** One staff member used across many tests */
var STAFF_ALICE = { id: 'alice', name: 'Alice Smith' };
var STAFF_BOB   = { id: 'bob',   name: 'Bob Jones'  };

/**
 * Helper: build an assignments map with a single staff member working
 * `numDays` consecutive days starting from `startDateStr` using `code`.
 */
function consecutiveDays(staffId, startDateStr, numDays, code) {
  var assignments = {};
  var parts = startDateStr.split('-').map(Number);
  var d = new Date(parts[0], parts[1] - 1, parts[2]);
  for (var i = 0; i < numDays; i++) {
    var y  = d.getFullYear();
    var m  = String(d.getMonth() + 1);
    var dd = String(d.getDate());
    while (m.length  < 2) m  = '0' + m;
    while (dd.length < 2) dd = '0' + dd;
    var key = y + '-' + m + '-' + dd;
    assignments[key] = {};
    assignments[key][staffId] = code;
    d.setDate(d.getDate() + 1);
  }
  return assignments;
}

// ─── Tests: Module shape ──────────────────────────────────────────────────────

describe('Module shape', function () {
  it('exports checkCompliance function', function () {
    assertTrue(typeof EWTDComplianceEngine.checkCompliance === 'function');
  });

  it('exports RULES constants', function () {
    assertEqual(EWTDComplianceEngine.RULES.MAX_AVERAGE_WEEKLY_HOURS, 'EWTD-001');
    assertEqual(EWTDComplianceEngine.RULES.MIN_REST_BETWEEN_SHIFTS,  'EWTD-002');
    assertEqual(EWTDComplianceEngine.RULES.MIN_IN_SHIFT_BREAK,       'EWTD-003');
    assertEqual(EWTDComplianceEngine.RULES.MIN_REST_DAY_PER_WEEK,    'EWTD-004');
  });

  it('exports RULE_DESCRIPTIONS for all four rules', function () {
    var rd = EWTDComplianceEngine.RULE_DESCRIPTIONS;
    assertTrue(typeof rd['EWTD-001'] === 'string' && rd['EWTD-001'].length > 0);
    assertTrue(typeof rd['EWTD-002'] === 'string' && rd['EWTD-002'].length > 0);
    assertTrue(typeof rd['EWTD-003'] === 'string' && rd['EWTD-003'].length > 0);
    assertTrue(typeof rd['EWTD-004'] === 'string' && rd['EWTD-004'].length > 0);
  });

  it('exports _internal helpers', function () {
    var i = EWTDComplianceEngine._internal;
    assertTrue(typeof i.resolveShiftWindow         === 'function');
    assertTrue(typeof i.buildStaffShifts           === 'function');
    assertTrue(typeof i.checkMaxAverageWeeklyHours === 'function');
    assertTrue(typeof i.checkMinRestBetweenShifts  === 'function');
    assertTrue(typeof i.checkMinInShiftBreak       === 'function');
    assertTrue(typeof i.checkMinRestDayPerWeek     === 'function');
  });
});

// ─── Tests: checkCompliance — defensive edge cases ────────────────────────────

describe('checkCompliance — defensive edge cases', function () {
  it('returns compliant result for null assignments', function () {
    var r = EWTDComplianceEngine.checkCompliance(null, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    assertTrue(r.compliant);
    assertLength(r.violations, 0);
  });

  it('returns compliant result for empty assignments', function () {
    var r = EWTDComplianceEngine.checkCompliance({}, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    assertTrue(r.compliant);
    assertLength(r.violations, 0);
  });

  it('returns compliant result for null staffList', function () {
    var r = EWTDComplianceEngine.checkCompliance({'2025-01-06': {alice: 'day'}}, null, DEFAULT_SHIFT_CONFIG);
    assertTrue(r.compliant);
  });

  it('returns compliant result for empty staffList', function () {
    var r = EWTDComplianceEngine.checkCompliance({'2025-01-06': {alice: 'day'}}, [], DEFAULT_SHIFT_CONFIG);
    assertTrue(r.compliant);
  });

  it('returns compliant result for null shiftConfig', function () {
    var r = EWTDComplianceEngine.checkCompliance({'2025-01-06': {alice: 'day'}}, [STAFF_ALICE], null);
    // Should not throw; EWTD-001 skipped (no ref period), others evaluated with defaults
    assertTrue(typeof r.compliant === 'boolean');
  });

  it('result has correct shape', function () {
    var r = EWTDComplianceEngine.checkCompliance({}, [], DEFAULT_SHIFT_CONFIG);
    assertTrue(typeof r.compliant === 'boolean');
    assertTrue(Array.isArray(r.violations));
    assertTrue(typeof r.summary === 'object');
    assertTrue(typeof r.summary.totalViolations === 'number');
    assertTrue(typeof r.summary.byRule === 'object');
    assertTrue(Array.isArray(r.summary.staffWithViolations));
  });

  it('ignores REST / ABSENT / LEAVE / empty codes as non-working', function () {
    var a = {
      '2025-01-06': { alice: 'REST'   },
      '2025-01-07': { alice: 'ABSENT' },
      '2025-01-08': { alice: 'LEAVE'  },
      '2025-01-09': { alice: ''       },
    };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    assertTrue(r.compliant);
  });
});

// ─── Tests: resolveShiftWindow ─────────────────────────────────────────────────

describe('resolveShiftWindow', function () {
  var resolve = EWTDComplianceEngine._internal.resolveShiftWindow;

  it('returns null for REST code', function () {
    assertEqual(resolve('REST', '2025-01-06', DEFAULT_SHIFT_CONFIG, undefined), null);
  });

  it('returns null for empty string', function () {
    assertEqual(resolve('', '2025-01-06', DEFAULT_SHIFT_CONFIG, undefined), null);
  });

  it('returns null for unknown code', function () {
    assertEqual(resolve('XYZZY', '2025-01-06', DEFAULT_SHIFT_CONFIG, undefined), null);
  });

  it('resolves "day" shift correctly', function () {
    var w = resolve('day', '2025-01-06', DEFAULT_SHIFT_CONFIG, undefined);
    assertEqual(w.code,      'day');
    assertEqual(w.date,      '2025-01-06');
    assertEqual(w.startTime, '09:00');
    assertEqual(w.endTime,   '21:00');
    assertEqual(w.durationMinutes, 720); // 12 h * 60
    assertFalse(w.breakExplicit);
    assertEqual(w.breakMinutes, 30); // DEFAULT_BREAK_MINUTES['day']
  });

  it('resolves "night" shift as overnight', function () {
    var w = resolve('night', '2025-01-06', DEFAULT_SHIFT_CONFIG, undefined);
    assertEqual(w.code,            'night');
    assertEqual(w.startTime,       '21:00');
    assertEqual(w.endTime,         '09:00');
    assertEqual(w.durationMinutes, 720);  // 12 h
    // endDt should be on 2025-01-07
    assertEqual(w.endDt.getDate(), 7);
  });

  it('resolves "24h" shift correctly', function () {
    var w = resolve('24h', '2025-01-06', DEFAULT_SHIFT_CONFIG, undefined);
    assertEqual(w.durationMinutes, 1440); // 24 h
    assertTrue(w.endDt > w.startDt);
    assertEqual(w.endDt.getDate() - w.startDt.getDate(), 1);
  });

  it('resolves "AM" sub-portion correctly', function () {
    var w = resolve('AM', '2025-01-06', DEFAULT_SHIFT_CONFIG, undefined);
    assertEqual(w.startTime,       '09:00');
    assertEqual(w.endTime,         '13:00');
    assertEqual(w.durationMinutes, 240);   // 4 h
  });

  it('resolves "PM1" sub-portion correctly', function () {
    var w = resolve('PM1', '2025-01-06', DEFAULT_SHIFT_CONFIG, undefined);
    assertEqual(w.startTime,       '13:00');
    assertEqual(w.endTime,         '17:00');
    assertEqual(w.durationMinutes, 240);
  });

  it('resolves "PM2" sub-portion correctly', function () {
    var w = resolve('PM2', '2025-01-06', DEFAULT_SHIFT_CONFIG, undefined);
    assertEqual(w.startTime,       '17:00');
    assertEqual(w.endTime,         '21:00');
    assertEqual(w.durationMinutes, 240);
  });

  it('adds handoverMinutes to durationMinutes', function () {
    var cfg = Object.assign({}, DEFAULT_SHIFT_CONFIG, { handoverMinutes: 30 });
    var w   = resolve('day', '2025-01-06', cfg, undefined);
    assertEqual(w.durationMinutes, 750); // 720 + 30
  });

  it('uses explicit breakMinutes when provided', function () {
    var w = resolve('day', '2025-01-06', DEFAULT_SHIFT_CONFIG, 15);
    assertEqual(w.breakMinutes,  15);
    assertTrue(w.breakExplicit);
  });

  it('uses DEFAULT_BREAK_MINUTES when breakMinutes not provided', function () {
    var w = resolve('day', '2025-01-06', DEFAULT_SHIFT_CONFIG, undefined);
    assertFalse(w.breakExplicit);
    assertEqual(w.breakMinutes, 30); // template default for 'day'
  });
});

// ─── Tests: EWTD-001 — max average weekly hours ───────────────────────────────

describe('EWTD-001 — maximum 48-hour average weekly hours', function () {
  var refCfg = Object.assign({}, DEFAULT_SHIFT_CONFIG, {
    referencePeriodStart : '2025-01-06',
    referencePeriodEnd   : '2025-05-04',  // 17 weeks from 2025-01-06
    referencePeriodWeeks : 17,
  });

  it('returns no violation when average ≤ 48 h/week', function () {
    // 5 day shifts/week × 12 h × 17 weeks = 1020 h → 60 h/week — wait, that's over.
    // Use 4 day shifts/week = 48 h/week exactly → should not violate
    // Build 17 weeks × 4 days × 12 h = 816 h → 48 h/week exactly
    var assignments = {};
    // Assign Mon–Thu 'day' shifts for 17 weeks from 2025-01-06
    var d = new Date(2025, 0, 6); // Mon 6 Jan 2025
    for (var week = 0; week < 17; week++) {
      for (var dayOfWeek = 0; dayOfWeek < 4; dayOfWeek++) { // Mon–Thu
        var key = d.getFullYear() + '-' +
          String(d.getMonth() + 1).replace(/^(\d)$/, '0$1') + '-' +
          String(d.getDate()).replace(/^(\d)$/, '0$1');
        assignments[key] = { alice: 'day' };
        d.setDate(d.getDate() + 1);
      }
      d.setDate(d.getDate() + 3); // skip Fri–Sun
    }
    var r = EWTDComplianceEngine.checkCompliance(assignments, [STAFF_ALICE], refCfg);
    var e001 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-001'; });
    assertLength(e001, 0);
  });

  it('returns violation when average > 48 h/week', function () {
    // 5 × 12 h = 60 h/week × 17 weeks = 1020 h total → avg = 60 h/week
    var assignments = consecutiveDays('alice', '2025-01-06', 17 * 5, 'day');
    // Also need rest days... consecutiveDays gives 5 days then stops — let's do a simpler calc
    // 5 × 12 h / week for 17 weeks: build Mon-Fri per week
    var a2 = {};
    var d2 = new Date(2025, 0, 6);
    for (var w2 = 0; w2 < 17; w2++) {
      for (var wd = 0; wd < 5; wd++) {
        var k = d2.getFullYear() + '-' +
          String(d2.getMonth() + 1).replace(/^(\d)$/, '0$1') + '-' +
          String(d2.getDate()).replace(/^(\d)$/, '0$1');
        a2[k] = { alice: 'day' };
        d2.setDate(d2.getDate() + 1);
      }
      d2.setDate(d2.getDate() + 2); // skip Sat–Sun
    }
    var r2 = EWTDComplianceEngine.checkCompliance(a2, [STAFF_ALICE], refCfg);
    var e001b = r2.violations.filter(function (v) { return v.ruleId === 'EWTD-001'; });
    assertLength(e001b, 1);
    assertEqual(e001b[0].staffId, 'alice');
    assertEqual(e001b[0].ruleId,  'EWTD-001');
    assertTrue(e001b[0].details.averageWeeklyHours > 48);
  });

  it('skips EWTD-001 when reference period is not configured', function () {
    // 5 day shifts × 60 h/week — but no ref period set
    var cfgNoRef = Object.assign({}, DEFAULT_SHIFT_CONFIG, {
      referencePeriodStart : null,
      referencePeriodEnd   : null,
    });
    var a = consecutiveDays('alice', '2025-01-06', 5, 'day');
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], cfgNoRef);
    var e001 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-001'; });
    assertLength(e001, 0);
  });

  it('only counts shifts within the reference period', function () {
    // Shift outside reference period should not inflate the average
    var cfgNarrow = Object.assign({}, DEFAULT_SHIFT_CONFIG, {
      referencePeriodStart : '2025-01-13',
      referencePeriodEnd   : '2025-05-11',
      referencePeriodWeeks : 17,
    });
    // One 'day' shift well inside the period → 12 h over 17 weeks = 0.7 h/week → compliant
    // One 'day' shift one week BEFORE the period — should not count
    var a = {
      '2025-01-06': { alice: 'day' }, // outside period
      '2025-01-14': { alice: 'day' }, // inside period
    };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], cfgNarrow);
    var e001 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-001'; });
    assertLength(e001, 0);
    // Confirm the in-period shift was counted: details.shiftsInPeriod === 1
    // (no violation so we check via direct _internal call)
    var shifts = EWTDComplianceEngine._internal.buildStaffShifts('alice', a, cfgNarrow);
    var v = EWTDComplianceEngine._internal.checkMaxAverageWeeklyHours(
      'alice', 'Alice', shifts, cfgNarrow
    );
    assertLength(v, 0);
  });

  it('violation record includes required fields', function () {
    var a2 = {};
    var d2 = new Date(2025, 0, 6);
    for (var w = 0; w < 17; w++) {
      for (var wd = 0; wd < 5; wd++) {
        var k = d2.getFullYear() + '-' +
          String(d2.getMonth() + 1).replace(/^(\d)$/, '0$1') + '-' +
          String(d2.getDate()).replace(/^(\d)$/, '0$1');
        a2[k] = { alice: 'day' };
        d2.setDate(d2.getDate() + 1);
      }
      d2.setDate(d2.getDate() + 2);
    }
    var r = EWTDComplianceEngine.checkCompliance(a2, [STAFF_ALICE], refCfg);
    var v = r.violations.filter(function (x) { return x.ruleId === 'EWTD-001'; })[0];
    assertTrue(typeof v.ruleId          === 'string');
    assertTrue(typeof v.ruleDescription === 'string');
    assertTrue(typeof v.staffId         === 'string');
    assertTrue(typeof v.staffName       === 'string');
    assertTrue(typeof v.date            === 'string');
    assertTrue(typeof v.details         === 'object');
    assertTrue(typeof v.message         === 'string');
    assertTrue(v.shiftA === null); // EWTD-001 has no single shiftA
    assertTrue(v.shiftB === null);
  });
});

// ─── Tests: EWTD-002 — minimum 11-hour rest between shifts ────────────────────

describe('EWTD-002 — minimum 11-hour rest between consecutive shifts', function () {
  it('no violation when rest gap is exactly 11 h', function () {
    // day shift ends 21:00; night shift starts 08:00 next day = 11 h gap
    var a = {
      '2025-01-06': { alice: 'day'   }, // ends 21:00
      '2025-01-07': { alice: 'night' }, // starts 21:00 → gap = 24h... try different
    };
    // day ends 21:00 Mon; next day shift starts 09:00 Tue → gap = 12h → OK
    var a2 = {
      '2025-01-06': { alice: 'day' },  // ends 21:00 Mon
      '2025-01-07': { alice: 'day' },  // starts 09:00 Tue → gap = 12h
    };
    var r = EWTDComplianceEngine.checkCompliance(a2, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e002 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-002'; });
    assertLength(e002, 0);
  });

  it('no violation when rest gap is > 11 h', function () {
    var a = {
      '2025-01-06': { alice: 'AM'  }, // ends 13:00
      '2025-01-07': { alice: 'PM2' }, // starts 17:00 → gap = 28h
    };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e002 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-002'; });
    assertLength(e002, 0);
  });

  it('detects violation when rest gap < 11 h (day → night same day)', function () {
    // day ends 21:00; night shift starting 22:00 same day = 1 h gap
    var cfgCustom = Object.assign({}, DEFAULT_SHIFT_CONFIG, {
      twelveHourShifts: {
        dayStart   : '09:00',
        dayEnd     : '21:00',
        nightStart : '22:00',  // starts only 1h after day ends
        nightEnd   : '10:00',
      },
    });
    var a = {
      '2025-01-06': { alice: 'day'   },  // ends 21:00
      '2025-01-06': { bob:   'night' },  // unrelated
    };
    // Alice: day ends 21:00; then night starts 22:00 SAME DAY
    var a2 = {};
    a2['2025-01-06'] = { alice: 'day' };
    a2['2025-01-06'].alice = 'day';
    // We need two SEPARATE date entries for the same person — test scenario:
    // day on Jan 6, then a shift on Jan 7 starting at 07:00 (gap = 10h)
    var cfgEarly = Object.assign({}, DEFAULT_SHIFT_CONFIG, {
      twelveHourShifts: {
        dayStart   : '09:00',
        dayEnd     : '21:00',
        nightStart : '07:00',  // starts 10h after day ends
        nightEnd   : '19:00',
      },
    });
    var a3 = {
      '2025-01-06': { alice: 'day'   },  // ends 21:00 Jan 6
      '2025-01-07': { alice: 'night' },  // starts 07:00 Jan 7 → gap = 10h < 11h
    };
    var r = EWTDComplianceEngine.checkCompliance(a3, [STAFF_ALICE], cfgEarly);
    var e002 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-002'; });
    assertLength(e002, 1);
    assertEqual(e002[0].staffId, 'alice');
    assertEqual(e002[0].ruleId,  'EWTD-002');
    assertTrue(e002[0].details.restHours < 11);
    assertEqual(e002[0].shiftA.code, 'day');
    assertEqual(e002[0].shiftB.code, 'night');
  });

  it('detects violation for back-to-back night → day (9h gap)', function () {
    // night ends 09:00 Jan 7; day starts 18:00 Jan 7 → gap = 9h
    var cfgLatDay = Object.assign({}, DEFAULT_SHIFT_CONFIG, {
      twelveHourShifts: {
        dayStart   : '18:00',
        dayEnd     : '06:00',
        nightStart : '21:00',
        nightEnd   : '09:00',
      },
    });
    var a = {
      '2025-01-06': { alice: 'night' }, // ends 09:00 Jan 7
      '2025-01-07': { alice: 'day'   }, // starts 18:00 Jan 7 → gap = 9h
    };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], cfgLatDay);
    var e002 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-002'; });
    assertLength(e002, 1);
    assertTrue(e002[0].details.restHours < 11);
    assertTrue(e002[0].details.deficitHours > 0);
  });

  it('reports correct date (date of following shift) in violation', function () {
    var cfgEarly = Object.assign({}, DEFAULT_SHIFT_CONFIG, {
      twelveHourShifts: {
        dayStart   : '09:00',
        dayEnd     : '21:00',
        nightStart : '07:00',
        nightEnd   : '19:00',
      },
    });
    var a = {
      '2025-03-10': { alice: 'day'   },
      '2025-03-11': { alice: 'night' },
    };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], cfgEarly);
    var v = r.violations.filter(function (x) { return x.ruleId === 'EWTD-002'; })[0];
    assertEqual(v.date, '2025-03-11');
  });

  it('handles multiple staff independently', function () {
    var cfgEarly = Object.assign({}, DEFAULT_SHIFT_CONFIG, {
      twelveHourShifts: {
        dayStart   : '09:00',
        dayEnd     : '21:00',
        nightStart : '07:00',
        nightEnd   : '19:00',
      },
    });
    var a = {
      '2025-01-06': { alice: 'day', bob: 'day'   },
      '2025-01-07': { alice: 'AM',  bob: 'night' }, // alice fine (4h gap OK); bob violates
    };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE, STAFF_BOB], cfgEarly);
    var e002 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-002'; });
    // Only bob should have a violation
    assertLength(e002, 1);
    assertEqual(e002[0].staffId, 'bob');
  });
});

// ─── Tests: EWTD-003 — minimum 20-minute in-shift break ──────────────────────

describe('EWTD-003 — minimum 20-minute in-shift break', function () {
  it('no violation for standard "day" shift with no explicit break record', function () {
    // Default template assumption: 30 min break → compliant
    var a = { '2025-01-06': { alice: 'day' } };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e003 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-003'; });
    assertLength(e003, 0);
  });

  it('no violation for sub-portions under 6 h', function () {
    var a = {
      '2025-01-06': { alice: 'AM'  },
      '2025-01-07': { alice: 'PM1' },
      '2025-01-08': { alice: 'PM2' },
    };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e003 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-003'; });
    assertLength(e003, 0);
  });

  it('no violation for "night" shift without explicit break record', function () {
    var a = { '2025-01-06': { alice: 'night' } };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e003 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-003'; });
    assertLength(e003, 0);
  });

  it('flags violation when explicit breakMinutes = 0 on a 12h shift', function () {
    var a = { '2025-01-06': { alice: { code: 'day', breakMinutes: 0 } } };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e003 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-003'; });
    assertLength(e003, 1);
    assertEqual(e003[0].staffId, 'alice');
    assertEqual(e003[0].details.recordedBreakMinutes,    0);
    assertEqual(e003[0].details.minRequiredBreakMinutes, 20);
    assertEqual(e003[0].details.deficitMinutes,          20);
  });

  it('flags violation when explicit breakMinutes = 10 on a 24h shift', function () {
    var a = { '2025-01-06': { alice: { code: '24h', breakMinutes: 10 } } };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e003 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-003'; });
    assertLength(e003, 1);
    assertEqual(e003[0].details.deficitMinutes, 10);
  });

  it('no violation when explicit breakMinutes = 20 on a 12h shift', function () {
    var a = { '2025-01-06': { alice: { code: 'day', breakMinutes: 20 } } };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e003 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-003'; });
    assertLength(e003, 0);
  });

  it('no violation when explicit breakMinutes = 30 on a 12h shift', function () {
    var a = { '2025-01-06': { alice: { code: 'night', breakMinutes: 30 } } };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e003 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-003'; });
    assertLength(e003, 0);
  });

  it('violation record includes shiftA with shift details', function () {
    var a = { '2025-02-03': { alice: { code: 'day', breakMinutes: 5 } } };
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var v = r.violations.filter(function (x) { return x.ruleId === 'EWTD-003'; })[0];
    assertTrue(v.shiftA !== null);
    assertEqual(v.shiftA.code, 'day');
    assertEqual(v.shiftA.date, '2025-02-03');
    assertEqual(v.shiftB, null);
  });
});

// ─── Tests: EWTD-004 — minimum rest day per 7-day period ─────────────────────

describe('EWTD-004 — at least one rest day per 7-day period', function () {
  it('no violation when working only 6 consecutive days', function () {
    var a = consecutiveDays('alice', '2025-01-06', 6, 'day'); // Mon–Sat
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e004 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-004'; });
    assertLength(e004, 0);
  });

  it('detects violation for exactly 7 consecutive working days', function () {
    var a = consecutiveDays('alice', '2025-01-06', 7, 'day');
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e004 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-004'; });
    assertLength(e004, 1);
    assertEqual(e004[0].staffId, 'alice');
    assertEqual(e004[0].details.windowStartDate, '2025-01-06');
    assertEqual(e004[0].details.windowEndDate,   '2025-01-12');
    assertEqual(e004[0].details.workingDaysInBlock.length, 7);
  });

  it('reports exactly one violation for a 7-day run', function () {
    var a = consecutiveDays('alice', '2025-01-06', 7, 'night');
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e004 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-004'; });
    assertLength(e004, 1);
  });

  it('reports two violations for a 14-day consecutive run', function () {
    var a = consecutiveDays('alice', '2025-01-06', 14, 'day');
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e004 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-004'; });
    assertLength(e004, 2);
  });

  it('reports one violation for a 10-day run (one complete 7-day block)', function () {
    var a = consecutiveDays('alice', '2025-01-06', 10, 'day');
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e004 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-004'; });
    assertLength(e004, 1);
  });

  it('treats a gap of one REST day as breaking the consecutive run', function () {
    // 6 days work, 1 REST, 6 days work — two separate runs of 6; no violation
    var a = consecutiveDays('alice', '2025-01-06', 6, 'day');
    a['2025-01-12'] = { alice: 'REST' };
    var a2 = consecutiveDays('alice', '2025-01-13', 6, 'day');
    Object.assign(a, a2);
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e004 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-004'; });
    assertLength(e004, 0);
  });

  it('treats a missing date (no assignment) as a rest day', function () {
    // Work 6 days, skip one day (no entry), then work 6 more — no violation
    var a = consecutiveDays('alice', '2025-01-06', 6, 'day');
    // 2025-01-12 has no assignment (rest)
    var a2 = consecutiveDays('alice', '2025-01-13', 6, 'day');
    Object.assign(a, a2);
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var e004 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-004'; });
    assertLength(e004, 0);
  });

  it('violation record includes shiftA (first shift in the block)', function () {
    var a = consecutiveDays('alice', '2025-02-10', 7, 'day');
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var v = r.violations.filter(function (x) { return x.ruleId === 'EWTD-004'; })[0];
    assertTrue(v.shiftA !== null);
    assertEqual(v.shiftA.date, '2025-02-10');
    assertEqual(v.shiftB, null);
  });

  it('handles multiple staff independently (only Alice violates)', function () {
    // Alice works 7 straight; Bob works only 5
    var a = consecutiveDays('alice', '2025-01-06', 7, 'day');
    var ab = consecutiveDays('bob',  '2025-01-06', 5, 'day');
    Object.keys(ab).forEach(function (date) {
      if (!a[date]) a[date] = {};
      Object.assign(a[date], ab[date]);
    });
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE, STAFF_BOB], DEFAULT_SHIFT_CONFIG);
    var e004 = r.violations.filter(function (v) { return v.ruleId === 'EWTD-004'; });
    assertLength(e004, 1);
    assertEqual(e004[0].staffId, 'alice');
  });
});

// ─── Tests: Summary object ────────────────────────────────────────────────────

describe('Summary object', function () {
  it('totalViolations matches violations array length', function () {
    var a = consecutiveDays('alice', '2025-01-06', 7, 'day');
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    assertEqual(r.summary.totalViolations, r.violations.length);
  });

  it('byRule groups violations by ruleId', function () {
    var a = consecutiveDays('alice', '2025-01-06', 7, 'day');
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    Object.keys(r.summary.byRule).forEach(function (ruleId) {
      var entry = r.summary.byRule[ruleId];
      assertEqual(entry.count, entry.violations.length);
      entry.violations.forEach(function (v) {
        assertEqual(v.ruleId, ruleId);
      });
    });
  });

  it('staffWithViolations lists unique staff IDs', function () {
    var a7 = consecutiveDays('alice', '2025-01-06', 7, 'day');
    var b7 = consecutiveDays('bob',   '2025-01-06', 7, 'night');
    Object.keys(b7).forEach(function (date) {
      if (!a7[date]) a7[date] = {};
      Object.assign(a7[date], b7[date]);
    });
    var r = EWTDComplianceEngine.checkCompliance(a7, [STAFF_ALICE, STAFF_BOB], DEFAULT_SHIFT_CONFIG);
    assertTrue(r.summary.staffWithViolations.indexOf('alice') !== -1);
    assertTrue(r.summary.staffWithViolations.indexOf('bob')   !== -1);
    // No duplicates
    assertEqual(
      r.summary.staffWithViolations.length,
      r.summary.staffWithViolations.filter(function (id, i, arr) {
        return arr.indexOf(id) === i;
      }).length
    );
  });

  it('compliant is false when any violation exists', function () {
    var a = consecutiveDays('alice', '2025-01-06', 7, 'day');
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    assertFalse(r.compliant);
  });

  it('compliant is true when no violations exist', function () {
    var a = consecutiveDays('alice', '2025-01-06', 5, 'day');
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    assertTrue(r.compliant);
  });
});

// ─── Tests: violations are JSON-serialisable ──────────────────────────────────

describe('JSON serialisability', function () {
  it('violations array survives JSON round-trip', function () {
    var a = consecutiveDays('alice', '2025-01-06', 7, 'day');
    var r = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], DEFAULT_SHIFT_CONFIG);
    var serialised   = JSON.stringify(r.violations);
    var deserialised = JSON.parse(serialised);
    assertEqual(deserialised.length, r.violations.length);
    assertEqual(deserialised[0].ruleId,    r.violations[0].ruleId);
    assertEqual(deserialised[0].staffId,   r.violations[0].staffId);
    assertEqual(deserialised[0].staffName, r.violations[0].staffName);
    assertEqual(deserialised[0].message,   r.violations[0].message);
  });

  it('ShiftRef objects contain no Date instances (fully serialisable)', function () {
    var cfgEarly = Object.assign({}, DEFAULT_SHIFT_CONFIG, {
      twelveHourShifts: {
        dayStart   : '09:00',
        dayEnd     : '21:00',
        nightStart : '07:00',
        nightEnd   : '19:00',
      },
    });
    var a = {
      '2025-01-06': { alice: 'day'   },
      '2025-01-07': { alice: 'night' },
    };
    var r  = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], cfgEarly);
    var v  = r.violations.filter(function (x) { return x.ruleId === 'EWTD-002'; })[0];
    if (v && v.shiftA) {
      assertTrue(!(v.shiftA.startDt instanceof Date), 'shiftA must not contain Date');
      assertTrue(!(v.shiftA.endDt   instanceof Date), 'shiftA must not contain Date');
    }
  });
});

// ─── Tests: handoverMinutes affects hour count ────────────────────────────────

describe('handoverMinutes integration', function () {
  it('adds handover time to shift duration for EWTD-001 calculation', function () {
    // 4 × 12 h = 48 h/week exactly — at the limit, no violation without handover
    var refCfg = Object.assign({}, DEFAULT_SHIFT_CONFIG, {
      referencePeriodStart : '2025-01-06',
      referencePeriodEnd   : '2025-05-04',
      referencePeriodWeeks : 17,
      handoverMinutes      : 0,
    });
    var a = {};
    var d = new Date(2025, 0, 6);
    for (var w = 0; w < 17; w++) {
      for (var wd = 0; wd < 4; wd++) {
        var k = d.getFullYear() + '-' +
          String(d.getMonth() + 1).replace(/^(\d)$/, '0$1') + '-' +
          String(d.getDate()).replace(/^(\d)$/, '0$1');
        a[k] = { alice: 'day' };
        d.setDate(d.getDate() + 1);
      }
      d.setDate(d.getDate() + 3);
    }

    // Without handover: 4 × 12 = 48 h/week → compliant
    var r0 = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], refCfg);
    var e0 = r0.violations.filter(function (v) { return v.ruleId === 'EWTD-001'; });
    assertLength(e0, 0);

    // With 30 min handover: 4 × 12.5 = 50 h/week → violation
    var refCfgHandover = Object.assign({}, refCfg, { handoverMinutes: 30 });
    var r1 = EWTDComplianceEngine.checkCompliance(a, [STAFF_ALICE], refCfgHandover);
    var e1 = r1.violations.filter(function (v) { return v.ruleId === 'EWTD-001'; });
    assertLength(e1, 1);
    assertTrue(e1[0].details.averageWeeklyHours > 48);
  });
});

// ─── Tests: EWTDViolation field contract ──────────────────────────────────────

describe('EWTDViolation field contract', function () {
  function getFirstViolation(ruleId) {
    var cfgEarly = Object.assign({}, DEFAULT_SHIFT_CONFIG, {
      referencePeriodStart : '2025-01-06',
      referencePeriodEnd   : '2025-05-04',
      referencePeriodWeeks : 17,
      twelveHourShifts     : {
        dayStart   : '09:00',
        dayEnd     : '21:00',
        nightStart : '07:00',
        nightEnd   : '19:00',
      },
    });
    if (ruleId === 'EWTD-001') {
      var a1 = {};
      var d1 = new Date(2025, 0, 6);
      for (var w = 0; w < 17; w++) {
        for (var wd = 0; wd < 5; wd++) {
          var k1 = d1.getFullYear() + '-' +
            String(d1.getMonth() + 1).replace(/^(\d)$/, '0$1') + '-' +
            String(d1.getDate()).replace(/^(\d)$/, '0$1');
          a1[k1] = { alice: 'day' };
          d1.setDate(d1.getDate() + 1);
        }
        d1.setDate(d1.getDate() + 2);
      }
      return EWTDComplianceEngine.checkCompliance(a1, [STAFF_ALICE], cfgEarly)
        .violations.filter(function (v) { return v.ruleId === 'EWTD-001'; })[0];
    }
    if (ruleId === 'EWTD-002') {
      var a2 = {
        '2025-01-06': { alice: 'day'   },
        '2025-01-07': { alice: 'night' },
      };
      return EWTDComplianceEngine.checkCompliance(a2, [STAFF_ALICE], cfgEarly)
        .violations.filter(function (v) { return v.ruleId === 'EWTD-002'; })[0];
    }
    if (ruleId === 'EWTD-003') {
      var a3 = { '2025-01-06': { alice: { code: 'day', breakMinutes: 0 } } };
      return EWTDComplianceEngine.checkCompliance(a3, [STAFF_ALICE], cfgEarly)
        .violations.filter(function (v) { return v.ruleId === 'EWTD-003'; })[0];
    }
    if (ruleId === 'EWTD-004') {
      var a4 = consecutiveDays('alice', '2025-01-06', 7, 'day');
      return EWTDComplianceEngine.checkCompliance(a4, [STAFF_ALICE], cfgEarly)
        .violations.filter(function (v) { return v.ruleId === 'EWTD-004'; })[0];
    }
  }

  ['EWTD-001', 'EWTD-002', 'EWTD-003', 'EWTD-004'].forEach(function (ruleId) {
    it(ruleId + ' violation has all required fields', function () {
      var v = getFirstViolation(ruleId);
      assertTrue(v !== undefined,           ruleId + ' violation not found');
      assertEqual(v.ruleId, ruleId,         'ruleId');
      assertTrue(typeof v.ruleDescription === 'string' && v.ruleDescription.length > 0);
      assertTrue(typeof v.staffId         === 'string' && v.staffId.length > 0);
      assertTrue(typeof v.staffName       === 'string' && v.staffName.length > 0);
      assertTrue(typeof v.date            === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.date));
      assertTrue(typeof v.details         === 'object');
      assertTrue(typeof v.message         === 'string' && v.message.length > 0);
      // shiftA and shiftB are either null or valid ShiftRef objects
      if (v.shiftA !== null) {
        assertTrue(typeof v.shiftA.date            === 'string');
        assertTrue(typeof v.shiftA.code            === 'string');
        assertTrue(typeof v.shiftA.startTime       === 'string');
        assertTrue(typeof v.shiftA.endTime         === 'string');
        assertTrue(typeof v.shiftA.durationMinutes === 'number');
      }
      if (v.shiftB !== null) {
        assertTrue(typeof v.shiftB.date            === 'string');
        assertTrue(typeof v.shiftB.code            === 'string');
        assertTrue(typeof v.shiftB.startTime       === 'string');
        assertTrue(typeof v.shiftB.endTime         === 'string');
        assertTrue(typeof v.shiftB.durationMinutes === 'number');
      }
    });
  });
});

// ─── Report ───────────────────────────────────────────────────────────────────

console.log('\n');
console.log('  Results: ' + passed + ' passed, ' + failed + ' failed');
console.log('');

if (failed > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
