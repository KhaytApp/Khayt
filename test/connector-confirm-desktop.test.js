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
  const calls = { send: [], confirm: [], saved: 0, timers: [], toasts: [] };
  const ctx = {
    window: dom.window, document: dom.window.document, console,
    crypto: globalThis.crypto, Date, JSON, Math, Object, Array, Promise, String, Number, Set, Map, RegExp, isNaN, Error,
    setTimeout: (fn, ms) => { calls.timers.push(ms); return 0; }, clearTimeout: () => {},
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
    $: (sel) => dom.window.document.querySelector(sel),
    appendStackedModal: (html) => { const d = dom.window.document.createElement('div'); d.className = 'overlay'; d.innerHTML = html; dom.window.document.body.appendChild(d); return d; },
  });
  ctx.window.hubAPI = {
    connectorConfirmed: async () => ({ [entry.id]: state.confirmed }),
    connectorConfirm: async (id) => { calls.confirm.push(id); state.confirmed = true; return { ok: true }; },
    pluginSend: async (req) => { calls.send.push(req); return send ? send(req, state) : (state.confirmed ? { ok: true, reply: {} } : { ok: false, refused: 'not_confirmed' }); },
  };
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/plugins.js'), 'utf8'), ctx, { filename: 'renderer/plugins.js' });
  return { ctx, dom, calls, entry, H, sheet: () => dom.window.document.querySelector('.plg-first-send') };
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
  const html = p.ctx.pluginFailedHtml();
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
  assert.deepEqual(p.calls.confirm, [p.entry.id], 'only the id goes to main, never a grant string');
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

test('main refuses a send this computer has not confirmed, before anything is built; confirm takes only an id and reads the grant from disk', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const send = main.slice(main.indexOf("ipcMain.handle('hub:plugin-send'"), main.indexOf("ipcMain.handle('hub:plugin-send'") + 900);
  const refuse = send.indexOf("refused: 'not_confirmed'");
  assert.ok(refuse > 0, 'main refuses not_confirmed');
  assert.ok(refuse < send.indexOf('pluginSend.send('), 'before the request is built or sent');
  const confirm = main.slice(main.indexOf("ipcMain.handle('hub:connector-confirm'"), main.indexOf("ipcMain.handle('hub:plugin-send'"));
  assert.match(confirm, /readStoreDecryptedFromDisk\(\)/, 'the grant confirmed is the one on disk');
  assert.match(confirm, /connectorConfirmations\.confirm\(shop, entry\.id, entry\.granted, live\)/, 'the grant on disk, kept whole for grantWithin');
  // The shop a yes belongs to is the cloud shop or the book's own id, never where the file is.
  const key = main.slice(main.indexOf('function connectorShopKey'), main.indexOf('function connectorConfirmedHere'));
  assert.match(key, /PluginManifestMain\.connectorShopKey\(settings\)/, 'the shared rule, the same key on every device');
  assert.doesNotMatch(key, /dataFilePath|bookKeyOf/, 'never the file path: another book at the same path would inherit the yes');
  assert.match(confirm, /BOOK_ID_RE\.test\(st\.bookId\)\) return cur;/, 'an id already there, from any writer, is kept: written once');
  const preload = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  assert.match(preload, /connectorConfirm: \(id\) => ipcRenderer\.invoke\('hub:connector-confirm', String\(id \|\| ''\)\)/, 'the window passes an id, nothing else');
  assert.doesNotMatch(preload, /connector-confirmations\.json/, 'and never learns the path');
});

test('a grant from before routes were kept names EVERY key for every host it lists (as grantedRoutes reads it)', () => {
  const p = page();
  const legacy = Object.assign({}, p.entry, { granted: { version: p.entry.granted.version, fields: p.entry.granted.fields, domains: p.entry.granted.domains, scopes: p.entry.granted.scopes } });
  const keys = JSON.parse(JSON.stringify(p.ctx.pluginKeysByHost(legacy)));   // out of the page's realm
  assert.ok(keys.length >= 1);
  for (const [, names] of keys) assert.deepEqual(names, ['Lamha API token'], 'all of its keys, by name');
  assert.deepEqual(keys.map(([h]) => h).sort(), legacy.granted.domains.slice().sort(), 'to every host the grant lists');
});
