'use strict';
(function (global) {

/**
 * `POST /api/store/deltas` on the desktop (parity item 10, Dec 2026): a paired phone's changes,
 * folded into the shop's book. The Mac has served this route since the companion first wrote the book
 * (LanServer.swift foldFromPhone, Shop.foldFromPhone); this is the same answer in Node, step for step,
 * so a phone paired to either computer is told the same thing and the book ends up the same.
 *
 * The Mac stays Swift (Turki's rule): it does not call this file. Both are held to the same fixtures:
 *   test/fixtures/phone-writable-vectors.json       which collections a phone may write
 *   test/fixtures/safe-record-id-vectors.json       the id door (lib/store-validate.js isSafeRecordId)
 *   test/fixtures/stock-ledger-door-vectors.json    the ledger door (lib/stock-ledger.js doorCheck)
 *   test/fixtures/sync-baserev-vectors.json         a stale write (lib/sync.js staleDeltas)
 *   test/fixtures/expense-deltas-refused.json       an expense against a filed VAT return
 *   test/fixtures/stale-replacements-vectors.json   what a phone's older copy replaced, kept
 *
 * In order, as the Mac does it:
 *
 *   screen(payload)
 *     The shape ({deltas, tombstones} both arrays: else 400). Only what a phone writes
 *     (PHONE_WRITABLE): anything else is DROPPED and counted as `dropped`, never refused, or a phone
 *     would resend it for ever. A tombstone of a ledger row is ignored and counted as skipped (the
 *     ledger is never deleted). The id door: a record or tombstone whose id is not safe is left out,
 *     named in `idRefused`. The ledger door in refuse mode: a bad row is left out, named in
 *     `ledgerRefused`; a cap passed is 413 `ledger-too-large`, nothing applied.
 *
 *   refusal(payload, book)            INSIDE the write, on the book as it is then
 *     A phone that sends `handlesRefused` and an expense the filed-return rules refuse: 409
 *     `{error:'refused', refused, stale?}`. Else a phone that sends `handlesStale` and a write made
 *     from a copy the book has since changed: 409 `{error:'stale', stale}`. Nothing applied.
 *
 *   fold(book, payload, opts)         INSIDE the write
 *     The connector values held to what a phone may change (lib/plugin-host.js phoneRecord, fail
 *     closed), then lib/sync.js applyDeltas with the ledger append-only: the same winner rule on
 *     every device. What the phone's copy REPLACED is returned as `losses` for the host to keep
 *     BEFORE the book is written (lib/sync-losses.js, the Mac's SyncLosses): a higher or tied rev
 *     over an edit here, a copy made from an older baseRev, and an expense changed against a filed
 *     return by a phone that cannot read the refusal (plus a line in the activity log for that).
 *     The other way round, a payment on the phone's older copy that the book's newer one beat, is in
 *     `replaced` (and in `losses`, `side: 'incoming'`) for the host to say (lib/sync.js replacedOverWifi).
 *
 * Pure: no clock (opts.now), no ids (opts.uid), no store, no disk. Loads in JavaScriptCore too.
 */

function lib(name, file) {
  if (global && global[name]) return global[name];
  return typeof require === 'function' ? require(file) : null;
}
const Sync = () => lib('KhaytSync', './sync.js');
const OrderNew = () => lib('KhaytOrderNew', './order-new.js');
const Ledger = () => lib('KhaytStockLedger', './stock-ledger.js');
const Validate = () => lib('KhaytStoreValidate', './store-validate.js');
const Expenses = () => lib('KhaytExpenseBook', './expense-book.js');
const Plugins = () => lib('KhaytPluginHost', './plugin-host.js');

/** What a phone writes (ios/KhaytCompanion BookWriter.swift; the Mac's LanServer.phoneWritable). */
const PHONE_WRITABLE = Object.freeze([
  'printLog', 'inventory', 'waitingList', 'expenses', 'wasteLog', 'clients', 'suppliers',
  'machMaintTasks', 'machMaintLog', 'waitingListHistory', 'consumables',
  'stockMoves', 'stockSuperseded',
  // The phone's purchase orders (Dec 2026): list, raise and Receive. A Receive writes the order, the
  // spool or consumable, and the expense, whole, in one batch (po-phone-write-vectors.json).
  'purchaseOrders',
]);
/** Never deleted, whatever a tombstone says (lib/sync.js NEVER_DELETED). */
const LEDGER = Object.freeze(['stockMoves', 'stockSuperseded']);
/** The filed-return reasons an expense is refused for; a malformed record is the fold's business. */
const EXPENSE_REFUSAL_REASONS = Object.freeze(['filed_period', 'bad_date', 'settings_lost', 'no_settings']);
/** A batch nested deeper than this is refused before it is parsed (the Mac's LanServer.maxBodyDepth). */
const MAX_BODY_DEPTH = 32;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const collectionOf = (d) => (isObj(d) && typeof d.collection === 'string' ? d.collection : null);

/**
 * An id as a reply names it: a string cut to 64 UTF-16 units, or null. A cut that would split a
 * surrogate pair stops one unit short (the Mac's LedgerDoor.idForReply), never half a character.
 */
function idForReply(v) {
  if (typeof v !== 'string') return null;
  if (v.length <= 64) return v;
  const c = v.charCodeAt(63);
  return c >= 0xD800 && c <= 0xDBFF ? v.slice(0, 63) : v.slice(0, 64);
}

/**
 * → { status, body } for a payload that is not {deltas, tombstones} (400) or passes a ledger cap
 * (413), else { deltas, tombstones, dropped, ledgerTombstones, idRefused, ledgerRefused }.
 */
function screen(payload) {
  if (!isObj(payload)) return { status: 400, body: { error: 'Invalid request' } };
  if (!Array.isArray(payload.deltas) || !Array.isArray(payload.tombstones)) {
    return { status: 400, body: { error: 'Expected {deltas, tombstones, cursor}' } };
  }
  const writable = (c) => c !== null && PHONE_WRITABLE.includes(c);
  const deltas = payload.deltas.filter((d) => writable(collectionOf(d)));
  const ledgerTombstones = payload.tombstones.filter((t) => LEDGER.includes(collectionOf(t))).length;
  const tombstones = payload.tombstones.filter((t) => writable(collectionOf(t)) && !LEDGER.includes(collectionOf(t)));
  const dropped = (payload.deltas.length - deltas.length) + (payload.tombstones.length - tombstones.length - ledgerTombstones);
  const V = Validate();
  const safe = (id) => !!(V && typeof V.isSafeRecordId === 'function' && V.isSafeRecordId(id));
  const idRefused = [];
  const safeDeltas = deltas.filter((d) => {
    if (!isObj(d) || !isObj(d.record)) return true;   // the fold's business, as on the Mac
    if (safe(d.record.id)) return true;
    idRefused.push({ collection: collectionOf(d) || '', id: idForReply(d.record.id), reason: 'unsafe_id' });
    return false;
  });
  const safeTombstones = tombstones.filter((t) => {
    if (!isObj(t)) return true;
    if (safe(t.id)) return true;
    idRefused.push({ collection: collectionOf(t) || '', id: idForReply(t.id), reason: 'unsafe_id' });
    return false;
  });
  // A purchase-order batch is ONE Receive (the order, the spool or consumable, the expense): a
  // record of it left out would land the rest, so an unsafe id refuses it whole (Fable, #3500).
  if (idRefused.length && touchesPurchaseOrders(payload)) return { status: 409, body: { error: 'unsafe_id', idRefused } };
  const door = Ledger().doorCheck(safeDeltas, { mode: 'refuse' });
  if (!door.ok) return { status: door.status, body: door.body };
  return { deltas: door.deltas, tombstones: safeTombstones, dropped, ledgerTombstones, idRefused, ledgerRefused: door.ledgerRefused };
}

// ── An expense against a filed VAT return (#87; the Mac's refusedExpenses) ─────────────────────

/** The same JSON value, keys in any order (the Mac compares JSONValue dictionaries); undefined reads as null. */
function sameJSON(a, b) {
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => sameJSON(x, b[i]));
  const ka = Object.keys(a).filter((k) => a[k] !== undefined), kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => has(b, k) && sameJSON(a[k], b[k]));
}
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/** Equal as the Mac compares two stored values (Optional<JSONValue>): absent is not null, else the same JSON. */
function sameStored(o1, o2, k) {
  if (has(o1, k) !== has(o2, k)) return false;
  return !has(o1, k) || sameJSON(o1[k], o2[k]);
}
const blank = (v) => v === undefined || v === null || v === '';

