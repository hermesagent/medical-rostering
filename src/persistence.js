/**
 * medRoster — localStorage Persistence Module
 * ============================================
 * Handles serialisation / deserialisation of full application state,
 * versioned schema migration, and graceful error handling.
 *
 * Design principles:
 *  - All personal staff data remains exclusively in the user's own browser.
 *  - No data is transmitted outside localStorage under any circumstances.
 *  - Every public API returns a safe, usable value — it never throws to the caller.
 *  - Schema migration is additive: new versions extend previous ones and must
 *    never silently drop data that was valid in an earlier version.
 *
 * Storage keys (all namespaced with 'medRoster_'):
 *   medRoster_appState   — serialised AppState JSON (main blob)
 *   medRoster_meta       — lightweight metadata for fast "last saved" display
 *
 * Current schema version: 1
 *
 * Compatibility: Chrome stable, Firefox stable, Edge stable.
 *                Works under file:// protocol and any path-based URL.
 */

'use strict';

// ─── Constants ────────────────────────────────────────────────────────────────

/** All localStorage keys used by this application share this prefix. */
var STORAGE_KEY_PREFIX = 'medRoster_';

/** Main state blob key. */
var STORAGE_KEY_STATE  = STORAGE_KEY_PREFIX + 'appState';

/** Lightweight metadata key (last-saved timestamp, staff count). */
var STORAGE_KEY_META   = STORAGE_KEY_PREFIX + 'meta';

/**
 * Increment this integer whenever the AppState schema changes.
 * Migrations must be added to the MIGRATIONS registry below.
 * @type {number}
 */
var CURRENT_SCHEMA_VERSION = 1;

// ─── Default State Factories ──────────────────────────────────────────────────

/**
 * Returns a deep-cloned default AppState object.
 * All fields are JSON-serialisable.
 *
 * @returns {AppState}
 */
function createDefaultState() {
  var now = new Date();
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,

    /** 'England/Wales' | 'Scotland' | 'Northern Ireland' | 'Ireland' */
    region: 'England/Wales',

    /** StaffMember[] */
    staff: [],

    /** ShiftConfig */
    shiftConfig: createDefaultShiftConfig(),

    /** Roster */
    roster: createDefaultRoster(),

    /** Lightweight UI state persisted so the user returns to the same panel. */
    ui: {
      calendarYear:  now.getFullYear(),
      calendarMonth: now.getMonth() + 1,   // 1–12
      /** 'staff' | 'shift-config' | 'calendar' | 'violations' | 'export' | 'help' */
      activePanel:   'staff',
    },

    /** ISO-8601 timestamp of the last successful save, or null. */
    lastSavedAt: null,
  };
}

/**
 * Returns a default ShiftConfig object.
 * @returns {ShiftConfig}
 */
function createDefaultShiftConfig() {
  return {
    /** '24h-rolling' | '12h-split' | 'sub-divided' */
    shiftType: '12h-split',

    /** ISO date string 'YYYY-MM-DD' or null */
    referencePeriodStart: null,

    /** ISO date string 'YYYY-MM-DD' or null */
    referencePeriodEnd: null,

    /** Number of weeks in the EWTD reference period (default 17 per NHS junior-doctor contract). */
    referencePeriodWeeks: 17,

    /** Minutes added to each shift's duration for handover/compliance calculations (default 0). */
    handoverMinutes: 0,

    /** Whether optional rest-day logic is engaged. */
    restDayLogicEnabled: false,

    restCriteria: {
      /** Minimum hours after a night shift before the next shift may begin. */
      postNightRecoveryHours: 11,
      /** Maximum consecutive working days before a mandatory rest day is inserted. */
      maxConsecutiveShifts: 5,
    },

    /**
     * Sub-divided day portions.
     * Each portion: { label: string, startTime: 'HH:MM', endTime: 'HH:MM' }
     */
    subDividedPortions: [
      { label: 'AM',  startTime: '09:00', endTime: '13:00' },
      { label: 'PM1', startTime: '13:00', endTime: '17:00' },
      { label: 'PM2', startTime: '17:00', endTime: '21:00' },
    ],

    /** Canonical start/end times for 12-hour split shifts. */
    twelveHourShifts: {
      dayStart:   '09:00',
      dayEnd:     '21:00',
      nightStart: '21:00',
      nightEnd:   '09:00',
    },

    /** Canonical start/end time for 24-hour rolling shift (midnight-to-midnight by default). */
    twentyFourHourShift: {
      startTime: '08:00',
      endTime:   '08:00',  // next day
    },
  };
}

/**
 * Returns a default Roster object.
 * @returns {Roster}
 */
