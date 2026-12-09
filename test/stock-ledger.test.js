'use strict';
// The stock ledger's rules (item 14 Phase 0.1): every vector the Swift twin replays, replayed here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const L = require('../lib/stock-ledger.js');
const V = require('./fixtures/stock-ledger-vectors.json');

test('the vectors are what the rules write', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-stock-ledger-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('the ledger\'s own SHA-256 is SHA-256', () => {
  for (const s of ['', 'abc', 'خيط', '🧵', 'x'.repeat(55), 'y'.repeat(56), 'z'.repeat(130)]) {
    assert.equal(L.sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'), JSON.stringify(s));
  }
});

test('rounding: grams to deci-grams, half away from zero', () => {
  for (const r of V.rounding) assert.equal(L.toDg(r.grams), r.dg, String(r.grams));
});

test('fingerprints: the canonical content and its SHA-256', () => {
  for (const f of V.fingerprints) {
    assert.equal(L.canonical(L.content(f.record)), f.canonical);
    assert.equal(L.fingerprint(JSON.parse(JSON.stringify(f.record))), f.fp);
  }
});

test('validation: the record alone, the same reason on every receiver', () => {
  assert.ok(V.validation.length >= 20);
  for (const c of V.validation) assert.equal(L.validate(c.record), c.reason, c.name);
});

test('fold: arrival order never changes the outcome', () => {
  for (const c of V.fold) {
    const out = L.fold(c.book, c.incoming);
    assert.deepEqual(out.stockMoves.map((r) => r.id + '|' + r.by + '|' + r.n), c.expect.moves, c.name);
    assert.deepEqual(out.stockSuperseded.map((s) => s.id), c.expect.stubs, c.name);
    assert.deepEqual(out.dropped, c.expect.dropped, c.name);
  }
});

test('stories: what is left on each spool, and why', () => {
  assert.ok(V.stories.length >= 19);
  for (const s of V.stories) {
    for (const [spool, want] of Object.entries(s.expect.spools)) {
      const st = L.spoolState(s.book, spool, s.opts);
      assert.equal(st.dg, want.dg, s.name);
      assert.equal(st.latest ? st.latest.id : null, want.latest, s.name);
      assert.deepEqual(st.frontier.map((r) => r.id), want.frontier, s.name);
      assert.deepEqual(st.ancestors.map((r) => r.id), want.ancestors, s.name);
      assert.deepEqual(st.counted.map((r) => r.id).sort(), want.counted, s.name);
    }
  }
});

test('writers: exactly the records the vectors hold, from the same book', () => {
  assert.ok(V.writerBook && V.writers.length >= 12);
  for (const w of V.writers) {
    const res = L[w.fn].apply(null, [w.book || V.writerBook].concat(w.args, [w.ctx], w.opts ? [w.opts] : []));
    assert.deepEqual(res, w.expect, w.name);
  }
});

test('a partial book holding keepFor reads as the whole; one without the ancestors does not', () => {
  const s = V.slices;
  assert.deepEqual(L.keepFor(s.book, s.spool), s.keep);
  assert.equal(L.remaining(s.book, s.spool), s.wholeDg);
  for (const p of s.partials) {
    const part = { inventory: s.book.inventory, stockSuperseded: s.book.stockSuperseded,
      stockMoves: s.book.stockMoves.filter((r) => p.ids.includes(r.id)) };
    assert.equal(L.remaining(part, s.spool), p.dg);
  }
  assert.equal(s.partials[0].dg, s.wholeDg, 'keepFor plus an old job reads as the whole');
  assert.notEqual(s.partials[1].dg, s.wholeDg, 'without the ancestors the old job counts again');
});

test('the switch-on, legacy conversion and the checker', () => {
  assert.deepEqual(L.openings(V.opening.book, V.opening.epoch, V.opening.ctx), V.opening.expect, V.opening.name);
  for (const c of V.legacy.cases) assert.deepEqual(L.legacyFromWrite(V.legacy.book, c.write, V.legacy.ctx), c.expect, c.name);
  assert.deepEqual(L.check(V.checker.book), V.checker.expect, V.checker.name);
});
