'use strict';
/**
 * Settings ▸ Invoice numbering: phone jobs waiting for a number, numbered here instead (adopt;
 * Dev Hub for Turki, Dec 20, Figma 396-151). The block in renderer/invoicing.js, run for real in a
 * VM against the real lib/order-new.js, with main, the modal and the page stubbed.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const invoicing = read('renderer/invoicing.js');
const N = require('../lib/order-new.js');
/** Main numbers by the real clock, and a new year starts again at 1: the made-up book is in this year's. */
const YEAR = new Date().getFullYear();

const start = invoicing.indexOf('let _adoptSelf;');
const end = invoicing.indexOf('/* ============================================================\n   Feature 8: Quote revision history');
assert.ok(start > 0 && end > start, 'the adopt block is in renderer/invoicing.js');
const SRC = invoicing.slice(start, end);

/** A tiny page: the host's innerHTML is kept; buttons found by data-act are clickable. */
function page() {
  // innerHTML takes the markup as a string, as the DOM does (an html`…` result included).
  let markup = '';
  const host = { handlers: {}, get innerHTML() { return markup; }, set innerHTML(v) { markup = String(v); } };
  host.querySelectorAll = (sel) => {
    if (sel !== '[data-act="inv-adopt"]') return [];
    const out = [];
    const re = /data-act="inv-adopt" data-computer="([^"]*)"/g;
    let m;
    while ((m = re.exec(host.innerHTML))) {
      const computer = m[1];
      out.push({ dataset: { computer }, addEventListener: (ev, fn) => { host.handlers[computer] = fn; } });
    }
    return out;
  };
  return host;
}

const DAY = 86400e3;
/** This computer's first sight: P1, P2 and X days ago, Y an hour ago (so not offered, however old). */
const SEEN = () => ({ P1: Date.now() - 3 * DAY, P2: Date.now() - 2 * DAY, X: Date.now() - 5 * DAY, Y: Date.now() - 3600e3 });

function setup({ role = true, lock = false, signedIn = true, self = 'pc-this', log, answer = true, main, seen = SEEN(), answers } = {}) {
  const host = page();
  const ctx = {
    host, asked: [], mains: [], saves: 0, renders: 0,
    settings: { invNumPrefix: 'INV', invNumNext: 42, invNumFormat: '{prefix}-{year}-{seq4}', invNumYear: YEAR,
      operatorLockEnabled: lock, activeOperatorId: signedIn ? 'op1' : null,
      printLibrary: { linked: [{ path: 'C:\\Prints', computer: 'pc-a', label: 'Workshop PC' }] } },
    clients: [],
    printLog: log || [
      { id: 'Y', status: 'pending', numberOwed: 'pc-a', timestamp: new Date(Date.now() - 3600e3).toISOString() },
      { id: 'P2', status: 'pending', numberOwed: 'pc-a', timestamp: new Date(Date.now() - 8 * 86400e3).toISOString() },
      { id: 'P1', status: 'completed', numberOwed: 'pc-a', timestamp: new Date(Date.now() - 10 * 86400e3).toISOString() },
      { id: 'X', status: 'pending', numberOwed: 'k7f2a9c3e1', timestamp: new Date(Date.now() - 18 * 86400e3).toISOString() },
      { id: 'M', status: 'pending', numberOwed: 'pc-this', timestamp: new Date(Date.now() - 18 * 86400e3).toISOString() },
    ],
    document: { querySelector: (s) => (s === '#invAdoptBlock' ? host : null) },
    seen, asks: 0,
    window: { hubAPI: {
      linkedComputer: async () => (self ? { id: self, label: 'This PC' } : { id: '' }),
      owedSeen: async () => ({ ok: true, seen: ctx.seen }),
    } },
    t: (k, p) => k + (p ? JSON.stringify(p) : ''),
    KhaytHtml: require('../lib/html-tag.js'),
    escapeHtml: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    formatPrintDate: (d) => d,
    OrderNew: () => N,
    hasMainNumbers: () => true,
    operatorCan: (area, action) => { ctx.asked.push(`${area}/${action}`); return role; },
    confirmModal: async (message, opts) => {
      ctx.modal = { message, opts };
      ctx.asks++;
      if (ctx.onAsk) ctx.onAsk(ctx.asks);
      return answers ? answers[ctx.asks - 1] : answer;
    },
    flushSave: async () => {},
    numbersFromMain: main || (async (req) => {
      ctx.mains.push(req);
      // main's answer, as lib/main/invoice-numbers.js gives it: the rule on its own copy.
      const { numbersOp } = require('../lib/main/invoice-numbers.js');
      const out = numbersOp(JSON.parse(JSON.stringify({ settings: ctx.settings, printLog: ctx.printLog, clients: [] })), JSON.parse(JSON.stringify(req)), new Date(), { computer: 'pc-this', seen: ctx.seen });
      if (!out.result.ok) { const e = new Error(out.result.error); e.result = out.result; throw e; }
      return out.result;
    }),
    saveAll: () => { ctx.saves++; },
    renderLogs: () => { ctx.renders++; },
    console,
  };
  vm.runInNewContext(SRC + '\nObject.assign(this, { renderAdoptBlock, adoptFrom, adoptRefusal });', ctx);
  return ctx;
}

