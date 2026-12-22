#!/usr/bin/env node
'use strict';
/**
 * Sign reviewed connectors, and keep the update index on khaytapp.com.
 *
 *   sign-connector.js manifest.json                 sign a manifest in place (as before)
 *   sign-connector.js --verify manifest.json        check a manifest's signature (as before)
 *   sign-connector.js publish manifest.json --site DIR [--requires mac=4.0.0-beta.33,desktop=4.9.0,ios=202611101200,schema=1]
 *   sign-connector.js refresh-index --site DIR      re-sign with a new serial and expiry (every 30 days)
 *   sign-connector.js revoke ID VERSION "reason" --site DIR
 *   sign-connector.js verify-index --site DIR       check everything; needs no key (website CI)
 *   sign-connector.js publish-slicer WHEEL --site DIR [--requires mac=4.1.0,desktop=4.10.0]
 *                                                    the OrcaSlicer plugin's wheel: the file on
 *                                                    the site and a signed index row of kind
 *                                                    "slicer" (WHEEL is the GitHub release asset,
 *                                                    downloaded, never a local rebuild)
 *
 * From 0.2.4 the plugin is a zip, khayt-orca-<version>.zip, holding exactly
 * khayt-orca-<version>/khayt_orca.whl: the wheel's name never changes, so
 * OrcaSlicer finds the step again after an update. publish-slicer and
 * verify-index look inside it (zipProblem); a versioned .whl stays valid.
 *
 * A "slicer" row (Khayt for OrcaSlicer, LAN-only v1, Nov 30; the row shape is
 * the Website lane's): { kind:"slicer", id:"com.khaytapp.orca", host:"orca",
 * hostVersion:">=2.5.1", version, file, url, sha256, size, requires }, the
 * wheel at DIR/connectors/com.khaytapp.orca/<file>. ONE row per kind+id: a new
 * version replaces it and the superseded wheel is deleted (a withdrawn version
 * is not left served). Shipped apps ignore a kind they do not know
 * (lib/plugin-update.js KINDS), so the row is safe in their index.
 *
 * DIR is the folder served as https://khaytapp.com/ — the index is
 * DIR/connectors/index.json and each manifest DIR/connectors/<id>/<version>.json.
 *
 * The private key is read from the login Keychain ("Khayt connector signing
 * key") straight into this process: never printed, logged or written to disk.
 * Every signature is checked against lib SIGNING_KEYS before anything is
 * written, so a key that is not the published one signs nothing.
 *
 * The index is signed over "khayt-index-v1\n" + its canonical JSON
 * (lib/plugin-update.js indexSigningMessage), never the bare JSON a manifest
 * is signed over: neither signature can pass as the other.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const M = require('../lib/plugin-manifest');
const U = require('../lib/plugin-update');
const Zip = require('../lib/zip-read');
const { crc32 } = require('../lib/zip-write');

const SERVICE = 'Khayt connector signing key';
const FEED_BASE = 'https://khaytapp.com/connectors/';
const DAY = 24 * 3600 * 1000;
// DER prefixes that wrap a raw ed25519 key for node:crypto.
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function publicKeyOf(b64) {
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(b64, 'base64')]), format: 'der', type: 'spki' });
}

/** Which of `keys` (default: the published ones) signed these bytes. */
function signedBy(message, sigB64, keys) {
  if (typeof sigB64 !== 'string') return null;
  const msg = Buffer.from(message, 'utf8');
  const sig = Buffer.from(sigB64, 'base64');
  const hit = (keys || M.SIGNING_KEYS).find((k) => {
    try { return crypto.verify(null, msg, publicKeyOf(k.key), sig); } catch (_) { return false; }
  });
  return hit ? hit.id : null;
}

/** Which published key, if any, this manifest's signature verifies against. */
function verify(manifest, keys) {
  return signedBy(M.canonicalJSON(manifest), manifest && manifest.signature, keys);
}