/**
 * A phone's EDIT of an expense, judged on the record the fold will STORE (#3061 review 1): the
 * book's copy in a filed return refuses ANY raw change to date, amount, vatAmount or category (a
 * blank category kept blank or 'other'), and any reason the edit rule gives; otherwise a raw date
 * moved INTO a filed return is refused, then the edit rule as before.
 */
function rawEditRefusal(mine, rec, settings, all) {
  const EB = Expenses();
  if (!isObj(mine) || !EB) return null;
  const s = isObj(settings) ? settings : {};
  const rule = EB.editExpense(mine, rec, { settings, expenses: all, today: '2000-01-01' });
  const refusal = rule && rule.refused ? rule : null;
  const held = EB.heldByFiled(s, mine.date);
  if (held) {
    const categorySame = sameStored(mine, rec, 'category') || (blank(mine.category) && (blank(rec.category) || rec.category === 'other'));
    const moved = !sameStored(mine, rec, 'date') || !sameStored(mine, rec, 'amount') || !sameStored(mine, rec, 'vatAmount') || !categorySame;
    if (moved || refusal) return { refused: 'filed_period', period: held.period };
    return null;
  }
  const into = EB.heldByFiled(s, rec.date);
  if (into) return { refused: 'filed_period', period: into.period };
  if (!refusal || !EXPENSE_REFUSAL_REASONS.includes(refusal.refused)) return null;
  return refusal;
}