test('one row per other computer, named by its linked-folder label or the first six of its id', async () => {
  const ctx = setup();
  await ctx.renderAdoptBlock();
  const h = ctx.host.innerHTML;
  assert.match(h, /inv\.adopt_title/);
  assert.match(h, /Workshop PC/);
  assert.match(h, /inv\.adopt_unknown\{&quot;id&quot;:&quot;k7f2a9&quot;\}/);
  assert.doesNotMatch(h, /pc-this/, 'this computer\'s own jobs are numbered on arrival, never offered');
  assert.match(h, /inv\.adopt_jobs\{&quot;n&quot;:&quot;3&quot;\}/);
  assert.match(h, /inv\.adopt_young\{&quot;n&quot;:&quot;1&quot;\}/, 'the job under a day old is counted, not offered');
  assert.equal((h.match(/data-act="inv-adopt"/g) || []).length, 2);
  assert.match(h, /inv\.adopt_hint/);
});

test('nothing waiting on another computer: the block is empty', async () => {
  const ctx = setup({ log: [{ id: 'M', status: 'pending', numberOwed: 'pc-this' }, { id: 'J', status: 'completed' }] });
  ctx.host.innerHTML = 'stale';
  await ctx.renderAdoptBlock();
  assert.equal(ctx.host.innerHTML, '');
});

test('without this computer\'s id nothing is offered (its own jobs could not be told apart)', async () => {
  const ctx = setup({ self: null });
  await ctx.renderAdoptBlock();
  assert.equal(ctx.host.innerHTML, '');
});

test('only jobs waiting under a day: listed, no button', async () => {
  const ctx = setup({ log: [{ id: 'Y', status: 'pending', numberOwed: 'pc-a', timestamp: new Date(Date.now() - 3600e3).toISOString() }] });
  await ctx.renderAdoptBlock();
  assert.match(ctx.host.innerHTML, /Workshop PC/);
  assert.doesNotMatch(ctx.host.innerHTML, /data-act="inv-adopt"/);
  assert.doesNotMatch(ctx.host.innerHTML, /inv\.adopt_hint/);
});

test('a role that may not: the list, no button, the Mac\'s words; only settings/edit is asked', async () => {
  const ctx = setup({ role: false });
  await ctx.renderAdoptBlock();
  assert.doesNotMatch(ctx.host.innerHTML, /data-act="inv-adopt"/);
  assert.match(ctx.host.innerHTML, /plib\.lock_not_allowed/);
  assert.ok(ctx.asked.every((a) => a === 'settings/edit'), ctx.asked.join());
  const out = setup({ role: false, lock: true, signedIn: false });
  await out.renderAdoptBlock();
  assert.match(out.host.innerHTML, /plib\.lock_sign_in_first/);
  assert.equal(await out.adoptFrom('pc-a'), 0, 'called directly, it is still refused');
  assert.deepEqual(out.mains, []);
});

