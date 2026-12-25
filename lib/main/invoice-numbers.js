'use strict';

/**
 * ONE ALLOCATOR FOR INVOICE AND QUOTE NUMBERS (#3166 review).
 *
 * The desktop numbered in two places: main, inside its serialized write (the API's /approve,
 * orderCreate, orderPatch: lib/lan-rest.js), and the WINDOW, on its own copy of the settings
 * (the Approve button, a quote moved on, a new job, the LAN owed drain, the renumber tool). The
 * window's copy reaches the disk only when its save lands, so an API approval landing in between
 * read the same counter: two invoices with ONE number, a ZATCA and legal problem.
 *
 * Every allocation now runs here, in main, inside lib/store-io.js updateStoreOnDisk (the one write
 * chain every main writer uses), on the newest book: the counter it reads is the one every earlier
 * allocation wrote, and the number is written with it. The window only applies what comes back.
 * The counters themselves are MAIN-OWNED (lib/store-io.js keepNumberCountersFromDisk): a window
 * save takes them from the disk, so its older copy can never move one back.
 *
 * `numbersOp(book, req, now)` is the whole rule, pure: it returns `{ book, result }`, `book` being
 * the next book (or the same object when nothing changes) and `result` what the window applies.
 * Every result carries `counters`, the counters as now written.
 *
 *   { op: 'invoice', year }          the next invoice number           → { number, seq4 }
 *   { op: 'quote', year }            the next quote sequence           → { seq }
 *   { op: 'ensure', orderId, year, person? }  the job AS ON DISK numbered once (lib/order-new.js
 *                                    ensureInvoiceNumber): its number, new or already there, and the
 *                                    issued stamp → { number, fields }. Idempotent: never a second
 *                                    number for a job that has one (the window's failed re-read).
 *   { op: 'pastBook', orders }      every job is about to be deleted: the three counters are moved past each number
 *                                    in the book (and in `orders`, the window's), so none of them is given again → {}
 *   { op: 'numbering', form, year }  the shop's own numbering form (lib/settings-edit.js
 *                                    invoiceNumbering): prefix, next, format, or reset
 *   { op: 'renumber', order, year }  lib/order-new.js renumber on the window's copy of the job,
 *                                    against the book on disk → { given, fields, before, after }
 *   { op: 'undoRenumber', order, before, after } its undo → { fields }
 *   { op: 'creditNote', year, orderId?, seenRoom? }  the next credit-note number (lib/invoice-reversal.js
 *                                    allocateCreditNoteNumber: ZATCA's one sequence) → { number, before, after };
 *                                    with orderId, refused first, with no number taken, when the job on disk is
 *                                    gone, voided, has nothing left, or what is left is no longer seenRoom
 *                                    → { ok: false, error: not_found | voided | nothing_to_credit | changed, room }
 *   { op: 'releaseCreditNote', number, before, after }  a number taken for a note then refused, given back:
 *                                    the counter to `before` ONLY while it is still `after` and no note has it
 *                                    (written as values: no `before`, or another year's, is the year's start)
 *   { op: 'ensureCreditNote', orderId, noteId }  a CARRIED note numbered at its first print or send, on
 *                                    the job as saved; a note with a number keeps it → { number }
 *   { op: 'renumberCreditNote', order, noteId }  lib/invoice-reversal.js renumberCreditNote on the
 *                                    window's copy, against the book on disk → { old, number, before, after }
 *   { op: 'undoCreditNoteRenumber', before, after }  the counter back to `before`, ONLY while it is still
 *                                    `after` (no number taken since): never back over a number given
 */

const COUNTERS = ['invNumNext', 'invNumYear', 'quoteNumNext', 'quoteNumYear', 'invNumPrefix', 'invNumFormat', 'cnNumNext', 'cnNumYear'];
const ORDER_FIELDS = ['jobNumber', 'invoiceNumber', 'invoiceNum', 'renumberedFrom', 'invoiceTax', 'invoiceTaxHeld',
  'invoiceBuyer', 'invoiceType', 'invoiceQr', 'numberOwed', 'numberedOnArrival', 'issueDate', 'issuedAt', 'numberedBy'];