/** Every expense in the batch the rules refuse: deltas in payload order, then tombstones. */
function refusedExpenses(payload, book) {
  const EB = Expenses();
  const out = [];
  if (!EB) return out;
  const all = isObj(book) && Array.isArray(book.expenses) ? book.expenses : [];
  const held = new Map();
  for (const r of all) if (isObj(r) && typeof r.id === 'string' && !held.has(r.id)) held.set(r.id, r);
  const settings = isObj(book) ? book.settings : undefined;
  const entry = (id, r) => {
    const o = { collection: 'expenses', id, reason: r.refused };
    if (typeof r.period === 'string') o.period = r.period;
    return o;
  };
  for (const d of Array.isArray(payload && payload.deltas) ? payload.deltas : []) {
    if (!isObj(d) || d.collection !== 'expenses' || !isObj(d.record)) continue;
    const id = d.record.id;
    if (typeof id !== 'string' || !id) continue;
    if (held.has(id)) {
      const r = rawEditRefusal(held.get(id), d.record, settings, all);
      if (r) out.push(entry(id, r));
    } else {
      const r = EB.addRefusal(d.record.date, { settings: isObj(settings) ? settings : undefined });
      if (r && EXPENSE_REFUSAL_REASONS.includes(r.refused)) out.push(entry(id, r));
    }
  }
  for (const t of Array.isArray(payload && payload.tombstones) ? payload.tombstones : []) {
    if (!isObj(t) || t.collection !== 'expenses' || typeof t.id !== 'string' || !held.has(t.id)) continue;
    const r = EB.deleteRefusal(held.get(t.id), { settings: isObj(settings) ? settings : undefined });
    if (r && EXPENSE_REFUSAL_REASONS.includes(r.refused)) out.push(entry(t.id, r));
  }
  return out;
}

/** The stale entries, ledger excluded (the ledger's guard is append-only), as the Mac reads them. */
function staleWrites(payload, book) {
  const S = Sync();
  const list = S.staleDeltas(book, payload) || [];
  return list.filter((r) => !LEDGER.includes(r.collection));
}

// ── A phone's purchase orders: checked, or not taken (Fable, #3500) ────────────────────────────

