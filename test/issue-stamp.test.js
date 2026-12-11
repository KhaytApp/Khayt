'use strict';
// A job's FIRST invoice number drops an early issue stamp and stamps fresh (#3251 review): every stamper
// numbers first, so a stamp on an unnumbered job is never what was issued, and stamp-once froze it.
// Fable's case: a quote stamped (no buyer VAT, 15%, the old name), then the customer's VAT and CR added,
// the rate set to 5% and the shop renamed; approved, INV-2026-0001 printed the empty buyer, 15%, the
// old seller. One test per path that gives a first number, and the shared vectors.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
require('../lib/tax.js');
const D = require('../lib/invoice-document.js');
for (const f of ['pricing', 'calculator-cost', 'working-week']) require(`../lib/${f}.js`);
const N = require('../lib/order-new.js');
const LR = require('../lib/lan-rest.js');
const { numbersOp } = require('../lib/main/invoice-numbers.js');

const ROOT = path.join(__dirname, '..');
const YEAR = new Date().getFullYear();
// Synthetic shop and buyer: THEN, the day the early stamp was made; NOW, the day of the approval.
const THEN = { enableVat: true, vatRate: 15, vat: '300000000000003', bizEn: 'Old Name', addrEn: 'Riyadh', currency: 'SAR', enableZatca: true };
const NOW = Object.assign({}, THEN, { vatRate: 5, bizEn: 'New Name', invNumYear: YEAR, invNumNext: 1 });
const BUYER = { id: 'c1', nameEn: 'Buyer', vat: '311111111111113', cr: '1010' };
const early = (job) => { D.stampInvoiceParty(job, { id: 'c1' }, THEN); return job; };
const fresh = (o, what) => {
  assert.ok(o.invoiceNumber, what + ': numbered');
  assert.deepEqual(o.invoiceBuyer, { cr: '1010', vat: '311111111111113' }, what + ': the buyer of now');
  assert.equal(o.invoiceTax.rates[0].percent, 5, what + ': the rate of now');
  assert.equal(o.invoiceTax.seller.bizEn, 'New Name', what + ': the seller of now');
  assert.equal(o.invoiceType, 'simplified', what);
};

test('the vectors are what the rule says (regenerate with scripts/write-issue-stamp-vectors.js), and replay', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'write-issue-stamp-vectors.js'), '--check'], { stdio: 'pipe' });
  const { vectors, fields } = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'issue-stamp-vectors.json'), 'utf8'));
  assert.deepEqual(fields, N.ISSUE_STAMP_FIELDS);
  assert.ok(vectors.length >= 9);
  assert.ok(vectors.some((v) => v.op === 'disk') && vectors.some((v) => v.expect.issued === true), 'the #3255 cases are there');
  for (const v of vectors) {
    let job = JSON.parse(JSON.stringify(v.job));
    assert.equal(N.wasIssued(job, v.settings || {}), v.expect.issued, `${v.name}: issued`);
    if (v.op === 'ensure') N.ensureInvoiceNumber(job, v.settings, v.year, [], v.clients);
    else if (v.op === 'renumber') N.renumber(job, v.settings, [], v.year, v.clients);
    else if (v.op === 'disk') job = N.keepIssuedFromDisk(job, v.disk);
    else if (v.op === 'take') N.takeIssueStamp(job, v.fields);
    else assert.fail('unknown op ' + v.op);
    assert.equal(job.invoiceNumber || null, v.expect.invoiceNumber, v.name);
    for (const k of fields) assert.deepEqual(job[k] === undefined ? null : job[k], v.expect[k], `${v.name}: ${k}`);
  }
});

test('lib ensureInvoiceNumber (main, the Mac, the LAN approve): Fable\'s case prints the buyer, rate and seller of now', () => {
  const job = early({ id: 'QUO-2026-0007', status: 'pending', quoteAcceptedAt: '2026-12-10', clientId: 'c1' });
  assert.deepEqual(job.invoiceBuyer, { cr: '', vat: '' }, 'the early stamp, as the bug left it');
  N.ensureInvoiceNumber(job, Object.assign({}, NOW), YEAR, [], [BUYER]);
  fresh(job, 'ensureInvoiceNumber');
});

