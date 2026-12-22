#!/usr/bin/env node
'use strict';
/**
 * Shared vectors: a payment plan's floor holds against the PAID a Record-payment save leaves, not the
 * typed box (paid + kept) (money fuzz p3, Dec 9; a regression from #3187's delta take-back). The Mac
 * replays them on its own record-payment path.
 *
 *   node scripts/write-plan-floor-delta-vectors.js          write test/fixtures/plan-floor-delta-vectors.json
 *   node scripts/write-plan-floor-delta-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'order-payment', 'payment-plan', 'portal-owner']) {
  try { require('../lib/' + f + '.js'); } catch (_) { /* optional */ }
}
const P = require('../lib/order-payment.js');
const PP = require('../lib/payment-plan.js');
const PO = require('../lib/portal-owner.js');
const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'plan-floor-delta-vectors.json');
const settings = { currency: 'SAR' };

/** A 1000 job: a plan row collected (rowAmount), then a portal payment of 300 more kept as owed back. */
function story(rowAmount) {
  const o = { id: 'J', status: 'completed', date: '2026-12-01', price: 1000, trackingToken: 'tok' };
  const book = [o];
  const dialog = { settings, today: '2026-12-02' };
  const rows = rowAmount === 1000 ? [{ id: 'r1', amount: 1000, dueDate: '2026-12-05' }]
    : [{ id: 'r1', amount: rowAmount, dueDate: '2026-12-05' }, { id: 'r2', amount: 1000 - rowAmount, dueDate: '2026-12-20' }];
  PP.applyPlan(o, rows, dialog);
  PP.recordRowPayment(o, 'r1', { method: 'cash', paidAt: '2026-12-02' }, dialog);
  if (rowAmount !== 1000) { o.paidAmount = 1000; o.paymentStatus = 'paid'; }
  const sheet = (x) => Object.assign({ today: '2026-12-09', settings, clients: [], orders: book, refuseOverCap: true, askOverCap: true, overpaidWrites: true }, x);
  PO.recordPortalPayment([{ token: 'tok', payment: { status: 'paid', amount: '300.00', at: Date.parse('2026-12-03T09:00:00Z'), ref: 'pay_1', currency: 'SAR' } }], 'tok', o, sheet({ another: true }));
  return { o, sheet };
}

const CASES = [
  { name: 'p3: the plan recorded 1000; 1100 typed would leave 800 paid → refused plan_recorded, nothing changed', row: 1000, typed: 1100 },
  { name: 'the same total re-saved (1300): a repeat, nothing changed', row: 1000, typed: 1300 },
  { name: 'a plan that recorded 600: 1200 typed leaves 900 paid, above its floor → recorded', row: 600, typed: 1200 },
  { name: 'a plan that recorded 600: 800 typed leaves 500 paid, below its floor → refused plan_recorded', row: 600, typed: 800 },
];
const vectors = CASES.map((c) => {
  const { o, sheet } = story(c.row);
  const before = { paidAmount: o.paidAmount, kept: P.overpaidIn(o) };
  const opening = o.paidAmount + P.overpaidIn(o);
  const r = P.recordPayment(o, { amount: c.typed, method: 'cash', paidAt: '2026-12-09', key: 'manual:s1:' + c.typed, opening }, sheet());
  return { name: c.name, planRecorded: c.row, before, opening, typed: c.typed,
    refused: r.refused || null, after: { paidAmount: o.paidAmount, kept: P.overpaidIn(o) },
    unallocated: PP.allocate(o).unallocated };
});
for (const v of vectors) {
  if (v.unallocated < -0.005) throw new Error(`${v.name}: a plan row says paid for money the job does not hold (${v.unallocated})`);
  if (v.refused && (v.after.paidAmount !== v.before.paidAmount || v.after.kept !== v.before.kept)) throw new Error(`${v.name}: refused but changed`);
}
const text = JSON.stringify({
  about: 'lib/order-payment.js recordPayment on a job with a payment plan: the floor (instalmentBase + recorded rows) holds against the paid the save LEAVES after the delta take-back, not the typed box (paid + kept). Story: 1000 job, plan row(s) collected, a portal payment of 300 more kept as owed back; the sheet opens at paid + kept. Written by scripts/write-plan-floor-delta-vectors.js.',
  vectors,
}, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/plan-floor-delta-vectors.json is not what the rule says: run node scripts/write-plan-floor-delta-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/plan-floor-delta-vectors.json');
}
