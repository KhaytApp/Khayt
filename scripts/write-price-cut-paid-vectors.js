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
const B = require('../lib/bnpl-confirm.js');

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
  { name: 'a Tabby/Tamara payment (a link made for 1150) on a job whose price was cut to 1000: 1000 goes onto the job and the 150 above the bill is OWED BACK to the customer, never lost (#3139, lib/bnpl-confirm.js recordPaid)',
    job: { price: 1000, paidAmount: 0 }, typed: 1150, via: 'bnpl', paid: 1000, owedBack: 150 },
  { name: 'the same payment confirmed twice (the watch runs again, or another computer): the link is recorded once, the second changes nothing',
    job: { price: 1000, paidAmount: 0 }, typed: 1150, via: 'bnpl', twice: true, paid: 1000, owedBack: 150 },
  { name: 'a Tabby payment within the bill: all of it onto the job, nothing owed back',
    job: { price: 1000, paidAmount: 400 }, typed: 600, via: 'bnpl', paid: 1000, owedBack: 0 },
  { name: 'within the bill, confirmed twice: nothing more is added and nothing is owed back (#3141 review: it invented 600)',
    job: { price: 1000, paidAmount: 400 }, typed: 600, via: 'bnpl', twice: true, paid: 1000, owedBack: 0 },
  { name: 'a link for the whole job, confirmed twice: paid 1000, nothing owed back (#3141 review: it invented 1000)',
    job: { price: 1000, paidAmount: 0 }, typed: 1000, via: 'bnpl', twice: true, paid: 1000, owedBack: 0 },
  { name: 'a job already paid in full by hand, its link then confirmed: NO money moves, nothing owed back, and the shop is told to check for a double payment (unapplied)',
    job: { price: 1000, paidAmount: 1000 }, typed: 1000, via: 'bnpl', paid: 1000, owedBack: 0, unapplied: true },
  { name: 'held off an already-paid job, then the hand payment is cleared (it was never received): Apply puts the Tabby 1000 on the job, nothing owed back',
    job: { price: 1000, paidAmount: 1000 }, typed: 1000, via: 'bnpl', after: { paidAmount: 0 }, action: 'apply', paid: 1000, owedBack: 0 },
  { name: 'held, then the price is raised to 1300: Apply puts 300 on the job and keeps 700 of the 1000 owed back',
    job: { price: 1000, paidAmount: 1000 }, typed: 1000, via: 'bnpl', after: { price: 1300 }, action: 'apply', paid: 1300, owedBack: 700 },
  { name: 'held, and the job is still paid in full: Apply makes it the double payment it is, all 1000 owed back to the customer',
    job: { price: 1000, paidAmount: 1000 }, typed: 1000, via: 'bnpl', action: 'apply', paid: 1000, owedBack: 1000 },
  { name: 'held (paid 1000 by hand, a 300 link), then the price cut to 900: Apply keeps all 300 owed back and leaves the 1000 paid untouched (#3141 re-check: it cut 100)',
    job: { price: 1000, paidAmount: 1000, paymentMethod: 'cash', paidAt: '2026-12-01' }, typed: 300, via: 'bnpl', after: { price: 900 }, action: 'apply', paid: 1000, owedBack: 300, keepsRecord: true },
  { name: 'a job paid 1150 on a 1000 bill, a 100 link held, Apply: the 100 is owed back and the 1150 paid is untouched (#3141 re-check: it cut 150)',
    job: { price: 1000, paidAmount: 1150, paymentMethod: 'cash', paidAt: '2026-12-01' }, typed: 100, via: 'bnpl', action: 'apply', paid: 1150, owedBack: 100, keepsRecord: true },
  { name: 'held, then "It was the same payment": dismissed, no money moves',
    job: { price: 1000, paidAmount: 1000 }, typed: 1000, via: 'bnpl', action: 'dismiss', paid: 1000, owedBack: 0 },
  { name: 'held, the hand payment cleared, Apply pressed twice: the second changes nothing',
    job: { price: 1000, paidAmount: 1000 }, typed: 1000, via: 'bnpl', after: { paidAmount: 0 }, action: 'apply', actionTwice: true, paid: 1000, owedBack: 0 },
  { name: 'a job paid 1150 on a 1000 bill before the link: nothing owed now, so no money moves (the earlier 150 is not put under the link\'s key)',
    job: { price: 1000, paidAmount: 1150 }, typed: 100, via: 'bnpl', paid: 1150, owedBack: 0, unapplied: true },
  { name: 'a Kuwaiti dinar link of 10.345 on a 10.000 bill: 10.000 onto the job and 0.345 owed back, to the fils',
    job: { price: 10, paidAmount: 0, currency: 'KWD' }, currency: 'KWD', typed: 10.345, via: 'bnpl', paid: 10, owedBack: 0.345 },
  { name: 'overpaidWrites off (the Mac until its port), a job paid 1150 on a 1000 bill, a 100 link confirmed: recording it would lower the job to 1000, so the job is left EXACTLY as it was (no log row) and the link is held for review',
    job: { price: 1000, paidAmount: 1150, paymentMethod: 'cash', paidAt: '2026-12-01', paymentLog: [{ at: '2026-12-01', amount: 1150, method: 'cash' }] },
    typed: 100, via: 'bnpl', overpaidWrites: false, paid: 1150, owedBack: 0, unapplied: true, unchangedJob: true },
  { name: 'on an app that does not keep overpaid money yet (overpaidWrites off): recorded exactly as before',
    job: { price: 1000, paidAmount: 0 }, typed: 1150, via: 'bnpl', overpaidWrites: false, paid: 1000, owedBack: 0 },
  { name: 'owed-back money kept on the sheet (150, manual), price cut to 900 with 1000 paid, re-saved at the prefilled 1150 with a new date: refused, 100 would be dropped and the 150 stays owed back',
    job: { price: 900, paidAmount: 1000, paymentMethod: 'cash', paidAt: '2026-12-01', overpaid: { receipts: [{ key: 'manual:old', amount: 150, at: '2026-12-01' }] } },
    typed: 1150, refused: 'paid_above_bill', excess: 100 },
  { name: 'the same with the 150 kept from the portal: refused, 100 would be dropped',
    job: { price: 900, paidAmount: 1000, paymentMethod: 'cash', paidAt: '2026-12-01', overpaid: { receipts: [{ key: 'portal:pay_1', amount: 150, at: '2026-12-01' }] } },
    typed: 1150, refused: 'paid_above_bill', excess: 100 },
  { name: 'a carry of 200 from a voided job onto a 1100 job with 900 paid, then the price cut to 1000, re-saved at 900: recorded. A carry never drops cash: it counts only up to what the job still owes (100 now), and the rest returns to owed back on the voided job',
    job: { price: 1100, paidAmount: 900 }, carry: 200, cutTo: 1000, typed: 900, paid: 900 },
  { name: 'a gift card (100) on a 1000 bill, 1000 paid, re-saved: recorded (the bill is not below what was paid; the gift card is its own rule)',
    job: { price: 1000, paidAmount: 1000, giftCardDiscount: 100 }, typed: 1000, paid: 1000 },
  { name: 'a payment plan recorded 1150, price cut to 1000, re-saved at 1150: refused with the plan\'s words (edit the plan or put the price back)',
    job: { price: 1000, paidAmount: 1150, instalmentBase: 0, instalments: [{ amount: 1150, paid: true, recorded: true }] }, typed: 1150, refused: 'paid_above_bill', excess: 150, plan: true },
  { name: 'the same plan, lowered to 1000 as the plain message would advise: the plan\'s floor refuses it (plan_recorded), so the plan\'s words name the way out',
    job: { price: 1000, paidAmount: 1150, instalmentBase: 0, instalments: [{ amount: 1150, paid: true, recorded: true }] }, typed: 1000, refused: 'plan_recorded', excess: null },
  { name: 'a payment plan with nothing recorded (no paid rows), price cut to 1000 with 1150 paid, re-saved: refused with the plain words (the plan is not what blocks lowering to the bill)',
    job: { price: 1000, paidAmount: 1150, instalmentBase: 0, instalments: [{ amount: 1150, paid: false }] }, typed: 1150, refused: 'paid_above_bill', excess: 150, plan: false },
  { name: 'tax included (15%), price cut to 1000 with 1150 paid, re-saved: refused, 150 would be dropped',
    job: { price: 1000, paidAmount: 1150 }, tax: { name: 'VAT', mode: 'inclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] }, typed: 1150, refused: 'paid_above_bill', excess: 150 },
  { name: 'a Kuwaiti dinar job (three digits): 10.345 paid, price cut to 10.000, re-saved: refused, 0.345 would be dropped',
    job: { price: 10, paidAmount: 10.345, currency: 'KWD' }, currency: 'KWD', typed: 10.345, refused: 'paid_above_bill', excess: 0.345 },
  { name: 'item 80 B: paid 1150, the price cut to 1000, the sheet re-saved at 1150, and the shop picks Keep as owed back: paid 1000, 150 owed back to refund or carry later',
    job: { price: 1000, paidAmount: 1150, paymentMethod: 'cash', paidAt: '2026-12-01' }, typed: 1150, refused: 'paid_above_bill', excess: 150,
    choice: 'keep', choicePaid: 1000, choiceOwedBack: 150 },
  { name: 'item 80 B: the same, and the shop picks Refund now: the refund sheet opens with exactly 150; recorded, nothing is owed back',
    job: { price: 1000, paidAmount: 1150, paymentMethod: 'cash', paidAt: '2026-12-01' }, typed: 1150, refused: 'paid_above_bill', excess: 150,
    choice: 'refund', choicePaid: 1000, choiceOwedBack: 0, choiceRefund: 150 },
  { name: 'item 80 B: Refund now, then the refund sheet is cancelled: the 150 stays owed back, never lost',
    job: { price: 1000, paidAmount: 1150, paymentMethod: 'cash', paidAt: '2026-12-01' }, typed: 1150, refused: 'paid_above_bill', excess: 150,
    choice: 'refund', refundCancelled: true, choicePaid: 1000, choiceOwedBack: 150, choiceRefund: 150 },
  { name: 'item 80 B: only the date changed (1 Dec to 3 Dec) on a price-cut job: asked the same, not refused; Keep saves the new date with it',
    job: { price: 1000, paidAmount: 1150, paymentMethod: 'cash', paidAt: '2026-12-01' }, typed: 1150, paidAt: '2026-12-03', refused: 'paid_above_bill', excess: 150,
    choice: 'keep', choicePaid: 1000, choiceOwedBack: 150, choicePaidAt: '2026-12-03' },
  { name: 'item 80 B: Keep pressed twice: the second changes nothing (once per sheet key)',
    job: { price: 1000, paidAmount: 1150, paymentMethod: 'cash', paidAt: '2026-12-01' }, typed: 1150, refused: 'paid_above_bill', excess: 150,
    choice: 'keep', choiceTwice: true, choicePaid: 1000, choiceOwedBack: 150 },
  { name: 'item 80 B, Kuwaiti dinar: 10.345 paid, price cut to 10.000, Refund now: the refund is exactly 0.345, to the fils',
    job: { price: 10, paidAmount: 10.345, currency: 'KWD' }, currency: 'KWD', typed: 10.345, refused: 'paid_above_bill', excess: 0.345,
    choice: 'refund', choicePaid: 10, choiceOwedBack: 0, choiceRefund: 0.345 },
  { name: 'item 80 B review 1: 150 already kept owed back on the sheet, price cut to 900 with 1000 paid, re-saved at the prefilled 1150, Keep: paid 900, and BOTH the 150 and the new 100 stay owed back (250). It took the 150 back',
    job: { price: 900, paidAmount: 1000, paymentMethod: 'cash', paidAt: '2026-12-01', overpaid: { receipts: [{ key: 'manual:old', amount: 150, at: '2026-12-01' }] } },
    typed: 1150, refused: 'paid_above_bill', excess: 100, choice: 'keep', choicePaid: 900, choiceOwedBack: 250 },
  { name: 'item 80 B review 2: price cut to 900 with 1000 paid, 1200 typed with "keep the rest" (keep-excess), Keep: paid 900, 100 + 200 owed back (300), nothing dropped. It dead-ended (no_question)',
    job: { price: 900, paidAmount: 1000, paymentMethod: 'cash', paidAt: '2026-12-01' }, typed: 1200, keepExcess: true, refused: 'paid_above_bill', excess: 100,
    choice: 'keep', choicePaid: 900, choiceOwedBack: 300 },
  { name: 'item 80 B review 3: asked about 150, the price then cut again to 800: Keep is refused (changed) with the new 350, nothing written, and the sheet asks again',
    job: { price: 1000, paidAmount: 1150, paymentMethod: 'cash', paidAt: '2026-12-01' }, typed: 1150, refused: 'paid_above_bill', excess: 150,
    choice: 'keep', askedExcess: 150, cutAgainTo: 800, choiceRefused: 'changed' },
  { name: 'item 80 B review 5: a yen job with tax on top (333 + 15% is 382.95), 500 paid, Keep: paid the whole 383 yen, 117 owed back (no fraction of a yen)',
    job: { price: 333, paidAmount: 500, currency: 'JPY' }, currency: 'JPY', tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] },
    typed: 500, refused: 'paid_above_bill', excess: 117, choice: 'keep', choicePaid: 383, choiceOwedBack: 117 },
  { name: 'a voided job is not this rule\'s: what was paid is owed back by the void',
    job: { price: 1000, paidAmount: 1150, voidedAt: '2026-12-02T10:00:00Z' }, typed: 1150, notRefused: true },
];

