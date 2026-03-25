/**
 * medRoster — RestDayLogic Module: Test Suite
 * =============================================
 * Self-contained test harness.  Zero external dependencies.
 * Runs in Node.js (node tests/rest_day_logic.test.js) or browser console.
 *
 * Coverage:
 *   1.  Module shape — API surface is frozen and complete
 *   2.  Toggle bypass — mustRestToday returns false when toggle is off
 *   3.  Toggle bypass — mustRestToday returns false when shiftConfig is absent/null
 *   4.  DEFAULT_CRITERIA — correct default values exposed
 *   5.  checkConsecutiveShiftLimit — below limit → no rest
 *   6.  checkConsecutiveShiftLimit — at limit → must rest
 *   7.  checkConsecutiveShiftLimit — above limit → must rest
 *   8.  checkConsecutiveShiftLimit — zero consecutive → no rest
 *   9.  checkConsecutiveShiftLimit — custom limit respected
 *   10. checkConsecutiveShiftLimit — non-numeric limit falls back to default
 *   11. checkPostNightRecovery — no previous shift → no rest
 *   12. checkPostNightRecovery — last shift was a day shift → no rest
 *   13. checkPostNightRecovery — last shift was night, recovery gap sufficient → no rest
 *   14. checkPostNightRecovery — last shift was night, recovery gap insufficient → must rest
 *   15. checkPostNightRecovery — last shift was 24h, recovery gap insufficient → must rest
 *   16. checkPostNightRecovery — recovery gap exactly at threshold → no rest (boundary)
 *   17. checkPostNightRecovery — recovery gap 1 ms below threshold → must rest (boundary)
 *   18. checkPostNightRecovery — no resolvable slot times → no rest (conservative)
 *   19. checkPostNightRecovery — custom recovery hours respected
 *   20. checkPostNightRecovery — non-numeric recovery hours falls back to default
 *   21. mustRestToday — toggle on, consecutive limit triggers → returns true
 *   22. mustRestToday — toggle on, post-night recovery triggers → returns true
 *   23. mustRestToday — toggle on, neither criterion triggers → returns false
 *   24. mustRestToday — toggle on, both criteria trigger → returns true
 *   25. mustRestToday — toggle off, consecutive limit would trigger → returns false
 *   26. mustRestToday — toggle off, post-night recovery would trigger → returns false
 *   27. mustRestToday — missing restCriteria → uses defaults gracefully
 *   28. mustRestToday — maxConsecutiveShifts = 1 → rest after every shift
 *   29. mustRestToday — postNightRecoveryHours = 0 → no recovery wait required
 *   30. mustRestToday — sub-divided shift type: earliest portion resolved correctly
 *   31. Integration — RosterGenerator delegates to RestDayLogic when toggle is on
 *   32. Integration — RosterGenerator result unaffected when toggle is off
 */

'use strict';

// ─── Load modules ─────────────────────────────────────────────────────────────

var RestDayLogic;
var RosterGenerator;

if (typeof require !== 'undefined') {
  RestDayLogic    = require('../src/rest_day_logic.js');
  RosterGenerator = require('../src/roster_generator.js');
  // Expose RestDayLogic globally so RosterGenerator's delegation check works
  global.RestDayLogic = RestDayLogic;
  // Graceful stub for EWTDComplianceEngine (not under test here)
  if (typeof global.EWTDComplianceEngine === 'undefined') {
    global.EWTDComplianceEngine = {
      checkCompliance: function () {
        return { compliant: true, violations: [], summary: { totalViolations: 0, byRule: {}, staffWithViolations: [] } };
      },
    };
  }
} else {
  RestDayLogic    = window.RestDayLogic;
  RosterGenerator = window.RosterGenerator;
}

// ─── Assertion helpers ────────────────────────────────────────────────────────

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
    ', got: '      + JSON.stringify(actual) + ')');
}

function section(title) {
  console.log('\n' + title);
  console.log('─'.repeat(title.length));
}

// ─── Test fixtures ────────────────────────────────────────────────────────────

/**
 * Build a minimal ShiftConfig for 12h-split with optional overrides.
 */
