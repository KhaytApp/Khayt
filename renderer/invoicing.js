/**
 * Invoicing: numbering, ZATCA QR/XML, render/print/export, quotes, credit notes.
 */
(function (global) {

/* Feature 7: Configurable invoice number sequence.
   The format, the counter and the January reset are lib/order-new.js
   `allocateInvoiceNumber`, the rule the Mac and the recurring orders number
   with, so a desktop invoice cannot be numbered differently.
   This only adds the save. */
const OrderNew = () => global.KhaytOrderNew
  || (typeof require === 'function' ? require('../lib/order-new.js') : null);
/** Voiding and crediting — lib/invoice-reversal.js, which the Mac writes with too. */
const Reversal = () => global.KhaytInvoiceReversal
  || (typeof require === 'function' ? require('../lib/invoice-reversal.js') : null);
/* ONE ALLOCATOR (#3166 review). Every invoice and quote number is given by MAIN, inside its write
   chain, on the newest book (lib/main/invoice-numbers.js, `hub:numbers`): the same chain the API's
   approve and the customer's link number in, so two invoices can never take one number. This window
   only applies the answer: the number, the job fields and the counters as written (its own copy of the
   counters is never the one a number is drawn from; lib/store-io.js keeps main's on every save).
   With no main at all (a unit test's page), the shared rule runs on this window's copy, as before. */
const NUMBER_COUNTERS = ['invNumNext', 'invNumYear', 'quoteNumNext', 'quoteNumYear', 'invNumPrefix', 'invNumFormat', 'cnNumNext', 'cnNumYear'];
function hasMainNumbers() {
  return typeof window !== 'undefined' && !!(window.hubAPI && typeof window.hubAPI.numbers === 'function');
}
async function numbersFromMain(req) {
  let r = await window.hubAPI.numbers(req);
  // NO BOOK YET (a fresh install, before this window's first save lands): the window's own copy is
  // saved first, then asked once more, so the first job or split on a new computer is numbered (#3178
  // E2E). Only then: a book that EXISTS but cannot be read (store_unreadable) is never saved over.
  if (r && r.ok === false && r.error === 'no_book_yet' && typeof flushSave === 'function') {
    await flushSave();
    r = await window.hubAPI.numbers(req);
  }
  if (!r || !r.ok) { const err = new Error((r && r.error) || 'numbers_failed'); err.result = r; throw err; }
  for (const k of NUMBER_COUNTERS) if (r.counters && r.counters[k] !== undefined) settings[k] = r.counters[k];
  return r;
}
async function nextInvoiceNumber() {
  if (hasMainNumbers()) return (await numbersFromMain({ op: 'invoice', year: new Date().getFullYear() })).number;
  // The book goes in so the counter moves past numbers another computer on
  // this book already issued — settings, where the counter lives, never sync.
  const result = OrderNew().allocateInvoiceNumber(settings, new Date().getFullYear(),
    typeof printLog !== 'undefined' ? printLog : undefined);
  saveAll();
  return result;
}
/** `n` invoice numbers at once, in one write of main's (a split's parts, a batch of recurring orders). */
async function nextInvoiceNumbers(n) {
  const count = Math.max(0, Math.floor(Number(n) || 0));
  if (!count) return [];
  if (hasMainNumbers()) return (await numbersFromMain({ op: 'invoices', count })).numbers.map((x) => x.number);
  const out = [];
  for (let i = 0; i < count; i++) out.push(await nextInvoiceNumber());
  return out;
}
/** The numbers a NEW job is built from, taken from main before the job exists (lib/order-new.js
 *  newOrder `ctx.allocated`). Null without main: newOrder then allocates as before. */
async function allocateForNewJob(asQuote) {
  if (!hasMainNumbers()) return null;
  const year = new Date().getFullYear();
  if (asQuote) return { quoteSeq: (await numbersFromMain({ op: 'quote', year })).seq };
  const r = await numbersFromMain({ op: 'invoice', year });
  return { invoice: { number: r.number, seq4: r.seq4 } };
}
/**
 * THE JOB AS SAVED, NUMBERED ONCE, by main (lib/order-new.js ensureInvoiceNumber on the book on disk):
 * after a quote becomes an order (moved on, approved here, by the customer's link or the API). This
 * window's change is saved first, so main reads the job as it now is. Idempotent: a job that already
 * has a number keeps it, so a re-read that failed, or two paths at once, never give it a second one.
 * Every ask comes through ensureNumberOnDisk, which says whose turn it is.
 */
const _ensuring = new Map();
/**
 * AT LAUNCH, and every few minutes (app-boot.js): every job whose ask for a number failed (marked
 * `pendingNumber`) is asked again, by the computer whose turn it is (lib/order-new.js numberTurn).
 */
/** Does this shop sync between computers, and when did the last completed sync start (renderer/settings.js onSynced)? */
function numberSync() {
  const c = settings.cloud || {};
  let syncedAt = null;
  try { syncedAt = localStorage.getItem(syncedAtKey()); } catch (e) { /* private mode: never confirmed */ }
  return { on: !!(c.enabled && c.shopId), syncedAt };
}
/** A sync went through: the jobs that wait for a number are looked at with what the other computers have. */
async function askClaimedNumbers() {
  if ((typeof printLog !== 'undefined' ? printLog : []).some((o) => o && o.pendingNumber === true)) await sweepUnnumbered({ synced: true });
}
/** Is it this computer's turn to ask for this waiting job's number? Writes its claim, or its date, on the job. */
function takeTurn(order, self) {
  const N = OrderNew(), sync = numberSync(), at = new Date();
  const turn = N.numberTurn(order, self, at.getTime(), sync);
  if (turn === 'claim') N.claimNumber(order, self, at.toISOString(), sync.syncedAt);
  else if (turn === 'date') order.pendingNumberAt = at.toISOString();
  else return { ask: turn === 'ask', wrote: false };
  return { ask: false, wrote: true };
}
/**
 * `synced`: a sync has just gone through. In a shop that syncs, a number is only asked for then: another
 * computer may have given one since this book last heard (Fable, M1). Without `synced` this starts a sync,
 * and onSynced (renderer/settings.js) comes back here.
 */
async function sweepUnnumbered({ synced = false } = {}) {
  if (!hasMainNumbers()) return 0;
  const N = OrderNew();
  if (!N || typeof N.invoiceNumberOwed !== 'function') return 0;
  // ONLY jobs a failed ask marked (pendingNumber), never every job the rule calls owed: the Mac does not
  // number old jobs on open either (Shop+Jobs.swift), and a 2024 job must not take a number from today.
  const waiting = () => (typeof printLog !== 'undefined' ? printLog : []).filter((o) => o && o.id != null && o.pendingNumber === true);
  if (!waiting().length) return 0;
  const self = await adoptSelf();
  const on = numberSync().on;
  let n = 0, changed = false;
  const mine = [];
  for (const o of waiting()) {
    const t1 = takeTurn(o, self);
    if (t1.wrote) changed = true;
    if (t1.ask && (synced || !on)) mine.push(o.id);
  }
  if (changed) saveAll();   // and synced: a claim is asked for after it (onSynced)
  if (on && !synced) syncFirst().catch(() => {});
  for (const id of mine) if (await ensureNumberOnDisk(id, { synced })) n++;
  return n;
}
/**
 * WHAT THE OTHER COMPUTERS HAVE, FIRST: one sync, waited for eight seconds at most. Resolves in any case. A
 * number that comes in later than that meets the one given here (lib/order-new.js keepNumbers).
 */
let _syncingFirst = null;
function syncFirst() {
  const C = typeof window !== 'undefined' ? window.KhaytCloudSync : null;
  if (!C || !C.isOn() || !numberSync().on) return Promise.resolve();
  if (!_syncingFirst) {
    const goes = Promise.resolve().then(async () => {
      const r = await C.flush();
      // One was under way: that one, to its end.
      if (r && r.error === 'in-flight') await new Promise((res) => { let off = null; off = C.onStatus((s) => { if (s !== 'syncing') { res(); if (off) off(); } }); });
    }).catch(() => {});
    _syncingFirst = Promise.race([goes, new Promise((res) => setTimeout(res, 8000))]).finally(() => { _syncingFirst = null; });
  }
  return _syncingFirst;
}
/**
 * PHONE JOBS FROM THE CLOUD (Dev Hub, Dec 18). A job a phone made offline arrives marked `numberOwed`;
 * the merge runs in this window, which never draws a number itself, so each is asked of main, on the
 * book as saved (ensureNumberOnDisk), oldest first. Main numbers only a job owed BY this computer (the
 * marker names it, lib/order-new.js owedTo); another computer's job comes back unnumbered, and nothing
 * is written for it. A LAN phone's jobs are numbered in main's fold.
 */
async function numberArrivedPhoneJobs(ids) {
  if (!hasMainNumbers()) return 0;
  const N = OrderNew();
  if (!N || typeof N.invoiceNumberOwed !== 'function' || typeof N.owedTo !== 'function') return 0;
  const log = typeof printLog !== 'undefined' ? printLog : [];
  const waiting = log.filter((o) => o && o.id != null && N.owedTo(o) != null && N.invoiceNumberOwed(o, settings));
  // ONLY the jobs THIS merge brought in, and only those owed to THIS computer (Dev Hub for Turki,
  // Dec 21). Every waiting job was asked of main before: one owed elsewhere was refused, and after
  // three failed asks marked for the launch sweep, every launch; and a job this computer held waiting
  // while away may meanwhile have been numbered by the computer that stood in for it (adopt).
  const self = await adoptSelf();
  const brought = new Set((Array.isArray(ids) ? ids : []).map((x) => String(x)));
  const owed = self ? waiting.filter((o) => N.owedTo(o) === self && brought.has(String(o.id))).reverse() : [];
  let n = 0;
  for (const o of owed) { if (await ensureNumberOnDisk(o.id, { synced: true })) n++; }
  // The ones another computer is to number: this computer notes when it first saw them (adopt waits
  // a day from then, lib/main/owed-seen.js). Asked here, as they arrive, not only when Settings opens.
  if (waiting.length > n) await adoptSeen();
  return n;
}
/** The job with this id as the window has it now: a merge replaces the rows. */
const rowOf = (id) => (typeof printLog !== 'undefined' ? printLog : []).find((o) => o && String(o.id) === String(id));
/**
 * MAY THIS ASK FOR THE JOB'S NUMBER (Fable M1; Dev Hub Dec 24)? In a shop that syncs, by numberTurn, and only
 * right after a sync (`synced`), or in the act that marked it (`mine`: a store order just paid or imported here,
 * named if it isn't yet). A job nobody marked is marked first, naming nobody. Without sync: yes, by numberTurn.
 */
async function mayAskNumber(key, { mine = false, synced = false }) {
  const self = await adoptSelf();
  const N = OrderNew(), o = rowOf(key);
  if (!o) return true;
  let wrote = false;
  if (!o.pendingNumber) {
    // A phone's job goes by the computer it names (main), and one owed no number gets none there.
    if (!numberSync().on || N.owedTo(o) != null || !N.invoiceNumberOwed(o, settings)) return true;
    wrote = N.markNumberPending(o, new Date().toISOString());
  }
  if (mine && !o.pendingNumberBy && self) { o.pendingNumberBy = self; wrote = true; }
  const turn = takeTurn(o, self);
  if (wrote || turn.wrote) saveAll();
  if (!turn.ask) return false;
  if (mine || synced || !numberSync().on) return true;
  syncFirst().catch(() => {});   // asked for after it (onSynced)
  return false;
}
/**
 * A PERSON WANTS THE INVOICE (print, share, Approve): what the other computers have comes first, if it can; a
 * number already given is taken, else the job is numbered here, whoever's name is on it. Marked meanwhile, so
 * a quit in those seconds leaves nothing unnumbered. The number, when a sync brought one.
 */
async function numberFirstSynced(key) {
  if (!numberSync().on) return null;
  const N = OrderNew(), o = rowOf(key);
  if (!o || N.hasInvoiceNumber(o)) return null;
  if (N.invoiceNumberOwed(o, settings) && N.owedTo(o) == null && N.markNumberPending(o, new Date().toISOString(), knownComputer())) saveAll();
  await syncFirst();
  const now = rowOf(key);
  return now && N.hasInvoiceNumber(now) ? now.invoiceNumber || now.invoiceNum : null;
}
/** `person`: somebody asks for this invoice now; else see mayAskNumber. */
async function ensureNumberOnDisk(orderId, { person = false, mine = false, synced = false } = {}) {
  if (!hasMainNumbers()) return null;
  const key = String(orderId);
  if (_ensuring.has(key)) {
    const got = await _ensuring.get(key);
    if (got || !person) return got;      // an ask that wasn't this computer's turn: the person's own now
    if (_ensuring.has(key)) return _ensuring.get(key);
  }
  const run = (async () => {
    try {
      if (person) { const had = await numberFirstSynced(key); if (had) return had; }
      else if (!(await mayAskNumber(key, { mine, synced }))) return null;
      if (typeof flushSave === 'function') await flushSave();
      // A FAILED ASK IS ASKED AGAIN (#3178 review 6): three tries a moment apart; still failing, the job
      // is left for the launch sweep (sweepUnnumbered), never silently unnumbered for good.
      let r = null, lastErr = null;
      for (let attempt = 0; attempt < 3 && !r; attempt++) {
        if (attempt) await new Promise((res) => setTimeout(res, 400 * attempt));
        try { r = await numbersFromMain({ op: 'ensure', orderId: key, ...(person ? { person: true } : {}) }); } catch (e) { lastErr = e; }
      }
      if (!r) {
        // Still failing: MARKED, so the launch sweep numbers this job, and only jobs so marked (#3178
        // re-check 2: a sweep of every job "owed" one gave today's numbers to old and archived jobs).
        const o = (typeof printLog !== 'undefined' ? printLog : []).find((x) => x && String(x.id) === key);
        if (o && OrderNew().markNumberPending(o, new Date().toISOString(), knownComputer())) saveAll();
        throw lastErr || new Error('numbers_failed');
      }
      if (r.held) return null;   // another computer is giving it
      const order = (typeof printLog !== 'undefined' ? printLog : []).find((o) => o && String(o.id) === key);
      if (order && order.pendingNumber) OrderNew().clearNumberPending(order);   // asked and answered: unmarked
      // A phone job, numbered: main's flag with it, or this window's save would drop it and the paper
      // would print the phone's id again (lib/invoice-document.js documentNumber).
      if (order && order.numberOwed && r.number) {
        delete order.numberOwed;
        if (r.fields && r.fields.numberedOnArrival === true) order.numberedOnArrival = true;
        saveAll();
      }
      if (order && r.number && !(order.invoiceNumber || order.invoiceNum)) {
        for (const [k, v] of Object.entries(r.fields || {})) if (v !== undefined && order[k] === undefined) order[k] = v;
        // Its first number: main's issue stamp, whole. Filling the gaps only kept an early stamp this
        // copy carried, and the save below wrote it back over main's (#3251 review).
        OrderNew().takeIssueStamp(order, r.fields);
        order.invoiceNum = r.number;
        order.invoiceNumber = r.number;
        saveAll();
        if (typeof renderLogs === 'function') renderLogs();
        if (typeof renderKanban === 'function') renderKanban();
      }
      // Its invoice was held for this number: it goes to the accounts now.
      if (order && r.number && typeof pushReleased === 'function') pushReleased(order);
      return r.number || null;
    } catch (e) {
      console.warn('[numbers] could not number', key, e && e.message);
      return null;
    } finally {
      _ensuring.delete(key);
    }
  })();
  _ensuring.set(key, run);
  return run;
}
/* A quote that leaves the quote column for anything but cancelled is an order,
   and an order's invoice carries a number. Only the Approve button and the LAN
   path used to give it one: a quote dragged to Pending, or moved from the Job
   menu or the batch bar, kept no number and its invoice printed the quote's id.
   A number already there (either spelling) is kept, so calling it again never
   uses up a second one. Returns true when it took a new number. */
/**
 * The moment an invoice is issued (its number given): stamp what it says about the buyer and its
 * kind on the job (lib/invoice-document.js stampInvoiceParty), so a reprint prints what was issued.
 */
/**
 * A PHONE JOB STILL WAITING FOR ITS NUMBER IS NOT INVOICED (Fable, #3493 review). A job a phone made
 * offline is numbered by the computer it names (lib/order-new.js owedTo); one that reaches this computer
 * through the cloud before that computer has numbered it would print under its long id, with a ZATCA QR.
 * The Mac (Shop+Jobs.swift invoiceNumbering, `.notIssued`) and the phone refuse it; so does this. It is
 * asked of main first, as the Mac asks issueInvoiceNumberIfOwed: main numbers it only when this computer
 * is the one named. Still owed, it is refused in the Mac's words. True when refused.
 * Any other job marked as waiting for its number (`pendingNumber`) is numbered here first, on the same terms.
 */
function invoiceWaitsForNumber(order) {
  const N = OrderNew();
  return !!order && !!N && typeof N.owedTo === 'function' && typeof N.invoiceNumberOwed === 'function'
    && (N.owedTo(order) != null || order.pendingNumber === true) && N.invoiceNumberOwed(order, settings);
}
async function refuseInvoiceWithoutNumber(order, { quiet = false } = {}) {
  if (!invoiceWaitsForNumber(order)) return false;
  try { await ensureNumberOnDisk(order.id, { person: true }); } catch (_) { /* left owed: refused below */ }
  const now = (typeof printLog !== 'undefined' ? printLog : []).find((o) => o && o.id === order.id) || order;
  if (!invoiceWaitsForNumber(now)) return false;
  if (!quiet && typeof toast === 'function') toast(t('inv.not_issued'), 'warning');
  return true;
}

/**
 * A job whose price nobody has set (lib/part-from-print-file.js priceNeeded) sends no invoice, link or
 * quote: true when refused, and the shop is told which parts have no cost.
 */
function refuseWithoutPrice(order, { quiet = false } = {}) {
  const needed = typeof KhaytPartFromPrintFile !== 'undefined' ? KhaytPartFromPrintFile.priceNeeded(order) : null;
  if (!needed) return false;
  if (!quiet && typeof toast === 'function') toast(priceNeededText(order, needed), 'warning', 9000);
  return true;
}

/**
 * May this ask the customer for money (lib/order-payment.js storePaymentAnswer)? Refused is said; `ask` puts the
 * question with `amount()`, the text of what would be asked for. True to go on. `quiet`: nobody is there to
 * answer, so only a plain yes goes on.
 */
async function storeLetsAsk(order, act, amount, { quiet = false } = {}) {
  const a = typeof KhaytOrderPayment !== 'undefined' ? KhaytOrderPayment.storePaymentAnswer(order, act) : null;
  if (!a || a.answer === 'allow') return true;
  if (quiet) return false;
  if (a.answer === 'refuse') { toast(t(a.key), 'warning', 9000); return false; }
  return confirmModal(t(a.key, { amount: amount() }), { okText: t('store.ask_go'), focusCancel: true });
}
/** All that is owed on the job, as text in its currency. */
const owedText = (order) => fmtMoneyIn(typeof orderOwedRaw === 'function' ? orderOwedRaw(order) : +order.price || 0, orderCurrency(order));

function priceNeededText(order, needed) {
  const project = order.project || jobRef(order);
  return needed.parts.length ? t('job.price_to_set', { project, parts: needed.parts.join(', ') }) : t('job.price_to_set_bare', { project });
}

function stampIssuedInvoice(order) {
  if (!order) return;
  // lib/order-new.js stampIssued: the buyer only from a customer FOUND, never an empty one that would
  // hide the customer's numbers for good (#3251 review); the kind, the tax and the seller either way.
  OrderNew().stampIssued(order, typeof settings !== 'undefined' ? settings : {}, typeof clients !== 'undefined' ? clients : []);
}

/**
 * Its FIRST number was just given here: what the job carried is not what was issued (a stamp is only
 * ever right on a numbered job), so it is dropped and stamped now (lib/order-new.js stampNewlyIssued).
 */
function stampNewlyIssuedInvoice(order) {
  if (!order) return;
  OrderNew().stampNewlyIssued(order, typeof settings !== 'undefined' ? settings : {}, typeof clients !== 'undefined' ? clients : []);
}

/** `auto`: Khayt moves the job itself (a customer's answer online), which every open computer of the shop does. */
function ensureOrderInvoiceNumber(order, newStatus, { auto = false } = {}) {
  if (!order || order.status !== 'quote' || newStatus === 'quote' || newStatus === 'cancelled') return false;
  const had = order.invoiceNum || order.invoiceNumber;
  if (had) {
    order.invoiceNum = had;
    order.invoiceNumber = had;
    return false;
  }
  // Numbered by main once this move is saved (ensureNumberOnDisk). Without main, here, as before.
  if (hasMainNumbers()) {
    // One computer gives it: named by nobody, claimed, asked for after a sync.
    const waits = auto && numberSync().on && OrderNew().markNumberPending(order, new Date().toISOString());
    Promise.resolve().then(() => (waits ? sweepUnnumbered() : ensureNumberOnDisk(order.id, { person: !auto })));
    return true;
  }
  order.invoiceNum = OrderNew().allocateInvoiceNumber(settings, new Date().getFullYear(), typeof printLog !== 'undefined' ? printLog : undefined);
  order.invoiceNumber = order.invoiceNum;
  stampNewlyIssuedInvoice(order);
  return true;
}
/* Separate quote sequence so two quotes never collide on id (Bug A).
   Quotes intentionally do NOT advance the invoice counter, but they still
   need their own monotonic number or back-to-back quotes share an id. */
async function nextQuoteSeq() {
  if (hasMainNumbers()) return (await numbersFromMain({ op: 'quote', year: new Date().getFullYear() })).seq;
  // lib/order-new.js `allocateQuoteSeq` — the rule the Mac numbers quotes with,
  // reading the book so a quote number another computer used is skipped.
  const seq4 = OrderNew().allocateQuoteSeq(settings, new Date().getFullYear(),
    typeof printLog !== 'undefined' ? printLog : undefined);
  saveAll();
  return seq4;
}

/* --- extracted 6543-6682 --- */
function generateClientStatement(clientId, range) {
  const c = clients.find(x => x.id === clientId);
  if (!c) return;
  // FOR A DATE RANGE (Dec 3 review, item 17; Figma 221:151): asked first, then printed. The
  // statement is lib/shop-documents.js (statementLedger), which the Mac app prints as well: a
  // dated ledger in the shop's BASE currency opening on the balance brought forward.
  if (!range) { openStatementRange(c); return; }
  const area = $('#invoice-print-area');
  area.innerHTML = KhaytShopDocuments.clientStatementHtml(c, printLog, Object.assign(shopDocumentContext(null), { range }));
  setTimeout(() => window.print(), 80);
}

/** "Statement · <customer>": This month / Last 3 months / This year / All time, or From and To. */
function openStatementRange(c) {
  const today = localDateStr();
  const SD = KhaytShopDocuments;
  const presets = [['month', 'cl.stmt_this_month'], ['3m', 'cl.stmt_last_3m'], ['year', 'cl.stmt_this_year'], ['all', 'cl.stmt_all_time']];
  const start = SD.statementRangeFor('3m', today);
  openFormModal({
    title: t('cl.stmt_range_title', { name: localName(c) || c.id }),
    saveLabel: t('cl.stmt_print'),
    bodyHtml: `
      <div class="stmt-presets" role="group" aria-label="${escapeHtml(t('cl.stmt_period'))}">
        ${presets.map(([k, label]) => `<button type="button" class="chip${k === '3m' ? ' is-on' : ''}" data-stmt-preset="${k}" aria-pressed="${k === '3m'}">${escapeHtml(t(label))}</button>`).join('')}
      </div>
      <div class="row gap8" style="margin-top:10px; align-items:end;">
        <div><label for="stmtFrom">${escapeHtml(t('cl.stmt_from'))}</label><input type="date" id="stmtFrom" value="${escapeHtml(start.from || '')}"></div>
        <div><label for="stmtTo">${escapeHtml(t('cl.stmt_to'))}</label><input type="date" id="stmtTo" value="${escapeHtml(start.to || today)}"></div>
      </div>
      <p class="stmt-range-hint">${escapeHtml(t('cl.stmt_range_hint'))}</p>`,
    onMount(modal) {
      modal.addEventListener('click', (e) => {
        const b = e.target.closest('[data-stmt-preset]');
        if (!b) return;
        const r = SD.statementRangeFor(b.dataset.stmtPreset, today);
        modal.querySelector('#stmtFrom').value = r.from || '';
        modal.querySelector('#stmtTo').value = r.to || '';
        modal.querySelectorAll('[data-stmt-preset]').forEach((x) => { x.classList.toggle('is-on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
      });
    },
    onSave(modal) {
      const from = modal.querySelector('#stmtFrom').value || '';
      const to = modal.querySelector('#stmtTo').value || '';
      if (from && to && from > to) { toast(t('cl.stmt_bad_range'), 'warning'); return false; }
      setTimeout(() => generateClientStatement(c.id, { from, to }), 0);
      return true;
    },
  });
}

/* ============================================================
   Export all invoices for a client — renders each sequentially
   into the print area then triggers the system print dialog once,
   which the user can save as a single multi-page PDF.
   ============================================================ */
async function exportClientInvoices(clientId) {
  const c = clients.find(x => x.id === clientId);
  if (!c) return;
  const orders = KhaytShopDocuments.invoicesToExport(clientId, printLog, KhaytOrderStatus.isFinished);
  if (orders.length === 0) {
    toast(t('cl.no_invoices'), 'info');
    return;
  }
  toast(t('cl.exporting_invoices', { n: orders.length }), 'info', 2000);

  // If hubAPI.exportPDF exists, export each invoice as a separate file
  if (window.hubAPI?.exportPDF) {
    // Track failures instead of swallowing them: "30 invoices exported" when 29 landed
    // sends the owner to their accountant a document short, with no way to tell which.
    const failedIds = [];
    for (let i = 0; i < orders.length; i++) {
      if (await renderInvoiceForOrder(orders[i], { quiet: true }) === false) { failedIds.push(orders[i].id); continue; }
      await new Promise(r => setTimeout(r, 60));
      try {
        const r = await window.hubAPI.exportPDF({ filename: `${orders[i].id}.pdf`, askWhere: i === 0, openAfter: false });
        if (r && r.ok === false && !r.canceled) failedIds.push(orders[i].id);
      } catch (e) {
        console.error('exportPDF failed for', orders[i].id, e);
        failedIds.push(orders[i].id);
      }
    }
    if (failedIds.length) {
      toast('⚠ ' + (t('cl.invoices_exported_partial', {
        n: String(orders.length - failedIds.length), total: String(orders.length), ids: failedIds.join(', '),
      }) || `Exported ${orders.length - failedIds.length} of ${orders.length} — failed: ${failedIds.join(', ')}`), 'error', 9000);
    } else {
      toast(t('cl.invoices_exported', { n: orders.length }), 'success', 4000);
    }
    return;
  }

  // Fallback: render all invoices concatenated into print area, print once
  const area = $('#invoice-print-area');
  area.innerHTML = '';
  const pages = [];
  for (const order of orders) {
    if (await renderInvoiceForOrder(order, { quiet: true }) === false) continue;
    pages.push(area.innerHTML);
    area.innerHTML = '';
  }
  area.innerHTML = pages.join('<div style="page-break-after:always;"></div>');
  setTimeout(() => window.print(), 100);
}

/* --- extracted 7267-7296 --- */
function approveQuote(orderId) {
  const order = printLog.find(o => o.id === orderId);
  // Only a quote is approved: a repeat (a double click, a stale button) on
  // a job that already moved on changes nothing.
  if (!order || order.status !== 'quote' || refuseWithoutPrice(order)) return;
  order.status = 'pending';
  order.quoteAcceptedAt = localDateStr();
  // Numbered by main once this approval is saved (ensureNumberOnDisk, #3166 review); without main, here.
  if (!OrderNew().hasInvoiceNumber(order)) {
    if (hasMainNumbers()) Promise.resolve().then(() => ensureNumberOnDisk(order.id, { person: true }));
    else {
      order.invoiceNum = OrderNew().allocateInvoiceNumber(settings, new Date().getFullYear(), typeof printLog !== 'undefined' ? printLog : undefined);
      order.invoiceNumber = order.invoiceNum;
      stampNewlyIssuedInvoice(order);
    }
  }
  if (!order.statusHistory) order.statusHistory = [];
  order.statusHistory.push({ status: 'pending', at: new Date().toISOString() });
  if (order.statusHistory.length > 200) order.statusHistory = order.statusHistory.slice(-200);
  saveAll();
  renderKanban(); renderLogs(); renderDashboard();
  toast(t('quote.approved'), 'success');
}

async function rejectQuote(orderId) {
  // Rejecting a quote deletes it, so it answers to the delete rule: a quote
  // that already took a deposit (or was numbered) is cancelled instead.
  const order = printLog.find(o => o.id === orderId);
  const R = (typeof KhaytRecordDelete !== 'undefined') ? KhaytRecordDelete : null;
  if (!order || !R) return;
  const verdict = R.canDeleteOrder(order);
  if (!verdict.ok) {
    if (verdict.reason === 'carried') { toast(t('pav.carry_remove_first'), 'warning', 7000); return; }
    const cancel = await confirmModal(
      t(verdict.reason === 'paid' ? 'oe.delete_refused_paid' : 'oe.delete_refused_invoiced', { id: orderId }),
      { okText: t('oe.cancel_job') },
    );
    if (cancel) updateStatus(orderId, 'cancelled');
    return;
  }
  const ok = await confirmModal(t('quote.reject_q'), { danger: true });
  if (!ok) return;
  const kept = await answersBeforeDelete([order]);
  if (kept.size) { saidKept(kept, true); return; }
  // The same delete as deleteLog: the quote goes, and anything booked to it
  // (an expense, time, waste) stays with its link cleared; Undo relinks it.
  const out = R.deleteOrders({ printLog, inventory, expenses, wasteLog, timeEntries, loyaltyLedger }, [orderId]);
  if (!out.deleted.length) return;
  ({ printLog, inventory, expenses, wasteLog, timeEntries, loyaltyLedger } = out.book);
  saveAll();
  takeDownDeletedPages(out.deleted.map((d) => d.order));
  renderKanban(); renderLogs();
  toast(t('quote.rejected'), 'success', 5000, {
    undo: () => {
      const pages = unpublishRestored(out.deleted);
      const back = R.restoreOrders({ printLog, inventory, expenses, wasteLog, timeEntries, loyaltyLedger }, out.deleted);
      ({ printLog, inventory, expenses, wasteLog, timeEntries, loyaltyLedger } = back);
      saveAll(); renderKanban(); renderLogs();
      saidUnpublished(pages);
    },
  });
}

/* --- extracted 9895-10012 --- */
function renderInvoiceNumberingSection() {
  const el = $('#invNumSection');
  if (!el) return;
  el.innerHTML = `
    <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-top:10px;">
      <div>
        <label style="margin-top:0;">${escapeHtml(t('set.inv_num_prefix'))}</label>
        <input type="text" id="invNumPrefix" value="${escapeHtml(settings.invNumPrefix || 'INV')}" placeholder="INV" maxlength="10">
      </div>
      <div>
        <label style="margin-top:0;">${escapeHtml(t('set.inv_num_next'))}</label>
        <input type="number" id="invNumNext" value="${settings.invNumNext || 1}" min="1" step="1">
      </div>
    </div>
    <div style="margin-top:10px;">
      <label style="margin-top:0;">Format</label>
      <select id="invNumFormat">
        <option value="{prefix}-{year}-{seq4}" ${(settings.invNumFormat || '') === '{prefix}-{year}-{seq4}' ? 'selected' : ''}>{prefix}-{year}-{seq4} (e.g. INV-2026-0001)</option>
        <option value="{prefix}-{seq4}" ${settings.invNumFormat === '{prefix}-{seq4}' ? 'selected' : ''}>{prefix}-{seq4} (e.g. INV-0001)</option>
      </select>
    </div>
    <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:10px;">
      <button class="btn small primary" id="btnSaveInvNum">${escapeHtml(t('common.save'))}</button>
      <button class="btn small ghost" id="btnInvNumReset">${escapeHtml(t('set.inv_num_reset'))}</button>
      <button class="btn small ghost" id="btnInvNumDetectGaps">${escapeHtml(t('set.inv_num_detect_gaps'))}</button>
    </div>
    <div id="invNumGapsResult" style="margin-top:8px; font-size:12.5px;"></div>
    <div id="invAdoptBlock"></div>
    <div id="invVoidedBlock"></div>`;
  renderAdoptBlock();
  renderVoidedBlock();

  // lib/settings-edit.js `invoiceNumbering` / `invoiceNumberGaps`: the Mac's
  // numbering section sets and audits the counter through the same rules.
  // The counter is MAIN's (#3166 review): the form is applied inside its write chain, so a number main
  // gives a moment later reads it, and this window only takes the result.
  const numbering = async (form) => {
    if (typeof hasMainNumbers === 'function' && hasMainNumbers()) {
      await numbersFromMain({ op: 'numbering', form, year: new Date().getFullYear() });
      return;
    }
    const next = KhaytSettingsEdit.invoiceNumbering(settings, form, { year: new Date().getFullYear() });
    for (const k of ['invNumPrefix', 'invNumNext', 'invNumFormat', 'invNumYear']) {
      if (next[k] !== undefined) settings[k] = next[k];
    }
  };
  el.querySelector('#btnSaveInvNum').addEventListener('click', async () => {
    await numbering({
      prefix: el.querySelector('#invNumPrefix').value,
      next: el.querySelector('#invNumNext').value,
      format: el.querySelector('#invNumFormat').value,
    });
    saveAll();
    toast(t('set.saved'), 'success');
  });
  el.querySelector('#btnInvNumReset').addEventListener('click', async () => {
    await numbering({ reset: true });
    saveAll();
    el.querySelector('#invNumNext').value = '1';
    toast(t('set.inv_num_reset'), 'success');
  });
  el.querySelector('#btnInvNumDetectGaps').addEventListener('click', () => {
    const gaps = KhaytSettingsEdit.invoiceNumberGaps(printLog);
    const res = el.querySelector('#invNumGapsResult');
    // A gap that is a number VOIDED as a duplicate (lib/order-new.js voidedNumbersIn) says so, and
    // whether the owner has OK'd it (Fable M6 on #3520).
    const N = OrderNew();
    const voided = new Map();
    for (const v of (N && typeof N.voidedNumbersIn === 'function' ? N.voidedNumbersIn(printLog) : [])) {
      const m = /(\d+)$/.exec(v.number);
      if (m) voided.set(parseInt(m[1], 10), v);
    }
    const label = (g) => {
      const v = voided.get(g);
      return v ? `${g} (${t(v.ok ? 'inv.twice_gap_ok' : 'inv.twice_gap_waiting', { kept: v.kept })})` : String(g);
    };
    if (res) {
      res.textContent = gaps.length === 0
        ? t('set.inv_num_no_gaps')
        : t('set.inv_num_gaps_found', { n: gaps.length }) + ': ' + gaps.slice(0, 20).map(label).join(', ');
      res.style.color = gaps.length === 0 ? 'var(--success)' : 'var(--warning)';
    }
  });
}

/* ============================================================
   ONE JOB, TWO NUMBERS (Dev Hub for Turki, Dec 21). Two computers each numbered a phone job (one
   stood in for the other, which came back): the first issued stands, the other is voided on the job
   (lib/order-new.js keepNumbers), never given again, so it shows as a gap. Each waits here for the
   owner's OK (voidedToCheck / okVoided). Settings/edit only.
   ============================================================ */
/** Where a voided number had already gone, and that it is to be corrected there; '' when it went nowhere. */
function voidedSentText(r) {
  return [r.accounts ? t('inv.twice_sent_accounts', { other: r.number }) : '', r.zatca ? t('inv.twice_sent_zatca', { other: r.number }) : ''].filter(Boolean).join(' ');
}
/** What is said when a merge settled two numbers on one job: which stands. `ids`: the jobs it touched. */
function numberedTwiceText(ids) {
  const N = OrderNew();
  const rows = N && typeof N.voidedToCheck === 'function' ? N.voidedToCheck(typeof printLog !== 'undefined' ? printLog : []).filter((r) => ids.has(String(r.id))) : [];
  if (!rows.length) return '';
  const first = rows.length === 1 ? t('inv.twice_toast', { number: rows[0].kept, other: rows[0].number })
    : t('inv.twice_toast_many', { n: new Set(rows.map((r) => String(r.id))).size, where: t('set.inv_num_title') });
  return [first, ...rows.map(voidedSentText).filter(Boolean).slice(0, 3), rows.length === 1 ? t('inv.twice_paper', { other: rows[0].number }) : ''].filter(Boolean).join(' ');
}
function renderVoidedBlock() {
  const host = typeof document !== 'undefined' ? document.querySelector('#invVoidedBlock') : null;
  if (!host) return;
  const N = OrderNew();
  const rows = N && typeof N.voidedToCheck === 'function' ? N.voidedToCheck(typeof printLog !== 'undefined' ? printLog : []) : [];
  if (!rows.length) { host.innerHTML = ''; return; }
  const refused = adoptRefusal();
  const html = (globalThis.KhaytHtml || require('../lib/html-tag.js')).html;
  // The adopt block's look (renderer/css/invoice-adopt.css): the same section, the same rows.
  const rowHtml = rows.map((r, i) => {
    const btn = !refused ? html`<button class="btn small ghost" data-act="inv-voided-ok" data-i="${String(i)}">${t('inv.twice_ok')}</button>` : '';
    return html`<div class="inv-adopt-row"><div class="inv-adopt-what"><div class="inv-adopt-name">${t('inv.twice_row', { kept: r.kept, number: r.number })}</div><div class="inv-adopt-sub">${[voidedSentText(r), t('inv.twice_paper', { other: r.number })].filter(Boolean).join(' ')}</div></div>${btn}</div>`;
  });
  host.innerHTML = html`
    <div class="inv-adopt">
      <h4 class="inv-adopt-title">${t('inv.twice_title')}</h4>
      <p class="inv-adopt-intro">${t('inv.twice_hint')}</p>
      ${rowHtml}
      ${refused ? html`<p class="inv-adopt-refused">${refused}</p>` : ''}
    </div>`;
  host.querySelectorAll('[data-act="inv-voided-ok"]').forEach((b) => b.addEventListener('click', () => {
    if (adoptRefusal() != null) return;
    const r = rows[Number(b.dataset.i)];
    const order = r && printLog.find((o) => o && String(o.id) === String(r.id));
    if (order && N.okVoided(order, r.number)) { saveAll(); renderVoidedBlock(); }
  }));
}

/* ============================================================
   PHONE JOBS WAITING FOR A NUMBER, NUMBERED HERE INSTEAD (adopt; Dev Hub for Turki, Dec 20,
   Figma 396-151). A job a phone made offline waits for the computer it names; when that computer
   is no longer used, the shop may number them here. The rule (which jobs, a day's wait, oldest
   first, the computer's name) is lib/order-new.js adoptable / adopt, held to
   test/fixtures/order-adopt-vectors.json; main gives the numbers in its write (op 'adopt').
   Settings/edit only: it spends this computer's counter on another computer's jobs.
   ============================================================ */
let _adoptSelf;            // this computer's id (hub:linked-computer), asked once
let _adoptLine = null;     // { kind: 'good' | 'bad', text } after a run, until the next one
let _adoptBusy = false;
/** The shop's linked folders, whose entries name each computer (the label in the list and the ask). */
function adoptLinked() {
  const lib = settings && settings.printLibrary;
  return lib && typeof lib === 'object' && Array.isArray(lib.linked) ? lib.linked : [];
}
/** This computer's first sight of each job waiting on another (main, hub:owed-seen); {} when not known. */
async function adoptSeen() {
  try {
    const r = window.hubAPI && typeof window.hubAPI.owedSeen === 'function' ? await window.hubAPI.owedSeen() : null;
    return r && r.ok && r.seen && typeof r.seen === 'object' ? r.seen : {};
  } catch (_) { return {}; }
}
/** This computer's id, when it has been asked for (app-boot.js asks at launch). */
function knownComputer() { return _adoptSelf || undefined; }
async function adoptSelf() {
  if (_adoptSelf !== undefined) return _adoptSelf;
  try {
    const r = window.hubAPI && typeof window.hubAPI.linkedComputer === 'function' ? await window.hubAPI.linkedComputer() : null;
    if (r && typeof r.id === 'string' && r.id) _adoptSelf = r.id;
  } catch (_) { /* asked again the next time: a failed look is not remembered (Fable M2) */ }
  return _adoptSelf || null;
}
/** Why this operator may not number them here, in the Mac's words; null when they may. */
function adoptRefusal() {
  if (typeof operatorCan !== 'function' || operatorCan('settings', 'edit')) return null;
  return t(settings.operatorLockEnabled && !settings.activeOperatorId ? 'plib.lock_sign_in_first' : 'plib.lock_not_allowed');
}
function adoptName(row) {
  return row.label || t('inv.adopt_unknown', { id: String(row.computer).slice(0, 6) });
}
/** The numbers these jobs would be given now: the rule run on a copy, for the ask to name. */
function adoptPreview(row, self, seen) {
  const book = JSON.parse(JSON.stringify({ settings, printLog, clients }));
  return OrderNew().adopt(book, self, row.computer, row.ready, new Date().getFullYear(), new Date(), seen).map((g) => g.number);
}
function adoptRange(numbers) {
  if (!numbers.length) return '';
  return numbers.length === 1 ? numbers[0] : t('inv.adopt_range', { first: numbers[0], last: numbers[numbers.length - 1] });
}
async function renderAdoptBlock() {
  const host = typeof document !== 'undefined' ? document.querySelector('#invAdoptBlock') : null;
  if (!host) return;
  const N = OrderNew();
  const self = await adoptSelf();
  if (!N || typeof N.adoptable !== 'function' || !self || !hasMainNumbers()) { host.innerHTML = ''; return; }
  const rows = N.adoptable({ settings, printLog }, self, new Date(), await adoptSeen(), adoptLinked());
  if (!rows.length && !_adoptLine) { host.innerHTML = ''; return; }
  const refused = adoptRefusal();
  const html = (globalThis.KhaytHtml || require('../lib/html-tag.js')).html;
  const line = _adoptLine
    ? html`<p class="inv-adopt-line ${_adoptLine.kind === 'good' ? 'is-good' : 'is-bad'}" role="status">${_adoptLine.text}</p>` : '';
  const rowHtml = rows.map((row) => {
    const since = row.since ? t('inv.adopt_since', { date: formatPrintDate(row.since.slice(0, 10)) }) : '';
    const young = row.waiting - row.ready.length;
    const sub = [t('inv.adopt_jobs', { n: String(row.waiting) }), since, young > 0 ? t('inv.adopt_young', { n: String(young) }) : '']
      .filter(Boolean).join(' · ');
    const btn = !refused && row.ready.length
      ? html`<button class="btn small ghost" data-act="inv-adopt" data-computer="${row.computer}" ${_adoptBusy ? 'disabled' : ''}>${t('inv.adopt_btn')}</button>` : '';
    return html`<div class="inv-adopt-row"><div class="inv-adopt-what"><div class="inv-adopt-name">${adoptName(row)}</div><div class="inv-adopt-sub">${sub}</div></div>${btn}</div>`;
  });
  host.innerHTML = html`
    <div class="inv-adopt">
      <h4 class="inv-adopt-title">${t('inv.adopt_title')}</h4>
      ${rows.length ? html`<p class="inv-adopt-intro">${t('inv.adopt_intro')}</p>` : ''}
      ${line}
      ${rowHtml}
      ${refused && rows.length ? html`<p class="inv-adopt-refused">${refused}</p>` : ''}
      ${!refused && rows.some((r) => r.ready.length) ? html`<p class="inv-adopt-hint">${t('inv.adopt_hint')}</p>` : ''}
    </div>`;
  host.querySelectorAll('[data-act="inv-adopt"]').forEach((b) => b.addEventListener('click', () => adoptFrom(b.dataset.computer)));
}
/**
 * Ask, then have main number that computer's waiting jobs here. Returns how many were numbered.
 * The ask names the numbers; main gives exactly those or refuses (`changed`: a number was taken, a
 * job changed, meanwhile), and then the shop is asked again with the numbers as they are now.
 */
async function adoptFrom(computer) {
  if (_adoptBusy) return 0;
  const refused = adoptRefusal();
  if (refused) { _adoptLine = { kind: 'bad', text: refused }; await renderAdoptBlock(); return 0; }
  const self = await adoptSelf();
  const N = OrderNew();
  if (!self || !N) { await renderAdoptBlock(); return 0; }
  _adoptBusy = true;
  let given = [];
  let asked = false;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const seen = await adoptSeen();
      const row = N.adoptable({ settings, printLog }, self, new Date(), seen, adoptLinked()).find((r) => r.computer === computer);
      if (!row || !row.ready.length) { _adoptLine = asked ? { kind: 'bad', text: t('inv.adopt_none') } : _adoptLine; break; }
      const name = adoptName(row);
      const numbers = adoptPreview(row, self, seen);
      if (!numbers.length) { _adoptLine = { kind: 'bad', text: t('inv.adopt_none') }; break; }
      const message = t('inv.adopt_ask_body', { n: String(numbers.length), computer: name, numbers: adoptRange(numbers) })
        + '\n\n' + t('inv.adopt_ask_warn', { computer: name });
      const yes = await confirmModal(message, { title: t('inv.adopt_ask_title'), okText: t('inv.adopt_ok'), focusCancel: true });
      if (!yes) break;
      asked = true;
      if (typeof flushSave === 'function') await flushSave();
      let r;
      try {
        r = await numbersFromMain({ op: 'adopt', computer: row.computer, ids: row.ready.slice(), expect: numbers });
      } catch (e) {
        if (e && e.result && e.result.error === 'changed') continue;   // asked again, with the numbers now
        throw e;
      }
      given = Array.isArray(r.given) ? r.given : [];
      for (const g of given) {
        const order = printLog.find((o) => o && String(o.id) === String(g.id));
        if (!order || !g.number || order.invoiceNumber || order.invoiceNum) continue;
        for (const [k, v] of Object.entries(g.fields || {})) if (v !== undefined && order[k] === undefined) order[k] = v;
        OrderNew().takeIssueStamp(order, g.fields);
        order.invoiceNum = g.number;
        order.invoiceNumber = g.number;
        delete order.numberOwed;
        if (order.pendingNumber) OrderNew().clearNumberPending(order);
      }
      _adoptLine = given.length
        ? { kind: 'good', text: t('inv.adopt_done', { n: String(given.length), numbers: adoptRange(given.map((g) => g.number)) }) }
        : { kind: 'bad', text: t('inv.adopt_none') };
      if (given.length) {
        saveAll();
        if (typeof renderLogs === 'function') renderLogs();
        if (typeof renderKanban === 'function') renderKanban();
      }
      break;
    }
  } catch (e) {
    console.warn('[numbers] adopt failed', e && e.message);
    _adoptLine = { kind: 'bad', text: t('inv.adopt_failed') };
  } finally {
    _adoptBusy = false;
  }
  await renderAdoptBlock();
  return given.length;
}

/* ============================================================
   Feature 8: Quote revision history
   ============================================================ */
function reviseQuote(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order || order.status !== 'quote') return;
  // Snapshot current state — lib/quote-revision.js, the rule the Mac app
  // revises a quote by, so both keep the same quoteRevisions[] / quoteVersion.
  KhaytQuoteRevision.revise(order, Date.now());
  saveAll();
  // Open order editor so operator can revise
  // The revised quote opens for editing on the job sheet (the old editor is retiring).
  if (typeof openJobSheet === 'function') openJobSheet(orderId);
}

function openQuoteRevisionsModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const revisions = order.quoteRevisions || [];

  const revsHtml = revisions.length === 0
    ? `<p style="color:var(--text-muted); font-size:13px;">${escapeHtml(t('ord.quote_rev_empty'))}</p>`
    : `<div class="table-wrap"><table>
        <thead><tr>
          <th>${escapeHtml(t('ord.quote_version'))}</th>
          <th>${escapeHtml(t('ord.quote_rev_date'))}</th>
          <th>${escapeHtml(t('ord.quote_rev_price'))}</th>
          <th>Parts</th>
          <th>Notes</th>
        </tr></thead>
        <tbody>
          ${KhaytQuoteRevision.history(order).map(rev => `<tr>
            <td><strong>v${rev.version}</strong></td>
            <td style="font-size:11.5px;">${new Date(rev.snapshotAt).toLocaleDateString(localeTag())}</td>
            <td>${fmtPrice(rev.price)}</td>
            <td style="font-size:11.5px;">${(rev.parts || []).length} parts</td>
            <td style="font-size:11.5px; max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(rev.notes || '—')}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>`;

  openFormModal({
    title: `📋 ${t('ord.quote_revisions')} — ${escapeHtml(order.project || jobRef(order))} (${t('ord.quote_version', { n: order.quoteVersion || 1 })})`,
    noSave: true,
    bodyHtml: revsHtml,
  });
}

/* --- extracted 10062-10277 --- */
/**
 * A quote reached its customer: stamp `quoteSharedAt` (now, ISO). The shared
 * next-step rule (lib/order-next-step.js) reads it as "sent" — NOT
 * `quoteSentAt`, which order-new.js writes the moment a quote is created.
 * Called from every place the desktop shares a quote: the quote link sheets
 * (copy, WhatsApp), the quote's PDF (export, WhatsApp) and a follow-up. Only a
 * job that is still a quote is stamped; each share moves it to the latest.
 */
function markQuoteShared(order) {
  if (!order || order.status !== 'quote') return false;
  order.quoteSharedAt = new Date().toISOString();
  if (typeof saveAll === 'function') saveAll();
  return true;
}

async function exportInvoicePDF(orderId, { askWhere = true, openAfter = true, quiet = false } = {}) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return null;
  const btn = document.querySelector(`[data-act="inv-pdf"][data-id="${orderId}"]`);
  if (btn) { btn.disabled = true; btn.textContent = '⏳'; }
  try {
    // Render invoice into print area, then call printToPDF via IPC (refused: a phone job not yet numbered)
    if (await renderInvoiceForOrder(order, { quiet }) === false) return null;
    await new Promise(r => setTimeout(r, 60)); // let layout settle
    if (!window.hubAPI?.exportPDF) return null;
    const finalPath = await window.hubAPI.exportPDF({
      askWhere,
      defaultName: `${jobRef(order)}.pdf`
    });
    if (!finalPath) return null;
    markQuoteShared(order);
    toast(t('inv.saved'), 'success');
    if (openAfter && window.hubAPI.openPath) await window.hubAPI.openPath(finalPath);
    return finalPath;
  } catch (e) {
    console.error(e);
    toast(t('inv.pdf_failed'), 'error', 6000);
    return null;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = t('inv.export_pdf') || 'Export PDF'; }
  }
}

