/**
 * lib/main/cloud-printer-relay.js with a stand-in cloud and host: who is answered, who is not,
 * what is remembered across a restart, and the cloud's answers that stop it.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R = require('../lib/main/cloud-printer-relay.js');

const SERVER_NOW = '2026-12-21T10:00:00Z';
const T = Date.parse(SERVER_NOW);
const at = (s) => new Date(T + s * 1000).toISOString();

function rig(opts = {}) {
  const posted = [];
  const asked = [];
  const calls = [];
  let page = opts.page || { events: [], now: SERVER_NOW };
  let status = 200;
  const memFile = opts.memFile || null;
  const logs = [];
  const timers = [];
  let clock = typeof opts.localNow === 'number' ? opts.localNow : T + 1000;
  const postStatuses = (opts.postStatuses || []).slice();
  let relay;
  const host = {
    control: async (machineId, verb) => {
      calls.push(['control', machineId, verb]);
      if (opts.onControl) return opts.onControl(relay, calls.length);
      if (opts.throwControl) throw new Error('printer gone');
      return opts.controlAnswer || { status: 200, body: { ok: true, state: 'paused' } };
    },
    files: async (machineId, jobId) => { calls.push(['files', machineId, jobId]); return { status: 200, body: { ok: true, files: opts.files || [] } }; },
    send: async (machineId, body, who, o) => { calls.push(['send', machineId, body, who, o]); if (opts.sendAnswer) return opts.sendAnswer; return { status: 202, body: { ok: true, sendId: body.sendId, state: 'sending' } }; },
    status: (sendId, who) => { calls.push(['status', sendId, who]); return opts.statusAnswer || { status: 404, body: { ok: false, reason: 'unknown-send' } }; },
  };
  relay = R.createCloudPrinterRelay({
    session: () => (opts.session === undefined ? { url: 'https://cloud.test', shopId: 'S1', token: 'tok', dek: 'K', role: 'owner', scope: 'cloud.test|S1' } : opts.session),
    allowed: () => opts.allowed !== false,
    list: async (s, afterId) => { asked.push(afterId); return { status, body: page }; },
    post: async (s, event) => { posted.push(event); if (opts.postWait) await opts.postWait(event); return { status: postStatuses.length ? postStatuses.shift() : 200, body: {} }; },
    open: (blob) => (blob && blob.sealed ? blob.sealed : null),
    seal: (plain) => ({ sealed: plain }),
    host: () => host,
    roleAllows: (role, verb) => !(opts.limits && opts.limits[role] && opts.limits[role][verb] === false),
    computer: () => 'PC-1',
    word: 'w1',
    heardAgo: opts.heardAgo,
    memory: opts.memory || R.createRelayMemory({ fs: memFile ? fs : null, path: memFile }),
    now: () => clock,
    log: (m) => logs.push(m),
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
    // The retry's pause passes at once; the answer's deadline waits until a test fires it.
    setTimeout: (fn, ms) => { if (ms === R.RETRY_MS) { Promise.resolve().then(fn); return 0; } timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = () => {}; },
  });
  return {
    relay, posted, asked, calls, logs, timers,
    setPage: (p) => { page = p; }, setStatus: (s) => { status = s; }, setNow: (ms) => { clock = ms; },
  };
}
const ev = (id, plain, extra = {}) => Object.assign({ id, kind: 'cmd-printer', at: at(-5), receivedAt: at(-4), ciphertext: { sealed: plain }, by: { role: 'owner', account: 'acc-1' } }, extra);
const cmd = (o) => Object.assign({ id: 'c1', machineId: 'M1', at: at(-5) }, o);

test('a stop is run once through the host and answered sealed, with the command\'s id', async () => {
  const r = rig({ page: { events: [ev(7, cmd({ verb: 'stop' }))], now: SERVER_NOW } });
  const out = await r.relay.start();
  assert.deepEqual(out, { polled: true, ran: 1, answered: 1 });
  assert.deepEqual(r.calls, [['control', 'M1', 'cancel']]);
  assert.equal(r.posted.length, 1);
  assert.equal(r.posted[0].kind, 'cmd-result');
  assert.match(r.posted[0].at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.deepEqual(r.posted[0].ciphertext, { sealed: { ok: true, state: 'paused', id: 'c1' } });
  // The next poll asks after the largest id, and the same command is not run again.
  await r.relay.tick();
  assert.deepEqual(r.asked, [null, 7]);
  assert.equal(r.calls.length, 1);
});

test('the shop\'s per-printer limits: control for stop, send for the rest; a role outside the three is refused', async () => {
  const r = rig({
    limits: { operator: { control: false } },
    page: { events: [
      ev(1, cmd({ id: 'a', verb: 'stop' }), { by: { role: 'operator', account: 'op' } }),
      ev(2, cmd({ id: 'b', verb: 'files', jobId: 'J1' }), { by: { role: 'operator', account: 'op' } }),
      ev(3, cmd({ id: 'c', verb: 'pause' }), { by: { role: 'viewer', account: 'v' } }),
      ev(4, cmd({ id: 'd', verb: 'pause' }), { by: { account: 'x' } }),
    ], now: SERVER_NOW },
  });
  await r.relay.start();
  assert.deepEqual(r.calls, [['files', 'M1', 'J1']], 'only the allowed one reached the host');
  const answers = r.posted.map((p) => p.ciphertext.sealed);
  assert.deepEqual(answers.filter((a) => a.reason === 'role-scope').map((a) => a.id).sort(), ['a', 'c', 'd']);
});

test('a send: for this computer it runs with its account, when it was said and the server\'s clock; for another computer it stays quiet; without one it is refused', async () => {
  const body = { sendId: 'send-aaaaaaaaaaaaaaaa', jobId: 'J1', file: 'fabc', start: true };
  const r = rig({ page: { events: [
    ev(1, cmd({ id: 'mine', verb: 'send', computer: 'PC-1', at: at(-20), ...body })),
    ev(2, cmd({ id: 'theirs', verb: 'send', computer: 'PC-2', ...body })),
    ev(3, cmd({ id: 'nobody', verb: 'send', ...body })),
  ], now: SERVER_NOW } });
  await r.relay.start();
  const sends = r.calls.filter((c) => c[0] === 'send');
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].slice(1, 4), ['M1', body, 'account:acc-1']);
  assert.equal(sends[0][4].relayedAt, T - 20000, 'the oldest stamp');
  assert.ok(Math.abs(sends[0][4].now - T) < 5000, 'judged on the server\'s clock, moved on by the time it ran');
  const answers = Object.fromEntries(r.posted.map((p) => [p.ciphertext.sealed.id, p.ciphertext.sealed]));
  assert.deepEqual(Object.keys(answers).sort(), ['mine', 'nobody']);
  assert.deepEqual(answers.nobody, { ok: false, reason: 'bad-body', field: 'computer', id: 'nobody' });
});

test('another computer\'s answers stay quiet: unknown-send, not-found, not-connected', async () => {
  const r = rig({
    statusAnswer: { status: 404, body: { ok: false, reason: 'unknown-send' } },
    controlAnswer: { status: 409, body: { ok: false, reason: 'not-connected' } },
    page: { events: [ev(1, cmd({ id: 's', verb: 'send-status', sendId: 'send-aaaaaaaaaaaaaaaa' })), ev(2, cmd({ id: 'p', verb: 'pause' }))], now: SERVER_NOW },
  });
  await r.relay.start();
  assert.equal(r.calls.length, 2);
  assert.equal(r.posted.length, 0);
});

for (const c of require('./fixtures/relay-quiet-vectors.json').cases) {
  test(`M2: ${c.name}`, () => assert.equal(R.whenToAnswer(c), c.answer));
}
test('M2: how long a failure is held', () => {
  for (const c of require('./fixtures/relay-quiet-vectors.json').waits) assert.equal(R.failureWait(c.saidAgo), c.wait, c.name);
});

test('M2: a computer that does not hear the printer still tries a Stop, says a success at once and holds a failure', async () => {
  const page = { events: [ev(1, cmd({ id: 'x', verb: 'stop' })), ev(2, cmd({ id: 'f', verb: 'files', jobId: 'J1' }))], now: SERVER_NOW };
  const failed = rig({ page, heardAgo: () => null, controlAnswer: { status: 502, body: { ok: false, reason: 'refused' } } });
  await failed.relay.start();
  assert.deepEqual(failed.calls.map((c) => c[0]), ['control', 'files']);
  assert.equal(failed.posted.length, 0, 'held');
  const worked = rig({ page, heardAgo: () => null });
  await worked.relay.start();
  assert.deepEqual(worked.posted.map((p) => p.id), ['r.x.w1']);
  const shop = rig({ page, heardAgo: () => 1000, controlAnswer: { status: 502, body: { ok: false, reason: 'refused' } } });
  await shop.relay.start();
  assert.deepEqual(shop.posted.map((p) => p.id), ['r.x.w1', 'r.f.w1']);
});

const REFUSED = { status: 502, body: { ok: false, reason: 'refused' } };
const settle = () => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
/** The held failure's own timer (the 60 s one belongs to the command). */
const fireHeld = async (r) => { const t = r.timers.find((x) => x.ms !== 60000); assert.ok(t, 'a failure is held'); t.fn(); await settle(); return t.ms; };

