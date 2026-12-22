'use strict';
/**
 * The desktop's half of connectors v1.1 gap 3 (Figma page 35, B-desktop 297:221, E-desktop 297:237):
 * nothing leaves a computer that has not confirmed the connector. Main refuses the send
 * ('not_confirmed'); the window shows the first-send sheet for a button and holds an event in
 * the outbox without spending a try. The real renderer/plugins.js runs here in a jsdom page.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const LAMHA = require('../plugins/samples/lamha-shipping.json');
const SECRET_VALUE = 'lamha-test-token-DO-NOT-SHOW';

function page({ confirmed = false, send } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="pluginSection"></div></body></html>');
  const calls = { send: [], confirm: [], saved: 0, timers: [], timerFns: [], toasts: [] };
  const ctx = {
    window: dom.window, document: dom.window.document, console,
    crypto: globalThis.crypto, Date, JSON, Math, Object, Array, Promise, String, Number, Set, Map, RegExp, isNaN, Error,
    setTimeout: (fn, ms) => { calls.timers.push(ms); calls.timerFns.push(fn); return 0; }, clearTimeout: () => {},
  };
  vm.createContext(ctx);
  for (const lib of ['lib/plugin-manifest.js', 'lib/plugin-host.js', 'lib/plugin-payload.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, lib), 'utf8'), ctx, { filename: lib });
  }
  const H = ctx.KhaytPluginHost;
  let state = { confirmed };
  const entry = Object.assign(H.consentedEntry(null, LAMHA, Date.parse('2026-12-02T09:14:00Z')), { secrets: { apiToken: SECRET_VALUE } });
  Object.assign(ctx, {
    settings: { lang: 'en', plugins: [entry], pluginOutbox: [] },
    printLog: [{ id: 'J1', status: 'completed' }],
    t: (k, v) => k + (v ? ' ' + JSON.stringify(v) : ''),
    escapeHtml: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    localeTag: () => 'en',
    toast: (m) => calls.toasts.push(m),
    saveAll: () => { calls.saved++; },
    flushSave: async () => {},
    customerOfOrder: () => ({ id: 'C1', name: 'Test Customer' }),
    jobRef: (o) => o.id,
    // The html`` tag, as the window has it (lib/html-tag.js; #128).
    html: require('../lib/html-tag.js').html,
    $: (sel) => dom.window.document.querySelector(sel),
    appendStackedModal: (html) => { const d = dom.window.document.createElement('div'); d.className = 'overlay'; d.innerHTML = html; dom.window.document.body.appendChild(d); return d; },
  });
  ctx.window.hubAPI = {
    connectorConfirmed: async () => ({ [entry.id]: state.confirmed }),
    connectorConfirm: async (id, grant) => {
      calls.confirm.push(id);
      if (state.diskGrant && !ctx.KhaytPluginManifest.grantWithin(state.diskGrant, grant)) {
        return { ok: false, refused: 'changed', manifest: state.diskManifest || entry.manifest, granted: state.diskGrant, version: entry.version };
      }
      state.confirmed = true; return { ok: true };
    },
    pluginSend: async (req) => { calls.send.push(req); return send ? send(req, state) : (state.confirmed ? { ok: true, reply: {} } : { ok: false, refused: 'not_confirmed' }); },
  };
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/plugins.js'), 'utf8'), ctx, { filename: 'renderer/plugins.js' });
  return { ctx, dom, calls, entry, H, state, sheet: () => dom.window.document.querySelector('.plg-first-send') };
}
const tick = () => new Promise((r) => setImmediate(r));

test('an event for a connector this computer has not confirmed is HELD: kept, no try spent, looked at again later', async () => {
  const p = page();
  await p.ctx.deliverPluginEvent({ delivery: 'dlv_a', id: p.entry.id, event: 'order_shipped', orderId: 'J1', attempt: 1 });
  const items = p.ctx.settings.pluginOutbox;
  assert.equal(items.length, 1);
  assert.ok(items[0].held && items[0].held.since, 'held, with when it started waiting');
  assert.equal(items[0].failed, undefined, 'not failed yet');
  assert.equal(items[0].attempt, 1, 'no try spent');
  assert.equal(Date.parse(items[0].nextAttemptAt) - Date.parse(items[0].held.since), p.H.HOLD_MS, 'one write: due again when the hold runs out');
  assert.equal(p.calls.timers.length, 1);
  assert.ok(Math.abs(p.calls.timers[0] - p.H.HOLD_MS) < 5000, 'one timer, for the end of the hold');
});

test('held past 48 h it shows as failed, in words, with Retry — never dropped, never sent', async () => {
  const p = page();
  const since = new Date(Date.now() - p.H.HOLD_MS - 1000).toISOString();
  p.ctx.settings.pluginOutbox = [{ delivery: 'dlv_b', id: p.entry.id, event: 'order_shipped', orderId: 'J1', attempt: 1, held: { since } }];
  await p.ctx.deliverPluginEvent(p.ctx.settings.pluginOutbox[0]);
  const items = p.ctx.settings.pluginOutbox;
  assert.equal(items.length, 1);
  assert.equal(items[0].failed.message, 'not_confirmed');
  assert.deepEqual(p.calls.timers, [], 'no more rechecks');
  const html = String(p.ctx.pluginFailedHtml());
  assert.match(html, /plg\.not_confirmed_failed/, 'the failed list says why in the shop\'s language');
  assert.doesNotMatch(html, />not_confirmed</, 'never the bare code');
  assert.match(html, /data-act="retry"/);
});

test('a button on an unconfirmed computer shows the first-send sheet first; Cancel sends nothing', async () => {
  const p = page();
  const run = p.ctx.runPluginAction(p.entry.id, LAMHA.actions[0].id, 'order', { order: p.ctx.printLog[0], customer: {} });
  await tick(); await tick();
  const sheet = p.sheet();
  assert.ok(sheet, 'the sheet is shown before anything is sent');
  const text = sheet.textContent;
  assert.match(text, /plg\.first_title/);
  assert.match(text, /plg\.first_keys .*Lamha API token/, 'the key by its NAME');
  assert.ok(!sheet.innerHTML.includes(SECRET_VALUE), 'never the key itself');
  assert.match(text, /plg\.consent_scopes/, 'what else it may do');
  assert.match(text, /plg\.agreed_on/, 'when the shop agreed');
  sheet.querySelector('[data-act="cancel"]').click();
  assert.equal(await run, null);
  assert.deepEqual(p.calls.send, [], 'nothing sent');
  assert.deepEqual(p.calls.confirm, [], 'and nothing confirmed');
});

test('Send on the sheet confirms THIS computer (main reads the grant from disk), then sends', async () => {
  const p = page();
  const run = p.ctx.runPluginAction(p.entry.id, LAMHA.actions[0].id, 'order', { order: p.ctx.printLog[0], customer: {} });
  await tick(); await tick();
  p.sheet().querySelector('[data-act="ok"]').click();
  await run;
  assert.deepEqual(p.calls.confirm, [p.entry.id], 'the id, with the grant the sheet showed');
  assert.equal(p.calls.send.length, 1);
});

test('a computer that has confirmed sends without asking', async () => {
  const p = page({ confirmed: true });
  await p.ctx.runPluginAction(p.entry.id, LAMHA.actions[0].id, 'order', { order: p.ctx.printLog[0], customer: {} });
  assert.equal(p.sheet(), null);
  assert.equal(p.calls.send.length, 1);
});

test('confirming releases the events held for that connector', async () => {
  const p = page();
  p.ctx.settings.pluginOutbox = [{ delivery: 'dlv_c', id: p.entry.id, event: 'order_shipped', orderId: 'J1', attempt: 1, held: { since: new Date().toISOString() } }];
  assert.equal(await p.ctx.confirmPluginHere(p.entry), true);
  await tick();
  assert.deepEqual(p.calls.send.map((r) => r.delivery), ['dlv_c'], 'what waited goes at once (withHeldDue)');
});

test('a hold\'s 48 h timer that outlives a confirm sends NOTHING a second time; a dismissed event never comes back', async () => {
  const p = page();
  await p.ctx.deliverPluginEvent({ delivery: 'dlv_t', id: p.entry.id, event: 'order_shipped', orderId: 'J1', attempt: 1 });
  assert.equal(p.calls.timerFns.length, 1, 'the hold armed its timer');
  const holdTimer = p.calls.timerFns[0];
  assert.equal(await p.ctx.confirmPluginHere(p.entry), true);
  await tick(); await tick();
  const sentAfterConfirm = p.calls.send.filter((r) => r.delivery === 'dlv_t').length;
  await holdTimer(); await tick();
  assert.equal(p.calls.send.filter((r) => r.delivery === 'dlv_t').length, sentAfterConfirm, 'exactly one send for it after the confirm');
  // Dismissed while held: its timer finds nothing to send.
  const q = page();
  await q.ctx.deliverPluginEvent({ delivery: 'dlv_d', id: q.entry.id, event: 'order_shipped', orderId: 'J1', attempt: 1 });
  const before = q.calls.send.length;
  q.ctx.settings.pluginOutbox = q.ctx.settings.pluginOutbox.filter((x) => x.delivery !== 'dlv_d');   // Dismiss
  await q.calls.timerFns[0](); await tick();
  assert.equal(q.calls.send.length, before, 'a dismissed event is not sent by its old timer');
});

test('a delivery already in flight is not sent twice at once', { timeout: 5000 }, async () => {
  const pending = [];
  const release = () => { while (pending.length) pending.shift()({ ok: true, reply: {} }); };
  const p = page({ confirmed: true, send: () => new Promise((r) => { pending.push(r); }) });
  const item = { delivery: 'dlv_f', id: p.entry.id, event: 'order_shipped', orderId: 'J1', attempt: 1 };
  const a = p.ctx.deliverPluginEvent(item);
  const b = p.ctx.deliverPluginEvent(item);
  await tick();
  release(); await a; await b;
  assert.equal(p.calls.send.length, 1);
});

test('the grant changed on disk between the sheet and the press: not confirmed unseen; the sheet is shown again', async () => {
  const p = page();
  // A connector update applied by main: a new manifest that also sends to example.com.
  const widerManifest = JSON.parse(JSON.stringify(p.entry.manifest));
  widerManifest.domains = (widerManifest.domains || []).concat(['example.com']);
  widerManifest.events = (widerManifest.events || []).concat([{ event: 'order_shipped', url: 'https://example.com/hook', send: ['order.id'] }]);
  p.state.diskManifest = widerManifest;
  p.state.diskGrant = p.ctx.KhaytPluginManifest.grantFor(widerManifest);
  assert.equal(p.ctx.KhaytPluginManifest.grantWithin(p.state.diskGrant, p.entry.granted), false, 'the new grant asks for more');
  const run = p.ctx.confirmPluginHere(p.entry, { mode: 'confirm' });
  await tick(); await tick();
  assert.ok(p.sheet(), 'the sheet again, for what is really on disk');
  assert.match(p.sheet().textContent, /example\.com/);
  p.sheet().querySelector('[data-act="cancel"]').click();
  assert.equal(await run, false);
  assert.equal(p.state.confirmed, false, 'nothing confirmed');
});

/* ── main's handlers (lib/main/connector-ipc.js), by behaviour ── */

