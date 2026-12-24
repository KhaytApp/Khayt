'use strict';
// #3178 review: every window path through main's one allocator; a restore keeps its counters; a split is
// all or nothing; a renumber's undo gives everything back; one job per press; a failed ask is retried.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createStoreIo } = require('../lib/store-io');
const { safeJsonParse } = require('../lib/safe-json');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'product-price', 'product-pricing', 'order-new', 'record-duplicate', 'recurring-orders']) require('../lib/' + f + '.js');
const R = require('../lib/recurring-orders.js');
const { numbersOp } = require('../lib/main/invoice-numbers.js');

const YEAR = new Date().getFullYear();
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function world(book) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-numbers-r-'));
  let held = null;
  const io = createStoreIo({ app: { getPath: () => dir }, fs, crypto, safeJsonParse,
    safeStorage: { isEncryptionAvailable: () => false },
    getStore: () => held, onStoreUpdated: (s) => { held = s; } });
  fs.writeFileSync(io.dataFilePath(), JSON.stringify(book));
  return { io, disk: () => JSON.parse(fs.readFileSync(io.dataFilePath(), 'utf8')), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('review 1: recurring orders take the numbers main gave (dueCount of them) and allocate none themselves', () => {
  const clients = [{ id: 'C', name: 'Acme', recurring: { enabled: true, interval: 'weekly', nextDue: `${YEAR}-01-01`, templateOrderId: 'T' } }];
  const book = [{ id: 'T', clientId: 'C', status: 'completed', price: 50, date: `${YEAR}-01-01`, parts: [] }];
  const now = new Date(`${YEAR}-01-02T09:00:00Z`);
  const n = R.dueCount(clients, book, { now });
  assert.ok(n >= 1, 'something is due');
  const settings = { invNumNext: 777, invNumYear: YEAR };
  const given = Array.from({ length: n }, (_, i) => ({ number: `INV-${YEAR}-${9000 + i}`, seq4: String(9000 + i) }));
  const { created } = R.run(JSON.parse(JSON.stringify(clients)), book.slice(), { settings, now, allocated: given });
  assert.equal(created.length, n);
  assert.deepEqual(created.map((o) => o.invoiceNumber), given.map((g) => g.number));
  assert.equal(settings.invNumNext, 777, 'the window\'s counter is not touched');
  const short = R.run(JSON.parse(JSON.stringify(clients)), book.slice(), { settings: {}, now, allocated: [] });
  assert.equal(short.created.length, 0, 'given none: none made, the cycle stays due');
});

test('review 1: subscription billing and recurring orders number through main (source)', () => {
  const src = read('renderer/clients.js');
  assert.match(src, /numbersFromMain\(\{ op: 'invoices', count: 1 \}\)\)\.numbers\[0\]/);
  assert.match(src, /allocated = \(await numbersFromMain\(\{ op: 'invoices', count: n \}\)\)\.numbers;/);
  assert.match(src, /KhaytRecurringOrders\.run\(clients, printLog, \{ settings, now, tokens, uid, allocated \}\)/);
});

test('review 2: a restore takes the later of the backup\'s counters and the replaced book\'s', async () => {
  const backup = { settings: { invNumNext: 500, invNumYear: YEAR, quoteNumNext: 80, quoteNumYear: YEAR, cnNumNext: 12, cnNumYear: YEAR }, printLog: [], clients: [], inventory: [] };
  const fresh = world({ settings: { invNumNext: 1, invNumYear: YEAR, quoteNumNext: 1, quoteNumYear: YEAR, cnNumNext: 1, cnNumYear: YEAR }, printLog: [] });
  try {
    const r = await fresh.io.restoreSnapshotToDisk(backup);
    assert.equal(r.ok, true, JSON.stringify(r));
    const s = fresh.disk().settings;
    assert.deepEqual([s.invNumNext, s.quoteNumNext, s.cnNumNext], [500, 80, 12], 'a fresh install takes the backup\'s');
  } finally { fresh.done(); }
  const ahead = world({ settings: { invNumNext: 640, invNumYear: YEAR, quoteNumNext: 3, quoteNumYear: YEAR, cnNumNext: 40, cnNumYear: YEAR }, printLog: [] });
  try {
    await ahead.io.restoreSnapshotToDisk(backup);
    const s = ahead.disk().settings;
    assert.deepEqual([s.invNumNext, s.quoteNumNext, s.cnNumNext], [640, 80, 40], 'never back over a number the replaced book gave');
  } finally { ahead.done(); }
});

