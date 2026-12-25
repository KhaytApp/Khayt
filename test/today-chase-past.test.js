'use strict';
/**
 * Today's "16 jobs, 5 customers" under Overdue payments opens exactly the n jobs past their payment date (parity with the Mac's Chase).
 * It used to set the Unpaid menu on the jobs list without the filter behind it, and Unpaid is wider
 * than past-due anyway: a job invoiced today owes but is not late. Draws the real Today
 * (renderer/themes/workbench/screens.js) and runs the real jobs-list filter (renderer/logs.js
 * agedFilterIds + getFilteredLogs) over the same shop and the real lib/receivables.js rule.
 * Display only: opening the list sends nothing.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const opened = [];
after(() => { for (const w of opened) w.close(); });

const LIBS = ['lib/tax.js', 'lib/currencies.js', 'lib/business-scope.js', 'lib/content-languages.js',
  'lib/order-status.js', 'lib/payment-plan.js', 'lib/payment-terms.js', 'lib/order-money.js', 'lib/order-payment.js',
  'lib/receivables.js', 'lib/printer-activity.js', 'lib/attention.js', 'lib/inventory-units.js',
  'lib/order-deduction.js', 'lib/quote-followup.js', 'lib/feature-tiers.js', 'lib/nozzle-wear.js', 'lib/dashboard-facts.js', 'lib/job-order.js'];

/** The source of one top-level function, brace-matched. */
function fnSource(src, name) {
  const at = src.indexOf(`\nfunction ${name}(`);
  assert.ok(at >= 0, `${name} is in renderer/logs.js`);
  let i = src.indexOf('{', at); let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) break;
  }
  return src.slice(at + 1, i + 1);
}

