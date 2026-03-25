/**
 * medRoster — Staff Management UI  (staff_ui.js)
 * =================================================
 * Renders and drives the interactive staff table:
 *   • Add / edit / remove staff members without any page reload.
 *   • Per-member: name, role, max contracted hours, EWTD opt-out flag,
 *     shift-type restrictions, absence date ranges, and leave periods.
 *   • Every mutation is persisted immediately to localStorage via the
 *     persistence module (loadState / saveState / createStaffMember).
 *
 * Dependencies (loaded before this script):
 *   persistence.js — exposes loadState(), saveState(), createStaffMember()
 *
 * Global utilities assumed:
 *   window.showToast(message, type) — defined in the inline bootstrap script
 *
 * Compatibility: Chrome stable, Firefox stable, Edge stable.
 *                Works under file:// protocol and any path-based URL.
 */
(function (global) {
  'use strict';

  // ─── Module-private state reference ──────────────────────────────────────────
  /** @type {AppState} */
  var _state = null;

  // ─── Initialisation ───────────────────────────────────────────────────────────

  function init() {
    // Load persisted state (or sensible defaults on first visit)
    var result = loadState();          // persistence.js
    _state = result.state;

    if (result.error) {
      _toast(result.error, 'warning');
    }

    // ── Wire up static DOM controls ─────────────────────────────────────────
    _on('btn-add-staff',      'click', function () { _openModal(null); });
    _on('modal-staff-close',  'click', _closeModal);
    _on('modal-staff-cancel', 'click', _closeModal);
    _on('modal-staff-save',   'click', _handleSave);

    _on('btn-add-absence', 'click', function () {
      _appendPeriodRow(document.getElementById('absence-list'), null, 'absence');
    });

    _on('modal-confirm-cancel', 'click', _closeConfirm);

    // Close modals when the dark backdrop is clicked
    document.getElementById('modal-staff').addEventListener('click', function (e) {
      if (e.target === this) { _closeModal(); }
    });
    document.getElementById('modal-confirm').addEventListener('click', function (e) {
      if (e.target === this) { _closeConfirm(); }
    });

    // Keyboard: Escape closes whichever modal is open
    document.addEventListener('keydown', function (e) {
      var key = e.key || e.keyCode;
      if (key === 'Escape' || key === 27) {
        if (document.getElementById('modal-staff').classList.contains('open')) {
          _closeModal();
        }
        if (document.getElementById('modal-confirm').classList.contains('open')) {
          _closeConfirm();
        }
      }
    });

    // Initial render
    _renderTable();
    _syncStatusBar();
  }

  // ─── Staff Table Rendering ────────────────────────────────────────────────────

  function _renderTable() {
    var tbody      = document.getElementById('staff-table-body');
    var emptyState = document.getElementById('staff-empty-state');
    var countEl    = document.getElementById('staff-count');
    var staff      = _state.staff;

    // Update the "(N members)" counter in the card title
    countEl.textContent = staff.length;

    if (staff.length === 0) {
      tbody.innerHTML    = '';
      emptyState.style.display = '';
      return;
    }

    emptyState.style.display = 'none';
    tbody.innerHTML = '';

    staff.forEach(function (m) {
      var tr = document.createElement('tr');

      // ── Name ──────────────────────────────────────────────────────────────
      _appendTd(tr, m.name || '—');

      // ── Role ──────────────────────────────────────────────────────────────
      _appendTd(tr, m.role || '—');

      // ── Max contracted hours + optional opt-out badge ─────────────────────
      var hoursCell = _appendTdEl(tr);
      hoursCell.textContent = m.contractedHoursPerWeek + 'h';
      if (m.optOut48h) {
        var optBadge = _makeSpan('badge badge-amber', 'Opt-out');
        optBadge.style.marginLeft = '0.4rem';
        hoursCell.appendChild(optBadge);
      }

      // ── Shift-type restrictions ───────────────────────────────────────────
      var restrictCell = _appendTdEl(tr);
      if (!m.shiftRestrictions || m.shiftRestrictions.length === 0) {
        restrictCell.appendChild(_makeSpan('text-muted text-xs', 'None'));
      } else {
        // Pretty-print the stored codes
        var labels = m.shiftRestrictions.map(_restrictionLabel).join(', ');
        restrictCell.textContent = labels;
      }

      // ── Absence / leave summary ───────────────────────────────────────────
      var absCell = _appendTdEl(tr);
      var total   = (m.absenceRanges || []).length + (m.leavePeriods || []).length;
      if (total === 0) {
        absCell.appendChild(_makeSpan('text-muted text-xs', 'None'));
      } else {
        absCell.appendChild(
          _makeSpan('badge badge-blue', total + ' period' + (total !== 1 ? 's' : ''))
        );
      }

      // ── Row action buttons ────────────────────────────────────────────────
      var actCell = _appendTdEl(tr);
      actCell.className = 'staff-row-actions';

      var btnEdit = _makeButton('btn btn-ghost btn-sm', 'Edit', (function (id) {
        return function () { _openModal(id); };
      }(m.id)));
      btnEdit.setAttribute('aria-label', 'Edit ' + m.name);

      var btnDel = _makeButton('btn btn-danger btn-sm', 'Remove', (function (id, name) {
        return function () { _confirmRemove(id, name); };
      }(m.id, m.name)));
      btnDel.setAttribute('aria-label', 'Remove ' + m.name);

      actCell.appendChild(btnEdit);
      actCell.appendChild(btnDel);

      tbody.appendChild(tr);
    });
  }

  // ─── Add / Edit Modal ─────────────────────────────────────────────────────────

  /** ID of the staff member currently being edited, or null when adding. */
  var _editingId = null;

  /**
   * Opens the Add/Edit modal.
   * @param {string|null} staffId  null → Add mode; a valid ID → Edit mode.
   */
  function _openModal(staffId) {
    _editingId = staffId || null;

    // ── Reset all form fields to blank defaults ────────────────────────────
    document.getElementById('staff-edit-id').value        = staffId || '';
    document.getElementById('staff-name').value           = '';
    document.getElementById('staff-role').value           = '';
    document.getElementById('staff-max-hours').value      = '40';
    document.getElementById('staff-ewtd-optout').checked  = false;
    document.querySelectorAll('.staff-shift-restrict').forEach(function (cb) {
      cb.checked = false;
    });
    document.getElementById('absence-list').innerHTML = '';

    var titleEl = document.getElementById('modal-staff-title');

    if (staffId) {
      // ── Edit mode: pre-fill from stored member ─────────────────────────
      titleEl.textContent = 'Edit Staff Member';
      var m = _findById(staffId);
      if (m) {
        document.getElementById('staff-name').value          = m.name;
        document.getElementById('staff-role').value          = m.role;
        document.getElementById('staff-max-hours').value     = m.contractedHoursPerWeek;
        document.getElementById('staff-ewtd-optout').checked = m.optOut48h;

        // Tick the appropriate restriction checkboxes
        (m.shiftRestrictions || []).forEach(function (code) {
          var cb = document.querySelector('.staff-shift-restrict[value="' + code + '"]');
          if (cb) { cb.checked = true; }
        });

        // Populate absence and leave period rows
        var list = document.getElementById('absence-list');
        (m.absenceRanges || []).forEach(function (range) {
          _appendPeriodRow(list, range, 'absence');
        });
        (m.leavePeriods || []).forEach(function (range) {
          _appendPeriodRow(list, range, 'leave');
        });
      }
    } else {
      // ── Add mode ──────────────────────────────────────────────────────
      titleEl.textContent = 'Add Staff Member';
    }

    document.getElementById('modal-staff').classList.add('open');
    document.getElementById('staff-name').focus();
  }

  function _closeModal() {
    document.getElementById('modal-staff').classList.remove('open');
    _editingId = null;
  }

  // ─── Save handler ─────────────────────────────────────────────────────────────

  function _handleSave() {
    // ── Validate required fields ───────────────────────────────────────────
    var name = document.getElementById('staff-name').value.trim();
    if (!name) {
      _toast('Please enter a full name for this staff member.', 'error');
      document.getElementById('staff-name').focus();
      return;
    }

    // ── Read form values ───────────────────────────────────────────────────
    var role   = document.getElementById('staff-role').value.trim();
    var hrs    = parseFloat(document.getElementById('staff-max-hours').value);
    if (isNaN(hrs) || hrs < 1 || hrs > 168) { hrs = 40; }
    var optOut = document.getElementById('staff-ewtd-optout').checked;

    // Shift-type restrictions (which types this member CANNOT work)
    var restrictions = [];
    document.querySelectorAll('.staff-shift-restrict:checked').forEach(function (cb) {
      restrictions.push(cb.value);
    });

    // Absence and leave periods from the dynamic list
    var absences = [];
    var leaves   = [];
    document.querySelectorAll('#absence-list .absence-entry').forEach(function (row) {
      var type  = row.getAttribute('data-period-type') || 'absence';
      var start = row.querySelector('.period-start').value;
      var end   = row.querySelector('.period-end').value;
      if (start && end) {
        var obj = { startDate: start, endDate: end };
        if (type === 'leave') { leaves.push(obj); } else { absences.push(obj); }
      }
    });

    // Capture editing context before _closeModal() clears _editingId
    var isEdit    = (_editingId !== null);
    var editingId = _editingId;

    // ── Mutate state ───────────────────────────────────────────────────────
    if (isEdit) {
      var idx = _indexById(editingId);
      if (idx !== -1) {
        _state.staff[idx] = Object.assign({}, _state.staff[idx], {
          name:                   name,
          role:                   role,
          contractedHoursPerWeek: hrs,
          optOut48h:              optOut,
          shiftRestrictions:      restrictions,
          absenceRanges:          absences,
          leavePeriods:           leaves,
        });
      }
    } else {
      // createStaffMember() is provided by persistence.js
      var newMember = createStaffMember({
        name:                   name,
        role:                   role,
        contractedHoursPerWeek: hrs,
        optOut48h:              optOut,
        shiftRestrictions:      restrictions,
        absenceRanges:          absences,
        leavePeriods:           leaves,
      });
      _state.staff.push(newMember);
    }

    // ── Persist, refresh UI, close ─────────────────────────────────────────
    _persist();
    _renderTable();
    _syncStatusBar();
    _closeModal();
    _toast(isEdit ? 'Staff member updated.' : 'Staff member added.', 'success');
  }

  // ─── Absence / Leave Period Row Builder ───────────────────────────────────────

  /**
   * Appends a single editable absence/leave period row to `container`.
   *
   * Row layout:
   *   [Absence|Leave ▾]  [start date]  to  [end date]  [×]
   *
   * @param {HTMLElement}       container   Target container element (the absence-list div).
   * @param {{startDate:string, endDate:string}|null} range  Pre-fill values, or null for a blank row.
   * @param {'absence'|'leave'} defaultType  Initial type selector value.
   */
  function _appendPeriodRow(container, range, defaultType) {
    var type = defaultType || 'absence';

    var row = document.createElement('div');
    row.className = 'absence-entry';
    row.setAttribute('data-period-type', type);
    row.style.cssText = [
      'display:flex',
      'gap:0.45rem',
      'align-items:center',
      'margin-bottom:0.45rem',
      'flex-wrap:nowrap',
    ].join(';');

    // ── Type selector ──────────────────────────────────────────────────────
    var sel = document.createElement('select');
    sel.className = 'form-control';
    sel.style.cssText = 'flex:0 0 auto; width:90px;';
    sel.setAttribute('aria-label', 'Period type');
    sel.innerHTML =
      '<option value="absence">Absence</option>' +
      '<option value="leave">Leave</option>';
    sel.value = type;
    sel.addEventListener('change', function () {
      row.setAttribute('data-period-type', sel.value);
    });

    // ── Start date ─────────────────────────────────────────────────────────
    var startIn = document.createElement('input');
    startIn.type = 'date';
    startIn.className = 'form-control period-start';
    startIn.style.flex = '1';
    startIn.setAttribute('aria-label', 'Period start date');
    if (range && range.startDate) { startIn.value = range.startDate; }

    // ── "to" separator ─────────────────────────────────────────────────────
    var sep = document.createElement('span');
    sep.textContent = 'to';
    sep.setAttribute('aria-hidden', 'true');
    sep.style.cssText = [
      'flex-shrink:0',
      'font-size:var(--text-xs)',
      'color:var(--colour-text-muted)',
    ].join(';');

    // ── End date ───────────────────────────────────────────────────────────
    var endIn = document.createElement('input');
    endIn.type = 'date';
    endIn.className = 'form-control period-end';
    endIn.style.flex = '1';
    endIn.setAttribute('aria-label', 'Period end date');
    if (range && range.endDate) { endIn.value = range.endDate; }

    // ── Remove button ──────────────────────────────────────────────────────
    var btnRm = document.createElement('button');
    btnRm.type = 'button';
    btnRm.className = 'btn btn-ghost btn-sm';
    btnRm.innerHTML = '&#10005;';
    btnRm.style.flexShrink = '0';
    btnRm.setAttribute('aria-label', 'Remove this period');
    btnRm.addEventListener('click', function () { row.remove(); });

    row.appendChild(sel);
    row.appendChild(startIn);
    row.appendChild(sep);
    row.appendChild(endIn);
    row.appendChild(btnRm);
    container.appendChild(row);
  }

  // ─── Confirm-Delete Modal ─────────────────────────────────────────────────────

  var _pendingDeleteId = null;

  /**
   * Shows the confirm-delete modal for a given staff member.
   * @param {string} staffId
   * @param {string} name
   */
  function _confirmRemove(staffId, name) {
    _pendingDeleteId = staffId;
    document.getElementById('modal-confirm-message').textContent =
      'Remove "' + (name || 'this staff member') + '"? This cannot be undone.';

    // Attach the one-time ok handler
    var okBtn = document.getElementById('modal-confirm-ok');
    // Clone to remove any previously attached listener
    var okClone = okBtn.cloneNode(true);
    okBtn.parentNode.replaceChild(okClone, okBtn);
    okClone.addEventListener('click', function () {
      _doRemove(_pendingDeleteId);
      _closeConfirm();
    });

    document.getElementById('modal-confirm').classList.add('open');
  }

  function _closeConfirm() {
    document.getElementById('modal-confirm').classList.remove('open');
    _pendingDeleteId = null;
  }

  function _doRemove(staffId) {
    _state.staff = _state.staff.filter(function (s) { return s.id !== staffId; });
    _persist();
    _renderTable();
    _syncStatusBar();
    _toast('Staff member removed.', 'success');
  }

  // ─── Persistence Helper ───────────────────────────────────────────────────────

  function _persist() {
    var ok = saveState(_state);   // persistence.js
    if (!ok) {
      _toast('Warning: changes could not be saved to localStorage.', 'warning');
    }
    var el = document.getElementById('status-last-saved');
    if (el) { el.textContent = 'Saved ' + new Date().toLocaleTimeString(); }
  }

  // ─── Status-bar Sync ──────────────────────────────────────────────────────────

  function _syncStatusBar() {
    var n  = _state.staff.length;
    var el = document.getElementById('status-staff-count');
    if (el) {
      el.textContent = n + ' staff member' + (n !== 1 ? 's' : '');
    }
  }

  // ─── Utility: restriction code → human label ──────────────────────────────────

  var _RESTRICTION_LABELS = {
    '24h':  '24-Hour',
    'day':  'Day',
    'night': 'Night',
    'sub':  'Sub-shift',
    // Also handle the canonical data-model codes in case stored by another version
    '24h-rolling': '24-Hour',
    '12h-day':     'Day',
    '12h-night':   'Night',
    'sub-divided': 'Sub-shift',
  };

  function _restrictionLabel(code) {
    return _RESTRICTION_LABELS[code] || code;
  }

  // ─── DOM Helpers ──────────────────────────────────────────────────────────────

  /** Attach a click listener to an element by ID. No-op if element not found. */
  function _on(id, event, handler) {
    var el = document.getElementById(id);
    if (el) { el.addEventListener(event, handler); }
  }

  /** Append a <td> with text content to a <tr>. */
  function _appendTd(tr, text) {
    var td = document.createElement('td');
    td.textContent = text;
    tr.appendChild(td);
    return td;
  }

  /** Append an empty <td> to a <tr> and return it. */
  function _appendTdEl(tr) {
    var td = document.createElement('td');
    tr.appendChild(td);
    return td;
  }

  /** Create a <span> with the given class and text. */
  function _makeSpan(cls, text) {
    var el = document.createElement('span');
    el.className = cls;
    el.textContent = text;
    return el;
  }

  /** Create a <button> with the given class, label text, and click handler. */
  function _makeButton(cls, text, handler) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cls;
    btn.textContent = text;
    btn.addEventListener('click', handler);
    return btn;
  }

  /** Return the staff member with the given ID, or null. */
  function _findById(id) {
    for (var i = 0; i < _state.staff.length; i++) {
      if (_state.staff[i].id === id) { return _state.staff[i]; }
    }
    return null;
  }

  /** Return the array index of the staff member with the given ID, or -1. */
  function _indexById(id) {
    for (var i = 0; i < _state.staff.length; i++) {
      if (_state.staff[i].id === id) { return i; }
    }
    return -1;
  }

  /** Show a toast notification (delegates to window.showToast from bootstrap). */
  function _toast(msg, type) {
    if (typeof global.showToast === 'function') {
      global.showToast(msg, type);
    }
  }

  // ─── Boot ─────────────────────────────────────────────────────────────────────

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    // DOMContentLoaded already fired (script deferred or placed at bottom)
    init();
  }

}(window));
