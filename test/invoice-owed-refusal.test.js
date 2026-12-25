'use strict';
/**
 * A PHONE JOB STILL WAITING FOR ITS NUMBER IS NOT INVOICED ON THE DESKTOP (Fable, #3493 review).
 *
 * A job a phone made offline carries `numberOwed: "<computer id>"`; only that computer numbers it
 * (lib/order-new.js owedTo / invoiceNumberOwed). Reaching this computer through the cloud first, it
 * used to print, save as PDF, go out on WhatsApp, reach ZATCA and get a pay-later link under its long
 * id. The Mac refuses (Shop+Jobs.swift invoiceNumbering `.notIssued`, "mac.invoice_not_issued"), and
 * now so does renderer/invoicing.js, in the Mac's words.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const invoicing = read('renderer/invoicing.js');
const integrations = read('renderer/integrations.js');
const N = require('../lib/order-new.js');

function fnSrc(src, head) {
  const at = src.indexOf(head);
  assert.ok(at >= 0, `${head} is defined`);
  return src.slice(at, src.indexOf('\n}\n', at) + 3);
}

const MINE = 'pc-this';
const OTHER = 'pc-other';

/** The two helpers, real, over a book; `ensure` is main's answer to one job. */
function helpers({ log, ensure }) {
  const ctx = {
    printLog: log, settings: { quotePrefix: 'QUO' }, toasts: [], asked: [],
    t: (k) => k,
    toast: (k, kind) => { ctx.toasts.push([k, kind]); },
    OrderNew: () => N,
    ensureNumberOnDisk: async (id) => { ctx.asked.push(id); return ensure(id); },
  };
  vm.runInNewContext(fnSrc(invoicing, 'function invoiceWaitsForNumber(')
    + fnSrc(invoicing, 'async function refuseInvoiceWithoutNumber(')
    + '\nthis.invoiceWaitsForNumber = invoiceWaitsForNumber; this.refuseInvoiceWithoutNumber = refuseInvoiceWithoutNumber;', ctx);
  return ctx;
}

test('a job owed by another computer is refused, in the Mac\'s words, after main is asked', async () => {
  const job = { id: 'P-7f3a9c', status: 'pending', numberOwed: OTHER, price: 100 };
  const ctx = helpers({ log: [job], ensure: async () => ({ number: null, fields: {} }) });
  assert.equal(await ctx.refuseInvoiceWithoutNumber(job), true);
  assert.deepEqual(ctx.asked, ['P-7f3a9c'], 'main is asked first, as the Mac asks issueInvoiceNumberIfOwed');
  assert.deepEqual(ctx.toasts, [['inv.not_issued', 'warning']]);
  ctx.toasts.length = 0;
  assert.equal(await ctx.refuseInvoiceWithoutNumber(job, { quiet: true }), true);
  assert.deepEqual(ctx.toasts, [], 'quiet: refused without a word (the client export says it once)');
});

test('main failing to answer leaves the job refused, never printed', async () => {
  const job = { id: 'P-1', status: 'completed', numberOwed: OTHER };
  const ctx = helpers({ log: [job], ensure: async () => { throw new Error('numbers_failed'); } });
  assert.equal(await ctx.refuseInvoiceWithoutNumber(job), true);
});

test('a job this computer numbers on asking is printed under its new number', async () => {
  const job = { id: 'P-2', status: 'completed', numberOwed: MINE };
  const ctx = helpers({
    log: [job],
    ensure: async () => { job.invoiceNumber = 'INV-2026-0042'; job.invoiceNum = 'INV-2026-0042'; delete job.numberOwed; return { number: 'INV-2026-0042' }; },
  });
  assert.equal(await ctx.refuseInvoiceWithoutNumber(job), false);
  assert.deepEqual(ctx.toasts, []);
});

test('every other job is left alone, and main is not asked', async () => {
  const jobs = [
    { id: 'J-1', status: 'completed' },                                                  // a plain job: its id is its number
    { id: 'J-2', status: 'completed', numberOwed: OTHER, invoiceNumber: 'INV-1' },       // numbered already
    { id: 'J-3', status: 'cancelled', numberOwed: OTHER },                               // cancelled
    { id: 'J-4', status: 'quote', numberOwed: OTHER },                                   // still a quote
    { id: 'J-5', status: 'completed', numberOwed: 'not an id!' },                        // not a computer id
    { id: 'QUO-9', status: 'completed' },                                                // a quote moved on: not this rule
  ];
  const ctx = helpers({ log: jobs, ensure: async () => assert.fail('main asked') });
  for (const j of jobs) assert.equal(await ctx.refuseInvoiceWithoutNumber(j), false, j.id);
  assert.deepEqual(ctx.asked, []);
  assert.deepEqual(ctx.toasts, []);
});