async function shareInvoiceWhatsApp(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const client = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  // Save PDF to default location (not the dialog) so we have a file path to attach
  if (await renderInvoiceForOrder(order) === false) return;
  await new Promise(r => setTimeout(r, 60));
  let pdfPath = null;
  if (window.hubAPI?.exportPDF) {
    try { pdfPath = await window.hubAPI.exportPDF({ askWhere: false, defaultName: `${jobRef(order)}.pdf` }); }
    catch (e) { console.error(e); }
  }
  const displayName = client ? (localName(client))
                              : (order.project || '');
  const total = fmtMoney(order.price);
  const message = t('inv.message_template', { name: displayName, id: order.id, total });
  if (!client?.phone) toast(t('inv.no_phone'), 'info', 3200);
  if (window.hubAPI?.shareWhatsApp) {
    await window.hubAPI.shareWhatsApp({
      phone: client?.phone || '',
      message,
      pdfPath
    });
    markQuoteShared(order);
  }
}

async function sendStatusWhatsApp(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const client = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  if (!client?.phone) { toast(t('queue.wa_no_phone'), 'info', 3200); return; }
  const displayName = localName(client);
  const statusLabel = t('queue.' + order.status);
  const message = t('queue.wa_status_msg', { name: displayName, project: order.project, id: order.id, status: statusLabel });
  if (window.hubAPI?.shareWhatsApp) {
    await window.hubAPI.shareWhatsApp({ phone: client.phone, message, pdfPath: null });
  }
}