function run(c) {
  const job = Object.assign({ id: 'J1', paidGross: true, status: 'completed', date: '2026-12-01' }, JSON.parse(JSON.stringify(c.job)));
  const settings = Object.assign({ currency: c.currency || 'SAR' }, c.tax ? { tax: c.tax } : {});
  const book = [job];
  if (c.carry) {
    // A voided job's money carried onto this one (lib/order-payment.js carryAfterVoid), the book holding both.
    const donor = { id: 'V1', price: 500, paidAmount: 500, paidGross: true, status: 'completed', date: '2026-11-20', voidedAt: '2026-11-25T10:00:00Z', paidAtVoid: 500 };
    book.push(donor);
    const k = P.carryAfterVoid(donor, job, { id: 'carry_1', amount: c.carry, at: '2026-12-02' }, { settings, orders: book });
    if (k.refused) throw new Error(`${c.name}: the carry was refused (${k.refused})`);
  }
  if (c.cutTo != null) job.price = c.cutTo;   // the price cut, after the carry
  const before = JSON.stringify(job);
  const bookSnap = JSON.stringify(book);
  const paidAt = c.paidAt || '2026-12-08';
  const ctx = { settings, orders: book, today: '2026-12-08', refuseOverCap: true,
    overpaidWrites: c.overpaidWrites !== false, keepExcessAsOwedBack: c.keepExcess === true };
  if (c.received) { ctx.received = true; delete ctx.refuseOverCap; }
  // `via: 'bnpl'`: a confirmed Tabby payment of `typed` (the link's amount), as renderer/bnpl-watch.js records it.
  const link = { provider: 'tabby', id: 'pay_tabby_1', amount: c.typed, currency: c.currency || 'SAR', state: 'open' };
  if (c.via === 'bnpl') job.bnplLinks = [link];   // on the job, as renderer/bnpl-watch.js holds it
  const bnpl = () => B.recordPaid(job, link, '2026-12-08', { settings, orders: book, overpaidWrites: c.overpaidWrites !== false });
  const jobBefore = JSON.stringify(Object.assign({}, job, { bnplLinks: undefined }));
  const r = (c.via === 'bnpl' ? bnpl()
    : P.recordPayment(job, { amount: c.typed, method: 'cash', paidAt, key: 'manual:sheet:' + c.typed }, ctx)) || {};
  // Confirmed twice: the job owes nothing more, so nothing more goes onto it, and the owed-back money is
  // not kept a second time (its key is the link's).
  // The shop acts on a held link (#3141 review): `after` changes the job first (a hand payment cleared, a
  // price raised); then Apply (applyUnapplied) or "It was the same payment" (dismissUnapplied).
  let acted = null;
  if (c.action) {
    if (!(r.unapplied === true)) throw new Error(`${c.name}: the link was not held`);
    Object.assign(job, c.after || {});
    const act = () => (c.action === 'apply'
      ? B.applyUnapplied(job, link.id, '2026-12-09', { settings, orders: book, overpaidWrites: true })
      : B.dismissUnapplied(job, link.id, '2026-12-09T10:00:00Z'));
    const recordBefore = { paidAt: job.paidAt, paymentMethod: job.paymentMethod };
    acted = act();
    // Nothing went onto the job: its own payment record (method, date) is untouched (#3141 re-check).
    if (c.keepsRecord && (job.paidAt !== recordBefore.paidAt || job.paymentMethod !== recordBefore.paymentMethod)) {
      throw new Error(`${c.name}: the job's payment record was rewritten`);
    }
    if (B.unappliedLinks(job).length) throw new Error(`${c.name}: still held after ${c.action}`);
    if (c.actionTwice) {
      const before3 = JSON.stringify(job);
      if (!act().repeat || JSON.stringify(job) !== before3) throw new Error(`${c.name}: the second ${c.action} changed the job`);
    }
  }
  if (c.unchangedJob && JSON.stringify(Object.assign({}, job, { bnplLinks: undefined })) !== jobBefore) throw new Error(`${c.name}: the job changed`);
  let second = null;
  if (c.twice) {
    const before2 = JSON.stringify(job);
    second = bnpl();
    if (!second.repeat || JSON.stringify(job) !== before2) throw new Error(`${c.name}: the second confirmation changed the job`);
  }
  const out = { refused: r.refused || null, excess: r.excess == null ? null : r.excess, bill: r.bill == null ? null : r.bill,
    plan: r.plan === true, unapplied: r.unapplied === true && !c.action, acted: c.action || null,
    paidAfter: job.paidAmount, owedBack: P.owedBackOf(job, book, ctx), unchanged: JSON.stringify(job) === before };
  if (c.plan !== undefined && out.plan !== c.plan) throw new Error(`${c.name}: plan ${out.plan}`);
  // ITEM 80 B: the same save on a host with the question (`ctx.askOverCap`, the desktop's sheet): asked,
  // nothing changed. A payment plan's floor stays a refusal. Without the flag (the Mac and the iPhone until
  // their sheets ship) it is the refusal above. Then the shop's answer, when the case gives one.
  if (c.via !== 'bnpl' && !c.received) {
    const book2 = JSON.parse(bookSnap);
    const job2 = book2[0];
    const ctx2 = Object.assign({}, ctx, { orders: book2, askOverCap: true });
    const before2 = JSON.stringify(job2);
    const pay2 = { amount: c.typed, method: 'cash', paidAt, key: 'manual:sheet:' + c.typed };
    const a = P.recordPayment(job2, pay2, ctx2) || {};
    out.asked = a.ask ? { ask: a.ask, excess: a.excess, bill: a.bill, unchanged: JSON.stringify(job2) === before2 } : null;
    out.askedRefused = a.refused || null;
    if (out.refused === 'paid_above_bill' && !out.plan) {
      if (!out.asked || out.asked.excess !== out.excess || !out.asked.unchanged) throw new Error(`${c.name}: not asked (or changed the job)`);
    } else if (out.asked) {
      throw new Error(`${c.name}: asked, though there is no question`);
    }
    if (c.choice) {
      // The answer carries the figure the sheet asked about (`excess`); a price moved since is asked again.
      if (c.cutAgainTo != null) job2.price = c.cutAgainTo;
      const answerPay = Object.assign({}, pay2, { excess: c.askedExcess != null ? c.askedExcess : (out.asked && out.asked.excess) });
      const beforeAnswer = JSON.stringify(job2);
      const res = P.resolvePaidAboveBill(job2, answerPay, c.choice, Object.assign({}, ctx2, { askOverCap: false })) || {};
      if (c.choiceRefused) {
        if (res.refused !== c.choiceRefused || JSON.stringify(job2) !== beforeAnswer) throw new Error(`${c.name}: ${res.refused}, the case is for ${c.choiceRefused} with nothing changed`);
        out.answer = { choice: c.choice, refused: res.refused, excessNow: res.excess == null ? null : res.excess, unchanged: true };
        return out;
      }
      if (res.refused) throw new Error(`${c.name}: the ${c.choice} was refused (${res.refused})`);
      // Never less paid + kept than before, except to the figure typed lower on purpose.
      const keptNow = (job2.overpaid && job2.overpaid.receipts || []).reduce((s, x) => s + (+x.amount || 0), 0);
      const keptWas = (JSON.parse(before2).overpaid && JSON.parse(before2).overpaid.receipts || []).reduce((s, x) => s + (+x.amount || 0), 0);
      if (job2.paidAmount + keptNow < Math.min(JSON.parse(before2).paidAmount + keptWas, c.typed) - 0.0005) throw new Error(`${c.name}: paid + kept went down`);
      if (c.choiceTwice) {
        const b3 = JSON.stringify(job2);
        const again = P.resolvePaidAboveBill(job2, answerPay, c.choice, ctx2);
        if (!again.repeat || JSON.stringify(job2) !== b3) throw new Error(`${c.name}: the second ${c.choice} changed the job`);
      }
      let refunds = 0;
      if (c.choice === 'refund' && !c.refundCancelled) {
        const rf = P.recordRefund(job2, { amount: res.refund, at: '2026-12-08', method: 'cash' }, book2, ctx2);
        if (rf.refused) throw new Error(`${c.name}: the refund was refused (${rf.refused})`);
        refunds = 1;
      }
      out.answer = { choice: c.choice, paidAfter: job2.paidAmount, paidAt: job2.paidAt, owedBack: P.owedBackOf(job2, book2, ctx2),
        refund: res.refund == null ? null : res.refund, refundRecorded: refunds, refundCancelled: c.refundCancelled === true };
      if (out.answer.paidAfter !== c.choicePaid) throw new Error(`${c.name}: paid ${out.answer.paidAfter}, the case is for ${c.choicePaid}`);
      if (out.answer.owedBack !== c.choiceOwedBack) throw new Error(`${c.name}: owed back ${out.answer.owedBack}, the case is for ${c.choiceOwedBack}`);
      if (c.choiceRefund !== undefined && out.answer.refund !== c.choiceRefund) throw new Error(`${c.name}: refund ${out.answer.refund}, the case is for ${c.choiceRefund}`);
      if (c.choicePaidAt && out.answer.paidAt !== c.choicePaidAt) throw new Error(`${c.name}: paid on ${out.answer.paidAt}`);
    }
  }
  if (c.refused) {
    if (out.refused !== c.refused) throw new Error(`${c.name}: ${out.refused}, the case is for ${c.refused}`);
    if (out.excess !== c.excess) throw new Error(`${c.name}: excess ${out.excess}, the case is for ${c.excess}`);
    if (!out.unchanged) throw new Error(`${c.name}: a refused save changed the job`);
  } else if (c.notRefused) {
    if (out.refused === 'paid_above_bill') throw new Error(`${c.name}: refused`);
    if (c.paid !== undefined && out.paidAfter !== c.paid) throw new Error(`${c.name}: paid ${out.paidAfter}, the case is for ${c.paid}`);
  } else {
    if (out.refused) throw new Error(`${c.name}: refused (${out.refused})`);
    if (out.paidAfter !== c.paid) throw new Error(`${c.name}: paid ${out.paidAfter}, the case is for ${c.paid}`);
    if (c.owedBack !== undefined && out.owedBack !== c.owedBack) throw new Error(`${c.name}: owed back ${out.owedBack}, the case is for ${c.owedBack}`);
    if (c.via === 'bnpl' && out.unapplied !== (c.unapplied === true)) throw new Error(`${c.name}: unapplied ${out.unapplied}`);
  }
  return out;
}

