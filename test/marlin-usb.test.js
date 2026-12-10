'use strict';
// Item 99, phases 1–2: a USB Marlin printer, read-only, tested against the practice printer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const acorn = require('acorn');
const walk = require('acorn-walk');
const MR = require('../lib/marlin-read.js');
const { createSession } = require('../lib/marlin-session.js');
const { createFakeMarlin } = require('./helpers/fake-marlin.js');

const ALLOWED_LINE = /^(?:M105|M114|M27|M115|M155 S(?:[0-9]|[1-5][0-9]|60))$/;
// Every hostile shape the #3229 review tried, plus the commands that act on a printer.
const HOSTILE = ['m105', 'M105 ', ' M105', '\tM105', 'M105\t', 'M105\nG28', 'M105;G28', 'M105 G28', 'M105\rG28', 'M105\u0000', 'Ｍ105', 'М105',
  'M0105', 'M0', 'M00105', 'M155 S061', 'M155 S-1', 'M155 S1e1', 'M155 S 5', 'M155 S5.5', 'M155 S5 P1', 'M155  S5', 'M155S5', 'M155 s5', 'M155 S٥',
  'M155 S５', 'M27 S2', 'M27 C', 'M114 D', 'M114 R', 'M114 E', 'M115 V', 'M1050', 'M105X', 'N1 M105*39', 'M105*37', 'M105 ', 'M105 ', 'M105\u0085',
  'M105 ', 'M105﻿', '﻿M105', 'M105​', 'M105\n', 'M105\r\n', 'M112', 'M108', 'M155 S60 ', 'M155 S600', 'M155 S06', 'M155 S00',
  'G28', 'G1 X10', 'G0 Z5', 'G29', 'M104 S200', 'M109 S200', 'M140 S60', 'M190 S60', 'M106 S255', 'M107', 'M23 file.gco', 'M24', 'M25', 'M26 S0',
  'M32 file.gco', 'M600', 'M410', 'M84', 'M17', 'M18', 'M500', 'M502', 'M503', 'M999', 'M997', 'M28 x.gco', 'M30 x.gco', 'M155', ''];
// eslint-disable-next-line no-new-wrappers
const NOT_TEXT = [new String('M105'), ['M105'], { toString() { return 'M105'; } }, null, undefined, 105];

test('the shared vectors are what the rules say (regenerate with scripts/write-marlin-reply-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-marlin-reply-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('THE GATE: only the five queries pass; every hostile shape and every acting command is refused', () => {
  for (const ok of ['M105', 'M114', 'M27', 'M115', 'M155 S0', 'M155 S2', 'M155 S60']) assert.equal(MR.checkCommand(ok).ok, true, ok);
  for (const bad of HOSTILE.concat(NOT_TEXT)) assert.equal(MR.checkCommand(bad).ok, false, JSON.stringify(String(bad)));
  // Exhaustively: of M0..M1999, M00..M01999 and G0..G1999, only the four bare queries pass.
  for (let n = 0; n < 2000; n++) for (const f of ['M' + n, 'M0' + n, 'G' + n]) {
    assert.equal(MR.checkCommand(f).ok, ['M105', 'M114', 'M27', 'M115'].includes(f), f);
  }
  let m155 = 0;
  for (let s = 0; s <= 999; s++) for (const f of ['M155 S' + s, 'M155 S0' + s]) if (MR.checkCommand(f).ok) m155 += 1;
  assert.equal(m155, 61, 'M155 S0..S60, written without leading zeros');
});

test('a refused line never reaches the port, for the whole hostile list', async () => {
  const port = createFakeMarlin();
  const s = createSession(port);
  for (const bad of HOSTILE.concat(NOT_TEXT)) {
    const r = await s.send(bad, 0);
    assert.equal(r.ok, false, JSON.stringify(String(bad)));
  }
  assert.deepEqual(port.written, []);
  assert.equal(s.state.refused, HOSTILE.length + NOT_TEXT.length);
});

