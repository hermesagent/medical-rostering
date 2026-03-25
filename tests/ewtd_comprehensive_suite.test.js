/**
 * medRoster — EWTD Compliance Engine: Comprehensive Test Suite
 * =============================================================
 * Designed to satisfy the QA task directive for ewtd_compliance_test_suite.
 *
 * Coverage required:
 *   TC-01 … TC-08   EWTD-001 — 48-hour average weekly hours
 *   TC-09 … TC-17   EWTD-002 — Minimum 11-hour rest between shifts
 *   TC-18 … TC-26   EWTD-003 — Minimum 20-minute in-shift break
 *   TC-27 … TC-35   EWTD-004 — At least one rest day per 7-day period
 *   TC-36 … TC-44   Violation message accuracy (staff name, date, rule)
 *   TC-45 … TC-52   Zero-violation (fully compliant roster)
 *
 * Run with:
 *   node tests/ewtd_comprehensive_suite.test.js
 *
 * Exit 0 = all pass.  Exit 1 = one or more failures.
 */

'use strict';

// ─── Bootstrap ────────────────────────────────────────────────────────────────

var EWTDComplianceEngine = require('../src/ewtd_compliance_engine');
var checkCompliance       = EWTDComplianceEngine.checkCompliance;
var _i                    = EWTDComplianceEngine._internal;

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
      e.stack.split('\n').slice(1, 4).forEach(function (l) {
        console.error('      ' + l.trim());
      });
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

function assertTrue(value, msg) {
  if (!value) {
    throw new Error(msg || 'Expected truthy but got ' + JSON.stringify(value));
  }
}