/**
 * Send one payment reminder the shop's way, and record it once it has gone.
 *
 * The rules are `lib/payment-reminder.js`, the Mac's too: which way it goes
 * (`reminderChannel`: the shop's choice in Settings, else WhatsApp when the
 * customer has a number, else email), how much it asks for (`reminderAmount`:
 * the unpaid part of the milestones that are due, else what is owed, in the
 * job's own currency), the shop's pay link, and the record
 * (`markReminderPatch`), written HERE, after the send, and nowhere else, so
 * one reminder is one mark. The 6-hour timer only flags.
 *
 * Returns true when a reminder went out (and was recorded).
 */
async function sendPaymentReminder(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return false;
  sendPaymentReminder.lastBlocked = false;
  if (refuseWithoutPrice(order)) return false;
  const R = typeof KhaytPaymentReminder !== 'undefined' ? KhaytPaymentReminder : null;
  const client = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  const channel = R ? R.reminderChannel(settings, client) : (client?.phone ? 'whatsapp' : 'none');
  if (channel === 'none') { toast(t('pay.remind_no_phone'), 'info', 3200); return false; }
  if (!(await storeLetsAsk(order, 'reminder', () => reminderAsks(order, client)))) return false;

  const text = reminderMessage(order, client);
  let sent = false;
  try {
    if (channel === 'email') {
      const name = (typeof shopName === 'function' && shopName()) || 'Khayt';
      const mail = R.reminderEmail({ settings, client, text, shopName: name,
        subject: t('pay.remind_subject', { shop: name }) });
      const result = mail && await window.hubAPI?.sendEmail?.({ to: mail.to, subject: mail.subject,
        body: mail.html, smtpConfig: settings.emailConfig });
      // A mailto fallback opened the shop's mail app with it written: as sent as
      // WhatsApp opened with it typed in.
      sent = !!(result && (result.ok || (result.fallback && result.mailtoUrl)));
      // The shop's internet-off switch stopped it: said as such (Dev Hub, Dec 3), never "failed".
      sendPaymentReminder.lastBlocked = !!(result && result.error === 'outbound.blocked');
      if (!sent) toast(sendPaymentReminder.lastBlocked ? t('pay.remind_blocked') : ((result && result.error) || t('notify.email_failed') || 'Email failed'), 'warning', 4000);
    } else if (window.hubAPI?.shareWhatsApp) {
      await window.hubAPI.shareWhatsApp({ phone: client.phone, message: text, pdfPath: null });
      sent = true;
    } else if (window.hubAPI?.openExternal) {
      const phone = (client.phone || '').replace(/\D/g, '');
      window.hubAPI.openExternal(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`);
      sent = true;
    } else {
      toast(t('pay.remind_sent') || 'Open WhatsApp manually to send the reminder', 'info');
    }
  } catch (e) {
    console.warn('sendPaymentReminder:', e);
    toast(t('notify.email_failed') || 'The reminder did not go out', 'warning', 4000);
    sent = false;
  }
  if (!sent) return false;
  if (R) Object.assign(order, R.markReminderPatch(order, Date.now()));
  saveAll();
  if (typeof renderDashboard === 'function') renderDashboard();
  return true;
}

/** What a reminder asks for: `asked.amount` in `code`, the job's own currency. */
function reminderFigure(order, client) {
  const R = typeof KhaytPaymentReminder !== 'undefined' ? KhaytPaymentReminder : null;
  const code = typeof orderCurrency === 'function' ? orderCurrency(order) : settings.currency;
  const owed = typeof orderOwedRaw === 'function'
    ? orderOwedRaw(order) : Math.max(0, (+order.price || 0) - (+order.paidAmount || 0));
  return { code, asked: R ? R.reminderAmount(order, owed, settings, Date.now(), client, printLog) : { amount: owed } };
}
const reminderAsks = (order, client) => { const { asked, code } = reminderFigure(order, client); return fmtMoneyIn(asked.amount, code); };

/**
 * The reminder's words: the shop's `tpl-payment`, else Khayt's default, asking
 * for what the reminder is FOR (`reminderAmount`) in the job's own currency,
 * with the shop's pay link after (`payLinkFor`, converted into the shop's
 * currency at the job's saved rate, or left out when there is none).
 */
function reminderMessage(order, client) {
  const R = typeof KhaytPaymentReminder !== 'undefined' ? KhaytPaymentReminder : null;
  const { asked, code } = reminderFigure(order, client);
  const symbol = ((typeof CURRENCIES !== 'undefined' && CURRENCIES[code]) || {}).symbol || code;
  const name = client ? localName(client) : (order.project || '');
  const tpl = waTemplates.find(w => w.id === 'tpl-payment');
  const message = tpl
    ? KhaytWaTemplate.fillTemplate(tpl.body, {
        client: name, id: jobRef(order), price: fmtMoney(asked.amount), currency: symbol,
        due: order.dueDate, status: t('queue.' + order.status),
      })
    : t('pay.remind_default', { name, id: jobRef(order), amount: fmtMoneyIn(asked.amount, code) });
  if (!R) return message;
  const link = R.payLinkFor(settings, asked.amount, { order, currency: code });
  return R.reminderText({ body: message, values: null, payLink: link, payLabel: t('pay.remind_pay_here') });
}

/**
 * Gently follow up on an unapproved quote that is nearing/has passed expiry.
 * Reuses the existing WhatsApp transport (hubAPI.shareWhatsApp, with a wa.me
 * fallback) and records the follow-up on the quote (followUpSentAt/Count) via the
 * pure helper so the dashboard + auto-nudge de-duplicate correctly.
 * @param {string} orderId
 * @param {{ silent?: boolean }} [opts]  silent = no toast / for auto-nudge
 */
async function sendQuoteFollowUp(orderId, opts = {}) {
  const order = printLog.find(o => o.id === orderId);
  if (!order || order.status !== 'quote') return false;
  if (refuseWithoutPrice(order, { quiet: opts.silent === true })) return false;
  if (!(await storeLetsAsk(order, opts.silent ? 'auto_follow_up' : 'follow_up', () => owedText(order), { quiet: opts.silent === true }))) return false;
  const client = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  const phone = (client?.phone || '').replace(/\D/g, '');
  if (!phone) {
    if (!opts.silent) toast(t('quote.followup_no_phone'), 'info', 3200);
    return false;
  }
  const name = client ? localName(client) : (order.project || jobRef(order));
  const message = t('quote.followup_msg', {
    name,
    id: jobRef(order),
    project: order.project || jobRef(order),
    total: fmtMoneyMinor(order.price, orderCurrency(order)),
    expires: order.quoteExpiresAt || '',
  });
  if (window.hubAPI?.shareWhatsApp) {
    await window.hubAPI.shareWhatsApp({ phone: client.phone, message, pdfPath: null });
  } else if (window.hubAPI?.openExternal) {
    window.hubAPI.openExternal(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`);
  } else if (!opts.silent) {
    toast(t('quote.followup_sent'), 'info');
  }
  // Record the follow-up so we don't repeat it within the cooldown window.
  if (typeof KhaytQuoteFollowUp !== 'undefined') {
    Object.assign(order, KhaytQuoteFollowUp.markFollowUpPatch(order, Date.now()));
  } else {
    order.followUpSentAt = new Date().toISOString();
    order.followUpCount = (+order.followUpCount || 0) + 1;
  }
  markQuoteShared(order);
  saveAll();
  if (typeof renderDashboard === 'function') renderDashboard();
  if (!opts.silent) toast(t('quote.followup_sent'), 'success', 3000);
  return true;
}

async function shareTrackingWhatsApp(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order?.trackingNumber) return;
  const client = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  const phone = client?.phone;
  if (!phone) { toast(t('pay.remind_no_phone'), 'info'); return; }
  const msg = t('ship.tracking_msg', {
    project: order.project || jobRef(order),
    courier: order.courierName || '',
    tracking: order.trackingNumber,
  });
  if (window.hubAPI?.shareWhatsApp) await window.hubAPI.shareWhatsApp({ phone, message: msg, pdfPath: null });
}

