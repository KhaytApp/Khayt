'use strict';
/**
 * The Jobs board (C4, Figma 7Iqw0GcrLLRW7CLDEhTa1P page 302:151, approved by Turki on Dec 14) on the
 * type scale (C2, page 298:151). A card: name; customer and due (red when late); price and ONE chip
 * (Owes, or Paid); machine and time; one labelled next step. Printing adds the bar and the timer's
 * Pause. Everything else is in the ⋯ menu, as words, in groups. Drives the real renderer/kanban.js over
 * the real lib/ money rules in a DOM: what a card says is owed is lib/order-money.js orderOwedRaw.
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

const LIBS = ['lib/tax.js', 'lib/currencies.js', 'lib/business-scope.js', 'lib/order-status.js', 'lib/payment-plan.js',
  'lib/payment-terms.js', 'lib/order-money.js', 'lib/order-payment.js', 'lib/feature-tiers.js'];

const locale = (lang) => {
  const ctx = { globalThis: {} };
  vm.runInNewContext(read(`renderer/locales/${lang}.js`), ctx);
  return ctx.globalThis.KhaytLocales[lang];
};
const EN = locale('en');

const DAY = 86400000;
const ymd = (n) => { const d = new Date(Date.now() + n * DAY); const p = (x) => String(x).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

function board({ mode = 'business', clients = [], machines = [], orders = [], lang = 'en' } = {}) {
  const dom = new JSDOM('<!doctype html><body><div class="kanban"><div id="list-pending"></div></div></body>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  for (const f of LIBS) w.eval(read(f));
  w.eval(`var settings = ${JSON.stringify({ currency: 'SAR', mode })}, clients = ${JSON.stringify(clients)},
    printLog = ${JSON.stringify(orders)}, machines = ${JSON.stringify(machines)}, inventory = [], operators = [];`);
  const opens = [];
  Object.assign(w, {
    // A known key comes back marked with what went in; an unknown one as itself, as the real t() does.
    t: (k, v) => (EN[k] === undefined ? k : v ? `${k}(${Object.keys(v).sort().map((x) => `${x}=${v[x]}`).join(',')})` : `«${k}»`),
    localeTag: () => lang, localName: (c) => c.nameEn, jobRef: (o) => (typeof o === 'string' ? o : o.id),
    escapeHtml: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    clientById: (id) => clients.find((c) => c.id === id) || null,
    fmtOrderPrice: (n) => `${(+n).toFixed(2)} SAR`, fmtJobPrice: (o) => `${(+o.price).toFixed(2)} SAR`,
    priceIsTbd: (o) => o.priceToSet === true, priceTbdText: () => 'Price to be set', safeCssColor: (c) => c,
    paymentBadge: () => '<span class="badge">voided</span>', formatDueDateBadge: () => '',
    getPriorityLevel: () => 'normal', priorityBadgeHtml: () => '',
    openJobPage: (id) => opens.push(id),
  });
  w.eval(`function payStatus(o) { return KhaytOrderPayment.statusOf(o, { settings, orders: printLog, clients }); }
    var $ = (sel) => document.querySelector(sel); var $$ = (sel) => Array.from(document.querySelectorAll(sel));`);
  w.eval(read('renderer/kanban.js'));
  /** One card, as renderKanban draws it for this order in this column. */
  const card = (log, status, c = {}) => {
    const ctx = { biz: mode !== 'enthusiast', isPaid: w.payStatus(log) === 'paid', bnpl: false, slice: false, isAsm: false, qIdx: 0, shownLen: 1, ...c };
    const html = w.renderStudioKanbanCard({
      log, status, _pl: 'normal', pausedClass: '', cardClientAccent: '', partColourHtml: '', partsLabel: '',
      machineBadge: '', operatorBadge: '', kanbanSplitBadge: '', kanbanSubBadge: '', qcBadge: '',
      postCheckHtml: '', resinCheckHtml: '', timerBadge: '', etaBadge: '', actions: '<button data-act="old-row">old</button>', topChip: '',
      acts: w.boardCardActions(log, status, ctx),
    });
    w.document.getElementById('list-pending').innerHTML = html;
    w.setupKanbanDrag();
    const el = w.document.querySelector('.kanban-card');
    // The · between items is a flex item of its own; the gap draws the spaces around it.
    const txt = (sel) => { const e = el.querySelector(sel); return e ? e.textContent.replace(/\s+/g, ' ').replace(/\s*·\s*/g, ' · ').trim() : null; };
    const menu = [...el.querySelectorAll('.ovf-menu > *')].map((b) => (b.classList.contains('ovf-sep') ? '|' : b.dataset.act));
    return { el, txt, menu, next: el.querySelector('.kc-next'), opens };
  };
  return { w, card, opens };
}

