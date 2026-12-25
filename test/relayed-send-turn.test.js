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
for (const c of V.claims) test(`claims: ${c.name}`, () => assert.equal(CPC.claims(c.answer, c.repeat, c.knows), c.want));
for (const c of V.outcomes) test(`the cloud says: ${c.name}`, () => assert.equal(CPC.claimOutcome(c.status, c.body), c.want));

for (const c of V.stopReaches) test(`a Stop and a start: ${c.name}`, () => assert.equal(CPC.stopReaches(c.stop, c.start), c.want));
for (const c of V.stopPlan) test(`what a Stop does: ${c.name}`, () => assert.deepEqual(CPC.stopPlan(c), c.want));
for (const c of V.followStop) test(`a Stop that waits: ${c.name}`, () => assert.equal(CPC.followStop(c), c.want));

test('what the phone is told', () => {
  assert.deepEqual(CPC.unchecked('s1'), V.answers.unchecked);
  assert.deepEqual(CPC.elsewhere('s1'), V.answers.elsewhere);
  assert.deepEqual(CPC.stopped('s1'), V.answers.stopped);
});

const T = Date.parse('2026-12-24T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const SEND = 'send-cccccccccccccccc';
/** An answer in one word: how the send stands, or why not. */
const said = (b) => (b.ok ? (['not-claimed', 'elsewhere', 'start-refused', 'stale'].includes(b.reason) ? b.reason : b.state) : b.reason);
const byId = (list) => [...list].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = () => sleep(5);
/** Waits until something HAS happened, however busy the machine is; a sleep is only for "nothing more happens". */
async function until(happened, what) {
  const end = Date.now() + 10000;
  while (!happened()) {
    assert.ok(Date.now() < end, `still waiting after 10 s: ${what}`);
    await sleep(2);
  }
}

/** Holds something until it is opened; shop() opens the ones a failed test left shut. */
const gates = new Set();
const gate = () => { let open; const shut = new Promise((r) => { open = r; }); gates.add(open); return { shut, open }; };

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
  const pc = { dir, uploads: 0, looks: 0, timers: new Set(), stops: [], did: [], state: 'ready', prints: null, bedClear: true, fails: false, hang: false, word: name };
  const store = {
    printLog: [{ id: 'J1', status: 'printing', parts: [] }],
    machines: [{ id: 'M1', printerModelName: 'Snapmaker U1', printerApi: { type: 'moonraker', host: '192.168.1.50' }, clearsOwnBed: true }],
  };
  pc.start = () => {
    pc.host = Host.createPhonePrinterSendHost({
      getStore: () => store, now: () => w.t,
      getLive: () => (pc.unseen ? {} : { state: pc.bedClear ? pc.state : 'printing', filename: pc.prints || '', lastUpdated: w.t }),
      stopLookMs: 2, stopSayMs: 60,
      fresh: async () => (pc.looks += 1, pc.silent ? null : { state: pc.state, filename: pc.prints || '', lastUpdated: w.t }),
      command: async (m, verb) => {
        pc.did.push(verb);
        if (pc.onCommand) await pc.onCommand(verb);
        if (pc.refuses) return { ok: false, error: 'refused by the printer' };
        if (verb === 'cancel' && pc.state !== 'printing') return { ok: false, error: 'No job is running' };
        if (verb === 'cancel') { pc.state = 'ready'; pc.stops.push(pc.prints); }
        return { ok: true };
      },
      log: Host.createSendLog({ fs, path: path.join(dir, 'sends.json'), now: () => w.t }),
      jobFiles: () => [{ name: 'a.gcode', fullPath: gcode }],
      facts: async () => (pc.onFacts && await pc.onFacts(), { ok: true, name: 'a.gcode', read: true, sliced: true, printerNames: ['Snapmaker U1'] }),
      upload: async (m, file, start, lastLook) => {
        if (pc.beforeLook) await pc.beforeLook();
        if (start) {
          const why = lastLook({ state: pc.state, lastUpdated: w.t }, true, 'a.gcode');
          if (why) return { ok: false, refused: why };
        }
        pc.uploads += 1;
        if (pc.onUpload) { const said = await pc.onUpload(); if (said) return said; }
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
      heardAgo: () => (pc.silent ? null : 0),
      host: () => pc.host, roleAllows: () => true, computer: () => 'PC-1', word: pc.word,
      memory: Relay.createRelayMemory({ fs, path: path.join(dir, 'relay.json') }),
      now: () => w.t, setInterval: () => ({ unref() {} }), clearInterval: () => {},
      setTimeout: (fn, ms) => {
        const timer = setTimeout(fn, (pc.fast && ms === Relay.CLAIM_MS) || (pc.soon && ms >= 5000 && ms <= 20000 && ms !== Relay.CLAIM_MS) ? 5 : ms);
        pc.timers.add(timer);
        return timer;
      },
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
  try { await run({ w, c, pcs }); } finally {
    // A test that failed halfway leaves a Stop asking every few ms, and the process would never end:
    // past every limit it gives up, once what it waits for is let go.
    w.t += 24 * 3600 * 1000;
    for (const open of gates) open();
    gates.clear();
    for (const p of pcs) { if (p.relay) p.relay.stop(); for (const timer of p.timers) clearTimeout(timer); }
    await settle();
    for (const p of pcs) fs.rmSync(p.dir, { recursive: true, force: true });
  }
}

for (const v of V.turns) test(`a turn: ${v.name}`, () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  if (v.bedBefore) pc.bedClear = false;
  pc.fails = v.uploadFails === true;
  pc.unseen = v.unseen === true;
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
  assert.deepEqual(byId(c.answers()).map((a) => [a.id, a.state, a.message]), [['c1', 'sending', undefined], ['c2', 'failed', 'interrupted'], ['c3', 'failed', 'interrupted']]);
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
  assert.deepEqual(byId(c.answers()).map((a) => [a.id, a.ok, a.reason]), [['c1', true, 'not-claimed'], ['c2', false, 'bad-body']]);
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

/* ── A STOP WHILE THE START IS UNDER WAY ─────────────────────────────────────────────── */

const stopRow = (c, w, id = 'c2') => c.say({ id, verb: 'stop' }, w);
const words = (c) => byId(c.answers()).map((a) => [a.id, a.ok, a.ok ? (a.reason || a.state) : (a.why || a.reason)]);

test('a Stop behind the send on one page: nothing starts, and the cancelled start takes the claim', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  stopRow(c, w);
  await pc.start();
  await settle();
  assert.deepEqual([pc.uploads, pc.did], [0, []]);
  assert.deepEqual(words(c), [['c1', true, 'stopped'], ['c2', true, 'ready']]);
  assert.equal(c.posts.find((e) => e.ciphertext.sealed.id === 'c1').id, 's.' + SEND);
  // The same send again, over both roads and after a restart: told the same, and never started.
  c.say({ id: 'c3', verb: 'send', ...pc.body(true) }, w);
  await pc.start();
  assert.equal((await pc.host.send('M1', pc.body(true), 'device:x')).body.reason, 'stopped');
  assert.equal(pc.uploads, 0);
}));

test('a Stop before the send on one page leaves that send alone', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  stopRow(c, w, 'c0');
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  await pc.start();
  await settle();
  assert.deepEqual([pc.uploads, pc.did], [1, ['cancel']]);
  assert.equal(pc.host.status(SEND, 'account:a1').body.state, 'printing');
}));

test('a start waits for the Stop said before it, so that Stop cannot end it', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = gate();
  pc.onCommand = () => g.shut;
  stopRow(c, w, 'c0');
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  const p = pc.start();
  await settle();
  assert.equal(pc.uploads, 0, 'the earlier Stop is still with the printer');
  g.open();
  await p; await settle();
  assert.equal(pc.uploads, 1);
}));