function pick(src, keys) {
  const out = {};
  for (const k of keys) if (src && Object.prototype.hasOwnProperty.call(src, k)) out[k] = src[k];
  return out;
}
const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function numbersOp(book, req, now, ctx) {
  const self = ctx && typeof ctx.computer === 'string' ? ctx.computer : undefined;
  const N = require('../order-new.js');
  const r = req && typeof req === 'object' ? req : {};
  const at = now instanceof Date ? now : new Date();
  // MAIN's clock (#3178 review 7): a window's `year` is never trusted for a new number. Only the
  // renumber tool names a year of its own (the duplicate pair's), bounded to a real one.
  const year = at.getFullYear();
  const pairYear = Number.isInteger(r.year) && r.year > 1900 && r.year <= year ? r.year : year;
  const cur = book && typeof book === 'object' ? book : {};
  const settings = copy(cur.settings || {});
  const printLog = Array.isArray(cur.printLog) ? cur.printLog : [];
  const clients = Array.isArray(cur.clients) ? cur.clients : [];
  const done = (result, nextLog) => ({
    book: Object.assign({}, cur, { settings }, nextLog ? { printLog: nextLog } : {}),
    result: Object.assign({ ok: true, counters: pick(settings, COUNTERS) }, result),
  });
  switch (r.op) {
    case 'invoice': {
      const inv = N.allocateInvoice(settings, year, printLog);
      return done({ number: inv.number, seq4: inv.seq4 });
    }
    case 'invoices': {
      // Several at once, in this one write (a batch of recurring orders, the parts of a split): all
      // given or none, so a failure never leaves half a batch.
      const n = Math.max(0, Math.min(240, Math.floor(Number(r.count) || 0)));
      const numbers = [];
      for (let i = 0; i < n; i++) { const inv = N.allocateInvoice(settings, year, printLog); numbers.push({ number: inv.number, seq4: inv.seq4 }); }
      return done({ numbers });
    }
    case 'quote': {
      const seq = N.allocateQuoteSeq(settings, year, printLog);
      return done({ seq });
    }
    case 'pastBook': {
      const R = require('../invoice-reversal.js');
      const all = printLog.concat(Array.isArray(r.orders) ? r.orders : []);
      // Each is drawn as a new job would draw it, and handed back: the counter stands at the next free number.
      N.allocateInvoice(settings, year, all); settings.invNumNext -= 1;
      N.allocateQuoteSeq(settings, year, all); settings.quoteNumNext -= 1;
      if (R.allocateCreditNoteNumber(settings, year, all) !== null) settings.cnNumNext -= 1;
      else { settings.cnNumYear = year; settings.cnNumNext = Number.MAX_SAFE_INTEGER; }   // none can follow it, now as before
      return done({});
    }
    case 'ensure': {
      const i = printLog.findIndex((o) => o && String(o.id) === String(r.orderId));
      if (i < 0) return { book: cur, result: { ok: false, error: 'not_found' } };
      const order = copy(printLog[i]);
      // Another computer is giving this job its number: refused (`held`) unless a PERSON asks for the invoice.
      if (r.person !== true && N.numberHeldElsewhere(order, self, at.getTime())) return { book: cur, result: { ok: true, number: null, held: true } };
      const given = N.ensureInvoiceNumber(order, settings, year, printLog, clients, { computer: self, now: at });
      // A job the window marked as owed a number after a failed ask (renderer/invoicing.js) is unmarked
      // once it has one, or once it is owed none.
      if (order.pendingNumber && (order.invoiceNumber || order.invoiceNum || !N.invoiceNumberOwed(order, settings))) N.clearNumberPending(order);
      const number = order.invoiceNumber || order.invoiceNum || null;
      if (given == null && JSON.stringify(order) === JSON.stringify(printLog[i])) {
        // Nothing new: already numbered (or not owed one). Nothing written.
        return { book: cur, result: { ok: true, number, fields: pick(order, ORDER_FIELDS), counters: pick(cur.settings || {}, COUNTERS) } };
      }
      const log = printLog.slice();
      log[i] = order;
      return done({ number, fields: pick(order, ORDER_FIELDS) }, log);
    }
    case 'adopt': {
      // PHONE JOBS THIS COMPUTER NUMBERS INSTEAD (adopt; Dev Hub for Turki, Dec 20): the shop chose to
      // number here jobs owed by `r.computer`, a computer no longer used. lib/order-new.js adopt, on the
      // book as it is now: only jobs still waiting for that computer, a day after THIS computer first
      // saw them (`ctx.seen`, its own record, brought up to date here: Fable on #3497), and named in
      // `r.ids` (the ones the shop was shown) are numbered, oldest first, from this computer's counter.
      // `r.expect` is the numbers the shop was told; any other answer is refused as `changed`, and
      // nothing is written, so the window asks again with the numbers as they are now.
      // Without an id of its own this computer cannot tell its jobs from another's: refused.
      if (!self) return { book: cur, result: { ok: false, error: 'no_computer' } };
      const marked = N.markSeen(ctx && ctx.seen, cur, self, at);
      const seenOut = marked.changed ? marked.seen : undefined;
      const log = printLog.slice();
      const given = N.adopt({ settings, printLog: log, clients }, self, r.computer, r.ids, year, at, marked.seen);
      const expect = Array.isArray(r.expect) ? r.expect.map((x) => String(x)) : null;
      if (!expect || JSON.stringify(given.map((g) => String(g.number))) !== JSON.stringify(expect)) {
        return { book: cur, result: { ok: false, error: 'changed' }, seen: seenOut };
      }
      if (!given.length) return { book: cur, result: { ok: true, given: [], counters: pick(cur.settings || {}, COUNTERS) }, seen: seenOut };
      const byId = new Map(log.map((o) => [o && String(o.id), o]));
      // The ones just numbered are no longer waiting: out of the record in the same pass.
      const after = N.markSeen(marked.seen, { settings, printLog: log }, self, at);
      return Object.assign(done({ given: given.map((g) => ({ id: g.id, number: g.number, fields: pick(byId.get(String(g.id)), ORDER_FIELDS) })) }, log),
        { seen: marked.changed || after.changed ? after.seen : undefined });
    }
    case 'numbering': {
      const SE = require('../settings-edit.js');
      const next = SE.invoiceNumbering(settings, r.form || {}, { year });
      for (const k of ['invNumPrefix', 'invNumNext', 'invNumFormat', 'invNumYear']) if (next[k] !== undefined) settings[k] = next[k];
      return done({});
    }
    case 'renumber': {
      if (!r.order || typeof r.order !== 'object') return { book: cur, result: { ok: false, error: 'no_order' } };
      const order = copy(r.order);
      const before = N.renumberSnapshot(order, settings);
      const given = N.renumber(order, settings, printLog, pairYear, clients);
      if (!given) return { book: cur, result: { ok: false, error: 'not_renumbered' } };
      // `owedCleared`: numbered, so the window drops the job's numberOwed too (Fable, #3446 re-review);
      // `fields` names only what the job has, so it cannot say a field went.
      return done({ given, fields: pick(order, ORDER_FIELDS), owedCleared: !!r.order.numberOwed && !order.numberOwed,
        before, after: N.renumberSnapshot(order, settings) });
    }
    case 'undoRenumber': {
      if (r.orderId == null && !(r.order && typeof r.order === 'object')) return { book: cur, result: { ok: false, error: 'no_order' } };
      // ON THE JOB AS SAVED, in this write (#3178 re-check 1): the disk is what a later window save keeps
      // a number from (keepIssuedNumbersFromDisk), so an undo done only in the window came back.
      const id = r.orderId != null ? r.orderId : r.order.id;
      const i = printLog.findIndex((o) => o && String(o.id) === String(id));
      if (i < 0) return { book: cur, result: { ok: false, error: 'not_found' } };
      const order = copy(printLog[i]);
      N.undoRenumber(order, settings, r.before, r.after);
      // EVERY field renumber may change, null for one the job no longer has (#3178 review 4): a job whose
      // number was its jobNumber gets its jobNumber back, and the number renumber gave goes.
      const fields = {};
      for (const k of N.RENUMBER_FIELDS || ORDER_FIELDS) fields[k] = Object.prototype.hasOwnProperty.call(order, k) ? order[k] : null;
      const log = printLog.slice();
      log[i] = order;
      return done({ fields }, log);
    }
    case 'creditNote': {
      const R = require('../invoice-reversal.js');
      // JUDGED IN THE SAME WRITE AS THE NUMBER (#3317 follow-up): with `orderId`, the job AS ON DISK is
      // checked here, before a number is taken, so a note a phone's credit or void has overtaken is refused
      // without spending one (ZATCA's sequence stays gapless). `seenRoom` is what the window's sheet showed
      // as left; at the job's own places (a KWD job's fils), as lib/invoice-reversal.js creditNote judges it.
      if (r.orderId != null) {
        const job = printLog.find((o) => o && String(o.id) === String(r.orderId));
        const refuse = (error, extra) => ({ book: cur, result: Object.assign({ ok: false, error }, extra) });
        if (!job) return refuse('not_found');
        if (job.voidedAt) return refuse('voided');
        const d = R.amountPlaces(job, { settings, clients });
        const room = R.creditRoom(job, d);
        if (!(room >= 1 / Math.pow(10, d) - 1e-9)) return refuse('nothing_to_credit', { room });
        // The window's sheet says it showed the job's own places (`seenPlaces`): judged exactly (Fable on #3513, MED1).
        if (r.seenRoom != null && r.seenRoom !== '' && R.seenRoomMoved(room, r.seenRoom, d, Number.isInteger(r.seenPlaces))) return refuse('changed', { room });
      }
      const before = { cnNumYear: settings.cnNumYear, cnNumNext: settings.cnNumNext };
      const number = R.allocateCreditNoteNumber(settings, year, printLog);
      if (number === null) return { book: cur, result: { ok: false, error: 'counter' } };
      return done({ number, before, after: { cnNumYear: settings.cnNumYear, cnNumNext: settings.cnNumNext } });
    }
    case 'releaseCreditNote': {
      // A number taken for a note the window then refused (its own re-check after the await, or the rule):
      // the counter goes back to `before`, ONLY while it is still `after` (no number taken since) and no
      // note in the book carries that number. Otherwise it stays where it is: never back over a number given.
      const a = r.after || {}, b = r.before || {};
      const used = r.number != null && printLog.some((o) => o && [o.creditNotes, o.creditNotesUndone]
        .some((list) => Array.isArray(list) && list.some((n) => n && n.number === r.number)));
      if (!used && a.cnNumYear !== undefined && settings.cnNumYear === a.cnNumYear && settings.cnNumNext === a.cnNumNext) {
        // ALWAYS WRITTEN AS VALUES (#3322 review LOW 1): a shop's first note had no counters `before`, and
        // unsetting them left the window's copy (and so the next save) at 2. A `before` of another year, or of
        // none, is the year's start: what allocateCreditNoteNumber does with it anyway (it still steps past
        // every number in the book).
        const same = b.cnNumYear === a.cnNumYear && Number.isFinite(b.cnNumNext);
        settings.cnNumYear = a.cnNumYear;
        settings.cnNumNext = same ? b.cnNumNext : 1;
        return done({ released: true });
      }
      return done({ released: false });
    }
    case 'ensureCreditNote': {
      // A CARRIED note (a split's share) takes its number the first time it is printed or sent (#3174),
      // in this write, on the job as saved: lib/invoice-reversal.js ensureCreditNoteNumber leaves a note
      // that has a number as it is, so asking twice never gives two.
      const R = require('../invoice-reversal.js');
      const i = printLog.findIndex((o) => o && String(o.id) === String(r.orderId));
      if (i < 0) return { book: cur, result: { ok: false, error: 'not_found' } };
      const order = copy(printLog[i]);
      const note = (Array.isArray(order.creditNotes) ? order.creditNotes : []).find((n) => n && String(n.id) === String(r.noteId));
      if (!note) return { book: cur, result: { ok: false, error: 'no_note' } };
      const had = typeof note.number === 'string' && note.number ? note.number : null;
      // What it prints: its own number, or CN-<job> for a note issued before notes were numbered.
      const number = R.ensureCreditNoteNumber(order, note, settings, printLog, year);
      if (number === null) return { book: cur, result: { ok: false, error: 'counter' } };
      const given = typeof note.number === 'string' && note.number ? note.number : null;
      // FROZEN IN THE SAME WRITE (#3197 review 2): its date, the snapshot of whom and what, its VAT
      // figures and the QR mark, as a new note is stamped, so the first paper and every reprint are one.
      // The window passes what the paper says today (`issued`, `tax`); the shop's settings are the book's.
      // Dated by main's own clock, not the window's (#3197 re-check).
      const frozen = R.freezeCarriedNote(order, note, { issued: r.issued, tax: r.tax, settings, now: new Date().toISOString() });
      const asIs = { number, note: copy(note), counters: pick(cur.settings || {}, COUNTERS) };
      if (!frozen && (had || !given)) return { book: cur, result: Object.assign({ ok: true }, asIs) };
      const log = printLog.slice();
      log[i] = order;
      return done({ number, note: copy(note) }, log);
    }
    case 'renumberCreditNote': {
      if (!r.order || typeof r.order !== 'object') return { book: cur, result: { ok: false, error: 'no_order' } };
      const R = require('../invoice-reversal.js');
      const order = copy(r.order);
      const before = { cnNumYear: settings.cnNumYear, cnNumNext: settings.cnNumNext };
      const out = R.renumberCreditNote(order, r.noteId, settings, printLog);
      if (!out.ok) return { book: cur, result: { ok: false, error: out.refused || 'not_renumbered' } };
      return done({ old: out.old, number: out.number, before, after: { cnNumYear: settings.cnNumYear, cnNumNext: settings.cnNumNext } });
    }
    case 'undoCreditNoteRenumber': {
      const a = r.after || {}, b = r.before || {};
      if (settings.cnNumYear === a.cnNumYear && settings.cnNumNext === a.cnNumNext) {
        settings.cnNumYear = b.cnNumYear;
        settings.cnNumNext = b.cnNumNext;
        return done({ restored: true });
      }
      return done({ restored: false });
    }
    default:
      return { book: cur, result: { ok: false, error: 'bad_op' } };
  }
}

