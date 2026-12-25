'use strict';
/**
 * Today, the refined look (Figma 7Iqw0GcrLLRW7CLDEhTa1P page 442:151, approved by Turki on Dec 25):
 * three figures, then Today's work beside Needs you. The tests follow the table of
 * ~/Khayt-proposals/desktop-refined-look/where-is-it-now.md: every line the old Today had is still
 * reached. Drives the real renderer/themes/workbench/screens.js over the real lib/ rules in a DOM.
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
  'lib/order-deduction.js', 'lib/quote-followup.js', 'lib/feature-tiers.js', 'lib/nozzle-wear.js', 'lib/dashboard-facts.js', 'lib/job-order.js', 'lib/payment-reminder.js'];

const EN = (() => {
  const ctx = { globalThis: {} };
  vm.runInNewContext(read('renderer/locales/en.js'), ctx);
  return ctx.globalThis.KhaytLocales.en;
})();

const DAY = 86400000;
const ymd = (n) => { const d = new Date(Date.now() + n * DAY); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

/** Draw Today for one shop; returns the host and what its buttons did. */
function today({ orders = [], machines = [], cache = {}, inventory = [], clients = [], mode = 'business', canEdit = true, needs = null, extra = {}, reminders = null } = {}) {
  const dom = new JSDOM('<!doctype html><body class="khayt-workbench"><div id="dashboardContent"></div></body>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  for (const f of LIBS) w.eval(read(f));
  w.eval(`var settings = ${JSON.stringify({ currency: 'SAR', mode, lowStockThreshold: 200, paymentTermsDays: 0, ...extra })},
    clients = ${JSON.stringify(clients)}, printLog = ${JSON.stringify(orders)}, machines = ${JSON.stringify(machines)},
    machineStatusCache = ${JSON.stringify(cache)}, inventory = ${JSON.stringify(inventory)};`);
  const calls = { open: [], newJob: 0, addPrinter: 0, tab: [], pay: [] };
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
    openMachineEditor: () => { calls.addPrinter += 1; }, switchTab: (tab) => calls.tab.push(tab), showJobsByPayment: (p) => calls.pay.push(p),
    ...(needs ? { hubAPI: { printerNeeds: async () => needs } } : {}),
    ...(reminders ? { remindersDueNow: () => w.eval('printLog').filter((o) => reminders.includes(o.id)), orderOwedBase: (o) => o.price } : {}),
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

const row = (d, id) => d.host.querySelector(`.td-row[data-order-id="${id}"]`);
const words = (e) => e.textContent.replace(/\s+/g, ' ').trim();
const need = (d, n = 0) => { const e = d.host.querySelectorAll('.td-need-list > .td-need')[n]; return e && { title: words(e.querySelector('.td-need-title')), sub: words(e.querySelector('.td-need-sub') || { textContent: '' }), act: e.querySelector('.td-act:not(.is-quiet)'), el: e }; };
const invoice = (id, clientId, days, price, more) => ({ id, clientId, status: 'completed', date: ymd(-days), price, paidAmount: 0, paymentStatus: 'unpaid', project: `P-${id}`, ...more });

test('a busy day: three figures, then the work in the one job order beside what needs somebody', () => {
  const d = today({
    clients: [noura, atlas],
    orders: [
      invoice('INV-1', 'c1', 9, 1150),
      invoice('INV-2', 'c2', 0, 300, { paidAmount: 100, paymentStatus: 'partial' }),   // owed, not overdue
      { id: 'J-later', status: 'pending', dueDate: ymd(20), project: 'Later', date: ymd(0), price: 0 },
      { id: 'J-print', status: 'printing', machineId: 'm1', clientId: 'c2', project: 'Lamp shade', date: ymd(0), price: 0 },
      { id: 'J-today', status: 'pending', dueDate: ymd(0), project: 'Bracket set', date: ymd(0), price: 0 },
      { id: 'J-high', status: 'qc', dueDate: ymd(20), priorityLevel: 'high', project: 'Drone arm', date: ymd(0), price: 0 },
      { id: 'J-late', status: 'post', dueDate: ymd(-1), project: 'Gear', date: ymd(-9), price: 0 },
      { id: 'J-late2', status: 'post', dueDate: ymd(-3), project: 'Old gear', date: ymd(-9), price: 0 },
    ],
    machines: [{ id: 'm1', name: 'Snapmaker U1' }, { id: 'm2', name: 'CORE One' }],
    cache: { m1: { state: 'printing', progress: 62, lastUpdated: Date.now() }, m2: { state: 'idle', lastUpdated: Date.now() } },
    inventory: [{ id: 's1', material: 'PLA', colourVariant: 'Black', weight: 120 }],
  });
  assert.deepEqual(d.all('.td-fig-title'), ['«dash.late_jobs»', '«dash.overdue_payments»', '«dash.printers_need»']);
  assert.deepEqual(d.all('.td-figure'), ['2', '1150.00SAR', '0'], 'only what is overdue is in the money figure');
  assert.deepEqual(d.all('.td-sub'), ['Old gear · dash.days_late(n=3)',
    'dash.overdue_who(customers=dash.customers_n_one(n=1),jobs=dash.pstat_jobs_n_one(n=1))', '«dash.none_need»']);

  const work = [...d.host.querySelectorAll('.td-row')].map((r) => r.dataset.orderId);
  assert.deepEqual(work, ['J-late2', 'J-late', 'J-today', 'J-high', 'J-later', 'J-print'], 'late, today, next, no date (lib/job-order.js)');
  assert.equal(d.text('.td-work .td-count'), '6');
  assert.equal(words(row(d, 'J-print').querySelector('.td-row-sub')), 'J-print · Atlas · Snapmaker U1', 'number, customer, printer');
  assert.equal(row(d, 'J-print').querySelector('.td-bar').getAttribute('aria-valuenow'), '62');
  assert.equal(words(row(d, 'J-late').querySelector('.td-when')), 'dash.days_late_one(n=1)');
  assert.equal(words(row(d, 'J-today').querySelector('.td-when')), '«oe.due_today»');
  assert.equal(words(row(d, 'J-high').querySelector('.td-level')), '«ord.priority_high»');
  assert.equal(words(row(d, 'J-high').querySelector('.td-stands')), '«queue.qc»');

  // Needs you: the customer, then the spool. A late job is a figure and the top of the work, not a third time here.
  assert.equal(d.text('.td-needs .td-count'), '2');
  assert.equal(need(d, 0).title, 'Noura · 1150.00SAR');
  assert.equal(need(d, 0).sub, 'dash.jobs_overdue_one(age=dash.overdue_age(n=9),n=1)');
  assert.equal(need(d, 1).title, 'PLA Black');
  assert.equal(need(d, 1).sub, 'dash.running_low(left=120 «common.grams»)');
  assert.doesNotMatch(d.host.innerHTML, /dash\.today_rev|net_income|an\.net/, 'no net income on Today');
});

test('one line per customer, opening to the jobs; opening sends nothing, each Remind is about one job', () => {
  const d = today({ clients: [noura, atlas], orders: [invoice('A', 'c1', 5, 100), invoice('B', 'c1', 29, 50), invoice('C', 'c2', 4, 400)] });
  assert.equal(d.text('.td-needs .td-count'), '2');
  assert.equal(need(d, 0).title, 'Atlas · 400.00SAR', 'the most money first');
  assert.equal(need(d, 0).act.dataset.act, 'edit-log', 'no phone: the job opens, there is nobody to remind');
  assert.equal(need(d, 1).title, 'Noura · 150.00SAR');
  assert.equal(need(d, 1).sub, 'dash.jobs_overdue(age=dash.overdue_age(n=29),n=2)');
  assert.equal(need(d, 1).act.getAttribute('aria-expanded'), 'false');
  assert.equal(words(need(d, 1).act), '«dash.remind_which»', 'three dots: a list comes, no message goes');
  need(d, 1).act.click();
  const jobs = [...d.host.querySelectorAll('.td-need-jobs .td-act')];
  assert.deepEqual(jobs.map((b) => [b.dataset.act, b.dataset.id]), [['pay-remind', 'B'], ['pay-remind', 'A']], 'the oldest first');
  assert.equal(d.w.document.activeElement, need(d, 1).act, 'the keyboard stays on the line');
  assert.match(words(d.host.querySelector('.td-need-jobs')), /P-B · dash\.overdue_by\(age=dash\.overdue_age\(n=29\)\)/, 'a row of one job counts no jobs');
  jobs[0].click();
  assert.deepEqual(d.calls.open, [], 'and a reminder never also opens the job');
  need(d, 1).act.click();
  assert.equal(d.host.querySelector('.td-need-jobs'), null);
});

test('two jobs without a customer are two lines, a typed name is one', () => {
  const d = today({ orders: [invoice('A', null, 5, 100), invoice('B', null, 6, 50), invoice('C', null, 7, 30, { client: 'Omar' }), invoice('D', null, 8, 10, { client: 'Omar' })] });
  assert.deepEqual([0, 1, 2].map((n) => need(d, n).title), ['P-A · 100.00SAR', 'P-B · 50.00SAR', 'Omar · 40.00SAR']);
  assert.match(d.all('.td-sub')[1], /customers_n\(n=3\)/);
});

test('a payment plan is one job past its date, at its oldest row, with every row overdue in the figure', () => {
  const d = today({
    clients: [noura],
    orders: [{ id: 'P1', clientId: 'c1', status: 'completed', date: ymd(-40), price: 900, paidAmount: 0, paymentStatus: 'unpaid', project: 'Plan',
      instalments: [{ amount: 300, dueDate: ymd(-30) }, { amount: 300, dueDate: ymd(-10) }, { amount: 300, dueDate: ymd(20) }] }],
  });
  assert.equal(d.all('.td-figure')[1], '600.00SAR');
  assert.equal(need(d).sub, 'dash.jobs_overdue_one(age=dash.overdue_age(n=30),n=1)');
});

test('a job late for DELIVERY is not late for payment', () => {
  const d = today({ clients: [atlas], orders: [{ id: 'J1', clientId: 'c2', status: 'pending', date: ymd(0), dueDate: ymd(-3), price: 500, paidAmount: 0, paymentStatus: 'unpaid', project: 'Bracket' }] });
  assert.equal(d.all('.td-figure')[0], '1');
  assert.equal(d.all('.td-sub')[1], '«dash.none_overdue» · dash.owed_customers_one(n=1)');
  assert.equal(d.text('.td-needs .td-count'), '0');
  assert.equal(d.host.querySelector('[data-td="overdue"]'), null);
});

test('the links: who owes, the overdue jobs, the machines, the late job; a row opens its job by mouse and by key', () => {
  const d = today({ clients: [noura], machines: [{ id: 'm1', name: 'U1' }],
    orders: [invoice('A', 'c1', 5, 100), { id: 'J2', status: 'pending', dueDate: ymd(-2), project: 'Bracket', date: ymd(0), price: 0 }] });
  d.host.querySelector('[data-td="who-owes"]').click();
  d.host.querySelector('[data-td="overdue"]').click();
  assert.deepEqual(d.calls.pay, ['owes', 'past_payment']);
  assert.equal(words(d.host.querySelector('[data-tab="machines-tab"]')), 'dash.machines_idle(n=1)', 'only the counts there are');
  d.host.querySelector('[data-tab="machines-tab"]').click();
  assert.deepEqual(d.calls.tab, ['machines-tab']);
  const late = d.host.querySelector('.td-sub [data-act="edit-log"]');
  assert.equal(late.dataset.id, 'J2');
  row(d, 'J2').click();
  row(d, 'J2').dispatchEvent(new d.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.deepEqual(d.calls.open, ['J2', 'J2']);
});

test('a profile that may not edit invoicing sees what is owed but no Remind', () => {
  const d = today({ canEdit: false, clients: [noura], orders: [invoice('A', 'c1', 9, 100)], reminders: ['A'] });
  assert.equal(d.all('.td-figure')[1], '100.00SAR');
  assert.equal(need(d).act.dataset.act, 'edit-log');
  assert.equal(d.host.querySelector('[data-rd-send]'), null);
});

test('a payment reminder due before the payment date is a line of its own, with Not now', () => {
  const d = today({ clients: [noura], orders: [invoice('A', 'c1', 9, 100), invoice('B', 'c1', 0, 70)], reminders: ['A', 'B'] });
  assert.equal(d.text('.td-needs .td-count'), '2', 'A is already in the customer line');
  assert.equal(need(d, 1).title, 'Noura · 70.00SAR');
  assert.equal(need(d, 1).act.dataset.rdSend, 'B');
  assert.equal(need(d, 1).el.querySelector('[data-rd-later]').dataset.rdLater, 'B');
});

test('a new shop: every place says what it is for, and the first move', () => {
  const d = today();
  assert.deepEqual(d.all('.td-figure'), ['0', '0.00SAR', '0']);
  assert.deepEqual(d.all('.td-sub'), ['«dash.none_late»', '«dash.nothing_owed»', '«dash.no_machines»']);
  assert.deepEqual(d.all('.td-empty'), ['«dash.work_empty»', '«dash.attn_empty»']);
  d.host.querySelector('[data-td="new-job"]').click();
  d.host.querySelector('[data-td="add-printer"]').click();
  assert.equal(d.calls.newJob, 1);
  assert.equal(d.calls.addPrinter, 1);
});

test('a hobby shop has two figures, no money and no customers', () => {
  const d = today({ mode: 'enthusiast', clients: [noura], machines: [{ id: 'm1', name: 'U1' }],
    orders: [invoice('A', 'c1', 9, 100), { id: 'J', status: 'pending', clientId: 'c1', project: 'Vase', date: ymd(0) }] });
  assert.deepEqual(d.all('.td-fig-title'), ['«dash.late_jobs»', '«dash.printers_need»']);
  assert.doesNotMatch(d.host.textContent, /Noura|SAR/);
});

test('a printer that stopped answering needs somebody, and is counted offline', () => {
  const d = today({ machines: [{ id: 'm1', name: 'U1' }], cache: { m1: { error: 'ETIMEDOUT', consecutiveFailures: 9, lastUpdated: Date.now() } } });
  assert.equal(d.all('.td-figure')[2], '1');
  assert.equal(d.all('.td-sub')[2], 'U1 · «dash.printer_offline»');
  assert.equal(need(d).title, 'U1');
  assert.ok(need(d).el.classList.contains('is-late'));
  assert.equal(d.text('[data-tab="machines-tab"]'), 'dash.machines_offline(n=1)');
});

test('one missed poll is not a fault: the job keeps its last reading and says Reconnecting', () => {
  const d = today({
    machines: [{ id: 'm1', name: 'CORE One' }], orders: [{ id: 'J', status: 'printing', machineId: 'm1', project: 'Vase', date: ymd(0) }],
    cache: { m1: { error: 'ETIMEDOUT', consecutiveFailures: 1, state: 'Printing', progress: 61, lastUpdated: Date.now() } },
  });
  assert.equal(d.text('.td-needs .td-count'), '0');
  assert.equal(d.text('.td-pct'), '61%');
  assert.equal(d.text('.td-when'), '«mach.reconnecting»');
  assert.equal(d.text('[data-tab="machines-tab"]'), 'dash.machines_printing(n=1)');
});

test('while it prints the end stands in the date column, behind the mark of a late job', () => {
  const orders = [{ id: 'L', status: 'printing', machineId: 'm1', dueDate: ymd(-1), project: 'Late', date: ymd(0) }, { id: 'N', status: 'printing', machineId: 'm2', dueDate: ymd(3), project: 'Next', date: ymd(0) },
    { id: 'U', status: 'printing', machineId: 'm3', dueDate: ymd(3), project: 'No end known', date: ymd(0) }];
  const cache = Object.fromEntries(['m1', 'm2', 'm3'].map((m) => [m, { state: 'printing', progress: 10, lastUpdated: Date.now(), ...(m === 'm3' ? {} : { timeRemaining: 600 }) }]));
  const d = today({ orders, cache, machines: ['m1', 'm2', 'm3'].map((id) => ({ id, name: id })) });
  d.w.KhaytEndsAtView = { endsAtFor: () => 'Ends 14:20' };
  d.w.KhaytWorkbench.renderDashboard(d.host);
  assert.deepEqual([...row(d, 'L').querySelectorAll('.td-when span')].map(words), ['dash.days_late_one(n=1)', 'Ends 14:20']);
  assert.equal(words(row(d, 'N').querySelector('.td-when')), 'Ends 14:20');
  assert.match(words(row(d, 'U').querySelector('.td-when')), /\d/, 'no end known: the due date');
});

test('what a printer waits for comes from main, and a bed already said to be clear does not come back', async () => {
  const since = Date.now() - 60000;
  const needs = { m1: { problems: [], waiting: [{ reason: 'print-to-take-off', since }] }, m2: { problems: [], waiting: [{ reason: 'bed-to-clear', since }] },
    m3: { problems: [{ code: 'filament-runout', severity: 'serious', head: 0 }], waiting: [] } };
  const d = today({ needs, machines: [{ id: 'm1', name: 'MK4S' }, { id: 'm2', name: 'X1C', bedClearedAt: new Date().toISOString() }, { id: 'm3', name: 'U1' }] });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(d.all('.td-figure')[2], '2');
  assert.deepEqual([need(d, 0).title, need(d, 0).sub], ['U1', 'needs.on_tool(n=1,what=«needs.problem.filament-runout»)'], 'a fault before a waiting bed');
  assert.deepEqual([need(d, 1).title, need(d, 1).sub], ['MK4S', '«dash.wait.print-to-take-off»']);
  need(d, 1).act.click();
  assert.deepEqual(d.calls.tab, ['machines-tab']);
});

test('a print Khayt could not put on a job says so; it used to read as "overdue"', () => {
  const d = today({
    orders: [{ id: 'J1', status: 'printing', project: 'Vase', date: ymd(0) }, { id: 'J2', status: 'printing', project: 'Cup', date: ymd(0) }],
    machines: [{ id: 'm1', name: 'MK4S', printUnsure: { event: 'print_done', at: new Date().toISOString(), jobs: ['J1', 'J2'] } }],
  });
  assert.equal(need(d).title, 'MK4S');
  assert.match(need(d).sub, /^dash\.attn_print_done\(.*n=2/);
  assert.equal(need(d).act.dataset.tab, 'queue-tab', 'where the job is moved');
  assert.doesNotMatch(d.host.textContent, /overdue\(|due_overdue/);
});

test('"Reorder" on a low spool opens the reorder list; it used to do nothing', () => {
  const d = today({ inventory: [{ id: 's1', material: 'PLA', colourVariant: 'Black', weight: 120 }] });
  const btn = need(d).act;
  assert.equal(btn.dataset.act, 'reorder-suggest');
  // The page's own listener on #dashboardContent, cut out of wire-events.js.
  const src = read('renderer/wire-events.js');
  const at = src.indexOf("$('#dashboardContent')?.addEventListener('click'");
  let opened2 = 0;
  d.w.openReorderSuggestions = () => { opened2 += 1; };
  d.w.eval(`var $ = (q) => document.querySelector(q);\n${src.slice(at, src.indexOf('\n  });', at) + 6)}`);
  btn.click();
  assert.equal(opened2, 1);
});

test('every button Today draws for #dashboardContent is handled there', () => {
  const src = read('renderer/wire-events.js');
  const at = src.indexOf("$('#dashboardContent')?.addEventListener('click'");
  const handled = src.slice(at, src.indexOf('\n  });', at));
  const acts = new Set([...read('renderer/themes/workbench/screens.js').matchAll(/data-act="([a-z-]+)"/g)].map((m) => m[1]));
  assert.ok(acts.size >= 4);
  assert.deepEqual([...acts].filter((a) => !handled.includes(`'${a}'`)), []);
});

test('long lists: ten jobs and eight lines, and the rest one press away', () => {
  const orders = Array.from({ length: 13 }, (_, n) => ({ id: `J${n}`, status: 'pending', project: `P${n}`, date: ymd(0) }));
  const d = today({ orders, inventory: Array.from({ length: 11 }, (_, n) => ({ id: `s${n}`, material: `PLA ${n}`, weight: 50 })) });
  assert.equal(d.host.querySelectorAll('.td-row').length, 10);
  assert.equal(d.text('.td-work .td-count'), '13');
  d.host.querySelector('.td-work .td-more button').click();
  assert.deepEqual(d.calls.tab, ['queue-tab']);
  assert.equal(d.host.querySelectorAll('.td-need').length, 8);
  d.host.querySelector('[data-td="all-needs"]').click();
  assert.equal(d.host.querySelectorAll('.td-need').length, 11);
});

test('names are text, never markup', () => {
  const d = today({ clients: [{ id: 'c1', nameEn: '<img src=x>', phone: '1' }], machines: [{ id: 'm"1', name: '<b>x</b>' }], cache: { 'm"1': { error: 'x', consecutiveFailures: 9, lastUpdated: Date.now() } },
    orders: [invoice('A"', 'c1', 5, 100), invoice('B', 'c1', 5, 100), { id: 'J', status: 'pending', project: '<img src=y>', date: ymd(0), dueDate: ymd(-1) }] });
  need(d, 1).act.click();
  assert.equal(d.host.querySelector('img, .td-need-title b b'), null);
  assert.ok(d.host.textContent.includes('<img src=y>'));
});

test('the bar: search, bell, help and New job; light/dark, language and feedback moved', () => {
  const html = read('renderer/index.html');
  const bar = html.slice(html.indexOf('<header class="khayt-top'), html.indexOf('</header>'));
  const ids = [...bar.matchAll(/ id="(btn\w+|langSelect|themeToggle|locationFilter)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['btnGlobalSearch', 'btnNotifBell', 'btnHelp', 'locationFilter', 'btnNavSwitchOp', 'btnTopNewJob']);
  assert.match(html, /href="css\/today\.css"/);
  assert.match(html, /href="css\/top-bar\.css"/);
  assert.match(html, /id="btnFeedbackSettings"/, 'Settings keeps its button');
  for (const id of ['set_lang', 'set_theme']) assert.match(html, new RegExp(`id="${id}"`));
  const shell = read('renderer/shell.js');
  assert.match(shell, /id="btnHelpFeedback"/);
  assert.match(shell, /classList\.toggle\('primary', tabId === 'dashboard-tab'\)/, 'the main colour only on Today');
  assert.match(shell, /rankSearch\(\['dark', 'light', 'system'\]/);
  const names = shell.slice(shell.indexOf('const LANGUAGES = ['), shell.indexOf(']];', shell.indexOf('const LANGUAGES = [')));
  assert.deepEqual([...names.matchAll(/\['([\w-]+)', '/g)].map((m) => m[1]).sort(), ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']);
  assert.match(read('renderer/bedready.html'), /id="langSelect"/, 'Bed Ready has its own bar and keeps it');
});

test('every new word is in all nine languages, and Arabic has its two and few forms', () => {
  const load = (lang) => { const ctx = { globalThis: {} }; vm.runInNewContext(read(`renderer/locales/${lang}.js`), ctx); return ctx.globalThis.KhaytLocales[lang]; };
  const keys = Object.keys(EN).filter((k) => /^(dash\.(late_jobs|overdue_|printers_need|needs_you|none_|days_late|jobs_overdue|customers_n|wait\.|nozzle_due|running_low|reminder_due|attn_quote|attn_empty|owed_customers|machines)|log\.owed_line)/.test(k));
  assert.ok(keys.length >= 15);
  for (const lang of ['ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const L = load(lang);
    assert.deepEqual(keys.filter((k) => !L[k]), [], lang);
  }
  const ar = load('ar');
  for (const k of ['dash.days_late', 'dash.overdue_age', 'dash.jobs_overdue', 'dash.customers_n', 'dash.owed_customers']) {
    assert.ok(ar[`${k}_two`] && ar[`${k}_few`], k);
  }
  assert.equal(ar['queue.qc'], 'فحص الجودة');
});
