'use strict';
/** One job, two invoice numbers (Dev Hub, Dec 24): for any job, not only a phone's. lib/order-new.js keepNumbers. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const L = (f) => require(path.join(__dirname, '..', 'lib', f));
for (const [g, f] of [['KhaytTax', 'tax.js'], ['KhaytCurrencies', 'currencies.js'], ['KhaytPaymentTerms', 'payment-terms.js'], ['KhaytOrderNew', 'order-new.js'],
  ['KhaytSync', 'sync.js'], ['KhaytStockLedger', 'stock-ledger.js'], ['KhaytStoreValidate', 'store-validate.js']]) global[g] = L(f);
const N = global.KhaytOrderNew;
const Inbox = L('cloud-inbox.js');
const Main = L('main/invoice-numbers.js');
const V = require('./fixtures/two-numbers-vectors.json');
const clone = (v) => JSON.parse(JSON.stringify(v));

for (const c of V.cases) test(`two numbers: ${c.name}`, () => {
  const log = [clone(c.stands === 'held' ? c.held : c.incoming)], settled = [];
  N.keepNumbers(log, [clone(c.held)], { incoming: [clone(c.incoming)], settled });
  for (const [k, v] of Object.entries(c.want.job)) assert.deepEqual(log[0][k], v, k);
  assert.deepEqual([log[0].renumberedFrom, log[0].voidedNumbers, settled.length > 0], [c.want.job.renumberedFrom, c.want.job.voidedNumbers, c.want.settled]);
});

test('the cases are what the rule says (scripts/write-two-numbers-vectors.js)', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-two-numbers-vectors.js'), '--print'], { encoding: 'utf8' });
  assert.equal(out, fs.readFileSync(path.join(__dirname, 'fixtures', 'two-numbers-vectors.json'), 'utf8'));
});

/** A quote approved on two computers before they synced: each main process gives it a number. */
const quote = { id: 'QUO-2026-0007', jobNumber: 'QUO-2026-0007', status: 'pending', quoteAcceptedAt: '2026-12-24', price: 50, date: '2026-12-20', rev: 2, updatedAt: '2026-12-24T09:00:00.000Z' };
const book = (next) => ({ settings: { invNumYear: 2026, invNumNext: next, currency: 'SAR' }, clients: [], printLog: [clone(quote)] });
const approve = (b, computer, now, rev) => {
  const r = Main.numbersOp(b, { op: 'ensure', orderId: quote.id }, new Date(now), { computer });
  assert.equal(r.result.ok, true, JSON.stringify(r.result));
  Object.assign(r.book.printLog[0], { rev, updatedAt: now });
  return r.book;
};
for (const [a, b] of [[3, 4], [4, 3], [3, 3]]) test(`approved on two computers (rev ${a} and ${b}): both end with the first number, the other is written down and told once`, () => {
  const A = approve(book(11), 'pc-a', '2026-12-24T09:05:00.000Z', a), B = approve(book(10), 'pc-b', '2026-12-24T09:06:00.000Z', b);
  assert.deepEqual([A.printLog[0].invoiceNumber, B.printLog[0].invoiceNumber], ['INV-2026-0011', 'INV-2026-0010']);
  const a0 = clone(A), r1 = Inbox.merge(A, clone(B)), r2 = Inbox.merge(B, a0);
  for (const r of [r1, r2]) {
    const o = r.store.printLog[0];
    assert.equal(o.invoiceNumber, 'INV-2026-0011');
    assert.deepEqual(o.voidedNumbers.map((v) => [v.number, v.reason, v.by]), [['INV-2026-0010', 'duplicate', 'pc-b']]);
    assert.deepEqual(r.settledNumbers, [quote.id]);
    assert.deepEqual(N.voidedToCheck(r.store.printLog).map((v) => [v.kept, v.number]), [['INV-2026-0011', 'INV-2026-0010']]);
    assert.equal(o.issueDate, undefined, 'the day on its paper is still the acceptance');
  }
  // Told once: the settled copies meeting again say nothing new, and an OK stays.
  N.okVoided(r1.store.printLog[0], 'INV-2026-0010'); r1.store.printLog[0].rev = 9;
  const again = Inbox.merge(r2.store, clone(r1.store));
  assert.deepEqual(again.settledNumbers, []);
  assert.deepEqual(N.voidedToCheck(again.store.printLog), []);
  // And the void number is not given to the next job.
  const s = { invNumYear: 2026, invNumNext: 10 };
  assert.equal(N.allocateInvoiceNumber(s, 2026, again.store.printLog), 'INV-2026-0012');
});

test('the shop gives the job a new number: it reaches the other computer with nothing to check', () => {
  const A = approve(book(10), 'pc-a', '2026-12-24T09:05:00.000Z', 3), B = clone(A);
  N.renumber(A.printLog[0], A.settings, A.printLog, 2026, []); A.printLog[0].rev = 4;
  const r = Inbox.merge(B, A);
  assert.deepEqual([r.store.printLog[0].invoiceNumber, r.store.printLog[0].renumberedFrom], ['INV-2026-0011', 'INV-2026-0010']);
  assert.deepEqual([r.settledNumbers, N.voidedToCheck(r.store.printLog)], [[], []]);
});
