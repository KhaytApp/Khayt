'use strict';
/**
 * lib/main/outbound-fetch.js: the desktop's gate for the "make no internet
 * calls" switch (P8 PR 2), and the read before the book is in memory that
 * keeps Sentry from starting while the shop is offline.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createOutboundGate, OutboundBlocked, isBlocked, offlineAtStartup } = require('../lib/main/outbound-fetch.js');

function gate(over = {}) {
  let settings = over.settings === undefined ? {} : over.settings;
  let local = over.local || {};
  let countOff = !!over.countOff;
  let t = 1_700_000_000_000;
  const g = createOutboundGate({
    getSettings: () => settings, readLocal: () => local, writeLocal: (v) => { local = v; },
    readInstallCountOff: () => countOff, now: () => t,
  });
  return { g, set: (s) => { settings = s; }, setCountOff: (v) => { countOff = v; }, tick: () => { t += 1000; } };
}

test('online, nothing changes; offline, a purpose is refused and counted', () => {
  const { g, set } = gate();
  assert.equal(g.check('updates').allowed, true);
  set({ network: { offline: true } });
  const r = g.check('updates');
  assert.deepEqual([r.allowed, r.reason], [false, 'offline']);
  assert.deepEqual(g.blocked().updates.count, 1);
  assert.throws(() => g.gate('cloud'), (e) => e instanceof OutboundBlocked && isBlocked(e) && e.purpose === 'cloud' && e.reason === 'offline');
  set({ network: { offline: true, keep: ['cloud'] } });
  assert.equal(g.gate('cloud').reason, 'kept');
});

test('opted-out is not a block: telemetryConsent asks often, and most shops never opt in', () => {
  const { g } = gate({ settings: { telemetry: { crashOptIn: false } } });
  for (let i = 0; i < 5; i++) assert.equal(g.check('crash-reports').reason, 'opted-out');
  assert.equal(g.blocked()['crash-reports'], undefined);
});

test('this computer can be stricter, and the install count keeps its own switch (D3)', () => {
  const { g, setCountOff, tick } = gate();
  assert.equal(g.check('install-count').allowed, true);
  setCountOff(true); tick();   // read at most once a second
  assert.equal(g.check('install-count').reason, 'opted-out');
  g.setLocal({ offline: true });
  assert.equal(g.check('webhooks').reason, 'offline-here');
  assert.equal(g.local().offline, true);
  g.setLocal({ offline: 'yes' });
  assert.equal(g.local().offline, false, 'setLocal writes a boolean');
});

test('the book not read yet: wait', () => {
  const { g } = gate({ settings: null });
  assert.equal(g.check('install-count').reason, 'settings-unknown');
});

test('for(purpose) gates before the real fetch, every time', async () => {
  const { g, set } = gate();
  let calls = 0;
  const f = g.for('storage', async () => { calls += 1; return 'ok'; });
  assert.equal(await f('https://s3.example.com'), 'ok');
  set({ network: { offline: true } });
  await assert.rejects(f('https://s3.example.com'), (e) => isBlocked(e));
  assert.equal(calls, 1);
});

test('describe carries the counts for the Settings list', () => {
  const { g } = gate({ settings: { network: { offline: true } } });
  g.check('updates'); g.check('updates');
  const row = g.describe().find((r) => r.purpose === 'updates');
  assert.deepEqual([row.allowed, row.blockedCount, typeof row.lastBlockedAt], [false, 2, 'string']);
});

test('offlineAtStartup: the store or this computer says offline; unreadable fails toward offline', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-outbound-'));
  const store = path.join(dir, 'khayt-store.json'), local = path.join(dir, 'network-local.json');
  fs.writeFileSync(store, JSON.stringify({ settings: { telemetry: { crashOptIn: true } } }));
  assert.equal(offlineAtStartup(fs, store, local), false);
  fs.writeFileSync(store, JSON.stringify({ settings: { network: { offline: true } } }));
  assert.equal(offlineAtStartup(fs, store, local), true);
  fs.writeFileSync(store, JSON.stringify({ settings: { network: { offline: false } } }));
  fs.writeFileSync(local, JSON.stringify({ offline: true }));
  assert.equal(offlineAtStartup(fs, store, local), true, 'this computer');
  fs.rmSync(local);
  fs.writeFileSync(store, '{"settings":{"network":{"offline":true');
  assert.equal(offlineAtStartup(fs, store, local), true, 'a cut-off file');
  fs.writeFileSync(store, JSON.stringify({ settings: { network: { offline: 'true' } } }));
  assert.equal(offlineAtStartup(fs, store, local), true, 'read as the runtime gate reads it: present and not false');
  fs.writeFileSync(local, JSON.stringify({ offline: 1 }));
  fs.writeFileSync(store, JSON.stringify({ settings: {} }));
  assert.equal(offlineAtStartup(fs, store, local), true, 'this computer, written as 1');
  fs.rmSync(local);
  assert.equal(offlineAtStartup(fs, path.join(dir, 'none.json'), local), true, 'no store: Sentry would not start anyway');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cloud: the last sync after this computer turns the switch on, and only it (design §1.4; reviews of #2628)', async () => {
  const { g, set, tick } = gate({ settings: {} });
  assert.equal(g.check('cloud').allowed, true);
  // A change that arrives from elsewhere (a pull, the LAN) opens nothing.
  set({ network: { offline: true } }); g.observe();
  await assert.rejects(g.lastPush(async () => g.gate('cloud')), (e) => isBlocked(e));
  // This computer's window saves it: the window opens.
  set({}); g.observe({ fromSave: true }); set({ network: { offline: true } }); g.observe({ fromSave: true });
  // Only the sync's own chain passes; another cloud call meanwhile is refused.
  let other = null;
  const push1 = g.lastPush(async () => {
    g.gate('cloud');
    try { g.gate('cloud'); } catch (_) { /* same chain: fine */ }
    return { conflict: true };   // a 409: someone pushed since
  });
  try { g.gate('cloud'); other = 'passed'; } catch (e) { other = e.reason; }
  assert.deepEqual(await push1, { conflict: true });
  assert.equal(other, 'offline', 'a vault upload or the lead-time publisher is not the sync');
  // The 409 did not spend it: pull and push again go through.
  assert.deepEqual(await g.lastPull(async () => { g.gate('cloud'); return { pulled: 1 }; }), { pulled: 1 });
  assert.deepEqual(await g.lastPush(async () => { g.gate('cloud'); return { ok: 1 }; }), { ok: 1 });
  // Landed: closed.
  await assert.rejects(g.lastPush(async () => g.gate('cloud')), (e) => isBlocked(e));
  // Opened and never used for 30 s: none later.
  set({}); g.observe({ fromSave: true }); set({ network: { offline: true } }); g.observe({ fromSave: true });
  for (let i = 0; i < 31; i++) tick();
  await assert.rejects(g.lastPush(async () => g.gate('cloud')), (e) => isBlocked(e));
  // This computer's own switch is not the shop's: no window for it.
  set({}); g.observe({ fromSave: true }); g.setLocal({ offline: true });
  await assert.rejects(g.lastPush(async () => g.gate('cloud')), (e) => isBlocked(e) && e.reason === 'offline-here');
});

