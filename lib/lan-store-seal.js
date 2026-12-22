'use strict';
/**
 * SIGNED AND SEALED `/api/store` ANSWERS — the reference, and the vectors' generator (#3151; contract
 * agreed Dec 9 by Dev Hub and the Mac lane: ~/Khayt-proposals/lan-store-seal.md).
 *
 * `GET /api/store` is served by the Mac only, and read by the iPhone; both implement this in CryptoKit
 * (zero JS on the Mac). Nothing in the desktop app calls this file: it exists so the rule is written
 * once and test/fixtures/lan-store-seal-vectors.json can be replayed by both.
 *
 * THE FLAG IS SIGNED. A phone that can open a sealed answer asks `GET /api/store?seal=1`. The request
 * MAC (lib/lan-devices.js canonicalRequest) already covers the request-target, query included, so the
 * flag cannot be stripped or changed on the Wi-Fi without the request failing (401 device-auth). The
 * server verifies the raw target exactly as it arrived FIRST, then reads `seal` (sealFlag).
 *
 * THE ENVELOPE is the Mac's connector-queue one (LanServer+Connector.swift:403):
 *     {"v":1,"alg":"A256GCM","nonce":"<b64 12>","ct":"<b64 ciphertext ‖ tag(16)>"}
 * sealKey = HKDF-SHA256(ikm = device key, salt = empty, info = "khayt-seal-v1", 32 bytes): its own key,
 * never the MAC key. AAD = "khayt-seal-v1\n" + METHOD + "\n" + target + "\n" + request nonce + "\n" +
 * status, so an old sealed book cannot answer a new request. The reply MAC (x-khayt-reply-mac) is over
 * the envelope bytes exactly as sent.
 */
const crypto = require('crypto');
const { replyMac, canonicalRequest, requestMac } = require('./lan-devices');

const SEAL_LABEL = 'khayt-seal-v1';
const ALG = 'A256GCM';
const IV_BYTES = 12;
const TAG_BYTES = 16;

const keyBytes = (k) => (Buffer.isBuffer(k) ? k : Buffer.from(String(k || ''), 'base64'));
// STANDARD BASE64, PADDED (Dev Hub, #3204 review 3): Node also reads base64url and unpadded text,
// Swift's Data(base64Encoded:) does not, so the envelope accepts only the canonical form: the
// standard alphabet, padded, and exactly what re-encoding the bytes gives back.
const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
function strictB64(s) {
  if (typeof s !== 'string' || !s || !B64_RE.test(s)) return null;
  const b = Buffer.from(s, 'base64');
  return b.toString('base64') === s ? b : null;
}

/** The seal key for a device: HKDF-SHA256(device key, empty salt, "khayt-seal-v1", 32). */
function sealKey(deviceKey) {
  return Buffer.from(crypto.hkdfSync('sha256', keyBytes(deviceKey), Buffer.alloc(0), Buffer.from(SEAL_LABEL, 'utf8'), 32));
}

/** The AAD that binds a sealed answer to the request it answers. */
function aad({ method, target, nonce, status }) {
  return `${SEAL_LABEL}\n${String(method).toUpperCase()}\n${target}\n${nonce}\n${String(Number(status))}`;
}

/**
 * What the (verified) request-target asks (Dev Hub, Dec 9: no ambiguity). Split the raw query on "&"
 * and take the parameters named exactly `seal`, comparing the raw value byte for byte:
 *   none → 'plain'; exactly one "1" → 'sealed'; exactly one "0" → 'plain';
 *   more than one, or any other value ("", "true", "%31", a bare "seal") → 'bad-seal' (400, no book).
 * `signed`: whether the request's device signature verified. `seal` on a request with no signature
 * (PIN-only, or the headers stripped) is 'bad-seal': it asked for sealing and there is no key to seal
 * with, so it never gets the book in the clear. Other parameters (since=…) are not read here.
 */
function sealFlag(target, signed) {
  const t = String(target || '');
  const q = t.indexOf('?');
  const params = q < 0 ? [] : t.slice(q + 1).split('&');
  const seals = params.filter((p) => p === 'seal' || p.startsWith('seal='));
  if (!seals.length) return 'plain';
  if (!signed) return 'bad-seal';
  if (seals.length > 1) return 'bad-seal';
  if (seals[0] === 'seal=1') return 'sealed';
  if (seals[0] === 'seal=0') return 'plain';
  return 'bad-seal';
}