test('main\'s ensure (lib/main/invoice-numbers.js) writes the fresh stamp, and the window takes it whole', () => {
  const job = early({ id: 'QUO-2026-0007', status: 'pending', quoteAcceptedAt: '2026-12-10', clientId: 'c1' });
  const book = { settings: Object.assign({}, NOW), printLog: [JSON.parse(JSON.stringify(job))], clients: [BUYER] };
  const out = numbersOp(book, { op: 'ensure', orderId: job.id });
  assert.equal(out.result.ok, true);
  fresh(out.book.printLog[0], 'on disk');
  // The window's copy still carries the early stamp: main's answer replaces it, not just fills gaps.
  const mine = JSON.parse(JSON.stringify(job));
  N.takeIssueStamp(mine, out.result.fields);
  for (const k of N.ISSUE_STAMP_FIELDS) assert.deepEqual(mine[k], out.result.fields[k], k);
  // Main without the customer: no buyer in its answer, and none kept in the window.
  const lost = numbersOp(Object.assign({}, book, { clients: [] }), { op: 'ensure', orderId: job.id });
  const mine2 = JSON.parse(JSON.stringify(job));
  N.takeIssueStamp(mine2, lost.result.fields);
  assert.equal(mine2.invoiceBuyer, undefined);
  assert.equal(mine2.invoiceTax.rates[0].percent, 5);
});

test('lib/lan-rest.js: a quote moved on by PATCH gets a fresh stamp; a customer not found gives no buyer', () => {
  const book = (clients) => ({ settings: Object.assign({}, NOW), clients,
    printLog: [early({ id: 'QUO-1', status: 'quote', clientId: 'c1', project: 'Lamp', price: 500, paidAmount: 0, date: '2026-12-01' })] });
  const out = LR.orderPatch(book([BUYER]), 'QUO-1', { status: 'pending' }, { nowMs: Date.now(), viaToken: false });
  fresh(out.store.printLog[0], 'PATCH');
  const gone = LR.orderPatch(book([]), 'QUO-1', { status: 'pending' }, { nowMs: Date.now(), viaToken: false });
  const o = gone.store.printLog[0];
  assert.ok(o.invoiceNumber);
  assert.equal(o.invoiceBuyer, undefined, 'never an empty buyer stamped for good');
  assert.equal(o.invoiceTax.rates[0].percent, 5);
  // And /approve (ensureInvoiceNumber inside the write).
  const ap = LR.orderApprove(book([BUYER]), 'QUO-1', { nowIso: new Date().toISOString() });
  fresh(ap.store.printLog[0], 'approve');
});

test('renumber: a first number stamps fresh and its undo puts the job back as it was; a numbered job keeps its stamp', () => {
  const job = early({ id: 'QUO-2026-0007', status: 'pending', quoteAcceptedAt: '2026-12-10', clientId: 'c1' });
  const was = JSON.parse(JSON.stringify(job));
  const s = Object.assign({}, NOW);
  const before = N.renumberSnapshot(job, s);
  N.renumber(job, s, [], YEAR, [BUYER]);
  fresh(job, 'renumber');
  N.undoRenumber(job, s, before, N.renumberSnapshot(job, s));
  for (const k of ['invoiceNumber', 'invoiceNum', ...N.ISSUE_STAMP_FIELDS]) assert.deepEqual(job[k], was[k], 'undo: ' + k);

  const issued = early({ id: 'QUO-2026-0008', status: 'pending', quoteAcceptedAt: '2026-12-10', clientId: 'c1', invoiceNum: 'INV-2026-0004', invoiceNumber: 'INV-2026-0004' });
  N.renumber(issued, Object.assign({}, NOW), [], YEAR, [BUYER]);
  assert.equal(issued.invoiceTax.rates[0].percent, 15, 'an issued invoice keeps the rate it was issued at');
  assert.deepEqual(issued.invoiceBuyer, { cr: '', vat: '' });
});

