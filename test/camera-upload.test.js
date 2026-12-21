/**
 * lib/camera-upload.js against test/fixtures/camera-upload-vectors.json, the file the
 * Mac's KhaytCore CameraUpload (CameraUploadVectorTests) and the iPhone's reader hold
 * themselves to. Every section, every case.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../lib/camera-upload.js');
const V = require('./fixtures/camera-upload-vectors.json');

const ms = (s) => (s == null ? null : Date.parse(s));
const holderOf = (name) => ({ this: { kind: 'this', since: null }, nobody: { kind: 'nobody' }, another: { kind: 'another', device: 'x', since: null }, unknown: null })[name];

test('machineId: the URL\'s set, 1–80 characters', () => {
  for (const c of V.machineId) assert.equal(C.machineIdOK(c.id), c.ok, JSON.stringify(c.id));
});

test('plaintext: exactly the sealed keys, kind "cam"', () => {
  for (const c of V.plaintext) {
    assert.deepEqual(C.plaintext({ machine: c.machine, at: c.at, w: c.w, h: c.h, jpegBase64: c.jpegBase64 }), c.expected, c.name);
  }
});

test('answer: what an upload\'s reply means', () => {
  for (const c of V.answer) {
    const got = C.answer(c.status, c.body);
    const want = Object.assign({}, c.expected);
    if (want.kind === 'slowDown') { want.ms = want.seconds * 1000; delete want.seconds; }
    assert.deepEqual(got, want, c.name);
  }
});

test('holder: GET …/camera-uploader', () => {
  for (const c of V.holder) {
    const got = C.holder(c.body);
    if (c.expected === null) { assert.equal(got, null, c.name); continue; }
    const want = Object.assign({}, c.expected);
    if (want.kind !== 'nobody' && !('since' in want)) want.since = null;
    assert.deepEqual(got, want, c.name);
  }
});

test('maySend, switchOn and giveUp: the rule for every holder, role and "declined here"', () => {
  for (const c of V.maySend) {
    const h = holderOf(c.holder);
    const name = JSON.stringify(c);
    assert.equal(C.maySend(h, c.role, c.declined), c.send, 'send ' + name);
    assert.equal(C.switchOn(h, c.role, c.declined), c.on, 'on ' + name);
    assert.equal(C.mustGiveUp(h, c.role, c.declined), c.giveUp, 'giveUp ' + name);
  }
});

test('sse: the /live stream\'s lines, one event per blank line', () => {
  for (const c of V.sse) {
    const p = C.eventLines();
    const got = [];
    for (const line of c.lines) { const e = p.feed(line); if (e) got.push({ event: e.name, data: e.data }); }
    assert.deepEqual(got, c.events, c.name);
  }
});

test('watch: a camera event', () => {
  for (const c of V.watch) assert.deepEqual(C.watch({ name: c.event, data: c.data }), c.expected, c.name);
});

test('watched: GET …/camera', () => {
  for (const c of V.watched) assert.deepEqual(C.watched(c.body), c.expected, c.name);
});

test('read: the phone\'s check of an opened frame, at its own clock', () => {
  for (const c of V.read) assert.equal(C.read(c.plain, c.urlMachine, c.bodyAt, ms(c.now)), c.expected, c.name);
});

test('leaseEnd: never past now + 2 minutes', () => {
  for (const c of V.leaseEnd) {
    const got = C.leaseEnd(c.until, ms(c.now));
    assert.equal(got == null ? null : new Date(got).toISOString(), c.expected, c.name);
  }
});

test('body: sealed under the server\'s 64 KiB line, or null', () => {
  const plain = C.plaintext({ machine: 'm1', at: '2026-12-20T10:00:00.000Z', w: 1, h: 1, jpegBase64: '/9j/' });
  const small = C.body(plain, plain.at, (p) => ({ sealed: JSON.stringify(p) }));
  assert.equal(small.at, plain.at);
  assert.ok(small.ciphertext.sealed.includes('"kind":"cam"'));
  assert.equal(C.body(plain, plain.at, () => ({ sealed: 'x'.repeat(C.MAX_CIPHERTEXT) })), null);
});