const DAY = 86400000;
const ymd = (n) => { const d = new Date(Date.now() + n * DAY); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

const clients = [{ id: 'c1', nameEn: 'Noura' }, { id: 'c2', nameEn: 'Atlas', paymentTermsDays: 30 }];
const orders = [
  // Past its date, nothing paid.
  { id: 'A-late', clientId: 'c1', status: 'completed', date: ymd(-9), price: 1150, paidAmount: 0, paymentStatus: 'unpaid' },
  // Past its date, part paid: late all the same.
  { id: 'B-part', clientId: 'c1', status: 'completed', date: ymd(-4), price: 300, paidAmount: 100, paymentStatus: 'partial' },
  // Past its date and archived: still owed, still counted.
  { id: 'C-arch', clientId: 'c1', status: 'completed', date: ymd(-20), price: 80, paidAmount: 0, paymentStatus: 'unpaid', archived: true },
  // Unpaid but not late: invoiced today, and inside the customer's 30 days.
  { id: 'D-today', clientId: 'c1', status: 'completed', date: ymd(0), price: 50, paidAmount: 0, paymentStatus: 'unpaid' },
  { id: 'E-terms', clientId: 'c2', status: 'completed', date: ymd(-10), price: 70, paidAmount: 0, paymentStatus: 'unpaid' },
  // Neither: paid, and a quote.
  { id: 'F-paid', clientId: 'c1', status: 'completed', date: ymd(-30), price: 90, paidAmount: 90, paymentStatus: 'paid' },
  { id: 'G-quote', clientId: 'c1', status: 'quote', date: ymd(-30), price: 40, paidAmount: 0, paymentStatus: 'unpaid' },
];

function shop() {
  const dom = new JSDOM('<!doctype html><body class="khayt-workbench"><div id="dashboardContent"></div></body>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  for (const f of LIBS) w.eval(read(f));
  w.eval(`var settings = ${JSON.stringify({ currency: 'SAR', mode: 'business', lowStockThreshold: 200, paymentTermsDays: 0 })},
    clients = ${JSON.stringify(clients)}, printLog = ${JSON.stringify(orders)}, machines = [], machineStatusCache = {}, inventory = [];
    var showArchivedOrders = false, logStatusFilter = '', logPayFilter = '', logRangeFilter = 'all', logTagFilter = '',
      logClientFilter = '', logOperatorFilter = '', logSearchTerm = '', logSortCol = 'date', logSortDir = 'desc';`);
  const calls = { pay: [], tab: [] };
  Object.assign(w, {
    t: (k, v) => (v ? `${k}(${Object.keys(v).sort().map((x) => `${x}=${v[x]}`).join(',')})` : k),
    localeTag: () => 'en', localName: (c) => c.nameEn, jobRef: (o) => o.id,
    fmtPrice: (n) => `${n} SAR`, fmtOrderPrice: (n) => String(n),
    escapeHtml: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    operatorCan: () => true, statusToneOf: () => 'wait', switchTab: (tab) => calls.tab.push(tab),
    inRange: () => true, payStatus: (o) => o.paymentStatus,
    showJobsByPayment: (pay) => { calls.pay.push(pay); w.eval(`logPayFilter = ${JSON.stringify(pay)}`); },
  });
  const logs = read('renderer/logs.js');
  w.eval(`${fnSource(logs, 'agedFilterIds')}\n${fnSource(logs, 'agedJobs')}\n${fnSource(logs, 'renderOwedLine')}\n${fnSource(logs, 'getFilteredLogs')}`);
  w.eval(read('renderer/themes/workbench/screens.js'));
  const host = w.document.getElementById('dashboardContent');
  assert.equal(w.KhaytWorkbench.renderDashboard(host), true);
  const listed = () => Array.from(w.eval('getFilteredLogs()'), (o) => o.id).sort();
  return { w, host, calls, listed };
}

test('the line under Overdue payments opens the jobs list on exactly the n jobs past their payment date', () => {
  const s = shop();
  const btn = s.host.querySelector('[data-td="overdue"]');
  assert.equal(btn.textContent, 'dash.overdue_who(customers=dash.customers_n_one(n=1),jobs=dash.pstat_jobs_n_other(n=3))');
  btn.click();
  assert.deepEqual(s.calls.pay, ['past_payment']);
  assert.deepEqual(s.listed(), ['A-late', 'B-part', 'C-arch'], 'the same three, archived one included; not the unpaid ones still inside their terms');
});

test('Who owes me opens Owes: every job with money still owed, part paid and archived included', () => {
  const s = shop();
  s.host.querySelector('[data-td="who-owes"]').click();
  assert.deepEqual(s.calls.pay, ['owes']);
  assert.deepEqual(s.listed(), ['A-late', 'B-part', 'C-arch', 'D-today', 'E-terms'],
    'late or not; never the paid job or the quote, and never dropping the part-paid one');
});

test('Unpaid stays the job\'s pay status, and hides archived jobs as before', () => {
  const s = shop();
  s.w.eval("logPayFilter = 'unpaid'");
  assert.deepEqual(s.listed(), ['A-late', 'D-today', 'E-terms', 'G-quote']);
});

test('both filters are in the jobs-list menu, in every language, and opening it clears the other filters first', () => {
  const html = read('renderer/index.html');
  assert.match(html, /<option value="owes" data-i18n="log\.owes">Owes<\/option>/);
  assert.match(html, /<option value="past_payment" data-i18n="log\.past_payment_date">Past payment date<\/option>/);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const src = read(`renderer/locales/${lang}.js`);
    assert.match(src, /"log\.past_payment_date": "[^"]+"/, lang);
    assert.match(src, /"log\.owes": "[^"]+"/, lang);
  }
  const fn = fnSource(read('renderer/logs.js'), 'showJobsByPayment');
  assert.ok(fn.indexOf('clearLogFilters()') < fn.indexOf('logPayFilter = pay'), 'a search or range left over cannot hide a late job');
});

test('over that list stands everything owed, and how much of it is overdue; on no other list', () => {
  const s = shop();
  s.w.document.body.insertAdjacentHTML('beforeend', '<p id="logOwedLine" hidden></p>');
  s.w.eval('var $ = (q) => document.querySelector(q);');
  const line = s.w.document.getElementById('logOwedLine');
  for (const pay of ['owes', 'past_payment']) {
    s.w.eval(`logPayFilter = '${pay}'; renderOwedLine();`);
    assert.equal(line.hidden, false);
    // 1150 + 200 + 80 overdue, with 50 and 70 still inside their terms.
    assert.equal(line.textContent, 'log.owed_line(overdue=1430 SAR,total=1550 SAR)');
  }
  s.w.eval("logPayFilter = 'unpaid'; renderOwedLine();");
  assert.equal(line.hidden, true);
  s.w.eval("logPayFilter = 'owes'; operatorCan = () => false; renderOwedLine();");
  assert.equal(line.hidden, true, 'a profile that may not see the money');
});