const riyadh = { id: 'c1', nameEn: 'Riyadh Fab Lab' };
const prusa = { id: 'm1', name: 'Prusa CORE One' };

test('a pending card: name; customer · due; price and what is still owed; machine · time; Start printing', () => {
  const o = { id: 'J1', clientId: 'c1', status: 'pending', project: 'Bracket set ×12', dueDate: ymd(1), price: 780, paidAmount: 0, machineId: 'm1', printTime: 4 + 20 / 60, parts: [] };
  const b = board({ clients: [riyadh], machines: [prusa], orders: [o] });
  const c = b.card(o, 'pending');
  assert.equal(c.txt('.kc-name'), 'Bracket set ×12');
  assert.equal(c.txt('.kc-meta'), 'Riyadh Fab Lab · «board.due_tomorrow»');
  assert.equal(c.txt('.kc-price'), '780.00 SAR');
  assert.equal(c.txt('.kc-chip.is-owes'), 'board.owes(amount=780.00 SAR)');
  assert.equal(c.txt('.kc-where'), 'Prusa CORE One · board.hours_minutes(h=4,m=20)');
  assert.equal(c.next.dataset.act, 'status');
  assert.equal(c.next.dataset.to, 'printing');
  assert.equal(c.next.textContent, '«board.start_printing»');
  assert.equal(c.el.querySelector('[data-act="pause-timer"]'), null, 'Pause only while printing');
  assert.equal(c.el.querySelector('[data-act="old-row"]'), null, 'the old icon row is not drawn');
  assert.deepEqual(c.menu, ['edit-log', 'order-timeline', '|', 'wa-quick', 'share-tracking-link', '|',
    'wo-kanban', 'print-label', 'order-label', '|', 'hold-order']);
});

test('the chip is what lib/order-money.js says is still owed, not the price; paid says Paid; one chip only', () => {
  const part = { id: 'J2', status: 'post', project: 'Robot gripper', price: 520, paidAmount: 260, parts: [] };
  const paid = { id: 'J3', status: 'pending', project: 'Name tags', price: 385, paidAmount: 385, paymentStatus: 'paid', parts: [] };
  const b = board({ orders: [part, paid] });
  const c1 = b.card(part, 'post');
  assert.equal(c1.txt('.kc-chip'), 'board.owes(amount=260.00 SAR)');
  assert.equal(c1.el.querySelectorAll('.kc-chip').length, 1);
  const c2 = b.card(paid, 'pending');
  assert.equal(c2.txt('.kc-chip'), '«pay.paid»');
  assert.equal(c2.el.querySelectorAll('.kc-chip').length, 1);
});

test('late is red and counted in the language\'s own plural; Arabic has its two and few', () => {
  const o = { id: 'J4', status: 'pending', project: 'Drone arm', dueDate: ymd(-2), price: 0, parts: [] };
  const c = board({ orders: [o] }).card(o, 'pending');
  const due = c.el.querySelector('.kc-due');
  assert.ok(due.classList.contains('is-late'));
  assert.equal(due.textContent, 'board.late(n=2)');
  const one = { ...o, dueDate: ymd(-1) };
  assert.equal(board({ orders: [one] }).card(one, 'pending').txt('.kc-due'), 'board.late_one(n=1)');
  const ar = locale('ar');
  for (const k of ['board.late', 'board.late_one', 'board.late_two', 'board.late_few']) assert.ok(ar[k] && ar[k].includes('{n}'), k);
});