test('the ask names the computer, the count and the numbers, always warns, and defaults to Cancel', async () => {
  const ctx = setup({ answer: false });
  assert.equal(await ctx.adoptFrom('pc-a'), 0);
  const { message, opts } = ctx.modal;
  const range = 'inv.adopt_range' + JSON.stringify({ first: `INV-${YEAR}-0042`, last: `INV-${YEAR}-0043` });
  assert.ok(message.startsWith('inv.adopt_ask_body' + JSON.stringify({ n: '2', computer: 'Workshop PC', numbers: range })), message);
  assert.match(message, /\n\ninv\.adopt_ask_warn\{"computer":"Workshop PC"\}$/, 'the warning line is always there (Dev Hub: B)');
  assert.equal(opts.title, 'inv.adopt_ask_title');
  assert.equal(opts.okText, 'inv.adopt_ok');
  assert.equal(opts.focusCancel, true);
  assert.deepEqual(ctx.mains, [], 'Cancel: main is not asked');
  assert.equal(ctx.saves, 0);
});

test('one job: the ask names its one number', async () => {
  const ctx = setup({ answer: false });
  await ctx.adoptFrom('k7f2a9c3e1');
  assert.match(ctx.modal.message, new RegExp(String.raw`"computer":"inv\.adopt_unknown\{\\"id\\":\\"k7f2a9\\"\}","numbers":"INV-${YEAR}-0042"`));
});

test('yes: main numbers the jobs shown, the window takes them, the row says which', async () => {
  const ctx = setup();
  await ctx.renderAdoptBlock();
  assert.equal(await ctx.adoptFrom('pc-a'), 2);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.mains)), [{ op: 'adopt', computer: 'pc-a', ids: ['P1', 'P2'], expect: [`INV-${YEAR}-0042`, `INV-${YEAR}-0043`] }],
    'the numbers the shop was told go with the request');
  const p1 = ctx.printLog.find((o) => o.id === 'P1');
  const p2 = ctx.printLog.find((o) => o.id === 'P2');
  assert.equal(p1.invoiceNumber, `INV-${YEAR}-0042`);
  assert.equal(p1.invoiceNum, `INV-${YEAR}-0042`);
  assert.equal(p2.invoiceNumber, `INV-${YEAR}-0043`);
  assert.equal(p1.numberedOnArrival, true, 'the window keeps the flag main set, so the paper prints the number (#3493)');
  assert.equal(p2.numberedOnArrival, true);
  assert.equal(ctx.printLog.find((o) => o.id === 'Y').numberedOnArrival, undefined);
  assert.ok(!('numberOwed' in p1) && !('numberOwed' in p2));
  assert.ok(p1.invoiceTax, 'the issue stamp main gave is taken');
  assert.equal(ctx.printLog.find((o) => o.id === 'Y').numberOwed, 'pc-a');
  assert.equal(ctx.saves, 1);
  assert.equal(ctx.renders, 1);
  assert.match(ctx.host.innerHTML, /inv-adopt-line is-good/);
  assert.match(ctx.host.innerHTML, /inv\.adopt_done\{&quot;n&quot;:&quot;2&quot;,&quot;numbers&quot;:&quot;inv\.adopt_range/);
});

test('the window takes main\'s issue stamp whole, over an early one its copy carried', async () => {
  const ctx = setup();
  const p1 = ctx.printLog.find((o) => o.id === 'P1');
  p1.invoiceTax = { name: 'stale', mode: 'exclusive', rates: [] };
  assert.equal(await ctx.adoptFrom('pc-a'), 2);
  assert.notEqual(p1.invoiceTax.name, 'stale');
  assert.equal(p1.invoiceTax.name, 'VAT');
});

