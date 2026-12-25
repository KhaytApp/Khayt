'use strict';

// outbound-exempt: inbound-server — the LAN server listens; it does not call out
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
// A webhook whose secret is not set signs under this launch's random key, so it fails exactly as a
// wrong signature does (Mac LAN audit 6a): the answer never says whether a secret is set.
const UNSET_WEBHOOK_KEY = crypto.randomBytes(32).toString('hex');
const { PassThrough } = require('stream');
const {
  renderLanQuoteApprovalPage,
  applyQuoteApprovalToStore,
  isQuoteExpired,
  ensureQuoteApprovalToken,
  verifyOrderAccessToken,
  verifyQuoteApprovalToken,
} = require('./lan-quote-page');
const { prepareStatusHtmlForServe } = require('./status-html');
// The gates in front of this server. Shared so a second implementation of a
// brute-force lockout cannot exist — see the block below `safeTokenEqual`.
const LanAuth = require('./lan-auth.js');
// What the phone is shown — the queue page, the status and queue JSON, the
// PWA files. Lifted so the Mac app serves the same bytes; see the module.
const LanPages = require('./lan-pages.js');
const LanIntake = require('./lan-intake.js');
const LanQuotePage = require('./lan-quote-page.js');
const LanOwed = require('./lan-owed.js');
const LanOrderPage = require('./lan-order-page.js');
const LanCalendar = require('./lan-calendar.js');
// The phone and the quote page are readers like any other, and a shop that
// writes neither English nor Arabic was invisible to both.
const KhaytContentLanguages = require('./content-languages.js');
// The desktop's own costing maths, reused rather than reimplemented. A second
// implementation would mean two different costs for one part, and the wrong one
// would be whichever the shop happened to be looking at.
const KhaytCost = require('./calculator-cost.js');
// ...and the cost→price maths, extracted out of build.js for exactly this: so a
// quote from the phone is the same arithmetic the calculator screen runs.
const KhaytPricing = require('./pricing.js');
// …and the file → numbers → price path, so a customer's uploaded model is
// costed by exactly the same code as a part the shop types in by hand.
const { intake: intakeModel } = require('./model-intake.js');
const LanLibrary = require('./lan-library.js');
const PartFromPrintFile = require('./part-from-print-file.js');
const KhaytPrintRates = require('./print-rates.js');
const ThumbStore = require('./thumb-store.js');
const storefrontWebhook = require('./storefront-webhook.js');
const LanDeviceKeys = require('./lan-devices.js');
const DeviceRoles = require('./device-roles.js');
const TimelapseAttach = require('./timelapse-attach.js');
const PhonePairing = require('./main/phone-pairing.js');
const PinPhoneGrace = require('./pin-phone-grace.js');
const ConnectorPairing = require('./main/connector-pairing.js');
const ConnectorRoutes = require('./main/connector-routes.js');
const SlicerUpload = require('./main/slicer-upload.js');
const Rbac = require('./rbac.js');
// A paired phone's Send to printer, served here as the Mac serves it (docs/LAN_API.md "Send to printer").
const PhoneSendHost = require('./phone-printer-send-host.js');
const { activeRole: approverRoleOf } = require('./main/printer-permission.js');
const Outbound = require('./outbound.js');
const carrierWebhook = require('./carrier-webhook.js');
const KhaytOrderStatus = require('./order-status.js');
const { publicQuote, overheadPerHourFor } = require('./public-quote.js');
const { estimateFromStl, fromSettings: estimatorFromSettings } = require('./stl-estimate.js');
const KhaytCalibration = require('./estimate-calibration.js');
const { allocateActuals } = require('./order-file-link.js');
// The shelf's own rule for what a spool IS. This endpoint composed the record
// itself for years — its own allowlist, its own idea of what was left — which
// is how `spoolWeight` reached every spool added at the desk and none added
// from the phone, and how the phone's own temperatures were dropped in silence.
// A spool booked in at the shelf is now the same object as one typed at the
// desk, because it is made by the same function.
const KhaytSpoolEdit = require('./spool-edit.js');

/**
 * Estimator options for a customer-facing quote: the shop's settings, plus the
 * throughput its own measured jobs imply. Same inputs the shop's calculator
 * uses, so the two cannot disagree about the same part.
 */
function publicEstimatorOpts(store) {
  const s = (store && store.settings) || {};
  const opts = estimatorFromSettings(s);
  const cal = KhaytCalibration.calibrate((store && store.printLog) || [], { allocate: allocateActuals }, {});
  return KhaytCalibration.applyCalibration(opts, cal);
}
const { createEstimateLedger } = require('./estimate-ledger.js');

/**
 * The shop's calendar day. NOT `toISOString().slice(0,10)`, which is UTC and so
 * names the wrong day for part of every day: in Riyadh (UTC+3) from local
 * midnight to 03:00 it returns YESTERDAY, and in New York (UTC-4) after 20:00 it
 * returns TOMORROW.
 *
 * That matters more here than in most places. An order taken through the LAN
 * intake at 01:00 local was DATED yesterday, and that field is what
 * revenue-by-day analytics group on, so the money landed on the wrong day.
 * Quote expiry was written in UTC as well, and the kiosk count of work
 * "completed today" covered the wrong set of hours.
 *
 * renderer/util.js standardised on this form and a test bans the UTC one there;
 * lib sat outside that guard until now.
 */
function localDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const lanEscapeHtml = LanAuth.lanEscapeHtml;

function safeTokenEqual(a, b) {
  if (!a || !b) return false;
  try {
    // Compared over the LONGER of the two, both padded with zeros, then the lengths: a length mismatch
    // takes as long as a mismatch in the bytes, so the time never says how long the secret is
    // (#3110 review; the Mac's constant-time compare does the same).
    const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
    const n = Math.max(ba.length, bb.length);
    const pa = Buffer.alloc(n), pb = Buffer.alloc(n);
    ba.copy(pa); bb.copy(pb);
    const same = crypto.timingSafeEqual(pa, pb);
    return same && ba.length === bb.length;
  } catch { return false; }
}

// ── Webhook replay guard ─────────────────────────────────────────────────────
// Salla/Zid and the carriers sign the BODY only, so a captured delivery is
// valid for ever. The rule and its reasons are lib/webhook-replay.js: thirty
// days, 10,000 entries, SHA-256 of the signature, kept in a file beside the
// book so a restart does not reset it (SEC-010). In-memory until
// registerLanServer is handed the file's path — which is what tests get.
const { createReplayGuard } = require('./webhook-replay');
let _replayGuard = createReplayGuard();

function isReplayedWebhook(signature, now = Date.now()) {
  return _replayGuard.isReplay(signature, now);
}

// ── Global brute-force backstop (tunnel mode) ────────────────────────────────
// The per-IP lockout keys off X-Forwarded-For, which a remote attacker behind
// the tunnel can spoof to dodge the per-IP counter. This module-level throttle
// is a coarse second line of defence: once too many auth attempts fail globally
// within the window, ALL auth attempts are blocked for a cooldown. It only
// engages while the tunnel is active (LAN-only deployments keep the per-IP
// behaviour untouched).
/* ── THE GATES IN FRONT OF THIS SERVER LIVE IN `lib/lan-auth.js` ───────────────
 *
 * The lockout arithmetic, both global gates, the PIN-strength rule, the
 * client-IP choice behind a tunnel and the HTML escape are shared now: a LAN
 * server is a LAN server wherever it runs, and two implementations of a
 * brute-force lockout is two chances to write the one that does not lock.
 *
 * `safeTokenEqual` above deliberately did NOT move. A constant-time compare is
 * a primitive, not a rule, and `crypto.timingSafeEqual` is the right one here.
 *
 * Re-exported under their old names because every call site in this file, and
 * `module.exports` at the bottom, has always reached them this way. */
const {
  bumpFailure, isLockedOut, sweepFailedAttempts, lockoutKeyOf,
  globalWindowGate, globalAuthThrottle, onGlobalPinBudget,
  weakTunnelPinWarning, tunnelClientIp,
  pinTooShort, hostIsLocal, MIN_LAN_PIN,
  GLOBAL_THROTTLE_LIMIT, GLOBAL_THROTTLE_WINDOW_MS, GLOBAL_THROTTLE_COOLDOWN_MS,
} = LanAuth;

function scriptSafeJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

/* An online order for something already printed comes off the shelf, and a
 * delivery the book already holds is not recorded twice: both are
 * `lib/storefront-webhook.js` now, which the Mac's LAN server runs too. */

function uniqueLanId(prefix) {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
}

/* What a spool is on the wire, both ways — the allowlist a write takes and
 * the projection a read sends — is lib/lan-rest.js's now, so the Mac's LAN
 * server answers the same fields. Re-exported under the old names. */
const LanRest = require('./lan-rest.js');
const LanIdempotency = require('./lan-idempotency.js');
const StoreDeltas = require('./lan-store-deltas.js');
const StoreValidate = require('./store-validate.js');
const JsonDepth = require('./json-depth.js');
// The answer to enrolling a phone on the PIN once pairing by code is on (item 48, Option B).
const PIN_PAIRING_RETIRED = Object.freeze({ reason: 'pin-pairing-retired', error: 'This computer pairs phones by number only.' });
// Pairing a phone by code: exact paths under this, never a prefix match beyond it.
const PHONE_PAIR_PATH = '/api/devices/pair';
const { pickLanSpoolFields } = LanRest;

/**
 * Receipt images, identified by their first bytes rather than by what the caller
 * says they are.
 *
 * A filename or a content-type is a claim; magic bytes are evidence. Accepting a
 * declared type would let anything at all be written into the app's storage
 * directory under a name the desktop will happily hand to `shell.openPath`.
 */
const RECEIPT_MAGIC = [
  { ext: 'jpg', bytes: [0xFF, 0xD8, 0xFF] },
  { ext: 'png', bytes: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] },
  { ext: 'pdf', bytes: [0x25, 0x50, 0x44, 0x46] },          // %PDF
];

/** The extension implied by a buffer's own header, or null if it is not one we take. */
function sniffReceiptType(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  for (const { ext, bytes } of RECEIPT_MAGIC) {
    if (buf.length >= bytes.length && bytes.every((b, i) => buf[i] === b)) return ext;
  }
  return null;
}

/**
 * A filename that cannot escape its directory or collide.
 *
 * Generated, never derived from the caller: a name that came in over the network
 * is how "../../" and overwriting someone else's file happen. The extension
 * comes from the sniffed type, not from anything supplied.
 */
