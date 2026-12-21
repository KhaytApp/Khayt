'use strict';
// The recovery key vectors (test/fixtures/sync-recovery-vectors.json) still say what lib/ says.
// Written by scripts/gen-sync-recovery-vectors.js; the Mac's Swift port is held to the same file
// (mac/KhaytCore Tests SyncRecoveryVectorTests).
const test = require('node:test');
const assert = require('node:assert');
const sc = require('../lib/sync-crypto');
const { keysetVersionOf } = require('../lib/cloud-client');
const v = require('./fixtures/sync-recovery-vectors.json');

function code(e) {
  if (e && e.code === 'no_recovery') return 'no_recovery';
  return /too short/.test(String(e && e.message)) ? 'too_short' : 'wrong_key';
}

test('encode: 32 bytes to the key a shop is shown', () => {
  assert.ok(v.encode.length >= 4);
  for (const c of v.encode) {
    assert.strictEqual(sc.encodeRecovery(Buffer.from(c.hex, 'hex')), c.key, c.name);
    assert.match(c.key, /^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/, c.name + ': 13 groups of 4, 52 characters');
  }
});

test('decode: case, dashes and spaces do not matter; other characters are dropped', () => {
  for (const c of v.decode) assert.strictEqual(sc.decodeRecovery(c.key).toString('hex'), c.hex, c.name);
});

test('recover: the data key, or the refusal the desktop says', () => {
  const seen = new Set();
  for (const c of v.recover) {
    let got;
    try {
      const out = sc.recoverWithKey(c.keyset, c.recoveryKey, c.newPassphrase);
      assert.ok(sc.unlockWithPassphrase(c.newPassphrase, out.keyset).equals(out.dek), c.name);
      assert.deepStrictEqual(out.keyset.wrappedByRecovery, c.keyset.wrappedByRecovery, c.name + ': recovery slot kept');
      for (const k of Object.keys(c.keyset)) {
        if (k !== 'wrappedByPassphrase') assert.deepStrictEqual(out.keyset[k], c.keyset[k], `${c.name}: ${k} kept`);
      }
      got = { dek: out.dek.toString('hex') };
    } catch (e) {
      if (e instanceof assert.AssertionError) throw e;
      got = { error: code(e) };
    }
    assert.deepStrictEqual(got, c.expect, c.name);
    seen.add(got.error || 'ok');
  }
  for (const k of ['ok', 'wrong_key', 'too_short', 'no_recovery']) assert.ok(seen.has(k), 'covers ' + k);
});

test('version: what an If-Match carries', () => {
  for (const c of v.version) {
    assert.strictEqual(keysetVersionOf({ etag: c.etag === null ? undefined : c.etag, body: c.body }), c.expect, c.name);
  }
});
