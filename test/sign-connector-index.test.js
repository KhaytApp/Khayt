'use strict';
/**
 * scripts/sign-connector.js publish / refresh-index / revoke / verify-index,
 * against a throwaway key — the Keychain key is never touched by a test.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const S = require('../scripts/sign-connector.js');
const U = require('../lib/plugin-update.js');

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-11-12T09:00:00.000Z');
const LAMHA = require('../plugins/samples/lamha-shipping.json');

/** A fresh ed25519 key in the shape lib SIGNING_KEYS uses, and a signer over it. */
function throwaway(id = 'test-key') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
  return { keys: [{ id, key: raw }], sign: (msg) => crypto.sign(null, Buffer.from(msg, 'utf8'), privateKey).toString('base64') };
}
const site = () => fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-site-'));
// A review from v1.1 on needs the maker's own privacy policy and terms; the
// test manifests carry placeholder ones (example.com, never a real maker's).
const at = (v) => Object.assign(JSON.parse(JSON.stringify(LAMHA)), {
  version: v, privacy: 'https://example.com/privacy', terms: 'https://example.com/terms',
});

test('Khayt signs no new review without the maker\'s privacy policy and terms (v1.1)', () => {
  const k = throwaway(); const dir = site();
  for (const drop of ['privacy', 'terms']) {
    const m = at('1.2.0'); delete m[drop];
    assert.throws(() => S.publish(dir, m, Object.assign({ nowMs: NOW }, k)), new RegExp(`${drop}: required for review`));
    assert.throws(() => S.signManifest(m, k.sign, k.keys), /not signed/);
  }
  // Nothing was written by the refusals.
  assert.equal(fs.existsSync(path.join(dir, 'connectors', 'index.json')), false);
  // Not https: refused by the validator before review is even asked.
  const plain = Object.assign(at('1.2.0'), { privacy: 'http://example.com/privacy' });
  assert.throws(() => S.publish(dir, plain, Object.assign({ nowMs: NOW }, k)), /privacy: an https URL/);
});

