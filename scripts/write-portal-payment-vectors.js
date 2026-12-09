#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for recording a portal payment (lib/portal-owner.js), for the Mac's Swift port:
 * the pre-check `portalPaymentQuestion` and `recordPortalPayment`, with and without
 * `{ another: true }` (payments design rev 3, R1: "Same payment, or another one?").
 *
 * Each case gives the job before, the payment the cloud reported, and the context; the expected
 * answer is what the JavaScript does, written here by running it. Every case also states the
 * outcome it is FOR, and the generator refuses to write a file where the rule answers otherwise,
 * so a vector cannot quietly certify a wrong answer.
 *
 * A payment's `at` is milliseconds; its day is read in local time, and these vectors are made
 * with TZ=UTC, so a port reads it as a UTC day.
 *
 *   node scripts/write-portal-payment-vectors.js          write test/fixtures/portal-payment-vectors.json
 *   node scripts/write-portal-payment-vectors.js --check  exit 1 if the file is not what the rule says
 */
process.env.TZ = 'UTC';
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
// The job currency's minor digits (KhaytCurrencies.minorDigits): without it every amount fell back to 2
// digits, so a KWD case could not be written as the app computes it (Mac lane, #3099 review).
require('../lib/currencies.js');
require('../lib/order-money.js');
require('../lib/order-payment.js');
const P = require('../lib/portal-owner.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'portal-payment-vectors.json');
const SETTINGS = { currency: 'SAR', enableVat: true, vatRate: 15 };
/** An exclusive shop: a 1000 price is a 1150 bill. */
const EXCLUSIVE = { currency: 'SAR', tax: { name: 'VAT', mode: 'exclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } };
const TODAY = '2026-11-04';
const AT = Date.parse('2026-11-03T10:00:00.000Z');
const DAY = 86400000;

const quote = (over) => Object.assign({
  id: 'ORD-1', status: 'quote', price: 1000, paidAmount: 0, paymentStatus: 'unpaid',
  cloudDeposit: 300, trackingToken: 'tok1',
}, over || {});
const paid = (over) => Object.assign({ status: 'paid', amount: '300', ref: 'moyasar:pay_1', at: AT }, over || {});
const byHand = (over) => quote(Object.assign({ paidAmount: 300, paidAt: '2026-11-03', paymentStatus: 'partial', paidGross: true }, over || {}));

const CASES = [
  { name: 'recorded: nothing typed in, a deposit paid through the portal', for: 'recorded', ask: false,
    order: quote(), payment: paid() },
  { name: 'already: this payment\'s key is on the job', for: 'already', ask: false,
    order: quote({ portalPayments: [{ key: 'ref:moyasar:pay_1', outcome: 'recorded', amount: 300, recorded: 300, day: '2026-11-03' }] }),
    payment: paid() },
  { name: 'settled: the job owes nothing more', for: 'settled', ask: false,
    order: quote({ paidAmount: 1150, paidAt: '2026-10-01', paymentStatus: 'paid', paidGross: true }), payment: paid() },
  { name: 'no_amount: neither the provider nor the link says how much', for: 'no_amount', ask: false,
    order: quote({ cloudDeposit: 0 }), payment: paid({ amount: '' }) },
  { name: 'clamped: more than is owed, only what is owed is added', for: 'recorded', ask: false,
    order: quote({ paidAmount: 900, paidAt: '2026-10-01', paymentStatus: 'partial', paidGross: true }), payment: paid({ amount: '300' }) },
  { name: 'matched-same: the same figure typed in by hand a day apart; the question applies', for: 'matched', ask: true,
    order: byHand(), payment: paid() },
  { name: 'another: the same, a person said it is another payment: recorded on top', for: 'recorded', ask: true,
    order: byHand(), payment: paid(), ctx: { another: true } },
  { name: 'matched-same by the deposit figure (paid differs, deposit is the same)', for: 'matched', ask: true,
    order: byHand({ paidAmount: 500, depositAmount: 300 }), payment: paid() },
  { name: 'exactly MATCH_DAYS (3) apart: still the question', for: 'matched', ask: true,
    order: byHand({ paidAt: '2026-10-31' }), payment: paid() },
  { name: '4 days apart: a different payment, recorded without asking', for: 'recorded', ask: false,
    order: byHand({ paidAt: '2026-10-30' }), payment: paid() },
  { name: 'a figure 0.02 off: not the same, recorded without asking', for: 'recorded', ask: false,
    order: byHand(), payment: paid({ amount: '300.02' }) },
  { name: 'a figure 0.01 off: the same (one halala), the question', for: 'matched', ask: true,
    order: byHand(), payment: paid({ amount: '300.01' }) },
  { name: 'one halala off where floats disagree (250.10 typed, 250.11 paid): the same', for: 'matched', ask: true,
    order: byHand({ paidAmount: 250.10 }), payment: paid({ amount: '250.11' }) },
  { name: 'another, capped: 900 paid on a 1150 bill, 300 more: records the 250 owed', for: 'recorded', ask: true,
    settings: EXCLUSIVE, order: byHand({ paidAmount: 900, depositAmount: 300 }), payment: paid(), ctx: { another: true } },
  { name: 'another on a voided invoice already paid in full: recorded all the same (never dropped as settled), flagged paidAfterVoid', for: 'recorded', ask: true,
    order: byHand({ paidAmount: 1000, depositAmount: 300, paymentStatus: 'paid', voidedAt: '2026-11-03T12:00:00.000Z' }), payment: paid(), ctx: { another: true } },
  { name: 'another, but this payment is already on the job: already (once per key)', for: 'already', ask: false,
    order: byHand({ portalPayments: [{ key: 'ref:moyasar:pay_1', outcome: 'matched', amount: 300, recorded: 0, day: '2026-11-03' }] }),
    payment: paid(), ctx: { another: true } },
  { name: 'another, but the job is settled: settled here (these vectors call it WITHOUT overpaidWrites, as the Mac does; the desktop\'s overpaid is in overpaid-vectors.json)', for: 'settled', ask: true,
    order: byHand({ paidAmount: 1150, depositAmount: 300, paymentStatus: 'paid' }), payment: paid({ amount: '300' }), ctx: { another: true } },
  { name: 'another is only the boolean true: "yes" is ignored, matched', for: 'matched', ask: true,
    order: byHand(), payment: paid(), ctx: { another: 'yes' } },
  { name: 'no time on the payment: its day is ctx.today', for: 'matched', ask: true,
    order: byHand({ paidAt: '2026-11-04' }), payment: paid({ at: 0 }) },
  { name: 'not paid: none', for: 'none', ask: false, order: quote(), payment: { status: 'pending', amount: '300' } },
];

/**
 * notePortalPaymentSame: the owner says "Same payment" (the money is already on the job). Each case
 * runs `steps` in order on one job: `same` (notePortalPaymentSame), `undo` (undoPortalPayment) or
 * `record` (recordPortalPayment), and states what each step is FOR.
 */
const KEY = 'ref:moyasar:pay_1';
const SAME_CASES = [
  { name: 'same, where the live rule would now RECORD it (the paid figure moved since the question): matched, no money added; a later look says already',
    order: quote({ paidAmount: 0 }), payment: paid(),
    steps: [{ step: 'same', for: 'matched' }, { step: 'record', for: 'already' }] },
  { name: 'same on a job already noted under this key: refused already, nothing changed',
    order: quote({ portalPayments: [{ key: KEY, outcome: 'recorded', amount: 300, recorded: 300, day: '2026-11-03' }], paidAmount: 300, paymentStatus: 'partial' }),
    payment: paid(), steps: [{ step: 'same', for: 'already' }] },
  { name: 'same over a currency mismatch note: the mismatch does not consume the key, so it is noted matched',
    order: quote({ portalPayments: [{ key: KEY, outcome: 'currency_mismatch', amount: 300, recorded: 0, day: '2026-11-03', paidIn: 'USD' }] }),
    payment: paid(), steps: [{ step: 'same', for: 'matched' }] },
  { name: 'same on a payment not paid: refused not_paid',
    order: quote(), payment: { status: 'pending', amount: '300', ref: 'moyasar:pay_1' }, steps: [{ step: 'same', for: 'not_paid' }] },
  { name: 'same with no amount anywhere: refused no_amount',
    order: quote({ cloudDeposit: 0 }), payment: paid({ amount: '' }), steps: [{ step: 'same', for: 'no_amount' }] },
  { name: 'same, then UNDO: the note comes off (no money moves), and the next look records it',
    order: quote({ paidAmount: 0 }), payment: paid(),
    steps: [{ step: 'same', for: 'matched' }, { step: 'undo', for: 'unmatched' }, { step: 'record', for: 'recorded' }] },
  { name: 'same under ANOTHER payment\'s key: refused bad_key (the key must be this payment\'s, as paymentKey gives it), nothing written',
    order: quote({ paidAmount: 0 }), payment: paid(), key: 'ref:moyasar:pay_OTHER', steps: [{ step: 'same', for: 'bad_key' }] },
  { name: 'same on a payment with no reference: its key is at:<token>:<ms> (the job\'s trackingToken), matched',
    order: quote({ paidAmount: 0 }), payment: paid({ ref: '' }), key: 'at:tok1:' + AT, steps: [{ step: 'same', for: 'matched' }] },
  { name: 'same on a payment with no reference under ANOTHER page\'s at: key: refused bad_key (the token is part of the key)',
    order: quote({ paidAmount: 0 }), payment: paid({ ref: '' }), key: 'at:tokOTHER:' + AT, steps: [{ step: 'same', for: 'bad_key' }] },
  { name: 'same twice: the second is refused already',
    order: quote({ paidAmount: 0 }), payment: paid(), steps: [{ step: 'same', for: 'matched' }, { step: 'same', for: 'already' }] },
  // The amount is the JOB's currency to its minor unit (Mac lane, #3099 review: the Mac's native noteSame
  // has a digits table and an order-currency rule no vector held). `amount` states what it must be.
  { name: 'same on a KWD job: the amount to the fils (12.3456 → 12.346)',
    order: quote({ currency: 'KWD', price: 20, cloudDeposit: 0 }), payment: paid({ amount: '12.3456' }),
    steps: [{ step: 'same', for: 'matched', amount: 12.346 }] },
  { name: 'same on a JPY job: no minor unit (1500.6 → 1501)',
    order: quote({ currency: 'JPY', price: 3000, cloudDeposit: 0 }), payment: paid({ amount: '1500.6' }),
    steps: [{ step: 'same', for: 'matched', amount: 1501 }] },
  { name: 'same on a job with NO currency of its own whose customer is in KWD: the customer\'s currency (12.3456 → 12.346)',
    order: quote({ clientId: 'C-KW', price: 20, cloudDeposit: 0 }), payment: paid({ amount: '12.3456' }),
    clients: [{ id: 'C-KW', name: 'Kuwait customer', currency: 'KWD' }],
    steps: [{ step: 'same', for: 'matched', amount: 12.346 }] },
];

function buildSame() {
  return SAME_CASES.map((c) => {
    const order = clone(c.order);
    const ctx = { settings: SETTINGS, clients: clone(c.clients || []), today: TODAY, now: '2026-11-04T09:00:00.000Z' };
    const items = [{ token: 'tok1', kind: 'quote', action: null, payment: c.payment }];
    const steps = c.steps.map((st) => {
      let r; let got;
      const key = c.key || KEY;
      if (st.step === 'same') { r = P.notePortalPaymentSame(order, key, clone(c.payment), ctx); got = r.ok ? r.outcome : r.refused; }
      else if (st.step === 'undo') { r = P.undoPortalPayment(order, key, ctx); got = r.unmatched ? 'unmatched' : (r.ok ? 'undone' : 'refused'); }
      else if (st.step === 'record') { r = P.recordPortalPayment(clone(items), 'tok1', order, ctx); got = r.outcome; }
      else throw new Error('step ' + st.step);
      if (got !== st.for) throw new Error(`${c.name}: ${st.step} answered ${got}, the case is for ${st.for}`);
      if (st.amount !== undefined && r.amount !== st.amount) throw new Error(`${c.name}: amount ${r.amount}, the case is for ${st.amount}`);
      return { step: st.step, outcome: got, amount: r.amount === undefined ? null : r.amount,
        after: pick(order, ['paidAmount', 'paymentStatus']), notes: clone(order.portalPayments || []) };
    });
    if (c.steps[0].step === 'same' && c.steps[0].for === 'matched' && +order.paidAmount !== +c.order.paidAmount
      && !c.steps.some((s) => s.step === 'record' && s.for === 'recorded')) {
      throw new Error(`${c.name}: "same" moved money`);
    }
    // `clients` only where a case has some, so the cases before it are byte for byte as they were.
    return Object.assign({ name: c.name, key: c.key || KEY, settings: SETTINGS, order: c.order, payment: c.payment },
      c.clients ? { clients: c.clients } : {}, { steps });
  });
}

const clone = (v) => JSON.parse(JSON.stringify(v));
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

function build() {
  const out = [];
  for (const c of CASES) {
    const ctxIn = Object.assign({ today: TODAY }, c.ctx || {});
    const items = [{ token: 'tok1', kind: 'quote', action: null, payment: c.payment }];
    const order = clone(c.order);
    const settings = c.settings || SETTINGS;
    const q = P.portalPaymentQuestion(clone(items), 'tok1', clone(order), Object.assign({ settings, clients: [] }, ctxIn));
    const r = P.recordPortalPayment(clone(items), 'tok1', order, Object.assign({ settings, clients: [] }, ctxIn));
    if (r.outcome !== c.for) throw new Error(`${c.name}: the rule answered ${r.outcome}, the case is for ${c.for}`);
    if (q.ask !== c.ask) throw new Error(`${c.name}: the question ${q.ask ? 'applies' : 'does not apply'}, the case says ${c.ask}`);
    const notes = Array.isArray(order.portalPayments) ? order.portalPayments : [];
    out.push({
      name: c.name,
      settings,
      ctx: ctxIn,
      order: c.order,
      payment: c.payment,
      expect: {
        question: q,
        outcome: r.outcome,
        amount: r.amount,
        key: r.key || '',
        order: pick(order, ['paidAmount', 'paidAt', 'paymentStatus', 'paidAfterVoid', 'overpaid']),
        note: notes.length > (c.order.portalPayments || []).length ? notes[notes.length - 1] : null,
      },
    });
  }
  return {
    about: 'lib/portal-owner.js portalPaymentQuestion + recordPortalPayment (with { another: true }). '
      + 'Written by scripts/write-portal-payment-vectors.js from the JavaScript; do not edit by hand. '
      + 'A payment\'s `at` is ms, read as a day in UTC (TZ=UTC). MATCH_DAYS is 3; amounts within ONE HALALA are the same, '
      + 'compared as whole halalas (Math.round(x*100)), never as floats. '
      + '`another` is honoured only when it is the boolean true. `expect.note` is the entry appended to order.portalPayments, or null.',
    matchDays: 3,
    vectors: out,
    // notePortalPaymentSame(order, key, payment, ctx): "Same payment" written as `matched`, no money.
    noteSame: buildSame(),
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('portal-payment-vectors.json is stale: run node scripts/write-portal-payment-vectors.js'); process.exit(1); }
  console.log('portal-payment vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + path.relative(process.cwd(), OUT));
}