/** Does the batch write a purchase order (a record or a delete)? */
function touchesPurchaseOrders(payload) {
  const named = (x) => collectionOf(x) === 'purchaseOrders';
  return !!payload && ((Array.isArray(payload.deltas) && payload.deltas.some(named))
    || (Array.isArray(payload.tombstones) && payload.tombstones.some(named)));
}

/**
 * A batch that writes a purchase order is a Receive (or a raise): the order, the stock it lands on and
 * its expense, together. It is taken only from a phone that reads the answers that keep it whole:
 *   - `handlesStale` AND `handlesRefused`, else 409 `{error:'po_unchecked', reason:'no_handles'}`;
 *   - a `baseRev` on every record the book holds or has deleted (a tombstone), and on every purchase-order
 *     delete, else 409 `{error:'po_unchecked', reason:'no_base_rev', records}`. A record the phone minted
 *     carries none. Without these, a spool changed here since, an order deleted here, or an expense in a
 *     filed return would fold half a Receive: the rest landing, that one kept, skipped or refused.
 * Nothing is applied on a refusal. The ledger is not judged here (its door is).
 */
function purchaseOrderRefusal(payload, book) {
  if (!touchesPurchaseOrders(payload)) return null;
  if (payload.handlesStale !== true || payload.handlesRefused !== true) {
    return { status: 409, body: { error: 'po_unchecked', reason: 'no_handles' } };
  }
  const held = indexOf(book);
  const gone = new Set();
  for (const t of (isObj(book) && Array.isArray(book.tombstones) ? book.tombstones : [])) {
    if (isObj(t) && typeof t.collection === 'string' && typeof t.id === 'string') gone.add(t.collection + ':' + t.id);
  }
  const noBase = (x) => x.baseRev === undefined || x.baseRev === null;
  const records = [];
  for (const d of payload.deltas) {
    if (!isObj(d) || typeof d.collection !== 'string' || LEDGER.includes(d.collection) || !isObj(d.record)) continue;
    const id = d.record.id;
    if (typeof id !== 'string' || !noBase(d)) continue;
    const key = d.collection + ':' + id;
    if (held.has(key) || gone.has(key)) records.push({ collection: d.collection, id });
  }
  for (const t of payload.tombstones) {
    if (isObj(t) && t.collection === 'purchaseOrders' && typeof t.id === 'string' && noBase(t)) {
      records.push({ collection: 'purchaseOrders', id: t.id });
    }
  }
  return records.length ? { status: 409, body: { error: 'po_unchecked', reason: 'no_base_rev', records } } : null;
}

/**
 * The one check before the fold, inside the write: a purchase-order batch that cannot be checked
 * (purchaseOrderRefusal), else 409 refused (with stale beside it when the phone reads that too),
 * else 409 stale, else null.
 */
function refusal(payload, book) {
  const po = purchaseOrderRefusal(payload, book);
  if (po) return po;
  const refused = payload && payload.handlesRefused === true ? refusedExpenses(payload, book) : [];
  if (refused.length) {
    const body = { error: 'refused', refused };
    const stale = payload.handlesStale === true ? staleWrites(payload, book) : [];
    if (stale.length) body.stale = stale;
    return { status: 409, body };
  }
  if (payload && payload.handlesStale === true) {
    const stale = staleWrites(payload, book);
    if (stale.length) return { status: 409, body: { error: 'stale', stale } };
  }
  return null;
}

// ── What the fold took, kept ──────────────────────────────────────────────────────────────────

function indexOf(book) {
  const m = new Map();
  for (const [c, rows] of Object.entries(isObj(book) ? book : {})) {
    if (!Array.isArray(rows)) continue;
    for (const r of rows) if (isObj(r) && typeof r.id === 'string' && !m.has(c + ':' + r.id)) m.set(c + ':' + r.id, r);
  }
  return m;
}

/**
 * A phone that edited from an OLD copy, said by the phone itself (the Mac's SyncLosses
 * staleReplacements): a delta with a numeric `baseRev` whose record here was at a HIGHER rev and
 * which the fold replaced. What was here is kept, exactly like a tie. `already`: keys
 * ("collection:id") already kept. → [{ kind: 'replaced', collection, recordId, record, replacedBy }]
 */