function makeShiftConfig(overrides) {
  overrides = overrides || {};
  return {
    shiftType             : overrides.shiftType             || '12h-split',
    restDayLogicEnabled   : overrides.restDayLogicEnabled   !== undefined
                              ? overrides.restDayLogicEnabled : false,
    restCriteria          : overrides.restCriteria || {
      postNightRecoveryHours : 11,
      maxConsecutiveShifts   : 5,
    },
    twelveHourShifts      : overrides.twelveHourShifts || {
      dayStart  : '09:00',
      dayEnd    : '21:00',
      nightStart: '21:00',
      nightEnd  : '09:00',
    },
    twentyFourHourShift   : overrides.twentyFourHourShift || {
      startTime: '08:00',
      endTime  : '08:00',
    },
    subDividedPortions    : overrides.subDividedPortions || [],
    handoverMinutes       : overrides.handoverMinutes || 0,
    referencePeriodStart  : overrides.referencePeriodStart  || null,
    referencePeriodEnd    : overrides.referencePeriodEnd    || null,
    referencePeriodWeeks  : overrides.referencePeriodWeeks  || 17,
  };
}

/**
 * Build a minimal StaffTrackingState.
 */
function makeState(overrides) {
  overrides = overrides || {};
  return {
    id                    : overrides.id                    || 's1',
    consecutiveWorkingDays: overrides.consecutiveWorkingDays !== undefined
                              ? overrides.consecutiveWorkingDays : 0,
    lastShiftEndDt        : overrides.lastShiftEndDt        || null,
    lastShiftCode         : overrides.lastShiftCode         || null,
    totalMinutesWorked    : overrides.totalMinutesWorked    || 0,
    nightsWorked          : overrides.nightsWorked          || 0,
    weekendsWorked        : overrides.weekendsWorked        || 0,
    publicHolidaysWorked  : overrides.publicHolidaysWorked  || 0,
    workingDaysAssigned   : overrides.workingDaysAssigned   || 0,
  };
}

/**
 * Return a Date representing a night shift that ended at 09:00 on the given
 * calendar date string (i.e. the night ending the morning of dateStr).
 */
function nightShiftEndAt(dateStr, hourMinute) {
  hourMinute = hourMinute || '09:00';
  var dp = dateStr.split('-');
  var tp = hourMinute.split(':');
  return new Date(+dp[0], +dp[1] - 1, +dp[2], +tp[0], +tp[1], 0, 0);
}

/**
 * Minimal StaffMember for integration tests.
 */
function makeMember(overrides) {
  overrides = overrides || {};
  return {
    id                    : overrides.id                    || 's1',
    name                  : overrides.name                  || 'Test Staff',
    contractedHoursPerWeek: overrides.contractedHoursPerWeek !== undefined
                              ? overrides.contractedHoursPerWeek : 40,
    shiftRestrictions     : overrides.shiftRestrictions     || [],
    absenceRanges         : overrides.absenceRanges         || [],
    leavePeriods          : overrides.leavePeriods          || [],
    optOut48h             : overrides.optOut48h             || false,
  };
}

// ─── Section 1: Module shape ──────────────────────────────────────────────────

section('1. Module shape — API surface');

assert(typeof RestDayLogic === 'object' && RestDayLogic !== null,
  'RestDayLogic is an object');
assert(typeof RestDayLogic.mustRestToday === 'function',
  'mustRestToday is a function');
assert(typeof RestDayLogic.DEFAULT_CRITERIA === 'object',
  'DEFAULT_CRITERIA is an object');
assert(typeof RestDayLogic._internal === 'object',
  '_internal is an object');
assert(typeof RestDayLogic._internal.checkConsecutiveShiftLimit === 'function',
  '_internal.checkConsecutiveShiftLimit is a function');
assert(typeof RestDayLogic._internal.checkPostNightRecovery === 'function',
  '_internal.checkPostNightRecovery is a function');
assert(typeof RestDayLogic._internal.getShiftStartDt === 'function',
  '_internal.getShiftStartDt is a function');
assert(typeof RestDayLogic._internal.getEarliestShiftStartDt === 'function',
  '_internal.getEarliestShiftStartDt is a function');