test('the refusal is exactly owedTo != null && invoiceNumberOwed, as Dev Hub set it', () => {
  const ctx = helpers({ log: [], ensure: async () => null });
  const cases = [
    { id: 'A', status: 'pending', numberOwed: OTHER },
    { id: 'B', status: 'pending', numberOwed: MINE, invoiceNum: 'X' },
    { id: 'QUO-1', status: 'pending' },
    { id: 'C', status: 'printing', numberOwed: OTHER, quoteAcceptedAt: '2026-12-01' },
    { id: 'D', status: 'quote', numberOwed: OTHER },
  ];
  for (const o of cases) {
    assert.equal(ctx.invoiceWaitsForNumber(o), N.owedTo(o) != null && N.invoiceNumberOwed(o, ctx.settings), o.id);
  }
});

/** renderInvoiceForOrder, real, up to the point a refusal returns. */
function renderer(refused) {
  const area = { innerHTML: '<p>the last invoice drawn</p>' };
  const ctx = {
    calls: [], area,
    document: { querySelector: (s) => (s === '#invoice-print-area' ? area : null) },
    refuseInvoiceWithoutNumber: async (o, opts) => { ctx.calls.push([o.id, opts]); return refused; },
    refuseWithoutPrice: () => false, storeLetsAsk: async () => true, // its own rule: test/price-to-set.test.js
    settings: {},
    InvoiceDocument: () => { throw new Error('drawn'); },
    KhaytTax: { profileFromSettings: () => { throw new Error('drawn'); } },
  };
  vm.runInNewContext(fnSrc(invoicing, 'async function renderInvoiceForOrder(') + '\nthis.render = renderInvoiceForOrder;', ctx);
  return ctx;
}

test('refused, nothing is drawn: the print area is emptied and false is returned', async () => {
  const ctx = renderer(true);
  assert.equal(await ctx.render({ id: 'P-1' }), false);
  assert.equal(ctx.area.innerHTML, '', 'no earlier invoice is left to print or save in its place');
  assert.equal(JSON.stringify(ctx.calls), JSON.stringify([['P-1', { quiet: false }]]));
  const quiet = renderer(true);
  await quiet.render({ id: 'P-1' }, { quiet: true });
  assert.equal(JSON.stringify(quiet.calls), JSON.stringify([['P-1', { quiet: true }]]));
});

test('allowed, it goes on to draw; a proforma is never asked (it is not a tax invoice)', async () => {
  const ok = renderer(false);
  await assert.rejects(ok.render({ id: 'J' }), /drawn/);
  const pro = renderer(true);
  await assert.rejects(pro.render({ id: 'P-1' }, { proforma: true }), /drawn/);
  assert.deepEqual(pro.calls, [], 'a proforma prints the job id by design and has no ZATCA QR');
});

/** The callers, real, with a render that refuses. */
function callers() {
  const ctx = {
    exported: [], shared: [], printed: 0, toasts: [], shared_marks: 0,
    printLog: [{ id: 'P-1', clientId: 'c1', price: 10 }],
    clients: [{ id: 'c1', phone: '+966500000000' }],
    renderInvoiceForOrder: async () => false,
    document: { querySelector: () => null },
    window: {
      hubAPI: {
        exportPDF: async (a) => { ctx.exported.push(a); return '/x.pdf'; },
        shareWhatsApp: async (a) => { ctx.shared.push(a); },
        openPath: async () => {},
      },
      print: () => { ctx.printed++; },
    },
    setTimeout: (f) => f(),
    t: (k) => k, toast: (k) => ctx.toasts.push(k),
    markQuoteShared: () => { ctx.shared_marks++; },
    jobRef: (o) => o.id, localName: () => 'n', fmtMoney: String,
    KhaytShopDocuments: { invoicesToExport: () => ctx.printLog },
    KhaytOrderStatus: { isFinished: () => true },
    console,
  };
  ctx.$ = () => ({ innerHTML: '' });
  vm.runInNewContext(['async function exportInvoicePDF(', 'async function shareInvoiceWhatsApp(', 'async function generateInvoice(', 'async function exportClientInvoices(']
    .map((h) => fnSrc(invoicing, h)).join('\n')
    + '\nObject.assign(this, { exportInvoicePDF, shareInvoiceWhatsApp, generateInvoice, exportClientInvoices });', ctx);
  return ctx;
}

