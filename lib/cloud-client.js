'use strict';

/**
 * Khayt Cloud client (main-process). Composes the tested lib/sync-crypto (E2E
 * encryption) + lib/cloud-backend (blob-first sync protocol) over a real HTTPS
 * transport, so main.js can expose register / push / pull / health to the
 * renderer via IPC. Node-only (uses Node crypto + fetch) — never loaded in the
 * renderer.
 *
 * The store is encrypted/decrypted HERE with a Data Encryption Key the caller
 * holds (derived from the sync passphrase via sync-crypto). The server only ever
 * sees opaque ciphertext.
 */
const sc = require('./sync-crypto');
const { createCloudBackend } = require('./cloud-backend');
const { createViewCache } = require('./cloud-view-cache');
const { createRevisionMemory } = require('./cloud-revision-memory');
const { validateBaseUrl } = require('./base-url.js');
const quoteFormEmbed = require('./quote-form-embed.js');
const customerRecordsSend = require('./customer-records-send.js');
const quoteFormIntake = require('./quote-form-intake.js');

/**
 * Encode one URL path segment. Every id/token/shopId below is interpolated into
 * a REST path; without this an opaque value carrying "/", "..", "?" or "#" —
 * from a synced/imported record or a crafted renderer call — could alter which
 * endpoint the request hits. encodeURIComponent is a no-op for the alphanumeric
 * ids these normally are, and neutralises the rest. (email and the billing query
 * param were already encoded; this makes the whole surface consistent.)
 */
function seg(v) { return encodeURIComponent(String(v == null ? '' : v)); }

/**
 * Validate a cloud server URL before anything is sent to it.
 *
 * The base URL is a user setting (self-hosting is supported) that arrives from
 * the renderer unchecked and is concatenated straight into fetch — and the very
 * first thing sent to it is an email and password. The printer path in this
 * codebase is carefully guarded; this one was not guarded at all.
 *
 * Plain http is allowed ONLY for loopback and RFC1918, where a shop running its
 * own server on the bench is a real case. Over the public internet it would put
 * shop credentials on the wire in clear text, so https is required there.
 *
 * Returns the normalised origin+path, or throws with a reason worth showing.
 */
function validateCloudBaseUrl(raw) {
  // THE RULE IS IN `lib/base-url.js` NOW, because the AI base URL needs the
  // same one and did not have it — it concatenated whatever was typed into a
  // fetch carrying an API key. The wording here is unchanged and asserted by
  // `test/cloud-url-guard.test.js`, which is how this lift is known to have
  // changed nothing: a shop reads these sentences.
  try {
    return validateBaseUrl(raw, { what: 'server address', secret: 'password' });
  } catch (e) {
    // One message this owns: a metadata address is specifically not a KHAYT
    // server, which the shared rule cannot know.
    if (/is not allowed$/.test(e.message)) throw new Error('That address is not a Khayt server');
    throw e;
  }
}

/**
 * How long a health probe may take before we call it dead.
 *
 * The general timeout is 30s, which is right for a sync carrying a whole shop's
 * data and badly wrong for a one-line GET: a user whose network cannot reach the
 * server sat on "Connecting…" for half a minute with nothing on screen, which
 * reads as a frozen app rather than a failure. A server that cannot answer
 * /v1/health in eight seconds is not going to sync either.
 */
const HEALTH_TIMEOUT_MS = 8000;
const DEFAULT_TIMEOUT_MS = 30000;

/**
 * Build a fetch-based transport for {baseUrl, token} matching cloud-backend's contract.
 *
 * `opts.deltaCapable` adds `X-Delta-Capable: 1`, which is how this device tells
 * the server it can fold a `base + deltas` reply. The server will not give a shop
 * a delta chain at all unless every credential that reads its store has said so —
 * absence means blob-only, because an old build sends nothing and "unknown" has to
 * fail closed. See KHAYT-CLOUD-DELTA-SYNC.md §4.
 *
 * It is off by default and set in ONE place (backendFor), from whether the delta
 * engine actually loaded — not from a version constant. A build whose `require`
 * of the engine failed cannot fold a chain, and must not claim it can; claiming
 * it wrongly is what would let a chain exist that this device then flattens.
 */
/* The "make no internet calls" switch (P8 PR 3): main hands in its gate
 * (lib/main/outbound-fetch.js), and every request this client makes asks it
 * first. Unset (tests, a caller outside main) means no gate, as before. */
let outboundGate = null;
function setOutboundGate(fn) { outboundGate = typeof fn === 'function' ? fn : null; }
/* Which purpose a request is. Every cloud request is `cloud`, except the
 * routes that serve the shop's ONLINE STORE (Turki, Nov 22 round 2: a
 * purpose of its own, "Online store", kept or blocked by name): publishing
 * the storefront catalogue (which the Salla, Zid and Medusa feeds import),
 * reading it back, the delivery date a storefront quotes from, and the store's
 * own figures. Kept alone while offline, they go without keeping the cloud;
 * keeping the cloud does not send them. */
const askGate = async (url, purpose = 'cloud') => {
  // Named literally, so the ratchet (test/outbound-ratchet.test.js) can see
  // which purposes this file asks for.
  if (outboundGate) {
    if (purpose === 'storefront') return outboundGate('storefront', url);
    // The network-switch route's GET: the one call an offline computer keeps
    // when the switch came through Khayt Cloud (lib/outbound.js switch-sync).
    if (purpose === 'switch-sync') return outboundGate('switch-sync', url);
    return outboundGate('cloud', url);
  }
  // Inside Electron's main process there must be a gate: a stray
  // setOutboundGate(null), or a fresh module instance, fails CLOSED there
  // rather than un-gating every cloud request (review of #2628). Tests and
  // scripts outside Electron run as before.
  if (typeof process !== 'undefined' && process.type === 'browser') {
    const e = new Error(`outbound blocked: ${purpose} (no gate)`); e.code = 'outbound.blocked'; e.purpose = purpose; e.reason = 'settings-unknown';
    throw e;
  }
  return undefined;
};

