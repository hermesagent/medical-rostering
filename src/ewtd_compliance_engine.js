/**
 * medRoster — EWTD Compliance Engine
 * ====================================
 * Pure function module.  No side effects, no external dependencies, no I/O.
 *
 * Evaluates a proposed roster against all four mandatory EWTD rules:
 *
 *   EWTD-001  Maximum 48-hour average working week over the 17-week reference period
 *   EWTD-002  Minimum 11-hour rest between consecutive shifts
 *   EWTD-003  Minimum 20-minute in-shift break for any shift exceeding 6 hours
 *   EWTD-004  At least one rest day (24 h free from work) per 7-day period
 *
 * ─── Input contract ────────────────────────────────────────────────────────────
 *
 * checkCompliance(assignments, staffList, shiftConfig)
 *
 *   assignments  {Object}  Date-keyed roster assignments.
 *                          Shape: { 'YYYY-MM-DD': { staffId: shiftCodeOrEntry } }
 *
 *                          shiftCodeOrEntry is either:
 *                            a) a plain string shift code  (e.g. 'day', 'night', '24h', 'AM')
 *                            b) an object { code: string, breakMinutes?: number }
 *                               breakMinutes defaults to undefined (unrecorded) when omitted.
 *
 *                          Non-working codes: 'REST' | 'ABSENT' | 'LEAVE' | ''
 *
 *   staffList    {StaffMember[]}  Array from AppState.staff (id, name fields required).
 *
 *   shiftConfig  {ShiftConfig}   From AppState.shiftConfig.
 *                                Key fields used:
 *                                  .referencePeriodStart  'YYYY-MM-DD' | null
 *                                  .referencePeriodEnd    'YYYY-MM-DD' | null
 *                                  .referencePeriodWeeks  number (default 17)
 *                                  .handoverMinutes       number (added to each shift duration)
 *                                  .twelveHourShifts      { dayStart, dayEnd, nightStart, nightEnd }
 *                                  .twentyFourHourShift   { startTime, endTime }
 *                                  .subDividedPortions    [{ label, startTime, endTime }]
 *
 * ─── Output contract ───────────────────────────────────────────────────────────
 *
 * Returns: { compliant: boolean, violations: EWTDViolation[], summary: {...} }
 *
 * EWTDViolation shape:
 *   {
 *     ruleId:          'EWTD-001' | 'EWTD-002' | 'EWTD-003' | 'EWTD-004',
 *     ruleDescription: string,
 *     staffId:         string,
 *     staffName:       string,
 *     date:            string,   // 'YYYY-MM-DD' – primary date for the violation
 *     shiftA:          ShiftRef | null,  // first / only shift involved
 *     shiftB:          ShiftRef | null,  // second shift (EWTD-002 only)
 *     details:         object,   // rule-specific numeric context
 *     message:         string,   // human-readable description (suitable for UI display)
 *   }
 *
 * ShiftRef shape:
 *   { date: string, code: string, startTime: string, endTime: string,
 *     durationMinutes: number }
 *
 * ─── Break-rule (EWTD-003) note ───────────────────────────────────────────────
 *
 * The roster assignments data model stores only a shift CODE, not a break record.
 * EWTD-003 is therefore checked using the following resolution order:
 *
 *   1. If the assignment uses the extended { code, breakMinutes } form AND
 *      breakMinutes is explicitly set to a number < 20, flag as violation.
 *   2. If breakMinutes is not specified (simple string assignment), the engine
 *      uses the shift type's built-in assumption:
 *        '24h' / 'day' / 'night'  →  break assumed (30 min); COMPLIANT
 *        'AM' / 'PM1' / 'PM2'     →  shift ≤ 6 h; no break required; COMPLIANT
 *      This is appropriate for a PLANNING tool where standard templates
 *      are expected to include mandatory breaks as a matter of policy.
 *
 * Downstream modules (e.g. the roster generator) SHOULD populate breakMinutes
 * on every qualifying shift record so the engine can perform an accurate check.
 *
 * ─── Compatibility ─────────────────────────────────────────────────────────────
 * Chrome stable, Firefox stable, Edge stable.
 * Works under file:// protocol and any path-based URL (no root-relative paths).
 * No external dependencies; fully offline-capable.
 */

