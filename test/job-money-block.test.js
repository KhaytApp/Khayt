'use strict';
/**
 * The job page's money block (C1, Figma 7Iqw0GcrLLRW7CLDEhTa1P page 294:151, approved by Turki on
 * Dec 14 at the C2 type scale). Drives the real renderer/job-page.js over the real lib/ money rules
 * in a DOM, one job per frame:
 *   A part paid · B past its payment date · C paid in full · D a quote · E paid above the bill ·
 *   F after a credit note · and a voided job, which owes nothing and draws no bar.
 * The figures are the rules' (display only): owed is the next-step rule's, late is
 * receivables.pastPaymentDate, the split is tax.computeTax, so the rows add up on screen.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const opened = [];
after(() => { for (const w of opened) w.close(); });

const LIBS = ['lib/html-tag.js', 'lib/tax.js', 'lib/currencies.js', 'lib/business-scope.js', 'lib/content-languages.js',
  'lib/order-status.js', 'lib/payment-plan.js', 'lib/payment-terms.js', 'lib/order-money.js', 'lib/order-payment.js',
  'lib/receivables.js', 'lib/order-edit.js', 'lib/order-next-step.js', 'lib/invoice-reversal.js', 'lib/portal-owner.js',
  'lib/bnpl-confirm.js', 'lib/payment-reminder.js'];

const DAY = 86400000;
const ymd = (n) => { const d = new Date(Date.now() + n * DAY); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

/** Open one job's page; returns the money card and what its buttons did. */
function page(job, { canEdit = true, vat = true } = {}) {
  const dom = new JSDOM('<!doctype html><body><main id="mainContent"></main></body>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  for (const f of LIBS) w.eval(read(f));
  w.eval(`var settings = ${JSON.stringify({ currency: 'SAR', enableVat: vat, vatRate: 15, mode: 'business' })},
    clients = [{ id: 'c1', nameEn: 'Noura' }], printLog = [], operators = [], machines = [];`);
  w.eval(`printLog.push(${JSON.stringify(Object.assign({ clientId: 'c1', parts: [{ name: 'Bracket', qty: 1, baseCost: 100 }], statusHistory: [] }, job))});`);
  const calls = { pay: [], remind: [] };
  Object.assign(w, {
    // Keys with their values, so an assertion names the words AND the figures that went in.
    t: (k, v) => (v ? `${k}(${Object.keys(v).sort().map((x) => `${x}=${v[x]}`).join(',')})` : k),
    localeTag: () => 'en', localName: (c) => c.nameEn, jobRef: (o) => o.id, localDateStr: () => ymd(0),
    fmtMoneyMinor: (n) => (Math.round(n * 100) / 100).toFixed(2), fmtMoney: (n) => String(n),
    shownMaterial: require('../lib/invoice-document.js').shownMaterial, escapeHtml: (s) => String(s), uid: () => 'u', toast: () => {}, saveAll: () => {}, isoToLocalInput: () => '',
    operatorCan: () => canEdit, openPaymentModal: (id) => calls.pay.push(id), sendPaymentReminder: (id) => calls.remind.push(id),
  });
  w.eval(read('renderer/job-page.js'));
  w.openJobPage(job.id);
  const card = [...w.document.querySelectorAll('.jp-card')].find((c) => c.querySelector('.jp-money-hero'));
  assert.ok(card, 'the money block is drawn');
  const text = (sel) => { const e = card.querySelector(sel); return e ? e.textContent.trim() : null; };
  const rows = [...card.querySelectorAll('.jp-money-rows:not(.is-shop) .jp-row')]
    .map((r) => [r.children[0].textContent.trim(), r.children[1].textContent.trim()]);
  const segs = [...card.querySelectorAll('.jp-money-seg')].map((s) => [s.className.replace('jp-money-seg is-', ''), parseFloat(s.style.inlineSize)]);
  return { w, card, text, rows, segs, calls };
}

const num = (s) => +String(s).replace(/[^\d.-]/g, '');

test('A · part paid: Owed is the headline beside Record payment; the bar is what is paid; the rows add up', () => {
  const p = page({ id: 'A', status: 'printing', date: ymd(0), price: 1150, paidAmount: 500, paymentStatus: 'partial' });
  assert.equal(p.text('.jp-money-label'), 'pay.outstanding');
  assert.equal(p.text('.jp-money-amount'), '650.00');
  assert.equal(p.text('.jp-money-late'), null, 'invoiced today: not past its payment date');
  assert.equal(p.card.querySelector('[data-jp="money-remind"]'), null);
  assert.deepEqual(p.segs.map((s) => s[0]), ['paid']);
  assert.ok(Math.abs(p.segs[0][1] - (500 / 1150) * 100) < 0.01);
  assert.equal(p.text('.jp-money-caption'), 'jp.paid_of(paid=500.00,total=1150.00)');
  const r = Object.fromEntries(p.rows);
  assert.equal(num(r['jp.total_incl(tax=vatr.tax_default)']), 1150);
  assert.equal(num(r['jp.before_tax(tax=vatr.tax_default)']) + num(r['vatr.tax_default 15%']), 1150, 'Before VAT + VAT = Total');
  assert.equal(num(r['jp.paid']), 500);
  assert.equal(num(r['jp.total_incl(tax=vatr.tax_default)']) - num(r['jp.paid']), num(p.text('.jp-money-amount')), 'Total − Paid = Owed');
  p.card.querySelector('[data-jp="money-pay"]').click();
  assert.deepEqual(p.calls.pay, ['A']);
});

test('B · past its payment date: amber, the day it fell due and how late, Send reminder beside Record payment', () => {
  const p = page({ id: 'B', status: 'delivered', date: ymd(-4), price: 1150, paidAmount: 500, paymentStatus: 'partial' });
  assert.ok(p.card.querySelector('.jp-money-figure.is-late'));
  assert.ok(p.card.querySelector('.jp-money-bar.is-late'));
  assert.match(p.text('.jp-money-late'), /^jp\.due_on\(date=.+\) · jp\.days_late\(n=4\)$/);
  p.card.querySelector('[data-jp="money-remind"]').click();
  assert.deepEqual(p.calls.remind, ['B']);
});

test('B · delivery date passed but payment not yet due is NOT late (the two are different questions)', () => {
  const p = page({ id: 'B2', status: 'printing', date: ymd(0), dueDate: ymd(-5), price: 1150, paidAmount: 0 });
  assert.equal(p.text('.jp-money-late'), null);
  assert.equal(p.card.querySelector('.jp-money-figure.is-late'), null);
});

test('C · paid in full: the whole bar, Last payment, and no Record payment', () => {
  const p = page({ id: 'C', status: 'delivered', date: ymd(-5), price: 1150, paidAmount: 1150, paymentStatus: 'paid', paidGross: true, paidAt: ymd(-5) + 'T10:00:00' });
  assert.equal(p.text('.jp-money-label'), 'pay.paid_in_full');
  assert.equal(p.text('.jp-money-amount'), '1150.00');
  assert.deepEqual(p.segs, [['paid', 100]]);
  assert.match(p.text('.jp-money-caption'), /^jp\.last_payment\(date=/);
  assert.equal(p.card.querySelector('[data-jp="money-pay"]'), null);
});

test('C · paid in full fills the bar however it was settled: part by gift card, or an old over-payment never recorded as above the bill', () => {
  const gift = page({ id: 'C2', status: 'delivered', date: ymd(-5), price: 1150, paidAmount: 1000, giftCardDiscount: 150, paymentStatus: 'paid', paidGross: true });
  assert.equal(gift.text('.jp-money-label'), 'pay.paid_in_full');
  assert.deepEqual(gift.segs, [['paid', 100]]);
  const old = page({ id: 'C3', status: 'delivered', date: ymd(-5), price: 1150, paidAmount: 1200, paymentStatus: 'paid', paidGross: true });
  assert.equal(old.text('.jp-money-label'), 'pay.paid_in_full');
  assert.deepEqual(old.segs, [['paid', 100]], 'the bar is the bill; only money recorded above it runs past');
});

test('D · a quote: Quote total, no bar, no Paid row, and the note says when it is owed', () => {
  const p = page({ id: 'D', status: 'quote', date: ymd(0), price: 82.82 });
  assert.equal(p.text('.jp-money-label'), 'jp.quote_total');
  assert.equal(p.text('.jp-money-amount'), '82.82');
  assert.equal(p.card.querySelector('.jp-money-bar'), null);
  assert.deepEqual(p.rows.map((r) => r[0]), ['jp.before_tax(tax=vatr.tax_default)', 'vatr.tax_default 15%'],
    'only the split: the headline is the total, and nothing is paid on a quote');
  assert.equal(p.rows.reduce((s, r) => s + num(r[1]), 0).toFixed(2), '82.82', 'the split adds up to the headline');
  assert.ok(p.card.textContent.includes('jp.quote_money_note'));
  assert.equal(p.card.querySelector('[data-jp="money-pay"]'), null);
});

test('E · paid above the bill: settled, the bar runs past its end in red, and the caption says by how much', () => {
  const p = page({ id: 'E', status: 'delivered', date: ymd(-5), price: 1150, paidAmount: 1200, paymentStatus: 'paid', paidGross: true,
    overpaid: { receipts: [{ key: 'k1', at: ymd(-5) + 'T10:00:00', amount: 50, method: 'cash' }] } });
  assert.equal(p.text('.jp-money-label'), 'pay.paid_in_full');
  assert.deepEqual(p.segs.map((s) => s[0]), ['paid', 'above']);
  assert.ok(Math.abs(p.segs[0][1] + p.segs[1][1] - 100) < 0.01, 'the segments fill the bar');
  assert.ok(Math.abs(p.segs[1][1] - (50 / 1200) * 100) < 0.01);
  assert.equal(p.text('.jp-money-caption'), 'jp.paid_above(amount=50.00,paid=1200.00)');
});

test('F · after a credit note: Credit notes is its own row, the credited part of the bar is grey; Total − Credit − Paid = Owed', () => {
  const p = page({ id: 'F', status: 'printing', date: ymd(0), price: 1000, paidAmount: 500, paymentStatus: 'partial',
    creditNotes: [{ id: 'n1', number: 'CN-2026-0001', amount: 150, issuedAt: ymd(-1) + 'T09:00:00' }] });
  const r = Object.fromEntries(p.rows);
  assert.equal(num(r['doc.credit_notes']), 150);
  assert.ok(r['doc.credit_notes'].startsWith('−'));
  assert.equal(num(r['jp.total_incl(tax=vatr.tax_default)']) - 150 - num(r['jp.paid']), num(p.text('.jp-money-amount')));
  assert.deepEqual(p.segs.map((s) => s[0]), ['paid', 'credited']);
  assert.equal(p.text('.jp-money-caption'), 'jp.paid_of(paid=500.00,total=1000.00) · jp.credited_tail(amount=150.00)');
});

test('a voided job owes nothing: Total, no bar, no buttons', () => {
  const p = page({ id: 'V', status: 'delivered', date: ymd(-5), price: 500, paidAmount: 0, voidedAt: ymd(-1) + 'T09:00:00' });
  assert.equal(p.text('.jp-money-label'), 'common.total');
  assert.equal(p.card.querySelector('.jp-money-bar'), null);
  assert.equal(p.card.querySelector('[data-jp="money-pay"]'), null);
});

test('without tax: one Total row, no split', () => {
  const p = page({ id: 'N', status: 'printing', date: ymd(0), price: 300, paidAmount: 100, paymentStatus: 'partial' }, { vat: false });
  assert.deepEqual(p.rows.map((r) => r[0]), ['common.total', 'jp.paid']);
});

test('a viewer who may not edit invoicing sees the figures but no money buttons', () => {
  const p = page({ id: 'R', status: 'delivered', date: ymd(-4), price: 1150, paidAmount: 0 }, { canEdit: false });
  assert.equal(p.card.querySelector('.jp-money-acts'), null);
  assert.ok(p.card.querySelector('.jp-money-figure.is-late'), 'still says it is late');
});

test('the block is styled in its own file, linked in the desktop entry point, at the C2 sizes', () => {
  const css = read('renderer/css/job-money.css');
  assert.match(css, /\.jp-money-amount \{[^}]*font-size: var\(--fs-figure, 20px\)/);
  assert.match(css, /\.jp-money-rows \{[^}]*font-size: var\(--fs-body, 14px\)/);
  assert.match(css, /\.jp-money-caption \{[^}]*font-size: var\(--fs-meta, 12px\)/);
  assert.ok(read('renderer/index.html').includes('href="css/job-money.css"'));
});

test('a store order refunded, cancelled or partly paid there: said on the page, and the owner alone can say it wasn\'t paid', async () => {
  const settle = async (state, { role = 'owner', yes = true, meanwhile } = {}) => {
    const p = page({ id: 'S', status: 'pending', date: ymd(0), price: 115, paidAmount: 0, paymentStatus: 'unpaid', currency: 'SAR', storePaymentState: state });
    const asked = [], ran = [], told = [];
    Object.assign(p.w, { currentOperatorRoleKey: () => role, toast: (m) => told.push(m), runPaymentEffects: async (o, e) => { ran.push(...e.map((x) => x.type)); },
      confirmModal: async (m, x) => { asked.push(m, x.focusCancel); if (meanwhile) meanwhile(p.w); return yes; } });
    p.w.openJobPage('S');
    const note = [...p.w.document.querySelectorAll('.jp-pav')].find((x) => x.textContent.includes('pay.store_state_'));
    const b = note.querySelector('[data-jp="store-paid-not"]');
    if (b) { b.click(); await new Promise((r) => setTimeout(r, 5)); }
    return { note: note.textContent, button: !!b, asked, ran, told, job: p.w.eval('printLog[0]') };
  };
  const r = await settle('refunded');
  assert.match(r.note, /pay\.store_state_refunded\s*store\.check_first/);
  assert.deepEqual(r.asked, ['store.not_paid_refunded store.not_paid_again', true]);
  assert.equal('storePaymentState' in r.job, false);
  assert.deepEqual(r.ran, ['save', 'render', 'republish_portal']);
  assert.match((await settle('partly_paid')).note, /store\.check_record/);
  assert.match((await settle('partly_refunded')).note, /store\.check_kept/, 'what the store refunded must not be asked of the customer');
  assert.match((await settle('something_new')).note, /pay\.store_state_unknown/);
  const no = await settle('cancelled', { yes: false });
  assert.equal(no.job.storePaymentState, 'cancelled', 'not without the yes');
  assert.equal((await settle('refunded', { role: 'manager' })).button, false);
  // Changed on another device while the question stood: nothing is written.
  const other = await settle('refunded', { meanwhile: (w) => { w.eval("printLog[0].storePaymentState = 'cancelled'"); } });
  assert.deepEqual([other.job.storePaymentState, other.ran.length], ['cancelled', 0]);
  const left = await settle('refunded', { meanwhile: (w) => { w.currentOperatorRoleKey = () => 'manager'; } });
  assert.equal(left.job.storePaymentState, 'refunded');
});