test('printing: the bar, when it ends, Pause, and Mark printed; waste is in the menu', () => {
  const started = new Date(Date.now() - 60 * 60000).toISOString();
  const o = { id: 'J5', status: 'printing', project: 'Cable clips', machineId: 'm1', printTime: 2, printingStartedAt: started, timerStart: started, price: 210, paidAmount: 0, parts: [] };
  const c = board({ machines: [prusa], orders: [o] }).card(o, 'printing');
  const bar = c.el.querySelector('.kc-bar[role="progressbar"]');
  assert.equal(bar.getAttribute('aria-valuenow'), '50');
  assert.match(c.txt('.kc-progress-label'), /^50% · board\.ends\(time=.+\)$/);
  assert.equal(c.txt('.kc-where'), 'Prusa CORE One', 'the time gives way to the bar');
  assert.equal(c.next.dataset.to, 'post');
  assert.equal(c.next.textContent, '«board.mark_printed»');
  const pause = c.el.querySelector('.kc-actions [data-act="pause-timer"]');
  assert.ok(pause && pause.getAttribute('aria-label') === '«kan.pause_timer»', 'one-click Pause, labelled');
  assert.ok(c.menu.includes('log-waste-card'));
  const paused = { ...o, timerPausedAt: new Date().toISOString() };
  assert.ok(board({ machines: [prusa], orders: [paused] }).card(paused, 'printing').el.querySelector('.kc-actions [data-act="resume-timer"]'));
});

test('finished jobs: Mark delivered next; Mark paid, Invoice, Mark shipped and Ship in the menu; a paid delivered job has no step', () => {
  const o = { id: 'J6', status: 'completed', project: 'Phone stand', price: 95, paidAmount: 0, parts: [] };
  const c = board({ orders: [o] }).card(o, 'completed');
  assert.equal(c.next.dataset.act, 'mark-delivered');
  assert.deepEqual(c.menu.slice(0, c.menu.indexOf('|')), ['edit-log', 'pay', 'invoice', 'mark-shipped', 'ship-order', 'order-timeline']);
  assert.ok(!c.menu.includes('q-up') && !c.menu.includes('q-down') && !c.menu.includes('wo-kanban'), 'as today: no queue moves or work order once finished');
  const unpaid = { ...o, status: 'completed', deliveredAt: '2026-12-01' };
  const d = board({ orders: [unpaid] }).card(unpaid, 'delivered');
  assert.equal(d.next.dataset.act, 'pay', 'delivered and unpaid: the step is the payment');
  assert.equal(d.menu.filter((a) => a === 'pay').length, 0, 'not twice');
  const settled = { ...unpaid, paidAmount: 95, paymentStatus: 'paid' };
  assert.equal(board({ orders: [settled] }).card(settled, 'delivered').next, null);
});

test('QC: Pass is the step and Fail is in the menu; on hold: Resume, and the failure photo', () => {
  const o = { id: 'J7', status: 'qc', project: 'Bracket', price: 0, parts: [] };
  const q = board({ orders: [o] }).card(o, 'qc');
  assert.equal(q.next.dataset.act, 'qc-pass');
  assert.ok(q.menu.includes('qc-fail'));
  const h = { ...o, status: 'on_hold', holdReason: 'Waiting on PETG' };
  const c = board({ orders: [h] }).card(h, 'on_hold');
  assert.equal(c.next.dataset.to, 'pending');
  assert.equal(c.txt('.kc-hold'), 'Waiting on PETG');
  assert.ok(c.menu.includes('capture-failure-photo'));
});

