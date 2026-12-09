'use strict';
/**
 * #3151: signed and sealed /api/store answers (lib/lan-store-seal.js, the reference the Mac and the
 * iPhone replay in CryptoKit), and the desktop's seen nonces surviving a restart (lib/lan-devices.js).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const S = require(path.join(ROOT, 'lib/lan-store-seal.js'));
const Devices = require(path.join(ROOT, 'lib/lan-devices.js'));
const SV = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/lan-store-seal-vectors.json'), 'utf8'));
const V = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/lan-device-keys.vectors.json'), 'utf8'));

test('seal vectors: the flag table, the signed target, and every phone verdict replay', () => {
  for (const f of SV.flag) assert.equal(S.sealFlag(f.target, f.signed), f.verdict, f.name);
  for (const r of SV.request) {
    const want = S.requestMac(Buffer.from(r.deviceKey, 'base64'), S.canonicalRequest(r.method, r.target, r.time, r.nonce, Buffer.alloc(0)));
    assert.equal(want === r.mac ? 'verified' : 'device-auth', r.verdict, r.name);
  }
  for (const p of SV.phone) {
    const got = S.phoneVerdict({ deviceKey: SV.deviceKey, method: p.method, target: p.target, nonce: p.nonce, status: p.status,
      replyMacHeader: p.replyMac, body: Buffer.from(p.body, 'utf8'), asked: p.asked });
    assert.deepEqual(got, p.verdict, p.name);
  }
  assert.equal(S.sealKey(SV.deviceKey).toString('base64'), SV.sealKey);
  assert.doesNotThrow(() => execFileSync(process.execPath, [path.join(ROOT, 'scripts/write-lan-store-seal-vectors.js'), '--check']));
});

test('an independent opener (WebCrypto HKDF + AES-GCM, as CryptoKit does it) opens the vector envelope', async () => {
  const subtle = crypto.webcrypto.subtle;
  const accept = SV.phone.find((p) => p.verdict.verdict === 'accept' && p.verdict.sealed && p.target === '/api/store?seal=1');
  const ikm = await subtle.importKey('raw', Buffer.from(SV.deviceKey, 'base64'), 'HKDF', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: Buffer.from('khayt-seal-v1') },
    ikm, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const env = JSON.parse(accept.body);
  assert.deepEqual(Object.keys(env), ['v', 'alg', 'nonce', 'ct'], 'the connector envelope, key order fixed');
  const aad = Buffer.from(`khayt-seal-v1\nGET\n${accept.target}\n${accept.nonce}\n200`, 'utf8');
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(env.nonce, 'base64'), additionalData: aad, tagLength: 128 },
    key, Buffer.from(env.ct, 'base64'));
  assert.equal(Buffer.from(plain).toString('utf8'), accept.verdict.book);
});

// ── Nonces survive a restart ──────────────────────────────────────────────────────────────────────
const b = (s) => Buffer.from(s, 'base64');
const x25519Private = (raw) => crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), raw]), format: 'der', type: 'pkcs8' });
const fixedPair = () => { const privateKey = x25519Private(b(V.macPrivate)); return { privateKey, publicKey: crypto.createPublicKey(privateKey) }; };
const PIN = '43218765';
const T0 = 1792396800;
let tmp;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-nonce-')); });
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function server(keyPath, ms) {
  let t = ms;
  const devs = Devices.createLanDevices({ fs, keyPath, now: () => t, newKeyPair: fixedPair, newDeviceId: () => V.deviceId, nonceFlushMs: 5 });
  return { devs, at: (x) => { t = x; } };
}
function req(time, nonce) {
  const target = '/api/store?seal=1';
  const canonical = Devices.canonicalRequest('GET', target, String(time), nonce, Buffer.alloc(0));
  return { method: 'GET', target, body: Buffer.alloc(0), pin: PIN, headers: {
    'x-khayt-device': V.deviceId, 'x-khayt-time': String(time), 'x-khayt-nonce': nonce,
    'x-khayt-mac': Devices.requestMac(b(V.key), canonical) } };
}

test('a request answered before a restart is refused after it (its nonce was written beside the keys)', async () => {
  const keyPath = path.join(tmp, 'a.key');
  const one = server(keyPath, T0 * 1000);
  one.devs.enrol({ publicKey: V.phonePublic, name: 'Phone', pin: PIN, sign: () => 'sig' });
  const r = req(T0 + 10, '00112233445566778899aabbccddeeff');
  one.at((T0 + 10) * 1000);
  assert.deepEqual(one.devs.verify(r), { ok: true, deviceId: V.deviceId });
  await sleep(30);   // the flush
  const file = JSON.parse(fs.readFileSync(`${keyPath}.nonces`, 'utf8'));
  assert.ok(file.nonces[V.deviceId]['00112233445566778899aabbccddeeff'], 'written beside the keys');
  assert.equal(fs.statSync(`${keyPath}.nonces`).mode & 0o777, 0o600, 'owner-only');
  // The app restarts (a new instance on the same files), started BEFORE the request's time so only
  // the persisted nonce can catch the replay.
  const two = server(keyPath, (T0 + 5) * 1000);
  two.at((T0 + 20) * 1000);
  assert.deepEqual(two.devs.verify(r), { ok: false, reason: 'device-replay' }, 'replayed after the restart: refused');
  // A fresh nonce from the live phone still passes.
  assert.deepEqual(two.devs.verify(req(T0 + 20, 'ffeeddccbbaa99887766554433221100')), { ok: true, deviceId: V.deviceId });
});

test('a request signed before this server started is answered device-clock (the never-flushed nonce)', () => {
  const keyPath = path.join(tmp, 'b.key');
  const one = server(keyPath, T0 * 1000);
  one.devs.enrol({ publicKey: V.phonePublic, name: 'Phone', pin: PIN, sign: () => 'sig' });
  // Restarted at T0+60: a request stamped T0+30 (inside the 120 s skew) was signed before it.
  const two = server(keyPath, (T0 + 60) * 1000);
  const got = two.devs.verify(req(T0 + 30, 'aabbccddeeff00112233445566778899'));
  assert.equal(got.reason, 'device-clock');
  assert.equal(got.now, T0 + 60, 'with the server time, so the phone re-syncs');
  assert.equal(two.devs.verify(req(T0 + 60, 'aabbccddeeff00112233445566778899')).ok, true, 're-signed with the time now: in');
});

test('expired nonces are dropped when read back, and a garbled file is ignored', async () => {
  const keyPath = path.join(tmp, 'c.key');
  const one = server(keyPath, T0 * 1000);
  one.devs.enrol({ publicKey: V.phonePublic, name: 'Phone', pin: PIN, sign: () => 'sig' });
  fs.writeFileSync(`${keyPath}.nonces`, JSON.stringify({ v: 1, nonces: { [V.deviceId]: {
    '0000000000000000000000000000000a': (T0 - 1) * 1000, '0000000000000000000000000000000b': (T0 + 999) * 1000 } } }));
  const two = server(keyPath, T0 * 1000);
  assert.equal(two.devs.verify(req(T0, '0000000000000000000000000000000a')).ok, true, 'expired: forgotten');
  assert.equal(two.devs.verify(req(T0, '0000000000000000000000000000000b')).reason, 'device-replay', 'live: kept');
  fs.writeFileSync(`${keyPath}.nonces`, 'not json');
  const three = server(keyPath, T0 * 1000);
  assert.equal(three.devs.verify(req(T0, '0000000000000000000000000000000c')).ok, true, 'a garbled file stops nothing');
});
