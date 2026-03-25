/**
 * medRoster — Rest-Day Logic Module
 * ===================================
 * Standalone module that encapsulates all optional rest-day rostering logic.
 * Invoked by the RosterGenerator when shiftConfig.restDayLogicEnabled is true;
 * safely returns false (no forced rest) when the toggle is off.
 *
 * ─── Public API ──────────────────────────────────────────────────────────────
 *
 *   RestDayLogic.mustRestToday(state, dateStr, shiftConfig, slots)
 *     → boolean
 *     Master decision function.  Returns true only when the toggle is on AND
 *     at least one configured criterion is triggered.
 *
 * ─── Configurable criteria (via shiftConfig.restCriteria) ───────────────────
 *
 *   maxConsecutiveShifts       {number}  Maximum consecutive working days
 *                                        before a mandatory rest day is forced.
 *                                        Default: 5.
 *
 *   postNightRecoveryHours     {number}  Minimum hours that must elapse between
 *                                        the end of a night/24h shift and the
 *                                        start of the earliest available shift
 *                                        on the following day before the member
 *                                        may be rostered again.
 *                                        Default: 11.
 *
 * ─── Toggle bypass ───────────────────────────────────────────────────────────
 *
 *   When shiftConfig.restDayLogicEnabled is falsy, mustRestToday() returns
 *   false immediately without performing any criterion checks.  All other
 *   public and internal helpers respect this contract: the module is entirely
 *   inert when the feature is disabled.
 *
 * ─── Input types ─────────────────────────────────────────────────────────────
 *
 *   state       {StaffTrackingState}
 *     {
 *       consecutiveWorkingDays : number,   — days worked without a break
 *       lastShiftEndDt         : Date|null, — end time of last working shift
 *       lastShiftCode          : string|null, — code of last working shift
 *     }
 *
 *   dateStr     {string}   'YYYY-MM-DD' — the calendar day being evaluated.
 *
 *   shiftConfig {ShiftConfig}
 *     {
 *       restDayLogicEnabled    : boolean,
 *       restCriteria           : { maxConsecutiveShifts, postNightRecoveryHours },
 *       shiftType              : '24h-rolling'|'12h-split'|'sub-divided',
 *       twelveHourShifts       : { dayStart, nightStart, ... },
 *       twentyFourHourShift    : { startTime, ... },
 *       subDividedPortions     : [{ label, startTime, endTime }],
 *     }
 *
 *   slots       {string[]} — available shift codes for the day (e.g. ['day','night']).
 *
 * ─── Integration ─────────────────────────────────────────────────────────────
 *
 *   Load this script before roster_generator.js.  RosterGenerator will detect
 *   RestDayLogic in the global/window scope and delegate to it automatically.
 *   When RestDayLogic is absent, RosterGenerator falls back to its own inline
 *   implementation, so neither file is a hard dependency of the other.
 *
 * ─── Compatibility ───────────────────────────────────────────────────────────
 *   Chrome stable, Firefox stable, Edge stable.
 *   Works under file:// protocol and any path-based URL.
 *   No external dependencies; fully offline-capable.
 */

'use strict';

