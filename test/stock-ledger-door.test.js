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

test('the cloud merge never refuses a round: an oversized row is quarantined, the rest of the book merges (#3220 review)', () => {
  const local = { printLog: [], stockSuperseded: [] };
  const server = { printLog: [{ id: 'J1', rev: 1 }], stockSuperseded: [{ id: 'big', of: 'x', rev: 1, pad: 'x'.repeat(SL.DOOR_ROW_BYTES) }, { id: 'ok', of: 'x', rev: 1 }] };
  const out = Inbox.merge(local, server);
  assert.equal(out.refused, undefined);
  assert.deepEqual(local.printLog.map((r) => r.id), ['J1']);
  assert.deepEqual(local.stockSuperseded.map((r) => r.id), ['ok']);
  assert.deepEqual(out.ledgerRefused, [{ collection: 'stockSuperseded', id: 'big', reason: 'too_large' }]);
  // The same pull again (every round pulls the whole book): the same, never a wedge.
  const again = Inbox.merge(local, server);
  assert.deepEqual(again.ledgerRefused, out.ledgerRefused);
});

test('the size cap is derived from COVERS_CAP, so the largest checkpoint the writers make passes', () => {
  assert.equal(SL.DOOR_ROW_BYTES, SL.COVERS_CAP * 512);
  const v = JSON.parse(read('test/fixtures/stock-ledger-door-vectors.json')).cases.find((c) => c.name === 'full_checkpoint_passes');
  assert.ok(v.deltas[0].bytes < SL.DOOR_ROW_BYTES / 3, 'a full checkpoint is far inside the cap');
  assert.equal(v.said.ok, true);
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

test('the sync says what was left out, once per record per session', () => {
  const sync = read('renderer/cloud-sync.js');
  assert.match(sync, /merged\.ledgerRefused\.length && typeof deps\.onLedgerRefused === 'function'/);
  assert.doesNotMatch(sync, /merged\.refused/, 'nothing in the pull path refuses a round');
  const settings = read('renderer/settings.js');
  assert.match(settings, /onLedgerRefused: \(list\) => \{[\s\S]{0,400}if \(seen\.has\(k\)\) return false;[\s\S]{0,200}toast\(t\('sync\.ledger_skipped', \{ n: fresh\.length \}\)/);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'pt-BR', 'tr', 'ja', 'zh']) {
    assert.match(read('renderer/locales/' + lang + '.js'), /"sync\.ledger_skipped": "[^"]*\{n\}/, lang);
  }
});
