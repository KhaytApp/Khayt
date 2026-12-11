// Item 103 (Dev Hub Dec 11): Web Serial for the app's own top-level page only, the port the shop just
// picked, nothing kept across launches (lib/main/serial-permission.js). One test per refusal.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSerialGate, portView } = require('../lib/main/serial-permission.js');

const APP_URL = 'file:///Applications/Khayt.app/Contents/Resources/app.asar/renderer/index.html';
const wc = (url) => ({ getURL: () => url });
const PORTS = [{ portId: 'p1', portName: 'cu.usbserial-1410', displayName: 'USB Serial' }, { portId: 'p2', portName: 'cu.Bluetooth' }];

function rig(extra) {
  const app = wc(APP_URL);
  const asked = [];
  const timers = [];
  let on = true;
  const g = createSerialGate(Object.assign({
    enabled: () => on,
    appContents: () => app,
    ask: (ports, nonce) => asked.push({ ports, nonce }),
    setTimeout: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimeout: (t) => { t.cleared = true; },
  }, extra || {}));
  const pick = () => { const got = []; const ev = { prevented: false, preventDefault() { this.prevented = true; } }; g.select(ev, PORTS, app, (id) => got.push(id)); return { got, ev, nonce: asked.length ? asked[asked.length - 1].nonce : null }; };
  return { g, app, asked, timers, pick, turn: (v) => { on = v; } };
}

test('check: serial is the app window\'s top page only', () => {
  const { g, app } = rig();
  assert.equal(g.check(app, 'serial', 'file://', { requestingUrl: APP_URL, isMainFrame: true }), true);
  assert.equal(g.check(app, 'serial', 'file://', { requestingUrl: APP_URL }), true, 'top frame when not said otherwise');
  assert.equal(g.check(app, 'camera', 'file://', { requestingUrl: APP_URL }), null, 'not serial: left to the camera rule');
});

test('check refuses a webview, a popup or another window (another webContents), even on an app URL', () => {
  const { g } = rig();
  for (const other of [wc(APP_URL), wc('file:///tmp/release-notes.html'), wc('khayt://popup')]) {
    assert.equal(g.check(other, 'serial', 'file://', { requestingUrl: other.getURL(), isMainFrame: true }), false);
  }
});

test('check refuses a subframe of the app window (a plugin\'s or an editor\'s frame)', () => {
  const { g, app } = rig();
  assert.equal(g.check(app, 'serial', 'file://', { requestingUrl: APP_URL, isMainFrame: false }), false);
});

test('check refuses a page not on the app\'s own scheme, and everything before the window exists', () => {
  const { g, app } = rig();
  for (const url of ['https://example.com/', 'http://localhost:3000/', 'data:text/html,x', '', undefined]) {
    assert.equal(g.check(app, 'serial', url, { requestingUrl: url, isMainFrame: true }), false, String(url));
  }
  const none = createSerialGate({ enabled: () => true, appContents: () => null, ask: () => {} });
  assert.equal(none.check(wc(APP_URL), 'serial', 'file://', { requestingUrl: APP_URL }), false);
});

test('the chooser: always handled here; another webContents gets an empty answer and is never asked', () => {
  const { g, asked } = rig();
  const got = [];
  const ev = { prevented: false, preventDefault() { this.prevented = true; } };
  g.select(ev, PORTS, wc(APP_URL), (id) => got.push(id));
  assert.equal(ev.prevented, true, 'Electron\'s default never picks a port');
  assert.deepEqual(got, ['']);
  assert.equal(asked.length, 0);
  const off = createSerialGate({ enabled: () => true, appContents: () => wc('https://example.com/'), ask: () => asked.push(1) });
  const w = off.select;
  const got2 = [];
  w({ preventDefault() {} }, PORTS, null, (id) => got2.push(id));
  assert.deepEqual(got2, ['']);
});

test('the shop picks a port in the list: that one is granted, and only that one', () => {
  const { g, app, asked, pick } = rig();
  const r = pick();
  assert.deepEqual(asked[0].ports, [{ portId: 'p1', name: 'USB Serial' }, { portId: 'p2', name: 'cu.Bluetooth' }]);
  assert.equal(g.answer(app, r.nonce, 'p1'), true);
  assert.deepEqual(r.got, ['p1']);
  assert.equal(g.device({ deviceType: 'serial', origin: 'file://', device: { portId: 'p1' } }), true);
  assert.equal(g.device({ deviceType: 'serial', origin: 'file://', device: { portId: 'p2' } }), false, 'not picked');
});

test('Cancel, a port not offered, a stale nonce or another sender: empty, nothing granted', () => {
  for (const [label, act] of [
    ['cancel', (g, app, n) => g.answer(app, n, '')],
    ['not offered', (g, app, n) => g.answer(app, n, 'p9')],
    ['not text', (g, app, n) => g.answer(app, n, { portId: 'p1' })],
  ]) {
    const { g, app, pick } = rig();
    const r = pick();
    assert.equal(act(g, app, r.nonce), false, label);
    assert.deepEqual(r.got, [''], label);
    assert.deepEqual(g.granted, [], label);
  }
  const { g, app, pick } = rig();
  const r = pick();
  assert.equal(g.answer(app, 'sp0-forged', 'p1'), false, 'stale nonce');
  assert.equal(g.answer(wc(APP_URL), r.nonce, 'p1'), false, 'another webContents');
  assert.deepEqual(r.got, [], 'still waiting for the real answer');
  assert.equal(g.answer(app, r.nonce, 'p2'), true);
  assert.deepEqual(r.got, ['p2']);
});