test('a normal session: who it is, temperatures auto-reported, then position and SD progress, one at a time', async () => {
  const port = createFakeMarlin({ position: { x: 10, y: 20, z: 0.3, e: 1.2 } });
  const s = createSession(port);
  await s.start(0);
  assert.equal(s.state.status, 'ready');
  assert.equal(s.state.firmware.name, 'Marlin');
  assert.equal(s.state.firmware.machineType, 'Practice Printer');
  assert.equal(port.autoReportEvery, 2, 'asked for auto-reported temperatures');
  port.heat(210, 60);
  port.autoReportTick();
  assert.deepEqual(s.state.temps.hotends, [{ index: 0, current: 210, target: 210 }]);
  port.startSd(1000);
  port.advanceSd(250);
  s.tick(1000);
  s.tick(1100);
  assert.deepEqual(s.state.position, { x: 10, y: 20, z: 0.3, e: 1.2 });
  assert.deepEqual(s.state.sd, { printing: true, byte: 250, total: 1000, percent: 25 });
  assert.ok(port.written.every((l) => ALLOWED_LINE.test(l)), port.written.join(','));
  assert.ok(!port.written.includes('M105'), 'no M105 polling while temperatures are auto-reported');
});

test('#3229 review 1: ONE command in flight; the next only after ok or the timeout', async () => {
  const port = createFakeMarlin({ autoReport: false });
  const s = createSession(port, { cmdTimeoutMs: 5000 });
  await s.start(0);
  s.tick(1000);
  port.silence(true);                     // the printer stops answering: the query just sent waits
  s.tick(2000);
  const sentWhileWaiting = port.written.length;
  for (let t = 2100; t < 6900; t += 100) s.tick(t);
  assert.equal(port.written.length, sentWhileWaiting, 'nothing more until ok or timeout');
  assert.ok(s.inFlight, 'a command is waiting');
  s.tick(7200);                           // past cmdTimeoutMs: given up, the next may go
  assert.equal(s.state.timeouts, 1);
  assert.equal(port.written.length, sentWhileWaiting + 1);
});

test('#3229 review 1: no polling in the quiet states, only a slow heartbeat', async () => {
  for (const fault of ['runout', 'halt']) {
    const port = createFakeMarlin();
    const s = createSession(port, { heartbeatMs: 30000 });
    await s.start(0);
    s.tick(1);
    port[fault]();
    const before = port.written.length;
    for (let t = 2; t <= 600000; t += 1000) s.tick(t);      // 10 minutes
    const sent = port.written.slice(before);
    assert.ok(sent.length <= 21, `${fault}: ${sent.length} lines in 10 minutes`);
    assert.ok(sent.every((l) => l === 'M105' || l === 'M27'), sent.join(','));
  }
  // An hour of silence: not_responding, and only heartbeats.
  const port = createFakeMarlin({ autoReport: false });
  const s = createSession(port, { heartbeatMs: 30000 });
  await s.start(0);
  s.tick(1);
  port.silence(true);
  const before = port.written.length;
  for (let t = 2; t <= 3600000; t += 1000) s.tick(t);
  assert.equal(s.state.status, 'not_responding');
  assert.ok(port.written.length - before <= 130, `${port.written.length - before} lines in an hour of silence`);
});

const { OUTSTANDING_BUDGET } = require('../lib/marlin-session.js');

test('#3229 re-check: a runout lasting an hour never leaves more than the budget unread', async () => {
  const port = createFakeMarlin();
  const s = createSession(port, { heartbeatMs: 30000 });
  await s.start(0);
  s.tick(1);
  port.runout();
  port.block();                                   // paused for the user: it reads nothing
  for (let t = 2; t <= 3600000; t += 1000) {
    if (t % 2000 === 2) port.busy();              // Marlin's keepalive every 2 s
    s.tick(t);
    assert.ok(s.outstanding <= OUTSTANDING_BUDGET, `outstanding ${s.outstanding} at ${t}`);
  }
  assert.ok(port.maxUnreadBytes <= OUTSTANDING_BUDGET, `unread peaked at ${port.maxUnreadBytes} bytes`);
  assert.ok(port.written.every((l) => ALLOWED_LINE.test(l)));
  port.unblock();                                 // the user loaded filament: the unread lines answered in order
  assert.equal(s.outstanding, 0);
  assert.equal(port.unreadBytes, 0);
});

