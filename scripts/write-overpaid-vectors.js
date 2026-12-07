#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for OVERPAID money: received above the bill on a job that is not voided, owed back
 * to the customer (#2981 rule; ~/Khayt-proposals/overpaid-owed-back.md, approved by Dev Hub Dec 5).
 * For the Mac's Swift port. Each case is a STORY: steps applied in turn to a small book, with the
 * job's money read after each (paid, overpaid in/refunded, owed back), and, where it matters, the
 * journal rows. Every case states its end and the generator refuses to write otherwise.
 *
 *   node scripts/write-overpaid-vectors.js          write test/fixtures/overpaid-vectors.json
 *   node scripts/write-overpaid-vectors.js --check  exit 1 if the file is not what the rules say
 */
process.env.TZ = 'UTC';
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/order-money.js');
const Pay = require('../lib/order-payment.js');
const PO = require('../lib/portal-owner.js');
const Rev = require('../lib/invoice-reversal.js');
const J = require('../lib/journal-rows.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'overpaid-vectors.json');
const SETTINGS = { currency: 'SAR' };
const AT = Date.parse('2026-11-03T10:00:00.000Z');
const clone = (v) => JSON.parse(JSON.stringify(v));

const job = (over) => Object.assign({ id: 'A', status: 'completed', price: 1150, paidAmount: 0, paymentStatus: 'unpaid', paidGross: true, date: '2026-11-01', trackingToken: 'tok' }, over || {});
const portal = (amount, ref, extra) => ({ step: 'portal', payment: Object.assign({ status: 'paid', amount: String(amount), ref: 'moyasar:' + ref, at: AT }, extra || {}) });

/** Run one story; → { after: [state per step], results: [what each step answered] }. */
function run(c) {
  const book = clone(c.book);
  const a = book.find((o) => o.id === 'A');
  const ctx = { settings: SETTINGS, clients: [], orders: book, today: '2026-11-03', now: '2026-11-03T12:00:00.000Z' };
  const after = [];
  const results = [];
  for (const st of c.steps) {
    let r;
    if (st.step === 'portal') {
      // The desktop keeps overpaid money (overpaidWrites); a host without the flag (the Mac until its
      // Swift readers land) behaves exactly as before, which a story pins with `withoutFlag`.
      const flags = Object.assign({}, st.another ? { another: true } : {}, c.withoutFlag ? {} : { overpaidWrites: true });
      r = PO.recordPortalPayment([{ token: 'tok', payment: st.payment }], 'tok', a, Object.assign({}, ctx, flags));
      r = Object.assign({ outcome: r.outcome, amount: r.amount, overpaid: r.overpaid || 0 }, r.outcome === 'currency_mismatch' ? { repeat: !!r.repeat } : {});
    } else if (st.step === 'refund') {
      r = Pay.recordRefund(a, { amount: st.amount, at: st.at || '2026-11-10' }, book, ctx);
      r = r.refused ? { refused: r.refused } : { ok: true };
    } else if (st.step === 'carry') {
      const b = book.find((o) => o.id === st.to);
      r = Pay.carryOwedBack(a, b, { id: 'c-' + st.to + '-' + st.amount, amount: st.amount, at: '2026-11-11' }, ctx);
      r = r.refused ? { refused: r.refused } : { carried: r.carried };
    } else if (st.step === 'undo') {
      r = PO.undoPortalPayment(a, 'ref:moyasar:' + st.ref, ctx);
      r = r.ok ? { ok: true, amount: r.amount } : { ok: false, refused: r.refused || null };
    } else if (st.step === 'void') {
      r = Rev.voidInvoice(a, { reason: 'x', now: '2026-11-12T09:00:00.000Z' });
      r = { ok: r.ok };
    } else if (st.step === 'credit') {
      r = Rev.creditNote(a, { amount: st.amount, reason: 'x', now: '2026-11-12T09:00:00.000Z', id: 'CN-1' });
      r = { ok: r.ok };
    } else if (st.step === 'setCurrency') {
      a.currency = st.currency;
      r = { ok: true };
    } else if (st.step === 'dismiss') {
      // "Dismiss: I'll handle it in Moyasar" on one mismatched payment (its key, amount, currency).
      r = PO.dismissMismatch(a, { key: st.key, amount: st.amount, paidIn: st.paidIn }, ctx);
      r = { ok: r.ok };
    } else if (st.step === 'manual') {
      // `keepExcess`: the sheet's "Record {cap} and keep {rest} as owed back" (keepExcessAsOwedBack), on a
      // host that keeps overpaid money unless the story says `withoutFlag` (the Mac until its port).
      const pay = Object.assign({ amount: st.amount, method: st.method || 'cash', paidAt: st.paidAt || '2026-11-03' }, st.key ? { key: st.key } : {});
      // `flag`: a host that keeps overpaid money saving WITHOUT the keep option (lowering, the same total).
      const flags = Object.assign({}, st.refuseOverCap ? { refuseOverCap: true } : {},
        st.keepExcess ? { keepExcessAsOwedBack: true } : {}, (st.keepExcess || st.flag) && !st.withoutFlag ? { overpaidWrites: true } : {});
      r = Pay.recordPayment(a, pay, Object.assign({}, ctx, flags));
      r = r.refused ? Object.assign({ refused: r.refused, cap: r.cap }, r.kept !== undefined ? { kept: r.kept } : {})
        : Object.assign({ ok: true }, r.overpaid !== undefined ? { overpaid: r.overpaid } : {}, r.repeat ? { repeat: true, effects: r.effects.length } : {},
          st.showEffects ? { effects: r.effects.map((e) => e.type), paidAt: a.paidAt || null, method: a.paymentMethod || null } : {});
    } else if (st.step === 'clear' || st.step === 'clearNoBook' || st.step === 'clearEmptyBook' || st.step === 'clearOtherBook') {
      // clearNoBook: a host that does not pass the book (the Mac before this PR) must FAIL CLOSED; so must
      // an EMPTY book, or one that does not hold this job (they cannot show a carry out of it, N7).
      const shapes = { clear: ctx, clearNoBook: undefined, clearEmptyBook: Object.assign({}, ctx, { orders: [] }),
        clearOtherBook: Object.assign({}, ctx, { orders: book.filter((o) => o !== a) }) };
      r = Pay.clearPayment(a, shapes[st.step]);
      r = r.refused ? { refused: r.refused } : { ok: true };
    } else if (st.step === 'setPrice') {
      a.price = st.price;
      r = { ok: true };
    } else throw new Error('step ' + st.step);
    results.push(r);
    after.push({
      paid: +a.paidAmount || 0,
      overpaidIn: Pay.overpaidIn(a),
      overpaidRefunded: Pay.overpaidRefunded(a),
      owedBack: Pay.owedBackOf(a, book, ctx),
      // The mismatched payments still waiting (the watcher and the attention bar read this).
      unresolved: PO.unresolvedMismatches(a).map((m) => ({ key: m.key, amount: m.amount, paidIn: m.paidIn })),
    });
  }
  return { after, results, book };
}

const CASES = [
  { name: '1. ANOTHER on a settled job: all of it owed back (overpaid), paid unchanged',
    book: [job({ paidAmount: 1150, paymentStatus: 'paid', paidAt: '2026-10-01' })], steps: [Object.assign(portal(300, 'p1'), { another: true })],
    for: { paid: 1150, overpaidIn: 300, overpaidRefunded: 0, owedBack: 300 }, journal: true },
  { name: '2. CLAMP EXCESS: 900 paid on 1150, 300 arrives: 250 recorded, 50 owed back',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })], steps: [portal(300, 'p2')],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 50 }, journal: true },
  { name: '3. UNCONFIRMED settled: noted, nothing recorded, nothing owed back (may be the money typed in by hand)',
    book: [job({ paidAmount: 1150, paymentStatus: 'paid', paidAt: '2026-10-01' })], steps: [portal(300, 'p3')],
    for: { paid: 1150, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '4. REFUND: 30 of the 50 leaves 20 owed back; 60 is refused',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })], steps: [portal(300, 'p4'), { step: 'refund', amount: 30 }, { step: 'refund', amount: 60 }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 30, owedBack: 20 }, journal: true },
  { name: '5. CARRY 50 onto job B: B covers 50 with it, A owes back nothing; a second carry onto B is refused (B already carries)',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' }), job({ id: 'B', price: 200, trackingToken: 'tokB' })],
    steps: [portal(300, 'p5'), { step: 'carry', to: 'B', amount: 50 }, { step: 'carry', to: 'B', amount: 300 }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 0 } },
  { name: '6. UNDO of the clamp payment: paid back to 900, nothing owed back',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })], steps: [portal(300, 'p6'), { step: 'undo', ref: 'p6' }],
    for: { paid: 900, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '6b. UNDO after the excess was refunded: refused (undo the refund first), nothing changed',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })], steps: [portal(300, 'p6b'), { step: 'refund', amount: 50 }, { step: 'undo', ref: 'p6b' }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 50, owedBack: 0 } },
  { name: '7. VOID after overpaid: owed back is the paid-before-void 1150 + the 50 overpaid, never twice; refunding 1200 clears it',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })], steps: [portal(300, 'p7'), { step: 'void' }, { step: 'refund', amount: 1200, at: '2026-11-13' }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 0 }, journal: true },
  { name: '8. CREDIT NOTE after overpaid: the 50 stays owed back (the credit note\'s own A/R credit is the job\'s A/R balance, not overpaid)',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })], steps: [portal(300, 'p8'), { step: 'credit', amount: 100 }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 50 } },
  { name: '9. ANOTHER CURRENCY (USD on a SAR job): NOTHING recorded, not even the part the bill could take; the key is not consumed (currency_mismatch)',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })], steps: [Object.assign(portal(300, 'p9', { currency: 'USD' }), { another: true }), Object.assign(portal(300, 'p9', { currency: 'USD' }), { another: true })],
    for: { paid: 900, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '9b. the same payment in the JOB\'s currency after a mismatch: recorded then (the key was not consumed)',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })], steps: [portal(300, 'p9b', { currency: 'USD' }), portal(300, 'p9b', { currency: 'SAR' })],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 50 } },
  { name: '12. GIFT CARD: bill 1150, gift card 200, 900 paid, 300 arrives: 50 onto the job (what it OWES NOW), 250 owed back',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01', giftCardDiscount: 200 })], steps: [portal(300, 'p12')],
    for: { paid: 950, overpaidIn: 250, overpaidRefunded: 0, owedBack: 250 } },
  { name: '13. PARTIAL CREDIT NOTE: bill 1150, credit 100, 900 paid, 300 arrives: 150 onto the job, 150 owed back',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01', creditNotes: [{ id: 'CN-0', amount: 100 }] })], steps: [portal(300, 'p13')],
    for: { paid: 1050, overpaidIn: 150, overpaidRefunded: 0, owedBack: 150 } },
  { name: '14. MANUAL cap is OWED NOW too: a gift card of 200 makes 950 the most a hand-typed payment can be',
    book: [job({ paidAmount: 0, giftCardDiscount: 200 })], steps: [{ step: 'manual', amount: 1150, refuseOverCap: true }, { step: 'manual', amount: 950, refuseOverCap: true }],
    for: { paid: 950, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '15. FILS: a Kuwaiti dinar job, 12.000 paid on 12.345, 0.500 arrives: 0.345 recorded, 0.155 owed back to the fils',
    book: [job({ currency: 'KWD', price: 12.345, paidAmount: 12, paymentStatus: 'partial', paidAt: '2026-10-01' })], steps: [portal('0.500', 'p15', { currency: 'KWD' })],
    for: { paid: 12.345, overpaidIn: 0.155, overpaidRefunded: 0, owedBack: 0.155 }, journal: true },
  { name: '16. WITHOUT the desktop\'s flag (the Mac until its port): exactly as before — the clamp records 250, nothing owed back',
    withoutFlag: true,
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })], steps: [portal(300, 'p16')],
    for: { paid: 1150, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '18. MANUAL re-save after a credit note: paid 1150, credited 100, the sheet re-saved at 1150 is allowed; 1200 refused; lowering allowed',
    book: [job({ paidAmount: 1150, paymentStatus: 'paid', paidAt: '2026-10-01' })],
    steps: [{ step: 'credit', amount: 100 }, { step: 'manual', amount: 1150, refuseOverCap: true }, { step: 'manual', amount: 1200, refuseOverCap: true }, { step: 'manual', amount: 1000, refuseOverCap: true }],
    for: { paid: 1000, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '19. UNDO restores EXACTLY what the payment added: a 10.125 bill, 9 paid, 1.125 arrives and is undone: 9, not 8.995; the 0.005 rounding is not overpaid',
    book: [job({ price: 10.125, paidAmount: 9, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [portal('1.125', 'p19'), { step: 'undo', ref: 'p19' }],
    for: { paid: 9, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '20. FILS through a CARRY: 0.155 dinar owed back, 0.125 carried to another KWD job, 0.030 left; the journal prints three decimals',
    book: [job({ currency: 'KWD', price: 12.345, paidAmount: 12, paymentStatus: 'partial', paidAt: '2026-10-01' }), job({ id: 'B', currency: 'KWD', price: 1, trackingToken: 'tokB' })],
    steps: [portal('0.500', 'p20', { currency: 'KWD' }), { step: 'carry', to: 'B', amount: 0.125 }],
    for: { paid: 12.345, overpaidIn: 0.155, overpaidRefunded: 0, owedBack: 0.03 }, journal: true },
  { name: '21. MISMATCHES under one link with no reference or time (a tok: key): a DIFFERENT second payment is not a repeat; the same one again is',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [
      { step: 'portal', payment: { status: 'paid', amount: '300', currency: 'USD' } },
      { step: 'portal', payment: { status: 'paid', amount: '400', currency: 'USD' } },
      { step: 'portal', payment: { status: 'paid', amount: '400', currency: 'USD' } }],
    for: { paid: 900, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 }, waits: 2 },
  { name: '22. a MISMATCH WITHOUT the flag (the Mac until its port): as main — the clamp records 250, no mismatch note',
    withoutFlag: true,
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })], steps: [portal(300, 'p22', { currency: 'USD' })],
    for: { paid: 1150, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '23. UNDO WITHOUT the flag (the Mac, older notes): main\'s own computation, byte for byte — a 10.125 bill, 9 paid, 1.125 in and undone: 9',
    withoutFlag: true,
    book: [job({ price: 10.125, paidAmount: 9, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [portal('1.125', 'p23'), { step: 'undo', ref: 'p23' }],
    for: { paid: 9, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '24. UNDO rounds its RESULT to the currency: 58.61 paid, 192.03 in and undone: exactly 58.61, not 58.610000000000014',
    book: [job({ price: 992.76, paidAmount: 58.61, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [portal('192.03', 'p24'), { step: 'undo', ref: 'p24' }],
    for: { paid: 58.61, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '28. UNDO WITHOUT the flag on a Kuwaiti dinar job: main\'s computation (to the halala), byte for byte — 12 paid on 12.345, 0.345 in and undone',
    withoutFlag: true,
    book: [job({ currency: 'KWD', price: 12.345, paidAmount: 12, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [portal('0.345', 'p28', { currency: 'KWD' }), { step: 'undo', ref: 'p28' }],
    for: { paid: 12, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 }, mainUndo: { ok: true, amount: 0.35 } },
  { name: '25. DISMISS a mismatch ("I\'ll handle it in Moyasar"): it stops waiting; nothing is recorded',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [portal(300, 'p25', { currency: 'USD' }), { step: 'dismiss', key: 'ref:moyasar:p25', amount: 300, paidIn: 'USD' }],
    for: { paid: 900, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 }, waits: 0 },
  { name: '26. a mismatch on a job then VOIDED stops waiting (a voided job takes no money)',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [portal(300, 'p26', { currency: 'USD' }), { step: 'void' }],
    for: { paid: 900, overpaidIn: 0, overpaidRefunded: 0, owedBack: 900 }, waits: 0 },
  { name: '27. two mismatches under one tok: key; the shop fixes the currency and ONE is recorded: the other still waits',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [
      { step: 'portal', payment: { status: 'paid', amount: '100', currency: 'USD' } },
      { step: 'portal', payment: { status: 'paid', amount: '120', currency: 'USD' } },
      { step: 'setCurrency', currency: 'USD' },
      { step: 'portal', payment: { status: 'paid', amount: '100', currency: 'USD' } }],
    for: { paid: 1000, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 }, waits: 1 },
  { name: '29. a REFUND on a VOIDED Kuwaiti dinar job to the fils: 0.125 refunded of 0.345 paid, 0.220 still owed back',
    book: [job({ currency: 'KWD', price: 1, paidAmount: 0.345, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [{ step: 'void' }, { step: 'refund', amount: 0.125, at: '2026-11-13' }],
    for: { paid: 0.345, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0.22 } },
  { name: '17. an UNDO is refused while its overpaid money is carried onto another job (the carry is stamped sourceKind overpaid)',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' }), job({ id: 'B', price: 200, trackingToken: 'tokB' })],
    steps: [portal(300, 'p17'), { step: 'carry', to: 'B', amount: 50 }, { step: 'undo', ref: 'p17' }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 0 } },
  { name: '10. ONE RECEIPT PER KEY: the same payment written twice (two devices) counts once',
    book: [job({ paidAmount: 1150, paymentStatus: 'paid', paidAt: '2026-10-01',
      overpaid: { receipts: [{ key: 'ref:moyasar:dup', at: '2026-11-03', amount: 300, method: 'other' }, { key: 'ref:moyasar:dup', at: '2026-11-03', amount: 300, method: 'other' }], refunds: [] } })],
    steps: [{ step: 'refund', amount: 300 }],
    for: { paid: 1150, overpaidIn: 300, overpaidRefunded: 300, owedBack: 0 } },
  { name: '11. MANUAL payment above the cap is REFUSED (refuseOverCap), not clamped; at the cap it is recorded',
    book: [job({ paidAmount: 0 })], steps: [{ step: 'manual', amount: 1200, refuseOverCap: true }, { step: 'manual', amount: 1150, refuseOverCap: true }],
    for: { paid: 1150, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '30. KEEP THE EXCESS: 1200 typed on 1150 owed, "keep the rest as owed back": 1150 paid, 50 owed back; the SAME save again (same key) changes nothing and sends nothing',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s30' }, { step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s30' }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 50 }, journal: true },
  { name: '37. CLEAR after the kept excess was CARRIED to job B: refused with the book (owed_back_moved) and refused WITHOUT it (fails closed); nothing changed, B still covered',
    book: [job({ paidAmount: 0 }), job({ id: 'B', price: 200, trackingToken: 'tokB' })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s37' }, { step: 'carry', to: 'B', amount: 50 }, { step: 'clear' }, { step: 'clearNoBook' }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 0 } },
  { name: '38. a RAISE after a keep is recorded: 50 kept on 1150, the price goes to 1300, 1350 typed: paid 1300, still 50 owed back (the same total above the bill, nothing new kept)',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s38-1' }, { step: 'setPrice', price: 1300 },
      { step: 'manual', amount: 1350, refuseOverCap: true, keepExcess: true, key: 'manual:s38-2' }],
    for: { paid: 1300, overpaidIn: 50, overpaidRefunded: 0, owedBack: 50 } },
  { name: '38b. the same raise saved WITHOUT the keep option (plain Save): recorded too, not refused',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s38b' }, { step: 'setPrice', price: 1300 },
      { step: 'manual', amount: 1350, refuseOverCap: true, flag: true }],
    for: { paid: 1300, overpaidIn: 50, overpaidRefunded: 0, owedBack: 50 } },
  { name: '38c. a key reused for ANOTHER figure is REFUSED (key_reused), nothing changed and nothing sent: 1200 kept under k, then 1250 under k: still 50 owed back',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s38c' }, { step: 'manual', amount: 1250, refuseOverCap: true, keepExcess: true, key: 'manual:s38c' }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 50 } },
  { name: '39. LOWERING after a keep takes the kept money back: 1200 kept, then 1000 typed: paid 1000, nothing owed back',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s39' }, { step: 'manual', amount: 1000, refuseOverCap: true, flag: true }],
    for: { paid: 1000, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '39b. LOWERING after the kept money was carried: refused (owed_back_moved), nothing changed',
    book: [job({ paidAmount: 0 }), job({ id: 'B', price: 200, trackingToken: 'tokB' })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s39b' }, { step: 'carry', to: 'B', amount: 50 },
      { step: 'manual', amount: 1000, refuseOverCap: true, flag: true }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 0 } },
  { name: '40. BETWEEN the cap and cap + kept (1180 with 50 kept on 1150): refused (below_kept), nothing changed; the same total 1200 is nothing at all',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s40' }, { step: 'manual', amount: 1180, refuseOverCap: true, flag: true },
      { step: 'manual', amount: 1200, refuseOverCap: true, flag: true }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 50 } },
  { name: '41. a PORTAL overpaid counts as kept: 900 paid, 300 online (50 over); the sheet at 1200 is the same total, nothing more; 1250 keeps 50 more',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [portal(300, 'p41'), { step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s41-1' },
      { step: 'manual', amount: 1250, refuseOverCap: true, keepExcess: true, key: 'manual:s41-2' }],
    for: { paid: 1150, overpaidIn: 100, overpaidRefunded: 0, owedBack: 100 } },
  { name: '42. to the MINOR UNIT: 1150.004 with the keep option keeps nothing (below half a halala), paid 1150',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1150.004, refuseOverCap: true, keepExcess: true, key: 'manual:s42' }],
    for: { paid: 1150, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '42b. KWD: 12.3454 typed on 12.345 keeps nothing; 12.346 keeps 0.001 (one fils)',
    book: [job({ currency: 'KWD', price: 12.345, paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 12.3454, refuseOverCap: true, keepExcess: true, key: 'manual:s42b-1' }, { step: 'manual', amount: 12.346, refuseOverCap: true, keepExcess: true, key: 'manual:s42b-2' }],
    for: { paid: 12.345, overpaidIn: 0.001, overpaidRefunded: 0, owedBack: 0.001 } },
  { name: '43. a keep on a job ALREADY paid to the cap moves no payment: paidAt and method stay, no payment webhook or email (save, render, accounting, republish only)',
    book: [job({ paidAmount: 1150, paymentStatus: 'paid', paidAt: '2026-10-01', paymentMethod: 'card' })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s43', showEffects: true }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 50 } },
  { name: '44. the same total with a CORRECTED date or method is recorded, not swallowed as a repeat: 50 kept, 1200 again on another day by card',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s44-1' },
      { step: 'manual', amount: 1200, refuseOverCap: true, flag: true, paidAt: '2026-11-04', method: 'card', showEffects: true }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 50 } },
  { name: '45. DUST at the cap: a gift card and a credit note make the cap 800; 800.004 records 800, not 800.004',
    book: [job({ paidAmount: 0, giftCardDiscount: 250, creditNotes: [{ id: 'CN-0', amount: 100 }] })],
    steps: [{ step: 'manual', amount: 800.004, refuseOverCap: true, flag: true }],
    for: { paid: 800, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '46. after a RAISE the kept money SHRINKS: 50 kept, the price goes to 1300, 1320 typed: paid 1300, 20 still owed back',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s46' }, { step: 'setPrice', price: 1300 },
      { step: 'manual', amount: 1320, refuseOverCap: true, flag: true }],
    for: { paid: 1300, overpaidIn: 20, overpaidRefunded: 0, owedBack: 20 } },
  { name: '47. TAKE-BACK at the cap moves no payment: 50 kept, 1150 typed with the same date and method: paidAt and method stay, no payment webhook or email',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s47' },
      { step: 'manual', amount: 1150, refuseOverCap: true, flag: true, showEffects: true }],
    for: { paid: 1150, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '48. an EMPTY book, or a book without this job, is NO book: Clear payment refuses both (owed_back_moved); with the real book it clears',
    book: [job({ paidAmount: 0 }), job({ id: 'B', price: 200, trackingToken: 'tokB' })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s48' }, { step: 'clearEmptyBook' }, { step: 'clearOtherBook' }, { step: 'clear' }],
    for: { paid: 0, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '49. MANUAL + PORTAL + a PARTIAL REFUND: 900 paid, 300 online (50 over), 1250 kept (50 more), 30 refunded; lowering to 1150 takes back the sheet\'s 50 and leaves the portal\'s 50 less the 30',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [portal(300, 'p49'), { step: 'manual', amount: 1250, refuseOverCap: true, keepExcess: true, key: 'manual:s49' }, { step: 'refund', amount: 30 },
      { step: 'manual', amount: 1150, refuseOverCap: true, flag: true }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 30, owedBack: 20 } },
  { name: '30b. the box is the TOTAL: the sheet opened again (a new key) with 1200 is the same total, nothing more kept; 1250 keeps 50 more (100 owed back)',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s30b-1' }, { step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s30b-2' },
      { step: 'manual', amount: 1250, refuseOverCap: true, keepExcess: true, key: 'manual:s30b-3' }],
    for: { paid: 1150, overpaidIn: 100, overpaidRefunded: 0, owedBack: 100 } },
  { name: '31. WITHOUT the option the sheet\'s 1200 is refused as before (over_owed); without a manual: key it is refused (no_key); nothing recorded',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true }, { step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true }, { step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'ref:x' }],
    for: { paid: 0, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '32. the option WITHOUT the desktop\'s flag (the Mac until its port): refused as before, nothing recorded',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s32', withoutFlag: true }],
    for: { paid: 0, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '33. PART-PAID first: 900 paid, 1200 typed with the option: 1150 paid, 50 owed back (the excess is over the bill, not over what was owing)',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s33' }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 0, owedBack: 50 } },
  { name: '34. CLEAR PAYMENT ("never received") takes the kept excess with it: nothing paid, nothing owed back',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s34' }, { step: 'clear' }],
    for: { paid: 0, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
  { name: '35. CLEAR PAYMENT after the kept excess was refunded: refused (undo the refund first), nothing changed',
    book: [job({ paidAmount: 0 })],
    steps: [{ step: 'manual', amount: 1200, refuseOverCap: true, keepExcess: true, key: 'manual:s35' }, { step: 'refund', amount: 20 }, { step: 'clear' }],
    for: { paid: 1150, overpaidIn: 50, overpaidRefunded: 20, owedBack: 30 } },
  { name: '36. CLEAR PAYMENT leaves a PORTAL overpaid receipt alone: 900 typed, 300 online (50 over), cleared: the 50 is still owed back',
    book: [job({ paidAmount: 900, paymentStatus: 'partial', paidAt: '2026-10-01' })],
    steps: [portal(300, 'p36'), { step: 'clear' }],
    for: { paid: 0, overpaidIn: 50, overpaidRefunded: 0, owedBack: 50 } },
  { name: '11b. MANUAL without refuseOverCap (other callers): clamped as before, nothing owed back',
    book: [job({ paidAmount: 0 })], steps: [{ step: 'manual', amount: 1200 }],
    for: { paid: 1150, overpaidIn: 0, overpaidRefunded: 0, owedBack: 0 } },
];

function build() {
  const vectors = CASES.map((c) => {
    const { after, results, book } = run(c);
    const { unresolved, ...end } = after[after.length - 1];
    // main's own answer, read off origin/main's lib when the case was written (the undo's result).
    if (c.mainUndo && JSON.stringify(results[results.length - 1]) !== JSON.stringify(c.mainUndo)) throw new Error(`${c.name}: undo answered ${JSON.stringify(results[results.length - 1])}, main answers ${JSON.stringify(c.mainUndo)}`);
    if (c.waits !== undefined && unresolved.length !== c.waits) throw new Error(`${c.name}: ${unresolved.length} mismatch(es) still wait, the case is for ${c.waits}`);
    if (JSON.stringify(end) !== JSON.stringify(c.for)) throw new Error(`${c.name}: ended ${JSON.stringify(end)}, the case is for ${JSON.stringify(c.for)}`);
    const v = { name: c.name, book: c.book, steps: c.steps, results, after };
    // `needs`: what a host must have ported to replay the story. "keepExcess" is #3097's typed-excess rule
    // (keepExcessAsOwedBack and the sheet's total-paid box, stories 30–49): the Mac skips these, loudly,
    // until it ports it (OverpaidVectorTests).
    if (/^(3\d|4\d)[a-z]?\. /.test(c.name)) v.needs = ['keepExcess'];
    if (c.journal) {
      // The whole BOOK: a carry's rows sit on the job it went ONTO, so the check is book-wide:
      // Customer Credit over every job = what every job owes back.
      const rows = [].concat(...book.map((o) => J.journalRowsFor(o, { orders: book, currency: o.currency || 'SAR' })));
      const cc = rows.filter((r) => r[4] === 'Customer Credit').reduce((s, r) => s + (+r[6] || 0) - (+r[5] || 0), 0);
      const owedAll = book.reduce((s, o) => s + Pay.owedBackOf(o, book, { settings: SETTINGS, orders: book }), 0);
      if (Math.abs(cc - owedAll) > 0.0005) throw new Error(`${c.name}: Customer Credit ${cc} is not what the book owes back ${owedAll}`);
      // `drText`/`crText`: as the export PRINTS them, at the currency's own digits.
      v.journal = rows.filter((r) => /Overpaid|Refund|Owed back|Receipt after void/.test(r[2]))
        .map((r) => ({ day: r[0], type: r[2], account: r[4], dr: r[5] === '' ? null : +r[5], cr: r[6] === '' ? null : +r[6], drText: r[5], crText: r[6] }));
      v.customerCredit = Math.round(cc * 1000) / 1000;
      v.owedBackAll = Math.round(owedAll * 1000) / 1000;
    }
    return v;
  });
  return {
    about: 'OVERPAID money (order.overpaid): received above the bill on a job that is not voided, OWED BACK to the customer (#2981). '
      + 'Written by scripts/write-overpaid-vectors.js from lib/order-payment.js, lib/portal-owner.js, lib/invoice-reversal.js and lib/journal-rows.js; do not edit by hand. '
      + 'Each case is a story of steps (portal payment, refund, carry, undo, void, credit note, manual payment) on a small book; `after` is job A after each step: '
      + 'paid (paidAmount), overpaidIn (receipts, one per key), overpaidRefunded, owedBack (owedBackOf with the book). '
      + 'A journal case lists the owed-back rows and checks Customer Credit = owed back. Amounts are in the job\'s currency, 2 decimals (order-payment rounds to cents).',
    vectors,
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('overpaid-vectors.json is stale: run node scripts/write-overpaid-vectors.js'); process.exit(1); }
  console.log('overpaid vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + path.relative(process.cwd(), OUT));
}