test('the gate is this computer\'s first sight: a job seen an hour ago is not offered, however old', async () => {
  const ctx = setup({ seen: { P1: Date.now() - 3600e3, P2: Date.now() - 3600e3, X: Date.now() - 3600e3 } });
  await ctx.renderAdoptBlock();
  assert.doesNotMatch(ctx.host.innerHTML, /data-act="inv-adopt"/);
  const none = setup({ seen: {} });
  await none.renderAdoptBlock();
  assert.doesNotMatch(none.host.innerHTML, /data-act="inv-adopt"/, 'not seen at all: not offered');
  assert.match(none.host.innerHTML, /Workshop PC/, 'still listed');
});

test('main says the numbers changed: the shop is asked again with the numbers as they are now', async () => {
  const ctx = setup();
  // Between the first ask and the press, another job takes INV-2026-0042 on this computer.
  ctx.onAsk = (n) => { if (n === 1) ctx.printLog.push({ id: 'Z', status: 'completed', invoiceNumber: `INV-${YEAR}-0042`, invoiceNum: `INV-${YEAR}-0042` }); };
  ctx.settingsBefore = ctx.settings.invNumNext;
  assert.equal(await ctx.adoptFrom('pc-a'), 2);
  assert.equal(ctx.asks, 2, 'asked twice');
  assert.equal(ctx.mains.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.mains[0].expect)), [`INV-${YEAR}-0042`, `INV-${YEAR}-0043`]);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.mains[1].expect)), [`INV-${YEAR}-0043`, `INV-${YEAR}-0044`]);
  assert.match(ctx.modal.message, new RegExp(`INV-${YEAR}-0043[^]*INV-${YEAR}-0044`), 'the second ask names the new numbers');
  assert.equal(ctx.printLog.find((o) => o.id === 'P1').invoiceNumber, `INV-${YEAR}-0043`);
});

test('asked again and Cancel: nothing numbered, nothing saved', async () => {
  const ctx = setup({ answers: [true, false] });
  ctx.onAsk = (n) => { if (n === 1) ctx.printLog.push({ id: 'Z', status: 'completed', invoiceNumber: `INV-${YEAR}-0042`, invoiceNum: `INV-${YEAR}-0042` }); };
  assert.equal(await ctx.adoptFrom('pc-a'), 0);
  assert.equal(ctx.asks, 2);
  assert.equal(ctx.saves, 0);
  assert.equal(ctx.printLog.find((o) => o.id === 'P1').numberOwed, 'pc-a');
});

test('the numbers keep changing: after three asks it stops and says nothing was numbered', async () => {
  const ctx = setup();
  let k = 41;
  ctx.onAsk = () => { k++; ctx.printLog.push({ id: 'Z' + k, status: 'completed', invoiceNumber: `INV-${YEAR}-00${k}`, invoiceNum: `INV-${YEAR}-00${k}` }); };
  assert.equal(await ctx.adoptFrom('pc-a'), 0);
  assert.equal(ctx.asks, 3);
  assert.equal(ctx.saves, 0);
});

test('arrival: when the cloud\'s book brings jobs another computer is to number, first sight is noted then', async () => {
  const src = invoicing.slice(invoicing.indexOf('async function numberArrivedPhoneJobs('));
  const fn = src.slice(0, src.indexOf('\n}\n') + 3);
  const calls = [];
  const c = {
    printLog: [{ id: 'A', status: 'pending', numberOwed: 'pc-other' }, { id: 'M', status: 'pending', numberOwed: 'pc-this' }],
    settings: {}, hasMainNumbers: () => true, OrderNew: () => N,
    // Only this computer's own jobs are asked of main (Dev Hub for Turki, Dec 21), and only the ones
    // the merge brought: asking for another computer's failed three times and marked it for every launch.
    ensureNumberOnDisk: async (id) => { calls.push('ask ' + id); return id === 'M' ? 'INV-1' : null; },
    adoptSelf: async () => 'pc-this',
    adoptSeen: async () => { calls.push('seen'); return {}; },
  };
  vm.runInNewContext(fn + '\nthis.run = numberArrivedPhoneJobs;', c);
  assert.equal(await c.run(['A', 'M']), 1);
  assert.deepEqual(calls, ['ask M', 'seen'], 'pc-other\'s job is never asked of main');
  calls.length = 0;
  assert.equal(await c.run(['A']), 0, 'M was not in this merge: not asked');
  assert.deepEqual(calls, ['seen']);
  const only = { ...c, printLog: [{ id: 'M', status: 'pending', numberOwed: 'pc-this' }] };
  const calls2 = [];
  only.adoptSeen = async () => { calls2.push('seen'); return {}; };
  vm.runInNewContext(fn + '\nthis.run = numberArrivedPhoneJobs;', only);
  await only.run(['M']);
  assert.deepEqual(calls2, [], 'all of them numbered here: nothing to note');
});

