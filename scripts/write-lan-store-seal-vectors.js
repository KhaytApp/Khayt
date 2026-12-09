#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for signed and sealed /api/store answers (lib/lan-store-seal.js; the Mac's LanServer
 * and the iPhone replay them in CryptoKit). Fixed keys and IVs, for the vectors only.
 *
 *   node scripts/write-lan-store-seal-vectors.js          write test/fixtures/lan-store-seal-vectors.json
 *   node scripts/write-lan-store-seal-vectors.js --check  exit 1 if the file is not what the rules say
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const S = require('../lib/lan-store-seal.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'lan-store-seal-vectors.json');
const KEY = Buffer.alloc(32, 7).toString('base64');            // a device key (vectors only)
const OTHER_KEY = Buffer.alloc(32, 9).toString('base64');      // another device's
const IV = Buffer.from('000102030405060708090a0b', 'hex').toString('base64');
const TIME = '1765270800';
const NONCE = '0123456789abcdef0123456789abcdef';
const BOOK = '{"printLog":[{"id":"J1","price":100}],"settings":{"shopName":"Al-Athar"}}';
const BOOK_AR = '{"settings":{"shopName":"ورشة الأثر"}}';
const SETTINGS = '{"shopName":"Al-Athar","currency":"SAR"}';

// ── 1. The flag, read from the verified target (Dev Hub: no ambiguity) ─────────────────────────────
const FLAG = [
  ['/api/store', true, 'plain', 'no seal: a shipped phone, signed and in the clear (refused after the cut-off)'],
  ['/api/store?seal=1', true, 'sealed', 'asked, signed: sealed'],
  ['/api/store/settings?seal=1', true, 'sealed', 'settings, asked: sealed'],
  ['/api/store?since=2026-12-01T00%3A00%3A00Z&seal=1', true, 'sealed', 'other parameters pass through untouched'],
  ['/api/store?seal=1&since=2026-12-01T00%3A00%3A00Z', true, 'sealed', 'in either order'],
  ['/api/store?seal=0', true, 'plain', 'seal=0 is the same as absent'],
  ['/api/store?seal=1&seal=0', true, 'bad-seal', 'twice: 400, no book'],
  ['/api/store?seal=1&seal=1', true, 'bad-seal', 'twice, even agreeing: 400'],
  ['/api/store?seal=', true, 'bad-seal', 'empty value: 400'],
  ['/api/store?seal', true, 'bad-seal', 'bare name: 400'],
  ['/api/store?seal=true', true, 'bad-seal', 'another value: 400'],
  ['/api/store?seal=%31', true, 'bad-seal', 'percent-encoded "1" is not "1" (raw bytes, no decoding): 400'],
  ['/api/store?sealed=1', true, 'plain', 'a different name is not seal'],
  ['/api/store?seal=1', false, 'bad-seal', 'seal on a request with NO device signature (PIN-only, or headers stripped): 400, never the book in the clear'],
  ['/api/store', false, 'plain', 'a PIN-only phone that asks nothing: as today, unsigned and unsealed'],
].map(([target, signed, verdict, name]) => {
  const got = S.sealFlag(target, signed);
  if (got !== verdict) throw new Error(`${name}: ${got}`);
  return { name, target, signed, verdict };
});

// ── 2. The flag is signed: the request MAC covers the target as sent ────────────────────────────────
const signedTarget = '/api/store?seal=1';
const canonical = S.canonicalRequest('GET', signedTarget, TIME, NONCE, Buffer.alloc(0));
const mac = S.requestMac(Buffer.from(KEY, 'base64'), canonical);
const macOver = (target) => S.requestMac(Buffer.from(KEY, 'base64'), S.canonicalRequest('GET', target, TIME, NONCE, Buffer.alloc(0)));
const REQUEST = [
  { name: 'the phone signs /api/store?seal=1 (v1 canonical, unchanged)', target: signedTarget, mac, verdict: 'verified' },
  { name: 'seal=1 stripped on the path: the MAC was over ?seal=1 → 401 device-auth, never the book in the clear', target: '/api/store', mac, verdict: 'device-auth' },
  { name: 'seal=1 changed to seal=0 on the path → 401 device-auth', target: '/api/store?seal=0', mac, verdict: 'device-auth' },
  { name: 'parameters reordered by something on the path → 401 (verify the raw target, never a normalised one)', target: '/api/store?since=x&seal=1', mac: macOver('/api/store?seal=1&since=x'), verdict: 'device-auth' },
  { name: 'a shipped phone: /api/store with no seal, signed → verified, answered plain and signed', target: '/api/store', mac: macOver('/api/store'), verdict: 'verified' },
].map((c) => Object.assign(c, {
  method: 'GET', time: TIME, nonce: NONCE, deviceKey: KEY,
  canonical: S.canonicalRequest('GET', c.target, TIME, NONCE, Buffer.alloc(0)),
  verdict: macOver(c.target) === c.mac ? 'verified' : 'device-auth',
}));
for (const r of REQUEST) {
  const want = r.name.includes('401') ? 'device-auth' : 'verified';
  if (r.verdict !== want) throw new Error(`${r.name}: ${r.verdict}`);
}

// ── 3. The envelope and the phone's verdict ───────────────────────────────────────────────────────
function answer(o) {
  const body = o.sealed
    ? S.seal({ deviceKey: KEY, method: 'GET', target: o.target, nonce: NONCE, status: o.status, plaintext: o.plaintext, iv: IV })
    : Buffer.from(o.plaintext, 'utf8');
  return { body, replyMac: S.replyMac(Buffer.from(KEY, 'base64'), NONCE, o.status, body) };
}
const sealedBook = answer({ sealed: true, target: '/api/store?seal=1', status: 200, plaintext: BOOK });
const flip = (b64, at) => { const x = Buffer.from(b64, 'base64'); x[at] ^= 1; return x.toString('base64'); };
const env = JSON.parse(sealedBook.body.toString('utf8'));
const reSign = (bodyStr, status = 200) => ({ body: Buffer.from(bodyStr, 'utf8'), replyMac: S.replyMac(Buffer.from(KEY, 'base64'), NONCE, status, Buffer.from(bodyStr, 'utf8')) });

const PHONE = [
  { name: 'a sealed book, asked: accept', target: '/api/store?seal=1', status: 200, ...sealedBook, want: { verdict: 'accept', sealed: true, book: BOOK } },
  { name: 'sealed settings, asked: accept', target: '/api/store/settings?seal=1', status: 200, ...answer({ sealed: true, target: '/api/store/settings?seal=1', status: 200, plaintext: SETTINGS }), want: { verdict: 'accept', sealed: true, book: SETTINGS } },
  { name: 'an empty object, sealed: accept', target: '/api/store?seal=1', status: 200, ...answer({ sealed: true, target: '/api/store?seal=1', status: 200, plaintext: '{}' }), want: { verdict: 'accept', sealed: true, book: '{}' } },
  { name: 'an Arabic shop name, sealed: accept (utf-8)', target: '/api/store?seal=1', status: 200, ...answer({ sealed: true, target: '/api/store?seal=1', status: 200, plaintext: BOOK_AR }), want: { verdict: 'accept', sealed: true, book: BOOK_AR } },
  { name: 'a shipped phone (no seal asked): the plain book, signed: accept', target: '/api/store', status: 200, ...answer({ sealed: false, target: '/api/store', status: 200, plaintext: BOOK }), want: { verdict: 'accept', sealed: false, book: BOOK } },
  { name: 'a 401, signed, not sealed: a signed refusal', target: '/api/store?seal=1', status: 401, ...answer({ sealed: false, target: '/api/store?seal=1', status: 401, plaintext: '{"error":"device-revoked"}' }), want: { verdict: 'refusal' } },
  // Downgrade: the phone asked and must never take the book in the clear.
  { name: 'DOWNGRADE: asked, a plain JSON 200 with a valid reply MAC → refuse', target: '/api/store?seal=1', status: 200, ...reSign(BOOK), want: { verdict: 'refuse', reason: 'not-sealed' } },
  { name: 'DOWNGRADE: the envelope with its reply MAC removed → refuse', target: '/api/store?seal=1', status: 200, body: sealedBook.body, replyMac: '', want: { verdict: 'refuse', reason: 'unsigned' } },
  { name: 'DOWNGRADE: a plain book, unsigned, to a shipped phone → refuse (sign always)', target: '/api/store', status: 200, body: Buffer.from(BOOK, 'utf8'), replyMac: '', want: { verdict: 'refuse', reason: 'unsigned' } },
  // Tamper: re-signed so only the seal can catch it (a path that could re-sign holds the key anyway; these pin the opener).
  { name: 'TAMPER: one bit of the ciphertext → refuse', target: '/api/store?seal=1', status: 200, ...reSign(JSON.stringify({ ...env, ct: flip(env.ct, 3) })), want: { verdict: 'refuse', reason: 'does-not-open' } },
  { name: 'TAMPER: one bit of the tag → refuse', target: '/api/store?seal=1', status: 200, ...reSign(JSON.stringify({ ...env, ct: flip(env.ct, Buffer.from(env.ct, 'base64').length - 1) })), want: { verdict: 'refuse', reason: 'does-not-open' } },
  { name: 'TAMPER: the iv → refuse', target: '/api/store?seal=1', status: 200, ...reSign(JSON.stringify({ ...env, nonce: flip(env.nonce, 0) })), want: { verdict: 'refuse', reason: 'does-not-open' } },
  { name: 'REPLAY: an envelope sealed for another request nonce → refuse', target: '/api/store?seal=1', status: 200, nonceOverride: 'fedcba9876543210fedcba9876543210', ...answer({ sealed: true, target: '/api/store?seal=1', status: 200, plaintext: BOOK }), want: { verdict: 'refuse', reason: 'unsigned' } },
  { name: 'REPLAY: the book sealed for /api/store/settings offered for /api/store → refuse', target: '/api/store?seal=1', status: 200, ...reSign(answer({ sealed: true, target: '/api/store/settings?seal=1', status: 200, plaintext: SETTINGS }).body.toString('utf8')), want: { verdict: 'refuse', reason: 'does-not-open' } },
  { name: 'ANOTHER DEVICE: sealed under another device key → refuse', target: '/api/store?seal=1', status: 200,
    ...reSign(S.seal({ deviceKey: OTHER_KEY, method: 'GET', target: '/api/store?seal=1', nonce: NONCE, status: 200, plaintext: BOOK, iv: IV }).toString('utf8')), want: { verdict: 'refuse', reason: 'does-not-open' } },
  { name: 'ANOTHER STATUS: sealed as a 200, offered as a 203 → refuse', target: '/api/store?seal=1', status: 203,
    ...reSign(sealedBook.body.toString('utf8'), 203), want: { verdict: 'refuse', reason: 'status' } },
  // Re-signed, so only the opener can catch them (Dev Hub #3204 review 6).
  { name: 'REPLAY, re-signed: an envelope sealed for another request nonce, the reply MAC valid for this one → does not open', target: '/api/store?seal=1', status: 200,
    ...reSign(S.seal({ deviceKey: KEY, method: 'GET', target: '/api/store?seal=1', nonce: 'fedcba9876543210fedcba9876543210', status: 200, plaintext: BOOK, iv: IV }).toString('utf8')),
    want: { verdict: 'refuse', reason: 'does-not-open' } },
  { name: 'ANOTHER STATUS, re-signed: sealed with 203 in its AAD, delivered as a signed 200 → does not open', target: '/api/store?seal=1', status: 200,
    ...reSign(S.seal({ deviceKey: KEY, method: 'GET', target: '/api/store?seal=1', nonce: NONCE, status: 203, plaintext: BOOK, iv: IV }).toString('utf8')),
    want: { verdict: 'refuse', reason: 'does-not-open' } },
  // Standard padded base64 only (review 3): Swift reads nothing else.
  { name: 'BASE64URL ct (re-signed) → not an envelope', target: '/api/store?seal=1', status: 200,
    ...reSign(JSON.stringify({ ...env, ct: Buffer.from(env.ct, 'base64').toString('base64url') })), want: { verdict: 'refuse', reason: 'not-sealed' } },
  { name: 'UNPADDED ct (re-signed) → not an envelope', target: '/api/store?seal=1', status: 200,
    ...reSign(JSON.stringify({ ...env, ct: env.ct.replace(/=+$/, '') })), want: { verdict: 'refuse', reason: 'not-sealed' } },
  // Byte lengths (review 2): a reply MAC of non-ASCII text, as many characters as a real one, is refused, never thrown on.
  { name: 'a non-ASCII reply MAC of the same length → refuse unsigned (no throw)', target: '/api/store?seal=1', status: 200,
    body: sealedBook.body, replyMac: 'é'.repeat(sealedBook.replyMac.length), want: { verdict: 'refuse', reason: 'unsigned' } },
  // Asked is read from the target (review 4): ?seal=1 with a plain signed book is refused whatever else is claimed.
  { name: 'a bad seal in the phone\'s own target → refuse', target: '/api/store?seal=1&seal=1', status: 200, ...reSign(BOOK), want: { verdict: 'refuse', reason: 'bad-request' } },
].map((c) => {
  const nonce = c.nonceOverride || NONCE;
  const got = S.phoneVerdict({ deviceKey: KEY, method: 'GET', target: c.target, nonce, status: c.status, replyMacHeader: c.replyMac, body: c.body });
  const want = c.want;
  for (const k of Object.keys(want)) if (got[k] !== want[k]) throw new Error(`${c.name}: ${k} ${JSON.stringify(got[k])}`);
  // Each part spelled out (review 7): Swift's JSONEncoder escapes '/' and orders keys its own way, so
  // the Mac matches the bytes of the iv, the ciphertext, the tag and the AAD, not the JSON text.
  let envelope = null;
  try {
    const e = JSON.parse(c.body.toString('utf8'));
    if (e && e.v === 1 && typeof e.ct === 'string' && typeof e.nonce === 'string') {
      const box = Buffer.from(e.ct, 'base64');
      envelope = { iv: e.nonce, ciphertext: box.subarray(0, Math.max(0, box.length - 16)).toString('base64'), tag: box.subarray(Math.max(0, box.length - 16)).toString('base64') };
    }
  } catch (_) { /* plain JSON or not JSON */ }
  return { name: c.name, method: 'GET', target: c.target, nonce, status: c.status, asked: S.sealFlag(c.target, true) === 'sealed',
    aad: S.aad({ method: 'GET', target: c.target, nonce, status: c.status }),
    body: c.body.toString('utf8'), envelope, replyMac: c.replyMac, verdict: got };
});

const text = JSON.stringify({
  about: 'Signed and sealed /api/store answers (#3151; ~/Khayt-proposals/lan-store-seal.md). sealKey = HKDF-SHA256(deviceKey, empty salt, "khayt-seal-v1", 32); AES-256-GCM; AAD = "khayt-seal-v1\\n"+METHOD+"\\n"+target+"\\n"+request nonce+"\\n"+status; envelope {"v":1,"alg":"A256GCM","nonce":b64(12),"ct":b64(ciphertext‖tag)} (the Mac\'s connector envelope); x-khayt-reply-mac = replyMac(deviceKey, nonce, status, envelope bytes). flag: sealFlag(target, signed) on the VERIFIED raw target. request: the v1 request MAC over the target as sent. phone: phoneVerdict for the answer to the phone\'s own request. Written by scripts/write-lan-store-seal-vectors.js; fixed keys and IVs for vectors only.',
  deviceKey: KEY, sealKey: S.sealKey(KEY).toString('base64'),
  aadExample: S.aad({ method: 'get', target: '/api/store?seal=1', nonce: NONCE, status: 200 }),
  flag: FLAG, request: REQUEST, phone: PHONE,
}, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/lan-store-seal-vectors.json is not what the rules say: run node scripts/write-lan-store-seal-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/lan-store-seal-vectors.json');
}
void crypto;
