'use strict';
/**
 * Replays test/fixtures/portal-payment-vectors.json in THIS process's time zone. The vectors were
 * written in UTC, where a payment's `at` falls on its UTC day; here that instant may fall on another
 * day. So each job's hand-typed `paidAt` is moved by the same number of days it stood from the
 * payment's UTC day, re-anchored on the payment's LOCAL day: the gap the 3-day rule reads is
 * unchanged, and the boundary, halala and `another` cases mean the same in every zone.
 *
 * → a list of disagreements (empty when every vector replays). Run directly, it prints that list
 * as JSON and exits 1 on any.
 */
require('../../lib/tax.js');
require('../../lib/order-money.js');
require('../../lib/order-payment.js');
const P = require('../../lib/portal-owner.js');
const V = require('../fixtures/portal-payment-vectors.json');

const clone = (v) => JSON.parse(JSON.stringify(v));
const DAY = 86400000;
const pad = (n) => String(n).padStart(2, '0');
const utcDay = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayNumber = (s) => Math.round(Date.parse(s + 'T00:00:00Z') / DAY);
const fromDayNumber = (n) => utcDay(new Date(n * DAY));

function replay() {
  const wrong = [];
  for (const v of V.vectors) {
    const order = clone(v.order);
    const at = Number(v.payment && v.payment.at);
    if (at > 0 && typeof order.paidAt === 'string') {
      const gap = dayNumber(order.paidAt) - dayNumber(utcDay(new Date(at)));
      order.paidAt = fromDayNumber(dayNumber(localDay(new Date(at))) + gap);
    }
    const items = [{ token: 'tok1', kind: 'quote', action: null, payment: v.payment }];
    const ctx = Object.assign({ settings: v.settings, clients: [] }, v.ctx);
    const q = P.portalPaymentQuestion(clone(items), 'tok1', clone(order), ctx);
    const before = Array.isArray(order.portalPayments) ? order.portalPayments.length : 0;
    const r = P.recordPortalPayment(clone(items), 'tok1', order, ctx);
    const notes = Array.isArray(order.portalPayments) ? order.portalPayments : [];
    const note = notes.length > before ? notes[notes.length - 1] : null;
    const got = { ask: q.ask, outcome: r.outcome, amount: r.amount, paidAmount: order.paidAmount,
      another: !!(note && note.another), paidAfterVoid: !!order.paidAfterVoid };
    const want = { ask: v.expect.question.ask, outcome: v.expect.outcome, amount: v.expect.amount,
      paidAmount: v.expect.order.paidAmount, another: !!(v.expect.note && v.expect.note.another),
      paidAfterVoid: !!v.expect.order.paidAfterVoid };
    if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push({ name: v.name, got, want });
  }
  return wrong;
}

module.exports = { replay };
if (require.main === module) {
  const w = replay();
  process.stdout.write(JSON.stringify(w));
  process.exit(w.length ? 1 : 0);
}
