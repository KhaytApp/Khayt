'use strict';
/**
 * The plugin's launch (Turki, Nov 30; Figma page 131:151, CA5/CA6): pairing a
 * slicer is ON by default, Connected apps is reachable from a fresh shop, and
 * ONE switch, "Accept files from slicers", decides whether this computer takes
 * files at all (the plugin's routes and the OctoPrint path both; the routes
 * are covered over HTTP in test/lan-connectors-desktop.test.js).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const CA = require(path.join(ROOT, 'renderer/connected-apps.js'));

const base = (accept) => ({ pair: { enabled: true, mayPair: true }, prices: { connectors: [] }, items: [], accept });

test('CA5, a fresh shop: the switch is off, Pair a slicer waits for it, and the card says what turning it on does', () => {
  const html = CA.screenHtml(base({ on: false, mayChange: true, key: null, url: null }), Date.now());
  assert.match(html, /data-ca-accept(?! disabled)/, 'the switch is there and may be used');
  assert.match(html, /aria-checked="false"/);
  assert.match(html, /data-ca-pair disabled title="ca\.pair_needs_accept"/, 'Pair a slicer is off until the switch is on');
  assert.match(html, /ca\.accept_off_note/);
  assert.match(html, /ca\.none_off/);
  assert.doesNotMatch(html, /ca\.octo_key_label|ca\.address_label/, 'no address or key while off');
});

test('CA6, on: the address and the OctoPrint key (last four only, until Show), Pair a slicer on', () => {
  const html = CA.screenHtml(base({ on: true, mayChange: true, key: '0123456789ABCDEF0123456789AB9F3A', url: 'http://192.168.1.20:3219' }), Date.now());
  assert.match(html, /aria-checked="true"/);
  assert.match(html, /<button type="button" class="btn primary ca-pair" data-ca-pair>/, 'Pair a slicer is on');
  assert.match(html, /http:\/\/192\.168\.1\.20:3219/);
  assert.match(html, /•••• •••• •••• 9F3A/);
  assert.doesNotMatch(html, /0123456789ABCDEF/, 'the whole key is not on screen until Show');
  assert.match(html, /data-ca-key="new"/);
  assert.match(html, /ca\.none_on/);
});

test('on, but the server is not running: it says so instead of an address', () => {
  const html = CA.screenHtml(base({ on: true, mayChange: true, key: 'K'.repeat(32), url: null }), Date.now());
  assert.match(html, /ca\.pair_server_stopped/);
});

test('someone who may not change security sees the switch, not changeable, and no key', () => {
  const html = CA.acceptHtml(base({ on: true, mayChange: false, key: null, url: 'http://192.168.1.20:3219' }));
  assert.match(html, /data-ca-accept disabled/);
  assert.match(html, /ca\.accept_owner_only/);
  assert.doesNotMatch(html, /ca\.octo_key_label/);
});

test('maskedKey and mintPin: the last four; an 8-digit PIN (main refuses pairing under 8)', () => {
  assert.equal(CA.maskedKey('ABCDEFGH9F3A'), '•••• •••• •••• 9F3A');
  assert.equal(CA.maskedKey('AB'), '••••');
  for (let i = 0; i < 50; i++) assert.match(CA.mintPin(), /^[1-9]\d{7}$/);
});

test('main: pairing is ON by default (KHAYT_CONNECTOR_PAIRING=0 turns it off); manifest connectors stay off', () => {
  const main = read('main.js');
  assert.match(main, /createConnectorPairing\(\{\s*enabled: \(\) => process\.env\.KHAYT_CONNECTOR_PAIRING !== '0',/);
  assert.doesNotMatch(main, /KHAYT_CONNECTORS !== '0'/, 'manifest connectors are not switched on by this');
});

test('lan-server: the plugin routes and pair-open ask the one switch; the state says it', () => {
  const ls = read('lib/lan-server.js');
  assert.match(ls, /enabled: \(\) => connectorPairing\.isEnabled\(\) && accepting\(\),/);
  assert.match(ls, /if \(!accepting\(\)\) return \{ ok: false, error: 'not_accepting' \};/);
  assert.match(ls, /accepting: accepting\(\) \}\);/);
});

test('the plugin is told the desktop\'s own path when pairing is closed (not the Mac\'s Settings ▸ Online)', () => {
  const cp = read('lib/main/connector-pairing.js');
  assert.match(cp, /open Connected apps in Khayt \(in the sidebar, under Production\), turn on Accept files from slicers, and click Pair a slicer/);
  assert.doesNotMatch(cp, /open Settings, Online, Connected apps/);
});

test('every new string is in all nine languages', () => {
  const keys = ['ca.accept_title', 'ca.accept_sub', 'ca.accept_off_note', 'ca.address_label', 'ca.octo_key_label', 'ca.key_show', 'ca.key_hide',
    'ca.key_new', 'ca.key_new_q', 'ca.accept_on_line', 'ca.accept_owner_only', 'ca.pair_needs_accept', 'ca.none_on', 'ca.none_off', 'ca.accept_pin_made'];
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const src = read(`renderer/locales/${lang}.js`);
    for (const k of keys) assert.ok(src.includes(`"${k}":`), `${lang}: ${k}`);
  }
});

// ── switching it on and off (Turki's sign-off, Nov 30) ──

function world({ pin, devices, online, listFails } = {}) {
  const calls = [];
  globalThis.settings = { onlineEnabled: !!online, lanApi: pin ? { pin, enabled: false, bindLan: false } : {} };
  globalThis.saveAll = () => calls.push('save');
  globalThis.startLanServer = async () => calls.push(['start', { ...globalThis.settings.lanApi }]);
  globalThis.toast = () => {};
  globalThis.document = { getElementById: () => null };
  globalThis.hubAPI = {
    setSlicerUpload: async (a) => { calls.push(['set', a.on]); return { ok: true, on: a.on }; },
    stopLanServer: async () => { calls.push('stop'); return { ok: true }; },
    listLanDevices: async () => { if (listFails) throw new Error('x'); return { ok: true, devices: devices || [] }; },
  };
  return calls;
}

test('on: the server starts on the network; a shop with no PIN gets an 8-digit one; an existing PIN is kept', async () => {
  let calls = world({});
  await CA.setAccepting(true);
  const start = calls.find((c) => Array.isArray(c) && c[0] === 'start')[1];
  assert.equal(start.bindLan, true);
  assert.equal(start.enabled, true);
  assert.match(start.pin, /^[1-9]\d{7}$/, 'minted');
  assert.deepEqual(calls.filter((c) => Array.isArray(c) && c[0] === 'set'), [['set', true]]);
  assert.ok(calls.findIndex((c) => Array.isArray(c) && c[0] === 'start') < calls.findIndex((c) => Array.isArray(c) && c[0] === 'set'), 'the server first, then the switch');
  calls = world({ pin: 'shop-own-pin-123' });
  await CA.setAccepting(true);
  assert.equal(calls.find((c) => Array.isArray(c) && c[0] === 'start')[1].pin, 'shop-own-pin-123', 'the shop\'s own PIN is never replaced');
});

test('on remembers whether the switch started the server: not when it was already running', async () => {
  world({ pin: '12345678' });
  await CA.setAccepting(true);
  assert.equal(globalThis.settings.lanApi.startedBySlicers, true, 'it was off: the switch started it');
  world({ pin: '12345678' });
  globalThis.settings.lanApi.enabled = true;
  await CA.setAccepting(true);
  assert.equal(globalThis.settings.lanApi.startedBySlicers, false, 'already running: not the switch\'s');
});

test('off never stops a server the switch did not start, nor one serving webhooks or API tokens', async () => {
  const mk = (lan, extra) => { const c = world({ pin: '12345678', devices: [] }); Object.assign(globalThis.settings.lanApi, { startedBySlicers: true }, lan); Object.assign(globalThis.settings, extra || {}); return c; };
  let calls = mk({ startedBySlicers: false });
  await CA.setAccepting(false);
  assert.ok(!calls.includes('stop'), 'not started by the switch: kept');
  for (const [lan, extra, why] of [[{ sallaWebhookSecret: 's' }, null, 'Salla'], [{ zidWebhookSecret: 'z' }, null, 'Zid'],
    [{ apiTokens: [{ id: 't' }] }, null, 'API token'], [{}, { shipping: { smsa: { webhookSecret: 'x' } } }, 'carrier webhook']]) {
    calls = mk(lan, extra);
    await CA.setAccepting(false);
    assert.ok(!calls.includes('stop'), why + ' keeps it');
  }
});

test('off: the server stops when only slicers used it; kept for a paired phone, online intake, or when the list cannot be read', async () => {
  let calls = world({ pin: '12345678', devices: [{ kind: 'connector' }] });
  globalThis.settings.lanApi.startedBySlicers = true;
  await CA.setAccepting(false);
  assert.ok(calls.includes('stop'), 'only a slicer: stopped');
  assert.equal(globalThis.settings.lanApi.enabled, false);
  calls = world({ pin: '12345678', devices: [{ kind: 'connector' }, { kind: 'phone' }] });
  globalThis.settings.lanApi.startedBySlicers = true;
  await CA.setAccepting(false);
  assert.ok(!calls.includes('stop'), 'a paired phone keeps it');
  calls = world({ pin: '12345678', devices: [], online: true });
  globalThis.settings.lanApi.startedBySlicers = true;
  await CA.setAccepting(false);
  assert.ok(!calls.includes('stop'), 'online intake keeps it');
  calls = world({ pin: '12345678', listFails: true });
  globalThis.settings.lanApi.startedBySlicers = true;
  await CA.setAccepting(false);
  assert.ok(!calls.includes('stop'), 'unknown counts as needed');
});
