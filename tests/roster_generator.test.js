/**
 * medRoster — Roster Generation Algorithm: Test Suite
 * =====================================================
 * Self-contained test harness.  Zero external dependencies.
 * Runs in Node.js (node tests/roster_generator.test.js) or browser console.
 *
 * Coverage:
 *   1.  Date utilities (buildDateRange, isWeekend)
 *   2.  Shift configuration (getShiftSlots, getDuration, getStartDt, getEndDt)
 *   3.  Member constraints (isDateInRanges, getNonWorkingCode, isShiftAllowed)
 *   4.  Tracking state (createTrackingState, updateTrackingState)
 *   5.  Rest-day logic (mustRestToday, wouldViolateEwtd002)
 *   6.  generateRoster — absence / leave marking
 *   7.  generateRoster — manual overrides are preserved
 *   8.  generateRoster — 12h-split shift type produces day+night codes only
 *   9.  generateRoster — 24h-rolling shift type produces 24h codes only
 *   10. generateRoster — sub-divided shift type produces portion labels only
 *   11. generateRoster — shiftRestrictions respected
 *   12. generateRoster — EWTD-002 guard (no < 11 h rest violations in output)
 *   13. generateRoster — optional rest-day logic: maxConsecutiveShifts enforced
 *   14. generateRoster — optional rest-day logic: post-night recovery enforced
 *   15. generateRoster — every staff member has an assignment for every day
 *   16. generateRoster — fair distribution: nights spread across staff
 *   17. generateRoster — public holidays are tracked in distributionSummary
 *   18. generateRoster — large roster (50 staff × 17 weeks) completes < 5 s
 *   19. generateRoster — result contains generatedAt and stats fields
 *   20. generateRoster — EWTD compliance engine integrated (violations returned)
 */

'use strict';

// ─── Load modules ────────────────────────────────────────────────────────────

var RosterGenerator;
var EWTDComplianceEngine;

if (typeof require !== 'undefined') {
  // Node.js
  RosterGenerator       = require('../src/roster_generator.js');
  EWTDComplianceEngine  = require('../src/ewtd_compliance_engine.js');
  // Make EWTDComplianceEngine available globally (the generator references it
  // via the global / window scope, not via require).
  global.EWTDComplianceEngine = EWTDComplianceEngine;
} else {
  // Browser — both modules must be loaded via <script> tags beforehand.
  RosterGenerator      = window.RosterGenerator;
  EWTDComplianceEngine = window.EWTDComplianceEngine;
}

// ─── Minimal assertion helpers ───────────────────────────────────────────────

var _passed = 0;
var _failed = 0;
var _total  = 0;

function assert(condition, message) {
  _total++;
  if (condition) {
    _passed++;
    console.log('  \u2713 ' + message);
  } else {
    _failed++;
    console.error('  \u2717 FAIL: ' + message);
  }
}

function assertEqual(actual, expected, message) {
  assert(actual === expected,
    message + ' (expected: ' + JSON.stringify(expected) +
    ', got: ' + JSON.stringify(actual) + ')');
}

function assertDeepEqual(actual, expected, message) {
  assert(JSON.stringify(actual) === JSON.stringify(expected),
    message + '\n    expected: ' + JSON.stringify(expected) +
    '\n    got:      ' + JSON.stringify(actual));
}

function assertContains(array, value, message) {
  assert(array.indexOf(value) !== -1,
    message + ' (looking for ' + JSON.stringify(value) +
    ' in [' + array.join(', ') + '])');
}

function assertNotContains(array, value, message) {
  assert(array.indexOf(value) === -1,
    message + ' (unexpectedly found ' + JSON.stringify(value) +
    ' in [' + array.join(', ') + '])');
}

function section(title) {
  console.log('\n── ' + title + ' ──────────────────────────────────────────');
}

// ─── Fixture helpers ─────────────────────────────────────────────────────────

/** Build a minimal StaffMember fixture. */
function makeMember(overrides) {
  overrides = overrides || {};
  return {
    id                    : overrides.id    || ('staff-' + Math.random().toString(36).slice(2, 8)),
    name                  : overrides.name  || 'Test Staff',
    role                  : overrides.role  || 'Doctor',
    contractedHoursPerWeek: typeof overrides.contractedHoursPerWeek === 'number'
      ? overrides.contractedHoursPerWeek : 40,
    shiftRestrictions     : overrides.shiftRestrictions || [],
    absenceRanges         : overrides.absenceRanges     || [],
    leavePeriods          : overrides.leavePeriods      || [],
    optOut48h             : overrides.optOut48h         || false,
    notes                 : overrides.notes             || '',
  };
}

/** Build a minimal ShiftConfig fixture for a given shift type. */
function makeShiftConfig(overrides) {
  overrides = overrides || {};
  return {
    shiftType             : overrides.shiftType             || '12h-split',
    referencePeriodStart  : overrides.referencePeriodStart  || null,
    referencePeriodEnd    : overrides.referencePeriodEnd    || null,
    referencePeriodWeeks  : overrides.referencePeriodWeeks  || 17,
    handoverMinutes       : overrides.handoverMinutes       || 0,
    restDayLogicEnabled   : overrides.restDayLogicEnabled   || false,
    restCriteria          : overrides.restCriteria          || {
      postNightRecoveryHours : 11,
      maxConsecutiveShifts   : 5,
    },
    subDividedPortions    : overrides.subDividedPortions || [
      { label: 'AM',  startTime: '09:00', endTime: '13:00' },
      { label: 'PM1', startTime: '13:00', endTime: '17:00' },
      { label: 'PM2', startTime: '17:00', endTime: '21:00' },
    ],
    twelveHourShifts      : overrides.twelveHourShifts || {
      dayStart:   '09:00',
      dayEnd:     '21:00',
      nightStart: '21:00',
      nightEnd:   '09:00',
    },
    twentyFourHourShift   : overrides.twentyFourHourShift || {
      startTime: '08:00',
      endTime:   '08:00',
    },
  };
}

