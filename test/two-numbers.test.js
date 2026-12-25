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
  for (const k of ['accountingPushedAt', 'accountingPushedFor', 'zatcaSubmission', 'zatcaSubmittedFor', 'creditNotes']) assert.deepEqual(log[0][k], c.want.job[k], k);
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

/* ── THE PROOF THAT A NUMBER WAS USED TRAVELS WITH IT (Fable F1, Dec 24) ── */
const Push = L('accounting-push.js');
const at = (s) => `2026-12-24T09:${s}:00.000Z`;
const copy = (n, min, by, rev, more) => ({ ...clone(quote), rev, updatedAt: at('5' + (rev % 10)), status: 'completed', invoiceNumber: n, invoiceNum: n, issuedAt: at(min), numberedBy: by, ...more });
const USED = {
  accounts: { accountingPushedAt: '2026-12-24T10:00:00.000Z' },
  ZATCA: { zatcaSubmission: { status: 'accepted', uuid: 'u', icv: 12, at: '2026-12-24T10:00:00.000Z' } },
  'a credit note': { creditNotes: [{ id: 'CN1', number: 'CN-2026-0001', amount: 5, issuedAt: '2026-12-24T10:00:00.000Z' }] },
};
const one = (local, cloud) => Inbox.merge({ printLog: [clone(local)] }, { printLog: [clone(cloud)] }, {}).store.printLog[0];
for (const [where, proof] of Object.entries(USED)) test(`the used number is on the older copy (${where}): it stands with its proof, in both merge orders`, () => {
  const A = copy('INV-2026-0100', '00', 'pc-a', 6), B = copy('INV-2026-0200', '01', 'pc-b', 3, proof);
  for (const o of [one(A, B), one(B, A)]) {
    assert.equal(o.invoiceNumber, 'INV-2026-0200');
    assert.deepEqual(o.voidedNumbers.map((v) => [v.number, v.used]), [['INV-2026-0100', undefined]]);
    for (const [k, v] of Object.entries(proof)) assert.deepEqual(o[k], v, k);
    assert.equal(N.numberUsed(o), true);
  }
});
const perms = (a) => (a.length < 2 ? [a] : a.flatMap((x, i) => perms(a.filter((_, j) => j !== i)).map((p) => [x, ...p])));
for (const [where, proof] of Object.entries(USED)) test(`three computers, the last number used (${where}), the other copies newer: one answer in all six orders`, () => {
  const seen = new Set();
  for (const order of perms(['a', 'b', 'c'])) {
    const pcs = { a: copy('INV-2026-0100', '00', 'pc-a', 6), b: copy('INV-2026-0200', '01', 'pc-b', 7), c: copy('INV-2026-0300', '02', 'pc-c', 3, proof) };
    let cloud = null;
    for (let i = 0; i < 4; i++) for (const k of order) {
      const was = JSON.stringify(pcs[k]);
      if (cloud) pcs[k] = one(pcs[k], cloud);
      // A copy the merge settled goes back up as a newer one, as the desktop stamps it.
      if (cloud && JSON.stringify(pcs[k]) !== JSON.stringify(cloud) && JSON.stringify(pcs[k]) !== was) pcs[k].rev = Math.max(pcs[k].rev, cloud.rev) + 1;
      cloud = clone(pcs[k]);
    }
    for (const o of Object.values(pcs)) {
      seen.add(JSON.stringify([o.invoiceNumber, o.voidedNumbers, ...Object.keys(proof).map((k) => o[k])]));
      assert.equal(o.invoiceNumber, 'INV-2026-0300', order.join(''));
      assert.equal(N.numberUsed(o), true, order.join(''));
    }
  }
  assert.equal(seen.size, 1, [...seen].join('\n'));
});
test('a job sent to the accounts under either number is not sent again, and its row says where the voided one went', () => {
  const settings = { currency: 'SAR', accounting: { enabled: true, autoSync: true, webhookUrl: 'https://example.com/hook', format: 'generic' }, accountingSync: { enabled: true, webhookUrl: 'https://example.com/hook' } };
  const paid = { paymentStatus: 'paid', paidAmount: 50 };
  const A = copy('INV-2026-0100', '00', 'pc-a', 3, { ...paid, ...USED.ZATCA }), B = copy('INV-2026-0200', '01', 'pc-b', 6, { ...paid, ...USED.accounts });
  for (const o of [one(A, B), one(B, A)]) {
    assert.equal(o.invoiceNumber, 'INV-2026-0100');
    assert.deepEqual([o.accountingPushedAt, o.accountingPushedFor], ['2026-12-24T10:00:00.000Z', 'INV-2026-0200']);
    assert.equal(Push.wouldPush(o, settings).push, false);
    assert.deepEqual(Push.retryable([o], settings), []);
    assert.deepEqual(N.voidedToCheck([o]).map((v) => [v.number, v.used, v.accounts, v.zatca]), [['INV-2026-0200', true, true, false]]);
  }
  // ZATCA: an accepted invoice, whichever number it was, holds the automatic send back (renderer/invoicing.js maybeAutoSubmitZatca).
  const Z = one(copy('INV-2026-0100', '00', 'pc-a', 6, USED['a credit note']), copy('INV-2026-0200', '01', 'pc-b', 3, USED.ZATCA));
  assert.deepEqual([Z.invoiceNumber, Z.zatcaSubmission.status, Z.zatcaSubmittedFor], ['INV-2026-0100', 'accepted', 'INV-2026-0200']);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'invoicing.js'), 'utf8'), /function maybeAutoSubmitZatca[\s\S]{0,400}zatcaSubmission\?\.status === 'accepted'\) return;/);
});