function createDefaultRoster() {
  return {
    /** ISO-8601 timestamp of the last generation run, or null. */
    generatedAt: null,

    /**
     * Shift assignments keyed by ISO date → staffId → shiftCode.
     * shiftCode: '24h' | 'day' | 'night' | 'AM' | 'PM1' | 'PM2' | 'REST' | 'ABSENT' | 'LEAVE' | ''
     * { 'YYYY-MM-DD': { 'staffId': 'shiftCode', ... } }
     */
    assignments: {},

    /**
     * Detected EWTD violations.
     * EWTDViolation[]
     */
    violations: [],

    /**
     * Manual overrides applied on top of the generated roster.
     * Keyed by 'staffId:YYYY-MM-DD' → shiftCode.
     * These survive re-generation unless explicitly cleared.
     */
    manualOverrides: {},

    /**
     * Per-staff running totals for fair-distribution display.
     * { staffId: { nightsWorked, weekendsWorked, publicHolidaysWorked, totalHours, restDebts } }
     */
    distributionSummary: {},
  };
}

// ─── Staff Member Factory ─────────────────────────────────────────────────────

/**
 * Creates a new StaffMember with a unique ID.
 * Any field in `overrides` replaces the default value.
 *
 * @param {Partial<StaffMember>} [overrides]
 * @returns {StaffMember}
 */
function createStaffMember(overrides) {
  overrides = overrides || {};
  return {
    /** Unique identifier (UUID or timestamp+random string). */
    id: overrides.id !== undefined ? overrides.id : generateId(),

    name:  typeof overrides.name  === 'string' ? overrides.name  : '',
    role:  typeof overrides.role  === 'string' ? overrides.role  : '',

    /** Maximum contracted hours per week (used for EWTD 48h average check). */
    contractedHoursPerWeek: typeof overrides.contractedHoursPerWeek === 'number'
      ? overrides.contractedHoursPerWeek : 40,

    /**
     * Shift types this staff member may be assigned to.
     * [] = no restrictions (all types allowed).
     * Subset of: ['24h-rolling', '12h-day', '12h-night', 'sub-divided']
     */
    shiftRestrictions: Array.isArray(overrides.shiftRestrictions)
      ? overrides.shiftRestrictions : [],

    /**
     * Date ranges on which this staff member is absent.
     * [{ startDate: 'YYYY-MM-DD', endDate: 'YYYY-MM-DD' }]
     */
    absenceRanges: Array.isArray(overrides.absenceRanges)
      ? overrides.absenceRanges : [],

    /**
     * Approved leave periods.
     * [{ startDate: 'YYYY-MM-DD', endDate: 'YYYY-MM-DD' }]
     */
    leavePeriods: Array.isArray(overrides.leavePeriods)
      ? overrides.leavePeriods : [],

    /**
     * Whether this staff member has signed an individual Article 22 opt-out
     * from the 48h/week average cap.  Rest-period minimums still apply.
     */
    optOut48h: Boolean(overrides.optOut48h),

    notes: typeof overrides.notes === 'string' ? overrides.notes : '',
  };
}

// ─── ID Generator ─────────────────────────────────────────────────────────────

/**
 * Generates a short, collision-resistant unique string ID.
 *
 * Prefers crypto.randomUUID() (available in all three target browsers under
 * both https:// and file:// since 2021).  Falls back to a timestamp + random
 * suffix to remain safe in any edge-case environment.
 *
 * @returns {string}
 */
function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback: base-36 timestamp + 8 random chars
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

// ─── Storage Availability Check ───────────────────────────────────────────────

/**
 * Tests whether localStorage is available and writable.
 *
 * Returns false in:
 *  - Private-browsing modes where storage is present but quota is 0.
 *  - Browsers/contexts that block localStorage access entirely.
 *  - Environments where localStorage throws on access (e.g. some iframe sandboxes).
 *
 * @returns {boolean}
 */
function isStorageAvailable() {
  var testKey = STORAGE_KEY_PREFIX + '__probe__';
  try {
    localStorage.setItem(testKey, '1');
    localStorage.removeItem(testKey);
    return true;
  } catch (_e) {
    return false;
  }
}

// ─── Schema Migration Registry ────────────────────────────────────────────────

/**
 * Registry of migration functions indexed by the SOURCE schema version.
 *
 * Each function receives the raw parsed state at that version and MUST:
 *  1. Return a NEW object (not a mutated version of the input).
 *  2. Set `schemaVersion` to `sourceVersion + 1` in the returned object.
 *  3. Provide safe defaults for every newly-introduced field.
 *  4. Preserve any fields from the source that remain valid.
 *  5. Never throw — if a source field is malformed, use the safe default.
 *
 * To add a migration from vN → v(N+1):
 *   MIGRATIONS[N] = function migrateVNtoVN1(state) { ... return { ...state, schemaVersion: N+1 }; };
 * Then increment CURRENT_SCHEMA_VERSION above.
 *
 * @type {{ [sourceVersion: number]: function(object): object }}
 */