test('a Stop in the next poll while the claim hangs: the poll is not held up, and nothing is uploaded', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = gate();
  c.onPost = (e) => (/^s\./.test(e.id) ? g.shut : null);
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  const first = pc.start();
  await settle();
  stopRow(c, w);
  const next = pc.relay.tick();
  await settle();
  assert.deepEqual(c.answers(), [], 'the Stop says nothing before it is known whose the send is');
  g.open();
  await Promise.all([first, next]);
  assert.deepEqual([pc.uploads, pc.did], [0, []]);
  assert.deepEqual(byId(c.answers()).map((a) => [a.id, a.state, a.reason]), [['c1', 'sending', undefined], ['c1', 'failed', 'stopped'], ['c2', 'ready', undefined]]);
}));

test('the claim is given up after 8 s: nothing is sent, and a claim taken later changes nothing', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  assert.equal(Relay.CLAIM_MS, 8000);
  const g = gate();
  c.onPost = (e) => (/^s\./.test(e.id) ? g.shut : null);
  pc.fast = true;
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  await pc.start();
  assert.deepEqual(words(c), [['c1', true, 'not-claimed']]);
  g.open();
  await settle();
  assert.equal(pc.uploads, 0);
}));

test('a Stop before the start goes out with the file (a Bambu\'s upload): the start is refused, no Stop goes to the printer', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = gate();
  pc.beforeLook = () => g.shut;
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  await pc.start();
  await settle();
  stopRow(c, w);
  await pc.relay.tick();
  g.open();
  await settle();
  assert.deepEqual([pc.uploads, pc.did], [0, []]);
  assert.deepEqual([pc.host.status(SEND, 'account:a1').body.reason, words(c)[1]], ['stopped', ['c2', true, 'ready']]);
}));

