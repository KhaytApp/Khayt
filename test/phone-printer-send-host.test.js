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

/* ONE sendId, ONE PRINT (Dev Hub, Dec 22): a phone can ask the same start again long after the first,
 * so the computer keeps a start for 30 days, and sends nothing it could not first write down. */
const DAY = 24 * 60 * 60 * 1000;
function shop(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-sendonce-'));
  const w = { t: Date.parse('2026-12-21T10:00:00Z'), uploads: [], disk: fs, hang: false };
  const store = {
    printLog: [{ id: 'J1', status: 'printing', parts: [] }],
    machines: [{ id: 'M1', printerApi: { type: 'moonraker', host: '192.168.1.50' }, clearsOwnBed: true }],
  };
  const gcode = path.join(dir, 'a.gcode');
  /** The app started: a new log read from disk, and a new host. */
  w.start = () => {
    const now = () => w.t;
    const log = Host.createSendLog({ fs: w.disk, path: path.join(dir, 'sends.json'), now });
    return Host.createPhonePrinterSendHost({
      getStore: () => store, getLive: () => ({ state: 'ready', lastUpdated: w.t }), now, log,
      jobFiles: () => [{ name: 'a.gcode', fullPath: gcode }], facts: async () => ({ ok: true, name: 'a.gcode', sliced: false }),
      upload: async (m, f, start) => { w.uploads.push(start); if (w.hang) await new Promise(() => {}); return { ok: true, started: start }; },
      recordRun: async () => {},
    });
  };
  w.body = (start) => ({ sendId: 'send-cccccccccccccccc', jobId: 'J1', file: Host.fileId(gcode), start });
  return Promise.resolve(run(w)).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}
const settle = () => new Promise((r) => setTimeout(r, 5));
const failing = (names, code = 'ENOSPC') => new Proxy(fs, { get: (o, k) => (names.includes(k) ? () => { throw Object.assign(new Error(code), { code }); } : o[k]) });

test('a start asked again a day later, the app restarted in between, is told how it went and starts nothing; after 30 days it is forgotten', () => shop(async (w) => {
  assert.equal((await w.start().send('M1', w.body(true), 'device:x')).status, 202);
  await settle();
  w.t += 25 * 60 * 60 * 1000;
  const again = await w.start().send('M1', w.body(true), 'device:x');
  assert.deepEqual([again.status, again.body.state], [200, 'printing']);
  w.t += 28 * DAY;
  assert.equal((await w.start().send('M1', w.body(true), 'device:x')).status, 200);
  await settle();
  assert.deepEqual(w.uploads, [true]);
  w.t += DAY;
  assert.equal(w.start().status('send-cccccccccccccccc', 'device:x').status, 404);
}));

test('the app closed mid-upload: the same start a day later is told it was interrupted, and starts nothing', () => shop(async (w) => {
  w.hang = true;
  await w.start().send('M1', w.body(true), 'device:x');
  await settle();
  w.t += 25 * 60 * 60 * 1000;
  const again = await w.start().send('M1', w.body(true), 'device:x');
  assert.deepEqual([again.body.state, again.body.message], ['failed', 'interrupted']);
  await settle();
  assert.deepEqual(w.uploads, [true]);
}));

test('a file alone is still forgotten after 24 hours', () => shop(async (w) => {
  await w.start().send('M1', w.body(false), 'device:x');
  await settle();
  w.t += DAY;
  assert.equal(w.start().status('send-cccccccccccccccc', 'device:x').status, 404);
}));

for (const call of ['writeFileSync', 'renameSync']) {
  test(`the log cannot be saved (${call}): the send is refused, nothing reaches the printer, and it goes once the disk is well`, () => shop(async (w) => {
    w.disk = failing([call]);
    const host = w.start();
    for (const start of [true, false]) {
      const r = await host.send('M1', w.body(start), 'device:x');
      assert.equal(r.status, 500);
      assert.equal(r.body.reason, 'send-failed');
      assert.match(r.body.message, /sent nothing to the printer/);
    }
    await settle();
    assert.deepEqual(w.uploads, [], 'nothing reached the printer');
    w.disk = fs;
    const after = w.start();
    assert.equal((await after.send('M1', w.body(true), 'device:x')).status, 202);
    await settle();
    assert.equal((await w.start().send('M1', w.body(true), 'device:x')).status, 200);
    assert.deepEqual(w.uploads, [true]);
  }));
}

test('the disk fills DURING the upload: the claim is already written, so after a restart the start is not repeated', () => shop(async (w) => {
  let full = false;
  w.disk = new Proxy(fs, { get: (o, k) => (k === 'writeFileSync' ? (...a) => { if (full) throw new Error('ENOSPC'); return o[k](...a); } : o[k]) });
  const host = w.start();
  await host.send('M1', w.body(true), 'device:x');
  full = true;
  await settle();
  assert.equal(host.status('send-cccccccccccccccc', 'device:x').body.state, 'printing', 'still answered from memory');
  w.disk = fs;
  assert.equal((await w.start().send('M1', w.body(true), 'device:x')).body.state, 'failed');
  assert.deepEqual(w.uploads, [true]);
}));

test('a log that is there but cannot be read is not taken for an empty one: nothing is sent, and it is not written over', () => shop(async (w) => {
  await w.start().send('M1', w.body(true), 'device:x');
  await settle();
  w.disk = failing(['readFileSync'], 'EACCES');
  const host = w.start();
  assert.equal((await host.send('M1', w.body(true), 'device:x')).status, 500);
  w.disk = fs;
  assert.equal((await w.start().send('M1', w.body(true), 'device:x')).body.state, 'printing');
  assert.deepEqual(w.uploads, [true]);
}));
