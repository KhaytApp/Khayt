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
  return run.map((c) => (c.action.kind === 'send' ? { ...c, action: { ...c.action, at: iso(c.action.at) } } : c));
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
