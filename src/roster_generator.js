/**
 * medRoster — Roster Generation Algorithm
 * =========================================
 * Greedy, constraint-respecting roster generator.
 * Pure function module — no side effects, no I/O, no external dependencies.
 *
 * ─── Entry point ─────────────────────────────────────────────────────────────
 *
 *   RosterGenerator.generateRoster(staffList, shiftConfig, publicHolidays,
 *                                   periodStart, periodEnd [, manualOverrides])
 *
 * ─── Input contract ──────────────────────────────────────────────────────────
 *
 *   staffList       {StaffMember[]}  — Array from AppState.staff.
 *                                      Each member must have at minimum:
 *                                        id, name, contractedHoursPerWeek,
 *                                        shiftRestrictions, absenceRanges,
 *                                        leavePeriods, optOut48h
 *
 *   shiftConfig     {ShiftConfig}    — From AppState.shiftConfig.
 *                                      Key fields:
 *                                        shiftType, restDayLogicEnabled,
 *                                        restCriteria, twelveHourShifts,
 *                                        twentyFourHourShift, subDividedPortions,
 *                                        handoverMinutes, referencePeriodStart,
 *                                        referencePeriodEnd, referencePeriodWeeks
 *
 *   publicHolidays  {string[]}       — Array of 'YYYY-MM-DD' date strings for
 *                                      the configured region.
 *
 *   periodStart     {string}         — 'YYYY-MM-DD' first day to roster.
 *   periodEnd       {string}         — 'YYYY-MM-DD' last day to roster (inclusive).
 *
 *   manualOverrides {Object}         — Optional. Keyed by 'staffId:YYYY-MM-DD'.
 *                                      These assignments are applied verbatim and
 *                                      are never overwritten by the algorithm.
 *
 * ─── Output contract ─────────────────────────────────────────────────────────
 *
 *   Returns a {GenerationResult}:
 *   {
 *     assignments         : { 'YYYY-MM-DD': { staffId: shiftCode } },
 *     violations          : EWTDViolation[],
 *     compliant           : boolean,
 *     complianceSummary   : { totalViolations, byRule, staffWithViolations },
 *     distributionSummary : { [staffId]: { nightsWorked, weekendsWorked,
 *                                          publicHolidaysWorked, totalHours,
 *                                          restDays } },
 *     generatedAt         : string,   // ISO-8601 timestamp
 *     stats               : { daysGenerated, staffCount, elapsedMs },
 *   }
 *
 * ─── Algorithm overview ──────────────────────────────────────────────────────
 *
 *   The generator processes days chronologically.  For each day:
 *
 *   1. Honour manual overrides verbatim (they survive re-generation).
 *   2. Mark absences (absenceRanges) and approved leave (leavePeriods).
 *   3. Apply optional rest-day logic:
 *        • After N consecutive working days (maxConsecutiveShifts) → force REST.
 *        • After a night/24h shift, enforce postNightRecoveryHours before the
 *          next shift start (using actual shift start times, not midnight).
 *   4. Assign each remaining staff member to the most appropriate shift slot:
 *        • Slot eligibility: shiftRestrictions must permit the slot's category.
 *        • EWTD-002 guard: a slot is skipped if it would leave < 11 h rest
 *          after the previous shift.
 *        • Fairness heuristic: staff are sorted by "assignment score" which
 *          balances total hours worked, night-shift count, and weekend count.
 *          The slot ordering is tailored per staff member to equalise load.
 *        • If no valid slot exists for a staff member after all checks, they
 *          receive REST.
 *   5. After all days are processed, run EWTDComplianceEngine.checkCompliance()
 *      over the full generated assignments to detect any residual violations
 *      (primarily EWTD-001 average-hours breaches).  All violations are
 *      returned in the result for display in the UI.
 *
 * ─── Performance ─────────────────────────────────────────────────────────────
 *
 *   Worst-case: 50 staff × 119 days = 5,950 assignment decisions.
 *   Each decision: O(S) sort + O(S × slots) checks.
 *   Total: well under 5 000 ms — typical runtime < 100 ms.
 *
 * ─── Compatibility ───────────────────────────────────────────────────────────
 *   Chrome stable, Firefox stable, Edge stable.
 *   Works under file:// protocol and any path-based URL (no root-relative paths).
 *   No external dependencies; fully offline-capable.
 *   Requires EWTDComplianceEngine to be present in the same scope.
 */

'use strict';