const STOREFRONT = Object.freeze({ purpose: 'storefront' });
function httpTransport(baseUrl, token, opts = {}) {
  const base = validateCloudBaseUrl(baseUrl);
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
    ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  return async ({ method, path, body, headers }) => {
    await askGate(base + path, opts.purpose === 'storefront' || opts.purpose === 'switch-sync' ? opts.purpose : 'cloud');
    // A multipart body (a report with a picture) is sent as it is, and fetch writes
    // its own content-type with the boundary; anything else is JSON.
    const multipart = typeof FormData !== 'undefined' && body instanceof FormData;
    // outbound: cloud (askGate above; every cloudClient call comes through here; the storefront routes ask 'storefront')
    const res = await fetch(base + path, {
      method,
      // Never let a login POST be bounced to another host — the same rule the
      // printer poller already applies.
      redirect: 'manual',
      headers: {
        ...(multipart ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(opts.deltaCapable ? { 'x-delta-capable': '1' } : {}),
        ...(opts.tieStamp ? { 'x-tie-stamp': '1' } : {}),
        ...(opts.headers || {}),
        ...(headers || {}),
      },
      body: multipart ? body : (body ? JSON.stringify(body) : undefined),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 300 && res.status < 400) throw new Error('Server redirected the request — refusing to follow');
    let data = null;
    try { data = await res.json(); } catch { /* 204 / non-JSON */ }
    // Retry-After rides along for the callers that honour a 429 (customer records).
    const retryAfter = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
    // A version for a conditional write (the keyset's If-Match), when the server gives one.
    const etag = res.headers && typeof res.headers.get === 'function' ? res.headers.get('etag') : null;
    return { status: res.status, body: data, retryAfter, etag };
  };
}

/**
 * GET /v1/health, with WHY it failed.
 *
 * "Server not reachable" was the only thing the app could say, and it covers
 * three different problems the user has to fix in three different places: a
 * network that swallows the request, an address that answers but is not a Khayt
 * server, and an address that is not a URL at all. Naming which one it is turns
 * a support thread into a self-service fix.
 *
 * @returns {{ok: boolean, reason: 'ok'|'timeout'|'unreachable'|'http'|'bad-url',
 *            status?: number, timeoutMs?: number, detail?: string}}
 */
async function healthDetail(baseUrl, opts = {}) {
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
    ? opts.timeoutMs : HEALTH_TIMEOUT_MS;
  let call;
  try {
    call = httpTransport(baseUrl, null, { timeoutMs });
  } catch (e) {
    return { ok: false, reason: 'bad-url', detail: String((e && e.message) || e) };
  }
  try {
    const r = await call({ method: 'GET', path: '/v1/health' });
    if (r.status === 200 && r.body && r.body.ok) return { ok: true, reason: 'ok' };
    return { ok: false, reason: 'http', status: r.status };
  } catch (e) {
    // AbortSignal.timeout rejects with TimeoutError; older runtimes use AbortError.
    const name = (e && e.name) || '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      return { ok: false, reason: 'timeout', timeoutMs };
    }
    return { ok: false, reason: 'unreachable', detail: String((e && e.message) || e) };
  }
}

/** GET /v1/health → boolean. Kept for callers that only need yes/no. */
async function health(baseUrl) {
  return (await healthDetail(baseUrl)).ok;
}

/** POST /v1/register → { shopId, token }. Throws with a useful message on failure. */
async function register(baseUrl, registerSecret) {
  const r = await httpTransport(baseUrl, null)({
    method: 'POST', path: '/v1/register', body: registerSecret ? { registerSecret } : {},
  });
  if (r.status !== 200 || !r.body || !r.body.shopId) {
    const detail = r.body && r.body.error ? `: ${r.body.error}` : '';
    throw new Error(`register failed (HTTP ${r.status})${detail}`);
  }
  return { shopId: r.body.shopId, token: r.body.token };
}

/** POST /v1/signup → { accountId, shopId, token }. Creates an account + its shop. */
async function signup(baseUrl, { email, password, registerSecret } = {}) {
  const body = { email, password };
  if (registerSecret) body.registerSecret = registerSecret;
  const r = await httpTransport(baseUrl, null)({ method: 'POST', path: '/v1/signup', body });
  if (r.status !== 200 || !r.body || !r.body.shopId) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(detail);
  }
  return {
    accountId: r.body.accountId, shopId: r.body.shopId, token: r.body.token,
    // BOTH email facts, because they mean different things and the caller has to
    // tell them apart. emailFailed is "we tried and the provider refused";
    // emailConfigured:false is "this server has no mail set up at all". Only
    // emailFailed was carried, so a self-hosted server with no SMTP reported
    // neither — and the app opened a dialog asking for a code that was never
    // sent and could never arrive. The reset flow already distinguishes them;
    // sign-up could not, because the field was dropped here.
    emailConfigured: r.body.emailConfigured !== false,
    emailFailed: !!(r.body && r.body.emailFailed),
  };
}

/**
 * POST /v1/login → { shopId, token, keyset|null, role, verified }. null on 401.
 *
 * `verified` has to be carried through. The server sends it, this parser used
 * to drop it, and settings.js writes `verified: !!lr.verified` — so every login
 * recorded the account as UNVERIFIED and the cloud panel showed "⚠ Email not
 * verified" to shops that had verified months ago. Chasing that warning leads
 * to the Verify button, which asks the server, is told alreadyVerified, and
 * silently corrects the flag — so the bug looked like it fixed itself and came
 * back on the next device. A field the server sends and the client discards
 * reads as a server bug from the outside; it was never on the wire.
 */
async function login(baseUrl, { email, password } = {}) {
  const r = await httpTransport(baseUrl, null)({ method: 'POST', path: '/v1/login', body: { email, password } });
  if (r.status === 401) return null;
  if (r.status !== 200 || !r.body || !r.body.shopId) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(detail);
  }
  return {
    shopId: r.body.shopId, token: r.body.token, keyset: r.body.keyset || null,
    role: r.body.role || 'owner',
    // Absent means unknown, and unknown must not read as verified: an older
    // server that does not send it should leave the shop with the banner and a
    // button, not with a silent claim it is verified.
    verified: r.body.verified === true,
  };
}

/** POST /v1/accept-invite → { shopId, token, role, keyset|null }. Joins a team via invite code. */
async function acceptInvite(baseUrl, { email, password, code } = {}) {
  const r = await httpTransport(baseUrl, null)({ method: 'POST', path: '/v1/accept-invite', body: { email, password, code } });
  if (r.status !== 200 || !r.body || !r.body.shopId) {
    throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  }
  return { accountId: r.body.accountId, shopId: r.body.shopId, token: r.body.token, role: r.body.role || 'operator', keyset: r.body.keyset || null };
}

/** Invite a team member by email + role. */
async function inviteMember(baseUrl, shopId, token, email, role) {
  const r = await httpTransport(baseUrl, token)({ method: 'POST', path: `/v1/shops/${seg(shopId)}/members/invite`, body: { email, role } });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return { ok: true, emailConfigured: !!(r.body && r.body.emailConfigured) };
}

/** List shop members (email, role, verified). */
async function listMembers(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/members` });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return (r.body && r.body.members) || [];
}

/**
 * The shop's own name for its public URLs, or null if it has never claimed one.
 *
 * The shop id keeps working either way — a name is an extra address, not a
 * replacement — so nothing already published breaks by setting one.
 */
async function getShopSlug(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/slug` });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return { slug: (r.body && r.body.slug) || null, graceDays: (r.body && r.body.graceDays) || 90 };
}

/** Claim or change it. The server validates; its message is the one worth showing. */
async function setShopSlug(baseUrl, shopId, token, slug) {
  const r = await httpTransport(baseUrl, token)({ method: 'PUT', path: `/v1/shops/${seg(shopId)}/slug`, body: { slug } });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return { slug: r.body && r.body.slug };
}

/**
 * The shop's payment link (Cloud #155): one https link from the shop's own
 * payment provider. The customer page shows Pay deposit, Pay balance or Pay
 * beside it, with `{amount}` in the link replaced by what is due.
 * GET answers `{url, label?, updatedAt?}` or no url when none is set; PUT
 * takes `{url, label?}` (owner or manager); DELETE removes it. The server
 * owns the rules (https only, 500 / 40 characters), so its `error` is the
 * message worth showing.
 */
async function getPayLink(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/payment-link` });
  if (r.status === 404) return { url: null, label: null };
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  const b = r.body || {};
  return { url: (typeof b.url === 'string' && b.url) || null, label: (typeof b.label === 'string' && b.label) || null,
    updatedAt: b.updatedAt || null };
}

async function setPayLink(baseUrl, shopId, token, url, label) {
  const body = { url: String(url || '').trim() };
  const l = String(label || '').trim();
  if (l) body.label = l;
  const r = await httpTransport(baseUrl, token)({ method: 'PUT', path: `/v1/shops/${seg(shopId)}/payment-link`, body });
  if (r.status < 200 || r.status >= 300) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  const b = r.body || {};
  return { url: b.url || body.url, label: (b.label !== undefined ? b.label : body.label) || null };
}

/**
 * Whether the shop's orders appear in a customer's cross-shop portal beside
 * other Khayt shops (Cloud "portal crossShop"). On unless the shop turned it
 * off. Any member may read it; owner or manager may change it (403 "role").
 */
async function getPortalSettings(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/portal-settings` });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  const b = r.body || {};
  return { crossShop: b.crossShop !== false, updatedAt: b.updatedAt || null };
}

async function setPortalSettings(baseUrl, shopId, token, crossShop) {
  const r = await httpTransport(baseUrl, token)({ method: 'PUT', path: `/v1/shops/${seg(shopId)}/portal-settings`,
    body: { crossShop: !!crossShop } });
  if (r.status === 403) {
    const e = new Error((r.body && r.body.error) || 'role');
    e.reason = (r.body && r.body.reason) || 'role';
    throw e;
  }
  if (r.status < 200 || r.status >= 300) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  const b = r.body || {};
  return { crossShop: b.crossShop !== undefined ? b.crossShop !== false : !!crossShop, updatedAt: b.updatedAt || null };
}