test('something else prints: the start is called off and the printer is stopped', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = gate();
  pc.beforeLook = () => g.shut;
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  await pc.start();
  await settle();
  Object.assign(pc, { state: 'printing', prints: 'other.gcode' });
  stopRow(c, w);
  await pc.relay.tick();
  g.open();
  await settle();
  assert.deepEqual([pc.uploads, pc.stops], [0, ['other.gcode']]);
}));

/** A start that is going out: the upload is held after its last look. */
async function goingOut({ w, c, pc }, ends) {
  const g = gate();
  pc.onUpload = async () => { await g.shut; return ends(); };
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  await pc.start();
  await settle();
  assert.equal(pc.uploads, 1);
  stopRow(c, w);
  return g;
}

test('the start is going out: the Stop waits for the upload, then stops the print', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = await goingOut({ w, c, pc }, () => { Object.assign(pc, { state: 'printing', prints: 'a.gcode' }); return { ok: true, started: true }; });
  const p = pc.relay.tick();
  await settle();
  assert.deepEqual(pc.did, [], 'an idle printer has nothing to stop yet');
  g.open();
  await p;
  assert.deepEqual([pc.stops, words(c)[1]], [['a.gcode'], ['c2', true, 'ready']]);
}));

test('the start is going out and the printer already prints: stopped before the upload returns', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = await goingOut({ w, c, pc }, () => ({ ok: true, started: true }));
  Object.assign(pc, { state: 'printing', prints: '/gcodes/A.gcode' });
  await pc.relay.tick();
  assert.deepEqual(pc.stops, ['/gcodes/A.gcode']);
  g.open();
}));

test('the upload fails and the print starts after all: the phone hears that it is not known, and the print is stopped', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = await goingOut({ w, c, pc }, () => ({ ok: false, error: 'timeout' }));
  g.open();
  await pc.relay.tick();   // past stopSayMs
  assert.deepEqual(words(c)[1], ['c2', false, 'stopping']);
  Object.assign(pc, { state: 'printing', prints: 'a.gcode' });
  await until(() => pc.stops.length, 'the print is stopped');
  assert.deepEqual(pc.stops, ['a.gcode']);
}));

for (const [name, change] of [
  ['another file is started at the printer', (pc) => Object.assign(pc, { state: 'printing', prints: 'other.gcode' })],
  ['a minute later', (pc, w) => { w.t += 60001; }],
]) test(`the upload fails, then ${name}: the waiting Stop is dropped`, () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = await goingOut({ w, c, pc }, () => ({ ok: false, error: 'timeout' }));
  const p = pc.relay.tick();
  await settle();
  g.open();
  await settle();
  assert.deepEqual(pc.did, []);
  change(pc, w);
  await p;
  await sleep(20);
  Object.assign(pc, { state: 'printing', prints: 'a.gcode' });
  await sleep(20);
  assert.deepEqual(pc.did, []);
}));

test('a Stop never touches a file sent without a start', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  c.say({ id: 'c1', verb: 'send', ...pc.body(false) }, w);
  stopRow(c, w);
  await pc.start();
  await settle();
  assert.deepEqual([pc.uploads, pc.did], [1, ['cancel']]);
}));

test('a Stop over the Wi-Fi reaches a relayed start, and a relayed Stop one from the Wi-Fi', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = gate();
  pc.beforeLook = () => g.shut;
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  await pc.start();
  assert.deepEqual((await pc.host.control('M1', 'cancel')).body, { ok: true, state: 'ready' });
  const other = { ...pc.body(true), sendId: 'send-dddddddddddddddd' };
  g.open(); await settle();
  const g2 = gate();
  pc.beforeLook = () => g2.shut;
  w.t += 1000;
  assert.equal((await pc.host.send('M1', other, 'device:x')).status, 202);
  w.t += 5000;
  stopRow(c, w);
  await pc.relay.tick();
  g2.open(); await settle();
  assert.deepEqual([pc.uploads, pc.did, pc.host.status(other.sendId, 'device:x').body.reason], [0, [], 'stopped']);
}));