/** Which key signed this index — `{ keyId, sig }` over the context-prefixed bytes. */
function verifyIndex(index, keys) {
  const s = index && index.signature;
  if (!s || typeof s !== 'object' || typeof s.sig !== 'string') return null;
  const id = signedBy(U.indexSigningMessage(index), s.sig, keys);
  return id && id === s.keyId ? id : null;
}

/** A signer over the Keychain key. Returns base64. */
function keychainSigner() {
  return (message) => {
    const seed = Buffer.from(execFileSync('security', ['find-generic-password', '-s', SERVICE, '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(), 'base64');
    const priv = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' });
    seed.fill(0);
    return crypto.sign(null, Buffer.from(message, 'utf8'), priv).toString('base64');
  };
}

function signManifest(manifest, sign, keys) {
  // A NEW review links the maker's own privacy policy and terms (v1.1). The
  // apps still run a manifest signed before that; Khayt signs none without.
  const missing = M.reviewProblems(manifest);
  if (missing.length) throw new Error('not signed — a review needs:\n  ' + missing.join('\n  '));
  const unsigned = Object.assign({}, manifest); delete unsigned.signature;
  const signed = Object.assign({}, unsigned, { signature: sign(M.canonicalJSON(unsigned)) });
  if (!verify(signed, keys)) throw new Error('the signing key is not one of lib SIGNING_KEYS; nothing written');
  return signed;
}

function signIndex(index, sign, keys) {
  const unsigned = Object.assign({}, index); delete unsigned.signature;
  const keyIds = (keys || M.SIGNING_KEYS).map((k) => k.id);
  const sig = sign(U.indexSigningMessage(unsigned));
  for (const keyId of keyIds) {
    const signed = Object.assign({}, unsigned, { signature: { keyId, sig } });
    if (verifyIndex(signed, keys)) return signed;
  }
  throw new Error('the signing key is not one of lib SIGNING_KEYS; nothing written');
}

const json = (v) => JSON.stringify(v, null, 2) + '\n';
const indexPath = (site) => path.join(site, 'connectors', 'index.json');
const manifestPath = (site, id, version) => path.join(site, 'connectors', id, `${version}.json`);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function readIndex(site) {
  const p = indexPath(site);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8'))
    : { khaytIndex: U.INDEX_FORMAT, serial: 0, issuedAt: null, expires: null, entries: [] };
}

/** A new serial and a fresh expiry, then signed. */
function stamped(index, nowMs, sign, keys) {
  // Only the index's own keys are carried and signed: a hand-made placeholder's
  // extras (`_placeholder`) never become part of what Khayt signs.
  const next = Object.assign({ entries: Array.isArray(index.entries) ? index.entries : [] }, {
    khaytIndex: U.INDEX_FORMAT,
    serial: (Number.isInteger(index.serial) ? index.serial : 0) + 1,
    issuedAt: new Date(nowMs).toISOString(),
    expires: new Date(nowMs + U.EXPIRY_DAYS * DAY).toISOString(),
  });
  return signIndex(next, sign, keys);
}

function parseRequires(arg) {
  const out = {};
  for (const part of String(arg || '').split(',').filter(Boolean)) {
    const [k, v] = part.split('=');
    if (!k || v === undefined) throw new Error(`--requires: "${part}" is not key=value`);
    out[k] = k === 'schema' ? Number(v) : v;
  }
  return out;
}

/** Sign `manifest`, put it on the site, list it in the index, sign the index. */
function publish(site, manifest, { requires = {}, nowMs = Date.now(), sign, keys, kind = 'connector' } = {}) {
  const v = M.validateManifest(manifest);
  if (!v.ok) throw new Error('manifest does not validate:\n  ' + v.errors.join('\n  '));
  const signed = signManifest(manifest, sign, keys);
  const bytes = Buffer.from(json(signed), 'utf8');
  const file = manifestPath(site, signed.id, signed.version);
  const index = readIndex(site);
  const rows = (index.entries || []).filter((r) => !(r.kind === kind && r.id === signed.id));
  const old = (index.entries || []).find((r) => r.kind === kind && r.id === signed.id);
  if (old && U.compareVersions(signed.version, old.version) <= 0) {
    throw new Error(`${signed.id} ${signed.version} is not newer than the listed ${old.version}`);
  }
  rows.push({
    kind, id: signed.id, version: signed.version,
    requires: Object.assign({ schema: M.MANIFEST_VERSION }, requires),
    url: `${FEED_BASE}${encodeURIComponent(signed.id)}/${encodeURIComponent(signed.version)}.json`,
    sha256: sha256(bytes), size: bytes.length,
    ...(old && Array.isArray(old.revoked) && old.revoked.length ? { revoked: old.revoked } : {}),
  });
  rows.sort((a, b) => (a.kind + a.id).localeCompare(b.kind + b.id));
  const next = stamped(Object.assign({}, index, { entries: rows }), nowMs, sign, keys);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  fs.writeFileSync(indexPath(site), json(next));
  return next;
}

// ── The OrcaSlicer plugin's wheel ──────────────────────────────────────────
const SLICER = Object.freeze({ kind: 'slicer', id: 'com.khaytapp.orca', host: 'orca', hostVersion: '>=2.5.1' });
// A wheel's own file name (PEP 427): name-version(-build)?-python-abi-platform.whl.
const WHEEL_RE = /^([A-Za-z0-9_.]+)-([0-9][A-Za-z0-9_.+]*)-(?:[0-9][A-Za-z0-9_.]*-)?[A-Za-z0-9_.]+-[A-Za-z0-9_.]+-[A-Za-z0-9_.]+\.whl$/;
const slicerUrl = (id, file) => `${FEED_BASE}${encodeURIComponent(id)}/${encodeURIComponent(file)}`;

/** The version a wheel's file name carries, or null when it is not a wheel's name. */
function wheelVersion(file) {
  const m = WHEEL_RE.exec(String(file || ''));
  return m ? m[2] : null;
}

const ZIP_RE = /^khayt-orca-([0-9]+(?:\.[0-9]+){1,3}(?:(?:a|b|rc)[0-9]+)?)\.zip$/;
/** The version the plugin file's name carries, a wheel's or the zip's; null for any other name. */
function slicerVersion(file) {
  const m = ZIP_RE.exec(String(file || ''));
  return m ? m[1] : wheelVersion(file);
}

/**
 * Why this is not the plugin's zip for `version`, or null when it is: one plain file,
 * khayt-orca-<version>/khayt_orca.whl, and a wheel whose own METADATA says that version. Every byte
 * is accounted for (header, data, directory, end), so nothing can hide beside the one entry from a
 * reader that looks elsewhere.
 */
function zipProblem(bytes, version) {
  const want = `khayt-orca-${version}/khayt_orca.whl`;
  const end = bytes.length - 22;
  if (end < 76 || bytes.readUInt32LE(end) !== 0x06054b50 || bytes.readUInt16LE(end + 20) !== 0) return 'not a plain zip';
  if (bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== 1 || bytes.readUInt16LE(end + 10) !== 1) return `holds more or less than one file (only ${want} belongs in it)`;
  const at = bytes.readUInt32LE(end + 16);
  if (at + 46 > end || at + bytes.readUInt32LE(end + 12) !== end || bytes.readUInt32LE(at) !== 0x02014b50) return 'its directory is not where the zip says';
  const n = bytes.readUInt16LE(at + 28);
  if (at + 46 + n + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32) !== end) return 'its directory holds something else';
  const name = bytes.toString('latin1', at + 46, at + 46 + n);
  if (name !== want) return `holds ${JSON.stringify(name)}, not ${want}`;
  const kind = (bytes.readUInt32LE(at + 38) >>> 16) & 0xf000;
  if (kind !== 0 && kind !== 0x8000) return `${want} is not a plain file`;
  const flags = bytes.readUInt16LE(at + 8);
  const local = bytes.readUInt32LE(at + 42), ln = bytes.readUInt16LE(26);
  if (local !== 0 || bytes.readUInt32LE(0) !== 0x04034b50 || bytes.toString('latin1', 30, 30 + ln) !== want) return 'the file inside is named differently in its own header';
  const [entry] = Zip.listEntries(bytes);
  const gap = entry ? at - (30 + ln + bytes.readUInt16LE(28) + entry.compSize) : -1;
  if ((flags & 1) || !(gap === 0 || ((flags & 8) && [12, 16, 24].includes(gap)))) return 'holds bytes that belong to no file';
  const wheel = Zip.readEntry(bytes, entry);
  if (!wheel || wheel.length !== entry.size || (crc32(wheel) >>> 0) !== entry.crc) return 'the wheel inside cannot be read';
  const metas = Zip.listEntries(wheel).filter((e) => /(^|\/)METADATA$/i.test(e.name));
  if (metas.length !== 1 || metas[0].name !== `khayt_orca-${version}.dist-info/METADATA`) return `the wheel inside is not khayt_orca ${version}`;
  const meta = Zip.readEntry(wheel, metas[0]);
  const said = meta ? meta.toString('utf8').split(/\r?\n\r?\n/)[0].split(/\r?\n/).filter((l) => /^version\s*:/i.test(l)).map((l) => l.slice(l.indexOf(':') + 1).trim()) : [];
  return said.length === 1 && said[0] === version ? null : `the wheel's METADATA says version ${said.join(', ') || '(none)'}, not ${version}`;
}

/**
 * The wheel (or its zip) on the site and its row in the index, signed. `wheel` is the
 * release asset's path. Refused (nothing written) when the name is neither a
 * wheel's nor the plugin zip's, the zip holds anything but that wheel, the version is not newer than the listed one, or the key is not a
 * published one.
 */
function publishSlicer(site, wheel, { requires = {}, nowMs = Date.now(), sign, keys } = {}) {
  const file = path.basename(String(wheel || ''));
  const version = slicerVersion(file);
  if (!version) throw new Error(`${file}: not a wheel's file name (name-version-…-platform.whl) or khayt-orca-<version>.zip`);
  const bytes = fs.readFileSync(wheel);
  if (!bytes.length) throw new Error(`${file}: empty`);
  const wrong = ZIP_RE.test(file) ? zipProblem(bytes, version) : null;
  if (wrong) throw new Error(`${file}: ${wrong}`);
  const index = readIndex(site);
  const old = (index.entries || []).find((r) => r && r.kind === SLICER.kind && r.id === SLICER.id);
  if (old && U.compareVersions(version, old.version) <= 0) {
    throw new Error(`${SLICER.id} ${version} is not newer than the listed ${old.version}`);
  }
  const rows = (index.entries || []).filter((r) => !(r && r.kind === SLICER.kind && r.id === SLICER.id));
  rows.push(Object.assign({}, SLICER, {
    version, file, url: slicerUrl(SLICER.id, file), sha256: sha256(bytes), size: bytes.length,
    requires: Object.assign({}, requires),
  }));
  rows.sort((a, b) => (a.kind + a.id).localeCompare(b.kind + b.id));
  // Signed BEFORE anything is written: a key that is not a published one writes nothing.
  const next = stamped(Object.assign({}, index, { entries: rows }), nowMs, sign, keys);
  const dir = path.join(site, 'connectors', SLICER.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), bytes);
  if (old && typeof old.file === 'string' && old.file !== file && path.basename(old.file) === old.file) {
    fs.rmSync(path.join(dir, old.file), { force: true });   // the superseded wheel is not left served
  }
  fs.writeFileSync(indexPath(site), json(next));
  return next;
}

function refreshIndex(site, { nowMs = Date.now(), sign, keys } = {}) {
  const next = stamped(readIndex(site), nowMs, sign, keys);
  fs.writeFileSync(indexPath(site), json(next));
  return next;
}

function revoke(site, id, version, reason, { nowMs = Date.now(), sign, keys, kind = 'connector' } = {}) {
  if (!String(reason || '').trim()) throw new Error('a revocation says why');
  const index = readIndex(site);
  const row = (index.entries || []).find((r) => r.kind === kind && r.id === id);
  if (!row) throw new Error(`${id} is not in the index`);
  row.revoked = (Array.isArray(row.revoked) ? row.revoked : []).filter((x) => x.version !== version)
    .concat([{ version, reason: String(reason).trim() }]);
  const next = stamped(index, nowMs, sign, keys);
  fs.writeFileSync(indexPath(site), json(next));
  return next;
}

/**
 * Everything a device would check, and the files behind it. Returns `{ ok,
 * problems, warnings }`; a warning is an index that expires within
 * EXPIRY_DAYS − RESIGN_DAYS days (time to run refresh-index).
 */
function verifySite(site, { nowMs = Date.now(), keys } = {}) {
  const problems = []; const warnings = [];
  let index;
  try { index = JSON.parse(fs.readFileSync(indexPath(site), 'utf8')); } catch (e) {
    return { ok: false, problems: [`connectors/index.json: ${e.message}`], warnings };
  }
  const by = verifyIndex(index, keys);
  const verdict = U.checkIndex(index, { signedBy: by, nowMs });
  if (!verdict.ok) problems.push(`index: ${verdict.reason}`);
  const left = Date.parse(index.expires) - nowMs;
  if (verdict.ok && left < (U.EXPIRY_DAYS - U.RESIGN_DAYS) * DAY) {
    warnings.push(`index expires in ${Math.floor(left / DAY)} days: run refresh-index`);
  }
  const slicerFiles = new Set();
  for (const r of Array.isArray(index.entries) ? index.entries : []) {
    if (r && r.kind === SLICER.kind) {
      // The wheel row: the file is there, its bytes are the row's (the
      // Website's check-connectors.js is the cross-check; this is the rule).
      const where = `slicer ${r.id} ${r.version}`;
      const file = typeof r.file === 'string' ? r.file : '';
      if (!file || path.basename(file) !== file || !(file.endsWith('.whl') || ZIP_RE.test(file)) || file.startsWith('.')) { problems.push(`${where}: file is not a bare .whl or khayt-orca-<version>.zip name`); continue; }
      if (r.url !== slicerUrl(r.id, file)) { problems.push(`${where}: url is not ${FEED_BASE}<id>/<file>`); continue; }
      if (slicerVersion(file) !== r.version) problems.push(`${where}: the file name says version ${slicerVersion(file)}`);
      if (!/^[0-9a-f]{64}$/.test(String(r.sha256 || ''))) problems.push(`${where}: sha256 is not 64 lowercase hex digits`);
      if (!Number.isInteger(r.size)) problems.push(`${where}: size is not a whole number of bytes`);
      let bytes;
      try { bytes = fs.readFileSync(path.join(site, 'connectors', r.id, file)); } catch (_) { problems.push(`${where}: file missing`); continue; }
      if (sha256(bytes) !== r.sha256) problems.push(`${where}: sha256 does not match the file`);
      if (r.size !== bytes.length) problems.push(`${where}: size does not match the file`);
      const wrong = ZIP_RE.test(file) ? zipProblem(bytes, String(r.version)) : null;
      if (wrong) problems.push(`${where}: ${wrong}`);
      slicerFiles.add(path.join(r.id, file));
      continue;
    }
    if (!r || !U.KINDS.includes(r.kind)) continue;
    const where = `${r.kind} ${r.id} ${r.version}`;
    const prefix = `${FEED_BASE}${encodeURIComponent(r.id)}/`;
    if (r.url !== `${prefix}${encodeURIComponent(r.version)}.json`) { problems.push(`${where}: url is not ${prefix}<version>.json`); continue; }
    let bytes;
    try { bytes = fs.readFileSync(manifestPath(site, r.id, r.version)); } catch (_) { problems.push(`${where}: file missing`); continue; }
    if (sha256(bytes) !== r.sha256) problems.push(`${where}: sha256 does not match the file`);
    if (r.size !== undefined && r.size !== bytes.length) problems.push(`${where}: size does not match the file`);
    let m;
    try { m = JSON.parse(bytes.toString('utf8')); } catch (_) { problems.push(`${where}: not JSON`); continue; }
    if (m.id !== r.id || m.version !== r.version) problems.push(`${where}: the file is ${m.id} ${m.version}`);
    if (r.kind === 'connector') {
      const v = M.validateManifest(m);
      if (!v.ok) problems.push(`${where}: does not validate: ${v.errors[0]}`);
    }
    if (!verify(m, keys)) problems.push(`${where}: not signed by a published key`);
  }
  // A wheel (or its zip) no row names is a version nobody signed for: it is not to be served.
  const cdir = path.join(site, 'connectors');
  let folders = [];
  try { folders = fs.readdirSync(cdir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch (_) { folders = []; }
  for (const f of folders) {
    let files = [];
    try { files = fs.readdirSync(path.join(cdir, f)); } catch (_) { files = []; }
    for (const w of files) if (/\.(whl|zip)$/i.test(w) && !slicerFiles.has(path.join(f, w))) problems.push(`connectors/${f}/${w}: a wheel no slicer row names`);
  }
  return { ok: problems.length === 0, problems, warnings };
}

function siteArg(args) {
  const i = args.indexOf('--site');
  if (i < 0 || !args[i + 1]) throw new Error('--site DIR is required');
  return args[i + 1];
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  try {
    if (cmd === 'verify-index') {
      const r = verifySite(siteArg(args));
      r.warnings.forEach((w) => console.log('warning: ' + w));
      r.problems.forEach((p) => console.error('problem: ' + p));
      console.log(r.ok ? 'connector index OK' : 'connector index NOT OK');
      process.exit(r.ok ? 0 : 1);
    }
    if (cmd === 'publish') {
      const file = args[1];
      const ri = args.indexOf('--requires');
      const next = publish(siteArg(args), JSON.parse(fs.readFileSync(file, 'utf8')),
        { requires: ri >= 0 ? parseRequires(args[ri + 1]) : {}, sign: keychainSigner() });
      console.log(`published; index serial ${next.serial}, expires ${next.expires}`);
      return;
    }
    if (cmd === 'publish-slicer') {
      const ri = args.indexOf('--requires');
      const next = publishSlicer(siteArg(args), args[1], { requires: ri >= 0 ? parseRequires(args[ri + 1]) : {}, sign: keychainSigner() });
      const row = next.entries.find((r) => r.kind === SLICER.kind && r.id === SLICER.id);
      console.log(`published ${row.file} (${row.size} bytes, sha256 ${row.sha256}); index serial ${next.serial}, expires ${next.expires}`);
      return;
    }
    if (cmd === 'refresh-index') {
      const next = refreshIndex(siteArg(args), { sign: keychainSigner() });
      console.log(`index serial ${next.serial}, expires ${next.expires}`);
      return;
    }
    if (cmd === 'revoke') {
      const next = revoke(siteArg(args), args[1], args[2], args[3], { sign: keychainSigner() });
      console.log(`revoked ${args[1]} ${args[2]}; index serial ${next.serial}`);
      return;
    }
    // The original single-manifest commands.
    const verifyOnly = args.includes('--verify');
    const file = args.find((a) => !a.startsWith('--'));
    if (!file) { console.error('usage: see the header of scripts/sign-connector.js'); process.exit(2); }
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    const v = M.validateManifest(manifest);
    if (!v.ok) { console.error('manifest does not validate:\n  ' + v.errors.join('\n  ')); process.exit(1); }
    if (verifyOnly) {
      const id = verify(manifest);
      console.log(id ? `signed by ${id}` : 'NOT signed by a published key');
      process.exit(id ? 0 : 1);
    }
    const signed = signManifest(manifest, keychainSigner());
    fs.writeFileSync(file, json(signed));
    console.log(`signed ${manifest.id} ${manifest.version} with ${verify(signed)}`);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}

if (require.main === module) main();
module.exports = { verify, verifyIndex, publicKeyOf, signManifest, signIndex, publish, publishSlicer, wheelVersion, slicerVersion, zipProblem, SLICER, refreshIndex, revoke, verifySite, parseRequires };