/** `hub:numbers`: numbersOp inside the write chain; the window applies the result. */
function registerInvoiceNumbers({ ipcMain, updateStoreOnDisk, bookExists, computerId, owedSeen, readBook }) {
  const ownId = () => { try { return typeof computerId === 'function' ? computerId() : undefined; } catch (_) { return undefined; } };
  // This computer's first sight of each phone job waiting on another (lib/main/owed-seen.js), brought
  // up to date from the book on disk and handed to the window, which offers a job a day after it.
  // Read only: the book is not written. Asked when the cloud's book has been merged and when the
  // numbering section is drawn.
  ipcMain.handle('hub:owed-seen', async () => {
    const self = ownId();
    if (!self || !owedSeen) return { ok: false, error: 'no_computer' };
    let book = null;
    try { book = typeof readBook === 'function' ? readBook() : null; } catch (_) { book = null; }
    if (!book) return { ok: false, error: 'no_book' };
    const N = require('../order-new.js');
    const marked = N.markSeen(owedSeen.read(), book, self, new Date());
    if (marked.changed) owedSeen.write(marked.seen);
    return { ok: true, seen: marked.seen };
  });
  ipcMain.handle('hub:numbers', async (_e, req) => {
    let result = { ok: false, error: 'not_run' };
    let seenOut;
    try {
      await updateStoreOnDisk((cur) => {
        const seen = owedSeen && req && req.op === 'adopt' ? owedSeen.read() : undefined;
        const out = numbersOp(cur, req, new Date(), { computer: ownId(), seen });
        result = out.result;
        seenOut = out.seen;
        return out.result.ok ? out.book : cur;
      });
      if (seenOut && owedSeen) owedSeen.write(seenOut);
    } catch (e) {
      const msg = String((e && e.message) || e);
      // NO BOOK YET (a fresh install, before the window's first save) is told apart from a book that
      // EXISTS and cannot be read (corrupt, half written: #2592). Only the first may be answered by the
      // window saving its copy; a book on disk that cannot be read stays refused, never written over.
      if (msg === 'store_unreadable' && typeof bookExists === 'function') {
        let exists = true;
        try { exists = !!bookExists(); } catch (_) { exists = true; }
        if (!exists) return { ok: false, error: 'no_book_yet' };
      }
      if (msg === 'store_unreadable') return { ok: false, error: 'store_unreadable' };
      // ANY OTHER FAILURE IS A WRITE THAT DID NOT LAND (#3178 E2E: the book path made a directory, the
      // rename threw EISDIR). Answered, never thrown across IPC, and by one name: the window treats it as
      // a failed save (nothing numbered, nothing counted in, nothing deleted). The OS's words are not
      // the window's to read.
      return { ok: false, error: 'write_failed' };
    }
    return result;
  });
}

module.exports = { numbersOp, registerInvoiceNumbers, COUNTERS, ORDER_FIELDS };