function receiptFilename(ext) {
  return `receipt-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
}

const { LAN_SPOOL_READ_FIELDS, pickLanSpoolRead } = LanRest;

/** @param {unknown} v */
// `sanitizeLanHttpUrl` is `lib/lan-auth.js`'s too — see the block below
// `safeTokenEqual`.
const sanitizeLanHttpUrl = LanAuth.sanitizeLanHttpUrl;

/* ── A CSP CONSTRAINS ONLY WHAT IT NAMES ───────────────────────────────────────
 *
 * This policy listed four directives, and every directive it did not list was
 * therefore unrestricted. Not loosely restricted — unrestricted. The pages this
 * covers are the ones a shop hands to its customers, and over the remote tunnel
 * they are reachable from the internet, so the gap was worth closing:
 *
 *   form-action   absent  →  an injected <form> could post the customer's name,
 *                            email and phone off the intake page to any host.
 *   connect-src   absent  →  fetch() to anywhere.
 *   img-src       absent  →  a pixel is enough to exfiltrate a quote's contents.
 *
 * `script-src` already carries `'unsafe-inline'` and has to: these pages embed
 * their script (the tracking page's 30-second reload, the intake form's submit).
 * That is the reason the rest matters rather than a reason to shrug — inline
 * script cannot be the line that holds, so the line has to be drawn around what
 * an injection could REACH.
 *
 * `default-src` catches the ones that fall back to it. `form-action` and
 * `frame-ancestors` do NOT fall back, in any CSP level, so they are named
 * explicitly — which is the whole lesson of this function repeating itself.
 *
 * Verified before tightening rather than after: these pages load no image, no
 * font, no stylesheet and no script that is not their own, and their three
 * fetches (`/api/intake`, `/api/intake/estimate`, `/api/survey`) are same-origin.
 * `'self'` costs them nothing.
 *
 * The same shape as everything else found in this file — a guard that is absent
 * rather than broken, and therefore silent.
 */
function setLanHtmlSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
    + "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
}

/** Prefer Wi‑Fi/LAN IPv4 (192.168.x) over VPN 10.x when showing URLs to users. */
function pickLanIPv4(ifaces) {
  const candidates = [];
  for (const [name, addrs] of Object.entries(ifaces || {})) {
    for (const a of addrs || []) {
      const fam = a.family;
      if (fam !== 'IPv4' && fam !== 4) continue;
      if (a.internal) continue;
      const ip = a.address;
      const p = ip.split('.').map(Number);
      if (p.length !== 4 || p.some(n => Number.isNaN(n))) continue;
      let score = 0;
      if (/^en\d/i.test(name)) score += 20;
      if (/^(wlan|wifi|eth|enp|wlp)/i.test(name)) score += 15;
      if (p[0] === 192 && p[1] === 168) score += 40;
      else if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) score += 30;
      else if (p[0] === 10) score += 12;
      else score += 5;
      candidates.push({ ip, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.ip || '127.0.0.1';
}

function parseRequestCookies(req) {
  const header = req.headers.cookie || '';
  return Object.fromEntries(header.split(';').map(part => {
    const idx = part.indexOf('=');
    if (idx < 0) return [part.trim(), ''];
    return [part.slice(0, idx).trim(), decodeURIComponent(part.slice(idx + 1).trim())];
  }).filter(([k]) => k));
}

/** What a printer says happened — lib/lan-rest.js, shared with the Mac. */
const normalizePrinterEvent = LanRest.normalizePrinterEvent;

/** The whole-request limit for everything but a slicer's upload (Node's own default). */
const REQUEST_TOTAL_MS = 300 * 1000;

/**
 * Whose slots a pre-auth body read counts against (review of #2891, Dec 2). Through the
 * tunnel, X-Forwarded-For is what the CLIENT sent (its first entry), so an attacker could
 * rotate it to dodge the per-address cap, or name a victim to take theirs. So every tunnelled
 * request shares ONE bucket, 'tunnel', whatever it claims. Everyone else is their socket's
 * address. A tunnel that sends no X-Forwarded-For lands in the loopback address's bucket,
 * which is capped the same.
 */
function preBodyAddress(directIp, xffHeader, tunnelActive) {
  const direct = String(directIp || '');
  if (tunnelActive && /^(::1|::ffff:127\.|127\.)/.test(direct) && xffHeader != null && String(xffHeader).trim()) return 'tunnel';
  return lockoutKeyOf(direct);
}
/** A slicer upload with no bytes for this long is ended (the Mac's idle read timeout). */
const UPLOAD_IDLE_MS = 60 * 1000;

/** settleAboveBill on each job in `next` that is not the same object as in `cur` (a write's own jobs). */
function settleChangedJobs(cur, next) {
  if (!next || next === cur || !Array.isArray(next.printLog)) return 0;
  let Pay = null;
  try { Pay = globalThis.KhaytOrderPayment || require('./order-payment.js'); } catch (_) { return 0; }
  if (!Pay || typeof Pay.settleAboveBill !== 'function') return 0;
  const before = new Map();
  for (const o of (cur && Array.isArray(cur.printLog) ? cur.printLog : [])) if (o && o.id != null) before.set(String(o.id), o);
  const ctx = { settings: (next && next.settings) || {}, clients: Array.isArray(next.clients) ? next.clients : [], orders: next.printLog, now: Date.now() };
  let n = 0;
  for (const o of next.printLog) {
    if (!o || o.id == null || before.get(String(o.id)) === o) continue;
    if (Pay.settleAboveBill(o, ctx) > 0) n++;
  }
  return n;
}

function registerLanServer(deps) {
  const {
    fs,
    ipcMain,
    BrowserWindow,
    safeJsonParse,
    syncLanServerStoreFromDisk,
    resolveStoreSecret,
    isStoreSecretMasked,
    migrateLanApiSecrets,
    ensureLanIntakeToken,
    ensureLanIntakePin,
    ensureLanCalendarToken,
    writeStoreToDisk,
    persistLanStoreUpdate,
    updateStoreOnDisk: writeBookOnDisk,
    getLanServerStore,
    setLanServerStore,
    getMainWindow,
    statusPagesDir,
    webhookSeenPath,
    appRoot,
    getPrinterStatusCache,
    receiptsDir,
    orderPhotosDir,
    encodeJobPhoto,
    lanIdentity,
    lanDevices,
    printLibrary,
    // This computer's own id (lib/main/linked-folders.js computerId): told to a paired phone in the
    // signed /api/devices/self only, never in /api/status; phone jobs owed BY it are numbered here.
    computerId,
    // Pairing a phone by a code (lib/main/phone-pairing.js). Absent, or with
    // its switch off, the pair routes answer 404 as they do on a Mac with
    // pairing by code off.
    phonePairing,
    // This computer's own copy of the PIN-phone grace date (item 67): { read() -> iso|null, write(iso) },
    // kept outside the book so a book restored without the date gets this one back, never a new one.
    pinPhonesLocal,
    pinPhonesSeenLocal,
    // A paired slicer plugin (lib/main/connector-pairing.js, connector-routes.js)
    // and the OctoPrint path (slicer-upload.js), both into the "From slicer"
    // inbox (slicer-inbox.js) with its slice records (connector-slices.js).
    // This computer's own switches and the OctoPrint key: connector-local.js.
    // Absent, every /api/connectors/… path and the OctoPrint routes are 404.
    connectorPairing,
    connectorLocal,
    slicerInbox,
    connectorSlices,
    // _khayt._tcp over mDNS while the server runs on the LAN (lan-advertise.js).
    lanAdvertiser,
    // Tests: the monotonic seconds a connector's rate limits count in.
    connectorClock,
    // POST /api/network/switch, an owner's phone flipping "Make no internet
    // calls" (lib/main/phone-network-switch.js). Absent: the route is not
    // served (404) and /api/devices/self offers no `can`.
    phoneNetworkSwitch,
    // GET /api/machines/:id/history and POST /api/orders/:id/printed-outside
    // (Figma page 29, frame 6): main.js's two read-only GETs on a Klipper
    // printer, (machine) → lib/printed-outside.js prints. Absent: neither
    // route is served (the generic 404).
    printedOutsideReads,
    // GET /api/orders/:id/timelapse and POST …/timelapse/keep (the Mac's
    // Shop+TimelapseKeep.swift phoneTimelapse / phoneKeepTimelapse): main.js's
    // lib/main/timelapse-keep.js. { copying(id) → bool, keep(id) → its result,
    // discard(filename) → removes a copy the book did not take }. Absent:
    // neither route is served (the generic 404).
    phoneTimelapse,
    // POST /api/store/deltas (lib/lan-store-deltas.js; main.js): { reviewedIds(settings) → the connectors
    // whose signature verifies here, keepLosses(losses) → {ok} SYNCHRONOUSLY (lib/sync-losses.js
    // keepLossesSync), folded(before, after, collections) → lib/main/phone-folded.js }. Absent: 405, as a
    // Mac that does not take a phone's changes answers, and /api/devices/self says no "signs-deltas".
    phoneDeltas,
    // GET /api/printer/:id/files, POST /api/printer/:id/send and GET /api/printer/sends/:sendId
    // (lib/phone-printer-send-host.js; main.js): { jobFiles(job), facts(fullPath), upload(machine,
    // fullPath, start), recordRun(run), busy(id), readOnly(), logPath }. Absent: none of the three is
    // served, and /api/devices/self says no "printer-send".
    phonePrinterSend,
  } = deps;
  /** This computer's own id, or undefined when it cannot be read (nothing is numbered then). */
  const ownComputer = () => {
    try { const id = typeof computerId === 'function' ? computerId() : undefined; return typeof id === 'string' && id ? id : undefined; }
    catch (_) { return undefined; }
  };
  // EVERY BOOK WRITE A PHONE MAKES GOES THROUGH HERE, and each job it changed is settled before the write
  // lands (#120, lib/order-payment.js settleAboveBill): a price cut from the phone that leaves paid above
  // the bill keeps the excess owed back at once and asks the shop. Only the jobs THIS write changed (a
  // new object for its id), which carry this write's rev, so the settle travels with it.
  const updateStoreOnDisk = (fn) => writeBookOnDisk((cur) => {
    const next = fn(cur);
    const settle = (out) => {
      try { settleChangedJobs(cur, out); } catch (_) { /* the settle never blocks the phone's write */ }
      return out;
    };
    return next && typeof next.then === 'function' ? next.then(settle) : settle(next);
  });
  // The PIN the running server was started with: the pairing IPC below
  // enrols under it, and refuses with none.
  let runningPin = null;

  // Replays are remembered across restarts once there is somewhere to keep
  // them. Written to a temp file and renamed, so a crash mid-write leaves the
  // previous list rather than half of one.
  if (typeof webhookSeenPath === 'function') {
    _replayGuard = createReplayGuard({
      load: () => { const p = webhookSeenPath(); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null; },
      save: (text) => { const p = webhookSeenPath(); fs.writeFileSync(p + '.tmp', text, 'utf8'); fs.renameSync(p + '.tmp', p); },
    });
  }
  const printerCache = typeof getPrinterStatusCache === 'function' ? getPrinterStatusCache : () => ({});
  const STORE = getLanServerStore;
  const phoneSends = phonePrinterSend && typeof phonePrinterSend.upload === 'function'
    ? PhoneSendHost.createPhonePrinterSendHost(Object.assign({}, phonePrinterSend, {
      getStore: () => STORE(),
      getLive: (id) => { const c = printerCache(); return c && typeof c === 'object' ? c[id] : null; },
      // The send writes itself on its job (lib/print-runs.js), as the window's own Send does, in a
      // write against the book as it is on disk; the window is told the fields, as for a phone's
      // PATCH (app-boot.js onLanOrderUpdated), so its next save keeps them.
      recordRun: async (run) => {
        let told = null;
        await updateStoreOnDisk((cur) => {
          const log = cur && Array.isArray(cur.printLog) ? cur.printLog : [];
          const i = log.findIndex((o) => o && o.id === run.jobId);
          const f = i === -1 ? null : PhoneSendHost.runFields(log[i], run);
          if (!f) return cur;
          const next = { ...log[i] };
          const changed = {};
          const removed = [];
          for (const [k, v] of Object.entries(f)) {
            if (v === null) { delete next[k]; removed.push(k); } else { next[k] = v; changed[k] = v; }
          }
          const printLog = log.slice();
          printLog[i] = next;
          told = { id: next.id, status: next.status, machineId: next.machineId, machine: next.machine, changed, removed, effects: [] };
          return { ...cur, printLog };
        });
        try {
          const win = getMainWindow();
          if (told && win && !win.isDestroyed()) win.webContents.send('lan-order-updated', told);
        } catch (_) { /* the write landed; the window reloads the book on its next read */ }
      },
      log: phonePrinterSend.log || PhoneSendHost.createSendLog({ fs, path: phonePrinterSend.logPath }),
    }))
    : null;
  // The same host answers Khayt Cloud's relay (lib/main/cloud-printer-relay.js): one send log and
  // one once-per-sendId rule for both roads, so a phone that changes roads is told how its send went.
  if (phoneSends && typeof phonePrinterSend.ready === 'function') {
    try { phonePrinterSend.ready(phoneSends); } catch (_) { /* the LAN routes still serve */ }
  }

  // ── A PAIRED SLICER PLUGIN, AND KHAYT AS AN OCTOPRINT HOST ────────────────
  // The Mac's LanServer+Connector and LanServer+SlicerUpload (docs/LAN_API.md).
  // Both ways in share the two upload slots and the inbox's one SHA-256 dedupe.
  const slicerUploadSlots = { active: 0 };
  // "Accept files from slicers": this computer's own switch (connector-local.js).
  const accepting = () => !!(connectorLocal && connectorLocal.acceptingUploads());
  const notFoundBody = () => JSON.stringify(LanPages.notFound(LanPages.NODE_ENDPOINTS));
  const connectorRoutes = (connectorPairing && slicerInbox && connectorSlices && lanDevices && lanIdentity)
    ? ConnectorRoutes.createConnectorRoutes({
      devices: lanDevices, pairing: connectorPairing, identity: lanIdentity, inbox: slicerInbox, slices: connectorSlices,
      uploads: slicerUploadSlots, fs, rateClock: connectorClock,
      // ONE SWITCH (launch, Nov 30): the plugin is answered only while the
      // shop has "Accept files from slicers" on, as the OctoPrint path is.
      // Off, every /api/connectors/… path is 403 connectors-off (Dec 1, as
      // the Mac); the feature itself off is still the ordinary 404.
      enabled: () => connectorPairing.isEnabled(),
      accepting: () => accepting(),
      pricesOn: () => !!(connectorLocal && connectorLocal.pricesOn()),
      getStore: () => STORE(),
      pin: () => runningPin,
      viaTunnel: (req) => !!_tunnelInstance && req.headers['x-forwarded-for'] != null,
      notFoundBody,
      // What lib/connector-price.js prices with: the Mac's slicePriceContext.
      priceContext: (store) => ({
        settings: (store && store.settings) || {},
        inventory: Array.isArray(store && store.inventory) ? store.inventory : [],
        printers: Array.isArray(store && store.printers) ? store.printers : [],
        overheadPerHour: overheadPerHourFor(store, localDay()),
      }),
    })
    : null;
  const slicerUpload = (slicerInbox && connectorLocal)
    ? SlicerUpload.createSlicerUpload({
      inbox: slicerInbox, uploads: slicerUploadSlots, fs, notFoundBody,
      activeKey: () => connectorLocal.activeKey(),
      refusal: (headers, p) => (connectorRoutes ? connectorRoutes.refusal(headers, p) : null),
      visitor: (req) => lockoutKeyOf(tunnelClientIp(req.socket && req.socket.remoteAddress, req.headers['x-forwarded-for'], !!_tunnelInstance)),
      now: typeof connectorClock === 'function' ? connectorClock : undefined,
      isLocal: (req) => hostIsLocal(req.headers.host) && !(_tunnelInstance && req.headers['x-forwarded-for'] != null),
    })
    : null;
  // Swept at launch: a slice still waiting for its file when the app stopped
  // is expired (the plugin announces again), and half-spooled bodies go.
  if (connectorSlices) { try { connectorSlices.prune(); } catch (_) { /* next launch */ } }
  if (slicerInbox) { try { slicerInbox.sweepIncoming(); } catch (_) { /* next launch */ } }

  // ── PAIRING A PHONE BY CODE (C1): the routes ──────────────────────────────
  // The Mac's LanServer.phonePairRoute, status for status and body for body
  // (docs/LAN_API.md "POST /api/devices/pair"). The window and its rules are
  // lib/main/phone-pairing.js; this only reads the request and answers.
  const sendJson = (res, status, obj) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(typeof obj === 'string' ? obj : JSON.stringify(obj));
  };
  const readSmallJson = (req, res, onBody) => {
    let body = '';
    let tooBig = false;
    req.on('data', (c) => { if (tooBig) return; body += c; if (body.length > 4096) tooBig = true; });
    req.on('end', () => {
      if (tooBig) { onBody(undefined); return; }
      let parsed = null;
      try { parsed = JSON.parse(body); } catch (_) { parsed = null; }
      try { onBody(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null); }
      catch (_) { if (!res.headersSent) sendJson(res, 500, { error: 'internal' }); }
    });
  };
  function phonePairRoute(req, res, pathname) {
    if (!phonePairing || !phonePairing.isEnabled()) { sendJson(res, 404, { error: 'not_found' }); return; }
    // Never through the tunnel: pairing is for a phone in the shop. The
    // tunnel's own name is not local here, and a forwarded request is refused
    // whatever Host it claims.
    if (!hostIsLocal(req.headers.host) || (_tunnelInstance && req.headers['x-forwarded-for'] != null)) {
      sendJson(res, 421, { error: 'host-not-local' });
      return;
    }
    const rest = pathname.slice(PHONE_PAIR_PATH.length);
    if (rest === '') {
      if (req.method !== 'POST') { sendJson(res, 405, { error: 'method' }); return; }
      if (!phonePairing.isOpen()) { sendJson(res, 403, PhonePairing.CLOSED_BODY); return; }
      readSmallJson(req, res, (asked) => {
        if (!asked || asked.v !== 2 || typeof asked.commit !== 'string') { sendJson(res, 400, { error: 'commit' }); return; }
        if (!lanIdentity || typeof lanIdentity.signPhoneOffer !== 'function') { sendJson(res, 503, { error: 'no_identity' }); return; }
        let identityPublic;
        try { identityPublic = lanIdentity.identity().publicKey; } catch (_) { sendJson(res, 503, { error: 'no_identity' }); return; }
        const text = (k) => (typeof asked[k] === 'string' ? asked[k] : '');
        const out = phonePairing.request({
          commit: asked.commit, name: text('name'), app: text('app'), version: text('version'),
          address: String((req.socket && req.socket.remoteAddress) || ''),
          identity: { publicKey: identityPublic, sign: (m) => lanIdentity.signPhoneOffer(m) },
        });
        if (out.offer) { sendJson(res, 200, out.offer); return; }
        if (out.refusal === 'closed') { sendJson(res, 403, PhonePairing.CLOSED_BODY); return; }
        if (out.refusal === 'busy') { sendJson(res, 409, PhonePairing.BUSY_BODY); return; }
        if (out.refusal === 'identity') { sendJson(res, 503, { error: 'no_identity' }); return; }
        sendJson(res, 400, { error: 'commit' });
      });
      return;
    }
    // /api/devices/pair/<pairId> and /api/devices/pair/<pairId>/reveal
    const parts = rest.slice(1).split('/');
    const pairId = parts[0];
    if (rest[0] !== '/' || !PhonePairing.plausiblePairId(pairId)) { sendJson(res, 404, { state: 'unknown' }); return; }
    const secret = String(req.headers['x-khayt-poll'] || '');
    if (parts.length === 1 && req.method === 'GET') {
      const outcome = phonePairing.poll(pairId, secret);
      if (!outcome) { sendJson(res, 404, { state: 'unknown' }); return; }
      sendJson(res, 200, { state: outcome });
      return;
    }
    if (parts.length === 1 && req.method === 'DELETE') {
      const c = phonePairing.cancel(pairId, secret);
      if (!c) { sendJson(res, 404, { state: 'unknown' }); return; }
      if (c.state === 'cancelled') { sendJson(res, 200, { state: 'cancelled' }); return; }
      sendJson(res, 409, { state: c.answered });
      return;
    }
    if (parts.length === 2 && parts[1] === 'reveal' && req.method === 'POST') {
      readSmallJson(req, res, (shown) => {
        const publicKey = shown && typeof shown.publicKey === 'string' ? shown.publicKey : '';
        const nonce = shown && typeof shown.nonce === 'string' ? shown.nonce : '';
        const r = phonePairing.reveal(pairId, secret, publicKey, nonce);
        if (r === 'accepted') sendJson(res, 200, { state: 'waiting' });
        else if (r === 'already') sendJson(res, 409, { reason: 'already-revealed' });
        else if (r === 'refused') sendJson(res, 403, { state: 'expired', reason: 'bad-reveal' });
        else sendJson(res, 404, { state: 'unknown' });
      });
      return;
    }
    sendJson(res, 404, { state: 'unknown' });
  }

  // ── PAIRING A PHONE BY CODE (C1): main's side, for the (future) screen ────
  // Who is at this computer is main's own reading of the store
  // (lib/main/printer-permission.js activeRole), never the window's word:
  // the lock off, the owner; on, whoever is signed in; nobody, refused. The
  // shared rule decides what they may give (lib/device-roles.js grantable):
  // the owner any role, a manager up to manager, anyone else nothing, and
  // only those may open the window at all.
  const approver = () => {
    const { role } = approverRoleOf(STORE());
    return { role, may: role ? DeviceRoles.grantable(role) : [] };
  };
  const pairingState = () => {
    const who = approver();
    const snap = phonePairing ? phonePairing.snapshot() : { enabled: false, open: false, remainingMs: null, offersLeft: 0, lastClosed: null, pending: null };
    const preferred = DeviceRoles.DEFAULT_ROLE;
    return Object.assign({ ok: true }, snap, {
      grantable: who.may,
      defaultRole: who.may.includes(preferred) ? preferred : (who.may[who.may.length - 1] || null),
    });
  };
  ipcMain.handle('hub:phone-pair-state', async () => pairingState());
  ipcMain.handle('hub:phone-pair-open', async () => {
    if (!phonePairing || !phonePairing.isEnabled()) return { ok: false, error: 'off' };
    if (!approver().may.length) return { ok: false, error: 'not_permitted' };
    if (!lanServer || runningPin == null) return { ok: false, error: 'server_stopped' };
    // A phone paired by code still needs a full-length PIN set: without one
    // every request it signs is refused, so there is nothing to pair it to.
    if (!runningPin || pinTooShort(runningPin)) return { ok: false, error: 'pin' };
    phonePairing.open();
    return pairingState();
  });
  // A code-paired phone's role, changed by the OWNER only (frames P5/P6: a
  // manager sees roles and cannot change them). Main's own reading of who is
  // at this computer, as for approving.
  ipcMain.handle('hub:lan-device-role', async (_e, arg) => {
    const a = arg && typeof arg === 'object' ? arg : {};
    if (approver().role !== 'owner') return { ok: false, error: 'not_permitted' };
    if (!lanDevices || typeof a.deviceId !== 'string' || typeof a.role !== 'string') return { ok: false, error: 'bad_request' };
    try { return { ok: lanDevices.setRole(a.deviceId, a.role) }; }
    catch (e) { return { ok: false, error: e?.message || String(e) }; }
  });
  // A manager phone's grant (J11 B2: "May cancel jobs", orders:cancel), ticked by the OWNER at
  // this computer only. This IPC and the Mac's own screen are the only writers of `grants`: no LAN
  // route sets it, and a change of role clears it (lib/lan-devices.js setGrant, setRole).
  ipcMain.handle('hub:lan-device-grant', async (_e, arg) => {
    const a = arg && typeof arg === 'object' ? arg : {};
    if (approver().role !== 'owner') return { ok: false, error: 'not_permitted' };
    if (!lanDevices || typeof a.deviceId !== 'string' || a.grant !== 'orders:cancel' || typeof a.on !== 'boolean') {
      return { ok: false, error: 'bad_request' };
    }
    try { return { ok: lanDevices.setGrant(a.deviceId, a.grant, a.on) }; }
    catch (e) { return { ok: false, error: e?.message || String(e) }; }
  });
  ipcMain.handle('hub:phone-pair-close', async () => {
    if (phonePairing) phonePairing.close();
    return pairingState();
  });
  ipcMain.handle('hub:phone-pair-deny', async () => {
    if (!phonePairing) return { ok: false, error: 'off' };
    if (!approver().may.length) return { ok: false, error: 'not_permitted' };
    phonePairing.deny();
    return pairingState();
  });
  /** { role, pairId, check }: the request the person was SHOWN, and the role they chose. */
  // ── WHAT LAN MOVES STILL OWE (lib/lan-owed.js) ──────────────────────
  // The window drains them: when told of a move, and at every launch. Main
  // keeps the list (settings.lanOwed; the window's saves never write it,
  // lib/store-io.js keepLanOwedFromDisk), so done is marked here, by id.
  // Entry ids settled in this run of Khayt: marked done, or claimed by a window to run from a move's
  // payload (#2893 follow-up). The window's own `handled` set is per window, so a second window, or
  // the same one after a reload, took an entry drained elsewhere (gone from the list) for one a
  // write had lost, and ran it again from the payload: the customer told twice. Main is one
  // process, so a claim here is given once. Bounded: oldest forgotten first.
  const settledOwed = new Set();
  const SETTLED_OWED_MAX = 2000;
  const settleOwed = (id) => {
    settledOwed.delete(id);
    settledOwed.add(id);
    while (settledOwed.size > SETTLED_OWED_MAX) settledOwed.delete(settledOwed.values().next().value);
  };
  const owedId = (x) => typeof x === 'string' && x.length > 0 && x.length < 400;
  ipcMain.handle('hub:lan-owed-list', async () => {
    const s = (STORE() && STORE().settings) || {};
    // Each entry with its job's transition as THIS book has it now (`current`; null when the
    // job is gone here): the window decides "superseded" from it, not from its own copy, which
    // can lag a move main has written (correctness review, Dec 1).
    const log = (STORE() && Array.isArray(STORE().printLog)) ? STORE().printLog : [];
    const pending = LanOwed.pending(s).map((en) => {
      const job = log.find((o) => o && o.id === en.orderId);
      return { ...en, current: job ? LanOwed.transitionOf(job) : null };
    });
    return { ok: true, pending, nextDueAt: LanOwed.nextDueAt(s) };
  });
  ipcMain.handle('hub:lan-owed-done', async (_e, arg) => {
    const ids = (arg && Array.isArray(arg.ids) ? arg.ids : []).filter(owedId).slice(0, 200);
    if (!ids.length) return { ok: true };
    // `ids` are EFFECT ids; an ENTRY is settled when its last effect is done and it leaves the outbox.
    let gone = [];
    await updateStoreOnDisk((cur) => {
      const s = (cur && cur.settings) || {};
      const had = LanOwed.pending(s).map((e) => e && e.id).filter(Boolean);
      const next = LanOwed.markDone(s, ids);
      const left = new Set(LanOwed.pending(next).map((e) => e && e.id));
      gone = had.filter((id) => !left.has(id));
      return { ...cur, settings: next };
    });
    for (const id of gone) settleOwed(id);
    return { ok: true };
  });
  /**
   * A window asks to run a move's owed effects from its payload, because the entry is not in the
   * outbox. 'pending': it is there after all (drain it). 'settled': already done or claimed in this
   * run (run nothing). 'claimed': this window, and only this one, runs it.
   */
  ipcMain.handle('hub:lan-owed-claim', async (_e, arg) => {
    const id = arg && arg.id;
    if (!owedId(id)) return { ok: false, error: 'bad_id' };
    const s = (STORE() && STORE().settings) || {};
    if (LanOwed.pending(s).some((e) => e && e.id === id)) return { ok: true, state: 'pending' };
    if (settledOwed.has(id)) return { ok: true, state: 'settled' };
    settleOwed(id);
    return { ok: true, state: 'claimed' };
  });
  // A send that failed: kept owed and retried by the shared rule (LanOwed.recordFailure),
  // { id, outcome: {kind:'status',status} | {kind:'network'} | {kind:'blocked'} }. The time is main's.
  ipcMain.handle('hub:lan-owed-failed', async (_e, arg) => {
    const a = arg && typeof arg === 'object' ? arg : {};
    if (typeof a.id !== 'string' || !a.id || a.id.length >= 400) return { ok: false, error: 'bad_id' };
    const o = a.outcome && typeof a.outcome === 'object' ? a.outcome : {};
    const outcome = o.kind === 'status' ? { kind: 'status', status: Number(o.status) || 0 }
      : o.kind === 'blocked' ? { kind: 'blocked' }
      : o.kind === 'config' ? { kind: 'config' }   // the email settings refused: held, no try used (#2937 read)
      : { kind: 'network' };
    // The server's short line, shown to the shop with what was not sent (lib/lan-owed.js lastOf).
    if (typeof o.error === 'string' && o.error.trim()) outcome.error = o.error.trim().slice(0, 200);
    await updateStoreOnDisk((cur) => ({ ...cur, settings: LanOwed.recordFailure((cur && cur.settings) || {}, a.id, outcome, Date.now()) }));
    return { ok: true, nextDueAt: LanOwed.nextDueAt((STORE() && STORE().settings) || {}) };
  });
  // The shop's "Send again" on one that was given up: due now, a fresh start.
  ipcMain.handle('hub:lan-owed-send-again', async (_e, arg) => {
    const id = arg && typeof arg.id === 'string' && arg.id.length < 400 ? arg.id : '';
    if (!id) return { ok: false, error: 'bad_id' };
    // The owner or a manager, by main's own reading of who is at this computer (the lock off: the
    // owner), never the window's word (#2937 read): the window's check only greys the button.
    const role = approver().role;
    if (role !== 'owner' && role !== 'manager') return { ok: false, error: 'not_permitted' };
    await updateStoreOnDisk((cur) => ({ ...cur, settings: LanOwed.sendAgain((cur && cur.settings) || {}, id) }));
    return { ok: true };
  });

  ipcMain.handle('hub:phone-pair-approve', async (_e, arg) => {
    if (!phonePairing || !phonePairing.isEnabled()) return { ok: false, error: 'off' };
    const a = arg && typeof arg === 'object' ? arg : {};
    const who = approver();
    if (!who.may.length) return { ok: false, error: 'not_permitted' };
    const role = typeof a.role === 'string' ? a.role : '';
    if (!who.may.includes(role)) return { ok: false, error: 'role_not_grantable' };
    if (typeof a.pairId !== 'string' || typeof a.check !== 'string') return { ok: false, error: 'nothing_to_approve' };
    if (!lanDevices || runningPin == null || !runningPin || pinTooShort(runningPin)) {
      phonePairing.refuse('pinUnreadable');
      return { ok: false, error: 'pin' };
    }
    let enrolError = null;
    let done = false;
    try {
      done = phonePairing.approve({ pairId: a.pairId, check: a.check }, (asked) => {
        const out = lanDevices.admitPhone({ serverPrivate: asked.serverPrivate, phonePublic: asked.phonePublic,
          deviceId: asked.deviceId, name: asked.name, role, pin: runningPin });
        if (out.error) { enrolError = out.error; throw new Error(out.error); }
      });
    } catch (_) { done = false; }
    if (!done) return { ok: false, error: enrolError ? 'enrol_failed' : 'nothing_to_approve' };
    return Object.assign(pairingState(), { ok: true, paired: true });
  });

  // ── PAIRING A SLICER (the Mac's Connected apps ▸ Pair a slicer) ─────────
  // For the (future) screen. Who may open and approve is main's own reading
  // of who is at this computer, as for a phone: the owner or a manager
  // (lib/device-roles.js grantable is not empty). The switch is main's
  // (on by default; KHAYT_CONNECTOR_PAIRING=0 for a developer) and the shop's
  // "Accept files from slicers"; off, nothing opens.
  const connectorPairState = () => {
    const snap = connectorPairing ? connectorPairing.snapshot() : { enabled: false, open: false, remainingMs: null, offersLeft: 0, lastClosed: null, pending: null };
    return Object.assign({ ok: true }, snap, { mayPair: approver().may.length > 0, accepting: accepting() });
  };
  ipcMain.handle('hub:connector-pair-state', async () => connectorPairState());
  ipcMain.handle('hub:connector-pair-open', async () => {
    if (!connectorPairing || !connectorPairing.isEnabled()) return { ok: false, error: 'off' };
    if (!accepting()) return { ok: false, error: 'not_accepting' };
    if (!approver().may.length) return { ok: false, error: 'not_permitted' };
    if (!lanServer || runningPin == null) return { ok: false, error: 'server_stopped' };
    if (!runningPin || pinTooShort(runningPin)) return { ok: false, error: 'pin' };
    connectorPairing.open();
    return connectorPairState();
  });
  ipcMain.handle('hub:connector-pair-close', async () => {
    if (connectorPairing) connectorPairing.close();
    return connectorPairState();
  });
  ipcMain.handle('hub:connector-pair-deny', async () => {
    if (!connectorPairing) return { ok: false, error: 'off' };
    if (!approver().may.length) return { ok: false, error: 'not_permitted' };
    connectorPairing.deny();
    return connectorPairState();
  });
  /** { pairId, check }: the request the person was SHOWN ("Numbers match — approve"). */
  ipcMain.handle('hub:connector-pair-approve', async (_e, arg) => {
    if (!connectorPairing || !connectorPairing.isEnabled()) return { ok: false, error: 'off' };
    const a = arg && typeof arg === 'object' ? arg : {};
    if (!approver().may.length) return { ok: false, error: 'not_permitted' };
    if (typeof a.pairId !== 'string' || typeof a.check !== 'string') return { ok: false, error: 'nothing_to_approve' };
    if (!lanDevices || runningPin == null || !runningPin || pinTooShort(runningPin)) {
      connectorPairing.refuse('pinUnreadable');
      return { ok: false, error: 'pin' };
    }
    let enrolError = null;
    let done = false;
    try {
      done = connectorPairing.approve({ pairId: a.pairId, check: a.check }, (asked) => {
        const out = lanDevices.admitConnector({ serverPrivate: asked.serverPrivate, pluginPublic: asked.phonePublic,
          deviceId: asked.deviceId, name: asked.name, pin: runningPin });
        if (out.error) { enrolError = out.error; throw new Error(out.error); }
      });
    } catch (_) { done = false; }
    if (!done) return { ok: false, error: enrolError ? 'enrol_failed' : 'nothing_to_approve' };
    return Object.assign(connectorPairState(), { ok: true, paired: true });
  });

  // ── "SHOW PRICES IN ORCASLICER" AND EACH SLICER'S GRANT ───────────────────
  // This computer's own switch (default off) and a grant per paired slicer
  // (none, price, cost). As the Mac's Shop+ConnectorPrices: changed by whoever
  // may edit security (the owner), and "price and cost" also needs the right
  // to see reports, both asked here in main.
  const priceRights = () => {
    const { lock, role } = approverRoleOf(STORE());
    const limits = STORE() && STORE().settings && STORE().settings.roleLimits;
    const change = !!role && Rbac.can(role, 'security', 'edit', { lockEnabled: lock, limits });
    return { change, cost: change && Rbac.can(role, 'analytics', 'view', { lockEnabled: lock, limits }) };
  };
  const connectorPricesState = () => {
    const rights = priceRights();
    let devices = [];
    try { devices = lanDevices ? lanDevices.list().filter((x) => x.kind === LanDeviceKeys.KIND_CONNECTOR) : []; } catch (_) { devices = []; }
    return { ok: true, on: !!(connectorLocal && connectorLocal.pricesOn()), mayChange: rights.change, mayGrantCost: rights.cost,
      connectors: devices.map((x) => ({ deviceId: x.deviceId, name: x.name, priceGrant: x.priceGrant || null, lastSeenAt: x.lastSeenAt })) };
  };
  ipcMain.handle('hub:connector-prices-state', async () => connectorPricesState());
  ipcMain.handle('hub:connector-prices-set', async (_e, arg) => {
    if (!connectorLocal) return { ok: false, error: 'off' };
    if (!connectorLocal.pricesShipped()) return { ok: false, error: 'not_shipped' };
    if (!priceRights().change) return { ok: false, error: 'not_permitted' };
    const on = !!(arg && typeof arg === 'object' && arg.on === true);
    try { connectorLocal.setPrices(on); } catch (e) { return { ok: false, error: e?.message || String(e) }; }
    return connectorPricesState();
  });
  /** { deviceId, grant: null | 'price' | 'cost' }. */
  ipcMain.handle('hub:connector-grant-set', async (_e, arg) => {
    const a = arg && typeof arg === 'object' ? arg : {};
    const rights = priceRights();
    if (!rights.change) return { ok: false, error: 'not_permitted' };
    const grant = a.grant == null ? null : a.grant;
    if (grant !== null && !LanDeviceKeys.PRICE_GRANTS.includes(grant)) return { ok: false, error: 'bad_request' };
    if (grant === 'cost' && !rights.cost) return { ok: false, error: 'not_permitted' };
    if (!lanDevices || typeof a.deviceId !== 'string') return { ok: false, error: 'bad_request' };
    let ok = false;
    try { ok = lanDevices.setPriceGrant(a.deviceId, grant); } catch (e) { return { ok: false, error: e?.message || String(e) }; }
    return Object.assign(connectorPricesState(), { ok });
  });

  // ── THE "FROM SLICER" INBOX, for the (future) screen ──────────────────────
  // What is waiting, one item's details and where its file is, and Discard.
  // Nothing here writes the book: making a job or a model of an item is the
  // screen's own, through the save path every other screen uses.
  ipcMain.handle('hub:slicer-inbox-list', async () => {
    if (!slicerInbox) return { ok: true, items: [] };
    try { return { ok: true, items: slicerInbox.list() }; }
    catch (e) { return { ok: false, error: e?.message || String(e), items: [] }; }
  });
  ipcMain.handle('hub:slicer-inbox-read', async (_e, id) => {
    const item = slicerInbox && typeof id === 'string' ? slicerInbox.get(id) : null;
    if (!item) return { ok: false, error: 'not_found' };
    return { ok: true, item, file: slicerInbox.fileOf(item) };
  });
  ipcMain.handle('hub:slicer-inbox-discard', async (_e, id) => {
    if (!slicerInbox || typeof id !== 'string') return { ok: false, error: 'bad_request' };
    // Deleting a file someone sent is inventory/create's, decided here from
    // main's own book, not by the window (review).
    { const { lock, role } = approverRoleOf(STORE());
      if (lock && !(role && Rbac.can(role, 'inventory', 'create', { lockEnabled: true, limits: STORE()?.settings?.roleLimits }))) return { ok: false, error: 'not_permitted' }; }
    try { return { ok: slicerInbox.remove(id) }; }
    catch (e) { return { ok: false, error: e?.message || String(e) }; }
  });

  // ── "ACCEPT FILES FROM SLICERS (OCTOPRINT UPLOAD)" ────────────────────────
  // This computer's own switch (default off) and its API key, shown to whoever
  // may edit security, as the Mac's Settings ▸ Online pane.
  const slicerUploadState = () => {
    const rights = priceRights();
    const on = !!(connectorLocal && connectorLocal.acceptingUploads());
    return { ok: true, on, mayChange: rights.change, key: rights.change && connectorLocal ? connectorLocal.currentKey() : null };
  };
  ipcMain.handle('hub:slicer-upload-state', async () => slicerUploadState());
  ipcMain.handle('hub:slicer-upload-set', async (_e, arg) => {
    if (!connectorLocal) return { ok: false, error: 'off' };
    if (!priceRights().change) return { ok: false, error: 'not_permitted' };
    try { connectorLocal.setAcceptingUploads(!!(arg && typeof arg === 'object' && arg.on === true)); }
    catch (e) { return { ok: false, error: e?.message || String(e) }; }
    return slicerUploadState();
  });
  ipcMain.handle('hub:slicer-upload-regenerate', async () => {
    if (!connectorLocal) return { ok: false, error: 'off' };
    if (!priceRights().change) return { ok: false, error: 'not_permitted' };
    if (!connectorLocal.regenerateKey()) return { ok: false, error: 'keychain' };
    return slicerUploadState();
  });

// ── LAN Tunnel (localtunnel) ─────────────────────────────────────────────────
/** A phone's lost copies already written to sync-conflicts/ this run (their keys, the newest 1,000). */
const keptOverWifi = new Set();
let _tunnelInstance = null;

ipcMain.handle('hub:start-tunnel', async (_e, arg) => {
  const opts = (arg && typeof arg === 'object') ? arg : { port: arg };
  const { port, acknowledgedRisk } = opts;
  if (!acknowledgedRisk) {
    return { ok: false, error: 'Tunnel risk acknowledgement required' };
  }
  syncLanServerStoreFromDisk();
  const lanPin = resolveStoreSecret(STORE()?.settings?.lanApi?.pin, d => d?.settings?.lanApi?.pin);
  if (!lanPin) return { ok: false, error: 'Configure a LAN PIN before enabling remote tunnel' };
  if (_tunnelInstance) {
    try { _tunnelInstance.close(); } catch {}
    _tunnelInstance = null;
  }
  syncLanServerStoreFromDisk();
  const ownerPin = STORE()?.settings?.lanApi?.pin || '';
  if (!ownerPin || isStoreSecretMasked(ownerPin)) {
    return { ok: false, error: 'Set an owner LAN PIN before enabling the remote tunnel' };
  }
  if (!lanServer) {
    return { ok: false, error: 'Start the LAN server before enabling the tunnel' };
  }
  // REFUSE to start the tunnel when the PIN is too weak for public internet
  // exposure. (LAN-only mode never reaches here and keeps its existing
  // behaviour — weak PINs are tolerated on a trusted local network.)
  const pinWarning = weakTunnelPinWarning(lanPin, true);
  if (pinWarning) return { ok: false, error: pinWarning };
  const portNum = parseInt(port, 10) || (lanServer?.address?.()?.port) || 3219;
  // The public tunnel is an internet connection the shop asked for (P8).
  try { await require('./outbound-hook.js').ask('tunnel', 'https://localtunnel.me'); } catch (e) {
    if (e && e.code === 'outbound.blocked') return { ok: false, error: 'outbound.blocked', blocked: { purpose: e.purpose, reason: e.reason } };
    throw e;
  }
  try {
    // outbound: tunnel
    const localtunnel = require('localtunnel');
    const tunnel = await localtunnel({ port: portNum });
    _tunnelInstance = tunnel;
    tunnel.on('error', (err) => {
      _tunnelInstance = null;
      if (getMainWindow() && !getMainWindow().isDestroyed())
        getMainWindow().webContents.send('tunnel-status-changed', { active: false, error: String(err) });
    });
    tunnel.on('close', () => {
      _tunnelInstance = null;
      if (getMainWindow() && !getMainWindow().isDestroyed())
        getMainWindow().webContents.send('tunnel-status-changed', { active: false });
    });
    return { ok: true, url: tunnel.url };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('hub:stop-tunnel', async () => {
  if (_tunnelInstance) {
    try { _tunnelInstance.close(); } catch {}
    _tunnelInstance = null;
  }
  return { ok: true };
});

ipcMain.handle('hub:get-tunnel-url', async () => {
  if (!_tunnelInstance) return { ok: false };
  return { ok: true, url: _tunnelInstance.url };
});

// ── Feature R12-7: Embedded LAN REST API ────────────────────────────────────
let lanServer = null;

// ── PIN-PHONE GRACE (item 67; lib/pin-phone-grace.js) ─────────────────────
// The date phones still sending the PIN on every request must pair again by number by, and the
// phones seen doing it (for the owner: address, app build, last seen; at most 50, for 7 days).
let pinPhonesUntil = null;
const pinPhonesSeen = new Map();
const PIN_PHONES_MAX = 50;
// Pairing by number needs this computer's identity and its device list, as on the Mac: without both a
// desktop still pairs phones by PIN, so neither the 410 nor the grace applies.
const pairByNumberReady = () => !!(phonePairing && phonePairing.isEnabled() && lanIdentity && lanDevices);
// Listed only once the phone's PIN PASSED (a stranger's wrong PIN lists nothing), and dropped only
// once a request from that address carries a VERIFIED device signature (#3111 review, the Mac's same).
// The list is kept on this computer between runs (userData/pin-phones-seen.json, the Mac's same), so
// "refused since" still names the phones after a restart. Written when a row is added, removed or its
// build changes, and at most once a minute for a last-seen that only moved on.
let pinPhonesSeenWrittenAt = 0;
const savePinPhones = (force) => {
  if (!pinPhonesSeenLocal) return;
  const now = Date.now();
  if (!force && now - pinPhonesSeenWrittenAt < 60000) return;
  pinPhonesSeenWrittenAt = now;
  try { pinPhonesSeenLocal.write(PinPhoneGrace.keepRows([...pinPhonesSeen.values()], now)); } catch (_) { /* kept in memory */ }
};
const loadPinPhones = () => {
  let rows = [];
  try { rows = pinPhonesSeenLocal ? pinPhonesSeenLocal.read() : []; } catch (_) { rows = []; }
  // With what this run already holds (a server restarted in the same run keeps its newer last-seens).
  const merged = PinPhoneGrace.keepRows([...(Array.isArray(rows) ? rows : []), ...pinPhonesSeen.values()], Date.now());
  pinPhonesSeen.clear();
  for (const r of merged) pinPhonesSeen.set(r.address, r);
};
const forgetPinPhone = (req) => {
  if (pinPhonesSeen.delete(String((req.socket && req.socket.remoteAddress) || ''))) savePinPhones(true);
};
const notePinPhone = (req) => {
  const address = String((req.socket && req.socket.remoteAddress) || '');
  const now = Date.now();
  const had = pinPhonesSeen.get(address);
  // A request that names no build keeps the build already known for that address (the Mac's same).
  const build = PinPhoneGrace.buildOf(req.headers['user-agent']) || (had && had.build) || null;
  pinPhonesSeen.delete(address);
  pinPhonesSeen.set(address, { address, build, lastSeen: new Date(now).toISOString() });
  for (const [k, v] of pinPhonesSeen) {
    if (pinPhonesSeen.size <= PIN_PHONES_MAX && now - Date.parse(v.lastSeen) <= PinPhoneGrace.GRACE_MS) break;
    pinPhonesSeen.delete(k);
  }
  savePinPhones(!had || had.build !== build);
};
// For the owner's list in Settings (LAN): the date and the phones, newest first.
ipcMain.handle('hub:lan-pin-phones', async () => {
  const now = Date.now();
  const phones = [...pinPhonesSeen.values()].filter((p) => now - Date.parse(p.lastSeen) <= PinPhoneGrace.GRACE_MS).reverse();
  return { pairBy: pinPhonesUntil, phones };
});
// Stamp the date once, with pairing by code on: the book's, else this computer's copy, else now + 7
// days; the earlier when both differ; written to both. Decided again inside the write, so two
// computers starting together can only ever move it EARLIER (lib/pin-phone-grace.js stamp).
const stampPinPhonesUntil = () => {
  if (!pairByNumberReady()) { pinPhonesUntil = null; return; }
  loadPinPhones();
  let local = null;
  try { local = pinPhonesLocal ? pinPhonesLocal.read() : null; } catch (_) { local = null; }
  const nowIso = new Date().toISOString();
  const book = STORE()?.settings?.lanApi?.pinPhonesUntil || null;
  const want = PinPhoneGrace.stamp({ book, local, now: nowIso, codeOn: true });
  pinPhonesUntil = want;
  if (!want) return;
  // This computer's copy is written only once the BOOK holds the date (#3111 review): a copy ahead of
  // a failed book write would hold a date no other computer, and no restore, ever saw.
  const keepLocal = (d) => {
    if (d && d !== local && pinPhonesLocal) { try { pinPhonesLocal.write(d); } catch (_) { /* the book holds it */ } }
  };
  if (want === book) { keepLocal(want); return; }
  {
    Promise.resolve(updateStoreOnDisk((cur) => {
      const lanApi = (cur && cur.settings && cur.settings.lanApi) || {};
      const next = PinPhoneGrace.stamp({ book: lanApi.pinPhonesUntil || null, local: want, now: nowIso, codeOn: true });
      if (!next || next === lanApi.pinPhonesUntil) return cur;
      pinPhonesUntil = next;
      return { ...cur, settings: { ...cur.settings, lanApi: { ...lanApi, pinPhonesUntil: next } } };
    })).then(() => keepLocal(pinPhonesUntil))
      .catch(() => { /* not in the book, so not in this computer's copy either: decided again on the next start */ });
  }
};

ipcMain.handle('hub:start-lan-server', async (_e, { port = 3219, pin = '', bindLan = 'loopback' } = {}) => {
  const portNum = parseInt(port, 10);
  if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
    return { ok: false, error: 'Invalid port number (must be 1024–65535)' };
  }
  port = portNum;
  syncLanServerStoreFromDisk();
  // NEVER start on a book main could not read. This used to put an empty
  // book in its place, generate the intake token, PIN and calendar token
  // into it, and write that over the whole book on disk: every job, client
  // and setting, the operator lock with them (#2592 re-check, data loss).
  // A shop that has used Khayt always has settings by now; nothing is
  // written, and the window says why.
  const loaded = STORE();
  if (!loaded || typeof loaded !== 'object' || !loaded.settings || typeof loaded.settings !== 'object') {
    console.error('hub:start-lan-server: the book could not be read; not starting, nothing written');
    return { ok: false, error: 'store_unreadable' };
  }
  migrateLanApiSecrets(STORE());
  const storedPin = STORE()?.settings?.lanApi?.pin || '';
  if (!pin || isStoreSecretMasked(pin)) pin = storedPin;
  pin = String(pin || '').slice(0, 256); // cap PIN length to prevent DoS via giant string comparisons
  runningPin = pin;
  let intakeTokenGenerated = false;
  let intakePinGenerated = false;
  let calendarTokenGenerated = false;
  let intakePinValue = '';
  let intakeTokenValue = '';
  let calendarTokenValue = '';
  try {
    const tokResult = ensureLanIntakeToken(STORE());
    if (tokResult.generated) intakeTokenGenerated = true;
    intakeTokenValue = tokResult.token;
    const pinResult = ensureLanIntakePin(STORE());
    if (pinResult.generated) intakePinGenerated = true;
    intakePinValue = pinResult.pin; // plaintext — returned to renderer for display
    const calResult = ensureLanCalendarToken(STORE());
    if (calResult.generated) calendarTokenGenerated = true;
    calendarTokenValue = calResult.token;
    if (intakeTokenGenerated || intakePinGenerated || calendarTokenGenerated) await writeStoreToDisk(STORE());
  } catch (e) {
    console.error('ensureLanIntakeToken/ensureLanIntakePin failed:', e);
  }
  const bindHost = (bindLan === 'lan' || bindLan === 'all') ? '0.0.0.0' : '127.0.0.1';
  if (lanServer) {
    if (_tunnelInstance) {
      try { _tunnelInstance.close(); } catch {}
      _tunnelInstance = null;
    }
    lanServer.close();
    lanServer = null;
    if (lanAdvertiser) lanAdvertiser.stop();
  }
  stampPinPhonesUntil();
  // Brute-force tracking: { ip -> { count, resetAt } }
  const failedAttempts = new Map();
  // The whole-server PIN budget (lan-auth globalAuthThrottle; onGlobalPinBudget says who is on
  // it). Its state was lost when the gates moved into lib/lan-auth.js (#1179): never defined
  // here, so with the tunnel up every PIN check threw a ReferenceError and was answered
  // "Bad request" (found by the Dec 1 review's test, which reaches it from the LAN now).
  const _globalAuthThrottle = { count: 0, windowStart: 0, blockedUntil: 0 };
  // API token use (lib/api-tokens.js markUsed): decided again inside the write,
  // against the newest book, so two requests in one write cycle stamp once.
  const stampApiTokenUse = (tokenId, nowMs) => {
    let ApiTokens;
    try { ApiTokens = require('./api-tokens.js'); } catch (_) { return; }
    const live = STORE();
    if (!ApiTokens.markUsed(live && live.settings && live.settings.lanApi && live.settings.lanApi.apiTokens, tokenId, nowMs)) return;
    Promise.resolve(updateStoreOnDisk((cur) => {
      const lanApi = cur && cur.settings && cur.settings.lanApi;
      const next = ApiTokens.markUsed(lanApi && lanApi.apiTokens, tokenId, nowMs);
      if (!next) return cur;
      return { ...cur, settings: { ...cur.settings, lanApi: { ...lanApi, apiTokens: next } } };
    })).catch(() => { /* a stale date, never a failed request */ });
  };
  // Evict expired buckets. Entries were previously removed only on a successful auth for
  // that exact key, so every distinct (spoofable) client id left a permanent entry — a
  // remote memory-exhaustion DoS through the tunnel. The webhook replay guard sweeps; this
  // applies the same pattern. Hard cap is a last-resort backstop if sweeping cannot keep
  // up, dropping the oldest-inserted keys (Map preserves insertion order).
  const MAX_FAILED_ATTEMPT_KEYS = 5000;
  const intakePinAttempts = new Map();
  const intakeSubmitAttempts = new Map();
  const intakeSessionGrantAttempts = new Map();
  const surveyAttempts = new Map();
  const SURVEY_SUBMIT_LIMIT = 30;
  const INTAKE_SUBMIT_LIMIT = 20;
  const INTAKE_SESSION_GRANT_LIMIT = 40;
  const INTAKE_SUBMIT_WINDOW_MS = 60 * 60 * 1000;
  const intakeSessions = new Map();
  const INTAKE_COOKIE = 'khayt_intake';
  // ── THE QUEUE PAGE'S SESSION ─────────────────────────────────────────────
  // A browser used to open the queue as `/?pin=1234`, and the page reloads
  // itself — so the PIN sat in the address bar, the history and every reload,
  // in clear over plain HTTP. Now a PIN (a bookmark's, or the form's) is traded
  // ONCE for this cookie and the browser sent back to a clean address. The
  // Mac's LanServer does the same (khayt_lan, 12 h, SameSite=Strict).
  const queueSessions = new Map();
  const QUEUE_COOKIE = 'khayt_lan';
  const QUEUE_SESSION_MS = 12 * 60 * 60 * 1000;
  const MAX_QUEUE_SESSIONS = 200;
  const grantQueueSession = () => {
    const now = Date.now();
    for (const [k, until] of queueSessions) if (until <= now) queueSessions.delete(k);
    while (queueSessions.size >= MAX_QUEUE_SESSIONS) queueSessions.delete(queueSessions.keys().next().value);
    const token = crypto.randomBytes(32).toString('hex');
    queueSessions.set(token, now + QUEUE_SESSION_MS);
    return token;
  };
  const hasQueueSession = (req) => {
    const token = parseRequestCookies(req)[QUEUE_COOKIE];
    const until = token && queueSessions.get(token);
    if (!until) return false;
    if (until <= Date.now()) { queueSessions.delete(token); return false; }
    return true;
  };
  // The tunnel's own name is ours too while it runs (hostIsLocal's alsoAllow).
  const tunnelHostname = () => {
    try { return _tunnelInstance && _tunnelInstance.url ? new URL(_tunnelInstance.url).hostname : ''; }
    catch (_) { return ''; }
  };
  // Public model pricing (R5). Deliberately its own limits: this route parses a
  // mesh, which is far more expensive per request than recording a form, and it
  // accepts a body two orders of magnitude larger than any other public route.
  const ESTIMATE_MAX_BYTES = 32 * 1024 * 1024;
  // Per IP per window. A shop that publishes its intake form widely can raise
  // this; the default is deliberately low because each request parses a mesh.
  const ESTIMATE_LIMIT_DEFAULT = 12;
  const estimateAttempts = new Map();
  // How many uploads may be held in memory at once, across every caller. The
  // per-IP limit above bounds requests per hour; it does not bound how many
  // 32 MB bodies are buffered simultaneously, and 20 concurrent uploads is
  // 640 MB in the main process regardless of anybody's hourly allowance. This
  // is the only one of the three bounds a spoofed X-Forwarded-For cannot move.
  const ESTIMATE_MAX_IN_FLIGHT = 3;
  // Above this, a customer upload is priced but NOT analysed for print risk.
  //
  // The mesh analysis needs the triangle list, and a triangle list is several
  // times the size of the file it came from: a binary STL is 50 bytes per
  // triangle on the wire and roughly 200 as JavaScript objects. Letting that run
  // on the full 32 MB cap would take the worst case this bound was chosen for —
  // 3 × 32 MB ≈ 96 MB — past 600 MB, on an endpoint that answers strangers.
  //
  // 8 MB is about 160k triangles, so three of them add ~120 MB rather than
  // ~570 MB. Bigger uploads still get their price; they just do not get the
  // triage, which is the right thing to drop under pressure.
  const ESTIMATE_RISK_MAX_BYTES = 8 * 1024 * 1024;
  let estimatesInFlight = 0;

  // `/api/library/{id}/thumb` and `/estimate`; the id is percent-encoded.
  const LIBRARY_ITEM_RE = /^\/api\/library\/([^/]+)\/(thumb|estimate)$/;
  const THUMB_MIME = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' };

  /**
   * A library model's own file, read for pricing. Only from the record's own
   * folder (`printLibrary.itemDir`), by the file's base name, and fetched back
   * first when the library has moved it to online storage. Null when there is
   * nothing to read; `{tooLarge}` past the estimate cap, which is checked
   * before a byte is read.
   */
  async function libraryModelBytes(rec) {
    if (!printLibrary || typeof printLibrary.itemDir !== 'function') return null;
    const dir = printLibrary.itemDir(rec.id);
    const full = path.resolve(dir, path.basename(String(rec.sourceFile.filename)));
    if (path.dirname(full) !== path.resolve(dir)) return null;
    if (typeof printLibrary.rehydrate === 'function') {
      const back = await printLibrary.rehydrate(full);
      if (!back || !back.ok) return null;
    }
    let st;
    try { st = await fs.promises.stat(full); } catch (_) { return null; }
    if (!st.isFile()) return null;
    if (st.size > ESTIMATE_MAX_BYTES) return { tooLarge: true };
    return { bytes: await fs.promises.readFile(full) };
  }

  /** A library model's picture: in the book (older records) or beside the model. */
  function sendLibraryThumb(res, rec) {
    const none = () => { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Not found' })); };
    const send = (mime, bytes) => {
      res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'private, max-age=86400', 'Content-Length': bytes.length });
      res.end(bytes);
    };
    const src = rec ? ThumbStore.thumbSource(rec) : { kind: 'none' };
    if (src.kind === 'store') {
      const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/.exec(src.src);
      if (!m) { none(); return; }
      send(THUMB_MIME[m[1]], Buffer.from(m[2], 'base64'));
      return;
    }
    if (src.kind !== 'disk' || !printLibrary || typeof printLibrary.itemDir !== 'function') { none(); return; }
    const name = path.basename(src.file);
    const mime = THUMB_MIME[path.extname(name).slice(1).toLowerCase()];
    if (!mime) { none(); return; }
    fs.promises.readFile(path.join(printLibrary.itemDir(rec.id), name))
      .then((bytes) => send(mime, bytes), none);
  }
  // Tunnel-mode backstop for the per-IP limit, which is keyed on a header the
  // caller controls once the tunnel is up. See globalWindowGate.
  const _globalEstimateGate = { count: 0, windowStart: 0 };
  // What the server told a given visitor, so the figure attached to their
  // submitted request is OUR number and not one their browser posted back to us.
  const estimateLedger = createEstimateLedger({ newId: () => uniqueLanId('est') });
  const INTAKE_SESSION_MS = 4 * 60 * 60 * 1000;
  const LOCKOUT_MS = 60_000;     // 1-minute lockout after 10 failures
  const MAX_BODY   = 1_048_576; // 1 MB body limit
  // Idempotency-Key on the create routes (lib/lan-idempotency.js): what each
  // key answered, for 10 minutes, per signed device or the PIN.
  const idempotent = LanIdempotency.createStore();
  // Raised for /api/expense ONLY, and nothing else: a phone photo is a few MB
  // before base64 adds a third on top, and it does not fit the limit that suits
  // a JSON payload. Two numbers rather than one, so the decoded image is capped
  // even if the transport somehow is not.
  const MAX_RECEIPT_BYTES = 6 * 1_048_576;                 // the image itself
  const MAX_RECEIPT_BODY  = Math.ceil(MAX_RECEIPT_BYTES * 4 / 3) + 8192; // + base64 + JSON
  // A job photo from a paired phone: the JPEG itself, not base64, so the
  // order editor's own 8 MB cap. A signed body is read up to MAX_RECEIPT_BODY
  // (just over this) before it is judged, so a photo at the cap reaches the route.
  const MAX_JOB_PHOTO_BYTES = 8 * 1_048_576;
  const parseLanJsonBody = (body, fallback = {}) => {
    const raw = String(body || '').trim();
    if (!raw) return fallback;
    return safeJsonParse(raw);
  };
  const quoteExpiredHtml = () => LanQuotePage.notice('expired');
  // A signed request (lib/lan-devices.js) has a MAC over its body, so the body
  // is read before any route runs, judged, and handed on as a stream of its
  // own that the routes read as they always have. A request without the
  // device headers goes straight through, untouched. The verdict is only
  // consulted where the owner PIN is: everywhere else it means nothing.
  // A request carrying an Idempotency-Key is read the same way, so the key's
  // fingerprint is taken over the exact bytes the route then reads (the
  // device check runs only where there are device headers).
  //
  // WHAT IS READ INTO MEMORY BEFORE ANY ROUTE (pre-release review, Dec 1). This runs before
  // the Host check and auth, so it is bounded on every axis:
  //   - only a device-signed request (its MAC is over the body), or an Idempotency-Key on one
  //     of the four create routes (LanIdempotency.applies). A key on any other path, or a
  //     route that does not need the bytes up front, streams on untouched: the route's own
  //     limits apply. (Any request carrying either header used to be read, on any path.)
  //   - MAX_BODY (1 MB) per request, except the two that carry a photo: POST /api/expense and
  //     POST /api/orders/:id/photos, MAX_RECEIPT_BODY. A Content-Length over it is refused
  //     before a byte is read; a body that grows past it is refused at once and the
  //     connection closed, not read to the end.
  //   - BUFFER_TOTAL_MAX bytes and BUFFER_MAX_REQUESTS requests being read at once, for the
  //     whole server: past either, 503 and the connection closed.
  //
  // AND IT CANNOT BE STARVED (pre-release security review, Dec 2, MED-1). The 16 slots were
  // the whole server's, held for as long as a body trickled in (the 300 s request limit), and
  // any x-khayt-device header, junk included, took one: 16 slow sockets from one machine on
  // the Wi-Fi, or from the internet through the tunnel, made every signed phone request 503.
  // Now, before a byte is read:
  //   - a Host that is not this computer's (or the tunnel's own name) is refused, 421;
  //   - a device id nobody enrolled is not read at all: the route refuses it, device-unknown;
  //   - one address holds at most PRE_BODY_PER_ADDRESS of the slots (through the tunnel, the
  //     forwarded client, as the lockouts count it), so it cannot take them all;
  //   - a body that goes PRE_BODY_IDLE_MS without a byte is dropped (408), so a slot is not
  //     held by a socket that stopped sending.
  const BUFFER_TOTAL_MAX = 32 * 1_048_576;
  const BUFFER_MAX_REQUESTS = 16;
  const PRE_BODY_PER_ADDRESS = 4;
  const PRE_BODY_IDLE_MS = 15 * 1000;
  // Bodies read for a request that names NO enrolled device (an Idempotency-Key create, with a
  // PIN or token nobody has checked yet), across every address: at most this many of the 16,
  // so anonymous trickles can never take the slots paired phones and slicers need (review of
  // #2891, Dec 2).
  const PRE_BODY_ANONYMOUS_MAX = 4;
  const preBody = (deps && deps.lanPreBody) || {};   // tests only: the limits, how an address is told, who is enrolled
  const perAddressMax = Number.isInteger(preBody.perAddress) ? preBody.perAddress : PRE_BODY_PER_ADDRESS;
  const preBodyIdleMs = Number.isFinite(preBody.idleMs) ? preBody.idleMs : PRE_BODY_IDLE_MS;
  const preBodyAddressOf = typeof preBody.addressOf === 'function' ? preBody.addressOf
    : (r) => preBodyAddress(r.socket && r.socket.remoteAddress, r.headers['x-forwarded-for'], !!_tunnelInstance);
  // Enrolled (or recently signed out)? A throw (the sealed key file not readable for a moment,
  // lan-devices load()) is "unknown", as verify() always answered it: never an unanswered
  // request (review of #2891, Dec 2).
  const deviceKnown = (id) => {
    try {
      if (typeof preBody.knows === 'function') return !!preBody.knows(id);
      return !!(lanDevices && typeof lanDevices.knows === 'function' && lanDevices.knows(id));
    } catch (_) { return false; }
  };
  let bufferedBytes = 0, bufferingNow = 0, anonymousNow = 0;
  const bufferingBy = new Map();   // address -> bodies being read for it now
  const bodyRouteOf = (url) => {
    const p = String(url || '').split('?')[0].replace(/\/$/, '');
    return p === '/v1' || p.startsWith('/v1/') ? '/api' + p.slice(3) : p;
  };
  const bigBodyRoute = (method, p) => method === 'POST'
    && (p === '/api/expense' || /^\/api\/orders\/[^/]+\/photos$/.test(p));
  // ── A LINGERING CLOSE after a refusal (lan-body-limits flake, Dec 3) ─────────────────────
  //
  // Destroying the socket the moment the refusal was written sent a TCP RST whenever the client
  // was still sending (an oversized upload always is): unread data on a closed socket is reset,
  // and the client then DROPS the 413 it had not read yet — the phone saw "connection reset",
  // not "too large". So the socket is half-closed (FIN after the response), what is still in
  // flight is read and THROWN AWAY (never buffered: the body reader is already `done`), and the
  // socket is destroyed when the client closes its side, after REFUSE_LINGER_BYTES more, or
  // after REFUSE_LINGER_MS — whichever comes first. The 1 MB limit itself is unchanged.
  const REFUSE_LINGER_MS = 2000;
  const REFUSE_LINGER_BYTES = 4 * 1048576;
  const lingering = new WeakSet();   // reached from 'finish' and from Node's destroySoon: once
  const lingerClose = (rawReq) => {
    const sock = rawReq && rawReq.socket;
    if (!sock || sock.destroyed || lingering.has(sock)) return;
    lingering.add(sock);
    let seen = 0;
    let timer = null;
    const kill = () => { if (timer) clearTimeout(timer); try { sock.destroy(); } catch (_) { /* gone */ } };
    timer = setTimeout(kill, REFUSE_LINGER_MS);
    if (timer.unref) timer.unref();
    sock.on('data', (c) => { seen += c.length; if (seen > REFUSE_LINGER_BYTES) kill(); });
    sock.once('end', kill);
    sock.once('close', () => { if (timer) clearTimeout(timer); });
    try { sock.end(); } catch (_) { kill(); return; }
    try { rawReq.resume(); } catch (_) { /* gone */ }
    try { sock.resume(); } catch (_) { /* gone */ }
  };
  const refuseBody = (res, rawReq, status, reason) => {
    // Node's server would destroySoon() this Connection: close socket when the response is
    // flushed — the same reset. This one socket lingers instead.
    const sock = rawReq && rawReq.socket;
    if (sock && !sock.destroyed) sock.destroySoon = () => lingerClose(rawReq);
    try {
      setLanHtmlSecurityHeaders(res);
      res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
      const error = status === 413 ? 'Payload too large' : status === 421 ? 'host-not-local'
        : status === 408 ? 'Request body too slow' : 'Busy: try again shortly';
      res.end(JSON.stringify({ ok: false, reason, error }));
    } catch (_) { /* gone */ }
    // Stop TAKING it in: the rest of an oversized body is read and dropped, never kept, while
    // the 413 reaches the client (lingerClose).
    res.on('finish', () => lingerClose(rawReq));
  };

  const withSignedBody = (rawReq, res, next) => {
    const hasDevice = rawReq.headers['x-khayt-device'] != null;
    const bodyRoute = bodyRouteOf(rawReq.url);
    const idemCreate = rawReq.headers['idempotency-key'] != null && LanIdempotency.applies(rawReq.method, bodyRoute);
    if (!hasDevice && !idemCreate) { next(rawReq, null, null); return; }
    // The Host first: every route refuses a foreign one anyway (DNS rebinding), so it is not
    // read for. The tunnel's own name is this computer's while it runs.
    if (!hostIsLocal(rawReq.headers.host, tunnelHostname())) { refuseBody(res, rawReq, 421, 'host-not-local'); return; }
    // A device nobody enrolled: nothing to verify a body against. Not read; refused by the
    // route exactly as before (device-unknown), unless an Idempotency-Key create stands alone.
    if (hasDevice && !deviceKnown(rawReq.headers['x-khayt-device'])) {
      next(rawReq, { ok: false, reason: 'device-unknown' }, null);
      return;
    }
    const anonymous = !hasDevice;
    const limit = bigBodyRoute(rawReq.method, bodyRoute) ? MAX_RECEIPT_BODY : MAX_BODY;
    const declared = Number(rawReq.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) { refuseBody(res, rawReq, 413, 'too-large'); return; }
    const addr = String(preBodyAddressOf(rawReq) || '?');
    if (bufferingNow >= BUFFER_MAX_REQUESTS || bufferedBytes >= BUFFER_TOTAL_MAX
      || (bufferingBy.get(addr) || 0) >= perAddressMax
      || (anonymous && anonymousNow >= PRE_BODY_ANONYMOUS_MAX)) { refuseBody(res, rawReq, 503, 'busy'); return; }
    bufferingNow++;
    if (anonymous) anonymousNow++;
    bufferingBy.set(addr, (bufferingBy.get(addr) || 0) + 1);
    const chunks = [];
    let size = 0, done = false, idle = null;
    const release = () => {
      if (done) return;
      done = true; bufferingNow--; bufferedBytes -= size;
      if (anonymous) anonymousNow--;
      const n = (bufferingBy.get(addr) || 1) - 1;
      if (n > 0) bufferingBy.set(addr, n); else bufferingBy.delete(addr);
      if (idle) { clearTimeout(idle); idle = null; }
    };
    const arm = () => {
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => { if (done) return; chunks.length = 0; release(); refuseBody(res, rawReq, 408, 'slow'); }, preBodyIdleMs);
      if (idle.unref) idle.unref();
    };
    arm();
    rawReq.on('close', release);
    rawReq.on('data', (c) => {
      if (done) return;
      arm();
      size += c.length;
      bufferedBytes += c.length;
      if (size > limit) { chunks.length = 0; release(); refuseBody(res, rawReq, 413, 'too-large'); return; }
      if (bufferedBytes > BUFFER_TOTAL_MAX) { chunks.length = 0; release(); refuseBody(res, rawReq, 503, 'busy'); return; }
      chunks.push(c);
    });
    rawReq.on('error', release);
    rawReq.on('end', () => {
      if (done) return;   // already refused
      const body = Buffer.concat(chunks);
      release();
      let device = null;
      if (hasDevice) {
        try {
          device = lanDevices
            ? lanDevices.verify({ headers: rawReq.headers, method: rawReq.method, target: rawReq.url, body, pin })
            : { ok: false, reason: 'device-unknown' };
        } catch (_) { device = { ok: false, reason: 'device-unknown' }; }
      }
      const req = new PassThrough();
      Object.assign(req, {
        method: rawReq.method, url: rawReq.url, headers: rawReq.headers, rawHeaders: rawReq.rawHeaders,
        httpVersion: rawReq.httpVersion, socket: rawReq.socket, connection: rawReq.socket,
      });
      req.end(body);
      next(req, device, body);
    });
  };
  return new Promise(resolve => {
    try {
      const onRequest = (rawReq, res) => withSignedBody(rawReq, res, (req, device, signedBody) => {
        try {   // nothing below may throw without answering — see the catch.
        // Set ONCE, for every response, before any route runs.
        //
        // These were applied per-route, at sixteen call sites, and the page that
        // matters most had been missed: GET /intake — the intake form itself,
        // the one page a shop hands to its customers and the only public surface
        // that takes their input — went out with no CSP, no X-Frame-Options, no
        // nosniff and no Referrer-Policy, while the quote and tracking pages had
        // all four. So did the 429 shown when intake sessions are rate-limited,
        // and five of the quote-approval error pages.
        //
        // Nothing was wrong with any of the sixteen calls. The defect is that
        // the protection was OPT-IN: a route that forgets is a route that ships
        // unprotected, and it looks exactly like a route that did not need it.
        // The same shape as everything else found this week — a guard that is
        // absent rather than broken, and therefore silent.
        //
        // Applying to JSON responses too is deliberate rather than sloppy:
        // nosniff and DENY are correct on an API response as well, and a CSP on
        // JSON constrains nothing that was going to run anyway.
        setLanHtmlSecurityHeaders(res);
        const url = new URL(req.url, `http://localhost:${port}`);
        const ip = tunnelClientIp(req.socket.remoteAddress, req.headers['x-forwarded-for'], !!_tunnelInstance);
        // Lockouts and rate limits count per IPv6 /64, not per address (lan-auth lockoutKeyOf).
        const rateKey = lockoutKeyOf(ip);
        const isWriteRequest = req.method !== 'GET' && req.method !== 'HEAD';
        const rawPathname = url.pathname.replace(/\/$/, '');
        // `/v1` is the documented, versioned public surface (KHAYT-3.0-PUBLIC-API-SPEC §1).
        // It maps onto exactly the same handlers as the long-standing `/api` routes, which
        // remain a permanent alias for the iOS companion and the PWA/kiosk callers.
        const isV1 = rawPathname === '/v1' || rawPathname.startsWith('/v1/');
        const pathname = isV1 ? ('/api' + rawPathname.slice(3)) : rawPathname;

        // ── A CONNECTOR'S KEY OPENS /api/connectors/… AND NOTHING ELSE ────
        // Asked of every request naming a connector in x-khayt-device, signed
        // or not, before any other route (the Mac's connectorRefusal).
        if (connectorRoutes) {
          const scoped = connectorRoutes.refusal(req.headers, pathname);
          if (scoped) {
            res.writeHead(scoped.status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(scoped.body));
            return;
          }
        }

        // ── A PHONE ASKS TO PAIR BY CODE (C1) ─────────────────────────────
        // No PIN and no signature: the commit, reveal, poll and cancel carry
        // their own proof (the poll secret), and nothing is enrolled until a
        // person approves on this computer. Exact paths; 404 while off.
        if (pathname === PHONE_PAIR_PATH || pathname.startsWith(PHONE_PAIR_PATH + '/')) {
          phonePairRoute(req, res, pathname);
          return;
        }

        // ── PIN PAIRING FOR PHONES IS RETIRED (item 48, Option B) ─────────
        // While pairing by code is on, enrolling a phone on the owner PIN answers 410 and enrols
        // nothing. Answered HERE, before any PIN is read, checked or counted, so the answer is the
        // same whatever PIN was sent (right, wrong, none, or while locked out). The Mac answers the
        // same (test/fixtures/pin-pairing-retired-vectors.json).
        if ((pathname === '/api/devices' || pathname === '/v1/devices') && req.method === 'POST' && pairByNumberReady()) {
          res.writeHead(410, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(PIN_PAIRING_RETIRED));
          return;
        }

        // ── PHONES STILL ON THE PIN: SEVEN DAYS' GRACE (item 67) ──────────
        // A PIN-only phone request (x-khayt-pin, no x-khayt-device, User-Agent "KhaytCompanion/…")
        // gets x-khayt-pair-by on every answer while a date is set, and from the date on is answered
        // 401 pair-by-number-required HERE, before the PIN is read or counted. Everything else is
        // untouched (test/fixtures/pin-phone-grace-vectors.json).
        let pinPhoneAsked = false;
        if (device && device.ok === true) forgetPinPhone(req);
        if (pinPhonesUntil && pairByNumberReady()) {
          // The earlier of the date stamped at start and the book's now (a book synced from the Mac can
          // only bring it EARLIER): the date never moves later.
          const live = STORE()?.settings?.lanApi?.pinPhonesUntil;
          const until = PinPhoneGrace.stamp({ book: live || null, local: pinPhonesUntil, codeOn: true }) || pinPhonesUntil;
          const grace = PinPhoneGrace.decide({ headers: req.headers, now: new Date().toISOString(), until });
          if (grace.pairBy) {
            res.setHeader('x-khayt-pair-by', grace.pairBy);
            if (grace.answer === 401) {
              res.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
              res.end(JSON.stringify(PinPhoneGrace.afterBody(grace.pairBy)));
              return;
            }
            pinPhoneAsked = true;   // listed for the owner only once its PIN passes, below
          }
        }

        // Routes that are always public regardless of PIN configuration.
        // NOTE: /order/:id/approve POST is public (quote → pending only).
        // Legacy POST /order/:id with {action:"approve"} is also public for compatibility.
        const isIntakePublicGet = pathname === '/intake' && req.method === 'GET';
        const isIntakeSessionPost = pathname === '/api/intake/session' && req.method === 'POST';
        const isIntakeSubmitPost = pathname === '/api/intake' && req.method === 'POST';
        // Same standing as the intake submit: reachable without the shop's PIN
        // (a customer does not have one) but still gated on an intake session.
        const isIntakeEstimatePost = pathname === '/api/intake/estimate' && req.method === 'POST';
        const isQuoteApprovePost = req.method === 'POST' && /^\/order\/[^/]+\/approve$/.test(pathname);
        const isLegacyQuoteApprovePost = req.method === 'POST' && /^\/order\/[^/]+$/.test(pathname);
        const isQuotePageGet = req.method === 'GET' && /^\/order\/[^/]+\/quote$/.test(pathname);
        // ── ROUTES THAT AUTHENTICATE THEMSELVES ───────────────────────────
        //
        // Everything in this list carries its OWN check — a per-order tracking
        // token, a calendar token, a webhook secret — and must therefore be
        // exempt from the owner-PIN gate below. Not because it is unprotected,
        // but because the gate answers 401 BEFORE the route's own check ever
        // runs, and the customer holding a tracking link has no PIN to send.
        //
        // `/status/` and `/calendar.ics` were missing from it. Both verify a
        // token; neither could be reached once the shop set a PIN — which the
        // app pushes every shop to do, because writes require one. The tell was
        // that `/order/:id` (in this list) served the same tracking token
        // happily while `/status/:id` (not in it) refused the same link, and
        // that the Mac app served both. A route added here must ALWAYS carry
        // its own auth; `test/lan-self-authenticating-routes.test.js` speaks
        // HTTP to each of them and is the guard against the next omission.
        const isAlwaysPublic = pathname === '/api/status' ||
          // Signs a phone's nonce with this computer's key; proves nothing about
          // the PIN and reveals nothing (lib/lan-identity.js).
          (pathname === '/api/proof' && req.method === 'GET') ||
          (pathname.startsWith('/order/') && req.method === 'GET') ||
          isQuoteApprovePost || isLegacyQuoteApprovePost || isQuotePageGet ||
          pathname === '/manifest.json' || pathname === '/sw.js' ||
          pathname === '/icon-192.png' || pathname === '/icon-512.png' ||
          pathname === '/icon-maskable-512.png' ||
          pathname.startsWith('/api/webhook/printer/') ||
          pathname === '/api/webhook/salla' ||
          pathname === '/api/webhook/zid' ||
          pathname === '/api/webhook/smsa' ||
          pathname === '/api/webhook/aramex' ||
          pathname === '/api/webhook/spl';
        const isSurveyEndpoint = pathname === '/api/survey' && req.method === 'POST';
        // The queue page and its PIN form gate themselves (checkPinForGet with
        // the bookmark's or the form's PIN, then a session cookie), below.
        const isQueuePage = (pathname === '/' || pathname === '') && req.method === 'GET';
        const isQueueSession = pathname === '/session' && (req.method === 'GET' || req.method === 'POST');

        // ── EXEMPT FROM THE PIN, BUT NOT THEREFORE PUBLIC ─────────────────
        //
        // These carry their own check — `/status/:id` a per-order tracking
        // token, `/calendar.ics` a calendar token — so the owner-PIN gate must
        // not answer 401 before that check is ever reached. The customer
        // holding a tracking link has no PIN to send, and neither has a
        // calendar app; both routes returned 401 to a perfectly good token for
        // any shop that had set one, which is every shop that writes through
        // the API, because writes require one.
        //
        // SEPARATE FROM `isAlwaysPublic` ON PURPOSE. That list also grants
        // `Access-Control-Allow-Origin: *`, and these two must not have it:
        // `/calendar.ics` accepts the owner PIN as an alternative to its token,
        // so a wildcard would let any web page in the world guess the shop's
        // PIN through the shop's own browser. Exempting a route from the PIN
        // and opening it to every origin are different questions, and the one
        // list was answering both.
        const isSelfAuthenticated =
          (pathname.startsWith('/status/') && req.method === 'GET') ||
          (pathname === '/calendar.ics' && req.method === 'GET');

        // ── Scoped API tokens (automation) ────────────────────────────────
        // Additive to the PIN: humans and the iOS app keep using x-khayt-pin; automation
        // sends `Authorization: Bearer khayt_…`. A token grants ONLY its scopes — a
        // read-scoped token on a write is 403, never silently allowed. Tokens are stored
        // hashed, so verification is a constant-time hash compare.
        let apiTokenRec = null;
        // A token only stands in for the owner PIN on routes that are part of the scope
        // model AND whose scope it holds. On an unscoped route (a page, the kiosk shell)
        // it must NOT widen access — the PIN still applies. Without this, a token scoped
        // to e.g. machines:read could fetch any PIN-gated page.
        let apiTokenScoped = false;
        // Reuse the existing per-IP brute-force bucket for bad bearer tokens (10/min → 429),
        // keyed separately so it can't be confused with PIN failures.
        // Per IPv6 /64 like every other counter (rateKey), not per address (Mac LAN audit 4).
        const apiTokKey = rateKey + ':apitok';
        const isApiTokenLocked = () => {
          return isLockedOut(failedAttempts.get(apiTokKey), Date.now());
        };
        const recordApiTokenFailure = () => {
          const now = Date.now();
          const d = failedAttempts.get(apiTokKey) || { count: 0, resetAt: 0 };
          failedAttempts.set(apiTokKey, bumpFailure(d, now, { lockoutMs: LOCKOUT_MS }));
          sweepFailedAttempts(failedAttempts, now, MAX_FAILED_ATTEMPT_KEYS);
        };
        if (!isAlwaysPublic) {
          let ApiTokens = null;
          try { ApiTokens = require('./api-tokens.js'); } catch (_) { ApiTokens = null; }
          const bearer = ApiTokens ? ApiTokens.bearerFromHeader(req.headers['authorization']) : null;
          if (bearer) {
            // The token BEFORE the lockout (#3103 review): a right token (32 random bytes) passes whatever the
            // lockout says, so one device's wrong guesses cannot lock every client on its /64 out of their
            // own token. Only a wrong one meets the lockout, and is counted.
            const tokens = (STORE().settings && STORE().settings.lanApi && STORE().settings.lanApi.apiTokens) || [];
            apiTokenRec = ApiTokens.verifyToken(bearer, tokens);
            if (!apiTokenRec && isApiTokenLocked()) {
              res.writeHead(429, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: 'Too many attempts — try again in 1 minute' }));
              return;
            }
            if (!apiTokenRec) {
              recordApiTokenFailure();
              res.writeHead(401, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: 'invalid_token' }));
              return;
            }
            const need = ApiTokens.requiredScope(isV1 ? rawPathname : pathname.replace('/api', '/v1'), req.method);
            apiTokenScoped = !!(need && ApiTokens.hasScope(apiTokenRec, need));
            if (need && !ApiTokens.hasScope(apiTokenRec, need)) {
              res.writeHead(403, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: 'insufficient_scope', required: need }));
              return;
            }
            // When it was last used, for Settings' token list — at most once
            // an hour per token, so a busy integration is not a store write
            // per request. Inside the write chain, and never awaited: a
            // failed stamp costs a stale date, never the request.
            stampApiTokenUse(apiTokenRec.id, Date.now());
          }
        }

        // ── A PAIRED SLICER PLUGIN'S OWN ROUTES (connector-routes.js) ──────
        // Exact paths; all of /api/connectors/… is the ordinary 404 while
        // "Pair a slicer" is off. The file upload was answered at its head.
        if (connectorRoutes && connectorRoutes.handle(req, res, pathname, device, signedBody)) return;
        // ── KHAYT AS AN OCTOPRINT HOST: the slicer's "Test" (slicer-upload.js)
        if (slicerUpload && pathname === '/api/version' && (req.method === 'GET' || req.method === 'HEAD')) {
          slicerUpload.version(req, res);
          return;
        }

        // A signed request that fails is told why, so the phone knows whether
        // to fix its clock, enrol again or give up (docs/LAN_API.md).
        const sendDeviceRefusal = () => {
          const out = { reason: device.reason };
          if (device.now != null) out.now = device.now;
          const body = Buffer.from(JSON.stringify(out));
          const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' };
          // A `device-revoked` is signed when the request's own signature
          // verified under the key the phone had (lib/lan-devices.js, as the
          // Mac's #2643): the phone wipes its key and book only on a signed
          // one, so a device on the Wi-Fi cannot sign it out.
          if (device.reason === 'device-revoked' && device.replyKey && device.replyNonce) {
            headers['x-khayt-reply-mac'] = LanDeviceKeys.replyMac(device.replyKey, device.replyNonce, 401, body);
          }
          if (device.reason === 'device-revoked') headers['Cache-Control'] = 'no-store';
          res.writeHead(401, headers);
          res.end(body);
        };
        const requirePin = isWriteRequest && !isSurveyEndpoint && !isAlwaysPublic && !isIntakeSessionPost && !isIntakeSubmitPost && !isIntakeEstimatePost;
        // ── A PHONE'S ROLE, ON EVERY REQUEST IT SIGNS (C9) ────────────────
        // Asked wherever a device signature is accepted in place of the PIN
        // (the gate below and checkPinForGet), once per request, BEFORE the
        // route runs, of the shared rule (lib/device-roles.js allowsRequest)
        // with the path the router routes on and the body the route will
        // read. A route the rule does not name, a path holding an encoded
        // slash, a dot segment or a control character, and a device with no
        // record are the owner's. Refused 403 {"reason":"role-scope",
        // "required":…}, signed back (x-khayt-reply-mac) because the phone
        // acts on it; only ever after this request's own signature passed.
        let roleAsked = false;
        const roleRefused = () => {
          if (roleAsked || !device || device.ok !== true) return false;
          roleAsked = true;
          let verdict = { ok: false, required: 'owner' };
          try {
            const rec = lanDevices ? lanDevices.rulesRecord(device.deviceId) : null;
            if (rec) {
              verdict = DeviceRoles.allowsDeviceRequest(rec, pathname, req.method,
                signedBody ? signedBody.toString('utf8') : '', jobWritten(pathname, req.method));
            }
          } catch (_) { verdict = { ok: false, required: 'owner' }; }
          // A printer command also meets the shop's own per-printer limits
          // (Roles ▸ Printers: "control" unticked for operators), the same
          // check the desktop's own buttons make (lib/rbac.js canPrinter, as
          // lib/main/printer-permission.js asks it). A phone's role always
          // applies, so the lock reads as on (review of 4.12.0, MED-5).
          // The three Send to printer routes are judged on "send", the rest on
          // "control" (PhoneSendHost.printerVerb), from the SAME path the router
          // routes on: a send is never let through as a control (the Mac's H1, #3519).
          if (verdict && verdict.ok === true && verdict.required === 'machines:control' && verdict.role !== 'owner') {
            let limits = null;
            try { const s = STORE(); limits = s && s.settings ? s.settings.roleLimits : null; } catch (_) { limits = null; }
            const verb = PhoneSendHost.printerVerb(pathname);
            if (!Rbac.canPrinter(verdict.role, verb, { lockEnabled: true, limits })) {
              verdict = { ok: false, required: 'machines:control', limit: `printers.${verb}` };
            }
          }
          if (verdict && verdict.ok === true) return false;
          sendSigned(403, Object.assign({ reason: 'role-scope', required: (verdict && verdict.required) || 'owner' },
            verdict && verdict.limit ? { limit: verdict.limit } : {}));
          return true;
        };
        // An answer signed with x-khayt-reply-mac under the key of the device
        // whose signature on THIS request verified (the Mac's signedForPhone).
        const sendSigned = (status, obj) => {
          const body = Buffer.from(JSON.stringify(obj));
          const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
          if (device && device.ok === true && device.replyKey && device.replyNonce) {
            headers['x-khayt-reply-mac'] = LanDeviceKeys.replyMac(device.replyKey, device.replyNonce, status, body);
          }
          res.writeHead(status, headers);
          res.end(body);
        };
        // A route only a signed, enrolled phone may use. An API token whose scope
        // covers the route skips the PIN/device gate above, roleRefused included,
        // so a demoted phone signing beside an orders:write token reached the
        // route as a writer (Fable, #3370). The Mac refuses the same way:
        // `guard !request.tokenScoped, LanDevices.isSigned(...)` on each one.
        const notSignedPhone = () => !device || device.ok !== true || apiTokenScoped === true;
        // The stored job a write to /api/orders/<id> names, for the rule's
        // pricing check (null for a create or an id the book does not have).
        const jobWritten = (p, method) => {
          if (!['POST', 'PATCH', 'PUT'].includes(String(method).toUpperCase())) return null;
          const parts = String(p).split('/');
          // `/api/orders/<id>` and `/api/orders/<id>/duplicate` (whether the copy is a quote).
          const dup = parts.length === 5 && parts[4] === 'duplicate';
          if ((parts.length !== 4 && !dup) || parts[1] !== 'api' || parts[2] !== 'orders') return null;
          let id;
          try { id = decodeURIComponent(parts[3]); } catch (_) { return null; }
          const log = (STORE() && Array.isArray(STORE().printLog)) ? STORE().printLog : [];
          return log.find((o) => o && o.id === id) || null;
        };

        // A signed request is judged by the gate even where an unsigned read
        // without a PIN configured would pass: with the PIN cleared, a phone
        // paired by code is refused like everyone else (the Mac's pinGate).
        if (!apiTokenScoped && !isAlwaysPublic && !isSelfAuthenticated && !isIntakePublicGet && !isIntakeSessionPost && !isIntakeSubmitPost && !isIntakeEstimatePost && !isQueuePage && !isQueueSession && (requirePin || (pin && !isSurveyEndpoint) || (device && !isSurveyEndpoint))) {
          // The header only: a `?pin=` on an API route is ignored, read or
          // write. It put the PIN in the address of every phone-made link, in
          // clear over plain HTTP; the phone has always sent the header.
          const provided = String(req.headers['x-khayt-pin'] || '').trim();
          // DNS rebinding (hostIsLocal): a page the owner visits can point its
          // own name at this computer. A phone or the shop's browser uses an
          // address, a `.local` name or `localhost` — or the tunnel's name.
          if (!hostIsLocal(req.headers.host, tunnelHostname())) {
            res.writeHead(421, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'host-not-local' }));
            return;
          }
          if (pin && pinTooShort(pin)) {
            res.writeHead(401, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ reason: 'pin-too-short', error: `The LAN PIN is too short. Set a new one of at least ${MIN_LAN_PIN} characters in Khayt settings to access this data` }));
            return;
          }
          if (device && pin) {
            // Judged by the device headers alone, even beside an x-khayt-pin.
            if (!device.ok) { sendDeviceRefusal(); return; }
            if (roleRefused()) return;
          } else if (device) {
            res.writeHead(401, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Configure a LAN PIN in Khayt settings to access this data' }));
            return;
          } else if (!pin) {
            // No PIN configured — block all write requests (survey is exempt via isSurveyEndpoint)
            if (isWriteRequest) {
              res.writeHead(403, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: 'Write requests require a PIN to be configured in settings' }));
              return;
            }
          } else {
            // Brute-force lockout check
            const now = Date.now();
            // Whole-server backstop (lan-auth onGlobalPinBudget): every caller from another
            // machine, on the LAN too, and everyone while the tunnel is up. If it is tripped,
            // block every attempt regardless of the per-address bucket (an address is cheap
            // to change; the Mac caps the whole server the same way).
            const onBudget = onGlobalPinBudget(req.socket && req.socket.remoteAddress, !!_tunnelInstance);
            if (onBudget && globalAuthThrottle(_globalAuthThrottle, now, false)) {
              res.writeHead(429, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: 'Too many attempts — try again in 1 minute' }));
              return;
            }
            const ipData = failedAttempts.get(rateKey) || { count: 0, resetAt: 0 };
            if (now < ipData.resetAt && ipData.count >= 10) {
              res.writeHead(429, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: 'Too many attempts — try again in 1 minute' }));
              return;
            }
            if (!safeTokenEqual(provided, pin)) {
              failedAttempts.set(rateKey, bumpFailure(ipData, now, { lockoutMs: LOCKOUT_MS }));
              sweepFailedAttempts(failedAttempts, now, MAX_FAILED_ATTEMPT_KEYS);
              // Feed the global backstop too; trips the cooldown after enough failures.
              if (onBudget && globalAuthThrottle(_globalAuthThrottle, now, true)) {
                res.writeHead(429, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: 'Too many attempts — try again in 1 minute' }));
                return;
              }
              res.writeHead(401, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: 'Unauthorized' }));
              return;
            }
            // Not cleared on success (#3110 review; the Mac's #105): a right PIN from one device must not reset
            // the count of another's wrong guesses on the same /64. The lockout expires on its own.
            if (pinPhoneAsked) notePinPhone(req);
          }
        }
        const store = STORE();
        // H4: restrict CORS — sensitive API routes get no wildcard, and the
        // reflected origin is limited to loopback / LAN hosts (the only legit
        // browser callers, e.g. the intake portal). A non-LAN http:// origin is
        // no longer echoed back. Non-browser clients (Electron IPC, iOS native,
        // curl) send no Origin and don't need CORS.
        const reqOrigin = req.headers['origin'] || null;
        const corsOriginAllowed = (origin) => {
          let host;
          try { host = new URL(origin).hostname; } catch { return false; }
          if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.local')) return true;
          return /^10\./.test(host) || /^192\.168\./.test(host) ||
            /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host);
        };
        const isPublicRoute = isAlwaysPublic;
        if (isPublicRoute) {
          res.setHeader('Access-Control-Allow-Origin', '*');
        } else if (reqOrigin && corsOriginAllowed(reqOrigin)) {
          res.setHeader('Access-Control-Allow-Origin', reqOrigin);
        }
        if (!isIntakePublicGet) res.setHeader('Content-Type', 'application/json');

        // H3: helper to enforce PIN for sensitive GET routes
        const getIntakePin = () => STORE()?.settings?.lanApi?.intakePin || '';
        const getIntakeToken = () => STORE()?.settings?.lanApi?.intakeToken || '';
        // Every per-IP bucket below is keyed on `ip`, which is the first
        // X-Forwarded-For entry once the tunnel is up — a value the caller sets.
        // That has two consequences, and only the first was handled before:
        // rotating the header dodges the count, and it also leaves one Map entry
        // per request that nothing ever deleted, because these buckets were only
        // rewritten by the same key coming back. `failedAttempts` had exactly
        // this bug and got sweepFailedAttempts; these four are the same shape and
        // never called it. Sweeping on write is cheap and keeps the fix in one
        // place instead of four.
        const bumpRate = (map, limit) => {
          const now = Date.now();
          const rec = map.get(rateKey) || { count: 0, resetAt: now + INTAKE_SUBMIT_WINDOW_MS };
          if (now >= rec.resetAt) { rec.count = 0; rec.resetAt = now + INTAKE_SUBMIT_WINDOW_MS; }
          if (rec.count >= limit) return false;
          rec.count += 1;
          map.set(rateKey, rec);
          sweepFailedAttempts(map, now, MAX_FAILED_ATTEMPT_KEYS);
          return true;
        };
        const checkIntakeSubmitRate = () => bumpRate(intakeSubmitAttempts, INTAKE_SUBMIT_LIMIT);
        const checkEstimateRate = () => {
          const limit = Math.max(1, Math.min(10000,
            +(STORE()?.settings?.lanApi?.intakeQuote?.hourlyLimit) || ESTIMATE_LIMIT_DEFAULT));
          if (!bumpRate(estimateAttempts, limit)) return false;
          // Second bound, keyed on nothing. The per-IP allowance above is only a
          // bound while the key is honest; behind the tunnel it is not, so
          // without this an attacker rotating X-Forwarded-For gets a fresh 12
          // every request and the route is effectively unlimited. LAN-only
          // shops never reach this — their key is the real socket address.
          if (_tunnelInstance && globalWindowGate(_globalEstimateGate, Date.now(), {
            limit: Math.max(60, limit * 10), windowMs: INTAKE_SUBMIT_WINDOW_MS,
          })) return false;
          return true;
        };
        const rememberEstimate = (result) => estimateLedger.remember(result, ip);
        const recallEstimate = (ref) => estimateLedger.recall(ref, ip);
        const checkSurveyRate = () => bumpRate(surveyAttempts, SURVEY_SUBMIT_LIMIT);
        const checkIntakeSessionGrantRate = () => bumpRate(intakeSessionGrantAttempts, INTAKE_SESSION_GRANT_LIMIT);
        const getCalendarToken = () => STORE()?.settings?.lanApi?.calendarToken || '';
        // Sessions were only ever dropped when their OWN token came back and was
        // found expired, so a caller that takes a cookie and never reuses it
        // leaves an entry for the life of the process. Deliberately not
        // sweepFailedAttempts: these entries carry `created`, not `resetAt`, and
        // that helper treats a missing resetAt as "expired" — it would empty the
        // map and sign every visitor out on the next grant.
        const sweepIntakeSessions = (now) => {
          for (const [tok, sess] of intakeSessions) {
            if (!sess || now - sess.created > INTAKE_SESSION_MS) intakeSessions.delete(tok);
          }
        };
        const validateIntakeSession = (token, clientIp) => {
          const sess = intakeSessions.get(token);
          if (!sess) return false;
          if (Date.now() - sess.created > INTAKE_SESSION_MS) {
            intakeSessions.delete(token);
            return false;
          }
          if (clientIp && sess.ip && sess.ip !== clientIp) return false;
          return true;
        };
        const hasIntakeSession = (request, clientIp) => {
          const cookies = parseRequestCookies(request);
          const token = cookies[INTAKE_COOKIE];
          return token && validateIntakeSession(token, clientIp);
        };
        const checkIntakePost = (request) => {
          if (hasIntakeSession(request, ip)) return true;
          const intakeTok = getIntakeToken();
          const providedIntake = (request.headers['x-khayt-intake-token'] || '').trim();
          if (intakeTok && providedIntake && safeTokenEqual(providedIntake, intakeTok)) return true;
          return false;
        };
        const isWebhookAuthLocked = (channel) => {
          const key = `${rateKey}:wh:${channel}`;
          const ipData = failedAttempts.get(key) || { count: 0, resetAt: 0 };
          return isLockedOut(ipData, Date.now());
        };
        const recordWebhookAuthFailure = (channel) => {
          const key = `${rateKey}:wh:${channel}`;
          const now = Date.now();
          const ipData = failedAttempts.get(key) || { count: 0, resetAt: 0 };
          failedAttempts.set(key, bumpFailure(ipData, now, { lockoutMs: LOCKOUT_MS }));
          sweepFailedAttempts(failedAttempts, now, MAX_FAILED_ATTEMPT_KEYS);
        };
        // The form's styles and template live in `lib/lan-intake.js` — the Mac app serves the same page.
        // The budget ranges are money shown to a CUSTOMER, so they carry the
        // shop's own currency. They used to say SAR unconditionally — not a
        // fallback, a literal — which is simply wrong for the USD flavour, every
        // time, for every customer who opens the form. Unknown currency shows the
        // numbers bare rather than naming the wrong one.
        //
        // The option VALUES ("<100", "100-500", …) are deliberately untouched:
        // they are stored on the intake record, and rewriting them would orphan
        // every request already taken.
        const renderIntakeFormPage = LanIntake.formPage;
        // `formPin` is the queue page's: its old `/?pin=` bookmark or its form's
        // body. Everywhere else the PIN is the header and nothing else.
        const checkPinForGet = (formPin, { wrongPage = false } = {}) => {
          // A token satisfies this per-route gate ONLY when the route is part of the scope
          // model and the token holds that scope (checked above). An unscoped route still
          // requires the owner PIN, so a token cannot be used to widen access.
          if (apiTokenScoped) return true;
          if (!pin) {
            // Owner/queue data requires a configured PIN — respond explicitly so the
            // socket isn't left hanging when the server runs without an owner PIN.
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Configure a LAN PIN in Khayt settings to access this data' }));
            return false;
          }
          if (!hostIsLocal(req.headers.host, tunnelHostname())) {
            res.writeHead(421, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'host-not-local' }));
            return false;
          }
          if (pinTooShort(pin)) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ reason: 'pin-too-short', error: `The LAN PIN is too short. Set a new one of at least ${MIN_LAN_PIN} characters in Khayt settings to access this data` }));
            return false;
          }
          if (device && formPin == null) {
            if (device.ok) return !roleRefused();
            sendDeviceRefusal();
            return false;
          }
          const provided = String(formPin != null ? formPin : (req.headers['x-khayt-pin'] || '')).trim();
          const now = Date.now();
          // Whole-server backstop, mirroring the write path (lan-auth onGlobalPinBudget).
          const onBudget = onGlobalPinBudget(req.socket && req.socket.remoteAddress, !!_tunnelInstance);
          // Global backstop, mirroring the write path at :496. The per-IP bucket is keyed
          // on tunnelClientIp(), which trusts the first X-Forwarded-For entry — a value the
          // remote caller controls, so rotating it gives an attacker a fresh bucket every
          // request. The write path already blocks on the global gate for exactly this
          // reason; these PII-bearing GET routes (clients, orders, inventory, machines,
          // queue, waiting list) were left without it.
          if (onBudget && globalAuthThrottle(_globalAuthThrottle, now, false)) {
            res.writeHead(429, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Too many attempts — try again in 1 minute' }));
            return false;
          }
          const ipData = failedAttempts.get(rateKey) || { count: 0, resetAt: 0 };
          if (now < ipData.resetAt && ipData.count >= 10) {
            res.writeHead(429, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Too many attempts — try again in 1 minute' }));
            return false;
          }
          if (!safeTokenEqual(provided, pin)) {
            failedAttempts.set(rateKey, bumpFailure(ipData, now, { lockoutMs: LOCKOUT_MS }));
            if (onBudget) globalAuthThrottle(_globalAuthThrottle, now, true);
            sweepFailedAttempts(failedAttempts, now, MAX_FAILED_ATTEMPT_KEYS);
            if (wrongPage) { sendPinForm(401, true); return false; }
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Unauthorized' }));
            return false;
          }
          // Not cleared on success (#3110 review): the lockout expires on its own.
          if (pinPhoneAsked) notePinPhone(req);
          return true;
        };

        // A fresh session cookie, and the browser sent on to a clean address.
        // No `Secure` flag: this server speaks plain HTTP and a browser would
        // never send a Secure cookie back over it.
        const sendQueueSession = () => {
          res.writeHead(303, {
            Location: '/', 'Cache-Control': 'no-store',
            'Set-Cookie': `${QUEUE_COOKIE}=${grantQueueSession()}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(QUEUE_SESSION_MS / 1000)}`,
          });
          res.end();
        };
        const sendPinForm = (status, wrong) => {
          setLanHtmlSecurityHeaders(res);
          res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(LanPages.pinFormPage({ wrong: !!wrong }));
        };

        // ── THE REST ROUTES' PLUMBING (the rules are lib/lan-rest.js) ──────
        // A JSON body, capped at MAX_BODY; past it, 413 and the socket closed.
        const readRestBody = (onBody) => {
          let body = '';
          let refused = false;
          req.on('data', (chunk) => {
            if (refused) return;
            if (Buffer.byteLength(body) + chunk.length > MAX_BODY) {
              refused = true;
              res.writeHead(413, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Request too large' }));
              req.socket.destroy();
              return;
            }
            body += chunk;
          });
          req.on('end', () => { if (!refused) onBody(body); });
        };
        const sendRest = (out) => {
          res.writeHead(out.status);
          res.end(JSON.stringify(out.body));
        };
        // Decided first on the book this server holds, so a refusal costs no
        // write; then decided AGAIN inside the write, on the book as it is
        // then, and that answer is the one sent. The renderer hears of a change
        // over IPC, as it always has.
        /** `out.store` with the move's owed effects recorded, and the entry named on the window's message. */
        const withOwed = (out) => {
          const p = out.emit && out.emit.payload;
          if (!p || !Array.isArray(p.effects) || typeof p.id !== 'string') return out.store;
          const order = (Array.isArray(out.store.printLog) ? out.store.printLog : []).find((o) => o && o.id === p.id);
          if (!order) return out.store;
          // `owedKey` (#2946): what is owed by a payment or a parcel, keyed on it, not on the move.
          // The window is told the entry's REAL id (as lib/lan-owed.js stores it), so it settles that
          // entry and does not run the effects from the payload a second time.
          const opts = typeof p.owedKey === 'string' && p.owedKey ? { key: p.owedKey } : undefined;
          const r = LanOwed.recordOwed(out.store.settings || {}, order, p.effects, opts);
          if (!r.entryId) return out.store;
          p.owed = r.entryId;
          out.store = { ...out.store, settings: r.settings };
          return out.store;
        };

        const restWrite = async (decide) => {
          // The probe is handed a COPY of what the rules read, so even a rule
          // that forgot to copy before mutating could not touch the live book
          // (getStore() is the same object the write below starts from). The
          // rules are pure (test/lan-rest.test.js holds them to it); this is
          // the second line.
          const live = STORE() || {};
          const view = { ...live };
          for (const key of LanRest.BOOK_KEYS) if (live[key] !== undefined) view[key] = structuredClone(live[key]);
          const probe = decide(view);
          if (!probe.store) return probe;
          let out = probe;
          // WHAT THE MOVE OWES, IN THE SAME WRITE (lib/lan-owed.js): the
          // customer's message, the webhooks, the deduction. Told to the
          // window below, and drained by it then and at every launch, so a
          // closed window or a quit before it ran loses none of it.
          await updateStoreOnDisk((cur) => { out = decide(cur); return out.store ? withOwed(out) : cur; });
          // The write has landed: telling the window is best-effort. A throw here
          // used to become a 500, which a phone's retry ran again — a second job
          // (Fable on #3373). The window reloads the book on its next read.
          try {
            if (out.store && out.emit && getMainWindow() && !getMainWindow().isDestroyed()) {
              getMainWindow().webContents.send(out.emit.channel, out.emit.payload);
            }
          } catch (e) { console.warn('[lan] window not told of a write:', String((e && e.message) || e).slice(0, 160)); }
          return out;
        };

        // ── IDEMPOTENCY-KEY (lib/lan-idempotency.js; docs/LAN_API.md) ─────
        // After auth and the role check, before the route: a repeat of a
        // create answers what the first answered and creates nothing.
        if (LanIdempotency.applies(req.method, pathname) && req.headers['idempotency-key'] != null) {
          const idemHeader = String(req.headers['idempotency-key']);
          // Signed, as the route's own answer is: a phone that lost its 201 and
          // retries trusts only a signed answer, and an unsigned replay read as
          // "outcome unknown" sent the person to press again — a second job
          // (Fable on #3373, H1). This request's nonce, over the bytes sent.
          const idemSend = (status, text, headers) => {
            const body = Buffer.from(text, 'utf8');
            if (device && device.ok === true && device.replyKey && device.replyNonce) {
              headers['x-khayt-reply-mac'] = LanDeviceKeys.replyMac(device.replyKey, device.replyNonce, status, body);
            }
            res.writeHead(status, headers);
            res.end(body);
          };
          const idemJson = (status, obj, extra) => {
            idemSend(status, JSON.stringify(obj), Object.assign({ 'Content-Type': 'application/json' }, extra || {}));
          };
          if (!LanIdempotency.validKey(idemHeader)) { idemJson(400, { error: 'bad_idempotency_key' }); return; }
          // Per signed device, else per API token, else the PIN; the route is part of the key.
          const idemScope = LanIdempotency.scopeOf(device, apiTokenRec && apiTokenRec.id);
          const idemKey = LanIdempotency.keyOf(req.method, pathname, idemHeader);
          const fingerprint = crypto.createHash('sha256').update(signedBody || Buffer.alloc(0)).digest('hex');
          const seen = idempotent.begin(idemScope, idemKey, fingerprint);
          if (seen.state === 'replay') {
            idemSend(seen.status, String(seen.body == null ? '' : seen.body), { 'Content-Type': 'application/json', 'Idempotency-Replayed': 'true' });
            return;
          }
          if (seen.state === 'mismatch') { idemJson(422, { error: 'idempotency_key_reused' }); return; }
          if (seen.state === 'in-flight') { idemJson(409, { error: 'idempotency_in_flight' }, { 'Retry-After': '1' }); return; }
          // The first use: what the route answers is kept (unless 5xx, or it
          // never finished: then a retry runs again).
          const writeHead0 = res.writeHead.bind(res);
          const end0 = res.end.bind(res);
          let idemStatus = null;
          res.writeHead = (status, ...rest) => { idemStatus = status; return writeHead0(status, ...rest); };
          res.end = (chunk, ...rest) => {
            const text = chunk == null ? '' : (Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
            // A route that says its answer must not be replayed (a refusal that the owner can lift)
            // drops the key instead: the next use runs the route again.
            if (res.idempotencyDontKeep) idempotent.abort(idemScope, idemKey);
            else idempotent.finish(idemScope, idemKey, idemStatus == null ? res.statusCode : idemStatus, text);
            return end0(chunk, ...rest);
          };
          // NOT abandoned when the socket closes (correctness review, Dec 1: Turki's double
          // job). The phone dropping the connection while the route still awaits its write
          // used to delete the entry, so the phone's retry ran the create again and both
          // writes landed. The route still answers after the close (res.end above records
          // it); until then a retry gets 409 in flight, then the replay. A route that never
          // answers is taken as abandoned after LanIdempotency.IN_FLIGHT_MS.
        }

        if (pathname === '/api/status') {
          // Phones / old QRs often hit this with a wildcard Accept — send humans to the intake form.
          // API clients: GET /api/status?format=json
          const wantJson = url.searchParams.get('format') === 'json';
          if (req.method === 'GET' && !wantJson) {
            res.writeHead(302, { Location: '/intake', 'Cache-Control': 'no-cache' });
            res.end();
            return;
          }
          const counts = LanPages.statusJson(store, localDay());
          // ── THE SHOP'S "MAKE NO INTERNET CALLS", FOR A PAIRED PHONE ─────
          // A phone that holds no copy of the book cannot read
          // settings.network. A request whose device signature verified (with
          // a LAN PIN of full length set, and a local Host, as the PIN gate
          // asks) gets `network: {offline, keep}`, the rule's own reading
          // (lib/outbound.js isOffline, keptOf), signed back with
          // x-khayt-reply-mac so nobody on the Wi-Fi can tell the phone the
          // switch is off. Anyone else gets the public counts, unchanged. The
          // Mac's #2640, byte for byte in shape.
          // Only a book that has been READ is answered: an unloaded store ({}
          // before the sync, or after a failed decrypt) has no switch to
          // report, and a signed "online" would fail open (review of #2650,
          // MED). The phone keeps what it last knew from the plain counts.
          const bookSettings = store && store.settings && typeof store.settings === 'object' && !Array.isArray(store.settings) ? store.settings : null;
          if (req.method === 'GET' && bookSettings && device && device.ok === true && device.replyKey && device.replyNonce && pin && !pinTooShort(pin)
              && hostIsLocal(req.headers.host, tunnelHostname())) {
            const settings = bookSettings;
            const signed = Object.assign({}, counts, { network: { offline: Outbound.isOffline(settings, {}), keep: Outbound.keptOf(settings) } });
            const body = Buffer.from(JSON.stringify(signed));
            res.writeHead(200, {
              'Content-Type': 'application/json', 'Cache-Control': 'no-store',
              'x-khayt-reply-mac': LanDeviceKeys.replyMac(device.replyKey, device.replyNonce, 200, body),
            });
            res.end(body);
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(counts));
        // ── Identity: is this the computer the phone paired with? ─────────
        // The public key, behind the PIN, learned once at pairing. The proof,
        // open, so the phone can ask BEFORE it sends the PIN to whatever
        // answers to the shop's Bonjour name. Same shape as the Mac's (#1942).
        } else if (pathname === '/api/identity' && req.method === 'GET') {
          if (!checkPinForGet()) return;
          if (!lanIdentity) { res.writeHead(404); res.end(JSON.stringify({ error: 'Not found' })); return; }
          let id;
          try { id = lanIdentity.identity(); }
          catch (_) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'identity-unavailable' })); return; }
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(id));
        } else if (pathname === '/api/proof' && req.method === 'GET') {
          if (!lanIdentity) { res.writeHead(404); res.end(JSON.stringify({ error: 'Not found' })); return; }
          let signed;
          try { signed = lanIdentity.proof(url.searchParams.get('nonce')); }
          catch (_) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'identity-unavailable' })); return; }
          if (!signed) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'nonce' })); return; }
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(signed));
        // ── Enrol a device: the last request that carries the PIN ─────────
        // Behind the owner gate above, as every write is. The answer is signed
        // by the identity key so the phone knows which computer it enrolled with.
        // ── Who am I: the device that signed this request, its role and scopes
        // The phone draws its screens from this; the role-scope 403 is the
        // check. Signed back. The PIN without a device signature is 403.
        // ── A PHONE'S CHANGES, FOLDED INTO THE BOOK (parity item 10) ─────────
        // POST /api/store/deltas, as the Mac serves it (LanServer.swift foldFromPhone,
        // Shop.foldFromPhone): the gate above has taken the owner PIN or a verified device whose
        // role holds book:write (lib/device-roles.js). The rules are lib/lan-store-deltas.js,
        // in the Mac's order: the shape (400), only what a phone writes (the rest dropped), ledger
        // tombstones ignored, the id door, the ledger door (413 ledger-too-large, nothing applied);
        // then INSIDE the write, on the book as it is then, 409 refused / 409 stale, and the fold
        // (the same winner rule on every device). What the fold replaced is kept in sync-conflicts/
        // BEFORE the book is written; a loss that cannot be kept writes nothing (500). EVERY answer
        // is signed for a verified device (sendSigned), never for the PIN alone: a phone that has
        // read "signs-deltas" from /api/devices/self trusts no unsigned answer here. The window
        // reads the collections back (lan-book-updated), and a save it had already made with the
        // old copies cannot put them back (lib/main/phone-folded.js).
        } else if (pathname === '/api/store/deltas' && req.method === 'POST') {
          // JSON only, as the Mac (LanServer.isJSON): a cross-origin page can send a form or text/plain POST
          // without a preflight, never application/json. Unsigned, as the Mac's.
          const ctype = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
          if (ctype !== 'application/json') {
            res.writeHead(415, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Content-Type must be application/json' }));
            return;
          }
          if (!phoneDeltas) { sendSigned(405, { error: 'This computer does not take changes from a phone.' }); return; }
          readRestBody(async (text) => {
            // Nested deeper than any phone's batch: refused before it is parsed (the Mac's maxBodyDepth).
            if (JsonDepth.deeperThan(text, StoreDeltas.MAX_BODY_DEPTH)) { sendSigned(400, { error: 'Invalid request' }); return; }
            let payload = null;
            try { payload = parseLanJsonBody(text, null); } catch (_) { payload = null; }
            const screened = StoreDeltas.screen(payload);
            if (screened.status) { sendSigned(screened.status, screened.body); return; }
            if (!screened.deltas.length && !screened.tombstones.length) {
              // Nothing to do, and worth answering rather than writing the book to say so.
              const a = StoreDeltas.answer(screened, null);
              sendSigned(a.status, a.body);
              return;
            }
            // A job the phone sent without its date, status or project is completed HERE, before the fold
            // ('' : the Mac's decode, lib/store-validate.js normalizeOrder), so what is compared, written,
            // noted for the save guard and read back by the window is one record. Completed after the fold
            // (#3425 as first pushed), a RETRY of the same push carried the raw record: the same rev with a
            // different fingerprint, a tie that kept a "replaced" loss and rewrote the book (Fable, #3425).
            const deltas = screened.deltas.map((d) => (d && d.collection === 'printLog' && d.record && typeof d.record === 'object'
              ? Object.assign({}, d, { record: StoreValidate.normalizeOrder(d.record) }) : d));
            const allowed = Object.assign({}, payload, { deltas, tombstones: screened.tombstones });
            let folded = null;
            try {
              await updateStoreOnDisk((cur) => {
                const book = structuredClone(cur || {});
                let reviewed = [];
                try { reviewed = phoneDeltas.reviewedIds(book.settings) || []; } catch (_) { reviewed = []; }
                folded = StoreDeltas.fold(book, allowed, { reviewedIds: reviewed, now: new Date().toISOString(), uid: () => uniqueLanId('AL'), computer: ownComputer() });
                if (folded.status) return cur;   // refused or stale: nothing written
                // Kept BEFORE the book changes; throws when it cannot be, and the write does not happen.
                // A phone that sends the same push again wrote the same copy to another file each time,
                // and enough of them pushed older kept copies out: once per edit.
                const again = new Set((folded.replaced || []).filter((x) => keptOverWifi.has(x.key)).map((x) => x.collection + ':' + x.id));
                const losses = folded.losses.filter((l) => !(l.side === 'incoming' && again.has(l.collection + ':' + l.recordId)));
                if (losses.length) {
                  const kept = phoneDeltas.keepLosses(losses);
                  if (!kept || kept.ok !== true) throw new Error('losses not kept');
                }
                for (const x of folded.replaced || []) keptOverWifi.add(x.key);
                while (keptOverWifi.size > 1000) keptOverWifi.delete(keptOverWifi.values().next().value);
                // Built on cur: what the fold did not change stays cur's own object, so the settle step
                // after this sees only the jobs the phone changed (#3415 review 1).
                const next = StoreDeltas.keepUnchanged(cur || {}, folded.store, folded.collections);
                // Noted INSIDE the write, before any window save queued behind it is reconciled
                // (lib/main/phone-folded.js; #3415 review 3). A write that then fails leaves entries
                // the book does not match, which the guard drops on the next save.
                // The guard failing must not fail the fold: the losses are kept and the book is right;
                // only the protection against a stale window save is missing, and that is said.
                try { phoneDeltas.folded(cur || {}, next, folded.collections); }
                catch (e) { console.warn('[lan] a phone\'s changes were written without the save guard:', String((e && e.message) || e).slice(0, 160)); }
                return next;
              });
            } catch (e) {
              console.warn('[lan] a phone\'s changes were not written:', String((e && e.message) || e).slice(0, 160));
              sendSigned(500, { error: 'The change could not be written to the book.' });
              return;
            }
            if (!folded) { sendSigned(500, { error: 'The change could not be written to the book.' }); return; }
            if (folded.status) { sendSigned(folded.status, folded.body); return; }
            // The write has landed: telling the window is best-effort from here (#3373).
            try {
              const w = getMainWindow();
              if (w && !w.isDestroyed()) w.webContents.send('lan-book-updated', Object.assign({ collections: folded.collections },
                (folded.numbered || []).length ? { numbered: folded.numbered } : {},
                (folded.settled || []).length ? { settled: folded.settled } : {},
                (folded.replaced || []).length ? { replaced: folded.replaced.map((x) => ({ kind: x.own ? 'remote_over_local_edit' : 'ours_over_incoming', ...(x.own ? { own: true } : {}), key: x.key,
                  collection: x.collection, id: x.id, money: x.money, discarded: x.record, kept: true })) } : {}));
            } catch (e) { console.warn('[lan] window not told of a write:', String((e && e.message) || e).slice(0, 160)); }
            const a = StoreDeltas.answer(screened, folded);
            sendSigned(a.status, a.body);
          });
        } else if (pathname === '/api/devices/self' && req.method === 'GET') {
          if (!checkPinForGet()) return;
          const rec = device && device.ok === true && lanDevices ? lanDevices.rulesRecord(device.deviceId) : null;
          if (!rec) { res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ reason: 'device-auth' })); return; }
          const role = DeviceRoles.roleOf(rec);
          // `can`: the phone writes this computer serves for THIS device that
          // are not a scope in the role table (docs/LAN_API.md). Today three:
          // "network-switch", for an owner's phone when the route is served.
          // "duplicate-job": a phone whose role may make jobs (POST /api/orders/:id/duplicate).
          // "timelapse-keep": a phone whose role may write jobs, where Keep as proof is served (the Mac's).
          const can = (role === 'owner' && phoneNetworkSwitch) ? ['network-switch'] : [];
          // `scopes` is what this phone HOLDS: its role's, and the owner's grants that count on it
          // (lib/device-roles.js heldScopes; J11 B2: orders:cancel on a manager, ticked by the owner).
          const held = DeviceRoles.heldScopes(rec);
          if (held.includes('orders:write')) can.push('duplicate-job');
          if (phoneTimelapse && held.includes('orders:write')) can.push('timelapse-keep');
          // J11 B2: cancelling a job (orders:cancel), declining a quote (quote:write) and handing a
          // finished job over (orders:write), each served here.
          if (held.includes('orders:cancel')) can.push('cancel-job');
          if (held.includes('quote:write')) can.push('decline-quote');
          if (held.includes('orders:write')) can.push('mark-delivered');
          // Fail QC at the bench (POST /api/orders/:id/qc-fail): the phone offers its sheet only where served.
          if (held.includes('orders:write')) can.push('qc-fail');
          // Every /api/store/deltas answer is signed here (the Mac's #3237): said only where the route is served.
          if (phoneDeltas) can.push('signs-deltas');
          // Send to printer (GET …/files, POST …/send): where served, for a role that runs the printers
          // and the shop's per-printer "send" allows (the Mac's LanServer `can`).
          if (phoneSends && held.includes('machines:control')) {
            let limits = null;
            try { const s = STORE(); limits = s && s.settings ? s.settings.roleLimits : null; } catch (_) { limits = null; }
            if (role === 'owner' || Rbac.canPrinter(role, 'send', { lockEnabled: true, limits })) can.push('printer-send');
          }
          // `computer`: this computer's id, which a phone names on the jobs it makes offline so that
          // only this computer numbers them (lib/order-new.js owedTo). Signed, to a paired device only.
          const computer = ownComputer();
          sendSigned(200, Object.assign({ deviceId: device.deviceId, role, scopes: held.slice() }, can.length ? { can } : {}, computer ? { computer } : {}));
        } else if (pathname === '/api/devices' && req.method === 'POST') {
          if (!lanDevices || !lanIdentity) { res.writeHead(404); res.end(JSON.stringify({ error: 'Not found' })); return; }
          let body = '';
          let tooBig = false;
          req.on('data', (c) => { if (tooBig) return; body += c; if (body.length > 4096) tooBig = true; });
          req.on('end', () => {
            if (tooBig) { res.writeHead(413, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Payload too large' })); return; }
            const parsed = parseLanJsonBody(body, null);
            if (!parsed || typeof parsed !== 'object') { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }
            let out;
            try { out = lanDevices.enrol({ publicKey: parsed.publicKey, name: parsed.name, pin, sign: (m) => lanIdentity.signEnrolment(m) }); }
            catch (_) { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'identity-unavailable' })); return; }
            if (out.error) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: out.error })); return; }
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(out));
          });
        // ── The library, so the phone can price a model ───────────────────
        // Owner only. The library stays here (it is a quarter of a real book),
        // so the phone pages through it and the search runs on this side.
        } else if (pathname === '/api/library' && req.method === 'GET') {
          if (!checkPinForGet()) return;
          const book = STORE() || {};
          const page = LanLibrary.list(book.printFiles, {
            q: url.searchParams.get('q'), folder: url.searchParams.get('folder'),
            offset: url.searchParams.get('offset'), limit: url.searchParams.get('limit'),
            colour: url.searchParams.get('colour'), type: url.searchParams.get('type'),
            sort: url.searchParams.get('sort'), deep: url.searchParams.get('deep'),
            orders: book.printLog,
          });
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(page));
        } else if (LIBRARY_ITEM_RE.test(pathname)
          && ((pathname.endsWith('/thumb') && req.method === 'GET') || (pathname.endsWith('/estimate') && req.method === 'POST'))) {
          if (!checkPinForGet()) return;
          const [, rawId, what] = LIBRARY_ITEM_RE.exec(pathname);
          let id = null;
          try { id = decodeURIComponent(rawId); } catch (_) { id = null; }
          const book = STORE() || {};
          const rec = id == null ? null
            // An archived model is not in the phone's library, so its picture and
            // price are "not found", as on the Mac.
            : (Array.isArray(book.printFiles) ? book.printFiles : []).find((r) => r && String(r.id) === id && !LanLibrary.isArchived(r));
          const sendEstimate = (status, body) => {
            res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(Object.assign({
              ok: false, reason: null, price: null, currency: null, qty: null, grams: null, hours: null, exact: false,
            }, body)));
          };
          if (what === 'thumb') {
            sendLibraryThumb(res, rec);
            return;
          }
          if (!rec) { sendEstimate(404, { reason: 'not-found' }); return; }
          // The owner's price: the calculator's, as the Mac's "Quote this
          // model…" gives it (lib/lan-library.js ownerQuote), not the intake
          // form's — the owner prices whether or not that form is set up.
          const plateAsked = url.searchParams.get('plate') || null;
          const quoteWith = (measured) => LanLibrary.ownerQuote({
              rec, plate: plateAsked, measured, store: book, qty: +url.searchParams.get('qty') || 1,
              deps: {
                partPatch: PartFromPrintFile.partPatch,
                ratesFor: KhaytPrintRates.ratesFor,
                computePartBaseCost: KhaytCost.computePartBaseCost,
                quoteTotal: KhaytPricing.quoteTotal,
                overheadPerHour: overheadPerHourFor(book, localDay()),
              },
            });
          const priceIt = (measured) => sendEstimate(200, quoteWith(measured));
          // What a slicer recorded wins: it is the print, not a guess at it.
          // A plate is priced on its own figures or not at all: measuring the
          // file would price every plate.
          if (plateAsked && LanLibrary.recordedFigures(rec, plateAsked) === false) { sendEstimate(404, { reason: 'not-found' }); return; }
          const fromBook = quoteWith(null);
          if (fromBook.ok || fromBook.reason !== 'no-numbers' || plateAsked) { sendEstimate(200, fromBook); return; }
          const ext = String(rec.sourceFile && rec.sourceFile.ext || '').toLowerCase();
          if (!rec.sourceFile || !rec.sourceFile.filename) { sendEstimate(409, { reason: 'no-file' }); return; }
          if (!LanLibrary.ESTIMABLE.has(ext)) { sendEstimate(415, { reason: 'unsupported' }); return; }
          if (estimatesInFlight >= ESTIMATE_MAX_IN_FLIGHT) {
            res.setHeader('Retry-After', '5');
            sendEstimate(503, { reason: 'busy' });
            return;
          }
          estimatesInFlight += 1;
          let released = false;
          const releaseSlot = () => { if (!released) { released = true; estimatesInFlight -= 1; } };
          res.on('close', releaseSlot);
          libraryModelBytes(rec).then((file) => {
            if (!file) { sendEstimate(409, { reason: 'no-file' }); return; }
            if (file.tooLarge) { sendEstimate(413, { reason: 'too-large' }); return; }
            const read = intakeModel({ filename: 'model.' + ext, bytes: file.bytes });
            // A sliced G-code or 3MF in the vault says what it takes, as the
            // record would have; otherwise the mesh is estimated as the
            // calculator estimates it.
            if (read.exact && read.printTimeMins > 0 && read.filamentGrams > 0) {
              priceIt({ grams: read.filamentGrams, hours: read.printTimeMins / 60, exact: true });
              return;
            }
            if (read.source !== 'geometry' || !read.geometry || !(read.geometry.volumeMm3 > 0)) { sendEstimate(200, { reason: 'no-numbers' }); return; }
            const est = estimateFromStl(read.geometry, publicEstimatorOpts(book));
            priceIt({ grams: est.estWeightG, hours: est.estPrintTimeH, reliable: est.reliable !== false });
          }).catch((e) => {
            console.error('LAN library estimate:', e);
            sendEstimate(500, { reason: 'no-price' });
          }).finally(releaseSlot);
        } else if (pathname === '/api/orders' && req.method === 'GET') {
          if (!checkPinForGet()) return;
          sendRest({ status: 200, body: LanRest.ordersList(store, {
            limit: url.searchParams.get('limit'), status: url.searchParams.get('status'),
          }) });
        } else if (pathname === '/api/orders' && req.method === 'POST') {
          // The record is `lib/lan-rest.js orderCreate`'s — the Mac's LAN
          // server builds the same one — and it is built INSIDE the write.
          readRestBody(async (body) => {
            try {
              const parsed = parseLanJsonBody(body);
              // lib/order-new.js takes its randomness from the host: the job's
              // tracking and quote-approval tokens, and its id tag.
              const ctx = {
                nowMs: Date.now(), rand: crypto.randomBytes(2).toString('hex'),
                tokens: { tracking: crypto.randomBytes(16), quoteApproval: crypto.randomBytes(16), id: crypto.randomBytes(4) },
              };
              sendRest(await restWrite((cur) => LanRest.orderCreate(cur, parsed, ctx)));
            } catch (e) {
              res.writeHead(400);
              res.end(JSON.stringify({ error: String(e) }));
            }
          });
        } else if (pathname === '/api/queue') {
          // Owner data (client + project names): require PIN when one is configured.
          if (!checkPinForGet()) return;
          res.writeHead(200);
          res.end(JSON.stringify(LanPages.queueJson(store)));
        } else if (pathname === '/api/machines/live' && req.method === 'GET') {
          if (!checkPinForGet()) return;
          // The rows are built by lib/live-snapshot.js, the same rule the
          // Khayt Cloud snapshot is made of, so a phone hears the same thing
          // over the LAN and through the cloud.
          const live = require('./live-snapshot.js').liveRows(store, printerCache() || {});
          res.writeHead(200);
          res.end(JSON.stringify(live));

        } else if (pathname === '/api/machines') {
          // Owner data (machine names): require PIN when one is configured.
          if (!checkPinForGet()) return;
          sendRest({ status: 200, body: LanRest.machinesList(store) });
        // ── iOS companion: inventory ────────────────────────────
        // ── Cost a part from the phone ──────────────────────────────────────
        // A customer walks in holding a part; the phone costs it with the
        // shop's own maths against the live book. The rule is
        // `lib/lan-rest.js quotePart`, the one the Mac's LAN server calls, so
        // the two can never quote the same part differently (it was inline
        // here until the Mac needed it). Owner-gated: costs are not
        // customer-facing.
        } else if (pathname === '/api/quote' && req.method === 'POST') {
          if (!checkPinForGet()) return;
          readRestBody((body) => {
            let part;
            // `null` fallback, not the default `{}`: an empty body is a caller
            // mistake, and costing it would answer a question nobody asked
            // with a number that looks authoritative.
            try { part = parseLanJsonBody(body, null); } catch (_) { part = null; }
            sendRest(LanRest.quotePart(STORE() || {}, part, { today: localDay() }));
          });

        } else if (pathname === '/api/inventory' && req.method === 'GET') {
          if (!checkPinForGet()) return;
          // Projected, not dumped — see pickLanSpoolRead (lib/lan-rest.js).
          sendRest({ status: 200, body: LanRest.inventoryList(store) });

        } else if (pathname === '/api/waiting-list' && req.method === 'GET') {
          if (!checkPinForGet()) return;
          sendRest({ status: 200, body: LanRest.waitingList(store) });

        } else if (pathname === '/api/clients' && req.method === 'GET') {
          if (!checkPinForGet()) return;
          // `name` resolved through the shop's content languages; nameEn/nameAr
          // kept for the shipped companion (lib/lan-rest.js clientsList).
          sendRest({ status: 200, body: LanRest.clientsList(store) });
        // ── Record an expense, receipt and all ──────────────────────────────
        // A receipt is a photograph and the phone is the camera; the desktop's
        // own expense form expects a file already sitting on that machine.
        //
        // This is the first endpoint that accepts BINARY, so the care is all in
        // what it refuses:
        //   · the image is identified by its own first bytes, never by a
        //     declared type or filename — a claim is not evidence, and this
        //     writes into a directory the desktop will later shell-open;
        //   · the filename is generated here, so nothing caller-supplied can
        //     traverse out of the directory or overwrite another receipt;
        //   · the body cap is raised for this route ALONE, because a phone photo
        //     does not fit in the 1 MB that suits a JSON payload;
        //   · a failed write leaves no expense behind, so there is never a row
        //     pointing at a receipt that does not exist.
        // Owner-PIN gated by the global write rule, like every other write.
        } else if (pathname === '/api/expense' && req.method === 'POST') {
          let body = '';
          req.on('data', (chunk) => {
            if (Buffer.byteLength(body) + chunk.length > MAX_RECEIPT_BODY) {
              res.writeHead(413, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Receipt too large' }));
              req.socket.destroy();
              return;
            }
            body += chunk;
          });
          req.on('end', async () => {
            // The receipt this request wrote, so every way out that saves no expense removes it,
            // the catch included (#3006 read: a book that could not be read left it behind).
            let writtenReceipt = null;
            try {
              const raw = parseLanJsonBody(body, null);
              if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Invalid expense payload' }));
                return;
              }
              const amount = Math.max(0, Number.isFinite(+raw.amount) ? +raw.amount : 0);
              // Mirrors the desktop form: an expense with no amount is not an
              // expense, and would sit in the ledger contributing nothing.
              if (!(amount > 0)) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Amount is required' }));
                return;
              }

              // Write the receipt FIRST. If this fails the expense is never
              // created, rather than leaving a row pointing at nothing.
              let receiptPath = null;
              if (raw.receiptBase64) {
                if (typeof receiptsDir !== 'function') {
                  res.writeHead(501, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify({ error: 'This desktop cannot store receipts' }));
                  return;
                }
                let buf;
                try { buf = Buffer.from(String(raw.receiptBase64), 'base64'); } catch (_) { buf = null; }
                const ext = sniffReceiptType(buf);
                if (!ext) {
                  res.writeHead(415, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify({ error: 'Receipt must be a JPEG, PNG or PDF' }));
                  return;
                }
                if (buf.length > MAX_RECEIPT_BYTES) {
                  res.writeHead(413, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify({ error: 'Receipt too large' }));
                  return;
                }
                const full = path.join(receiptsDir(), receiptFilename(ext));
                await fs.promises.writeFile(full, buf);
                receiptPath = full;
                writtenReceipt = full;
              }

              const str = (v, max = 500) => String(v || '').trim().slice(0, max);
              const entry = {
                id: uniqueLanId('EXP'),
                // The RECEIPT's day when the phone sends one (a receipt scanned a month later belongs to
                // the day it was paid, and to that day's VAT period, as the Mac files it; iPhone lane via
                // Dev Hub, Dec 5); the shop's calendar day only when none is sent. A sent date is judged
                // by addRefusal below exactly as the shop's own adds are: a filed period is refused
                // (filed_period), a date that is not a real day too (bad_date), never quietly moved to today.
                date: (raw.date === undefined || raw.date === null || String(raw.date).trim() === '')
                  ? localDay() : String(raw.date).trim().slice(0, 40),
                category: str(raw.category, 60) || 'other',
                amount,
                note: str(raw.note),
                orderId: str(raw.orderId, 128) || null,
                receiptPath,
                recurring: null,   // a phone capture is a one-off by definition
                nextDue: null,
                locationId: str(raw.locationId, 128) || '',
              };

              // Not into a VAT return already filed (lib/expense-book.js addRefusal), judged against
              // the settings ON DISK inside the same write, so a filing made a moment ago counts.
              const EB = require('./expense-book.js');
              let held = null;
              await updateStoreOnDisk((cur) => {
                held = EB.addRefusal(entry.date, { settings: cur && cur.settings });
                return held ? cur : { ...cur, expenses: [entry, ...(cur.expenses || [])] };
              });
              if (held) {
                if (receiptPath) await fs.promises.unlink(receiptPath).catch(() => {});
                // NOT kept against the Idempotency-Key (#3006 read): the phone keeps its key on a
                // refusal, and a kept 409 would answer the same draft for 48 h after the owner
                // fixed the settings or the period. The next try runs the rule again.
                res.idempotencyDontKeep = true;
                res.writeHead(409, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'expense_refused', reason: held.refused, period: held.period || null }));
                return;
              }
              if (getMainWindow() && !getMainWindow().isDestroyed()) {
                getMainWindow().webContents.send('lan-expense-added', { entry });
              }
              res.writeHead(201, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true, entry }));
            } catch (e) {
              if (writtenReceipt) await fs.promises.unlink(writtenReceipt).catch(() => {});
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Could not record this expense' }));
            }
          });

        // ── Log a failed print, at the machine ──────────────────────────────
        // Waste gets recorded where it happens or it does not get recorded at
        // all, and unrecorded waste is exactly the number a shop most needs. The
        // desktop's own waste form is a walk back to the desk with a failed part
        // in your hand.
        //
        // Writes require the owner PIN through the global gate above (a POST is
        // a write, and this route is in no exemption list), and `waste` is not in
        // the API-token scope map, so a scoped automation token cannot reach it
        // either. Both are defaults rather than something remembered here.
        } else if (pathname === '/api/waste' && req.method === 'POST') {
          readRestBody(async (body) => {
            try {
              const raw = parseLanJsonBody(body, null);
              const ctx = { nowMs: Date.now(), rand: crypto.randomBytes(2).toString('hex') };
              // The deduction is computed INSIDE the write, against the spool as
              // it stands when this write's turn comes (lib/lan-rest.js).
              sendRest(await restWrite((cur) => LanRest.wasteCreate(cur, raw, ctx)));
            } catch (e) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Could not log this waste entry' }));
            }
          });

        } else if (pathname === '/api/inventory' && req.method === 'POST') {
          // The shelf's own rule makes the spool (lib/spool-edit.js through
          // lib/lan-rest.js inventoryCreate), so a roll booked in at the shelf
          // is the same object as one typed at the desk.
          readRestBody(async (body) => {
            try {
              const rawSpool = parseLanJsonBody(body);
              const ctx = { nowMs: Date.now(), rand: crypto.randomBytes(2).toString('hex') };
              sendRest(await restWrite((cur) => LanRest.inventoryCreate(cur, rawSpool, ctx)));
            } catch (e) {
              res.writeHead(400);
              res.end(JSON.stringify({ error: String(e) }));
            }
          });

        } else if (pathname.startsWith('/api/inventory/') && (req.method === 'PATCH' || req.method === 'DELETE')) {
          let spoolId = '';
          try { spoolId = decodeURIComponent(pathname.split('/api/inventory/')[1].split('/')[0]); } catch (_) { spoolId = ''; }
          if (req.method === 'DELETE') {
            (async () => {
              try {
                sendRest(await restWrite((cur) => LanRest.inventoryDelete(cur, spoolId)));
              } catch (e) {
                res.writeHead(400);
                res.end(JSON.stringify({ error: String(e) }));
              }
            })();
            return;
          }
          readRestBody(async (body) => {
            try {
              const parsed = parseLanJsonBody(body);
              const ctx = { nowMs: Date.now() };
              sendRest(await restWrite((cur) => LanRest.inventoryPatch(cur, spoolId, parsed, ctx)));
            } catch (e) {
              res.writeHead(400);
              res.end(JSON.stringify({ error: String(e) }));
            }
          });

        } else if (pathname.startsWith('/api/waiting-list/') && req.method === 'PATCH') {
          let itemId = '';
          try { itemId = decodeURIComponent(pathname.split('/api/waiting-list/')[1].split('/')[0]); } catch (_) { itemId = ''; }
          // A declined entry moves to waitingListHistory, stamped declinedAt
          // (lib/lan-rest.js waitingListPatch).
          readRestBody(async (body) => {
            try {
              const parsed = parseLanJsonBody(body);
              const ctx = { nowMs: Date.now() };
              sendRest(await restWrite((cur) => LanRest.waitingListPatch(cur, itemId, parsed, ctx)));
            } catch (e) {
              res.writeHead(400);
              res.end(JSON.stringify({ error: String(e) }));
            }
          });

        } else if (pathname.match(/^\/api\/orders\/[^/]+\/quote-url$/) && req.method === 'GET') {
          if (!checkPinForGet()) return;
          let orderId = '';
          try { orderId = decodeURIComponent(pathname.split('/api/orders/')[1].replace('/quote-url', '')); } catch (_) { orderId = ''; }
          sendRest(LanRest.orderQuoteUrl(store, orderId, `http://${req.headers.host || 'localhost'}`, { today: localDay() }));

        } else if (pathname.match(/^\/api\/orders\/[^/]+\/delivered$/) && req.method === 'POST') {
          // J11 B2: a finished job handed over (lib/lan-rest.js orderDelivered), orders:write.
          let orderId = '';
          try { orderId = decodeURIComponent(pathname.split('/api/orders/')[1].replace(/\/delivered$/, '')); } catch (_) { orderId = ''; }
          readRestBody(async (body) => {
            try {
              if (body.trim()) parseLanJsonBody(body);
              // Signed back to the phone that signed it (J11 B2), as the manager routes are on the Mac.
              const out = await restWrite((cur) => LanRest.orderDelivered(cur, orderId, { nowMs: Date.now() }));
              sendSigned(out.status, out.body);
            } catch (e) {
              // Signed too: the phone reads an unsigned answer on this route as no clear answer (#3408).
              sendSigned(400, { error: String(e) });
            }
          });

        } else if (pathname.match(/^\/api\/orders\/[^/]+\/approve$/) && req.method === 'POST') {
          let orderId = '';
          try { orderId = decodeURIComponent(pathname.split('/api/orders/')[1].replace('/approve', '')); } catch (_) { orderId = ''; }
          readRestBody(async (body) => {
            try {
              if (body.trim()) parseLanJsonBody(body);
              // Decided on the book as it is inside the write: a quote that moved
              // underneath is answered as it now is (lib/lan-rest.js orderApprove).
              const ctx = { nowIso: new Date().toISOString() };
              sendRest(await restWrite((cur) => LanRest.orderApprove(cur, orderId, ctx)));
            } catch (e) {
              res.writeHead(400);
              res.end(JSON.stringify({ error: String(e) }));
            }
          });

        // ── An owner's phone flipping "Make no internet calls" ─────────
        } else if (pathname === '/api/network/switch' && req.method === 'POST') {
          // The Mac's route (docs/LAN_API.md, LanServer.swift), on Windows and
          // Linux. A signed, enrolled phone only: the bare PIN or an API token
          // is refused. Its role was asked before any route ran: the route is
          // not in the role table, so only the owner's phone gets here. Every
          // answer is signed back, so the phone shows "Done" only when this
          // computer really said so.
          if (!phoneNetworkSwitch) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, reason: 'not-found' })); return; }
          if (notSignedPhone()) { sendSigned(403, { ok: false, reason: 'device-key-required' }); return; }
          let deviceName = '';
          try { const me = lanDevices ? lanDevices.list().find((x) => x.deviceId === device.deviceId) : null; deviceName = me ? me.name : ''; } catch (_) { deviceName = ''; }
          Promise.resolve()
            .then(() => phoneNetworkSwitch.handle({ body: signedBody, deviceName }))
            .then((out) => sendSigned(out.status, out.body))
            .catch(() => sendSigned(409, { ok: false, reason: 'not-saved' }));
        // ── iOS companion: update order status / machine ─────────
        } else if (/^\/api\/printer\/[^/]+\/bed-clear$/.test(pathname) && req.method === 'POST') {
          // A paired phone saying a plate is empty ("Bed is clear" / "Taken
          // off"), the Mac's route (docs/LAN_API.md): the same write as the
          // desk's button, through the shared rule (lib/lan-rest.js
          // machineBedClear). Only a signed, enrolled phone: the bare PIN or a
          // token is refused. Its role (machines:control) was asked before
          // any route ran. The answers are signed back, as the Mac's are.
          if (notSignedPhone()) { sendSigned(403, { ok: false, reason: 'device-key-required' }); return; }
          if (!STORE()) { res.setHeader('Retry-After', '2'); sendSigned(503, { ok: false, reason: 'busy' }); return; }
          let machineId = '';
          try { machineId = decodeURIComponent(pathname.split('/')[3]); } catch (_) { machineId = ''; }
          restWrite((cur) => LanRest.machineBedClear(cur, machineId, { nowMs: Date.now() }))
            .then((out) => sendSigned(out.status, out.body))
            .catch((e) => sendSigned(500, { ok: false, reason: 'not-saved', message: String((e && e.message) || e) }));
        // ── Send to printer, from a phone (docs/LAN_API.md; the Mac's Shop+PhonePrinterSend) ──
        // A signed, enrolled phone only: the PIN or a token is refused. Its role (machines:control)
        // and the shop's per-printer "send" were asked before any route ran (roleRefused). This
        // computer's staff lock is not asked: the phone's role is the authority (M4).
        } else if (phoneSends && PhoneSendHost.routeOf(pathname) && PhoneSendHost.routeOf(pathname).route === 'files' && req.method === 'GET') {
          if (!checkPinForGet()) return;
          if (notSignedPhone()) { sendSigned(403, { ok: false, reason: 'device-key-required' }); return; }
          const { machineId } = PhoneSendHost.routeOf(pathname);
          phoneSends.files(machineId, url.searchParams.get('job'))
            .then((out) => sendSigned(out.status, out.body))
            .catch(() => sendSigned(503, { ok: false, reason: 'busy' }));
        } else if (phoneSends && PhoneSendHost.routeOf(pathname) && PhoneSendHost.routeOf(pathname).route === 'send' && req.method === 'POST') {
          if (notSignedPhone()) { sendSigned(403, { ok: false, reason: 'device-key-required' }); return; }
          const { machineId } = PhoneSendHost.routeOf(pathname);
          const raw = signedBody ? signedBody.toString('utf8') : '';
          let value;
          try { value = raw.trim() ? JSON.parse(raw) : null; } catch (_) { value = undefined; }
          if (value === undefined) { sendSigned(400, { ok: false, reason: 'bad-body', field: null }); return; }
          phoneSends.send(machineId, value, 'device:' + device.deviceId)
            .then((out) => sendSigned(out.status, out.body))
            .catch(() => sendSigned(503, { ok: false, reason: 'busy' }));
        } else if (phoneSends && PhoneSendHost.sendStatusRoute(pathname) && req.method === 'GET') {
          if (!checkPinForGet()) return;
          if (notSignedPhone()) { sendSigned(403, { ok: false, reason: 'device-key-required' }); return; }
          const out = phoneSends.status(PhoneSendHost.sendStatusRoute(pathname).sendId, 'device:' + device.deviceId);
          sendSigned(out.status, out.body);
        // ── Pause, resume, stop from a phone (docs/LAN_API.md; the Mac's Shop.phonePrinterCommand) ──
        // A signed, enrolled phone only. Its role (machines:control) and the shop's per-printer
        // "control" were asked before any route ran (roleRefused); this computer's staff lock is not.
        } else if (phoneSends && PhoneSendHost.routeOf(pathname) && PhoneSendHost.routeOf(pathname).route === 'control' && req.method === 'POST') {
          if (notSignedPhone()) { sendSigned(403, { ok: false, reason: 'device-key-required' }); return; }
          const { machineId, verb } = PhoneSendHost.routeOf(pathname);
          phoneSends.control(machineId, verb)
            .then((out) => sendSigned(out.status, out.body))
            .catch(() => sendSigned(503, { ok: false, reason: 'busy' }));
        // ── Printed outside Khayt, from a phone (Figma page 29, frame 6) ──
        // The phone cannot reach a printer, so this computer reads the
        // printer's own history for it (docs/LAN_API.md). A signed, enrolled
        // phone only; its role was asked before any route ran
        // (lib/device-roles.js). The phone never sends a path or a URL: the
        // time-lapse is matched HERE from a fresh read, and the phone is told
        // its size only. Answers are signed back, as bed-clear's are.
        } else if (typeof printedOutsideReads === 'function' && /^\/api\/machines\/[^/]+\/history$/.test(pathname) && req.method === 'GET') {
          if (notSignedPhone()) { sendSigned(403, { ok: false, reason: 'device-key-required' }); return; }
          let machineId = '';
          try { machineId = decodeURIComponent(pathname.split('/')[3]); } catch (_) { machineId = ''; }
          const target = LanRest.historyTarget(STORE() || {}, machineId);
          if (!target.machine) { sendSigned(target.status, target.body); return; }
          Promise.resolve(printedOutsideReads(target.machine))
            .then((prints) => { const out = LanRest.historyBody(prints); sendSigned(out.status, out.body); })
            .catch((e) => { console.warn('[lan] printer history:', String((e && e.message) || e).slice(0, 160)); sendSigned(502, { error: "Could not read the printer's history.", code: 'printer-unreadable' }); });
        // ── Another of a job (duplicate-job-lan.md; lib/lan-rest.js orderDuplicate) ──
        // The phone names the job; this computer builds the copy by the desk's
        // own rule (lib/record-duplicate.js jobInput) inside the write, and its
        // role was asked before any route ran (orders:write, or quote:write
        // for a copy of a quote). A SIGNED, ENROLLED PHONE ONLY (Dev Hub on
        // #3373, H2): the PIN, an API token, or a token beside a signed phone
        // is refused — the rule of every signed-phone route (#3370). Every
        // answer is signed.
        } else if (/^\/api\/orders\/[^/]+\/duplicate$/.test(pathname) && req.method === 'POST') {
          if (notSignedPhone()) { sendSigned(403, { ok: false, reason: 'device-key-required' }); return; }
          // A book not read yet ({} before the sync): busy, and never kept for a
          // retry — a "gone" kept 48 h would answer every retry (Fable M3).
          const loaded = STORE();
          if (!loaded || !loaded.settings || typeof loaded.settings !== 'object') {
            res.idempotencyDontKeep = true;
            res.setHeader('Retry-After', '2');
            sendSigned(503, { ok: false, reason: 'busy' });
            return;
          }
          let orderId = null;
          try { orderId = decodeURIComponent(pathname.split('/')[3]); } catch (_) { orderId = null; }
          if (!orderId) { sendSigned(404, { error: 'Order not found', code: 'gone' }); return; }
          readRestBody(async (body) => {
            let parsed;
            try { parsed = parseLanJsonBody(body); } catch (_) { sendSigned(400, { error: 'Invalid JSON', code: 'bad_body' }); return; }
            const ctx = {
              nowMs: Date.now(), rand: crypto.randomBytes(2).toString('hex'),
              tokens: { tracking: crypto.randomBytes(16), quoteApproval: crypto.randomBytes(16), id: crypto.randomBytes(4) },
            };
            try {
              const out = await restWrite((cur) => LanRest.orderDuplicate(cur, orderId, parsed, ctx));
              sendSigned(out.status, out.body);
            } catch (e) {
              sendSigned(500, { error: 'The copy could not be saved.' });
            }
          });
        // ── Fail QC at the bench (lib/lan-rest.js orderQcFail) ──
        // The desktop's Fail QC as one write: the failure, its waste row, the
        // grams off the shelf, and the ending the shop's QC setting decides
        // (scrapped, or back to Pending). Never a cancel. A SIGNED, ENROLLED
        // PHONE ONLY, its role asked before any route ran (orders:write).
        // Every answer is signed; a book not read yet is busy, never kept for
        // a retry; a refusal is not kept either, so a retry after the shop
        // changed its setting is judged again.
        } else if (/^\/api\/orders\/[^/]+\/qc-fail$/.test(pathname) && req.method === 'POST') {
          if (notSignedPhone()) { sendSigned(403, { ok: false, reason: 'device-key-required' }); return; }
          // A key is required, not optional: a retry without one would fail the job a second
          // time, or be refused (not_in_qc) for its own success. The phone always sends one.
          if (req.headers['idempotency-key'] == null) {
            sendSigned(400, { error: 'An Idempotency-Key header is required.', code: 'idempotency_key_required' });
            return;
          }
          const loaded = STORE();
          if (!loaded || !loaded.settings || typeof loaded.settings !== 'object') {
            res.idempotencyDontKeep = true;
            res.setHeader('Retry-After', '2');
            sendSigned(503, { ok: false, reason: 'busy' });
            return;
          }
          let orderId = null;
          try { orderId = decodeURIComponent(pathname.split('/')[3]); } catch (_) { orderId = null; }
          if (!orderId) { sendSigned(404, { error: 'Order not found', code: 'gone' }); return; }
          readRestBody(async (body) => {
            let parsed;
            try { parsed = body.trim() ? parseLanJsonBody(body) : {}; } catch (_) {
              res.idempotencyDontKeep = true;
              sendSigned(400, { error: 'Invalid JSON', code: 'bad_body' });
              return;
            }
            const ctx = { nowMs: Date.now(), rand: crypto.randomBytes(2).toString('hex'), today: localDay() };
            try {
              const out = await restWrite((cur) => LanRest.orderQcFail(cur, orderId, parsed, ctx));
              if (out.status !== 200) res.idempotencyDontKeep = true;
              sendSigned(out.status, out.body);
            } catch (e) {
              res.idempotencyDontKeep = true;
              sendSigned(500, { error: 'The failure could not be saved.' });
            }
          });
        } else if (typeof printedOutsideReads === 'function' && /^\/api\/orders\/[^/]+\/printed-outside$/.test(pathname) && req.method === 'POST') {
          if (notSignedPhone()) { sendSigned(403, { ok: false, reason: 'device-key-required' }); return; }
          if (!STORE()) { res.setHeader('Retry-After', '2'); sendSigned(503, { ok: false, reason: 'busy' }); return; }
          let orderId = '';
          try { orderId = decodeURIComponent(pathname.split('/')[3]); } catch (_) { orderId = ''; }
          readRestBody(async (body) => {
            let parsed;
            try { parsed = parseLanJsonBody(body); } catch (e) { sendSigned(400, { error: 'Invalid JSON' }); return; }
            // Refused before the printer is asked anything: an unknown order
            // or machine, or one that keeps no history.
            const pre = LanRest.printedOutside(STORE() || {}, orderId, parsed, { prints: [], nowMs: Date.now() });
            // With no prints, a request that is otherwise fine can only be
            // "not in history"; anything else is the real answer.
            if (!(pre.status === 409 && pre.body && pre.body.code === 'not-in-history')) { sendSigned(pre.status, pre.body); return; }
            const target = LanRest.historyTarget(STORE() || {}, parsed && parsed.machineId);
            let prints;
            try { prints = await printedOutsideReads(target.machine); } catch (e) {
              console.warn('[lan] printer history:', String((e && e.message) || e).slice(0, 160));
              sendSigned(502, { error: "Could not read the printer's history.", code: 'printer-unreadable' });
              return;
            }
            try {
              const out = await restWrite((cur) => LanRest.printedOutside(cur, orderId, parsed, { prints, nowMs: Date.now() }));
              sendSigned(out.status, out.body);
            } catch (e) {
              sendSigned(500, { ok: false, reason: 'not-saved', message: String((e && e.message) || e) });
            }
          });
        // ── A job's time-lapse, from a phone (the Mac's Shop+TimelapseKeep.swift) ──
        // GET: whether the job has one on its printer, kept or not, and where
        // the printer serves it. POST …/keep: copy it into the job's files
        // ("Keep as proof"), up to 150 MB. A signed, enrolled phone only: the
        // bare PIN or an API token is refused (the answer holds a printer's
        // address; the keep writes the job and the disk). Its role was asked
        // before any route ran (lib/device-roles.js: orders:read for the GET,
        // orders:write for the keep). The phone names a JOB and nothing else:
        // the printer, the video and the file name come from the book's record
        // (lib/timelapse-attach.js). Every answer is signed back: the phone
        // opens `url` only from an answer whose signature it checked.
        } else if (phoneTimelapse && req.method === 'GET' && (LanRest.timelapsePath(pathname) || {}).keep === false) {
          if (notSignedPhone()) { sendSigned(403, { ok: false, reason: 'device-key-required' }); return; }
          const book = STORE();
          if (!book) { res.setHeader('Retry-After', '2'); sendSigned(503, { ok: false, reason: 'busy' }); return; }
          const { id } = LanRest.timelapsePath(pathname);
          const job = (Array.isArray(book.printLog) ? book.printLog : []).find((o) => o && o.id === id);
          if (!job) { sendSigned(404, { ok: false, reason: 'not-found' }); return; }
          const rec = job.printerTimelapse && typeof job.printerTimelapse === 'object' ? job.printerTimelapse : null;
          const machine = rec ? (Array.isArray(book.machines) ? book.machines : []).find((m) => m && String(m.id) === String(rec.machineId)) || null : null;
          let copying = false;
          try { copying = phoneTimelapse.copying(id) === true; } catch (_) { copying = false; }
          sendSigned(200, TimelapseAttach.phoneState(job, machine, { copying }));
        } else if (phoneTimelapse && req.method === 'POST' && (LanRest.timelapsePath(pathname) || {}).keep === true) {
          if (notSignedPhone()) { sendSigned(403, { ok: false, reason: 'device-key-required' }); return; }
          // No body is taken: the phone sends none (KhaytAPIClient jobTimelapseAnswer).
          // Anything sent is refused, so nothing in a request can name a file.
          if (signedBody && signedBody.length) { sendSigned(413, { ok: false, reason: 'no-body-expected' }); return; }
          const ctype = String(req.headers['content-type'] || '').trim();
          if (ctype && !/^application\/json\b/i.test(ctype)) { sendSigned(415, { ok: false, reason: 'unsupported-type' }); return; }
          if (!STORE()) { res.setHeader('Retry-After', '2'); sendSigned(503, { ok: false, reason: 'busy' }); return; }
          const { id } = LanRest.timelapsePath(pathname);
          if (!(STORE().printLog || []).some((o) => o && o.id === id)) { sendSigned(404, { ok: false, reason: 'not-found' }); return; }
          // Refused before the printer is asked, as the Mac's keepTimelapse is:
          // a book this computer may not write gets no copy on its disk.
          let readOnly = false;
          try { readOnly = typeof phoneTimelapse.readOnly === 'function' && phoneTimelapse.readOnly() === true; } catch (_) { readOnly = true; }
          if (readOnly) { const a = TimelapseAttach.keepAnswer({ refused: 'read-only' }); sendSigned(a.status, a.body); return; }
          Promise.resolve()
            .then(() => phoneTimelapse.keep(id))
            .then(async (r) => {
              const out = r && typeof r === 'object' ? r : { ok: false, reason: 'unreachable' };
              if (out.ok === true && out.row) {
                // The copy is on disk; the row goes onto the job in the book's own
                // write. A job gone, or a video kept meanwhile, leaves no file behind.
                let wrote;
                try { wrote = await restWrite((cur) => LanRest.timelapseKept(cur, id, out.row)); } catch (e) { wrote = { failed: String((e && e.message) || e) }; }
                // Not a file any job in the book already names: that one is kept proof.
                const named = (name) => ((STORE() || {}).printLog || []).some((o) => o && Array.isArray(o.attachedFiles) && o.attachedFiles.some((f) => f && f.filename === name));
                if ((!wrote || !wrote.kept) && !named(out.row.filename)) { try { phoneTimelapse.discard(out.row.filename); } catch (_) { /* gone */ } }
                if (wrote && wrote.kept) return TimelapseAttach.keepAnswer({ kept: { filename: out.row.filename, bytes: out.row.size } });
                if (wrote && wrote.already) return TimelapseAttach.keepAnswer({ already: true });
                if (wrote && wrote.gone) return TimelapseAttach.keepAnswer({ refused: 'none' });
                return TimelapseAttach.keepAnswer({ refused: 'not-saved', message: 'The job could not be saved.' });
              }
              if (out.reason === 'already') return TimelapseAttach.keepAnswer({ already: true });
              if (out.reason === 'over-budget' || out.reason === 'size-unknown') {
                return TimelapseAttach.keepAnswer({ link: { reason: out.reason, bytes: out.bytes, maxBytes: out.maxBytes } });
              }
              return TimelapseAttach.keepAnswer({ refused: out.reason });
            })
            .then((a) => sendSigned(a.status, a.body))
            .catch(() => sendSigned(502, { ok: false, reason: 'printer-unreachable' }));
        } else if (/^\/api\/orders\/[^/]+\/photos$/.test(pathname) && req.method === 'POST') {
          // A paired phone adding a photo to a job (docs/LAN_API.md), as the
          // native Mac's LanServer does: the body is the JPEG itself, at most
          // 8 MB (the order editor's own cap), and only a signed, enrolled
          // phone may send one. The owner PIN on its own, or an API token, is
          // refused, so a photo on a job always came from a device the owner
          // paired. A signed body was read and judged before any route ran
          // (withSignedBody), so nothing here reads an unsigned one.
          const sendPhoto = (status, out) => {
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(out));
          };
          if (notSignedPhone()) { sendPhoto(403, { ok: false, reason: 'device-key-required' }); return; }
          if (typeof encodeJobPhoto !== 'function' || typeof orderPhotosDir !== 'function') {
            sendPhoto(501, { ok: false, reason: 'write-failed', message: 'This desktop cannot store job photos' });
            return;
          }
          let orderId = '';
          try { orderId = decodeURIComponent(pathname.split('/api/orders/')[1].replace(/\/photos$/, '')); } catch (_) { orderId = ''; }
          const findJob = (book) => (Array.isArray(book && book.printLog) ? book.printLog : []).find((o) => o && o.id === orderId);
          if (!orderId || !findJob(STORE())) { sendPhoto(404, { ok: false, reason: 'not-found' }); return; }
          const chunks = [];
          let size = 0, refused = false;
          req.on('data', (c) => {
            if (refused) return;
            size += c.length;
            if (size > MAX_JOB_PHOTO_BYTES) { refused = true; chunks.length = 0; return; }
            chunks.push(c);
          });
          req.on('end', async () => {
            try {
              if (refused || size === 0) { sendPhoto(413, { ok: false, reason: 'too-large' }); return; }
              const enc = encodeJobPhoto(Buffer.concat(chunks));
              if (!enc || !enc.ok) { sendPhoto(415, { ok: false, reason: 'not-an-image' }); return; }
              // The file first, then the record: a write that fails leaves a
              // stray file, never a photo on the job that points at nothing.
              const safeId = path.basename(orderId).replace(/[^a-zA-Z0-9_-]/g, '_');
              const first = (findJob(STORE()).printPhotos || []).length;
              const filename = `${safeId}-${first}-${Date.now().toString(36)}.jpg`;
              await fs.promises.writeFile(path.join(orderPhotosDir(), filename), enc.full);
              // `source` says where a photo came from: 'phone' here, 'printer' for
              // the finish snapshot, 'shop' for one added at the desk. Optional:
              // older photos have none.
              const photo = { thumb: enc.thumb, filename, source: 'phone' };
              let index = -1;
              await updateStoreOnDisk((cur) => {
                const log = Array.isArray(cur.printLog) ? cur.printLog : [];
                const i = log.findIndex((o) => o && o.id === orderId);
                if (i === -1) return cur;
                const job = log[i];
                const photos = [...(Array.isArray(job.printPhotos) ? job.printPhotos : []), photo];
                index = photos.length - 1;
                const next = log.slice();
                next[i] = { ...job, printPhotos: photos };
                return { ...cur, printLog: next };
              });
              if (index === -1) {
                // The job was deleted between the check and the write.
                fs.promises.unlink(path.join(orderPhotosDir(), filename)).catch(() => {});
                sendPhoto(404, { ok: false, reason: 'not-found' });
                return;
              }
              // The window holds the book and saves the whole of it, so it is
              // told, and ADDS the photo to its own copy; otherwise its next save
              // would write the job back without it.
              if (getMainWindow() && !getMainWindow().isDestroyed()) {
                getMainWindow().webContents.send('lan-order-photo-added', { id: orderId, photo });
              }
              sendPhoto(201, { ok: true, index, filename });
            } catch (e) {
              sendPhoto(500, { ok: false, reason: 'write-failed', message: String((e && e.message) || e) });
            }
          });
        // EXACTLY /api/orders/<id>: a sub-path is not a move (#3409 review; the Mac's rest.isEmpty).
        } else if (/^\/api\/orders\/[^/]+$/.test(pathname) && req.method === 'PATCH') {
          let orderId = '';
          try { orderId = decodeURIComponent(pathname.split('/api/orders/')[1].split('/')[0]); } catch (_) { orderId = ''; }
          readRestBody(async (body) => {
            try {
              const parsed = parseLanJsonBody(body);
              // Signed back to a phone that signed it (J11 B2: the cancel answers a phone that acts on it).
              // mayCancel, read inside the write with the job (#3409 review): the PIN is the owner; a
              // signed phone holds orders:cancel or not by its record NOW; a token never does.
              const mayCancel = () => {
                if (apiTokenScoped === true) return false;
                if (!device || device.ok !== true) return true;
                const rec = lanDevices ? lanDevices.rulesRecord(device.deviceId) : null;
                return !!rec && DeviceRoles.heldScopes(rec).indexOf('orders:cancel') !== -1;
              };
              const out = await restWrite((cur) => LanRest.orderPatch(cur, orderId, parsed, { nowMs: Date.now(), viaToken: apiTokenScoped === true, mayCancel: mayCancel() }));
              sendSigned(out.status, out.body);
            } catch (e) {
              sendSigned(400, { error: String(e) });
            }
          });
        // ── Customer survey submission (public — protected by one-time token) ──
        } else if (pathname === '/api/survey' && req.method === 'POST') {
          // Per-IP throttle: this is the one store-mutating public route without a
          // PIN gate, so cap it (like intake) to prevent token-guessing / write spam.
          if (!checkSurveyRate()) {
            res.writeHead(429, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Too many attempts — try again later' }));
            return;
          }
          let body = '';
          req.on('data', chunk => {
            if (Buffer.byteLength(body) + chunk.length > MAX_BODY) {
              res.writeHead(413, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: 'Request too large' }));
              req.socket.destroy();
              return;
            }
            body += chunk;
          });
          req.on('end', async () => {
            try {
              const parsed = parseLanJsonBody(body, {});
              if (typeof parsed.comment === 'string' && parsed.comment.length > 2000) {
                parsed.comment = parsed.comment.slice(0, 2000);
              }
              const { token, orderId, rating, comment } = parsed;
              if (!token || typeof rating !== 'number' || rating < 1 || rating > 5) {
                res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: 'Invalid payload — token and rating (1-5) are required' }));
                return;
              }
              const byToken = (list) => (list || []).findIndex(o => o && o.surveyToken && safeTokenEqual(o.surveyToken, token));
              if (byToken(STORE().printLog) === -1) {
                res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: 'Invalid or expired survey token' }));
                return;
              }
              const submittedAt = new Date().toISOString();
              let ratedId = null;
              await updateStoreOnDisk((cur) => {
                const log = [...(cur.printLog || [])];
                const i = byToken(log);
                if (i === -1) return cur;   // the token was spent by a concurrent submit
                ratedId = log[i].id;
                log[i] = {
                  ...log[i],
                  survey: { rating, comment: (comment || '').trim(), submittedAt },
                  surveyToken: undefined,
                };
                return { ...cur, printLog: log };
              });
              // The job is the one the write rated. This named `storeData.printLog[idx]`,
              // another handler's variables: a ReferenceError AFTER the write, so the
              // customer was told it failed and the window never heard — and its next
              // save wrote its survey-less copy of the job back over the survey.
              if (ratedId && getMainWindow() && !getMainWindow().isDestroyed()) {
                getMainWindow().webContents.send('lan-survey-submitted', { orderId: ratedId, rating });
              }
              res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ ok: true }));
            } catch (e) {
              res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: String(e) }));
            }
          });

        } else if (pathname.match(/^\/order\/[^/]+\/quote$/) && req.method === 'GET') {
          const rawId = pathname.replace(/^\/order\//, '').replace(/\/quote$/, '');
          const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
          const tokenParam = (url.searchParams.get('token') || '').trim();
          const order = (store.printLog || []).find(o => o.id === safeId);
          // A customer opening the quote saw the literal word "Khayt" as the shop
          // name unless the shop wrote English: `bizEn` is empty for a Turkish one.
          const shopName = store.settings?.shopName
            || KhaytContentLanguages.read(store.settings, 'biz', (store.settings && store.settings.lang) || 'en', store.settings)
            || 'Khayt';
          const invalidLinkHtml = LanQuotePage.notice('invalid_link');
          setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          // ONE answer for a missing order and a wrong link (desktop audit item 9): a 404 for one and a
          // 403 for the other told anyone on the network which order ids exist.
          if (!order || !order.quoteApprovalToken || !verifyQuoteApprovalToken(order, tokenParam)) {
            res.writeHead(403);
            res.end(invalidLinkHtml);
          } else {
            const alreadyApproved = order.status !== 'quote' && !(order.status === 'on_hold' && order.hasQuote);
            res.writeHead(200);
            res.end(renderLanQuoteApprovalPage({
              order,
              shopName,
              approvePath: `/order/${safeId}/approve`,
              approvalToken: order.quoteApprovalToken,
              alreadyApproved,
              expired: !alreadyApproved && isQuoteExpired(order),
              // The LAN server reads the store straight off disk, with no
              // defaultSettings() merge behind it — unlike the renderer, where
              // settings.currency is always present. Pass through what is there,
              // and let the page omit the unit rather than guess it.
              // The JOB's currency: a quote in dollars said its figure in the shop's riyals.
              currencyLabel: LanQuotePage.quoteCurrency(order, store),
              lang: LanQuotePage.pageLang(order, store),
            }));
          }

        } else if (pathname.match(/^\/order\/[^/]+\/approve$/) && req.method === 'POST') {
          const rawId = pathname.replace(/^\/order\//, '').replace(/\/approve$/, '');
          const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
          let body = '';
          req.on('data', chunk => {
            if (Buffer.byteLength(body) + chunk.length > MAX_BODY) {
              res.writeHead(413, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Request too large' }));
              req.socket.destroy();
              return;
            }
            body += chunk;
          });
          req.on('end', async () => {
            try {
              const parsed = body.trim() ? parseLanJsonBody(body) : {};
              if (parsed.action && parsed.action !== 'approve') {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Invalid action' }));
                return;
              }
              const storeData = { ...STORE() };
              storeData.printLog = [...(STORE().printLog || [])];
              const idx = storeData.printLog.findIndex(o => o.id === safeId);
              const approvalTok = (url.searchParams.get('token') || parsed.approvalToken || '').trim();
              // What the page showed: an approval counts only for that price (lib/lan-quote-page.js).
              const seen = { price: parsed.seenPrice, currency: parsed.seenCurrency };
              const saidChanged = () => {
                setLanHtmlSecurityHeaders(res);
                res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.writeHead(412);
                res.end(LanQuotePage.notice('price_changed', { lang: LanQuotePage.pageLang(storeData.printLog[idx], storeData) }));
              };
              // ONE answer for a missing order and a wrong link (desktop audit item 9): a 404 for one and a
              // 403 for the other told anyone on the network which order ids exist.
              if (idx === -1 || !verifyQuoteApprovalToken(storeData.printLog[idx], approvalTok)) {
                res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end(LanQuotePage.notice('invalid_link_approve'));
                return;
              }
              const result = applyQuoteApprovalToStore(storeData, safeId, undefined, seen);
              if (!result) {
                res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end(LanQuotePage.notice('order_not_found'));
                return;
              }
              if (result.error === 'price_changed') return saidChanged();
              if (result.error === 'expired') {
                res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end(quoteExpiredHtml());
                return;
              }
              if (result.error === 'cannot_approve') {
                res.writeHead(409, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end(LanQuotePage.notice('cannot_approve'));
                return;
              }
              let owedId = null;
              let movedLate = false;
              let numberCounters = {};
              await updateStoreOnDisk((cur) => {
                const next = { ...cur, printLog: [...(cur.printLog || [])] };
                const r = applyQuoteApprovalToStore(next, safeId, undefined, seen);
                if (r && r.error === 'price_changed') movedLate = true;
                if (!r || r.error) return cur;   // it changed underneath us
                const order = next.printLog.find((o) => o && o.id === safeId);
                if (order) {
                  // THE INVOICE NUMBER IS GIVEN HERE, in this write, on the newest book (#3166 review):
                  // the one rule every path uses (lib/order-new.js ensureInvoiceNumber, once), as the
                  // API's /approve does. Left to the window, it was allocated on the window's own copy
                  // of the counter, and an API approval landing before that save gave the same number.
                  const N = require('./order-new.js');
                  const settingsNext = JSON.parse(JSON.stringify(next.settings || {}));
                  if (N.ensureInvoiceNumber(order, settingsNext, new Date().getFullYear(), next.printLog, next.clients || []) != null) {
                    for (const k of ['invNumNext', 'invNumYear']) numberCounters[k] = settingsNext[k];
                  }
                  // The quote_approved webhook stays owed with the approval (lib/lan-owed.js), drained
                  // by the window, or at the next launch; the number is already on the job.
                  next.settings = LanOwed.record(settingsNext, order, [{ type: 'quote_approved' }]);
                  owedId = safeId + ':' + LanOwed.transitionOf(order);
                }
                return next;
              });
              if (movedLate) return saidChanged();   // the price moved between the check and the write
              const approved = result.order;
              if (getMainWindow() && !getMainWindow().isDestroyed()) {
                getMainWindow().webContents.send('lan-order-updated', {
                  id: safeId,
                  status: 'pending',
                  clientApprovedAt: approved.clientApprovedAt,
                  quoteAcceptedAt: approved.quoteAcceptedAt,
                  quoteApproved: true,
                  owed: owedId,
                  // The counter this approval moved: the window's copy follows it (renderer/app-boot.js).
                  settingsChanged: numberCounters,
                });
              }
              const projectName = lanEscapeHtml(approved.project || approved.id);
              setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
              res.writeHead(200);
              res.end(LanQuotePage.notice('approved', { project: projectName }));
            } catch (e) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: String(e) }));
            }
          });

        } else if (pathname.startsWith('/status/')) {
          const rawId = path.basename(decodeURIComponent(pathname.slice('/status/'.length)).replace(/\.html$/, ''));
          const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
          const order = (store.printLog || []).find(o => o.id === safeId);
          const accessTok = (url.searchParams.get('token') || '').trim();
          if (!order || !order.trackingToken || !verifyOrderAccessToken(order, accessTok, 'trackingToken')) {
            setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.writeHead(403);
            res.end(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Invalid link</title></head><body style="font-family:sans-serif;text-align:center;padding:60px;color:#666;"><h2>Invalid tracking link</h2><p>Use the tracking link your shop sent you.</p></body></html>`);
            return;
          }
          const statusDir = statusPagesDir();
          const filePath = path.join(statusDir, `order-status-${safeId}.html`);
          fs.promises.readFile(filePath, 'utf8').then(html => {
            setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
            res.writeHead(200);
            res.end(prepareStatusHtmlForServe(html));
          }).catch(() => {
            setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.writeHead(404);
            res.end(`<!DOCTYPE html><html><body style="font-family:sans-serif;text-align:center;padding:60px;color:#666;"><h2>Order not found</h2><p>The tracking page for this order is not available yet.</p></body></html>`);
          });
        } else if (pathname.startsWith('/order/') && req.method === 'GET') {
          const rawId = pathname.replace(/^\/order\//, '').replace(/\/status\/?$/, '').replace(/\/quote\/?$/, '');
          const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
          const order = (store.printLog || []).find(o => o.id === safeId);
          setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          const accessTok = (url.searchParams.get('token') || '').trim();
          // ONE answer for a missing order and a wrong link (desktop audit item 9): a 404 for one and a
          // 403 for the other told anyone on the network which order ids exist.
          // A quote goes on to its page only with ITS link, which travels with it; the redirect
          // itself used to say, to anyone, that the id is a quote.
          const quoteOk = order && order.status === 'quote' && order.quoteApprovalToken && verifyQuoteApprovalToken(order, accessTok);
          const trackOk = order && order.status !== 'quote' && order.trackingToken && verifyOrderAccessToken(order, accessTok, 'trackingToken');
          if (quoteOk) {
            res.writeHead(302, { Location: `/order/${safeId}/quote?token=${encodeURIComponent(accessTok)}` });
            res.end();
          } else if (!trackOk) {
            res.writeHead(403);
            res.end(LanOrderPage.notice('invalid_tracking_link'));
          } else {
            res.end(LanOrderPage.trackingPage(order, store));
          }

        } else if (pathname === '/manifest.json' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/manifest+json');
          res.writeHead(200);
          res.end(JSON.stringify(LanPages.manifest(store)));

        } else if ((pathname === '/icon-192.png' || pathname === '/icon-512.png'
                    || pathname === '/icon-maskable-512.png') && req.method === 'GET') {
          // Serve the size the manifest asked for. This used to hand the same
          // 1024px file to every route, so a phone installing the companion
          // downloaded a megabyte to draw a 192px home screen tile.
          const iconFile = pathname === '/icon-192.png' ? 'icon-192.png'
            : pathname === '/icon-maskable-512.png' ? 'icon-maskable-512.png'
            : 'icon-512.png';
          const iconPath = path.join(appRoot, 'assets', 'pwa', iconFile);
          res.setHeader('Content-Type', 'image/png');
          res.setHeader('Cache-Control', 'public, max-age=86400');
          if (fs.existsSync(iconPath)) {
            const iconBuf = fs.readFileSync(iconPath);
            res.writeHead(200);
            res.end(iconBuf);
          } else {
            res.writeHead(200);
            res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
          }

        } else if (pathname === '/sw.js' && req.method === 'GET') {
          res.setHeader('Content-Type', 'application/javascript');
          res.setHeader('Service-Worker-Allowed', '/');
          res.writeHead(200);
          res.end(LanPages.serviceWorker());

        // Opened by hand, /session is the queue's door.
        } else if (pathname === '/session' && req.method === 'GET') {
          res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
          res.end();

        // The PIN form's answer: in the body, never the address.
        } else if (pathname === '/session' && req.method === 'POST') {
          let body = '';
          let tooBig = false;
          req.on('data', (c) => { if (tooBig) return; body += c; if (body.length > 4096) tooBig = true; });
          req.on('end', () => {
            if (tooBig) { res.writeHead(413, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Too large'); return; }
            const typed = new URLSearchParams(body).get('pin') || '';
            // A wrong PIN gets the form back, marked, instead of JSON.
            if (!checkPinForGet(typed, { wrongPage: true })) return;
            sendQueueSession();
          });

        } else if ((pathname === '/' || pathname === '') && req.method === 'GET') {
          if (store.settings?.onlineEnabled) {
            res.writeHead(302, { Location: '/intake', 'Cache-Control': 'no-cache' });
            res.end();
            return;
          }
          // A bookmarked `/?pin=` is traded once for a session and dropped from the address.
          const bookmarked = url.searchParams.get('pin');
          if (bookmarked != null) {
            if (!checkPinForGet(bookmarked)) return;
            sendQueueSession();
            return;
          }
          if (!(hostIsLocal(req.headers.host, tunnelHostname()) && hasQueueSession(req))) {
            if (req.headers['x-khayt-pin'] == null && !device) { sendPinForm(200); return; }
            if (!checkPinForGet()) return;
          }
          const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          const html = LanPages.queuePage(store, { now });
          setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.writeHead(200);
          res.end(html);

        } else if (pathname.startsWith('/api/webhook/printer/') && req.method === 'POST') {
          let machineId = '';
          try { machineId = decodeURIComponent(pathname.slice('/api/webhook/printer/'.length).split('/')[0]); } catch (_) { machineId = ''; }
          // Header only — a `?token=` query param would leak the secret into
          // access logs, proxy logs and browser history. Senders must use the
          // X-Khayt-Webhook-Token header.
          const providedToken = req.headers['x-khayt-webhook-token'] || '';
          const expectedToken = store.settings?.lanApi?.webhookToken || '';
          // Rate-limit on a dedicated channel so a misconfigured printer spamming
          // bad tokens can't lock out the owner's PIN/queue access (and vice versa).
          // The token BEFORE the lockout when it is long enough to resist guessing (#3103 review): a right
          // token of MIN_WEBHOOK_TOKEN or more passes whatever the lockout says; a shorter one stays
          // lockout-first, and a wrong one always meets the lockout and is counted.
          const tokenOk = !!expectedToken && safeTokenEqual(providedToken, expectedToken);
          const strongOk = tokenOk && String(expectedToken).length >= LanAuth.MIN_WEBHOOK_TOKEN;
          if (!strongOk && isWebhookAuthLocked('printer')) {
            res.writeHead(429, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Too many attempts — try again in 1 minute' }));
            return;
          }
          if (!tokenOk) {
            recordWebhookAuthFailure('printer');
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Unauthorized — set webhook token in Khayt LAN settings' }));
            return;
          }
          readRestBody(async (body) => {
            try {
              const parsed = parseLanJsonBody(body, {});
              // Through the status rule, as a move on the board is, re-found by
              // id inside the write so a status the shop set at the desk in
              // between is not undone (lib/lan-rest.js printerEvent).
              const ctx = { nowMs: Date.now() };
              sendRest(await restWrite((cur) => LanRest.printerEvent(cur, machineId, parsed, ctx)));
            } catch (e) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: String(e) }));
            }
          });
        // ── iCal feed ───────────────────────────────────────────
        } else if (pathname === '/calendar.ics' && req.method === 'GET') {
          const calToken = getCalendarToken();
          const tokenParam = (url.searchParams.get('token') || '').trim();
          // The calendar token ONLY. It took the owner PIN too, and a calendar
          // app polls on its own schedule, so it was a PIN oracle with no Host
          // check. The token is 128 random bits and the link the app shows has
          // always carried it. The Mac's calendar route is the same.
          const authorized = !!(calToken && tokenParam && safeTokenEqual(tokenParam, calToken));
          if (!authorized) {
            res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Unauthorized — use the calendar subscription link from Khayt Settings → Online.');
            return;
          }
          const icalBody = LanCalendar.feed(store);
          res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
          res.setHeader('Content-Disposition', 'attachment; filename="khayt-orders.ics"');
          res.setHeader('Cache-Control', 'no-cache');
          res.writeHead(200);
          res.end(icalBody);

        // ── Online intake form ──────────────────────────────────
        } else if (pathname === '/intake' && req.method === 'GET') {
          const shopName = lanEscapeHtml(store.settings?.shopName || 'Khayt');
          res.setHeader('Cache-Control', 'no-cache');
          const grantIntakeSession = () => {
            const sessionToken = crypto.randomBytes(32).toString('hex');
            sweepIntakeSessions(Date.now());
            intakeSessions.set(sessionToken, { created: Date.now(), ip });
            return sessionToken;
          };
          const sendIntakeForm = (sessionToken) => {
            const headers = { 'Content-Type': 'text/html; charset=utf-8' };
            if (sessionToken) {
              headers['Set-Cookie'] = `${INTAKE_COOKIE}=${sessionToken}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(INTAKE_SESSION_MS / 1000)}`;
            }
            res.writeHead(200, headers);
            res.end(renderIntakeFormPage(shopName, lanEscapeHtml(store.settings?.currency || ''), !!store.settings?.lanApi?.intakeQuote?.enabled));
          };
          if (hasIntakeSession(req, ip)) {
            sendIntakeForm();
          } else if (!checkIntakeSessionGrantRate()) {
            res.writeHead(429, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(LanIntake.tooManyPage());
          } else {
            sendIntakeForm(grantIntakeSession());
          }

        // ── Intake session (PIN gate) ───────────────────────────
        } else if (pathname === '/api/intake/session' && req.method === 'POST') {
          const intakePin = getIntakePin();
          if (!intakePin) {
            res.writeHead(503, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Intake PIN not configured' }));
            return;
          }
          let body = '';
          req.on('data', chunk => {
            if (Buffer.byteLength(body) + chunk.length > MAX_BODY) {
              res.writeHead(413, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: 'Request too large' }));
              req.socket.destroy();
              return;
            }
            body += chunk;
          });
          req.on('end', () => {
            try {
              const parsed = parseLanJsonBody(body, {});
              const providedPin = typeof parsed.pin === 'string' ? parsed.pin.trim() : '';
              const now = Date.now();
              const ipData = intakePinAttempts.get(rateKey) || { count: 0, resetAt: 0 };
              if (now < ipData.resetAt && ipData.count >= 10) {
                res.writeHead(429, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: 'Too many attempts — try again in 1 minute' }));
                return;
              }
              if (!safeTokenEqual(providedPin, intakePin)) {
                intakePinAttempts.set(rateKey, bumpFailure(ipData, now, { lockoutMs: LOCKOUT_MS }));
                sweepFailedAttempts(intakePinAttempts, now, MAX_FAILED_ATTEMPT_KEYS);
                res.writeHead(401, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: 'Unauthorized' }));
                return;
              }
              // Not cleared on success, as the owner PIN (#3110 review): the lockout expires on its own.
              const sessionToken = crypto.randomBytes(32).toString('hex');
              sweepIntakeSessions(Date.now());
              intakeSessions.set(sessionToken, { created: Date.now(), ip });
              res.writeHead(200, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*',
                'Set-Cookie': `${INTAKE_COOKIE}=${sessionToken}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(INTAKE_SESSION_MS / 1000)}`,
              });
              res.end(JSON.stringify({ ok: true }));
            } catch (e) {
              res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: 'Invalid request' }));
            }
          });

        // ── Intake form submission ──────────────────────────────
        // ── Price a model the customer uploaded (R5) ────────────
        // The one route in Khayt that computes a price for someone who is not the
        // shop. It is off unless the shop switched it on, it never persists the
        // file, and what it returns is explicitly not binding.
        } else if (isIntakeEstimatePost) {
          if (!checkIntakePost(req)) {
            res.writeHead(401, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Unauthorized' }));
            return;
          }
          if (!checkEstimateRate()) {
            res.writeHead(429, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Too many estimates — try again later' }));
            return;
          }
          // Refuse before reading a single byte when the shop has not turned this
          // on. Accepting 32 MB and then saying "no" would make an off switch an
          // upload target.
          const quoteCfg = (STORE()?.settings?.lanApi?.intakeQuote) || {};
          if (!quoteCfg.enabled) {
            res.writeHead(403, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ ok: false, reason: 'off' }));
            return;
          }
          // The filename is only ever used to pick a parser — never to open,
          // write or serve anything — so its extension is all we keep.
          const rawName = String(url.searchParams.get('name') || '');
          const ext = (rawName.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '');
          if (!['stl', 'obj', '3mf', 'gcode', 'gco'].includes(ext)) {
            res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ ok: false, reason: 'unsupported' }));
            return;
          }
          // Bound how much is buffered at once. Refused BEFORE any body is read,
          // for the same reason the `off` check above is: accepting 32 MB and
          // then declining makes a limit into an upload target. Released on
          // response close, which covers every exit — replied, threw, or the
          // socket went away mid-upload.
          if (estimatesInFlight >= ESTIMATE_MAX_IN_FLIGHT) {
            res.writeHead(503, {
              'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Retry-After': '5',
            });
            res.end(JSON.stringify({ ok: false, reason: 'busy' }));
            return;
          }
          estimatesInFlight += 1;
          let released = false;
          const releaseSlot = () => { if (!released) { released = true; estimatesInFlight -= 1; } };
          res.on('close', releaseSlot);

          const chunks = [];
          let received = 0;
          let aborted = false;
          req.on('data', (chunk) => {
            if (aborted) return;
            received += chunk.length;
            if (received > ESTIMATE_MAX_BYTES) {
              aborted = true;
              res.writeHead(413, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ ok: false, reason: 'too-large' }));
              req.socket.destroy();
              return;
            }
            chunks.push(chunk);
          });
          req.on('end', () => {
            if (aborted) return;
            try {
              const buf = Buffer.concat(chunks);
              if (!buf.length) {
                res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ ok: false, reason: 'no-numbers' }));
                return;
              }
              // Parsed in memory and dropped. Khayt does not keep a stranger's
              // model on the shop's disk — the shop asks for the file if and when
              // they take the job, which keeps retention and consent simple.
              // Risk analysis for the SHOP's benefit, not the visitor's: what
              // comes back to the browser is unchanged. A stranger gets a price;
              // "this needs supports" is what the shop weighs when the request
              // lands in front of them, and is not an argument to have with
              // someone who cannot act on it.
              //
              // No machine has been chosen at this point — nobody has decided
              // which printer would take the job — so the analysis uses its own
              // defaults. Overhang and bridging, which are most of the value, do
              // not depend on the machine at all; only the thin-wall line does,
              // and the shop can re-check that against a real printer when they
              // accept.
              const read = intakeModel({ filename: 'upload.' + ext, bytes: buf },
                buf.length <= ESTIMATE_RISK_MAX_BYTES ? { risk: true } : undefined);
              const store = STORE() || {};
              const quote = publicQuote({
                intake: read,
                store,
                // publicQuote clamps this; a second clamp here would be a second
                // place to change the bound.
                qty: +url.searchParams.get('qty') || 1,
                deps: {
                  computePartBaseCost: KhaytCost.computePartBaseCost,
                  quoteTotal: KhaytPricing.quoteTotal,
                  estimate: estimateFromStl,
                  // Same assumptions the shop's own calculator uses, plus a rate
                  // learned from its measured jobs where there is one. A
                  // customer must not be quoted on different maths.
                  estimatorOpts: publicEstimatorOpts(store),
                },
              });
              if (!quote.ok) {
                res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ ok: false, reason: quote.reason }));
                return;
              }
              // Hand back a reference, not just a number: when the customer
              // submits the form we attach OUR figure to their request rather
              // than whatever their browser posts back at us.
              const ref = rememberEstimate(quote);
              res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({
                ok: true, ref,
                price: quote.price, currency: quote.currency, qty: quote.qty,
                grams: quote.grams, hours: quote.hours,
                exact: quote.exact, slicer: quote.slicer,
                binding: false,
              }));
            } catch (e) {
              console.error('LAN intake estimate:', e);
              res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ ok: false, reason: 'no-price' }));
            }
          });

        } else if (pathname === '/api/intake' && req.method === 'POST') {
          if (!checkIntakePost(req)) {
            res.writeHead(401, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Unauthorized' }));
            return;
          }
          let body = '';
          req.on('data', chunk => {
            if (Buffer.byteLength(body) + chunk.length > MAX_BODY) {
              res.writeHead(413, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error: 'Request too large' }));
              req.socket.destroy();
              return;
            }
            body += chunk;
          });
          req.on('end', async () => {
            try {
              if (!checkIntakeSubmitRate()) {
                res.writeHead(429, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: 'Too many submissions — try again later' }));
                return;
              }
              const parsed = parseLanJsonBody(body, {});
              // The rule is `lib/lan-intake.js` now — what a posted form becomes, or
              // why it is refused — so the Mac app records the same entry. The
              // estimate is recalled here BY REFERENCE and handed in: a browser can
              // post any number it likes; the shop must see what the server said.
              const outcome = LanIntake.submission(parsed, {
                shopName: STORE().settings?.shopName || 'this shop',
                id: uniqueLanId('intake'),
                quoted: recallEstimate(parsed.estimateRef),
              });
              if (!outcome.ok) {
                res.writeHead(outcome.status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: outcome.error }));
                return;
              }
              const entry = outcome.entry;
              await updateStoreOnDisk((cur) => ({ ...cur, waitingList: [...(cur.waitingList || []), entry] }));
              if (getMainWindow() && !getMainWindow().isDestroyed()) {
                getMainWindow().webContents.send('lan-intake-submitted', entry);
              }
              res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ ok: true }));
            } catch (e) {
              // Distinguish a bad submission from OUR failure to record it. This block
              // also covers persistLanStoreUpdate, so a full disk on the shop's machine
              // used to tell the CUSTOMER their input was malformed — they would retype a
              // perfectly good form and fail again. A parse/validation error is theirs; a
              // write error is ours.
              const isClientError = e instanceof SyntaxError || e?.name === 'ValidationError';
              if (!isClientError) console.error('LAN intake: failed to record submission:', e);
              const status = isClientError ? 400 : 500;
              const error = isClientError
                ? 'Invalid request — please check your submission and try again'
                : 'The shop could not record your request right now. Please try again shortly.';
              res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
              res.end(JSON.stringify({ error }));
            }
          });

        // ── Quote approval ──────────────────────────────────────
        } else if (pathname.startsWith('/order/') && req.method === 'POST') {
          const rawId = pathname.replace(/^\/order\//, '').replace(/\/?$/, '').split('/')[0];
          const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
          let body = '';
          req.on('data', chunk => {
            if (Buffer.byteLength(body) + chunk.length > MAX_BODY) {
              res.writeHead(413, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Request too large' }));
              req.socket.destroy();
              return;
            }
            body += chunk;
          });
          req.on('end', async () => {
            try {
              const parsed = parseLanJsonBody(body, {});
              if (parsed.action && parsed.action !== 'approve') {
                setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.writeHead(400);
                res.end(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bad Request</title><style>*{box-sizing:border-box;margin:0;padding:0}body{background:#0f172a;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px}.card{background:#1e293b;border-radius:16px;padding:40px 32px;text-align:center;max-width:400px;width:100%}h2{font-size:1.4rem;margin-bottom:12px;color:#f1f5f9}p{color:#94a3b8;line-height:1.6}</style></head><body><div class="card"><h2>Invalid Action</h2><p>Unknown action. Only "approve" is supported.</p></div></body></html>`);
                return;
              }
              const storeData = { ...STORE() };
              storeData.printLog = [...(STORE().printLog || [])];
              const idx = storeData.printLog.findIndex(o => o.id === safeId);
              const approvalTok = (url.searchParams.get('token') || parsed.approvalToken || '').trim();
              // What the page showed: an approval counts only for that price (lib/lan-quote-page.js).
              const seen = { price: parsed.seenPrice, currency: parsed.seenCurrency };
              const saidChanged = () => {
                setLanHtmlSecurityHeaders(res);
                res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.writeHead(412);
                res.end(LanQuotePage.notice('price_changed', { lang: LanQuotePage.pageLang(storeData.printLog[idx], storeData) }));
              };
              // A missing order is answered exactly like a wrong link, so nobody on the network can
              // tell which ids exist (#3078 review: this legacy form still said 404 for a missing one).
              if (idx === -1 || !verifyQuoteApprovalToken(storeData.printLog[idx], approvalTok)) {
                setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.writeHead(403);
                res.end(LanQuotePage.notice('invalid_link_approve'));
                return;
              }
              const result = applyQuoteApprovalToStore(storeData, safeId, undefined, seen);
              if (!result) {
                setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.writeHead(404);
                res.end(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Order Not Found</title><style>*{box-sizing:border-box;margin:0;padding:0}body{background:#0f172a;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px}.card{background:#1e293b;border-radius:16px;padding:40px 32px;text-align:center;max-width:400px;width:100%}h2{font-size:1.4rem;margin-bottom:12px;color:#f1f5f9}p{color:#94a3b8;line-height:1.6}</style></head><body><div class="card"><h2>Order Not Found</h2><p>We could not find an order with that ID.</p></div></body></html>`);
                return;
              }
              if (result.error === 'price_changed') return saidChanged();
              if (result.error === 'expired') {
                setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.writeHead(410);
                res.end(quoteExpiredHtml());
                return;
              }
              if (result.error === 'cannot_approve') {
                setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.writeHead(409);
                res.end(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cannot Approve</title><style>*{box-sizing:border-box;margin:0;padding:0}body{background:#0f172a;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px}.card{background:#1e293b;border-radius:16px;padding:40px 32px;text-align:center;max-width:400px;width:100%}h2{font-size:1.4rem;margin-bottom:12px;color:#f1f5f9}p{color:#94a3b8;line-height:1.6}</style></head><body><div class="card"><h2>Cannot Approve</h2><p>This order is not in a state that can be approved.</p></div></body></html>`);
                return;
              }
              let owedId = null;
              let movedLate = false;
              let numberCounters = {};
              await updateStoreOnDisk((cur) => {
                const next = { ...cur, printLog: [...(cur.printLog || [])] };
                const r = applyQuoteApprovalToStore(next, safeId, undefined, seen);
                if (r && r.error === 'price_changed') movedLate = true;
                if (!r || r.error) return cur;   // it changed underneath us
                const order = next.printLog.find((o) => o && o.id === safeId);
                if (order) {
                  // THE INVOICE NUMBER IS GIVEN HERE, in this write, on the newest book (#3166 review):
                  // the one rule every path uses (lib/order-new.js ensureInvoiceNumber, once), as the
                  // API's /approve does. Left to the window, it was allocated on the window's own copy
                  // of the counter, and an API approval landing before that save gave the same number.
                  const N = require('./order-new.js');
                  const settingsNext = JSON.parse(JSON.stringify(next.settings || {}));
                  if (N.ensureInvoiceNumber(order, settingsNext, new Date().getFullYear(), next.printLog, next.clients || []) != null) {
                    for (const k of ['invNumNext', 'invNumYear']) numberCounters[k] = settingsNext[k];
                  }
                  // The quote_approved webhook stays owed with the approval (lib/lan-owed.js), drained
                  // by the window, or at the next launch; the number is already on the job.
                  next.settings = LanOwed.record(settingsNext, order, [{ type: 'quote_approved' }]);
                  owedId = safeId + ':' + LanOwed.transitionOf(order);
                }
                return next;
              });
              if (movedLate) return saidChanged();   // the price moved between the check and the write
              const approved = result.order;
              if (getMainWindow() && !getMainWindow().isDestroyed()) {
                getMainWindow().webContents.send('lan-order-updated', {
                  id: safeId,
                  status: 'pending',
                  clientApprovedAt: approved.clientApprovedAt,
                  quoteAcceptedAt: approved.quoteAcceptedAt,
                  quoteApproved: true,
                  owed: owedId,
                  // The counter this approval moved: the window's copy follows it (renderer/app-boot.js).
                  settingsChanged: numberCounters,
                });
              }
              const projectName = lanEscapeHtml(approved.project || approved.id);
              setLanHtmlSecurityHeaders(res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
              res.writeHead(200);
              res.end(LanQuotePage.notice('approved', { project: projectName }));
            } catch (e) {
              res.setHeader('Content-Type', 'application/json');
              res.writeHead(400);
              res.end(JSON.stringify({ error: String(e) }));
            }
          });

        // ── Salla inbound order webhook ─────────────────────────
        } else if (pathname === '/api/webhook/salla' && req.method === 'POST') {
          let bodyBuf = Buffer.alloc(0);
          req.on('data', chunk => {
            if (bodyBuf.length + chunk.length > MAX_BODY) {
              res.writeHead(413, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Request too large' }));
              req.socket.destroy();
              return;
            }
            bodyBuf = Buffer.concat([bodyBuf, chunk]);
          });
          req.on('end', async () => {
            try {
              // No secret set: signed under this launch's random key, so it fails exactly as a wrong
              // signature does (counted, 401 or 429) and the answer never says whether one is set.
              const sallaSecret = STORE().settings?.lanApi?.sallaWebhookSecret || UNSET_WEBHOOK_KEY;
              const sigHeader = req.headers['x-salla-signature'] || '';
              const expected = 'sha256=' + crypto.createHmac('sha256', sallaSecret).update(bodyBuf).digest('hex');
              if (!safeTokenEqual(sigHeader, expected)) {
                // The signature is judged BEFORE the lockout: deliveries come
                // through one proxy address, so unsigned junk from anyone would
                // otherwise lock the real platform out and its orders would be
                // lost. An HMAC cannot be guessed, so a valid one always passes;
                // only failures are counted, and only they are throttled.
                if (isWebhookAuthLocked('salla')) {
                  res.writeHead(429, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify({ error: 'Too many attempts — try again in 1 minute' }));
                  return;
                }
                recordWebhookAuthFailure('salla');
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Invalid signature' }));
                return;
              }
              // Replay guard: drop exact duplicates of an already-seen signed body.
              if (isReplayedWebhook(sigHeader)) {
                res.writeHead(409, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Duplicate delivery ignored' }));
                return;
              }
              const parsed = safeJsonParse(bodyBuf.toString('utf8'));
              // The platform's own order id, checked against the print log —
              // which is on disk, so this survives the restart, the eviction and
              // the ten-minute TTL that the signature cache above does not. A
              // provider retry is an ordinary event, not an attack.
              if (storefrontWebhook.alreadyRecorded('salla', parsed, STORE().printLog)) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, duplicate: true }));
                return;
              }
              // The order it becomes, the duplicate check redone INSIDE the
              // write (a retry arriving while the first write is in flight
              // passes the check above), and what it takes off the shelf are
              // all `lib/storefront-webhook.js` — the rule the Mac runs too.
              const ctx = { id: uniqueLanId('salla'), day: localDay(), at: new Date().toISOString(), trackingToken: crypto.randomBytes(16).toString('hex') };
              let recorded = null;
              await updateStoreOnDisk((cur) => {
                const result = storefrontWebhook.record('salla', parsed, cur, ctx);
                recorded = result.order;
                return result.store;
              });
              // Lost the race to its own retry: the book already held it, so
              // nothing was written and there is nothing to show the window.
              if (!recorded) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, duplicate: true }));
                return;
              }
              if (getMainWindow() && !getMainWindow().isDestroyed()) {
                getMainWindow().webContents.send('lan-order-updated', recorded);
              }
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true }));
            } catch (e) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: String(e) }));
            }
          });

        // ── Zid inbound order webhook ───────────────────────────
        } else if (pathname === '/api/webhook/zid' && req.method === 'POST') {
          let bodyBuf = Buffer.alloc(0);
          req.on('data', chunk => {
            if (bodyBuf.length + chunk.length > MAX_BODY) {
              res.writeHead(413, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Request too large' }));
              req.socket.destroy();
              return;
            }
            bodyBuf = Buffer.concat([bodyBuf, chunk]);
          });
          req.on('end', async () => {
            try {
              // No secret set: signed under this launch's random key, so it fails exactly as a wrong
              // signature does (counted, 401 or 429) and the answer never says whether one is set.
              const zidSecret = STORE().settings?.lanApi?.zidWebhookSecret || UNSET_WEBHOOK_KEY;
              const sigHeader = req.headers['x-zid-signature'] || '';
              const expected = 'sha256=' + crypto.createHmac('sha256', zidSecret).update(bodyBuf).digest('hex');
              if (!safeTokenEqual(sigHeader, expected)) {
                // The signature is judged BEFORE the lockout: deliveries come
                // through one proxy address, so unsigned junk from anyone would
                // otherwise lock the real platform out and its orders would be
                // lost. An HMAC cannot be guessed, so a valid one always passes;
                // only failures are counted, and only they are throttled.
                if (isWebhookAuthLocked('zid')) {
                  res.writeHead(429, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify({ error: 'Too many attempts — try again in 1 minute' }));
                  return;
                }
                recordWebhookAuthFailure('zid');
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Invalid signature' }));
                return;
              }
              // Replay guard: drop exact duplicates of an already-seen signed body.
              if (isReplayedWebhook(sigHeader)) {
                res.writeHead(409, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Duplicate delivery ignored' }));
                return;
              }
              const parsed = safeJsonParse(bodyBuf.toString('utf8'));
              // The platform's own order id, checked against the print log —
              // which is on disk, so this survives the restart, the eviction and
              // the ten-minute TTL that the signature cache above does not. A
              // provider retry is an ordinary event, not an attack.
              if (storefrontWebhook.alreadyRecorded('zid', parsed, STORE().printLog)) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, duplicate: true }));
                return;
              }
              // The order it becomes, the duplicate check redone INSIDE the
              // write (a retry arriving while the first write is in flight
              // passes the check above), and what it takes off the shelf are
              // all `lib/storefront-webhook.js` — the rule the Mac runs too.
              const ctx = { id: uniqueLanId('zid'), day: localDay(), at: new Date().toISOString(), trackingToken: crypto.randomBytes(16).toString('hex') };
              let recorded = null;
              await updateStoreOnDisk((cur) => {
                const result = storefrontWebhook.record('zid', parsed, cur, ctx);
                recorded = result.order;
                return result.store;
              });
              // Lost the race to its own retry: the book already held it, so
              // nothing was written and there is nothing to show the window.
              if (!recorded) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, duplicate: true }));
                return;
              }
              if (getMainWindow() && !getMainWindow().isDestroyed()) {
                getMainWindow().webContents.send('lan-order-updated', recorded);
              }
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true }));
            } catch (e) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: String(e) }));
            }
          });

        // ── Carrier shipping-status webhooks (SMSA / Aramex / SPL) ──
        } else if ((pathname === '/api/webhook/smsa' || pathname === '/api/webhook/aramex' || pathname === '/api/webhook/spl') && req.method === 'POST') {
          const carrierId = pathname.split('/').pop();
          let bodyBuf = Buffer.alloc(0);
          req.on('data', chunk => {
            if (bodyBuf.length + chunk.length > MAX_BODY) {
              res.writeHead(413, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Request too large' }));
              req.socket.destroy();
              return;
            }
            bodyBuf = Buffer.concat([bodyBuf, chunk]);
          });
          req.on('end', async () => {
            try {
              // No secret set: signed under this launch's random key, so it fails exactly as a wrong
              // signature does (counted, 401 or 429) and the answer never says whether one is set.
              const secret = STORE().settings?.shipping?.[carrierId]?.webhookSecret || UNSET_WEBHOOK_KEY;
              const sigHeader = req.headers['x-khayt-signature'] || req.headers['x-signature'] || '';
              const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(bodyBuf).digest('hex');
              if (!safeTokenEqual(sigHeader, expected)) {
                // The signature is judged BEFORE the lockout: deliveries come
                // through one proxy address, so unsigned junk from anyone would
                // otherwise lock the real platform out and its orders would be
                // lost. An HMAC cannot be guessed, so a valid one always passes;
                // only failures are counted, and only they are throttled.
                if (isWebhookAuthLocked(carrierId)) {
                  res.writeHead(429, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify({ error: 'Too many attempts — try again in 1 minute' }));
                  return;
                }
                recordWebhookAuthFailure(carrierId);
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Invalid signature' }));
                return;
              }
              if (isReplayedWebhook(sigHeader)) {
                res.writeHead(409, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Duplicate delivery ignored' }));
                return;
              }
              // Reading the payload, finding the job and moving it forward are
              // `lib/carrier-webhook.js` — the rule the Mac's server runs too.
              const parsed = safeJsonParse(bodyBuf.toString('utf8'));
              const evt = carrierWebhook.read(carrierId, parsed, req.headers, STORE().settings?.shipping?.[carrierId] || {});
              // AN UNREADABLE BODY AND AN UNKNOWN ORDER ARE DIFFERENT FACTS.
              //
              // Both used to answer 200 "ignored", on one comment about not
              // leaking existence. That reason is real — but it is about the
              // ORDER lookup below, not about this. Getting here means the HMAC
              // matched, so this genuinely is the carrier, sending something
              // Khayt cannot read: a payload shape nobody mapped, or a carrier
              // that changed one. Answering "received, handled" to that hides a
              // broken integration completely. The shop sees shipments that
              // never advance and no reason anywhere, which is exactly what a
              // carrier sending nothing at all looks like.
              //
              // 422 puts it in the carrier's own delivery dashboard, where a
              // misconfiguration belongs, and leaks nothing: it is said only to
              // a sender that already proved it holds the shared secret.
              if (!evt) {
                res.writeHead(422, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                  error: 'Signature valid, but this payload carried no tracking number and status Khayt could read.',
                  carrier: carrierId,
                }));
                return;
              }
              // An unknown tracking number keeps its 200 — a different answer
              // would confirm which parcels this shop holds — and an event that
              // arrived out of order changes nothing. Neither is worth a write.
              const at = evt.at || new Date().toISOString();
              if (carrierWebhook.apply(STORE(), evt, at).outcome === 'advanced') {
                // Applied again INSIDE the write: two events arriving together
                // would otherwise each build the trail from the same base.
                let written = null;
                await updateStoreOnDisk((cur) => {
                  const result = carrierWebhook.apply(cur, evt, at);
                  written = result.order;
                  return result.store;
                });
                // The record that was written, not a draft built before the
                // write — the window used to be told the latter.
                if (written && getMainWindow() && !getMainWindow().isDestroyed()) {
                  getMainWindow().webContents.send('lan-order-updated', written);
                }
              }
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true }));
            } catch (e) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: String(e) }));
            }
          });

        } else {
          res.writeHead(404);
          res.end(JSON.stringify(LanPages.notFound(LanPages.NODE_ENDPOINTS)));
        }
        } catch (err) {
          // ── NOTHING ABOVE MAY THROW WITHOUT AN ANSWER ─────────────────
          //
          // Node's request listener has no error handling of its own: a throw
          // inside it escapes to `uncaughtException` and the SOCKET IS NEVER
          // ANSWERED. The client waits for its own timeout — and this app's
          // process-level handler files the throw as a crash report, so one
          // malformed request produced a hung connection and a bogus crash
          // together.
          //
          // `GET /status/%` did exactly that. That route decodes the order id
          // with `decodeURIComponent`, a lone percent is a `URIError`, and the
          // route is public: no PIN, no token, anyone on the shop's Wi-Fi.
          // Seven other routes decode a path segment the same way, and the
          // cookie parser decodes a header the customer's browser sends.
          //
          // Each could have been fixed on its own. This is the fix that also
          // covers the next route somebody adds.
          //
          // A malformed request is not a server fault: say so and stay up. The
          // reason is deliberately not echoed back — it would hand a prober a
          // description of the internals for free.
          try {
            if (!res.headersSent) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Bad request' }));
            } else {
              res.end();
            }
          } catch { /* the socket is already gone */ }
          console.error('lan-server: request failed —', err && err.message ? err.message : err);
        }
      });
      // A slicer's file is judged from its HEAD and streamed to disk, before
      // withSignedBody would read it into memory: a plugin's signed PUT
      // (connector-routes.js) and the OctoPrint upload (slicer-upload.js).
      // Node holds `Expect: 100-continue` for us ('checkContinue'), so the
      // 100 is sent only once the head passed; every other route gets it at once.
      // ── TIMEOUTS ──────────────────────────────────────────────────────
      // Node's own requestTimeout (300 s for the WHOLE request) would cut a
      // slow 1 GB slicer upload off while bytes still flow. It is off on the
      // server; instead an upload is ended after UPLOAD_IDLE_MS with no bytes
      // (the Mac's idle read timeout), and every other request keeps the
      // 300 s whole-request limit, set here.
      const wholeRequestLimit = (req) => {
        const t = setTimeout(() => { if (!req.complete) { try { req.socket.destroy(); } catch (_) { /* gone */ } } }, (deps.lanTimeouts && deps.lanTimeouts.totalMs) || REQUEST_TOTAL_MS);
        if (t.unref) t.unref();
        const clear = () => clearTimeout(t);
        req.once('end', clear); req.once('close', clear);
      };
      const idleLimit = (req) => { req.setTimeout((deps.lanTimeouts && deps.lanTimeouts.uploadIdleMs) || UPLOAD_IDLE_MS, () => { try { req.destroy(); } catch (_) { /* gone */ } }); };
      const serve = (rawReq, res, expectContinue) => {
        const isUpload = (connectorRoutes && connectorRoutes.isFileUpload(rawReq.method, rawReq.url))
          || (slicerUpload && SlicerUpload.isSlicerUpload(rawReq.method, rawReq.url));
        if (isUpload) idleLimit(rawReq); else wholeRequestLimit(rawReq);
        try {
          if (connectorRoutes && connectorRoutes.isFileUpload(rawReq.method, rawReq.url)) {
            setLanHtmlSecurityHeaders(res);
            connectorRoutes.fileUpload(rawReq, res, { expectContinue });
            return;
          }
          if (slicerUpload && SlicerUpload.isSlicerUpload(rawReq.method, rawReq.url)) {
            setLanHtmlSecurityHeaders(res);
            slicerUpload.upload(rawReq, res, { expectContinue });
            return;
          }
        } catch (err) {
          console.error('lan-server: upload failed —', err && err.message ? err.message : err);
          try { if (!res.headersSent) { res.writeHead(400, { 'Content-Type': 'application/json', Connection: 'close' }); res.end(JSON.stringify({ error: 'Bad request' })); } } catch (_) { /* gone */ }
          return;
        }
        if (expectContinue) res.writeContinue();
        onRequest(rawReq, res);
      };
      lanServer = http.createServer({ requestTimeout: 0 }, (rawReq, res) => serve(rawReq, res, false));
      lanServer.on('checkContinue', (rawReq, res) => serve(rawReq, res, true));
      lanServer.listen(port, bindHost, () => {
        const localIp = bindHost === '127.0.0.1' ? '127.0.0.1' : pickLanIPv4(os.networkInterfaces());
        // _khayt._tcp while bound to the network; never a loopback-only server.
        if (lanAdvertiser) {
          try { lanAdvertiser.start({ store: STORE(), port, bindLan: bindHost === '127.0.0.1' ? 'loopback' : 'lan' }); }
          catch (e) { console.error('lan-server: mDNS advert failed —', e && e.message ? e.message : e); }
        }
        resolve({
          ok: true,
          url: `http://${localIp}:${port}`,
          localIp,
          port,
          loopbackOnly: bindHost === '127.0.0.1',
          // The server runs, but a PIN this short opens nothing; the renderer
          // holds only a mask, so it is told here (lan-auth pinTooShort).
          pinTooShort: pinTooShort(pin),
          intakeTokenGenerated,
          intakePinGenerated,
          calendarTokenGenerated,
          intakePin: intakePinValue, // plaintext — renderer shows it once, then masks
          intakeToken: intakeTokenValue,
          calendarToken: calendarTokenValue,
        });
      });
      lanServer.on('error', e => {
        console.error('LAN server failed to start:', e);
        if (getMainWindow() && !getMainWindow().isDestroyed()) {
          getMainWindow().webContents.send('lan-start-failed', { error: String(e) });
        }
        resolve({ ok: false, error: String(e) });
      });
    } catch(e) {
      console.error('LAN server failed to start:', e);
      if (getMainWindow() && !getMainWindow().isDestroyed()) {
        getMainWindow().webContents.send('lan-start-failed', { error: String(e) });
      }
      resolve({ ok: false, error: String(e) });
    }
  });
});