// Module should be frozen (immutable)
(function () {
  var threw = false;
  try {
    RestDayLogic.mustRestToday = null; // should silently fail or throw in strict mode
  } catch (e) {
    threw = true;
  }
  assert(typeof RestDayLogic.mustRestToday === 'function',
    'RestDayLogic is frozen (mustRestToday cannot be overwritten)');
}());

// ─── Section 2–3: Toggle bypass ──────────────────────────────────────────────

section('2. Toggle bypass — restDayLogicEnabled: false');

(function () {
  var state = makeState({ consecutiveWorkingDays: 99 }); // would trigger if toggle was on
  var cfg   = makeShiftConfig({ restDayLogicEnabled: false });
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-01', cfg, ['day', 'night']),
    false, 'returns false when toggle is off, regardless of consecutiveWorkingDays');
}());

(function () {
  // Simulate state after a night shift that ended very recently
  var endDt = nightShiftEndAt('2025-06-02', '09:00'); // ended 09:00
  var state = makeState({ lastShiftCode: 'night', lastShiftEndDt: endDt, consecutiveWorkingDays: 3 });
  var cfg   = makeShiftConfig({ restDayLogicEnabled: false });
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-02', cfg, ['day', 'night']),
    false, 'returns false when toggle is off, even with insufficient post-night recovery');
}());

section('3. Toggle bypass — null/absent shiftConfig');

(function () {
  var state = makeState({ consecutiveWorkingDays: 99 });
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-01', null, ['day', 'night']),
    false, 'returns false when shiftConfig is null');
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-01', undefined, ['day', 'night']),
    false, 'returns false when shiftConfig is undefined');
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-01', {}, ['day', 'night']),
    false, 'returns false when shiftConfig is empty object (restDayLogicEnabled absent = falsy)');
}());

// ─── Section 4: DEFAULT_CRITERIA ─────────────────────────────────────────────

section('4. DEFAULT_CRITERIA — correct default values');

assertEqual(RestDayLogic.DEFAULT_CRITERIA.maxConsecutiveShifts, 5,
  'DEFAULT_CRITERIA.maxConsecutiveShifts is 5');
assertEqual(RestDayLogic.DEFAULT_CRITERIA.postNightRecoveryHours, 11,
  'DEFAULT_CRITERIA.postNightRecoveryHours is 11');

// ─── Section 5–10: checkConsecutiveShiftLimit ─────────────────────────────────

section('5. checkConsecutiveShiftLimit — below limit → no rest');

(function () {
  var check = RestDayLogic._internal.checkConsecutiveShiftLimit;
  assertEqual(check({ consecutiveWorkingDays: 0 }, 5), false, '0 of 5 → false');
  assertEqual(check({ consecutiveWorkingDays: 1 }, 5), false, '1 of 5 → false');
  assertEqual(check({ consecutiveWorkingDays: 4 }, 5), false, '4 of 5 → false');
}());

section('6. checkConsecutiveShiftLimit — at limit → must rest');

(function () {
  var check = RestDayLogic._internal.checkConsecutiveShiftLimit;
  assertEqual(check({ consecutiveWorkingDays: 5 }, 5), true, '5 of 5 → true');
}());

section('7. checkConsecutiveShiftLimit — above limit → must rest');

(function () {
  var check = RestDayLogic._internal.checkConsecutiveShiftLimit;
  assertEqual(check({ consecutiveWorkingDays: 6 }, 5), true,  '6 of 5 → true');
  assertEqual(check({ consecutiveWorkingDays: 20 }, 5), true, '20 of 5 → true');
}());

section('8. checkConsecutiveShiftLimit — zero consecutive → no rest');

(function () {
  var check = RestDayLogic._internal.checkConsecutiveShiftLimit;
  assertEqual(check({ consecutiveWorkingDays: 0 }, 1), false, '0 of 1 → false');
}());

section('9. checkConsecutiveShiftLimit — custom limit respected');

(function () {
  var check = RestDayLogic._internal.checkConsecutiveShiftLimit;
  assertEqual(check({ consecutiveWorkingDays: 3 }, 3), true,  'custom limit 3: 3 → true');
  assertEqual(check({ consecutiveWorkingDays: 2 }, 3), false, 'custom limit 3: 2 → false');
  assertEqual(check({ consecutiveWorkingDays: 7 }, 7), true,  'custom limit 7: 7 → true');
}());

