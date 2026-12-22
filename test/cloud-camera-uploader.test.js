/**
 * lib/main/cloud-camera-uploader.js with a stand-in Khayt Cloud, camera and clock: the
 * Mac's CloudCameraUploaderTests, for the desktop. Nothing is sent unwatched; a watched
 * machine is sent sealed at most every 2 s; a stop, `watching:false` and a lapsed lease end
 * it; not-uploader stops it; the owner's switch; roles; the size ladder; the gate.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const U = require('../lib/main/cloud-camera-uploader.js');
const CU = require('../lib/camera-upload.js');

const T0 = Date.parse('2026-12-21T10:00:00.000Z');
const settle = () => new Promise((r) => setImmediate(r));
/** A JPEG header: SOI, an APP0 segment, then a start of frame saying w × h. */
function jpegOf(w, h) {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const sof = [0xff, 0xc0, 0x00, 0x11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return Buffer.from([0xff, 0xd8, ...app0, ...sof, 0xff, 0xd9]);
}
const JPEG = jpegOf(1920, 1080);

/** A stream the test writes lines into. */
function stream() {
  const queue = [];
  let wake = null;
  let ended = false;
  const s = {
    closed: false,
    push(line) { queue.push(line); if (wake) { wake(); wake = null; } },
    end() { ended = true; if (wake) { wake(); wake = null; } },
    iter: (async function* gen() {
      try {
        for (;;) {
          while (queue.length) yield queue.shift();
          if (ended) return;
          await new Promise((r) => { wake = r; });
        }
      } finally { s.closed = true; }
    })(),
  };
  return s;
}

function rig(o = {}) {
  let clock = T0;
  const timers = [];
  const calls = [];
  const frames = [];
  const declined = {};
  let holderBody = o.holder === undefined ? { uploader: { device: 'shop', since: '2026-12-18T14:05:00.000Z', you: true } } : o.holder;
  const putStatuses = (o.putStatuses || []).slice();
  let gate = o.gate !== false;
  let role = o.role || 'owner';
  const live = stream();
  const machines = o.machines || [{ id: 'm1', name: 'Prusa CORE One', camera: true }, { id: 'm2', name: 'U1', camera: true }, { id: 'm3', name: 'No cam', camera: false }];
  const held = [];
  let stillTag = 'sha256:a';
  const u = U.createCloudCameraUploader({
    session: () => (o.signedOut ? null : { url: 'https://cloud.test', shopId: 'S1', token: o.token || 'tok', dek: 'K', role, scope: 'cloud.test|S1' }),
    allowed: () => gate,
    client: {
      getUploader: async () => {
        calls.push('GET uploader');
        if (o.holdUploader) await o.holdUploader();
        return { status: o.holderStatus || 200, body: holderBody };
      },
      setUploader: async (s, on) => {
        calls.push(on ? 'PUT uploader' : 'DELETE uploader');
        if (o.setStatus) return { status: o.setStatus, body: {} };
        holderBody = on ? { ok: true, uploader: { device: 'shop', since: '2026-12-21T10:00:00.000Z', you: true } } : { ok: true, uploader: null };
        return { status: 200, body: holderBody };
      },
      getWatched: async () => { calls.push('GET camera'); return { status: 200, body: { machines: o.watchedNow || [] } }; },
      putFrame: async (s, machine, body) => {
        calls.push('PUT frame ' + machine);
        frames.push({ machine, body, at: clock });
        if (o.onPut) await o.onPut(frames.length);
        const status = putStatuses.length ? putStatuses.shift() : 200;
        if (status === 200) return { status, body: o.putBody || { ok: true, watching: true, until: new Date(clock + 75000).toISOString(), roles: ['operator'] } };
        return { status, body: o.putReply || {} };
      },
      openLive: async (s, { signal } = {}) => {
        calls.push('GET live');
        if (signal) signal.addEventListener('abort', () => live.end(), { once: true });
        return live.iter;
      },
    },
    machines: () => machines,
    hasCamera: (m) => m.camera === true,
    still: async (id) => {
      calls.push('still ' + id);
      return o.noStill ? { ok: false, error: 'camera_off' } : { ok: true, buf: o.stillBuf || JPEG, type: 'image/jpeg', tag: stillTag + id };
    },
    decode: () => {
      calls.push('decode');
      return { encode: (side, quality) => (o.shrink ? o.shrink(side, quality) : { jpeg: JPEG, w: side, h: Math.round(side * 0.75) }) };
    },
    seal: (plain) => ({ sealed: plain }),
    keepAwake: { hold: (m) => held.push('hold ' + m.id), release: (id) => held.push('release ' + id), releaseAll: () => {} },
    declined: { get: (id) => declined[id] === true, set: (id, on) => { if (on) declined[id] = true; else delete declined[id]; } },
    now: () => clock,
    setTimeout: (fn, ms) => { timers.push({ at: clock + ms, fn }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
    log: (m) => calls.push('log ' + m),
    changed: () => { if (o.onChanged) o.onChanged(u); },
  });
  async function advance(ms) {
    const until = clock + ms;
    for (;;) {
      await settle();
      const due = timers.filter((x) => x.fn && x.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      clock = Math.max(clock, due.at);
      const fn = due.fn;
      due.fn = null;
      fn();
    }
    clock = until;
    await settle();
  }
  const watch = (machine, watching = true, until = new Date(clock + 75000).toISOString()) => {
    live.push('event: camera');
    live.push('data: ' + JSON.stringify({ machine, watching, until: watching ? until : null, role: watching ? 'operator' : null }));
    live.push('');
  };
  return {
    u, calls, frames, held, declined, live, advance, watch,
    setGate: (v) => { gate = v; }, setRole: (v) => { role = v; }, setTag: (v) => { stillTag = v; },
    setHolder: (b) => { holderBody = b; },
    count: (c) => calls.filter((x) => x === c).length,
    puts: () => frames.length,
  };
}

test('nothing is sent while nobody watches; the stream and the watched list are read', async () => {
  const r = rig();
  await r.u.start();
  await r.advance(10000);
  assert.equal(r.puts(), 0);
  assert.ok(r.calls.includes('GET live'));
  assert.ok(r.calls.includes('GET camera'));
});

test('a watched machine is sent sealed, at most every 2 s, kept awake, and named in the row', async () => {
  const r = rig();
  await r.u.start();
  await r.advance(100);
  r.watch('m1');
  await r.advance(5900);
  assert.ok(r.puts() >= 2 && r.puts() <= 3, 'about one every 2 s, got ' + r.puts());
  for (let i = 1; i < r.frames.length; i += 1) assert.ok(r.frames[i].at - r.frames[i - 1].at >= CU.MIN_INTERVAL_MS);
  const f = r.frames[0];
  assert.equal(f.machine, 'm1');
  const plain = f.body.ciphertext.sealed;
  assert.equal(plain.kind, 'cam');
  assert.equal(plain.machine, 'm1');
  assert.equal(plain.at, f.body.at);
  assert.equal(CU.read(plain, 'm1', f.body.at, f.at), 'live', 'the phone\'s own check passes');
  assert.deepEqual(r.held, ['hold m1']);
  assert.deepEqual(r.u.state().sending, ['Prusa CORE One']);
});

test('a machine without a camera, or an id outside the set, is never sent', async () => {
  const r = rig();
  await r.u.start();
  await r.advance(100);
  r.watch('m3');
  r.watch('zz');
  await r.advance(6000);
  assert.equal(r.puts(), 0);
  assert.deepEqual(r.held, []);
});

test('the camera stop, watching:false and a lapsed lease each end it, and give back the camera', async () => {
  const stopped = rig();
  await stopped.u.start();
  await stopped.advance(100);
  stopped.watch('m1');
  await stopped.advance(2100);
  const n = stopped.puts();
  stopped.watch('m1', false);
  await stopped.advance(8000);
  assert.equal(stopped.puts(), n);
  assert.deepEqual(stopped.held, ['hold m1', 'release m1']);

  const dropped = rig({ putBody: { ok: true, watching: false } });
  await dropped.u.start();
  await dropped.advance(100);
  dropped.watch('m1');
  await dropped.advance(8000);
  assert.equal(dropped.puts(), 1, 'stopped at the first watching:false');

  const lapsed = rig({ putBody: { ok: true, watching: true, roles: [] } });
  await lapsed.u.start();
  await lapsed.advance(100);
  lapsed.watch('m1', true, new Date(T0 + 5000).toISOString());
  await lapsed.advance(20000);
  const last = lapsed.frames[lapsed.frames.length - 1];
  assert.ok(last.at < T0 + 5000, 'nothing after the lease ran out');
});

test('not-uploader stops this computer and asks who holds the place', async () => {
  const r = rig({ putStatuses: [403], putReply: { reason: 'not-uploader', registered: true } });
  await r.u.start();
  await r.advance(100);
  r.watch('m1');
  await r.advance(8000);
  assert.equal(r.puts(), 1);
  assert.equal(r.u.state().problem, 'taken');
  assert.equal(r.calls.filter((c) => c === 'GET uploader').length, 2);
  assert.ok(r.calls.some((c) => c.includes('not the uploader')));
});

test('roles: a viewer never sends; a manager does not take a free place; an owner does unless switched off here', async () => {
  const viewer = rig({ role: 'viewer' });
  await viewer.u.start();
  await viewer.advance(5000);
  assert.deepEqual(viewer.calls, []);
  assert.equal(viewer.u.state().shown, false);

  const manager = rig({ role: 'manager', holder: { uploader: null } });
  await manager.u.start();
  await manager.advance(5000);
  assert.ok(!manager.calls.includes('GET live'));
  assert.equal(manager.u.state().owner, false);

  const owner = rig({ holder: { uploader: null } });
  await owner.u.start();
  await owner.advance(100);
  owner.watch('m1');
  await owner.advance(3000);
  assert.ok(owner.puts() >= 1, 'an owner\'s computer takes a free place by sending');
  assert.equal(owner.u.state().on, true);

  const declined = rig({ holder: { uploader: null } });
  declined.declined.S1 = true;
  await declined.u.start();
  await declined.advance(5000);
  assert.ok(!declined.calls.includes('GET live'));
  assert.equal(declined.u.state().on, false);
});

test('the owner\'s switch: off remembers here, waits for the frame on its way, then clears the place', async () => {
  let release;
  const r = rig({ onPut: (n) => (n === 1 ? new Promise((res) => { release = res; }) : null) });
  await r.u.start();
  await r.advance(100);
  r.watch('m1');
  await r.advance(100);
  assert.equal(typeof release, 'function', 'a frame is on its way');
  const off = r.u.setUsed(false);
  await r.advance(10);
  assert.ok(!r.calls.includes('DELETE uploader'), 'not before the frame on its way is answered');
  release();
  assert.deepEqual(await off, { ok: true });
  assert.equal(r.calls.filter((c) => c === 'DELETE uploader').length, 1);
  assert.equal(r.declined.S1, true);
  assert.equal(r.u.state().on, false);
  await r.advance(8000);
  assert.equal(r.puts(), 1, 'nothing after switching off');
  // On again: registered, "declined" forgotten.
  assert.deepEqual(await r.u.setUsed(true), { ok: true });
  assert.ok(r.calls.includes('PUT uploader'));
  assert.equal('S1' in r.declined, false);
  assert.equal(r.u.state().on, true);
});

test('a frame that took the place back after switching off is given up at the next check', async () => {
  const r = rig();
  r.declined.S1 = true;
  await r.u.start();
  assert.ok(r.calls.includes('DELETE uploader'));
  assert.ok(!r.calls.includes('GET live'));
});

test('only the owner changes the switch; refusals are said under the row', async () => {
  const manager = rig({ role: 'manager' });
  assert.deepEqual(await manager.u.setUsed(false), { ok: false, why: 'owner-only' });
  assert.equal(manager.calls.filter((c) => c.includes('uploader') && !c.startsWith('GET')).length, 0);
  const refused = rig({ setStatus: 403, holder: { uploader: null } });
  await refused.u.setUsed(true);
  assert.equal(refused.u.state().problem, 'owner_only');
  const signIn = rig({ setStatus: 401, holder: { uploader: null } });
  await signIn.u.setUsed(true);
  assert.equal(signIn.u.state().problem, 'sign_in');
});

test('the size ladder: a picture too large sealed tries the next rung; a 413 starts the next frame lower', async () => {
  const sides = [];
  const r = rig({
    putStatuses: [413],
    shrink: (side) => { sides.push(side); return { jpeg: side > 800 ? Buffer.alloc(70000, 0xff) : JPEG, w: side, h: side }; },
  });
  await r.u.start();
  await r.advance(100);
  r.watch('m1');
  await r.advance(4500);
  assert.equal(sides[0], 960);
  assert.equal(sides[1], 800, 'the 960 rung was over 64 KiB sealed');
  assert.equal(sides[2], 640, 'after the 413 the next frame starts a rung lower');
});

test('a picture unchanged for 20 s is not sent again until it changes', async () => {
  const r = rig({ putBody: null });
  await r.u.start();
  await r.advance(100);
  r.watch('m1', true, new Date(T0 + 110000).toISOString());
  await r.advance(30000);
  const frozen = r.puts();
  await r.advance(10000);
  assert.equal(r.puts(), frozen, 'frozen: no more');
  r.setTag('sha256:b');
  await r.advance(3000);
  assert.ok(r.puts() > frozen, 'a new picture goes again');
});

test('"Make no internet calls": nothing is sent, and the stream is let go', async () => {
  const off = rig({ gate: false });
  await off.u.start();
  await off.advance(5000);
  assert.deepEqual(off.calls, []);
  const on = rig();
  await on.u.start();
  await on.advance(100);
  on.watch('m1');
  await on.advance(2100);
  const n = on.puts();
  on.setGate(false);
  on.live.push(': ping');
  await on.advance(8000);
  assert.equal(on.puts(), n, 'nothing after the switch went on');
  assert.equal(on.live.closed, true, 'the /live stream is let go');
});

test('a 401 on an upload stops it and says sign in; the same sign-in is not tried again for 10 minutes', async () => {
  const r = rig({ putStatuses: [401] });
  await r.u.start();
  await r.advance(100);
  r.watch('m1');
  await r.advance(3000);
  assert.equal(r.u.state().problem, 'sign_in');
  const asked = r.calls.length;
  await r.u.tick();
  assert.equal(r.calls.length, asked, 'nothing asked with the refused sign-in');
});

test('never logged: a token, a key, a frame', async () => {
  const r = rig({ putStatuses: [403], putReply: { reason: 'role' } });
  await r.u.start();
  await r.advance(100);
  r.watch('m1');
  await r.advance(3000);
  const logs = r.calls.filter((c) => c.startsWith('log ')).join('\n');
  assert.ok(logs.length > 0);
  assert.match(logs, /refused: role/);
  assert.doesNotMatch(logs, /tok|"K"|jpeg|\/9j/);
});

test('declined memory: per shop, kept on disk', () => {
  const files = new Map();
  const fakeFs = {
    readFileSync: (p) => { if (!files.has(p)) throw new Error('none'); return files.get(p); },
    writeFileSync: (p, t) => files.set(p, t),
    renameSync: (a, b) => { files.set(b, files.get(a)); files.delete(a); },
  };
  const m = U.createDeclinedMemory({ fs: fakeFs, path: '/d.json' });
  m.set('S1', true);
  assert.equal(U.createDeclinedMemory({ fs: fakeFs, path: '/d.json' }).get('S1'), true);
  assert.equal(m.get('S2'), false);
  assert.equal(m.get('__proto__'), false);
  files.set('/e.json', JSON.stringify({ S2: false, S3: 'yes', S4: 1 }));
  const odd = U.createDeclinedMemory({ fs: fakeFs, path: '/e.json' });
  for (const id of ['S2', 'S3', 'S4']) assert.equal(odd.get(id), false, id);
  m.set('S1', false);
  assert.equal(U.createDeclinedMemory({ fs: fakeFs, path: '/d.json' }).get('S1'), false);
});

test('429: the next frame waits as long as Khayt Cloud asked', async () => {
  const r = rig({ putStatuses: [429], putReply: { retryAfter: 9 } });
  await r.u.start();
  await r.advance(100);
  r.watch('m1');
  await r.advance(15000);
  assert.ok(r.frames.length >= 2);
  assert.ok(r.frames[1].at - r.frames[0].at >= 9000, 'waited ' + (r.frames[1].at - r.frames[0].at));
});

test('an answer that arrives after switching off changes nothing', async () => {
  let release;
  const r = rig({ putStatuses: [403], putReply: { reason: 'not-uploader', registered: true },
    onPut: (n) => (n === 1 ? new Promise((res) => { release = res; }) : null) });
  await r.u.start();
  await r.advance(100);
  r.watch('m1');
  await r.advance(100);
  const off = r.u.setUsed(false);
  await r.advance(10);
  release();
  await off;
  assert.equal(r.u.state().problem, null, 'not "taken": that answer was for a stopped run');
  assert.ok(!r.calls.some((c) => c.includes('not the uploader')));
});

test('H1: a redraw on "changed" that asks again does not loop: one GET, not a storm', async () => {
  let refreshes = 0;
  const r = rig({ onChanged: (u) => { refreshes += 1; if (refreshes < 50) u.refresh(); } });
  await r.u.refresh();
  await r.advance(1000);
  assert.equal(r.count('GET uploader'), 2, 'the first answer changed the row once; the second changed nothing');
  assert.ok(refreshes <= 2, 'changed fired ' + refreshes + ' times');
  // The same answer again: nothing said.
  const before = refreshes;
  await r.u.refresh();
  assert.equal(refreshes, before);
});

test('H1: state() asks nothing', () => {
  const r = rig();
  for (let i = 0; i < 5; i += 1) r.u.state();
  assert.deepEqual(r.calls, []);
});

test('L1: a frozen picture is asked for at most every 2 s, not at the 500 ms wake', async () => {
  const r = rig();
  await r.u.start();
  await r.advance(100);
  r.watch('m1', true, new Date(Date.parse('2026-12-21T10:00:00.000Z') + 110000).toISOString());
  await r.advance(30000);
  const stills = r.count('still m1');
  await r.advance(20000);
  assert.ok(r.count('still m1') - stills <= 11, 'stills in 20 s frozen: ' + (r.count('still m1') - stills));
});

test('L2: an answer that lands after shutdown is not kept, and start() asks afresh', async () => {
  let release;
  const r = rig({ holdUploader: () => (release ? null : new Promise((res) => { release = res; })) });
  const first = r.u.start();
  await r.advance(10);
  r.u.shutdown();
  // Unlocked again while the old check still waits: a fresh check, not the old one reused.
  const second = r.u.start();
  await r.advance(10);
  assert.equal(r.count('GET uploader'), 2, 'a fresh check');
  // The old session's request now answers something else: it must not be written.
  r.setHolder({ uploader: null });
  release();
  await first;
  await second;
  assert.equal(r.u.state().known, true, 'the new session\'s answer');
  assert.equal(r.u.state().holder.kind, 'this', 'not overwritten by the old session\'s late answer');
  r.u.shutdown();
  assert.equal(r.u.state().known, false, 'shutdown forgets it');
});

test('L3: switching off reads who holds the place first, so a place a frame took is given back', async () => {
  const r = rig({ holder: { uploader: null } });
  await r.u.start();
  await r.advance(100);
  r.watch('m1');
  await r.advance(2500);
  assert.ok(r.puts() >= 1);
  // The frame took the free place on the server.
  r.setHolder({ uploader: { device: 'shop', since: '2026-12-21T10:00:01.000Z', you: true } });
  await r.u.setUsed(false);
  assert.equal(r.count('DELETE uploader'), 1);
});

test('L4: sizes from the header; a still over 8000 px a side is never decoded or sent', async () => {
  const U2 = require('../lib/main/cloud-camera-uploader.js');
  assert.deepEqual(U2.imageSize(jpegOf(1920, 1080)), { w: 1920, h: 1080 });
  const png = Buffer.alloc(33);
  Buffer.from('\x89PNG\r\n\x1a\n', 'latin1').copy(png, 0);
  png.write('IHDR', 12, 'latin1');
  png.writeUInt32BE(640, 16);
  png.writeUInt32BE(480, 20);
  assert.deepEqual(U2.imageSize(png), { w: 640, h: 480 });
  const gif = Buffer.alloc(26);
  gif.write('GIF89a', 0, 'latin1');
  gif.writeUInt16LE(320, 6);
  gif.writeUInt16LE(200, 8);
  assert.deepEqual(U2.imageSize(gif), { w: 320, h: 200 });
  const bmp = Buffer.alloc(30);
  bmp.write('BM', 0, 'latin1');
  bmp.writeInt32LE(100, 18);
  bmp.writeInt32LE(-50, 22);
  assert.deepEqual(U2.imageSize(bmp), { w: 100, h: 50 });
  const webp = Buffer.alloc(30);
  webp.write('RIFF', 0, 'latin1');
  webp.write('WEBP', 8, 'latin1');
  webp.write('VP8X', 12, 'latin1');
  webp.writeUIntLE(1279, 24, 3);
  webp.writeUIntLE(719, 27, 3);
  assert.deepEqual(U2.imageSize(webp), { w: 1280, h: 720 });
  assert.equal(U2.imageSize(Buffer.from('not an image at all, really not')), null);
  assert.equal(U2.imageSize(jpegOf(0, 1080)), null, 'zero wide is no picture');
  assert.equal(U2.imageSize(jpegOf(1920, 0)), null, 'zero high is no picture');

  const huge = rig({ stillBuf: jpegOf(9000, 100) });
  await huge.u.start();
  await huge.advance(100);
  huge.watch('m1');
  await huge.advance(5000);
  assert.equal(huge.count('decode'), 0);
  assert.equal(huge.puts(), 0);
});

test('L4: decoded once per frame, however many rungs it tries', async () => {
  const r = rig({ shrink: (side) => ({ jpeg: side > 480 ? Buffer.alloc(70000, 0xff) : JPEG, w: side, h: side }) });
  await r.u.start();
  await r.advance(100);
  r.watch('m1');
  await r.advance(1000);
  assert.equal(r.puts(), 1);
  assert.equal(r.count('decode'), 1);
});

test('L5: a lease that lapses here asks what is watched now, and a renewal heard there goes on', async () => {
  const r = rig({ putBody: { ok: true, watching: true, roles: [] } });
  await r.u.start();
  await r.advance(100);
  const seeds = r.count('GET camera');
  r.watch('m1', true, new Date(Date.parse('2026-12-21T10:00:00.000Z') + 5000).toISOString());
  await r.advance(6000);
  assert.ok(r.count('GET camera') > seeds, 'asked again when the lease ran out');
});

test('L6: the logged reason is a short slug or "other"; an event\'s data is capped; /live is let go after 120 s quiet', async () => {
  const U2 = require('../lib/main/cloud-camera-uploader.js');
  assert.equal(U2.reasonForLog('role'), 'role');
  assert.equal(U2.reasonForLog('Bearer abc.def\n'), 'other');
  assert.equal(U2.reasonForLog('x'.repeat(41)), 'other');
  assert.equal(U2.reasonForLog(undefined), 'no reason');

  const p = CU.eventLines();
  p.feed('event: camera');
  for (let i = 0; i < 40; i += 1) p.feed('data: ' + 'x'.repeat(2000));
  assert.equal(p.feed(''), null, 'over the cap: dropped whole');
  p.feed('event: camera');
  p.feed('data: {"machine":"m1","watching":true}');
  assert.deepEqual(p.feed(''), { name: 'camera', data: '{"machine":"m1","watching":true}' }, 'the next event is heard');

  const quiet = rig();
  await quiet.u.start();
  await quiet.advance(100);
  assert.equal(quiet.count('GET live'), 1);
  await quiet.advance(U2.LIVE_IDLE_MS + 6000);
  assert.ok(quiet.count('GET live') >= 2, 'reconnected after 120 s with no line');
});

test('L3: switching off while a frame is on its way: the place it takes is read and given back', async () => {
  let release;
  const r = rig({ holder: { uploader: null }, onPut: (n) => (n === 1 ? new Promise((res) => { release = res; }) : null) });
  await r.u.start();
  await r.advance(100);
  r.watch('m1');
  await r.advance(100);
  assert.equal(typeof release, 'function');
  const off = r.u.setUsed(false);
  await r.advance(10);
  // That frame took the free place; its answer belongs to the stopped run.
  r.setHolder({ uploader: { device: 'shop', since: '2026-12-21T10:00:01.000Z', you: true } });
  release();
  await off;
  assert.equal(r.count('DELETE uploader'), 1, 'given back, not left held while switched off');
});

test('L6: a /live stream that keeps talking is kept, however long', async () => {
  const r = rig();
  await r.u.start();
  await r.advance(100);
  for (let i = 0; i < 5; i += 1) {
    await r.advance(60000);
    r.live.push(': ping');
    r.live.push('');
  }
  assert.equal(r.count('GET live'), 1);
});
