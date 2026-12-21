/**
 * lib/phone-printer-send-host.js, the parts the LAN test cannot reach cheaply: the send log across a
 * restart (24 hours; a send cut off mid-way reads failed), which paths are the three send routes and
 * so are judged on "send" (H1), and which attached files a phone may be offered (never a link, never
 * a name that is a path).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Host = require('../lib/phone-printer-send-host.js');

test('the send log keeps a send across a restart; one cut off mid-way reads failed (interrupted); 24 hours and no more', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-sendlog-'));
  try {
    const p = path.join(dir, 'sends.json');
    let t = Date.parse('2026-12-21T10:00:00Z');
    const now = () => t;
    const a = Host.createSendLog({ fs, path: p, now });
    a.put('send-aaaaaaaaaaaaaaaa', { machineId: 'M1', who: 'device:x', state: 'sending', at: new Date(t).toISOString() });
    a.put('send-bbbbbbbbbbbbbbbb', { machineId: 'M1', who: 'device:x', state: 'sent', at: new Date(t).toISOString() });
    const b = Host.createSendLog({ fs, path: p, now });
    assert.deepEqual(
      { state: b.entry('send-aaaaaaaaaaaaaaaa').state, reason: b.entry('send-aaaaaaaaaaaaaaaa').reason, message: b.entry('send-aaaaaaaaaaaaaaaa').message },
      { state: 'failed', reason: 'send-failed', message: 'interrupted' });
    assert.equal(b.entry('send-bbbbbbbbbbbbbbbb').state, 'sent');
    t += Host.KEEP_MS - 1;
    assert.ok(b.entry('send-bbbbbbbbbbbbbbbb'), 'still held just under a day');
    t += 2;
    assert.equal(b.entry('send-bbbbbbbbbbbbbbbb'), null, 'gone after a day');
    // An unreadable log starts empty rather than throwing.
    fs.writeFileSync(p, '{not json');
    assert.equal(Host.createSendLog({ fs, path: p, now }).entry('send-bbbbbbbbbbbbbbbb'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the three send routes, and only they, are judged on "send" (H1); a job called "sends" is not a files route', () => {
  const send = ['/api/printer/M1/files', '/api/printer/M1/send', '/api/printer/sends/abc', '/api/printer/M%201/send'];
  const control = ['/api/printer/M1/pause', '/api/printer/M1/stop', '/api/printer/M1/bed-clear',
    '/api/printer/M1/send/extra', '/api/printers/M1/send', '/api/printer//send'];
  for (const p of send) assert.equal(Host.printerVerb(p), 'send', p);
  for (const p of control) assert.equal(Host.printerVerb(p), 'control', p);
  assert.deepEqual(Host.routeOf('/api/printer/M%201/send'), { route: 'send', machineId: 'M 1' });
  assert.deepEqual(Host.sendStatusRoute('/api/printer/sends/send-1'), { route: 'status', sendId: 'send-1' });
  assert.equal(Host.routeOf('/api/printer/%E0%A4%A/send'), null, 'a broken escape is no route');
});

test('a phone is offered the job\'s attached files only: never a name that is a path, never a link', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-attached-'));
  try {
    fs.writeFileSync(path.join(dir, 'J1-a.gcode'), 'G28\n');
    fs.writeFileSync(path.join(os.tmpdir(), 'khayt-outside.gcode'), 'G28\n');
    fs.symlinkSync(path.join(os.tmpdir(), 'khayt-outside.gcode'), path.join(dir, 'J1-link.gcode'));
    const job = { attachedFiles: [
      { filename: 'J1-a.gcode', originalName: 'part.gcode' },
      { filename: '../J1-a.gcode', originalName: 'escape.gcode' },
      { filename: 'J1-link.gcode', originalName: 'link.gcode' },
      { filename: 'J1-missing.gcode' },
      { filename: 'J1-a.gcode', originalName: 'sent.gcode', fromVisitor: true },
      { filename: 'J1-a.gcode', originalName: 'part.stl', fromVisitor: true },
      null,
    ] };
    const out = Host.attachedFiles(job, { dir, fs, path });
    // A visitor's file is judged on both its names: a G-code stored under a model's name is still kept back.
    assert.deepEqual(out.map((f) => f.name), ['part.gcode']);
    assert.equal(out[0].fullPath, path.join(dir, 'J1-a.gcode'));
    assert.ok(out[0].slicedAt, 'a G-code says when it was written');
    assert.match(Host.fileId(out[0].fullPath), /^f[0-9a-f]{31}$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(path.join(os.tmpdir(), 'khayt-outside.gcode'), { force: true });
  }
});

test('lastFinishedByMachine: the latest completedAt per machine; anything unreadable skipped', () => {
  assert.deepEqual(Host.lastFinishedByMachine([
    { machineId: 'M1', completedAt: '2026-12-20T10:00:00Z' },
    { machineId: 'M1', completedAt: '2026-12-21T10:00:00Z' },
    { machineId: 'M2', completedAt: 'nope' },
    { completedAt: '2026-12-21T10:00:00Z' },
    null,
  ]), { M1: Date.parse('2026-12-21T10:00:00Z') });
});
