#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/sync-recovery-vectors.json: the desktop's recovery key rules, as the
 * desktop itself answers them (lib/sync-crypto.js encodeRecovery / decodeRecovery /
 * recoverWithKey; lib/cloud-client.js keysetVersionOf), for the Mac's Swift port to be held to
 * (mac/KhaytCore SyncRecovery, PhonePrinterSend-style vector tests). The Swift side only READS
 * this file; no JavaScript ships in the Mac app for it.
 *
 * Keysets are made here with fresh random salts and recovery keys, so every run writes different
 * bytes; the file is generated once and committed. test/sync-recovery-vectors.test.js re-checks
 * every expectation against lib/ on each `npm test`, so a drift in lib/ fails there.
 *
 * Run: node scripts/gen-sync-recovery-vectors.js
 */
const fs = require('fs');
const path = require('path');
const sc = require('../lib/sync-crypto');
const { keysetVersionOf } = require('../lib/cloud-client');

/** The desktop's own reading of a failure (main.js hub:cloud-recover). */
function failureCode(e) {
  if (e && e.code === 'no_recovery') return 'no_recovery';
  return /too short/.test(String(e && e.message)) ? 'too_short' : 'wrong_key';
}

function recover(keyset, recoveryKey, newPassphrase) {
  try {
    const out = sc.recoverWithKey(keyset, recoveryKey, newPassphrase);
    // The new keyset opens with the new passphrase, to the same data key.
    const again = sc.unlockWithPassphrase(newPassphrase, out.keyset);
    if (!again.equals(out.dek)) throw new Error('re-wrapped key does not open');
    return { dek: out.dek.toString('hex') };
  } catch (e) {
    return { error: failureCode(e) };
  }
}

const FAST = { N: 1024 };   // vectors only: the shape is the same, the stretch cheap
const bytes = (f) => Buffer.from(Array.from({ length: 32 }, (_, i) => f(i) & 0xff));

const decode = [];
const encode = [];
for (const [name, buf] of [
  ['zeros', Buffer.alloc(32)],
  ['counting', bytes((i) => i)],
  ['all ff', Buffer.alloc(32, 0xff)],
  ['mixed', bytes((i) => (i * 37 + 11))],
]) {
  const key = sc.encodeRecovery(buf);
  encode.push({ name, hex: buf.toString('hex'), key });
  decode.push({ name: name + ', as shown', key, hex: sc.decodeRecovery(key).toString('hex') });
  const typed = key.toLowerCase().replace(/-/g, ' ');
  decode.push({ name: name + ', lower case with spaces', key: typed, hex: sc.decodeRecovery(typed).toString('hex') });
  const bare = key.replace(/-/g, '');
  decode.push({ name: name + ', no dashes', key: bare, hex: sc.decodeRecovery(bare).toString('hex') });
}
// Characters outside the alphabet (0 1 8 9, punctuation) are dropped, not read as letters.
// 'ſıßﬁ' upper-cases (Unicode, as toUpperCase does) to S I SS FI, all in the alphabet: an
// ASCII-only upper-casing reads it differently.
for (const key of ['ab0c-1d8e-9f', 'MZXW 6YTB . OI==', '', 'ſıßﬁ-abcd']) {
  decode.push({ name: 'outside the alphabet: ' + JSON.stringify(key), key, hex: sc.decodeRecovery(key).toString('hex') });
}

