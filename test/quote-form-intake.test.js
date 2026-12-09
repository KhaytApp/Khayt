'use strict';
/**
 * lib/quote-form-intake.js: the rules for taking a quote-form request off
 * Khayt Cloud and into the book, as the Mac's QuoteFormFile.swift has them.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const Q = require('../lib/quote-form-intake.js');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('a quote-form request is told from a store order by payload.source', () => {
  assert.equal(Q.isQuoteForm({ id: 'a', payload: { source: 'quote-form' } }), true);
  assert.equal(Q.isQuoteForm({ id: 'a', payload: { source: 'salla' } }), false);
  assert.equal(Q.isQuoteForm({ id: 'a', source: 'quote-form', payload: {} }), false, 'the source is in the payload, as the Mac reads it');
  assert.equal(Q.isQuoteForm({ id: 'a' }), false);
  assert.equal(Q.isQuoteForm(null), false);
});

test('a file object with no name is still a file (the drain would delete it)', () => {
  assert.equal(Q.fileMeta({}), null);
  assert.equal(Q.fileMeta({ file: 'x.stl' }), null);
  const m = Q.fileMeta({ file: { bytes: 12, sha256: ' ABC ' } });
  assert.deepEqual(m, { name: 'model', bytes: 12, sha256: 'abc', type: '', expiresAt: '' });
  assert.equal(Q.fileMeta({ file: { bytes: -1 } }).bytes, -1);
  assert.equal(Q.fileMeta({ file: { bytes: Infinity } }).bytes, -1);
  assert.equal(Q.fileMeta({ file: { bytes: '12' } }).bytes, -1, 'a size the cloud did not say as a number is not said');
});

test('a stranger’s file name is never a path', () => {
  assert.equal(Q.safeName('../../etc/passwd'), 'passwd');
  assert.equal(Q.safeName('C:\\Users\\x\\bracket.stl'), 'bracket.stl');
  assert.equal(Q.safeName('...hidden.stl'), 'hidden.stl');
  assert.equal(Q.safeName('a\u0000b:c.stl'), 'abc.stl');
  assert.equal(Q.safeName(''), 'model');
  assert.equal(Q.safeName('/'), 'model');
  const long = Q.safeName('😀'.repeat(120) + '.stl');
  assert.ok(new TextEncoder().encode(long).length <= 200, 'bounded in UTF-8 bytes, which is what NAME_MAX counts');
  assert.ok(long.endsWith('.stl'));
  assert.ok(!long.includes('\uFFFD'), 'never cut through a character');
});

test('machine files: G-code, sliced plates, and anything not a mesh or CAD', () => {
  for (const n of ['part.stl', 'Part.STL', 'a.3mf', 'b.obj', 'c.step', 'd.stp', 'e.iges', 'f.igs', 'g.amf', 'h.ply']) assert.equal(Q.isMachineFile(n), false, n);
  for (const n of ['a.gcode', 'a.gco', 'a.g', 'a.bgcode', 'plate.gcode.3mf', 'PLATE.GCODE.3MF', 'noext', 'x.exe']) assert.equal(Q.isMachineFile(n), true, n);
});

test('Slice & print never offers a machine file a visitor sent', () => {
  assert.equal(Q.offeredToPrinter({ filename: 'a.gcode' }), true, 'the shop’s own G-code');
  assert.equal(Q.offeredToPrinter({ filename: 'Q-1.stl', originalName: 'bracket.stl', fromVisitor: true }), true);
  assert.equal(Q.offeredToPrinter({ filename: 'Q-1.gcode', originalName: 'plate.gcode', fromVisitor: true }), false);
  assert.equal(Q.offeredToPrinter({ filename: 'Q-1.3mf', originalName: 'plate.gcode.3mf', fromVisitor: true }), false, 'a sliced plate in 3MF clothing');
  assert.equal(Q.offeredToPrinter({ filename: 'Q-1.gcode', originalName: 'renamed.stl', fromVisitor: true }), false, 'either name being a machine file is enough');
  assert.equal(Q.offeredToPrinter(null), true);
});

test('check: the payload hash is required, the header checked only when sent, the size when said', () => {
  const bytes = Buffer.from('solid x\nendsolid x\n');
  const got = { length: bytes.length, sha256: sha(bytes) };
  const meta = { bytes: bytes.length, sha256: sha(bytes).toUpperCase() };
  assert.equal(Q.check(meta, got, undefined), null, 'no header: not a refusal (a proxy may strip it)');
  assert.equal(Q.check(meta, got, sha(bytes)), null);
  assert.equal(Q.check(meta, got, ' ' + sha(bytes).toUpperCase() + ' '), null);
  assert.deepEqual(Q.check(meta, got, 'f'.repeat(64)), { code: 'checksum' }, 'a header that disagrees refuses');
  assert.deepEqual(Q.check({ bytes: 3, sha256: '' }, got, sha(bytes)), { code: 'no-checksum' }, 'the header alone is not enough');
  assert.deepEqual(Q.check({ bytes: -1, sha256: 'not-a-hash' }, { length: 1, sha256: 'not-a-hash' }), { code: 'no-checksum' }, 'only a real SHA-256 is a checksum');
  assert.deepEqual(Q.check({ bytes: bytes.length + 1, sha256: sha(bytes) }, got), { code: 'size', expected: bytes.length + 1, got: bytes.length });
  assert.equal(Q.check({ bytes: -1, sha256: sha(bytes) }, got), null, 'size not said: the hash decides');
  assert.deepEqual(Q.check({ bytes: -1, sha256: sha(Buffer.from('other')) }, got), { code: 'checksum' });
});

test('gone early is a cloud fault, not an expiry', () => {
  const now = Date.parse('2026-12-01T10:00:00Z');
  assert.equal(Q.goneEarly({ expiresAt: '2026-12-10T00:00:00Z' }, now), true);
  assert.equal(Q.goneEarly({ expiresAt: '2026-12-01T10:30:00Z' }, now), false, 'within the hour: an expiry');
  assert.equal(Q.goneEarly({ expiresAt: '2026-11-30T00:00:00Z' }, now), false);
  assert.equal(Q.goneEarly({ expiresAt: '' }, now), false);
  assert.equal(Q.goneEarly({ expiresAt: 'soon' }, now), false);
  assert.equal(Q.goneEarly(null, now), false);
});

test('recorded: by intakeId, and by filing time when both have one', () => {
  const item = { id: 'r1', createdAt: '2026-12-01T09:00:00.000Z' };
  assert.equal(Q.recorded([], item), null);
  assert.equal(Q.recorded([{ id: 'j', intakeId: 'r2' }], item), null);
  const old = { id: 'j1', intakeId: 'r1' };
  assert.equal(Q.recorded([old], item), old, 'an older quote with no filing time still counts');
  const same = { id: 'j2', intakeId: 'r1', intakeAt: '2026-12-01T09:00:00Z' };
  assert.equal(Q.recorded([same], item), same, 'the same instant written differently');
  assert.equal(Q.recorded([{ id: 'j3', intakeId: 'r1', intakeAt: '2026-11-01T09:00:00Z' }], item), null, 'a reused id is a new request');
  assert.equal(Q.recorded([old], { id: 'r1' }), old);
  assert.equal(Q.recorded(null, item), null);
  assert.equal(Q.filedAt({ createdAt: 'nope' }), '');
});

test('candidates: quote-form requests only, not given up, not in flight', () => {
  const items = [
    { id: 'a', payload: { source: 'quote-form' } },
    { id: 'b', payload: { source: 'salla', ref: 'S-1' } },
    { id: 'c', payload: { source: 'quote-form' } },
    { id: 'd', payload: { source: 'quote-form' } },
    { payload: { source: 'quote-form' } },
    null,
  ];
  assert.deepEqual(Q.candidates(items, new Set(['c']), new Set(['d'])).map((i) => i.id), ['a']);
  assert.deepEqual(Q.candidates(items).map((i) => i.id), ['a', 'c', 'd']);
  assert.deepEqual(Q.candidates(null), []);
});

test('the pass runs on the Mac’s timing', () => {
  assert.equal(Q.PASS_FIRST_MS, 20000);
  assert.equal(Q.PASS_EVERY_MS, 120000);
});

test('the module loads in a window as KhaytQuoteFormIntake (no require)', () => {
  const vm = require('vm');
  const fs = require('fs');
  const ctx = vm.createContext({ TextEncoder });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib/quote-form-intake.js'), 'utf8'), ctx);
  assert.equal(typeof ctx.KhaytQuoteFormIntake.check, 'function');
});