test('one chooser at a time; no answer in time is Cancel; a window that cannot be asked is Cancel', () => {
  const { g, app, pick, timers } = rig();
  const first = pick();
  const second = pick();
  assert.deepEqual(second.got, [''], 'a second request while one is open');
  timers[0].fn();
  assert.deepEqual(first.got, [''], 'timed out');
  assert.equal(g.answer(app, first.nonce, 'p1'), false, 'too late');
  assert.deepEqual(g.granted, []);
  const t = rig({ ask: () => { throw new Error('window gone'); } });
  const r = t.pick();
  assert.deepEqual(r.got, ['']);
  assert.equal(t.g.pending, null);
  const answered = rig();
  const a = answered.pick();
  answered.g.answer(answered.app, a.nonce, 'p1');
  assert.equal(answered.timers[0].cleared, true, 'the timer is cleared on an answer');
});

test('device permission: serial ports picked in THIS process only; nothing survives a relaunch; no HID or USB', () => {
  const { g, app, pick } = rig();
  const r = pick();
  g.answer(app, r.nonce, 'p1');
  assert.equal(g.device({ deviceType: 'serial', origin: 'https://example.com', device: { portId: 'p1' } }), false, 'not the app');
  assert.equal(g.device({ deviceType: 'hid', origin: 'file://', device: { portId: 'p1' } }), false);
  assert.equal(g.device({ deviceType: 'usb', origin: 'file://', device: {} }), false);
  assert.equal(g.device({ deviceType: 'serial', origin: 'file://' }), false, 'no device');
  const relaunched = rig().g;
  assert.equal(relaunched.device({ deviceType: 'serial', origin: 'file://', device: { portId: 'p1' } }), false);
});

test('a port as the window sees it: plain text, capped', () => {
  assert.deepEqual(portView({ portId: 'a\u0000b', displayName: '<b>x</b>\u001b[2J' + 'y'.repeat(200) }),
    { portId: 'ab', name: ('<b>x</b>[2J' + 'y'.repeat(200)).slice(0, 120) });
  // The list is capped too.
  const many = Array.from({ length: 100 }, (_, i) => ({ portId: 'p' + i, portName: 'n' + i }));
  const big = rig();
  big.g.select({ preventDefault() {} }, many, big.app, () => {});
  assert.equal(big.asked[0].ports.length, 64);
});

test('main.js wires the gate: check before the camera rule, the chooser, the device handler', () => {
  const main = require('fs').readFileSync(require('path').join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /const serialOk = SerialGate\.check\(webContents, permission, origin, details\);\s*if \(serialOk !== null\) return serialOk;/);
  assert.match(main, /session\.defaultSession\.on\('select-serial-port', \(event, portList, webContents, callback\) => SerialGate\.select\(event, portList, webContents, callback\)\)/);
  assert.match(main, /session\.defaultSession\.setDevicePermissionHandler\(\(details\) => SerialGate\.device\(details\)\)/);
  assert.match(main, /ipcMain\.on\('serial:chosen', \(e, nonce, portId\) => \{ SerialGate\.answer\(e\.sender, nonce, portId\); \}\)/);
});

test('the preview switch off (settings.usbPrinters): main refuses serial whatever the window does', () => {
  const { g, app, asked, pick, turn } = rig();
  // Granted while on, then switched off: the check, the chooser, an answer and the device check all refuse.
  const first = pick();
  assert.equal(g.answer(app, first.nonce, 'p1'), true);
  turn(false);
  assert.equal(g.check(app, 'serial', 'file://', { requestingUrl: APP_URL, isMainFrame: true }), false);
  assert.equal(g.device({ deviceType: 'serial', origin: 'file://', device: { portId: 'p1' } }), false, 'a port granted while on no longer passes');
  const before = asked.length;
  const r = pick();
  assert.equal(r.ev.prevented, true);
  assert.deepEqual(r.got, ['']);
  assert.equal(asked.length, before, 'the sheet is never asked for');
  // Switched off while the sheet is open: the answer grants nothing.
  turn(true);
  const open = pick();
  turn(false);
  assert.equal(g.answer(app, open.nonce, 'p2'), false);
  assert.deepEqual(open.got, ['']);
  assert.deepEqual(g.granted, ['p1']);
  turn(true);
  assert.equal(g.device({ deviceType: 'serial', origin: 'file://', device: { portId: 'p2' } }), false);
  // No switch given, or one that throws: off.
  for (const enabled of [undefined, () => 'yes', () => { throw new Error('x'); }]) {
    const z = createSerialGate({ enabled, appContents: () => app, ask: () => asked.push(1) });
    assert.equal(z.check(app, 'serial', 'file://', { requestingUrl: APP_URL }), false);
  }
});

test('main reads the switch from the book it holds, settings.usbPrinters === true', () => {
  const main = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /createSerialGate\(\{\s*enabled: \(\) => !!\(lanServerStore && lanServerStore\.settings && lanServerStore\.settings\.usbPrinters === true\),/);
});
