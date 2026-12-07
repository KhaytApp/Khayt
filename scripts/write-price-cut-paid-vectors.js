#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for #3109: money already paid is never dropped in silence when the job's bill has
 * fallen below it (a price cut). lib/order-payment.js recordPayment, on the hand-typed sheet
 * (`refuseOverCap`), REFUSES a save that would write less than the customer had paid and less than the
 * figure typed: `{ refused: 'paid_above_bill', paid, bill, excess }`, nothing changed. Lowering the
 * figure to the bill or below on purpose is recorded. Money RECEIVED (the portal) and a voided job keep
 * their own rules. The Mac and the iPhone replay these.
 *
 *   node scripts/write-price-cut-paid-vectors.js          write test/fixtures/price-cut-paid-vectors.json
 *   node scripts/write-price-cut-paid-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/order-money.js');
const P = require('../lib/order-payment.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'price-cut-paid-vectors.json');
const ON_TOP = { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] };

const CASES = [
  { name: 'paid 1150, the price cut to 1000, the sheet re-saved at 1150: refused, nothing changed',
    job: { price: 1000, paidAmount: 1150 }, typed: 1150, refused: 'paid_above_bill', excess: 150 },
  { name: 'the same, asking to keep the excess as owed back: still refused (what the difference becomes is not decided here)',
    job: { price: 1000, paidAmount: 1150 }, typed: 1150, keepExcess: true, refused: 'paid_above_bill', excess: 150 },
  { name: 'the same on an app without overpaid money kept (overpaidWrites off, the Mac until its port): refused',
    job: { price: 1000, paidAmount: 1150 }, typed: 1150, overpaidWrites: false, refused: 'paid_above_bill', excess: 150 },
  { name: 'typed above what was paid (1200): the over-owed rule\'s, which names its own cap (1150); re-saving that is then refused here',
    job: { price: 1000, paidAmount: 1150 }, typed: 1200, refused: 'over_owed', excess: null },
  { name: 'lowered, but not to the bill (1100 of 1150 paid, 1000 billed): refused, 100 would be dropped',
    job: { price: 1000, paidAmount: 1150 }, typed: 1100, refused: 'paid_above_bill', excess: 100 },
  { name: 'lowered to the new bill on purpose (1000): recorded',
    job: { price: 1000, paidAmount: 1150 }, typed: 1000, paid: 1000 },
  { name: 'lowered below the bill on purpose (900): recorded',
    job: { price: 1000, paidAmount: 1150 }, typed: 900, paid: 900 },
  { name: 'tax on top, not cut: 1000 + 15% is 1150 billed, re-saving 1150 is recorded',
    job: { price: 1000, paidAmount: 1150 }, tax: ON_TOP, typed: 1150, paid: 1150 },
  { name: 'tax on top, cut to 900 (1035 billed) with 1150 paid: refused, 115 would be dropped',
    job: { price: 900, paidAmount: 1150 }, tax: ON_TOP, typed: 1150, refused: 'paid_above_bill', excess: 115 },
  { name: 'credit-noted, not cut (1150 billed, 100 credited, 1150 paid): re-saving its own figure is recorded, as before',
    job: { price: 1150, paidAmount: 1150, creditNotes: [{ id: 'cn', amount: 100 }] }, typed: 1150, paid: 1150 },
  { name: 'money RECEIVED (the portal) is never refused here: its excess is the portal\'s rule',
    job: { price: 1000, paidAmount: 1150 }, typed: 1150, received: true, notRefused: true },
  { name: 'a voided job is not this rule\'s: what was paid is owed back by the void',
    job: { price: 1000, paidAmount: 1150, voidedAt: '2026-12-02T10:00:00Z' }, typed: 1150, notRefused: true },
];

function run(c) {
  const job = Object.assign({ id: 'J1', paidGross: true, status: 'completed', date: '2026-12-01' }, JSON.parse(JSON.stringify(c.job)));
  const before = JSON.stringify(job);
  const settings = Object.assign({ currency: 'SAR' }, c.tax ? { tax: c.tax } : {});
  const ctx = { settings, orders: [job], today: '2026-12-08', refuseOverCap: true,
    overpaidWrites: c.overpaidWrites !== false, keepExcessAsOwedBack: c.keepExcess === true };
  if (c.received) { ctx.received = true; delete ctx.refuseOverCap; }
  const r = P.recordPayment(job, { amount: c.typed, method: 'cash', paidAt: '2026-12-08', key: 'manual:sheet:' + c.typed }, ctx) || {};
  const out = { refused: r.refused || null, excess: r.excess == null ? null : r.excess, bill: r.bill == null ? null : r.bill,
    paidAfter: job.paidAmount, unchanged: JSON.stringify(job) === before };
  if (c.refused) {
    if (out.refused !== c.refused) throw new Error(`${c.name}: ${out.refused}, the case is for ${c.refused}`);
    if (out.excess !== c.excess) throw new Error(`${c.name}: excess ${out.excess}, the case is for ${c.excess}`);
    if (!out.unchanged) throw new Error(`${c.name}: a refused save changed the job`);
  } else if (c.notRefused) {
    if (out.refused === 'paid_above_bill') throw new Error(`${c.name}: refused`);
  } else {
    if (out.refused) throw new Error(`${c.name}: refused (${out.refused})`);
    if (out.paidAfter !== c.paid) throw new Error(`${c.name}: paid ${out.paidAfter}, the case is for ${c.paid}`);
  }
  return out;
}

function build() {
  return {
    about: 'lib/order-payment.js recordPayment on the hand-typed Record payment sheet (ctx.refuseOverCap; ctx.overpaidWrites on unless the case says false; ctx.received for the portal case), #3109. `job` is the job before the save (paidGross true, status completed, SAR, no tax unless `tax` is given), `typed` the figure saved. `refused` "paid_above_bill" carries `excess` (what the save would have dropped: the figure typed, at or below what was paid, less the bill net of carries) and `bill`, and the job is `unchanged`. Written by scripts/write-price-cut-paid-vectors.js.',
    vectors: CASES.map((c) => Object.assign({ name: c.name, job: c.job, tax: c.tax || null, typed: c.typed,
      keepExcess: c.keepExcess === true, overpaidWrites: c.overpaidWrites !== false, received: c.received === true }, run(c))),
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/price-cut-paid-vectors.json is not what the rule says: run node scripts/write-price-cut-paid-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote', path.relative(path.join(__dirname, '..'), OUT));
}