test('review 3: a split takes every part\'s number first, then builds (source)', () => {
  const src = read('renderer/order-flows.js');
  const fn = src.slice(src.indexOf('async function splitOrderAcrossMachines('));
  const take = fn.indexOf('subNumbers = await nextInvoiceNumbers(groupEntries.length)');
  const loop = fn.indexOf('for (let gi = 0; gi < groupEntries.length; gi++)');
  assert.ok(take > 0 && loop > take, 'the numbers are taken before anything is built');
  assert.match(fn, /const subInvoiceNum = subNumbers\[gi\];/);
});

test('review 4: undoing a renumber of a job whose number was its jobNumber gives it back and drops the new one', () => {
  const job = { id: 'X', status: 'completed', price: 10, date: `${YEAR}-02-01`, jobNumber: `INV-${YEAR}-0005` };
  const book = { settings: { invNumNext: 6, invNumYear: YEAR }, printLog: [job, { id: 'Y', status: 'completed', price: 10, date: `${YEAR}-02-01`, jobNumber: `INV-${YEAR}-0005` }] };
  const re = numbersOp(book, { op: 'renumber', order: job, year: YEAR }).result;
  assert.equal(re.ok, true, JSON.stringify(re));
  const renumbered = Object.assign({}, job, re.fields);
  assert.notEqual(renumbered.jobNumber, job.jobNumber);
  // The renumber saved; the undo runs in MAIN's write on that saved job (#3178 re-check 1).
  const saved = { settings: Object.assign({}, book.settings, re.counters), printLog: [renumbered, book.printLog[1]] };
  const unOut = numbersOp(saved, { op: 'undoRenumber', orderId: 'X', before: re.before, after: re.after });
  const un = unOut.result;
  const back = Object.assign({}, renumbered);
  for (const [k, v] of Object.entries(un.fields)) { if (v === null) delete back[k]; else back[k] = v; }
  assert.equal(back.jobNumber, `INV-${YEAR}-0005`);
  assert.equal(back.invoiceNumber, undefined, 'the number renumber gave is gone');
  assert.equal(back.renumberedFrom, undefined);
  const onDisk = unOut.book.printLog[0];
  assert.equal(onDisk.jobNumber, `INV-${YEAR}-0005`, 'and so on disk: a later window save cannot bring it back');
  assert.equal(onDisk.invoiceNumber, undefined);
});

test('review 5 + 6: one job per press; a failed number is asked again and swept at launch (source)', () => {
  assert.match(read('renderer/order-flows.js'), /if \(_loggingPrint\) return;\s*_loggingPrint = true;/);
  assert.match(read('renderer/job-sheet.js'), /if \(creating\) return false;\s*creating = true;/);
  const inv = read('renderer/invoicing.js');
  assert.match(inv, /for \(let attempt = 0; attempt < 3 && !r; attempt\+\+\)/);
  assert.match(inv, /async function sweepUnnumbered\(\)/);
  assert.match(inv, /\.filter\(\(o\) => o && o\.id != null && o\.pendingNumber === true\)/, 'the sweep takes only marked jobs');
  assert.match(inv, /if \(o && OrderNew\(\)\.markNumberPending\(o, [^)]*\(\)\.toISOString\(\), knownComputer\(\)\)\) saveAll\(\);/);
  assert.match(read('renderer/app-boot.js'), /sweepUnnumbered\(\)\.catch/);
});

test('review 7: a new number is in main\'s year whatever year the window sends; a batch is one write', () => {
  const r = numbersOp({ settings: { invNumNext: 1, invNumYear: YEAR }, printLog: [] }, { op: 'invoice', year: 1999 }).result;
  assert.match(r.number, new RegExp(String(YEAR)));
  const batch = numbersOp({ settings: { invNumNext: 4, invNumYear: YEAR }, printLog: [] }, { op: 'invoices', count: 3 });
  assert.deepEqual(batch.result.numbers.map((x) => x.seq4), ['0004', '0005', '0006']);
  assert.equal(batch.book.settings.invNumNext, 7);
});