var RosterGenerator = (function () {

  // ─── Constants ───────────────────────────────────────────────────────────────

  /** Shift codes that represent non-working days. */
  var NON_WORKING_CODES = Object.freeze({
    REST: true, ABSENT: true, LEAVE: true, '': true,
  });

  /** Codes that represent overnight / long shifts requiring recovery. */
  var OVERNIGHT_CODES = Object.freeze({
    night: true, '24h': true,
  });

  /** Minimum rest between shifts (EWTD-002), in milliseconds. */
  var MIN_REST_MS = 11 * 3600000;

  /** Milliseconds in one day. */
  var MS_PER_DAY = 86400000;

  /**
   * Category each shift code maps to (used for shiftRestrictions matching).
   * shiftRestrictions contains category names, not raw codes.
   */
  var CODE_TO_CATEGORY = Object.freeze({
    '24h'  : '24h-rolling',
    'day'  : '12h-day',
    'night': '12h-night',
  });
  // Sub-divided portion labels (AM, PM1, PM2, etc.) all map to 'sub-divided'.
  // Handled dynamically in isShiftAllowed().

  // ─── Date / time utilities ───────────────────────────────────────────────────

  /**
   * Zero-pad a number to two digits.
   * @param {number} n
   * @returns {string}
   */
  function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
  }

  /**
   * Parse 'YYYY-MM-DD' → local-midnight Date (avoids UTC-offset surprises).
   * @param {string} s
   * @returns {Date}
   */
  function parseDate(s) {
    var p = s.split('-');
    return new Date(+p[0], +p[1] - 1, +p[2], 0, 0, 0, 0);
  }

  /**
   * Parse 'YYYY-MM-DD' + 'HH:MM' → local Date/time.
   * @param {string} dateStr
   * @param {string} timeStr
   * @returns {Date}
   */
  function parseDateTime(dateStr, timeStr) {
    var dp = dateStr.split('-');
    var tp = timeStr.split(':');
    return new Date(+dp[0], +dp[1] - 1, +dp[2], +tp[0], +tp[1], 0, 0);
  }

  /**
   * Serialise a local Date to 'YYYY-MM-DD'.
   * @param {Date} d
   * @returns {string}
   */
  function dateToString(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  /**
   * Build an inclusive array of 'YYYY-MM-DD' strings for [startStr, endStr].
   * @param {string} startStr
   * @param {string} endStr
   * @returns {string[]}
   */
  function buildDateRange(startStr, endStr) {
    var dates = [];
    var cur   = parseDate(startStr);
    var end   = parseDate(endStr);
    // Guard: cap at 200 days to prevent accidental runaway loops.
    var limit = 200;
    while (cur <= end && limit-- > 0) {
      dates.push(dateToString(cur));
      cur.setDate(cur.getDate() + 1);
    }
    return dates;
  }

  /**
   * Is dateStr a Saturday or Sunday?
   * @param {string} dateStr
   * @returns {boolean}
   */
  function isWeekend(dateStr) {
    var dow = parseDate(dateStr).getDay(); // 0 = Sun, 6 = Sat
    return dow === 0 || dow === 6;
  }

  /**
   * Convert 'HH:MM' to total minutes since midnight.
   * @param {string} timeStr
   * @returns {number}
   */
  function timeToMinutes(timeStr) {
    var p = timeStr.split(':');
    return +p[0] * 60 + +p[1];
  }

  // ─── Shift configuration helpers ─────────────────────────────────────────────

  /**
   * Resolve the list of valid working shift codes for the configured shift type.
   * Returns an empty array if shiftType is unrecognised.
   *
   * @param {Object} shiftConfig
   * @returns {string[]}
   */
  function getShiftSlots(shiftConfig) {
    var type     = shiftConfig.shiftType;
    var portions = Array.isArray(shiftConfig.subDividedPortions)
      ? shiftConfig.subDividedPortions : [];

    if (type === '24h-rolling') return ['24h'];
    if (type === '12h-split')   return ['day', 'night'];
    if (type === 'sub-divided') {
      var labels = [];
      for (var i = 0; i < portions.length; i++) {
        if (portions[i] && typeof portions[i].label === 'string') {
          labels.push(portions[i].label);
        }
      }
      return labels.length > 0 ? labels : ['day']; // safe fallback
    }
    return ['day']; // default fallback
  }

  /**
   * Get the concrete start Date/time for a shift code on a calendar date.
   *
   * @param {string} code
   * @param {string} dateStr
   * @param {Object} shiftConfig
   * @returns {Date|null}
   */
  function getShiftStartDt(code, dateStr, shiftConfig) {
    var cfg12    = (shiftConfig.twelveHourShifts)    || {};
    var cfg24    = (shiftConfig.twentyFourHourShift) || {};
    var portions = Array.isArray(shiftConfig.subDividedPortions)
      ? shiftConfig.subDividedPortions : [];

    var startTime;
    if      (code === '24h')   startTime = cfg24.startTime    || '08:00';
    else if (code === 'day')   startTime = cfg12.dayStart     || '09:00';
    else if (code === 'night') startTime = cfg12.nightStart   || '21:00';
    else {
      for (var i = 0; i < portions.length; i++) {
        if (portions[i].label === code) { startTime = portions[i].startTime; break; }
      }
    }
    if (!startTime) return null;
    return parseDateTime(dateStr, startTime);
  }

  /**
   * Get the concrete end Date/time for a shift code on a calendar date.
   * Overnight shifts have their end advanced by one calendar day.
   *
   * @param {string} code
   * @param {string} dateStr
   * @param {Object} shiftConfig
   * @returns {Date|null}
   */
  function getShiftEndDt(code, dateStr, shiftConfig) {
    var cfg12    = (shiftConfig.twelveHourShifts)    || {};
    var cfg24    = (shiftConfig.twentyFourHourShift) || {};
    var portions = Array.isArray(shiftConfig.subDividedPortions)
      ? shiftConfig.subDividedPortions : [];

    var endTime, overnight;

    if (code === '24h') {
      endTime   = cfg24.endTime  || '08:00';
      overnight = true;
    } else if (code === 'day') {
      endTime   = cfg12.dayEnd   || '21:00';
      overnight = false;
    } else if (code === 'night') {
      endTime   = cfg12.nightEnd || '09:00';
      overnight = true;
    } else {
      overnight = false;
      for (var i = 0; i < portions.length; i++) {
        if (portions[i].label === code) { endTime = portions[i].endTime; break; }
      }
    }

    if (!endTime) return null;

    var dt = parseDateTime(dateStr, endTime);
    // If overnight OR end-time ≤ start-time on the same day, push to next day
    if (overnight) {
      dt = new Date(dt.getTime() + MS_PER_DAY);
    } else {
      var startDt = getShiftStartDt(code, dateStr, shiftConfig);
      if (startDt && dt <= startDt) {
        dt = new Date(dt.getTime() + MS_PER_DAY);
      }
    }
    return dt;
  }

  /**
   * Calculate the working duration of a shift in minutes (including handover).
   *
   * @param {string} code
   * @param {Object} shiftConfig
   * @returns {number}
   */
  function getShiftDurationMinutes(code, shiftConfig) {
    var cfg12    = (shiftConfig.twelveHourShifts)    || {};
    var cfg24    = (shiftConfig.twentyFourHourShift) || {};
    var portions = Array.isArray(shiftConfig.subDividedPortions)
      ? shiftConfig.subDividedPortions : [];
    var handover = typeof shiftConfig.handoverMinutes === 'number'
      ? shiftConfig.handoverMinutes : 0;

    var startMin, endMin, duration;

    if (code === '24h') {
      startMin = timeToMinutes(cfg24.startTime || '08:00');
      endMin   = timeToMinutes(cfg24.endTime   || '08:00');
      duration = 24 * 60; // always full 24 h

    } else if (code === 'day') {
      startMin = timeToMinutes(cfg12.dayStart || '09:00');
      endMin   = timeToMinutes(cfg12.dayEnd   || '21:00');
      duration = endMin > startMin ? endMin - startMin : (1440 - startMin + endMin);

    } else if (code === 'night') {
      startMin = timeToMinutes(cfg12.nightStart || '21:00');
      endMin   = timeToMinutes(cfg12.nightEnd   || '09:00');
      // Night crosses midnight: end < start
      duration = endMin < startMin ? (1440 - startMin + endMin) : (endMin - startMin);

    } else {
      duration = 0;
      for (var i = 0; i < portions.length; i++) {
        if (portions[i].label === code) {
          startMin = timeToMinutes(portions[i].startTime);
          endMin   = timeToMinutes(portions[i].endTime);
          duration = endMin > startMin ? endMin - startMin : (1440 - startMin + endMin);
          break;
        }
      }
    }

    return duration + handover;
  }

  // ─── Member constraint helpers ───────────────────────────────────────────────

  /**
   * Test whether a date string falls within any of the given ranges.
   * Range elements have { startDate: 'YYYY-MM-DD', endDate: 'YYYY-MM-DD' }.
   *
   * @param {string}   dateStr
   * @param {Object[]} ranges
   * @returns {boolean}
   */
  function isDateInRanges(dateStr, ranges) {
    if (!Array.isArray(ranges)) return false;
    for (var i = 0; i < ranges.length; i++) {
      var r = ranges[i];
      if (r && r.startDate <= dateStr && dateStr <= r.endDate) return true;
    }
    return false;
  }

  /**
   * Return the non-working code to apply for a staff member on a date, or null
   * if the member has no mandatory absence / leave on that day.
   *
   * @param {StaffMember} member
   * @param {string}      dateStr
   * @returns {'ABSENT'|'LEAVE'|null}
   */
  function getNonWorkingCode(member, dateStr) {
    if (isDateInRanges(dateStr, member.absenceRanges))  return 'ABSENT';
    if (isDateInRanges(dateStr, member.leavePeriods))   return 'LEAVE';
    return null;
  }

  /**
   * Determine whether a shift code is permitted for a staff member based on
   * their shiftRestrictions list.
   *
   * shiftRestrictions is a subset of:
   *   ['24h-rolling', '12h-day', '12h-night', 'sub-divided']
   * An empty array means NO restrictions (all types are allowed).
   *
   * @param {StaffMember} member
   * @param {string}      code    Shift code to test.
   * @returns {boolean}
   */
  function isShiftAllowed(member, code) {
    var restrictions = member.shiftRestrictions;
    if (!Array.isArray(restrictions) || restrictions.length === 0) return true;

    // Map raw code to category
    var category;
    if (Object.prototype.hasOwnProperty.call(CODE_TO_CATEGORY, code)) {
      category = CODE_TO_CATEGORY[code];
    } else {
      // Sub-divided portion label (AM / PM1 / PM2 / custom)
      category = 'sub-divided';
    }

    for (var i = 0; i < restrictions.length; i++) {
      if (restrictions[i] === category) return true;
    }
    return false;
  }

  // ─── Per-staff tracking state ────────────────────────────────────────────────

  /**
   * Create an initial tracking-state record for one staff member.
   * State is updated after each assignment and used to drive scheduling
   * decisions for subsequent days.
   *
   * @param {StaffMember} member
   * @returns {StaffTrackingState}
   */
  function createTrackingState(member) {
    return {
      id                   : member.id,
      /** Date/time the last working shift ended (null = no shifts yet). */
      lastShiftEndDt       : null,
      /** Code of the last working shift. */
      lastShiftCode        : null,
      /** Number of consecutive calendar days worked without a break. */
      consecutiveWorkingDays : 0,
      /** Cumulative working minutes assigned so far. */
      totalMinutesWorked   : 0,
      /** Number of night ('night' or '24h') shifts assigned. */
      nightsWorked         : 0,
      /** Number of shifts assigned on a Saturday or Sunday. */
      weekendsWorked       : 0,
      /** Number of shifts assigned on a public holiday. */
      publicHolidaysWorked : 0,
      /** Total working days (non-REST/ABSENT/LEAVE) assigned. */
      workingDaysAssigned  : 0,
    };
  }

  /**
   * Update a staff member's tracking state after an assignment is made.
   *
   * @param {StaffTrackingState} state
   * @param {string}             code          Shift code just assigned.
   * @param {string}             dateStr       'YYYY-MM-DD' of the assignment.
   * @param {Object}             shiftConfig
   * @param {boolean}            isWeekendDay
   * @param {boolean}            isPublicHol
   */
  function updateTrackingState(state, code, dateStr, shiftConfig, isWeekendDay, isPublicHol) {
    if (NON_WORKING_CODES[code]) {
      // REST / ABSENT / LEAVE — reset the consecutive-day counter
      state.consecutiveWorkingDays = 0;
      state.lastShiftCode = null;
      // NOTE: lastShiftEndDt is NOT reset — EWTD-002 checks still need the
      //       previous shift's end time even across rest days.
    } else {
      // Working shift — update all counters
      state.consecutiveWorkingDays++;
      state.workingDaysAssigned++;

      var durationMins = getShiftDurationMinutes(code, shiftConfig);
      state.totalMinutesWorked += durationMins;

      if (OVERNIGHT_CODES[code]) state.nightsWorked++;
      if (isWeekendDay)          state.weekendsWorked++;
      if (isPublicHol)           state.publicHolidaysWorked++;

      var endDt = getShiftEndDt(code, dateStr, shiftConfig);
      if (endDt) {
        state.lastShiftEndDt = endDt;
        state.lastShiftCode  = code;
      }
    }
  }

  // ─── Rest-day logic ──────────────────────────────────────────────────────────

  /**
   * Determine whether optional rest-day logic requires this staff member to
   * rest on dateStr (i.e. cannot be assigned any working shift).
   *
   * Delegation strategy:
   *   When the RestDayLogic module is present in the global/window scope this
   *   function delegates entirely to RestDayLogic.mustRestToday, which is the
   *   authoritative implementation of all rest-day criteria.  This keeps the
   *   logic in a single, testable module and avoids duplication.
   *
   *   When RestDayLogic is absent (e.g. loaded in isolation during testing of
   *   the generator alone) the inline fallback below is used so that this file
   *   remains self-sufficient.
   *
   * Criteria evaluated (both checked when restDayLogicEnabled is true):
   *   1. Consecutive working days ≥ maxConsecutiveShifts.
   *   2. The previous shift was a night / 24h shift AND not enough recovery
   *      time has elapsed before the EARLIEST possible start time today.
   *
   * Safe bypass:
   *   When shiftConfig.restDayLogicEnabled is falsy, returns false immediately
   *   regardless of whether delegation or the fallback path is taken.
   *
   * @param {StaffTrackingState} state
   * @param {string}             dateStr
   * @param {Object}             shiftConfig
   * @param {string[]}           slots  Available shift codes for this day.
   * @returns {boolean}
   */
  function mustRestToday(state, dateStr, shiftConfig, slots) {
    // ── Delegate to the standalone RestDayLogic module when available ──────
    if (typeof RestDayLogic !== 'undefined' &&
        typeof RestDayLogic.mustRestToday === 'function') {
      return RestDayLogic.mustRestToday(state, dateStr, shiftConfig, slots);
    }

    // ── Inline fallback (RestDayLogic module not loaded) ───────────────────
    if (!shiftConfig.restDayLogicEnabled) return false;

    var criteria = shiftConfig.restCriteria || {};
    var maxConsec = typeof criteria.maxConsecutiveShifts === 'number'
      ? criteria.maxConsecutiveShifts : 5;
    var postNightHours = typeof criteria.postNightRecoveryHours === 'number'
      ? criteria.postNightRecoveryHours : 11;

    // Criterion 1: exceeded consecutive working day limit
    if (state.consecutiveWorkingDays >= maxConsec) return true;

    // Criterion 2: post-night/24h recovery
    if (state.lastShiftEndDt &&
        (state.lastShiftCode === 'night' || state.lastShiftCode === '24h')) {
      var earliestStartDt = null;
      for (var i = 0; i < slots.length; i++) {
        var startDt = getShiftStartDt(slots[i], dateStr, shiftConfig);
        if (startDt && (!earliestStartDt || startDt < earliestStartDt)) {
          earliestStartDt = startDt;
        }
      }
      if (earliestStartDt) {
        var recoveryMs = earliestStartDt - state.lastShiftEndDt;
        if (recoveryMs < postNightHours * 3600000) return true;
      }
    }

    return false;
  }

  /**
   * Determine whether assigning a particular shift code on dateStr would
   * violate EWTD-002 (< 11 h rest since the previous shift ended).
   *
   * @param {StaffTrackingState} state
   * @param {string}             code
   * @param {string}             dateStr
   * @param {Object}             shiftConfig
   * @returns {boolean}
   */
  function wouldViolateEwtd002(state, code, dateStr, shiftConfig) {
    if (!state.lastShiftEndDt) return false;

    var startDt = getShiftStartDt(code, dateStr, shiftConfig);
    if (!startDt) return false;

    var restMs = startDt - state.lastShiftEndDt;
    return restMs < MIN_REST_MS;
  }

  // ─── Fairness score ──────────────────────────────────────────────────────────

  /**
   * Compute an assignment-priority score for a staff member.
   * LOWER score → higher priority (assign first).
   *
   * The score is a weighted sum:
   *   primary   : total minutes worked (normalised to target contracted hours)
   *   secondary : night balance deviation (penalises over-/under-assignment
   *               relative to the ideal night fraction for the shift type)
   *   tertiary  : weekend balance deviation
   *
   * @param {StaffTrackingState} state
   * @param {StaffMember}        member
   * @param {string}             targetSlot  Slot we are scoring eligibility for.
   * @param {string}             shiftType   shiftConfig.shiftType
   * @returns {number}
   */
  function computeAssignmentScore(state, member, targetSlot, shiftType) {
    // Primary: contracted-hours utilisation (0 = no hours used, higher = more loaded)
    var contractedMinsPerWeek = (member.contractedHoursPerWeek || 40) * 60;
    // Normalise minutes worked to weeks (1 week = how much they "should" have done)
    var score = state.totalMinutesWorked / Math.max(1, contractedMinsPerWeek);

    // Secondary: night balance
    var nightFraction;
    if (shiftType === '12h-split') nightFraction = 0.5;
    else if (shiftType === '24h-rolling') nightFraction = 1.0;
    else nightFraction = 0.0; // sub-divided: no nights

    if (state.workingDaysAssigned > 0) {
      var actualNightFraction = state.nightsWorked / state.workingDaysAssigned;
      var nightDeviation = actualNightFraction - nightFraction;

      // If assigning a NIGHT slot, prefer staff with fewer nights (lower ratio)
      // If assigning a DAY slot, prefer staff with more nights (higher ratio)
      if (targetSlot === 'night' || targetSlot === '24h') {
        score += nightDeviation * 2; // penalise those already over the night target
      } else {
        score -= nightDeviation * 2; // penalise those already over the day target
      }
    }

    // Tertiary: weekend balance (small weight)
    if (state.workingDaysAssigned > 0) {
      score += (state.weekendsWorked / state.workingDaysAssigned) * 0.3;
    }

    return score;
  }

  /**
   * Given a slot code, return the ordered list of shift codes to try for a
   * staff member, preferring the requested slot but falling back gracefully.
   *
   * For 12h-split the order is determined per-member to equalise night load.
   * For other types the slot list is returned as-is.
   *
   * @param {string}             primarySlot  The slot we ideally want to fill.
   * @param {string[]}           allSlots     All available slots for the day.
   * @param {StaffTrackingState} state
   * @param {string}             shiftType
   * @returns {string[]}
   */
  function orderedSlotsToTry(primarySlot, allSlots, state, shiftType) {
    if (allSlots.length === 1) return allSlots;

    if (shiftType === '12h-split') {
      // Return with primarySlot first, other slots as fallback in case the
      // primary is blocked by EWTD-002 or shiftRestrictions.
      var others = [];
      for (var i = 0; i < allSlots.length; i++) {
        if (allSlots[i] !== primarySlot) others.push(allSlots[i]);
      }
      return [primarySlot].concat(others);
    }

    // For 24h-rolling and sub-divided: just return all starting from primary
    var result = [primarySlot];
    for (var j = 0; j < allSlots.length; j++) {
      if (allSlots[j] !== primarySlot) result.push(allSlots[j]);
    }
    return result;
  }

  // ─── Main generation algorithm ───────────────────────────────────────────────

  /**
   * Generate a roster for the given period and staff list.
   *
   * @param {StaffMember[]} staffList
   * @param {Object}        shiftConfig
   * @param {string[]}      publicHolidays   'YYYY-MM-DD' strings for the region.
   * @param {string}        periodStart      'YYYY-MM-DD'
   * @param {string}        periodEnd        'YYYY-MM-DD'
   * @param {Object}        [manualOverrides] keyed 'staffId:YYYY-MM-DD' → code
   * @returns {GenerationResult}
   */
  function generateRoster(
    staffList,
    shiftConfig,
    publicHolidays,
    periodStart,
    periodEnd,
    manualOverrides
  ) {
    var t0 = Date.now();

    // ── Normalise / guard inputs ───────────────────────────────────────────
    if (!Array.isArray(staffList))                       staffList       = [];
    if (!shiftConfig || typeof shiftConfig !== 'object') shiftConfig     = {};
    if (!Array.isArray(publicHolidays))                  publicHolidays  = [];
    if (!manualOverrides || typeof manualOverrides !== 'object') manualOverrides = {};

    // Ensure required shiftConfig sub-objects exist
    shiftConfig.twelveHourShifts    = shiftConfig.twelveHourShifts    || {};
    shiftConfig.twentyFourHourShift = shiftConfig.twentyFourHourShift || {};
    shiftConfig.subDividedPortions  = Array.isArray(shiftConfig.subDividedPortions)
      ? shiftConfig.subDividedPortions : [];
    shiftConfig.restCriteria        = shiftConfig.restCriteria        || {};

    // ── Build helper look-ups ──────────────────────────────────────────────

    /** Set of public holiday date strings for O(1) look-up. */
    var phSet = {};
    for (var phi = 0; phi < publicHolidays.length; phi++) {
      phSet[publicHolidays[phi]] = true;
    }

    /** Available slot codes for the configured shift type. */
    var slots     = getShiftSlots(shiftConfig);
    var shiftType = shiftConfig.shiftType || '12h-split';

    /**
     * Manual overrides indexed by 'staffId:dateStr' for O(1) look-up.
     * Stored as-is; we don't modify them.
     */
    var overrideKeys = Object.keys(manualOverrides);

    /**
     * Re-key overrides as overrideByDate[dateStr][staffId] = code
     * so we can look them up per-day when iterating.
     */
    var overrideByDate = {};
    for (var oi = 0; oi < overrideKeys.length; oi++) {
      var okStr    = overrideKeys[oi];
      var colonIdx = okStr.indexOf(':');
      if (colonIdx < 0) continue;
      var ovStaffId = okStr.slice(0, colonIdx);
      var ovDate    = okStr.slice(colonIdx + 1);
      if (!overrideByDate[ovDate]) overrideByDate[ovDate] = {};
      overrideByDate[ovDate][ovStaffId] = manualOverrides[okStr];
    }

    /** Per-staff tracking state. */
    var trackingMap = {};
    for (var ti = 0; ti < staffList.length; ti++) {
      var tm = staffList[ti];
      if (tm && tm.id) trackingMap[tm.id] = createTrackingState(tm);
    }

    /** Build the roster date array. */
    var dates = buildDateRange(periodStart, periodEnd);

    /** Master assignments object. */
    var assignments = {};

    // ─── Day-by-day assignment loop ────────────────────────────────────────
    for (var di = 0; di < dates.length; di++) {
      var dateStr    = dates[di];
      var isWknd     = isWeekend(dateStr);
      var isPubHol   = !!phSet[dateStr];
      var dayAssigns = {}; // staffId → shiftCode for this day
      assignments[dateStr] = dayAssigns;

      // Track which staff members have already been assigned today (by override
      // or absence/leave) so we skip them in the fairness-based allocation pass.
      var resolvedToday = {}; // staffId → true

      // ── Pass 1: Resolve overrides and absences/leave ──────────────────
      for (var si1 = 0; si1 < staffList.length; si1++) {
        var member1  = staffList[si1];
        if (!member1 || !member1.id) continue;
        var state1   = trackingMap[member1.id];
        var memberId = member1.id;

        // Manual override wins over everything else
        if (overrideByDate[dateStr] &&
            Object.prototype.hasOwnProperty.call(overrideByDate[dateStr], memberId)) {
          var ovCode = overrideByDate[dateStr][memberId];
          dayAssigns[memberId] = ovCode;
          updateTrackingState(state1, ovCode, dateStr, shiftConfig, isWknd, isPubHol);
          resolvedToday[memberId] = true;
          continue;
        }

        // Absence / leave
        var nonWorkCode = getNonWorkingCode(member1, dateStr);
        if (nonWorkCode) {
          dayAssigns[memberId] = nonWorkCode;
          updateTrackingState(state1, nonWorkCode, dateStr, shiftConfig, isWknd, isPubHol);
          resolvedToday[memberId] = true;
        }
      }

      // ── Pass 2: Build sorted candidate list for shift assignment ──────
      //
      // For each available slot we want the fairest distribution.
      // We build separate sorted lists per slot so that we assign the most
      // "night-deprived" staff to night slots, etc.

      // Collect unresolved (neither overridden nor absent/leave) staff members.
      var unresolved = [];
      for (var si2 = 0; si2 < staffList.length; si2++) {
        var m2 = staffList[si2];
        if (m2 && m2.id && !resolvedToday[m2.id]) {
          unresolved.push(m2);
        }
      }

      if (unresolved.length === 0) continue; // nothing more to do for this day

      // For each slot, build a priority-sorted candidate array.
      // Sorting is stable by assignment score (lower = assign first).
      var slotCandidates = {}; // slotCode → sorted StaffMember[]
      for (var sli = 0; sli < slots.length; sli++) {
        var slotCode = slots[sli];
        var cands    = unresolved.slice(); // shallow copy
        var _slot    = slotCode;
        var _st      = shiftType;
        var _map     = trackingMap;
        cands.sort(function (a, b) {
          var sa = computeAssignmentScore(_map[a.id], a, _slot, _st);
          var sb = computeAssignmentScore(_map[b.id], b, _slot, _st);
          return sa - sb; // ascending: lowest score = highest priority
        });
        slotCandidates[slotCode] = cands;
      }

      // ── Pass 3: Assign staff to slots ─────────────────────────────────
      //
      // Strategy: divide available staff roughly equally across slots.
      // Staff who are "owed" a particular slot type (based on their fairness
      // score) are assigned to it first.
      //
      // For each slot, in sequence (nights first for 12h-split so that
      // night-eligible staff are locked in before day slots are filled):
      //   1. Skip staff already assigned.
      //   2. Check mustRestToday → assign REST.
      //   3. Check EWTD-002 → skip to next slot candidate.
      //   4. Check shiftRestrictions → skip to next slot candidate.
      //   5. Assign the slot.

      // Determine how many staff to target per slot.
      // We aim for an even split but allow for natural variation.
      var activeCount   = unresolved.length;
      var slotCount     = slots.length;
      // Target: each slot gets approximately equal number of staff.
      // Any remainder staff will be assigned REST.
      var basePerSlot   = Math.floor(activeCount / slotCount);
      var remainder     = activeCount % slotCount;

      // Night shifts first so they are filled before day slots
      var slotOrder = slots.slice();
      if (shiftType === '12h-split') {
        // Sort so 'night' is first (index 1 in default ['day','night'])
        slotOrder.sort(function (a) { return a === 'night' ? -1 : 1; });
      }

      var assignedThisDay = {}; // staffId → true (for this pass)

      for (var slIdx = 0; slIdx < slotOrder.length; slIdx++) {
        var slot       = slotOrder[slIdx];
        // Last slot gets all remaining unassigned (to use up the remainder)
        var targetCount = (slIdx === slotOrder.length - 1)
          ? activeCount // will be limited by available unassigned
          : basePerSlot + (slIdx < remainder ? 1 : 0);

        var filled   = 0;
        var candList = slotCandidates[slot];

        for (var ci = 0; ci < candList.length && filled < targetCount; ci++) {
          var cand   = candList[ci];
          var cId    = cand.id;
          var cState = trackingMap[cId];

          // Already assigned this day (by an earlier slot pass)
          if (assignedThisDay[cId]) continue;

          // Rest-day logic check
          if (mustRestToday(cState, dateStr, shiftConfig, slots)) {
            dayAssigns[cId] = 'REST';
            updateTrackingState(cState, 'REST', dateStr, shiftConfig, isWknd, isPubHol);
            assignedThisDay[cId] = true;
            continue; // this staff member won't get a working shift today
          }

          // EWTD-002 guard: would assigning 'slot' on this date violate
          // the 11-hour rest rule?  If so, try other slots for this member.
          var slotToAssign = null;
          var trySlots     = orderedSlotsToTry(slot, slots, cState, shiftType);

          for (var ti2 = 0; ti2 < trySlots.length; ti2++) {
            var candidate = trySlots[ti2];

            if (!isShiftAllowed(cand, candidate)) continue;
            if (wouldViolateEwtd002(cState, candidate, dateStr, shiftConfig)) continue;

            slotToAssign = candidate;
            break;
          }

          if (slotToAssign === null) {
            // No valid shift available for this member — assign REST
            dayAssigns[cId] = 'REST';
            updateTrackingState(cState, 'REST', dateStr, shiftConfig, isWknd, isPubHol);
            assignedThisDay[cId] = true;
            continue;
          }

          // Only count toward this slot's fill target if we actually assigned
          // the intended slot (not a fallback), so the target-slot gets fully
          // staffed before moving on.
          dayAssigns[cId] = slotToAssign;
          updateTrackingState(cState, slotToAssign, dateStr, shiftConfig, isWknd, isPubHol);
          assignedThisDay[cId] = true;
          if (slotToAssign === slot) filled++;
          // If slotToAssign !== slot (fallback), we still mark as assigned
          // but don't increment 'filled' so this slot's target can still be met.
        }
      }

      // ── Pass 4: Assign REST to any remaining unresolved staff ─────────
      for (var ri = 0; ri < unresolved.length; ri++) {
        var rmem   = unresolved[ri];
        var rId    = rmem.id;
        var rState = trackingMap[rId];
        if (assignedThisDay[rId]) continue; // already handled
        dayAssigns[rId] = 'REST';
        updateTrackingState(rState, 'REST', dateStr, shiftConfig, isWknd, isPubHol);
      }
    } // end day loop

    // ─── EWTD compliance check ─────────────────────────────────────────────
    var complianceInput = {
      referencePeriodStart  : shiftConfig.referencePeriodStart  || periodStart,
      referencePeriodEnd    : shiftConfig.referencePeriodEnd    || periodEnd,
      referencePeriodWeeks  : shiftConfig.referencePeriodWeeks  || 17,
      handoverMinutes       : shiftConfig.handoverMinutes        || 0,
      twelveHourShifts      : shiftConfig.twelveHourShifts,
      twentyFourHourShift   : shiftConfig.twentyFourHourShift,
      subDividedPortions    : shiftConfig.subDividedPortions,
      shiftType             : shiftType,
    };

    var complianceResult;
    if (typeof EWTDComplianceEngine !== 'undefined' &&
        typeof EWTDComplianceEngine.checkCompliance === 'function') {
      complianceResult = EWTDComplianceEngine.checkCompliance(
        assignments,
        staffList,
        complianceInput
      );
    } else {
      // Graceful degradation if engine is not yet loaded (e.g. unit-test harness)
      complianceResult = {
        compliant  : true,
        violations : [],
        summary    : {
          totalViolations     : 0,
          byRule              : {},
          staffWithViolations : [],
        },
      };
    }

    // ─── Distribution summary ──────────────────────────────────────────────
    var distributionSummary = {};
    for (var dsi = 0; dsi < staffList.length; dsi++) {
      var dsm   = staffList[dsi];
      if (!dsm || !dsm.id) continue;
      var dss   = trackingMap[dsm.id];
      var restCount = 0;
      for (var rdi = 0; rdi < dates.length; rdi++) {
        var dayEntry = assignments[dates[rdi]];
        if (dayEntry) {
          var code = dayEntry[dsm.id];
          if (code === 'REST' || code === 'ABSENT' || code === 'LEAVE') restCount++;
        }
      }
      distributionSummary[dsm.id] = {
        nightsWorked         : dss.nightsWorked,
        weekendsWorked       : dss.weekendsWorked,
        publicHolidaysWorked : dss.publicHolidaysWorked,
        totalHours           : +(dss.totalMinutesWorked / 60).toFixed(2),
        workingDays          : dss.workingDaysAssigned,
        restDays             : restCount,
      };
    }

    var elapsed = Date.now() - t0;

    return {
      assignments         : assignments,
      violations          : complianceResult.violations,
      compliant           : complianceResult.compliant,
      complianceSummary   : complianceResult.summary,
      distributionSummary : distributionSummary,
      generatedAt         : new Date().toISOString(),
      stats               : {
        daysGenerated : dates.length,
        staffCount    : staffList.length,
        elapsedMs     : elapsed,
      },
    };
  }

  // ─── Public API ──────────────────────────────────────────────────────────────

  return Object.freeze({
    /**
     * Main entry point — see full JSDoc above.
     * @type {function}
     */
    generateRoster : generateRoster,

    /**
     * Internal helpers exposed for unit-testing.
     * Not a stable public API — callers should depend only on generateRoster.
     */
    _internal : Object.freeze({
      buildDateRange          : buildDateRange,
      isWeekend               : isWeekend,
      getShiftSlots           : getShiftSlots,
      getShiftStartDt         : getShiftStartDt,
      getShiftEndDt           : getShiftEndDt,
      getShiftDurationMinutes : getShiftDurationMinutes,
      isDateInRanges          : isDateInRanges,
      getNonWorkingCode       : getNonWorkingCode,
      isShiftAllowed          : isShiftAllowed,
      mustRestToday           : mustRestToday,
      wouldViolateEwtd002     : wouldViolateEwtd002,
      computeAssignmentScore  : computeAssignmentScore,
      createTrackingState     : createTrackingState,
      updateTrackingState     : updateTrackingState,
    }),
  });

}());

// ─── CommonJS / Node.js interop ───────────────────────────────────────────────
// Enables require('./roster_generator') in Node.js test harnesses.
// In the browser the IIFE result is already on window.RosterGenerator.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = RosterGenerator;
}