ipcMain.handle('hub:stop-lan-server', async () => {
  if (_tunnelInstance) {
    try { _tunnelInstance.close(); } catch {}
    _tunnelInstance = null;
    if (getMainWindow() && !getMainWindow().isDestroyed()) {
      getMainWindow().webContents.send('tunnel-status-changed', { active: false });
    }
  }
  if (lanServer) { lanServer.close(); lanServer = null; }
  runningPin = null;
  if (phonePairing) phonePairing.serverStopped();
  if (connectorPairing) connectorPairing.serverStopped();
  if (lanAdvertiser) lanAdvertiser.stop();
  return { ok: true };
});

// The phones paired with this computer (lib/lan-devices.js), for Settings →
// LAN, and signing one out. A store that cannot be opened (keychain locked)
// lists nothing rather than failing the settings screen.
ipcMain.handle('hub:lan-devices-list', async () => {
  if (!lanDevices) return { ok: true, devices: [] };
  try { return { ok: true, devices: lanDevices.list() }; }
  catch (e) { return { ok: false, error: e?.message || String(e), devices: [] }; }
});

ipcMain.handle('hub:lan-device-remove', async (_e, deviceId) => {
  if (!lanDevices || typeof deviceId !== 'string') return { ok: false };
  // Signing a phone or a slicer out is for whoever may pair one (the owner,
  // or a manager), decided here from main's own book (review).
  { const { role } = approverRoleOf(STORE());
    if (!(role && DeviceRoles.grantable(role).length)) return { ok: false, error: 'not_permitted' }; }
  try { return { ok: lanDevices.remove(deviceId) }; }
  catch (e) { return { ok: false, error: e?.message || String(e) }; }
});

