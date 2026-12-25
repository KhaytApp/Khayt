'use strict';

const path = require('path');
// The one list of which store fields hold credentials. See the module header
// for why it is not written out by hand here any more.
const { SECRET_PATHS, forEachSecret, keepMachineLocal } = require('./store-secret-paths.js');
const StoreValidate = require('./store-validate.js');
const ApiTokens = require('./api-tokens.js');
const SecretDestination = require('./secret-destination.js');
const SecretNames = require('./secret-names.js');
const JsonDepth = require('./json-depth.js');

// The largest store we will read or write, in bytes. Every safety net — the daily
// backup, the iCloud copy, a restore point, the pre-update snapshot — must accept a
// store at least this big, or it quietly stops covering the people with the most to
// lose. Shared so the two numbers cannot drift apart again.
const MAX_STORE_BYTES = 50_000_000;

/**
 * Top-level store keys the MAIN process owns.
 *
 * These are written by main (the printer poll timer) and are NEVER present in
 * a renderer snapshot — the renderer has never seen them, because
 * normalizeStoreSnapshot leaves them out (lib/store-validate.js NOT_LISTS)
 * on load. So `hub:save-store` normalised the renderer's snapshot, wrote it,
 * and DELETED the key from disk. Every renderer save — which is every edit —
 * destroyed the printer completion history the poll timer had just persisted,
 * so `rehydrateCompletions` found nothing at the next launch and a job's real
 * filament weight and duration were gone.
 *
 * The unit tests round-tripped completionsToPersist → restoreCompletions
 * perfectly the whole time. The module was right; nothing kept its output.
 *
 * Re-attached from disk on save, for the same reason and by the same route as
 * the masked secrets below: the renderer cannot send back what it never had.
 */
const MAIN_OWNED_KEYS = ['printerCompletions'];

const STORE_SECRET_MASK = '__KHAYT_MASKED__';

/**
 * Store encrypt/decrypt, disk read/write, secret merge/mask for hub + LAN.
 * @param {{ app: import('electron').App, fs: typeof import('fs'), safeStorage: import('electron').SafeStorage, safeJsonParse: Function, crypto: typeof import('crypto'), onStoreUpdated?: (data: object) => void }} deps
 */
