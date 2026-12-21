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
const FIELDS = ['invoiceNumber', 'invoiceNum', 'numberOwed', 'numberedOnArrival', 'issueDate', 'issuedAt', 'numberedBy', 'voidedNumbers', 'renumberedFrom'];
const view = (o, noIssuedAt) => {
  const out = { id: o.id };
  for (const k of FIELDS) if (o[k] !== undefined && !(noIssuedAt && k === 'issuedAt')) out[k] = o[k];
  if (noIssuedAt && Array.isArray(out.voidedNumbers)) out.voidedNumbers = out.voidedNumbers.map((v) => { const c = Object.assign({}, v); delete c.issuedAt; return c; });
  return out;
};
const m = (held, inc) => { const l = [clone(inc)]; N.keepNumbers(l, [clone(held)]); return l[0]; };
for (const [g, f] of [['KhaytSync', 'sync.js'], ['KhaytStockLedger', 'stock-ledger.js'], ['KhaytStoreValidate', 'store-validate.js'], ['KhaytExpenseBook', 'expense-book.js']]) {
  try { global[g] = global[g] || L(f); } catch (_) { /* optional */ }
}
const SD = L('lan-store-deltas.js');

for (const c of V.cases) {
  test(`${c.kind}: ${c.name}`, () => {
    if (c.kind === 'merge') {
      const log = [clone(c.incoming)];
      const settled = [];
      const opts = { settled };
      if (c.brought) opts.incoming = clone(c.brought);
      assert.deepEqual(N.keepNumbers(log, [clone(c.held)], opts), c.expect.kept);
      assert.deepEqual(settled, c.expect.settled);
      assert.deepEqual(view(log[0]), c.expect.job);
    } else if (c.kind === 'merge3') {
      const [a, b, d] = c.copies;
      for (const [x, y, z] of [[a, b, d], [a, d, b], [b, a, d], [b, d, a], [d, a, b], [d, b, a]]) {
        assert.deepEqual(view(m(m(x, y), z)), c.expect.job);
        assert.deepEqual(view(m(x, m(y, z))), c.expect.job);
      }
    } else if (c.kind === 'allocate') {
      const b = clone(c.book);
      assert.equal(N.allocateInvoice(b.settings, c.year, b.printLog).number, c.expect.number);
      assert.equal(b.settings.invNumNext, c.expect.invNumNext);
      assert.equal(b.settings.invNumYear, c.expect.invNumYear);
    } else if (c.kind === 'arrival') {
      const b = clone(c.book);
      const opts = {};
      if (c.only !== undefined) opts.only = c.only;
      if (c.now !== undefined) opts.now = c.now;
      assert.deepEqual(N.numberOnArrival(b, c.year, c.computer, opts), c.expect.given);
      assert.deepEqual(N.numberOnArrival(b, c.year, c.computer, opts), c.expect.again, 'a second run numbers nothing');
      assert.equal(b.settings.invNumNext, c.expect.invNumNext);
      assert.equal(b.settings.invNumYear, c.expect.invNumYear);
      assert.deepEqual(b.printLog.map((o) => view(o, c.localNow)), c.expect.jobs);
      assert.deepEqual(b.printLog.map((o) => PT.invoiceDate(o)), c.expect.taxDates);
      assert.deepEqual(b.printLog.map((o) => PT.paperDate(o)), c.expect.paperDates);
      for (const o of b.printLog) {
        if (c.expect.given.includes(o.id)) assert.equal(o.issuedAt, new Date(c.now).toISOString(), 'issuedAt is the moment');
      }
    } else if (c.kind === 'adopt_return') {
      const bookB = { settings: clone(c.bookB.settings), printLog: [clone(c.job)], clients: [] };
      assert.deepEqual(N.adopt(bookB, 'compB', 'compA', [c.job.id], 2026, new Date(c.adoptAt), clone(c.seen)), c.expect.adopted);
      const bookA = { settings: clone(c.bookA.settings), printLog: [clone(c.job)], clients: [] };
      assert.deepEqual(N.numberOnArrival(bookA, 2026, 'compA', { only: [c.job.id], now: c.arriveAt }), c.expect.givenA);
      assert.deepEqual(view(bookB.printLog[0], c.localNow), c.expect.atB);
      assert.deepEqual(view(bookA.printLog[0], c.localNow), c.expect.atA);
      assert.equal(bookA.printLog[0].issuedAt, new Date(c.arriveAt).toISOString());
      const two = [clone(bookB.printLog[0])]; N.keepNumbers(two, [clone(bookA.printLog[0])]);
      const one = [clone(bookA.printLog[0])]; N.keepNumbers(one, [clone(bookB.printLog[0])]);
      assert.deepEqual(view(two[0], c.localNow), c.expect.mergedAintoB);
      assert.deepEqual(view(one[0], c.localNow), c.expect.mergedBintoA);
      assert.deepEqual(N.voidedToCheck(one), c.expect.toCheck);
      assert.equal(N.allocateInvoice(clone(bookA.settings), 2026, [one[0]]).number, c.expect.nextOnA);
    } else if (c.kind === 'phone_write') {
      const g = { deltas: [{ collection: 'printLog', record: clone(c.record), baseRev: 3 }] };
      assert.deepEqual(SD.phoneNeverNumbers(g, { printLog: c.held ? [clone(c.held)] : [] }), c.expect.stamped);
      assert.deepEqual(g.deltas[0].record, c.expect.record);
    } else if (c.kind === 'phone_fold') {
      const book = { settings: { invPrefix: 'INV', invNumNext: 43, invNumYear: 2026, currency: 'SAR' }, printLog: c.held ? [clone(c.held)] : [], clients: [], tombstones: [] };
      const delta = { collection: 'printLog', record: clone(c.record) };
      if (c.baseRev !== null) delta.baseRev = c.baseRev;
      const out = SD.fold(book, { deltas: [delta], tombstones: [], handlesStale: true, handlesRefused: true }, { computer: c.computer, now: c.now, uid: () => 'AL1' });
      assert.ok(!out.status, 'the write is taken');
      const j = out.store.printLog.find((x) => x.id === c.record.id);
      assert.deepEqual(out.numbered, c.expect.numbered, 'stamped: a rev above the phone\'s');
      assert.deepEqual(view(j, true), c.expect.job);
      assert.equal(j.rev, c.expect.rev);
    } else if (c.kind === 'dates') {
      assert.equal(PT.invoiceDate(c.order), c.expect.taxDate);
      assert.equal(Pnl.taxPointDate ? Pnl.taxPointDate(c.order) : PT.invoiceDate(c.order), c.expect.taxPointDate);
      assert.equal(PT.paperDate(c.order), c.expect.paperDate);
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
  assert.deepEqual(yb.paperDates, ['2027-01-02'], 'printed the day it was numbered');
  assert.deepEqual(yb.taxDates, ['2026-12-30'], 'the tax period does NOT follow issueDate in this release');
  assert.equal(V.cases.find((c) => c.kind === 'tax_point' && /^owed its number/.test(c.name)).expect.isTaxPoint, false);
});

// The 4.16 reviewer's script, as a test: the real fold, a phone's write about Y on a stale computer A.
test('the reviewer\'s race: a phone\'s write about Y no longer numbers X, which waits in a stale book', () => {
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

test('a phone never numbers: the real fold takes a phone\'s copy with the book\'s number, and a new job with none (L7)', () => {
  const held = { id: 'PQ1', status: 'completed', price: 50, date: '2026-12-10', timestamp: '2026-12-10T09:00:00Z', rev: 3, updatedAt: '2026-12-10T09:00:00Z',
    invoiceNumber: 'INV-2026-0042', invoiceNum: 'INV-2026-0042', numberedOnArrival: true, issueDate: '2026-12-20', issuedAt: '2026-12-20T08:00:00.000Z', numberedBy: 'compB' };
  const book = { settings: { invPrefix: 'INV', invNumNext: 43, invNumYear: 2026, currency: 'SAR' }, printLog: [held], clients: [], tombstones: [] };
  const forged = Object.assign({}, held, { rev: 4, updatedAt: '2026-12-21T09:00:00Z', notes: 'x', invoiceNumber: 'INV-2026-0001', invoiceNum: 'INV-2026-0001',
    issuedAt: '2099-01-01T00:00:00.000Z', numberedBy: 'compZ' });
  const fresh = { id: 'PQ2', status: 'pending', price: 9, date: '2026-12-21', timestamp: '2026-12-21T09:00:00Z', rev: 1, updatedAt: '2026-12-21T09:00:00Z',
    invoiceNumber: 'INV-2026-0999', issuedAt: '2099-01-01T00:00:00.000Z' };
  const out = SD.fold(clone(book), { deltas: [{ collection: 'printLog', record: forged, baseRev: 3 }, { collection: 'printLog', record: fresh }], tombstones: [], handlesStale: true, handlesRefused: true },
    { computer: 'compA', now: '2026-12-21T10:00:00Z', uid: () => 'AL3' });
  assert.ok(!out.status, 'the write is taken');
  const a = out.store.printLog.find((o) => o.id === 'PQ1');
  assert.equal(a.notes, 'x', 'the phone\'s edit lands');
  assert.equal(a.invoiceNumber, 'INV-2026-0042');
  assert.equal(a.issuedAt, '2026-12-20T08:00:00.000Z');
  assert.equal(a.numberedBy, 'compB');
  const b = out.store.printLog.find((o) => o.id === 'PQ2');
  assert.equal(b.invoiceNumber, undefined);
  assert.equal(b.issuedAt, undefined);
  assert.deepEqual(out.settled, []);
});

test('the reports name a voided number (M6): voidedNumbersIn, the gap list and the accountant\'s export', () => {
  const log = [{ id: 'P1', invoiceNumber: 'INV-2026-0042', voidedNumbers: [{ number: 'INV-2026-0009', reason: 'duplicate', ok: true }, { number: 'INV-2026-0011', reason: 'duplicate', used: true }] }];
  assert.deepEqual(N.voidedNumbersIn(log), [
    { number: 'INV-2026-0009', id: 'P1', kept: 'INV-2026-0042', ok: true, used: false },
    { number: 'INV-2026-0011', id: 'P1', kept: 'INV-2026-0042', ok: false, used: true },
  ]);
  const inv = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'invoicing.js'), 'utf8');
  assert.match(inv, /N\.voidedNumbersIn\(printLog\)/);
  assert.match(inv, /gaps\.slice\(0, 20\)\.map\(label\)/);
  const exp = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'expenses.js'), 'utf8');
  assert.match(exp, /NV\.voidedNumbersIn\(printLog\)/);
  assert.match(exp, /t\('inv\.twice_export'/);
  for (const loc of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', loc + '.js'), 'utf8');
    for (const k of ['inv.twice_gap_ok', 'inv.twice_gap_waiting', 'inv.twice_gap_waiting_short', 'inv.twice_export']) assert.ok(src.includes(`"${k}"`), `${loc} ${k}`);
  }
});

test('the paper prints paperDate; the tax period keeps invoiceDate (Fable #12, parked)', () => {
  const doc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'invoice-document.js'), 'utf8');
  assert.match(doc, /PTerms\.paperDate\(order\)/);
  const inv = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'invoicing.js'), 'utf8');
  assert.match(inv, /invoiceDate: String\(\(window\.KhaytPaymentTerms && typeof window\.KhaytPaymentTerms\.paperDate === 'function'/);
  const pt = fs.readFileSync(path.join(__dirname, '..', 'lib', 'payment-terms.js'), 'utf8');
  const body = pt.slice(pt.indexOf('function invoiceDate('), pt.indexOf('function paperDate('));
  assert.ok(!/order\.issueDate/.test(body.replace(/\/\/.*$/gm, '')), 'invoiceDate never reads issueDate');
});

test('a cloud merge compares the copies it brought and reports what it settled (L9, L11)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'cloud-inbox.js'), 'utf8');
  assert.match(src, /N\.keepNumbers\(local\.printLog, numbered, \{ incoming: brought, settled: settledNumbers \}\)/);
  const boot = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app-boot.js'), 'utf8');
  assert.match(boot, /payload\.settled/);
  const lan = fs.readFileSync(path.join(__dirname, '..', 'lib', 'lan-server.js'), 'utf8');
  assert.match(lan, /settled: folded\.settled/);
});
