/**
 * Khayt store snapshot contract — shape checks and normalization on load/import.
 * @see KhaytStore.VERSION for export payload version (optional on disk snapshots).
 *
 * IN `lib/`, NOT `renderer/`, BECAUSE THREE APPS ASK IT THE SAME QUESTION.
 *
 * The renderer loads it by script tag like the hundred other `../lib/` modules;
 * Node requires it; and the Mac app bundles it, because a restore there has to
 * refuse the same files this refuses. A second opinion about what counts as a
 * Khayt store is exactly how one app happily replaces a shop's book with a
 * package.json while the other refuses.
 */
(function (global) {
  const STORE_VERSION = 10; // v10: filamentDryLog (filament drying/storage tracker); v9: printFiles
  const MAX_EXPORT_VERSION = STORE_VERSION;

  /** @type {readonly string[]} */
  const ARRAY_COLLECTIONS = [
    'printLog', 'inventory', 'templates', 'products', 'clients', 'printers',
    'expenses', 'machines', 'waTemplates', 'wasteLog', 'machMaintLog', 'consumables',
    'suppliers', 'purchaseOrders', 'testPrints', 'locations', 'operators',
    'waitingList', 'waitingListHistory', 'timeEntries', 'shiftLogs', 'giftCards',
    'slicerProfiles', 'envLogs', 'tombstones', 'machMaintTasks', 'loyaltyLedger',
    'printFiles', 'subscriptions', 'auditLog', 'filamentDryLog',
    // The stock ledger (item 14). CARRIED, NOT READ (Phase 0.2): every app
    // keeps both collections whole through load, save and sync before any
    // device writes a record (gate A), so a full push from this desktop can
    // never drop another device's records. lib/stock-ledger.js judges them.
    'stockMoves', 'stockSuperseded',
  ];

  /**
   * A LIST THIS VERSION DOESN'T KNOW: a newer Khayt's. Carried along whole and never deleted (Dev Hub, Dec 25).
   * Up to 4.17.2 the window dropped such a list, and its next save wrote a deletion for every row; a deletion
   * wins everywhere, so one older computer wiped the list for the whole shop. The name is one a sync could bring
   * (lib/sync.js isRecordCollection); main's own marks (`__refused`), its own list (lib/store-io.js MAIN_OWNED_KEYS)
   * and the settings are none.
   */
  const NOT_LISTS = new Set(['settings', 'printerCompletions', 'constructor', 'prototype', 'hasOwnProperty', 'toString', 'valueOf']);
  function isUnknownList(name) {
    return typeof name === 'string' && /^_?[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) && !ARRAY_COLLECTIONS.includes(name) && !NOT_LISTS.has(name);
  }

  function sanitisePlainObject(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const clean = {};
    for (const key of Object.keys(obj)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      const val = obj[key];
      clean[key] = (val && typeof val === 'object' && !Array.isArray(val))
        ? sanitisePlainObject(val)
        : val;
    }
    return clean;
  }

  function isPlainObject(x) {
    return x && typeof x === 'object' && !Array.isArray(x);
  }

  /**
   * A job is kept if it can be addressed: an object with an id. Nothing else.
   *
   * This asked for a string date, status and project too, and a job without
   * one was DROPPED — on load, and so on the next save, with no tombstone. The
   * Mac shows such a job (it decodes a missing field as ""), the phone and the
   * cloud carry it, and the desktop deleted it from the shop's book and then,
   * through a whole-store push, from the cloud. Found in the Mac's data-loss
   * audit, 2026-10-02. What a screen needs to read the job is normalizeOrder's
   * business, not a reason to throw it away.
   */
  function isValidOrder(o) {
    return !!(o && typeof o === 'object' && !Array.isArray(o) &&
      typeof o.id === 'string' && o.id.length > 0);
  }

  /**
   * The job as every screen can read it: a missing (null/absent) date, status
   * or project becomes "", a number or boolean becomes its string — the Mac's
   * decode exactly. A job that already has all three comes back as the SAME
   * object, so a well-formed book is not copied or rewritten. Anything else in
   * those fields is left as it is: kept, rather than guessed at.
   */
  const ORDER_TEXT_FIELDS = ['date', 'status', 'project'];
  function normalizeOrder(o) {
    if (!isValidOrder(o)) return o;
    if (ORDER_TEXT_FIELDS.every((k) => typeof o[k] === 'string')) return o;
    const out = { ...o };
    for (const k of ORDER_TEXT_FIELDS) {
      const v = out[k];
      if (v === undefined || v === null) out[k] = '';
      else if (typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
    }
    return out;
  }

  /*
   * A RECORD ID SAFE TO CARRY ANYWHERE (markup hardening PR A, item 3): ids end up in attributes,
   * selectors, file names and links, so an id from another device or a backup is held to this rule at
   * the doors (the cloud inbox, a restore, a phone's import). Real ids use letters, digits, - _ . : | @
   * and, for printers found on the network, spaces, so this is not a strict allow-list: it refuses only
   * control characters and < > " ' ` & \, and anything over SAFE_ID_MAX characters. A device's own book
   * on load is NOT judged by it (nothing already kept is dropped).
   */
  const SAFE_ID_MAX = 200;
  const UNSAFE_ID_CHAR = /[\u0000-\u001f\u007f<>"'`&\\]/;
  function isSafeRecordId(id) {
    return typeof id === 'string' && id.length > 0 && id.length <= SAFE_ID_MAX && !UNSAFE_ID_CHAR.test(id);
  }

  /*
   * On a restore, ids NESTED inside a record or the settings (a job's parts, settings.jobTemplates and
   * the like) are held to the same rule: an element of a nested list whose `id` is a string that fails
   * it is left out. Mutates `value` (a restore works on its own parsed copy); returns the count left out.
   */
  const NESTED_DEPTH = 6;
  function dropUnsafeNestedIds(value, depth) {
    if (!value || typeof value !== 'object' || depth > NESTED_DEPTH) return 0;
    let n = 0;
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i--) {
        const el = value[i];
        if (el && typeof el === 'object' && !Array.isArray(el) && typeof el.id === 'string' && !isSafeRecordId(el.id)) {
          value.splice(i, 1);
          n++;
        } else {
          n += dropUnsafeNestedIds(el, depth + 1);
        }
      }
      return n;
    }
    for (const k of Object.keys(value)) n += dropUnsafeNestedIds(value[k], depth + 1);
    return n;
  }

  function isValidClient(c) {
    return c && typeof c === 'object' && typeof c.id === 'string' && c.id.length > 0;
  }

  function isValidInventoryItem(i) {
    return i && typeof i === 'object' && typeof i.id === 'string' && i.id.length > 0;
  }

  function isValidRecord(r) {
    return r && typeof r === 'object' && typeof r.id === 'string' && r.id.length > 0;
  }

  /** @type {Record<string, (item: unknown) => boolean>} */
  const COLLECTION_FILTERS = {
    printLog: isValidOrder,
    clients: isValidClient,
    inventory: isValidRecord,
    templates: isValidRecord,
    products: isValidRecord,
    machines: isValidRecord,
    waTemplates: isValidRecord,
    consumables: isValidRecord,
    suppliers: isValidRecord,
    purchaseOrders: isValidRecord,
    locations: isValidRecord,
    operators: isValidRecord,
    waitingList: isValidRecord,
    printers: isPlainObject,
    expenses: isPlainObject,
    wasteLog: isPlainObject,
    machMaintLog: isPlainObject,
    testPrints: isPlainObject,
    waitingListHistory: isPlainObject,
    timeEntries: isPlainObject,
    shiftLogs: isPlainObject,
    giftCards: isPlainObject,
    slicerProfiles: isPlainObject,
    envLogs: isPlainObject,
    tombstones: (t) => isPlainObject(t) && typeof t.id === 'string' && typeof t.collection === 'string',
    machMaintTasks: isValidRecord,
    loyaltyLedger: isPlainObject,
    printFiles: isValidRecord,
    subscriptions: isValidRecord,
    auditLog: isPlainObject,
    filamentDryLog: isValidRecord,
    // Every object-shaped row is kept: whether a record counts is the
    // ledger's own rule (lib/stock-ledger.js validate), the same on every
    // device. Filtering here would make this desktop alone forget rows.
    stockMoves: isPlainObject,
    stockSuperseded: isPlainObject,
  };

  /**
   * @param {unknown} store
   * @returns {{ ok: boolean, errors: string[], warnings: string[] }}
   */
  function validateStoreSnapshot(store) {
    const errors = [];
    const warnings = [];

    if (store == null) {
      errors.push('Store is null or undefined');
      return { ok: false, errors, warnings };
    }
    if (typeof store !== 'object' || Array.isArray(store)) {
      errors.push('Store must be a plain object');
      return { ok: false, errors, warnings };
    }
    if (store.__corrupt) {
      return { ok: false, errors: ['Store marked corrupt'], warnings };
    }

    if (store.version !== undefined) {
      if (typeof store.version !== 'number' || !Number.isInteger(store.version)) {
        errors.push('Export version must be an integer');
      } else if (store.version > MAX_EXPORT_VERSION) {
        warnings.push(`Export version ${store.version} is newer than supported ${MAX_EXPORT_VERSION}`);
      } else if (store.version < 1) {
        warnings.push(`Export version ${store.version} is unusually low`);
      }
    }

    if (store.settings !== undefined && !isPlainObject(store.settings)) {
      errors.push('settings must be a plain object');
    }

    for (const key of ARRAY_COLLECTIONS) {
      if (store[key] === undefined) continue;
      if (!Array.isArray(store[key])) {
        errors.push(`${key} must be an array`);
      }
    }

    return { ok: errors.length === 0, errors, warnings };
  }

  /**
   * Return a sanitized snapshot: invalid array elements dropped, settings stripped of prototype keys.
   * @param {unknown} store
   * @returns {{ normalized: object|null, warnings: string[], errors: string[] }}
   */
  function normalizeStoreSnapshot(store, opts) {
    // opts.safeIds (a restore): a record whose id is not isSafeRecordId is left out and counted. Never on
    // an ordinary load or save.
    const safeIds = !!(opts && opts.safeIds);
    if (store != null && typeof store === 'object' && store.__corrupt) {
      return { normalized: store, warnings: [], errors: [] };
    }

    const { errors, warnings: validateWarnings } = validateStoreSnapshot(store);
    const warnings = [...validateWarnings];

    // Only bail completely for fatal input (unparseable / not an object). For
    // recoverable issues (a collection isn't an array, settings isn't an object,
    // bad version) we SALVAGE: the loop below skips the bad parts and keeps every
    // valid collection, so one corrupt field can't discard the whole store on
    // load (which previously risked overwriting good data with empty state).
    if (store == null || typeof store !== 'object' || Array.isArray(store)) {
      return { normalized: null, warnings, errors };
    }

    /** @type {Record<string, unknown>} */
    const normalized = {};

    for (const key of ARRAY_COLLECTIONS.concat(Object.keys(store).filter((k) => isUnknownList(k) && Array.isArray(store[k])))) {
      const raw = store[key];
      if (raw === undefined) continue;
      if (!Array.isArray(raw)) continue;
      const filter = COLLECTION_FILTERS[key] || isPlainObject;
      const kept = [];
      let dropped = 0;
      let unsafe = 0;
      for (const item of raw) {
        if (!filter(item)) { dropped++; continue; }
        if (safeIds && item && item.id != null && !isSafeRecordId(item.id)) { unsafe++; continue; }
        if (safeIds) unsafe += dropUnsafeNestedIds(item, 1);
        kept.push(key === 'printLog' ? normalizeOrder(item) : item);
      }
      if (dropped > 0) {
        warnings.push(`Dropped ${dropped} invalid item(s) from ${key}`);
      }
      if (unsafe > 0) {
        warnings.push(`Left out ${unsafe} item(s) from ${key} whose id cannot be used safely`);
      }
      normalized[key] = kept;
    }

    if (isPlainObject(store.settings)) {
      normalized.settings = sanitisePlainObject(store.settings);
      if (safeIds) {
        const n = dropUnsafeNestedIds(normalized.settings, 1);
        if (n > 0) warnings.push(`Left out ${n} item(s) in the settings whose id cannot be used safely`);
      }
    }
    // Copies of a secret that must not exist (lib/store-secret-paths.js
    // DROP_PATHS): removed on load, so the next save writes the book without
    // them. Missing module, nothing dropped — this never refuses a load.
    const paths = global.KhaytStoreSecretPaths
      || (typeof require === 'function' ? (() => { try { return require('./store-secret-paths.js'); } catch (e) { return null; } })() : null);
    if (paths && typeof paths.dropStrays === 'function') {
      const n = paths.dropStrays(normalized);
      if (n > 0) warnings.push(`Removed ${n} stray secret cop${n === 1 ? 'y' : 'ies'}`);
    }

    if (typeof store.version === 'number') {
      normalized.version = store.version;
    }
    if (typeof store.exportedAt === 'string') {
      normalized.exportedAt = store.exportedAt;
    }

    // Surface any recoverable validation errors (e.g. a skipped non-array
    // collection) so callers can log them; the data itself was salvaged.
    return { normalized, warnings, errors };
  }

  /**
   * Does this object look like a Khayt store at all?
   *
   * `normalizeStoreSnapshot` SALVAGES — it keeps whatever it recognises and
   * skips the rest, which is right for a slightly damaged store on load and
   * catastrophic for a file that is not one. Handed `{"name":"foo"}` it returns
   * a TRUTHY EMPTY OBJECT, and `replaceStoreFromSnapshot` only refused a falsy
   * one. So picking the wrong .json in Settings → Import — a slicer profile, a
   * package.json, anything — zeroed all 31 collections, applied nothing, and
   * toasted "Imported successfully".
   *
   * A genuine export always carries the keys even when the shop is brand new:
   * buildExportPayload writes every collection (as empty arrays), `settings`,
   * `version` and `exportedAt`. So "recognises at least one" is safe for an
   * empty shop and refuses a file that was never ours.
   */
  function looksLikeStore(store) {
    if (!store || typeof store !== 'object' || Array.isArray(store)) return false;
    if (isPlainObject(store.settings)) return true;
    for (const key of ARRAY_COLLECTIONS) if (Array.isArray(store[key])) return true;
    return false;
  }

  const api = {
    looksLikeStore,
    STORE_VERSION,
    ARRAY_COLLECTIONS,
    isUnknownList,
    sanitisePlainObject,
    isValidOrder,
    normalizeOrder,
    isValidClient,
    isValidInventoryItem,
    isValidRecord,
    isSafeRecordId,
    SAFE_ID_MAX,
    validateStoreSnapshot,
    normalizeStoreSnapshot,
  };

  global.KhaytStoreValidate = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