test('publish writes the signed manifest and a signed index a device accepts', () => {
  const k = throwaway(); const dir = site();
  const ix = S.publish(dir, at('1.1.1'), Object.assign({ nowMs: NOW, requires: { mac: '4.0.0-beta.33' } }, k));
  assert.equal(ix.serial, 1);
  assert.equal(ix.expires, new Date(NOW + U.EXPIRY_DAYS * DAY).toISOString());
  const r = ix.entries[0];
  assert.equal(r.url, `https://khaytapp.com/connectors/${LAMHA.id}/1.1.1.json`);
  assert.deepEqual(r.requires, { schema: 1, mac: '4.0.0-beta.33' });
  const bytes = fs.readFileSync(path.join(dir, 'connectors', LAMHA.id, '1.1.1.json'));
  assert.equal(r.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
  assert.equal(S.verify(JSON.parse(bytes), k.keys), 'test-key');
  assert.equal(S.verifyIndex(ix, k.keys), 'test-key');
  assert.equal(U.checkIndex(ix, { signedBy: S.verifyIndex(ix, k.keys), nowMs: NOW }).ok, true);
  assert.deepEqual(S.verifySite(dir, { nowMs: NOW, keys: k.keys }), { ok: true, problems: [], warnings: [] });
});

test('publishing an older or equal version is refused; a newer one replaces the row', () => {
  const k = throwaway(); const dir = site();
  S.publish(dir, at('1.1.1'), Object.assign({ nowMs: NOW }, k));
  assert.throws(() => S.publish(dir, at('1.1.1'), Object.assign({ nowMs: NOW }, k)), /not newer/);
  assert.throws(() => S.publish(dir, at('1.0.0'), Object.assign({ nowMs: NOW }, k)), /not newer/);
  const ix = S.publish(dir, at('1.2.0'), Object.assign({ nowMs: NOW + DAY }, k));
  assert.deepEqual([ix.serial, ix.entries.length, ix.entries[0].version], [2, 1, '1.2.0']);
});

test('a key that is not a published one signs nothing and writes nothing', () => {
  const k = throwaway(); const other = throwaway(); const dir = site();
  assert.throws(() => S.publish(dir, at('1.1.1'), { nowMs: NOW, sign: other.sign, keys: k.keys }), /not one of lib SIGNING_KEYS/);
  assert.equal(fs.existsSync(path.join(dir, 'connectors', 'index.json')), false);
});

test('a manifest signature cannot pass as the index signature', () => {
  const k = throwaway(); const dir = site();
  const ix = S.publish(dir, at('1.1.1'), Object.assign({ nowMs: NOW }, k));
  const bare = Object.assign({}, ix); delete bare.signature;
  const forged = Object.assign({}, ix, { signature: { keyId: 'test-key', sig: k.sign(require('../lib/plugin-manifest').canonicalJSON(bare)) } });
  assert.equal(S.verifyIndex(forged, k.keys), null);
});

test('revoke lists the version with its reason, bumps the serial, and survives the next publish', () => {
  const k = throwaway(); const dir = site();
  S.publish(dir, at('1.0.0'), Object.assign({ nowMs: NOW }, k));
  assert.throws(() => S.revoke(dir, LAMHA.id, '1.0.0', ' ', Object.assign({ nowMs: NOW }, k)), /says why/);
  const r = S.revoke(dir, LAMHA.id, '1.0.0', 'Reports a refused order as sent.', Object.assign({ nowMs: NOW }, k));
  assert.equal(r.serial, 2);
  assert.deepEqual(r.entries[0].revoked, [{ version: '1.0.0', reason: 'Reports a refused order as sent.' }]);
  const p = S.publish(dir, at('1.1.1'), Object.assign({ nowMs: NOW }, k));
  assert.deepEqual(p.entries[0].revoked, [{ version: '1.0.0', reason: 'Reports a refused order as sent.' }]);
  assert.equal(S.verifySite(dir, { nowMs: NOW, keys: k.keys }).ok, true);
});

test('refresh-index re-signs with a new serial and expiry; verify warns inside the last 15 days', () => {
  const k = throwaway(); const dir = site();
  S.publish(dir, at('1.1.1'), Object.assign({ nowMs: NOW }, k));
  assert.deepEqual(S.verifySite(dir, { nowMs: NOW + 29 * DAY, keys: k.keys }).warnings, []);
  assert.match(S.verifySite(dir, { nowMs: NOW + 31 * DAY, keys: k.keys }).warnings[0], /refresh-index/);
  const late = S.verifySite(dir, { nowMs: NOW + 45 * DAY, keys: k.keys });
  assert.deepEqual([late.ok, late.problems], [false, ['index: expired']]);
  const ix = S.refreshIndex(dir, Object.assign({ nowMs: NOW + 30 * DAY }, k));
  assert.equal(ix.serial, 2);
  assert.deepEqual(S.verifySite(dir, { nowMs: NOW + 31 * DAY, keys: k.keys }), { ok: true, problems: [], warnings: [] });
});

test('verify-index catches a changed file, a wrong size, a moved url, an unsigned manifest and a tampered index', () => {
  const k = throwaway();
  const fresh = () => { const d = site(); S.publish(d, at('1.1.1'), Object.assign({ nowMs: NOW }, k)); return d; };
  const file = (d) => path.join(d, 'connectors', LAMHA.id, '1.1.1.json');
  const ixFile = (d) => path.join(d, 'connectors', 'index.json');
  const problems = (d) => S.verifySite(d, { nowMs: NOW, keys: k.keys }).problems.join(' | ');

  let d = fresh(); fs.appendFileSync(file(d), ' ');
  assert.match(problems(d), /sha256 does not match/);
  d = fresh(); const m = JSON.parse(fs.readFileSync(file(d))); m.description = { en: 'changed' };
  fs.writeFileSync(file(d), JSON.stringify(m)); assert.match(problems(d), /not signed by a published key/);
  d = fresh(); fs.rmSync(file(d)); assert.match(problems(d), /file missing/);
  d = fresh(); let ix = JSON.parse(fs.readFileSync(ixFile(d))); ix.entries[0].size += 1;
  fs.writeFileSync(ixFile(d), JSON.stringify(ix)); assert.match(problems(d), /index: unsigned/);
  d = fresh(); ix = JSON.parse(fs.readFileSync(ixFile(d))); ix.entries[0].url = 'https://evil.example/x.json';
  fs.writeFileSync(ixFile(d), JSON.stringify(S.signIndex(ix, k.sign, k.keys)));
  assert.match(problems(d), /url is not/);
  d = site(); assert.match(problems(d), /index\.json/);
});

test('verify-index runs with no key at all: the CLI exits 0 on a good site and 1 on a bad one', () => {
  const k = throwaway(); const d = site();
  S.publish(d, at('1.1.1'), Object.assign({ nowMs: NOW }, k));
  // The CLI checks against lib SIGNING_KEYS, which this throwaway key is not in: NOT OK, exit 1.
  const { spawnSync } = require('child_process');
  const out = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'sign-connector.js'), 'verify-index', '--site', d], { encoding: 'utf8' });
  assert.equal(out.status, 1);
  assert.match(out.stdout, /NOT OK/);
  assert.match(out.stderr, /index: unsigned/);
});