var MIGRATIONS = {

  /**
   * v0 → v1 : Initial migration from pre-versioned localStorage data.
   *
   * Pre-v1 data has no `schemaVersion` field.  It may have been stored by an
   * earlier prototype of this tool that used an ad-hoc structure.  This
   * migration normalises anything plausible and discards garbage fields while
   * filling in all required v1 fields with safe defaults.
   */
  0: function migrateV0toV1(state) {
    var defaultCfg    = createDefaultShiftConfig();
    var defaultRoster = createDefaultRoster();
    var now           = new Date();

    // ── staff ──────────────────────────────────────────────────────────────
    var staff = Array.isArray(state.staff)
      ? state.staff.map(function normaliseStaff(s, idx) {
          if (!s || typeof s !== 'object') {
            return createStaffMember();
          }
          return {
            id:   (typeof s.id === 'string' && s.id.length > 0) ? s.id : generateId(),
            name: typeof s.name === 'string' ? s.name : '',
            role: typeof s.role === 'string' ? s.role : '',
            contractedHoursPerWeek: (typeof s.contractedHoursPerWeek === 'number' && s.contractedHoursPerWeek >= 0)
              ? s.contractedHoursPerWeek : 40,
            shiftRestrictions: Array.isArray(s.shiftRestrictions) ? s.shiftRestrictions : [],
            absenceRanges:     Array.isArray(s.absenceRanges)     ? s.absenceRanges     : [],
            leavePeriods:      Array.isArray(s.leavePeriods)      ? s.leavePeriods      : [],
            // accept either old field name 'optOutStatus' or new 'optOut48h'
            optOut48h: Boolean(s.optOut48h || s.optOutStatus),
            notes:     typeof s.notes === 'string' ? s.notes : '',
          };
        })
      : [];

    // ── shiftConfig ────────────────────────────────────────────────────────
    var legacyCfg = (state.shiftConfig && typeof state.shiftConfig === 'object') ? state.shiftConfig : {};
    var rc        = (legacyCfg.restCriteria && typeof legacyCfg.restCriteria === 'object')
                    ? legacyCfg.restCriteria : {};
    var shiftConfig = {
      shiftType: (typeof legacyCfg.shiftType === 'string') ? legacyCfg.shiftType : defaultCfg.shiftType,
      // Accept both old key name 'referenceperiodStart' and new 'referencePeriodStart'
      referencePeriodStart: legacyCfg.referencePeriodStart || legacyCfg.referenceperiodStart || null,
      referencePeriodEnd:   legacyCfg.referencePeriodEnd   || null,
      referencePeriodWeeks: (typeof legacyCfg.referencePeriodWeeks === 'number')
        ? legacyCfg.referencePeriodWeeks : defaultCfg.referencePeriodWeeks,
      handoverMinutes: (typeof legacyCfg.handoverMinutes === 'number')
        ? legacyCfg.handoverMinutes : defaultCfg.handoverMinutes,
      restDayLogicEnabled: Boolean(legacyCfg.restDayLogicEnabled),
      restCriteria: {
        postNightRecoveryHours: (typeof rc.postNightRecoveryHours === 'number')
          ? rc.postNightRecoveryHours : defaultCfg.restCriteria.postNightRecoveryHours,
        maxConsecutiveShifts: (typeof rc.maxConsecutiveShifts === 'number')
          ? rc.maxConsecutiveShifts : defaultCfg.restCriteria.maxConsecutiveShifts,
      },
      subDividedPortions: Array.isArray(legacyCfg.subDividedPortions)
        ? legacyCfg.subDividedPortions : defaultCfg.subDividedPortions,
      twelveHourShifts: (legacyCfg.twelveHourShifts && typeof legacyCfg.twelveHourShifts === 'object')
        ? {
            dayStart:   legacyCfg.twelveHourShifts.dayStart   || defaultCfg.twelveHourShifts.dayStart,
            dayEnd:     legacyCfg.twelveHourShifts.dayEnd     || defaultCfg.twelveHourShifts.dayEnd,
            nightStart: legacyCfg.twelveHourShifts.nightStart || defaultCfg.twelveHourShifts.nightStart,
            nightEnd:   legacyCfg.twelveHourShifts.nightEnd   || defaultCfg.twelveHourShifts.nightEnd,
          }
        : defaultCfg.twelveHourShifts,
      twentyFourHourShift: (legacyCfg.twentyFourHourShift && typeof legacyCfg.twentyFourHourShift === 'object')
        ? {
            startTime: legacyCfg.twentyFourHourShift.startTime || defaultCfg.twentyFourHourShift.startTime,
            endTime:   legacyCfg.twentyFourHourShift.endTime   || defaultCfg.twentyFourHourShift.endTime,
          }
        : defaultCfg.twentyFourHourShift,
    };

    // ── roster ─────────────────────────────────────────────────────────────
    var legacyRoster = (state.roster && typeof state.roster === 'object') ? state.roster : {};
    var roster = {
      generatedAt: (typeof legacyRoster.generatedAt === 'string') ? legacyRoster.generatedAt : null,
      assignments: (legacyRoster.assignments && typeof legacyRoster.assignments === 'object')
        ? legacyRoster.assignments : {},
      violations: Array.isArray(legacyRoster.violations) ? legacyRoster.violations : [],
      manualOverrides: (legacyRoster.manualOverrides && typeof legacyRoster.manualOverrides === 'object')
        ? legacyRoster.manualOverrides : {},
      distributionSummary: (legacyRoster.distributionSummary && typeof legacyRoster.distributionSummary === 'object')
        ? legacyRoster.distributionSummary : {},
    };

    // ── ui ─────────────────────────────────────────────────────────────────
    var legacyUi = (state.ui && typeof state.ui === 'object') ? state.ui : {};
    var ui = {
      calendarYear:  (typeof legacyUi.calendarYear  === 'number') ? legacyUi.calendarYear  : now.getFullYear(),
      calendarMonth: (typeof legacyUi.calendarMonth === 'number') ? legacyUi.calendarMonth : now.getMonth() + 1,
      activePanel:   (typeof legacyUi.activePanel   === 'string') ? legacyUi.activePanel   : 'staff',
    };

    return {
      schemaVersion: 1,
      region:        (typeof state.region === 'string') ? state.region : 'England/Wales',
      staff:         staff,
      shiftConfig:   shiftConfig,
      roster:        roster,
      ui:            ui,
      lastSavedAt:   (typeof state.lastSavedAt === 'string') ? state.lastSavedAt : null,
    };
  },

  /* ── Template for future migrations ────────────────────────────────────────
   *
   * 1: function migrateV1toV2(state) {
   *   return Object.assign({}, state, {
   *     schemaVersion: 2,
   *     // Example: add a new top-level field with a safe default
   *     newFeatureConfig: { enabled: false, threshold: 0 },
   *     // Example: rename a field
   *     renamedField: state.oldFieldName,
   *     // Remove oldFieldName by not including it in the spread
   *   });
   * },
   *
   * 2: function migrateV2toV3(state) { ... return { ...state, schemaVersion: 3 }; },
   *
   * ─────────────────────────────────────────────────────────────────────────*/
};