/* ============================================================
   ZATCA Phase 2 — FATOORA submission
   ============================================================ */
// These keep their names and their no-argument shape because the rest of this
// file and its tests call them that way. What they no longer keep is their own
// opinion: each one now asks the shared module, handing it the shop's settings.
function zatcaPhase2Ready() {
  return !!ZatcaSubmit()?.zatcaPhase2Ready(settings);
}

// The fifth copy, and the last one. `xmlToBase64` in the shared module does
// this and the Buffer version too, picking by which host it is in — so the two
// apps encode the invoice they report with the same function rather than with
// two that happen to produce the same bytes.
function zatcaUtf8ToBase64(str) {
  return ZatcaSubmit().xmlToBase64(str);
}

function ensureZatcaUuid(order) {
  if (order.zatcaUuid) return order.zatcaUuid;
  order.zatcaUuid = `${order.id}-${Date.now().toString(36)}`;
  const idx = printLog.findIndex(o => o.id === order.id);
  if (idx !== -1) {
    printLog[idx] = { ...printLog[idx], zatcaUuid: order.zatcaUuid };
    saveAll();
  }
  return order.zatcaUuid;
}

function nextZatcaIcv(order) {
  return ZatcaSubmit().nextZatcaIcv(settings.zatcaPhase2 || {}, order);
}

function appendZatcaSubmissionLog(entry) {
  const z2 = settings.zatcaPhase2 || (settings.zatcaPhase2 = {});
  ZatcaSubmit().appendZatcaSubmissionLog(z2, entry);
}

/**
 * A Phase 2 invoice's XML fields: lib/invoice-document.js zatcaXmlFields, the ONE builder for the
 * printed invoice and the submitted one, reading the invoice as issued (#3120 review).
 */
function zatcaInvoiceXmlFields(order, { uuid, invoiceCounter }) {
  return InvoiceDocument().zatcaXmlFields(order, settings, { uuid, invoiceCounter, lang: i18n.current });
}

async function prepareZatcaPhase2Payload(order) {
  const z2 = settings.zatcaPhase2 || {};
  const icv = nextZatcaIcv(order);
  const uuid = ensureZatcaUuid(order);
  const xml = buildZatcaInvoiceXml(zatcaInvoiceXmlFields(order, { uuid, invoiceCounter: icv }));
  const signResult = await window.hubAPI?.zatcaSignInvoice?.({ canonicalData: xml });
  if (!signResult?.ok) throw new Error(signResult?.error || 'Invoice signing failed');
  return {
    xml,
    xmlBase64: zatcaUtf8ToBase64(xml),
    invoiceHash: signResult.hashBase64,
    uuid,
    invoiceNumber: invoiceDocNumber(order),
    invoiceCounter: icv,
    invoiceType: 'simplified',
    environment: z2.environment || 'sandbox',
    pcsid: z2.pcsid,
    csid: z2.csid,
  };
}