test("a website placeholder index is replaced outright: its extra keys are never signed", () => {
  const k = throwaway(); const d = site();
  fs.mkdirSync(path.join(d, 'connectors'), { recursive: true });
  fs.writeFileSync(path.join(d, 'connectors', 'index.json'), JSON.stringify({ _placeholder: true, khaytIndex: 1, serial: 0, entries: [] }));
  const ix = S.publish(d, at('1.1.1'), Object.assign({ nowMs: NOW }, k));
  assert.deepEqual(Object.keys(ix).sort(), ['entries', 'expires', 'issuedAt', 'khaytIndex', 'serial', 'signature']);
  assert.equal(ix.serial, 1);
  assert.equal(S.verifySite(d, { nowMs: NOW, keys: k.keys }).ok, true);
});

// ── publish-slicer: the OrcaSlicer plugin's wheel (kind "slicer", Nov 30) ──

const WHEEL = (v) => `khayt_orca-${v}-py3-none-any.whl`;
function wheelAt(v, bytes) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-wheel-'));
  const p = path.join(d, WHEEL(v));
  fs.writeFileSync(p, bytes || Buffer.from('PK\u0003\u0004 a wheel ' + v));
  return p;
}

test('publish-slicer: the wheel on the site and a signed "slicer" row in the Website\'s shape; verify-index passes', () => {
  const k = throwaway(); const dir = site();
  const w = wheelAt('0.1.0');
  const ix = S.publishSlicer(dir, w, Object.assign({ nowMs: NOW, requires: { mac: '4.1.0', desktop: '4.10.0' } }, k));
  const r = ix.entries.find((x) => x.kind === 'slicer');
  const bytes = fs.readFileSync(w);
  assert.deepEqual(r, {
    kind: 'slicer', id: 'com.khaytapp.orca', host: 'orca', hostVersion: '>=2.5.1', version: '0.1.0',
    file: WHEEL('0.1.0'), url: `https://khaytapp.com/connectors/com.khaytapp.orca/${WHEEL('0.1.0')}`,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'), size: bytes.length,
    requires: { mac: '4.1.0', desktop: '4.10.0' },
  });
  assert.deepEqual(fs.readFileSync(path.join(dir, 'connectors', 'com.khaytapp.orca', WHEEL('0.1.0'))), bytes, 'byte for byte');
  assert.equal(S.verifyIndex(ix, k.keys), 'test-key');
  // A shipped app reads the index and ignores a kind it does not know.
  assert.equal(U.checkIndex(ix, { signedBy: S.verifyIndex(ix, k.keys), nowMs: NOW }).ok, true);
  assert.deepEqual(S.verifySite(dir, { nowMs: NOW, keys: k.keys }), { ok: true, problems: [], warnings: [] });
});

test('publish-slicer: one row per id; a newer wheel replaces it and the old wheel is deleted; older or equal is refused', () => {
  const k = throwaway(); const dir = site();
  S.publishSlicer(dir, wheelAt('0.1.0'), Object.assign({ nowMs: NOW }, k));
  assert.throws(() => S.publishSlicer(dir, wheelAt('0.1.0'), Object.assign({ nowMs: NOW }, k)), /not newer/);
  const ix = S.publishSlicer(dir, wheelAt('0.2.0'), Object.assign({ nowMs: NOW + DAY }, k));
  assert.deepEqual(ix.entries.filter((r) => r.kind === 'slicer').map((r) => r.version), ['0.2.0']);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'connectors', 'com.khaytapp.orca')), [WHEEL('0.2.0')], 'the superseded wheel is gone');
  assert.equal(S.verifySite(dir, { nowMs: NOW + DAY, keys: k.keys }).ok, true);
});