function ipcWith({ confirmed }) {
  const H = require('../lib/plugin-host.js');
  const { createConnectorIpc } = require('../lib/main/connector-ipc.js');
  const entry = H.consentedEntry(null, LAMHA);
  const book = { settings: { bookId: '11111111-1111-4111-8111-111111111111', plugins: [entry] } };
  const sent = [];
  const yes = new Map();
  const confirmations = {
    isConfirmed: (shop, id) => yes.get(shop + '|' + id) === true,
    confirm: (shop, id) => { yes.set(shop + '|' + id, true); return true; },
    prune: () => 0,
  };
  if (confirmed) yes.set('book:11111111-1111-4111-8111-111111111111|' + entry.id, true);
  const ipc = createConnectorIpc({
    on: true, readDisk: () => JSON.parse(JSON.stringify(book)), updateStoreOnDisk: async (m) => m(book),
    confirmations, pluginSend: { send: async (a) => { sent.push(a); return { ok: true, reply: {} }; } },
    isAllowedExternalUrl: () => true, openExternal: async () => {}, newId: () => '22222222-2222-4222-8222-222222222222',
  });
  return { ipc, entry, sent };
}

test('main: an entry on disk this computer has NOT confirmed is refused, and pluginSend.send is never called', async () => {
  const { ipc, entry, sent } = ipcWith({ confirmed: false });
  const r = await ipc.send({ id: entry.id, action: LAMHA.actions[0].id, delivery: 'dlv_x', records: {} });
  assert.deepEqual([r.ok, r.refused], [false, 'not_confirmed']);
  assert.equal(sent.length, 0);
});