// ─── Migration Runner ─────────────────────────────────────────────────────────

/**
 * Runs the raw parsed JSON object through all required migration steps to
 * bring it up to CURRENT_SCHEMA_VERSION.
 *
 * Missing `schemaVersion` is treated as 0 (pre-versioned legacy data).
 *
 * @param {object} raw - Parsed JSON object from localStorage
 * @returns {AppState}  Fully migrated state at CURRENT_SCHEMA_VERSION
 * @throws {Error}      If a required migration function is missing in MIGRATIONS
 */
function migrateState(raw) {
  // Clone to avoid mutating the caller's reference
  var state   = Object.assign({}, raw);
  var version = (typeof state.schemaVersion === 'number' && Number.isInteger(state.schemaVersion) && state.schemaVersion >= 0)
    ? state.schemaVersion
    : 0;

  while (version < CURRENT_SCHEMA_VERSION) {
    var migrateFn = MIGRATIONS[version];
    if (typeof migrateFn !== 'function') {
      throw new Error(
        'medRoster persistence: no migration function defined from schema v' + version +
        ' → v' + (version + 1) + '. ' +
        'Either the MIGRATIONS registry is incomplete or the stored data is from a ' +
        'future version of this application that this build cannot handle.'
      );
    }
    state = migrateFn(state);
    // Guard against infinite loops caused by a migration forgetting to increment schemaVersion
    if (typeof state.schemaVersion !== 'number' || state.schemaVersion <= version) {
      throw new Error(
        'medRoster persistence: migration from v' + version + ' did not increment schemaVersion. ' +
        'This is a bug in the migration function.'
      );
    }
    version = state.schemaVersion;
  }

  return state;
}

// ─── State Integrity Validator ────────────────────────────────────────────────

/**
 * Performs a structural integrity check on a parsed state object at the
 * current schema version.  This is a fast sanity-check, not deep validation
 * of every leaf value.
 *
 * @param {object} state
 * @returns {{ valid: boolean, issues: string[] }}
 */