test('publish-slicer: not a wheel\'s name, or a key that is not published, writes nothing', () => {
  const k = throwaway(); const other = throwaway(); const dir = site();
  const bad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-wheel-')), 'plugin.zip');
  fs.writeFileSync(bad, 'x');
  assert.throws(() => S.publishSlicer(dir, bad, Object.assign({ nowMs: NOW }, k)), /not a wheel/);
  assert.throws(() => S.publishSlicer(dir, wheelAt('0.1.0'), { nowMs: NOW, sign: other.sign, keys: k.keys }), /not one of lib SIGNING_KEYS/);
  assert.equal(fs.existsSync(path.join(dir, 'connectors')), false, 'nothing on the site');
});

test('verify-index checks a slicer row: a changed wheel, a wrong size, a missing file, a wheel no row names', () => {
  const k = throwaway(); const dir = site();
  S.publishSlicer(dir, wheelAt('0.1.0'), Object.assign({ nowMs: NOW }, k));
  const wp = path.join(dir, 'connectors', 'com.khaytapp.orca', WHEEL('0.1.0'));
  const good = fs.readFileSync(wp);
  fs.writeFileSync(wp, Buffer.concat([good, Buffer.from('!')]));
  const changed = S.verifySite(dir, { nowMs: NOW, keys: k.keys });
  assert.equal(changed.ok, false);
  assert.ok(changed.problems.some((p) => /sha256 does not match/.test(p)) && changed.problems.some((p) => /size does not match/.test(p)), changed.problems.join('; '));
  fs.writeFileSync(wp, good);
  fs.writeFileSync(path.join(dir, 'connectors', 'com.khaytapp.orca', WHEEL('0.0.9')), 'stray');
  assert.ok(S.verifySite(dir, { nowMs: NOW, keys: k.keys }).problems.some((p) => /a wheel no slicer row names/.test(p)));
  fs.rmSync(path.join(dir, 'connectors', 'com.khaytapp.orca', WHEEL('0.0.9')));
  fs.rmSync(wp);
  assert.ok(S.verifySite(dir, { nowMs: NOW, keys: k.keys }).problems.some((p) => /file missing/.test(p)));
});

test('wheelVersion: the version a wheel\'s own name carries', () => {
  assert.equal(S.wheelVersion('khayt_orca-0.1.0-py3-none-any.whl'), '0.1.0');
  assert.equal(S.wheelVersion('khayt_orca-1.2.3rc1-1-py3-none-any.whl'), '1.2.3rc1');
  for (const bad of ['khayt_orca.whl', 'khayt_orca-0.1.0.zip', '../x-0.1.0-py3-none-any.whl', '']) assert.equal(S.wheelVersion(bad), null, bad);
});

// ── the plugin as a zip with one fixed-name wheel in it (0.2.4, Dec 22) ──

const { writeZip } = require('../lib/zip-write');
const ZIP = (v) => `khayt-orca-${v}.zip`;
const INNER = (v) => `khayt-orca-${v}/khayt_orca.whl`;
const wheelBytes = (v, says = v) => writeZip([{ name: 'khayt_orca/__init__.py', data: 'x = 1\n' },
  { name: `khayt_orca-${v}.dist-info/METADATA`, data: `Metadata-Version: 2.1\nName: khayt-orca\nVersion: ${says}\n\nVersion: 9.9.9 in the text is not a header\n` }]);
const zipBytes = (v, members) => writeZip(members || [{ name: INNER(v), data: wheelBytes(v) }]);
function zipAt(v, bytes) {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-orca-')), ZIP(v));
  fs.writeFileSync(p, bytes || zipBytes(v));
  return p;
}

test('publish-slicer: the zip replaces the last versioned wheel, with its own sha256 and size', () => {
  const k = throwaway(); const dir = site();
  S.publishSlicer(dir, wheelAt('0.2.3'), Object.assign({ nowMs: NOW }, k));
  assert.equal(S.verifySite(dir, { nowMs: NOW, keys: k.keys }).ok, true, '0.2.3 stays valid');
  const z = zipAt('0.2.4');
  const r = S.publishSlicer(dir, z, Object.assign({ nowMs: NOW }, k)).entries.find((x) => x.kind === 'slicer');
  const bytes = fs.readFileSync(z);
  assert.deepEqual([r.version, r.file, r.url, r.sha256, r.size], ['0.2.4', ZIP('0.2.4'), `https://khaytapp.com/connectors/com.khaytapp.orca/${ZIP('0.2.4')}`,
    crypto.createHash('sha256').update(bytes).digest('hex'), bytes.length]);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'connectors', 'com.khaytapp.orca')), [ZIP('0.2.4')]);
  assert.deepEqual(S.verifySite(dir, { nowMs: NOW, keys: k.keys }), { ok: true, problems: [], warnings: [] });
  fs.writeFileSync(path.join(dir, 'connectors', 'com.khaytapp.orca', ZIP('0.2.5')), 'stray');
  assert.ok(S.verifySite(dir, { nowMs: NOW, keys: k.keys }).problems.some((p) => /no slicer row names/.test(p)));
});