// #3150 FOLLOW-UPS, each on a SAR job (paidGross, completed, no tax) on the desktop's sheet (askOverCap,
// overpaidWrites): `kept` money already owed back under a `manual:` key when given.
//  - noRepeatWebhook: a job ALREADY paid whose price was cut is answered "keep": no 'paid' order_webhook;
//  - belowKeptUpFront: a figure between what is owed and the kept total is refused below_kept by
//    recordPayment, BEFORE the question (main asked it, and the answer was then refused);
//  - excessRequired: an answer that does not carry the figure asked about is refused `changed`, nothing
//    written, with the figure now (`excessNow`).
function followups() {
  const ctxOf = (book) => ({ today: '2026-12-08', settings: { currency: 'SAR' }, clients: [], orders: book, refuseOverCap: true,
    overpaidWrites: true, askOverCap: true });
  const jobOf = (j) => Object.assign({ id: 'J', status: 'completed', date: '2026-12-01', paidGross: true, paidAt: '2026-12-02', paymentMethod: 'cash' }, j);
  const out = {};
  {
    const job = jobOf({ price: 850, paidAmount: 1000, paymentStatus: 'paid' });
    const book = [job];
    const pay = { amount: 1000, method: 'cash', paidAt: '2026-12-08', key: 'manual:sheet:1000' };
    const a = P.recordPayment(job, pay, ctxOf(book));
    if (a.ask !== 'paid_above_bill') throw new Error('noRepeatWebhook: not asked');
    const res = P.resolvePaidAboveBill(job, Object.assign({}, pay, { excess: a.excess }), 'keep', Object.assign(ctxOf(book), { askOverCap: false }));
    const hooks = (res.effects || []).filter((e) => e.type === 'order_webhook');
    if (hooks.length) throw new Error('noRepeatWebhook: ' + JSON.stringify(hooks));
    out.noRepeatWebhook = { job: { price: 850, paidAmount: 1000, paymentStatus: 'paid' }, typed: 1000, choice: 'keep',
      statusAfter: job.paymentStatus, kept: res.kept, webhooks: hooks.length };
  }
  {
    const job = jobOf({ price: 900, paidAmount: 1000, paymentStatus: 'paid',
      overpaid: { receipts: [{ key: 'manual:sheet:1150', at: '2026-12-02', amount: 150, method: 'cash', total: 1150 }], refunds: [] } });
    const book = [job];
    const before = JSON.stringify(job);
    const a = P.recordPayment(job, { amount: 1050, method: 'cash', paidAt: '2026-12-08', key: 'manual:sheet:1050' }, ctxOf(book));
    if (a.refused !== 'below_kept' || a.ask || JSON.stringify(job) !== before) throw new Error('belowKeptUpFront: ' + JSON.stringify(a));
    out.belowKeptUpFront = { job: { price: 900, paidAmount: 1000, kept: 150 }, typed: 1050, refused: a.refused, cap: a.cap, kept: a.kept, asked: false, unchanged: true };
  }
  {
    const job = jobOf({ price: 850, paidAmount: 1000, paymentStatus: 'paid' });
    const book = [job];
    const before = JSON.stringify(job);
    const res = P.resolvePaidAboveBill(job, { amount: 1000, method: 'cash', paidAt: '2026-12-08', key: 'manual:sheet:1000' }, 'keep',
      Object.assign(ctxOf(book), { askOverCap: false }));
    if (res.refused !== 'changed' || JSON.stringify(job) !== before) throw new Error('excessRequired: ' + JSON.stringify(res));
    out.excessRequired = { job: { price: 850, paidAmount: 1000 }, typed: 1000, choice: 'keep', excessSent: null, refused: res.refused, excessNow: res.excess, unchanged: true };
  }
  return out;
}