test('main: a confirmed entry is sent', async () => {
  const { ipc, entry, sent } = ipcWith({ confirmed: true });
  const r = await ipc.send({ id: entry.id, action: LAMHA.actions[0].id, delivery: 'dlv_y', records: {} });
  assert.equal(r.ok, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].entry.id, entry.id, 'the entry from DISK');
});

test('main: confirm takes the SHOWN grant; a disk grant wider than it is refused as changed, the disk\'s handed back', async () => {
  const { ipc, entry } = ipcWith({ confirmed: false });
  const narrower = Object.assign({}, entry.granted, { domains: [], routes: [], fields: [] });
  const r = await ipc.confirm({ id: entry.id, grant: narrower });
  assert.deepEqual([r.ok, r.refused], [false, 'changed']);
  assert.deepEqual(r.granted, entry.granted);
  assert.equal((await ipc.confirm({ id: entry.id, grant: null })).refused, 'changed', 'no grant shown: nothing confirmed');
  assert.equal((await ipc.confirm({ id: entry.id, grant: entry.granted })).ok, true, 'the grant that was shown: confirmed');
  assert.equal((await ipc.send({ id: entry.id, action: LAMHA.actions[0].id, delivery: 'dlv_z', records: {} })).ok, true);
});

test('main.js registers the handlers from lib/main/connector-ipc.js, and the window passes an id and a grant, never a path', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /ipcMain\.handle\('hub:plugin-send', async \(_e, req\) => connectorIpc\.send\(req\)\)/);
  assert.match(main, /ipcMain\.handle\('hub:connector-confirm', async \(_e, req\) => connectorIpc\.confirm\(req\)\)/);
  const preload = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  assert.doesNotMatch(preload, /connector-confirmations\.json/);
});