test('the notice names the number that stands and the void one, and where the void one had gone', () => {
  const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/invoicing.js'), 'utf8');
  const cut = (head) => { const i = src.indexOf(head); assert.ok(i >= 0, head); return src.slice(i, src.indexOf('\n}\n', i) + 3); };
  const job = (id, more) => ({ id, invoiceNumber: `${id}-1`, voidedNumbers: [{ number: `${id}-2`, reason: 'duplicate', ...more }] });
  const box = { printLog: [job('A'), job('B', { used: true, accounts: true, zatca: true })], OrderNew: () => require('../lib/order-new.js'),
    t: (k, p) => `${k}(${Object.values(p || {}).join(',')})`, Set };
  vm.runInNewContext(`${cut('function voidedSentText(')}${cut('function numberedTwiceText(')}this.say = (...ids) => numberedTwiceText(new Set(ids));`, box);
  assert.equal(box.say('A'), 'inv.twice_toast(A-1,A-2) inv.twice_paper(A-2)');
  assert.equal(box.say('B'), 'inv.twice_toast(B-1,B-2) inv.twice_sent_accounts(B-2) inv.twice_sent_zatca(B-2) inv.twice_paper(B-2)');
  assert.equal(box.say('A', 'B'), 'inv.twice_toast_many(2,set.inv_num_title()) inv.twice_sent_accounts(B-2) inv.twice_sent_zatca(B-2)');
  assert.equal(box.say('C'), '');
});

test('a new number undone leaves the withdrawn one voided and seen; a copy that still has it does not bring it back', () => {
  const settings = { invPrefix: 'INV', invNumPrefix: 'INV', invNumYear: 2026, invNumNext: 12 };
  const was = { id: 'J', status: 'pending', jobNumber: 'INV-2026-0010', invoiceNumber: 'INV-2026-0010', invoiceNum: 'INV-2026-0010', issuedAt: '2026-12-24T09:00:00.000Z', numberedBy: 'pc-b' };
  const o = JSON.parse(JSON.stringify(was));
  const before = N.renumberSnapshot(o, settings);
  const gave = N.renumber(o, settings, [o], 2026, []);
  const after = N.renumberSnapshot(o, settings), sentOn = JSON.parse(JSON.stringify(o));
  assert.notEqual(gave, 'INV-2026-0010');
  N.undoRenumber(o, settings, before, after);
  assert.equal(o.invoiceNumber, 'INV-2026-0010');
  assert.deepEqual(o.voidedNumbers, [{ number: gave, reason: 'renumbered', ok: true }]);
  for (const [log, held, incoming] of [[[JSON.parse(JSON.stringify(sentOn))], [o], [sentOn]], [[JSON.parse(JSON.stringify(o))], [sentOn], [o]]]) {
    const settled = [];
    N.keepNumbers(log, held, { incoming, settled });
    assert.equal(log[0].invoiceNumber, 'INV-2026-0010');
    assert.deepEqual(settled, []);
    assert.equal(N.voidedToCheck(log).length, 0);
  }
});

test('two copies that each claim to be the other renumbered settle on one number, on both computers', () => {
  require('../lib/sync.js');
  const Inbox = require('../lib/cloud-inbox.js');
  const mk = (n, from, rev, at) => ({ id: 'J', status: 'pending', jobNumber: n, invoiceNumber: n, invoiceNum: n, renumberedFrom: from, issuedAt: '2026-12-24T09:00:00.000Z', numberedBy: 'pc-a', rev, updatedAt: `2026-12-24T${at}:00.000Z` });
  const copy = (v) => JSON.parse(JSON.stringify(v));
  for (const [ra, rb] of [[4, 5], [5, 4], [4, 4]]) {
    const a = { printLog: [mk('INV-2026-0012', 'INV-2026-0010', ra, '10:00')] }, b = { printLog: [mk('INV-2026-0010', 'INV-2026-0012', rb, '10:05')] };
    const seen = [];
    for (let i = 0; i < 6; i++) {
      Inbox.merge(a, copy(b), {}); Inbox.merge(b, copy(a), {});
      seen.push(a.printLog[0].invoiceNumber + b.printLog[0].invoiceNumber);
    }
    assert.equal(a.printLog[0].invoiceNumber, b.printLog[0].invoiceNumber, `${ra}/${rb}`);
    assert.equal(new Set(seen).size, 1, `${ra}/${rb}: no swapping, ${seen}`);
    assert.equal(a.printLog[0].invoiceNumber, ra > rb ? 'INV-2026-0012' : 'INV-2026-0010');
  }
});