async function deletePayLink(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'DELETE', path: `/v1/shops/${seg(shopId)}/payment-link` });
  if ((r.status < 200 || r.status >= 300) && r.status !== 404) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return { ok: true };
}

// ── Export and delete the shop (khayt-cloud #267/#268; the account area #272). Each answers
// { status, body } and never throws for a refusal: lib/cloud-shop-deletion.js reads the answer
// (refusalKey, fromStatus), as the Mac and the phone read the same vectors.

/** GET /v1/account/export: what Khayt Cloud holds for the shop (owner) or the account (member). Plain
 *  JSON, NOT encrypted, with buyers' emails: the caller writes it where the person chose and never logs
 *  or caches it. */
async function exportAccount(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token, { timeoutMs: 60000 })({ method: 'GET', path: `/v1/account/export?shopId=${seg(shopId)}` });
  return { status: r.status, body: r.body };
}
/** POST /v1/account/delete-shop: ask for the shop to be deleted in 14 days (owner, with the password
 *  and the shop's name twice). */
async function requestShopDeletion(baseUrl, shopId, token, { password, shopName, confirmShopName } = {}) {
  const r = await httpTransport(baseUrl, token)({ method: 'POST', path: '/v1/account/delete-shop',
    body: { shopId, password: String(password || ''), shopName: String(shopName || ''), confirmShopName: String(confirmShopName || '') } });
  return { status: r.status, body: r.body };
}
/** GET /v1/account/delete-shop: { pending:false } or { pending:true, shopName, requestedAt, deleteAfter, canCancel }. */
async function shopDeletionStatus(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/account/delete-shop?shopId=${seg(shopId)}` });
  return { status: r.status, body: r.body };
}
/** DELETE /v1/account/delete-shop: cancel a waiting deletion (owner). */
async function cancelShopDeletion(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'DELETE', path: `/v1/account/delete-shop?shopId=${seg(shopId)}` });
  return { status: r.status, body: r.body };
}

/**
 * The owner's "Can watch cameras" switch for one member (khayt-cloud #295/#296):
 * PUT …/members/{email}/cameras `{ allowed }`, a JSON boolean. A refusal is an
 * answer, not a throw: `{ status, body }`, read by lib/member-cameras.js `answer`.
 */
async function setMemberCameras(baseUrl, shopId, token, email, allowed) {
  if (typeof allowed !== 'boolean') throw new Error('allowed must be true or false');
  const r = await httpTransport(baseUrl, token)({ method: 'PUT', path: `/v1/shops/${seg(shopId)}/members/${encodeURIComponent(email)}/cameras`, body: { allowed } });
  return { status: r.status, body: r.body };
}

/** Remove a member by email (owner can't be removed). */
async function removeMember(baseUrl, shopId, token, email) {
  const r = await httpTransport(baseUrl, token)({ method: 'DELETE', path: `/v1/shops/${seg(shopId)}/members/${encodeURIComponent(email)}` });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return { ok: true };
}

// ── The quote form for a shop's own store (khayt-cloud #144). Answers are read
// by lib/quote-form-embed.js `answer`, as the Mac's QuoteFormEmbed.swift reads
// them: `{ state }` or `{ failure: { code, … } }`, never a throw for a refusal.

/** GET /embed: any member may read it. */
async function getEmbed(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/embed` });
  return quoteFormEmbed.answer(r.status, r.body);
}

/** PUT /embed `{ enabled, origins }`: owner or manager. The origins are checked by the caller first. */
async function putEmbed(baseUrl, shopId, token, enabled, origins) {
  const r = await httpTransport(baseUrl, token)({ method: 'PUT', path: `/v1/shops/${seg(shopId)}/embed`,
    body: { enabled: !!enabled, origins: Array.isArray(origins) ? origins : [] } });
  return quoteFormEmbed.answer(r.status, r.body);
}

/** PUT /embed/footer `{ hideFooter }`: hiding "Quotes by Khayt" needs a plan with quoteFormBranding (402). */
async function putEmbedFooter(baseUrl, shopId, token, hide) {
  const r = await httpTransport(baseUrl, token)({ method: 'PUT', path: `/v1/shops/${seg(shopId)}/embed/footer`,
    body: { hideFooter: !!hide } });
  return quoteFormEmbed.answer(r.status, r.body, { footer: true });
}

/**
 * Customer records (khayt-cloud "Customer records"): PUT the whole set, or
 * DELETE it with `body` null. `byPerson` only for a person's press of the
 * switch (lib/customer-records-send.js `request`). Storefront data, so it asks
 * the outbound gate as 'storefront', like the catalogue.
 */
async function sendCustomers(baseUrl, shopId, token, body, byPerson) {
  const q = customerRecordsSend.request(body, !!byPerson);
  const r = await httpTransport(baseUrl, token, STOREFRONT)({ method: q.method, path: `/v1/shops/${seg(shopId)}${q.tail}`, body: q.body || undefined });
  return customerRecordsSend.answer(q.method, r.status, r.body, r.retryAfter);
}

/** Publish (or replace) the public storefront catalog. payload=null unpublishes. */
async function putCatalog(baseUrl, shopId, token, payload) {
  const r = await httpTransport(baseUrl, token, STOREFRONT)({ method: 'PUT', path: `/v1/shops/${seg(shopId)}/catalog`, body: { catalog: payload } });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return { ok: true, published: !!(r.body && r.body.published) };
}

/** GET the public storefront catalog → { catalog, updatedAt } | null (404). */
async function getCatalog(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token, STOREFRONT)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/catalog` });
  if (r.status === 404) return null;
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return { catalog: (r.body && r.body.catalog) || null, updatedAt: r.body && r.body.updatedAt };
}

/** GET the public review summary → { count, avg, recent } | null. */
async function getReviewSummary(baseUrl, shopId) {
  const r = await httpTransport(baseUrl, null)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/reviews` });
  if (r.status !== 200) return null;
  return r.body || null;
}

/**
 * GET /v1/shops/{id}/reviews/all → the shop's own reviews, with ids.
 *
 * The public summary returns at most ten recent COMMENTS and no ids, so a shop
 * could see an average fall and not what was dragging it down. Owner-only on the
 * server; the token is what proves it.
 */
async function listReviews(baseUrl, shopId, token, limit = 50) {
  const r = await httpTransport(baseUrl, token)({
    method: 'GET', path: `/v1/shops/${seg(shopId)}/reviews/all?limit=${encodeURIComponent(limit)}`,
  });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return (r.body && r.body.reviews) || [];
}

/** DELETE /v1/shops/{id}/reviews/{reviewId}. Owner-only on the server. */
async function deleteReview(baseUrl, shopId, token, reviewId) {
  const r = await httpTransport(baseUrl, token)({
    method: 'DELETE', path: `/v1/shops/${seg(shopId)}/reviews/${seg(String(reviewId))}`,
  });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return true;
}

/**
 * GET /v1/shops/{id}/whatsapp-webhook → `{ status, hook }`.
 *
 * Whether Meta's delivery reports reach the cloud for this shop. The status
 * is returned rather than thrown on: a 403 is a staff sign-in, which may still
 * read the reports (the Mac's `WhatsAppReports.refreshWhatsAppHook`).
 */
async function getWhatsappHook(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/whatsapp-webhook` });
  return { status: r.status, hook: r.status === 200 && r.body && typeof r.body === 'object' ? r.body : null };
}

/**
 * GET /v1/shops/{id}/whatsapp-statuses?since=N → `{ status, items, nextSince }`.
 * One page (up to 500) of Meta's reports after `since`, which the caller keeps.
 */
async function listWhatsappStatuses(baseUrl, shopId, token, since) {
  const q = Number.isSafeInteger(since) ? `?since=${since}` : '';
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/whatsapp-statuses${q}` });
  const ok = r.status === 200 && r.body && typeof r.body === 'object';
  return {
    status: r.status,
    items: ok && Array.isArray(r.body.items) ? r.body.items : [],
    nextSince: ok && r.body.nextSince != null ? r.body.nextSince : null,
  };
}