test('a hobbyist\'s card has no customer, price, chip or messages', () => {
  const o = { id: 'J8', clientId: 'c1', status: 'pending', project: 'Vase', price: 40, paidAmount: 0, dueDate: ymd(3), parts: [] };
  const c = board({ mode: 'enthusiast', clients: [riyadh], orders: [o] }).card(o, 'pending', { biz: false });
  assert.equal(c.el.querySelector('.kc-who'), null);
  assert.equal(c.el.querySelector('.kc-money'), null);
  assert.ok(!c.menu.includes('wa-quick') && !c.menu.includes('share-tracking-link'));
});

test('queue moves follow the card\'s place in its column', () => {
  const o = { id: 'J9', status: 'pending', project: 'A', price: 0, parts: [] };
  const b = board({ orders: [o] });
  assert.deepEqual(b.card(o, 'pending', { qIdx: 0, shownLen: 3 }).menu.filter((a) => a.startsWith('q-')), ['q-down']);
  assert.deepEqual(b.card(o, 'pending', { qIdx: 1, shownLen: 3 }).menu.filter((a) => a.startsWith('q-')), ['q-up', 'q-down']);
  assert.deepEqual(b.card(o, 'pending', { qIdx: 2, shownLen: 3 }).menu.filter((a) => a.startsWith('q-')), ['q-up']);
});

test('clicking the card opens the job; its step, its Pause and its ⋯ never do', () => {
  const started = new Date(Date.now() - 600000).toISOString();
  const o = { id: 'J10', status: 'printing', project: 'Clips', printTime: 1, printingStartedAt: started, timerStart: started, price: 0, parts: [] };
  const b = board({ orders: [o] });
  const c = b.card(o, 'printing');
  c.el.querySelector('.kc-name').click();
  assert.deepEqual(b.opens, ['J10']);
  c.next.click();
  c.el.querySelector('[data-act="pause-timer"]').click();
  c.el.querySelector('.kc-more > summary').click();
  assert.deepEqual(b.opens, ['J10']);
});

