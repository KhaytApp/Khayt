// Item 103 (a), Figma 270:151: connecting a USB Marlin printer from the window (renderer/marlin-usb.js).
// Asked before EVERY open, Cancel unless the shop says yes, never reconnects by itself, the tick cleared
// whenever the port goes; and the bytes only ever come from the read-only session (#3229).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const U = require('../renderer/marlin-usb.js');
const { checkCommand } = require('../lib/marlin-read.js');
const { createFakeMarlin } = require('./helpers/fake-marlin.js');

// A Web Serial port that opens into the practice printer, and a window's timers that a test steps by hand.
function rig(opts) {
  const o = opts || {};
  const printers = [];
  const opened = [];
  const port = { open: async (cfg) => { opened.push(cfg); if (o.openFails) throw new Error('in use'); } };
  const listeners = new Map();
  const serial = {
    requests: 0,
    requestPort: async () => { serial.requests++; if (o.noPick) throw Object.assign(new Error('No port selected'), { name: 'NotFoundError' }); return port; },
    addEventListener: (k, fn) => listeners.set(k, fn),
    removeEventListener: (k) => listeners.delete(k),
  };
  let t = 1000;
  const timers = new Map();
  let nextId = 1;
  const asked = [];
  const env = {
    serial,
    ask: async (p) => { asked.push(p); return typeof o.answer === 'function' ? o.answer(asked.length) : o.answer; },
    now: () => t,
    setInterval: (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; },
    clearInterval: (id) => timers.delete(id),
    transport: () => { const p = createFakeMarlin(); printers.push(p); return p; },
  };
  const step = (ms) => { const end = t + ms; while (t < end) { t += U.TICK_MS; for (const x of [...timers.values()]) x.fn(); } };
  return { env, port, serial, opened, printers, timers, asked, step, listeners, c: U.createConnector(env) };
}

test('Cancel on the question opens nothing and sends nothing', async () => {
  for (const answer of [false, undefined, 'yes', 1, () => { throw new Error('closed'); }]) {
    const r = rig({ answer });
    assert.deepEqual(await r.c.connect(), { ok: false, reason: 'cancelled' }, String(answer));
    assert.equal(r.asked.length, 1, 'asked');
    assert.equal(r.opened.length, 0, 'never opened');
    assert.equal(r.printers.length, 0, 'no transport');
    assert.equal(r.timers.size, 0, 'no tick');
    assert.equal(r.c.phase, 'idle');
  }
});

test('the chooser closed without a pick: nothing is asked or opened', async () => {
  const r = rig({ noPick: true, answer: true });
  assert.deepEqual(await r.c.connect(), { ok: false, reason: 'no_port' });
  assert.equal(r.asked.length, 0);
  assert.equal(r.opened.length, 0);
});

test('no Web Serial in this window: refused, nothing asked', async () => {
  const c = U.createConnector({ ask: async () => true });
  assert.deepEqual(await c.connect(), { ok: false, reason: 'no_serial' });
});

test('yes: opened at the machine\'s speed (115200 unless 250000), then the session talks read-only', async () => {
  for (const [given, want] of [[undefined, 115200], [250000, 250000], [9600, 115200], ['250000', 115200]]) {
    const r = rig({ answer: true });
    assert.deepEqual(await r.c.connect({ baudRate: given }), { ok: true });
    assert.deepEqual(r.opened, [{ baudRate: want }]);
  }
  const r = rig({ answer: true });
  await r.c.connect();
  r.step(60000);
  const p = r.printers[0];
  assert.equal(p.written[0], 'M115', 'asks who it is first');
  assert.ok(p.written.length > 10);
  assert.ok(p.written.every((l) => checkCommand(l).ok), 'only allowlisted queries reach the port');
  assert.equal(r.c.session.state.status, 'ready');
  assert.equal(r.timers.size, 1, 'one tick');
});

test('unplugged: the tick stops and NOTHING reconnects, however long it waits', async () => {
  const r = rig({ answer: true });
  await r.c.connect();
  r.step(5000);
  r.printers[0].unplug();
  assert.equal(r.c.session.state.status, 'disconnected');
  assert.equal(r.c.phase, 'idle');
  assert.equal(r.timers.size, 0, 'tick cleared');
  r.step(3600000);
  assert.equal(r.opened.length, 1, 'opened once, never again');
  assert.equal(r.serial.requests, 1);
  assert.equal(r.asked.length, 1);
  assert.equal(r.printers.length, 1);
});

test('the cable pulled (navigator.serial disconnect) closes the session and clears the tick', async () => {
  const r = rig({ answer: true });
  await r.c.connect();
  r.listeners.get('disconnect')({ target: { other: true } });
  assert.notEqual(r.c.session.state.status, 'disconnected', 'another port going away: nothing');
  assert.equal(r.timers.size, 1);
  r.listeners.get('disconnect')({ target: r.port });
  assert.equal(r.c.session.state.status, 'disconnected');
  assert.equal(r.timers.size, 0);
  assert.equal(r.listeners.has('disconnect'), false, 'listener removed');
});

test('Connect again asks again, every time, even on the port already picked', async () => {
  const r = rig({ answer: (n) => n !== 3 });
  await r.c.connect();
  r.c.disconnect();
  assert.equal(r.timers.size, 0, 'Disconnect clears the tick');
  assert.deepEqual(await r.c.connect({ port: r.port }), { ok: true });
  assert.equal(r.serial.requests, 1, 'the chooser skipped');
  r.c.disconnect();
  assert.deepEqual(await r.c.connect({ port: r.port }), { ok: false, reason: 'cancelled' }, 'a third time: Cancel');
  assert.equal(r.asked.length, 3, 'asked before every open');
  assert.equal(r.opened.length, 2);
});

test('one connection at a time; a port that will not open leaves nothing running', async () => {
  const r = rig({ answer: true });
  await r.c.connect();
  assert.deepEqual(await r.c.connect(), { ok: false, reason: 'busy' });
  const f = rig({ answer: true, openFails: true });
  const out = await f.c.connect();
  assert.equal(out.reason, 'open_failed');
  assert.equal(f.c.phase, 'idle');
  assert.equal(f.timers.size, 0);
  assert.equal(f.printers.length, 0);
});

// The Web Serial transport itself, over web streams like a real SerialPort's.
test('the Web Serial transport: lines split and clipped, a newline added, the end of the stream is a close', async () => {
  let push;
  const writes = [];
  let portClosed = false;
  const port = {
    readable: new ReadableStream({ start(c) { push = c; } }),
    writable: new WritableStream({ write(chunk) { writes.push(new TextDecoder().decode(chunk)); } }),
    close: async () => { portClosed = true; },
  };
  const tr = U.webSerialTransport(port);
  const lines = [];
  let closes = 0;
  tr.onLine((l) => lines.push(l));
  tr.onClose(() => { closes++; });
  const enc = new TextEncoder();
  push.enqueue(enc.encode('ok\nT:20'));
  push.enqueue(enc.encode('.0 /0.0\r\n' + 'x'.repeat(600) + '\n'));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(lines.slice(0, 2), ['ok', 'T:20.0 /0.0']);
  assert.equal(lines[2].length, 512, 'clipped');
  await tr.write('M105');
  assert.deepEqual(writes, ['M105\n']);
  push.close();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(closes, 1);
  await assert.rejects(tr.write('M105'), /closed/);
  tr.close();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(portClosed, true);
  assert.equal(closes, 1, 'reported once');
});
