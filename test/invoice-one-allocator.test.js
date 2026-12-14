'use strict';
/**
 * ONE ALLOCATOR (#3166 review). The window numbered on its own copy of the counter while main numbered
 * inside its write chain (the API's /approve, the customer's link): a window number and an API approval
 * landing before the window's save took ONE number. Every allocation now runs in main's chain
 * (lib/main/invoice-numbers.js `hub:numbers`), the counters are main's on every window save
 * (lib/store-io.js keepNumberCountersFromDisk), and an issued number is never written away
 * (keepIssuedNumbersFromDisk). Driven through the REAL write chain (lib/store-io.js), as
 * test/lan-owed-write-race.test.js does.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createStoreIo } = require('../lib/store-io');
const { safeJsonParse } = require('../lib/safe-json');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'product-price', 'product-pricing']) require('../lib/' + f + '.js');
const N = require('../lib/order-new.js');
const LanRest = require('../lib/lan-rest.js');
const { numbersOp, registerInvoiceNumbers } = require('../lib/main/invoice-numbers.js');

const YEAR = new Date().getFullYear();

function world(book) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-numbers-'));
  let held = null;
  const io = createStoreIo({ app: { getPath: () => dir }, fs, crypto, safeJsonParse,
    safeStorage: { isEncryptionAvailable: () => false },
    getStore: () => held, onStoreUpdated: (s) => { held = s; } });
  fs.writeFileSync(io.dataFilePath(), JSON.stringify(book));
  const handlers = {};
  registerInvoiceNumbers({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, updateStoreOnDisk: io.updateStoreOnDisk });
  const disk = () => JSON.parse(fs.readFileSync(io.dataFilePath(), 'utf8'));
  return { dir, io, disk, numbers: (req) => handlers['hub:numbers'](null, req), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const quote = (id) => ({ id, status: 'quote', price: 100, date: `${YEAR}-01-05`, quoteApprovalToken: 'tok-' + id });
const numbersIn = (book) => book.printLog.map((o) => o.invoiceNumber || o.invoiceNum).filter(Boolean);
// The API's approve, as lib/lan-server.js runs it: lib/lan-rest.js orderApprove inside the write chain.
const apiApprove = (w, id) => w.io.updateStoreOnDisk((cur) => {
  const r = LanRest.orderApprove(cur, id, { nowIso: new Date().toISOString() });
  return r.store || cur;
});

test('the window and the API numbering at once: every number is different (20 of each, interleaved)', async () => {
  const quotes = Array.from({ length: 20 }, (_, i) => quote('Q' + i));
  const w = world({ settings: { invNumNext: 1, invNumYear: YEAR }, printLog: quotes });
  try {
    const windowNumbers = [];
    const work = [];
    for (let i = 0; i < 20; i++) {
      work.push(w.numbers({ op: 'invoice', year: YEAR }).then((r) => { assert.equal(r.ok, true); windowNumbers.push(r.number); }));
      work.push(apiApprove(w, 'Q' + i));
    }
    await Promise.all(work);
    const all = windowNumbers.concat(numbersIn(w.disk()));
    assert.equal(all.length, 40);
    assert.equal(new Set(all).size, 40, 'no number given twice: ' + all.sort().join(','));
    assert.equal(w.disk().settings.invNumNext, 41, 'the counter moved once per number');
  } finally { w.done(); }
});

test('the OLD path (the window numbering its own copy) does give one number twice: the race was real', async () => {
  const w = world({ settings: { invNumNext: 1, invNumYear: YEAR }, printLog: [quote('A')] });
  try {
    const windowCopy = JSON.parse(JSON.stringify(w.disk().settings));
    const local = N.allocateInvoiceNumber(windowCopy, YEAR, []);   // the window, on its own copy
    await apiApprove(w, 'A');                                       // the API, before that save lands
    assert.equal(numbersIn(w.disk())[0], local, 'both took ' + local);
  } finally { w.done(); }
});

test('a window save with an OLDER counter and an UNNUMBERED copy of an API-approved job keeps both', async () => {
  const w = world({ settings: { invNumNext: 1, invNumYear: YEAR }, printLog: [quote('A'), quote('B')] });
  try {
    // The window read the book before the API approved A.
    const windowBook = JSON.parse(JSON.stringify(w.disk()));
    await apiApprove(w, 'A');
    const given = numbersIn(w.disk())[0];
    assert.ok(given);
    // The window saves its stale copy: A unnumbered, the counter at 1, B moved on by the shop.
    windowBook.printLog[1].project = 'edited in the window';
    const merged = w.io.mergeStoreSecretsFromDisk(windowBook);
    await w.io.atomicWriteStoreWith(() => { w.io.reconcileMainOwned(merged); return JSON.stringify(merged); });
    const after = w.disk();
    assert.equal(after.printLog[0].invoiceNumber, given, 'the issued number is not written away');
    assert.equal(after.settings.invNumNext, 2, 'the counter is not moved back');
    assert.equal(after.printLog[1].project, 'edited in the window', 'the window\'s own change is written');
    const next = await w.numbers({ op: 'invoice', year: YEAR });
    assert.notEqual(next.number, given, 'the next number is a new one');
  } finally { w.done(); }
});

test('a stale window save of a job the API approved: the disk keeps main\'s fresh stamp whole, not the early one (#3255 review)', async () => {
  // Stamped early (an empty buyer, a kind), its customer not in the book, ZATCA off by the approval.
  const early = Object.assign(quote('A'), { clientId: 'c-gone', invoiceBuyer: { cr: '', vat: '' }, invoiceType: 'simplified' });
  const w = world({ settings: { invNumNext: 1, invNumYear: YEAR, enableVat: true, vatRate: 5 }, clients: [], printLog: [early] });
  try {
    const windowBook = JSON.parse(JSON.stringify(w.disk()));
    await apiApprove(w, 'A');
    const approved = w.disk().printLog[0];
    assert.ok(approved.invoiceNumber);
    assert.equal(approved.invoiceBuyer, undefined, 'the approval stamped fresh');
    assert.equal(approved.invoiceType, undefined);
    // Both merges: the save's first (mergeStoreSecretsFromDisk) and the chain's (reconcileMainOwned).
    const merged = w.io.mergeStoreSecretsFromDisk(windowBook);
    assert.equal(merged.printLog[0].invoiceBuyer, undefined, 'the first merge drops the early buyer');
    await w.io.atomicWriteStoreWith(() => { w.io.reconcileMainOwned(windowBook); return JSON.stringify(windowBook); });
    const after = w.disk().printLog[0];
    assert.equal(after.invoiceNumber, approved.invoiceNumber, 'the number kept');
    assert.equal(after.invoiceBuyer, undefined, 'reconcileMainOwned: the early buyer is not written back');
    assert.equal(after.invoiceType, undefined, 'nor the early kind');
    assert.deepEqual(after.invoiceTax, approved.invoiceTax);
  } finally { w.done(); }
});

test('ensure is idempotent: a re-read that failed asks again and gets THE SAME number, never a second', async () => {
  const w = world({ settings: { invNumNext: 7, invNumYear: YEAR }, printLog: [{ id: 'J', status: 'pending', price: 100, date: `${YEAR}-01-05`, quoteAcceptedAt: `${YEAR}-01-05`, statusHistory: [{ status: 'quote' }] }] });
  try {
    const a = await w.numbers({ op: 'ensure', orderId: 'J', year: YEAR });
    const b = await w.numbers({ op: 'ensure', orderId: 'J', year: YEAR });
    assert.equal(a.ok, true);
    assert.ok(a.number);
    assert.equal(b.number, a.number);
    assert.equal(w.disk().settings.invNumNext, 8, 'one number taken');
  } finally { w.done(); }
});

test('numbersOp: a new job\'s numbers and the numbering form, on the book given (never mutating it)', () => {
  const book = { settings: { invNumNext: 5, invNumYear: YEAR, quoteNumNext: 3, quoteNumYear: YEAR }, printLog: [] };
  const inv = numbersOp(book, { op: 'invoice', year: YEAR });
  assert.equal(inv.result.seq4, '0005');
  assert.equal(inv.book.settings.invNumNext, 6);
  assert.equal(book.settings.invNumNext, 5, 'the book given is not mutated');
  const q = numbersOp(book, { op: 'quote', year: YEAR });
  assert.equal(q.result.seq, '0003');
  const form = numbersOp(book, { op: 'numbering', form: { reset: true }, year: YEAR });
  assert.equal(form.book.settings.invNumNext, 1);
  // newOrder takes the allocated numbers and allocates nothing itself.
  const s = { invNumNext: 99, invNumYear: YEAR };
  const order = N.newOrder({ parts: [{ name: 'p', grams: 10, printTime: 1, baseCost: 1 }], project: 'x' },
    { settings: s, orders: [], now: new Date(), allocated: { invoice: { number: inv.result.number, seq4: inv.result.seq4 } } });
  assert.equal(order.invoiceNum, inv.result.number);
  assert.equal(s.invNumNext, 99, 'the window\'s settings are not touched');
  assert.equal(numbersOp(book, { op: 'nope' }).result.error, 'bad_op');
});

test('the window takes every number from main (source pins)', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const inv = read('renderer/invoicing.js');
  assert.match(inv, /async function nextInvoiceNumber\(\) \{\s*if \(hasMainNumbers\(\)\) return \(await numbersFromMain\(\{ op: 'invoice'/);
  assert.match(inv, /if \(hasMainNumbers\(\)\) \{ Promise\.resolve\(\)\.then\(\(\) => ensureNumberOnDisk\(order\.id\)\); return true; \}/);
  assert.match(read('renderer/app-boot.js'), /if \(!\(order\.invoiceNum \|\| order\.invoiceNumber\) && typeof ensureNumberOnDisk === 'function'\) await ensureNumberOnDisk\(id\);/);
  assert.doesNotMatch(read('renderer/app-boot.js'), /order\.invoiceNum = nextInvoiceNumber\(\)/);
  assert.match(read('renderer/lan-owed-drain.js'), /await ensureNumberOnDisk\(order\.id\)/);
  assert.match(read('renderer/order-flows.js'), /allocated,\n  \}\);/);
  assert.match(read('renderer/job-sheet.js'), /allocated: allocated \|\| null,/);
  assert.match(read('preload.js'), /numbers: \(req\) => ipcRenderer\.invoke\('hub:numbers', req\)/);
  assert.match(read('main.js'), /registerInvoiceNumbers\(\{ ipcMain, updateStoreOnDisk,\s*bookExists:/);
  // The customer's link numbers in its own write, both of its paths.
  assert.equal((read('lib/lan-server.js').match(/N\.ensureInvoiceNumber\(order, settingsNext, new Date\(\)\.getFullYear\(\), next\.printLog, next\.clients \|\| \[\]\)/g) || []).length, 2);
});

// ── CREDIT NOTES: ZATCA's one sequence, through the same allocator (Dev Hub, #3166 review) ──────────

test('credit-note numbers: 30 asked at once are 30 different numbers, and a stale window save keeps the counter and each note\'s number', async () => {
  const job = { id: 'J', status: 'completed', price: 1000, date: `${YEAR}-01-05`, creditNotes: [{ id: 'n1', amount: 10 }] };
  const w = world({ settings: { cnNumNext: 1, cnNumYear: YEAR }, printLog: [job] });
  try {
    const windowBook = JSON.parse(JSON.stringify(w.disk()));   // read before any number was given
    const got = await Promise.all(Array.from({ length: 30 }, () => w.numbers({ op: 'creditNote', year: YEAR })));
    const nums = got.map((r) => r.number);
    assert.equal(new Set(nums).size, 30, nums.join(','));
    assert.equal(w.disk().settings.cnNumNext, 31);
    // Main (one day a phone or the API) gives note n1 its number on disk; the window then saves its copy.
    await w.io.updateStoreOnDisk((cur) => ({ ...cur, printLog: cur.printLog.map((o) => ({ ...o, creditNotes: [{ ...o.creditNotes[0], number: nums[0] }] })) }));
    const merged = w.io.mergeStoreSecretsFromDisk(windowBook);
    await w.io.atomicWriteStoreWith(() => { w.io.reconcileMainOwned(merged); return JSON.stringify(merged); });
    assert.equal(w.disk().settings.cnNumNext, 31, 'the credit-note counter is not moved back');
    assert.equal(w.disk().printLog[0].creditNotes[0].number, nums[0], 'the note keeps the number it was given');
  } finally { w.done(); }
});

test('credit-note renumber and its undo: the undo puts the counter back only while no number was taken since', async () => {
  const job = { id: 'J', status: 'completed', price: 1000, date: `${YEAR}-01-05`,
    creditNotes: [{ id: 'a', amount: 10, number: `CN-${YEAR}-0001` }, { id: 'b', amount: 10, number: `CN-${YEAR}-0001` }] };
  const w = world({ settings: { cnNumNext: 2, cnNumYear: YEAR }, printLog: [job] });
  try {
    const r = await w.numbers({ op: 'renumberCreditNote', order: job, noteId: 'b' });
    assert.equal(r.ok, true);
    assert.notEqual(r.number, `CN-${YEAR}-0001`);
    const undone = await w.numbers({ op: 'undoCreditNoteRenumber', before: r.before, after: r.after });
    assert.equal(undone.restored, true);
    assert.equal(w.disk().settings.cnNumNext, r.before.cnNumNext);
    // Renumber again, then another note takes a number: the undo must NOT put the counter back over it.
    const r2 = await w.numbers({ op: 'renumberCreditNote', order: job, noteId: 'b' });
    await w.numbers({ op: 'creditNote', year: YEAR });
    const late = await w.numbers({ op: 'undoCreditNoteRenumber', before: r2.before, after: r2.after });
    assert.equal(late.restored, false);
    assert.ok(w.disk().settings.cnNumNext > r2.after.cnNumNext - 1, 'the counter stays past every number given');
  } finally { w.done(); }
});

test('credit-note number: judged on the job as on disk in the same write, refused with no number taken (#3317 follow-up)', async () => {
  const jobs = [
    { id: 'J', status: 'completed', price: 1000, date: `${YEAR}-01-05`, creditNotes: [{ id: 'n1', amount: 100, number: `CN-${YEAR}-0001` }] },
    { id: 'V', status: 'completed', price: 500, date: `${YEAR}-01-05`, voidedAt: `${YEAR}-01-06T10:00:00Z` },
    { id: 'F', status: 'completed', price: 200, date: `${YEAR}-01-05`, creditNotes: [{ id: 'n2', amount: 200, number: `CN-${YEAR}-0002` }] },
  ];
  const w = world({ settings: { cnNumNext: 3, cnNumYear: YEAR }, printLog: jobs });
  try {
    const counter = () => w.disk().settings.cnNumNext;
    const cases = [
      [{ orderId: 'J', seenRoom: 950 }, 'changed', 900],
      [{ orderId: 'J', seenRoom: '900.009' }, 'changed', 900],
      [{ orderId: 'V', seenRoom: 500 }, 'voided'],
      [{ orderId: 'F', seenRoom: 0 }, 'nothing_to_credit', 0],
      [{ orderId: 'gone', seenRoom: 10 }, 'not_found'],
      [{ orderId: 'V' }, 'voided'],
    ];
    for (const [ask, error, room] of cases) {
      const r = await w.numbers(Object.assign({ op: 'creditNote', year: YEAR }, ask));
      assert.equal(r.ok, false, JSON.stringify(ask));
      assert.equal(r.error, error, JSON.stringify(ask));
      if (room !== undefined) assert.equal(r.room, room, JSON.stringify(ask));
      assert.equal(counter(), 3, `no number taken: ${JSON.stringify(ask)}`);
    }
    // What the sheet showed, to the cent (and in full, with no seenRoom): numbered, with the counters around it.
    for (const ask of [{ orderId: 'J', seenRoom: 900 }, { orderId: 'J', seenRoom: '900.004' }, { orderId: 'J' }, {}]) {
      const before = counter();
      const r = await w.numbers(Object.assign({ op: 'creditNote', year: YEAR }, ask));
      assert.equal(r.ok, true, JSON.stringify(ask));
      assert.equal(r.number, `CN-${YEAR}-${String(before).padStart(4, '0')}`);
      assert.deepEqual(r.before, { cnNumYear: YEAR, cnNumNext: before });
      assert.deepEqual(r.after, { cnNumYear: YEAR, cnNumNext: before + 1 });
      assert.equal(counter(), before + 1);
    }
  } finally { w.done(); }
});

test('credit-note number given back: only while no number was taken since and no note carries it (#3317 follow-up)', async () => {
  const job = { id: 'J', status: 'completed', price: 1000, date: `${YEAR}-01-05`, creditNotes: [] };
  const w = world({ settings: { cnNumNext: 1, cnNumYear: YEAR }, printLog: [job] });
  try {
    const a = await w.numbers({ op: 'creditNote', year: YEAR, orderId: 'J', seenRoom: 1000 });
    const back = await w.numbers({ op: 'releaseCreditNote', number: a.number, before: a.before, after: a.after });
    assert.equal(back.released, true);
    assert.equal(w.disk().settings.cnNumNext, 1);
    const again = await w.numbers({ op: 'creditNote', year: YEAR });
    assert.equal(again.number, a.number, 'the number given back is the next one given: no gap');
    // Another number taken since: the counter stays past it.
    const b = await w.numbers({ op: 'creditNote', year: YEAR });
    await w.numbers({ op: 'creditNote', year: YEAR });
    const late = await w.numbers({ op: 'releaseCreditNote', number: b.number, before: b.before, after: b.after });
    assert.equal(late.released, false);
    assert.equal(w.disk().settings.cnNumNext, 4);
    // A note carries the number (issued after all): never given back.
    const c = await w.numbers({ op: 'creditNote', year: YEAR });
    await w.io.updateStoreOnDisk((cur) => ({ ...cur, printLog: cur.printLog.map((o) => ({ ...o, creditNotes: [{ id: 'n', amount: 1, number: c.number }] })) }));
    const kept = await w.numbers({ op: 'releaseCreditNote', number: c.number, before: c.before, after: c.after });
    assert.equal(kept.released, false);
    assert.equal(w.disk().settings.cnNumNext, 5);
    // Nothing to go on: nothing moves.
    const none = await w.numbers({ op: 'releaseCreditNote' });
    assert.equal(none.released, false);
    assert.equal(w.disk().settings.cnNumNext, 5);
  } finally { w.done(); }
});

test('a shop\'s FIRST credit-note number given back: the counters are written as values, so the next is 0001 (#3322 review LOW 1)', async () => {
  const job = { id: 'J', status: 'completed', price: 1000, date: `${YEAR}-01-05` };
  for (const [settings, label] of [[{}, 'no counters yet'], [{ cnNumYear: YEAR - 1, cnNumNext: 40 }, 'last year\'s counter']]) {
    const w = world({ settings, printLog: [job] });
    try {
      const a = await w.numbers({ op: 'creditNote', year: YEAR, orderId: 'J', seenRoom: 1000 });
      assert.equal(a.number, `CN-${YEAR}-0001`, label);
      const back = await w.numbers({ op: 'releaseCreditNote', number: a.number, before: a.before, after: a.after });
      assert.equal(back.released, true, label);
      // What the window applies (numbersFromMain skips an undefined counter, and a save keeps the disk's).
      assert.deepEqual({ y: back.counters.cnNumYear, n: back.counters.cnNumNext }, { y: YEAR, n: 1 }, label);
      assert.equal(w.disk().settings.cnNumYear, YEAR, label);
      assert.equal(w.disk().settings.cnNumNext, 1, label);
      const again = await w.numbers({ op: 'creditNote', year: YEAR });
      assert.equal(again.number, `CN-${YEAR}-0001`, `${label}: no gap`);
    } finally { w.done(); }
  }
});

test('the window issues and renumbers credit notes through main (source pins)', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('renderer/invoicing.js'), /taken = await numbersFromMain\(Object\.assign\(\{ op: 'creditNote'/);
  assert.match(read('renderer/invoicing.js'), /numbersFromMain\(\{ op: 'releaseCreditNote'/);
  assert.match(read('renderer/settings.js'), /numbersFromMain\(\{ op: 'renumberCreditNote'/);
  assert.match(read('lib/store-io.js'), /const NUMBER_COUNTERS = \['invNumNext', 'invNumYear', 'quoteNumNext', 'quoteNumYear', 'cnNumNext', 'cnNumYear'\];/);
});