function staleReplacements(before, after, payload, already) {
  const was = indexOf(before), now = indexOf(after);
  const seen = new Set(already || []);
  const out = [];
  for (const d of Array.isArray(payload && payload.deltas) ? payload.deltas : []) {
    if (!isObj(d) || typeof d.collection !== 'string' || typeof d.baseRev !== 'number' || !Number.isFinite(d.baseRev)) continue;
    if (!isObj(d.record) || typeof d.record.id !== 'string') continue;
    const key = d.collection + ':' + d.record.id;
    const mine = was.get(key), theirs = now.get(key);
    if (seen.has(key) || !mine || !theirs || sameJSON(mine, theirs)) continue;
    if (!(typeof mine.rev === 'number' && mine.rev > d.baseRev)) continue;
    // A customer or library model that differs only in its version, a reading or a message's report: nothing was lost.
    if (Sync().onlyNoted(d.collection, mine, theirs)) continue;
    out.push({ kind: 'replaced', collection: d.collection, recordId: d.record.id, record: mine, replacedBy: theirs });
    seen.add(key);
  }
  return out;
}

/** The connector values of each job and customer held to what a phone may change; fail closed. */
function guardConnectors(payload, book, reviewedIds) {
  const P = Plugins();
  const attachFor = { printLog: 'order', clients: 'customer' };
  const settings = isObj(book) ? book.settings : null;
  const heldBy = {};
  for (const c of Object.keys(attachFor)) {
    const m = new Map();
    for (const r of (isObj(book) && Array.isArray(book[c]) ? book[c] : [])) if (isObj(r) && typeof r.id === 'string' && !m.has(r.id)) m.set(r.id, r);
    heldBy[c] = m;
  }
  const deltas = payload.deltas.map((d) => {
    const attach = isObj(d) ? attachFor[d.collection] : undefined;
    if (!attach || !isObj(d.record)) return d;
    const held = typeof d.record.id === 'string' ? (heldBy[d.collection].get(d.record.id) || null) : null;
    let checked = null;
    try { checked = P && typeof P.phoneRecord === 'function' ? P.phoneRecord(d.record, held, settings, attach, reviewedIds || []) : null; } catch (_) { checked = null; }
    if (isObj(checked)) return Object.assign({}, d, { record: checked });
    const kept = Object.assign({}, d.record);
    if (held && has(held, 'plugins')) kept.plugins = held.plugins; else delete kept.plugins;
    return Object.assign({}, d, { record: kept });
  });
  return Object.assign({}, payload, { deltas });
}

/** The line the Mac writes for an expense a phone changed against the rules without hearing so. */
function unheardExpenseLine(r) {
  return `A phone changed expense ${r.id} against the VAT rules (${r.reason}${r.period ? ', ' + r.period : ''}); the previous copy is kept under Sync losses.`;
}

/**
 * What only a computer writes on a job: its invoice number and the fields that go with it, which computer
 * asks for one (a claim a phone's older copy removed was a job numbered twice, or never), and where it was
 * sent (the accounts, ZATCA). A credit note the phone DOES write: those are joined (order-new keepNumbers).
 */
const PHONE_NEVER = ['invoiceNumber', 'invoiceNum', 'numberedOnArrival', 'issueDate', 'issuedAt', 'numberedBy', 'renumberedFrom', 'voidedNumbers',
  'pendingNumber', 'pendingNumberAt', 'pendingNumberBy', 'pendingNumberClaim', 'pendingNumberSeen',
  'accountingPushedAt', 'accountingPushedFor', 'accountingPushFailedAt', 'accountingPushError',
  'zatcaSubmission', 'zatcaSubmittedFor', 'zatcaUuid', 'portalPageBy'];
// Put back like the others, and no reason to stamp the job: it is no edit (lib/sync.js NO_EDIT).
const NOT_STAMPED = ['portalPageBy'];