test('a zip with anything else in it is refused: nothing signed, nothing written, and verify-index says so', () => {
  const v = '0.2.4', good = zipBytes(v), wheel = wheelBytes(v);
  const patched = (fn) => { const b = Buffer.from(good); fn(b, b.readUInt32LE(b.length - 6)); return b; };
  const bad = {
    'two files': zipBytes(v, [{ name: INNER(v), data: wheel }, { name: `khayt-orca-${v}/readme.txt`, data: 'x' }]),
    'no file': writeZip([]) || Buffer.from('PK'),
    'no folder': zipBytes(v, [{ name: 'khayt_orca.whl', data: wheel }]),
    'another folder': zipBytes(v, [{ name: INNER('0.2.3'), data: wheel }]),
    'a versioned name': zipBytes(v, [{ name: `khayt-orca-${v}/${WHEEL(v)}`, data: wheel }]),
    'a way out': zipBytes(v, [{ name: `khayt-orca-${v}/../khayt_orca.whl`, data: wheel }]),
    'a link': patched((b, cd) => b.writeUInt32LE((0xa1ff << 16) >>> 0, cd + 38)),
    'another name in the file\'s own header': patched((b) => b.write('X', 30, 'latin1')),
    'a changed byte in the wheel': patched((b) => { const i = 30 + INNER(v).length + 20; b[i] ^= 0xff; }),
    'bytes before': Buffer.concat([Buffer.from('hidden'), good]),
    'bytes after': Buffer.concat([good, Buffer.from('hidden')]),
    'a wheel of another version': zipBytes(v, [{ name: INNER(v), data: wheelBytes('0.2.3') }]),
    'METADATA of another version': zipBytes(v, [{ name: INNER(v), data: wheelBytes(v, '0.2.3') }]),
    'not a wheel': zipBytes(v, [{ name: INNER(v), data: 'x' }]),
  };
  assert.equal(S.zipProblem(good, v), null);
  for (const [why, bytes] of Object.entries(bad)) {
    const k = throwaway(); const dir = site(); let signed = 0;
    assert.throws(() => S.publishSlicer(dir, zipAt(v, bytes), { nowMs: NOW, keys: k.keys, sign: (m) => { signed++; return k.sign(m); } }), new RegExp(ZIP(v).replaceAll('.', '\\.') + ': '), why);
    assert.deepEqual([signed, fs.existsSync(path.join(dir, 'connectors'))], [0, false], why);
    // Listed all the same, by a hand-made index with the right sha256: still not OK.
    S.publishSlicer(dir, zipAt(v), Object.assign({ nowMs: NOW }, k));
    fs.writeFileSync(path.join(dir, 'connectors', 'com.khaytapp.orca', ZIP(v)), bytes);
    const at = path.join(dir, 'connectors', 'index.json'), ix = JSON.parse(fs.readFileSync(at));
    Object.assign(ix.entries[0], { sha256: crypto.createHash('sha256').update(bytes).digest('hex'), size: bytes.length });
    fs.writeFileSync(at, JSON.stringify(S.signIndex(ix, k.sign, k.keys)));
    assert.equal(S.verifySite(dir, { nowMs: NOW, keys: k.keys }).problems.length, 1, why);
  }
});

test('slicerVersion: a versioned wheel or the plugin\'s zip, nothing else', () => {
  assert.equal(S.slicerVersion(ZIP('0.2.4')), '0.2.4');
  assert.equal(S.slicerVersion(WHEEL('0.2.3')), '0.2.3');
  for (const bad of ['khayt_orca.whl', 'khayt_orca-0.1.0.zip', 'khayt-orca-.zip', 'khayt-orca-0.2.4.zip.zip', 'khayt-orca-0.2.4', 'x/khayt-orca-0.2.4.zip', '']) assert.equal(S.slicerVersion(bad), null, bad);
});