test('two computers, the Stop reaches both while the claims are out: one says stopped, the other nothing', () => shop(['one', 'two'], async ({ w, c, pcs }) => {
  const g = gate();
  c.onPost = (e) => (/^s\./.test(e.id) ? g.shut : null);
  c.say({ id: 'c1', verb: 'send', ...pcs[0].body(true) }, w);
  const first = pcs.map((p) => p.start());
  await settle();
  stopRow(c, w);
  const next = pcs.map((p) => p.relay.tick());
  await settle();
  assert.deepEqual(c.answers(), []);
  g.open();
  await Promise.all([...first, ...next]);
  assert.deepEqual([pcs[0].uploads + pcs[1].uploads, ...pcs.map((p) => p.did)], [0, [], []]);
  assert.deepEqual(byId(c.answers()).map((a) => a.id), ['c1', 'c1', 'c2'], 'sending, then stopped; one answer to the Stop');
}));

test('two computers: the cancel comes back as a duplicate, so this one says nothing, and stops the printer when it prints', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  for (const active of [false, true]) {
    const sendId = 'send-eeeeeeeeeeeeeee' + (active ? 1 : 0);
    c.ids.add('s.' + sendId);
    c.say({ id: 'x' + active, verb: 'send', ...pc.body(true, { sendId }) }, w);
    stopRow(c, w, 'y' + active);
    c.onPost = () => { if (active) Object.assign(pc, { state: 'printing', prints: 'a.gcode' }); };
    await (active ? pc.relay.tick() : pc.start());
    await settle();
  }
  assert.deepEqual([pc.uploads, pc.stops], [0, ['a.gcode']]);
  assert.deepEqual(c.answers().map((a) => [a.id, a.ok]), [['ytrue', true]]);
}));

test('two computers: a Stop said after the other took the send is not answered "no job" from here', () => shop(['one', 'two'], async ({ w, c, pcs: [one, two] }) => {
  c.say({ id: 'c1', verb: 'send', ...one.body(true) }, w);
  await one.start();
  await two.start();
  Object.assign(one, { state: 'printing', prints: 'a.gcode' });
  w.t += 10000;
  stopRow(c, w);
  await two.relay.tick();
  assert.equal(c.answers().length, 1);
  await one.relay.tick();
  assert.deepEqual(words(c)[1], ['c2', true, 'ready']);
}));

test('a Stop whose cancel could not be posted as the claim: nothing starts, and nobody says "stopped"', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  c.reply = (e) => (/^s\./.test(e.id) ? { status: 503, body: {} } : null);
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  stopRow(c, w);
  await pc.start();
  await settle();
  assert.equal(pc.uploads, 0);
  assert.deepEqual(words(c), [['c1', true, 'not-claimed'], ['c2', false, 'not-printing']]);
}));

test('two starts for one printer on one page: the first said has it', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  c.say({ id: 'c2', verb: 'send', ...pc.body(true, { sendId: 'send-ffffffffffffffff' }) }, w);
  await pc.start();
  await settle();
  assert.equal(pc.uploads, 1);
  assert.deepEqual(words(c), [['c1', true, 'sending'], ['c2', false, 'not-idle']]);
}));

test('Pause then Resume on one page keep their order; a Stop behind a Resume calls it off', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = gate();
  Object.assign(pc, { state: 'printing', prints: 'a.gcode', onCommand: (verb) => (verb === 'pause' ? g.shut : null) });
  c.say({ id: 'c1', verb: 'pause' }, w);
  c.say({ id: 'c2', verb: 'resume' }, w);
  const p = pc.start();
  await settle();
  assert.deepEqual(pc.did, ['pause']);
  g.open();
  await p;
  assert.deepEqual(pc.did, ['pause', 'resume']);
  pc.did.length = 0;
  c.say({ id: 'c3', verb: 'resume' }, w);
  stopRow(c, w, 'c4');
  await pc.relay.tick();
  assert.deepEqual([pc.did, words(c)[2]], [['cancel'], ['c3', false, 'stopped']]);
}));

test('two starts on one page, the first with the slower checks: it still has the printer', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  let n = 0;
  pc.onFacts = () => ((n += 1) === 1 ? new Promise((r) => setTimeout(r, 10)) : null);
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  c.say({ id: 'c2', verb: 'send', ...pc.body(true, { sendId: 'send-ffffffffffffffff' }) }, w);
  await pc.start();
  await settle();
  assert.deepEqual([pc.uploads, words(c)], [1, [['c1', true, 'sending'], ['c2', false, 'not-idle']]]);
}));

