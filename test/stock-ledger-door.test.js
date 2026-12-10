'use strict';
// The stock ledger's doors (Mac audit M3): rows from another device are judged by the ledger's own
// record rules, with size and count caps (lib/stock-ledger.js doorCheck).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
require('../lib/sync.js');
const SL = require('../lib/stock-ledger.js');
const Inbox = require('../lib/cloud-inbox.js');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const BY = '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const goodWaste = (n) => SL.waste({}, { wasteId: 'w' + n, draws: [{ spoolId: 's1', grams: 12.5 }] },
  { by: BY, n, at: '2026-12-09T10:00:00.000Z', localDate: '2026-12-09' }).record;

test('the shared vectors are what the rules say (regenerate with scripts/write-stock-ledger-door-vectors.js)', { timeout: 60000 }, () => {
  execFileSync(process.execPath, [path.join(root, 'scripts', 'write-stock-ledger-door-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('the cloud inbox keeps a good ledger row, refuses and names a bad one, and applies the rest', () => {
  const local = { printLog: [], stockMoves: [], stockSuperseded: [] };
  const bad = Object.assign(goodWaste(2), { kind: 'receipt', rev: 1 });
  const server = { printLog: [{ id: 'J1', rev: 1 }], stockMoves: [Object.assign(goodWaste(1), { rev: 1 }), bad], stockSuperseded: [{ id: 'nostub', rev: 1 }] };
  const out = Inbox.merge(local, server);
  assert.deepEqual(local.stockMoves.map((r) => r.id), ['waste|w1']);
  assert.deepEqual(local.stockSuperseded, []);
  assert.deepEqual(local.printLog.map((r) => r.id), ['J1'], 'the rest of the pull is applied');
  assert.deepEqual(out.ledgerRefused, [
    { collection: 'stockMoves', id: 'waste|w2', reason: 'kind_mismatch' },
    { collection: 'stockSuperseded', id: 'nostub', reason: 'bad_of' },
  ]);
});

test('a ledger row past the size cap refuses the whole cloud merge: nothing applied', () => {
  const local = { printLog: [], stockSuperseded: [] };
  const server = { printLog: [{ id: 'J1', rev: 1 }], stockSuperseded: [{ id: 'big', of: 'x', rev: 1, pad: 'x'.repeat(SL.DOOR_ROW_BYTES) }] };
  const out = Inbox.merge(local, server);
  assert.deepEqual(out.refused, { reason: 'ledger-too-large', collection: 'stockSuperseded' });
  assert.equal(out.applied, 0);
  assert.deepEqual(local.printLog, [], 'nothing of the pull was applied');
});

test('the reader and the door use one stub rule; a device\'s own book on load is still carried whole', () => {
  assert.equal(SL.validateSuperseded({ id: 'a', of: 'b' }), null);
  assert.equal(SL.validateSuperseded({ of: 'b' }), 'bad_id');
  const idx = SL.index({ stockSuperseded: [{ of: 'x' }, { id: 's', of: 'x' }] });
  assert.equal((idx.stubs.get('x') || []).length, 1, 'a stub without an id is not read');
  // store-validate (load) keeps any object-shaped ledger row: the doors are the only judges.
  assert.match(read('lib/store-validate.js'), /stockMoves: isPlainObject,\s*stockSuperseded: isPlainObject,/);
});

test('both windows load the ledger rules before the cloud inbox', () => {
  for (const f of ['renderer/index.html', 'renderer/bedready.html']) {
    assert.match(read(f), /<script src="\.\.\/lib\/stock-ledger\.js"><\/script>\n<script src="\.\.\/lib\/cloud-inbox\.js"><\/script>/, f);
  }
});

test('a refused merge fails the cloud round before anything is saved, pushed or kept', () => {
  const src = read('renderer/cloud-sync.js');
  const at = src.indexOf('if (merged && merged.refused) {');
  assert.ok(at > 0);
  const block = src.slice(at, src.indexOf('}', src.indexOf('}', at) + 1) + 1);
  assert.match(block, /return \{ ok: false, error: 'ledger-too-large'/);
  assert.doesNotMatch(block, /commitView|save\(|push\(/);
  assert.ok(at < src.indexOf('deps.save();', at), 'the refusal returns before the save');
});