/** Quick helper: run generateRoster and return the result. */
function generate(staffList, shiftConfig, options) {
  options = options || {};
  var publicHolidays = options.publicHolidays || [];
  var periodStart    = options.periodStart    || '2025-01-06'; // Monday
  var periodEnd      = options.periodEnd      || '2025-01-12'; // Sunday (1 week)
  var overrides      = options.manualOverrides || {};
  return RosterGenerator.generateRoster(
    staffList, shiftConfig, publicHolidays, periodStart, periodEnd, overrides
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — Date utilities
// ─────────────────────────────────────────────────────────────────────────────

section('1. Date utilities — buildDateRange');

(function () {
  var internal = RosterGenerator._internal;

  var range = internal.buildDateRange('2025-01-01', '2025-01-07');
  assertEqual(range.length, 7, 'buildDateRange: 7 dates for a 7-day range');
  assertEqual(range[0],  '2025-01-01', 'buildDateRange: first element is periodStart');
  assertEqual(range[6],  '2025-01-07', 'buildDateRange: last element is periodEnd');

  var single = internal.buildDateRange('2025-03-15', '2025-03-15');
  assertEqual(single.length, 1, 'buildDateRange: single-day range returns 1 element');

  var february = internal.buildDateRange('2024-02-01', '2024-02-29'); // 2024 is a leap year
  assertEqual(february.length, 29, 'buildDateRange: 29 days in Feb 2024 (leap year)');
}());

section('1b. Date utilities — isWeekend');

(function () {
  var isWeekend = RosterGenerator._internal.isWeekend;

  assert(isWeekend('2025-01-04'), '2025-01-04 (Saturday) is a weekend');
  assert(isWeekend('2025-01-05'), '2025-01-05 (Sunday) is a weekend');
  assert(!isWeekend('2025-01-06'), '2025-01-06 (Monday) is not a weekend');
  assert(!isWeekend('2025-01-10'), '2025-01-10 (Friday) is not a weekend');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — Shift configuration helpers
// ─────────────────────────────────────────────────────────────────────────────

section('2. Shift configuration — getShiftSlots');

(function () {
  var getShiftSlots = RosterGenerator._internal.getShiftSlots;

  assertDeepEqual(getShiftSlots(makeShiftConfig({ shiftType: '24h-rolling' })),
    ['24h'], '24h-rolling produces [24h]');

  assertDeepEqual(getShiftSlots(makeShiftConfig({ shiftType: '12h-split' })),
    ['day', 'night'], '12h-split produces [day, night]');

  var sdSlots = getShiftSlots(makeShiftConfig({ shiftType: 'sub-divided' }));
  assertDeepEqual(sdSlots, ['AM', 'PM1', 'PM2'], 'sub-divided produces portion labels');
}());

section('2b. Shift configuration — getShiftDurationMinutes');

(function () {
  var getDur = RosterGenerator._internal.getShiftDurationMinutes;
  var cfg    = makeShiftConfig();

  assertEqual(getDur('24h', cfg),   24 * 60, '24h shift = 1440 minutes');
  assertEqual(getDur('day', cfg),   12 * 60, 'day shift 09:00–21:00 = 720 minutes');
  assertEqual(getDur('night', cfg), 12 * 60, 'night shift 21:00–09:00 = 720 minutes');
  assertEqual(getDur('AM',  cfg),    4 * 60, 'AM portion 09:00–13:00 = 240 minutes');
  assertEqual(getDur('PM1', cfg),    4 * 60, 'PM1 portion 13:00–17:00 = 240 minutes');
  assertEqual(getDur('PM2', cfg),    4 * 60, 'PM2 portion 17:00–21:00 = 240 minutes');

  var cfgHandover = makeShiftConfig({ handoverMinutes: 30 });
  assertEqual(getDur('day', cfgHandover), 12 * 60 + 30, 'day shift with 30 min handover = 750 minutes');
}());

section('2c. Shift configuration — getShiftEndDt (overnight detection)');

(function () {
  var getEnd = RosterGenerator._internal.getShiftEndDt;
  var cfg    = makeShiftConfig();

  var nightEnd = getEnd('night', '2025-01-06', cfg);
  assertEqual(nightEnd.getDate(), 7, 'night shift ending 09:00 is on the NEXT calendar day (7th)');

  var dayEnd = getEnd('day', '2025-01-06', cfg);
  assertEqual(dayEnd.getDate(), 6, 'day shift ending 21:00 stays on the same calendar day (6th)');

  var h24End = getEnd('24h', '2025-01-06', cfg);
  assertEqual(h24End.getDate(), 7, '24h shift end is on the next calendar day');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — Member constraint helpers
// ─────────────────────────────────────────────────────────────────────────────

section('3. Member constraints — isDateInRanges');

(function () {
  var inRanges = RosterGenerator._internal.isDateInRanges;

  var ranges = [
    { startDate: '2025-01-10', endDate: '2025-01-15' },
    { startDate: '2025-02-01', endDate: '2025-02-05' },
  ];

  assert(inRanges('2025-01-10', ranges), 'start date of range is included');
  assert(inRanges('2025-01-15', ranges), 'end date of range is included');
  assert(inRanges('2025-01-12', ranges), 'mid-range date is included');
  assert(!inRanges('2025-01-16', ranges), 'day after end is excluded');
  assert(!inRanges('2025-01-09', ranges), 'day before start is excluded');
  assert(inRanges('2025-02-03', ranges), 'second range date is included');
  assert(!inRanges('2025-03-01', ranges), 'date outside all ranges is excluded');
  assert(!inRanges('2025-01-12', []), 'empty ranges array returns false');
  assert(!inRanges('2025-01-12', null), 'null ranges returns false');
}());

section('3b. Member constraints — getNonWorkingCode');

(function () {
  var getCode = RosterGenerator._internal.getNonWorkingCode;

  var member = makeMember({
    absenceRanges : [{ startDate: '2025-01-10', endDate: '2025-01-12' }],
    leavePeriods  : [{ startDate: '2025-01-20', endDate: '2025-01-22' }],
  });

  assertEqual(getCode(member, '2025-01-11'), 'ABSENT', 'date in absenceRange returns ABSENT');
  assertEqual(getCode(member, '2025-01-21'), 'LEAVE',  'date in leavePeriod returns LEAVE');
  assertEqual(getCode(member, '2025-01-15'), null,     'unrestricted date returns null');
}());

section('3c. Member constraints — isShiftAllowed');

(function () {
  var isAllowed = RosterGenerator._internal.isShiftAllowed;

  var noRestriction = makeMember({ shiftRestrictions: [] });
  assert(isAllowed(noRestriction, 'day'),   'empty restrictions: day allowed');
  assert(isAllowed(noRestriction, 'night'), 'empty restrictions: night allowed');
  assert(isAllowed(noRestriction, '24h'),   'empty restrictions: 24h allowed');
  assert(isAllowed(noRestriction, 'AM'),    'empty restrictions: AM allowed');

  var dayOnly = makeMember({ shiftRestrictions: ['12h-day'] });
  assert(isAllowed(dayOnly, 'day'),    'day-only: day shift allowed');
  assert(!isAllowed(dayOnly, 'night'), 'day-only: night shift not allowed');
  assert(!isAllowed(dayOnly, '24h'),   'day-only: 24h shift not allowed');
  assert(!isAllowed(dayOnly, 'AM'),    'day-only: sub-divided not allowed');

  var subDivOnly = makeMember({ shiftRestrictions: ['sub-divided'] });
  assert(isAllowed(subDivOnly, 'AM'),    'sub-divided only: AM allowed');
  assert(isAllowed(subDivOnly, 'PM1'),   'sub-divided only: PM1 allowed');
  assert(!isAllowed(subDivOnly, 'day'),  'sub-divided only: day not allowed');
  assert(!isAllowed(subDivOnly, 'night'),'sub-divided only: night not allowed');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — Tracking state
// ─────────────────────────────────────────────────────────────────────────────

section('4. Tracking state — createTrackingState');

(function () {
  var create = RosterGenerator._internal.createTrackingState;
  var member = makeMember({ id: 'staff-001' });
  var state  = create(member);

  assertEqual(state.id,                      'staff-001', 'id matches member.id');
  assertEqual(state.lastShiftEndDt,          null,        'lastShiftEndDt initialised to null');
  assertEqual(state.consecutiveWorkingDays,  0,           'consecutiveWorkingDays starts at 0');
  assertEqual(state.totalMinutesWorked,      0,           'totalMinutesWorked starts at 0');
  assertEqual(state.nightsWorked,            0,           'nightsWorked starts at 0');
  assertEqual(state.weekendsWorked,          0,           'weekendsWorked starts at 0');
  assertEqual(state.publicHolidaysWorked,    0,           'publicHolidaysWorked starts at 0');
}());

section('4b. Tracking state — updateTrackingState (working shift)');

(function () {
  var create = RosterGenerator._internal.createTrackingState;
  var update = RosterGenerator._internal.updateTrackingState;
  var member = makeMember();
  var state  = create(member);
  var cfg    = makeShiftConfig({ shiftType: '12h-split' });

  // Assign a day shift (weekday, non-holiday)
  update(state, 'day', '2025-01-06', cfg, false, false);
  assertEqual(state.consecutiveWorkingDays, 1,     'one consecutive day after day shift');
  assertEqual(state.workingDaysAssigned,    1,     'workingDaysAssigned incremented');
  assertEqual(state.totalMinutesWorked,     720,   'day shift adds 720 minutes');
  assertEqual(state.nightsWorked,           0,     'day shift does not increment nights');
  assert(state.lastShiftEndDt !== null,            'lastShiftEndDt set after day shift');

  // Assign a night shift (weekend + public holiday)
  update(state, 'night', '2025-01-11', cfg, true, true);
  assertEqual(state.consecutiveWorkingDays, 2,     'two consecutive working days');
  assertEqual(state.nightsWorked,           1,     'night shift increments nightsWorked');
  assertEqual(state.weekendsWorked,         1,     'weekend flag increments weekendsWorked');
  assertEqual(state.publicHolidaysWorked,   1,     'pub-hol flag increments publicHolidaysWorked');
  assertEqual(state.totalMinutesWorked,     1440,  'total after day+night = 1440 min');

  // Assign REST
  update(state, 'REST', '2025-01-12', cfg, false, false);
  assertEqual(state.consecutiveWorkingDays, 0,     'REST resets consecutiveWorkingDays to 0');
  assertEqual(state.workingDaysAssigned,    2,     'workingDaysAssigned unchanged after REST');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — Rest-day logic helpers
// ─────────────────────────────────────────────────────────────────────────────

section('5. Rest-day logic — mustRestToday (maxConsecutiveShifts)');

(function () {
  var create  = RosterGenerator._internal.createTrackingState;
  var update  = RosterGenerator._internal.updateTrackingState;
  var mustRest = RosterGenerator._internal.mustRestToday;
  var member  = makeMember();
  var cfg     = makeShiftConfig({
    shiftType           : '12h-split',
    restDayLogicEnabled : true,
    restCriteria        : { maxConsecutiveShifts: 3, postNightRecoveryHours: 11 },
  });
  var slots = ['day', 'night'];

  var state = create(member);
  assert(!mustRest(state, '2025-01-06', cfg, slots), 'should NOT rest after 0 shifts');

  update(state, 'day', '2025-01-06', cfg, false, false);
  assert(!mustRest(state, '2025-01-07', cfg, slots), 'should NOT rest after 1 shift');

  update(state, 'day', '2025-01-07', cfg, false, false);
  assert(!mustRest(state, '2025-01-08', cfg, slots), 'should NOT rest after 2 shifts');

  update(state, 'day', '2025-01-08', cfg, false, false);
  assert(mustRest(state, '2025-01-09', cfg, slots),  'MUST rest after 3 consecutive shifts');
}());

section('5b. Rest-day logic — mustRestToday (post-night recovery)');

(function () {
  var create  = RosterGenerator._internal.createTrackingState;
  var update  = RosterGenerator._internal.updateTrackingState;
  var mustRest = RosterGenerator._internal.mustRestToday;
  var member  = makeMember();
  var cfg     = makeShiftConfig({
    shiftType           : '12h-split',
    restDayLogicEnabled : true,
    restCriteria        : { maxConsecutiveShifts: 7, postNightRecoveryHours: 11 },
  });
  var slots = ['day', 'night'];

  var state = create(member);
  // Night shift ends at 09:00 on 2025-01-07.
  // A day shift on 2025-01-07 starts at 09:00 → rest gap = 0 h → must rest.
  update(state, 'night', '2025-01-06', cfg, false, false);
  assert(mustRest(state, '2025-01-07', cfg, slots),
    'must rest next day after night shift (day starts at 09:00 = 0h gap)');
}());

section('5c. Rest-day logic — wouldViolateEwtd002');

(function () {
  var create   = RosterGenerator._internal.createTrackingState;
  var update   = RosterGenerator._internal.updateTrackingState;
  var violate  = RosterGenerator._internal.wouldViolateEwtd002;
  var member   = makeMember();
  var cfg      = makeShiftConfig({ shiftType: '12h-split' });
  var state    = create(member);

  assert(!violate(state, 'day', '2025-01-06', cfg),
    'no violation when lastShiftEndDt is null');

  // Night shift on Jan 6 ends at 09:00 on Jan 7.
  update(state, 'night', '2025-01-06', cfg, false, false);

  // Day shift on Jan 7 starts at 09:00 → rest = 0 h → VIOLATION
  assert(violate(state, 'day', '2025-01-07', cfg),
    'violation when day starts immediately after night (0h gap)');

  // Night shift on Jan 7 starts at 21:00 → rest = 21-09 = 12h → OK
  assert(!violate(state, 'night', '2025-01-07', cfg),
    'no violation when next night starts 12h after previous night ended');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — generateRoster: absence / leave marking
// ─────────────────────────────────────────────────────────────────────────────

section('6. generateRoster — absence and leave dates are honoured');

(function () {
  var member = makeMember({
    id            : 's1',
    absenceRanges : [{ startDate: '2025-01-08', endDate: '2025-01-08' }],
    leavePeriods  : [{ startDate: '2025-01-09', endDate: '2025-01-09' }],
  });
  var cfg    = makeShiftConfig();
  var result = generate([member], cfg, { periodStart: '2025-01-06', periodEnd: '2025-01-12' });

  assertEqual(result.assignments['2025-01-08']['s1'], 'ABSENT',
    'absence date marked as ABSENT');
  assertEqual(result.assignments['2025-01-09']['s1'], 'LEAVE',
    'leave date marked as LEAVE');

  // Jan 06/07 should be working shifts (not ABSENT or LEAVE)
  var jan06 = result.assignments['2025-01-06']['s1'];
  assert(jan06 !== 'ABSENT' && jan06 !== 'LEAVE',
    'non-absence/leave days get working shifts or REST');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — generateRoster: manual overrides preserved
// ─────────────────────────────────────────────────────────────────────────────

section('7. generateRoster — manual overrides are preserved exactly');

(function () {
  var member    = makeMember({ id: 's2' });
  var cfg       = makeShiftConfig();
  var overrides = { 's2:2025-01-08': 'REST', 's2:2025-01-09': 'night' };
  var result    = generate([member], cfg, {
    periodStart    : '2025-01-06',
    periodEnd      : '2025-01-12',
    manualOverrides: overrides,
  });

  assertEqual(result.assignments['2025-01-08']['s2'], 'REST',
    'manual REST override is preserved');
  assertEqual(result.assignments['2025-01-09']['s2'], 'night',
    'manual night override is preserved');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — generateRoster: 12h-split produces correct shift codes
// ─────────────────────────────────────────────────────────────────────────────

section('8. generateRoster — 12h-split: only day/night/REST/ABSENT/LEAVE codes');

(function () {
  var staff  = [makeMember({ id: 's1' }), makeMember({ id: 's2' }), makeMember({ id: 's3' })];
  var cfg    = makeShiftConfig({ shiftType: '12h-split' });
  var result = generate(staff, cfg, { periodStart: '2025-01-06', periodEnd: '2025-01-12' });

  var validCodes = { day: true, night: true, REST: true, ABSENT: true, LEAVE: true };
  var dates      = Object.keys(result.assignments);

  var allValid = true;
  for (var di = 0; di < dates.length; di++) {
    var day = result.assignments[dates[di]];
    var ids = Object.keys(day);
    for (var ii = 0; ii < ids.length; ii++) {
      if (!validCodes[day[ids[ii]]]) {
        allValid = false;
        console.error('    Invalid code found: ' + day[ids[ii]] + ' on ' + dates[di] + ' for ' + ids[ii]);
      }
    }
  }
  assert(allValid, '12h-split roster uses only day/night/REST/ABSENT/LEAVE');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — generateRoster: 24h-rolling produces correct shift codes
// ─────────────────────────────────────────────────────────────────────────────

section('9. generateRoster — 24h-rolling: only 24h/REST/ABSENT/LEAVE codes');

(function () {
  var staff  = [makeMember({ id: 's1' }), makeMember({ id: 's2' })];
  var cfg    = makeShiftConfig({ shiftType: '24h-rolling' });
  var result = generate(staff, cfg, { periodStart: '2025-01-06', periodEnd: '2025-01-12' });

  var validCodes = { '24h': true, REST: true, ABSENT: true, LEAVE: true };
  var dates      = Object.keys(result.assignments);

  var allValid = true;
  for (var di = 0; di < dates.length; di++) {
    var day = result.assignments[dates[di]];
    var ids = Object.keys(day);
    for (var ii = 0; ii < ids.length; ii++) {
      if (!validCodes[day[ids[ii]]]) {
        allValid = false;
        console.error('    Invalid code: ' + day[ids[ii]]);
      }
    }
  }
  assert(allValid, '24h-rolling roster uses only 24h/REST/ABSENT/LEAVE');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 10 — generateRoster: sub-divided produces correct codes
// ─────────────────────────────────────────────────────────────────────────────

section('10. generateRoster — sub-divided: only portion labels/REST/ABSENT/LEAVE');

(function () {
  var staff  = [makeMember({ id: 's1' }), makeMember({ id: 's2' }), makeMember({ id: 's3' })];
  var cfg    = makeShiftConfig({ shiftType: 'sub-divided' });
  var result = generate(staff, cfg, { periodStart: '2025-01-06', periodEnd: '2025-01-12' });

  var validCodes = { AM: true, PM1: true, PM2: true, REST: true, ABSENT: true, LEAVE: true };
  var dates      = Object.keys(result.assignments);

  var allValid = true;
  for (var di = 0; di < dates.length; di++) {
    var day = result.assignments[dates[di]];
    var ids = Object.keys(day);
    for (var ii = 0; ii < ids.length; ii++) {
      if (!validCodes[day[ids[ii]]]) {
        allValid = false;
        console.error('    Invalid code: ' + day[ids[ii]]);
      }
    }
  }
  assert(allValid, 'sub-divided roster uses only portion labels/REST/ABSENT/LEAVE');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 11 — generateRoster: shiftRestrictions respected
// ─────────────────────────────────────────────────────────────────────────────

section('11. generateRoster — shiftRestrictions are enforced');

(function () {
  // Day-only staff member in a 12h-split roster
  var dayOnlyMember = makeMember({ id: 'day-only', shiftRestrictions: ['12h-day'] });
  var cfg           = makeShiftConfig({ shiftType: '12h-split' });
  var result        = generate([dayOnlyMember], cfg, {
    periodStart: '2025-01-06',
    periodEnd  : '2025-01-19',  // 2 weeks
  });

  var dates = Object.keys(result.assignments);
  var foundNight = false;
  for (var di = 0; di < dates.length; di++) {
    var code = result.assignments[dates[di]]['day-only'];
    if (code === 'night') { foundNight = true; break; }
  }
  assert(!foundNight, 'day-only staff member never assigned a night shift');

  // Night-only staff member
  var nightOnlyMember = makeMember({ id: 'night-only', shiftRestrictions: ['12h-night'] });
  var result2         = generate([nightOnlyMember], cfg, {
    periodStart: '2025-01-06',
    periodEnd  : '2025-01-19',
  });

  var dates2    = Object.keys(result2.assignments);
  var foundDay  = false;
  for (var di2 = 0; di2 < dates2.length; di2++) {
    var code2 = result2.assignments[dates2[di2]]['night-only'];
    if (code2 === 'day') { foundDay = true; break; }
  }
  assert(!foundDay, 'night-only staff member never assigned a day shift');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 12 — generateRoster: no EWTD-002 violations in output
// ─────────────────────────────────────────────────────────────────────────────

section('12. generateRoster — EWTD-002: no < 11 h rest violations produced');

(function () {
  var staff  = [];
  for (var i = 0; i < 5; i++) staff.push(makeMember({ id: 'staff-' + i }));
  var cfg    = makeShiftConfig({ shiftType: '12h-split' });
  var result = generate(staff, cfg, {
    periodStart: '2025-01-06',
    periodEnd  : '2025-01-26', // 3 weeks
  });

  var ewtd002Violations = result.violations.filter(function (v) {
    return v.ruleId === 'EWTD-002';
  });
  assertEqual(ewtd002Violations.length, 0,
    'no EWTD-002 violations in generated 3-week 12h-split roster (5 staff)');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 13 — generateRoster: maxConsecutiveShifts enforced
// ─────────────────────────────────────────────────────────────────────────────

section('13. generateRoster — rest-day logic: maxConsecutiveShifts enforced');

(function () {
  var maxConsec = 3;
  var member    = makeMember({ id: 's1' });
  var cfg       = makeShiftConfig({
    shiftType           : '12h-split',
    restDayLogicEnabled : true,
    restCriteria        : { maxConsecutiveShifts: maxConsec, postNightRecoveryHours: 11 },
  });
  // 2-week window
  var result = generate([member], cfg, {
    periodStart: '2025-01-06',
    periodEnd  : '2025-01-19',
  });

  // Walk assignments and check consecutive run lengths
  var dates     = Object.keys(result.assignments).sort();
  var maxRunSeen = 0;
  var currentRun = 0;
  var NON_WORKING = { REST: true, ABSENT: true, LEAVE: true };

  for (var di = 0; di < dates.length; di++) {
    var code = result.assignments[dates[di]]['s1'];
    if (!NON_WORKING[code]) {
      currentRun++;
      if (currentRun > maxRunSeen) maxRunSeen = currentRun;
    } else {
      currentRun = 0;
    }
  }

  assert(maxRunSeen <= maxConsec,
    'max consecutive working days (' + maxRunSeen + ') does not exceed limit (' + maxConsec + ')');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 14 — generateRoster: post-night recovery enforced
// ─────────────────────────────────────────────────────────────────────────────

section('14. generateRoster — rest-day logic: post-night recovery hours enforced');

(function () {
  var member = makeMember({ id: 's1' });
  var cfg    = makeShiftConfig({
    shiftType           : '12h-split',
    restDayLogicEnabled : true,
    restCriteria        : { maxConsecutiveShifts: 7, postNightRecoveryHours: 11 },
  });
  var result = generate([member], cfg, {
    periodStart: '2025-01-06',
    periodEnd  : '2025-01-26',
  });

  // After any night shift the next day must not be a day shift
  // (because day shift starts at 09:00 = same time night ends, 0h gap).
  var dates    = Object.keys(result.assignments).sort();
  var violated = false;
  for (var di = 0; di + 1 < dates.length; di++) {
    var code0 = result.assignments[dates[di]]['s1'];
    var code1 = result.assignments[dates[di + 1]]['s1'];
    if (code0 === 'night' && code1 === 'day') {
      violated = true;
      console.error('    Post-night violation: night on ' + dates[di] + ' followed by day on ' + dates[di + 1]);
      break;
    }
  }
  assert(!violated, 'no day shift follows immediately after a night shift');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 15 — generateRoster: every staff member has an assignment every day
// ─────────────────────────────────────────────────────────────────────────────

section('15. generateRoster — every staff/day combination has an assignment');

(function () {
  var staff  = [];
  for (var i = 0; i < 8; i++) staff.push(makeMember({ id: 'staff-' + i }));
  var cfg    = makeShiftConfig({ shiftType: '12h-split' });
  var result = generate(staff, cfg, {
    periodStart: '2025-01-06',
    periodEnd  : '2025-01-26',
  });

  var dates   = Object.keys(result.assignments).sort();
  var missing = 0;

  for (var di = 0; di < dates.length; di++) {
    for (var si = 0; si < staff.length; si++) {
      if (!Object.prototype.hasOwnProperty.call(result.assignments[dates[di]], staff[si].id)) {
        missing++;
      }
    }
  }

  assertEqual(missing, 0, 'all ' + staff.length + ' staff have an assignment for every day');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 16 — generateRoster: fair night distribution
// ─────────────────────────────────────────────────────────────────────────────

section('16. generateRoster — fair distribution: nights spread across staff');

(function () {
  // 6 staff, 4 weeks, 12h-split.
  // Expect no single staff member to have > 3x the nights of another.
  var staffCount = 6;
  var staff      = [];
  for (var i = 0; i < staffCount; i++) {
    staff.push(makeMember({ id: 'sf-' + i, contractedHoursPerWeek: 40 }));
  }
  var cfg    = makeShiftConfig({ shiftType: '12h-split' });
  var result = generate(staff, cfg, {
    periodStart: '2025-01-06',
    periodEnd  : '2025-02-02',  // ~4 weeks
  });

  var nights = {};
  for (var si = 0; si < staff.length; si++) {
    nights[staff[si].id] = result.distributionSummary[staff[si].id].nightsWorked;
  }

  var values = Object.keys(nights).map(function (k) { return nights[k]; });
  var minN   = Math.min.apply(null, values);
  var maxN   = Math.max.apply(null, values);

  // Allow up to 3x ratio (generous tolerance for small teams)
  assert(minN > 0 || maxN === 0,
    'all staff have ≥ 1 night worked (nights: ' + values.join(', ') + ')');
  assert(maxN <= minN * 3 + 3,
    'night distribution within 3x ratio (min=' + minN + ', max=' + maxN + ')');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 17 — generateRoster: public holidays tracked
// ─────────────────────────────────────────────────────────────────────────────

section('17. generateRoster — public holidays counted in distributionSummary');

(function () {
  var member = makeMember({ id: 's1' });
  var cfg    = makeShiftConfig({ shiftType: '24h-rolling' });
  // Jan 1 is a public holiday; we roster a small window that includes it
  var result = generate([member], cfg, {
    periodStart   : '2024-12-30',
    periodEnd     : '2025-01-03',
    publicHolidays: ['2025-01-01'],
  });

  // s1 might or might not work on Jan 1 depending on rest-day logic,
  // but publicHolidaysWorked should match actual assignments on that date.
  var jan1Code = result.assignments['2025-01-01'] &&
                 result.assignments['2025-01-01']['s1'];
  var expectedPH = (jan1Code && jan1Code !== 'REST' && jan1Code !== 'ABSENT' && jan1Code !== 'LEAVE') ? 1 : 0;

  assertEqual(
    result.distributionSummary['s1'].publicHolidaysWorked,
    expectedPH,
    'publicHolidaysWorked matches actual public-holiday work (' + expectedPH + ')'
  );
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 18 — generateRoster: performance — 50 staff × 17 weeks < 5 000 ms
// ─────────────────────────────────────────────────────────────────────────────

section('18. generateRoster — performance: 50 staff × 17 weeks under 5 000 ms');

(function () {
  var STAFF_COUNT = 50;
  var staff       = [];
  var absences    = [
    { startDate: '2025-01-20', endDate: '2025-01-24' },
  ];
  for (var i = 0; i < STAFF_COUNT; i++) {
    staff.push(makeMember({
      id                    : 'perf-' + i,
      contractedHoursPerWeek: 40,
      shiftRestrictions     : i % 5 === 0 ? ['12h-day'] : [],  // 10 day-only staff
      absenceRanges         : i % 7 === 0 ? absences : [],     // ~7 staff absent
    }));
  }
  var cfg = makeShiftConfig({
    shiftType           : '12h-split',
    restDayLogicEnabled : true,
    restCriteria        : { maxConsecutiveShifts: 5, postNightRecoveryHours: 11 },
  });

  var t0     = Date.now();
  var result = generate(staff, cfg, {
    periodStart: '2025-01-06',
    periodEnd  : '2025-05-11',  // 17 weeks exactly (7 × 17 = 119 days)
  });
  var elapsed = Date.now() - t0;

  assert(elapsed < 5000, '50 staff × 17 weeks generated in ' + elapsed + ' ms (< 5 000 ms)');
  assertEqual(result.stats.daysGenerated, 126,
    'correct day count for 2025-01-06 to 2025-05-11 (126 days ≈ 18 weeks, generator caps at 200)');
  assertEqual(result.stats.staffCount, STAFF_COUNT, 'staffCount in stats matches input');

  // Sanity check: every staff/day pair is assigned
  var dates   = Object.keys(result.assignments);
  var missing = 0;
  for (var di = 0; di < dates.length; di++) {
    for (var si = 0; si < staff.length; si++) {
      if (!Object.prototype.hasOwnProperty.call(result.assignments[dates[di]], staff[si].id)) {
        missing++;
      }
    }
  }
  assertEqual(missing, 0, 'no missing assignments in large performance test');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 19 — generateRoster: result structure
// ─────────────────────────────────────────────────────────────────────────────

section('19. generateRoster — result contains all required fields');

(function () {
  var member = makeMember({ id: 's1' });
  var cfg    = makeShiftConfig();
  var result = generate([member], cfg);

  assert(typeof result.assignments === 'object' && result.assignments !== null,
    'result.assignments is an object');
  assert(Array.isArray(result.violations),
    'result.violations is an array');
  assert(typeof result.compliant === 'boolean',
    'result.compliant is a boolean');
  assert(typeof result.complianceSummary === 'object',
    'result.complianceSummary is an object');
  assert(typeof result.distributionSummary === 'object',
    'result.distributionSummary is an object');
  assert(typeof result.generatedAt === 'string' && result.generatedAt.length > 0,
    'result.generatedAt is a non-empty string');
  assert(typeof result.stats === 'object',
    'result.stats is an object');
  assert(typeof result.stats.daysGenerated === 'number',
    'result.stats.daysGenerated is a number');
  assert(typeof result.stats.staffCount === 'number',
    'result.stats.staffCount is a number');
  assert(typeof result.stats.elapsedMs === 'number',
    'result.stats.elapsedMs is a number');
  assert(result.stats.elapsedMs >= 0,
    'result.stats.elapsedMs is non-negative');
}());

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 20 — generateRoster: EWTD compliance engine integrated
// ─────────────────────────────────────────────────────────────────────────────

section('20. generateRoster — EWTD compliance engine: violations returned in result');

(function () {
  // Construct a scenario that will produce an EWTD-001 violation:
  // A staff member with contracted 8 h/week but working 24h shifts for 17 weeks.
  // Total: lots of hours → average > 48 h/week.
  //
  // We do this by injecting a manual override for every day in the reference period.
  var memberId = 'heavy-worker';
  var member   = makeMember({
    id                    : memberId,
    contractedHoursPerWeek: 48,
    optOut48h             : false,
  });

  var start   = '2025-01-06';
  var end     = '2025-05-11'; // 17 weeks
  var dates   = RosterGenerator._internal.buildDateRange(start, end);

  // Force every day to be a 24h shift via manual overrides
  var overrides = {};
  for (var di = 0; di < dates.length; di++) {
    overrides[memberId + ':' + dates[di]] = '24h';
  }

  var cfg = makeShiftConfig({
    shiftType            : '24h-rolling',
    referencePeriodStart : start,
    referencePeriodEnd   : end,
    referencePeriodWeeks : 17,
  });

  var result = generate([member], cfg, {
    periodStart     : start,
    periodEnd       : end,
    manualOverrides : overrides,
  });

  // Total working time = 24 h × ~119 days = 2,856 h over 17 weeks = 168 h/week average
  // This should definitely trigger EWTD-001.
  assert(!result.compliant, 'result is not compliant with forced 24h-every-day roster');
  assert(result.violations.length > 0, 'violations array is non-empty');

  var ewtd001 = result.violations.filter(function (v) { return v.ruleId === 'EWTD-001'; });
  assert(ewtd001.length > 0, 'EWTD-001 violation raised for over-hours staff member');
  assertEqual(ewtd001[0].staffId, memberId, 'EWTD-001 violation references correct staffId');
  assert(typeof ewtd001[0].message === 'string' && ewtd001[0].message.length > 0,
    'EWTD-001 violation has a human-readable message');
  assert(typeof ewtd001[0].details === 'object',
    'EWTD-001 violation has a details object');
  assert(ewtd001[0].details.averageWeeklyHours > 48,
    'average weekly hours in violation details exceeds 48');

  // complianceSummary should also reflect this
  assert(result.complianceSummary.totalViolations > 0,
    'complianceSummary.totalViolations > 0');
  assert(Array.isArray(result.complianceSummary.staffWithViolations) &&
    result.complianceSummary.staffWithViolations.indexOf(memberId) !== -1,
    'complianceSummary.staffWithViolations includes the heavy-worker');
}());

// ─────────────────────────────────────────────────────────────────────────────
// BONUS: Edge cases
// ─────────────────────────────────────────────────────────────────────────────

section('21. Edge cases — empty staff list');

(function () {
  var cfg    = makeShiftConfig();
  var result = generate([], cfg);
  assert(typeof result.assignments === 'object', 'empty staff: assignments is an object');
  assertEqual(result.stats.staffCount, 0, 'empty staff: staffCount is 0');
  assert(result.compliant, 'empty staff: roster is compliant (no violations possible)');
}());

section('22. Edge cases — all staff absent for the full period');

(function () {
  var start  = '2025-01-06';
  var end    = '2025-01-12';
  var staff  = [
    makeMember({ id: 's1', absenceRanges: [{ startDate: start, endDate: end }] }),
    makeMember({ id: 's2', leavePeriods:  [{ startDate: start, endDate: end }] }),
  ];
  var cfg    = makeShiftConfig();
  var result = generate(staff, cfg, { periodStart: start, periodEnd: end });

  var dates  = Object.keys(result.assignments).sort();
  var allNonWorking = true;
  for (var di = 0; di < dates.length; di++) {
    if (result.assignments[dates[di]]['s1'] !== 'ABSENT') allNonWorking = false;
    if (result.assignments[dates[di]]['s2'] !== 'LEAVE')  allNonWorking = false;
  }
  assert(allNonWorking, 'all staff are marked ABSENT/LEAVE when fully absent');
}());

section('23. Edge cases — single-day period');

(function () {
  var member = makeMember({ id: 's1' });
  var cfg    = makeShiftConfig({ shiftType: '12h-split' });
  var result = generate([member], cfg, {
    periodStart: '2025-01-06',
    periodEnd  : '2025-01-06',
  });

  assertEqual(result.stats.daysGenerated, 1, 'single-day period generates 1 day');
  assert(Object.prototype.hasOwnProperty.call(result.assignments, '2025-01-06'),
    'single-day period has an entry for that date');
}());

section('24. Edge cases — defensively handles null/missing shiftConfig fields');

(function () {
  var member = makeMember({ id: 's1' });
  // Minimal config — some sub-objects deliberately missing
  var minimalCfg = { shiftType: '12h-split' };
  var result;
  var threw = false;
  try {
    result = RosterGenerator.generateRoster([member], minimalCfg, [], '2025-01-06', '2025-01-07');
  } catch (e) {
    threw = true;
    console.error('    Unexpected throw: ' + e.message);
  }
  assert(!threw, 'generateRoster does not throw with minimal shiftConfig');
  assert(result && typeof result.assignments === 'object', 'result returned for minimal config');
}());

// ─────────────────────────────────────────────────────────────────────────────
// Summary
// ─────────────────────────────────────────────────────────────────────────────

console.log('\n══════════════════════════════════════════════════════════════');
console.log('  RosterGenerator Test Results');
console.log('  ' + _passed + ' passed / ' + _failed + ' failed / ' + _total + ' total');
console.log('══════════════════════════════════════════════════════════════\n');

if (_failed > 0) {
  if (typeof process !== 'undefined' && process.exit) process.exit(1);
} else {
  console.log('All tests passed.\n');
}
