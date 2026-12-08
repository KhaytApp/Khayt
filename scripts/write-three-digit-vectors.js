#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for money worked to a job's own digits (#3122: lib/tax.js computeTax at the profile's
 * `digits`, profileForOrder / liveProfileForOrder / orderDigits; lib/invoice-document.js stampInvoiceTax
 * writing `digits`; lib/invoice-reversal.js notes at the invoice's digits; lib/order-money.js and
 * lib/order-payment.js cashDue rounding at them). The contract the Mac and the iPhone replay.
 *
 * Each story is one job: its currency, its frozen `moneyDigits` (or none: a job from before #3122),
 * how it was issued (stamped now, stamped before #3122 without `digits`, or not numbered), its tax, its
 * credit notes in order (stamped in the invoice's tax, or unstamped as an older app wrote them), and
 * what was paid. The generator replays it invoice → notes → journal → VAT return → owed, and refuses
 * the file unless, for every story:
 *   - the invoice is lib/tax.js computeTax at the story's digits;
 *   - a FULL credit's notes add up to the invoice's net, VAT and total exactly, the journal leaves
 *     nothing on Revenue, VAT Payable or Accounts Receivable, the VAT return on what is left is zero,
 *     and nothing is owed;
 *   - with stamped notes only, the VAT return on what is left is the invoice's VAT less the notes'.
 *
 *   node scripts/write-three-digit-vectors.js          write test/fixtures/three-digit-vectors.json
 *   node scripts/write-three-digit-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
const T = require('../lib/tax.js');
require('../lib/currencies.js');
const D = require('../lib/invoice-document.js');
const R = require('../lib/invoice-reversal.js');
const M = require('../lib/order-money.js');
const P = require('../lib/order-payment.js');
const J = require('../lib/journal-rows.js');
const VR = require('../lib/vat-return.js');
const L = require('../lib/lan-rest.js');
const PO = require('../lib/portal-owner.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'three-digit-vectors.json');
const tax = (percent, mode) => ({ name: 'VAT', mode: mode || 'inclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent }] });
const shop = (t) => ({ bizEn: 'Al-Athar 3D Print Studio', vat: '300000000000003', currency: 'BHD', tax: t });

const CASES = [
  { name: 'BHD, a job created after #3122 (moneyDigits 3), 10% included: invoiced at the fils, then credited in two stamped notes',
    currency: 'BHD', moneyDigits: 3, issue: 'stamp', price: 12.345, tax: tax(10), notes: [{ amount: 5 }, { rest: true }],
    digits: 3, invoice: { net: 11.223, vat: 1.122, total: 12.345 } },
  { name: 'OMR, created after #3122, 5% on top: a partial note, then the rest',
    currency: 'OMR', moneyDigits: 3, issue: 'stamp', price: 12.345, tax: tax(5, 'exclusive'), notes: [{ amount: 4.321 }, { rest: true }],
    digits: 3, invoice: { net: 12.345, vat: 0.617, total: 12.962 } },
  { name: 'BHD at the fils, a partial stamped note only: the VAT return on what is left is the invoice\'s VAT less the note\'s',
    currency: 'BHD', moneyDigits: 3, issue: 'stamp', price: 7.777, tax: tax(10), notes: [{ amount: 1.111 }],
    digits: 3, invoice: { net: 7.07, vat: 0.707, total: 7.777 } },
  { name: 'BHD at the fils: a note an older app wrote (unstamped), then a stamped one for the rest, closes exactly',
    currency: 'BHD', moneyDigits: 3, issue: 'stamp', price: 12.345, tax: tax(10), notes: [{ amount: 1.234, unstamped: true }, { rest: true }],
    digits: 3, invoice: { net: 11.223, vat: 1.122, total: 12.345 } },
  { name: 'JOD at the fils, 16% included, one note for the whole job',
    currency: 'JOD', moneyDigits: 3, issue: 'stamp', price: 7.777, tax: tax(16), notes: [{ rest: true }],
    digits: 3, invoice: { net: 6.704, vat: 1.073, total: 7.777 } },
  { name: 'BHD issued BEFORE #3122 (a stamp without digits): stays at two, as printed and filed (VAT 0.91, not 0.909)',
    currency: 'BHD', issue: 'oldStamp', price: 10, tax: tax(10), notes: [{ rest: true }],
    digits: 2, invoice: { net: 9.09, vat: 0.91, total: 10 } },
  { name: 'BHD, a quote from before #3122 part-paid at two (no moneyDigits, not numbered): stays at two, so 12.96 paid settles it',
    currency: 'BHD', issue: 'none', price: 12.345, tax: tax(5, 'exclusive'), paid: 12.96, notes: [],
    digits: 2, invoice: { net: 12.35, vat: 0.61, total: 12.96 }, owed: 0 },
  { name: 'BHD, a proforma sent before #3122 (no moneyDigits, not numbered): stays at two',
    currency: 'BHD', issue: 'none', price: 12.345, tax: tax(5, 'exclusive'), notes: [],
    digits: 2, invoice: { net: 12.35, vat: 0.61, total: 12.96 }, owed: 12.96 },
  { name: 'BHD, a new quote (moneyDigits 3, not numbered): worked to the fils, 12.962 owed',
    currency: 'BHD', moneyDigits: 3, issue: 'none', price: 12.345, tax: tax(5, 'exclusive'), notes: [],
    digits: 3, invoice: { net: 12.345, vat: 0.617, total: 12.962 }, owed: 12.962 },
  { name: 'JPY: never fewer than two (this only raises to three)',
    currency: 'JPY', issue: 'stamp', price: 1005, tax: tax(10), notes: [{ rest: true }],
    digits: 2, invoice: { net: 913.64, vat: 91.36, total: 1005 } },
  { name: 'SAR: two, as always',
    currency: 'SAR', issue: 'stamp', price: 980, tax: tax(15), notes: [{ amount: 333.33 }, { rest: true }],
    digits: 2, invoice: { net: 852.17, vat: 127.83, total: 980 } },
];

const roundTo = (x, d) => Math.round((x + Number.EPSILON) * Math.pow(10, d)) / Math.pow(10, d);

function run(c) {
  const settings = shop(c.tax);
  const order = { id: 'J1', jobNumber: 'J1', price: c.price, currency: c.currency, status: 'completed', date: '2026-12-01' };
  if (c.moneyDigits) order.moneyDigits = c.moneyDigits;
  if (c.issue !== 'none') {
    order.invoiceNumber = 'INV-2026-0001';
    order.invoiceNum = 'INV-2026-0001';
    D.stampInvoiceTax(order, settings);
    if (c.issue === 'oldStamp') delete order.invoiceTax.digits;   // as a stamp written before #3122 reads
  }
  const profile = T.profileForOrder(order, settings);
  const digits = T.orderDigits(order, settings);
  if (digits !== c.digits) throw new Error(`${c.name}: digits ${digits}, the case is for ${c.digits}`);
  // Never from the reading computer's settings: a SAR-set computer reads the same digits.
  if (T.orderDigits(order, Object.assign({}, settings, { currency: 'SAR' })) !== digits) throw new Error(`${c.name}: the digits follow the reader's settings`);
  const ct = T.computeTax(c.price, profile);
  const invoice = { net: ct.subtotal, vat: ct.taxTotal, total: ct.total };
  if (JSON.stringify(invoice) !== JSON.stringify(c.invoice)) throw new Error(`${c.name}: invoice ${JSON.stringify(invoice)}, the case is for ${JSON.stringify(c.invoice)}`);
  // The reprint: the issued settings' profile works to the same digits.
  if (c.issue !== 'none') {
    const re = T.computeTax(c.price, T.profileFromSettings(D.issuedSettings(order, settings)));
    if (c.issue === 'stamp' && (re.taxTotal !== ct.taxTotal || re.total !== ct.total)) throw new Error(`${c.name}: the reprint says ${re.taxTotal}/${re.total}`);
  }
  // The notes, in order.
  c.notes.forEach((n, i) => {
    const room = R.creditRoom(order, digits);
    const amount = n.rest ? room : n.amount;
    if (n.unstamped) {
      if (!Array.isArray(order.creditNotes)) order.creditNotes = [];
      order.creditNotes.push({ id: 'n' + i, number: 'CN-2026-000' + (i + 1), amount, issuedAt: '2026-12-0' + (i + 2) + 'T10:00:00Z' });
      return;
    }
    const r = R.creditNote(order, { amount, now: '2026-12-0' + (i + 2) + 'T10:00:00Z', id: 'n' + i, number: 'CN-2026-000' + (i + 1), tax: profile });
    if (!r.ok) throw new Error(`${c.name}: note ${i} refused (${r.error})`);
  });
  const notes = (order.creditNotes || []).map((n) => {
    const f = R.creditNoteFigures(order, n, profile);
    return { amount: n.amount, stamped: !!n.vat, net: f.net, vat: f.vat, total: f.total };
  });
  const credited = roundTo(notes.reduce((s, n) => s + n.amount, 0), digits);
  const full = credited >= c.price;
  if (full) {
    for (const k of ['net', 'vat', 'total']) {
      const sum = roundTo(notes.reduce((s, n) => s + n[k], 0), digits);
      if (sum !== invoice[k]) throw new Error(`${c.name}: the notes' ${k} ${sum}, the invoice's ${invoice[k]}`);
    }
  }
  // The journal, in the job's currency.
  const rows = J.journalRowsFor(order, { orders: [order], currency: c.currency,
    net: (p) => { const t = T.computeTax(p, profile); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; } });
  const bal = (acct) => roundTo(rows.filter((x) => x[4] === acct && (x[2] === 'Invoice' || x[2] === 'Credit Note'))
    .reduce((s, x) => s + (+x[5] || 0) - (+x[6] || 0), 0), 3) + 0;
  const journal = { revenue: bal('Revenue'), vat: bal('VAT Payable'), receivable: bal('Accounts Receivable') };
  if (full && (journal.revenue || journal.vat || journal.receivable)) throw new Error(`${c.name}: a full credit leaves ${JSON.stringify(journal)}`);
  // The VAT return on what is left of the price.
  const left = Math.max(0, roundTo(c.price - credited, digits));
  const ret = VR.boxes([order], [], { settings, from: '2026-12-01', to: '2026-12-31', revenueOf: () => left });
  const vatReturn = roundTo(ret.box3, digits) + 0;
  if (full && vatReturn !== 0) throw new Error(`${c.name}: the VAT return on a full credit says ${vatReturn}`);
  if (notes.length && notes.every((n) => n.stamped)) {
    const want = roundTo(invoice.vat - notes.reduce((s, n) => s + n.vat, 0), digits) + 0;
    if (vatReturn !== want) throw new Error(`${c.name}: the VAT return on what is left says ${vatReturn}, the invoice less the notes ${want}`);
  }
  // What is owed.
  if (c.paid) { order.paidAmount = c.paid; order.paidGross = true; }
  // What is still owed: the cash the job asks for (cashDue, at its digits), less what was paid.
  const owed = roundTo(Math.max(0, P.cashDue(order, { settings, orders: [order] }).cash - (+order.paidAmount || 0)), digits) + 0;
  if (full && owed !== 0) throw new Error(`${c.name}: ${owed} still owed after a full credit`);
  if (c.owed !== undefined && owed !== c.owed) throw new Error(`${c.name}: owed ${owed}, the case is for ${c.owed}`);
  // What the PAPER prints (#3136 review: lib/tax.js formatAt at the job's digits), for every host's
  // invoice, credit note and statement to match: the books and the paper say the same fils.
  const paper = { net: T.formatAt(invoice.net, digits), vat: T.formatAt(invoice.vat, digits), total: T.formatAt(invoice.total, digits),
    notes: notes.map((n) => T.formatAt(n.total, digits)), owed: T.formatAt(owed, digits) };
  return { stamp: order.invoiceTax || null, digits, invoice, notes, journal, vatReturn, owed, paper };
}

// EVERY WAY A FULL PAYMENT IS RECORDED (#3122, Dev Hub): the desktop sheet in cash and by card
// (lib/order-payment.js recordPayment), the LAN manager payment (lib/lan-rest.js orderPayment) and the
// customer's portal (lib/portal-owner.js recordPortalPayment). Each pays the whole of a job worked to the
// fils, and must leave nothing owed, the job paid, and a payment log that says the very amount paid
// (lib/order-payment.js paymentLogFor adds up), so the receipt and the statement print it. A job from
// before #3122 paid at two settles as it always did.
const PAY_CASES = [
  { name: 'cash on the desktop sheet', path: 'sheet', method: 'cash' },
  { name: 'card on the desktop sheet', path: 'sheet', method: 'card' },
  { name: 'a manager over the LAN', path: 'lan' },
  { name: 'the customer on the portal', path: 'portal' },
  { name: 'a job from before #3122 (two digits), cash on the sheet', path: 'sheet', method: 'cash', old: true },
];

function payRun(c) {
  const settings = shop(tax(5, 'exclusive'));
  const order = { id: 'J1', jobNumber: 'J1', price: 12.345, currency: 'BHD', status: 'completed', date: '2026-12-01',
    invoiceNumber: 'INV-2026-0001', invoiceNum: 'INV-2026-0001', paidAmount: 0 };
  if (!c.old) order.moneyDigits = 3;
  D.stampInvoiceTax(order, settings);
  const digits = T.orderDigits(order, settings);
  const due = P.cashDue(order, { settings, orders: [order] }).cash;
  let job = order;
  if (c.path === 'sheet') {
    const r = P.recordPayment(job, { amount: due, method: c.method, paidAt: '2026-12-07' }, { settings, today: '2026-12-07', orders: [job] }) || {};
    if (r.refused) throw new Error(`${c.name}: refused (${r.refused})`);
  } else if (c.path === 'lan') {
    const r = L.orderPayment({ settings, printLog: [job] }, 'J1', { amount: due, method: 'cash' }, { now: '2026-12-07T10:00:00Z', today: '2026-12-07' });
    if (r.status !== 200) throw new Error(`${c.name}: ${r.status} ${JSON.stringify(r.body)}`);
    job = r.store.printLog[0];
  } else {
    const items = [{ token: 'pub1', payment: { status: 'paid', amount: due, currency: 'BHD', id: 'pay_1', paidAt: '2026-12-07T10:00:00Z' } }];
    const r = PO.recordPortalPayment(items, 'pub1', job, { settings, clients: [], orders: [job], today: '2026-12-07' });
    if (r.outcome !== 'recorded') throw new Error(`${c.name}: ${r.outcome}`);
  }
  const owed = roundTo(Math.max(0, P.cashDue(job, { settings, orders: [job] }).cash - (+job.paidAmount || 0)), digits) + 0;
  const log = P.paymentLogFor(job);
  if (owed !== 0) throw new Error(`${c.name}: ${owed} still owed`);
  if (job.paymentStatus !== 'paid') throw new Error(`${c.name}: status ${job.paymentStatus}`);
  if (!log || log.length !== 1 || log[0].amount !== due) throw new Error(`${c.name}: the log says ${JSON.stringify(log)}, ${due} was paid`);
  return { digits, due, paid: job.paidAmount, owed, status: job.paymentStatus, logged: log.map((e) => e.amount) };
}

// A MILESTONE PROFORMA (#3136 re-review): one part of a job asked for on its own, split in the job's live
// tax at its frozen digits (lib/tax.js liveProfileForOrder), printed by lib/invoice-document.js invoiceHtml.
// The page's rows must be that split, and its total the pay QR's amount (renderer/invoicing.js).
const MS_CASES = [
  { name: 'BHD, a new job (moneyDigits 3), 10% on top: the 50% milestone of 144.631 is 72.316 + 7.232 = 79.548', currency: 'BHD', moneyDigits: 3, mode: 'exclusive', price: 144.631, amount: 72.316 },
  { name: 'BHD, a new job, 10% included: 72.316 with 6.574 in it', currency: 'BHD', moneyDigits: 3, mode: 'inclusive', price: 144.631, amount: 72.316 },
  { name: 'BHD, a job from before #3122 (no moneyDigits): at two, as always', currency: 'BHD', mode: 'exclusive', price: 144.631, amount: 72.316 },
  { name: 'SAR, 15% on top: at two', currency: 'SAR', mode: 'exclusive', price: 1000, amount: 333.33, percent: 15 },
];

function msRun(c) {
  const CUR = require('../lib/currencies.js').CURRENCIES;
  require('../lib/invoice-language.js');
  require('../lib/content-languages.js');
  const settings = { bizEn: 'S', vat: '300000000000003', currency: c.currency,
    tax: { name: 'VAT', mode: c.mode, registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: c.percent || 10 }] } };
  const order = Object.assign({ id: 'J1', jobNumber: 'J1', project: 'P', price: c.price, status: 'pending', date: '2026-11-10', parts: [] },
    c.moneyDigits ? { moneyDigits: c.moneyDigits } : {});
  const digits = c.moneyDigits === 3 ? 3 : 2;
  const t = T.computeTax(c.amount, T.liveProfileForOrder(order, settings));
  const paper = { line: T.formatAt(c.amount, digits), vat: T.formatAt(t.taxTotal, digits), total: T.formatAt(t.total, digits) };
  const ms = { label: 'Deposit', percentage: 50, amount: c.amount, total: c.price };
  const h = D.invoiceHtml(order, { settings, clients: [], CURRENCIES: CUR, fmtMoney: (n) => T.formatAt(n, digits), proforma: true, milestone: ms,
    total: '0', vatAmount: '0', subtotal: '0', subtotalShown: '0', vatRate: c.percent || 10 });
  const html = typeof h === 'string' ? h : (h.html || '');
  const rows = [...html.matchAll(/<span class="v">\s*([^<]*)/g)].map((x) => x[1].trim());
  for (const want of [paper.vat, paper.total]) {
    if (!rows.some((r) => r === want || r.startsWith(want + ' '))) throw new Error(`${c.name}: the page does not print ${want} (${JSON.stringify(rows)})`);
  }
  if (Math.abs(T.roundTo(t.subtotal + t.taxTotal, digits) - t.total) > 1e-9) throw new Error(`${c.name}: the rows do not add up`);
  return { digits, paper };
}

function build() {
  return {
    about: 'lib/tax.js computeTax at the job\'s digits (#3122). A job\'s digits come from the JOB alone: its stamp\'s `digits` (3, or none: two), else its frozen `moneyDigits` (3, or none: two); never the reading computer\'s settings. `issue`: "stamp" (numbered and stamped now, lib/invoice-document.js stampInvoiceTax, which writes `digits: 3` from `moneyDigits`), "oldStamp" (a stamp from before #3122: no `digits`), "none" (not numbered). `notes` are issued in order in the invoice\'s tax (`stamped`), or written unstamped as an older app did; `rest` is the room left. Replayed invoice → notes → journal (in the job\'s currency) → VAT return (lib/vat-return.js boxes, on what is left of the price) → owed (lib/order-payment.js cashDue.cash less what was paid); a full credit leaves nothing anywhere. `paper` is what every printed paper and page says for the job (lib/tax.js formatAt at its digits). `payments`: a BHD job (12.345 + 5% on top) paid in full by each way a payment is recorded (the desktop sheet in cash or by card, a LAN manager, the portal): nothing owed, paid, and the payment log says the amount paid. `milestones`: a milestone proforma\'s line, VAT and total as its page prints them (the job\'s live tax at its frozen digits), which is also the desktop pay QR\'s amount. Written by scripts/write-three-digit-vectors.js.',
    vectors: CASES.map((c) => {
      const out = run(c);
      return { name: c.name, currency: c.currency, moneyDigits: c.moneyDigits || null, issue: c.issue, price: c.price, tax: c.tax,
        paid: c.paid || 0, stamp: out.stamp, digits: out.digits, invoice: out.invoice, notes: out.notes,
        journal: out.journal, vatReturn: out.vatReturn, owed: out.owed, paper: out.paper };
    }),
    payments: PAY_CASES.map((c) => Object.assign({ name: c.name, path: c.path, method: c.method || null, moneyDigits: c.old ? null : 3 }, payRun(c))),
    milestones: MS_CASES.map((c) => Object.assign({ name: c.name, currency: c.currency, moneyDigits: c.moneyDigits || null, mode: c.mode,
      percent: c.percent || 10, price: c.price, amount: c.amount }, msRun(c))),
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/three-digit-vectors.json is not what the rule says: run node scripts/write-three-digit-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote', path.relative(path.join(__dirname, '..'), OUT));
}
