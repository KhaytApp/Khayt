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
      replyMacHeader: p.replyMac, body: Buffer.from(p.body, 'utf8') });
    assert.deepEqual(got, p.verdict, p.name);
    // Each part spelled out matches the body (the Mac compares bytes, not JSON text).
    assert.equal(p.aad, S.aad({ method: p.method, target: p.target, nonce: p.nonce, status: p.status }), p.name);
    if (p.envelope) {
      const e = JSON.parse(p.body);
      assert.equal(Buffer.concat([Buffer.from(p.envelope.ciphertext, 'base64'), Buffer.from(p.envelope.tag, 'base64')]).toString('base64'),
        Buffer.from(e.ct, 'base64').toString('base64'), p.name);
    }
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

function server(keyPath, ms, opts = {}) {
  let t = ms;
  const devs = Devices.createLanDevices({ fs, keyPath, now: () => t, newKeyPair: fixedPair, newDeviceId: () => V.deviceId, nonceFlushMs: 5, ...opts });
  return { devs, at: (x) => { t = x; } };
}
function req(time, nonce) {
  const target = '/api/store?seal=1';
  const canonical = Devices.canonicalRequest('GET', target, String(time), nonce, Buffer.alloc(0));
  return { method: 'GET', target, body: Buffer.alloc(0), pin: PIN, headers: {
    'x-khayt-device': V.deviceId, 'x-khayt-time': String(time), 'x-khayt-nonce': nonce,
    'x-khayt-mac': Devices.requestMac(b(V.key), canonical) } };
}

test('a request answered before a restart is refused after it: its nonce is on disk BEFORE the ok', () => {
  const keyPath = path.join(tmp, 'a.key');
  // No timer flush at all (Dev Hub's probe): only the fsync'd log can remember it.
  const one = server(keyPath, T0 * 1000, { nonceFlushMs: 1e9 });
  one.devs.enrol({ publicKey: V.phonePublic, name: 'Phone', pin: PIN, sign: () => 'sig' });
  // A phone whose clock runs 40 s ahead: stamped T0+40, answered at T0.
  const r = req(T0 + 40, '00112233445566778899aabbccddeeff');
  assert.deepEqual(one.devs.verify(r), { ok: true, deviceId: V.deviceId });
  assert.match(fs.readFileSync(`${keyPath}.nonces.log`, 'utf8'), /00112233445566778899aabbccddeeff/, 'in the log before the answer');
  assert.equal(fs.statSync(`${keyPath}.nonces.log`).mode & 0o777, 0o600, 'owner-only');
  // The app restarts at T0+5 with nothing flushed.
  const two = server(keyPath, (T0 + 5) * 1000);
  assert.deepEqual(two.devs.verify(r), { ok: false, reason: 'device-replay' }, 'replayed after the restart: refused');
  assert.deepEqual(two.devs.verify(req(T0 + 5, 'ffeeddccbbaa99887766554433221100')), { ok: true, deviceId: V.deviceId }, 'a fresh nonce passes');
});

test('flushNonces (the timer and quit) compacts the log into the snapshot; both are read back', () => {
  const keyPath = path.join(tmp, 'b.key');
  const one = server(keyPath, T0 * 1000, { nonceFlushMs: 1e9 });
  one.devs.enrol({ publicKey: V.phonePublic, name: 'Phone', pin: PIN, sign: () => 'sig' });
  assert.equal(one.devs.verify(req(T0, 'aabbccddeeff00112233445566778899')).ok, true);
  one.devs.flushNonces();
  assert.equal(fs.readFileSync(`${keyPath}.nonces.log`, 'utf8'), '', 'the log is emptied into the snapshot');
  const snap = JSON.parse(fs.readFileSync(`${keyPath}.nonces`, 'utf8'));
  assert.ok(snap.nonces[V.deviceId].aabbccddeeff00112233445566778899);
  assert.equal(one.devs.verify(req(T0 + 1, '11111111111111111111111111111111')).ok, true, 'and the next one goes to the log');
  const two = server(keyPath, (T0 + 2) * 1000);
  assert.equal(two.devs.verify(req(T0, 'aabbccddeeff00112233445566778899')).reason, 'device-replay', 'from the snapshot');
  assert.equal(two.devs.verify(req(T0 + 1, '11111111111111111111111111111111')).reason, 'device-replay', 'from the log');
});

test('a nonce that cannot be written is refused, never answered unrecorded', () => {
  const keyPath = path.join(tmp, 'c.key');
  const broken = Object.assign({}, fs, { fsyncSync: () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); } });
  let t = T0 * 1000;
  const devs = Devices.createLanDevices({ fs: broken, keyPath, now: () => t, newKeyPair: fixedPair, newDeviceId: () => V.deviceId, nonceFlushMs: 1e9 });
  devs.enrol({ publicKey: V.phonePublic, name: 'Phone', pin: PIN, sign: () => 'sig' });
  assert.equal(devs.verify(req(T0, '22222222222222222222222222222222')).ok, false);
});

test('expired nonces are dropped when read back, and a garbled snapshot or log line is ignored', () => {
  const keyPath = path.join(tmp, 'd.key');
  const one = server(keyPath, T0 * 1000);
  one.devs.enrol({ publicKey: V.phonePublic, name: 'Phone', pin: PIN, sign: () => 'sig' });
  fs.writeFileSync(`${keyPath}.nonces`, JSON.stringify({ v: 1, nonces: { [V.deviceId]: {
    '0000000000000000000000000000000a': (T0 - 1) * 1000, '0000000000000000000000000000000b': (T0 + 999) * 1000 } } }));
  fs.writeFileSync(`${keyPath}.nonces.log`, `garbage line\n${V.deviceId} 0000000000000000000000000000000d ${(T0 + 999) * 1000}\n`);
  const two = server(keyPath, T0 * 1000);
  assert.equal(two.devs.verify(req(T0, '0000000000000000000000000000000a')).ok, true, 'expired: forgotten');
  assert.equal(two.devs.verify(req(T0, '0000000000000000000000000000000b')).reason, 'device-replay', 'live in the snapshot: kept');
  assert.equal(two.devs.verify(req(T0, '0000000000000000000000000000000d')).reason, 'device-replay', 'live in the log: kept');
  fs.writeFileSync(`${keyPath}.nonces`, 'not json');
  fs.writeFileSync(`${keyPath}.nonces.log`, '');
  const three = server(keyPath, T0 * 1000);
  assert.equal(three.devs.verify(req(T0, '0000000000000000000000000000000c')).ok, true, 'a garbled snapshot stops nothing');
});

test('main.js compacts the nonce log when the app quits', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /app\.on\('will-quit', \(\) => \{ try \{ if \(_lanDevicesStore\) _lanDevicesStore\.flushNonces\(\); \}/);
  assert.match(main, /lanDevices: lanDevicesStore\(\),/);
});
