#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for Record payment's DELTA RULE (money fuzz r1, Dev Hub Dec 9; lib/order-payment.js
 * recordPayment with `payment.opening`). The sheet opens at what had been RECEIVED (paid + every kept
 * receipt) and passes that figure; the save is read by its change:
 *   no change → nothing (a date or method correction only);  more → a new payment (paid up to the cap,
 *   the rest kept under the sheet's own key, or refused over_owed);  less → the sheet's own kept money
 *   first, then paid; never below the kept money that is not the sheet's own (below_kept).
 *
 * For every case the generator asserts: an untouched save changes nothing; a saved case ends with paid +
 * kept = the typed figure; paid never exceeds the cap; the kept money that is not the sheet's own never
 * moves. The Mac opens its sheet at paid + kept, passes the opening, and answers the same.
 *
 *   node scripts/write-kept-money-vectors.js          write test/fixtures/kept-money-once-vectors.json
 *   node scripts/write-kept-money-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const P = require('../lib/order-payment.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'kept-money-once-vectors.json');
const TODAY = '2026-12-09';
const R = (key, amount, at) => ({ key, at: at || '2026-11-20', amount, method: 'cash' });
const job = (x) => Object.assign({ id: 'J', status: 'completed', date: '2026-11-01', price: 1200, paidAmount: 1000, paidGross: true, paidAt: '2026-11-01', paymentMethod: 'cash' }, x);
const kept = (...r) => ({ overpaid: { receipts: r, refunds: [] } });

const CASES = [
  ['paid 0 (cleared), portal 50 kept, the box opens at 1000 + 50, untouched', job({ paidAmount: 0, paidAt: null, price: 1000, ...kept(R('portal:p1', 50)) }), 1050, { paidAt: '2026-12-09' }],
  ['paid 0 (cleared), portal 50 kept, the bill typed (1000 in all)', job({ paidAmount: 0, paidAt: null, price: 1000, ...kept(R('portal:p1', 50)) }), 1000, { paidAt: '2026-12-09' }],
  ['paid == cap 1000, portal 50, untouched', job({ price: 1000, ...kept(R('portal:p1', 50)) }), 1050],
  ['paid == cap 1000, portal 50, lowered to 1000 in all', job({ price: 1000, ...kept(R('portal:p1', 50)) }), 1000],
  ['paid one unit short (999.99 of 1000), portal 50, untouched', job({ price: 1000, paidAmount: 999.99, ...kept(R('portal:p1', 50)) }), 1049.99],
  ['paid one unit short, the last 0.01 paid (1050 in all)', job({ price: 1000, paidAmount: 999.99, ...kept(R('portal:p1', 50)) }), 1050],
  ['I7d: price raised to 1020, the cap typed (1020 in all)', job({ price: 1020, ...kept(R('portal:p1', 50)) }), 1020],
  ['box above the cap: price 1020, portal 50, untouched 1050', job({ price: 1020, ...kept(R('portal:p1', 50)) }), 1050],
  ['box above the cap: the 20 owed paid (1070 in all)', job({ price: 1020, ...kept(R('portal:p1', 50)) }), 1070],
  ['mixed manual 20 + portal 50 + price cut 30, price 1200, untouched', job(kept(R('manual:s0:1020', 20), R('portal:p1', 50), R('pricecut:manual:s:1', 30))), 1100],
  ['mixed, a new 50 paid', job(kept(R('manual:s0:1020', 20), R('portal:p1', 50), R('pricecut:manual:s:1', 30))), 1150],
  ['mixed, 30 taken back (the sheet\'s 20 first, then 10 of paid)', job(kept(R('manual:s0:1020', 20), R('portal:p1', 50), R('pricecut:manual:s:1', 30))), 1070],
  ['mixed, below the kept money not the sheet\'s own (refused)', job(kept(R('manual:s0:1020', 20), R('portal:p1', 50), R('pricecut:manual:s:1', 30))), 70],
  ['paid to the bill, 60 more typed with keep-the-rest (kept under the sheet\'s key)', job({ price: 1000, ...kept(R('portal:p1', 50)) }), 1110, { keep: true }],
  ['paid to the bill, 60 more typed without keep-the-rest (refused over_owed)', job({ price: 1000, ...kept(R('portal:p1', 50)) }), 1110],
  ['refunded kept money: portal 50 received and refunded, untouched (the box holds 1000)', job({ overpaid: { receipts: [R('portal:p1', 50)], refunds: [{ amount: 50, at: '2026-11-25', method: 'cash' }] } }), 1000],
  ['refunded kept money: 100 more paid on top of what is held', job({ overpaid: { receipts: [R('portal:p1', 50)], refunds: [{ amount: 50, at: '2026-11-25', method: 'cash' }] } }), 1100],
  ['refunded manual kept money: the sheet\'s 50 refunded, lowered 20 (from paid: nothing of the 50 is held)', job({ overpaid: { receipts: [R('manual:s0:1050', 50)], refunds: [{ amount: 50, at: '2026-11-25', method: 'cash' }] } }), 980],
  ['KWD: paid 1000.125, portal 50.005, untouched', job({ currency: 'KWD', price: 1200.5, paidAmount: 1000.125, ...kept(R('portal:p1', 50.005)) }), 1050.13, { cur: 'KWD' }],
  ['KWD: 100.1 more paid', job({ currency: 'KWD', price: 1200.5, paidAmount: 1000.125, ...kept(R('portal:p1', 50.005)) }), 1150.23, { cur: 'KWD' }],
  ['JPY: paid 100000, portal 5000, untouched', job({ currency: 'JPY', price: 120000, paidAmount: 100000, ...kept(R('portal:p1', 5000)) }), 105000, { cur: 'JPY' }],
  ['JPY: one yen more', job({ currency: 'JPY', price: 120000, paidAmount: 100000, ...kept(R('portal:p1', 5000)) }), 105001, { cur: 'JPY' }],
  // ── On the owedNow grid, not the unit (#3304 review, Dec 13) ──────────────────────────────────────────
  // An off-unit paid (the iPhone's figure rule writes one) plus this payment is stored EXACTLY. Rounded
  // to the unit, Paid in full on the job below said "over by 1" and recorded 1118 paid, 0.7 still owed
  // and a yen owed back that was never received.
  ['JPY 10% on top: paid 400.4 in full at 364, price raised to 1017, Paid in full (718.3) settles it at 1118.7',
    job({ currency: 'JPY', price: 1017, paidAmount: 400.4, paymentStatus: 'partial' }), 1118.7,
    { cur: 'JPY', onTop: 10, expect: { result: 'saved', paid: 1118.7, kept: 0, status: 'paid' } }],
  ['SAR: paid 308.645 of 349.31, Paid in full (40.665) settles it at 349.31',
    job({ price: 349.31, paidAmount: 308.645, paymentStatus: 'partial' }), 349.31,
    { expect: { result: 'saved', paid: 349.31, kept: 0, status: 'paid' } }],
  ['JPY: 50 paid on top of an off-unit 211.6 stores 261.6 (not 262)',
    job({ currency: 'JPY', price: 1000, paidAmount: 211.6, paymentStatus: 'partial' }), 261.6,
    { cur: 'JPY', expect: { result: 'saved', paid: 261.6, kept: 0, status: 'partial' } }],
  ['SAR: 50 paid on top of an off-unit 133.335 stores 183.335 (not 183.34)',
    job({ price: 1000, paidAmount: 133.335, paymentStatus: 'partial' }), 183.335,
    { expect: { result: 'saved', paid: 183.335, kept: 0, status: 'partial' } }],
  // A typed payment is money handed over: to the unit (from the grid, so 1.005 is 1.01), unless it is
  // within half a unit of what is owed, which settles the job exactly. These two end off the typed figure
  // by design, so the writer's "ends at the typed figure" check is waived for them.
  ['SAR: 1.005 typed on top of 10 pays 1.01 (to the unit, not 1.005, and not cut to 1.00)',
    job({ price: 20, paidAmount: 10, paymentStatus: 'partial' }), 11.005,
    { expect: { result: 'saved', paid: 11.01, kept: 0, status: 'partial' }, offTyped: true }],
  ['JPY 10% on top: 718 typed against 718.3 owed is within half a yen: it settles the job at 1118.7',
    job({ currency: 'JPY', price: 1017, paidAmount: 400.4, paymentStatus: 'partial' }), 1118.4,
    { cur: 'JPY', onTop: 10, expect: { result: 'saved', paid: 1118.7, kept: 0, status: 'paid' }, offTyped: true }],
  ['JPY 10% on top: one yen over in full, kept as owed back: exactly 1, not 0.7',
    job({ currency: 'JPY', price: 1017, paidAmount: 400.4, paymentStatus: 'partial' }), 1119.7,
    { cur: 'JPY', onTop: 10, keep: true, expect: { result: 'saved', paid: 1118.7, kept: 1, status: 'paid' } }],
  ['JPY 10% on top: 1.4 yen over in full, kept as owed back: to the yen, 1 (not 1.4)',
    job({ currency: 'JPY', price: 1017, paidAmount: 400.4, paymentStatus: 'partial' }), 1120.1,
    { cur: 'JPY', onTop: 10, keep: true, expect: { result: 'saved', paid: 1118.7, kept: 1, status: 'paid' }, offTyped: true }],
  // Whole yen handed over for an off-unit bill: half a yen above it settles it, half below does not
  // (#3305 review: the strict test refused ¥1106 for 1105.5 and offered a fake ¥1 owed back).
  ['JPY 10% on top: price 1005 (owes 1105.5), ¥1106 handed over settles it at 1105.5',
    job({ currency: 'JPY', price: 1005, paidAmount: 0, paidAt: null, paymentStatus: 'unpaid' }), 1106,
    { cur: 'JPY', onTop: 10, paidAt: '2026-12-09', expect: { result: 'saved', paid: 1105.5, kept: 0, status: 'paid' }, offTyped: true }],
  ['JPY 10% on top: price 1005, ¥1105 handed over stays short by 0.5',
    job({ currency: 'JPY', price: 1005, paidAmount: 0, paidAt: null, paymentStatus: 'unpaid' }), 1105,
    { cur: 'JPY', onTop: 10, paidAt: '2026-12-09', expect: { result: 'saved', paid: 1105, kept: 0, status: 'partial' } }],
  ['JPY 10% on top: price 1015 with 500 paid (owes 616.5), 1117 typed as the total settles it at 1116.5',
    job({ currency: 'JPY', price: 1015, paidAmount: 500, paymentStatus: 'partial' }), 1117,
    { cur: 'JPY', onTop: 10, expect: { result: 'saved', paid: 1116.5, kept: 0, status: 'paid' }, offTyped: true }],
  ['JPY: an off-unit 211.6 lowered to 200 stores 200 (not 199.6)',
    job({ currency: 'JPY', price: 1000, paidAmount: 211.6, paymentStatus: 'partial' }), 200,
    { cur: 'JPY', expect: { result: 'saved', paid: 200, kept: 0, status: 'partial' } }],
];

const nonManual = (o) => P.overpaidReceipts(o).filter((r) => !String(r.key || '').startsWith('manual:'))
  .reduce((s, r) => s + (+r.amount || 0), 0);
const round = (n) => Math.round(n * 1000) / 1000;

function run([name, start, typed, x]) {
  const o = JSON.parse(JSON.stringify(start));
  const opt = x || {};
  const settings = { currency: opt.cur || 'SAR' };
  if (opt.onTop) settings.tax = { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: opt.onTop }] };
  const book = [o];
  const opening = round((+o.paidAmount || 0) + P.overpaidIn(o) - P.overpaidRefunded(o));
  const cap = P.manualCap(o, { settings, clients: [], orders: book }).cap;
  const otherBefore = nonManual(o);
  const out = P.recordPayment(o, { amount: typed, opening, method: 'cash', paidAt: opt.paidAt || o.paidAt || TODAY, key: 'manual:v:' + typed },
    { today: TODAY, settings, clients: [], orders: book, refuseOverCap: true, askOverCap: true, overpaidWrites: true, keepExcessAsOwedBack: opt.keep === true });
  const after = { paid: round(o.paidAmount), kept: round(P.overpaidIn(o)), refunded: round(P.overpaidRefunded(o)) };
  const result = out.refused ? 'refused:' + out.refused : out.repeat ? 'nothing' : 'saved';
  if (Math.abs(typed - opening) < 1e-9 && opt.paidAt == null && result !== 'nothing') throw new Error(name + ': an untouched save changed something');
  if (result === 'saved' && !opt.offTyped && Math.abs(after.paid + after.kept - after.refunded - typed) > 0.0005) throw new Error(`${name}: ended ${after.paid}+${after.kept}-${after.refunded}, typed ${typed}`);
  if (after.paid > cap + 0.0005) throw new Error(name + ': paid above the cap');
  if (Math.abs(nonManual(o) - otherBefore) > 0.0005) throw new Error(name + ': kept money not the sheet\'s own moved');
  // A case that states its answer is held to it, so a wrong rule cannot write the file.
  if (opt.expect) {
    const e = opt.expect;
    if (result !== e.result || after.paid !== e.paid || after.kept !== e.kept || (e.status && o.paymentStatus !== e.status)) {
      throw new Error(`${name}: ${result}, paid ${after.paid}, kept ${after.kept}, status ${o.paymentStatus}`);
    }
  }
  return Object.assign({ name, currency: settings.currency, job: start, opening, typed, keepExcessAsOwedBack: opt.keep === true, cap, result, after },
    opt.onTop ? { taxOnTop: opt.onTop } : {}, opt.expect && opt.expect.status ? { status: o.paymentStatus } : {});
}

const vectors = {
  _about: 'scripts/write-kept-money-vectors.js: Record payment\'s delta rule (money fuzz r1). The sheet opens at paid + all kept and passes it as payment.opening; each case is the job, the opening, the typed figure, and the result.',
  today: TODAY,
  cases: CASES.map(run),
};
const text = JSON.stringify(vectors, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have !== text) { console.error('test/fixtures/kept-money-once-vectors.json is not what the rule says: run node scripts/write-kept-money-vectors.js'); process.exit(1); }
  console.log('kept-money vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/kept-money-once-vectors.json');
}
