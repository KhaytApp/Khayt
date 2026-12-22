'use strict';
/**
 * Today, the standing layout (C3, Figma 7Iqw0GcrLLRW7CLDEhTa1P page 299:151 frames D–F, approved by
 * Turki on Dec 14): the greeting and Needs attention; Money beside Machines; Today's work beside
 * Due this week. Drives the real renderer/themes/workbench/screens.js (the Khayt theme's Today)
 * over the real lib/ rules in a DOM. Nothing here decides money: "past its payment date" is
 * receivables.aged (the rule held to overdue-invoices-vectors.json) and a late JOB is attention.js,
 * which says delivery, never payment.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const opened = [];
after(() => { for (const w of opened) w.close(); });

const LIBS = ['lib/tax.js', 'lib/currencies.js', 'lib/business-scope.js', 'lib/content-languages.js',
  'lib/order-status.js', 'lib/payment-plan.js', 'lib/payment-terms.js', 'lib/order-money.js', 'lib/order-payment.js',
  'lib/receivables.js', 'lib/printer-activity.js', 'lib/attention.js', 'lib/inventory-units.js',
  'lib/order-deduction.js', 'lib/quote-followup.js', 'lib/feature-tiers.js', 'lib/nozzle-wear.js', 'lib/dashboard-facts.js'];

const EN = (() => {
  const ctx = { globalThis: {} };
  vm.runInNewContext(read('renderer/locales/en.js'), ctx);
  return ctx.globalThis.KhaytLocales.en;
})();

const DAY = 86400000;
const ymd = (n) => { const d = new Date(Date.now() + n * DAY); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

/** Draw Today for one shop; returns the host and what its buttons did. */
function today({ orders = [], machines = [], cache = {}, inventory = [], clients = [], mode = 'business', canEdit = true } = {}) {
  const dom = new JSDOM('<!doctype html><body class="khayt-workbench"><div id="dashboardContent"></div></body>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  for (const f of LIBS) w.eval(read(f));
  w.eval(`var settings = ${JSON.stringify({ currency: 'SAR', mode, lowStockThreshold: 200, paymentTermsDays: 0 })},
    clients = ${JSON.stringify(clients)}, printLog = ${JSON.stringify(orders)}, machines = ${JSON.stringify(machines)},
    machineStatusCache = ${JSON.stringify(cache)}, inventory = ${JSON.stringify(inventory)};`);
  const calls = { open: [], newJob: 0, addPrinter: 0, tab: [] };
  Object.assign(w, {
    // A known key comes back marked, with the values that went in, so an assertion names both (and the
    // theme's English fallback never stands in for it); an unknown one comes back as itself, as the real
    // t() does, so a plural form the language lacks falls back to the plain key.
    t: (k, v) => (EN[k] === undefined ? k : v ? `${k}(${Object.keys(v).sort().map((x) => `${x}=${v[x]}`).join(',')})` : `«${k}»`),
    localeTag: () => 'en', localName: (c) => c.nameEn, jobRef: (o) => o.id, localDateStr: (d) => {
      const x = d || new Date(); const p = (n) => String(n).padStart(2, '0'); return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
    },
    fmtPrice: (n) => `${(Math.round(n * 100) / 100).toFixed(2)} SAR`, fmtOrderPrice: (n) => `in the job's currency ${n}`,
    escapeHtml: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    operatorCan: (area, action) => canEdit || !(area === 'invoicing' && action === 'edit'),
    statusToneOf: (s) => (s === 'printing' ? 'move' : 'wait'),
    openJobPage: (id) => calls.open.push(id), openNewJobSheet: () => { calls.newJob += 1; },
    openMachineEditor: () => { calls.addPrinter += 1; }, switchTab: (tab) => calls.tab.push(tab),
  });
  w.eval(read('renderer/themes/workbench/screens.js'));
  const host = w.document.getElementById('dashboardContent');
  assert.equal(w.KhaytWorkbench.renderDashboard(host), true, 'the Khayt theme draws Today');
  const text = (sel) => { const e = host.querySelector(sel); return e ? e.textContent.replace(/\s+/g, ' ').trim() : null; };
  const all = (sel) => [...host.querySelectorAll(sel)].map((e) => e.textContent.replace(/\s+/g, ' ').trim());
  return { w, host, text, all, calls };
}

const noura = { id: 'c1', nameEn: 'Noura', phone: '+966500000000' };
const atlas = { id: 'c2', nameEn: 'Atlas' };

test('D · a busy day, top to bottom: greeting, Needs attention, Money beside Machines, the work beside what is due', () => {
  const d = today({
    clients: [noura, atlas],
    orders: [
      // Invoiced 9 days ago, nothing paid: past its payment date.
      { id: 'INV-1', clientId: 'c1', status: 'completed', date: ymd(-9), price: 1150, paidAmount: 0, paymentStatus: 'unpaid', project: 'Gearbox' },
      // Invoiced today, part paid: owed, not late.
      { id: 'INV-2', clientId: 'c2', status: 'completed', date: ymd(0), price: 300, paidAmount: 100, paymentStatus: 'partial', project: 'Clips' },
      { id: 'J-print', status: 'printing', machineId: 'm1', project: 'Lamp shade', date: ymd(0), price: 0 },
      { id: 'J-today', status: 'pending', dueDate: ymd(0), project: 'Bracket set', date: ymd(0), price: 0 },
      { id: 'J-week', status: 'post', dueDate: ymd(4), project: 'Drone arm', date: ymd(0), price: 0 },
      { id: 'J-later', status: 'pending', dueDate: ymd(20), project: 'Later', date: ymd(0), price: 0 },
    ],
    machines: [{ id: 'm1', name: 'Snapmaker U1' }, { id: 'm2', name: 'CORE One' }],
    cache: { m1: { state: 'printing', progress: 62, lastUpdated: Date.now() }, m2: { state: 'idle', lastUpdated: Date.now() } },
    inventory: [{ id: 's1', material: 'PLA', colourVariant: 'Black', weight: 120 }],
  });
  const order = [...d.host.querySelector('.td-today').children].map((e) => e.className.split(' ')[0] + (e.className.includes('td-attn') ? '.attn' : ''));
  assert.deepEqual(order, ['td-head', 'td-card.attn', 'td-cards', 'td-cols'], 'the approved order');
  assert.match(d.text('.td-greeting'), /^«dash\.today_(morning|afternoon|evening)»$/);

  // Needs attention: the late payment, in payment words, then the low spool.
  const titles = d.all('.td-attn-title');
  assert.equal(titles[0], 'dash.attn_past_payment(n=9,ref=INV-1)');
  assert.ok(d.host.querySelector('.td-attn-row').classList.contains('is-late'));
  // aged() owes in the shop's own currency, so the line is written by fmtPrice, not the job's fmtOrderPrice.
  assert.equal(d.text('.td-attn-sub'), 'Noura · 1150.00 SAR');
  assert.ok(titles.includes('dash.attn_low(name=PLA Black)'), 'filament on Today only as a low spool');
  assert.equal(d.text('.td-date').split(' · ').pop(), `dash.today_needs(n=${titles.length})`);

  // Money: the aged total, how many are past their date, how many owe, Chase.
  assert.equal(d.text('.td-figure'), '1350.00 SAR');
  assert.equal(d.text('.td-money .td-sub'), 'sm.money_past_payment(n=1) · dash.owed_customers(n=2)');
  assert.equal(d.text('.td-chase'), 'dash.chase(n=1)');

  // Machines: the running job with its progress; the summary counts.
  assert.equal(d.text('.td-machines .td-meta'), 'dash.machines_printing(n=1) · dash.machines_idle(n=1)', 'only the counts there are');
  assert.deepEqual(d.all('.td-run-job'), ['Lamp shade']);
  assert.match(d.text('.td-run-tail'), /^62%/);
  assert.equal(d.host.querySelector('.td-bar').getAttribute('aria-valuenow'), '62');

  // Today's work leaves the running job to Machines; Due this week is today through six days on.
  const work = [...d.host.querySelectorAll('[aria-labelledby="tdWorkH"] .td-row')].map((r) => r.dataset.orderId);
  assert.deepEqual(work, ['J-today', 'J-week', 'J-later'], 'every waiting job, soonest due first');
  const due = [...d.host.querySelectorAll('[aria-labelledby="tdDueH"] .td-row')].map((r) => r.dataset.orderId);
  assert.deepEqual(due, ['J-today', 'J-week']);
  assert.equal(d.text('[aria-labelledby="tdDueH"] .td-row .wb-chip'), '«dash.chip_today»');
  // No net income on Today.
  assert.doesNotMatch(d.host.innerHTML, /dash\.today_rev|net_income|an\.net/);
});

test('a job late for DELIVERY is not late for payment: the list says overdue, Money says nothing is past its date', () => {
  const d = today({
    clients: [atlas],
    orders: [{ id: 'J1', clientId: 'c2', status: 'pending', date: ymd(0), dueDate: ymd(-3), price: 500, paidAmount: 0, paymentStatus: 'unpaid', project: 'Bracket' }],
  });
  assert.deepEqual(d.all('.td-attn-title'), ['dash.attn_overdue(name=Bracket)']);
  assert.equal(d.text('.td-money .td-sub'), 'dash.owed_customers_one(n=1)', 'one customer: the one form');
  assert.equal(d.host.querySelector('.td-chase'), null, 'nothing to chase');
});

test('a payment plan is one job past its date, at its oldest row, not one per instalment', () => {
  const d = today({
    clients: [noura],
    orders: [{ id: 'P1', clientId: 'c1', status: 'completed', date: ymd(-40), price: 900, paidAmount: 0, paymentStatus: 'unpaid', project: 'Plan',
      instalments: [{ amount: 300, dueDate: ymd(-30) }, { amount: 300, dueDate: ymd(-10) }, { amount: 300, dueDate: ymd(20) }] }],
  });
  const past = d.all('.td-attn-title').filter((s) => s.startsWith('dash.attn_past_payment'));
  assert.deepEqual(past, ['dash.attn_past_payment(n=30,ref=P1)']);
  assert.equal(d.text('.td-money .td-sub').split(' · ')[0], 'sm.money_past_payment(n=1)');
});

test('Remind is one press for one customer, and never also opens the job; a row opens its job', () => {
  const d = today({
    clients: [noura],
    orders: [
      { id: 'INV-1', clientId: 'c1', status: 'completed', date: ymd(-9), price: 100, paidAmount: 0, paymentStatus: 'unpaid' },
      { id: 'J2', status: 'pending', dueDate: ymd(1), project: 'Bracket', date: ymd(0), price: 0 },
    ],
  });
  const remind = d.host.querySelector('.td-attn-act');
  assert.equal(remind.dataset.act, 'pay-remind', 'the reminder the old dashboard sent, through wire-events.js');
  assert.equal(remind.dataset.id, 'INV-1');
  remind.click();
  assert.deepEqual(d.calls.open, []);
  d.host.querySelector('[aria-labelledby="tdDueH"] .td-row').click();
  assert.deepEqual(d.calls.open, ['J2']);
  d.host.querySelector('[aria-labelledby="tdWorkH"] .td-row').dispatchEvent(new d.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.deepEqual(d.calls.open, ['J2', 'J2']);
  d.host.querySelector('[data-td="chase"]').click();
  assert.deepEqual(d.calls.tab, ['logs-tab'], 'Chase opens the jobs list (on past payment date: test/today-chase-past.test.js)');
});

test('a profile that may not edit invoicing sees what is owed but has no Chase and no Remind', () => {
  const d = today({
    canEdit: false, clients: [noura],
    orders: [{ id: 'INV-1', clientId: 'c1', status: 'completed', date: ymd(-9), price: 100, paidAmount: 0, paymentStatus: 'unpaid' }],
  });
  assert.equal(d.text('.td-figure'), '100.00 SAR');
  assert.equal(d.host.querySelector('.td-chase'), null);
  assert.equal(d.host.querySelector('.td-attn-act').dataset.act, 'edit-log', 'Open, not Remind');
});

test('F · a new shop: every card says what will show there, and the first move', () => {
  const d = today();
  assert.equal(d.text('.td-date').split(' · ').pop(), '«dash.today_clear»');
  assert.equal(d.text('.td-attn .td-count'), '0');
  assert.equal(d.text('.td-attn .td-empty'), '«dash.attn_empty»');
  assert.equal(d.text('.td-figure'), '0.00 SAR');
  assert.equal(d.text('.td-money .td-sub'), '«dash.nothing_owed»');
  assert.equal(d.text('.td-machines .td-meta'), '«dash.no_machines»');
  assert.equal(d.text('.td-machines .td-empty'), '«dash.machines_empty»');
  assert.deepEqual(d.all('.td-list .td-empty'), ['«dash.work_empty»', '«dash.due_empty»']);
  d.host.querySelector('[data-td="new-job"]').click();
  d.host.querySelector('[data-td="add-printer"]').click();
  assert.equal(d.calls.newJob, 1);
  assert.equal(d.calls.addPrinter, 1);
});

test('a hobby shop (no money) has no Money card; Machines takes the row', () => {
  const d = today({ mode: 'enthusiast', machines: [{ id: 'm1', name: 'U1' }] });
  assert.equal(d.host.querySelector('.td-money'), null);
  assert.ok(d.host.querySelector('.td-cards').classList.contains('is-single'));
  assert.equal(d.text('.td-machines .td-empty'), '«dash.machines_none_running»');
});

test('a printer that stopped answering is in Needs attention and counted offline, not idle', () => {
  const d = today({
    machines: [{ id: 'm1', name: 'U1' }],
    cache: { m1: { error: 'ETIMEDOUT', consecutiveFailures: 9, lastUpdated: Date.now() } },
  });
  assert.equal(d.all('.td-attn-title')[0], 'dash.attn_offline(name=U1)');
  assert.equal(d.text('.td-machines .td-meta'), 'dash.machines_offline(n=1)');
});

test('one missed poll is not a fault: the printer keeps its last reading and says Reconnecting, never offline', () => {
  const d = today({
    machines: [{ id: 'm1', name: 'CORE One' }],
    cache: { m1: { error: 'ETIMEDOUT', consecutiveFailures: 1, state: 'Printing', progress: 61, lastUpdated: Date.now() } },
  });
  assert.deepEqual(d.all('.td-attn-title'), [], 'not an attention item');
  assert.equal(d.text('.td-machines .td-meta'), 'dash.machines_printing(n=1)');
  assert.match(d.text('.td-run-tail'), /^61% · «mach\.reconnecting»$/);
  assert.doesNotMatch(d.host.textContent, /offline/i);
});

test('the wiring: New job in the top bar, today.css linked, the C2 sizes', () => {
  const html = read('renderer/index.html');
  assert.match(html, /<div class="row gap8 topbar-actions wrap">\s*<button type="button" class="btn primary sm" id="btnTopNewJob" data-i18n="js.new_job">/);
  assert.match(html, /href="css\/today\.css"/);
  assert.match(read('renderer/job-sheet.js'), /closest\('#btnNewJobSheet, #btnTopNewJob'\)\) openNewJobSheet\(\)/);
  const css = read('renderer/css/today.css');
  const size = (sel) => { const m = css.match(new RegExp(`${sel.replace(/\./g, '\\.')} \\{[^}]*font-size: (?:var\\(--fs-[a-z]+, )?(\\d+)px`)); return m && +m[1]; };
  assert.equal(size('.td-greeting'), 28);
  assert.equal(size('.td-figure'), 28);
  assert.equal(size('.td-title'), 16);
  assert.equal(size('.td-attn-title'), 14);
  assert.equal(size('.td-eyebrow'), 11);
  assert.equal(size('.td-meta'), 12);
  assert.match(css, /\.td-cards \{ display: grid; grid-template-columns: 5fr 7fr;/, 'Money and Machines weighted 5 : 7');
});

test('every new word is in all nine languages, and Arabic has its two and few forms', () => {
  const load = (lang) => { const ctx = { globalThis: {} }; vm.runInNewContext(read(`renderer/locales/${lang}.js`), ctx); return ctx.globalThis.KhaytLocales[lang]; };
  const keys = Object.keys(EN).filter((k) => /^dash\.(today_|attn_past_payment|attn_low|attn_quote|attn_empty|owed_customers|chase$|machines|due_this_week|chip_)/.test(k));
  assert.ok(keys.length >= 15);
  for (const lang of ['ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const L = load(lang);
    assert.deepEqual(keys.filter((k) => !L[k]), [], lang);
  }
  const ar = load('ar');
  for (const k of ['dash.today_needs', 'dash.attn_past_payment', 'dash.owed_customers']) {
    assert.ok(ar[`${k}_two`] && ar[`${k}_few`], k);
  }
  assert.equal(EN['dash.today_afternoon'], 'Good afternoon.', "the Mac's words");
  assert.equal(EN['sm.money_past_payment'], '{n} past payment date');
});