function validateStateIntegrity(state) {
  var issues = [];

  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return { valid: false, issues: ['state is not a plain object'] };
  }

  if (typeof state.region !== 'string') {
    issues.push('region is not a string');
  }

  if (!Array.isArray(state.staff)) {
    issues.push('staff is not an array');
  } else {
    var seenIds = {};
    for (var i = 0; i < state.staff.length; i++) {
      var s = state.staff[i];
      var prefix = 'staff[' + i + ']';
      if (!s || typeof s !== 'object') {
        issues.push(prefix + ' is not an object');
        continue;
      }
      if (typeof s.id !== 'string' || s.id.length === 0) {
        issues.push(prefix + '.id is missing or empty');
      } else if (seenIds[s.id]) {
        issues.push(prefix + '.id "' + s.id + '" is a duplicate');
      } else {
        seenIds[s.id] = true;
      }
      if (!Array.isArray(s.absenceRanges)) {
        issues.push(prefix + '.absenceRanges is not an array');
      }
      if (!Array.isArray(s.leavePeriods)) {
        issues.push(prefix + '.leavePeriods is not an array');
      }
    }
  }

  if (!state.shiftConfig || typeof state.shiftConfig !== 'object') {
    issues.push('shiftConfig is missing or not an object');
  } else {
    var validShiftTypes = ['24h-rolling', '12h-split', 'sub-divided'];
    if (validShiftTypes.indexOf(state.shiftConfig.shiftType) === -1) {
      issues.push('shiftConfig.shiftType "' + state.shiftConfig.shiftType + '" is not a recognised value');
    }
  }

  if (!state.roster || typeof state.roster !== 'object') {
    issues.push('roster is missing or not an object');
  } else {
    if (typeof state.roster.assignments !== 'object' || Array.isArray(state.roster.assignments)) {
      issues.push('roster.assignments is not a plain object');
    }
    if (!Array.isArray(state.roster.violations)) {
      issues.push('roster.violations is not an array');
    }
  }

  if (!state.ui || typeof state.ui !== 'object') {
    issues.push('ui is missing or not an object');
  } else {
    if (typeof state.ui.calendarYear !== 'number') {
      issues.push('ui.calendarYear is not a number');
    }
    if (typeof state.ui.calendarMonth !== 'number' || state.ui.calendarMonth < 1 || state.ui.calendarMonth > 12) {
      issues.push('ui.calendarMonth is out of range (expected 1–12)');
    }
  }

  return { valid: issues.length === 0, issues: issues };
}

// ─── Deep Merge Utility ───────────────────────────────────────────────────────

/**
 * Recursively merges `source` into `defaults`, returning a new object.
 *
 * Rules:
 *  - Arrays from `source` replace corresponding arrays in `defaults` wholesale.
 *  - Plain objects are merged recursively (source keys win).
 *  - Primitive values (string, number, boolean, null) from `source` override `defaults`.
 *  - Keys present only in `defaults` are preserved.
 *  - Keys present only in `source` are included as-is.
 *
 * @param {object} defaults
 * @param {object} source
 * @returns {object}
 */
function deepMergeWithDefaults(defaults, source) {
  var result = Object.assign({}, defaults);
  Object.keys(source).forEach(function(key) {
    var srcVal = source[key];
    var defVal = defaults[key];
    if (Array.isArray(srcVal)) {
      // Arrays: take source wholesale
      result[key] = srcVal;
    } else if (
      srcVal !== null &&
      typeof srcVal === 'object' &&
      defVal !== null &&
      typeof defVal === 'object' &&
      !Array.isArray(defVal)
    ) {
      // Both are plain objects: recurse
      result[key] = deepMergeWithDefaults(defVal, srcVal);
    } else if (srcVal !== undefined) {
      // Primitive or null: source wins
      result[key] = srcVal;
    }
    // undefined srcVal: leave defaults value intact
  });
  return result;
}

// ─── Core Persistence API ─────────────────────────────────────────────────────

/**
 * Serialises the given AppState and writes it to localStorage.
 *
 * Side effects:
 *  - Stamps `schemaVersion` and `lastSavedAt` on the written payload.
 *  - Also writes a lightweight metadata record under STORAGE_KEY_META.
 *
 * Returns false (and emits a console warning/error) rather than throwing.
 *
 * @param {AppState} state
 * @returns {boolean} true if the save succeeded, false otherwise
 */
function saveState(state) {
  if (!isStorageAvailable()) {
    console.warn('[medRoster] localStorage is unavailable — state not saved.');
    return false;
  }

  try {
    var now      = new Date().toISOString();
    var payload  = Object.assign({}, state, {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      lastSavedAt:   now,
    });
    var serialised = JSON.stringify(payload);

    localStorage.setItem(STORAGE_KEY_STATE, serialised);
    localStorage.setItem(STORAGE_KEY_META, JSON.stringify({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      lastSavedAt:   now,
      staffCount:    Array.isArray(state.staff) ? state.staff.length : 0,
      rosterGenerated: !!(state.roster && state.roster.generatedAt),
    }));

    return true;
  } catch (err) {
    if (err && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED')) {
      console.error(
        '[medRoster] localStorage quota exceeded. The state could not be saved. ' +
        'Consider exporting and then clearing old roster data from Settings.'
      );
    } else {
      console.error('[medRoster] Unexpected error saving state:', err);
    }
    return false;
  }
}