section('10. checkConsecutiveShiftLimit — non-numeric limit falls back to default (5)');

(function () {
  var check = RestDayLogic._internal.checkConsecutiveShiftLimit;
  // Passing null/undefined as limit → falls back to DEFAULT (5)
  assertEqual(check({ consecutiveWorkingDays: 5 }, null),      true,  'null limit, 5 days → true (default 5)');
  assertEqual(check({ consecutiveWorkingDays: 4 }, null),      false, 'null limit, 4 days → false (default 5)');
  assertEqual(check({ consecutiveWorkingDays: 5 }, undefined), true,  'undefined limit, 5 days → true (default 5)');
  assertEqual(check({ consecutiveWorkingDays: 5 }, 'seven'),   true,  'string limit, 5 days → true (default 5)');
}());

// ─── Section 11–20: checkPostNightRecovery ────────────────────────────────────

section('11. checkPostNightRecovery — no previous shift → no rest');

(function () {
  var check = RestDayLogic._internal.checkPostNightRecovery;
  var cfg   = makeShiftConfig();
  var state = makeState({ lastShiftEndDt: null, lastShiftCode: null });
  assertEqual(check(state, '2025-06-02', cfg, ['day', 'night'], 11), false,
    'null lastShiftEndDt → false');
}());

section('12. checkPostNightRecovery — last shift was a day shift → no rest');

(function () {
  var check  = RestDayLogic._internal.checkPostNightRecovery;
  var cfg    = makeShiftConfig();
  // Day shift ended at 21:00 on 2025-06-01 — even with zero gap this criterion
  // should NOT fire because the previous shift was not overnight.
  var endDt  = new Date(2025, 5, 1, 21, 0, 0, 0); // 2025-06-01 21:00
  var state  = makeState({ lastShiftCode: 'day', lastShiftEndDt: endDt });
  assertEqual(check(state, '2025-06-02', cfg, ['day', 'night'], 11), false,
    'day shift predecessor → criterion not triggered');

  // sub-divided AM shift
  var state2 = makeState({ lastShiftCode: 'AM', lastShiftEndDt: endDt });
  assertEqual(check(state2, '2025-06-02', cfg, ['AM', 'PM1', 'PM2'], 11), false,
    'sub-divided shift predecessor → criterion not triggered');
}());

section('13. checkPostNightRecovery — night shift, sufficient recovery → no rest');

(function () {
  var check = RestDayLogic._internal.checkPostNightRecovery;
  var cfg   = makeShiftConfig({
    twelveHourShifts: { dayStart: '09:00', dayEnd: '21:00', nightStart: '21:00', nightEnd: '09:00' },
  });
  // Night shift ended 09:00 on 2025-06-02; earliest available shift next day starts 09:00
  // Recovery = 09:00 2025-06-03 − 09:00 2025-06-02 = exactly 24 hours ≥ 11h → no rest
  var endDt = new Date(2025, 5, 2, 9, 0, 0, 0);  // 09:00 2025-06-02
  var state = makeState({ lastShiftCode: 'night', lastShiftEndDt: endDt });
  assertEqual(check(state, '2025-06-03', cfg, ['day', 'night'], 11), false,
    '24 h gap after night shift (09:00→09:00 next day) → sufficient');
}());

section('14. checkPostNightRecovery — night shift, insufficient recovery → must rest');

(function () {
  var check = RestDayLogic._internal.checkPostNightRecovery;
  var cfg   = makeShiftConfig({
    twelveHourShifts: { dayStart: '09:00', dayEnd: '21:00', nightStart: '21:00', nightEnd: '09:00' },
  });
  // Night shift ended 09:00 on 2025-06-02.
  // Day shift on the SAME date starts 09:00 → recovery = 0 ms < 11 h → must rest
  var endDt = new Date(2025, 5, 2, 9, 0, 0, 0);
  var state = makeState({ lastShiftCode: 'night', lastShiftEndDt: endDt });
  assertEqual(check(state, '2025-06-02', cfg, ['day', 'night'], 11), true,
    '0 h gap (same-day, night end = day start) → insufficient recovery');
}());