function createStoreIo({ app, fs, safeStorage, safeJsonParse, crypto, onStoreUpdated, getStore, phoneFolded, platform = process.platform, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  function dataFilePath() {
    return path.join(app.getPath('userData'), 'khayt-store.json');
  }

  function encryptStoreField(val) {
    if (!val || typeof val !== 'string' || !safeStorage.isEncryptionAvailable()) return val;
    if (val.startsWith('__enc__') || val === STORE_SECRET_MASK) return val;
    return '__enc__' + safeStorage.encryptString(val).toString('base64');
  }

  function decryptStoreField(val) {
    if (!val || typeof val !== 'string' || !val.startsWith('__enc__')) return val;
    if (!safeStorage.isEncryptionAvailable()) return val;
    try { return safeStorage.decryptString(Buffer.from(val.slice(7), 'base64')); }
    catch { return val; }
  }

  function encryptForDisk(data) {
    const d = JSON.parse(JSON.stringify(data));
    forEachSecret(d, (value, set) => set(encryptStoreField(value)));
    return d;
  }
  /**
   * Would encryptForDisk actually reach the OS keychain for this store? True iff
   * some secret field holds a plaintext value it would encrypt — the same
   * condition encryptStoreField uses (truthy string, not already `__enc__`, not
   * the mask). Mirrors encryptForDisk's field list.
   *
   * Used to decide when to show the one-time keychain explanation: it must
   * precede the first REAL keychain touch, and the store LOAD never decrypts, so
   * the old "explain before load" gate blocked boot for an access that happens
   * on save/restore instead.
   *
   * Drift is bounded on purpose: if a secret field is added to encryptForDisk
   * but not here, the only effect is the explanation may not pre-empt that one
   * field's first encrypt — never a leak or a crash, since encryptForDisk is the
   * untouched source of truth for what actually gets encrypted. store-io.test.js
   * pins the two together.
   */
  function hasPlaintextSecrets(data) {
    if (!data || !safeStorage.isEncryptionAvailable()) return false;
    let found = false;
    forEachSecret(data, (value) => {
      if (found || typeof value !== 'string') return;
      if (!value.startsWith('__enc__') && value !== STORE_SECRET_MASK) found = true;
    });
    return found;
  }
  function isStoreSecretMasked(val) {
    return val === STORE_SECRET_MASK;
  }

  function decryptStoreSecrets(data) {
    if (!data) return data;
    // In place, unlike encryptForDisk: callers pass a copy they own and expect
    // the same object back.
    forEachSecret(data, (value, set) => set(decryptStoreField(value)));
    return data;
  }
  function maskStoreSecretsForRenderer(data) {
    if (!data) return data;
    // Same list as encryptForDisk, and that is the point: a secret the renderer
    // is handed in the clear is a secret in a devtools console, a screenshot and
    // a bug report. Being on one list and not the other was the bug.
    forEachSecret(data, (value, set) => set(STORE_SECRET_MASK));
    return data;
  }
  function readStoreRawFromDisk() {
    const fp = dataFilePath();
    if (!fs.existsSync(fp)) return null;
    try {
      const stat = fs.statSync(fp);
      if (stat.size > MAX_STORE_BYTES) return null;
      return safeJsonParse(fs.readFileSync(fp, 'utf8'));
    } catch { return null; }
  }

  /** The book's one-generation rollback copy (`.prev`), read as the book is; null when it will not read. */
  function readRollbackDecryptedFromDisk() {
    const fp = dataFilePath() + '.prev';
    try {
      if (!fs.existsSync(fp)) return null;
      if (fs.statSync(fp).size > MAX_STORE_BYTES) return null;
      const raw = safeJsonParse(fs.readFileSync(fp, 'utf8'));
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? decryptStoreSecrets(raw) : null;
    } catch { return null; }
  }

  function readStoreDecryptedFromDisk() {
    const raw = readStoreRawFromDisk();
    if (!raw) return null;
    // Freshly parsed and held by nothing else, so it is decrypted in place: the
    // deep copy this made first cost ~12 ms a read on a 16k-model book, twice
    // a save (desktop hang plan B, Nov 30).
    return decryptStoreSecrets(raw);
  }


  /**
   * `settings.connectorUpdates` (lib/plugin-update.js) is written by the MAIN
   * process only: an update check, and the shop's Agree / Revert / switch,
   * each of which goes through main (hub:connector-update). The window holds
   * a copy to draw the badge and the sheet, and that copy is always older
   * than the disk's — so a save never writes it. Whatever the window sends,
   * the disk's is kept; a window that sends none does not drop it; a window
   * cannot invent one. The one thing a save may do to it is follow a
   * connector the shop removed: its state goes with it, as its secrets do.
   */
  function keepConnectorUpdatesFromDisk(out, disk) {
    if (!out || !out.settings || typeof out.settings !== 'object') return;
    const kept = disk && disk.settings && disk.settings.connectorUpdates;
    if (!kept || typeof kept !== 'object' || Array.isArray(kept)) {
      delete out.settings.connectorUpdates;
      return;
    }
    const next = JSON.parse(JSON.stringify(kept));
    if (Array.isArray(out.settings.plugins) && next.connectors && typeof next.connectors === 'object') {
      const ids = new Set(out.settings.plugins.filter((p) => p && p.id).map((p) => p.id));
      for (const id of Object.keys(next.connectors)) if (!ids.has(id)) delete next.connectors[id];
    }
    out.settings.connectorUpdates = next;
  }

  const BOOK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function isBookId(v) { return typeof v === 'string' && BOOK_ID_RE.test(v); }
  function newBookId() { return require('crypto').randomUUID(); }

  /**
   * `settings.bookId`: this book's own id, the shop's identity for a computer's connector yes when
   * it is not signed in to Khayt Cloud (connectors v1.1). Written ONCE and never regenerated: main
   * writes it on the first confirm, so the window's copy may not have it yet, and a save from that
   * stale copy must not drop it. A window save NEVER changes a valid id on disk (as the Mac's
   * StoreWriter.keepBookId): not a stale copy, not a cloud merge applied in the window. When the
   * window really REPLACES the book (import, a restore it runs, a reset) it asks main to write the
   * new book's id (hub:replace-book-id), so one shop's id is never carried into another book.
   * So: the disk's id when it holds a valid one, else the window's when valid, else none.
   */
  function keepBookIdFromDisk(out, disk) {
    if (!out || !out.settings || typeof out.settings !== 'object') return;
    // An explicit null: the window replaced the book and main could not write the new id. The
    // id is CLEARED (the safe direction: the book's connectors ask again), never kept. A stale
    // window copy never holds null (it holds the id, or nothing), so this is never a stale copy.
    if (out.settings.bookId === null) { delete out.settings.bookId; return; }
    const kept = disk && disk.settings && disk.settings.bookId;
    if (isBookId(kept)) { out.settings.bookId = kept; return; }
    if (!isBookId(out.settings.bookId)) delete out.settings.bookId;
  }

  /**
   * `settings.lanOwed` (lib/lan-owed.js) is written by MAIN only: a LAN move
   * records what it owes in its own write, and done is marked through main
   * (hub:lan-owed-done). The window holds an older copy, so a save never
   * writes it: the disk's is kept, and a window cannot drop or invent one.
   */
  function keepLanOwedFromDisk(out, disk) {
    if (!out || !out.settings || typeof out.settings !== 'object') return;
    const kept = disk && disk.settings && disk.settings.lanOwed;
    if (Array.isArray(kept)) out.settings.lanOwed = kept;
    else delete out.settings.lanOwed;
  }

  /**
   * `settings.lanApi.pinPhonesUntil` (item 67, lib/pin-phone-grace.js) is stamped by MAIN only, into
   * the book, when the LAN server starts. The window's copy can predate it, so a save never writes it:
   * the disk's is kept, and a window can neither drop the date nor set one (the Mac's #3111 review
   * found its stamp dropped by a settings save; this is the desktop's same door).
   */
  function keepPinPhonesUntilFromDisk(out, disk) {
    if (!out || !out.settings || typeof out.settings !== 'object') return;
    const kept = disk && disk.settings && disk.settings.lanApi && disk.settings.lanApi.pinPhonesUntil;
    const lan = out.settings.lanApi;
    if (typeof kept === 'string') {
      out.settings.lanApi = { ...(lan && typeof lan === 'object' ? lan : {}), pinPhonesUntil: kept };
    } else if (lan && typeof lan === 'object' && 'pinPhonesUntil' in lan) {
      const { pinPhonesUntil: _dropped, ...rest } = lan;
      out.settings.lanApi = rest;
    }
  }

  /**
   * THE NUMBER COUNTERS ARE MAIN'S (#3166 review). Every invoice and quote number is allocated in
   * main, inside the write chain (lib/main/invoice-numbers.js): the counters on disk are always the
   * newest. A window save takes them from there, so the window's older copy can never move one back
   * and make the next number repeat one already given. A book that has never had one on disk keeps
   * the window's.
   */
  const NUMBER_COUNTERS = ['invNumNext', 'invNumYear', 'quoteNumNext', 'quoteNumYear', 'cnNumNext', 'cnNumYear'];
  function keepNumberCountersFromDisk(out, disk) {
    if (!out || !out.settings || typeof out.settings !== 'object') return;
    const s = disk && disk.settings && typeof disk.settings === 'object' ? disk.settings : null;
    if (!s) return;
    for (const k of NUMBER_COUNTERS) if (s[k] !== undefined) out.settings[k] = s[k];
  }

  /** Each counter pair (next, year) the later of `a` and `b`: a later year wins; in one year, the higher next. */
  const NUMBER_COUNTER_PAIRS = [['invNumNext', 'invNumYear'], ['quoteNumNext', 'quoteNumYear'], ['cnNumNext', 'cnNumYear']];
  function restoreNumberCounters(out, a, b) {
    for (const [nk, yk] of NUMBER_COUNTER_PAIRS) {
      // An invoice format with no {year} never resets: its numbers carry no year, so the higher `next`
      // wins whatever the years (a later year with a lower count would give an old number again).
      const fmt = String((out && out.invNumFormat) || (a && a.invNumFormat) || (b && b.invNumFormat) || '{prefix}-{year}-{seq4}');
      const yearless = nk === 'invNumNext' && fmt.indexOf('{year}') === -1;
      const pick = [a, b].filter((s) => s && Number.isFinite(Number(s[nk])))
        .sort((x, y) => (yearless ? 0 : (Number(y[yk]) || 0) - (Number(x[yk]) || 0)) || Number(y[nk]) - Number(x[nk]))[0];
      if (!pick) continue;
      out[nk] = Number(pick[nk]);
      if (pick[yk] !== undefined) out[yk] = pick[yk]; else delete out[yk];
    }
  }

  /**
   * NO NUMBER OF THE REPLACED BOOK IS GIVEN AGAIN (Dec 25). Its counters are not enough: a number another computer gave
   * is in its jobs, not in this computer's counter, and an older copy lacks those jobs. So the counters are moved past
   * each number in the replaced book, by the rule that empties a book (lib/main/invoice-numbers.js pastBook). ZATCA's own
   * count goes with its last hash, the higher count's pair: its chain never goes back.
   */
  function pastReplacedBook(out, replaced) {
    if (!replaced || typeof replaced !== 'object') return;
    if (Array.isArray(replaced.printLog) && replaced.printLog.length) {
      const past = require('./main/invoice-numbers.js').numbersOp({ settings: out, printLog: replaced.printLog }, { op: 'pastBook' }).book.settings;
      restoreNumberCounters(out, Object.assign({}, out), past);
    }
    const had = replaced.settings && replaced.settings.zatcaPhase2, now = out.zatcaPhase2;
    if (had && Number(had.invoiceCounter) > (Number(now && now.invoiceCounter) || 0)) {
      out.zatcaPhase2 = Object.assign({}, now, { invoiceCounter: had.invoiceCounter, lastInvoiceHash: had.lastInvoiceHash });
    }
  }

  /**
   * AN ISSUED NUMBER IS NEVER WRITTEN AWAY (#3166 review). Main numbers a job in its own write (an
   * approval by the customer's link or the API). A window that saves its older copy of that job, one
   * with no number yet, would erase it, and the job would be numbered a second time. The number and
   * its issued stamp are taken from the disk for a job whose copy has NONE; a copy with a number keeps
   * its own (the renumber tool changes one on purpose). The stamp comes WHOLE (#3255 review): a stamp
   * field the disk's job lacks goes too, since what the copy carried before its number is early
   * (lib/order-new.js takeIssueStamp), and filling only the gaps wrote that back over main's fresh one.
   */
  function keepIssuedNumbersFromDisk(out, disk) {
    const log = out && Array.isArray(out.printLog) ? out.printLog : null;
    const diskLog = disk && Array.isArray(disk.printLog) ? disk.printLog : null;
    if (!log || !diskLog) return;
    const NO = require('./order-new.js');
    const numbered = new Map();
    for (const j of diskLog) if (j && j.id != null && NO.hasInvoiceNumber(j)) numbered.set(String(j.id), j);
    // lib/order-new.js keepIssuedFromDisk: the number and the stamp, whole, onto a copy with no number.
    out.printLog = !numbered.size ? log : log.map((j) => {
      if (!j || j.id == null || NO.hasInvoiceNumber(j)) return j;
      const d = numbered.get(String(j.id));
      return d ? NO.keepIssuedFromDisk(j, d) : j;
    });
    // A FROZEN CREDIT NOTE likewise (#3197 re-check): a note the copy holds unfrozen takes back the
    // date, snapshot and VAT it was frozen with on disk, and its number (lib/sync.js keepFrozenCreditNotes).
    const Sync = require('./sync.js');
    const diskById = new Map();
    for (const j of diskLog) if (j && j.id != null && Array.isArray(j.creditNotes)) diskById.set(String(j.id), j);
    if (diskById.size) {
      out.printLog = out.printLog.map((j) => (j && j.id != null && diskById.has(String(j.id))
        ? Sync.keepFrozenCreditNotes(j, diskById.get(String(j.id))) : j));
    }
    // A CREDIT NOTE's number likewise (ZATCA's one sequence): a note the copy holds without the number
    // the book gave it takes that number back.
    const noteNumbers = new Map();
    for (const j of diskLog) {
      for (const n of (j && Array.isArray(j.creditNotes) ? j.creditNotes : [])) {
        if (n && n.id != null && typeof n.number === 'string' && n.number) noteNumbers.set(String(j.id) + '|' + String(n.id), n.number);
      }
    }
    if (!noteNumbers.size) return;
    out.printLog = out.printLog.map((j) => {
      if (!j || j.id == null || !Array.isArray(j.creditNotes)) return j;
      let changed = false;
      const notes = j.creditNotes.map((n) => {
        if (!n || n.id == null || (typeof n.number === 'string' && n.number)) return n;
        const num = noteNumbers.get(String(j.id) + '|' + String(n.id));
        if (!num) return n;
        changed = true;
        return { ...n, number: num };
      });
      return changed ? { ...j, creditNotes: notes } : j;
    });
  }

  /** JSON with every object's keys sorted: two copies compare equal whatever order they were built in. */
  function stableJSON(v) {
    if (Array.isArray(v)) return '[' + v.map(stableJSON).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stableJSON(v[k])).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  }

  /**
   * A connector main has updated since the window last took main's copy keeps
   * main's entry. Main writes an entry's version, manifest and grant (and the
   * config, switch and keys that go with them) when an update, an Agree or a
   * Revert applies; the window takes the result back at once, but a save the
   * window had already sent still carries the entry as it was, and would put
   * the old version and grant back under the new update state.
   *
   * Stale is told by the window's OWN copy of that connector's update state
   * (sent with every save, then discarded by keepConnectorUpdatesFromDisk):
   * when it is not the disk's, main has written since. Then, only if the
   * entry's version, manifest or grant also differ from the disk's — main
   * changed the entry, not only its state (a check that merely offers an
   * update leaves the entry alone, and a key typed meanwhile is kept) — the
   * disk's entry stands. A connector the window removed stays removed.
   * Run before keepConnectorUpdatesFromDisk, which replaces the window's copy.
   */
  function keepConnectorEntriesMainWrote(out, disk) {
    const plugins = out && out.settings && out.settings.plugins;
    const diskList = disk && disk.settings && Array.isArray(disk.settings.plugins) ? disk.settings.plugins : null;
    if (!Array.isArray(plugins) || !diskList) return;
    const stateIn = (cu, id) => (cu && typeof cu === 'object' && cu.connectors && typeof cu.connectors === 'object' ? cu.connectors[id] : undefined);
    const winCU = out.settings.connectorUpdates;
    const diskCU = disk.settings.connectorUpdates;
    const diskById = new Map(diskList.filter((p) => p && p.id).map((p) => [p.id, p]));
    const identity = (p) => stableJSON({ version: p.version, manifest: p.manifest, granted: p.granted });
    out.settings.plugins = plugins.map((p) => {
      const d = p && p.id ? diskById.get(p.id) : null;
      if (!d) return p;
      if (stableJSON(stateIn(winCU, p.id)) === stableJSON(stateIn(diskCU, p.id))) return p;
      if (identity(p) === identity(d)) return p;
      return JSON.parse(JSON.stringify(d));
    });
  }

  /**
   * A print's per-head figures (`actualHeads`, `actualHeadsJobId`,
   * `actualHeadsBasis`) are written by MAIN after the print ends
   * (lib/main/head-actuals.js) and pushed to the window. A window that missed
   * the push (it was still starting, or a save was already on its way) holds
   * the job without them, and its next save would erase them for good: the
   * one-record-per-print rule never writes them again. So a job the window
   * sends WITHOUT a split keeps the disk's. A job that has one keeps its own
   * (the window never makes one, it only copies main's), and a job the
   * window deleted stays deleted.
   *
   * A print's time-lapse link (`printerTimelapse`) is the same kind of field:
   * written by main once per print (lib/main/timelapse-keep.js write(), which
   * looks once and refuses only a job that already holds one) and pushed to
   * the window. A window reloading or starting when it was written would save
   * the job back without it, and nothing would look for that print again
   * (review of 4.12.0, M1). The window never clears it on an existing job; a
   * reprint's `printerTimelapse: null` is on a new job, which the disk does
   * not hold.
   *
   * Each group: `marker` says the job holds main's write, `keys` travel together.
   */
  const HEAD_ACTUAL_KEYS = ['actualHeads', 'actualHeadsJobId', 'actualHeadsBasis'];
  const MAIN_WRITTEN_JOB_FIELDS = [
    { marker: 'actualHeadsJobId', keys: HEAD_ACTUAL_KEYS },
    { marker: 'printerTimelapse', keys: ['printerTimelapse'] },
  ];
  function keepMainWrittenJobFieldsFromDisk(out, disk) {
    const log = out && Array.isArray(out.printLog) ? out.printLog : null;
    const diskLog = disk && Array.isArray(disk.printLog) ? disk.printLog : null;
    if (!log || !diskLog) return;
    for (const { marker, keys } of MAIN_WRITTEN_JOB_FIELDS) {
      const withIt = new Map();
      for (const j of diskLog) if (j && j.id != null && j[marker] != null) withIt.set(String(j.id), j);
      if (!withIt.size) continue;
      out.printLog = out.printLog.map((j) => {
        if (!j || j.id == null || j[marker] != null) return j;
        const d = withIt.get(String(j.id));
        if (!d) return j;
        const next = { ...j };
        for (const k of keys) if (d[k] !== undefined) next[k] = JSON.parse(JSON.stringify(d[k]));
        return next;
      });
    }
  }

  /** Whether any value in `book` is the window's mask for a secret. One pass, no recursion. */
  function holdsMaskedSecret(book) {
    const stack = [book];
    while (stack.length) {
      const v = stack.pop();
      if (typeof v === 'string') { if (isStoreSecretMasked(v)) return true; continue; }
      if (!v || typeof v !== 'object') continue;
      if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) stack.push(v[i]); continue; }
      for (const k of Object.keys(v)) stack.push(v[k]);
    }
    return false;
  }

  /**
   * FAIL CLOSED (security review of #2793). The book file is THERE, but it
   * read as nothing (corrupt, partial, unreadable, over 50 MB, or nested past
   * what safeJsonParse reads), and the window's save still holds masks that
   * only that file could put back. Written as it is, the save would put the
   * masks over the shop's real secrets. Such a save is refused; the file is
   * left as it is. `disk` is what readStoreDecryptedFromDisk gave.
   */
  function masksOverUnreadable(incoming, disk) {
    if (disk) return false;
    if (!fs.existsSync(dataFilePath())) return false;   // a new shop: nothing to put back
    return holdsMaskedSecret(incoming);
  }

  /**
   * `diskGiven` (optional): the book as readStoreDecryptedFromDisk would read
   * it now, for a caller that has just read it (hub:save-store reads it once
   * for this AND its guards). It must be this merge's OWN copy: what it puts
   * back is taken from it by reference.
   */
  function mergeStoreSecretsFromDisk(incoming, diskGiven) {
    const out = JSON.parse(JSON.stringify(incoming || {}));
    const disk = arguments.length > 1 ? diskGiven : readStoreDecryptedFromDisk();
    keepConnectorEntriesMainWrote(out, disk);
    keepConnectorUpdatesFromDisk(out, disk);
    keepLanOwedFromDisk(out, disk);
    keepPinPhonesUntilFromDisk(out, disk);
    keepNumberCountersFromDisk(out, disk);
    keepIssuedNumbersFromDisk(out, disk);
    keepBookIdFromDisk(out, disk);
    keepMainWrittenJobFieldsFromDisk(out, disk);
    if (!disk) return out;
    for (const key of MAIN_OWNED_KEYS) {
      if (out[key] === undefined && disk[key] !== undefined) out[key] = disk[key];
    }
    // A save that moves a secret's destination while the secret comes back
    // masked or empty must not carry the saved secret to the new place
    // (lib/secret-destination.js BOUND_SECRETS). Noted before the restores
    // below put it back, cleared after them.
    const moved = [];
    for (const b of SecretDestination.BOUND_SECRETS) {
      const inS = out.settings && out.settings[b.section];
      const diskS = disk.settings && disk.settings[b.section];
      if (!inS || !diskS || b.key(inS) === b.key(diskS)) continue;
      for (const f of b.secrets) {
        if (!inS[f] || isStoreSecretMasked(inS[f])) moved.push([b.section, f]);
      }
    }
    const pick = (getIn, setOut, getDisk) => {
      const inVal = getIn(out);
      if (!isStoreSecretMasked(inVal) && inVal) return;
      const diskVal = getDisk(disk);
      if (diskVal) setOut(out, diskVal);
    };
    pick(
      d => d?.settings?.printLibrary?.s3?.secretAccessKey,
      (d, v) => {
        if (!d.settings) d.settings = {};
        if (!d.settings.printLibrary) d.settings.printLibrary = {};
        if (!d.settings.printLibrary.s3) d.settings.printLibrary.s3 = {};
        d.settings.printLibrary.s3.secretAccessKey = v;
      },
      d => d?.settings?.printLibrary?.s3?.secretAccessKey,
    );
    // Same reason as the bucket secret above: the renderer only ever holds a
    // mask, so without this, saving any unrelated setting writes the mask over
    // the real token and silently disconnects the shop's Drive.
    for (const key of ['refreshToken', 'clientSecret']) {
      pick(
        d => d?.settings?.printLibrary?.gdrive?.[key],
        (d, v) => {
          if (!d.settings) d.settings = {};
          if (!d.settings.printLibrary) d.settings.printLibrary = {};
          if (!d.settings.printLibrary.gdrive) d.settings.printLibrary.gdrive = {};
          d.settings.printLibrary.gdrive[key] = v;
        },
        d => d?.settings?.printLibrary?.gdrive?.[key],
      );
    }
    pick(
      d => d?.settings?.emailConfig?.apiKey,
      (d, v) => { if (!d.settings) d.settings = {}; if (!d.settings.emailConfig) d.settings.emailConfig = {}; d.settings.emailConfig.apiKey = v; },
      d => d?.settings?.emailConfig?.apiKey
    );
    pick(
      d => d?.settings?.emailConfig?.smtpPassword,
      (d, v) => { if (!d.settings) d.settings = {}; if (!d.settings.emailConfig) d.settings.emailConfig = {}; d.settings.emailConfig.smtpPassword = v; },
      d => d?.settings?.emailConfig?.smtpPassword
    );
    if (Array.isArray(out.machines)) {
      const diskById = new Map(
        (disk.machines || []).filter((m) => m && m.id).map((m) => [m.id, m]),
      );
      // Every machine credential: the printer's key and access code, and the
      // smart plug's token and password. A masked value coming back from the
      // renderer is put back from disk; forgetting one here means saving ANY
      // setting writes the mask over it and destroys it.
      const MACHINE_SECRETS = [
        ['printerApi', 'apiKey'], ['printerApi', 'accessCode'],
        ['smartPlug', 'token'], ['smartPlug', 'password'],
      ];
      out.machines = out.machines.map((m) => {
        if (!MACHINE_SECRETS.some(([g, f]) => isStoreSecretMasked(m?.[g]?.[f]))) return m;
        const diskM = m?.id ? diskById.get(m.id) : null;
        let next = m;
        for (const [group, field] of MACHINE_SECRETS) {
          const stored = diskM?.[group]?.[field];
          if (isStoreSecretMasked(next?.[group]?.[field]) && stored) {
            next = { ...next, [group]: { ...(next[group] || {}), [field]: stored } };
          }
        }
        return next;
      });
    }
    // A plugin's secrets come back from the window as masks and are put back
    // from disk by plugin id — unless the domains the shop granted it moved
    // (SecretDestination.pluginKey): a secret goes only where it was entered
    // for, so a plugin that now reaches a new host needs them typed again.
    // A plugin removed from the list takes its secrets with it.
    if (Array.isArray(out.settings?.plugins)) {
      const diskPlugins = new Map((disk.settings?.plugins || []).filter((p) => p && p.id).map((p) => [p.id, p]));
      out.settings.plugins = out.settings.plugins.map((p) => {
        if (!p || !p.secrets || typeof p.secrets !== 'object') return p;
        const diskP = p.id ? diskPlugins.get(p.id) : null;
        const same = diskP && SecretDestination.pluginKey(diskP) === SecretDestination.pluginKey(p);
        const secrets = {};
        for (const [name, val] of Object.entries(p.secrets)) {
          if (!isStoreSecretMasked(val)) { if (val) secrets[name] = val; continue; }
          const stored = same ? diskP.secrets?.[name] : null;
          if (stored) secrets[name] = stored;
        }
        return { ...p, secrets };
      });
    }
    // When an API token was last used is stamped by the LAN server on disk
    // (lib/lan-server.js, at most hourly), never by the window — so the
    // window's copy is always older, and saving it would wind the stamp
    // back. The later of the two is kept, token by token.
    const inTokens = out.settings?.lanApi?.apiTokens;
    const diskTokens = disk.settings?.lanApi?.apiTokens;
    if (Array.isArray(inTokens) && Array.isArray(diskTokens)) {
      const usedAt = new Map(diskTokens.filter((t) => t && t.id && typeof t.lastUsedAt === 'string').map((t) => [t.id, t.lastUsedAt]));
      out.settings.lanApi.apiTokens = inTokens.map((t) => {
        const d = t && t.id ? usedAt.get(t.id) : null;
        if (!d) return t;
        const mine = typeof t.lastUsedAt === 'string' ? Date.parse(t.lastUsedAt) : NaN;
        return Number.isFinite(mine) && mine >= Date.parse(d) ? t : { ...t, lastUsedAt: d };
      });
    }
    pick(
      d => d?.settings?.zatcaPhase2?.csid,
      (d, v) => { if (!d.settings) d.settings = {}; if (!d.settings.zatcaPhase2) d.settings.zatcaPhase2 = {}; d.settings.zatcaPhase2.csid = v; },
      d => d?.settings?.zatcaPhase2?.csid
    );
    pick(
      d => d?.settings?.zatcaPhase2?.pcsid,
      (d, v) => { if (!d.settings) d.settings = {}; if (!d.settings.zatcaPhase2) d.settings.zatcaPhase2 = {}; d.settings.zatcaPhase2.pcsid = v; },
      d => d?.settings?.zatcaPhase2?.pcsid
    );
    const mergeBnpl = (provider, key) => pick(
      d => d?.settings?.bnpl?.[provider]?.[key],
      (d, v) => { if (!d.settings) d.settings = {}; if (!d.settings.bnpl) d.settings.bnpl = {}; if (!d.settings.bnpl[provider]) d.settings.bnpl[provider] = {}; d.settings.bnpl[provider][key] = v; },
      d => d?.settings?.bnpl?.[provider]?.[key]
    );
    mergeBnpl('tabby', 'apiKey');
    mergeBnpl('tamara', 'apiKey');
    mergeBnpl('tamara', 'notificationToken');
    mergeBnpl('stripe', 'apiKey');
    pick(
      d => d?.settings?.telegram?.botToken,
      (d, v) => { if (!d.settings) d.settings = {}; if (!d.settings.telegram) d.settings.telegram = {}; d.settings.telegram.botToken = v; },
      d => d?.settings?.telegram?.botToken
    );
    pick(
      d => d?.settings?.webhooks?.secret,
      (d, v) => { if (!d.settings) d.settings = {}; if (!d.settings.webhooks) d.settings.webhooks = {}; d.settings.webhooks.secret = v; },
      d => d?.settings?.webhooks?.secret
    );
    ['webhookToken', 'sallaWebhookSecret', 'zidWebhookSecret', 'pin', 'intakeToken', 'intakePin', 'calendarToken'].forEach(field => {
      pick(
        d => d?.settings?.lanApi?.[field],
        (d, v) => { if (!d.settings) d.settings = {}; if (!d.settings.lanApi) d.settings.lanApi = {}; d.settings.lanApi[field] = v; },
        d => d?.settings?.lanApi?.[field]
      );
    });

    // BACKSTOP — the list above is hand-maintained and had drifted out of sync with the
    // mask list, so smsConfig.{authToken,token,appSid,secret}, accountingSync.secret,
    // ai.apiKey and cloud.token were masked on load and never restored on save: one
    // load→save round-trip wrote the literal mask to disk and destroyed the credential
    // irrecoverably. That silently broke SMS, accounting sync, AI assist and — worst —
    // the Khayt Cloud token, i.e. the owner's off-site backup.
    //
    // Rather than adding four more entries that can drift again, walk the settings tree:
    // ANY value still equal to the mask is restored from its counterpart on disk. New
    // secret fields are covered automatically.
    restoreMaskedFromDisk(out.settings, disk && disk.settings);
    // The quote pay link's secret is set and removed by the main process only
    // (lib/main/quote-pay-link-sign.js), never by a save from the window: what
    // is on disk wins, whatever the window sent, so a window that never held
    // it cannot erase it and one that did cannot write it.
    keepMainOwnedPayLinkSecret(out, disk);
    keepMainOwnedLinkKey(out, disk);
    for (const [section, f] of moved) {
      if (out.settings && out.settings[section]) out.settings[section][f] = '';
    }
    return out;
  }

  /**
   * `settings.quoteLinkKey` (pay link v2: this computer's signing key and its
   * status) as the book on disk has it. Only main writes it; a save from the
   * window can neither replace nor erase it. Mutates `out`.
   */
  function keepMainOwnedLinkKey(out, disk) {
    const diskK = disk && disk.settings && disk.settings.quoteLinkKey;
    if (!out || (!out.settings && !diskK)) return;
    if (!out.settings) out.settings = {};
    if (diskK) out.settings.quoteLinkKey = diskK;
    else delete out.settings.quoteLinkKey;
  }

  /**
   * `settings.quotePayLink.secret` and when it was set, as the book on disk has
   * them. Mutates `out`. A book with no secret on disk leaves none in `out`.
   */
  function keepMainOwnedPayLinkSecret(out, disk) {
    const diskQ = disk && disk.settings && disk.settings.quotePayLink;
    const outQ = out && out.settings && out.settings.quotePayLink;
    if (!outQ && !(diskQ && diskQ.secret)) return;
    if (!out.settings) out.settings = {};
    const q = out.settings.quotePayLink = { ...(outQ || {}) };
    for (const key of ['secret', 'secretSetAt']) {
      if (diskQ && diskQ[key]) q[key] = diskQ[key];
      else delete q[key];
    }
  }

  /**
   * Recursively replace every masked value in `target` with the value at the same path in
   * `source`. Only ever copies over a mask, so real user edits are never clobbered.
   */
  function restoreMaskedFromDisk(target, source, depth) {
    const d = depth || 0;
    if (d > 8 || !target || !source || typeof target !== 'object' || typeof source !== 'object') return;
    for (const key of Object.keys(target)) {
      const tv = target[key];
      const sv = source[key];
      if (isStoreSecretMasked(tv)) {
        if (typeof sv === 'string' && sv && !isStoreSecretMasked(sv)) target[key] = sv;
      } else if (tv && typeof tv === 'object' && !Array.isArray(tv)) {
        restoreMaskedFromDisk(tv, sv, d + 1);
      }
    }
  }

  /**
   * Atomic, durable store write. Writes a temp file and fsyncs it before swapping, so a
   * crash/power-loss can't leave a half-written store, then rolls the current good file to
   * `.prev` (a cheap rename, not a copy) so there's always a one-generation rollback. The
   * `.prev` backup is best-effort; the write itself always completes.
   */
  // Serializes ALL store writes. The renderer had its own save chain, but nothing
  // serialized renderer-vs-LAN or LAN-vs-LAN, and the 15 LAN HTTP handlers write
  // unserialized. Two overlapping writes shared one hardcoded temp path, so writer B
  // opened the same file at position 0 while A was still streaming into it; B renamed it
  // into place, then A — still holding a live fd on the file now living at the primary
  // path — kept writing, and A's own rename moved that mixed garbage onto .prev. Result:
  // primary gone, .prev corrupt, and recoverStoreRaw reporting "no store" — which the app
  // reads as a FRESH INSTALL and greets the owner with the setup wizard.
  let _writeChain = Promise.resolve();
  let _tmpCounter = 0;

  async function atomicWriteStore(serialized) {
    // A book nested deeper than safeJsonParse will read back is never written:
    // one ~1,000-deep field (from the window or a LAN body) would otherwise make
    // the whole book unreadable at the next launch (security review of #2793).
    // Every write of the book comes through here.
    if (JsonDepth.deeperThan(serialized, JsonDepth.WRITE_MAX_DEPTH)) {
      throw new Error('Store too deep');
    }
    // Chain before awaiting so concurrent callers queue in arrival order rather than
    // racing. Errors are contained so one failed write can't poison the chain.
    const run = _writeChain.then(() => atomicWriteStoreUnsafe(serialized));
    _writeChain = run.catch(() => {});
    return run;
  }

  /**
   * A write whose book is BUILT INSIDE the chain (release review Dec 2, desktop MED-1).
   *
   * The window's save (hub:save-store) merged against a read of the book taken OUTSIDE the
   * chain, then queued its write. A phone's move written by main in between (restWrite with
   * its `settings.lanOwed` entry, or hub:lan-owed-done's marks) was then overwritten with the
   * older lanOwed: the owed message, webhooks and deduction were lost (the window had been
   * told they were owed, so it ran none), or done entries came back and were sent twice.
   *
   * `build()` runs inside the chain, after every earlier write has landed and published, and
   * returns what to write; `reconcileMainOwned` is what it calls to take the main-owned parts
   * from the newest book. `onWritten()` runs inside the chain after the write, so the next
   * writer in line reads this one's result, not a stale copy.
   */
  async function atomicWriteStoreWith(build, onWritten) {
    const run = _writeChain.then(async () => {
      const serialized = build();
      if (JsonDepth.deeperThan(serialized, JsonDepth.WRITE_MAX_DEPTH)) throw new Error('Store too deep');
      await atomicWriteStoreUnsafe(serialized);
      if (typeof onWritten === 'function') onWritten();
      return serialized;
    });
    _writeChain = run.catch(() => {});
    return run;
  }

  /**
   * The parts of a window's book that only MAIN writes, taken again from the newest book
   * (main's in-memory copy, which every chained writer publishes, else the disk). Call it
   * inside the chain (atomicWriteStoreWith's build). Today: the LAN outbox (lanOwed), the
   * job fields main writes, and what a phone's fold wrote that this save predates; the same rules as the save's first merge, on a fresher book.
   */
  function reconcileMainOwned(out) {
    const held = typeof getStore === 'function' ? getStore() : null;
    const newest = (held && held.settings ? held : null) || readStoreDecryptedFromDisk();
    if (!newest) return out;
    const copy = JSON.parse(JSON.stringify(newest));
    keepLanOwedFromDisk(out, copy);
    keepPinPhonesUntilFromDisk(out, copy);
    keepNumberCountersFromDisk(out, copy);
    keepIssuedNumbersFromDisk(out, copy);
    keepMainWrittenJobFieldsFromDisk(out, copy);
    // What a phone's fold wrote (POST /api/store/deltas), over a window save that still carries the copies
    // from before it (lib/main/phone-folded.js). Bounded, and a no-op when nothing is pending.
    if (phoneFolded && typeof phoneFolded.reconcile === 'function') phoneFolded.reconcile(out, copy);
    return out;
  }

  /**
   * Read-modify-write the whole store, atomically with respect to every other write.
   *
   * Every caller that changes one key of the store used to do this by hand:
   *
   *     const next = { ...STORE() };      // read the in-memory copy
   *     next.printLog = [order, ...];     // change one key
   *     await persistLanStoreUpdate(next);
   *
   * The read and the enqueue sit in one synchronous block, so no interleaving is
   * possible there — but `onStoreUpdated` only refreshes the in-memory copy AFTER
   * the awaited write lands. A second caller arriving while the first write is
   * still in flight reads the store as it was BEFORE the first change, and its
   * write — queued behind, so it lands last — puts that state back.
   *
   * Two tablets on the shop floor inside one write cycle: the order tablet A had
   * just logged was gone from disk, after the server had already answered 201.
   * Reproduced before this existed.
   *
   * Taking the read INSIDE the chain closes it. By the time the mutator runs,
   * every earlier write has completed and published its result, so it always sees
   * the newest store. `mutate` receives the current store and returns the next
   * one; it must not be async, so the read and the write cannot be pulled apart
   * again by a future edit.
   */
  // `network` is the outbound switch: owner-only like the lock (Turki, Nov 22
  // round 2), so main's own writers may not change it either (review).
  // `telemetry` (the crash and usage opt-ins) is owner-only too (Nov 22).
  const LOCK_SETTINGS = ['operatorLockEnabled', 'securityEnabled', 'activeOperatorId', 'roleLimits', 'recoveryCodeHash', 'adminPinHash', 'network', 'telemetry'];
  /** The first lock field (or 'operators') a write changed, or null. */
  function lockFieldsChanged(cur, next, allowed) {
    const ok = Array.isArray(allowed) ? allowed : [];
    const a = (cur && cur.settings) || {}, b = (next && next.settings) || {};
    const same = (x, y) => JSON.stringify(x === undefined ? null : x) === JSON.stringify(y === undefined ? null : y);
    for (const k of LOCK_SETTINGS) if (!ok.includes('settings.' + k) && !same(a[k], b[k])) return 'settings.' + k;
    if (!ok.includes('operators') && !same(cur && cur.operators, next && next.operators)) return 'operators';
    return null;
  }

  async function updateStoreOnDisk(mutate) {
    return chainedUpdate(mutate, []);
  }

  /**
   * Main's OWN one-time changes to lock fields as the book loads: signing
   * nobody in at start (#2608), the owner migration, hashing the first
   * releases' PINs (#2609). They used to read the disk OUTSIDE the write
   * chain and queue a whole-book write, so a write queued ahead of them (a
   * LAN tablet's order arriving as the window loads) was overwritten with the
   * stale copy (re-review of #2608). Read, change and write now all happen
   * inside the chain, like every other writer; `allowed` names the lock
   * fields this one caller may change, and nothing else may. A mutator that
   * returns the book it was given writes nothing.
   */
  async function updateStoreOnDiskAllowingLock(mutate, allowed) {
    if (!Array.isArray(allowed) || !allowed.length) throw new TypeError('updateStoreOnDiskAllowingLock needs the lock fields it may change');
    return chainedUpdate(mutate, allowed);
  }

  async function chainedUpdate(mutate, allowed) {
    if (typeof mutate !== 'function') throw new TypeError('updateStoreOnDisk needs a mutator');
    const run = _writeChain.then(async () => {
      // readStoreDecryptedFromDisk, never readStoreRawFromDisk: the raw form is
      // already encrypted, and re-encrypting it would double-wrap every secret.
      // Main's copy is `{}` until the book loads: that is "not read yet", not
      // a book, so the disk is read instead (#2592 data review, LOW1).
      const held = typeof getStore === 'function' ? getStore() : null;
      const current = (held && held.settings ? held : null) || readStoreDecryptedFromDisk() || {};
      // A book that could not be read is not a book to change: an empty one
      // in its place, written back, overwrote every job, client and setting
      // (#2592 re-check, the LAN server's start did exactly this).
      if (!current || typeof current !== 'object' || !current.settings || typeof current.settings !== 'object') {
        throw new Error('store_unreadable');
      }
      const next = mutate(current);
      if (!next || typeof next !== 'object') throw new Error('mutator returned no store');
      if (next === current) return current;   // nothing to change: no write
      // These writers are main's own (connector updates, an API token's
      // last-used date, quote/pay link keys, the LAN's REST rules): none may
      // change who is signed in, the lock or anyone's role. Only a save from
      // the window does that, through its guards (#2592).
      const changed = lockFieldsChanged(current, next, allowed);
      if (changed) throw new Error('mutator may not change ' + changed);
      const serialized = JSON.stringify(encryptForDisk(next));
      if (serialized.length > MAX_STORE_BYTES) throw new Error('Store too large');
      await atomicWriteStoreUnsafe(serialized);
      if (onStoreUpdated) onStoreUpdated(next);
      return next;
    });
    _writeChain = run.then(() => {}, () => {});
    return run;
  }

  /** Owner read/write only. A no-op on Windows, where ACLs decide instead. */
  const STORE_FILE_MODE = 0o600;
  async function ownerOnly(file) {
    try { await fs.promises.chmod(file, STORE_FILE_MODE); } catch (_) { /* absent, or a filesystem without modes */ }
  }

  /**
   * The one rename that replaces the book. On Windows it is MoveFileEx with
   * REPLACE_EXISTING, which fails with EPERM, EACCES or EBUSY while another
   * process holds the book open without delete sharing: an antivirus scan, the
   * search indexer, a sync client. Those hold it for milliseconds, so the swap
   * is tried again a few times (about 1.5 s in all) before the save is reported
   * failed. The book is untouched until a rename succeeds. POSIX has no such
   * lock, and an error there is not transient, so it is thrown at once.
   */
  async function swapIntoPlace(tmp, fp) {
    const waits = platform === 'win32' ? [50, 100, 200, 400, 800] : [];
    for (let i = 0; ; i++) {
      try { return await fs.promises.rename(tmp, fp); }
      catch (e) {
        if (i >= waits.length || !['EPERM', 'EACCES', 'EBUSY'].includes(e && e.code)) throw e;
        await sleep(waits[i]);
      }
    }
  }

  /**
   * OLDER ROLLBACKS (Dec 3 review, item 16: "two bad saves in a row lose the good copy").
   * `.prev` is the book one save ago. Behind it:
   *  - `.prev.1` is ALWAYS the save before that (#2956 read: with spacing on `.prev.1` too, a burst
   *    of good saves followed by two bad ones dropped the last good copy);
   *  - `.prev.2` … `.prev.<GENERATIONS>` are older still, each at least GENERATION_SPACING_MS older
   *    than the one before it, so a burst of saves (the window debounces at 300 ms) cannot push
   *    every older copy out in seconds: the old `.prev.1` moves down only when it is that much
   *    newer than `.prev.2`, and is otherwise replaced.
   * Everything moves by RENAME (no extra disk; bytes and mtime kept), the oldest pruned by count.
   * ORDER (#2956 read, Windows): `.prev` is moved aside FIRST, with swapIntoPlace's retries, and
   * only then do the older copies shift, each by a replacing rename, never a delete first. A
   * rename refused part-way (an antivirus holding the file) leaves every copy on disk; one left
   * aside as `.prev.rot` is read by recovery like the rest. Recovery reads them after `.prev`,
   * newest first.
   */
  const GENERATIONS = 3;
  const GENERATION_SPACING_MS = 10 * 60 * 1000;
  function generationPaths(fp) {
    const out = [];
    for (let i = 1; i <= GENERATIONS; i++) out.push(`${fp}.prev.${i}`);
    return out;
  }
  /** The copy moved aside mid-rotation (recovery reads it if a rotation stopped part-way). */
  const holdPath = (fp) => fp + '.prev.rot';

  const mtimeAsync = async (p) => { try { return (await fs.promises.stat(p)).mtimeMs; } catch (_) { return null; } };

  /**
   * A shift interrupted earlier (#2956 second read): each `.prev.N.next` staged under a free
   * name is moved into its place before anything else is touched.
   */
  async function settleStaged(gens) {
    for (let i = gens.length - 1; i >= 1; i--) {
      const staged = gens[i] + '.next';
      if (await mtimeAsync(staged) != null) await swapIntoPlace(staged, gens[i]);
    }
  }

  /**
   * Put `src` (the copy one save older than `.prev`) in as `.prev.1`, moving the old `.prev.1`
   * down when it is GENERATION_SPACING_MS newer than `.prev.2`. NOTHING IS DESTROYED BEFORE
   * EVERYTHING IS STAGED (#2956 second read): the older copies are first renamed to free names
   * (`.prev.3.next`, `.prev.2.next`); a refusal there puts back what was staged and leaves `src`
   * where it is (next save tries again). Only then are they committed — the old `.prev.3`
   * replaced, which is the prune by count — and `src` takes `.prev.1`.
   * Returns true when `src` became `.prev.1`.
   */
  async function rotateInto(src, gens) {
    const at = [];
    for (const g of gens) at.push(await mtimeAsync(g));
    const shift = at[0] != null && (at[1] == null || at[0] - at[1] >= GENERATION_SPACING_MS);
    if (shift) {
      const staged = [];   // [from, to.next] in the order done
      try {
        for (let i = gens.length - 2; i >= 0; i--) {
          if (at[i] == null) continue;
          await swapIntoPlace(gens[i], gens[i + 1] + '.next');
          staged.push([gens[i], gens[i + 1] + '.next']);
        }
      } catch (e) {
        for (const [from, to] of staged.reverse()) { try { await swapIntoPlace(to, from); } catch (_) { /* recovery reads .next too */ } }
        return false;
      }
      await settleStaged(gens);
    }
    // The newest older copy is ALWAYS .prev.1 (replacing an unspaced one when nothing shifted).
    await swapIntoPlace(src, gens[0]);
    return true;
  }

  /** Before `.prev` is replaced: it becomes `.prev.1`; the old `.prev.1` moves down when spaced. */
  async function rotateGenerations(fp) {
    const prev = fp + '.prev';
    const gens = generationPaths(fp);
    const hold = holdPath(fp);
    await settleStaged(gens);
    // A copy left aside by a stopped rotation goes into the line FIRST (#2956 second read), so
    // moving .prev aside below never renames over it. Still held (a lock): this rotation waits.
    if (await mtimeAsync(hold) != null && !(await rotateInto(hold, gens))) return false;
    if (await mtimeAsync(prev) == null) return false;
    // .prev aside first. If this is refused, nothing older has been touched.
    await swapIntoPlace(prev, hold);
    return rotateInto(hold, gens);
  }

  /**
   * Free space on the disk that holds the book, and whether it is LOW (Dec 3 review, item 16):
   * under three times the book's size, and never under 100 MB. → `{ free, low }`; `free` null
   * when the system will not say (then never low: an unknown is not a warning).
   */
  const DISK_LOW_FLOOR = 100 * 1024 * 1024;
  /**
   * Is the file at `fp` a GOOD copy of a book, one worth keeping over a new backup? It must read,
   * parse, decrypt and BE a book (a `settings` object, as every saved book has). A 0-byte file, a
   * truncated one (it will not parse), a file over the size limit or JSON that is not a book is
   * not; nor is one that cannot be decrypted on this computer. (#2956 read, Dec 3.)
   */
  function isGoodBackupCopy(fp) {
    try {
      const st = fs.statSync(fp);
      if (!st.isFile() || st.size < 16 || st.size > MAX_STORE_BYTES) return false;
      const raw = safeJsonParse(fs.readFileSync(fp, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
      const book = decryptStoreSecrets(raw);
      return !!(book && typeof book === 'object' && book.settings && typeof book.settings === 'object' && !Array.isArray(book.settings));
    } catch (_) { return false; }
  }

  /** How many jobs a backup holds, read from the disk as a restore would; -1 when it isn't a good copy. */
  function backupJobCount(fp) {
    if (!isGoodBackupCopy(fp)) return -1;
    try { const log = decryptStoreSecrets(safeJsonParse(fs.readFileSync(fp, 'utf8'))).printLog; return Array.isArray(log) ? log.length : -1; } catch (_) { return -1; }
  }

  /**
   * Write `text` to `fp` atomically: a unique temp file, written and fsync'd, then renamed over.
   * A crash or a full disk leaves the old file whole, never a short one. `{ ok, bytes }` or
   * `{ ok: false, error }` ('disk_low' on ENOSPC); the temp is removed on failure.
   */
  async function writeFileAtomic(fp, text) {
    const tmp = `${fp}.tmp.${process.pid}.${++_tmpCounter}`;
    try {
      const fh = await fs.promises.open(tmp, 'w', 0o600);
      try { await fh.writeFile(text, 'utf8'); await fh.sync(); } finally { await fh.close(); }
      await fs.promises.rename(tmp, fp);
      return { ok: true, bytes: Buffer.byteLength(text, 'utf8') };
    } catch (e) {
      try { await fs.promises.unlink(tmp); } catch (_) { /* never made */ }
      return { ok: false, error: e && e.code === 'ENOSPC' ? 'disk_low' : String((e && e.message) || e) };
    }
  }

  function diskRoom(sizeHint) {
    let free = null;
    try {
      if (typeof fs.statfsSync === 'function') {
        const st = fs.statfsSync(path.dirname(dataFilePath()));
        free = Number(st.bavail) * Number(st.bsize);
        if (!Number.isFinite(free)) free = null;
      }
    } catch (_) { free = null; }
    const need = Math.max(DISK_LOW_FLOOR, 3 * Math.max(0, Number(sizeHint) || 0));
    return { free, low: free != null && free < need };
  }

  async function atomicWriteStoreUnsafe(serialized) {
    const fp = dataFilePath();
    // Unique per write: even if a temp file is orphaned by a crash, no other writer can
    // ever be handed the same path to cross-write.
    const tmp = `${fp}.tmp.${process.pid}.${++_tmpCounter}`;
    // OWNER-ONLY (0600). The book holds every customer, every price and the
    // sealed credentials; created 0644 it was readable by any other account on
    // the computer, and every desktop save put it back that way after the Mac
    // had tightened it (#1710). The mode only applies on creation, which is
    // why the temp is created with it rather than chmodded afterwards.
    const fh = await fs.promises.open(tmp, 'w', STORE_FILE_MODE);
    try { await fh.writeFile(serialized, 'utf8'); await fh.sync(); }
    catch (e) {
      // A write refused part-way (ENOSPC) left its temp behind on every failed save (#2956 read).
      try { await fh.close(); } catch (_) { /* closed below */ }
      try { await fs.promises.unlink(tmp); } catch (_) { /* never made */ }
      throw e;
    }
    finally { try { await fh.close(); } catch (_) { /* already closed */ } }
    // The rollback copy is made BESIDE the book, never by moving it away. Moving
    // the primary to .prev and then the temp into place left a moment with no
    // khayt-store.json at all: a load in that gap (a LAN merge, a sync client
    // watching the folder, the smoke test) found the book missing, and a load
    // went down the crash-recovery path. A hard link is instant and keeps the
    // old bytes and their mtime (recovery ranks by mtime); where the disk has no
    // links (FAT, some network shares) a copy is stamped with the old mtime. The
    // rename below then replaces the book in one step, on POSIX and on Windows.
    try {
      if (fs.existsSync(fp)) {
        const prev = fp + '.prev';
        try { await rotateGenerations(fp); } catch (_) { /* an older rollback is best-effort too */ }
        await fs.promises.rm(prev, { force: true });
        try { await fs.promises.link(fp, prev); }
        catch (_) {
          await fs.promises.copyFile(fp, prev);
          try { const st = await fs.promises.stat(fp); await fs.promises.utimes(prev, st.atime, st.mtime); } catch (_) { /* best effort */ }
        }
      }
    } catch (_) { /* rollback copy is best-effort */ }
    // The first save after updating keeps an older, world-readable book as
    // .prev; it is the same book one save ago, so it gets the same mode.
    await ownerOnly(fp + '.prev');
    try {
      await swapIntoPlace(tmp, fp);
    } catch (e) {
      // Never leave a stray temp behind if the swap fails.
      try { await fs.promises.unlink(tmp); } catch (_) { /* already gone */ }
      throw e;
    }
  }

  /**
   * Read the best available on-disk store, recovering transparently from a crash:
   *  - primary `khayt-store.json` if it parses;
   *  - else quarantine an unreadable primary (renamed to `.corrupt-<ts>.json`, never
   *    overwritten, so it can be recovered by hand) and fall back to the NEWEST of a
   *    completed-but-unswapped `.tmp` (crash between the two renames) and the previous
   *    generation `.prev`.
   *
   * Ranking by mtime is the whole point. A write killed between `writeFile` and the
   * swap orphans its temp file permanently — nothing has ever cleaned one up — and
   * every later save renames a DIFFERENT temp into place, so the orphan just sits
   * there. Preferring any `.tmp` over `.prev` meant one interrupted write in July
   * outranked yesterday's good save in September, and the shop was handed back a
   * two-month-old store under the words "Recovered your data".
   *
   * Both real cases fall out of the ordering. In a genuine crash the temp holds the
   * newest bytes and `.prev` inherits the mtime of the save before it, so the temp
   * wins. Against a stale orphan `.prev` is newer, so it wins.
   *
   * Restores the chosen fallback to the primary path so the app continues normally.
   * @returns {{ data, source: 'primary'|'tmp'|'prev'|null, existed, quarantined, writtenAt: number|null }}
   *   `writtenAt` is the mtime of the copy that was used, so the app can tell the shop
   *   how old the thing it just handed back actually is.
   */
  function recoverStoreRaw(maxBytes = MAX_STORE_BYTES) {
    const fp = dataFilePath();
    const prev = fp + '.prev';
    /** 0 for anything unreadable, so it sorts last rather than throwing. */
    const mtimeOf = (p) => { try { return fs.statSync(p).mtimeMs; } catch (_) { return 0; } };
    // Temp files are now uniquely named (fp.tmp.<pid>.<n>); the bare fp.tmp is still
    // checked so a store left behind by an older build is still recoverable. Newest
    // first — the most recent interrupted write is the closest to the owner's work.
    const tmpCandidates = (() => {
      const out = [];
      try {
        const dir = path.dirname(fp);
        const base = path.basename(fp);
        for (const name of fs.readdirSync(dir)) {
          if (name === base + '.tmp' || name.startsWith(base + '.tmp.')) {
            const full = path.join(dir, name);
            out.push({ full, mtime: mtimeOf(full) });
          }
        }
      } catch (_) { /* unreadable dir → no candidates */ }
      return out.sort((a, b) => b.mtime - a.mtime).map(x => x.full);
    })();
    const tryRead = (p) => {
      try {
        if (!fs.existsSync(p)) return null;
        const st = fs.statSync(p);
        if (st.size < 2 || st.size > maxBytes) return null;
        const parsed = safeJsonParse(fs.readFileSync(p, 'utf8'));
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : null;
      } catch (_) { return null; }
    };
    // A store "existed" if ANY generation is on disk — not just the primary. If an
    // interrupted write left the primary missing while .prev/.tmp survive, reporting
    // existed:false makes the app treat a working shop as a fresh install: setup wizard,
    // empty store, and the next save overwrites the very backup that still held the data.
    const primaryExists = fs.existsSync(fp);
    // Every older copy, wherever a rotation left it: .prev.N, .prev.rot, .prev.N.next.
    const gens = (() => {
      try {
        const dir = path.dirname(fp), base = path.basename(fp) + '.prev.';
        return fs.readdirSync(dir).filter((n) => n.startsWith(base)).map((n) => path.join(dir, n));
      } catch (_) { return []; }
    })();
    const existed = primaryExists || fs.existsSync(prev) || tmpCandidates.length > 0 || gens.length > 0;
    const primary = tryRead(fp);
    if (primary) return { data: primary, source: 'primary', existed: true, quarantined: null, writtenAt: mtimeOf(fp) };
    let quarantined = null;
    if (primaryExists) {
      try { quarantined = fp.replace(/\.json$/i, '') + '.corrupt-' + Date.now() + '.json'; fs.renameSync(fp, quarantined); }
      catch (_) { quarantined = null; }
    }
    // Newest first across BOTH kinds. Ties go to the temp: it is the write that was
    // trying to land, so it is at least as new as the generation it was replacing.
    const fallbacks = tmpCandidates.map((full) => ({ full, source: 'tmp', mtime: mtimeOf(full) }));
    if (fs.existsSync(prev)) fallbacks.push({ full: prev, source: 'prev', mtime: mtimeOf(prev) });
    // The older rollbacks are older than .prev by construction; they come after it, newest first.
    // A copy set aside mid-rotation (.prev.rot) is the save before .prev: told as one save lost.
    for (const g of gens) fallbacks.push({ full: g, source: g === holdPath(fp) ? 'prev' : 'older', mtime: mtimeOf(g) });
    fallbacks.sort((a, b) => (b.mtime - a.mtime) || (a.source === 'tmp' ? -1 : 1));

    for (const cand of fallbacks) {
      const data = tryRead(cand.full);
      if (!data) continue;
      try { fs.copyFileSync(cand.full, fp); fs.chmodSync(fp, STORE_FILE_MODE); } catch (_) { /* best effort */ }
      return { data, source: cand.source, existed, quarantined, writtenAt: cand.mtime || null };
    }
    return { data: null, source: null, existed, quarantined, writtenAt: null };
  }

  async function writeStoreToDisk(data) {
    const serialized = JSON.stringify(encryptForDisk(data));
    if (serialized.length > MAX_STORE_BYTES) throw new Error('Store too large');
    // Published INSIDE its chain slot (#2893 follow-up): published after the await, the next
    // writer in line (a window save's reconcileMainOwned, a phone's move) could read the book
    // as it was BEFORE this write and write that back over it. restoreSnapshotToDisk writes
    // through here, so a restore is covered too.
    await atomicWriteStoreWith(() => serialized, () => { if (onStoreUpdated) onStoreUpdated(data); });
  }

  /**
   * Restore a backup, restore point or off-site copy: write it to disk AS the
   * store, with ITS secrets, and return the masked copy the window may hold.
   *
   * The restore used to hand the window the backup fully decrypted, and the
   * window saved it. Two things wrong with that. Every credential in the book
   * reached the renderer in the clear — the one place hub:load-store goes out
   * of its way never to put them. And masking it is not enough on its own: a
   * renderer save keeps the ON-DISK secret wherever it sends the mask
   * (mergeStoreSecretsFromDisk), so a masked restore would quietly keep
   * TODAY's credentials under the backup's data. So the main process writes
   * the restored book first; the window's follow-up save then merges its masks
   * against the backup's own secrets and changes nothing.
   *
   * The same rules a renderer restore + save applies, in the same order:
   * refuse what is not a Khayt store, normalise, keep this computer's slicer
   * settings (keepMachineLocal), put today's secret back only where the backup
   * itself holds the mask (a restore point is taken from the window's masked
   * copy), and refuse an API-token change the role may not make.
   *
   * Returns { ok: true, masked } or { ok: false, error }. Nothing is written on
   * a refusal.
   */
  async function restoreSnapshotToDisk(snapshot, opts) {
    // `opts.beforeReplace(book)`: called with the book being replaced, INSIDE the write chain and
    // before anything is written (main keeps a pre-restore copy with it). If it throws, nothing is
    // restored (desktop audit item 4: a restore never replaces a book it could not first keep).
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || snapshot.__corrupt) {
      return { ok: false, error: 'Invalid backup' };
    }
    const decrypted = decryptStoreSecrets(JSON.parse(JSON.stringify(snapshot)));
    if (!StoreValidate.looksLikeStore(decrypted)) return { ok: false, error: 'Not a Khayt backup' };
    // A backup is a file from outside: a record whose id cannot be used safely is left out (safeIds).
    const { normalized, errors } = StoreValidate.normalizeStoreSnapshot(decrypted, { safeIds: true });
    if (!normalized) return { ok: false, error: (errors && errors[0]) || 'Invalid backup' };
    // EVERYTHING from the read of the book to the write runs INSIDE the write chain (desktop audit
    // item 6): read outside it, a phone's move or a LAN write landing in between was overwritten
    // by a book built from the older read.
    let refusal = null;
    let next;
    let reenter = [];
    const built = await atomicWriteStoreWith(() => {
    const book = readStoreDecryptedFromDisk();
    if (opts && typeof opts.beforeReplace === 'function') opts.beforeReplace(book);
    const current = book || {};
    next = keepMachineLocal(
      { settings: JSON.parse(JSON.stringify(current.settings || {})) },
      normalized,
      STORE_SECRET_MASK,
    );
    /* A backup can hold MASKS where its secrets were (a cloud or offsite copy,
     * a restore point made from the window's copy). They are carried forward
     * from the book being replaced; if that cannot be read, from its rollback
     * copy (.prev). Whatever is still a mask after that is NOT written: it
     * was written as the secret itself, so the shop's printer key became the
     * word __KHAYT_MASKED__. It is left empty instead, and the shop is told
     * which to set again, by the name Settings gives them (lib/secret-names.js;
     * the Mac's restore follows the same rule). */
    const carry = book || readRollbackDecryptedFromDisk();
    next = mergeStoreSecretsFromDisk(next, carry ? JSON.parse(JSON.stringify(carry)) : null);
    // THE NUMBER COUNTERS OF A RESTORE (#3178 review 2): the merge above keeps the REPLACED book's
    // counters (a window save must never move them back), which would put a backup restored onto a
    // fresh install back at 1. Each sequence is the later of the backup's and the replaced book's:
    // the backup's numbers are not given again, and nor are any the replaced book had already given.
    if (next.settings) restoreNumberCounters(next.settings, normalized.settings || {}, (carry && carry.settings) || {});
    if (next.settings) pastReplacedBook(next.settings, carry);
    // A RESTORED JOB TAKES NO NUMBER IT DID NOT HAVE (#3178 re-check, low): the merge keeps a number from
    // the replaced book for a job whose copy has none, which on a restore gave a backup's quote the
    // replaced book's invoice number. Kept only where the restored job is owed one (it became an order).
    try {
      const NO = require('./order-new.js');
      const had = new Map(((normalized && normalized.printLog) || []).filter((j) => j && j.id != null).map((j) => [String(j.id), j]));
      if (Array.isArray(next.printLog)) {
        next.printLog = next.printLog.map((j) => {
          const b = j && j.id != null ? had.get(String(j.id)) : null;
          if (!b || b.invoiceNumber || b.invoiceNum || !(j.invoiceNumber || j.invoiceNum)) return j;
          if (NO.invoiceNumberOwed(b, next.settings || {})) return j;
          const out = { ...j };
          for (const k of ['invoiceNumber', 'invoiceNum', 'invoiceTax', 'invoiceTaxHeld', 'invoiceBuyer', 'invoiceType', 'invoiceQr']) if (b[k] === undefined) delete out[k];
          return out;
        });
      }
    } catch (_) { /* the rule unavailable: as merged */ }
    const leftMasked = [];
    forEachSecret(next, (value, set, where) => {
      if (isStoreSecretMasked(value)) { set(''); leftMasked.push(where || {}); }
    });
    reenter = SecretNames.listToReenter(next, leftMasked);
    // A restore is the one write that is not the window's: the connectors come
    // back as the backup has them, so their update state does too (a save
    // keeps today's — keepConnectorUpdatesFromDisk).
    const backupUpdates = normalized.settings && normalized.settings.connectorUpdates;
    if (next.settings) {
      if (backupUpdates && typeof backupUpdates === 'object') next.settings.connectorUpdates = JSON.parse(JSON.stringify(backupUpdates));
      else delete next.settings.connectorUpdates;
      // And the book's id is the backup's (the same shop's backup keeps this computer's connector
      // yes); a backup made before ids gets a new one, so no other book's yes carries into it.
      const backupId = normalized.settings && normalized.settings.bookId;
      next.settings.bookId = isBookId(backupId) ? backupId : newBookId();
    }
    next = ApiTokens.guardTokenSave(next, current);
    if (!next) { refusal = 'settings_missing'; throw new Error(refusal); }
    const serialized = JSON.stringify(encryptForDisk(next));
    if (serialized.length > MAX_STORE_BYTES) { refusal = 'Store too large'; throw new Error(refusal); }
    return serialized;
    }, () => { if (onStoreUpdated) onStoreUpdated(next); }).then(() => true, (e) => {
      if (refusal) return false;
      throw e;
    });
    if (!built) return { ok: false, error: refusal };
    return { ok: true, masked: maskStoreSecretsForRenderer(JSON.parse(JSON.stringify(next))), reenter };
  }

  /**
   * Main's copy of the book, from the disk. `raw`: the book as just read off the disk (still
   * encrypted, as `recoverStoreRaw` returns it), so the book's load does not read and parse the
   * whole file a SECOND time (board speed, Dec 3 review). It is decrypted in a copy: the caller
   * goes on to back up and mask the object it read.
   */
  function syncLanServerStoreFromDisk(raw) {
    const disk = (raw && typeof raw === 'object' && !Array.isArray(raw))
      ? decryptStoreSecrets(structuredClone(raw))
      : readStoreDecryptedFromDisk();
    if (disk && onStoreUpdated) onStoreUpdated(disk);
  }

  function migrateLanApiSecrets(store) {
    if (!store?.settings) return;
    if (!store.settings.lanApi) store.settings.lanApi = {};
    const la = store.settings.lanApi;
    if (store.settings.sallaWebhookSecret && !la.sallaWebhookSecret) {
      la.sallaWebhookSecret = store.settings.sallaWebhookSecret;
    }
    if (store.settings.zidWebhookSecret && !la.zidWebhookSecret) {
      la.zidWebhookSecret = store.settings.zidWebhookSecret;
    }
    // Once lanApi holds it, the old top-level copy goes. It is not on the
    // secret list, so it sat in the book IN THE CLEAR — on disk, in every
    // backup and in every sync — long after nothing read it.
    if (la.sallaWebhookSecret) delete store.settings.sallaWebhookSecret;
    if (la.zidWebhookSecret) delete store.settings.zidWebhookSecret;
  }

  function ensureLanIntakeToken(store) {
    if (!store.settings) store.settings = {};
    if (!store.settings.lanApi) store.settings.lanApi = {};
    const existing = store.settings.lanApi.intakeToken;
    if (existing && !isStoreSecretMasked(existing)) return { token: existing, generated: false };
    const token = crypto.randomBytes(16).toString('hex');
    store.settings.lanApi.intakeToken = token;
    return { token, generated: true };
  }

  function ensureLanIntakePin(store) {
    if (!store.settings) store.settings = {};
    if (!store.settings.lanApi) store.settings.lanApi = {};
    const existing = store.settings.lanApi.intakePin;
    if (existing && !isStoreSecretMasked(existing)) return { pin: existing, generated: false };
    const pin = String(crypto.randomInt(100000, 1000000));
    store.settings.lanApi.intakePin = pin;
    return { pin, generated: true };
  }

  function ensureLanCalendarToken(store) {
    if (!store.settings) store.settings = {};
    if (!store.settings.lanApi) store.settings.lanApi = {};
    const existing = store.settings.lanApi.calendarToken;
    if (existing && !isStoreSecretMasked(existing)) return { token: existing, generated: false };
    const token = crypto.randomBytes(16).toString('hex');
    store.settings.lanApi.calendarToken = token;
    return { token, generated: true };
  }

  function isEncryptionAvailable() {
    return !!safeStorage.isEncryptionAvailable();
  }

  async function persistLanStoreUpdate(storeData) {
    const serialized = JSON.stringify(encryptForDisk(storeData));
    if (serialized.length > MAX_STORE_BYTES) throw new Error('Store too large');
    await atomicWriteStore(serialized);
    if (onStoreUpdated) onStoreUpdated(storeData);
  }

  function resolveStoreSecret(incoming, getter) {
    if (incoming && !isStoreSecretMasked(incoming)) return incoming;
    const disk = readStoreDecryptedFromDisk();
    return disk ? getter(disk) || '' : '';
  }

  /**
   * resolveStoreSecret, bound to a destination (lib/secret-destination.js).
   * A secret the caller sent in plaintext passes through. One filled in from
   * the store is returned only when `to` names the same place as the key
   * `savedTo` reads from that same store; otherwise this throws, so a request
   * aimed somewhere else never carries the saved secret.
   */
  function resolveStoreSecretFor(incoming, getter, to, savedTo) {
    if (incoming && !isStoreSecretMasked(incoming)) return incoming;
    const disk = readStoreDecryptedFromDisk();
    const secret = disk ? getter(disk) || '' : '';
    if (!secret) return '';
    if (!SecretDestination.sameDestination(to, savedTo(disk))) {
      throw new Error('The saved secret belongs to a different address. Save the settings first, or enter the secret again.');
    }
    return secret;
  }

  return {
    isGoodBackupCopy, backupJobCount,
    writeFileAtomic,
    STORE_SECRET_MASK,
    dataFilePath,
    encryptStoreField,
    decryptStoreField,
    encryptForDisk,
    SECRET_PATHS,
    hasPlaintextSecrets,
    isStoreSecretMasked,
    holdsMaskedSecret,
    masksOverUnreadable,
    decryptStoreSecrets,
    maskStoreSecretsForRenderer,
    readStoreRawFromDisk,
    readStoreDecryptedFromDisk,
    mergeStoreSecretsFromDisk,
    writeStoreToDisk,
    restoreSnapshotToDisk,
    atomicWriteStore,
    atomicWriteStoreWith,
    reconcileMainOwned,
    recoverStoreRaw,
    diskRoom,
    generationPaths,
    GENERATIONS,
    GENERATION_SPACING_MS,
    syncLanServerStoreFromDisk,
    migrateLanApiSecrets,
    ensureLanIntakeToken,
    ensureLanIntakePin,
    ensureLanCalendarToken,
    isEncryptionAvailable,
    persistLanStoreUpdate,
    updateStoreOnDisk,
    updateStoreOnDiskAllowingLock,
    resolveStoreSecret,
    resolveStoreSecretFor,
  };
}

module.exports = { createStoreIo, STORE_SECRET_MASK, MAX_STORE_BYTES, MAIN_OWNED_KEYS };
