'use strict';
// Item 99, phases 1–2: a USB Marlin printer, read-only, tested against the practice printer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const MR = require('../lib/marlin-read.js');
const { createSession } = require('../lib/marlin-session.js');
const { createFakeMarlin } = require('./helpers/fake-marlin.js');

const ALLOWED_LINE = /^(?:M105|M114|M27|M115|M155 S(?:[0-9]|[1-5][0-9]|60))$/;

test('the shared vectors are what the rules say (regenerate with scripts/write-marlin-reply-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-marlin-reply-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('THE GATE: only the five queries pass; everything that moves, heats, extrudes, starts or stops is refused', () => {
  for (const ok of ['M105', 'M114', 'M27', 'M115', 'M155 S0', 'M155 S2', 'M155 S60']) assert.equal(MR.checkCommand(ok).ok, true, ok);
  const refused = [
    'G28', 'G1 X10', 'G0 Z5', 'G29', 'M104 S200', 'M109 S200', 'M140 S60', 'M190 S60', 'M106 S255', 'M107',
    'M23 file.gco', 'M24', 'M25', 'M26 S0', 'M32 file.gco', 'M600', 'M108', 'M112', 'M410', 'M84', 'M17', 'M18',
    'M500', 'M502', 'M503', 'M999', 'M997', 'M28 x.gco', 'M30 x.gco', 'M155 S61', 'M155', 'M27 S5', 'M105 S1',
    'm105', ' M105', 'M105 ', 'M105;', 'M105 ;c', 'N1 M105*39', 'M105\nG28', 'M105\rG28', 'M105\u0000', '', 'M1050', 'M11',
  ];
  for (const bad of refused) assert.equal(MR.checkCommand(bad).ok, false, JSON.stringify(bad));
  assert.equal(MR.checkCommand(105).ok, false);
  assert.deepEqual(MR.ALLOWED, ['M105', 'M155', 'M114', 'M27', 'M115']);
});

test('a refused line never reaches the port, even asked for directly', async () => {
  const port = createFakeMarlin();
  const s = createSession(port);
  for (const bad of ['G28', 'M104 S200', 'M24', 'M105\nG28']) {
    const r = await s.send(bad);
    assert.equal(r.ok, false, bad);
  }
  assert.deepEqual(port.written, []);
  assert.equal(s.state.refused, 4);
});

test('a normal session: who it is, then temperatures (auto-reported), position and SD progress', async () => {
  const port = createFakeMarlin({ position: { x: 10, y: 20, z: 0.3, e: 1.2 } });
  const s = createSession(port);
  await s.start();
  assert.equal(s.state.status, 'ready');
  assert.equal(s.state.firmware.name, 'Marlin');
  assert.equal(s.state.firmware.machineType, 'Practice Printer');
  assert.equal(s.state.firmware.caps.AUTOREPORT_TEMP, true);
  assert.equal(port.autoReportEvery, 2, 'asked for auto-reported temperatures');
  port.heat(210, 60);
  port.autoReportTick();
  assert.deepEqual(s.state.temps.hotends, [{ index: 0, current: 210, target: 210 }]);
  assert.deepEqual(s.state.temps.bed, { current: 60, target: 60 });
  port.startSd(1000);
  port.advanceSd(250);
  s.tick(1_000_000);
  assert.deepEqual(s.state.position, { x: 10, y: 20, z: 0.3, e: 1.2 });
  assert.deepEqual(s.state.sd, { printing: true, byte: 250, total: 1000, percent: 25 });
  assert.ok(port.written.every((l) => ALLOWED_LINE.test(l)), port.written.join(','));
  assert.ok(!port.written.includes('M105'), 'no M105 polling while temperatures are auto-reported');
});

test('a printer without auto-report is polled with M105', async () => {
  const port = createFakeMarlin({ autoReport: false });
  const s = createSession(port);
  await s.start();
  s.tick(1_000_000);
  assert.ok(port.written.includes('M105'));
  assert.ok(!port.written.some((l) => l.startsWith('M155')));
  assert.equal(s.state.temps.hotends.length, 1);
});

