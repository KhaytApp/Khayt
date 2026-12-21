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
  const host = {
    control: async (machineId, verb) => { calls.push(['control', machineId, verb]); if (opts.throwControl) throw new Error('printer gone'); return opts.controlAnswer || { status: 200, body: { ok: true, state: 'paused' } }; },
    files: async (machineId, jobId) => { calls.push(['files', machineId, jobId]); return { status: 200, body: { ok: true, files: [] } }; },
    send: async (machineId, body, who, o) => { calls.push(['send', machineId, body, who, o]); return { status: 202, body: { ok: true, sendId: body.sendId, state: 'sending' } }; },
    status: (sendId, who) => { calls.push(['status', sendId, who]); return opts.statusAnswer || { status: 404, body: { ok: false, reason: 'unknown-send' } }; },
  };
  const relay = R.createCloudPrinterRelay({
    session: () => (opts.session === undefined ? { url: 'https://cloud.test', shopId: 'S1', token: 'tok', dek: 'K', role: 'owner', scope: 'cloud.test|S1' } : opts.session),
    allowed: () => opts.allowed !== false,
    list: async (s, afterId) => { asked.push(afterId); return { status, body: page }; },
    post: async (s, event) => { posted.push(event); return { status: 200, body: { ok: true } }; },
    open: (blob) => (blob && blob.sealed ? blob.sealed : null),
    seal: (plain) => ({ sealed: plain }),
    host: () => host,
    roleAllows: (role, verb) => !(opts.limits && opts.limits[role] && opts.limits[role][verb] === false),
    computer: () => 'PC-1',
    memory: R.createRelayMemory({ fs: memFile ? fs : null, path: memFile }),
    now: () => (typeof opts.localNow === 'number' ? opts.localNow : T + 1000),
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
  });
  return { relay, posted, asked, calls, setPage: (p) => { page = p; }, setStatus: (s) => { status = s; } };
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