function zatcaSubmitAccepted(httpOk, body) {
  return ZatcaSubmit().zatcaSubmitAccepted(httpOk, body);
}

async function submitOrderToZatca(orderId, { manual = false, silent = false } = {}) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return { ok: false, error: 'Order not found' };
  if (order.voidedAt) return { ok: false, error: 'Invoice voided' };
  if (invoiceWaitsForNumber(order)) return { ok: false, error: 'Invoice number not issued yet' };
  if (!ZatcaSubmit().ZATCA_SENDING) return { ok: false, skipped: true, error: t('zatca2.off') };
  if (refuseWithoutPrice(order, { quiet: true })) return { ok: false, skipped: true, error: priceNeededText(order, KhaytPartFromPrintFile.priceNeeded(order)) };
  if (!zatcaPhase2Ready()) return { ok: false, error: 'ZATCA Phase 2 not configured' };
  // `orderEligibleForZatcaSubmit` is the same two conditions, named — and the
  // named one is what the tests exercise. The messages stay separate so a shop
  // is told which of the two stopped it.
  if (!ZatcaSubmit().orderEligibleForZatcaSubmit(order, settings)) {
    return { ok: false, error: 'Order must be completed before ZATCA submission' };
  }
  if (order.zatcaSubmission?.status === 'accepted' && !manual) {
    return { ok: true, skipped: true };
  }
  // The signed XML states the job's own figures as riyals, so a job in another currency (its own, or its
  // customer's) is never reported; only its QR was refused before (lib/zatca-qr.js phase2Currency).
  const cur = ZatcaQr().phase2Currency(order, settings, typeof clients !== 'undefined' ? clients : []);
  if (!cur.ok) {
    const why = cur.missing.map((k) => t(k)).join(' · ');
    if (!silent) toast(`${t('zatca2.submit_failed')}: ${why}`, 'error', 9000);
    return { ok: false, error: why };
  }

  try {
    const payload = await prepareZatcaPhase2Payload(order);
    const result = await window.hubAPI?.zatcaSubmit?.({
      xmlBase64: payload.xmlBase64,
      invoiceHash: payload.invoiceHash,
      uuid: payload.uuid,
      invoiceNumber: payload.invoiceNumber,
      invoiceType: payload.invoiceType,
      environment: payload.environment,
      pcsid: payload.pcsid,
      csid: payload.csid,
    });
    if (!result) throw new Error('ZATCA submit unavailable');

    const accepted = zatcaSubmitAccepted(result.ok, result.body);
    const errMsg = result.error
      || result.body?.validationResults?.errorMessages?.[0]?.message
      || (typeof result.body === 'object' ? JSON.stringify(result.body) : String(result.status || 'Unknown error'));

    const logEntry = {
      orderId: order.id,
      invoiceNumber: payload.invoiceNumber,
      uuid: payload.uuid,
      icv: payload.invoiceCounter,
      at: new Date().toISOString(),
      httpStatus: result.status ?? null,
      manual: !!manual,
    };

    if (accepted) {
      settings.zatcaPhase2.invoiceCounter = payload.invoiceCounter;
      settings.zatcaPhase2.lastInvoiceHash = payload.invoiceHash;
      order.zatcaSubmission = { ...logEntry, status: 'accepted', message: 'OK' };
      appendZatcaSubmissionLog({ ...logEntry, status: 'accepted', message: 'OK' });
      saveAll();
      if (!silent) toast(t('zatca2.submit_ok') || 'Invoice submitted to ZATCA', 'success');
      if (settings.zatcaPhase2.emailAfterSubmit && typeof emailOrderToClient === 'function') {
        emailOrderToClient(order.id, false).catch(() => {});
      }
      return { ok: true };
    }

    order.zatcaSubmission = { ...logEntry, status: 'rejected', message: errMsg };
    appendZatcaSubmissionLog({ ...logEntry, status: 'rejected', message: errMsg });
    saveAll();
    if (!silent) toast(t('zatca2.submit_failed') || `ZATCA submission failed: ${errMsg}`, 'error', 6000);
    return { ok: false, error: errMsg };
  } catch (e) {
    const msg = String(e.message || e);
    order.zatcaSubmission = {
      orderId: order.id,
      status: 'error',
      message: msg,
      at: new Date().toISOString(),
      manual: !!manual,
    };
    appendZatcaSubmissionLog({ orderId: order.id, status: 'error', message: msg, at: order.zatcaSubmission.at, manual: !!manual });
    saveAll();
    if (!silent) toast(t('zatca2.submit_failed') || `ZATCA submission failed: ${msg}`, 'error', 6000);
    return { ok: false, error: msg };
  }
}

function maybeAutoSubmitZatca(order) {
  const z2 = settings.zatcaPhase2 || {};
  if (!ZatcaSubmit().ZATCA_SENDING || !zatcaPhase2Ready() || z2.autoSubmit === false) return;
  if (order.voidedAt || order.status === 'quote') return;
  if (order.status !== 'completed' && order.status !== 'delivered') return;
  if (order.zatcaSubmission?.status === 'accepted') return;
  submitOrderToZatca(order.id, { silent: true })
    .then((r) => {
      if (r?.ok && !r.skipped) toast(t('zatca2.auto_submitted', { id: jobRef(order) }) || `Invoice ${jobRef(order)} submitted to ZATCA`, 'success', 4000);
      else if (r?.ok === false && !r.skipped) toast(t('zatca2.auto_submit_failed', { id: jobRef(order) }) || `ZATCA auto-submit failed for ${jobRef(order)}`, 'warning', 5000);
    })
    .catch((e) => console.error('ZATCA auto-submit:', e));
}

function zatcaSubmissionStatusLabel(order) {
  const s = order?.zatcaSubmission?.status;
  if (s === 'accepted') return t('zatca2.status_accepted') || 'Submitted to ZATCA';
  if (s === 'rejected') return t('zatca2.status_rejected') || 'ZATCA rejected';
  if (s === 'error') return t('zatca2.status_error') || 'ZATCA error';
  return t('zatca2.status_pending') || 'Not submitted';
}

// Render the invoice with QR (used by Print, PDF, and WhatsApp paths)
async function renderInvoiceForOrder(order, opts = {}) {
  // A proforma is a request for payment before the work is done, not a tax
  // invoice: no ZATCA QR (and no ZATCA UUID stamped on the job for one), no
  // auto-submit, and the job's id rather than an invoice number. The document
  // itself titles and watermarks it (`proforma` in lib/invoice-document.js).
  const proforma = opts.proforma === true;
  // ONE PART OF THE JOB, asked for as a proforma (Turki, Nov 2026): the job's
  // single tax invoice stays the job's; a milestone never takes an invoice
  // number or a ZATCA QR. lib/invoice-document.js prints it as one line.
  const milestone = proforma && opts.milestone ? opts.milestone : null;
  if (refuseWithoutPrice(order, { quiet: opts.quiet === true })) {
    const area = typeof document !== 'undefined' ? document.querySelector('#invoice-print-area') : null;
    if (area) area.innerHTML = '';
    return false;
  }
  // Paid at the store and not recorded here, or a state to check there: refused, or asked first. A batch asks nobody.
  if (!(await storeLetsAsk(order, 'invoice', () => (milestone ? fmtMoneyIn(+milestone.amount || 0, orderCurrency(order)) : owedText(order)), { quiet: opts.quiet === true }))) {
    const area = typeof document !== 'undefined' ? document.querySelector('#invoice-print-area') : null;
    if (area) area.innerHTML = '';
    return false;
  }
  if (!proforma && await refuseInvoiceWithoutNumber(order, { quiet: opts.quiet === true })) {
    const area = typeof document !== 'undefined' ? document.querySelector('#invoice-print-area') : null;
    if (area) area.innerHTML = '';
    return false;
  }
  // AN ISSUED INVOICE IS DRAWN AS ISSUED (lib/invoice-document.js issuedSettings): the tax profile,
  // the VAT number and the seller's name and address stamped when its number was given, laid over
  // today's settings; a job issued before the stamp draws live, as before. A proforma is not issued.
  const S = proforma ? settings : InvoiceDocument().issuedSettings(order, settings);
  const sellerField = (base) => (typeof KhaytContentLanguages !== 'undefined'
    ? KhaytContentLanguages.read(S, base, i18n.current, S)
    : (S[base + 'En'] || S[base + 'Ar'] || ''));
  const sellerName = () => sellerField('biz');
  const ts = order.timestamp
    || (order.date && !Number.isNaN(Date.parse(`${order.date}T12:00:00`))
      ? new Date(`${order.date}T12:00:00`).toISOString()
      : '');
  const price    = +order.price || 0;
  const shipping = +order.shippingCost || 0;
  // Same engine as zatcaInvoiceXmlFields — see lib/tax.js. Whether the price
  // includes the tax or the tax is added to it is now the shop's setting rather
  // than an assumption baked into this line.
  const _taxProfile = KhaytTax.profileFromSettings(S);
  const _tax      = KhaytTax.computeTax(price, _taxProfile);
  const rate      = _taxProfile.rates.reduce((sum, r) => sum + r.percent, 0);
  const vatAmt    = _tax.taxTotal;
  const exVat     = _tax.subtotal;
  // _tax.total, not price. Under INCLUSIVE pricing they are the same number and
  // this changes nothing. Under EXCLUSIVE pricing they are not: order.price is
  // the pre-tax figure and the customer owes tax on top of it, so printing
  // price here would invoice a US shop for less than it is charging.
  const total     = fmtMoney(_tax.total);
  const vatAmount = fmtMoney(vatAmt);
  const subtotal  = fmtMoney(exVat);
  // Reconciling summary (VAT-inclusive, matching the line-items table which is
  // also VAT-inclusive): Subtotal(items) + Rush + Shipping == Total, with VAT
  // shown as "included". order.price already bundles shipping+rush+extras
  // (build.js: finalPrice = goods + rush + shipping + extras), so the old
  // Subtotal=exVat double-counted the separate Rush/Shipping rows.
  // The items row: price less rush and shipping, before any discount. The rule
  // is lib/invoice-document.js invoiceSummary, so the Mac's invoice prints the
  // same Subtotal (it printed the whole price there).
  const subtotalShown = fmtMoney(KhaytInvoiceDocument.invoiceSummary(order, _taxProfile).itemsSubtotal);
  let qrSvg = '';
  // Why there is no QR, when there is none. An empty box on a tax invoice needs
  // to say what is missing, and the shop needs telling before it hands the
  // document over — not by noticing grey text on a PDF.
  let qrProblem = null;
  if (InvoiceDocument().zatcaPaper(order, S) && !proforma && window.hubAPI?.generateQR) {
    // A QR missing a required tag SCANS and is invalid, which is worse than an
    // empty box: a code that reads invites no question. Refuse to draw one.
    // The shared rule (lib/zatca-qr.js invoiceQr): riyals at the rate stored on the job, refused without
    // one, and AS ISSUED: the QR or the refusal its first paper had, kept on the job.
    const book = typeof clients !== 'undefined' ? clients : [];
    const ready = ZatcaQr().invoiceQr(order, { settings: S, clients: book, sellerName: sellerName(), timestamp: ts,
      total: _tax.total, vatAmount: vatAmt });
    // Phase 2 signs the job's own figures into the XML and the QR. Converting
    // the whole document belongs with the Phase 2 work, so until then a job in
    // another currency gets no Phase 2 QR rather than a EUR figure signed as
    // riyals (lib/zatca-qr.js phase2Currency).
    // Only while Khayt sends (lib/zatca-submit.js): otherwise every invoice has the Phase 1 QR.
    const z2on = ZatcaSubmit().zatcaPhase2InUse(S);
    const z2cur = z2on ? ZatcaQr().phase2Currency(order, S, book) : { ok: true, missing: [] };
    // Phase 1's is the one kept: Phase 2 signs its own at every print.
    if (ready.keep && !z2on) {
      order.invoiceQr = ready.keep;
      const live = printLog.find((o) => o.id === order.id);
      if (live) { live.invoiceQr = ready.keep; saveAll(); }
    }
    if (!z2cur.ok) { ready.missing = ready.missing.concat(z2cur.missing); ready.ok = false; }
    if (!ready.ok) {
      qrProblem = ready.missing.map((k) => t(k)).join(' · ');
      if (typeof toast === 'function') toast(t('inv.qr_not_compliant') + ' — ' + qrProblem, 'error', 12000);
    }
    try {
      if (!ready.ok) throw new Error('zatca-qr-not-ready');
      const z2 = S.zatcaPhase2;
      let tlvB64;
      if (z2on) {
        // Phase 2: generate UBL XML (the one builder the submission uses too), sign it, build TLV with tags 1–8
        const xml = buildZatcaInvoiceXml(zatcaInvoiceXmlFields(order, {
          uuid: order.zatcaUuid || order.id, invoiceCounter: (z2.invoiceCounter || 0) + 1 }));
        tlvB64 = await buildZatcaPhase2TLV({
          sellerName: sellerName() || '',
          vatNumber:  S.vat || '',
          timestamp:  ts,
          total: fmtMoneyPlain(_tax.total), vatAmount: fmtMoneyPlain(vatAmt),
          canonicalData: xml,
        });
        // Store the UUID on the order for future reference
        if (!order.zatcaUuid) {
          order.zatcaUuid = order.id + '-' + Date.now().toString(36);
          const idx = printLog.findIndex(o => o.id === order.id);
          if (idx !== -1) { printLog[idx] = { ...printLog[idx], zatcaUuid: order.zatcaUuid }; saveAll(); }
        }
      } else {
        // Phase 1 fallback
        tlvB64 = ready.text;
      }
      qrSvg = await window.hubAPI.generateQR(tlvB64, { width: 140, margin: 1 });
    } catch (e) {
      // Keep a readiness reason: it is specific, and "could not be generated"
      // would send the shop looking in the wrong place.
      if (!qrProblem) {
        console.error('ZATCA QR error:', e);
        qrProblem = t('inv.qr_failed');
        if (typeof toast === 'function') toast(t('inv.qr_not_compliant') + ' — ' + qrProblem, 'error', 12000);
      }
    }
  }

  // Payment QR — EMVCo-inspired format for GCC banking apps (SARIE/Mada compatible)
  let payQrSvg = '';
  // What it asks for: what is still owed (the total on a proforma, a milestone's own part), at the
  // places of the job's currency; nothing owed, no QR (lib/invoice-document.js payQrAmount).
  const payAmt = S.iban ? InvoiceDocument().payQrAmount(order, {
    settings: S, clients: typeof clients !== 'undefined' ? clients : [], orders: typeof printLog !== 'undefined' ? printLog : [],
    profile: _taxProfile, proforma, milestone,
  }) : null;
  if (S.iban && payAmt && window.hubAPI?.generateQR) {
    const iban = S.iban.replace(/\s+/g, '');
    const beneName = sellerName() || '';
    const payRef = proforma ? String(order.id) : invoiceDocNumber(order);
    // Structured format: BeneficiaryName\nIBAN\nAmount\nRef
    const payText = `${beneName}\n${iban}\n${payAmt}\n${payRef}`;
    try { payQrSvg = await window.hubAPI.generateQR(payText, { width: 120, margin: 1 }); }
    catch (e) { console.warn('Payment QR failed', e); }
  }

  renderInvoice(order, { settings: S, shopField: (base, lang) => (typeof KhaytContentLanguages !== 'undefined' ? KhaytContentLanguages.read(S, base, lang || i18n.current, S) : (S[base + 'En'] || S[base + 'Ar'] || '')), qrSvg, qrProblem, payQrSvg, total, vatAmount, subtotal, subtotalShown, vatRate: rate, shipping, proforma, milestone });
  if (!proforma) maybeAutoSubmitZatca(order);
}

/* ============================================================
   New Feature 3: Proforma Invoice
   ============================================================ */