test('PHASE 2 FAULTS: unplugged, rebooted, garbled, runout, halted, busy, silent', async () => {
  // Unplugged: disconnected, and nothing more is written.
  {
    const port = createFakeMarlin();
    const s = createSession(port);
    await s.start();
    port.unplug();
    assert.equal(s.state.status, 'disconnected');
    const before = port.written.length;
    s.tick(9_999_999);
    assert.equal(port.written.length, before, 'a disconnected session asks nothing');
  }
  // Rebooted (a reset or a power blip): status rebooted, readings cleared, asked again who it is, then ready.
  {
    const port = createFakeMarlin();
    const s = createSession(port);
    await s.start();
    port.heat(200, 60);
    port.autoReportTick();
    assert.ok(s.state.temps);
    const handshakesBefore = port.written.filter((l) => l === 'M115').length;
    port.reboot();
    assert.equal(port.written.filter((l) => l === 'M115').length, handshakesBefore + 1, 'asked M115 again');
    assert.equal(s.state.status, 'ready', 'the fresh handshake answered');
    assert.equal(port.autoReportEvery, 2, 'auto-report asked for again after the reboot lost it');
  }
  // Garbled lines: counted, never crash, never change the readings.
  {
    const port = createFakeMarlin();
    const s = createSession(port);
    await s.start();
    port.heat(205, 55);
    port.autoReportTick();
    const temps = JSON.stringify(s.state.temps);
    port.garble(3);
    s.receive('\u0000\u0001~~##', 1);
    assert.ok(s.state.garbled >= 1);
    assert.equal(JSON.stringify(s.state.temps), temps);
    assert.notEqual(s.state.status, 'disconnected');
  }
  // Runout: shown as runout; Khayt sends nothing in answer (M108 is not on the allowlist).
  {
    const port = createFakeMarlin();
    const s = createSession(port);
    await s.start();
    const before = port.written.length;
    port.runout();
    assert.equal(s.state.status, 'runout');
    assert.equal(port.written.length, before, 'nothing sent in answer to a runout');
  }
  // Halted: shown with its message, read-only.
  {
    const port = createFakeMarlin();
    const s = createSession(port);
    await s.start();
    port.halt('Thermal Runaway, system stopped! Heater_ID: 0');
    assert.equal(s.state.status, 'halted');
    assert.match(s.state.lastError, /Thermal Runaway/);
  }
  // Busy, then answering again.
  {
    const port = createFakeMarlin();
    const s = createSession(port);
    await s.start();
    port.busy();
    assert.equal(s.state.status, 'busy');
    port.autoReportTick();
    assert.equal(s.state.status, 'ready');
  }
  // Silent (a hung board): not_responding after staleMs, from the last line it sent.
  {
    const port = createFakeMarlin();
    const s = createSession(port, { staleMs: 10000 });
    s.receive('ok', 1000);
    port.silence(true);
    s.tick(5000);
    assert.notEqual(s.state.status, 'not_responding');
    s.tick(11001);
    assert.equal(s.state.status, 'not_responding');
  }
});

test('across every fault, only allowlisted queries were ever written', async () => {
  const port = createFakeMarlin();
  const s = createSession(port);
  await s.start();
  for (let t = 0; t < 30; t++) {
    if (t === 5) port.reboot();
    if (t === 10) port.garble(2);
    if (t === 15) port.runout();
    if (t === 20) port.halt();
    port.autoReportTick();
    s.tick(t * 1000);
  }
  assert.ok(port.written.length > 5);
  assert.deepEqual(port.written.filter((l) => !ALLOWED_LINE.test(l)), []);
});

test('the session file writes only through the gate (no transport.write outside send)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'marlin-session.js'), 'utf8');
  assert.equal((src.match(/transport\.write\(/g) || []).length, 1);
  assert.match(src, /const c = MR\.checkCommand\(line\);\s*if \(!c\.ok\)/);
});