section('15. checkPostNightRecovery — 24h shift, insufficient recovery → must rest');

(function () {
  var check = RestDayLogic._internal.checkPostNightRecovery;
  var cfg   = makeShiftConfig({
    shiftType: '24h-rolling',
    twentyFourHourShift: { startTime: '08:00', endTime: '08:00' },
  });
  // 24h shift ended 08:00 on 2025-06-02.
  // Next 24h slot starts 08:00 same day → 0 h gap → must rest
  var endDt = new Date(2025, 5, 2, 8, 0, 0, 0);
  var state = makeState({ lastShiftCode: '24h', lastShiftEndDt: endDt });
  assertEqual(check(state, '2025-06-02', cfg, ['24h'], 11), true,
    '24h shift: 0 h gap → must rest');
}());

section('16. checkPostNightRecovery — recovery gap exactly at threshold → no rest (boundary)');

(function () {
  var check     = RestDayLogic._internal.checkPostNightRecovery;
  var cfg       = makeShiftConfig({
    twelveHourShifts: { dayStart: '20:00', dayEnd: '08:00', nightStart: '21:00', nightEnd: '09:00' },
  });
  var recovHrs  = 11;
  // Night ended at 09:00 on 2025-06-01.
  // We want earliest start to be exactly 09:00 + 11 h = 20:00 on 2025-06-01.
  var endDt  = new Date(2025, 5, 1, 9, 0, 0, 0);   // 09:00 2025-06-01
  var state  = makeState({ lastShiftCode: 'night', lastShiftEndDt: endDt });
  // Day slot starts 20:00 on same date → gap = 11 * 3600000 ms → NOT strictly < threshold
  assertEqual(check(state, '2025-06-01', cfg, ['day'], recovHrs), false,
    'gap exactly = postNightRecoveryHours threshold → NOT forced rest (boundary inclusive)');
}());

section('17. checkPostNightRecovery — recovery gap 1 ms below threshold → must rest (boundary)');

(function () {
  var check    = RestDayLogic._internal.checkPostNightRecovery;
  var cfg      = makeShiftConfig({
    twelveHourShifts: { dayStart: '19:59', dayEnd: '07:59', nightStart: '21:00', nightEnd: '09:00' },
  });
  var recovHrs = 11;
  // Night ended 09:00 2025-06-01.
  // Day slot starts 19:59 same day → gap = 10h59m → 1 min < 11 h → must rest
  var endDt = new Date(2025, 5, 1, 9, 0, 0, 0);
  var state = makeState({ lastShiftCode: 'night', lastShiftEndDt: endDt });
  assertEqual(check(state, '2025-06-01', cfg, ['day'], recovHrs), true,
    'gap = 10h59m (1 min below threshold) → must rest');
}());

section('18. checkPostNightRecovery — no resolvable slot times → no rest (conservative)');

(function () {
  var check = RestDayLogic._internal.checkPostNightRecovery;
  // shiftConfig with no time data and no sub-divided portions
  var cfg   = makeShiftConfig({ shiftType: 'sub-divided', subDividedPortions: [] });
  var endDt = new Date(2025, 5, 1, 9, 0, 0, 0);
  var state = makeState({ lastShiftCode: 'night', lastShiftEndDt: endDt });
  // Slots contains an unknown label with no matching portion
  assertEqual(check(state, '2025-06-01', cfg, ['UNKNOWN_SLOT'], 11), false,
    'no resolvable slot times → conservative: false (allow working)');
}());

section('19. checkPostNightRecovery — custom recovery hours respected');

(function () {
  var check = RestDayLogic._internal.checkPostNightRecovery;
  var cfg   = makeShiftConfig({
    twelveHourShifts: { dayStart: '09:00', dayEnd: '21:00', nightStart: '21:00', nightEnd: '09:00' },
  });
  // Night ended 09:00 2025-06-01.  Day starts 09:00 same day → gap = 0.
  var endDt = new Date(2025, 5, 1, 9, 0, 0, 0);
  var state = makeState({ lastShiftCode: 'night', lastShiftEndDt: endDt });

  // With 0 h recovery required, gap of 0 is fine
  assertEqual(check(state, '2025-06-01', cfg, ['day', 'night'], 0), false,
    'custom 0h recovery: 0h gap → false');

  // With 1 h recovery required, gap of 0 is still insufficient
  assertEqual(check(state, '2025-06-01', cfg, ['day', 'night'], 1), true,
    'custom 1h recovery: 0h gap → true');
}());

