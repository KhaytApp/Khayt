#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for the paths that work out what a job owes (#3156 and #3159 reviews): each must read
 * a job with no currency of its own in its CUSTOMER's currency, so a KWD customer's job in a SAR shop
 * is worked at three digits and a carry stamped in KWD counts. Without the customers it is worked in
 * the shop's SAR, the carry is ignored, and the paths disagree with the payment sheet, the Mac and the
 * phone. Each path is run with the customers (`clients`) and without (`withoutClients`), so a port can
 * see which answer is the bug. Also: a statement for a job paid to under half a minor unit closes on
 * 0 with no 'adjust' line, and payment terms judge "paid" with the settings passed in.
 *
 *   node scripts/write-customer-currency-paths-vectors.js          write test/fixtures/customer-currency-paths-vectors.json
 *   node scripts/write-customer-currency-paths-vectors.js --check  exit 1 if the file is not what the rules say
 */
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/invoice-language.js');
const M = require('../lib/order-money.js');
const P = require('../lib/order-payment.js');
const PR = require('../lib/portal-refresh.js');
const LR = require('../lib/lan-rest.js');
const OE = require('../lib/order-edit.js');
const SD = require('../lib/shop-documents.js');
const PT = require('../lib/payment-terms.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'customer-currency-paths-vectors.json');
const settings = { currency: 'SAR' };
const clients = [{ id: 'C1', name: 'Kuwait buyer', currency: 'KWD' }];
const clone = (x) => JSON.parse(JSON.stringify(x));

/** The book: a KWD customer's job J1 (no currency of its own, 1000.345) with 200 carried in from V1. */
function book(paid) {
  const job = { id: 'J1', clientId: 'C1', status: 'completed', date: '2026-12-01', price: 1000.345, paidGross: true, paidAmount: paid, paymentMethod: 'cash', paidAt: '2026-12-02' };
  const donor = { id: 'V1', clientId: 'C1', status: 'completed', date: '2026-11-20', price: 200, paidGross: true, paidAmount: 200, voidedAt: '2026-11-25T10:00:00Z', paidAtVoid: 200 };
  const b = [job, donor];
  const k = P.carryAfterVoid(donor, job, { id: 'carry_1', amount: 200, at: '2026-12-01' }, { settings, clients, orders: b });
  if (k.refused) throw new Error('the carry was refused: ' + k.refused);
  return b;
}

function portal(withClients) {
  const b = book(0);
  const due = PR.dueFor(b[0], { settings, clients: withClients ? clients : [], orders: b });
  return due ? { kind: due.kind, minor: due.minor, code: due.code } : null;
}

function lanPayment(withClients, amount) {
  const b = book(0);
  const cur = { settings, clients: withClients ? clients : [], printLog: b };
  const r = LR.orderPayment(cur, 'J1', { amount, method: 'cash' }, { today: '2026-12-08', now: '2026-12-08T10:00:00Z', role: 'manager', device: 'phone-1' });
  return { status: r.status, code: (r.body && r.body.code) || null, paymentStatus: r.body && r.body.order ? r.body.order.paymentStatus : null,
    paidAmount: r.body && r.body.order ? r.body.order.paidAmount : null };
}

function priceEdit(withClients) {
  const b = book(800.345);
  const o = b[0];
  o.paymentStatus = 'partial';
  OE.adjustPrice(o, { from: 1100 }, { settings, clients: withClients ? clients : undefined, orders: b });
  return { paymentStatus: o.paymentStatus };
}

function statement(price, paid, currency) {
  const job = { id: 'A', clientId: 'C1', status: 'completed', date: '2026-11-10', price, currency, paidGross: true, paidAmount: paid, paidAt: '2026-11-11' };
  const s = { currency };
  const mctx = { settings: s, clients: [] };
  const c = { settings: s, clients: [{ id: 'C1', name: 'x' }], t: (k) => k, escapeHtml: (x) => x, localName: (x) => x.name, jobRef: (o) => o.id,
    fmtPrice: String, today: '2026-12-08', orderToBase: (x, o) => M.orderToBase(x, o, mctx), orderOwedBase: (o) => M.orderOwedBase(o, mctx),
    orderRevenueBase: (o) => M.orderRevenueBase(o, mctx), payStatus: () => 'paid' };
  const L = SD.statementLedger('C1', [job], c, {});
  return { closing: L.closing, lines: L.lines.map((l) => ({ kind: l.kind, amount: l.amount })) };
}

function terms() {
  const customer = { id: 'C', currency: 'KWD', paymentTermsDays: 30 };
  const job = { id: 'J', price: 10, paidAmount: 9.999, paidGross: true, status: 'completed', date: '2026-10-01', clientId: 'C' };
  return { overdue: PT.overdue(job, customer, '2026-12-08', undefined, { currency: 'SAR' }) };
}

function build() {
  const out = {
    about: 'The paths that work out what a job owes, each with the customers (`clients`) and without (`withoutClients`, the bug), #3156/#3159 reviews. The book: a SAR shop (settings.currency SAR), customer C1 in KWD, job J1 with no currency of its own (so KWD), price 1000.345, and V1 (C1, voided, 200 paid) whose 200 is carried onto J1 (lib/order-payment.js carryAfterVoid). portal: lib/portal-refresh.js dueFor on J1 unpaid ({ kind, minor, code }: 800.345 KWD is 800345 fils). lanPayment: lib/lan-rest.js orderPayment adding 800.345 to J1 unpaid (with the customers it settles the job; without, it is rounded to the shop\'s SAR cents, 800.35, and the job reads partial: the carry is not counted). priceEdit: lib/order-edit.js adjustPrice on J1 paid 800.345, the stored status re-derived. statement: lib/shop-documents.js statementLedger for a job paid to under half a minor unit (closes on 0, no adjust line). statementNotFolded: the remainder is NOT folded onto the payment line when the job is not paid by the rule (orderOwedRaw > 0) or the unrounded lines do not net to under half a unit (a real cent over is said as over); the payment line shows the payment as rounded. terms: lib/payment-terms.js overdue with the settings passed in (a KWD job one fils short is overdue). Written by scripts/write-customer-currency-paths-vectors.js.',
    portal: { clients: portal(true), withoutClients: portal(false) },
    lanPayment: { clients: lanPayment(true, 800.345), withoutClients: lanPayment(false, 800.345) },
    priceEdit: { clients: priceEdit(true), withoutClients: priceEdit(false) },
    statement: [
      Object.assign({ name: 'SAR 1059.406 paid 1059.40151: settled; the cent of line rounding rides on the payment line', price: 1059.406, paid: 1059.40151, currency: 'SAR' }, statement(1059.406, 1059.40151, 'SAR')),
      Object.assign({ name: 'JPY 1155.64 due, paid 1155.458: under half a yen short, settled, no adjust line', price: 1155.64, paid: 1155.458, currency: 'JPY' }, statement(1155.64, 1155.458, 'JPY')),
    ],
    // NOT folded (#3164 review): the remainder is said when the job is not paid by the rule, or when
    // the UNROUNDED lines do not already net to under half a unit. The payment line shows the payment.
    statementNotFolded: [
      Object.assign({ name: 'SAR 100 paid 100.01: a real cent paid over is said as over 0.01', price: 100, paid: 100.01, currency: 'SAR' }, statement(100, 100.01, 'SAR')),
      Object.assign({ name: 'SAR 1059.406 paid 1059.4015: 0.0045 still owed (partial), the remainder stays an adjust line', price: 1059.406, paid: 1059.4015, currency: 'SAR' }, statement(1059.406, 1059.4015, 'SAR')),
      Object.assign({ name: 'KWD 10.349 paid 10.345: 4 fils still owed (partial), the payment line is not moved', price: 10.349, paid: 10.345, currency: 'KWD' }, statement(10.349, 10.345, 'KWD')),
    ],
    terms: terms(),
  };
  // The rules, asserted where they are written.
  if (!out.portal.clients || out.portal.clients.code !== 'KWD' || out.portal.clients.minor !== 800345) throw new Error('portal: ' + JSON.stringify(out.portal));
  if (out.lanPayment.clients.status !== 200 || out.lanPayment.clients.paymentStatus !== 'paid') throw new Error('lan: ' + JSON.stringify(out.lanPayment));
  if (out.priceEdit.clients.paymentStatus !== 'paid') throw new Error('edit: ' + JSON.stringify(out.priceEdit));
  for (const s of out.statement) {
    if (s.closing !== 0 || s.lines.some((l) => l.kind === 'adjust')) throw new Error('statement: ' + JSON.stringify(s));
  }
  const pay = (s) => s.lines.find((l) => l.kind === 'payment');
  const [over, partial, fils] = out.statementNotFolded;
  if (!over.lines.some((l) => l.kind === 'over' && l.amount === 0.01) || pay(over).amount !== -100.01) throw new Error('not folded (over): ' + JSON.stringify(over));
  if (!partial.lines.some((l) => l.kind === 'adjust') || pay(partial).amount !== -1059.4) throw new Error('not folded (partial): ' + JSON.stringify(partial));
  if (pay(fils).amount !== -Math.round(10.345 * 100) / 100) throw new Error('not folded (fils): ' + JSON.stringify(fils));
  if (out.terms.overdue !== true) throw new Error('terms');
  return out;
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/customer-currency-paths-vectors.json is not what the rules say: run node scripts/write-customer-currency-paths-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote', path.relative(path.join(__dirname, '..'), OUT));
}