/** POST /v1/request-reset → { ok, emailConfigured }. Always resolves (no leak). */
async function requestReset(baseUrl, { email } = {}) {
  const r = await httpTransport(baseUrl, null)({ method: 'POST', path: '/v1/request-reset', body: { email } });
  if (r.status !== 200) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(detail);
  }
  return {
    ok: true,
    emailConfigured: !!(r.body && r.body.emailConfigured),
    emailFailed: !!(r.body && r.body.emailFailed),
  };
}

/** POST /v1/reset-password → { ok } | throws with the server message (e.g. bad code). */
async function resetPassword(baseUrl, { email, code, newPassword } = {}) {
  const r = await httpTransport(baseUrl, null)({ method: 'POST', path: '/v1/reset-password', body: { email, code, newPassword } });
  if (r.status !== 200) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(detail);
  }
  return { ok: true };
}

/** POST /v1/request-verify → { ok, alreadyVerified, emailConfigured }. */
async function requestVerify(baseUrl, { email } = {}) {
  const r = await httpTransport(baseUrl, null)({ method: 'POST', path: '/v1/request-verify', body: { email } });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  // `sender` is passed through when the server names the address it sends from,
  // so the modal can tell the user what to look for in a spam folder. Servers
  // that do not report it simply leave the hint generic.
  // `emailFailed` is the server saying it tried and the provider turned the
  // message away — NOT "was it sent", which /v1/request-reset deliberately will
  // not answer for an address it has not confirmed exists. Absent on an older
  // server, which reads as false: no worse than before it was reported.
  return {
    ok: true,
    alreadyVerified: !!(r.body && r.body.alreadyVerified),
    emailConfigured: !!(r.body && r.body.emailConfigured),
    emailFailed: !!(r.body && r.body.emailFailed),
    sender: (r.body && (r.body.sender || r.body.fromEmail)) || null,
  };
}

/** POST /v1/verify-email → { ok, verified } | throws (bad/expired code). */
async function verifyEmail(baseUrl, { email, code } = {}) {
  const r = await httpTransport(baseUrl, null)({ method: 'POST', path: '/v1/verify-email', body: { email, code } });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return { ok: true, verified: true };
}

/** PUT the (encrypted) keyset for a shop. */
async function putKeyset(baseUrl, shopId, token, keyset, { ifMatch } = {}) {
  // Conditional when a version is known (getKeysetVersioned): the server refuses with 412 if the
  // keyset changed since it was read, instead of the last writer silently dropping the other's slot.
  const headers = (typeof ifMatch === 'string' && ifMatch) ? { 'if-match': `"${ifMatch}"` } : undefined;
  const r = await httpTransport(baseUrl, token)({
    method: 'PUT', path: `/v1/shops/${seg(shopId)}/keyset`, body: { keyset }, headers,
  });
  if (r.status !== 200) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    const err = new Error(`save keyset failed: ${detail}`);
    err.status = r.status;
    throw err;
  }
  return { ok: true };
}

/**
 * The keyset and its VERSION, for a conditional write: the ETag, else the body's updatedAt (the
 * server's choice, khayt-cloud keyset If-Match). version is null from a server that gives neither,
 * and the write is then unconditional, as before: a capability check, not a requirement.
 * → { keyset: object|null, version: string|null }.
 */
async function getKeysetVersioned(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/keyset` });
  if (r.status === 204) return { keyset: null, version: null };
  if (r.status !== 200 || !r.body) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    const err = new Error(`get keyset failed: ${detail}`);
    err.status = r.status;
    throw err;
  }
  return { keyset: r.body.keyset || null, version: keysetVersionOf(r) };
}

/**
 * The version a keyset answer carries, for If-Match: the ETag (W/ and quotes dropped), else the
 * body's `version` (khayt-cloud #258), else its `updatedAt` / `updated_at`. null when none: the
 * write is then unconditional, as against a server that has no conditional keyset write.
 */
function keysetVersionOf(r) {
  const tag = r && typeof r.etag === 'string' ? r.etag.replace(/^W\//, '').replace(/^"|"$/g, '') : '';
  if (tag) return tag;
  const b = (r && r.body) || {};
  for (const v of [b.version, b.updatedAt, b.updated_at]) {
    if ((typeof v === 'string' && v) || (typeof v === 'number' && Number.isFinite(v))) return String(v);
  }
  return null;
}

/** GET the (encrypted) keyset for a shop → keyset | null (204). */
async function getKeyset(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/keyset` });
  if (r.status === 204) return null;
  if (r.status !== 200 || !r.body) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(`get keyset failed: ${detail}`);
  }
  return r.body.keyset || null;
}

/* ── Organisations (multi-shop) ───────────────────────────────────────────────
 *
 * See docs/KHAYT-3.0-ORG-DATA-KEY.md. Every call authenticates AS A SHOP, using
 * that shop's own token, and reaches the org from there — so no token for another
 * shop ever leaves this device. What travels is the org key already wrapped by
 * the org passphrase and an org recovery key; the server cannot open it.
 */

/** The org this shop belongs to → { orgId, keyset } | null (204). */
async function getOrg(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/org` });
  if (r.status === 204) return null;
  if (r.status !== 200 || !r.body) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(`get organisation failed: ${detail}`);
  }
  return { orgId: r.body.orgId, keyset: r.body.keyset || null };
}

/** Create the org, or re-wrap its key after an org passphrase change. */
async function putOrg(baseUrl, shopId, token, orgId, keyset) {
  const r = await httpTransport(baseUrl, token)({
    method: 'PUT', path: `/v1/shops/${seg(shopId)}/org`, body: { orgId, keyset },
  });
  if (r.status !== 200) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(`save organisation failed: ${detail}`);
  }
  return { ok: true, orgId: r.body && r.body.orgId };
}

/** Leave the org. Membership only — this shop's own keyset and store are untouched. */
async function leaveOrgRemote(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'DELETE', path: `/v1/shops/${seg(shopId)}/org` });
  if (r.status !== 200) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(`leave organisation failed: ${detail}`);
  }
  return { ok: true };
}

/** Mint a join code for another branch → { code, expiresInSeconds }. */
async function createOrgInvite(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'POST', path: `/v1/shops/${seg(shopId)}/org/invite`, body: {} });
  if (r.status !== 200 || !r.body) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(`create join code failed: ${detail}`);
  }
  return { code: r.body.code, expiresInSeconds: r.body.expiresInSeconds };
}

/** Redeem a join code → { orgId, keyset }. This shop authenticates as itself. */
async function joinOrgRemote(baseUrl, shopId, token, code) {
  const r = await httpTransport(baseUrl, token)({
    method: 'POST', path: `/v1/shops/${seg(shopId)}/org/join`, body: { code },
  });
  if (r.status !== 200 || !r.body) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(`join organisation failed: ${detail}`);
  }
  return { orgId: r.body.orgId, keyset: r.body.keyset || null };
}

/** Every member branch's wrapped keyset → [{ shopId, keyset }]. Owner only.
 *  Opaque without the org passphrase, which never reaches the server. */
async function getOrgKeysets(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/org/keysets` });
  if (r.status !== 200 || !r.body) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(`read branch keys failed: ${detail}`);
  }
  return Array.isArray(r.body.keysets) ? r.body.keysets : [];
}

/**
 * One branch's encrypted store → { rev, ciphertext } | null (204).
 *
 * Reached as THIS shop, not as the branch: a token is bound to one shop, so the
 * ordinary /v1/shops/{branch}/store returns 401 for a sibling. The server checks
 * the branch is in the same org and hands back ciphertext this device then opens
 * with the org key.
 */