/**
 * Loads and deserialises application state from localStorage.
 *
 * Behaviour matrix:
 *  Condition                                  | source      | state returned
 *  ─────────────────────────────────────────────────────────────────────────
 *  localStorage unavailable                   | 'default'   | createDefaultState()
 *  No data stored yet (first visit)           | 'default'   | createDefaultState()
 *  Valid data at current schema version       | 'storage'   | stored state
 *  Valid data at older schema version         | 'migrated'  | migrated state
 *  Data is from a future schema version       | 'fallback'  | createDefaultState()
 *  JSON parse error (corrupted data)          | 'fallback'  | createDefaultState()
 *  Parsed data fails integrity check          | 'fallback'  | merged partial recovery
 *  Migration throws                           | 'fallback'  | createDefaultState()
 *
 * The returned `state` is ALWAYS a structurally valid AppState at
 * CURRENT_SCHEMA_VERSION.  Callers should check `error` to decide whether
 * to show a warning banner to the user.
 *
 * @returns {{ state: AppState, source: 'default'|'storage'|'migrated'|'fallback', error: string|null }}
 */
function loadState() {
  // ── 1. Check storage availability ────────────────────────────────────────
  if (!isStorageAvailable()) {
    console.warn('[medRoster] localStorage is unavailable — using default state.');
    return {
      state:  createDefaultState(),
      source: 'default',
      error:  'localStorage is not available in this browser context. ' +
              'Your changes will not be saved between sessions.',
    };
  }

  // ── 2. Check for stored data ──────────────────────────────────────────────
  var raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY_STATE);
  } catch (accessErr) {
    console.error('[medRoster] Error accessing localStorage:', accessErr);
    return {
      state:  createDefaultState(),
      source: 'default',
      error:  'Could not read from localStorage: ' + (accessErr && accessErr.message ? accessErr.message : String(accessErr)),
    };
  }

  if (raw === null) {
    // First visit — no data yet; this is normal, not an error
    return { state: createDefaultState(), source: 'default', error: null };
  }

  // ── 3. Parse JSON ─────────────────────────────────────────────────────────
  var parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (parseErr) {
    console.error('[medRoster] Stored state is not valid JSON; resetting to defaults.', parseErr);
    return {
      state:  createDefaultState(),
      source: 'fallback',
      error:  'Your saved data was unreadable (corrupted JSON). ' +
              'The application has been reset to defaults. ' +
              'If you have an exported backup, you can re-import it.',
    };
  }

  // ── 4. Basic type check ───────────────────────────────────────────────────
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    console.error('[medRoster] Stored state has unexpected top-level type; resetting to defaults.');
    return {
      state:  createDefaultState(),
      source: 'fallback',
      error:  'Your saved data had an unexpected structure and has been reset to defaults.',
    };
  }

  // ── 5. Version check ──────────────────────────────────────────────────────
  var storedVersion = (typeof parsed.schemaVersion === 'number' && Number.isInteger(parsed.schemaVersion))
    ? parsed.schemaVersion
    : 0;

  if (storedVersion > CURRENT_SCHEMA_VERSION) {
    // Data was written by a newer version of the app; we cannot safely load it
    console.warn(
      '[medRoster] Stored schema version (' + storedVersion + ') is newer than ' +
      'this application supports (' + CURRENT_SCHEMA_VERSION + '). Using defaults.'
    );
    return {
      state:  createDefaultState(),
      source: 'fallback',
      error:  'Your saved data was created by a newer version of this application (schema v' +
              storedVersion + ') and cannot be loaded by this version (schema v' +
              CURRENT_SCHEMA_VERSION + '). ' +
              'Please use the latest version of the tool to access your saved data. ' +
              'Starting with default settings.',
    };
  }

  // ── 6. Run schema migrations if needed ───────────────────────────────────
  if (storedVersion < CURRENT_SCHEMA_VERSION) {
    try {
      var migrated = migrateState(parsed);
      console.info(
        '[medRoster] Successfully migrated state from schema v' + storedVersion +
        ' to v' + CURRENT_SCHEMA_VERSION + '.'
      );
      return { state: migrated, source: 'migrated', error: null };
    } catch (migrationErr) {
      console.error('[medRoster] Schema migration failed; resetting to defaults.', migrationErr);
      return {
        state:  createDefaultState(),
        source: 'fallback',
        error:  'An error occurred while upgrading your saved data to the current format: ' +
                (migrationErr && migrationErr.message ? migrationErr.message : String(migrationErr)) +
                '. Starting with default settings. Your original data is still in localStorage ' +
                'under "' + STORAGE_KEY_STATE + '" if manual recovery is needed.',
      };
    }
  }

  // ── 7. Integrity check on current-version data ────────────────────────────
  var integrity = validateStateIntegrity(parsed);
  if (!integrity.valid) {
    console.warn(
      '[medRoster] Stored state failed integrity check (' + integrity.issues.length + ' issue(s)); ' +
      'attempting partial recovery by merging with defaults.',
      integrity.issues
    );
    var recovered = deepMergeWithDefaults(createDefaultState(), parsed);
    return {
      state:  recovered,
      source: 'fallback',
      error:  'Some fields in your saved data were unreadable and have been reset to defaults. ' +
              'Issue(s): ' + integrity.issues.join('; ') + '.',
    };
  }

  // ── 8. All clear ──────────────────────────────────────────────────────────
  return { state: parsed, source: 'storage', error: null };
}