test('cloud with a book on disk that cannot be read: not held back (it is how such a shop restores)', () => {
  let unreadable = true;
  const g = createOutboundGate({ getSettings: () => null, readLocal: () => ({}), bookUnreadable: () => unreadable });
  assert.equal(g.check('cloud').allowed, true);
  assert.equal(g.check('updates').reason, 'settings-unknown', 'only cloud');
  unreadable = false;
  assert.equal(g.check('cloud').reason, 'settings-unknown');
});

test('PR 3 wiring: every cloud request asks the gate', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const cc = read('lib/cloud-client.js');
  assert.match(cc, /return async \(\{ method, path, body(?:, headers)? \}\) => \{\s*\n\s*await askGate\(base \+ path, opts\.purpose === 'storefront' \|\| opts\.purpose === 'switch-sync' \? opts\.purpose : 'cloud'\);/);
  assert.match(cc, /const base = validateCloudBaseUrl\(baseUrl\);\s*\n\s*await askGate\(base\);\s*\n\s*\/\/ outbound: cloud\s*\n\s*const res = await fetch\(`\$\{base\}\/v1\/shops\/\$\{seg\(shopId\)\}\/intake/);
  const main = read('main.js');
  assert.match(main, /cloudClient\.setOutboundGate\(\(purpose, url\) => outboundGate\.gateFor\(purpose, url\)\);/);
  assert.equal((main.match(/outboundFetch: outboundGate\.for\('cloud'\),/g) || []).length, 2, 'both vault clients');
  assert.match(main, /outboundGate\.lastPush\(\(\) => cloudBackend\.push\(snapshot\)\)/);
  assert.match(main, /outboundGate\.lastPull\(\(\) => cloudBackend\.pull\(\)\)/);
  assert.match(main, /outboundGate\.observe\(\{ fromSave: true \}\)/);
  for (const f of ['lib/main/vault-backup.js', 'lib/main/vault-links.js']) assert.match(read(f), /fetch: cloudFetch\(\)/, f);
  // The gate throws before any fetch: no gate set means no change (tests, other callers).
  const C = require('../lib/cloud-client.js');
  C.setOutboundGate(() => { const e = new Error('blocked'); e.code = 'outbound.blocked'; throw e; });
  return C.httpTransport('https://cloud.khaytapp.com', 't')({ method: 'GET', path: '/v1/x' })
    .then(() => assert.fail('should not send'), (e) => assert.equal(e.code, 'outbound.blocked'))
    .finally(() => C.setOutboundGate(null));
});

test('the switch going on purges what was saved up before it (D5), once per change', () => {
  let purged = 0;
  let settings = {};
  let local = {};
  const g = createOutboundGate({ getSettings: () => settings, readLocal: () => local, writeLocal: (v) => { local = v; }, onOffline: () => { purged += 1; } });
  g.check('updates');
  assert.equal(purged, 0);
  settings = { network: { offline: true } };
  g.check('updates'); g.check('cloud');
  assert.equal(purged, 1, 'once');
  settings = {}; g.check('updates');
  g.setLocal({ offline: true });
  assert.equal(purged, 2, 'this computer\'s switch too');
});

test('PR 4: gateFor — a purpose, or lan for the shop\'s own network, resolved while offline', async () => {
  let settings = { network: { offline: true } };
  let answers = [{ address: '192.168.1.9' }];
  const looked = [];
  const g = createOutboundGate({ getSettings: () => settings, readLocal: () => ({}), lookup: async (h) => { looked.push(h); return answers; } });
  await assert.rejects(g.gateFor('messaging', 'https://api.mailgun.net/'), (e) => isBlocked(e) && e.reason === 'offline');
  // A self-hosted ntfy on the LAN, by its .local (multicast DNS) name: resolved, every answer on the LAN.
  assert.equal((await g.gateFor('messaging', 'http://ntfy.local/topic')).allowed, true);
  answers = [{ address: '192.168.1.9' }, { address: '93.184.216.34' }];
  await assert.rejects(g.gateFor('messaging', 'http://ntfy.local/topic'), (e) => isBlocked(e) && e.purpose === 'messaging' && e.reason === 'offline', 'one public answer: not the shop\'s network, so judged as messaging');
  assert.equal(g.blocked().lan.reason, 'lan-host-public', 'and the lan refusal is counted');
  // A name that only LOOKS local (.lan, .internal, one label) is never resolved for a
  // purpose other than lan while offline: a unicast resolver can carry it upstream
  // (review of 4.12.0, LOW-5). It is judged as the purpose it is.
  looked.length = 0;
  answers = [{ address: '192.168.1.9' }];
  for (const url of ['http://ntfy.lan/topic', 'http://mail.internal/', 'http://octopi/']) {
    await assert.rejects(g.gateFor('messaging', url), (e) => isBlocked(e) && e.purpose === 'messaging' && e.reason === 'offline', url);
  }
  assert.deepEqual(looked, [], 'no name went to the resolver');
  // For lan itself (a printer by name), the name is still resolved and checked.
  assert.equal((await g.gateFor('lan', 'http://octopi/')).allowed, true);
  assert.deepEqual(looked, ['octopi']);
  answers = [];
  await assert.rejects(g.gateFor('lan', 'http://octopi/'), (e) => isBlocked(e), 'no answer: refused');
  // An IP literal on the LAN needs no lookup.
  assert.equal((await g.gateFor('webhooks', 'http://10.0.0.7:8080/hook')).allowed, true);
  // Kept messaging still goes, by any name (review of #2629).
  settings = { network: { offline: true, keep: ['messaging'] } };
  answers = [{ address: '93.184.216.34' }];
  assert.equal((await g.gateFor('messaging', 'http://ntfy.local/topic')).reason, 'kept');
  assert.equal((await g.gateFor('messaging', 'http://ntfy.lan/topic')).reason, 'kept');
  // Online: no lookup at all, today's behaviour.
  settings = {};
  answers = [{ address: '8.8.8.8' }];
  assert.equal((await g.gateFor('messaging', 'http://ntfy.lan/topic')).allowed, true);
  assert.equal((await g.gateFor('messaging', 'https://api.mailgun.net/')).allowed, true);
});

test('PR 4: the runtime belt — offline, only the LAN and hosts a gated call just asked for', async () => {
  let settings = { network: { offline: true, keep: ['storage'] } };
  let t = 1000;
  const g = createOutboundGate({ getSettings: () => settings, readLocal: () => ({}), now: () => t });
  assert.equal(g.beltAllows('http://192.168.1.40/api'), true);
  assert.equal(g.beltAllows('https://evil.example.com/x'), false, 'unrouted');
  assert.equal(g.blocked().unrouted.count, 1);
  await g.gateFor('storage', 'https://s3.amazonaws.com/bucket/k');   // kept: noted
  assert.equal(g.beltAllows('https://s3.amazonaws.com/bucket/other'), true);
  t += 6 * 60 * 1000;
  assert.equal(g.beltAllows('https://s3.amazonaws.com/bucket/other'), false, 'the note expires');
  settings = {};
  assert.equal(g.beltAllows('https://evil.example.com/x'), true, 'online: everything passes, as today');
  assert.equal(g.beltAllows('/relative'), true, 'not the internet');
});

test('PR 4 wiring: every library call asks lib/outbound-hook.js; main sets it and wraps the global fetch', async () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const [f, p] of [['lib/s3-client.js', 'storage'], ['lib/gdrive-client.js', 'storage'], ['lib/sms.js', 'messaging'],
    ['lib/main/payment-links.js', 'payments'], ['lib/makerrun-library.js', 'makerrun'], ['lib/makerrun-v1.js', 'makerrun'],
    ['lib/makerrun-account.js', 'makerrun'], ['lib/orca-filament-install.js', 'catalogues'], ['lib/zatca-crypto.js', 'tax-authority'],
    ['lib/custom-smtp.js', 'messaging'], ['lib/lan-server.js', 'tunnel']]) {
    assert.match(read(f), new RegExp(`ask\\('${p}'`), f);
  }
  assert.match(read('lib/webhook-send.js'), /OutboundHook\.ask\(deps\.purpose \|\| 'webhooks', url\)/);
  const main = read('main.js');
  assert.match(main, /require\('\.\/lib\/outbound-hook\.js'\)\.setOutboundGate\(\(purpose, url\) => outboundGate\.gateFor\(purpose, url\)\);/);
  assert.match(main, /globalThis\.fetch = function outboundBelt\(input, init\)/);
  for (const p of ['exchange-rates', 'messaging', 'ai']) assert.match(main, new RegExp(`outboundRefusal\\('${p}'`), p);
  assert.match(main, /GD\.exchangeCode\(outboundGate\.for\('storage'\)/);
  assert.match(main, /await outboundGate\.gateFor\('catalogues', url\);/);
  // A blocked integration answers in the one shape the window reads (PR 5).
  const H = require('../lib/outbound-hook.js');
  H.setOutboundGate(async (purpose) => { const e = new Error('x'); e.code = 'outbound.blocked'; e.purpose = purpose; e.reason = 'offline'; throw e; });
  try {
    const W = require('../lib/webhook-send.js');
    assert.deepEqual(await W.postPinned('https://example.com/hook', {}), { ok: false, error: 'outbound.blocked', blocked: { purpose: 'webhooks', reason: 'offline' } });
    const S = require('../lib/custom-smtp.js');
    assert.deepEqual((await S.sendCustomSmtp({ host: 'smtp.example.com', from: 'a@b.c', to: 'd@e.f', subject: 's', html: 'h' })).blocked, { purpose: 'messaging', reason: 'offline' });
  } finally { H.setOutboundGate(null); }
});

test('review of #2629: hosts noted while online let nothing through once the switch is on; kept calls gated without a URL are noted', () => {
  let settings = {};
  const g = createOutboundGate({ getSettings: () => settings, readLocal: () => ({}) });
  g.noteHost('https://cloud.khaytapp.com/v1/active');   // online: not noted
  settings = { network: { offline: true, keep: ['install-count'] } };
  g.check('updates');                                   // the switch goes on: the list is cleared
  assert.equal(g.beltAllows('https://cloud.khaytapp.com/v1/active'), false);
  g.noteHost('https://cloud.khaytapp.com/v1/active');   // a kept count, gated without its URL
  assert.equal(g.beltAllows('https://cloud.khaytapp.com/v1/active'), true);
  // The book not read yet: the belt reads the switch as it was at start.
  const g2 = createOutboundGate({ getSettings: () => null, readLocal: () => ({}), startupOffline: true });
  assert.equal(g2.beltAllows('https://example.com/'), false);
  const g3 = createOutboundGate({ getSettings: () => null, readLocal: () => ({}), startupOffline: false });
  assert.equal(g3.beltAllows('https://example.com/'), true);
});

test('review of #2629: an unreadable book holds back only the automatic calls home', () => {
  const g = createOutboundGate({ getSettings: () => null, readLocal: () => ({}), bookUnreadable: () => true });
  for (const p of ['cloud', 'messaging', 'storage', 'ai', 'payments']) assert.equal(g.check(p).allowed, true, p);
  for (const p of ['updates', 'install-count', 'crash-reports', 'usage-stats']) assert.equal(g.check(p).reason, 'settings-unknown', p);
});

test('review of 4.12.0, MED-2: an unreadable book never overrides THIS computer\'s own offline switch', async () => {
  const g = createOutboundGate({ getSettings: () => null, readLocal: () => ({ offline: true }), bookUnreadable: () => true });
  // The integrations a person starts, the non-fetch transports among them (webhook-send's
  // https.request, custom SMTP, the tunnel), and Khayt Cloud: none goes out.
  for (const p of ['cloud', 'messaging', 'storage', 'ai', 'payments', 'webhooks', 'tunnel', 'storefront']) {
    const r = g.check(p);
    assert.deepEqual([r.allowed, r.reason], [false, 'offline-here'], p);
    await assert.rejects(g.gateFor(p, 'https://example.com/x'), (e) => e.code === 'outbound.blocked' && e.reason === 'offline-here', p);
  }
  // And the same computer with its own switch off still lets the shop restore through Khayt Cloud.
  const g2 = createOutboundGate({ getSettings: () => null, readLocal: () => ({}), bookUnreadable: () => true });
  assert.equal(g2.check('cloud').allowed, true);
});

test('round 2 (Nov 22): only the owner changes the switch under the staff lock, the book\'s and this computer\'s', () => {
  const PP = require('../lib/main/printer-permission.js');
  const ops = [{ id: 'own', roleKey: 'owner' }, { id: 'mgr', roleKey: 'manager' }, { id: 'op', roleKey: 'operator' }];
  const book = (lock, who, network) => ({ settings: { operatorLockEnabled: lock, activeOperatorId: who, network }, operators: ops });
  assert.equal(PP.mayChangeNetwork(book(false, null)), true, 'lock off: anyone, as RBAC has always said');
  assert.equal(PP.mayChangeNetwork(book(true, 'own')), true);
  for (const who of ['mgr', 'op', null, 'gone']) assert.equal(PP.mayChangeNetwork(book(true, who)), false, String(who));
  assert.equal(PP.mayChangeNetwork(null), false, 'no book read: no');
  // The book: a manager's save that turns the switch off is put back as it is on disk.
  const disk = book(true, 'mgr', { offline: true, keep: ['storefront'] });
  const g = PP.guardSave(book(true, 'mgr', { offline: false }), disk);
  assert.deepEqual(g.store.settings.network, { offline: true, keep: ['storefront'] });
  assert.ok(g.refused.includes('settings.network'));
  // The owner's goes through.
  const go = PP.guardSave(book(true, 'own', { offline: false }), book(true, 'own', { offline: true }));
  assert.deepEqual(go.store.settings.network, { offline: false });
  assert.ok(!go.refused.includes('settings.network'));
  // This computer's own switch: main asks the same rule first.
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const h = main.slice(main.indexOf("ipcMain.handle('hub:outbound-set-local'"));
  assert.match(h.slice(0, 400), /if \(!PrinterPermission\.mayChangeNetwork\(bookForPrivacyCheck\(\)\)\) return \{ ok: false, error: 'not_permitted' \};/);
});

test('round 2 (Nov 22): the online store\'s cloud routes ask `storefront`, every other cloud request `cloud`', async () => {
  const CC = require('../lib/cloud-client.js');
  const asked = [];
  const realFetch = global.fetch;
  global.fetch = async () => ({ status: 200, json: async () => ({ ok: true, catalog: null, views: 0, carts: 0, orders: 0, items: [] }) });
  CC.setOutboundGate(async (purpose, url) => { asked.push([purpose, new URL(url).pathname]); });
  try {
    const base = 'https://cloud.example.com';
    await CC.putCatalog(base, 'S1', 't', { items: [] });
    await CC.getCatalog(base, 'S1', 't');
    await CC.storefrontStats(base, 'S1', 't');
    await CC.putLeadTime(base, 'S1', 't', null);
    await CC.listPublished(base, 'S1', 't');
    await CC.health(base);
  } finally {
    global.fetch = realFetch;
    CC.setOutboundGate(null);
  }
  assert.deepEqual(asked.map((a) => a[0]), ['storefront', 'storefront', 'storefront', 'storefront', 'cloud', 'cloud']);
  // Kept alone, the online store goes and the cloud does not, and the reverse.
  const { createOutboundGate } = require('../lib/main/outbound-fetch.js');
  const g = createOutboundGate({ getSettings: () => ({ network: { offline: true, keep: ['storefront'] } }), readLocal: () => ({}) });
  assert.equal(g.check('storefront').allowed, true);
  assert.equal(g.check('cloud').allowed, false);
});

test('review: main\'s own writers may not change the outbound switch either (store-io LOCK_SETTINGS)', async () => {
  const fs2 = require('node:fs'); const os = require('node:os');
  const { createStoreIo } = require('../lib/store-io.js');
  const dir = fs2.mkdtempSync(path.join(os.tmpdir(), 'khayt-netlock-'));
  let held = {};
  const io = createStoreIo({ app: { getPath: () => dir }, fs: fs2, safeStorage: { isEncryptionAvailable: () => false },
    safeJsonParse: require('../lib/safe-json.js').safeJsonParse, crypto: require('node:crypto'),
    onStoreUpdated: (d) => { held = d; }, getStore: () => held });
  await io.persistLanStoreUpdate({ settings: { network: { offline: true } }, printLog: [] });
  await assert.rejects(io.updateStoreOnDisk((cur) => ({ ...cur, settings: { ...cur.settings, network: { offline: false } } })), /settings\.network/);
  await io.updateStoreOnDisk((cur) => ({ ...cur, printLog: [{ id: 'a' }] }));
  fs2.rmSync(dir, { recursive: true, force: true });
});

test('switch-sync: ONE person-started GET through the shop\'s switch, set by main only, never through this computer\'s own', () => {
  let t = 1000;
  const settings = { network: { offline: true, changedAt: '2026-11-22T10:00:00.000Z' } };   // set here: not via cloud
  let local = {};
  const g = createOutboundGate({ getSettings: () => settings, readLocal: () => local, writeLocal: (v) => { local = v; }, now: () => t });
  assert.equal(g.check('switch-sync').allowed, false, 'the shop is offline and the switch did not come through Khayt Cloud');
  g.allowSwitchSyncOnce();
  const r = g.check('switch-sync');
  assert.equal(r.allowed, true);
  assert.equal(r.person, true);
  assert.equal(g.check('switch-sync').allowed, false, 'once');
  g.allowSwitchSyncOnce();
  assert.equal(g.check('cloud').allowed, false, 'only switch-sync, never the rest of Khayt Cloud');
  t += 21000;
  assert.equal(g.check('switch-sync').allowed, false, 'it lapses within seconds of the answer');
  // This computer's own switch: a computer offline by its own switch makes no call.
  g.setLocal({ offline: true });
  g.allowSwitchSyncOnce();
  assert.equal(g.check('switch-sync').allowed, false);
  // Not reachable from the window: no IPC names it.
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const pre = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.doesNotMatch(pre, /allowSwitchSyncOnce/);
  assert.equal((main.match(/allowSwitchSyncOnce/g) || []).length, 2, 'only handed to network-switch-sync');
  // One rule with the Mac's gate: the shared token, not a timer of our own.
  const gate = fs.readFileSync(path.join(__dirname, '..', 'lib', 'main', 'outbound-fetch.js'), 'utf8');
  assert.match(gate, /const mine = Outbound\.answerToken\(now\(\)\);/);
  assert.doesNotMatch(gate, /personSyncUntil/);
});

test('review of the shared token: the person\'s call spends it whatever it decides; a poll after it, or a cancelled one, cannot use it', () => {
  let t = 1000;
  const settings = { network: { offline: false } };   // the shop still online at the answer
  let local = {};
  const g = createOutboundGate({ getSettings: () => settings, readLocal: () => local, writeLocal: (v) => { local = v; }, now: () => t });
  // (a) The person's GET goes while online ('ok'); the shop then goes offline;
  // the next automatic poll inside 20 s must not ride the person's answer.
  g.allowSwitchSyncOnce();
  assert.equal(g.check('switch-sync').reason, 'ok');
  settings.network = { offline: true };
  t += 1000;
  assert.equal(g.check('switch-sync').allowed, false, 'the poll after it is refused');
  // (b) The person's call never reached the gate: its cancel ends the token.
  const cancel = g.allowSwitchSyncOnce();
  cancel();
  assert.equal(g.check('switch-sync').allowed, false, 'cancelled');
  // A cancel from an older answer does not end a newer one.
  const old = g.allowSwitchSyncOnce();
  g.allowSwitchSyncOnce();
  old();
  assert.equal(g.check('switch-sync').allowed, true, 'the newer answer still lets its one call through');
  // (c) Refused at this computer's own switch: that was the person's call; it is spent.
  g.allowSwitchSyncOnce();
  g.setLocal({ offline: true });
  assert.equal(g.check('switch-sync').reason, 'offline-here');
  g.setLocal({});
  assert.equal(g.check('switch-sync').allowed, false, 'spent by the refused call');
  // (d) The clock set back inside the window: the token is dead.
  g.allowSwitchSyncOnce();
  t -= 5000;
  assert.equal(g.check('switch-sync').allowed, false);
});