async function getBranchStore(baseUrl, shopId, token, branchId) {
  // Capability is announced here for the same reason it is on the sync backend:
  // this route reads a store, so the server records what this device does with
  // one. Omitting it would mark HQ blob-only and — because the gate spans org
  // siblings — quietly deny every branch in the org a delta chain.
  const r = await httpTransport(baseUrl, token, { deltaCapable: !!deltaEngine, tieStamp: tieStampCapable() })({
    method: 'GET', path: `/v1/shops/${seg(shopId)}/org/branches/${seg(branchId)}/store`,
  });
  if (r.status === 204) return null;
  if (r.status !== 200 || !r.body) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(`read branch failed: ${detail}`);
  }
  return { rev: r.body.rev, ciphertext: r.body.ciphertext, deltas: r.body.deltas };
}

/**
 * Open a branch blob from getBranchStore with the org key: decrypt the base, then
 * fold the chain that sits on it.
 *
 * Dropping `deltas` here would not corrupt anything — this route is read-only —
 * but it would show the org roll-up a branch store missing its newest edits, with
 * nothing anywhere saying so. That is the same silent lie the whole delta design
 * is arranged to prevent, just in a quieter place, so this refuses rather than
 * guesses when it cannot fold.
 */
function decryptBranchStore(blob, dek) {
  const store = sc.decryptStore(blob.ciphertext, dek); // throws on wrong key / tamper
  const deltas = blob && blob.deltas;
  if (!Array.isArray(deltas) || !deltas.length) return store;
  if (!deltaEngine || typeof deltaEngine.applyDeltas !== 'function') {
    throw new Error('branch returned deltas but no sync engine is available to fold them');
  }
  for (const d of deltas) {
    deltaEngine.applyDeltas(store, sc.decryptStore(d.ciphertext, dek), { appendOnly: [] });
  }
  return store;
}

/** The branches in this shop's org, by shop id. Names live in each branch's own
 *  encrypted store, which the server cannot read. */
async function listOrgMembers(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/org/members` });
  if (r.status !== 200 || !r.body) {
    const detail = r.body && r.body.error ? r.body.error : `HTTP ${r.status}`;
    throw new Error(`list branches failed: ${detail}`);
  }
  return Array.isArray(r.body.members) ? r.body.members : [];
}

/** The `due` a publish may carry (lib/portal-refresh.js dueFor), or null: anything else is dropped,
 *  never sent half-formed. */
function cleanDue(due) {
  if (!due || typeof due !== 'object') return null;
  const kind = String(due.kind || '');
  if (!['deposit', 'balance', 'total'].includes(kind)) return null;
  // 1e12 minor units is ten billion riyals: anything above is a fault, and `due` is dropped
  // rather than the publish refused.
  if (!(Number.isSafeInteger(due.minor) && due.minor > 0 && due.minor <= 1e12)) return null;
  if (!/^[A-Z]{3}$/.test(String(due.code || ''))) return null;
  return { kind, minor: due.minor, code: due.code };
}

/** Publish an owner-curated (plaintext) portal item under a public token.
 *  customerEmail (optional) links the item to a customer's portal account.
 *  due (optional): what the customer is asked to pay, `{ kind, minor, code }` — TOP-LEVEL beside
 *  customerEmail, never inside the public payload (payments design rev 3). */
async function publishPortal(baseUrl, shopId, token, pubToken, kind, payload, customerEmail, intakeId, due) {
  const body = { kind, payload };
  if (customerEmail) body.customerEmail = customerEmail;
  const cleanedDue = cleanDue(due);
  if (cleanedDue) body.due = cleanedDue;
  // The quote-form request this job came from (Cloud #157): top level beside
  // payload, never inside it — the cloud uses it to email the customer their
  // /p link once. Absent on a job that did not come in through the form.
  if (intakeId) body.intakeId = String(intakeId);
  const r = await httpTransport(baseUrl, token)({
    method: 'PUT', path: `/v1/shops/${seg(shopId)}/published/${seg(pubToken)}`, body,
  });
  // The HTTP status rides on the error: a refusal (4xx) is retried differently from a network fault.
  if (r.status !== 200) throw Object.assign(new Error((r.body && r.body.error) || `HTTP ${r.status}`), { status: r.status });
  return { ok: true };
}

/** Remove a published portal item. → `held`: what the customer did on it (action, payment), which went with it and
 *  is told only here; absent when they did nothing. */
async function unpublishPortal(baseUrl, shopId, token, pubToken) {
  const r = await httpTransport(baseUrl, token)({ method: 'DELETE', path: `/v1/shops/${seg(shopId)}/published/${seg(pubToken)}` });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  const b = r.body && typeof r.body === 'object' ? r.body : {};
  const out = { ok: true };
  if (b.held && typeof b.held === 'object' && !Array.isArray(b.held)) out.held = b.held;
  // Did THIS call take it down? With reason 'other-shop' the page is another account's and stays online. A server from
  // before the field says neither, and means what it always meant.
  if (typeof b.removed === 'boolean') out.removed = b.removed;
  if (typeof b.reason === 'string') out.reason = b.reason;
  return out;
}

/** List this shop's published items (+ any customer actions). */
async function listPublished(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/published` });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  // An answer without its list is a failed look, never "no pages": a job is deleted on what this says.
  if (!r.body || !Array.isArray(r.body.items)) throw new Error('The cloud answered without the list of pages.');
  return r.body.items;
}

/**
 * List inbound customer order requests for this shop. Announces X-Intake-File-Capable 4
 * (khayt-cloud #237): this app imports EVERY file of a several-file request (each by its id,
 * renderer/integrations.js takeIntakeAsQuote over lib/quote-form-intake.js fileMetas), so the
 * cloud may open several files per request once every importing device says so. The delete
 * keeps its own level (4 only after all the files are saved, else 3).
 */
async function listIntake(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token, { headers: { 'x-intake-file-capable': '4' } })({ method: 'GET', path: `/v1/shops/${seg(shopId)}/intake` });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return (r.body && r.body.items) || [];
}

/**
 * Delete an inbound request (after importing it). This also deletes a
 * quote-form request's kept model file, so the server refuses (409
 * `file-not-downloaded`) a client that does not say it handles those files.
 * The header is a level: 1 keeps STL/OBJ/3MF, 2 keeps G-code too, 3 keeps
 * STEP/STP as well (filed unmeasured; the cloud never prices them). This one
 * saves any file first on Import (`downloadIntakeFile`), whatever its
 * extension, and asks before Dismiss, so it sends 3.
 */
async function deleteIntake(baseUrl, shopId, token, id, level) {
  // 4 (khayt-cloud #237): this app has saved EVERY file of a several-file request. Sent only by the
  // import that downloaded them all (renderer/integrations.js takeIntakeAsQuote); every other
  // delete stays at 3, so a request whose second file was not saved is refused, not lost.
  const lvl = level === 4 ? '4' : '3';
  const r = await httpTransport(baseUrl, token, { headers: { 'x-intake-file-capable': lvl } })({ method: 'DELETE', path: `/v1/shops/${seg(shopId)}/intake/${seg(id)}` });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return { ok: true };
}

/**
 * Take a request to import it, so another of the shop's computers does not
 * import it too (POST /intake/{id}/claim, held ten minutes).
 *
 * → { ok: true } held by this computer; { ok: false, reason: 'claimed' }
 * another computer has it; { ok: false, reason: 'gone' } no longer waiting;
 * { ok: false, reason: 'no-route' } a Khayt Cloud from before claims, where
 * the caller goes on as it always did. Anything else throws.
 */
async function claimIntake(baseUrl, shopId, token, id, device) {
  const r = await httpTransport(baseUrl, token)({ method: 'POST', path: `/v1/shops/${seg(shopId)}/intake/${seg(id)}/claim`, body: { device } });
  if (r.status === 200) return { ok: true };
  if (r.status === 409 && r.body && r.body.reason === 'claimed') return { ok: false, reason: 'claimed' };
  if (r.status === 404 && r.body && r.body.reason === 'gone') return { ok: false, reason: 'gone' };
  // A server without the route answers its generic 404 (no `reason`).
  if (r.status === 404) return { ok: false, reason: 'no-route' };
  throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
}