test('re-check: ensure unmarks a pendingNumber job it numbers; a restored quote takes no number it did not have; a yearless format keeps the higher count', async () => {
  const marked = { settings: { invNumNext: 3, invNumYear: YEAR }, printLog: [{ id: 'P', status: 'pending', price: 10, date: `${YEAR}-03-01`, quoteAcceptedAt: `${YEAR}-03-01`, statusHistory: [{ status: 'quote' }], pendingNumber: true }] };
  const e = numbersOp(marked, { op: 'ensure', orderId: 'P' });
  assert.ok(e.result.number);
  assert.equal(e.book.printLog[0].pendingNumber, undefined);
  // The backup holds Q as a quote; the replaced book had numbered it. The restore keeps it a quote, unnumbered.
  const w = world({ settings: { invNumNext: 9, invNumYear: YEAR }, printLog: [{ id: 'Q', status: 'pending', price: 10, invoiceNumber: `INV-${YEAR}-0008`, invoiceNum: `INV-${YEAR}-0008` }] });
  try {
    await w.io.restoreSnapshotToDisk({ settings: { invNumNext: 9, invNumYear: YEAR }, printLog: [{ id: 'Q', status: 'quote', price: 10 }], clients: [], inventory: [] });
    const q = w.disk().printLog.find((o) => o.id === 'Q');
    assert.equal(q.invoiceNumber, undefined, 'no number the backup\'s quote did not have');
  } finally { w.done(); }
  // No {year} in the format: last year's backup at 900 onto this year's fresh install at 1 keeps 900.
  const y = world({ settings: { invNumNext: 1, invNumYear: YEAR, invNumFormat: '{prefix}-{seq4}' }, printLog: [] });
  try {
    await y.io.restoreSnapshotToDisk({ settings: { invNumNext: 900, invNumYear: YEAR - 1, invNumFormat: '{prefix}-{seq4}' }, printLog: [], clients: [], inventory: [] });
    assert.equal(y.disk().settings.invNumNext, 900);
  } finally { y.done(); }
});

test('#3178 E2E: NO book yet is answered by the window saving first; a book that exists but cannot be read is never written over', async () => {
  const { registerInvoiceNumbers } = require('../lib/main/invoice-numbers.js');
  const handlerFor = (w) => {
    let handler = null;
    registerInvoiceNumbers({ ipcMain: { handle: (_n, fn) => { handler = fn; } }, updateStoreOnDisk: w.io.updateStoreOnDisk,
      bookExists: () => fs.existsSync(w.io.dataFilePath()) });
    return handler;
  };
  // A fresh install: no book file at all → no_book_yet; the window's save lands; the same ask numbers.
  const fresh = world({});
  try {
    fs.rmSync(fresh.io.dataFilePath(), { force: true });
    const handler = handlerFor(fresh);
    const first = await handler(null, { op: 'invoices', count: 2 });
    assert.deepEqual([first.ok, first.error], [false, 'no_book_yet']);
    fs.writeFileSync(fresh.io.dataFilePath(), JSON.stringify({ settings: { invNumNext: 1, invNumYear: YEAR }, printLog: [] }));
    const again = await handler(null, { op: 'invoices', count: 2 });
    assert.equal(again.ok, true);
    assert.equal(again.numbers.length, 2);
  } finally { fresh.done(); }
  // A CORRUPT book on disk (half written): store_unreadable, nothing written, its bytes unchanged.
  const corrupt = world({});
  try {
    const bytes = '{"settings": {"invNumNext": 7, "invNumYe';
    fs.writeFileSync(corrupt.io.dataFilePath(), bytes);
    const out = await handlerFor(corrupt)(null, { op: 'invoices', count: 2 });
    assert.deepEqual([out.ok, out.error], [false, 'store_unreadable'], 'not no_book_yet: the window must not save over it');
    assert.equal(fs.readFileSync(corrupt.io.dataFilePath(), 'utf8'), bytes, 'the corrupt book is untouched');
  } finally { corrupt.done(); }
  // The window saves its copy ONLY on no_book_yet.
  const src = read('renderer/invoicing.js');
  assert.match(src, /r\.error === 'no_book_yet' && typeof flushSave === 'function'\) \{\s*await flushSave\(\);\s*r = await window\.hubAPI\.numbers\(req\);/);
  assert.doesNotMatch(src, /r\.error === 'store_unreadable' && typeof flushSave/);
  assert.match(read('main.js'), /bookExists: \(\) => fs\.existsSync\(dataFilePath\(\)\)/);
});