test('a quote is a card in the first column: Approve is its step, Reject sits under the rule', () => {
  const b = board({ clients: [riyadh] });
  b.w.document.body.innerHTML = b.w.boardQuoteCardHtml({ id: 'Q1', clientId: 'c1', status: 'quote', project: 'Gearbox housing', price: 1240, printTime: 9, quoteExpiresAt: ymd(5) });
  const el = b.w.document.querySelector('.kanban-card.is-quote.is-openable');
  assert.equal(el.querySelector('.kc-next').dataset.act, 'approve-quote');
  assert.equal(el.querySelector('.kc-meta').textContent.replace(/\s*·\s*/g, ' · ').trim(), 'Riyadh Fab Lab · quote.expires_in(n=5)');
  const menu = [...el.querySelectorAll('.ovf-menu > *')].map((x) => (x.classList.contains('ovf-sep') ? '|' : x.dataset.act));
  assert.deepEqual(menu, ['edit-log', 'quote-approval-link', 'share-quote', '|', 'reject-quote']);
  const src = read('renderer/kanban.js');
  assert.match(src, /const quotesIn = on \|\| \(!!board && !document\.body\.classList\.contains\('bedready-ui'\)/, 'every Khayt shop\'s board takes the quotes in, not only Simple');
});

test('every action a card or quote menu offers has a handler where the card sits', () => {
  const w = read('renderer/wire-events.js');
  const kan = w.slice(w.indexOf("document.querySelector('.kanban')?.addEventListener('click'"));
  const board = kan.slice(0, kan.indexOf('\n  });\n'));
  const quotes = w.slice(w.indexOf("$('#quotesSection')?.addEventListener('click'"));
  const quoteBlock = quotes.slice(0, quotes.indexOf('\n  });\n'));
  const src = read('renderer/kanban.js');
  const cardActs = new Set([...src.slice(src.indexOf('function boardCardActions'), src.indexOf('function boardCardHtml')).matchAll(/I\('([a-z-]+)'/g)].map((m) => m[1]));
  cardActs.add('pause-timer').add('resume-timer');
  assert.ok(cardActs.size >= 25, `found ${cardActs.size}`);
  for (const act of cardActs) assert.ok(board.includes(`[data-act="${act}"]`), `the board answers ${act}`);
  for (const act of ['approve-quote', 'reject-quote', 'share-quote', 'quote-approval-link']) assert.ok(quoteBlock.includes(`[data-act="${act}"]`), act);
});

test('the 48-hour band folds to one line that says what the band says, and stays as it was left', () => {
  const V = require('../renderer/machine-band-view.js');
  const t = (k, v) => (v ? `${k}(${Object.keys(v).sort().map((x) => `${x}=${v[x]}`).join(',')})` : k);
  const band = { from: Date.now(), minutes: 2880, hours: 48, freeMinutes: 750, countedMachines: 3, unknownMachines: 0,
    rows: [{ machineId: 'm1', name: 'Prusa', known: true, state: 'free', freeMinutes: 750, blocks: [] }] };
  assert.equal(V.bandSummary(band, t), 'queue.band_free_across(hours=12:30,machines=queue.band_machines_few(n=3))');
  assert.ok(String(V.bandHtml(band, { t })).includes(V.bandSummary(band, t)), 'one sentence, said in both places');
  assert.equal(V.bandSummary({ rows: [{ known: false, state: 'offline' }] }, t), 'queue.band_none_answering');
  const src = read('renderer/machine-band-view.js');
  assert.match(src, /const wasOpen = !!el\.querySelector\('details\.mb-fold\[open\]'\)/);
  assert.match(src, /board\.timeline_line/);
});

test('the scale: six sizes and four radii, linked; the board reads them; columns are 260 px and scroll sideways', () => {
  const scale = read('renderer/css/design-scale.css');
  for (const [k, v] of [['--fs-title', '28px'], ['--fs-figure', '20px'], ['--fs-head', '16px'], ['--fs-body', '14px'], ['--fs-meta', '12px'], ['--fs-eyebrow', '11px'],
    ['--r-sm', '6px'], ['--r-md', '10px'], ['--r-lg', '16px'], ['--r-pill', '999px']]) assert.match(scale, new RegExp(`${k}: ${v};`), k);
  assert.match(read('renderer/index.html'), /href="css\/design-scale\.css"/);
  const css = read('renderer/css/board-cards.css');
  assert.match(css, /flex: 0 0 260px;/);
  assert.match(css, /overflow-x: auto;/);
  assert.match(css, /\.kc-name \{ font-size: var\(--fs-body\); font-weight: 600;/);
  assert.match(css, /\.kc-meta,\n\.kc-where \{[^}]*font-size: var\(--fs-meta\);/);
  assert.doesNotMatch(css.slice(css.indexOf('/* ── The Jobs board')), /font-size: \d/, 'no size off the scale');
  assert.match(read('renderer/css/inventory-list.css'), /#inventoryTable \{ font-size: var\(--fs-body\); \}/);
});

test('the new words are in all nine languages, with the same placeholders', () => {
  const keys = Object.keys(EN).filter((k) => k.startsWith('board.'));
  assert.ok(keys.length >= 17);
  for (const lang of ['ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const L = locale(lang);
    for (const k of keys) {
      assert.ok(typeof L[k] === 'string' && L[k].length, `${lang} ${k}`);
      const ph = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
      assert.equal(ph(L[k]), ph(EN[k]), `${lang} ${k} placeholders`);
    }
  }
});

test('a job without a price says so: no amount, no paid chip, and no Mark paid in its menu', () => {
  const { card } = board({ clients: [riyadh] });
  const o = { id: 'JOB-9', project: 'Lamp', clientId: 'c1', status: 'completed', price: 0, priceToSet: true, parts: [], date: ymd(-3) };
  const c = card(o, 'completed', { isPaid: true });
  assert.equal(c.txt('.kc-price'), 'Price to be set');
  assert.equal(c.el.querySelector('.kc-chip'), null);
  assert.ok(!c.menu.includes('pay'), c.menu.join(' '));
});