function build() {
  return {
    about: 'lib/order-payment.js recordPayment on the hand-typed Record payment sheet (ctx.refuseOverCap; ctx.overpaidWrites on unless the case says false; ctx.received for the portal case), #3109. `job` is the job before the save (paidGross true, status completed, SAR, no tax unless `tax` is given), `typed` the figure saved. `refused` "paid_above_bill" carries `excess` (what the save would have dropped: the figure typed, at or below what was paid, less the bill net of carries) and `bill` (the most the job can take in cash now: the bill less any carry onto it), `plan` (a payment plan\'s recorded rows set a floor: the app says pay.paid_above_bill_plan), and the job is `unchanged`. `carry` builds a voided job V1 (500 paid) and carries that much onto the job (carryAfterVoid); `cutTo`, when given, is the price the job is cut to after that. `via` "bnpl" is a confirmed Tabby payment of `typed` (lib/bnpl-confirm.js recordPaid, the link `{ provider: tabby, id: pay_tabby_1 }`, `twice` confirming it a second time, which must change nothing: the link is recorded once); it is never refused, and what is above what the job owes is `owedBack`. `unapplied`: the job owed nothing, so no money moved; the link stays a review item (lib/bnpl-confirm.js unappliedLinks) until the shop acts. `after` then changes the job, and `action` is the shop\'s answer: "apply" (applyUnapplied: what the job owes now onto it, the rest owed back) or "dismiss" (dismissUnapplied: it was the same payment, no money moves); `actionTwice` presses it again, which must change nothing. Item 80 B: every sheet case is also run with `ctx.askOverCap` (the desktop\'s sheet): `asked` is `{ ask: "paid_above_bill", excess, bill, unchanged }` where the case is refused `paid_above_bill` (a payment plan\'s floor stays refused, `askedRefused`), null otherwise; without the flag the answer is the refusal, as before. `choice` ("keep" or "refund") then answers it with lib/order-payment.js resolvePaidAboveBill on that copy: `answer` is the job after (`paidAfter`, `paidAt`, `owedBack`) and `refund` (exactly the excess, for the host\'s Record refund sheet), recorded with recordRefund unless `refundCancelled`; `choiceTwice` answers again, which must change nothing. The answer carries the figure asked about (`excess`: `asked.excess`, or `askedExcess`); `cutAgainTo` moves the price after the question, and a different difference is refused `changed` with nothing written (`answer.refused`, `answer.excessNow`). Paid + kept never goes down, except to a figure typed lower on purpose. `paidAt` is the sheet\'s date. A case with `knownBug` pins today\'s wrong answer for that issue, so its fix flips it. Written by scripts/write-price-cut-paid-vectors.js.',
    followups: followups(),
    vectors: CASES.map((c) => Object.assign({ name: c.name, job: c.job, tax: c.tax || null, currency: c.currency || 'SAR', carry: c.carry || 0, cutTo: c.cutTo == null ? null : c.cutTo,
      knownBug: c.knownBug || null, via: c.via || 'sheet', twice: c.twice === true,
      after: c.after || null, action: c.action || null, actionTwice: c.actionTwice === true, keepsRecord: c.keepsRecord === true, typed: c.typed,
      keepExcess: c.keepExcess === true, overpaidWrites: c.overpaidWrites !== false, received: c.received === true,
      paidAt: c.paidAt || '2026-12-08', choice: c.choice || null, choiceTwice: c.choiceTwice === true, refundCancelled: c.refundCancelled === true,
      askedExcess: c.askedExcess == null ? null : c.askedExcess, cutAgainTo: c.cutAgainTo == null ? null : c.cutAgainTo }, run(c))),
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