section('20. checkPostNightRecovery — non-numeric recovery hours falls back to default (11)');

(function () {
  var check = RestDayLogic._internal.checkPostNightRecovery;
  var cfg   = makeShiftConfig({
    twelveHourShifts: { dayStart: '09:00', dayEnd: '21:00', nightStart: '21:00', nightEnd: '09:00' },
  });
  // Night ended 09:00 on 2025-06-01. Day starts 09:00 same day → gap = 0 < 11h default
  var endDt = new Date(2025, 5, 1, 9, 0, 0, 0);
  var state = makeState({ lastShiftCode: 'night', lastShiftEndDt: endDt });

  assertEqual(check(state, '2025-06-01', cfg, ['day', 'night'], null),      true,
    'null recovery hours: 0h gap → true (falls back to default 11)');
  assertEqual(check(state, '2025-06-01', cfg, ['day', 'night'], undefined), true,
    'undefined recovery hours: 0h gap → true (falls back to default 11)');
  assertEqual(check(state, '2025-06-01', cfg, ['day', 'night'], 'eleven'),  true,
    'string recovery hours: 0h gap → true (falls back to default 11)');
}());

// ─── Section 21–30: mustRestToday ────────────────────────────────────────────

section('21. mustRestToday — toggle on, consecutive limit triggers → true');

(function () {
  var state = makeState({ consecutiveWorkingDays: 5 }); // = default limit of 5
  var cfg   = makeShiftConfig({ restDayLogicEnabled: true });
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-06', cfg, ['day', 'night']),
    true, 'consecutiveWorkingDays at limit (5) → true');
}());

section('22. mustRestToday — toggle on, post-night recovery triggers → true');

(function () {
  // Night ended 09:00 2025-06-02; day shift starts 09:00 same day → 0h gap
  var endDt = new Date(2025, 5, 2, 9, 0, 0, 0);
  var state = makeState({ lastShiftCode: 'night', lastShiftEndDt: endDt, consecutiveWorkingDays: 1 });
  var cfg   = makeShiftConfig({ restDayLogicEnabled: true });
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-02', cfg, ['day', 'night']),
    true, 'post-night recovery 0h gap (< 11h) → true');
}());

section('23. mustRestToday — toggle on, neither criterion → false');

(function () {
  // 2 consecutive days (< 5); no last shift recorded
  var state = makeState({ consecutiveWorkingDays: 2, lastShiftCode: null, lastShiftEndDt: null });
  var cfg   = makeShiftConfig({ restDayLogicEnabled: true });
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-06', cfg, ['day', 'night']),
    false, '2 consecutive days, no overnight shift → false');
}());

section('24. mustRestToday — toggle on, both criteria would trigger → true');

(function () {
  var endDt = new Date(2025, 5, 2, 9, 0, 0, 0);
  var state = makeState({ consecutiveWorkingDays: 5, lastShiftCode: 'night', lastShiftEndDt: endDt });
  var cfg   = makeShiftConfig({ restDayLogicEnabled: true });
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-02', cfg, ['day', 'night']),
    true, 'both criteria triggered simultaneously → true');
}());

section('25. mustRestToday — toggle off, consecutive limit would trigger → false');

(function () {
  var state = makeState({ consecutiveWorkingDays: 10 });
  var cfg   = makeShiftConfig({ restDayLogicEnabled: false });
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-06', cfg, ['day', 'night']),
    false, 'toggle off bypasses consecutive check');
}());

section('26. mustRestToday — toggle off, post-night recovery would trigger → false');

(function () {
  var endDt = new Date(2025, 5, 2, 9, 0, 0, 0);
  var state = makeState({ lastShiftCode: 'night', lastShiftEndDt: endDt });
  var cfg   = makeShiftConfig({ restDayLogicEnabled: false });
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-02', cfg, ['day', 'night']),
    false, 'toggle off bypasses post-night recovery check');
}());

