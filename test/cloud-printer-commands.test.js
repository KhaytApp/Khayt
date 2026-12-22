/**
 * lib/cloud-printer-commands.js held to test/fixtures/cloud-printer-commands-vectors.json: which
 * relayed printer commands run, which are only spent, and what a send carries (the Mac's
 * CloudPrinterCommands.read, rule for rule).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const CPC = require('../lib/cloud-printer-commands.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'cloud-printer-commands-vectors.json'), 'utf8'));
const iso = (ms) => (ms === -Infinity ? 'ahead' : new Date(ms).toISOString().replace('.000Z', 'Z'));

function plainRun(run) {
  return run.map(({ saidAt: _said, ...c }) => (c.action.kind === 'send' ? { ...c, action: { ...c.action, at: iso(c.action.at) } } : c));
}

for (const c of V.cases) {
  test(`vector: ${c.name}`, () => {
    const got = CPC.read(c.events, { open: (_blob) => null, now: Date.parse(V.now), handled: new Set(c.handled) });
    // The vectors carry the opened seal as `plain`: open by looking it up on the row.
    const rows = c.events.map((e) => ({ ...e, ciphertext: { plain: e.plain } }));
    const read = CPC.read(rows, { open: (blob) => blob.plain, now: Date.parse(V.now), handled: new Set(c.handled) });
    assert.deepEqual({ run: plainRun(read.run), spent: read.spent }, c.expect);
    assert.deepEqual(got, { run: [], spent: [] }, 'nothing runs that did not open');
  });
}

test('the vectors cover every verb and every way a command is refused', () => {
  const names = V.cases.map((c) => c.name).join('\n');
  for (const word of ['pause', 'stop', 'resume', 'files', 'send', 'send-status', 'unstamped', 'handled', '121 s', 'ahead', 'receivedAt', 'unknown verb']) {
    assert.ok(names.includes(word), word);
  }
});

for (const c of V.late) {
  test(`late: ${c.name}`, () => assert.equal(CPC.lateControl(c), c.expect));
}

const PC = require('../lib/printer-poll-cache.js');
for (const c of V.newPrint) {
  test(`new print: ${c.name}`, () => {
    const T = 1797759000000;
    const steps = [...(c.between || []), c.after];
    let e = PC.mergePollSuccess(null, c.before, T);
    assert.equal(e.newPrintAt, undefined, 'a first answer is never seen to begin');
    steps.forEach((s, i) => { e = PC.mergePollSuccess(e, s, T + Math.round((c.gapMs * (i + 1)) / steps.length)); });
    assert.equal(e.newPrintAt === undefined ? null : T + c.gapMs - e.newPrintAt, c.beganAgo);
  });
}

test('a new print this computer sent itself began by the end of its own send, not when a poll noticed it', () => {
  const T = 1797759000000;
  const idle = PC.mergePollSuccess(null, { state: 'standby' }, T);
  const e = PC.mergePollSuccess(idle, { state: 'printing', filename: 'a.gcode', progress: 0 }, T + 25000, { from: T + 1000, to: T + 5000 });
  assert.equal(e.newPrintAt, T + 5000);
  // Its own send ended before the word that it was preparing, or after it: the earlier of the two.
  const prep = PC.mergePollSuccess(idle, { state: 'preparing' }, T + 10000, { from: T + 1000, to: T + 5000 });
  assert.equal(PC.mergePollSuccess(prep, { state: 'printing' }, T + 40000, { from: T + 1000, to: T + 5000 }).newPrintAt, T + 5000);
  assert.equal(PC.mergePollSuccess(prep, { state: 'printing' }, T + 40000, { from: T + 20000, to: T + 21000 }).newPrintAt, T + 10000);
  const later = PC.mergePollSuccess(PC.mergePollFailure(e, 'no answer', T + 55000), { state: 'printing', filename: 'a.gcode', progress: 3 }, T + 85000);
  assert.equal(later.newPrintAt, T + 5000, 'kept while it goes on, across a missed poll');
});

for (const c of V.settledBy) test(`settled by another: ${c.name}`, () => assert.equal(CPC.settledBy(c.verb, c.answer), c.expect));
for (const c of V.lateAnswer) test(`late answer: ${c.verb}`, () => assert.deepEqual(CPC.lateAnswer(c.verb), { status: c.status, body: c.body }));

test('a control carries when it was said, and one stamped a little ahead still runs', () => {
  const now = Date.parse(V.now);
  const at = (s) => new Date(now + s * 1000).toISOString();
  const read = (o) => CPC.read([{ id: 1, kind: 'cmd-printer', by: { role: 'owner', account: 'a' }, ciphertext: { id: 'c1', machineId: 'M1', verb: o.verb || 'stop', at: at(o.sealed) }, at: at(o.at), ...(o.received === undefined ? {} : { receivedAt: at(o.received) }) }],
    { open: (b) => b, now, handled: new Set() }).run[0];
  assert.equal(read({ sealed: -20, at: -10, received: -5 }).saidAt, now - 5000, 'a Stop is as old as the server says');
  assert.equal(read({ verb: 'resume', sealed: -20, at: -10, received: -5 }).saidAt, now - 20000, 'a Resume by its oldest stamp');
  assert.equal(read({ sealed: -20, at: -10 }).saidAt, now - 20000, 'no server stamp: the older of the phone\'s');
  assert.equal(read({ verb: 'resume', sealed: 6, at: 0 }).saidAt, -Infinity, 'a Resume stamped ahead, with nothing to check it by');
  assert.equal(read({ verb: 'resume', sealed: 6, at: 6, received: -1 }).saidAt, now - 1000);
  assert.equal(read({ sealed: 6, at: 6, received: -1 }).saidAt, now - 1000, 'a phone whose clock is 6 s fast can still stop a print');
});

test('quiet answers, and the verb a command is judged on', () => {
  for (const reason of ['not-found', 'not-connected', 'not-watched', 'unknown-send']) assert.equal(CPC.quiet({ ok: false, reason }), true, reason);
  assert.equal(CPC.quiet({ ok: false, reason: 'start-refused' }), false);
  assert.equal(CPC.quiet({ ok: true, state: 'paused' }), false);
  assert.equal(CPC.printerVerbOf({ action: { kind: 'control', verb: 'pause' } }), 'control');
  for (const kind of ['files', 'send', 'status']) assert.equal(CPC.printerVerbOf({ action: { kind } }), 'send');
});

test('the server\'s clock is used when it reads', () => {
  assert.equal(CPC.clock('2026-12-21T10:00:00Z', 5), Date.parse('2026-12-21T10:00:00Z'));
  assert.equal(CPC.clock(null, 5), 5);
  assert.equal(CPC.clock('nope', 5), 5);
});

test('loads without require, as JavaScriptCore loads it', () => {
  const ctx = {}; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'lib', 'cloud-printer-commands.js'), 'utf8'), ctx);
  assert.equal(vm.runInContext('typeof KhaytCloudPrinterCommands.read', ctx), 'function');
});