test('a newer start went out after the failed upload: the old Stop does not end it', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = await goingOut({ w, c, pc }, () => ({ ok: false, error: 'timeout' }));
  const p = pc.relay.tick();
  await settle();
  g.open();
  await p;
  pc.onUpload = () => { Object.assign(pc, { state: 'printing', prints: 'a.gcode' }); return { ok: true, started: true }; };
  assert.equal((await pc.host.send('M1', { ...pc.body(true), sendId: 'send-gggggggggggggggg' }, 'device:x')).status, 202);
  await until(() => pc.state === 'printing', 'the newer start prints');
  await sleep(30);
  assert.deepEqual([pc.uploads, pc.did, pc.state], [2, [], 'printing']);
}));

test('two relayed commands go by their order in the cloud, whatever the phones\' clocks say', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = gate();
  pc.beforeLook = () => g.shut;
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  await pc.start();
  w.t -= 10000; stopRow(c, w); w.t += 10000;
  await pc.relay.tick();
  g.open(); await settle();
  assert.deepEqual([pc.uploads, pc.did], [0, []]);
}));

/* ── A COMPUTER THAT CAN'T SEE THE PRINTER, AND A SHOP WITH ONE COMPUTER ─────────────── */

/** Lets the relay's held answers go at once. */
const hurry = (pc) => { pc.soon = true; };

test('a laptop away from the shop sees the send first: it does not take it, and the shop\'s computer prints', () => shop(['away', 'shop'], async ({ w, c, pcs: [away, here] }) => {
  Object.assign(away, { unseen: true, silent: true });
  hurry(away);
  c.say({ id: 'c1', verb: 'send', ...here.body(true) }, w);
  await away.start();
  await here.start();
  await until(() => here.uploads && c.answers().length, 'the shop\'s computer sends it and says so');
  await sleep(60);
  assert.deepEqual([away.uploads, here.uploads], [0, 1]);
  assert.deepEqual(c.answers().map((a) => [a.id, a.state]), [['c1', 'sending']], 'the laptop\'s refusal is not said');
}));

test('the shop\'s only computer, the printer off: the phone hears the refusal, a retry\'s too', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  Object.assign(pc, { unseen: true, silent: true });
  hurry(pc);
  c.say({ id: 'c1', verb: 'send', ...pc.body(true) }, w);
  await pc.start();
  await until(() => c.answers().length, 'the refusal is said');
  assert.deepEqual(words(c), [['c1', false, 'not-idle']]);
  c.say({ id: 'c2', verb: 'send', ...pc.body(true) }, w);
  await pc.relay.tick();
  await until(() => c.answers().length > 1, 'the second answer is said');
  assert.deepEqual(words(c)[1], ['c2', false, 'not-idle']);
  assert.ok(!c.ids.has('s.' + SEND), 'never claimed');
}));

for (const [name, set, want] of [
  ['the printer is idle', {}, [false, 'not-printing']],
  ['another print runs and its Stop works', { state: 'printing', prints: 'other.gcode' }, [true, 'ready']],
  ['another print runs and the printer refuses the Stop', { state: 'printing', prints: 'other.gcode', refuses: true }, [false, 'refused']],
  ['the printer does not answer', { silent: true }, [false, 'refused']],
]) test(`one computer refused the send without a claim, then a Stop, ${name}: the phone hears an answer`, () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  hurry(pc);
  c.say({ id: 'c1', verb: 'send', ...pc.body(true, { file: 'f' + '1'.repeat(31) }) }, w);
  await pc.start();
  Object.assign(pc, set);
  stopRow(c, w);
  await pc.relay.tick();
  await until(() => c.answers().length > 1, 'the second answer is said');
  assert.deepEqual(words(c)[1], ['c2', ...want]);
}));

test('the printer prints our file and refuses the waiting Stop: asked for a minute, then no more', () => shop(['one'], async ({ w, c, pcs: [pc] }) => {
  const g = await goingOut({ w, c, pc }, () => ({ ok: false, error: 'timeout' }));
  pc.refuses = true;
  const p = pc.relay.tick();
  await settle();
  g.open();
  Object.assign(pc, { state: 'printing', prints: 'a.gcode' });
  await p;
  await until(() => pc.did.length > 1, 'the printer is asked again');
  w.t += 60001;
  const looks = pc.looks;
  await until(() => pc.looks > looks, 'one more look, now that the minute is over');
  await settle();
  const n = pc.did.length;
  await sleep(30);
  assert.equal(pc.did.length, n);
}));