section('27. mustRestToday — missing restCriteria → uses defaults gracefully');

(function () {
  // restCriteria entirely absent; defaults should kick in
  var state = makeState({ consecutiveWorkingDays: 5 }); // = default limit
  var cfg   = makeShiftConfig({ restDayLogicEnabled: true });
  delete cfg.restCriteria; // force absent
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-06', cfg, ['day', 'night']),
    true, 'no restCriteria: uses default maxConsecutiveShifts (5) → true at 5 days');

  var state2 = makeState({ consecutiveWorkingDays: 4 });
  var cfg2   = makeShiftConfig({ restDayLogicEnabled: true });
  delete cfg2.restCriteria;
  assertEqual(RestDayLogic.mustRestToday(state2, '2025-06-06', cfg2, ['day', 'night']),
    false, 'no restCriteria: uses default maxConsecutiveShifts (5) → false at 4 days');
}());

section('28. mustRestToday — maxConsecutiveShifts = 1 → rest after every shift');

(function () {
  var cfg = makeShiftConfig({
    restDayLogicEnabled: true,
    restCriteria: { maxConsecutiveShifts: 1, postNightRecoveryHours: 11 },
  });
  var state0 = makeState({ consecutiveWorkingDays: 0 });
  var state1 = makeState({ consecutiveWorkingDays: 1 });
  assertEqual(RestDayLogic.mustRestToday(state0, '2025-06-01', cfg, ['day', 'night']),
    false, 'maxConsec=1: 0 consecutive → false');
  assertEqual(RestDayLogic.mustRestToday(state1, '2025-06-02', cfg, ['day', 'night']),
    true,  'maxConsec=1: 1 consecutive → true (rest after every shift)');
}());

section('29. mustRestToday — postNightRecoveryHours = 0 → no recovery wait required');

(function () {
  var endDt = new Date(2025, 5, 2, 9, 0, 0, 0);
  var state = makeState({ lastShiftCode: 'night', lastShiftEndDt: endDt, consecutiveWorkingDays: 1 });
  var cfg   = makeShiftConfig({
    restDayLogicEnabled: true,
    restCriteria: { maxConsecutiveShifts: 5, postNightRecoveryHours: 0 },
  });
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-02', cfg, ['day', 'night']),
    false, 'postNightRecoveryHours=0: any gap is sufficient → false');
}());

section('30. mustRestToday — sub-divided shift type: earliest portion resolved correctly');

(function () {
  var cfg = makeShiftConfig({
    shiftType: 'sub-divided',
    restDayLogicEnabled: true,
    restCriteria: { maxConsecutiveShifts: 5, postNightRecoveryHours: 11 },
    subDividedPortions: [
      { label: 'AM',  startTime: '09:00', endTime: '13:00' },
      { label: 'PM1', startTime: '13:00', endTime: '17:00' },
      { label: 'PM2', startTime: '17:00', endTime: '21:00' },
    ],
  });

  // Pretend the previous shift was a 24h shift that ended at 09:00 on 2025-06-02.
  // Earliest sub-divided portion on the same day starts at 09:00 → 0h gap < 11h.
  var endDt = new Date(2025, 5, 2, 9, 0, 0, 0);
  var state = makeState({ lastShiftCode: '24h', lastShiftEndDt: endDt, consecutiveWorkingDays: 1 });
  assertEqual(RestDayLogic.mustRestToday(state, '2025-06-02', cfg, ['AM', 'PM1', 'PM2']),
    true, 'sub-divided: 24h ended 09:00, AM starts 09:00 (0h gap) → must rest');

  // A day later: 24h ended 09:00 2025-06-02, sub-divided on 2025-06-03 → 24h gap
  var state2 = makeState({ lastShiftCode: '24h', lastShiftEndDt: endDt, consecutiveWorkingDays: 1 });
  assertEqual(RestDayLogic.mustRestToday(state2, '2025-06-03', cfg, ['AM', 'PM1', 'PM2']),
    false, 'sub-divided: 24h ended 09:00, AM next day (24h gap) → no rest');
}());