var RestDayLogic = (function () {

  // ─── Module-level defaults ───────────────────────────────────────────────────

  /** Default maximum consecutive working days before a rest day is forced. */
  var DEFAULT_MAX_CONSECUTIVE_SHIFTS = 5;

  /** Default minimum recovery hours required after a night/24h shift. */
  var DEFAULT_POST_NIGHT_RECOVERY_HOURS = 11;

  /**
   * Shift codes that represent overnight / long shifts requiring post-shift
   * recovery time before the member may be rostered again.
   */
  var OVERNIGHT_CODES = Object.freeze({ night: true, '24h': true });

  /** Milliseconds per hour (convenience constant). */
  var MS_PER_HOUR = 3600000;

  // ─── Internal time-parsing helpers ──────────────────────────────────────────
  //
  // These are self-contained copies of the minimal date-arithmetic needed to
  // evaluate post-night recovery windows.  The module deliberately does not
  // depend on RosterGenerator's internal helpers so that it can be loaded
  // independently (e.g. in isolation during unit testing).

  /**
   * Parse 'YYYY-MM-DD' + 'HH:MM' → local Date/time object.
   *
   * @param {string} dateStr  'YYYY-MM-DD'
   * @param {string} timeStr  'HH:MM'
   * @returns {Date}
   */
  function parseDateTime(dateStr, timeStr) {
    var dp = dateStr.split('-');
    var tp = timeStr.split(':');
    return new Date(+dp[0], +dp[1] - 1, +dp[2], +tp[0], +tp[1], 0, 0);
  }

  /**
   * Resolve the start-time string for a shift code from the shift configuration.
   * Returns null if the code cannot be resolved.
   *
   * @param {string} code         Shift code (e.g. 'day', 'night', '24h', 'AM').
   * @param {Object} shiftConfig
   * @returns {string|null}       'HH:MM' or null.
   */
  function resolveShiftStartTime(code, shiftConfig) {
    var cfg12    = shiftConfig.twelveHourShifts    || {};
    var cfg24    = shiftConfig.twentyFourHourShift || {};
    var portions = Array.isArray(shiftConfig.subDividedPortions)
      ? shiftConfig.subDividedPortions : [];

    if (code === '24h')   return cfg24.startTime  || '08:00';
    if (code === 'day')   return cfg12.dayStart   || '09:00';
    if (code === 'night') return cfg12.nightStart || '21:00';

    // Sub-divided portion — look up by label
    for (var i = 0; i < portions.length; i++) {
      if (portions[i] && portions[i].label === code) {
        return portions[i].startTime || null;
      }
    }
    return null;
  }

  /**
   * Compute the concrete start Date/time for a shift code on a given date.
   * Returns null if the time cannot be resolved.
   *
   * @param {string} code
   * @param {string} dateStr  'YYYY-MM-DD'
   * @param {Object} shiftConfig
   * @returns {Date|null}
   */
  function getShiftStartDt(code, dateStr, shiftConfig) {
    var startTime = resolveShiftStartTime(code, shiftConfig);
    if (!startTime) return null;
    return parseDateTime(dateStr, startTime);
  }

  /**
   * From the list of available slot codes, find the Date/time of the earliest
   * shift start on dateStr.  Returns null if no slots have resolvable times.
   *
   * @param {string[]} slots
   * @param {string}   dateStr
   * @param {Object}   shiftConfig
   * @returns {Date|null}
   */
  function getEarliestShiftStartDt(slots, dateStr, shiftConfig) {
    var earliest = null;
    for (var i = 0; i < slots.length; i++) {
      var startDt = getShiftStartDt(slots[i], dateStr, shiftConfig);
      if (startDt && (!earliest || startDt < earliest)) {
        earliest = startDt;
      }
    }
    return earliest;
  }

  // ─── Criterion checkers ──────────────────────────────────────────────────────

  /**
   * Criterion 1 — Consecutive shift limit.
   *
   * Returns true when the number of consecutive working days already accumulated
   * meets or exceeds the configured maximum, meaning the member must rest today
   * to comply with the roster's consecutive-shift policy.
   *
   * @param {StaffTrackingState} state
   * @param {number}             maxConsecutiveShifts
   * @returns {boolean}
   */
  function checkConsecutiveShiftLimit(state, maxConsecutiveShifts) {
    var limit = (typeof maxConsecutiveShifts === 'number' && maxConsecutiveShifts > 0)
      ? maxConsecutiveShifts
      : DEFAULT_MAX_CONSECUTIVE_SHIFTS;

    return state.consecutiveWorkingDays >= limit;
  }

  /**
   * Criterion 2 — Post-night/24h shift recovery.
   *
   * Returns true when the previous shift was an overnight (night or 24h) shift
   * AND the gap between that shift's end time and the EARLIEST available shift
   * start time on dateStr is less than the configured minimum recovery hours.
   *
   * If the previous shift was not an overnight shift, or if there is no previous
   * shift recorded, this criterion is not triggered (returns false).
   *
   * @param {StaffTrackingState} state
   * @param {string}             dateStr        'YYYY-MM-DD'
   * @param {Object}             shiftConfig
   * @param {string[]}           slots          Available shift codes for the day.
   * @param {number}             recoveryHours  Minimum recovery hours required.
   * @returns {boolean}
   */
  function checkPostNightRecovery(state, dateStr, shiftConfig, slots, recoveryHours) {
    var minHours = (typeof recoveryHours === 'number' && recoveryHours >= 0)
      ? recoveryHours
      : DEFAULT_POST_NIGHT_RECOVERY_HOURS;

    // No previous shift recorded — criterion cannot trigger
    if (!state.lastShiftEndDt) return false;

    // Only applies after an overnight shift
    if (!OVERNIGHT_CODES[state.lastShiftCode]) return false;

    // Find the earliest possible shift the member could start today
    var earliestStartDt = getEarliestShiftStartDt(slots, dateStr, shiftConfig);

    // If we cannot determine any start time, be conservative and allow working
    if (!earliestStartDt) return false;

    var recoveryMs = earliestStartDt - state.lastShiftEndDt;
    return recoveryMs < minHours * MS_PER_HOUR;
  }

  // ─── Master decision function ────────────────────────────────────────────────

  /**
   * Determine whether optional rest-day logic requires a staff member to take
   * a mandatory rest day on dateStr.
   *
   * ── Toggle bypass ───────────────────────────────────────────────────────────
   * Returns false immediately when shiftConfig.restDayLogicEnabled is falsy,
   * ensuring zero impact on rosters generated with the feature disabled.
   *
   * ── Criteria evaluated (when toggle is on) ──────────────────────────────────
   *   1. Consecutive shift limit  — state.consecutiveWorkingDays ≥ maxConsecutiveShifts
   *   2. Post-night/24h recovery  — gap since overnight shift end < postNightRecoveryHours
   *
   * Either criterion independently forces a REST assignment; both are always
   * evaluated when the toggle is enabled.
   *
   * ── Configuration resolution ────────────────────────────────────────────────
   *   maxConsecutiveShifts     from shiftConfig.restCriteria.maxConsecutiveShifts
   *                            (default: 5 when absent or non-numeric)
   *   postNightRecoveryHours   from shiftConfig.restCriteria.postNightRecoveryHours
   *                            (default: 11 when absent or non-numeric)
   *
   * @param {StaffTrackingState} state
   * @param {string}             dateStr     'YYYY-MM-DD'
   * @param {Object}             shiftConfig Full ShiftConfig object from AppState.
   * @param {string[]}           slots       Available shift codes for dateStr.
   * @returns {boolean}  true → assign REST; false → eligible for a working shift.
   */
  function mustRestToday(state, dateStr, shiftConfig, slots) {
    // ── Safe bypass when feature is disabled ───────────────────────────────
    if (!shiftConfig || !shiftConfig.restDayLogicEnabled) return false;

    var criteria     = shiftConfig.restCriteria || {};
    var maxConsec    = typeof criteria.maxConsecutiveShifts === 'number'
      ? criteria.maxConsecutiveShifts : DEFAULT_MAX_CONSECUTIVE_SHIFTS;
    var postNightHrs = typeof criteria.postNightRecoveryHours === 'number'
      ? criteria.postNightRecoveryHours : DEFAULT_POST_NIGHT_RECOVERY_HOURS;

    // ── Criterion 1: exceeded consecutive working day limit ────────────────
    if (checkConsecutiveShiftLimit(state, maxConsec)) return true;

    // ── Criterion 2: insufficient post-night/24h recovery time ────────────
    if (checkPostNightRecovery(state, dateStr, shiftConfig, slots, postNightHrs)) return true;

    return false;
  }

  // ─── Public API ──────────────────────────────────────────────────────────────

  return Object.freeze({

    /**
     * Master entry point consumed by RosterGenerator.
     * Returns true → this staff member must rest on dateStr.
     * Returns false → eligible for normal shift assignment.
     *
     * @type {function(StaffTrackingState, string, Object, string[]):boolean}
     */
    mustRestToday: mustRestToday,

    /**
     * Default criterion values used when the shiftConfig does not specify them.
     * Exposed so that the persistence layer and UI can reference canonical defaults.
     */
    DEFAULT_CRITERIA: Object.freeze({
      maxConsecutiveShifts   : DEFAULT_MAX_CONSECUTIVE_SHIFTS,
      postNightRecoveryHours : DEFAULT_POST_NIGHT_RECOVERY_HOURS,
    }),

    /**
     * Internal helpers exposed for unit-testing and for RosterGenerator
     * to call individual criterion checks in isolation if needed.
     * Not a stable public API — callers should depend only on mustRestToday.
     */
    _internal: Object.freeze({
      checkConsecutiveShiftLimit : checkConsecutiveShiftLimit,
      checkPostNightRecovery     : checkPostNightRecovery,
      getShiftStartDt            : getShiftStartDt,
      getEarliestShiftStartDt    : getEarliestShiftStartDt,
      resolveShiftStartTime      : resolveShiftStartTime,
      parseDateTime              : parseDateTime,
    }),

  });

}());

// ─── CommonJS / Node.js interop ───────────────────────────────────────────────
// Enables require('./rest_day_logic') in Node.js test harnesses.
// In the browser the IIFE result is already on window.RestDayLogic.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = RestDayLogic;
}