async function generateProformaInvoice(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  // The shared document draws the proforma — title, watermark, no QR, the
  // job's id under "No." — the same paper the Mac prints. This used to render
  // a full tax invoice and then patch its DOM, which left the ZATCA QR and the
  // invoice number on a document that is neither.
  if (await renderInvoiceForOrder(order, { proforma: true }) === false) return;
  window.print();
}

/* --- extracted 18039-18214 --- */
/**
 * Can this shop produce a ZATCA QR that is actually valid?
 *
 * The QR encodes five TLV tags and ZATCA requires all five to be present and
 * non-empty. buildZatcaTLV coerced every field with `|| ''`, so a shop that had
 * switched ZATCA on but not entered its VAT number produced this:
 *
 *     tag 1 len 15 value: "Khayt Test Shop"
 *     tag 2 len  0 value: ""            ← the VAT number
 *     tag 3 len 20 value: "2026-09-03T10:00:00Z"
 *     tag 4 len  6 value: "450.00"
 *     tag 5 len  5 value: "58.70"
 *
 * That QR SCANS. It is also invalid, which makes it worse than no QR at all:
 * an empty box invites a question, and a code that scans does not. The shop
 * hands a customer an invoice that looks compliant and is not, and nothing
 * anywhere says so.
 *
 * Only the two fields a shop configures are checked. The timestamp and the two
 * money figures are computed per invoice and cannot be blank without a bigger
 * problem than this.
 *
 * @returns {{ok: boolean, missing: string[]}} missing holds i18n keys
 */
/**
 * ZATCA Phase 1 — the QR a Saudi tax invoice must carry.
 *
 * The payload is lib/zatca-qr.js: five BER-TLV tags, base64'd. It was here,
 * which meant only this window could produce a compliant invoice.
 *
 * These two keep their names because the rest of this file and its tests use
 * them, and because the readiness check needs the shop's name resolved through
 * the content languages — which is the app's job, not the module's.
 */
function zatcaQrReadiness(s, sellerName) {
  // An issued invoice names the seller it was issued with (lib/invoice-document.js issuedSettings).
  const name = typeof sellerName === 'string' ? sellerName : (typeof shopName === 'function' ? shopName() : '');
  return ZatcaQr().readiness(s || {}, name);
}

function buildZatcaTLV(fields) {
  return ZatcaQr().buildTLV(fields, { base64: (bin) => btoa(bin) });
}

/**
 * The submission rules, however this file happens to be loaded.
 *
 * Four of these — `zatcaPhase2Ready`, `nextZatcaIcv`, `appendZatcaSubmissionLog`
 * and `zatcaSubmitAccepted` — were written out again here, and this window ran
 * the copies. `lib/zatca-submit.js` had the test suite. They agreed, checked
 * line by line, but agreement between two copies is a fact about today.
 */
function ZatcaSubmit() {
  if (ZatcaSubmit.cached) return ZatcaSubmit.cached;
  if (typeof globalThis !== 'undefined' && globalThis.KhaytZatcaSubmit) {
    ZatcaSubmit.cached = globalThis.KhaytZatcaSubmit;
    return ZatcaSubmit.cached;
  }
  try { ZatcaSubmit.cached = require('../lib/zatca-submit.js'); }
  catch (e) { ZatcaSubmit.cached = null; }
  return ZatcaSubmit.cached;
}

/** The QR payload, however this file happens to be loaded. */
function ZatcaQr() {
  if (ZatcaQr.cached) return ZatcaQr.cached;
  if (typeof globalThis !== 'undefined' && globalThis.KhaytZatcaQr) {
    ZatcaQr.cached = globalThis.KhaytZatcaQr;
    return ZatcaQr.cached;
  }
  try { ZatcaQr.cached = require('../lib/zatca-qr.js'); }
  catch (e) { ZatcaQr.cached = null; }
  return ZatcaQr.cached;
}

/* ============================================================
   ZATCA Phase 2 — UBL 2.1 Simplified Invoice XML
   ============================================================ */
