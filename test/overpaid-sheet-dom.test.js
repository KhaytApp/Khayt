'use strict';
/**
 * The Record payment sheet in a real DOM (Figma 223:175, #3069 review; "This payment", Figma 284:151, Turki's
 * UI review Dec 13): the box is the money taken today and opens empty; Save sends paid so far + this payment
 * to the same recordPayment. Over what is owed it names the figure at the currency's own digits and the form
 * modal's Save button is disabled; back within, it is enabled again; a gift card applied in the sheet
 * re-reads both. "Correct the total paid" is the old box, the total held. Driven through renderer/shell.js
 * openFormModal and renderer/order-flows.js openPaymentModal, not read off the source.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const FILES = ['lib/currencies.js', 'lib/tax.js', 'lib/order-money.js', 'lib/order-status.js', 'lib/order-payment.js',
  'lib/order-edit.js', 'lib/order-new.js', 'lib/print-date.js', 'lib/printer-actuals.js', 'lib/qc-failure.js', 'lib/qc-metrics.js', 'lib/reprint.js',
  'renderer/format.js', 'renderer/currency.js', 'renderer/shell.js', 'renderer/order-flows.js'].map(read);
const opened = [];
after(() => { for (const w of opened) w.close(); });

function sheet(order, { gift, settings } = {}) {
  const dom = new JSDOM('<!doctype html><div id="modalMount"></div>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  w.settings = settings || { currency: 'SAR' };
  w.printLog = [order]; w.clients = []; w.products = []; w.inventory = []; w.operators = [];
  w.localeTag = () => 'en-US';
  w.t = (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k);
  w.escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  w.toasts = []; w.toast = (m) => w.toasts.push(m);
  w.saveAll = () => {}; w.localDateStr = () => '2026-12-06';
  w.jobRef = (o) => o.id;
  // What a save asks for afterwards (runPaymentEffects): nothing to draw or send here.
  for (const f of ['renderLogs', 'renderKanban', 'renderAnalytics', 'fireStatusWebhook', 'fireOrderWebhook', 'autoSendEmailNotification', 'renderJobPage', 'refreshJobPage']) w[f] = () => {};
  w.CSS = { escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c) };
  w.eval('var $ = (sel) => document.querySelector(sel); var $$ = (sel) => Array.from(document.querySelectorAll(sel));');
  w.applyGiftCard = (id, code) => { if (!gift) return false; order.giftCardDiscount = gift; return true; };
  for (const src of FILES) w.eval(src);
  w.toast = (m) => w.toasts.push(m);   // renderer/shell.js brings its own, which wants the app's page
  w.openPaymentModal(order.id);
  const doc = w.document;
  const input = (el, v) => { el.value = String(v); el.dispatchEvent(new w.Event('input')); };
  const thisBox = () => doc.getElementById('_payThis');
  const totalBox = () => doc.querySelector('[data-f="paidAmount"]');
  return {
    w, doc, order,
    pay: (v) => input(thisBox(), v),            // this payment (the default box)
    total: (v) => input(totalBox(), v),         // the total held (correction mode)
    thisBox, totalBox,
    correct: () => doc.getElementById('_payCorrect').click(),
    back: () => doc.getElementById('_payBackThis').click(),
    inFull: () => doc.getElementById('_payInFull').click(),
    soFar: () => doc.getElementById('_paySoFar').textContent,
    afterLine: () => doc.getElementById('_payAfter').textContent,
    save: () => doc.querySelector('#modalMount [data-act="save"]'),
    over: () => doc.getElementById('_payOver'),
    // Press Save and let the async save settle.
    commit: async () => { doc.querySelector('#modalMount [data-act="save"]').click(); for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); },
  };
}

test('this payment opens EMPTY with Save off; empty, 0 and below keep it off; a payment turns it on', () => {
  const s = sheet({ id: 'J-0', price: 1150, currency: 'SAR', paidAmount: 300, paymentStatus: 'partial', status: 'pending' });
  assert.equal(s.thisBox().value, '', 'opens empty');
  assert.equal(s.totalBox().closest('#_payTotalBox').hidden, true, 'the total box is put away');
  assert.equal(s.save().disabled, true, 'empty: Save off');
  s.pay(0);
  assert.equal(s.save().disabled, true, '0: Save off');
  s.pay(-5);
  assert.equal(s.save().disabled, true, 'below 0: Save off');
  s.pay(0.004);
  assert.equal(s.save().disabled, true, 'under half a halala rounds to nothing: Save off');
  s.pay(200);
  assert.equal(s.save().disabled, false, 'a payment: Save on');
  s.pay('');
  assert.equal(s.save().disabled, true, 'cleared: Save off again');
});

test('typing 200.00 after 300.00 paid records 500.00 paid, through the same recordPayment', async () => {
  const s = sheet({ id: 'J-1', price: 1150, currency: 'SAR', paidAmount: 300, paymentStatus: 'partial', status: 'pending' });
  assert.match(s.soFar(), /pay\.paid_so_far \{"amount":"300\.00 SAR"\}/);
  assert.match(s.afterLine(), /pay\.owed_after \{"amount":"850\.00 SAR"\}/, 'owed before anything is typed');
  s.pay(200);
  assert.match(s.afterLine(), /pay\.owed_after \{"amount":"650\.00 SAR"\}/, 'owed after this, live');
  await s.commit();
  assert.equal(s.order.paidAmount, 500, 'paid so far + this payment');
  assert.equal(s.order.paymentStatus, 'partial');
});

test('added in minor units: 10.00 + 0.29 is 10.29 (0.29 × 100 is 28.999… as a float)', async () => {
  const s = sheet({ id: 'J-1b', price: 50, currency: 'SAR', paidAmount: 10, paymentStatus: 'partial', status: 'pending' });
  s.pay(0.29);
  assert.match(s.afterLine(), /pay\.owed_after \{"amount":"39\.71 SAR"\}/);
  await s.commit();
  assert.equal(s.order.paidAmount, 10.29);
});

test('added on the grid, rounded not cut: 10 + 1.005 saves 11.01 (1.005 × 1000 is 1004.99… as a float; cut, it would be 11.00)', async () => {
  const s = sheet({ id: 'J-1c', price: 20, currency: 'SAR', paidAmount: 10, paymentStatus: 'partial', status: 'pending' });
  s.pay(1.005);
  await s.commit();
  assert.equal(s.order.paidAmount, 11.01, 'lib keeps SAR at two digits');
});

test('Paid in full fills exactly what is owed and saves the bill', async () => {
  const s = sheet({ id: 'J-2', price: 1150, currency: 'SAR', paidAmount: 300, paymentStatus: 'partial', status: 'pending' });
  s.inFull();
  assert.equal(s.thisBox().value, '850.00');
  assert.match(s.afterLine(), /pay\.owed_after \{"amount":"0\.00 SAR"\}/);
  assert.equal(s.save().disabled, false);
  await s.commit();
  assert.equal(s.order.paidAmount, 1150, 'exactly the bill');
  assert.equal(s.order.paymentStatus, 'paid');
});

test('Paid in full is off when nothing is owed', () => {
  const s = sheet({ id: 'J-2b', price: 100, currency: 'SAR', paidAmount: 100, paymentStatus: 'paid', status: 'pending' });
  assert.equal(s.doc.getElementById('_payInFull').disabled, true);
});

test('above the bill: the line says by how much, the over card asks as before, and Save is off', () => {
  const s = sheet({ id: 'J-3', price: 1150, currency: 'SAR', paidAmount: 300, paymentStatus: 'partial', status: 'pending' });
  s.pay(900);
  assert.match(s.afterLine(), /pay\.above_bill_by \{"amount":"50\.00 SAR"\}/);
  assert.equal(s.save().disabled, true, 'over: Save off');
  assert.equal(s.over().hidden, false);
  assert.match(s.over().textContent, /pay\.over_owed_head \{"cap":"1,150\.00 SAR"\}/);   // grouped on screen (UI review Dec 13)
  assert.ok(s.doc.getElementById('_payKeepExcess'), 'the keep button is offered as today');
  s.pay(850);
  assert.equal(s.save().disabled, false, 'within: Save on');
  assert.equal(s.over().hidden, true);
});

test('keep the rest as owed back from this payment: the bill is recorded and the rest kept', async () => {
  const s = sheet({ id: 'J-3b', price: 1150, currency: 'SAR', paidAmount: 300, paymentStatus: 'partial', status: 'pending' });
  s.pay(900);
  s.doc.getElementById('_payKeepExcess').click();
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal(s.order.paidAmount, 1150);
  const kept = (s.order.overpaid && s.order.overpaid.receipts || []).reduce((a, r) => a + r.amount, 0);
  assert.equal(kept, 50, 'the 50.00 above the bill is kept as owed back');
});

test('a Kuwaiti dinar job adds in fils: 10.125 owed, 5.105 after 5.020 paid', async () => {
  const s = sheet({ id: 'J-4', price: 10.125, currency: 'KWD', paidAmount: 5.02, paymentStatus: 'partial', status: 'pending' });
  assert.equal(s.thisBox().getAttribute('step'), '0.001');
  s.inFull();
  assert.equal(s.thisBox().value, '5.105', 'to the fils, never 5.11');
  s.pay(5.2);
  assert.match(s.over().textContent, /"cap":"10\.125 KWD"/);
  assert.equal(s.save().disabled, true);
  s.pay(0.105);
  await s.commit();
  assert.equal(s.order.paidAmount, 5.125, '5.020 + 0.105 in fils, no float drift');
});

test('a yen job has no minor digits: 1,000 + 250 is 1,250, and under half a yen is nothing', async () => {
  const s = sheet({ id: 'J-5', price: 5000, currency: 'JPY', paidAmount: 1000, paymentStatus: 'partial', status: 'pending' });
  assert.equal(s.thisBox().getAttribute('step'), '1');
  s.inFull();
  assert.equal(s.thisBox().value, '4000');
  s.pay(0.4);
  assert.equal(s.save().disabled, true, 'under half a yen: Save off');
  s.pay(250);
  await s.commit();
  assert.equal(s.order.paidAmount, 1250);
});

// Added on lib's owedNow grid (10^max(3, digits+1)), as the Mac adds: Paid in full is never rounded up past the
// cap into a question. The same two cases as the Mac's test.
test('Paid in full on the lib grid: yen owing 111.6 after 100 paid saves 211.6, no question', async () => {
  const s = sheet({ id: 'J-5b', price: 211.6, currency: 'JPY', paidAmount: 100, paymentStatus: 'partial', status: 'pending' });
  s.inFull();
  assert.equal(s.thisBox().value, '111.6', 'not rounded up to 112');
  assert.equal(s.over().hidden, true, 'not over the cap');
  assert.equal(s.save().disabled, false);
  await s.commit();
  assert.equal(s.order.paidAmount, 211.6);
  assert.equal(s.order.paymentStatus, 'paid');
});

test('Paid in full on the lib grid: fils owing 7.245 after 3.100 paid saves 10.345', async () => {
  const s = sheet({ id: 'J-5c', price: 10.345, currency: 'KWD', paidAmount: 3.1, paymentStatus: 'partial', status: 'pending' });
  s.inFull();
  assert.equal(s.thisBox().value, '7.245');
  await s.commit();
  assert.equal(s.order.paidAmount, 10.345);
  assert.equal(s.order.paymentStatus, 'paid');
});

test('correction mode is the old box: the total held, prefilled, and it can lower a mistaken total', async () => {
  const s = sheet({ id: 'J-6', price: 1150, currency: 'SAR', paidAmount: 800, paymentStatus: 'partial', status: 'pending' });
  s.correct();
  assert.equal(s.thisBox().closest('#_payThisBox').hidden, true);
  assert.equal(s.totalBox().closest('#_payTotalBox').hidden, false);
  assert.equal(+s.totalBox().value, 800, 'prefilled with the total paid');
  assert.ok(s.doc.querySelector('.pay-outstanding'), 'the outstanding line is back');
  assert.equal(s.save().disabled, false, 'an unchanged total may be saved (date or method only)');
  s.total(500);
  // Lowering what is paid is said and confirmed first, as it always was (#3187 review 3).
  assert.equal(s.save().disabled, true, 'a lowering waits for its confirmation');
  assert.match(s.over().textContent, /pay\.lowers_paid \{"amount":"300\.00 SAR"/);
  s.doc.getElementById('_payLowerOk').click();
  assert.equal(s.save().disabled, false);
  await s.commit();
  assert.equal(s.order.paidAmount, 500, 'lowered');
});

test('back to this payment: the box is empty again and Save off; nothing typed in the other mode carries over', () => {
  const s = sheet({ id: 'J-7', price: 1150, currency: 'SAR', paidAmount: 300, paymentStatus: 'partial', status: 'pending' });
  s.pay(100);
  s.correct();
  assert.equal(+s.totalBox().value, 300, 'the total, not the payment typed');
  s.total(400);
  s.back();
  assert.equal(s.thisBox().value, '');
  assert.equal(s.save().disabled, true);
  assert.equal(s.doc.querySelector('.pay-outstanding'), null);
});

test('an empty save is refused even if Save is pressed anyway', async () => {
  const s = sheet({ id: 'J-8', price: 1150, currency: 'SAR', paidAmount: 300, paymentStatus: 'partial', status: 'pending' });
  s.save().disabled = false;
  await s.commit();
  assert.equal(s.order.paidAmount, 300, 'nothing changed');
  assert.ok(s.doc.querySelector('#modalMount [data-act="save"]'), 'the sheet stays open');
});

test('a gift card applied in the sheet re-reads what is owed: a payment above it comes down to it', () => {
  const s = sheet({ id: 'J-9', price: 1000, currency: 'SAR', paidAmount: 0, paymentStatus: 'unpaid', status: 'pending' }, { gift: 200 });
  s.pay(1100);
  assert.equal(s.save().disabled, true, 'over before the card');
  s.doc.getElementById('_payGiftCode').value = 'GIFT';
  s.doc.getElementById('_payApplyGift').click();
  assert.equal(s.thisBox().value, '800.00', 'down to the 800 now owed');
  assert.equal(s.save().disabled, false, 'within after the card: Save on again');
  assert.equal(s.over().hidden, true);
  assert.match(s.afterLine(), /pay\.owed_after \{"amount":"0\.00 SAR"\}/);
  s.pay(900);
  assert.equal(s.save().disabled, true, 'above the 800 now owed');
  assert.match(s.over().textContent, /"cap":"800\.00 SAR"/);
});

test('correction mode keeps the gift card rule of the total box', () => {
  const s = sheet({ id: 'J-10', price: 1000, currency: 'SAR', paidAmount: 0, paymentStatus: 'unpaid', status: 'pending' }, { gift: 200 });
  s.correct();
  s.total(1100);
  assert.equal(s.save().disabled, true, 'over before the card');
  s.doc.getElementById('_payGiftCode').value = 'GIFT';
  s.doc.getElementById('_payApplyGift').click();
  assert.equal(+s.totalBox().value, 800);
  assert.equal(s.save().disabled, false);
});

// ── #3289 review (Fable) ──────────────────────────────────────────────────────────────────────────────
const YEN_TAX_ON_TOP = { currency: 'JPY', tax: { name: 'Tax', mode: 'exclusive', rates: [{ id: 't', label: 'Tax', percent: 10 }] } };
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
const keptOf = (o) => ((o.overpaid && o.overpaid.receipts) || []).reduce((a, r) => a + r.amount, 0);

test('HIGH: a half-yen bill is paid in full, never asked about: 1005 + 10% owes 1105.5', async () => {
  const s = sheet({ id: 'H-1', price: 1005, currency: 'JPY', paidAmount: 0, paymentStatus: 'unpaid', status: 'pending' }, { settings: YEN_TAX_ON_TOP });
  s.inFull();
  assert.equal(s.thisBox().value, '1105.5');
  assert.equal(s.over().hidden, true, 'no keep-¥1 question');
  assert.equal(s.save().disabled, false);
  await s.commit();
  assert.equal(s.order.paymentStatus, 'paid');
  assert.equal(keptOf(s.order), 0, 'nothing kept as owed back');
});

test('HIGH: the same with 500 already paid: 1015 + 10% owes 616.5, and Paid in full saves it', async () => {
  const s = sheet({ id: 'H-2', price: 1015, currency: 'JPY', paidAmount: 500, paymentStatus: 'partial', status: 'pending' }, { settings: YEN_TAX_ON_TOP });
  s.inFull();
  assert.equal(s.thisBox().value, '616.5');
  assert.equal(s.over().hidden, true);
  assert.equal(s.save().disabled, false);
  await s.commit();
  assert.equal(s.order.paymentStatus, 'paid');
});

// What the SHEET sends: paid + typed, exactly, with the opening unrounded. (lib/order-payment.js then writes
// toUnit(paidBefore + toPaid), at the currency's display digits: that rounding is lib's own, outside this change.)
async function sent(order, typed) {
  const s = sheet(order);
  const rules = s.w.PaymentRules();
  const recordPayment = rules.recordPayment;
  let got = null;
  rules.recordPayment = (o, p, c) => { got = { amount: p.amount, opening: p.opening }; return recordPayment(o, p, c); };
  try { s.pay(typed); await s.commit(); } finally { rules.recordPayment = recordPayment; }
  return got;
}

test('MED: a paid figure with a fraction is sent as it is: 211.6 yen + 50 sends 261.6 on an opening of 211.6', async () => {
  const got = await sent({ id: 'M-1', price: 1000, currency: 'JPY', paidAmount: 211.6, paymentStatus: 'partial', status: 'pending' }, 50);
  assert.deepEqual(got, { amount: 261.6, opening: 211.6 }, 'never 262 on 212');
});

test('MED: 133.335 riyals + 50 sends 183.335 on an opening of 133.335', async () => {
  const got = await sent({ id: 'M-2', price: 1000, currency: 'SAR', paidAmount: 133.335, paymentStatus: 'partial', status: 'pending' }, 50);
  assert.deepEqual(got, { amount: 183.335, opening: 133.335 }, 'never 183.34 on 133.34');
});

// What an untouched correction must never do: record money, stamp a payment, or tell the customer.
const watch = (s) => {
  const sent = [];
  s.w.autoSendEmailNotification = (...a) => sent.push(a);
  return { sent, log: () => (s.order.paymentLog || []).length };
};

test('"Correct the total paid" on an unpaid job opens at 0 and Save stays off: nothing on nothing is no payment', async () => {
  // It used to open at the bill and save it as paid (#3292 follow-up); at 0, recordPayment(0) stamped today, cash and
  // paid-gross and sent payment_received (#3317 review MED).
  const s = sheet({ id: 'L-1', price: 1000, currency: 'SAR', paidAmount: 0, paymentStatus: 'unpaid', status: 'pending' });
  const w = watch(s);
  s.correct();
  assert.equal(+s.totalBox().value, 0);
  assert.equal(s.save().disabled, true, 'nothing to save');
  await s.commit();
  assert.equal(+s.order.paidAmount || 0, 0);
  assert.equal(s.order.paidAt, undefined, 'no payment date stamped');
  assert.equal(s.order.paymentMethod, undefined, 'no method stamped');
  assert.equal(w.log(), 0);
  assert.deepEqual(w.sent, [], 'the customer is told nothing');
});

for (const c of [
  { name: 'SAR paid 133.335', currency: 'SAR', price: 1000, paid: 133.335, status: 'partial', box: '133.335' },
  { name: 'JPY paid 211.5', currency: 'JPY', price: 1000, paid: 211.5, status: 'partial', box: '211.5' },
  { name: 'JPY paid in full 1105.5', currency: 'JPY', price: 1105.5, paid: 1105.5, status: 'paid', box: '1105.5' },
]) {
  test(`an untouched correction on a half unit records nothing (${c.name}; #3317 review HIGH)`, async () => {
    const s = sheet({ id: 'H-' + c.currency, price: c.price, currency: c.currency, paidAmount: c.paid, paymentStatus: c.status,
      status: 'pending', paidAt: '2026-12-01', paymentMethod: 'cash' }, { settings: { currency: c.currency } });
    const w = watch(s);
    s.correct();
    assert.equal(s.totalBox().value, c.box, 'the box is the opening, not rounded to the display digits');
    await s.commit();
    assert.equal(s.order.paidAmount, c.paid, 'paid is what it was');
    assert.equal(w.log(), 0, 'no payment row');
    assert.deepEqual(w.sent, [], 'no payment email');
  });
}

test('"Correct the total paid" opens at the total paid, then a typed figure is what is saved', async () => {
  const s = sheet({ id: 'L-1b', price: 1000, currency: 'SAR', paidAmount: 0, paymentStatus: 'unpaid', status: 'pending' });
  s.correct();
  s.total(1000);
  assert.equal(s.save().disabled, false);
  await s.commit();
  assert.equal(s.order.paidAmount, 1000, 'what the box shows is what is saved');
});

test('a fractional opening is read as lib reads it (paymentDelta, on the grid): 0.4 yen on 211.6 is no change, a yen is', async () => {
  const s = sheet({ id: 'L-6', price: 1000, currency: 'JPY', paidAmount: 211.6, paymentStatus: 'partial', status: 'pending' });
  s.pay(0.4);
  assert.equal(s.save().disabled, true, 'under half a yen is no change');
  s.pay(1);
  assert.equal(s.save().disabled, false, 'a whole yen more is a change');
  await s.commit();
  assert.equal(s.order.paidAmount, 212.6, 'added to the off-unit paid exactly (#3304 review), never rounded to 213 or 212');
});

test('0.005 riyals still owed (the app says partial): Paid in full settles it exactly (#3304 review; it used to stay partial for good)', async () => {
  const s = sheet({ id: 'L-2', price: 100.005, currency: 'SAR', paidAmount: 100, paymentStatus: 'partial', status: 'pending' });
  assert.equal(s.doc.getElementById('_payInFull').disabled, false);
  s.inFull();
  assert.equal(s.save().disabled, false);
  await s.commit();
  assert.equal(s.order.paidAmount, 100.005);
  assert.equal(s.order.paymentStatus, 'paid');
});

test('LOW: what was typed in this payment never reaches a correction-mode save', async () => {
  const s = sheet({ id: 'L-3', price: 1150, currency: 'SAR', paidAmount: 300, paymentStatus: 'partial', status: 'pending', paidAt: '2026-12-01' });
  s.pay(100);
  s.correct();
  await s.commit();
  assert.equal(s.order.paidAmount, 300, 'an untouched total saves no new money');
});

test('LOW: a new figure asks again: Keep is not carried to the next save', async () => {
  const s = sheet({ id: 'L-4', price: 1150, currency: 'SAR', paidAmount: 300, paymentStatus: 'partial', status: 'pending' });
  const rules = s.w.PaymentRules();   // the cached rules object the sheet saves through
  const recordPayment = rules.recordPayment;
  const seen = [];
  // The first save (Keep) is refused, so the sheet stays open with the Keep still set.
  rules.recordPayment = (o, p, c) => { seen.push(c.keepExcessAsOwedBack); return seen.length === 1 ? { refused: 'below_kept', kept: 0 } : recordPayment(o, p, c); };
  try {
    s.pay(900);
    s.doc.getElementById('_payKeepExcess').click();
    await settle();
    s.pay(850);
    await s.commit();
  } finally { rules.recordPayment = recordPayment; }
  assert.deepEqual(seen, [true, false], 'the second figure is saved without the first one\'s Keep');
});

test('LOW: a price-cut pick saves with the box empty: Keep keeps the difference as owed back', async () => {
  const s = sheet({ id: 'L-5', price: 1000, currency: 'SAR', paidAmount: 1150, paymentStatus: 'paid', status: 'pending', paidAt: '2026-12-01' });
  assert.equal(s.thisBox().value, '');
  const keep = s.doc.getElementById('_payKeepOwed');
  assert.ok(keep, 'the price-cut question is asked on opening');
  keep.click();
  await settle();
  assert.equal(keptOf(s.order), 150, 'the 150 is kept as owed back');
});

test('a credit note lowers what is owed: Paid in full fills the bill less the note', async () => {
  const s = sheet({ id: 'C-1', price: 1000, currency: 'SAR', paidAmount: 300, paymentStatus: 'partial', status: 'pending',
    creditNotes: [{ id: 'CN-1', number: 'CN-1', amount: 200, date: '2026-12-01', reason: 'x' }] });
  s.inFull();
  assert.equal(s.thisBox().value, '500.00');
  await s.commit();
  assert.equal(s.order.paidAmount, 800);
  assert.equal(s.order.paymentStatus, 'paid');
});

test('BNPL money above the bill counts as paid so far; nothing is owed, and more is above the bill', () => {
  const s = sheet({ id: 'B-1', price: 1000, currency: 'SAR', paidAmount: 1000, paymentStatus: 'paid', status: 'pending',
    overpaid: { receipts: [{ key: 'bnpl:tabby:1', amount: 50, at: '2026-12-01', method: 'tabby' }] } });
  assert.match(s.soFar(), /"amount":"1,050\.00 SAR"/);
  assert.equal(s.doc.getElementById('_payInFull').disabled, true);
  assert.equal(s.save().disabled, true);
  s.pay(10);
  assert.match(s.afterLine(), /pay\.above_bill_by \{"amount":"10\.00 SAR"\}/);
  assert.equal(s.save().disabled, true, 'over: asked as before');
});
