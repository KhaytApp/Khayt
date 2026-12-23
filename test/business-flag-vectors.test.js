'use strict';
/**
 * test/fixtures/business-flag-vectors.json through lib/order-edit.js
 * applyJobEdit: the not-business flag goes ON only before a tax invoice is
 * issued, comes OFF an invoiced job when its VAT period is not filed and the
 * shop agreed (Dev Hub, Dec 22), and never moves on a frozen job. The Mac and
 * the phone run the same file.
 *
 * And the parity that lets order-edit.js carry its own `invoiceIssued`: for
 * every status and flag below it equals lib/accounting-rows.js `isInvoice`
 * (the VAT tax point) for the job as if it were business.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../lib/order-edit.js');
const A = require('../lib/accounting-rows.js');
const V = require('./fixtures/business-flag-vectors.json');
const clone = (o) => JSON.parse(JSON.stringify(o));
const ctxOf = (c) => Object.assign({ now: 1, id: 'e', priceId: 'e2', settings: clone(c.settings || {}), clients: [] }, c.ctx || {});

for (const c of V.cases) {
  test(c.why, () => {
    const order = clone(c.order);
    const before = JSON.stringify(order);
    const r = E.applyJobEdit(order, clone(c.next), ctxOf(c));
    assert.equal(r.ok, c.want.ok, r.reason);
    if (!c.want.ok) {
      assert.equal(r.reason, c.want.reason);
      assert.equal(r.step, c.want.step);
      assert.equal(r.period, c.want.period, 'the period, for the question or the refusal');
      assert.equal(JSON.stringify(order), before, 'a refusal writes nothing');
      return;
    }
    assert.equal(order.nonBusiness === true, c.want.nonBusiness);
    if (!c.want.nonBusiness) assert.ok(!('nonBusiness' in order), 'cleared, not false');
    if (c.want.internalNotes) assert.equal(order.internalNotes, c.want.internalNotes);
  });
}

test('invoiceIssued equals accounting-rows isInvoice for the job as if it were business', () => {
  const statuses = ['quote', 'pending', 'printing', 'post', 'qc', 'completed', 'on_hold', 'cancelled', 'split'];
  const flags = [{}, { hasQuote: true }, { hasQuote: true, quoteAcceptedAt: 'x' }, { hasQuote: true, clientApprovedAt: 'x' },
    { voidedAt: 'x' }, { creditedAt: 'x' }, { splitInto: ['a'] }, { splitInto: [] }, { nonBusiness: true }];
  let n = 0;
  for (const status of statuses) for (const f of flags) {
    const o = Object.assign({ id: 'P', status, price: 10 }, f);
    const asBusiness = Object.assign({}, o); delete asBusiness.nonBusiness;
    assert.equal(E.invoiceIssued(o), A.isInvoice(asBusiness), JSON.stringify(o));
    n++;
  }
  assert.equal(n, statuses.length * flags.length);
});

for (const s of V.sequences) {
  test(s.why, () => {
    const order = clone(s.order);
    for (const step of s.steps) {
      const r = E.applyJobEdit(order, clone(step.next), ctxOf(s));
      assert.equal(r.ok, step.ok, `${JSON.stringify(step.next)}: ${r.reason}`);
      if (!step.ok) assert.equal(r.reason, step.reason);
    }
    assert.equal(+order.price, s.want.price);
    assert.equal(order.nonBusiness === true, s.want.nonBusiness);
  });
}

test('nonBusinessMove is the rule applyJobEdit refuses by, and nonBusinessLock says only what cannot be agreed to', () => {
  for (const c of V.cases) {
    // Only where the flag moves: not named, or sent unchanged, nothing is refused.
    if (!('nonBusiness' in c.next)) continue;
    if ((c.next.nonBusiness === true) === (c.order.nonBusiness === true) || c.want.reason === 'mark_first') continue;
    const move = E.nonBusinessMove(clone(c.order), ctxOf(c));
    const lock = E.nonBusinessLock(clone(c.order), ctxOf(c));
    if (c.want.ok) { assert.equal(move, null, c.why); assert.equal(lock, null, c.why); continue; }
    assert.equal(move.reason, c.want.reason, c.why);
    assert.equal(move.period, c.want.period, c.why);
    assert.equal(lock, c.want.reason === 'ask_business' ? null : c.want.reason, c.why);
  }
});

test('the day the mark is judged by is the VAT return\'s own tax date', () => {
  // One helper, so the January tax-point change moves both together.
  const Pnl = require('../lib/pnl-report.js');
  const VP = require('../lib/vat-periods.js');
  for (const dates of [{ date: '2026-08-10' }, { date: '2026-09-28', quoteAcceptedAt: '2026-10-02' }, { date: '2026-10-02', clientApprovedAt: '2026-09-30T08:00:00Z' }]) {
    const order = Object.assign({ id: 'T', status: 'completed', price: 100, nonBusiness: true }, dates);
    const move = E.nonBusinessMove(order, { settings: { currency: 'SAR', vatFilingFrequency: 'monthly' } });
    assert.equal(move.period, VP.periodKeyOf(Pnl.taxPointDate(order), 'monthly'), JSON.stringify(dates));
  }
});