// The list of sends from phones (lib/phone-printer-send-host.js createSendLog): damaged, it takes no
// send until the shop clears it, which it is asked about first (renderer/phone-pairing.js). Clearing
// forgets which prints phones have started, so it is for whoever may sign a phone out.
ipcMain.handle('hub:phone-sends-state', async () => (phoneSends ? phoneSends.sendLog() : { damaged: false, unreadable: false }));
ipcMain.handle('hub:phone-sends-clear', async () => {
  const { role } = approverRoleOf(STORE());
  if (!phoneSends || !(role && DeviceRoles.grantable(role).length)) return { ok: false, error: 'not_permitted' };
  return phoneSends.clearSendLog();
});

// Is the saved printer webhook token shorter than the shared minimum (lib/lan-auth.js MIN_WEBHOOK_TOKEN)?
// The window never sees the token itself (it is masked), so it asks this: a yes or no, never the token.
ipcMain.handle('hub:lan-webhook-token-state', async () => {
  try { syncLanServerStoreFromDisk(); } catch (_) { /* the store as held */ }
  const raw = STORE()?.settings?.lanApi?.webhookToken;
  const token = raw && !isStoreSecretMasked(raw) ? String(raw) : '';
  return { set: !!token, short: !!token && token.length < LanAuth.MIN_WEBHOOK_TOKEN, min: LanAuth.MIN_WEBHOOK_TOKEN };
});

