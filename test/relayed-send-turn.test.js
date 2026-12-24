/**
 * One computer per relayed send (Dev Hub, Dec 24): two computers with the same computer id (a home
 * folder copied or restored) both see a phone's send, and only the one whose claim the cloud took
 * uploads it. The rule in lib/cloud-printer-commands.js, then the real relay and the real send host
 * against a stand-in cloud that takes an event id once, as khayt-cloud's POST /events does.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const CPC = require('../lib/cloud-printer-commands.js');
const Host = require('../lib/phone-printer-send-host.js');
const Relay = require('../lib/main/cloud-printer-relay.js');
const V = require('./fixtures/relayed-send-turn-vectors.json');

for (const c of V.claimIds) test(`claim id: ${c.name}`, () => assert.equal(CPC.claimId(c.commandId, c.sendId), c.want));
for (const c of V.answerIds) test(`answer id: ${c.name}`, () => assert.equal(CPC.answerId(c.commandId, c.word), c.want));
for (const c of V.claims) test(`claims: ${c.name}`, () => assert.equal(CPC.claims(c.answer, c.repeat), c.want));
for (const c of V.outcomes) test(`the cloud says: ${c.name}`, () => assert.equal(CPC.claimOutcome(c.status, c.body), c.want));

test('what the phone is told', () => {
  assert.deepEqual(CPC.unchecked('s1'), V.answers.unchecked);
  assert.deepEqual(CPC.elsewhere('s1'), V.answers.elsewhere);
});

const T = Date.parse('2026-12-24T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const SEND = 'send-cccccccccccccccc';
/** An answer in one word: how the send stands, or why not. */
const said = (b) => (b.ok ? (['not-claimed', 'elsewhere', 'start-refused', 'stale'].includes(b.reason) ? b.reason : b.state) : b.reason);
const settle = () => new Promise((r) => setTimeout(r, 5));

/** The shop's cloud: rows in order, an event id taken once. */
function cloud() {
  const c = { rows: [], ids: new Set(), posts: [], reply: null, onPost: null };
  c.post = async (event) => {
    c.posts.push(event);
    if (c.onPost) await c.onPost(event);
    const own = c.reply && c.reply(event);
    if (own) return own;
    if (event.id && c.ids.has(event.id)) return { status: 200, body: { ok: true, duplicate: true } };
    if (event.id) c.ids.add(event.id);
    const id = c.rows.push(null);
    c.rows[id - 1] = { ...event, id };
    return { status: 200, body: { ok: true, id } };
  };
  c.say = (plain, w) => c.rows.push({ id: c.rows.length + 1, kind: 'cmd-printer', at: iso(w.t - 5000), receivedAt: iso(w.t - 4000), ciphertext: { sealed: { machineId: 'M1', at: iso(w.t - 5000), computer: 'PC-1', ...plain } }, by: { role: 'owner', account: 'a1' } });
  c.answers = () => c.rows.filter((r) => r.kind === 'cmd-result').map((r) => r.ciphertext.sealed);
  return c;
}

/** One computer of the shop: its own disk, send log, relay memory and view of the printer. */
function computer(c, w, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-turn-'));
  const gcode = path.join('/shop', 'a.gcode');
  const pc = { dir, uploads: 0, bedClear: true, fails: false, hang: false, word: name };
  const store = {
    printLog: [{ id: 'J1', status: 'printing', parts: [] }],
    machines: [{ id: 'M1', printerModelName: 'Snapmaker U1', printerApi: { type: 'moonraker', host: '192.168.1.50' }, clearsOwnBed: true }],
  };
  pc.start = () => {
    pc.host = Host.createPhonePrinterSendHost({
      getStore: () => store, now: () => w.t,
      getLive: () => ({ state: pc.bedClear ? 'ready' : 'printing', lastUpdated: w.t }),
      log: Host.createSendLog({ fs, path: path.join(dir, 'sends.json'), now: () => w.t }),
      jobFiles: () => [{ name: 'a.gcode', fullPath: gcode }],
      facts: async () => ({ ok: true, name: 'a.gcode', read: true, sliced: true, printerNames: ['Snapmaker U1'] }),
      upload: async (m, file, start) => {
        pc.uploads += 1;
        if (pc.hang) await new Promise(() => {});
        return pc.fails ? { ok: false, error: 'no route' } : { ok: true, started: start };
      },
      recordRun: async () => {},
    });
    pc.relay = Relay.createCloudPrinterRelay({
      session: () => ({ url: 'https://cloud.test', shopId: 'S1', token: 't', dek: 'K', role: 'owner', scope: 'S1' }),
      allowed: () => pc.offline !== true,
      list: async (s, afterId) => ({ status: 200, body: { now: iso(w.t), events: c.rows.filter((r) => r.id > (afterId || 0)) } }),
      post: (s, event) => c.post(event),
      open: (b) => (b && b.sealed) || null, seal: (plain) => ({ sealed: plain }),
      host: () => pc.host, roleAllows: () => true, computer: () => 'PC-1', word: pc.word,
      memory: Relay.createRelayMemory({ fs, path: path.join(dir, 'relay.json') }),
      now: () => w.t, setInterval: () => ({ unref() {} }), clearInterval: () => {},
    });
    return pc.relay.start();
  };
  pc.body = (start, over) => ({ sendId: SEND, jobId: 'J1', file: Host.fileId(gcode), start, ...over });
  return pc;
}
async function shop(names, run) {
  const w = { t: T };
  const c = cloud();
  const pcs = names.map((n) => computer(c, w, n));
  try { await run({ w, c, pcs }); } finally { for (const p of pcs) fs.rmSync(p.dir, { recursive: true, force: true }); }
}