/** Let go of a request this computer claimed (its import failed). */
async function releaseIntakeClaim(baseUrl, shopId, token, id, device) {
  const r = await httpTransport(baseUrl, token)({ method: 'DELETE', path: `/v1/shops/${seg(shopId)}/intake/${seg(id)}/claim?device=${encodeURIComponent(device)}` });
  if (r.status !== 200 && r.status !== 404) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return { ok: true };
}

/** The quote form keeps files of up to 32 MB; anything past twice that is refused unread. */
const INTAKE_FILE_MAX_BYTES = 64 * 1024 * 1024;

/**
 * The customer's model file kept with a quote-form request, checked against
 * what the request says it is (`payload.file`: { bytes, sha256 }).
 *
 * DELETE /intake/{id} deletes this file on the server, so a caller must hold
 * these bytes before it deletes the request. Only a 404 that says the file is
 * gone (`reason: "no-file"`, past its 14 days) comes back as `{ gone: true }`;
 * anything else — a short body, a wrong hash, a server without the route —
 * throws, so the request stays in the inbox.
 *
 * @returns {Promise<{gone: true} | {gone: false, bytes: Buffer}>}
 */
async function downloadIntakeFile(baseUrl, shopId, token, id, expect = {}) {
  // `expect.id`: which of a several-file request's files (khayt-cloud #237); without it the cloud
  // serves the first, as it always has.
  const which = typeof expect.id === 'string' && expect.id ? `?id=${encodeURIComponent(expect.id)}` : '';
  const base = validateCloudBaseUrl(baseUrl);
  await askGate(base);
  // outbound: cloud
  const res = await fetch(`${base}/v1/shops/${seg(shopId)}/intake/${seg(id)}/file${which}`, {
    method: 'GET',
    redirect: 'manual',
    headers: token ? { authorization: 'Bearer ' + token } : {},
    signal: AbortSignal.timeout(120000),
  });
  if (res.status >= 300 && res.status < 400) throw new Error('Server redirected the request — refusing to follow');
  if (res.status !== 200) {
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (res.status === 404 && data && data.reason === 'no-file') return { gone: true };
    throw new Error((data && data.error) || `HTTP ${res.status}`);
  }
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > INTAKE_FILE_MAX_BYTES) throw new Error('The model file is larger than Khayt accepts');
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > INTAKE_FILE_MAX_BYTES) throw new Error('The model file is larger than Khayt accepts');
  // The Mac's rule (lib/quote-form-intake.js `check`): the REQUEST's hash is
  // required — the header alone is the server vouching for itself — and the
  // header, when sent, must agree with it.
  const meta = {
    bytes: typeof expect.bytes === 'number' && Number.isFinite(expect.bytes) && expect.bytes >= 0 ? Math.trunc(expect.bytes) : -1,
    sha256: typeof expect.sha256 === 'string' ? expect.sha256 : '',
  };
  const got = { length: bytes.length, sha256: require('crypto').createHash('sha256').update(bytes).digest('hex') };
  const problem = quoteFormIntake.check(meta, got, res.headers.get('x-content-sha256'));
  if (problem && problem.code === 'no-checksum') throw new Error('The request does not say what the model file should be');
  if (problem && problem.code === 'size') throw new Error(`The model file arrived incomplete (${problem.got} of ${problem.expected} bytes)`);
  if (problem) throw new Error('The model file does not match what the customer sent');
  return { gone: false, bytes };
}

/**
 * GET a portal message thread for the owner's own screen (token = the order's
 * tracking token).
 *
 * This used to read the customer's own public route, `GET /v1/p/{token}/messages`,
 * with no credentials at all — which meant that route had to stay open to anyone
 * holding the portal link, because closing it would blank the owner's Messages
 * button. khayt-cloud #10 added the owner-authenticated equivalent below: same
 * thread, Bearer shop token, 404 if the token is not this shop's. Reading it here
 * is what lets the public route be gated on the customer's portal session, the
 * way its POST half already is.
 *
 * There is NO fallback to the public route any more. There was one, for the gap
 * between a desktop update and a cloud deploy, and it is gone because it undid
 * the point: a 404 meaning "not this shop's token" fell through to the public
 * read and returned the thread anyway. The desktop now has no path to
 * /v1/p/{token}/messages at all, which is what lets that route be closed.
 *
 * The Server URL is user-editable, so this can still meet a khayt-cloud too old
 * to have the route. That answers 404, and 404 is now reported — but reported as
 * the thing it actually is, because "HTTP 404" on a message thread reads as
 * "this order is gone" and sends someone looking in the wrong place entirely.
 */
async function portalMessages(baseUrl, shopId, token, authToken) {
  const r = await httpTransport(baseUrl, authToken)({
    method: 'GET', path: `/v1/shops/${seg(shopId)}/published/${seg(token)}/messages`,
  });
  if (r.status === 200) return (r.body && r.body.messages) || [];
  if (r.status === 404) {
    throw new Error('Could not read this conversation. Either the order is not on this '
      + 'Khayt Cloud server, or the server is older than this version of Khayt — update it and try again.');
  }
  throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
}

/** Owner reply to a portal thread (authenticated). */
async function portalReply(baseUrl, shopId, token, authToken, text) {
  const r = await httpTransport(baseUrl, authToken)({ method: 'POST', path: `/v1/shops/${seg(shopId)}/published/${seg(token)}/message`, body: { text } });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return r.body || {};
}

/** GET storefront analytics (views/carts/orders + top items) for this shop. */
async function storefrontStats(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token, STOREFRONT)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/sfstats` });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return r.body || { views: 0, carts: 0, orders: 0, items: [] };
}

/**
 * PUT /v1/shops/{id}/lead-time — publish when this shop could have a new order
 * ready, for a storefront to quote from. `null` withdraws it.
 *
 * Withdrawal matters as much as publishing: a shop that turns the setting off
 * must stop answering, not leave a frozen date on a public URL for ever.
 */
async function putLeadTime(baseUrl, shopId, token, leadTime) {
  const r = await httpTransport(baseUrl, token, STOREFRONT)({
    method: 'PUT', path: `/v1/shops/${seg(shopId)}/lead-time`, body: { leadTime: leadTime || null },
  });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return r.body || { ok: true };
}

/**
 * PUT /v1/shops/{id}/quote-sheet — the shop's pricing inputs (lib/quote-sheet.js
 * build), for its storefront to quote an upload with Khayt's own calculator.
 * `null` withdraws it. NOT public: Khayt Cloud serves it only to a holder of the
 * shop's token. Answers what happened, as the Mac's QuoteSheetPublisher does:
 * { ok: true } | { ok: false, reason: 'unauthorised' | 'read_only' | 'not_offered' | 'http', status }.
 */
async function putQuoteSheet(baseUrl, shopId, token, quoteSheet) {
  const r = await httpTransport(baseUrl, token, STOREFRONT)({
    method: 'PUT', path: `/v1/shops/${seg(shopId)}/quote-sheet`, body: { quoteSheet: quoteSheet || null },
  });
  if (r.status === 200 || r.status === 204) return { ok: true };
  if (r.status === 401) return { ok: false, reason: 'unauthorised', status: 401 };
  if (r.status === 403) return { ok: false, reason: 'read_only', status: 403 };
  if (r.status === 404) return { ok: false, reason: 'not_offered', status: 404 };
  return { ok: false, reason: 'http', status: r.status };
}

/** GET /v1/billing/me → the shop's plan + limits (or { billingEnabled:false }). */
/**
 * The owner's weekly email from Khayt Cloud (`/v1/shops/{id}/digest`): the
 * owner's choice, the cloud's own switch (`serverEnabled` false means nothing
 * is sent yet, whatever the choice), and the Sunday the last one covered. The
 * Mac's CloudCheckout.digest / setDigest, on the same route.
 */
function readDigest(r) {
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  const b = r.body || {};
  if (typeof b.enabled !== 'boolean') throw new Error('The cloud did not say whether the weekly email is on.');
  return { enabled: b.enabled, serverEnabled: b.serverEnabled === true, lastSentWeek: typeof b.lastSentWeek === 'string' ? b.lastSentWeek : null };
}
async function digest(baseUrl, shopId, token) {
  return readDigest(await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/shops/${seg(shopId)}/digest` }));
}
async function setDigest(baseUrl, shopId, token, enabled) {
  return readDigest(await httpTransport(baseUrl, token)({ method: 'PUT', path: `/v1/shops/${seg(shopId)}/digest`, body: { enabled: enabled === true } }));
}

