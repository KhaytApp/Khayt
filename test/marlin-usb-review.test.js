// #3272 review (Fable, Dec 11): the window's own switch gate, a Disconnect that wins over a connect still
// asking or opening, the port given up when the switch goes off, and the port closed when the read ends on
// its own. renderer/marlin-usb.js, renderer/marlin-usb-ui.js, lib/marlin-session.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const U = require('../renderer/marlin-usb.js');
const S = require('../lib/marlin-session.js');
const { createFakeMarlin } = require('./helpers/fake-marlin.js');

function deferred() { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; }

function rig(o) {
  const opts = o || {};
  const opened = [];
  const closed = [];
  const forgotten = [];
  const port = {
    open: async (cfg) => { opened.push(cfg); if (opts.openGate) await opts.openGate.p; },
    close: async () => { closed.push(1); },
    forget: async () => { forgotten.push(1); },
  };
  const serial = { requests: 0, requestPort: async () => { serial.requests++; return port; } };
  let on = opts.on !== false;
  const env = {
    serial,
    ask: opts.ask || (async () => true),
    enabled: () => on,
    now: () => 1000,
    setInterval: () => 1,
    clearInterval: () => {},
    transport: () => createFakeMarlin(),
  };
  return { c: U.createConnector(env), port, serial, opened, closed, forgotten, turn: (v) => { on = v; } };
}

test('the switch off in the window: no chooser, no question, no open (a port Electron granted itself included)', async () => {
  const r = rig({ on: false });
  let asked = 0;
  r.c = U.createConnector({ serial: r.serial, ask: async () => { asked++; return true; }, enabled: () => false, transport: () => createFakeMarlin() });
  assert.deepEqual(await r.c.connect({ port: r.port }), { ok: false, reason: 'off' }, 'Connect again on a port the window holds');
  assert.deepEqual(await r.c.connect(), { ok: false, reason: 'off' });
  assert.equal(r.serial.requests, 0);
  assert.equal(asked, 0);
  assert.equal(r.opened.length, 0);
  // A switch that throws, or says anything but true: off.
  for (const enabled of [() => { throw new Error('x'); }, () => 'yes']) {
    const c = U.createConnector({ serial: r.serial, ask: async () => true, enabled });
    assert.deepEqual(await c.connect(), { ok: false, reason: 'off' });
  }
});

test('switched off while the question is open: a yes opens nothing', async () => {
  const gate = deferred();
  const r = rig({ ask: () => gate.p });
  const pending = r.c.connect();
  await new Promise((x) => setImmediate(x));
  r.turn(false);
  gate.resolve(true);
  assert.deepEqual(await pending, { ok: false, reason: 'cancelled' });
  assert.equal(r.opened.length, 0);
  assert.equal(r.c.phase, 'idle');
});

test('Disconnect while asking: the pending connect never opens the port', async () => {
  const gate = deferred();
  const r = rig({ ask: () => gate.p });
  const pending = r.c.connect();
  await new Promise((x) => setImmediate(x));
  assert.equal(r.c.phase, 'asking');
  r.c.disconnect();
  gate.resolve(true);
  assert.deepEqual(await pending, { ok: false, reason: 'cancelled' });
  assert.equal(r.opened.length, 0, 'never opened');
  assert.equal(r.c.session, null);
  assert.equal(r.c.phase, 'idle');
});

test('Disconnect while opening: the port is closed again and never kept', async () => {
  const openGate = deferred();
  const r = rig({ openGate });
  const pending = r.c.connect();
  for (let i = 0; i < 5 && r.c.phase !== 'opening'; i++) await new Promise((x) => setImmediate(x));
  assert.equal(r.c.phase, 'opening');
  r.c.disconnect();
  openGate.resolve();
  assert.deepEqual(await pending, { ok: false, reason: 'cancelled' });
  await new Promise((x) => setImmediate(x));
  assert.equal(r.opened.length, 1);
  assert.equal(r.closed.length, 1, 'closed again');
  assert.equal(r.c.session, null, 'no session');
  assert.equal(r.c.port, null, 'not kept');
  assert.equal(r.c.phase, 'idle');
  // The next connect is a fresh one and works.
  assert.deepEqual(await r.c.connect(), { ok: true });
});

test('forget: disconnects and gives up the port (port.forget), so Connect again goes back through the chooser', async () => {
  const r = rig();
  assert.deepEqual(await r.c.connect(), { ok: true });
  r.c.forget();
  await new Promise((x) => setImmediate(x));
  assert.equal(r.forgotten.length, 1);
  assert.equal(r.c.port, null);
  assert.equal(r.c.phase, 'idle');
  // A port with no forget (an older Electron): still disconnected and dropped.
  const old = rig();
  delete old.port.forget;
  await old.c.connect();
  old.c.forget();
  assert.equal(old.c.port, null);
});

test('the read ending on its own (no unplug, no Disconnect): the session closes the port, so Connect again can open it', () => {
  const fns = [];
  let closes = 0;
  const transport = { write: () => {}, onLine: () => {}, onClose: (fn) => fns.push(fn), close: () => { closes++; } };
  const s = S.createSession(transport, {});
  for (const fn of fns) fn();   // the read loop ended (an error)
  assert.equal(s.state.status, 'disconnected');
  assert.equal(closes, 1, 'the port is closed');
  for (const fn of fns) fn();
  assert.equal(closes, 1, 'once');
  // A close the shop asked for is not closed twice either.
  const fns2 = [];
  let closes2 = 0;
  const t2 = { write: () => {}, onLine: () => {}, onClose: (fn) => fns2.push(fn), close: () => { closes2++; for (const fn of fns2) fn(); } };
  const s2 = S.createSession(t2, {});
  s2.close();
  assert.equal(closes2, 1);
});

test('the screens: the switch reaches every connector, and switching off forgets each port', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'marlin-usb-ui.js'), 'utf8');
  assert.match(src, /Usb\.createConnector\(Object\.assign\(\{ serial: e\.serial, ask, now, enabled: on \}/);
  assert.match(src, /if \(!on\(\)\) for \(const c of connectors\.values\(\)\) if \(c\.phase !== 'idle' \|\| c\.port\) c\.forget\(\);/);
});