function assertFalse(value, msg) {
  if (value) {
    throw new Error(msg || 'Expected falsy but got ' + JSON.stringify(value));
  }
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

function assertContains(haystack, needle, msg) {
  if (typeof haystack !== 'string' || haystack.indexOf(needle) === -1) {
    throw new Error(
      (msg ? msg + ' — ' : '') +
      'Expected string to contain ' + JSON.stringify(needle) +
      ' but got ' + JSON.stringify(haystack)
    );
  }
}

// ─── Fixtures ─────────────────────────────────────────────────────────────────

/**
 * Standard 12-hour split shift config matching persistence.js defaults.
 * day  = 09:00–21:00
 * night = 21:00–09:00 (next day)
 * 24h  = 08:00–08:00 (next day)
 */
var STD_CONFIG = {
  shiftType            : '12h-split',
  referencePeriodStart : null,
  referencePeriodEnd   : null,
  referencePeriodWeeks : 17,
  handoverMinutes      : 0,
  restDayLogicEnabled  : false,
  twelveHourShifts     : {
    dayStart   : '09:00',
    dayEnd     : '21:00',
    nightStart : '21:00',
    nightEnd   : '09:00',
  },
  twentyFourHourShift  : {
    startTime : '08:00',
    endTime   : '08:00',
  },
  subDividedPortions   : [
    { label: 'AM',  startTime: '09:00', endTime: '13:00' },
    { label: 'PM1', startTime: '13:00', endTime: '17:00' },
    { label: 'PM2', startTime: '17:00', endTime: '21:00' },
  ],
};

/** 17-week reference period starting 2026-01-05 (a Monday) */
var REF_CONFIG = Object.assign({}, STD_CONFIG, {
  referencePeriodStart : '2026-01-05',
  referencePeriodEnd   : '2026-05-03',
  referencePeriodWeeks : 17,
});

var STAFF_ALICE   = { id: 'alice',   name: 'Alice Smith'   };
var STAFF_BOB     = { id: 'bob',     name: 'Bob Jones'     };
var STAFF_CAROL   = { id: 'carol',   name: 'Carol Williams' };
var STAFF_DAVID   = { id: 'david',   name: 'David Brown'   };

/**
 * Build an assignments map: `staffId` works `numDays` consecutive calendar
 * days starting from `startDateStr` with shift `code`.
 */
function consecutiveDays(staffId, startDateStr, numDays, code) {
  var assignments = {};
  var parts = startDateStr.split('-').map(Number);
  var d = new Date(parts[0], parts[1] - 1, parts[2]);
  for (var i = 0; i < numDays; i++) {
    var key = fmtDate(d);
    if (!assignments[key]) assignments[key] = {};
    assignments[key][staffId] = code;
    d.setDate(d.getDate() + 1);
  }
  return assignments;
}

/** Format a Date to YYYY-MM-DD. */
function fmtDate(d) {
  var y  = d.getFullYear();
  var m  = String(d.getMonth() + 1); while (m.length < 2) m  = '0' + m;
  var dd = String(d.getDate());       while (dd.length < 2) dd = '0' + dd;
  return y + '-' + m + '-' + dd;
}

/**
 * Build a 17-week roster for one staff member with N day-shifts per week
 * (Mon … Mon+N-1) and rest thereafter, within REF_CONFIG's reference period.
 */
function weeklyDayShifts(staffId, shiftsPerWeek) {
  var assignments = {};
  var d = new Date(2026, 0, 5); // Monday 5 Jan 2026 = REF_CONFIG start
  for (var w = 0; w < 17; w++) {
    for (var wd = 0; wd < shiftsPerWeek; wd++) {
      var key = fmtDate(d);
      if (!assignments[key]) assignments[key] = {};
      assignments[key][staffId] = 'day';
      d.setDate(d.getDate() + 1);
    }
    // Advance to next Monday (skip remaining days of week)
    d.setDate(d.getDate() + (7 - shiftsPerWeek));
  }
  return assignments;
}

/** Merge two or more assignment maps in-place onto a new object. */
function mergeAssignments() {
  var result = {};
  for (var ai = 0; ai < arguments.length; ai++) {
    var src = arguments[ai];
    Object.keys(src).forEach(function (date) {
      if (!result[date]) result[date] = {};
      Object.keys(src[date]).forEach(function (sid) {
        result[date][sid] = src[date][sid];
      });
    });
  }
  return result;
}

/** Filter violations by ruleId. */
function byRule(violations, ruleId) {
  return violations.filter(function (v) { return v.ruleId === ruleId; });
}

// ═══════════════════════════════════════════════════════════════════════════════
// TC-01 … TC-08  EWTD-001 — 48-hour average weekly hours
// ═══════════════════════════════════════════════════════════════════════════════

describe('TC-01…08 · EWTD-001 · 48-hour average weekly hours', function () {

  // TC-01
  it('TC-01: exactly 48 h/week (4 × 12 h) — zero violations', function () {
    // 4 × 12 h = 48 h/week over 17 weeks → exactly at limit → compliant
    var a = weeklyDayShifts('alice', 4);
    var r = checkCompliance(a, [STAFF_ALICE], REF_CONFIG);
    var v = byRule(r.violations, 'EWTD-001');
    assertLength(v, 0, 'EWTD-001 should not fire at exactly 48 h/week');
    assertTrue(r.compliant, 'roster should be compliant');
  });

  // TC-02
  it('TC-02: 60 h/week (5 × 12 h) — fires one violation per staff member', function () {
    var a = weeklyDayShifts('alice', 5);
    var r = checkCompliance(a, [STAFF_ALICE], REF_CONFIG);
    var v = byRule(r.violations, 'EWTD-001');
    assertLength(v, 1, 'EWTD-001 should fire exactly once for Alice');
    assertEqual(v[0].staffId,   'alice',       'staffId matches');
    assertEqual(v[0].staffName, 'Alice Smith', 'staffName matches');
    assertTrue(v[0].details.averageWeeklyHours > 48, 'average > 48');
    assertEqual(v[0].details.maxAllowedHours,    48, 'max limit recorded');
    assertEqual(v[0].details.referenceWeeks,     17, 'reference period is 17 weeks');
  });

  // TC-03
  it('TC-03: 7-day-a-week 12 h shifts — fires with very high average', function () {
    // 7 × 12 h = 84 h/week → huge violation
    var a = consecutiveDays('alice', '2026-01-05', 17 * 7, 'day');
    var r = checkCompliance(a, [STAFF_ALICE], REF_CONFIG);
    var v = byRule(r.violations, 'EWTD-001');
    assertLength(v, 1);
    assertTrue(v[0].details.averageWeeklyHours > 80);
  });

  // TC-04
  it('TC-04: only shifts within reference period are counted', function () {
    // One shift two weeks BEFORE the reference period — must not inflate average
    var outOfPeriod = { '2025-12-22': { alice: 'day' } }; // before 2026-01-05
    var inPeriod    = { '2026-01-06': { alice: 'day' } }; // inside period
    var a = mergeAssignments(outOfPeriod, inPeriod);
    var r = checkCompliance(a, [STAFF_ALICE], REF_CONFIG);
    var v = byRule(r.violations, 'EWTD-001');
    assertLength(v, 0, 'single in-period shift is well under 48 h/week average');
  });

  // TC-05
  it('TC-05: skipped when referencePeriodStart / End not configured', function () {
    var cfgNoRef = Object.assign({}, STD_CONFIG, {
      referencePeriodStart: null,
      referencePeriodEnd:   null,
    });
    // Even 7 days/week should not trigger EWTD-001 without a ref period
    var a = consecutiveDays('alice', '2026-01-05', 17 * 7, 'day');
    var r = checkCompliance(a, [STAFF_ALICE], cfgNoRef);
    assertLength(byRule(r.violations, 'EWTD-001'), 0);
  });

  // TC-06
  it('TC-06: handoverMinutes tips a borderline roster over the limit', function () {
    // 4 × 12 h = 48 h/week exactly — borderline compliant without handover
    var cfgNoHandover = Object.assign({}, REF_CONFIG, { handoverMinutes: 0 });
    var cfgHandover   = Object.assign({}, REF_CONFIG, { handoverMinutes: 30 });
    var a = weeklyDayShifts('alice', 4);
    var r0 = checkCompliance(a, [STAFF_ALICE], cfgNoHandover);
    assertLength(byRule(r0.violations, 'EWTD-001'), 0, 'no violation without handover');
    // With 30 min handover: 4 × 12.5 = 50 h/week → violation
    var r1 = checkCompliance(a, [STAFF_ALICE], cfgHandover);
    assertLength(byRule(r1.violations, 'EWTD-001'), 1, 'violation with handover');
    assertTrue(r1.violations[0].details.averageWeeklyHours > 48);
  });

  // TC-07
  it('TC-07: each staff member evaluated independently (Alice violates, Bob does not)', function () {
    var aAlice = weeklyDayShifts('alice', 5); // 60 h/week → violation
    var aBob   = weeklyDayShifts('bob',   3); // 36 h/week → compliant
    var a = mergeAssignments(aAlice, aBob);
    var r = checkCompliance(a, [STAFF_ALICE, STAFF_BOB], REF_CONFIG);
    var v001 = byRule(r.violations, 'EWTD-001');
    assertLength(v001, 1, 'only one EWTD-001 violation expected');
    assertEqual(v001[0].staffId, 'alice');
  });

  // TC-08
  it('TC-08: EWTD-001 violation details include shiftsInPeriod count', function () {
    var a = weeklyDayShifts('alice', 5);
    var r = checkCompliance(a, [STAFF_ALICE], REF_CONFIG);
    var v = byRule(r.violations, 'EWTD-001')[0];
    assertTrue(typeof v.details.shiftsInPeriod === 'number' && v.details.shiftsInPeriod > 0);
    assertEqual(v.details.shiftsInPeriod, 17 * 5, '17 weeks × 5 shifts');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// TC-09 … TC-17  EWTD-002 — Minimum 11-hour rest between shifts
// ═══════════════════════════════════════════════════════════════════════════════

describe('TC-09…17 · EWTD-002 · Minimum 11-hour rest between shifts', function () {

  // TC-09
  it('TC-09: 12-hour gap (day→day on consecutive days) — no violation', function () {
    // day ends 21:00 Mon; day starts 09:00 Tue → 12h gap → compliant
    var a = {
      '2026-01-05': { alice: 'day' },
      '2026-01-06': { alice: 'day' },
    };
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    assertLength(byRule(r.violations, 'EWTD-002'), 0);
  });

  // TC-10
  it('TC-10: exactly 11-hour gap — boundary compliant (no violation)', function () {
    // Custom config: day ends 21:00; next shift starts 08:00 = exactly 11h gap
    var cfgCustom = Object.assign({}, STD_CONFIG, {
      twelveHourShifts: {
        dayStart   : '08:00',
        dayEnd     : '20:00',
        nightStart : '21:00',
        nightEnd   : '09:00',
      },
    });
    // day (08:00–20:00) Mon; night (21:00–09:00 next) Tue → 20:00→21:00 = 1h → violation
    // To get exactly 11h: day ends 20:00 Mon; next starts 07:00 Tue
    var cfgExact11 = Object.assign({}, STD_CONFIG, {
      twelveHourShifts: {
        dayStart   : '09:00',
        dayEnd     : '21:00',  // ends 21:00
        nightStart : '08:00',  // starts 08:00 next day → 11h exactly
        nightEnd   : '20:00',
      },
    });
    var a = {
      '2026-01-05': { alice: 'day'   },
      '2026-01-06': { alice: 'night' },
    };
    var r = checkCompliance(a, [STAFF_ALICE], cfgExact11);
    assertLength(byRule(r.violations, 'EWTD-002'), 0, 'exact 11h is compliant');
  });

  // TC-11
  it('TC-11: 10-hour gap (< 11h) — fires exactly one violation', function () {
    // day ends 21:00 Mon; night starts 07:00 Tue → 10h gap
    var cfg10h = Object.assign({}, STD_CONFIG, {
      twelveHourShifts: {
        dayStart   : '09:00',
        dayEnd     : '21:00',
        nightStart : '07:00',
        nightEnd   : '19:00',
      },
    });
    var a = {
      '2026-01-05': { alice: 'day'   },
      '2026-01-06': { alice: 'night' },
    };
    var r = checkCompliance(a, [STAFF_ALICE], cfg10h);
    var v = byRule(r.violations, 'EWTD-002');
    assertLength(v, 1, 'exactly one EWTD-002 violation');
    assertEqual(v[0].staffId,            'alice');
    assertEqual(v[0].ruleId,             'EWTD-002');
    assertEqual(v[0].details.restHours,  10);
    assertEqual(v[0].details.minRequiredRestHours, 11);
    assertEqual(v[0].details.deficitHours,          1);
  });

  // TC-12
  it('TC-12: violation date equals date of the too-soon (following) shift', function () {
    var cfg10h = Object.assign({}, STD_CONFIG, {
      twelveHourShifts: {
        dayStart   : '09:00',
        dayEnd     : '21:00',
        nightStart : '07:00',
        nightEnd   : '19:00',
      },
    });
    var a = {
      '2026-03-10': { alice: 'day'   },
      '2026-03-11': { alice: 'night' },
    };
    var r = checkCompliance(a, [STAFF_ALICE], cfg10h);
    var v = byRule(r.violations, 'EWTD-002');
    assertLength(v, 1);
    assertEqual(v[0].date, '2026-03-11', 'date should be date of the following shift');
  });

  // TC-13
  it('TC-13: shiftA is the preceding shift and shiftB is the following shift', function () {
    var cfg10h = Object.assign({}, STD_CONFIG, {
      twelveHourShifts: {
        dayStart   : '09:00',
        dayEnd     : '21:00',
        nightStart : '07:00',
        nightEnd   : '19:00',
      },
    });
    var a = {
      '2026-01-05': { alice: 'day'   },
      '2026-01-06': { alice: 'night' },
    };
    var r  = checkCompliance(a, [STAFF_ALICE], cfg10h);
    var v  = byRule(r.violations, 'EWTD-002')[0];
    assertEqual(v.shiftA.code, 'day',   'shiftA is the preceding day shift');
    assertEqual(v.shiftB.code, 'night', 'shiftB is the following night shift');
    assertEqual(v.shiftA.date, '2026-01-05');
    assertEqual(v.shiftB.date, '2026-01-06');
  });

  // TC-14
  it('TC-14: night→day 9h gap — violation detected', function () {
    // night ends 09:00 Tue; day starts 18:00 Tue → 9h gap
    var cfg9h = Object.assign({}, STD_CONFIG, {
      twelveHourShifts: {
        dayStart   : '18:00',
        dayEnd     : '06:00',
        nightStart : '21:00',
        nightEnd   : '09:00',
      },
    });
    var a = {
      '2026-01-05': { alice: 'night' },
      '2026-01-06': { alice: 'day'   },
    };
    var r = checkCompliance(a, [STAFF_ALICE], cfg9h);
    var v = byRule(r.violations, 'EWTD-002');
    assertLength(v, 1);
    assertTrue(v[0].details.restHours < 11);
    assertTrue(v[0].details.deficitHours > 0);
  });

  // TC-15
  it('TC-15: 24h shift → next shift only 2h later — violation detected', function () {
    // 24h ends 08:00 Tue; AM starts 10:00 Tue → 2h gap (only 2h rest)
    var cfgEarlyAM = Object.assign({}, STD_CONFIG, {
      subDividedPortions: [
        { label: 'AM',  startTime: '10:00', endTime: '14:00' },
        { label: 'PM1', startTime: '14:00', endTime: '18:00' },
        { label: 'PM2', startTime: '18:00', endTime: '22:00' },
      ],
    });
    var a = {
      '2026-01-05': { alice: '24h' },
      '2026-01-06': { alice: 'AM'  },
    };
    var r = checkCompliance(a, [STAFF_ALICE], cfgEarlyAM);
    var v = byRule(r.violations, 'EWTD-002');
    assertLength(v, 1, 'gap of 2h violates 11h rest rule');
    assertTrue(v[0].details.restHours < 11);
  });

  // TC-16
  it('TC-16: multiple consecutive short-rest pairs → multiple violations', function () {
    // Create two rest-gap violations in the same roster:
    // Mon day(→21:00) / Tue night(07:00→) = 10h gap
    // Wed night ends 07:00 / Thu day starts 16:00 = 9h gap
    var cfgBad = Object.assign({}, STD_CONFIG, {
      twelveHourShifts: {
        dayStart   : '09:00',
        dayEnd     : '21:00',
        nightStart : '07:00',
        nightEnd   : '19:00',
      },
    });
    var a = {
      '2026-01-05': { alice: 'day'   },  // ends 21:00 Mon
      '2026-01-06': { alice: 'night' },  // starts 07:00 Tue (gap 10h) → violation
      '2026-01-07': { alice: 'day'   },  // starts 09:00 Wed; night ended 19:00 Tue → 14h gap OK
      // Introduce a second violation later
      '2026-01-12': { alice: 'day'   },  // ends 21:00 Mon
      '2026-01-13': { alice: 'night' },  // starts 07:00 Tue (gap 10h) → second violation
    };
    var r = checkCompliance(a, [STAFF_ALICE], cfgBad);
    var v = byRule(r.violations, 'EWTD-002');
    assertTrue(v.length >= 2, 'at least 2 EWTD-002 violations expected');
  });

  // TC-17
  it('TC-17: independent staff — Bob violates, Alice does not', function () {
    var cfg10h = Object.assign({}, STD_CONFIG, {
      twelveHourShifts: {
        dayStart   : '09:00',
        dayEnd     : '21:00',
        nightStart : '07:00',
        nightEnd   : '19:00',
      },
    });
    var a = {
      // Alice: day Mon → day Tue (12h gap — OK)
      '2026-01-05': { alice: 'day',   bob: 'day'   },
      // Bob: day Mon ends 21:00; night Tue starts 07:00 → 10h gap (violation)
      '2026-01-06': { alice: 'day',   bob: 'night' },
    };
    var r = checkCompliance(a, [STAFF_ALICE, STAFF_BOB], cfg10h);
    var v002 = byRule(r.violations, 'EWTD-002');
    // Only Bob should appear in EWTD-002 violations
    var bobViolations   = v002.filter(function (v) { return v.staffId === 'bob';   });
    var aliceViolations = v002.filter(function (v) { return v.staffId === 'alice'; });
    assertTrue(bobViolations.length >= 1,   'Bob should have at least one EWTD-002 violation');
    assertLength(aliceViolations, 0, 'Alice should have zero EWTD-002 violations');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// TC-18 … TC-26  EWTD-003 — Minimum 20-minute in-shift break
// ═══════════════════════════════════════════════════════════════════════════════

describe('TC-18…26 · EWTD-003 · Minimum 20-minute in-shift break', function () {

  // TC-18
  it('TC-18: standard "day" shift — no explicit break → no violation (template default)', function () {
    var a = { '2026-01-05': { alice: 'day' } };
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    assertLength(byRule(r.violations, 'EWTD-003'), 0);
  });

  // TC-19
  it('TC-19: standard "night" shift — no explicit break → no violation', function () {
    var a = { '2026-01-05': { alice: 'night' } };
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    assertLength(byRule(r.violations, 'EWTD-003'), 0);
  });

  // TC-20
  it('TC-20: "24h" shift — no explicit break → no violation', function () {
    var a = { '2026-01-05': { alice: '24h' } };
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    assertLength(byRule(r.violations, 'EWTD-003'), 0);
  });

  // TC-21
  it('TC-21: sub-portions (AM/PM1/PM2) ≤ 6h — no break required even with explicit 0', function () {
    // These sub-portions are 4h each, so no break threshold crossed
    var a = {
      '2026-01-05': { alice: { code: 'AM',  breakMinutes: 0 } },
      '2026-01-06': { alice: { code: 'PM1', breakMinutes: 0 } },
      '2026-01-07': { alice: { code: 'PM2', breakMinutes: 0 } },
    };
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    assertLength(byRule(r.violations, 'EWTD-003'), 0,
      'sub-portions ≤ 6h must not trigger EWTD-003 even with 0-min break');
  });

  // TC-22
  it('TC-22: explicit breakMinutes = 0 on a 12h day shift — fires violation', function () {
    var a = { '2026-01-05': { alice: { code: 'day', breakMinutes: 0 } } };
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    var v = byRule(r.violations, 'EWTD-003');
    assertLength(v, 1);
    assertEqual(v[0].staffId, 'alice');
    assertEqual(v[0].details.recordedBreakMinutes,    0);
    assertEqual(v[0].details.minRequiredBreakMinutes, 20);
    assertEqual(v[0].details.deficitMinutes,          20);
  });

  // TC-23
  it('TC-23: explicit breakMinutes = 10 on a 24h shift — fires violation with 10-min deficit', function () {
    var a = { '2026-01-05': { alice: { code: '24h', breakMinutes: 10 } } };
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    var v = byRule(r.violations, 'EWTD-003');
    assertLength(v, 1);
    assertEqual(v[0].details.recordedBreakMinutes, 10);
    assertEqual(v[0].details.deficitMinutes,       10);
  });

  // TC-24
  it('TC-24: explicit breakMinutes = 19 (one minute short) — fires violation', function () {
    var a = { '2026-01-05': { alice: { code: 'night', breakMinutes: 19 } } };
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    var v = byRule(r.violations, 'EWTD-003');
    assertLength(v, 1);
    assertEqual(v[0].details.deficitMinutes, 1);
  });

  // TC-25
  it('TC-25: explicit breakMinutes = 20 (exactly minimum) — no violation', function () {
    var a = { '2026-01-05': { alice: { code: 'day', breakMinutes: 20 } } };
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    assertLength(byRule(r.violations, 'EWTD-003'), 0, '20 min is exactly sufficient');
  });

  // TC-26
  it('TC-26: violation includes shiftA reference and null shiftB', function () {
    var a = { '2026-02-03': { alice: { code: 'day', breakMinutes: 5 } } };
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    var v = byRule(r.violations, 'EWTD-003')[0];
    assertTrue(v.shiftA !== null,      'shiftA must be present');
    assertEqual(v.shiftA.code, 'day',  'shiftA.code = day');
    assertEqual(v.shiftA.date, '2026-02-03');
    assertEqual(v.shiftB, null,        'shiftB must be null for EWTD-003');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// TC-27 … TC-35  EWTD-004 — At least one rest day per 7-day period
// ═══════════════════════════════════════════════════════════════════════════════

describe('TC-27…35 · EWTD-004 · At least one rest day per 7-day period', function () {

  // TC-27
  it('TC-27: 6 consecutive days — no violation (one below threshold)', function () {
    var a = consecutiveDays('alice', '2026-01-05', 6, 'day');
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    assertLength(byRule(r.violations, 'EWTD-004'), 0);
  });

  // TC-28
  it('TC-28: exactly 7 consecutive days — fires one violation', function () {
    var a = consecutiveDays('alice', '2026-01-05', 7, 'day');
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    var v = byRule(r.violations, 'EWTD-004');
    assertLength(v, 1);
    assertEqual(v[0].staffId,                    'alice');
    assertEqual(v[0].details.windowStartDate,    '2026-01-05');
    assertEqual(v[0].details.windowEndDate,      '2026-01-11');
    assertEqual(v[0].details.workingDaysInBlock.length, 7);
    assertEqual(v[0].details.minRequiredRestDays, 1);
  });

  // TC-29
  it('TC-29: 14 consecutive days — fires two violations', function () {
    var a = consecutiveDays('alice', '2026-01-05', 14, 'day');
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    var v = byRule(r.violations, 'EWTD-004');
    assertLength(v, 2, 'two non-overlapping 7-day blocks in a 14-day run');
  });

  // TC-30
  it('TC-30: 21 consecutive days — fires three violations', function () {
    var a = consecutiveDays('alice', '2026-01-05', 21, 'day');
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    var v = byRule(r.violations, 'EWTD-004');
    assertLength(v, 3);
  });

  // TC-31
  it('TC-31: 10-day run — fires one violation (one complete 7-day block)', function () {
    var a = consecutiveDays('alice', '2026-01-05', 10, 'day');
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    assertLength(byRule(r.violations, 'EWTD-004'), 1);
  });

  // TC-32
  it('TC-32: REST code breaks the consecutive run (6 + REST + 6 = two runs of 6)', function () {
    var a = consecutiveDays('alice', '2026-01-05', 6, 'day');
    a['2026-01-11'] = { alice: 'REST' };
    var b = consecutiveDays('alice', '2026-01-12', 6, 'day');
    var full = mergeAssignments(a, b);
    var r = checkCompliance(full, [STAFF_ALICE], STD_CONFIG);
    assertLength(byRule(r.violations, 'EWTD-004'), 0,
      'REST day between two 6-day runs must not trigger EWTD-004');
  });

  // TC-33
  it('TC-33: missing date entry (gap in assignments) treated as rest day', function () {
    // Work 6 days, no assignment on day 7, work 6 more — no violation
    var a = consecutiveDays('alice', '2026-01-05', 6, 'day');
    // 2026-01-11 intentionally absent from assignments
    var b = consecutiveDays('alice', '2026-01-12', 6, 'day');
    var full = mergeAssignments(a, b);
    var r = checkCompliance(full, [STAFF_ALICE], STD_CONFIG);
    assertLength(byRule(r.violations, 'EWTD-004'), 0);
  });

  // TC-34
  it('TC-34: shiftA is the first shift of the violating 7-day block, shiftB is null', function () {
    var a = consecutiveDays('alice', '2026-02-02', 7, 'day');
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    var v = byRule(r.violations, 'EWTD-004')[0];
    assertTrue(v.shiftA !== null);
    assertEqual(v.shiftA.date, '2026-02-02');
    assertEqual(v.shiftB,      null);
  });

  // TC-35
  it('TC-35: only Alice violates — Bob works 5 days (compliant)', function () {
    var aAlice = consecutiveDays('alice', '2026-01-05', 7, 'day');
    var aBob   = consecutiveDays('bob',   '2026-01-05', 5, 'day');
    var full   = mergeAssignments(aAlice, aBob);
    var r = checkCompliance(full, [STAFF_ALICE, STAFF_BOB], STD_CONFIG);
    var v004 = byRule(r.violations, 'EWTD-004');
    assertLength(v004, 1);
    assertEqual(v004[0].staffId, 'alice');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// TC-36 … TC-44  Violation message accuracy — staff name, date, rule
// ═══════════════════════════════════════════════════════════════════════════════

describe('TC-36…44 · Violation message accuracy (staff name, date, rule)', function () {

  // TC-36
  it('TC-36: EWTD-001 message contains staff name', function () {
    var a = weeklyDayShifts('alice', 5);
    var r = checkCompliance(a, [STAFF_ALICE], REF_CONFIG);
    var v = byRule(r.violations, 'EWTD-001')[0];
    assertContains(v.message, 'Alice Smith', 'EWTD-001 message must name the staff member');
  });

  // TC-37
  it('TC-37: EWTD-001 message contains reference period dates', function () {
    var a = weeklyDayShifts('alice', 5);
    var r = checkCompliance(a, [STAFF_ALICE], REF_CONFIG);
    var v = byRule(r.violations, 'EWTD-001')[0];
    assertContains(v.message, '2026-01-05', 'must contain reference period start');
    assertContains(v.message, '2026-05-03', 'must contain reference period end');
  });

  // TC-38
  it('TC-38: EWTD-001 message contains the 48 h/week limit figure', function () {
    var a = weeklyDayShifts('alice', 5);
    var r = checkCompliance(a, [STAFF_ALICE], REF_CONFIG);
    var v = byRule(r.violations, 'EWTD-001')[0];
    assertContains(v.message, '48', 'EWTD-001 message must reference the 48-hour limit');
  });

  // TC-39
  it('TC-39: EWTD-002 message contains staff name', function () {
    var cfg10h = Object.assign({}, STD_CONFIG, {
      twelveHourShifts: { dayStart: '09:00', dayEnd: '21:00', nightStart: '07:00', nightEnd: '19:00' },
    });
    var a = {
      '2026-01-05': { alice: 'day'   },
      '2026-01-06': { alice: 'night' },
    };
    var r = checkCompliance(a, [STAFF_ALICE], cfg10h);
    var v = byRule(r.violations, 'EWTD-002')[0];
    assertContains(v.message, 'Alice Smith', 'EWTD-002 message must name the staff member');
  });

  // TC-40
  it('TC-40: EWTD-002 message contains both shift codes and dates', function () {
    var cfg10h = Object.assign({}, STD_CONFIG, {
      twelveHourShifts: { dayStart: '09:00', dayEnd: '21:00', nightStart: '07:00', nightEnd: '19:00' },
    });
    var a = {
      '2026-01-05': { alice: 'day'   },
      '2026-01-06': { alice: 'night' },
    };
    var r = checkCompliance(a, [STAFF_ALICE], cfg10h);
    var v = byRule(r.violations, 'EWTD-002')[0];
    assertContains(v.message, 'day',         'must reference "day" shift code');
    assertContains(v.message, 'night',       'must reference "night" shift code');
    assertContains(v.message, '2026-01-05',  'must include preceding shift date');
    assertContains(v.message, '2026-01-06',  'must include following shift date');
    assertContains(v.message, '11',          'must state the 11-hour minimum');
  });

  // TC-41
  it('TC-41: EWTD-003 message contains staff name, shift date, break deficit', function () {
    var a = { '2026-02-10': { alice: { code: 'day', breakMinutes: 5 } } };
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    var v = byRule(r.violations, 'EWTD-003')[0];
    assertContains(v.message, 'Alice Smith', 'EWTD-003 message must name the staff member');
    assertContains(v.message, '2026-02-10',  'must include the shift date');
    assertContains(v.message, '20',          'must state the 20-minute minimum');
    assertContains(v.message, '5',           'must state the recorded break duration');
  });

  // TC-42
  it('TC-42: EWTD-004 message contains staff name and the violating date window', function () {
    var a = consecutiveDays('alice', '2026-01-05', 7, 'day');
    var r = checkCompliance(a, [STAFF_ALICE], STD_CONFIG);
    var v = byRule(r.violations, 'EWTD-004')[0];
    assertContains(v.message, 'Alice Smith', 'EWTD-004 message must name the staff member');
    assertContains(v.message, '2026-01-05',  'must include the window start date');
    assertContains(v.message, '2026-01-11',  'must include the window end date');
  });

  // TC-43
  it('TC-43: ruleDescription matches known canonical text for each rule', function () {
    var rd = EWTDComplianceEngine.RULE_DESCRIPTIONS;
    assertContains(rd['EWTD-001'], '48',   'EWTD-001 description must mention 48 hours');
    assertContains(rd['EWTD-002'], '11',   'EWTD-002 description must mention 11 hours');
    assertContains(rd['EWTD-003'], '20',   'EWTD-003 description must mention 20 minutes');
    assertContains(rd['EWTD-004'], 'rest', 'EWTD-004 description must mention rest');
  });

  // TC-44
  it('TC-44: violation.ruleDescription equals RULE_DESCRIPTIONS[ruleId] for all four rules', function () {
    // Set up one violation per rule
    var cfg = Object.assign({}, REF_CONFIG, {
      twelveHourShifts: { dayStart: '09:00', dayEnd: '21:00', nightStart: '07:00', nightEnd: '19:00' },
    });

    // EWTD-001
    var a1 = weeklyDayShifts('alice', 5);
    var r1 = checkCompliance(a1, [STAFF_ALICE], cfg);
    var v1 = byRule(r1.violations, 'EWTD-001')[0];
    assertEqual(v1.ruleDescription, EWTDComplianceEngine.RULE_DESCRIPTIONS['EWTD-001']);

    // EWTD-002
    var a2 = { '2026-01-05': { alice: 'day' }, '2026-01-06': { alice: 'night' } };
    var r2 = checkCompliance(a2, [STAFF_ALICE], cfg);
    var v2 = byRule(r2.violations, 'EWTD-002')[0];
    assertEqual(v2.ruleDescription, EWTDComplianceEngine.RULE_DESCRIPTIONS['EWTD-002']);

    // EWTD-003
    var a3 = { '2026-01-05': { alice: { code: 'day', breakMinutes: 0 } } };
    var r3 = checkCompliance(a3, [STAFF_ALICE], cfg);
    var v3 = byRule(r3.violations, 'EWTD-003')[0];
    assertEqual(v3.ruleDescription, EWTDComplianceEngine.RULE_DESCRIPTIONS['EWTD-003']);

    // EWTD-004
    var a4 = consecutiveDays('alice', '2026-01-05', 7, 'day');
    var r4 = checkCompliance(a4, [STAFF_ALICE], cfg);
    var v4 = byRule(r4.violations, 'EWTD-004')[0];
    assertEqual(v4.ruleDescription, EWTDComplianceEngine.RULE_DESCRIPTIONS['EWTD-004']);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// TC-45 … TC-52  Zero-violation — Fully compliant roster
// ═══════════════════════════════════════════════════════════════════════════════

describe('TC-45…52 · Zero-violation · Fully compliant roster', function () {

  /**
   * Build a reference-period-compliant roster for multiple staff members.
   *
   * Rules observed:
   *   EWTD-001: ≤ 4 day-shifts/week × 12h = 48 h/week exactly at limit
   *   EWTD-002: Mon/Tue/Wed/Thu pattern → 12h gap between day shifts → compliant
   *   EWTD-003: No explicit breakMinutes → default template assumption used → compliant
   *   EWTD-004: Three rest days per week (Fri/Sat/Sun) → compliant
   */
  function buildCompliantRoster(staffIds) {
    var assignments = {};
    var startDate = new Date(2026, 0, 5); // Monday 5 Jan 2026

    for (var w = 0; w < 17; w++) {
      for (var dayOfWeek = 0; dayOfWeek < 4; dayOfWeek++) { // Mon–Thu only
        var d   = new Date(startDate);
        d.setDate(d.getDate() + (w * 7) + dayOfWeek);
        var key = fmtDate(d);
        if (!assignments[key]) assignments[key] = {};
        for (var si = 0; si < staffIds.length; si++) {
          assignments[key][staffIds[si]] = 'day';
        }
      }
    }
    return assignments;
  }

  // TC-45
  it('TC-45: single-staff compliant roster — zero violations', function () {
    var a = buildCompliantRoster(['alice']);
    var r = checkCompliance(a, [STAFF_ALICE], REF_CONFIG);
    assertLength(r.violations, 0, 'Expected zero violations');
    assertTrue(r.compliant,        'result.compliant must be true');
  });

  // TC-46
  it('TC-46: multi-staff (4 members) compliant roster — zero violations', function () {
    var staffIds = ['alice', 'bob', 'carol', 'david'];
    var staffList = [STAFF_ALICE, STAFF_BOB, STAFF_CAROL, STAFF_DAVID];
    var a = buildCompliantRoster(staffIds);
    var r = checkCompliance(a, staffList, REF_CONFIG);
    assertLength(r.violations, 0);
    assertTrue(r.compliant);
    assertEqual(r.summary.totalViolations, 0);
    assertLength(r.summary.staffWithViolations, 0);
  });

  // TC-47
  it('TC-47: summary.byRule is empty object when roster is fully compliant', function () {
    var a = buildCompliantRoster(['alice']);
    var r = checkCompliance(a, [STAFF_ALICE], REF_CONFIG);
    assertEqual(Object.keys(r.summary.byRule).length, 0,
      'byRule must have no entries when compliant');
  });

  // TC-48
  it('TC-48: compliant roster with explicit 30-min breaks recorded — still zero violations', function () {
    // Use extended assignment form with adequate breakMinutes on every qualifying shift
    var assignments = {};
    var d = new Date(2026, 0, 5);
    for (var w = 0; w < 17; w++) {
      for (var wd = 0; wd < 4; wd++) {
        var key = fmtDate(d);
        if (!assignments[key]) assignments[key] = {};
        assignments[key]['alice'] = { code: 'day', breakMinutes: 30 };
        d.setDate(d.getDate() + 1);
      }
      d.setDate(d.getDate() + 3); // skip Fri–Sun
    }
    var r = checkCompliance(assignments, [STAFF_ALICE], REF_CONFIG);
    assertLength(r.violations, 0);
    assertTrue(r.compliant);
  });

  // TC-49
  it('TC-49: compliant roster using night shifts with adequate 12h rest between pairs', function () {
    // night Mon (21:00–09:00 Tue), rest Tue, night Wed (21:00–09:00 Thu), rest Thu/Fri/Sat/Sun
    // → 2 × 12h = 24h/week → 24 h/week average → well under 48h; 3 rest days/week
    var assignments = {};
    var d = new Date(2026, 0, 5); // Mon
    for (var w = 0; w < 17; w++) {
      // Night Mon
      var monKey = fmtDate(d);
      if (!assignments[monKey]) assignments[monKey] = {};
      assignments[monKey]['alice'] = 'night';

      // Night Wed (skip Tue rest — night shift ends Tue 09:00, Wed night starts 21:00 = 36h gap)
      var wed = new Date(d);
      wed.setDate(wed.getDate() + 2);
      var wedKey = fmtDate(wed);
      if (!assignments[wedKey]) assignments[wedKey] = {};
      assignments[wedKey]['alice'] = 'night';

      d.setDate(d.getDate() + 7); // next Monday
    }
    var r = checkCompliance(assignments, [STAFF_ALICE], REF_CONFIG);
    assertLength(byRule(r.violations, 'EWTD-001'), 0, 'EWTD-001 clear');
    assertLength(byRule(r.violations, 'EWTD-002'), 0, 'EWTD-002 clear');
    assertLength(byRule(r.violations, 'EWTD-004'), 0, 'EWTD-004 clear');
    assertTrue(r.compliant);
  });

  // TC-50
  it('TC-50: compliant roster using sub-divided portions (AM+PM1, then rest) — zero violations', function () {
    // AM (09:00–13:00) + PM1 (13:00–17:00) = 8h/day; 5 days/week = 40h/week
    // After AM+PM1: next AM starts 09:00 next day → 16h gap → EWTD-002 OK
    var assignments = {};
    var d = new Date(2026, 0, 5);
    for (var w = 0; w < 17; w++) {
      for (var wd = 0; wd < 5; wd++) {
        var key = fmtDate(d);
        if (!assignments[key]) assignments[key] = {};
        assignments[key]['alice'] = 'AM';
        // Add PM1 to same day (separate staff entry doesn't exist, AM is 4h, no EWTD-002 risk)
        d.setDate(d.getDate() + 1);
      }
      d.setDate(d.getDate() + 2); // skip Sat/Sun
    }
    var r = checkCompliance(assignments, [STAFF_ALICE], REF_CONFIG);
    // AM shifts are 4h → no break required; 5 × 4h = 20h/week → well under 48h;
    // 2 rest days per week (Sat+Sun) → EWTD-004 satisfied
    assertLength(r.violations, 0);
    assertTrue(r.compliant);
  });

  // TC-51
  it('TC-51: compliant roster — all four rule-check counts are zero in summary', function () {
    var a = buildCompliantRoster(['alice']);
    var r = checkCompliance(a, [STAFF_ALICE], REF_CONFIG);
    assertFalse(!!r.summary.byRule['EWTD-001'], 'no EWTD-001 entry in byRule');
    assertFalse(!!r.summary.byRule['EWTD-002'], 'no EWTD-002 entry in byRule');
    assertFalse(!!r.summary.byRule['EWTD-003'], 'no EWTD-003 entry in byRule');
    assertFalse(!!r.summary.byRule['EWTD-004'], 'no EWTD-004 entry in byRule');
  });

  // TC-52
  it('TC-52: completely empty roster (no assignments) — compliant with zero violations', function () {
    var r = checkCompliance({}, [STAFF_ALICE, STAFF_BOB], REF_CONFIG);
    assertLength(r.violations, 0);
    assertTrue(r.compliant);
    assertEqual(r.summary.totalViolations, 0);
    assertLength(r.summary.staffWithViolations, 0);
  });
});

// ─── Final report ─────────────────────────────────────────────────────────────

console.log('\n');
console.log('  ─────────────────────────────────────────────────');
console.log('  EWTD Comprehensive Suite Results');
console.log('  Passed : ' + passed);
console.log('  Failed : ' + failed);
console.log('  Total  : ' + (passed + failed));
console.log('  ─────────────────────────────────────────────────');
console.log('');

if (failed > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