test('nothing numbered (numbered or changed meanwhile): said so, nothing saved', async () => {
  const ctx = setup({ main: async (req) => { ctx.mains.push(req); return { ok: true, given: [] }; } });
  assert.equal(await ctx.adoptFrom('pc-a'), 0);
  assert.equal(ctx.saves, 0);
  assert.match(ctx.host.innerHTML, /is-bad[^]*inv\.adopt_none/);
});

test('main failing: said so, nothing changed in the window', async () => {
  const ctx = setup({ main: async () => { throw new Error('write_failed'); } });
  assert.equal(await ctx.adoptFrom('pc-a'), 0);
  assert.equal(ctx.saves, 0);
  assert.equal(ctx.printLog.find((o) => o.id === 'P1').numberOwed, 'pc-a');
  assert.match(ctx.host.innerHTML, /inv\.adopt_failed/);
});

test('a second press while it runs does nothing', async () => {
  let release;
  const ctx = setup({ main: (req) => { ctx.mains.push(req); return new Promise((r) => { release = () => r({ ok: true, given: [] }); }); } });
  const first = ctx.adoptFrom('pc-a');
  await new Promise((r) => setImmediate(r));
  assert.equal(await ctx.adoptFrom('pc-a'), 0);
  release();
  await first;
  assert.equal(ctx.mains.length, 1);
});

test('wired: the numbering section hosts the block; invoicing.js publishes it; the stylesheet is linked', () => {
  // With the voided-numbers block under it (Dev Hub for Turki, Dec 21).
  assert.match(invoicing, /<div id="invAdoptBlock"><\/div>\n {4}<div id="invVoidedBlock"><\/div>`;\n {2}renderAdoptBlock\(\);\n {2}renderVoidedBlock\(\);/);
  assert.match(invoicing, /renderAdoptBlock, adoptFrom,/);
  assert.match(read('renderer/index.html'), /<link rel="stylesheet" href="css\/invoice-adopt.css" \/>/);
});

const KEYS = ['inv.adopt_title', 'inv.adopt_intro', 'inv.adopt_unknown', 'inv.adopt_jobs', 'inv.adopt_since', 'inv.adopt_young',
  'inv.adopt_btn', 'inv.adopt_hint', 'inv.adopt_ask_title', 'inv.adopt_ask_body', 'inv.adopt_ask_warn', 'inv.adopt_ok',
  'inv.adopt_range', 'inv.adopt_done', 'inv.adopt_none', 'inv.adopt_failed'];

test('every word in all nine languages, with the same placeholders as the English', () => {
  const get = (lang, k) => {
    const m = read(`renderer/locales/${lang}.js`).match(new RegExp(`^\\s*"${k.replace('.', '\\.')}":\\s*("(?:[^"\\\\]|\\\\.)*"),$`, 'm'));
    return m ? JSON.parse(m[1]) : null;
  };
  const holes = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    for (const k of KEYS) {
      const v = get(lang, k);
      assert.ok(v, `${lang} ${k}`);
      assert.equal(holes(v), holes(get('en', k)), `${lang} ${k} placeholders`);
    }
  }
});