for (const v of V.turns) test(`a turn: ${v.name}`, () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  if (v.bedBefore) pc.bedClear = false;
  pc.fails = v.uploadFails === true;
  c.reply = (e) => (!/^s\./.test(e.id || '') ? null
    : v.claim === 'elsewhere' ? { status: 200, body: { ok: true, duplicate: true } }
      : v.claim === 'unchecked' ? { status: 503, body: {} } : null);
  c.onPost = (e) => {
    if (!/^s\./.test(e.id || '')) return;
    if (v.bedAfter) pc.bedClear = false;
    if (v.lateAfter) w.t += 45000;
  };
  const body = pc.body(v.start, v.file ? { file: 'f' + '0'.repeat(31) } : {});
  c.say({ id: 'c1', verb: 'send', ...body }, w);
  await pc.start();
  await settle();
  assert.equal(pc.uploads, v.uploads, 'uploads');
  const kind = (e) => { const b = e.ciphertext.sealed; return said(b); };
  assert.deepEqual(c.posts.map((e) => [e.id === 's.' + SEND ? 'claim' : 'own', kind(e)]), v.posts, 'posts');
  for (const e of c.posts) assert.ok(e.id === 's.' + SEND || e.id === 'r.c1.one', e.id);

  const status = pc.host.status(SEND, 'account:a1').body;
  assert.equal(status.ok ? status.state : null, v.relayStatus, 'status through the relay');
  if (v.relayStatus === null) assert.equal(CPC.quiet(status), true);
  // The same send again over the shop's Wi-Fi, after a restart too.
  for (const again of [false, true]) {
    if (again) await pc.start();
    const r = (await pc.host.send('M1', body, 'device:x')).body;
    assert.equal(said(r), v.wifiRetry, 'over the Wi-Fi');
  }
  await settle();
  assert.equal(pc.uploads, v.uploads, 'nothing more is uploaded');
}));

for (const start of [true, false]) test(`two computers with the same id ask at the same moment (${start ? 'start' : 'file'}): one upload, one answer`, () => shop(['one', 'two'], async ({ w, c, pcs }) => {
  c.say({ id: 'c1', verb: 'send', ...pcs[0].body(start) }, w);
  // Both have finished their checks before either claim is answered.
  let waiting = 0; let open; const both = new Promise((r) => { open = r; });
  c.onPost = () => { waiting += 1; if (waiting === 2) open(); return both; };
  await Promise.all(pcs.map((p) => p.start()));
  await settle();
  assert.equal(pcs[0].uploads + pcs[1].uploads, 1);
  assert.deepEqual(c.answers().map((a) => [a.id, a.state]), [['c1', 'sending']]);
  // How it went is said by the one that sent it, and by no other.
  c.onPost = null;
  c.say({ id: 'c2', verb: 'send-status', sendId: SEND }, w);
  await Promise.all(pcs.map((p) => p.relay.tick()));
  assert.deepEqual(c.answers().slice(1).map((a) => [a.id, a.ok, a.state]), [['c2', true, start ? 'printing' : 'sent']]);
}));