test('a held failure is said in the end: the shop\'s only computer, with the printer off', async () => {
  const r = rig({ page: { events: [ev(1, cmd({ id: 'x', verb: 'stop' }))], now: SERVER_NOW }, heardAgo: () => null, controlAnswer: REFUSED });
  await r.relay.start();
  assert.equal(r.posted.length, 0);
  assert.ok(await fireHeld(r) <= 20000);
  assert.deepEqual(r.posted.map((p) => [p.id, p.ciphertext.sealed.ok, p.ciphertext.sealed.reason]), [['r.x.w1', false, 'refused']]);
  assert.equal(r.calls.length, 1, 'tried once, at once');
});

test('a held failure is not said when another computer stopped it; another failure does not silence it', async () => {
  for (const [ok, said] of [[true, 0], [false, 1]]) {
    const r = rig({ page: { events: [ev(1, cmd({ id: 'x', verb: 'stop' }))], now: SERVER_NOW }, heardAgo: () => null, controlAnswer: REFUSED });
    await r.relay.start();
    r.setPage({ events: [{ id: 2, kind: 'cmd-result', ciphertext: { sealed: { id: 'x', ok } } }], now: SERVER_NOW });
    await fireHeld(r);
    assert.equal(r.asked.at(-1), 1, 'asks for what came after the command');
    assert.equal(r.posted.length, said);
  }
});