/**
 * A phone's printLog records, in place on `guarded` (each changed record is a new object): the
 * number fields as `before` (the book) holds them for that job, or none for a job new to the book.
 * Returns the ids it changed: the phone holds a copy the book does not, so the fold STAMPS them (a
 * rev above the phone's, through `numbered`) and the phone reads the book's back (Dev Hub for Turki,
 * Dec 21: as before #3520, when keepNumbers restored the number after the apply).
 */
function phoneNeverNumbers(guarded, before) {
  const changed = [];
  const held = new Map();
  for (const x of Array.isArray(before && before.printLog) ? before.printLog : []) if (isObj(x) && x.id != null && !held.has(String(x.id))) held.set(String(x.id), x);
  const deltas = Array.isArray(guarded && guarded.deltas) ? guarded.deltas : [];
  for (let i = 0; i < deltas.length; i++) {
    const d = deltas[i];
    if (!isObj(d) || d.collection !== 'printLog' || !isObj(d.record)) continue;
    const h = held.get(String(d.record.id));
    let rec = null;
    let edit = false;
    for (const k of PHONE_NEVER) {
      const want = h && h[k] !== undefined ? h[k] : undefined;
      if (JSON.stringify(d.record[k]) === JSON.stringify(want)) continue;
      rec = rec || Object.assign({}, d.record);
      if (!NOT_STAMPED.includes(k)) edit = true;
      if (want === undefined) delete rec[k]; else rec[k] = JSON.parse(JSON.stringify(want));
    }
    if (rec) {
      deltas[i] = Object.assign({}, d, { record: rec });
      if (edit && !changed.includes(String(rec.id))) changed.push(String(rec.id));
    }
  }
  return changed;
}

/**
 * The fold on `book` (a COPY the caller may change: the host's book inside its write).
 *   opts.reviewedIds  connectors whose signature verifies here
 *   opts.computer     this computer's own id: the phone jobs owed BY it are numbered here
 *   opts.now          ISO time for the activity line (and the year a phone job is numbered in);
 *                     opts.uid  () → an 'AL…' id
 * → { status: 409, body } (nothing applied), or
 *   { store, applied, skipped, removed, losses, collections, numbered, droppedMarkers } where `collections` is every key of
 *   the book the fold changed (for the window), and `losses` what the host keeps BEFORE writing.
 */