async function billingMe(baseUrl, shopId, token) {
  const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/billing/me?shopId=${encodeURIComponent(shopId)}` });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return r.body || {};
}

/**
 * THE BETA THANK-YOU (lib/beta-thanks.js): "Report a problem or idea…".
 *
 * `betaThanksMe` reads this account's line on the helpers list (GET
 * /v1/beta-thanks/me): `{ status, body }`, the status kept so the sheet can tell
 * "no name yet" (200, handle null) from "not there" (404) or "signed out" (401).
 *
 * `betaThanksReport` sends one report (POST /v1/beta-thanks/report). `fields`
 * are what KhaytBetaThanks.check returned, plus `shopId`, `app`, `version` and
 * `lang`. `shot`, when given, is `{ bytes: Uint8Array, type }`: the report goes
 * as multipart with the picture as `screenshot`; otherwise as JSON.
 * → `{ status, body, retryAfter }`, for KhaytBetaThanks.outcome to read. A
 * request that got no answer at all is `{ status: 0 }`, never a throw.
 */
async function betaThanksMe(baseUrl, shopId, token) {
  try {
    const r = await httpTransport(baseUrl, token)({ method: 'GET', path: `/v1/beta-thanks/me?shopId=${encodeURIComponent(shopId)}` });
    return { status: r.status, body: r.body || null };
  } catch (e) {
    return { status: 0, body: null, error: String(e && e.message || e) };
  }
}
async function betaThanksReport(baseUrl, token, fields, shot) {
  let body = fields || {};
  if (shot && shot.bytes && shot.bytes.length) {
    const form = new FormData();
    for (const [k, v] of Object.entries(body)) {
      // No empty fields: an empty `github` means "unchanged" to Cloud only as an absent field.
      if (v === undefined || v === null || v === '') continue;
      form.append(k, String(v));
    }
    const name = shot.type === 'image/jpeg' ? 'screenshot.jpg' : 'screenshot.png';
    form.append('screenshot', new Blob([shot.bytes], { type: shot.type }), name);
    body = form;
  }
  try {
    const r = await httpTransport(baseUrl, token)({ method: 'POST', path: '/v1/beta-thanks/report', body });
    return { status: r.status, body: r.body || null, retryAfter: r.retryAfter || null };
  } catch (e) {
    return { status: 0, body: null, retryAfter: null, error: String(e && e.message || e) };
  }
}

/**
 * GET /v1/plans — the public plan catalogue: every plan, its price and limits,
 * and whether beta upgrades are open. The server's word on what exists.
 */
async function plans(baseUrl) {
  const r = await httpTransport(baseUrl, null)({ method: 'GET', path: '/v1/plans' });
  if (r.status !== 200) throw new Error((r.body && r.body.error) || `HTTP ${r.status}`);
  return r.body || { plans: [] };
}

/**
 * POST /v1/shops/{id}/plan — the owner picks a plan. Free during the beta;
 * nothing is charged. → the billing/me body on success, or
 * `{ refused: true, reason, error }` with the server's reason
 * (owner-only, paid-plan, upgrades-closed, beta-over…) for the card to say.
 */
async function setPlan(baseUrl, shopId, token, plan) {
  const r = await httpTransport(baseUrl, token)({ method: 'POST', path: `/v1/shops/${seg(shopId)}/plan`, body: { plan } });
  if (r.status === 200) return r.body || {};
  const b = r.body || {};
  return { refused: true, reason: typeof b.reason === 'string' ? b.reason : '', error: b.error || `HTTP ${r.status}` };
}

/** A cloud-backend bound to {baseUrl, shopId, token, dek}. */
/**
 * The Phase 0 delta engine, loaded into the MAIN process.
 *
 * It lives under renderer/ for historical reasons but is pure logic with no DOM
 * — `lib/lan-server.js` already reaches across the same way for
 * calculator-cost.js. It is needed here so a pull can FOLD a `base + deltas`
 * response; without it the backend refuses such a response outright, which is
 * safe but means the shop simply cannot read a delta store.
 *
 * Loading it here does not interact with the renderer's own copy, because the
 * main process is a different realm and gets its own module instance.
 *
 * This used to say "and applyDeltas touches no module-level index", which is
 * FALSE — `applyDeltas` calls `noteSynced`, which writes `syncedRev` into the
 * index. The conclusion above still holds, for the realm reason rather than
 * the purity one, and the difference matters to any host with a SINGLE
 * JavaScript context: `test/cloud-inbox.test.js` compared two implementations
 * in one process and got a spurious difference out of exactly this.
 */
let deltaEngine = null;
try { deltaEngine = require('../lib/sync.js'); } catch (e) { deltaEngine = null; }

/**
 * @param {object} [opts]
 * @param {string} [opts.cacheDir]        where to keep the retained server view across
 *                                        restarts. Omit and every launch is cold, exactly
 *                                        as before — the cache is an optimisation.
 * @param {function} [opts.getLocalSnapshot]  the local store, for the safety check in
 *                                        cloud-backend's `viewSafeForLocal`. Without it a
 *                                        cached view is never adopted, by design.
 */
/**
 * The shop's sealed "make no internet calls" switch (khayt-cloud #223). The
 * value is sealed and judged by the caller (lib/main/network-switch-sync.js,
 * lib/network-switch.js); these only carry it. Both answer { status, body }
 * so a 404 (none published) and a 409 (stale) reach the caller as answers.
 *   GET    any role; `purpose` 'switch-sync' (the poll) or 'cloud'
 *   PUT    owner only; { ciphertext, changedAt }
 */
async function getNetworkSwitch(baseUrl, shopId, token, opts = {}) {
  const purpose = opts.purpose === 'switch-sync' ? 'switch-sync' : 'cloud';
  return httpTransport(baseUrl, token, { purpose, timeoutMs: 15000 })({ method: 'GET', path: `/v1/shops/${seg(shopId)}/network-switch` });
}
async function putNetworkSwitch(baseUrl, shopId, token, { ciphertext, changedAt } = {}) {
  return httpTransport(baseUrl, token, { timeoutMs: 10000 })({ method: 'PUT', path: `/v1/shops/${seg(shopId)}/network-switch`, body: { ciphertext, changedAt } });
}

/**
 * PUT /v1/shops/{id}/live/printers: this computer's printers, sealed with the
 * shop's key (khayt-cloud docs/api-contract.md, "Live channel & live
 * printers"; the Mac's LivePrinterPublisher). `body` is `{ ciphertext, at }`
 * from lib/live-snapshot.js. Answers { status, body } so a 401, 403 or 429
 * reaches the caller (lib/main/live-printer-publisher.js) as an answer.
 * Write role: a viewer's snapshot is a 403.
 */
async function putLivePrinters(baseUrl, shopId, token, body) {
  return httpTransport(baseUrl, token, { timeoutMs: 15000 })({ method: 'PUT', path: `/v1/shops/${seg(shopId)}/live/printers`, body });
}

/*
 * Remote camera, the uploader's side (khayt-cloud docs/api-contract.md, "Remote camera";
 * lib/main/cloud-camera-uploader.js). Each answers `{status, body}`.
 */

/** `GET …/camera-uploader`: who sends the shop's cameras, `{ uploader: null | {device, since, you} }`. */
async function getCameraUploader(baseUrl, shopId, token) {
  return httpTransport(baseUrl, token, { timeoutMs: 15000 })({ method: 'GET', path: `/v1/shops/${seg(shopId)}/camera-uploader` });
}

/** The owner's switch: `on` registers this computer (PUT), off clears the place (DELETE). */
async function setCameraUploader(baseUrl, shopId, token, on) {
  if (typeof on !== 'boolean') throw new Error('on must be true or false');
  return httpTransport(baseUrl, token, { timeoutMs: 15000 })(on
    ? { method: 'PUT', path: `/v1/shops/${seg(shopId)}/camera-uploader`, body: {} }
    : { method: 'DELETE', path: `/v1/shops/${seg(shopId)}/camera-uploader` });
}

/** `GET …/camera`: every machine watched now, `{ machines: [{machine, until, roles, frameAt}] }`. */
async function getCameraWatched(baseUrl, shopId, token) {
  return httpTransport(baseUrl, token, { timeoutMs: 15000 })({ method: 'GET', path: `/v1/shops/${seg(shopId)}/camera` });
}

/** `PUT …/camera/{machine}`: one sealed still, `{ ciphertext, at }` (lib/camera-upload.js body). */
async function putCameraFrame(baseUrl, shopId, token, machine, body) {
  return httpTransport(baseUrl, token, { timeoutMs: 15000 })({ method: 'PUT', path: `/v1/shops/${seg(shopId)}/camera/${seg(machine)}`, body });
}

/**
 * `GET …/live`, the shop's server-sent events, a line at a time (blank lines included:
 * a blank line is what ends an event). Resolves once connected, to an async iterator of
 * lines; throws when the server does not answer 200. Ends when `signal` aborts or the
 * stream closes. A line longer than 1 MiB is cut there, as the Mac does.
 */
async function openLiveLines(baseUrl, shopId, token, { signal } = {}) {
  const base = validateCloudBaseUrl(baseUrl);
  await askGate(base);
  // outbound: cloud
  const res = await fetch(`${base}/v1/shops/${seg(shopId)}/live`, {
    method: 'GET',
    redirect: 'manual',
    headers: { accept: 'text/event-stream', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    signal,
  });
  if (res.status !== 200 || !res.body) {
    try { if (res.body) await res.body.cancel(); } catch (_) { /* gone */ }
    const e = new Error(`HTTP ${res.status}`);
    e.status = res.status;
    throw e;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  return (async function* lines() {
    let pending = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        let at;
        while ((at = pending.indexOf('\n')) >= 0) {
          yield pending.slice(0, at);
          pending = pending.slice(at + 1);
        }
        if (pending.length > 1048576) pending = pending.slice(0, 1048576);
      }
    } finally { try { await reader.cancel(); } catch (_) { /* gone */ } }
  })();
}

/**
 * The shop's events, for the printer relay (khayt-cloud docs/api-contract.md, "Shop events"; the
 * Mac's CloudPrinterCommands): `GET /events?afterId=` (the server's cursor; none on a first fetch)
 * and `POST /events` for a sealed `cmd-result`. Both answer { status, body }, so a 401 or 403
 * reaches the caller (lib/main/cloud-printer-relay.js) as an answer.
 */
async function getShopEvents(baseUrl, shopId, token, afterId) {
  const tail = Number.isInteger(afterId) && afterId >= 0 ? `?afterId=${afterId}` : '';
  return httpTransport(baseUrl, token, { timeoutMs: 15000 })({ method: 'GET', path: `/v1/shops/${seg(shopId)}/events${tail}` });
}
async function postShopEvent(baseUrl, shopId, token, { kind, at, ciphertext, id } = {}) {
  // `id`: the device's own id for the event, the same on a retry, so the cloud keeps one (24 h).
  return httpTransport(baseUrl, token, { timeoutMs: 15000 })({ method: 'POST', path: `/v1/shops/${seg(shopId)}/events`, body: id == null ? { kind, at, ciphertext } : { kind, at, ciphertext, id } });
}

/**
 * X-Tie-Stamp: this device settles equal-rev ties by stamping (lib/sync.js STAMPS_TIES), from the
 * same engine the merge runs on, like X-Delta-Capable. The server turns stamping on for a shop only
 * when every device in it has said so; a device that has not counts as one that does not stamp.
 */
function tieStampCapable() { return !!(deltaEngine && deltaEngine.STAMPS_TIES === true); }

function backendFor(baseUrl, shopId, token, dek, opts = {}) {
  const { cacheDir, getLocalSnapshot, revisionFile } = opts;
  // The rollback guard's memory. Constructed even without a file (in memory
  // for this session) so the check never silently disappears.
  let revMemory = null;
  try { revMemory = createRevisionMemory({ file: revisionFile, url: baseUrl, shopId }); } catch (e) { revMemory = null; }
  let viewCache = null;
  if (cacheDir) {
    // A cache that cannot even be constructed must not stop a shop syncing.
    try {
      viewCache = createViewCache({ dir: cacheDir, shopId, crypto: sc, getDek: () => dek });
    } catch (e) { viewCache = null; }
  }
  return createCloudBackend({
    // Announce delta capability from the SAME fact the backend folds with. If the
    // engine failed to load, this backend refuses a `base + deltas` reply — so it
    // must not tell the server it can read one, or the server may hand a chain to
    // a shop this device will then be unable to sync (and, worse, would flatten
    // on a full push).
    transport: httpTransport(baseUrl, token, { deltaCapable: !!deltaEngine, tieStamp: tieStampCapable() }),
    crypto: sc,
    shopId,
    getDek: () => dek,
    sync: deltaEngine,
    viewCache,
    getLocalSnapshot,
    revMemory,
  });
}

module.exports = {
  cleanDue,
  setOutboundGate,
  getNetworkSwitch,
  putNetworkSwitch,
  putLivePrinters,
  getCameraUploader,
  setCameraUploader,
  getCameraWatched,
  putCameraFrame,
  openLiveLines,
  getShopEvents,
  postShopEvent,
  validateCloudBaseUrl,
  httpTransport,
  health,
  register,
  signup,
  login,
  acceptInvite,
  inviteMember,
  listMembers,
  getShopSlug,
  setShopSlug,
  removeMember,
  setMemberCameras,
  exportAccount,
  requestShopDeletion,
  shopDeletionStatus,
  cancelShopDeletion,
  putCatalog,
  getEmbed,
  putEmbed,
  putEmbedFooter,
  sendCustomers,
  putLeadTime,
  putQuoteSheet,
  getCatalog,
  getReviewSummary,
  listReviews,
  getWhatsappHook,
  listWhatsappStatuses,
  deleteReview,
  requestReset,
  resetPassword,
  requestVerify,
  verifyEmail,
  healthDetail,
  HEALTH_TIMEOUT_MS,
  publishPortal,
  getPayLink,
  getPortalSettings,
  setPortalSettings,
  setPayLink,
  deletePayLink,
  unpublishPortal,
  listPublished,
  listIntake,
  deleteIntake,
  claimIntake,
  releaseIntakeClaim,
  downloadIntakeFile,
  storefrontStats,
  portalMessages,
  portalReply,
  billingMe,
  betaThanksMe,
  betaThanksReport,
  digest,
  setDigest,
  plans,
  setPlan,
  putKeyset,
  getKeyset,
  getKeysetVersioned,
  keysetVersionOf,
  backendFor,
  // re-exported crypto helpers (keyset creation + unlock) for the IPC layer
  createKeyset: sc.createKeyset,
  unlockWithPassphrase: sc.unlockWithPassphrase,
  unlockWithRecovery: sc.unlockWithRecovery,
  recoverWithKey: sc.recoverWithKey,
  changePassphrase: sc.changePassphrase,
  decryptStore: sc.decryptStore,
  // organisations — HTTP
  getOrg,
  putOrg,
  leaveOrgRemote,
  createOrgInvite,
  joinOrgRemote,
  listOrgMembers,
  getOrgKeysets,
  getBranchStore,
  decryptBranchStore,
  // organisations — crypto (docs/KHAYT-3.0-ORG-DATA-KEY.md)
  createOrgKeyset: sc.createOrgKeyset,
  unlockOrgWithPassphrase: sc.unlockOrgWithPassphrase,
  unlockOrgWithRecovery: sc.unlockOrgWithRecovery,
  changeOrgPassphrase: sc.changeOrgPassphrase,
  joinOrg: sc.joinOrg,
  leaveOrg: sc.leaveOrg,
  unlockWithOrg: sc.unlockWithOrg,
};