// ── #3255 review ─────────────────────────────────────────────────────────────────────────────
// An invoice issued before the number fields existed: its first credit note stamped its tax (15%).
const TAX_THEN = (() => { const j = {}; D.stampInvoiceTax(j, THEN); return j.invoiceTax; })();
const legacyJob = (extra) => Object.assign({ id: 'INV-2024-0012', status: 'completed', clientId: 'c1', price: 100,
  invoiceTax: JSON.parse(JSON.stringify(TAX_THEN)), creditNotes: [{ id: 'cn-1', amount: 10 }] }, extra || {});

test('an invoice issued before the number fields (Fable\'s INV-2024-0012) keeps the tax its credit note says: Renumber, main\'s Renumber and ensure', () => {
  const s = Object.assign({}, NOW);
  const job = legacyJob();
  assert.equal(N.wasIssued(job, s), true);
  N.renumber(job, s, [], YEAR, [BUYER]);
  assert.ok(job.invoiceNumber);
  assert.deepEqual(job.invoiceTax, TAX_THEN, 'renumber: the invoice agrees with its credit note');
  // Main's Renumber (the window asks it), and main's ensure on a legacy accepted quote.
  const book = { settings: Object.assign({}, NOW), clients: [BUYER], printLog: [legacyJob()] };
  const r = numbersOp(book, { op: 'renumber', order: legacyJob(), year: YEAR });
  assert.equal(r.result.ok, true);
  assert.deepEqual(r.result.fields.invoiceTax, TAX_THEN, 'main\'s renumber');
  const q = legacyJob({ id: 'QUO-2024-0003', quoteAcceptedAt: '2024-03-01', status: 'pending' });
  const e = numbersOp({ settings: Object.assign({}, NOW), clients: [BUYER], printLog: [q] }, { op: 'ensure', orderId: q.id });
  assert.equal(e.result.ok, true);
  assert.ok(e.book.printLog[0].invoiceNumber);
  assert.deepEqual(e.book.printLog[0].invoiceTax, TAX_THEN, 'main\'s ensure on a legacy accepted quote');
  // And the LAN's approve path keeps it the same way (ensureInvoiceNumber).
  const lq = legacyJob({ id: 'QUO-2024-0005', quoteAcceptedAt: '2024-03-01', status: 'pending' });
  N.ensureInvoiceNumber(lq, Object.assign({}, NOW), YEAR, [], [BUYER]);
  assert.deepEqual(lq.invoiceTax, TAX_THEN);
});

test('only a credit note proves an unnumbered job was issued: a stray stamp on a storefront order or a same-prefix quote is dropped, and a split stamps their parts fresh (#3255 re-review)', () => {
  // A Salla/Zid order (lib/storefront-webhook.js: pending, no number) with a stray stamp.
  const web = early({ id: 'SALLA-9001', status: 'pending', source: 'salla', clientId: 'c1', price: 100 });
  assert.equal(N.wasIssued(web, NOW), false, 'never issued: the split (renderer/order-flows.js) copies nothing from it');
  N.renumber(web, Object.assign({}, NOW), [], YEAR, [BUYER]);
  fresh(web, 'the storefront order renumbered');
  // A quote whose prefix is the invoice prefix, moved on by the LAN's PATCH.
  const same = Object.assign({}, NOW, { quotePrefix: 'INV', invPrefix: 'INV' });
  const book = { settings: same, clients: [BUYER],
    printLog: [early({ id: 'INV-2026-0040', status: 'quote', clientId: 'c1', project: 'Lamp', price: 500, paidAmount: 0, date: '2026-12-01' })] };
  assert.equal(N.wasIssued(book.printLog[0], same), false);
  const out = LR.orderPatch(book, 'INV-2026-0040', { status: 'pending' }, { nowMs: Date.now(), viaToken: false });
  fresh(out.store.printLog[0], 'the same-prefix quote PATCHed');
  // The one that WAS issued: a credit note on it, its stamp kept, and a split copies it.
  assert.equal(N.wasIssued(legacyJob(), NOW), true);
  assert.equal(N.wasIssued(legacyJob({ creditNotes: [] }), NOW), false, 'an empty list is no credit note');
});

