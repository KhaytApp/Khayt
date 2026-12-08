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
  assert.match(read('renderer/app-boot.js'), /if \(!order\.invoiceNum && typeof ensureNumberOnDisk === 'function'\) await ensureNumberOnDisk\(id\);/);
  assert.doesNotMatch(read('renderer/app-boot.js'), /order\.invoiceNum = nextInvoiceNumber\(\)/);
  assert.match(read('renderer/lan-owed-drain.js'), /await ensureNumberOnDisk\(order\.id\)/);
  assert.match(read('renderer/order-flows.js'), /allocated,\n  \}\);/);
  assert.match(read('renderer/job-sheet.js'), /allocated: allocated \|\| null,/);
  assert.match(read('preload.js'), /numbers: \(req\) => ipcRenderer\.invoke\('hub:numbers', req\)/);
  assert.match(read('main.js'), /registerInvoiceNumbers\(\{ ipcMain, updateStoreOnDisk \}\)/);
  // The customer's link numbers in its own write, both of its paths.
  assert.equal((read('lib/lan-server.js').match(/N\.ensureInvoiceNumber\(order, settingsNext, new Date\(\)\.getFullYear\(\), next\.printLog, next\.clients \|\| \[\]\)/g) || []).length, 2);
});