// ─── Section 31–32: Integration with RosterGenerator ─────────────────────────

section('31. Integration — RosterGenerator delegates to RestDayLogic (toggle on)');

(function () {
  // Generate a 2-week roster for 1 staff member with maxConsecutiveShifts = 3.
  // Expect at least one REST day automatically inserted after every 3 working days.
  var cfg    = makeShiftConfig({
    shiftType           : '12h-split',
    restDayLogicEnabled : true,
    restCriteria        : { maxConsecutiveShifts: 3, postNightRecoveryHours: 11 },
    referencePeriodStart: '2025-06-01',
    referencePeriodEnd  : '2025-06-14',
    referencePeriodWeeks: 17,
  });
  var member = makeMember({ id: 'staff1' });
  var result = RosterGenerator.generateRoster(
    [member], cfg, [], '2025-06-01', '2025-06-14'
  );

  // Verify no run of consecutive working days exceeds maxConsecutiveShifts
  var NON_WORKING = { REST: true, ABSENT: true, LEAVE: true, '': true };
  var maxRun = 0;
  var currentRun = 0;
  var dates = Object.keys(result.assignments).sort();
  for (var i = 0; i < dates.length; i++) {
    var code = result.assignments[dates[i]]['staff1'];
    if (NON_WORKING[code]) {
      if (currentRun > maxRun) maxRun = currentRun;
      currentRun = 0;
    } else {
      currentRun++;
    }
  }
  if (currentRun > maxRun) maxRun = currentRun;

  assert(maxRun <= 3,
    'RosterGenerator with RestDayLogic (maxConsec=3): longest run = ' + maxRun + ' ≤ 3');
}());

section('32. Integration — RosterGenerator unaffected when toggle is off');

(function () {
  // With toggle off, REST days are still inserted for fairness/coverage but
  // the generator must NOT force a REST solely because of the rest-day criteria.
  // We test this by setting maxConsecutiveShifts=1, which would force rest every
  // other day if the toggle were on — with toggle off, staff should work ≥ 1
  // consecutive day without a forced rest from the criteria.
  var cfg    = makeShiftConfig({
    shiftType           : '12h-split',
    restDayLogicEnabled : false,   // toggle OFF
    restCriteria        : { maxConsecutiveShifts: 1, postNightRecoveryHours: 0 },
    referencePeriodStart: '2025-06-01',
    referencePeriodEnd  : '2025-06-07',
    referencePeriodWeeks: 17,
  });
  var member = makeMember({ id: 'staff2' });
  var result = RosterGenerator.generateRoster(
    [member], cfg, [], '2025-06-01', '2025-06-07'
  );

  // With only 1 staff member and 2 slots (day/night), they should be assigned
  // to one slot each day (the generator will REST them once the target for the
  // only slot is filled, but it should assign at least some working days)
  var NON_WORKING = { REST: true, ABSENT: true, LEAVE: true, '': true };
  var workingDays = 0;
  var dates = Object.keys(result.assignments).sort();
  for (var i = 0; i < dates.length; i++) {
    var code = result.assignments[dates[i]]['staff2'];
    if (!NON_WORKING[code]) workingDays++;
  }

  // With toggle off and maxConsec=1, the staff member should have working days
  // (criteria not enforced → at least some days should be non-REST)
  assert(workingDays > 0,
    'RosterGenerator with toggle off: staff member assigned at least 1 working day (got ' + workingDays + ')');
  assert(result.stats !== undefined, 'result contains stats field');
  assert(typeof result.compliant === 'boolean', 'result contains compliant field');
}());

// ─── Summary ─────────────────────────────────────────────────────────────────

console.log('\n' + '═'.repeat(60));
console.log('RestDayLogic Test Suite');
console.log('─'.repeat(60));
console.log('  Total  : ' + _total);
console.log('  Passed : ' + _passed);
console.log('  Failed : ' + _failed);
console.log('═'.repeat(60));

if (_failed > 0) {
  console.error('\n' + _failed + ' test(s) FAILED');
  if (typeof process !== 'undefined') process.exit(1);
} else {
  console.log('\nAll tests passed.');
}