test('#3229 re-check: a 10-minute heating wait stays busy through temperature lines, within the budget', async () => {
  const port = createFakeMarlin();
  const s = createSession(port);
  await s.start(0);
  s.tick(1);
  port.block();                                   // M190 from the SD file: waiting for the bed
  port.busy();
  for (let t = 2; t <= 600000; t += 1000) {
    port.autoReportTick();                        // temperatures keep coming, with no ok
    if (t % 2000 === 2) port.busy();
    s.tick(t);
    assert.equal(s.state.status, 'busy', `left busy at ${t}`);
  }
  assert.ok(port.maxUnreadBytes <= OUTSTANDING_BUDGET, `unread peaked at ${port.maxUnreadBytes} bytes`);
  port.unblock();
  assert.equal(s.state.status, 'ready', 'the ok after the wait ends busy');
  assert.equal(s.outstanding, 0);
});

test('#3229 review 4: a flood of start lines re-handshakes at most once per handshakeMinMs', async () => {
  const port = createFakeMarlin();
  const s = createSession(port, { handshakeMinMs: 10000 });
  await s.start(0);
  s.tick(1);
  const before = port.written.length;
  for (let i = 0; i < 1000; i++) { s.receive('start', 100 + i); s.tick(100 + i); }
  assert.ok(port.written.length - before <= 2, `${port.written.length - before} writes for 1000 start lines`);
});

test('#3229 review 5/6: M155 clamped to 60, falls back to M105 when refused, and a throwing write disconnects', async () => {
  const port = createFakeMarlin();
  const s = createSession(port, { tempEveryMs: 120000 });
  await s.start(0);
  assert.ok(port.written.includes('M155 S60'));
  // A write that rejects M155: temperatures are polled instead.
  const w = []; const fns = [];
  const t = { write(l) { w.push(l); if (l.startsWith('M155')) return Promise.reject(new Error('x')); return Promise.resolve(); }, onLine(f) { fns.push(f); }, onClose() {}, close() {} };
  const s2 = createSession(t);
  await s2.start(0);
  s2.receive('Cap:AUTOREPORT_TEMP:1', 1); s2.receive('ok', 2);
  await new Promise((r) => setImmediate(r));
  for (let k = 0; k < 6; k++) { s2.tick(1000 * (k + 1)); s2.receive('ok', 1000 * (k + 1) + 1); }
  assert.ok(w.includes('M105'), w.join(','));
  // A write that throws: disconnected, nothing escapes.
  const s3 = createSession({ write() { throw new Error('boom'); }, onLine() {}, onClose() {}, close() {} });
  assert.doesNotThrow(() => { s3.receive('start', 1); s3.tick(2); });
  assert.equal(s3.state.status, 'disconnected');
});

test('#3229 review 2/3/7: lines clipped, caps bounded, numbers finite and in range', () => {
  const t0 = Date.now();
  const port = createFakeMarlin();
  const s = createSession(port);
  s.receive('FIRMWARE_NAME:' + ' '.repeat(200000), 1);
  for (let i = 0; i < 20000; i++) s.receive('Cap:X' + i + ':1', i);
  assert.ok(Date.now() - t0 < 2000, 'hostile input is read quickly');
  assert.equal(Object.keys(s.state.firmware.caps).length, MR.MAX_CAPS);
  assert.equal(MR.parseSdProgress('SD printing byte ' + '9'.repeat(400) + '/' + '9'.repeat(400)), null);
  assert.equal(MR.parseTemps('T:' + '9'.repeat(400) + ' /0'), null);
  assert.equal(MR.parseTemps('T99:20 /0'), null, 'hotend index bounded');
  assert.equal(MR.parseFirmware('FIRMWARE_NAME:Marlin 2 EXTRUDER_COUNT:999999999999').extruders, null);
  assert.ok(MR.parseFirmware('FIRMWARE_NAME:' + 'A'.repeat(1000) + ' 1').name.length <= 120);
  // A device that never sends a newline: the splitter holds no more than its buffer.
  const sp = MR.createLineSplitter(4096);
  const lines = sp.push('x'.repeat(10000));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].length <= MR.MAX_LINE);
  assert.equal(sp.pending, 0);
  assert.deepEqual(sp.push('ok\r\nT:20 /0 B:20 /0\npart'), ['ok', 'T:20 /0 B:20 /0']);
  assert.equal(sp.pending, 4);
});