// ─── Storage Management Helpers ───────────────────────────────────────────────

/**
 * Clears all medRoster-namespaced keys from localStorage.
 * Does NOT affect any data stored by other applications.
 *
 * @returns {boolean} true if successful
 */
function clearAllStoredData() {
  if (!isStorageAvailable()) { return false; }
  try {
    var keysToRemove = [];
    for (var i = 0; i < localStorage.length; i++) {
      var key = localStorage.key(i);
      if (key && key.indexOf(STORAGE_KEY_PREFIX) === 0) {
        keysToRemove.push(key);
      }
    }
    for (var j = 0; j < keysToRemove.length; j++) {
      localStorage.removeItem(keysToRemove[j]);
    }
    return true;
  } catch (err) {
    console.error('[medRoster] Error clearing stored data:', err);
    return false;
  }
}

/**
 * Returns the lightweight metadata record stored alongside the main state.
 * Useful for populating "Last saved: …" UI labels without deserialising the
 * full state blob.
 *
 * @returns {{ schemaVersion: number, lastSavedAt: string, staffCount: number, rosterGenerated: boolean }|null}
 */
function getStorageMeta() {
  if (!isStorageAvailable()) { return null; }
  try {
    var raw = localStorage.getItem(STORAGE_KEY_META);
    if (raw === null) { return null; }
    var meta = JSON.parse(raw);
    return (meta && typeof meta === 'object') ? meta : null;
  } catch (_e) {
    return null;
  }
}

/**
 * Returns a human-readable "Last saved: X" string derived from metadata,
 * or null if no save record exists.
 *
 * @returns {string|null}
 */
function getLastSavedLabel() {
  var meta = getStorageMeta();
  if (!meta || !meta.lastSavedAt) { return null; }
  try {
    var d = new Date(meta.lastSavedAt);
    if (isNaN(d.getTime())) { return null; }
    return 'Last saved: ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) +
           ' on ' + d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  } catch (_e) {
    return null;
  }
}

// ─── PersistenceManager ───────────────────────────────────────────────────────

/**
 * PersistenceManager
 * ──────────────────
 * High-level controller that wraps the lower-level persistence functions and
 * exposes a clean, event-aware API for the UI layer.
 *
 * Features:
 *  - Debounced autosave: rapid back-to-back saves are collapsed into one write.
 *  - Cross-tab awareness: notifies the application when another tab saves state.
 *  - Safe init: always returns a usable state even on first visit or after errors.
 *
 * Usage:
 *   var pm = new PersistenceManager();
 *   var result = pm.init();          // { state, source, error }
 *   // … use result.state in the application …
 *   pm.scheduleSave(updatedState, function(ok, savedAt) { showLabel(savedAt); });
 *   pm.onExternalChange(function(newState) { app.applyExternalUpdate(newState); });
 *
 * @constructor
 */
function PersistenceManager() {
  this._available               = isStorageAvailable();
  this._externalChangeCallbacks = [];
  this._autosaveDebounceMs      = 300;  // collapse rapid saves into one write
  this._debounceTimer           = null;
  this._lastSaveOk              = null; // null = not yet attempted

  // Listen for storage events fired by other tabs/windows
  var self = this;
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', function(event) {
      if (event && event.key === STORAGE_KEY_STATE && event.newValue !== null) {
        self._handleExternalStorageEvent(event.newValue);
      }
    });
  }
}

/**
 * Initialises the manager and loads persisted state.
 * Should be called exactly once during application startup.
 *
 * @returns {{ state: AppState, source: string, error: string|null }}
 */
PersistenceManager.prototype.init = function init() {
  this._available = isStorageAvailable();
  return loadState();
};

/**
 * Persists state synchronously (immediate write).
 * Prefer `scheduleSave()` for UI-driven state changes.
 *
 * @param   {AppState} state
 * @returns {boolean}  true if successful
 */
PersistenceManager.prototype.save = function save(state) {
  this._lastSaveOk = saveState(state);
  return this._lastSaveOk;
};

/**
 * Schedules a debounced save.  Multiple calls within `_autosaveDebounceMs`
 * milliseconds are collapsed into a single write (only the latest state wins).
 *
 * @param {AppState}            state
 * @param {function(boolean, string|null): void} [onSaved]
 *        Optional callback invoked after the write with (success, isoTimestamp|null).
 */
