'use strict';
/**
 * ONE PHONE JOB, ONE INVOICE NUMBER, EVEN WHEN TWO COMPUTERS NUMBER IT (Dev Hub for Turki, Dec 21;
 * the 4.16 review's HIGH).
 *
 * A computer no longer used came back with a stale book: a phone's write about one job numbered
 * EVERY job waiting on it (lib/lan-store-deltas.js fold → numberOnArrival over the whole log), among
 * them one the computer that stood in for it (adopt) had numbered meanwhile, and the merge then
 * kept whichever number arrived last, so an issued number silently disappeared. Now:
 *   - only the jobs a write brings in are numbered (fold, and the window's cloud sweep);
 *   - two numbers on one job keep the FIRST ISSUED, and the other is voided on the job and waits
 *     for the owner's OK;
 *   - a late number is issued, dated and counted in the year of the day it was given (issueDate);
 *   - a job still owed its number is no tax point (VAT return, P&L) and no issued invoice.
 * Held to test/fixtures/number-on-arrival-vectors.json, which the Mac's Swift port replays.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = (f) => require(path.join(__dirname, '..', 'lib', f));
global.KhaytCurrencies = L('currencies.js');
global.KhaytTax = L('tax.js');
global.KhaytBusinessScope = L('business-scope.js');
global.KhaytPaymentTerms = L('payment-terms.js');
const N = L('order-new.js');
global.KhaytOrderNew = N;
const PT = global.KhaytPaymentTerms;
const Pnl = L('pnl-report.js');
const AR = L('accounting-rows.js');
const OE = L('order-edit.js');
const V = require('./fixtures/number-on-arrival-vectors.json');

const clone = (v) => JSON.parse(JSON.stringify(v));
const FIELDS = ['invoiceNumber', 'invoiceNum', 'numberOwed', 'numberedOnArrival', 'issueDate', 'numberedBy', 'voidedNumbers', 'renumberedFrom'];
const view = (o) => { const out = { id: o.id }; for (const k of FIELDS) if (o[k] !== undefined) out[k] = o[k]; return out; };

for (const c of V.cases) {
  test(`${c.kind}: ${c.name}`, () => {
    if (c.kind === 'merge') {
      const log = [clone(c.incoming)];
      assert.deepEqual(N.keepNumbers(log, [clone(c.held)]), c.expect.kept);
      assert.deepEqual(view(log[0]), c.expect.job);
    } else if (c.kind === 'arrival') {
      const b = clone(c.book);
      const opts = {};
      if (c.only !== undefined) opts.only = c.only;
      if (c.now !== undefined) opts.now = c.now;
      assert.deepEqual(N.numberOnArrival(b, c.year, c.computer, opts), c.expect.given);
      assert.deepEqual(N.numberOnArrival(b, c.year, c.computer, opts), c.expect.again, 'a second run numbers nothing');
      assert.equal(b.settings.invNumNext, c.expect.invNumNext);
      assert.equal(b.settings.invNumYear, c.expect.invNumYear);
      assert.deepEqual(b.printLog.map(view), c.expect.jobs);
      assert.deepEqual(b.printLog.map((o) => PT.invoiceDate(o)), c.expect.invoiceDates);
      for (const o of b.printLog) {
        if (c.expect.given.includes(o.id)) assert.equal(o.issuedAt, new Date(c.now).toISOString(), 'issuedAt is the moment');
      }
    } else if (c.kind === 'adopt_return') {
      const bookB = { settings: clone(c.bookB.settings), printLog: [clone(c.job)], clients: [] };
      assert.deepEqual(N.adopt(bookB, 'compB', 'compA', [c.job.id], 2026, new Date(c.adoptAt), clone(c.seen)), c.expect.adopted);
      const bookA = { settings: clone(c.bookA.settings), printLog: [clone(c.job)], clients: [] };
      assert.deepEqual(N.numberOnArrival(bookA, 2026, 'compA', { only: [c.job.id], now: c.arriveAt }), c.expect.givenA);
      assert.deepEqual(view(bookB.printLog[0]), c.expect.atB);
      assert.deepEqual(view(bookA.printLog[0]), c.expect.atA);
      const two = [clone(bookB.printLog[0])]; N.keepNumbers(two, [clone(bookA.printLog[0])]);
      const one = [clone(bookA.printLog[0])]; N.keepNumbers(one, [clone(bookB.printLog[0])]);
      assert.deepEqual(view(two[0]), c.expect.mergedAintoB);
      assert.deepEqual(view(one[0]), c.expect.mergedBintoA);
      assert.deepEqual(N.voidedToCheck(one), c.expect.toCheck);
    } else if (c.kind === 'tax_point') {
      assert.equal(Pnl.isTaxPoint(c.order), c.expect.isTaxPoint);
      assert.equal(AR.isInvoice(c.order), c.expect.isInvoice);
      assert.equal(OE.invoiceIssued(c.order), c.expect.invoiceIssued);
    } else {
      assert.fail('unknown kind ' + c.kind);
    }
  });
}

test('the headlines: 0042 survives either way; the year boundary; owed is no tax point', () => {
  const ar = V.cases.find((c) => c.kind === 'adopt_return').expect;
  assert.equal(ar.mergedAintoB.invoiceNumber, 'INV-2026-0042');
  assert.equal(ar.mergedBintoA.invoiceNumber, 'INV-2026-0042');
  assert.deepEqual(ar.mergedBintoA.voidedNumbers.map((v) => v.number), ['INV-2026-0009']);
  assert.equal(ar.toCheck.length, 1);
  const yb = V.cases.find((c) => /made Dec 30/.test(c.name)).expect;
  assert.equal(yb.jobs[0].invoiceNumber, 'INV-2027-0001');
  assert.deepEqual(yb.invoiceDates, ['2027-01-02']);
  assert.equal(V.cases.find((c) => c.kind === 'tax_point' && /^owed its number/.test(c.name)).expect.isTaxPoint, false);
});

// The 4.16 reviewer's script, as a test: the real fold, a phone's write about Y on a stale computer A.
test('the reviewer\'s race: a phone\'s write about Y no longer numbers X, which waits in a stale book', () => {
  for (const [g, f] of [['KhaytSync', 'sync.js'], ['KhaytStockLedger', 'stock-ledger.js'], ['KhaytStoreValidate', 'store-validate.js'], ['KhaytExpenseBook', 'expense-book.js']]) {
    try { global[g] = global[g] || L(f); } catch (_) { /* optional */ }
  }
  const SD = L('lan-store-deltas.js');
  const X = { id: 'PX0000000001', status: 'completed', price: 50, date: '2026-12-10', timestamp: '2026-12-10T09:00:00Z', numberOwed: 'compA', rev: 3, updatedAt: '2026-12-10T09:00:00Z' };
  const Y = { id: 'PY0000000002', status: 'pending', price: 20, date: '2026-12-20', timestamp: '2026-12-20T09:00:00Z', rev: 1, updatedAt: '2026-12-20T09:00:00Z' };
  const book = { settings: { invPrefix: 'INV', invNumNext: 9, invNumYear: 2026, currency: 'SAR' }, printLog: [Y, X], clients: [], tombstones: [] };
  const Y2 = Object.assign({}, Y, { notes: 'x', rev: 2, updatedAt: '2026-12-21T09:00:00Z' });
  const payload = { deltas: [{ collection: 'printLog', record: Y2, baseRev: 1 }], tombstones: [], handlesStale: true, handlesRefused: true };
  const out = SD.fold(clone(book), payload, { computer: 'compA', now: '2026-12-21T10:00:00Z', uid: () => 'AL1' });
  assert.ok(!out.status, 'the write is taken');
  const x = out.store.printLog.find((o) => o.id === X.id);
  assert.equal(x.invoiceNumber, undefined, 'X is not numbered by a write that did not bring it');
  assert.equal(x.numberOwed, 'compA');
  assert.ok(!(out.numbered || []).includes(X.id));

  // The same phone bringing X itself: numbered, stamped with the write's moment.
  const X2 = Object.assign({}, X, { notes: 'y', rev: 4, updatedAt: '2026-12-21T09:30:00Z' });
  const out2 = SD.fold(clone(book), { deltas: [{ collection: 'printLog', record: X2, baseRev: 3 }], tombstones: [], handlesStale: true, handlesRefused: true },
    { computer: 'compA', now: '2026-12-21T10:00:00Z', uid: () => 'AL2' });
  const x2 = out2.store.printLog.find((o) => o.id === X.id);
  assert.equal(x2.invoiceNumber, 'INV-2026-0009');
  assert.equal(x2.issuedAt, '2026-12-21T10:00:00.000Z');
  assert.equal(x2.numberedBy, 'compA');

  // B's earlier 0042 then meets A's 0009 in a merge: 0042 stands, 0009 voided (the reviewer saw 0009 win).
  const held = [Object.assign({}, x2)];
  const incoming = [Object.assign({}, X, { invoiceNumber: 'INV-2026-0042', invoiceNum: 'INV-2026-0042', numberedOnArrival: true,
    numberedBy: 'compB', issuedAt: '2026-12-20T08:00:00.000Z', issueDate: '2026-12-20' })];
  delete incoming[0].numberOwed;
  assert.deepEqual(N.keepNumbers(incoming, held), [X.id]);
  assert.equal(incoming[0].invoiceNumber, 'INV-2026-0042');
  assert.deepEqual(incoming[0].voidedNumbers.map((v) => v.number), ['INV-2026-0009']);
});