test('a held failure never holds the next Stop, is dropped once the relay stops, and is said when the cloud cannot be asked', async () => {
  const r = rig({ page: { events: [ev(1, cmd({ id: 'x', verb: 'stop' }))], now: SERVER_NOW }, heardAgo: () => null, controlAnswer: REFUSED });
  assert.equal((await r.relay.start()).polled, true, 'the poll is over while the failure is held');
  r.setPage({ events: [ev(2, cmd({ id: 'y', verb: 'stop' }))], now: SERVER_NOW });
  await r.relay.tick();
  assert.equal(r.calls.length, 2);
  r.relay.stop();
  await fireHeld(r);
  assert.equal(r.posted.length, 0);
  const cut = rig({ page: { events: [ev(1, cmd({ id: 'x', verb: 'stop' }))], now: SERVER_NOW }, heardAgo: () => null, controlAnswer: REFUSED });
  await cut.relay.start();
  cut.setStatus(500);
  await fireHeld(cut);
  assert.equal(cut.posted.length, 1);
});

test('a Resume another computer already did is not done again; one it could not do is tried here, and a Stop or Pause always', async () => {
  const said = (id, body) => ({ id: 50 + Number(id.slice(1)), kind: 'cmd-result', at: at(-1), ciphertext: { sealed: { ...body, id } } });
  const r = rig({ page: { now: SERVER_NOW, events: [
    ev(1, cmd({ id: 'c1', verb: 'resume' })), ev(2, cmd({ id: 'c2', verb: 'stop' })), ev(3, cmd({ id: 'c3', verb: 'stop' })), ev(4, cmd({ id: 'c4', verb: 'resume' })), ev(5, cmd({ id: 'c5', verb: 'pause' })),
    said('c1', { ok: true, state: 'printing' }), said('c2', { ok: false, reason: 'refused' }), said('c3', { ok: true, state: null }), said('c5', { ok: true, state: 'paused' }),
  ] } });
  await r.relay.start();
  assert.deepEqual(r.calls.map((c) => c[2]), ['cancel', 'cancel', 'resume', 'pause'], 'all but c1');
  assert.deepEqual(r.posted.map((p) => p.id), ['r.c2.w1', 'r.c3.w1', 'r.c4.w1', 'r.c5.w1']);
});

