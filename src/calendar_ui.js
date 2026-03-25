/**
 * calendar_ui.js — Monthly Calendar View for Medical Roster App
 *
 * Renders a grid showing one month of the roster:
 *   - Header row: sticky corner cell ("Mon YYYY") + day-number cells
 *   - One row per staff member with shift codes
 *
 * Dependencies (loaded before this file):
 *   - public_holidays.js  → window.PublicHolidays
 *
 * Exposes: window.CalendarUI
 *   .init(appState, persistenceManager)  — wire nav buttons, initial render
 *   .render(appState)                    — full re-render
 *   .refresh(appState)                   — alias for render
 */

'use strict';

var CalendarUI = (function () {

  // ── Module-level references ──────────────────────────────────────────────
  var _pm = null;   // PersistenceManager reference

  // ── Constants ────────────────────────────────────────────────────────────

  var MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  var DAY_NAMES_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  // ── Helpers ──────────────────────────────────────────────────────────────

  /**
   * Normalise region string to the canonical form accepted by PublicHolidays.
   */
  function _normaliseRegion(region) {
    if (typeof region !== 'string') { return 'england-wales'; }
    var r = region.toLowerCase().trim();
    if (r === 'england/wales' || r === 'england & wales') { return 'england-wales'; }
    if (r === 'northern ireland') { return 'northern-ireland'; }
    if (r === 'republic of ireland') { return 'ireland'; }
    return r; // already kebab-case or recognised
  }

  /**
   * Return the number of days in a given month.
   * Uses new Date(year, month, 0).getDate() so leap years are handled.
   *
   * @param {number} year
   * @param {number} month  1–12
   * @returns {number}
   */
  function _daysInMonth(year, month) {
    // new Date(year, month, 0) → last day of the previous month relative to
    // month+1, i.e. the last day of `month`.
    return new Date(year, month, 0).getDate();
  }

  /**
   * Pad a number to 2 digits with a leading zero.
   */
  function _pad(n) {
    return n < 10 ? '0' + n : '' + n;
  }

  /**
   * Format a date as YYYY-MM-DD from year/month/day numbers.
   */
  function _fmt(year, month, day) {
    return year + '-' + _pad(month) + '-' + _pad(day);
  }

  /**
   * Map a shift code to its short display label.
   */
  function _shiftLabel(code) {
    switch (code) {
      case '24h':    return '24h';
      case 'day':    return 'D';
      case 'night':  return 'N';
      case 'REST':   return 'R';
      case 'ABSENT': return 'AB';
      case 'LEAVE':  return 'LV';
      default:       return code || '';  // AM, PM1, PM2, '' pass through
    }
  }

  /**
   * Return additional CSS class(es) for a shift code (space-separated string).
   */
  function _shiftClass(code) {
    switch (code) {
      case '24h':    return 'shift-24h';
      case 'day':    return 'shift-day';
      case 'night':  return 'shift-night';
      case 'AM':
      case 'PM1':
      case 'PM2':    return 'shift-sub';
      case 'REST':
      case 'ABSENT':
      case 'LEAVE':  return 'rest-day';
      default:       return '';
    }
  }

  /**
   * Safely call scheduleSave on the persistence manager.
   */
  function _scheduleSave(state) {
    if (_pm && typeof _pm.scheduleSave === 'function') {
      _pm.scheduleSave(state);
    }
  }

  // ── Core Render ──────────────────────────────────────────────────────────

  /**
   * Full render of the calendar grid for the month stored in appState.ui.
   *
   * @param {object} appState
   */
  function render(appState) {
    var grid       = document.getElementById('calendar-grid');
    var emptyState = document.getElementById('calendar-empty-state');
    var label      = document.getElementById('calendar-month-label');

    if (!grid) { return; }

    var year  = (appState.ui && appState.ui.calendarYear)  || new Date().getFullYear();
    var month = (appState.ui && appState.ui.calendarMonth) || (new Date().getMonth() + 1);

    // Update the month/year label
    if (label) {
      label.textContent = MONTH_NAMES[month - 1] + ' ' + year;
    }

    var days    = _daysInMonth(year, month);
    var region  = _normaliseRegion(appState.region || 'england-wales');
    var roster  = appState.roster || {};
    var hasRoster = !!roster.generatedAt;

    // Build holiday set for this region
    var holidaySet = {};
    if (window.PublicHolidays) {
      var allHolidays = window.PublicHolidays.getHolidays(region);
      for (var hi = 0; hi < allHolidays.length; hi++) {
        holidaySet[allHolidays[hi]] = true;
      }
    }

    // Build violation lookup: "staffId:YYYY-MM-DD" → true
    var violationSet = {};
    var violations = roster.violations || [];
    for (var vi = 0; vi < violations.length; vi++) {
      var v = violations[vi];
      if (v && v.staffId && v.date) {
        violationSet[v.staffId + ':' + v.date] = true;
      }
    }

    var assignments = roster.assignments || {};
    var staff       = appState.staff || [];

    // Update grid column template
    grid.style.gridTemplateColumns = '160px repeat(' + days + ', minmax(36px, 1fr))';

    // Clear the grid
    grid.innerHTML = '';

    // ── Header row ──────────────────────────────────────────────────────────

    // Corner cell
    var corner = document.createElement('div');
    corner.className = 'cal-header-cell cal-staff-cell';
    corner.setAttribute('role', 'columnheader');
    corner.textContent = MONTH_NAMES[month - 1].substring(0, 3) + ' ' + year;
    grid.appendChild(corner);

    // Day header cells
    for (var d = 1; d <= days; d++) {
      var dateObj  = new Date(year, month - 1, d);
      var dow      = dateObj.getDay();   // 0=Sun, 6=Sat
      var isWeekend  = (dow === 0 || dow === 6);
      var dateStr    = _fmt(year, month, d);
      var isHolidayDay = !!holidaySet[dateStr];

      var hCell = document.createElement('div');
      hCell.className = 'cal-header-cell';
      hCell.setAttribute('role', 'columnheader');

      if (isHolidayDay) {
        hCell.classList.add('holiday');
      } else if (isWeekend) {
        hCell.classList.add('weekend');
      }

      hCell.innerHTML = '<span style="display:block;font-size:1.1em;">' + d + '</span>' +
                        '<span style="font-weight:400;opacity:0.85;">' + DAY_NAMES_SHORT[dow] + '</span>';
      grid.appendChild(hCell);
    }

    // ── Staff rows ───────────────────────────────────────────────────────────

    for (var si = 0; si < staff.length; si++) {
      var member = staff[si];

      // Staff name cell (sticky)
      var nameCell = document.createElement('div');
      nameCell.className = 'cal-staff-cell';
      nameCell.setAttribute('role', 'rowheader');
      nameCell.title = member.name || '';
      nameCell.textContent = member.name || '(unnamed)';
      grid.appendChild(nameCell);

      // Day cells
      for (var dd = 1; dd <= days; dd++) {
        var ds       = _fmt(year, month, dd);
        var dateObj2 = new Date(year, month - 1, dd);
        var dow2     = dateObj2.getDay();
        var isWknd   = (dow2 === 0 || dow2 === 6);
        var isHol    = !!holidaySet[ds];

        // Get shift code for this staff member on this day
        var dayAssignments = assignments[ds] || {};
        var shiftCode = hasRoster ? (dayAssignments[member.id] || '') : '';

        var hasViolation = hasRoster && !!violationSet[member.id + ':' + ds];

        var shiftCell = document.createElement('div');
        shiftCell.className = 'cal-shift-cell';
        shiftCell.setAttribute('role', 'gridcell');

        // Apply shift type class
        var sc = _shiftClass(shiftCode);
        if (sc) { shiftCell.classList.add(sc); }

        // Priority: holiday > weekend
        if (isHol) {
          shiftCell.classList.add('holiday');
        } else if (isWknd) {
          shiftCell.classList.add('weekend');
        }

        // Violation outline
        if (hasViolation) {
          shiftCell.classList.add('violation');
        }

        // Label
        var lbl = _shiftLabel(shiftCode);
        shiftCell.textContent = lbl;

        grid.appendChild(shiftCell);
      }
    }

    // If no staff at all, show a single "no staff" row
    if (staff.length === 0) {
      var noStaffCell = document.createElement('div');
      noStaffCell.className = 'cal-staff-cell';
      noStaffCell.style.color = 'var(--colour-text-muted)';
      noStaffCell.textContent = 'No staff';
      grid.appendChild(noStaffCell);

      for (var ed = 1; ed <= days; ed++) {
        var emptyCell = document.createElement('div');
        emptyCell.className = 'cal-shift-cell empty-day';
        grid.appendChild(emptyCell);
      }
    }

    // Toggle empty-state visibility
    if (emptyState) {
      if (hasRoster) {
        emptyState.classList.add('hidden');
      } else {
        emptyState.classList.remove('hidden');
      }
    }
  }

  // ── Navigation ────────────────────────────────────────────────────────────

  /**
   * Navigate to previous month, updating appState and re-rendering.
   */
  function _prevMonth(appState) {
    if (!appState.ui) { appState.ui = {}; }
    var m = appState.ui.calendarMonth || (new Date().getMonth() + 1);
    var y = appState.ui.calendarYear  || new Date().getFullYear();
    m -= 1;
    if (m < 1) { m = 12; y -= 1; }
    appState.ui.calendarMonth = m;
    appState.ui.calendarYear  = y;
    // Route through window.CalendarUI.render so any wrapper (e.g. tooltip injection)
    // applied by the integration layer is honoured on month navigation.
    var renderFn = (window.CalendarUI && window.CalendarUI.render) ? window.CalendarUI.render : render;
    renderFn(appState);
    _scheduleSave(appState);
  }

  /**
   * Navigate to next month, updating appState and re-rendering.
   */
  function _nextMonth(appState) {
    if (!appState.ui) { appState.ui = {}; }
    var m = appState.ui.calendarMonth || (new Date().getMonth() + 1);
    var y = appState.ui.calendarYear  || new Date().getFullYear();
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    appState.ui.calendarMonth = m;
    appState.ui.calendarYear  = y;
    // Route through window.CalendarUI.render so any wrapper (e.g. tooltip injection)
    // applied by the integration layer is honoured on month navigation.
    var renderFn = (window.CalendarUI && window.CalendarUI.render) ? window.CalendarUI.render : render;
    renderFn(appState);
    _scheduleSave(appState);
  }

  // ── Public API ────────────────────────────────────────────────────────────

  /**
   * Initialise the CalendarUI: wire navigation buttons and perform
   * an initial render.
   *
   * @param {object} appState
   * @param {object} persistenceManager  PersistenceManager instance (may be null)
   */
  function init(appState, persistenceManager) {
    _pm = persistenceManager || null;

    // Ensure UI state defaults are present
    if (!appState.ui) { appState.ui = {}; }
    if (!appState.ui.calendarYear)  { appState.ui.calendarYear  = new Date().getFullYear(); }
    if (!appState.ui.calendarMonth) { appState.ui.calendarMonth = new Date().getMonth() + 1; }

    // Wire prev-month button
    var btnPrev = document.getElementById('btn-prev-month');
    if (btnPrev) {
      btnPrev.addEventListener('click', function () {
        _prevMonth(appState);
      });
    }

    // Wire next-month button
    var btnNext = document.getElementById('btn-next-month');
    if (btnNext) {
      btnNext.addEventListener('click', function () {
        _nextMonth(appState);
      });
    }

    // Initial render
    render(appState);
  }

  /**
   * Alias for render — called after roster generation.
   */
  function refresh(appState) {
    render(appState);
  }

  return {
    init    : init,
    render  : render,
    refresh : refresh
  };

}());

// Expose as global
window.CalendarUI = CalendarUI;