// A new printer webhook token, made HERE (crypto.randomBytes in main, never in the window; Dev Hub,
// matching the Mac's #104): 32 hex characters, over the 16-character minimum. The window only shows it
// in the field so the owner can copy it into the printer; it is saved with the rest of the form.
ipcMain.handle('hub:lan-webhook-token-generate', async () => ({ token: crypto.randomBytes(16).toString('hex') }));

ipcMain.handle('hub:get-lan-url', async () => {
  if (!lanServer?.listening) return { ok: false };
  syncLanServerStoreFromDisk();
  const addr = lanServer.address();
  const loopbackOnly = addr?.address === '127.0.0.1' || addr?.address === '::ffff:127.0.0.1';
  const localIp = loopbackOnly ? '127.0.0.1' : pickLanIPv4(os.networkInterfaces());
  const rawPin = STORE()?.settings?.lanApi?.intakePin || '';
  const intakePin = rawPin && !isStoreSecretMasked(rawPin) ? rawPin : '';
  const rawCal = STORE()?.settings?.lanApi?.calendarToken || '';
  const calendarToken = rawCal && !isStoreSecretMasked(rawCal) ? rawCal : '';
  return {
    ok: true,
    url: `http://${localIp}:${addr?.port || 3219}`,
    port: addr?.port,
    loopbackOnly,
    intakePin,
    calendarToken,
  };
});
}

module.exports = {
  settleChangedJobs,
  publicEstimatorOpts,
  registerLanServer,
  preBodyAddress,
  lanEscapeHtml,
  safeTokenEqual,
  normalizePrinterEvent,
  pickLanIPv4,
  tunnelClientIp,
  scriptSafeJson,
  uniqueLanId,
  pickLanSpoolFields,
  pickLanSpoolRead,
  sniffReceiptType,
  receiptFilename,
  LAN_SPOOL_READ_FIELDS,
  sanitizeLanHttpUrl,
  globalAuthThrottle,
  globalWindowGate,
  bumpFailure,
  isLockedOut,
  sweepFailedAttempts,
  weakTunnelPinWarning,
};
