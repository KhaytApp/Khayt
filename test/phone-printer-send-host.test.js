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
function shop(run, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-sendonce-'));
  const w = { t: Date.parse('2026-12-21T10:00:00Z'), uploads: [], disk: fs, hang: false, bed: opts.bed || { clearsOwnBed: true }, reading: {}, commands: [], rechecks: 0 };
  const store = {
    printLog: [{ id: 'J1', status: 'printing', parts: [] }],
    machines: [Object.assign({ id: 'M1', printerModelName: 'Snapmaker U1', printerApi: { type: 'moonraker', host: '192.168.1.50' } }, w.bed)],
  };
  w.store = store;
  w.live = () => ({ state: 'ready', lastUpdated: w.t, ...w.reading });
  w.sends = path.join(dir, 'sends.json');
  const gcode = path.join(dir, 'a.gcode');
  /** The app started: a new log read from disk, and a new host. */
  w.start = () => {
    const now = () => w.t;
    const log = Host.createSendLog({ fs: w.disk, path: path.join(dir, 'sends.json'), now });
    w.log = log;
    return Host.createPhonePrinterSendHost({
      getStore: () => store, getLive: () => w.live(), now, log,
      jobFiles: () => [{ name: 'a.gcode', fullPath: gcode }], facts: async () => { if (w.onFacts) w.onFacts(); return Object.assign({ ok: true, name: 'a.gcode', read: true, sliced: true, printerNames: ['Snapmaker U1'] }, w.facts); },
      upload: async (m, f, start, look) => { const why = w.lookAt && look ? look(w.lookAt()) : null; if (why) return { ok: false, refused: why }; if (w.answer) return w.answer; w.uploads.push(start); if (w.hang) await new Promise(() => {}); return { ok: true, started: start }; },
      recordRun: async () => {},
      recheck: () => { w.rechecks += 1; },
      command: async (m, verb) => { w.commands.push(verb); if (w.onCommand) w.onCommand(verb); return { ok: true }; },
      fresh: async () => { if (w.onFresh) await w.onFresh(); return w.fresh === undefined ? w.live() : w.fresh; },
    });
  };
  w.body = (start, id) => ({ sendId: id || 'send-cccccccccccccccc', jobId: 'J1', file: Host.fileId(gcode), start });
  return Promise.resolve(run(w)).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}