test('#3229 review 8: runout only on the real triggers, and it clears when the print moves on', async () => {
  assert.equal(MR.classify('echo:  M412 S1 ; Filament runout sensor ON'), 'echo');
  assert.equal(MR.classify('//action:paused filament_runout'), 'runout');
  assert.equal(MR.classify('//action:out_of_filament'), 'runout');
  const port = createFakeMarlin();
  const s = createSession(port, { heartbeatMs: 1000 });
  await s.start(0);
  port.startSd(1000); port.advanceSd(100);
  s.tick(1); s.tick(2);
  port.runout();
  assert.equal(s.state.status, 'runout');
  port.advanceSd(50);                     // the shop loaded filament and the print went on
  for (let t = 3; t < 5000; t += 500) s.tick(t);
  assert.equal(s.state.status, 'ready');
});

test('PHASE 2 FAULTS still read right: unplugged, rebooted, garbled, busy', async () => {
  {
    const port = createFakeMarlin();
    const s = createSession(port);
    await s.start(0);
    port.unplug();
    assert.equal(s.state.status, 'disconnected');
    const before = port.written.length;
    s.tick(9999999);
    assert.equal(port.written.length, before);
  }
  {
    const port = createFakeMarlin();
    const s = createSession(port, { handshakeMinMs: 10000 });
    await s.start(0);
    s.tick(20000);
    port.reboot();
    s.tick(40000);
    assert.equal(s.state.status, 'ready', 'asked again who it is, and answered');
    assert.equal(port.autoReportEvery, 2, 'auto-report asked for again after the reboot lost it');
  }
  {
    const port = createFakeMarlin();
    const s = createSession(port);
    await s.start(0);
    port.heat(205, 55); port.autoReportTick();
    const temps = JSON.stringify(s.state.temps);
    port.garble(3);
    s.receive('\u0000\u0001~~##', 1);
    assert.ok(s.state.garbled >= 1);
    assert.equal(JSON.stringify(s.state.temps), temps);
  }
  {
    const port = createFakeMarlin();
    const s = createSession(port);
    await s.start(0);
    port.busy();
    assert.equal(s.state.status, 'busy');
    port.autoReportTick();
    assert.equal(s.state.status, 'busy', 'a temperature line does not end busy');
    s.receive('ok', 1);
    assert.equal(s.state.status, 'ready', 'an ok does');
  }
});

test('across every fault, only allowlisted queries were ever written', async () => {
  const port = createFakeMarlin();
  const s = createSession(port);
  await s.start(0);
  for (let t = 1; t < 120; t++) {
    if (t === 5) port.reboot();
    if (t === 10) port.garble(2);
    if (t === 15) port.runout();
    if (t === 20) port.halt();
    if (t === 40) port.busy();
    port.autoReportTick();
    s.tick(t * 1000);
  }
  assert.ok(port.written.length > 5);
  assert.deepEqual(port.written.filter((l) => !ALLOWED_LINE.test(l)), []);
});

test('STRUCTURALLY: the session calls transport.write in one place, inside send, after the gate', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'marlin-session.js'), 'utf8');
  const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
  const writes = [];
  walk.ancestor(ast, {
    CallExpression(n, _s, ancestors) {
      const c = n.callee;
      const isWrite = c.type === 'MemberExpression' && ((!c.computed && c.property.name === 'write') || (c.computed && c.property.value === 'write'));
      if (!isWrite) return;
      const fn = [...ancestors].reverse().find((a) => a.type === 'FunctionDeclaration');
      writes.push(fn && fn.id ? fn.id.name : null);
    },
  });
  assert.deepEqual(writes, ['send'], 'every .write( call is inside send');
  const sendSrc = src.slice(src.indexOf('function send('), src.indexOf('function handshake('));
  assert.ok(sendSrc.indexOf('MR.checkCommand(line)') < sendSrc.indexOf('transport.write('), 'the gate comes first');
  assert.match(sendSrc, /if \(!c\.ok\) \{ state\.refused \+= 1; return/);
  assert.match(sendSrc, /transport\.write\(c\.line\)/, 'what is written is the checked line');
});