function fold(book, payload, opts) {
  const o = opts || {};
  const refused = refusal(payload, book);
  if (refused) return refused;
  const S = Sync();
  const unheard = payload.handlesRefused === true ? [] : refusedExpenses(payload, book);
  const guarded = guardConnectors(payload, book, o.reviewedIds);
  const before = JSON.parse(JSON.stringify(book));
  // A PHONE NEVER NUMBERS (Fable L7 on #3520): the invoice number and what goes with it are a
  // computer's to give. A phone's copy of a job the book holds carries the book's; a job new to the
  // book carries none (a number a computer gave it reaches this one by the cloud, kept there by
  // keepNumbers). So an issue moment never comes from a phone, and none can be later than this write.
  const restored = phoneNeverNumbers(guarded, before);
  const r = S.applyDeltas(book, guarded, { appendOnly: (S.NEVER_DELETED || LEDGER).slice(), saysTaken: true }) || {};
  let losses = (S.lossesFromConflicts(r.conflicts || [], book) || []).filter((l) => l.kind === 'replaced');
  losses = losses.concat(staleReplacements(before, book, guarded, losses.map((l) => l.collection + ':' + l.recordId)));
  const collections = new Set();
  for (const d of guarded.deltas) if (isObj(d) && typeof d.collection === 'string') collections.add(d.collection);
  for (const t of guarded.tombstones) if (isObj(t) && typeof t.collection === 'string') collections.add(t.collection);
  if ((r.removed || 0) + (r.recorded || 0) > 0 || guarded.tombstones.length) collections.add('tombstones');
  // INVOICE NUMBERS (Dev Hub, Dec 18; lib/order-new.js). A number the book held is never dropped by a
  // phone's stale copy of the job (keepNumbers), and a job a phone made offline is numbered here, on
  // arrival, from this computer's counter (numberOnArrival): the fold runs inside the write.
  // `numbered`: the jobs whose number the window must stamp and send on (a changed rev), since the
  // phone's rev is kept here and the cloud would otherwise never hear of it (Fable, #3446).
  const N = OrderNew();
  const numbered = [];
  let droppedMarkers = [];
  let settledIds = [];
  if (N && typeof N.keepNumbers === 'function' && Array.isArray(book.printLog)) {
    // A marker a phone's edit ADDED to a job the book held unmarked is not honoured (Fable, #3446
    // re-review): only a job new to the book, or one already marked, is numbered on arrival.
    // A job whose marker is dropped is stamped and sent on like a numbered one: the phone holds the
    // marked copy at the rev kept here, and keeps refusing Share and Print on it until a cleared copy
    // with a higher rev reaches it (Fable, Mac #3481 review).
    if (typeof N.dropAddedMarkers === 'function') droppedMarkers = N.dropAddedMarkers(book.printLog, before.printLog);
    const settled = [];
    const kept = N.keepNumbers(book.printLog, before.printLog, { settled,
      incoming: guarded.deltas.filter((d) => isObj(d) && d.collection === 'printLog' && isObj(d.record)).map((d) => d.record) });
    settledIds = settled;
    // A loss whose only difference is the number kept back (a retried push of the phone's copy) is
    // no loss: nothing of the book's was replaced (Fable, #3446).
    if (kept.length) {
      // Compared WHOLE, nested values included (sameJSON): a key-list replacer for JSON.stringify
      // applies at every depth, so parts[] and payments[] read as {} and a stale copy's older qty or
      // payment passed as "no loss" (Fable, #3446 re-review).
      const strip = (x) => {
        const c = Object.assign({}, x);
        for (const k of ['rev', 'updatedAt', 'numberOwed', 'numberedOnArrival', 'invoiceNumber', 'invoiceNum'].concat(PHONE_NEVER)) delete c[k];
        return c;
      };
      const now = new Map(book.printLog.filter(isObj).map((x) => [String(x.id), x]));
      const keptSet = new Set(kept.map(String));
      losses = losses.filter((l) => !(l.collection === 'printLog' && keptSet.has(String(l.recordId))
        && now.has(String(l.recordId)) && sameJSON(strip(l.record), strip(now.get(String(l.recordId))))));
    }
    const at = new Date(o.now || Date.now());
    const year = Number.isFinite(at.getTime()) ? at.getFullYear() : new Date().getFullYear();
    // Only the jobs THIS write brought in (Dev Hub for Turki, Dec 21): a phone's edit to one job never
    // numbers another the book held waiting, which a computer standing in may have numbered meanwhile.
    const brought = [];
    for (const d of guarded.deltas) {
      if (isObj(d) && d.collection === 'printLog' && isObj(d.record) && d.record.id != null) brought.push(String(d.record.id));
    }
    const given = N.numberOnArrival(book, year, o.computer, { only: brought, now: at });
    if (given.length) collections.add('settings');
    // `restored`: a phone copy whose number fields were put back to the book's, stamped like a kept one.
    const back = book.printLog.filter((x) => isObj(x) && restored.includes(String(x.id))).map((x) => x.id);
    for (const id of kept.concat(given, droppedMarkers, back)) if (!numbered.includes(id)) numbered.push(id);
    if (numbered.length) collections.add('printLog');
  }
  if (unheard.length) {
    const firstById = (rows) => { const m = new Map(); for (const e of Array.isArray(rows) ? rows : []) if (isObj(e) && !m.has(e.id)) m.set(e.id, e); return m; };
    const was = firstById(before.expenses), now = firstById(book.expenses);
    const changed = unheard.filter((x) => !sameJSON(was.get(x.id), now.get(x.id)));
    const seen = new Set(losses.map((l) => l.collection + ':' + l.recordId));
    for (const x of changed) {
      if (seen.has('expenses:' + x.id) || !was.has(x.id)) continue;
      losses.push({ kind: 'replaced', collection: 'expenses', recordId: x.id, record: was.get(x.id), replacedBy: now.get(x.id) || null });
    }
    if (changed.length) {
      const log = Array.isArray(book.auditLog) ? book.auditLog.slice() : [];
      for (const x of changed) {
        log.push({ id: typeof o.uid === 'function' ? o.uid() : 'AL' + log.length, at: o.now || new Date(0).toISOString(),
          action: 'expense', detail: unheardExpenseLine(x), ref: x.id, operatorId: null, operatorName: '' });
      }
      book.auditLog = log.length > 2000 ? log.slice(-2000) : log;
      collections.add('auditLog');
    }
  }
  // A PHONE'S OLDER COPY THAT LOST, with money the book does not have. A current phone is refused as stale
  // and tells its own user; one that never asked for that was skipped here with nothing said (Fable, L3).
  const replaced = typeof S.replacedOverWifi === 'function' ? S.replacedOverWifi(book, guarded) : [];
  for (const x of replaced) losses.push({ kind: 'replaced', side: 'incoming', collection: x.collection, recordId: x.id, record: x.record, replacedBy: x.replacedBy });
  // And the other way round: its copy was taken, over a payment the book held (lib/sync.js moneyTaken). Kept
  // above, with the other losses; named in the window. Asked of the book as the fold leaves it.
  const after = typeof S.stillTaken === 'function' ? S.stillTaken((r.conflicts || []).filter((c) => c && c.own === true), book.printLog) : [];
  for (const c of after) replaced.push({ key: c.key, money: c.money, record: c.discarded, collection: c.collection, id: c.id, own: true });
  return { store: book, replaced, applied: r.applied || 0, skipped: r.skipped || 0, removed: r.removed || 0, losses, collections: [...collections], numbered, droppedMarkers, settled: settledIds };
}