test('a window\'s unnumbered copy saved over the book keeps the number, its issue day and the void (keepIssuedFromDisk)', () => {
  const disk = { id: 'P1', invoiceNumber: 'INV-2026-0042', invoiceNum: 'INV-2026-0042', numberedOnArrival: true, issueDate: '2026-12-20',
    issuedAt: '2026-12-20T08:00:00.000Z', numberedBy: 'compB', voidedNumbers: [{ number: 'INV-2026-0009', reason: 'duplicate' }] };
  const kept = N.keepIssuedFromDisk({ id: 'P1', numberOwed: 'compA', notes: 'edited' }, disk);
  assert.equal(kept.invoiceNumber, 'INV-2026-0042');
  assert.equal(kept.issueDate, '2026-12-20');
  assert.equal(kept.numberedBy, 'compB');
  assert.deepEqual(kept.voidedNumbers, disk.voidedNumbers);
  assert.equal(kept.notes, 'edited');
});

test('the owner\'s OK: okVoided marks it, once; voidedToCheck then lists nothing', () => {
  const o = { id: 'P1', invoiceNumber: 'INV-2026-0042', voidedNumbers: [{ number: 'INV-2026-0009', reason: 'duplicate' }] };
  assert.equal(N.voidedToCheck([o]).length, 1);
  assert.equal(N.okVoided(o, 'INV-2026-0009'), true);
  assert.equal(N.okVoided(o, 'INV-2026-0009'), false);
  assert.equal(N.voidedToCheck([o]).length, 0);
});

