'use strict';
/**
 * THE CODE OF A JOB'S CUSTOMER LINK, WORKED OUT, so that every computer of a shop that syncs gives a job
 * without one the same code (Dev Hub, Dec 25 2026; ~/Khayt-proposals/customer-code-one-per-job.md).
 *
 *   customer key  = HKDF-SHA256(the shop's data key, no salt, "khayt-customer-code-v1", 32 bytes)
 *   customer code = the first 16 bytes of HMAC-SHA256(customer key, the job's id as UTF-8), 32 small hex letters
 *
 * Only for a job that HAS no code: one it has always stands. A code replaced on purpose, and every code of a
 * shop without sync, is random. Which of two codes stands after a merge: lib/sync.js keepCode.
 * The Mac does the same in Swift, held to test/fixtures/customer-code-vectors.json.
 *
 * The data key is there only after the sync passphrase was typed. So the CUSTOMER key is kept, sealed by the
 * system and tied to its shop; it makes codes and opens nothing. No sealing: it lives as long as the session.
 * It never goes to the window, which asks main for the code of one job.
 */
const crypto = require('crypto');

const LABEL = 'khayt-customer-code-v1';
const isKey = (k) => Buffer.isBuffer(k) && k.length === 32;

function customerKey(dek) {
  const key = Buffer.isBuffer(dek) ? dek : dek instanceof Uint8Array ? Buffer.from(dek) : null;
  if (!isKey(key)) throw new Error('no data key');
  return Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), Buffer.from(LABEL, 'utf8'), 32));
}

/** → the code, or '' for a job without an id. */
function codeFor(key, id) {
  const of = typeof id === 'string' ? id : typeof id === 'number' && Number.isFinite(id) ? String(id) : '';
  if (!isKey(key) || !of) return '';
  return crypto.createHmac('sha256', key).update(of, 'utf8').digest().subarray(0, 16).toString('hex');
}

const shopOf = (url, shopId) => (url && shopId ? String(url).replace(/\/+$/, '') + '|' + String(shopId) : '');

/**
 * This computer's customer key, for ONE shop.
 * deps: { read() → text|null, write(text), remove(), seal(text) → Buffer|null, unseal(Buffer) → text }
 */
function createCustomerCodes(deps) {
  let held = null;   // { shop, key }
  let looked = false;
  /** The kept one, read once. Not readable: as if there were none, until the next unlock. */
  function load() {
    if (held || looked) return held;
    looked = true;
    try {
      const v = JSON.parse(deps.read() || 'null');
      const key = v && typeof v.shop === 'string' && typeof v.key === 'string' ? Buffer.from(deps.unseal(Buffer.from(v.key, 'base64')), 'base64') : null;
      if (isKey(key)) held = { shop: v.shop, key };
    } catch (e) { held = null; }
    return held;
  }
  /** The shop was unlocked: its key takes the place of any other shop's. */
  function open(url, shopId, dek) {
    const shop = shopOf(url, shopId);
    if (!shop) return false;
    const was = load();
    const key = customerKey(dek);
    if (was && was.shop === shop && was.key.equals(key)) return true;
    held = { shop, key };
    looked = true;
    try {
      const sealed = deps.seal(key.toString('base64'));
      if (sealed) { deps.write(JSON.stringify({ shop, key: Buffer.from(sealed).toString('base64') })); return true; }
    } catch (e) { /* not kept */ }
    try { deps.remove(); } catch (e) { /* another shop's is never answered with: the shop is compared */ }
    return true;
  }
  /** Signed out, reset, or another shop's book. */
  function forget() {
    held = null; looked = true;
    try { deps.remove(); return true; } catch (e) { return false; }
  }
  /** → this job's code in that shop, or '' when this computer hasn't its key. */
  function code(url, shopId, id) {
    const h = load();
    return h && h.shop === shopOf(url, shopId) ? codeFor(h.key, id) : '';
  }
  return { open, forget, code };
}

module.exports = { LABEL, customerKey, codeFor, createCustomerCodes };