test('the window\'s Renumber through main, the customer not found: main\'s answer replaces the early buyer and kind (MED 3)', () => {
  const s = Object.assign({}, NOW, { enableZatca: false });
  const job = early({ id: 'QUO-2026-0007', status: 'pending', quoteAcceptedAt: '2026-12-10', clientId: 'c-gone' });
  const r = numbersOp({ settings: s, clients: [BUYER], printLog: [JSON.parse(JSON.stringify(job))] }, { op: 'renumber', order: JSON.parse(JSON.stringify(job)), year: YEAR });
  assert.equal(r.result.ok, true);
  // What renderer/settings.js does with the answer.
  const mine = JSON.parse(JSON.stringify(job));
  Object.assign(mine, r.result.fields);
  N.takeIssueStamp(mine, r.result.fields);
  assert.ok(mine.invoiceNumber);
  assert.equal(mine.invoiceBuyer, undefined, 'the early empty buyer is not saved back');
  assert.equal(mine.invoiceType, undefined, 'nor the early kind');
  assert.equal(mine.invoiceTax.rates[0].percent, 5);
  // Object.assign alone kept them: the bug, as the window had it.
  const old = Object.assign(JSON.parse(JSON.stringify(job)), r.result.fields);
  assert.ok(old.invoiceType || old.invoiceBuyer, 'without takeIssueStamp the early stamp stays');
});

test('the window\'s own numbering (no main): the board\'s move and Approve stamp fresh', () => {
  const { setupDom } = require('./helpers/dom.js');
  const dom = setupDom();
  try {
    dom.loadI18n();
    for (const f of ['../renderer/format.js', '../renderer/currency.js', '../renderer/app-helpers.js']) require(f);
    const moved = early({ id: 'QUO-2026-0007', status: 'quote', clientId: 'c1', price: 100 });
    const approved = early({ id: 'QUO-2026-0008', status: 'quote', clientId: 'c1', price: 100 });
    dom.seedState({ settings: Object.assign({}, NOW), clients: [BUYER], printLog: [moved, approved] });
    for (const k of ['saveAll', 'toast', 'renderKanban', 'renderLogs', 'renderDashboard', 'renderQueue']) globalThis[k] = () => {};
    require('../renderer/invoicing.js');
    assert.equal(globalThis.hasMainNumbers(), false, 'no main here: the window numbers');
    assert.equal(globalThis.ensureOrderInvoiceNumber(moved, 'pending'), true);
    fresh(moved, 'the board\'s move');
    globalThis.approveQuote('QUO-2026-0008');
    fresh(approved, 'Approve');
  } finally { dom.teardown(); }
});

test('the window\'s paths call the shared helpers, and a split copies only an issued parent\'s stamp', () => {
  const inv = fs.readFileSync(path.join(ROOT, 'renderer', 'invoicing.js'), 'utf8');
  assert.equal((inv.match(/stampNewlyIssuedInvoice\(order\);/g) || []).length, 2, 'both places a first number is given here');
  assert.match(inv, /OrderNew\(\)\.takeIssueStamp\(order, r\.fields\);/);
  assert.match(inv, /OrderNew\(\)\.stampIssued\(order,/);
  const split = fs.readFileSync(path.join(ROOT, 'renderer', 'order-flows.js'), 'utf8');
  assert.match(split, /NewOrderRules\(\)\.wasIssued\(order, settings\) : \(order\.invoiceNumber \|\| order\.invoiceNum\)\) \{\s*for \(const k of \['invoiceTax', 'invoiceBuyer'\]\)/);
  // #3255 review: Approve asks both spellings (LOW 5); the window's Renumber takes main's stamp whole and
  // gives its own renumber the customers (MED 3).
  assert.match(inv, /if \(!OrderNew\(\)\.hasInvoiceNumber\(order\)\) \{\s*if \(hasMainNumbers\(\)\)/);
  const set = fs.readFileSync(path.join(ROOT, 'renderer', 'settings.js'), 'utf8');
  assert.match(set, /Object\.assign\(order, r\.fields\);[\s\S]{0,240}KhaytOrderNew\.takeIssueStamp\(order, r\.fields\);/);
  assert.match(set, /KhaytOrderNew\.renumber\(order, settings, printLog, year, typeof clients !== 'undefined' \? clients : \[\]\)/);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'lib', 'lan-rest.js'), 'utf8'), /stampInvoiceParty\(/, 'the LAN gives a first number through stampNewlyIssued');
});