test('every command that opened is remembered across a restart, run or not; another shop starts afresh', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-relay-'));
  try {
    const memFile = path.join(dir, 'relay.json');
    const page = { events: [ev(5, cmd({ id: 'old', verb: 'stop' }), { at: at(-500) }), ev(6, cmd({ id: 'new', verb: 'stop' }))], now: SERVER_NOW };
    const a = rig({ memFile, page });
    await a.relay.start();
    assert.equal(a.calls.length, 1, 'only the fresh one ran');
    const b = rig({ memFile, page });
    await b.relay.start();
    assert.equal(b.calls.length, 0, 'a restart runs neither again');
    assert.deepEqual(b.asked, [6], 'and asks after the cursor it kept');
    const c = rig({ memFile, page, session: { url: 'https://other.test', shopId: 'S2', token: 't', dek: 'K', role: 'owner', scope: 'other.test|S2' } });
    await c.relay.start();
    assert.deepEqual(c.asked, [null], 'another shop: no cursor');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('it does not ask while signed out, a viewer, or offline; a 401 or 403 stops it until a new start', async () => {
  assert.equal((await rig({ session: null }).relay.start()).why, 'signed-out');
  assert.equal((await rig({ session: { url: 'u', shopId: 's', token: 't', dek: 'k', role: 'viewer', scope: 'x' } }).relay.start()).why, 'viewer');
  assert.equal((await rig({ allowed: false }).relay.start()).why, 'blocked');
  const r = rig();
  r.setStatus(401);
  assert.equal((await r.relay.start()).why, 'signin');
  assert.equal((await r.relay.tick()).why, 'signin');
  assert.equal(r.asked.length, 1, 'not asked again');
  r.relay.stop();
  r.setStatus(200);
  assert.equal((await r.relay.start()).polled, true);
});

test('a page it cannot read, or a host that throws, never throws out of tick', async () => {
  const r = rig({ page: { nope: true } });
  assert.equal((await r.relay.start()).why, 'error');
  const s = rig({ throwControl: true, page: { events: [ev(1, cmd({ verb: 'pause' }))], now: SERVER_NOW } });
  assert.deepEqual(await s.relay.start(), { polled: true, ran: 1, answered: 0 });
  assert.equal(s.posted.length, 0);
});

test('commands are judged on the server\'s clock, not this computer\'s, which may be off', async () => {
  const fast = rig({ localNow: T + 10 * 60 * 1000, page: { events: [ev(1, cmd({ verb: 'pause' }))], now: SERVER_NOW } });
  assert.equal((await fast.relay.start()).ran, 1, 'a computer 10 minutes ahead still runs a fresh command');
  const old = rig({ localNow: T - 10 * 60 * 1000, page: { events: [ev(1, cmd({ verb: 'pause', at: at(-300) }), { at: at(-300) })], now: SERVER_NOW } });
  assert.equal((await old.relay.start()).ran, 0, 'a computer 10 minutes behind does not run one the server says is old');
});

test('ids: __proto__ is an ordinary id, run once and remembered; an id outside the cloud\'s alphabet is never run', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpr-proto-'));
  const memFile = path.join(dir, 'relay.json');
  const page = { events: [ev(1, cmd({ id: '__proto__', verb: 'pause' })), ev(2, cmd({ id: 'a/b', verb: 'pause' })), ev(3, cmd({ id: 'x'.repeat(65), verb: 'pause' }))], now: SERVER_NOW };
  const a = rig({ page, memFile });
  assert.deepEqual(await a.relay.start(), { polled: true, ran: 1, answered: 1 });
  assert.equal(a.posted[0].ciphertext.sealed.id, '__proto__');
  assert.equal(a.posted[0].id, 'r.__proto__.w1');
  // A restart reads it back from the file, as an id, and does not run it again.
  const b = rig({ page, memFile });
  assert.deepEqual(await b.relay.start(), { polled: true, ran: 0, answered: 0 });
  assert.equal(Object.getPrototypeOf({}), Object.prototype);
  // A file carrying odd keys loads only the ids that fit.
  fs.writeFileSync(memFile, '{"v":2,"scopes":{"cloud.test|S1":{"afterId":null,"handled":{"__proto__":' + T + ',"a/b":' + T + ',"ok.1":"x"}}}}');
  const m = R.createRelayMemory({ fs, path: memFile }).get('cloud.test|S1');
  assert.deepEqual([...m.handled.keys()], ['__proto__']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an answer the cloud did not take: a control or send answer is posted once more on 429, 5xx or no answer, under the same id; others are not', async () => {
  const c = rig({ page: { events: [ev(1, cmd({ verb: 'pause' }))], now: SERVER_NOW }, postStatuses: [503, 200] });
  assert.deepEqual(await c.relay.start(), { polled: true, ran: 1, answered: 1 });
  assert.equal(c.posted.length, 2);
  assert.equal(c.posted[0].id, 'r.c1.w1');
  assert.equal(c.posted[1].id, 'r.c1.w1');
  assert.ok(c.logs.some((l) => l.includes('(503)')));
  assert.ok(c.logs.every((l) => !l.includes('paused')), 'the body is never logged');
  // Twice refused: given up after the second.
  const twice = rig({ page: { events: [ev(1, cmd({ verb: 'stop' }))], now: SERVER_NOW }, postStatuses: [429, 500] });
  assert.deepEqual(await twice.relay.start(), { polled: true, ran: 1, answered: 0 });
  assert.equal(twice.posted.length, 2);
  // A 400 is not retried; nor is a files answer.
  const bad = rig({ page: { events: [ev(1, cmd({ verb: 'pause' }))], now: SERVER_NOW }, postStatuses: [400] });
  assert.deepEqual(await bad.relay.start(), { polled: true, ran: 1, answered: 0 });
  assert.equal(bad.posted.length, 1);
  const files = rig({ page: { events: [ev(1, cmd({ verb: 'files', jobId: 'J1' }))], now: SERVER_NOW }, postStatuses: [503] });
  assert.deepEqual(await files.relay.start(), { polled: true, ran: 1, answered: 0 });
  assert.equal(files.posted.length, 1);
});

test('a file list past the cloud\'s 3 KB is cut from the end and says how many it left out', async () => {
  const rows = Array.from({ length: 80 }, (_, i) => ({ id: 'f' + i, name: 'part-' + i + '.gcode', sendable: true, findings: [] }));
  const r = rig({ page: { events: [ev(1, cmd({ verb: 'files', jobId: 'J1' }))], now: SERVER_NOW }, files: rows });
  assert.deepEqual(await r.relay.start(), { polled: true, ran: 1, answered: 1 });
  const sent = r.posted[0].ciphertext;
  assert.ok(JSON.stringify(sent).length <= R.EVENT_CIPHERTEXT_MAX);
  const kept = sent.sealed.files.length;
  assert.ok(kept > 0 && kept < 80);
  assert.equal(sent.sealed.filesLeftOut, 80 - kept);
  assert.deepEqual(sent.sealed.files, rows.slice(0, kept));
  // One more row would not have fit.
  const more = { sealed: Object.assign({}, sent.sealed, { files: rows.slice(0, kept + 1), filesLeftOut: 80 - kept - 1 }) };
  assert.ok(JSON.stringify(more).length > R.EVENT_CIPHERTEXT_MAX);
  // A short list goes whole, with no count.
  const small = rig({ page: { events: [ev(1, cmd({ verb: 'files', jobId: 'J1' }))], now: SERVER_NOW }, files: rows.slice(0, 3) });
  await small.relay.start();
  assert.equal(small.posted[0].ciphertext.sealed.files.length, 3);
  assert.equal('filesLeftOut' in small.posted[0].ciphertext.sealed, false);
});

test('memory: kept per shop, written only on a change, and a failed write is logged once', async () => {
  let writes = 0;
  let fail = false;
  const files = new Map();
  const fakeFs = {
    readFileSync: (p) => { if (!files.has(p)) throw Object.assign(new Error('no'), { code: 'ENOENT' }); return files.get(p); },
    writeFileSync: (p, text) => { if (fail) throw Object.assign(new Error('full'), { code: 'ENOSPC' }); writes += 1; files.set(p, text); },
    renameSync: (a, b) => { files.set(b, files.get(a)); files.delete(a); },
  };
  const logs = [];
  const memory = R.createRelayMemory({ fs: fakeFs, path: '/m.json', log: (m) => logs.push(m) });
  memory.set('A', { afterId: 3, handled: new Map([['c1', T]]) });
  memory.set('B', { afterId: 9, handled: new Map([['c2', T]]) });
  assert.equal(writes, 2);
  // Back to A: its ids are still there.
  assert.deepEqual([...memory.get('A').handled.keys()], ['c1']);
  assert.equal(memory.get('A').afterId, 3);
  // A becomes the most recent once; the same state again is not written.
  memory.set('A', { afterId: 3, handled: new Map([['c1', T]]) });
  assert.equal(writes, 3);
  memory.set('A', { afterId: 3, handled: new Map([['c1', T]]) });
  assert.equal(writes, 3);
  // A failing disk: said once, not every 15 s.
  fail = true;
  memory.set('A', { afterId: 4, handled: new Map() });
  memory.set('A', { afterId: 5, handled: new Map() });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /ENOSPC/);
  assert.equal(memory.get('A').afterId, 5, 'kept in memory');
  // A polling relay with nothing new writes at most once, then nothing.
  fail = false;
  const quiet = rig({ memory, page: { events: [], now: SERVER_NOW } });
  await quiet.relay.start();
  const settled = writes;
  await quiet.relay.tick();
  await quiet.relay.tick();
  assert.equal(writes, settled);
});

test('a command that never answers is given up after 60 s, and the relay goes on', async () => {
  const r = rig({ page: { events: [ev(1, cmd({ id: 'c1', verb: 'pause' })), ev(2, cmd({ id: 'c2', verb: 'resume' }))], now: SERVER_NOW },
    onControl: (_relay, n) => (n === 1 ? new Promise(() => {}) : { status: 200, body: { ok: true, state: 'printing' } }) });
  const p = r.relay.start();
  await new Promise((resolve) => setImmediate(resolve));
  const deadline = r.timers.find((x) => x.ms === R.ANSWER_MS);
  assert.ok(deadline, 'the first command has a deadline');
  deadline.fn();
  assert.deepEqual(await p, { polled: true, ran: 2, answered: 1 });
  assert.equal(r.posted[0].ciphertext.sealed.id, 'c2');
  assert.ok(r.logs.some((l) => l.includes('over 60 s')));
});

test('a 403 is asked again after 30 minutes, not never', async () => {
  const r = rig();
  r.setStatus(403);
  assert.equal((await r.relay.start()).why, 'refused');
  r.setStatus(200);
  r.setNow(T + 1000 + R.REFUSED_RETRY_MS - 1);
  assert.equal((await r.relay.tick()).why, 'refused');
  assert.equal(r.asked.length, 1);
  assert.equal(r.relay.state().refused, true);
  r.setNow(T + 1000 + R.REFUSED_RETRY_MS);
  assert.equal((await r.relay.tick()).polled, true);
  assert.equal(r.asked.length, 2);
  assert.equal(r.relay.state().refused, false);
});

test('a relay stopped while a page runs: every command of it was started once, and none again after a start', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpr-stop-'));
  const memFile = path.join(dir, 'relay.json');
  const page = { events: [ev(7, cmd({ id: 'c1', verb: 'pause' })), ev(8, cmd({ id: 'c2', verb: 'resume' }))], now: SERVER_NOW };
  const r = rig({ page, memFile, onControl: (relay, n) => { if (n === 1) relay.stop(); return { status: 200, body: { ok: true, state: 'x' } }; } });
  const first = await r.relay.start();
  assert.deepEqual([first.ran, first.answered], [2, 0]);
  assert.equal(R.createRelayMemory({ fs, path: memFile }).get('cloud.test|S1').afterId, 8);
  await r.relay.start();
  assert.deepEqual(r.asked, [null, 8]);
  assert.deepEqual(r.calls.map((c) => c[2]), ['pause', 'resume']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a poll stopped while a slow command runs does not write its older cursor over the newer poll\'s (no command runs twice)', async () => {
  let release;
  const page = { events: [ev(1, cmd({ id: 'c1', machineId: 'slow', verb: 'pause' })), ev(2, cmd({ id: 'c2', machineId: 'm2', verb: 'resume' }))], now: SERVER_NOW };
  const r = rig({
    page,
    onControl: (_relay, n) => (n === 1 ? new Promise((resolve) => { release = resolve; }) : { status: 200, body: { ok: true, state: 'x' } }),
  });
  const old = r.relay.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof release, 'function', 'the pause is running');
  // A retoken: stop and start while the pause still runs. The resume did not wait for it.
  r.relay.stop();
  const fresh = await r.relay.start();
  assert.equal(fresh.ran, 0);
  // The old poll finishes now: it is stopped, so it neither answers nor writes.
  release({ status: 200, body: { ok: true, state: 'paused' } });
  const late = await old;
  assert.equal(late.answered, 1);
  assert.deepEqual(r.posted.map((e) => e.id), ['r.c2.w1'], 'the resume was answered in time; a stopped poll says nothing more');
  await r.relay.tick();
  assert.deepEqual(r.calls.map((c) => c[1] + ':' + c[2]), ['slow:pause', 'm2:resume']);
  assert.equal(r.asked[r.asked.length - 1], 2);
});

test('a slow command holds up neither the rest of its page nor the next poll', async () => {
  let release;
  const page = { events: [ev(1, cmd({ id: 'c1', verb: 'pause' })), ev(2, cmd({ id: 'c2', verb: 'stop' }))], now: SERVER_NOW };
  const r = rig({ page, onControl: (_relay, n) => (n === 1 ? new Promise((resolve) => { release = resolve; }) : { status: 200, body: { ok: true, state: 'x' } }) });
  const first = r.relay.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(r.calls.map((c) => c[2]), ['pause', 'cancel']);
  page.events.push(ev(3, cmd({ id: 'c3', verb: 'stop' })));
  assert.deepEqual(await r.relay.tick(), { polled: true, ran: 1, answered: 1 });
  release({ status: 200, body: { ok: true, state: 'paused' } });
  assert.deepEqual(await first, { polled: true, ran: 2, answered: 2 });
});

test('a Stop is not held behind an earlier command\'s answer still being posted', async () => {
  let release;
  const r = rig({
    page: { events: [ev(1, cmd({ id: 'c1', verb: 'pause' })), ev(2, cmd({ id: 'c2', verb: 'stop' }))], now: SERVER_NOW },
    postWait: (event) => (event.id === 'r.c1.w1' ? new Promise((resolve) => { release = resolve; }) : null),
  });
  const p = r.relay.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(r.calls.map((c) => c[2]), ['pause', 'cancel'], 'the stop ran while the pause\'s answer was still posting');
  release();
  assert.deepEqual(await p, { polled: true, ran: 2, answered: 2 });
});

test('a send handed to the cloud long after the tap: the refusal is held from when the cloud got it', async () => {
  // Tapped 40 s ago, tried on the shop's Wi-Fi, in the cloud for 2 s: the computer beside the printer may
  // not have asked yet, so 5 s (from the tap) said "refused" before that one started the print.
  const body = { sendId: 'send-aaaaaaaaaaaaaaaa', jobId: 'J1', file: 'fabc', start: true };
  const held = async (tap, extra) => {
    const r = rig({
      heardAgo: () => null,
      sendAnswer: { status: 409, unsure: true, body: { ok: false, reason: 'start-refused', sendId: body.sendId } },
      page: { events: [ev(1, cmd({ verb: 'send', computer: 'PC-1', at: at(tap), ...body }), { at: at(-3), receivedAt: at(-2), ...extra })], now: SERVER_NOW },
    });
    await r.relay.start();
    await settle();
    assert.deepEqual(r.posted.map((p) => p.ciphertext.sealed), [], 'nothing said yet');
    return fireHeld(r);
  };
  const ms = await held(-40, {});
  assert.ok(ms > 14000 && ms <= 18000, `held ${ms} ms`);
  // A row without the server's stamp: from the tap, as before.
  const old = await held(-10, { receivedAt: undefined });
  assert.ok(old > 8000 && old <= 10000, `held ${old} ms`);
});