PersistenceManager.prototype.scheduleSave = function scheduleSave(state, onSaved) {
  var self = this;
  if (this._debounceTimer !== null) {
    clearTimeout(this._debounceTimer);
  }
  this._debounceTimer = setTimeout(function() {
    self._debounceTimer = null;
    var ok  = saveState(state);
    self._lastSaveOk = ok;
    if (typeof onSaved === 'function') {
      var meta = ok ? getStorageMeta() : null;
      onSaved(ok, (meta && meta.lastSavedAt) ? meta.lastSavedAt : null);
    }
  }, this._autosaveDebounceMs);
};

/**
 * Cancels any pending debounced save.
 * Call this during teardown or when discarding unsaved changes.
 */
PersistenceManager.prototype.cancelPendingSave = function cancelPendingSave() {
  if (this._debounceTimer !== null) {
    clearTimeout(this._debounceTimer);
    this._debounceTimer = null;
  }
};

/**
 * Registers a callback invoked when another browser tab/window saves a new
 * state to localStorage.  The callback receives the fully migrated AppState
 * from the external tab.
 *
 * @param {function(AppState): void} callback
 */
PersistenceManager.prototype.onExternalChange = function onExternalChange(callback) {
  if (typeof callback === 'function') {
    this._externalChangeCallbacks.push(callback);
  }
};

/** @returns {boolean} Whether localStorage was available at init time. */
PersistenceManager.prototype.isAvailable = function isAvailable() {
  return this._available;
};

/** @returns {boolean|null} Result of the last save attempt, or null if none yet. */
PersistenceManager.prototype.lastSaveResult = function lastSaveResult() {
  return this._lastSaveOk;
};

/**
 * Returns the lightweight metadata without deserialising the full state.
 * @returns {{ schemaVersion: number, lastSavedAt: string, staffCount: number, rosterGenerated: boolean }|null}
 */
PersistenceManager.prototype.getMeta = function getMeta() {
  return getStorageMeta();
};

/**
 * Returns a human-readable "Last saved: …" string, or null.
 * @returns {string|null}
 */
PersistenceManager.prototype.getLastSavedLabel = function getLastSavedLabel_() {
  return getLastSavedLabel();
};

/**
 * Clears all medRoster data from localStorage.
 * @returns {boolean}
 */
PersistenceManager.prototype.clearAll = function clearAll() {
  this.cancelPendingSave();
  return clearAllStoredData();
};

/** @private */
PersistenceManager.prototype._handleExternalStorageEvent = function _handleExternalStorageEvent(rawValue) {
  var parsed;
  try {
    parsed = JSON.parse(rawValue);
  } catch (_e) {
    return;  // ignore unparseable values
  }
  if (!parsed || typeof parsed !== 'object') { return; }

  var migrated;
  try {
    migrated = migrateState(parsed);
  } catch (_e) {
    // External tab has incompatible data; silently ignore
    return;
  }

  var callbacks = this._externalChangeCallbacks;
  for (var i = 0; i < callbacks.length; i++) {
    try {
      callbacks[i](migrated);
    } catch (_e) {
      // Swallow errors in consumer callbacks to prevent cascades
    }
  }
};

// ─── Singleton & Public API ───────────────────────────────────────────────────

/**
 * Singleton PersistenceManager instance.
 * The application MUST call `Persistence.init()` once on startup.
 *
 * @type {PersistenceManager}
 */
var Persistence = new PersistenceManager();

// Attach lower-level utilities directly to the singleton so that other
// modules (and the inline test harness) can access them via a single global.
Persistence.CURRENT_SCHEMA_VERSION = CURRENT_SCHEMA_VERSION;
Persistence.STORAGE_KEY_STATE      = STORAGE_KEY_STATE;
Persistence.STORAGE_KEY_META       = STORAGE_KEY_META;
Persistence.STORAGE_KEY_PREFIX     = STORAGE_KEY_PREFIX;
Persistence.MIGRATIONS             = MIGRATIONS;

// Factory / utility functions
Persistence.createDefaultState     = createDefaultState;
Persistence.createDefaultShiftConfig = createDefaultShiftConfig;
Persistence.createDefaultRoster    = createDefaultRoster;
Persistence.createStaffMember      = createStaffMember;
Persistence.generateId             = generateId;

// Core API (also reachable via the instance methods above)
Persistence.isStorageAvailable     = isStorageAvailable;
Persistence.saveState              = saveState;
Persistence.loadState              = loadState;
Persistence.migrateState           = migrateState;
Persistence.validateStateIntegrity = validateStateIntegrity;
Persistence.deepMergeWithDefaults  = deepMergeWithDefaults;
Persistence.clearAllStoredData     = clearAllStoredData;
Persistence.getStorageMeta         = getStorageMeta;
Persistence.getLastSavedLabel      = getLastSavedLabel;