function buildZatcaInvoiceXml({ invoiceNumber, uuid, issueDate, issueTime, sellerName, sellerStreet, sellerCity, vatNumber, buyerName, total, subtotal, vatAmount, vatRate, itemName, invoiceCounter, pih }) {
  const x = (s) => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const amt = (n) => (Math.round((+n || 0) * 100) / 100).toFixed(2);
  // Reconcile the rounding penny onto the subtotal so the document balances, exactly as
  // lib/accounting-export.js does. Rounding subtotal and VAT INDEPENDENTLY from the
  // unrounded split can leave TaxExclusiveAmount + TaxAmount a cent away from
  // TaxInclusiveAmount, which is invalid UBL. Harmless at Saudi's 15% (0 mismatches over
  // 2M amounts, verified) — but the VAT rate is configurable and enableZatca defaults to
  // true, so a shop at 20% hit it on ~12.6% of totals (1.05 emitted as 0.88 + 0.18).
  const totalR = Math.round((+total || 0) * 100) / 100;
  const vatR = Math.round((+vatAmount || 0) * 100) / 100;
  total = totalR; vatAmount = vatR; subtotal = Math.round((totalR - vatR) * 100) / 100;
  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:ProfileID>reporting:1.0</cbc:ProfileID>
  <cbc:ID>${x(invoiceNumber)}</cbc:ID>
  <cbc:UUID>${x(uuid)}</cbc:UUID>
  <cbc:IssueDate>${x(issueDate)}</cbc:IssueDate>
  <cbc:IssueTime>${x(issueTime)}</cbc:IssueTime>
  <cbc:InvoiceTypeCode name="0200000">388</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>SAR</cbc:DocumentCurrencyCode>
  <cbc:TaxCurrencyCode>SAR</cbc:TaxCurrencyCode>
  <cac:AdditionalDocumentReference>
    <cbc:ID>ICV</cbc:ID>
    <cbc:UUID>${x(invoiceCounter)}</cbc:UUID>
  </cac:AdditionalDocumentReference>
  <cac:AdditionalDocumentReference>
    <cbc:ID>PIH</cbc:ID>
    <cac:Attachment>
      <cbc:EmbeddedDocumentBinaryObject mimeCode="text/plain">${x(pih)}</cbc:EmbeddedDocumentBinaryObject>
    </cac:Attachment>
  </cac:AdditionalDocumentReference>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PartyName><cbc:Name>${x(sellerName)}</cbc:Name></cac:PartyName>
      <cac:PostalAddress>
        <cbc:StreetName>${x(sellerStreet || sellerCity)}</cbc:StreetName>
        <cbc:CityName>${x(sellerCity)}</cbc:CityName>
        <cac:Country><cbc:IdentificationCode>SA</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>
      <cac:PartyTaxScheme>
        <cbc:CompanyID>${x(vatNumber)}</cbc:CompanyID>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:PartyTaxScheme>
      <cac:PartyLegalEntity><cbc:RegistrationName>${x(sellerName)}</cbc:RegistrationName></cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>
    <cac:Party>
      <cac:PartyName><cbc:Name>${x(buyerName)}</cbc:Name></cac:PartyName>
      <cac:PartyLegalEntity><cbc:RegistrationName>${x(buyerName)}</cbc:RegistrationName></cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingCustomerParty>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="SAR">${amt(vatAmount)}</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="SAR">${amt(subtotal)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="SAR">${amt(vatAmount)}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cbc:ID>S</cbc:ID>
        <cbc:Percent>${amt(vatRate)}</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="SAR">${amt(subtotal)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="SAR">${amt(subtotal)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="SAR">${amt(total)}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="SAR">${amt(total)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  <cac:InvoiceLine>
    <cbc:ID>1</cbc:ID>
    <cbc:InvoicedQuantity unitCode="PCE">1</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="SAR">${amt(subtotal)}</cbc:LineExtensionAmount>
    <cac:TaxTotal>
      <cbc:TaxAmount currencyID="SAR">${amt(vatAmount)}</cbc:TaxAmount>
      <cbc:RoundingAmount currencyID="SAR">${amt(total)}</cbc:RoundingAmount>
    </cac:TaxTotal>
    <cac:Item>
      <cbc:Name>${x(itemName)}</cbc:Name>
      <cac:ClassifiedTaxCategory>
        <cbc:ID>S</cbc:ID>
        <cbc:Percent>${amt(vatRate)}</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:ClassifiedTaxCategory>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="SAR">${amt(subtotal)}</cbc:PriceAmount>
    </cac:Price>
  </cac:InvoiceLine>
</Invoice>`;
}

/* ============================================================
   ZATCA Phase 2 — Signed TLV QR (tags 1–8)
   ============================================================ */
async function buildZatcaPhase2TLV({ sellerName, vatNumber, timestamp, total, vatAmount, canonicalData }) {
  const enc = new TextEncoder();
  function tlvBytes(tag, value) {
    const len = value.length;
    // BER-TLV length: 1-byte (≤127), 0x81 + 1-byte (≤255), 0x82 + 2-byte (>255).
    let header;
    if (len <= 127) {
      header = new Uint8Array([tag, len]);
    } else if (len <= 255) {
      header = new Uint8Array([tag, 0x81, len]);
    } else {
      header = new Uint8Array([tag, 0x82, (len >> 8) & 0xff, len & 0xff]);
    }
    const out = new Uint8Array(header.length + len);
    out.set(header, 0); out.set(value, header.length);
    return out;
  }

  const fields = [
    tlvBytes(1, enc.encode(String(sellerName || ''))),
    tlvBytes(2, enc.encode(String(vatNumber  || ''))),
    tlvBytes(3, enc.encode(String(timestamp  || ''))),
    tlvBytes(4, enc.encode(String(total      || ''))),
    tlvBytes(5, enc.encode(String(vatAmount  || ''))),
  ];

  // Sign via main process; it hashes + signs canonicalData and returns base64 values
  const signResult = await window.hubAPI?.zatcaSignInvoice?.({ canonicalData: canonicalData || '' });
  if (signResult?.ok) {
    // Tag 6: SHA-256 hash bytes (raw, not hex)
    const hashBytes = Uint8Array.from(atob(signResult.hashBase64), c => c.charCodeAt(0));
    fields.push(tlvBytes(6, hashBytes));
    // Tag 7: ECDSA signature bytes (DER)
    const sigBytes = Uint8Array.from(atob(signResult.signatureBase64), c => c.charCodeAt(0));
    fields.push(tlvBytes(7, sigBytes));
    // Tag 8: Public key (SPKI DER bytes, skip PEM header/footer)
    if (signResult.publicKey) {
      const pemBody = signResult.publicKey.replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
      const pubBytes = Uint8Array.from(atob(pemBody), c => c.charCodeAt(0));
      fields.push(tlvBytes(8, pubBytes));
    }
  }

  const totalLen = fields.reduce((s, f) => s + f.length, 0);
  const combined = new Uint8Array(totalLen);
  let off = 0; for (const f of fields) { combined.set(f, off); off += f.length; }
  let bin = ''; for (let i = 0; i < combined.length; i++) bin += String.fromCharCode(combined[i]);
  return btoa(bin);
}

// "Print invoice" path — renders into the print area then opens the system print dialog
async function generateInvoice(id) {
  const order = printLog.find(o => o.id === id);
  if (!order) return;
  if (await renderInvoiceForOrder(order) === false) return;
  setTimeout(() => window.print(), 80);
}

/* --- extracted 18219-18408 --- */
/**
 * What a void or a credit note asks for beyond the save (lib/invoice-reversal.js): republish the
 * customer's portal page, which shows what is owed, when the job is published.
 */
function runReversalEffects(order, effects) {
  for (const e of effects || []) {
    if (e && e.type === 'republish_portal' && typeof republishPortalIfPublished === 'function') republishPortalIfPublished(order.id);
  }
}

/**
 * A job voided or credited in full gives its gift-card money back to the cards it came from (money fuzz
 * r6; lib/gift-card.js restoreOnReversal). Called after the reversal, before the save. → true when a
 * card was given money back.
 */
function restoreGiftCardsOnReversal(order) {
  if (typeof KhaytGiftCard === 'undefined' || typeof KhaytGiftCard.restoreOnReversal !== 'function') return false;
  // today: the shop's day, from which a card that had expired is reopened (item 96 (a)).
  const r = KhaytGiftCard.restoreOnReversal(giftCards, order, { now: new Date().toISOString(), today: localDateStr() });
  // What could not go back is SAID, never silent (#3211 review): the card no longer exists. It stays
  // repairable: a later void or credit gives back whatever a card still has out on the job.
  if (r.unreturned > 0.0005 && typeof toast === 'function') {
    toast(t('gc.restore_unreturned', { amt: typeof fmtOrderPrice === 'function' ? fmtOrderPrice(r.unreturned, order) : r.unreturned }), 'warning', 9000);
  }
  if (!r.ok) return false;
  r.cards.forEach((card, i) => { if (card !== giftCards[i]) Object.assign(giftCards[i], card); });
  Object.assign(order, r.order);
  return r.restored.length > 0;
}

async function voidInvoice(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  if (order.voidedAt) {
    toast(t('inv.already_voided'), 'warning');
    return;
  }
  const ok = await confirmModal(t('inv.void_confirm', { id: order.id }), { danger: true, okText: t('inv.void_btn') });
  if (!ok) return;
  // Calculate total weight for the waste checkbox label
  const voidMat = Reversal().materialOf(order);
  const voidTotalWeight = voidMat.weight;
  const voidMaterial = voidMat.material;
  const hasWeightData = voidMat.loggable;
  openFormModal({
    title: t('inv.void_btn') + ' — ' + order.id,
    saveLabel: t('inv.void_btn'),
    sizeLg: false,
    bodyHtml: `
      <label>${escapeHtml(t('inv.void_reason'))}</label>
      <input type="text" id="voidReasonInput" placeholder="${escapeHtml(t('inv.void_reason_ph'))}" style="width:100%;">
      ${hasWeightData ? `
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:14px;font-size:13px;">
        <input type="checkbox" id="voidLogWasteCheck" checked style="width:auto;margin:0;">
        <span>${escapeHtml(t('waste.voided_order'))} (${voidTotalWeight.toFixed(0)}g ${escapeHtml(voidMaterial)})</span>
      </label>` : ''}
    `,
    onMount(modal) { focusUnlessMoved(modal, modal.querySelector('#voidReasonInput'), 40); },
    onSave(modal) {
      // The stamps, the status history and the optional waste row are
      // lib/invoice-reversal.js `voidInvoice`; the status itself is kept.
      const logWasteChk = modal.querySelector('#voidLogWasteCheck');
      const out = Reversal().voidInvoice(order, {
        reason: modal.querySelector('#voidReasonInput').value,
        now: new Date().toISOString(),
        logWaste: !!(logWasteChk && logWasteChk.checked),
        wasteId: uid('W'),
        today: localDateStr(),
        wasteNote: t('waste.voided_order'),
      });
      if (!out.ok) { toast(t('inv.already_voided'), 'warning'); return true; }
      if (out.waste) wasteLog.unshift(out.waste);
      restoreGiftCardsOnReversal(order);
      saveAll();
      runReversalEffects(order, out.effects);
      renderLogs(); renderKanban();
      toast(t('inv.voided_toast', { id: order.id }), 'success');
      return true;
    }
  });
}

function openCreditNoteModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  // What is left to credit: the price less any earlier credit notes, at the job's currency's digits.
  const cnDigits = creditAmountPlaces(order);
  const cnStep = 1 / Math.pow(10, cnDigits);
  const creditRoom = Reversal().creditRoom(order, cnDigits);
  if (creditRoom < cnStep) { toast(t('cn.nothing_left'), 'warning'); return; }
  let reason = '';
  // AN AMOUNT IS REQUIRED (UI review Dec 13): the box opens EMPTY and says how much is left ("up to"); an
  // empty box used to credit the whole invoice. Crediting in full is its own button, which fills the box with
  // what is left and asks the rule for the rest by name (lib/invoice-reversal.js creditNote `full`).
  const roomText = fmtOrderPrice(creditRoom, order);
  let full = false;
  const unit = Math.pow(10, cnDigits);
  const typedAmount = (modal) => Math.round(num(modal.querySelector('#cnAmtInput').value, 0) * unit) / unit;

  const bodyHtml = `
    <p style="font-size:12.5px; color:var(--text-muted); margin:0 0 14px;">
      ${escapeHtml(t('cn.ref_order'))}: <strong>${escapeHtml(jobRef(order))}</strong> · ${fmtOrderPrice(order.price, order)}
    </p>
    <label for="cnAmtInput">${escapeHtml(t('cn.credit_amount'))} (${escapeHtml(orderCurrencySymbol(order))})</label>
    <div style="display:flex;gap:8px;align-items:center;">
      <input type="number" id="cnAmtInput" value="" placeholder="${(0).toFixed(cnDigits)}" min="${cnStep}" step="${cnStep}" max="${creditRoom}" style="flex:1;">
      <button type="button" class="btn small ghost" id="cnFullBtn">${escapeHtml(t('cn.credit_full'))}</button>
    </div>
    <p id="cnUpTo" style="font-size:12px;color:var(--text-muted);margin:6px 0 0;">${escapeHtml(t('cn.up_to', { amount: roomText }))}</p>
    <label style="margin-top:14px;">${escapeHtml(t('cn.reason'))}</label>
    <textarea id="cnReasonInput" rows="3" style="resize:vertical;" placeholder="${escapeHtml(t('cn.reason_ph'))}">${escapeHtml(reason)}</textarea>`;

  // Save only for an amount the rule will issue as typed: at least one unit, and no more than is left.
  const refresh = (modal) => {
    const amt = typedAmount(modal);
    const over = !full && amt > creditRoom;
    const save = modal.querySelector('[data-act="save"]');
    if (save) save.disabled = !(full || (amt >= cnStep && !over));
    const upTo = modal.querySelector('#cnUpTo');
    if (upTo) {
      upTo.textContent = over ? t('cn.over_room', { amount: roomText }) : t('cn.up_to', { amount: roomText });
      upTo.style.color = over ? 'var(--danger)' : '';
    }
  };

  openFormModal({
    title: t('cn.title'),
    saveLabel: t('cn.generate'),
    sizeLg: false,
    bodyHtml,
    onMount(modal) {
      const box = modal.querySelector('#cnAmtInput');
      box.addEventListener('input', () => { full = false; refresh(modal); });   // a typed figure is not "in full"
      modal.querySelector('#cnFullBtn').addEventListener('click', () => {
        box.value = creditRoom.toFixed(cnDigits);
        full = true;
        refresh(modal);
      });
      refresh(modal);
    },
    onSave(modal) {
      const amt = typedAmount(modal);
      if (!full && !(amt >= cnStep && amt <= creditRoom)) return false;   // Save is off; this holds if pressed anyway
      const rsn = modal.querySelector('#cnReasonInput').value.trim();
      // What was left when the sheet opened: the note is judged against it (`seenRoom`), as the phone does.
      generateCreditNote(order, full ? null : amt, rsn, { full, seenRoom: creditRoom });
      return true;
    }
  });
}

/**
 * The digits a credit note's amounts are kept and printed at: two, as the invoice, what is owed, the
 * VAT return and the journal all are today (#3132 review). A currency's own third digit comes with them
 * all at once (#3122), never on the note alone, or the note disagrees with its own invoice.
 */
function creditNoteDigits() {
  return 2;
}

/**
 * The places a credit note's AMOUNT is typed, judged and kept at: the job's own currency's (KWD 3, JPY 0),
 * as what it owes is (lib/invoice-reversal.js amountPlaces). A KWD job of 1.234 credited in full to the cent
 * was left owing 0.004 with nothing left to credit. The note's VAT stays at its invoice's (creditNoteDigits).
 */
function creditAmountPlaces(order) {
  return Reversal().amountPlaces(order, { settings, clients: typeof clients !== 'undefined' ? clients : [] });
}

/**
 * AS ISSUED (lib/invoice-reversal.js `issued`): what a credit note's paper says about whom and what, as
 * things are now. Kept on a new note, so a reprint (the Mac's #2954 "Print again") is that note, not one
 * re-derived from the job and the customer as they are later; a reprint of an older note without one
 * passes it as the host's values. Plain text: the lib escapes it when it prints.
 */
function creditNoteIssuedNow(order, S, R, linkedClient) {
  const sellerField = (base) => (typeof KhaytContentLanguages !== 'undefined'
    ? KhaytContentLanguages.read(S, base, i18n.current, S) : (S[base + 'En'] || S[base + 'Ar'] || ''));
  return {
    // The customer, as the invoice it reverses names them (lib/invoice-document.js billToName):
    // the linked client's name in the shop's language, else the job's own text, else walk-in.
    // It named the JOB, even for a linked customer (release-notes check, Dec 2; the Mac's fix).
    clientName: (linkedClient && typeof localName === 'function' ? String(localName(linkedClient) || '').trim() : '')
      || (order.project || '').trim() || t('inv.walk_in'),
    clientSub: linkedClient ? [linkedClient.phone, linkedClient.email].filter(Boolean).join(' · ') : '',
    invoiceNumber: invoiceDocNumber(order) || '',
    jobRef: jobRef(order) || '',
    currencySymbol: String(orderCurrencySymbol(order) || ''),
    currency: String(orderCurrency(order) || ''),
    digits: String(creditAmountPlaces(order)),
    titleKey: R.creditNoteTitleKey(order, settings),
    project: String(order.project || ''),
    shopName: String(sellerField('biz') || ''),
    // The day the invoice PRINTS (lib/payment-terms.js paperDate: a late-numbered phone job's issueDate,
    // an accepted quote's acceptance), so the note names the invoice as it was issued (Dev Hub, Dec 21).
    invoiceDate: String((window.KhaytPaymentTerms && typeof window.KhaytPaymentTerms.paperDate === 'function'
      ? window.KhaytPaymentTerms.paperDate(order) : '') || order.date || ''),
    secondLang: R.creditNoteSecondLanguage(settings, i18n.current),
    vatNumber: String(S.vat || '').trim(),
    shopAddress: String(sellerField('addr') || '').trim(),
  };
}

/**
 * Why a credit note from a sheet that showed `seenRoom` as left must not be issued now, as a sentence, or null.
 * Read on the book's own job (printLog, by id), never the object the sheet was opened with: a sync replaces it.
 * Gone or voided meanwhile: refused (the phone refuses a void, InvoiceReversal.swift). What is left no longer
 * `seenRoom`, to the cent: refused with what is left now, in full and typed alike, as the rule and the phone.
 */
function creditNoteStale(order, seenRoom) {
  const live = typeof printLog !== 'undefined' ? printLog.find((o) => o && o.id === order.id) : null;
  if (!live) return t('cn.nothing_left');
  if (live.voidedAt) return t('inv.already_voided');
  const places = creditAmountPlaces(live);
  const roomNow = Reversal().creditRoom(live, places);
  if (roomNow < 1 / Math.pow(10, places) - 1e-9) return t('cn.nothing_left');
  // This sheet showed the job's own places (exact): no cent of grace (Fable on #3513, MED1).
  if (Reversal().seenRoomMoved(roomNow, seenRoom, places, true)) {
    return t('cn.room_changed', { amount: fmtOrderPrice(roomNow, live) });
  }
  return null;
}

/**
 * The sentence for a note the rule refused (lib/invoice-reversal.js creditNote `error`), or main's allocator
 * refused on the job as on disk (lib/main/invoice-numbers.js creditNote: also `voided`, `not_found`).
 */
function creditNoteRefusal(out, order) {
  if (out.error === 'changed') return t('cn.room_changed', { amount: fmtOrderPrice(out.room, order) });
  if (out.error === 'voided') return t('inv.already_voided');
  if (out.error === 'counter') return t('cn.counter_stuck');
  return t(out.error === 'no_amount' ? 'cn.no_amount' : 'cn.nothing_left');
}
const CN_MAIN_REFUSALS = ['changed', 'voided', 'not_found', 'nothing_to_credit', 'counter'];

/**
 * A credit-note number taken for a note then refused, given back (#3317 follow-up: the sequence stays
 * gapless). Main's counter goes back only while no number was taken since (lib/main/invoice-numbers.js
 * releaseCreditNote); without main, the window's own counter, by the same rule. A failure keeps the gap.
 */
async function releaseCreditNoteNumber(taken) {
  if (!taken || !taken.after) return;
  if (taken.main) {
    try { await numbersFromMain({ op: 'releaseCreditNote', number: taken.number, before: taken.before, after: taken.after }); } catch (_) { /* the gap stays */ }
    return;
  }
  const a = taken.after, b = taken.before || {};
  if (settings.cnNumYear === a.cnNumYear && settings.cnNumNext === a.cnNumNext) {
    // As values, as main writes them (#3322 review LOW 1): no `before`, or another year's, is the year's start.
    settings.cnNumYear = a.cnNumYear;
    settings.cnNumNext = b.cnNumYear === a.cnNumYear && Number.isFinite(b.cnNumNext) ? b.cnNumNext : 1;
  }
}

async function generateCreditNote(order, creditAmount, reason, { full = false, seenRoom = null } = {}) {
  // An amount, or in full by name (lib/invoice-reversal.js creditNote): refused here BEFORE a number is taken,
  // so a note that will not be issued leaves no gap in the sequence.
  // At the job's own places: a KWD top-up of 0.004 is an amount, not a cent rounded to nothing.
  const amtPlaces = creditAmountPlaces(order), amtUnit = Math.pow(10, amtPlaces);
  if (full !== true && !(Math.round((Number(creditAmount) || 0) * amtUnit) / amtUnit >= 1 / amtUnit - 1e-9)) { toast(t('cn.no_amount'), 'warning'); return; }
  // WHAT IS LEFT MOVED WHILE THE SHEET WAS OPEN (#3292 follow-up, #3317 review; the phone's `seenRoom`,
  // InvoiceReversal.swift): a phone or the Mac credited or voided the job, or its price changed. Judged on the
  // book's own job, before a number is taken (so the usual case uses none), and again after (below).
  if (seenRoom != null) {
    const why = creditNoteStale(order, seenRoom);
    if (why) { toast(why, 'warning', 9000); return; }
    order = printLog.find((o) => o && o.id === order.id);
  }
  // A credit note reduces the amount DUE (a refund / cancelled charge). It is
  // recorded only in creditNotes[]; paidAmount is left untouched so the credit
  // is applied exactly once — orderOwedBase and payStatus both subtract it from
  // the effective price. The record, the cap and `creditedAt` at full credit
  // are lib/invoice-reversal.js, and so is the document, so the Mac prints
  // the same credit note.
  const R = Reversal();
  const linkedClient = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  // THE INVOICE IT REVERSES, AS ISSUED (#3119): its tax, its VAT number and its seller
  // (lib/invoice-document.js issuedSettings; a job issued before the stamp reads today's), and the
  // job's currency digits, so the note reverses the VAT the invoice charged, to the fils.
  // An invoice issued before stamps existed takes today's tax for this note, and is stamped with it
  // once the note is issued (#3132 review 3; re-check E: not when the note is refused), so every later
  // note and every reading of what is owed use one tax, not today's at each turn.
  const stampAfter = !order.invoiceTax;
  const S = InvoiceDocument().issuedSettings(order, settings);
  const taxProfile = KhaytTax.profileFromSettings(S);
  const digits = creditNoteDigits(order);
  const issued = creditNoteIssuedNow(order, S, R, linkedClient);
  // Its OWN number from the shop's credit-note sequence (VAT: no two notes share one), from main's one
  // allocator (#3166 review), and only once the note can be issued, so a refused one uses no number.
  const places = creditAmountPlaces(order);
  const canIssue = R.creditRoom(order, places) >= 1 / Math.pow(10, places) - 1e-9;
  let cnNumber, taken = null;
  if (canIssue && typeof hasMainNumbers === 'function' && hasMainNumbers()) {
    // MAIN CHECKS THE JOB IN THE WRITE THAT NUMBERS IT (#3317 follow-up; lib/main/invoice-numbers.js creditNote
    // `orderId`, `seenRoom`): refused there, no number is spent. The flush just before is a whole-book save,
    // so main mostly judges this window's own copy: it catches what that copy already shows (and anything
    // main wrote that the save kept), not a phone's credit the window has not heard of. The race is caught by
    // the window's re-check after the await (below), which gives the number back (releaseCreditNote).
    const judge = seenRoom != null ? { orderId: order.id, seenRoom, seenPlaces: places } : {};
    if (seenRoom != null && typeof flushSave === 'function') { try { await flushSave(); } catch (_) { /* main judges the disk */ } }
    try {
      taken = await numbersFromMain(Object.assign({ op: 'creditNote', year: new Date().getFullYear() }, judge));
      taken.main = true;
      cnNumber = taken.number;
    } catch (e) {
      const refused = e && e.result && CN_MAIN_REFUSALS.includes(e.result.error) ? e.result : null;
      if (refused) { toast(creditNoteRefusal(refused, order), 'warning', 9000); return; }
      toast(t('num.alloc_failed'), 'error', 9000); return;
    }
  } else if (canIssue) {
    const before = { cnNumYear: settings.cnNumYear, cnNumNext: settings.cnNumNext };
    cnNumber = R.allocateCreditNoteNumber(settings, new Date().getFullYear(), typeof printLog !== 'undefined' ? printLog : []);
    if (cnNumber === null) { toast(creditNoteRefusal({ error: 'counter' }, order), 'warning', 9000); return; }
    taken = { number: cnNumber, before, after: { cnNumYear: settings.cnNumYear, cnNumNext: settings.cnNumNext } };
  }
  // AFTER THE NUMBER (#3317 review MED): the allocation awaits main, and a change can reach this window
  // meanwhile. Read the book's job again and judge it once more; from here to the write nothing awaits, so the
  // note is judged on the job it is written to. A move caught here gives the number back (releaseCreditNote,
  // only while no number was taken since), never a note for a figure nobody saw. The rule refuses it too.
  if (seenRoom != null) {
    const why = creditNoteStale(order, seenRoom);
    if (why) { toast(why, 'warning', 9000); await releaseCreditNoteNumber(taken); return; }
    order = printLog.find((o) => o && o.id === order.id);
  }
  const out = R.creditNote(order, {
    amount: creditAmount, full: full === true, seenRoom, seenPlaces: places, reason, now: new Date().toISOString(), id: 'CN-' + Date.now().toString(36), issued,
    tax: taxProfile, digits, settings,
    // The whole book (#3191 review 2): what is due after a carry-in, in the customer's currency.
    orders: typeof printLog !== 'undefined' ? printLog : [], clients: typeof clients !== 'undefined' ? clients : [],
    number: cnNumber,
  });
  if (!out.ok) { toast(creditNoteRefusal(out, order), 'warning', out.error === 'changed' ? 9000 : undefined); await releaseCreditNoteNumber(taken); return; }
  if (stampAfter && !order.invoiceTax) InvoiceDocument().stampInvoiceTax(order, settings);
  // Credited in full: its gift-card money goes back to the cards (money fuzz r6).
  if (order.creditedAt) restoreGiftCardsOnReversal(order);
  saveAll();
  runReversalEffects(order, out.effects);
  await renderCreditNotePaper(order, out.note, { R, S, taxProfile, digits, issued });
  // Printed: from here its number may be in the customer's hands, so it is never renumbered
  // (lib/invoice-reversal.js renumberCreditNote refuses it).
  out.note.printedAt = new Date().toISOString();
  saveAll();
  setTimeout(() => window.print(), 80);
}

/**
 * A credit note's paper into the print area (lib/invoice-reversal.js creditNoteHtml + its ZATCA QR).
 * `issued` is the host's values; a note that kept its own (`note.issued`) prints those.
 */
async function renderCreditNotePaper(order, note, { R, S, taxProfile, digits, issued, reprint }) {
  const kept = note && note.issued && typeof note.issued === 'object' ? note.issued : {};
  const sellerName = kept.shopName || issued.shopName;
  // As the paper says it (#3197 review 3): a kept VAT number, empty included, else today's.
  const { vatNumber } = R.creditNotePaperFacts(note, issued);
  // The ZATCA QR, as the invoice draws its own (lib/invoice-reversal.js creditNoteQr: Phase 1, the
  // note's total and VAT as positive riyals). Refused like the invoice's when a tag cannot be filled.
  const figures = R.creditNoteFigures(order, note, taxProfile, digits);
  const qr = R.creditNoteQr(order, note, { settings: S, sellerName, vatNumber, figures });
  let qrSvg = '';
  let qrProblem = null;
  if (qr.show && !qr.ok) {
    qrProblem = (qr.missing || []).map((k) => t(k)).join(' · ');
    if (typeof toast === 'function') toast(t('inv.qr_not_compliant') + ' — ' + qrProblem, 'error', 12000);
  } else if (qr.show && window.hubAPI?.generateQR) {
    try { qrSvg = await window.hubAPI.generateQR(buildZatcaTLV(qr.fields), { width: 140, margin: 1 }); }
    catch (e) { console.error('Credit note QR error:', e); qrProblem = t('inv.qr_failed'); }
  }
  const area = $('#invoice-print-area');
  const doc = R.creditNoteHtml(order, note, {
    t, i18n, escapeHtml, formatPrintDate, settings: S, clients: typeof clients !== 'undefined' ? clients : [],
    // At the job's currency's own digits (a Kuwaiti dinar has three), as the figures were worked out.
    fmtMoney: (n) => R.roundAt(n, digits).toFixed(digits),
    shopName: issued.shopName, logo: safeBizLogo(), BRAND_MARK_SVG,
    currencySymbol: escapeHtml(issued.currencySymbol),
    jobRef: issued.jobRef, invoiceNumber: issued.invoiceNumber,
    clientName: issued.clientName, clientSub: issued.clientSub,
    vatNumber: issued.vatNumber, shopAddress: issued.shopAddress,
    taxProfile, digits, qr, qrSvg, qrProblem,
    today: localDateStr(),
    reprint: reprint === true,
  });
  area.innerHTML = doc.html;
}

/**
 * A credit note the book holds, ready to print or send AS ISSUED (#3174; the Mac's "Print again"). A
 * CARRIED note (a split's share) has no number until its first print or send: main gives it one, once,
 * in its write (lib/main/invoice-numbers.js ensureCreditNote), so the shop's one sequence is shared
 * with the Mac and the phone. → the note, or null (said) when it could not be numbered.
 */
async function prepareCreditNotePaper(orderId, noteId) {
  // THE NOTE AS THE BOOK HOLDS IT, read again after every wait: a sync puts another object in its place.
  const live = () => {
    const o = printLog.find((x) => x && String(x.id) === String(orderId));
    const n = o && (o.creditNotes || []).find((x) => x && String(x.id) === String(noteId));
    return n ? { order: o, note: n } : null;
  };
  const got = live();
  if (!got) return null;
  let { order, note } = got;
  const R = Reversal();
  const S = InvoiceDocument().issuedSettings(order, settings);
  const linkedClient = order.clientId ? clients.find((c) => c.id === order.clientId) : null;
  const taxProfile = KhaytTax.profileFromSettings(S);
  const issued = creditNoteIssuedNow(order, S, R, linkedClient);
  // A CARRIED note is numbered AND frozen at its first print or send (#3197 review 2): its date, what
  // the paper says and its VAT, in main's write with the number, as a new note is stamped at issue.
  const unnumbered = !(typeof note.number === 'string' && note.number);
  if (note.carried === true && (unnumbered || !note.issuedAt)) {
    let why = '';
    const now = new Date().toISOString();
    if (typeof hasMainNumbers === 'function' && hasMainNumbers()) {
      try {
        if (typeof flushSave === 'function') await flushSave();
        const r = await numbersFromMain({ op: 'ensureCreditNote', orderId: order.id, noteId: note.id, issued, tax: taxProfile });
        if (!r || !r.number || r.number === R.creditNoteNumber(order, {})) throw new Error('no_number');
        // The note as main saved it: the window keeps what is on disk.
        const now = live();
        if (now) Object.assign(now.note, r.note && typeof r.note === 'object' ? r.note : { number: r.number });
      } catch (e) { why = e && e.result && e.result.error === 'counter' ? 'cn.counter_stuck' : 'cn.not_numbered'; }
      // Whatever came of it, the note is read once more: another computer may have numbered it meanwhile. It
      // prints with its own number or not at all, never as CN-<job id> (lib/invoice-reversal.js paperNumber).
      const now = live();
      if (!now) { toast(t('cn.gone'), 'warning', 9000); return null; }
      ({ order, note } = now);
      if (!R.paperNumber(order, note)) { toast(t(why || 'cn.not_numbered'), 'error', 9000); return null; }
    } else {
      if (!R.ensureCreditNoteNumber(order, note, settings, printLog, new Date().getFullYear())) {
        toast(t('cn.counter_stuck'), 'error', 9000);
        return null;
      }
      R.freezeCarriedNote(order, note, { issued, tax: taxProfile, settings, now });
      saveAll();
    }
  }
  await renderCreditNotePaper(order, note, {
    R, S, taxProfile, digits: creditNoteDigits(order), issued, reprint: true,
  });
  return live() || { order, note };
}

/** "Print again": the note as issued, on paper. */
async function reprintCreditNote(orderId, noteId) {
  const got = await prepareCreditNotePaper(orderId, noteId);
  if (!got) return;
  if (!got.note.printedAt) { got.note.printedAt = new Date().toISOString(); saveAll(); }
  setTimeout(() => window.print(), 80);
}

/** "Send": the note as issued, as a PDF shared with the customer (as the invoice's Share does). */
async function sendCreditNote(orderId, noteId) {
  const got = await prepareCreditNotePaper(orderId, noteId);
  if (!got) return;
  const { order, note } = got;
  await new Promise((r) => setTimeout(r, 60));
  const number = Reversal().creditNoteNumber(order, note);
  let pdfPath = null;
  if (window.hubAPI?.exportPDF) {
    try { pdfPath = await window.hubAPI.exportPDF({ askWhere: false, defaultName: `${number}.pdf` }); }
    catch (e) { console.error(e); }
  }
  if (!pdfPath) { toast(t('inv.pdf_failed'), 'error', 6000); return; }
  const client = order.clientId ? clients.find((c) => c.id === order.clientId) : null;
  if (!client?.phone) toast(t('inv.no_phone'), 'info', 3200);
  // Sent only once the share has OPENED (#3197 review): a share that failed to open sent nothing.
  let opened = false;
  if (window.hubAPI?.shareWhatsApp) {
    try {
      opened = (await window.hubAPI.shareWhatsApp({ phone: client?.phone || '', message: t('cn.send_message', { number }), pdfPath })) === true;
    } catch (e) { console.error(e); }
  }
  if (!opened) { toast(t('cn.share_failed'), 'error', 6000); return; }
  // Sent: its number may be in the customer's hands (renumberCreditNote refuses it from here).
  if (!note.sentAt) { note.sentAt = new Date().toISOString(); saveAll(); }
}

/* --- extracted 18410-18484 --- */
function generateDeliveryNote(id) {
  const order = printLog.find(o => o.id === id);
  if (!order) return;
  const area = $('#invoice-print-area');
  // The paper is lib/shop-documents.js, which the Mac app prints as well.
  area.innerHTML = KhaytShopDocuments.deliveryNoteHtml(order, shopDocumentContext(order));
  setTimeout(() => window.print(), 80);
}

/* --- extracted 18489-18502 --- */
async function generateMilestoneInvoice(orderId, milestone) {
  const order = printLog.find(o => o.id === orderId);
  if (!order || !milestone || refuseWithoutPrice(order)) return;
  // A PROFORMA, one line (Turki, Nov 2026). This printed a tax invoice under
  // the job's own number, listing every part at full price above the smaller
  // milestone total, with a ZATCA QR for an amount that was never the
  // invoice's. The job keeps its one tax invoice; each milestone is a request
  // for part of the money — the same paper the Mac prints
  // (lib/invoice-document.js `milestone`).
  milestone.issuedAt = localDateStr();
  saveAll();
  await renderInvoiceForOrder(order, {
    proforma: true,
    milestone: {
      label: milestone.label || '',
      percentage: +milestone.percentage || 0,
      amount: +milestone.amount || 0,
      total: +order.price || 0,
    },
  });
}

/* --- extracted 18874-19253 --- */
/**
 * Put the invoice on the screen so it can be printed.
 *
 * THE DOCUMENT ITSELF IS lib/invoice-document.js. It used to be four hundred
 * lines here, which meant the only thing that could produce a Khayt invoice was
 * this window — and the native Mac app could take a job, price it and be paid
 * for it without being able to give anybody a receipt.
 *
 * What stays is the element, and the one thing a string cannot do: rewriting
 * the digits of laid-out elements when a shop reads Arabic-Indic numerals.
 */
function renderInvoice(order, money) {
  const area = $('#invoice-print-area');
  if (!area) return;
  const D = InvoiceDocument();
  // The settings and the seller the invoice is drawn with: an issued invoice's own (renderInvoiceForOrder
  // passes lib/invoice-document.js issuedSettings), else today's.
  const docSettings = (money && money.settings) || settings;
  const docShopField = (money && typeof money.shopField === 'function') ? money.shopField : shopField;
  const out = D.invoiceHtml(order, Object.assign({}, money, {
    // The plain figure, as the Mac hands it (lib/invoice-document.js is shared): the paper groups its own digits
    // (groupDigits, #3301), so a screen's grouping never reaches it twice.
    settings: docSettings, clients, CURRENCIES, i18n, t, escapeHtml, fmtMoney: (typeof fmtMoneyPlain === 'function' ? fmtMoneyPlain : fmtMoney),
    // The book, so the Paid / Balance due rows count a payment carried in from a voided invoice.
    orders: typeof printLog !== 'undefined' ? printLog : [],
    // Neither the printed date nor the contact line under the bill-to name is
    // passed in: both are the document's own rules now, so this window and the
    // Mac app print the same invoice. `formatPrintDate` below is still the way
    // in for the other documents — delivery notes, credit notes, work orders.
    shopField: docShopField, safeBizLogo, safeCssColor, BRAND_MARK_SVG,
    orderCurrency: (typeof orderCurrency === 'function') ? orderCurrency : null,
    clientCurrency, payStatus, hijriDate, toArabicNumerals,
    // Named rather than reached for. The document used to call this window's
    // `getClientTier` as a free variable, which is why the Mac app could not
    // build an invoice for a customer at all once loyalty was on.
    clientTier: (order.clientId && typeof getClientTier === 'function')
      ? getClientTier(order.clientId) : null,
  }));
  area.innerHTML = out.html;
  if (out.arabicNumerals) {
    // TEXT NODES, not `textContent`.
    //
    // Assigning `el.textContent` replaces everything inside the element with
    // one flat string, so it did not only change the digits — it deleted the
    // markup. `.biz-meta` holds the address in its own paragraphs and the
    // contact line in another; they came out as one run. `.amount` holds a
    // span for the currency; it lost its styling. And the `<bdi>` that keeps a
    // phone number the right way round was removed along with them, which put
    // the number back to front for exactly the shops that had asked for Arabic
    // digits.
    area.querySelectorAll(out.selector).forEach((el) => {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        node.nodeValue = toArabicNumerals(node.nodeValue);
      }
    });
  }
}

/* The number a document names this job by: the one its paper prints
   (lib/invoice-document.js documentNumber). The payment QR's reference, a
   credit note's "reversal of", the ZATCA XML, a payment link and the invoice
   export all name it this way. Before, they read `invoiceNumber || id` while
   the paper printed the id, so for a shop whose invoice prefix differs from
   its numbering prefix the customer paid with INV-… against an ATH-… invoice. */
function invoiceDocNumber(order) {
  return InvoiceDocument().documentNumber(order, settings);
}

/** The document, however this file happens to be loaded. */
function InvoiceDocument() {
  if (InvoiceDocument.cached) return InvoiceDocument.cached;
  if (typeof globalThis !== 'undefined' && globalThis.KhaytInvoiceDocument) {
    InvoiceDocument.cached = globalThis.KhaytInvoiceDocument;
    return InvoiceDocument.cached;
  }
  try { InvoiceDocument.cached = require('../lib/invoice-document.js'); }
  catch (e) { InvoiceDocument.cached = null; }
  return InvoiceDocument.cached;
}

// Pretty date for invoice headers — e.g. "21 May 2026". The rule is in
// lib/print-date.js so the Mac app prints the same one; this is the renderer's
// way in, kept because a dozen documents call it by this name.
function formatPrintDate(isoDate) {
  const dates = (typeof globalThis !== 'undefined' && globalThis.KhaytPrintDate)
    || require('../lib/print-date.js');
  return dates.printDate(isoDate, localeTag());
}

// The Khayt mark, inlined for the invoice header.
// Inline rather than a file reference: the invoice is rendered to a
// standalone HTML document for print, where a relative asset path has
// nothing to resolve against. currentColor so it prints in the
// document's ink instead of carrying a brand colour onto the paper.
const BRAND_MARK_SVG = `<svg viewBox="300 110 424 760" xmlns="http://www.w3.org/2000/svg" fill="currentColor" aria-hidden="true"><rect x="497" y="130" width="30" height="60" rx="12"/><rect x="420" y="176" width="184" height="118" rx="26"/><rect x="452" y="294" width="120" height="22" rx="8"/><path d="M466 316H558L528 362H496Z"/><circle cx="512" cy="396" r="30"/><path d="M368 512C350 480 380 452 424 458C520 472 612 464 688 460C560 488 362 566 354 694C346 816 470 860 690 810" fill="none" stroke="currentColor" stroke-width="64" stroke-linecap="round"/></svg>`;;

  const api = {
    // Called from app-boot.js, clients.js and lan-owed-drain.js: private to this file, every one
    // of those calls was skipped by its typeof guard and the buyer was never stamped there (CI).
    stampIssuedInvoice,
    nextInvoiceNumber,
    hasMainNumbers,
    numbersFromMain,
    nextInvoiceNumbers,
    sweepUnnumbered,
    knownComputer, adoptSelf, adoptLinked, numberedTwiceText,
    allocateForNewJob,
    ensureNumberOnDisk, askClaimedNumbers, numberSync,
    reprintCreditNote,
    sendCreditNote,
    ensureOrderInvoiceNumber, numberArrivedPhoneJobs, renderVoidedBlock,
    invoiceDocNumber,
    nextQuoteSeq, numbersFromMain,
    generateClientStatement,
    openStatementRange,
    exportClientInvoices,
    approveQuote,
    rejectQuote,
    renderInvoiceNumberingSection,
    renderAdoptBlock, adoptFrom,
    reviseQuote,
    openQuoteRevisionsModal,
    exportInvoicePDF,
    refuseInvoiceWithoutNumber,
    refuseWithoutPrice,
    storeLetsAsk,
    owedText,
    priceNeededText,
    shareInvoiceWhatsApp,
    sendStatusWhatsApp,
    sendPaymentReminder,
    sendQuoteFollowUp,
    markQuoteShared,
    shareTrackingWhatsApp,
    renderInvoiceForOrder,
    generateProformaInvoice,
    buildZatcaTLV,
    buildZatcaInvoiceXml,
    buildZatcaPhase2TLV,
    submitOrderToZatca,
    zatcaPhase2Ready,
    zatcaSubmissionStatusLabel,
    generateInvoice,
    voidInvoice,
    openCreditNoteModal,
    generateCreditNote,
    generateDeliveryNote,
    generateMilestoneInvoice,
    renderInvoice,
    formatPrintDate,
  };

  global.BRAND_MARK_SVG = BRAND_MARK_SVG;
  Object.assign(global, api);
  api.zatcaQrReadiness = zatcaQrReadiness;
  global.KhaytInvoicing = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