/** The envelope's exact bytes (key order fixed: v, alg, nonce, ct). `iv` is given by tests only. */
function seal({ deviceKey, method, target, nonce, status, plaintext, iv }) {
  const nonceBytes = iv ? keyBytes(iv) : crypto.randomBytes(IV_BYTES);
  if (nonceBytes.length !== IV_BYTES) throw new Error('seal: the iv must be 12 bytes');
  const c = crypto.createCipheriv('aes-256-gcm', sealKey(deviceKey), nonceBytes);
  c.setAAD(Buffer.from(aad({ method, target, nonce, status }), 'utf8'));
  const ct = Buffer.concat([c.update(Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8')), c.final()]);
  const box = Buffer.concat([ct, c.getAuthTag()]);
  return Buffer.from(JSON.stringify({ v: 1, alg: ALG, nonce: nonceBytes.toString('base64'), ct: box.toString('base64') }), 'utf8');
}

/** Open an envelope under the request it answers. → { ok: true, plaintext } or { ok: false, reason }. */
function open({ deviceKey, method, target, nonce, status, body }) {
  let env;
  try { env = JSON.parse(Buffer.isBuffer(body) ? body.toString('utf8') : String(body)); } catch (_) { return { ok: false, reason: 'not-envelope' }; }
  if (!env || typeof env !== 'object' || env.v !== 1 || env.alg !== ALG || typeof env.nonce !== 'string' || typeof env.ct !== 'string') {
    return { ok: false, reason: 'not-envelope' };
  }
  const iv = strictB64(env.nonce);
  const box = strictB64(env.ct);
  if (!iv || !box || iv.length !== IV_BYTES || box.length < TAG_BYTES) return { ok: false, reason: 'not-envelope' };
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', sealKey(deviceKey), iv);
    d.setAAD(Buffer.from(aad({ method, target, nonce, status }), 'utf8'));
    d.setAuthTag(box.subarray(box.length - TAG_BYTES));
    const plaintext = Buffer.concat([d.update(box.subarray(0, box.length - TAG_BYTES)), d.final()]);
    return { ok: true, plaintext: plaintext.toString('utf8') };
  } catch (_) {
    return { ok: false, reason: 'does-not-open' };
  }
}

/**
 * The phone's verdict on an answer to a request IT signed. Whether it asked is read from its own
 * request-target (sealFlag, Dev Hub #3204 review 4), never passed in and never from x-khayt-sealed (no
 * MAC covers that header). NO FALLBACK (review 5): a phone that asked seal=1 and gets anything but a
 * signed envelope that opens refuses it, and never retries the request without seal=1.
 *   - The reply MAC must verify over the bytes received, for every status: else 'refuse' unsigned.
 *   - 401/403: signed, never sealed → 'refusal' (the server's signed refusal; no book).
 *   - 200, asked: must be an envelope that opens under this request's AAD → 'accept' with the book;
 *     plain JSON or anything that fails to open → 'refuse' (no downgrade).
 *   - 200, not asked (a phone before sealing): 'accept' the signed plain book.
 */
function phoneVerdict({ deviceKey, method, target, nonce, status, replyMacHeader, body }) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body == null ? '' : body), 'utf8');
  const flag = sealFlag(target, true);
  if (flag === 'bad-seal') return { verdict: 'refuse', reason: 'bad-request' };
  const asked = flag === 'sealed';
  const want = Buffer.from(replyMac(keyBytes(deviceKey), nonce, status, bytes), 'utf8');
  const given = Buffer.from(String(replyMacHeader || ''), 'utf8');
  // Byte lengths, not string lengths (review 2): non-ASCII text of equal length threw here.
  const signed = given.length === want.length && crypto.timingSafeEqual(given, want);
  if (!signed) return { verdict: 'refuse', reason: 'unsigned' };
  if (status === 401 || status === 403) return { verdict: 'refusal' };
  if (status !== 200) return { verdict: 'refuse', reason: 'status' };
  if (!asked) return { verdict: 'accept', sealed: false, book: bytes.toString('utf8') };
  const o = open({ deviceKey, method, target, nonce, status, body: bytes });
  if (!o.ok) return { verdict: 'refuse', reason: o.reason === 'not-envelope' ? 'not-sealed' : o.reason };
  return { verdict: 'accept', sealed: true, book: o.plaintext };
}

module.exports = { SEAL_LABEL, ALG, IV_BYTES, TAG_BYTES, sealKey, aad, sealFlag, seal, open, phoneVerdict, canonicalRequest, requestMac, replyMac };