'use strict';

var EWTDComplianceEngine = (function () {

  // ─── EWTD rule identifiers ──────────────────────────────────────────────────

  /** @enum {string} */
  var RULES = Object.freeze({
    MAX_AVERAGE_WEEKLY_HOURS : 'EWTD-001',
    MIN_REST_BETWEEN_SHIFTS  : 'EWTD-002',
    MIN_IN_SHIFT_BREAK       : 'EWTD-003',
    MIN_REST_DAY_PER_WEEK    : 'EWTD-004',
  });

  var RULE_DESCRIPTIONS = Object.freeze({
    'EWTD-001': 'Maximum 48-hour average working week over 17-week reference period',
    'EWTD-002': 'Minimum 11-hour rest between consecutive shifts',
    'EWTD-003': 'Minimum 20-minute in-shift break for shifts exceeding 6 hours',
    'EWTD-004': 'At least one rest day per 7-day period',
  });

  // ─── Regulatory thresholds ──────────────────────────────────────────────────

  var DEFAULT_REFERENCE_WEEKS   = 17;   // EWTD Article 16 / NHS junior-doctor contract
  var MAX_AVG_WEEKLY_HOURS      = 48;   // EWTD Article 6
  var MIN_REST_HOURS            = 11;   // EWTD Article 3 (daily rest)
  var MIN_BREAK_MINUTES         = 20;   // EWTD Article 4
  var BREAK_THRESHOLD_HOURS     = 6;    // break required only for shifts > 6 h
  var MIN_WEEKLY_REST_DAYS      = 1;    // EWTD Article 5 (weekly rest)
  var DAYS_IN_REST_CHECK_WINDOW = 7;

  // Non-working shift codes — these days count as REST for compliance purposes.
  var NON_WORKING_CODES = Object.freeze({
    REST: true, ABSENT: true, LEAVE: true, '': true,
  });

  // ─── Helper utilities ───────────────────────────────────────────────────────

  /**
   * Pad a number to at least `len` digits with leading zeros.
   * Avoids relying on String.prototype.padStart for broadest compatibility.
   * @param {number} n
   * @param {number} len
   * @returns {string}
   */
  function pad(n, len) {
    var s = String(n);
    while (s.length < len) s = '0' + s;
    return s;
  }

  /**
   * Parse 'YYYY-MM-DD' to a local-midnight Date without UTC offset surprises.
   * @param {string} dateStr
   * @returns {Date}
   */
  function parseDate(dateStr) {
    var parts = dateStr.split('-');
    return new Date(+parts[0], +parts[1] - 1, +parts[2], 0, 0, 0, 0);
  }

  /**
   * Parse 'YYYY-MM-DD' + 'HH:MM' to a local Date/time.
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
   * Number of whole calendar days between two dates (unsigned).
   * Uses UTC midnight arithmetic to avoid DST-induced fractional days.
   * @param {Date} a
   * @param {Date} b
   * @returns {number}
   */
  function daysBetween(a, b) {
    var ta = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    var tb = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.round(Math.abs(tb - ta) / 86400000);
  }

  // ─── Shift resolution ───────────────────────────────────────────────────────

  /**
   * Default break assumptions (minutes) for each standard shift code.
   * Used when breakMinutes is not explicitly recorded.
   * Values ≥ MIN_BREAK_MINUTES mean the shift is treated as COMPLIANT for EWTD-003.
   *
   * @type {Object.<string, number>}
   */
  var DEFAULT_BREAK_MINUTES = {
    '24h'   : 60,   // 24-hour rolling — multiple breaks assumed
    'day'   : 30,   // 12 h day shift
    'night' : 30,   // 12 h night shift
    'AM'    : 0,    // 4 h sub-portion — under 6 h; no break required
    'PM1'   : 0,
    'PM2'   : 0,
  };

  /**
   * Resolve a shift code + date to a concrete ShiftWindow descriptor.
   * Returns null for non-working codes or unrecognised codes.
   *
   * @param {string}          code                 Shift code.
   * @param {string}          dateStr              'YYYY-MM-DD'
   * @param {Object}          shiftConfig          AppState.shiftConfig
   * @param {number|undefined} explicitBreakMinutes From extended assignment form.
   * @returns {ShiftWindow|null}
   */
  function resolveShiftWindow(code, dateStr, shiftConfig, explicitBreakMinutes) {
    if (!code || NON_WORKING_CODES[code]) return null;

    var cfg12    = (shiftConfig && shiftConfig.twelveHourShifts)    || {};
    var cfg24    = (shiftConfig && shiftConfig.twentyFourHourShift) || {};
    var portions = (shiftConfig && Array.isArray(shiftConfig.subDividedPortions))
      ? shiftConfig.subDividedPortions
      : [];
    var handover = (shiftConfig && typeof shiftConfig.handoverMinutes === 'number')
      ? shiftConfig.handoverMinutes
      : 0;

    var startTime, endTime, overnight;

    if (code === '24h') {
      startTime = cfg24.startTime || '08:00';
      endTime   = cfg24.endTime   || '08:00';
      overnight = true;                          // always spans to next calendar day

    } else if (code === 'day') {
      startTime = cfg12.dayStart  || '09:00';
      endTime   = cfg12.dayEnd    || '21:00';
      overnight = false;

    } else if (code === 'night') {
      startTime = cfg12.nightStart || '21:00';
      endTime   = cfg12.nightEnd   || '09:00';
      overnight = true;                          // ends next calendar day

    } else {
      // Sub-divided portion — look up by label in the configurable array
      var portion = null;
      for (var i = 0; i < portions.length; i++) {
        if (portions[i].label === code) { portion = portions[i]; break; }
      }
      if (!portion) return null; // unknown code — cannot determine times

      startTime = portion.startTime;
      endTime   = portion.endTime;
      overnight = false;
    }

    var startDt = parseDateTime(dateStr, startTime);
    var endDt   = parseDateTime(dateStr, endTime);

    if (overnight || endDt <= startDt) {
      // Shift crosses midnight — advance end into the next calendar day
      endDt = new Date(endDt.getTime() + 86400000);
    }

    // Effective working duration includes handover minutes (for EWTD hour-count)
    var durationMinutes = Math.round((endDt - startDt) / 60000) + handover;

    // Resolve break minutes
    var breakMinutes;
    var breakExplicit;
    if (typeof explicitBreakMinutes === 'number') {
      breakMinutes  = explicitBreakMinutes;
      breakExplicit = true;
    } else if (Object.prototype.hasOwnProperty.call(DEFAULT_BREAK_MINUTES, code)) {
      breakMinutes  = DEFAULT_BREAK_MINUTES[code];
      breakExplicit = false;
    } else {
      breakMinutes  = 0;   // conservative default for unknown codes
      breakExplicit = false;
    }

    return {
      date            : dateStr,
      code            : code,
      startTime       : startTime,
      endTime         : endTime,
      startDt         : startDt,
      endDt           : endDt,
      durationMinutes : durationMinutes,
      breakMinutes    : breakMinutes,
      breakExplicit   : breakExplicit,
    };
  }

  /**
   * Extract the shift code and optional breakMinutes from an assignment entry.
   * Accepts both the simple string form and the extended object form.
   *
   * @param {string|Object} entry
   * @returns {{ code: string, breakMinutes: number|undefined }}
   */
  function parseAssignmentEntry(entry) {
    if (typeof entry === 'string') {
      return { code: entry, breakMinutes: undefined };
    }
    if (entry && typeof entry === 'object') {
      return {
        code         : typeof entry.code === 'string' ? entry.code : '',
        breakMinutes : typeof entry.breakMinutes === 'number'
          ? entry.breakMinutes
          : undefined,
      };
    }
    return { code: '', breakMinutes: undefined };
  }

  /**
   * Build a chronologically-sorted array of ShiftWindows for one staff member.
   *
   * @param {string} staffId
   * @param {Object} assignments  { 'YYYY-MM-DD': { staffId: shiftCodeOrEntry } }
   * @param {Object} shiftConfig
   * @returns {ShiftWindow[]}
   */
  function buildStaffShifts(staffId, assignments, shiftConfig) {
    var shifts = [];
    var dates  = Object.keys(assignments).sort(); // ISO string sort ≡ chronological

    for (var di = 0; di < dates.length; di++) {
      var dateStr    = dates[di];
      var dayEntries = assignments[dateStr];
      if (!dayEntries ||
          !Object.prototype.hasOwnProperty.call(dayEntries, staffId)) continue;

      var parsed = parseAssignmentEntry(dayEntries[staffId]);
      var win    = resolveShiftWindow(
        parsed.code, dateStr, shiftConfig, parsed.breakMinutes
      );
      if (win) shifts.push(win);
    }

    // Sort by actual start Date object (handles overnight shifts)
    shifts.sort(function (a, b) { return a.startDt - b.startDt; });
    return shifts;
  }

  // ─── Violation factory ──────────────────────────────────────────────────────

  /**
   * Build a structured EWTDViolation record.
   *
   * @param {string}           ruleId
   * @param {string}           staffId
   * @param {string}           staffName
   * @param {string}           date      Primary violation date 'YYYY-MM-DD'
   * @param {ShiftWindow|null} shiftA
   * @param {ShiftWindow|null} shiftB
   * @param {Object}           details   Rule-specific numeric/contextual data
   * @param {string}           message   Human-readable description for the UI
   * @returns {EWTDViolation}
   */
  function makeViolation(ruleId, staffId, staffName, date, shiftA, shiftB, details, message) {
    /**
     * Serialise a ShiftWindow to a plain ShiftRef (removes Date objects so the
     * result is safe for JSON.stringify / localStorage serialisation).
     */
    function toRef(win) {
      if (!win) return null;
      return {
        date            : win.date,
        code            : win.code,
        startTime       : win.startTime,
        endTime         : win.endTime,
        durationMinutes : win.durationMinutes,
      };
    }

    return {
      ruleId          : ruleId,
      ruleDescription : RULE_DESCRIPTIONS[ruleId],
      staffId         : staffId,
      staffName       : staffName,
      date            : date,
      shiftA          : toRef(shiftA),
      shiftB          : toRef(shiftB),
      details         : details,
      message         : message,
    };
  }

  // ─── Rule EWTD-001 ──────────────────────────────────────────────────────────

  /**
   * Check EWTD-001: max 48-hour average working week over the reference period.
   *
   * Total effective working minutes (including handoverMinutes) for all shifts
   * within the configured reference period are summed, divided by the reference
   * week count, and compared against the 48 h ceiling.
   *
   * Returns at most one violation per staff member (a single aggregate record
   * covering the entire reference period — there is no per-week breakdown
   * because the rule is defined as an AVERAGE over the full period).
   *
   * @param {string}        staffId
   * @param {string}        staffName
   * @param {ShiftWindow[]} allShifts   All resolved shifts for this staff member
   * @param {Object}        shiftConfig
   * @returns {EWTDViolation[]}
   */
  function checkMaxAverageWeeklyHours(staffId, staffName, allShifts, shiftConfig) {
    var refStart = (shiftConfig && shiftConfig.referencePeriodStart) || null;
    var refEnd   = (shiftConfig && shiftConfig.referencePeriodEnd)   || null;

    if (!refStart || !refEnd) return []; // reference period not configured — skip

    var refStartDate = parseDate(refStart);
    var refEndDate   = parseDate(refEnd);

    var refWeeks = (shiftConfig &&
                    typeof shiftConfig.referencePeriodWeeks === 'number' &&
                    shiftConfig.referencePeriodWeeks > 0)
      ? shiftConfig.referencePeriodWeeks
      : DEFAULT_REFERENCE_WEEKS;

    // Collect shifts whose date falls within [refStart, refEnd] (inclusive)
    var periodShifts = [];
    var totalMinutes = 0;
    for (var i = 0; i < allShifts.length; i++) {
      var s = allShifts[i];
      var d = parseDate(s.date);
      if (d >= refStartDate && d <= refEndDate) {
        periodShifts.push(s);
        totalMinutes += s.durationMinutes;
      }
    }

    var totalHours     = totalMinutes / 60;
    var avgWeeklyHours = totalHours / refWeeks;

    if (avgWeeklyHours <= MAX_AVG_WEEKLY_HOURS) return [];

    return [makeViolation(
      RULES.MAX_AVERAGE_WEEKLY_HOURS,
      staffId, staffName,
      refStart,   // date = reference period start date (no single "shift" to blame)
      null, null,
      {
        totalHours         : +totalHours.toFixed(2),
        averageWeeklyHours : +avgWeeklyHours.toFixed(2),
        maxAllowedHours    : MAX_AVG_WEEKLY_HOURS,
        referenceWeeks     : refWeeks,
        referenceStartDate : refStart,
        referenceEndDate   : refEnd,
        shiftsInPeriod     : periodShifts.length,
      },
      'Staff member "' + staffName + '" averages ' +
        avgWeeklyHours.toFixed(2) + '\u00a0h/week over the ' + refWeeks +
        '-week reference period (' + refStart + '\u2009\u2013\u2009' + refEnd + '),' +
        ' exceeding the maximum of ' + MAX_AVG_WEEKLY_HOURS + '\u00a0h/week.' +
        ' Total in period: ' + totalHours.toFixed(2) + '\u00a0h across ' +
        periodShifts.length + ' shift(s).'
    )];
  }

  // ─── Rule EWTD-002 ──────────────────────────────────────────────────────────

  /**
   * Check EWTD-002: minimum 11-hour rest between consecutive shifts.
   *
   * Iterates the chronologically-sorted shift list, comparing each shift's
   * end datetime with the following shift's start datetime.  Overlapping
   * assignments (next start ≤ current end) are skipped — they represent a
   * separate scheduling conflict outside the scope of EWTD daily-rest rules.
   *
   * @param {string}        staffId
   * @param {string}        staffName
   * @param {ShiftWindow[]} sortedShifts  Sorted ascending by startDt
   * @returns {EWTDViolation[]}
   */
  function checkMinRestBetweenShifts(staffId, staffName, sortedShifts) {
    var violations = [];
    var MIN_REST_MS = MIN_REST_HOURS * 3600000;

    for (var i = 0; i < sortedShifts.length - 1; i++) {
      var cur  = sortedShifts[i];
      var next = sortedShifts[i + 1];

      if (next.startDt <= cur.endDt) continue; // overlapping shifts — skip

      var restMs    = next.startDt - cur.endDt;
      var restHours = restMs / 3600000;

      if (restMs < MIN_REST_MS) {
        violations.push(makeViolation(
          RULES.MIN_REST_BETWEEN_SHIFTS,
          staffId, staffName,
          next.date,  // primary date = the following (too-soon) shift
          cur, next,
          {
            restHours            : +restHours.toFixed(2),
            minRequiredRestHours : MIN_REST_HOURS,
            deficitHours         : +(MIN_REST_HOURS - restHours).toFixed(2),
          },
          'Only ' + restHours.toFixed(2) + '\u00a0h rest between' +
            ' shift \u201c' + cur.code + '\u201d on ' + cur.date +
            ' (' + cur.startTime + '\u2013' + cur.endTime + ')' +
            ' and shift \u201c' + next.code + '\u201d on ' + next.date +
            ' (' + next.startTime + '\u2013' + next.endTime + ')' +
            ' for \u201c' + staffName + '\u201d;' +
            ' minimum required is ' + MIN_REST_HOURS + '\u00a0h' +
            ' (deficit: ' + (MIN_REST_HOURS - restHours).toFixed(2) + '\u00a0h).'
        ));
      }
    }

    return violations;
  }

  // ─── Rule EWTD-003 ──────────────────────────────────────────────────────────

  /**
   * Check EWTD-003: minimum 20-minute rest break in shifts exceeding 6 hours.
   *
   * See the module-header note on the break resolution strategy.
   * A violation is raised ONLY when:
   *   - The shift duration (including handoverMinutes) exceeds 6 hours, AND
   *   - breakMinutes was explicitly recorded (extended assignment form) AND
   *     the recorded value is < 20.
   *
   * For standard templates where breakMinutes is NOT explicitly provided, the
   * DEFAULT_BREAK_MINUTES table is used; all standard qualifying shifts default
   * to ≥ 20 min, so they will NOT produce violations under this strategy.
   * This is intentional: the planning tool assumes statutory breaks are taken.
   *
   * @param {string}        staffId
   * @param {string}        staffName
   * @param {ShiftWindow[]} shifts
   * @returns {EWTDViolation[]}
   */
  function checkMinInShiftBreak(staffId, staffName, shifts) {
    var violations = [];

    for (var i = 0; i < shifts.length; i++) {
      var s             = shifts[i];
      var durationHours = s.durationMinutes / 60;

      if (durationHours <= BREAK_THRESHOLD_HOURS) continue; // ≤ 6 h — no break required

      // Only raise a violation when a break was explicitly recorded as insufficient
      if (!s.breakExplicit) continue;

      if (s.breakMinutes < MIN_BREAK_MINUTES) {
        violations.push(makeViolation(
          RULES.MIN_IN_SHIFT_BREAK,
          staffId, staffName,
          s.date,
          s, null,
          {
            durationHours           : +durationHours.toFixed(2),
            recordedBreakMinutes    : s.breakMinutes,
            minRequiredBreakMinutes : MIN_BREAK_MINUTES,
            deficitMinutes          : MIN_BREAK_MINUTES - s.breakMinutes,
          },
          'Shift \u201c' + s.code + '\u201d on ' + s.date +
            ' (' + s.startTime + '\u2013' + s.endTime + ',' +
            ' ' + durationHours.toFixed(2) + '\u00a0h)' +
            ' for \u201c' + staffName + '\u201d has only ' +
            s.breakMinutes + '\u00a0min break recorded;' +
            ' minimum required is ' + MIN_BREAK_MINUTES + '\u00a0min' +
            ' (deficit: ' + (MIN_BREAK_MINUTES - s.breakMinutes) + '\u00a0min).'
        ));
      }
    }

    return violations;
  }

  // ─── Rule EWTD-004 ──────────────────────────────────────────────────────────

  /**
   * Check EWTD-004: at least one rest day per 7-day period.
   *
   * Algorithm:
   *   1. Collect every calendar date on which the staff member has a working
   *      (non-REST/ABSENT/LEAVE) assignment.
   *   2. Find maximal runs of consecutive calendar working days.
   *   3. Any run of ≥ 7 consecutive working days violates the rule.
   *      Report one violation per non-overlapping 7-day block within the run,
   *      e.g. a 14-day run → two violations; a 10-day run → one violation.
   *
   * @param {string}        staffId
   * @param {string}        staffName
   * @param {ShiftWindow[]} sortedShifts  Sorted ascending by startDt
   * @returns {EWTDViolation[]}
   */
  function checkMinRestDayPerWeek(staffId, staffName, sortedShifts) {
    if (sortedShifts.length === 0) return [];

    // Build a sorted array of unique working date strings
    var dateSet = {};
    for (var i = 0; i < sortedShifts.length; i++) {
      dateSet[sortedShifts[i].date] = true;
    }
    var workingDates = Object.keys(dateSet).sort(); // ISO sort ≡ chronological

    // Group into maximal runs of consecutive calendar days
    var runs        = [];
    var currentRun  = [workingDates[0]];

    for (var j = 1; j < workingDates.length; j++) {
      var prevDate = parseDate(workingDates[j - 1]);
      var currDate = parseDate(workingDates[j]);

      if (daysBetween(prevDate, currDate) === 1) {
        currentRun.push(workingDates[j]);
      } else {
        runs.push(currentRun);
        currentRun = [workingDates[j]];
      }
    }
    runs.push(currentRun);

    var violations = [];

    for (var ri = 0; ri < runs.length; ri++) {
      var run = runs[ri];
      if (run.length < DAYS_IN_REST_CHECK_WINDOW) continue;

      // Emit one violation per non-overlapping 7-day block in this run
      for (var bi = 0; bi + DAYS_IN_REST_CHECK_WINDOW - 1 < run.length;
           bi += DAYS_IN_REST_CHECK_WINDOW) {
        var block      = run.slice(bi, bi + DAYS_IN_REST_CHECK_WINDOW);
        var blockStart = block[0];
        var blockEnd   = block[block.length - 1];

        // Collect shifts that fall within this 7-day block
        var blockDateSet = {};
        for (var k = 0; k < block.length; k++) { blockDateSet[block[k]] = true; }

        var blockShifts = [];
        for (var si2 = 0; si2 < sortedShifts.length; si2++) {
          if (blockDateSet[sortedShifts[si2].date]) {
            blockShifts.push(sortedShifts[si2]);
          }
        }

        violations.push(makeViolation(
          RULES.MIN_REST_DAY_PER_WEEK,
          staffId, staffName,
          blockStart,
          blockShifts.length > 0 ? blockShifts[0] : null,
          null,
          {
            windowStartDate        : blockStart,
            windowEndDate          : blockEnd,
            consecutiveWorkingDays : run.length,
            workingDaysInBlock     : block,
            minRequiredRestDays    : MIN_WEEKLY_REST_DAYS,
          },
          'No rest day in the 7-day period ' +
            blockStart + '\u2009\u2013\u2009' + blockEnd +
            ' for \u201c' + staffName + '\u201d' +
            (run.length > DAYS_IN_REST_CHECK_WINDOW
              ? ' (part of a ' + run.length + '-consecutive-day working run)'
              : '') +
            '. At least ' + MIN_WEEKLY_REST_DAYS +
            ' rest day per 7-day period is required.'
        ));
      }
    }

    return violations;
  }

  // ─── Public API ─────────────────────────────────────────────────────────────

  /**
   * Evaluate a proposed roster for EWTD compliance.
   *
   * @param {Object}        assignments
   *   Date-keyed assignments map.
   *   Shape: { 'YYYY-MM-DD': { [staffId]: shiftCodeOrEntry } }
   *   shiftCodeOrEntry: string  |  { code: string, breakMinutes?: number }
   *
   * @param {Array<{ id: string, name: string }>} staffList
   *   Array of staff member objects from AppState.staff.
   *   Only `id` and `name` are required by this engine; all other fields
   *   are silently ignored.
   *
   * @param {Object} shiftConfig
   *   From AppState.shiftConfig.  Relevant fields listed in module header.
   *
   * @returns {{
   *   compliant  : boolean,
   *   violations : EWTDViolation[],
   *   summary    : {
   *     totalViolations     : number,
   *     byRule              : { [ruleId]: { ruleDescription: string, count: number, violations: EWTDViolation[] } },
   *     staffWithViolations : string[],
   *   }
   * }}
   */
  function checkCompliance(assignments, staffList, shiftConfig) {
    // Defensive normalisation — the engine must never throw to the caller
    if (!assignments || typeof assignments !== 'object') assignments = {};
    if (!Array.isArray(staffList))                       staffList   = [];
    if (!shiftConfig || typeof shiftConfig !== 'object') shiftConfig = {};

    var allViolations = [];

    for (var si = 0; si < staffList.length; si++) {
      var member    = staffList[si];
      var staffId   = (member && member.id)   ? String(member.id)   : 'staff-' + si;
      var staffName = (member && member.name) ? String(member.name) : 'Staff #' + si;

      var shifts = buildStaffShifts(staffId, assignments, shiftConfig);
      if (shifts.length === 0) continue; // no working shifts — nothing to evaluate

      // ── EWTD-001 ──────────────────────────────────────────────────────────
      var v1 = checkMaxAverageWeeklyHours(staffId, staffName, shifts, shiftConfig);
      for (var i1 = 0; i1 < v1.length; i1++) allViolations.push(v1[i1]);

      // ── EWTD-002 ──────────────────────────────────────────────────────────
      var v2 = checkMinRestBetweenShifts(staffId, staffName, shifts);
      for (var i2 = 0; i2 < v2.length; i2++) allViolations.push(v2[i2]);

      // ── EWTD-003 ──────────────────────────────────────────────────────────
      var v3 = checkMinInShiftBreak(staffId, staffName, shifts);
      for (var i3 = 0; i3 < v3.length; i3++) allViolations.push(v3[i3]);

      // ── EWTD-004 ──────────────────────────────────────────────────────────
      var v4 = checkMinRestDayPerWeek(staffId, staffName, shifts);
      for (var i4 = 0; i4 < v4.length; i4++) allViolations.push(v4[i4]);
    }

    // ── Build summary ────────────────────────────────────────────────────────

    var byRule   = {};
    var staffSet = {};

    for (var vi = 0; vi < allViolations.length; vi++) {
      var v = allViolations[vi];

      if (!byRule[v.ruleId]) {
        byRule[v.ruleId] = {
          ruleDescription : v.ruleDescription,
          count           : 0,
          violations      : [],
        };
      }
      byRule[v.ruleId].count++;
      byRule[v.ruleId].violations.push(v);
      staffSet[v.staffId] = true;
    }

    return {
      compliant  : allViolations.length === 0,
      violations : allViolations,
      summary    : {
        totalViolations     : allViolations.length,
        byRule              : byRule,
        staffWithViolations : Object.keys(staffSet),
      },
    };
  }

  // ─── Public surface ──────────────────────────────────────────────────────────

  return Object.freeze({
    /**
     * Main entry point — see full JSDoc above.
     * @type {function(Object, Array, Object): ComplianceResult}
     */
    checkCompliance   : checkCompliance,

    /** Rule identifier constants (EWTD-001 … EWTD-004). */
    RULES             : RULES,

    /** Human-readable one-line descriptions for each rule. */
    RULE_DESCRIPTIONS : RULE_DESCRIPTIONS,

    /**
     * Internal helpers exposed for unit testing and use by the roster
     * generation algorithm.  Not intended as a stable public API — callers
     * outside this module should depend only on checkCompliance.
     */
    _internal : Object.freeze({
      parseDate                  : parseDate,
      parseDateTime              : parseDateTime,
      resolveShiftWindow         : resolveShiftWindow,
      buildStaffShifts           : buildStaffShifts,
      checkMaxAverageWeeklyHours : checkMaxAverageWeeklyHours,
      checkMinRestBetweenShifts  : checkMinRestBetweenShifts,
      checkMinInShiftBreak       : checkMinInShiftBreak,
      checkMinRestDayPerWeek     : checkMinRestDayPerWeek,
    }),
  });

}());

// ─── CommonJS / Node.js interop ────────────────────────────────────────────────
// Enables require('./ewtd_compliance_engine') in Node.js test harnesses.
// In a browser the IIFE result is already assigned to window.EWTDComplianceEngine.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = EWTDComplianceEngine;
}