test('refused, no PDF is saved, nothing is shared on WhatsApp and nothing is printed', async () => {
  const ctx = callers();
  assert.equal(await ctx.exportInvoicePDF('P-1'), null);
  await ctx.shareInvoiceWhatsApp('P-1');
  await ctx.generateInvoice('P-1');
  assert.deepEqual(ctx.exported, []);
  assert.deepEqual(ctx.shared, []);
  assert.equal(ctx.printed, 0);
  assert.equal(ctx.shared_marks, 0, 'a refused invoice is not marked as sent');
});

test('the client\'s invoice export names a refused job among those not exported', async () => {
  const ctx = callers();
  await ctx.exportClientInvoices('c1');
  assert.deepEqual(ctx.exported, []);
  assert.ok(ctx.toasts.some((k) => String(k).includes('cl.invoices_exported_partial')), ctx.toasts.join());
});

test('ZATCA is never sent a phone job still waiting for its number', async () => {
  const ctx = {
    printLog: [{ id: 'P-1', status: 'completed', numberOwed: OTHER }],
    invoiceWaitsForNumber: (o) => N.owedTo(o) != null && N.invoiceNumberOwed(o, {}),
    zatcaPhase2Ready: () => assert.fail('asked past the refusal'),
  };
  vm.runInNewContext(fnSrc(invoicing, 'async function submitOrderToZatca(') + '\nthis.submit = submitOrderToZatca;', ctx);
  assert.deepEqual({ ...(await ctx.submit('P-1')) }, { ok: false, error: 'Invoice number not issued yet' });
});

test('nor a job whose price is still to be set, and nobody is told it failed', async () => {
  const F = require('../lib/part-from-print-file.js');
  const ctx = {
    printLog: [{ id: 'J', status: 'completed', project: 'Lamp', priceToSet: true, parts: [] }],
    invoiceWaitsForNumber: () => false, KhaytPartFromPrintFile: F, jobRef: (o) => o.id, t: (k) => k,
    ZatcaSubmit: () => ({ ZATCA_SENDING: true }),
    zatcaPhase2Ready: () => assert.fail('asked past the refusal'),
  };
  vm.runInNewContext(['async function submitOrderToZatca(', 'function refuseWithoutPrice(', 'function priceNeededText('].map((n) => fnSrc(invoicing, n)).join('\n') + '\nthis.submit = submitOrderToZatca;', ctx);
  assert.deepEqual({ ...(await ctx.submit('J')) }, { ok: false, skipped: true, error: 'job.price_to_set_bare' });
});

test('no pay-later link is made for it: the link\'s reference would be the long id', async () => {
  const ctx = {
    printLog: [{ id: 'P-1', status: 'completed', numberOwed: OTHER }],
    refuseInvoiceWithoutNumber: async () => true,
    clients: [], t: (k) => k, toast: () => {},
    KhaytBnplRequests: { checkoutArgs: () => assert.fail('a link was priced') },
  };
  vm.runInNewContext(fnSrc(integrations, 'async function openBnplModal(') + '\nthis.open = openBnplModal;', ctx);
  assert.equal(await ctx.open('P-1'), undefined);
});

test('the pay-later check reaches it: invoicing.js publishes refuseInvoiceWithoutNumber', () => {
  const api = invoicing.slice(invoicing.lastIndexOf('const api = {'), invoicing.indexOf('Object.assign(global, api);'));
  assert.match(api, /\n\s*refuseInvoiceWithoutNumber,\n/);
});

test('the words are the Mac\'s, in all nine languages', () => {
  const swift = read('mac/KhaytCore/Sources/KhaytApp/Words.swift');
  const m = swift.match(/"mac\.invoice_not_issued":\s*\["en":\s*"([^"]+)",\s*"ar":\s*"([^"]+)"\]/);
  assert.ok(m, 'Words.swift has mac.invoice_not_issued');
  const mac = { en: m[1], ar: m[2] };
  for (const l of ['de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    mac[l] = JSON.parse(read(`mac/KhaytCore/Sources/KhaytApp/Resources/mac-words-${l}.json`))['mac.invoice_not_issued'];
  }
  for (const [l, want] of Object.entries(mac)) {
    const hit = read(`renderer/locales/${l}.js`).match(/^\s*"inv\.not_issued":\s*("(?:[^"\\]|\\.)*"),$/m);
    assert.ok(hit, `${l} has inv.not_issued`);
    assert.equal(JSON.parse(hit[1]), want, l);
  }
});