test('the phone retries with a new command: the computer that slept through the first does not send it again', () => shop(['one', 'two'], async ({ w, c, pcs: [one, two] }) => {
  c.say({ id: 'c1', verb: 'send', ...one.body(false) }, w);
  await one.start();
  await settle();
  w.t += 130 * 1000; // the first command is too old for the one that wakes now
  c.say({ id: 'c2', verb: 'send', ...one.body(false) }, w);
  await two.start();
  await one.relay.tick();
  await settle();
  assert.deepEqual([one.uploads, two.uploads], [1, 0]);
  assert.deepEqual(c.answers().map((a) => [a.id, a.state]), [['c1', 'sending'], ['c2', 'sent']]);
}));

test('busy on one computer leaves the send to the other, and neither answer hides the other', () => shop(['one', 'two'], async ({ w, c, pcs: [one, two] }) => {
  c.say({ id: 'c1', verb: 'send', ...one.body(true, { file: 'f' + '1'.repeat(31) }) }, w);
  await one.start();
  await two.start();
  assert.deepEqual(c.posts.map((e) => e.id), ['r.c1.one', 'r.c1.two']);
  assert.equal(c.answers().length, 2, 'the cloud kept both');
}));

test('the app closed after the claim: not sent again after the restart, and the phone hears that it was interrupted', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  pc.hang = true;
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  await pc.start();
  await settle();
  c.say({ id: 'c2', verb: 'send', ...pc.body(true) }, w);
  c.say({ id: 'c3', verb: 'send-status', sendId: SEND }, w);
  await pc.start();
  await settle();
  assert.equal(pc.uploads, 1);
  assert.deepEqual(c.answers().map((a) => [a.id, a.state, a.message]), [['c1', 'sending', undefined], ['c2', 'failed', 'interrupted'], ['c3', 'failed', 'interrupted']]);
}));

test('the claim stored but its reply lost: nothing is sent, by either computer, and the claim is not posted twice', () => shop(['one', 'two'], async ({ w, c, pcs: [one, two] }) => {
  let lost = false;
  c.reply = (e) => { if (!lost && /^s\./.test(e.id)) { lost = true; c.ids.add(e.id); return { status: 0, body: null }; } return null; };
  c.say({ id: 'c1', verb: 'send', ...one.body(true) }, w);
  await one.start();
  await two.start();
  await settle();
  assert.deepEqual([one.uploads, two.uploads], [0, 0]);
  assert.deepEqual(c.posts.map((e) => e.id), ['s.' + SEND, 'r.c1.one', 's.' + SEND]);
}));

test('an old phone\'s send, or one with a sendId too long to claim, sends nothing', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  c.say({ id: 'c1', verb: 'send', ...pc.body(false, { sendId: 'a'.repeat(64) }) }, w);
  c.say({ id: 'c2', verb: 'send', ...pc.body(false, { sendId: undefined }) }, w);
  await pc.start();
  await settle();
  assert.equal(pc.uploads, 0);
  assert.deepEqual(c.answers().map((a) => [a.id, a.ok, a.reason]), [['c1', true, 'not-claimed'], ['c2', false, 'bad-body']]);
}));

test('each start of the app answers under a word of its own', () => {
  const ids = [];
  const make = () => Relay.createCloudPrinterRelay({
    session: () => ({ url: 'u', shopId: 'S', token: 't', dek: 'K', scope: 'S' }), allowed: () => true,
    list: async () => ({ status: 200, body: { now: iso(T), events: [{ id: 1, kind: 'cmd-printer', at: iso(T), by: { role: 'owner', account: 'a' }, ciphertext: { id: 'c1', machineId: 'M1', verb: 'pause', at: iso(T) } }] } }),
    post: async (s, e) => { ids.push(e.id); return { status: 200, body: { ok: true } }; },
    open: (b) => b, seal: (p) => p, host: () => ({ control: async () => ({ status: 200, body: { ok: true } }) }), roleAllows: () => true,
    memory: Relay.createRelayMemory(), now: () => T, setInterval: () => ({ unref() {} }), clearInterval: () => {},
  });
  return Promise.all([make().start(), make().start()]).then(() => {
    assert.equal(ids.length, 2);
    for (const id of ids) assert.match(id, /^r\.c1\.[0-9a-f]{8}$/);
    assert.notEqual(ids[0], ids[1]);
  });
});