/** Another tap's id. */
const NEXT = 'send-ffffffffffffffff';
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
  test(`the log cannot be saved (${call}): the send is refused, nothing reaches the printer, and it goes once the disk is well and the app restarted`, () => shop(async (w) => {
    w.disk = failing([call]);
    const host = w.start();
    for (const start of [true, false]) {
      const r = await host.send('M1', w.body(start, start ? undefined : NEXT), 'device:x');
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

/* H1 (review of Dec 22): the bed as the printer itself tells it, not only as the book does. */
const CLEARED = { bed: { bedClearedAt: '2026-12-21T09:00:00.000Z' } };
const at = (s) => Date.parse('2026-12-21T' + s + 'Z');

test('H1: a print started outside a job (the touchscreen, a slicer, the printer card) is on the bed: a phone\'s start is refused', () => shop(async (w) => {
  w.reading = { lastActivityAt: at('09:40:00') };
  const r = await w.start().send('M1', w.body(true), 'device:x');
  assert.deepEqual([r.status, r.body.reason, r.body.why], [409, 'start-refused', 'bed-not-clear']);
  const list = await w.start().files('M1', 'J1');
  assert.deepEqual([list.body.printer.mayStart, list.body.printer.why], [false, 'bed-not-clear'], 'and the phone is told before it asks');
  assert.equal((await w.start().send('M1', w.body(false, NEXT), 'device:x')).status, 202, 'a file alone still goes');
  await settle();
  assert.deepEqual(w.uploads, [false]);
}, CLEARED));

test('H1: silence and rising progress count as a change too; none of them known is refused; "Bed is clear" said after lets it start', () => shop(async (w) => {
  let n = 0;
  for (const reading of [{ lastActivityAt: at('08:00:00'), unheardUntil: at('09:30:00') },
    { lastActivityAt: at('08:00:00'), progressRoseAt: at('09:30:00') }, {}]) {
    w.reading = reading;
    assert.equal((await w.start().send('M1', w.body(true, 'send-aaaaaaaaaaaaaaa' + (n += 1)), 'device:x')).body.why, 'bed-not-clear', JSON.stringify(reading));
  }
  w.reading = { lastActivityAt: at('09:30:00') };
  w.store.machines[0].bedClearedAt = '2026-12-21T09:31:00.000Z';
  assert.equal((await w.start().send('M1', w.body(true), 'device:x')).status, 202);
}, CLEARED));

test('H1: the look right before the bytes go asks the same of the reading it has just taken', () => shop(async (w) => {
  w.reading = { lastActivityAt: at('08:00:00') };
  w.lookAt = () => ({ ...w.live(), lastActivityAt: at('09:59:00') });
  const host = w.start();
  await host.send('M1', w.body(true), 'device:x');
  await settle();
  assert.deepEqual(host.status('send-cccccccccccccccc', 'device:x').body,
    { ok: true, sendId: 'send-cccccccccccccccc', state: 'failed', reason: 'start-refused', why: 'bed-not-clear' });
  assert.deepEqual(w.uploads, []);
}, CLEARED));

/* M1: a Resume or Stop through Khayt Cloud that comes late. */
test('M1: a late Stop or Resume is refused and the printer hears nothing; Pause and the shop\'s Wi-Fi are not judged', () => shop(async (w) => {
  w.reading = { lastActivityAt: at('08:00:00') };
  const host = w.start();
  const said = (s) => ({ relayedAt: w.t - s * 1000, now: w.t });
  for (const [verb, s] of [['cancel', 61], ['resume', 41]]) {
    const r = await host.control('M1', verb, said(s));
    assert.deepEqual([r.status, r.body.reason, r.body.why], [409, 'refused', 'stale']);
    assert.ok(r.body.message, 'a phone with no word for it shows this');
  }
  assert.deepEqual(w.commands, []);
  await host.control('M1', 'pause', said(100));
  await host.control('M1', 'cancel', said(10));
  await host.control('M1', 'cancel');
  assert.deepEqual(w.commands, ['pause', 'cancel', 'cancel']);
}));

test('M1: a Stop said before a new print was seen to begin leaves that print alone; the printer is asked first', () => shop(async (w) => {
  w.reading = { lastActivityAt: at('08:00:00') };                       // what this computer last knew
  w.fresh = { state: 'printing', lastUpdated: w.t, lastActivityAt: w.t, newPrintAt: w.t }; // what the printer says now
  const r = await w.start().control('M1', 'cancel', { relayedAt: w.t - 40000, now: w.t });
  assert.equal(r.body.why, 'stale');
  assert.deepEqual(w.commands, []);
  assert.equal(w.rechecks, 1, 'and asked again soon, so the next tap is judged by a kept reading');
  // A computer that has just woken: silence, or a pause since, never refuses a Stop.
  w.fresh = { state: 'printing', lastUpdated: w.t, lastActivityAt: w.t, unheardUntil: w.t };
  assert.equal((await w.start().control('M1', 'cancel', { relayedAt: w.t - 40000, now: w.t })).status, 200);
  assert.equal((await w.start().control('M1', 'resume', { relayedAt: w.t - 30000, now: w.t })).body.why, 'stale', 'a Resume it does');
  w.fresh = null;   // no answer: the 60 s alone
  assert.equal((await w.start().control('M1', 'cancel', { relayedAt: w.t - 40000, now: w.t })).status, 200);
}));

test('M1: Pause, then Stop said before the Pause had run: the change is the Pause\'s own, so the Stop goes', () => shop(async (w) => {
  w.reading = { lastActivityAt: at('08:00:00') };
  w.onCommand = () => { w.t += 2000; w.reading = { lastActivityAt: w.t }; };
  const host = w.start();
  const t0 = w.t;
  await host.control('M1', 'pause', { relayedAt: t0 - 3000, now: t0 });
  await host.control('M1', 'cancel', { relayedAt: t0 - 1000, now: w.t });
  assert.deepEqual(w.commands, ['pause', 'cancel']);
  // The printer changed again much later, by someone else's hand: a Stop from before that is stale.
  w.t += 40000; w.reading = { lastActivityAt: w.t - 1000 };
  assert.equal((await host.control('M1', 'resume', { relayedAt: w.t - 5000, now: w.t })).body.why, 'stale');
}));

/* A log whose contents are damaged (Dev Hub, Dec 22): it may hold a start, so it is not taken for empty. */
for (const [name, text] of [['cut short', '{"v":1,"sen'], ['empty file', ''], ['not a log', '[]']]) {
  test(`a damaged send log (${name}): nothing is sent, the file is left as it is, until the shop clears it`, () => shop(async (w) => {
    fs.writeFileSync(w.sends, text);
    const host = w.start();
    for (const start of [true, false]) {
      const r = await host.send('M1', w.body(start, start ? undefined : NEXT), 'device:x');
      assert.deepEqual([r.status, r.body.reason, r.body.why], [500, 'send-failed', 'log-damaged']);
    }
    assert.equal(fs.readFileSync(w.sends, 'utf8'), text);
    assert.deepEqual(host.sendLog(), { damaged: true, unreadable: false });
    assert.deepEqual(host.clearSendLog(), { ok: true });
    assert.deepEqual(host.sendLog(), { damaged: false, unreadable: false });
    assert.ok(fs.readdirSync(path.dirname(w.sends)).some((f) => f.startsWith('sends.json.damaged-')), 'the damaged file is kept beside it');
    assert.equal((await host.send('M1', w.body(true, NEXT), 'device:x')).status, 202);
    await settle();
    const again = w.start();
    assert.equal((await again.send('M1', w.body(true, NEXT), 'device:x')).status, 200, 'and it remembers again');
    assert.equal((await again.send('M1', w.body(true), 'device:x')).body.why, 'log-damaged', 'the refused start went into the new list');
    assert.deepEqual(w.uploads, [true]);
  }));
}

test('a send log that is well is never cleared', () => shop(async (w) => {
  const host = w.start();
  await host.send('M1', w.body(true), 'device:x');
  assert.deepEqual(host.clearSendLog(), { ok: false });
  assert.equal(host.status('send-cccccccccccccccc', 'device:x').status, 200);
}));

test('M1: a relayed start is judged again after the checks, before its upload begins; an upload alone is not', () => shop(async (w) => {
  const t0 = w.t;
  const host = w.start();
  w.onFacts = () => { w.t += 20000; };   // slow checks
  const r = await host.send('M1', w.body(true), 'account:a', { relayedAt: t0 - 25000, now: t0 });
  assert.deepEqual([r.status, r.body.reason], [409, 'stale']);
  await settle();
  assert.deepEqual(w.uploads, []);
  w.onFacts = null;
  const ok = await host.send('M1', w.body(true, NEXT), 'account:a', { relayedAt: w.t - 15000, now: w.t });
  assert.equal(ok.status, 202, 'a fresh tap goes');
}));

test('M1: a Resume whose printer is slow to answer is judged after the asking', () => shop(async (w) => {
  w.reading = { lastActivityAt: at('08:00:00') };
  const t0 = w.t;
  w.onFresh = () => { w.t += 10000; };
  const r = await w.start().control('M1', 'resume', { relayedAt: t0 - 35000, now: t0 });
  assert.equal(r.body.why, 'stale');
  assert.deepEqual(w.commands, []);
}));

test('M1: no fresh answer from the printer: a relayed Stop goes, a Resume does not', async (tc) => {
  await shop(async (w) => {
    w.fresh = null;
    const said = { relayedAt: w.t - 5000, now: w.t };
    const r = await w.start().control('M1', 'resume', said);
    assert.deepEqual([r.status, r.body.ok, r.body.reason], [502, false, 'refused']);
    assert.ok(r.body.message);
    assert.deepEqual(w.commands, []);
    assert.equal((await w.start().control('M1', 'cancel', said)).status, 200);
    assert.equal((await w.start().control('M1', 'resume')).status, 200, 'on the shop\'s Wi-Fi nothing changes');
    assert.deepEqual(w.commands, ['cancel', 'resume']);
  });
  await shop(async (w) => {
    // A printer that never answers does not hold a Stop up.
    tc.mock.timers.enable({ apis: ['setTimeout'] });
    w.onFresh = () => new Promise(() => {});
    const going = w.start().control('M1', 'cancel', { relayedAt: w.t - 5000, now: w.t });
    await Promise.resolve();
    tc.mock.timers.tick(5000);
    w.onFresh = null;
    assert.equal((await going).status, 200);
    tc.mock.timers.reset();
  });
});

test('R2: the time spent asking the printer is not added to a Stop\'s age', () => shop(async (w) => {
  const t0 = w.t;
  w.onFresh = () => { w.t += 5000; };
  assert.equal((await w.start().control('M1', 'cancel', { relayedAt: t0 - 56000, now: t0 })).status, 200);
  assert.deepEqual(w.commands, ['cancel']);
}));

test('R1: "Bed is clear" said while the printer read finished still holds when it goes idle', () => shop(async (w) => {
  const POLL = require('../lib/printer-poll-cache.js');
  let e = POLL.mergePollSuccess(null, { state: 'printing', progress: 99 }, at('08:58:00'));
  e = POLL.mergePollSuccess(e, { state: 'complete', progress: 100 }, at('08:58:30'));
  for (let s = at('08:59:00'); s < w.t; s += 60000) e = POLL.mergePollSuccess(e, { state: s < at('09:02:00') ? 'complete' : 'standby', progress: s < at('09:02:00') ? 100 : 0 }, s);
  w.reading = { ...e, lastUpdated: w.t };   // the bed was said clear at 09:00
  assert.equal((await w.start().send('M1', w.body(true), 'device:x')).status, 202);
}, CLEARED));

test('a refused start keeps its id: the same send asked again after the bed was cleared is refused the same, also after a restart', () => shop(async (w) => {
  w.reading = { lastActivityAt: at('09:30:00') };
  const first = await w.start().send('M1', w.body(true), 'device:x');
  assert.deepEqual([first.status, first.body.reason, first.body.why], [409, 'start-refused', 'bed-not-clear']);
  w.t += DAY;
  w.store.machines[0].bedClearedAt = new Date(w.t - 60000).toISOString();
  const host = w.start();
  assert.deepEqual(await host.send('M1', w.body(true), 'device:x'), first);
  assert.deepEqual(host.status('send-cccccccccccccccc', 'device:x').body,
    { ok: true, sendId: 'send-cccccccccccccccc', state: 'failed', reason: 'start-refused', why: 'bed-not-clear' });
  assert.deepEqual(w.uploads, []);
  // A new tap is a new id, and goes.
  assert.equal((await host.send('M1', w.body(true, 'send-dddddddddddddddd'), 'device:x')).status, 202);
}, CLEARED));

test('a refused start keeps its id whatever the reason; busy and a file alone give it back', () => shop(async (w) => {
  const job = w.store.printLog;
  const host = w.start();
  w.store.printLog = [];
  assert.equal((await host.send('M1', w.body(true), 'device:x')).body.reason, 'no-job');
  assert.equal((await host.send('M1', w.body(false, 'send-eeeeeeeeeeeeeeee'), 'device:x')).body.reason, 'no-job');
  w.store.printLog = job;
  assert.equal((await host.send('M1', w.body(true), 'device:x')).body.reason, 'no-job');
  assert.equal((await host.send('M1', w.body(false, 'send-eeeeeeeeeeeeeeee'), 'device:x')).status, 202);
}));

test('a start the log could not take stays refused until the app restarts, though the disk is well again', () => shop(async (w) => {
  const host = w.start();
  w.disk = null;
  const real = fs.renameSync;
  fs.renameSync = () => { throw new Error('ENOSPC'); };
  let first;
  try { first = await host.send('M1', w.body(true), 'device:x'); } finally { fs.renameSync = real; }
  assert.equal(first.body.why, 'not-saved');
  assert.deepEqual(await host.send('M1', w.body(true), 'device:x'), first);
  assert.deepEqual(w.uploads, []);
}));

test('L4: how a send ended is written on the next use when the disk was full', () => shop(async (w) => {
  const host = w.start();
  const real = fs.renameSync;
  await host.send('M1', w.body(true), 'device:x');
  fs.renameSync = () => { throw new Error('ENOSPC'); };
  try { await settle(); } finally { fs.renameSync = real; }
  assert.equal(JSON.parse(fs.readFileSync(w.sends, 'utf8')).sends['send-cccccccccccccccc'].state, 'sending');
  host.status('send-cccccccccccccccc', 'device:x');
  assert.equal(JSON.parse(fs.readFileSync(w.sends, 'utf8')).sends['send-cccccccccccccccc'].state, 'printing');
}));

test('L3: a damaged list somebody took away by hand is cleared; a list that cannot be read is not called a full disk', () => shop(async (w) => {
  fs.writeFileSync(w.sends, '{"v":1,"se');
  const host = w.start();
  assert.equal(host.sendLog().damaged, true);
  fs.rmSync(w.sends);
  assert.equal(host.clearSendLog().ok, true);
  assert.equal(host.sendLog().damaged, false);
  w.disk = { ...fs, readFileSync: () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }); } };
  assert.equal((await w.start().send('M1', w.body(true), 'device:x')).body.why, 'log-unreadable');
  assert.deepEqual(w.start().sendLog(), { damaged: false, unreadable: true }, 'and Settings is told');
}));

test('a relayed start that came too late keeps its id, and reads as a refused start', () => shop(async (w) => {
  const host = w.start();
  const late = { relayedAt: w.t - 41000, now: w.t };
  assert.deepEqual((await host.send('M1', w.body(true), 'account:a', late)).body, { ok: false, reason: 'stale' });
  assert.deepEqual((await host.send('M1', w.body(true), 'account:a', { relayedAt: w.t, now: w.t })).body, { ok: false, reason: 'stale' });
  assert.deepEqual(host.status('send-cccccccccccccccc', 'account:a').body,
    { ok: true, sendId: 'send-cccccccccccccccc', state: 'failed', reason: 'start-refused', why: 'stale' });
}));

/* A FILE FOR ANOTHER PRINTER (Dec 22): from a phone it does not go, and only one certainly made for
 * this printer is started. The words stay `blocked`: today's phones read `start-refused` as the printer's state. */
test('from a phone: another printer\'s file is not sent; one that does not say, or nobody read, is sent and never started', () => shop(async (w) => {
  let n = 0;
  const ask = async (facts, start) => {
    w.facts = facts;
    const r = await w.start().send('M1', w.body(start, 'send-dddddddddddddd' + String(10 + n++)), 'device:x');
    await settle();
    return [r.status, r.body.reason || null, (r.body.findings || []).map((f) => f.code + ':' + f.severity)];
  };
  assert.deepEqual(await ask({ printerNames: ['Bambu Lab A1'] }, false), [422, 'blocked', ['sliced-for-other:block']]);
  assert.deepEqual(await ask({ carries: 'Bambu Lab A1' }, false), [422, 'blocked', ['sliced-for-other:block']], 'the right name over another printer\'s code');
  assert.deepEqual(await ask({ printerNames: [] }, true), [422, 'blocked', ['not-checked:info']]);
  assert.deepEqual(await ask({ read: false }, true), [422, 'blocked', ['not-checked:block']]);
  assert.deepEqual(await ask({ ok: false }, false), [422, 'blocked', ['not-checked:block']], 'not asked is not a pass');
  assert.deepEqual(w.uploads, []);
  assert.deepEqual(await ask({ printerNames: [] }, false), [202, null, []]);
  assert.deepEqual(await ask({ read: false }, false), [202, null, []]);
  assert.deepEqual(await ask({}, true), [202, null, []]);
  assert.deepEqual(w.uploads, [false, false, true]);
}));

test('the file or the printer\'s model changed after the 202: its own code, and no English sentence', () => shop(async (w) => {
  w.answer = { ok: false, error: 'This file is not for that printer, so nothing was sent.', blocked: [] };
  const host = w.start();
  assert.equal((await host.send('M1', w.body(true), 'device:x')).status, 202);
  await settle();
  assert.deepEqual(host.status('send-cccccccccccccccc', 'device:x').body,
    { ok: true, sendId: 'send-cccccccccccccccc', state: 'failed', reason: 'blocked', why: 'changed' });
}));

test('the files a phone is shown: `findings` only when the file was read', () => shop(async (w) => {
  const list = async (facts) => { w.facts = facts; return (await w.start().files('M1', 'J1')).body.files[0]; };
  assert.ok(Array.isArray((await list({})).findings));
  assert.ok((await list({ printerNames: ['Bambu Lab A1'] })).findings.some((f) => f.code === 'sliced-for-other' && f.severity === 'block'));
  assert.equal('findings' in (await list({ read: false })), false);
}));