test('a grant from before routes were kept names EVERY key for every host it lists (as grantedRoutes reads it)', () => {
  const p = page();
  const legacy = Object.assign({}, p.entry, { granted: { version: p.entry.granted.version, fields: p.entry.granted.fields, domains: p.entry.granted.domains, scopes: p.entry.granted.scopes } });
  const keys = JSON.parse(JSON.stringify(p.ctx.pluginKeysByHost(legacy)));   // out of the page's realm
  assert.ok(keys.length >= 1);
  for (const [, names] of keys) assert.deepEqual(names, ['Lamha API token'], 'all of its keys, by name');
  assert.deepEqual(keys.map(([h]) => h).sort(), legacy.granted.domains.slice().sort(), 'to every host the grant lists');
});

test('the sheet reopens ONCE: a grant that changes again after the reopened sheet is refused, not shown a third time', { timeout: 5000 }, async () => {
  const p = page();
  const m2 = JSON.parse(JSON.stringify(p.entry.manifest));
  m2.domains = (m2.domains || []).concat(['example.com']);
  m2.events = (m2.events || []).concat([{ event: 'order_shipped', url: 'https://example.com/hook', send: ['order.id'] }]);
  p.state.diskManifest = m2;
  // The grant on disk changes again after every sheet (an update landing each time): every
  // confirm is answered 'changed', with a grant the window has not shown yet.
  let n = 0;
  p.ctx.window.hubAPI.connectorConfirm = async (id, grant) => {
    p.calls.confirm.push(id);
    n++;
    const g = p.ctx.KhaytPluginManifest.grantFor(m2);
    g.domains = g.domains.concat(['example' + n + '.com']);
    return { ok: false, refused: 'changed', manifest: m2, granted: g, version: p.entry.version };
  };
  let sheets = 0;
  const observer = setInterval(() => {
    const sh = p.sheet();
    if (sh && !sh.dataset.counted) { sh.dataset.counted = '1'; sheets++; sh.querySelector('[data-act="ok"]').click(); }
  }, 1);
  try {
    const r = await p.ctx.confirmPluginHere(p.entry, { mode: 'confirm' });
    assert.equal(r, false, 'not confirmed');
    assert.equal(sheets, 1, 'the sheet reopened once, not again');
    assert.equal(p.calls.confirm.length, 2, 'the first press, then the one on the reopened sheet');
    assert.equal(p.state.confirmed, false);
  } finally { clearInterval(observer); }
});