/** The 200 the phone reads: counts, and each row left out by a door, named. */
function answer(screened, folded) {
  const s = screened;
  const doorSkipped = s.idRefused.length + s.ledgerRefused.length;
  const body = {
    applied: folded ? folded.applied : 0,
    skipped: (folded ? folded.skipped : 0) + s.dropped + s.ledgerTombstones + doorSkipped,
    removed: folded ? folded.removed : 0,
    dropped: s.dropped,
  };
  if (s.ledgerRefused.length) body.ledgerRefused = s.ledgerRefused;
  if (s.idRefused.length) body.idRefused = s.idRefused;
  return { status: 200, body };
}

/**
 * The book to write after a fold, built on `cur`: every collection the fold did not name is cur's own
 * array, and in those it did, every record it left as it was is cur's own OBJECT. The fold works on a
 * clone, so without this every record is a new object, and the write's settle step (lib/lan-server.js
 * settleChangedJobs, which settles each job that is not the same object as before) would rewrite the
 * money of jobs the phone never touched (#3415 review 1). → the book to write.
 */
function keepUnchanged(cur, next, collections) {
  if (!isObj(cur) || !isObj(next)) return next;
  const named = new Set(Array.isArray(collections) ? collections : []);
  const out = Object.assign({}, next);
  for (const k of Object.keys(out)) {
    if (!named.has(k) && k in cur) { out[k] = cur[k]; continue; }
    if (!Array.isArray(out[k]) || !Array.isArray(cur[k])) continue;
    const was = new Map();
    for (const r of cur[k]) if (isObj(r) && typeof r.id === 'string' && !was.has(r.id)) was.set(r.id, r);
    out[k] = out[k].map((r) => {
      const w = isObj(r) && typeof r.id === 'string' ? was.get(r.id) : undefined;
      return w !== undefined && sameJSON(w, r) ? w : r;
    });
  }
  return out;
}

const api = { keepUnchanged, PHONE_WRITABLE, touchesPurchaseOrders, purchaseOrderRefusal, LEDGER, EXPENSE_REFUSAL_REASONS, MAX_BODY_DEPTH, idForReply, screen, refusedExpenses, rawEditRefusal,
  staleWrites, refusal, staleReplacements, guardConnectors, unheardExpenseLine, fold, answer, PHONE_NEVER, phoneNeverNumbers };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (global) global.KhaytLanStoreDeltas = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