const recoverCases = [];
{
  const made = sc.createKeyset('old-passphrase-1', { kdf: FAST });
  const other = sc.createKeyset('another-shop-pass', { kdf: FAST });
  // A slot this flow must keep untouched (an organisation's, as joinOrg writes).
  const withOrg = { ...made.keyset, wrappedByOrg: { kek: 'direct', iv: 'AAAAAAAAAAAAAAAA', ct: 'AAAA', tag: 'AAAAAAAAAAAAAAAAAAAAAA==' } };
  const add = (name, keyset, recoveryKey, newPassphrase) =>
    recoverCases.push({ name, keyset, recoveryKey, newPassphrase, expect: recover(keyset, recoveryKey, newPassphrase) });
  add('the right key opens it; a new passphrase wraps it', made.keyset, made.recoveryKey, 'new-passphrase-1');
  add('typed in lower case with spaces', made.keyset, made.recoveryKey.toLowerCase().replace(/-/g, ' '), 'new-passphrase-2');
  add('exactly six characters', made.keyset, made.recoveryKey, 'six6ch');
  add('six characters of Arabic (UTF-16 length, as JS counts)', made.keyset, made.recoveryKey, 'عبارةس');
  add('the other slots are kept', withOrg, made.recoveryKey, 'new-passphrase-3');
  add('another shop\'s recovery key', made.keyset, other.recoveryKey, 'new-passphrase-4');
  add('a key with a letter changed', made.keyset, (made.recoveryKey[0] === 'A' ? 'B' : 'A') + made.recoveryKey.slice(1), 'new-passphrase-5');
  add('a short key', made.keyset, made.recoveryKey.slice(0, 20), 'new-passphrase-6');
  add('five characters is too short, even with the right key', made.keyset, made.recoveryKey, '12345');
  // The length is UTF-16 units, as JS counts: neither characters nor UTF-8 bytes.
  add('three emoji are six units: long enough', made.keyset, made.recoveryKey, '\u{1F600}\u{1F600}\u{1F600}');
  add('five letters and a combining accent are six units: long enough', made.keyset, made.recoveryKey, 'abcde\u0301');
  add('three Arabic letters are three units (six UTF-8 bytes): too short', made.keyset, made.recoveryKey, 'عبا');
  // Base64 as Node reads it: missing padding and the URL-safe alphabet still open.
  const loose = (v) => v.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  add('a recovery slot with no base64 padding, URL-safe', { ...made.keyset, wrappedByRecovery: Object.fromEntries(
    Object.entries(made.keyset.wrappedByRecovery).map(([k, v]) => [k, typeof v === 'string' ? loose(v) : v])) },
  made.recoveryKey, 'new-passphrase-10');
  add('a recovery slot marked kek: direct is refused', { ...made.keyset, wrappedByRecovery: { ...made.keyset.wrappedByRecovery, kek: 'direct' } },
    made.recoveryKey, 'new-passphrase-11');
  add('too short is said before a wrong key', made.keyset, other.recoveryKey, 'abc');
  const { wrappedByRecovery, ...noSlot } = made.keyset;
  add('no recovery slot', noSlot, made.recoveryKey, 'new-passphrase-7');
  add('a broken recovery slot (no tag)', { ...made.keyset, wrappedByRecovery: { ...wrappedByRecovery, tag: '' } }, made.recoveryKey, 'new-passphrase-8');
  add('too short is said before a missing recovery slot', noSlot, made.recoveryKey, '123');
  const slow = sc.createKeyset('default-cost-pass');
  add('the default scrypt cost (every real keyset)', slow.keyset, slow.recoveryKey, 'new-passphrase-9');
}

const version = [
  { name: 'a strong ETag', etag: '"v12"', body: {}, expect: 'v12' },
  { name: 'a weak ETag', etag: 'W/"abc"', body: { version: 'ignored' }, expect: 'abc' },
  { name: 'no ETag: the body\'s version (a number)', etag: null, body: { version: 7 }, expect: '7' },
  { name: 'no ETag: the body\'s version (a string)', etag: '', body: { version: 'k9' }, expect: 'k9' },
  { name: 'then updatedAt', etag: null, body: { updatedAt: '2026-12-21T09:00:00Z' }, expect: '2026-12-21T09:00:00Z' },
  { name: 'then updated_at', etag: null, body: { updated_at: '2026-12-20T09:00:00Z' }, expect: '2026-12-20T09:00:00Z' },
  { name: 'version before updatedAt', etag: null, body: { version: 'a', updatedAt: 'b' }, expect: 'a' },
  { name: 'an empty version is skipped', etag: null, body: { version: '', updatedAt: 'b' }, expect: 'b' },
  { name: 'a microsecond stamp is written in full, not 1.7e+15', etag: null, body: { updatedAt: 1766307600000000 }, expect: '1766307600000000' },
  { name: 'none: an unconditional write', etag: null, body: { keyset: {} }, expect: null },
].map((c) => {
  const got = keysetVersionOf({ etag: c.etag === null ? undefined : c.etag, body: c.body });
  if (got !== c.expect) throw new Error(`keysetVersionOf drifted on "${c.name}": ${got}`);
  return c;
});

const out = {
  about: 'The desktop\'s recovery key rules (lib/sync-crypto.js, lib/cloud-client.js keysetVersionOf), '
    + 'written by scripts/gen-sync-recovery-vectors.js and re-checked by test/sync-recovery-vectors.test.js. '
    + 'The Mac (mac/KhaytCore SyncRecovery) is held to them.',
  passphraseMin: 6,
  encode,
  decode,
  recover: recoverCases,
  version,
};
// Not one test value is a real shop's: every keyset above was made here, now.
const file = path.join(__dirname, '..', 'test', 'fixtures', 'sync-recovery-vectors.json');
fs.writeFileSync(file, JSON.stringify(out, null, 1) + '\n');
console.log(`wrote ${path.relative(process.cwd(), file)}: ${encode.length} encode, ${decode.length} decode, ${recoverCases.length} recover, ${version.length} version`);