test('main\'s ensure stamps the moment; its answer carries the issue fields to the window', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'main', 'invoice-numbers.js'), 'utf8');
  assert.match(src, /ensureInvoiceNumber\(order, settings, year, printLog, clients, \{ computer: self, now: at \}\)/);
  assert.match(src, /'numberedOnArrival', 'issueDate', 'issuedAt', 'numberedBy'\]/);
});

test('the window numbers only what a merge brought, owed to this computer; and shows voided numbers', () => {
  const inv = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'invoicing.js'), 'utf8');
  assert.match(inv, /async function numberArrivedPhoneJobs\(ids\)/);
  assert.match(inv, /N\.owedTo\(o\) === self && brought\.has\(String\(o\.id\)\)/);
  assert.match(inv, /function renderVoidedBlock\(\)/);
  const set = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'settings.js'), 'utf8');
  assert.match(set, /numberArrivedPhoneJobs\(\[\.\.\.ids\]\)/);
  const en = require('../renderer/locales/en.js');
  const dict = en && (en.default || en.en || en);
  const has = (k) => JSON.stringify(dict).includes(`"${k}"`) || fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', 'en.js'), 'utf8').includes(`"${k}"`);
  for (const k of ['inv.twice_title', 'inv.twice_hint', 'inv.twice_row', 'inv.twice_ok']) assert.ok(has(k), k);
});
