const { app, BrowserWindow, Menu, shell, ipcMain, dialog, safeStorage, clipboard, utilityProcess } = require('electron');
const path = require('path');
const fs = require('fs');
const readline = require('readline');
const { FLAVOR, isBedReady, productName: FLAVOR_NAME } = require('./lib/flavor');

// Bed Ready is a fully independent product that shares Khayt's codebase: give it its OWN Electron
// userData dir (…/BedReady) instead of sharing Khayt's (…/khayt, which app.name still derives to).
// One-time migration copies any existing Bed Ready data across. MUST run before app is ready and before
// anything reads app.getPath('userData'), so it sits here at the very top.
// Defer to an explicit --user-data-dir (dev / e2e / CI isolation) — otherwise we'd override it and every
// test instance would collide on the single real …/BedReady dir (and its single-instance lock).
const hasExplicitUserDataDir = process.argv.some((a) => a === '--user-data-dir' || a.startsWith('--user-data-dir='));
if (isBedReady && !hasExplicitUserDataDir) {
  try {
    app.setPath('userData', require('./lib/bedready-data').migrateAndResolveUserData(app.getPath('appData')));
  } catch (e) {
    console.warn('[bedready] userData independence setup failed, using default:', e && e.message);
  }
}

// Optional portable / multi-instance data dir override. Set KHAYT_USER_DATA to
// run an isolated second instance (e.g. to test cloud sync between "devices").
// Must run before any app.getPath('userData') call.
if (process.env.KHAYT_USER_DATA) {
  try { app.setPath('userData', process.env.KHAYT_USER_DATA); } catch (e) { console.error('KHAYT_USER_DATA:', e && e.message); }
}

// Crash/error reporting (Sentry). The DSN is publishable, so it's baked in for
// official builds. Considered in PACKAGED installs; in dev only when SENTRY_DSN
// is set (so day-to-day development doesn't flood the project). And STARTED
// only when the shop has opted in to crash reports, read from the store on disk
// here (lib/main/sentry-consent.js). Initialised on every launch, the SDK's
// release-health sessions reached sentry.io from desktops that never opted in,
// because sessions bypass beforeSend (Mac outbound audit, Nov 19). Opting in
// takes effect at the next launch. This runs AFTER the user-data path is final,
// so it reads the store this launch will use. PII is off and the E2E store is
// never sent.
// Bed Ready is a separate product and does NOT report to Khayt's Sentry project;
// the SDK is also excluded from its build (see electron-builder.bedready.js).
const SENTRY_DSN = process.env.SENTRY_DSN
  || 'https://7b05dbab160d7a1825f5b2fceab06122@o4511599597977600.ingest.de.sentry.io/4511599624126544';
let sentry = null;
const SentryConsent = require('./lib/main/sentry-consent.js');
/*
 * THE BOOK, READ ONCE BEFORE THE WINDOW (Dec 3 review, item 9: "startup reads the book
 * synchronously twice", main.js:46,272). Two startup questions read khayt-store.json before
 * hub:load-store does: is crash reporting opted in, and is the shop offline. Each read the
 * whole file (up to 50 MB) and the offline one ran TWICE (Sentry's check and the outbound
 * gate). Now the offline answer is worked out once and reused, and both questions read through
 * an fs whose readFileSync keeps the book's text for as long as startup needs it, then lets it go.
 */
const STARTUP_BOOK = path.join(app.getPath('userData'), 'khayt-store.json');
let _startupBookText = null;
const startupFs = Object.assign(Object.create(fs), {
  readFileSync(p, enc) {
    if (p === STARTUP_BOOK && enc === 'utf8') {
      if (_startupBookText === null) _startupBookText = fs.readFileSync(p, enc);
      return _startupBookText;
    }
    return fs.readFileSync(p, enc);
  },
});
const STARTUP_OFFLINE = (() => {
  try {
    return require('./lib/main/outbound-fetch.js').offlineAtStartup(startupFs, STARTUP_BOOK,
      path.join(app.getPath('userData'), 'network-local.json'));
  } catch (_) { return true; }
})();
if (!isBedReady && SENTRY_DSN && (app.isPackaged || process.env.SENTRY_DSN)
    && SentryConsent.crashConsentAtStartup(startupFs, STARTUP_BOOK)
    // And not while the shop (or this computer) makes no internet calls (P8):
    // read from disk here too, since the book is not in memory yet.
    && !STARTUP_OFFLINE) {
  try {
    // outbound: crash-reports (started only with consent and online; beforeSend asks again)
    sentry = require('@sentry/electron/main');
    sentry.init({
      dsn: SENTRY_DSN,
      release: `khayt@${app.getVersion()}`,
      environment: app.isPackaged ? 'production' : 'development',
      sendDefaultPii: false,
      tracesSampleRate: 0,
      // No release-health sessions, even with consent: their envelopes do not
      // pass through beforeSend, so a consent turned OFF mid-session could not
      // stop them.
      integrations: (defaults) => SentryConsent.withoutSessions(defaults),
      // EVERY envelope asks the gate, not only events (security review of
      // #2627): client reports (counts of dropped events) and the offline
      // transport's retries of envelopes queued earlier never pass
      // beforeSend. So the BASE transport is wrapped, which every send and
      // every retry goes through; a refused envelope reads as sent and is
      // dropped, not kept (D5). And no client reports at all.
      sendClientReports: false,
      transport: sentry.makeElectronOfflineTransport((options) => {
        const base = sentry.makeElectronTransport(options);
        return Object.assign({}, base, {
          send: (envelope) => {
            let ok = false;
            try { ok = telemetryConsent().crash === true; } catch (_) { ok = false; }
            return ok ? base.send(envelope) : Promise.resolve({});
          },
        });
      }),
      // Crash reporting is OPT-IN. Settings offers it as a checkbox that
      // defaults to off, and the app tells the user "Khayt sends nothing by
      // default" — but Sentry was initialised purely on app.isPackaged and
      // captured regardless of that choice, so stack traces left the device
      // without consent.
      //
      // The gate has to be at send time: init runs at module load, long before
      // the store is read. beforeSend fires when the event does, by which point
      // lanServerStore is populated. Fails CLOSED — if consent is unknown, such
      // as a crash during startup, the event is dropped rather than sent.
      //
      // And SCRUBBED, as /privacy says crash reports are: e-mails, phone
      // numbers, IBANs, long digit runs, secrets and paths come out of the
      // message, exceptions, frames, breadcrumbs, request URL and extras
      // (lib/main/sentry-scrub.js). If scrubbing fails, nothing is sent.
      beforeSend: (event) => {
        if (!telemetryConsent().crash) return null;
        try { return require('./lib/main/sentry-scrub.js').scrubSentryEvent(event); } catch (_) { return null; }
      },
      beforeBreadcrumb: (crumb) => {
        try {
          const one = require('./lib/main/sentry-scrub.js').scrubSentryEvent({ breadcrumbs: [crumb] });
          return one.breadcrumbs[0];
        } catch (_) { return null; }
      },
    });
  } catch (e) { console.error('Sentry init:', e && e.message); sentry = null; }
}
// Both startup questions are answered: the book's text is not kept (hub:load-store reads it
// properly, with recovery, when the window asks).
_startupBookText = null;

const crypto = require('crypto');
const QRCode = require('qrcode');
const { safeJsonParse } = require('./lib/safe-json');
const { isBlockedHost, isAllowedPrinterHost, sanitizeMailgunDomain, resolvesToBlockedHost,
        sanitizePrinterHost } = require('./lib/host-guard');
const { sendCustomSmtp } = require('./lib/custom-smtp');
const {
  mergePollSuccess, mergePollFailure, failureCode, completionsToPersist, restoreCompletions, completionIsNew, mergePersisted,
} = require('./lib/printer-poll-cache');
const sdcpClient = require('./lib/sdcp-client');
const KhaytSdcpProtocol = require('./lib/sdcp');
const KhaytSdcpReply = require('./lib/sdcp-reply');
const { normalizeProgress, fileProgressPct, explainPrinterHttp } = require('./lib/printer-status');
const KhaytDuet = require('./lib/duet');
const KhaytRepetier = require('./lib/repetier');
const printerCommands = require('./lib/printer-commands');
const excludeObject = require('./lib/exclude-object');
const webhookBus = require('./lib/webhook-bus');
const SecretDestination = require('./lib/secret-destination');
const SafeFilePath = require('./lib/safe-file-path');
// A file handed to the system to open is a document, never a launcher in disguise: its first bytes,
// and on macOS its Finder alias flag (followed whatever the name), are read first (lib/launch-guard.js).
const OpenGuard = require('./lib/main/open-guard.js').createOpenGuard({ fs });
const NOT_A_DOCUMENT = 'Khayt will not open this file: it is a shortcut or a program, it is set to open with a particular app, or it could not be checked. Open it from its folder if you trust it.';
const { normalizeStoreSnapshot, STORE_VERSION } = require('./lib/store-validate');
const upgradeBackup = require('./lib/upgrade-backup');
const safeNames = require('./lib/safe-names');
const { writePrivateSync } = require('./lib/private-file');
const { createStoreIo, MAX_STORE_BYTES } = require('./lib/store-io');
// What a phone's fold wrote (POST /api/store/deltas), held so a window save made before the window read it
// back cannot put the old copies over it (lib/main/phone-folded.js; store-io reconcileMainOwned). Bounded.
// What a reconcile replaces (the fold's tie rule, or an edit made to a copy from before the fold) is kept
// in sync-conflicts/ like the fold's own losses; a window still behind is told again to read the book
// back, at most every 2 s per collection (its read-back saves first, which reconciles again).
const _retoldAt = new Map();
const phoneFolded = require('./lib/main/phone-folded.js').createPhoneFolded({
  keepLoss: (losses) => keepPhoneLosses(losses),
  retell: (collections) => {
    const now = Date.now();
    const due = collections.filter((c) => !(now - (_retoldAt.get(c) || 0) < 2000));
    if (!due.length) return;
    for (const c of due) _retoldAt.set(c, now);
    setImmediate(() => {
      try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lan-book-updated', { collections: due }); } catch (_) { /* closed */ }
    });
  },
});
/** A phone's losses into sync-conflicts/, SYNCHRONOUSLY (lib/sync-losses.js keepLossesSync), pruned after. */
function keepPhoneLosses(losses) {
  const SL = require('./lib/sync-losses');
  const dir = ensureDir('sync-conflicts');
  const io = { fs, path, writePrivateSync, seal: (t) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t) : null) };
  const kept = SL.keepLossesSync(dir, losses, io);
  if (kept && kept.ok && kept.file) SL.pruneLosses(dir, kept.file, kept.now, io).catch(() => {});
  return kept;
}
const webhookSend = require('./lib/webhook-send');
const pluginSend = require('./lib/main/plugin-send');
const streamHash = require('./lib/main/stream-hash');
const { parseGcodeText } = require('./lib/gcode-parse');
const moonrakerHistory = require('./lib/moonraker-history');
// Reading a Klipper printer's answer — shared with the Mac app, which polls the
// same machines. Two readings of the same JSON would be two opinions about
// whether a shop's print is nearly done.
const moonraker = require('./lib/moonraker');
const filamentSensors = require('./lib/filament-sensors');
/**
 * Which filament sensors each Klipper machine publishes, by machine id.
 *
 * Discovered once per machine per run: Klipper's object list changes only
 * across a firmware restart, and asking on every poll would add a request to
 * the slowest link in the app. Each entry is `{ watched }`, a
 * `moonraker.discover` answer (sensors, chamber, per-head fans), or
 * `{ watched: null, retryAt }` after a failed ask — retried, never kept as
 * "has none". No entry means "have not asked yet".
 */
const moonrakerSensors = new Map();
const MOONRAKER_DISCOVER_RETRY_MS = 60 * 1000;
/**
 * The slicer's estimate for the file each Moonraker machine is printing.
 *
 * `machine.id → { filename, meta }`. Moonraker's per-file metadata is static,
 * so this is asked once when the filename changes and held while that file
 * prints — not every poll, which would be a request per tick for a number that
 * cannot move. A failed lookup is remembered as a null `meta` for that
 * filename, so a file the slicer left no estimate in is not re-asked forever.
 */
const moonrakerFileMeta = new Map();
const octoprint = require('./lib/octoprint');
const prusalink = require('./lib/prusalink');
const contextMenu = require('./lib/main/context-menu');
const { createSilhouette } = require('./lib/gcode-geometry');
const { intake: intakeModel } = require('./lib/model-intake');
const { extractActuals } = require('./lib/printer-actuals');
const { contentHash: modelContentHash } = require('./lib/model-identity');
const { extract: extractPrintThumb } = require('./lib/thumbnail-extract');
const bambu = require('./lib/bambu');
const { bambuFtpUpload } = require('./lib/bambu-ftp');
const bambuSliced = require('./lib/bambu-sliced');

/**
 * The job Khayt last sent each Bambu, by machine id: the remote name, the plate
 * it started and what every plate was sliced to use (`bambu.slicedPlan`).
 *
 * A Bambu reports no extrusion, so this is the only source of grams for its
 * jobs — the SLICED figure for the plate that ran, labelled as such all the way
 * to the completion sheet. In memory only: a restart mid-print forgets it, and
 * that job is then typed by the shop as before. Khayt's own clock for the job
 * is lost the same way (`printer-poll-cache` will not trust a job it did not
 * watch start), so the two fail together rather than half a figure surviving.
 */
const bambuSentJobs = new Map();
const { resolvePrinterTarget } = require('./lib/main/printer-target');
const printerUpload = require('./lib/printer-upload');
const { sendSms, sendWhatsappTemplate, checkWhatsapp } = require('./lib/sms');
const cloudClient = require('./lib/cloud-client');
const quoteFormEmbed = require('./lib/quote-form-embed.js');
// Every Khayt Cloud request asks the "make no internet calls" gate (P8 PR 3).
// Called at request time, so the gate (defined below) exists by then.
cloudClient.setOutboundGate((purpose, url) => outboundGate.gateFor(purpose, url));
const { summarizeBranch, totalBranches } = require('./lib/branch-summary');
const aiTools = require('./lib/ai-tools');
const aiPrivacy = require('./lib/ai-privacy');
const aiProviders = require('./lib/ai-providers');
const makerrunLibrary = require('./lib/makerrun-library');
const calibProfile = require('./lib/calibration-profile');
const orcaFila = require('./lib/orca-filament-install');
// Login-CSRF guard for the bedready:// sign-in handoff: only honour a deep link the app itself just
// initiated (user clicked "Connect"). Armed by hub:bedready-open-signin, checked in handleBedreadyLink.
let bedreadyLinkArmedAt = 0;
const BEDREADY_LINK_ARM_WINDOW_MS = 10 * 60 * 1000; // 10 min to finish signing in on the website
// Per-handshake nonce: minted when the user opens the sign-in page (passed as ?state=), echoed back in
// the bedready:// link. Binds the returned link to THIS app's own sign-in click — a drive-by link from a
// different tab can't be consumed even inside the arm window. '' before any sign-in attempt.
let bedreadyLinkNonce = '';
const { registerZatcaCrypto } = require('./lib/zatca-crypto');
const { wrapHubIpc } = require('./lib/ipc-guard');
const { sanitizeHtmlForFile, redactStatusHtmlClientRow, withExportCsp, prepareInteractiveHtmlForFile } = require('./lib/status-html');
const { hashPin: hashPinSalted, verifyPin, isManagedHash, needsUpgrade } = require('./lib/pin-hash');

// FLAVOR / isBedReady / FLAVOR_NAME are resolved at the top of this file (needed
// before the Sentry block). 'bedready' = the standalone maker app (no business
// surfaces); anything else = the full Khayt business app. They drive the entry
// HTML, window branding, and which business-only main-process code gets wired up.
// Entry document, relative to renderer/. Used BOTH for loadFile and the navigation
// lock below — they must agree, or in-app reloads of the Bed Ready page get blocked.
const ENTRY_HTML = isBedReady ? 'bedready.html' : 'index.html';

let mainWindow;
let lanServerStore = {};

/* ── "Make no internet calls" (P8; lib/outbound.js decides) ───────────────
 * One gate for every call this process makes to the internet. It reads the
 * book's settings.network from main's own copy (`{}` until the book loads,
 * which reads as "not known yet": automatic calls wait a tick), this
 * computer's stricter-only switch (network-local.json) and the install
 * count's own per-computer switch (D3). */
let outboundReadingDisk = false;
const NETWORK_LOCAL_FILE = () => path.join(app.getPath('userData'), 'network-local.json');
const outboundGate = require('./lib/main/outbound-fetch.js').createOutboundGate({
  // The book from disk when main's copy is not loaded yet, as printerAllowed
  // does (reviews of #2627): otherwise the 12 s update check and the install
  // count met `settings-unknown` on a slow start and skipped. A fresh install
  // with no book has no switch: `{}`, today's behaviour.
  getSettings: () => {
    const has = () => lanServerStore && lanServerStore.settings && typeof lanServerStore.settings === 'object' && !Array.isArray(lanServerStore.settings);
    // Guarded: syncing calls onStoreUpdated, which observes, which asks again.
    if (!has() && !outboundReadingDisk) {
      outboundReadingDisk = true;
      try { syncLanServerStoreFromDisk(); } catch (_) { /* unreadable: unknown below */ } finally { outboundReadingDisk = false; }
    }
    if (has()) return lanServerStore.settings;
    try { if (!fs.existsSync(dataFilePath())) return {}; } catch (_) { /* unknown */ }
    return null;
  },
  bookUnreadable: () => {
    try { return fs.existsSync(dataFilePath()) && !(lanServerStore && lanServerStore.settings); } catch (_) { return false; }
  },
  // The switch turned on (the shop's or this computer's): the crash and usage
  // queue saved BEFORE it is purged, so it cannot leave the day the switch is
  // turned off again (D5; security review of #2627).
  onOffline: () => {
    try { fs.unlinkSync(TELEMETRY_QUEUE_FILE()); } catch (_) { /* none */ }
    noSpellcheckDownloads();
  },
  readLocal: () => { try { return JSON.parse(fs.readFileSync(NETWORK_LOCAL_FILE(), 'utf8')); } catch (_) { return {}; } },
  writeLocal: (v) => {
    const f = NETWORK_LOCAL_FILE();
    fs.writeFileSync(f + '.tmp', JSON.stringify(v));
    fs.renameSync(f + '.tmp', f);
  },
  readInstallCountOff: () => readActiveCount().off === true,
  lookup: (host) => require('dns').promises.lookup(host, { all: true, verbatim: true }),
  // What the switch read as the app started, for the belt until the book loads.
  // Worked out once at the top of this file, from the one startup read of the book.
  startupOffline: STARTUP_OFFLINE,
});
// THE RUNTIME BELT (design §2.2): what the source test missed fails loudly
// here instead of leaking. While this computer is offline, a global fetch to
// a host that is neither on the shop's network nor one a gated call just
// asked for is refused as 'unrouted' and logged. Online it passes everything.
{
  // outbound-exempt: gate — the belt wraps the global fetch; it adds a refusal, never a call
  const rawGlobalFetch = globalThis.fetch;
  if (typeof rawGlobalFetch === 'function') {
    // outbound-exempt: gate — see above
    globalThis.fetch = function outboundBelt(input, init) {
      let ok = true;
      try { ok = outboundGate.beltAllows(input); } catch (_) { ok = true; }
      if (!ok) {
        const OB = require('./lib/main/outbound-fetch.js').OutboundBlocked;
        console.warn('[outbound] refused an unrouted request while offline:', (() => { try { return new URL(String(input && input.url ? input.url : input)).hostname; } catch (_) { return '?'; } })());
        return Promise.reject(new OB('unrouted', 'offline'));
      }
      // A call to the shop's own network while offline follows no redirect:
      // a NAS or a self-hosted service answering 307 to a public host would
      // otherwise carry the request out (review of #2629).
      try {
        if (outboundGate.beltOffline()) {
          const h = new URL(String(input && input.url ? input.url : input)).hostname;
          if (require('./lib/outbound.js').isLanHost(h)) init = Object.assign({}, init || {}, { redirect: 'manual' });
        }
      } catch (_) { /* a relative URL: not the internet */ }
      return rawGlobalFetch.call(this, input, init);
    };
  }
}
// Every library module's internet call asks the same gate (lib/outbound-hook.js).
require('./lib/outbound-hook.js').setOutboundGate((purpose, url) => outboundGate.gateFor(purpose, url));
/* Chromium downloads spellcheck dictionaries from Google on Windows and Linux
 * (review of #2629): while offline it is pointed at an address that answers
 * nothing. Back online, the next start uses the default again. */
function noSpellcheckDownloads() {
  try {
    const { session } = require('electron');
    // outbound-exempt: local-file — points Chromium's dictionary download at nothing while offline
    if (app.isReady() && session && session.defaultSession) session.defaultSession.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/');
  } catch (_) { /* not ready, or no spellcheck: nothing downloads either way */ }
}
app.whenReady().then(() => { if (outboundGate.beltOffline()) noSpellcheckDownloads(); }).catch(() => {});

/** A person-started call the switch refuses: the reply the window turns into words (P8 PR 5). */
async function outboundRefusal(purpose, url) {
  try { await outboundGate.gateFor(purpose, url); return null; } catch (e) {
    if (e && e.code === 'outbound.blocked') return { ok: false, error: 'outbound.blocked', blocked: { purpose: e.purpose, reason: e.reason } };
    throw e;
  }
}

/** Only the main app window may invoke privileged hub:* IPC (blocks stray webContents). */
function isTrustedRenderer(event) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  return !!(event && event.sender === mainWindow.webContents);
}

wrapHubIpc(ipcMain, isTrustedRenderer);

// Renderer → main error forwarding for Sentry (the renderer is non-bundled with a
// strict CSP, so it can't run the SDK directly). No-op unless Sentry is active.
ipcMain.handle('hub:report-error', (_e, info = {}) => {
  if (!sentry) return false;
  // Same opt-in gate as beforeSend. Checked here too so a renderer error is
  // dropped before an Error object is even constructed from it.
  if (!telemetryConsent().crash) return false;
  try {
    const err = new Error(String((info && info.message) || 'renderer error').slice(0, 500));
    if (info && info.stack) err.stack = String(info.stack).slice(0, 8000);
    sentry.captureException(err, { tags: { source: 'renderer' }, extra: { url: info && info.url, line: info && info.line } });
  } catch { /* ignore */ }
  return true;
});
const {
  encryptStoreField,
  decryptStoreField,
  encryptForDisk,
  hasPlaintextSecrets,
  maskStoreSecretsForRenderer,
  mergeStoreSecretsFromDisk,
  writeStoreToDisk,
  restoreSnapshotToDisk,
  atomicWriteStore,
  atomicWriteStoreWith,
  reconcileMainOwned,
  recoverStoreRaw,
  diskRoom,
  isGoodBackupCopy, backupJobCount,
  writeFileAtomic,
  syncLanServerStoreFromDisk,
  migrateLanApiSecrets,
  ensureLanIntakeToken,
  ensureLanIntakePin,
  ensureLanCalendarToken,
  isEncryptionAvailable,
  persistLanStoreUpdate,
  updateStoreOnDisk,
  updateStoreOnDiskAllowingLock,
  resolveStoreSecret,
  resolveStoreSecretFor,
  isStoreSecretMasked,
  STORE_SECRET_MASK,
  readStoreDecryptedFromDisk,
  masksOverUnreadable,
  dataFilePath,
} = createStoreIo({
  app,
  fs,
  safeStorage,
  safeJsonParse,
  crypto,
  phoneFolded,
  onStoreUpdated(data) { lanServerStore = data; try { outboundGate.observe(); } catch (_) { /* before the gate exists */ } },
  // Read INSIDE the write chain, so a read-modify-write always sees the result of
  // every write queued ahead of it. See updateStoreOnDisk.
  getStore: () => lanServerStore,
});

// ZATCA e-invoicing is a business-only surface — skip its IPC on the Bed Ready flavor.
if (!isBedReady) {
  registerZatcaCrypto({ app, fs, crypto, ipcMain, encryptStoreField, decryptStoreField });
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== 64 || b.length !== 64) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

function appIconPath() {
  // Prefer a flavor-specific icon, else fall back to the shared Khayt preview so
  // the window and dock always have one. This was marked as outstanding Bed
  // Ready branding work long after assets/bedready-preview.png shipped — the
  // fallback has not fired for Bed Ready in a while, and the note only made
  // finished work look unfinished.
  const candidates = [];
  if (isBedReady) candidates.push(path.join(__dirname, 'assets', 'bedready-preview.png'));
  candidates.push(path.join(__dirname, 'assets', 'icon_preview.png'));
  for (const png of candidates) {
    if (fs.existsSync(png)) return png;
  }
  return undefined;
}

function applyDockIcon() {
  if (process.platform !== 'darwin' || !app.dock) return;
  const icon = appIconPath();
  if (icon) app.dock.setIcon(icon);
}

/* ---------- On-disk locations under app userData ---------- */
function ensureDir(name) {
  const dir = path.join(app.getPath('userData'), name);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const productsDir    = () => ensureDir('products');
const productDocsDir = () => ensureDir('product-docs');
const orderPhotosDir = () => ensureDir('order-photos');
const orderFilesDir  = () => ensureDir('order-files');
const invoicesDir    = () => ensureDir('invoices');
const backupsDir     = () => ensureDir('backups');
// Receipts photographed on the phone. Under userData like every other attachment
// directory, which also means hub:open-path will open them — its allow-list
// covers userData, and a receipt written anywhere else would be unopenable.
const receiptsDir    = () => ensureDir('receipts');

const { registerPrinterDiscovery } = require('./lib/main/printer-discovery.js');
const { registerWebcamProxy } = require('./lib/main/webcam-proxy.js');
const { registerPaymentLinks } = require('./lib/main/payment-links.js');
const { registerQuotePayLink } = require('./lib/main/quote-pay-link-sign.js');
const { registerUpdater, isVersionNewer } = require('./lib/updater');
const { setupAutoUpdater } = registerUpdater({
  app,
  outbound: outboundGate,
  fs,
  ipcMain,
  BrowserWindow,
  encryptForDisk,
  dataFilePath,
  backupsDir,
  // The pre-install flush must go through the SAME writer as every other save.
  // It used to hand-roll one, and the hand-rolled one had no fsync, no .prev
  // generation, a temp name recovery treats as a candidate, and no place in the
  // write chain — at the one moment the app is about to be replaced.
  writeStoreToDisk,
  // ...and through the same guards as a save: the snapshot is the window's
  // (#2592: it went to disk unchecked, the lock and roles with it).
  guardStore: (normalized) => guardWindowStore(normalized),
});

/* ---------- Shared helpers ---------- */
function decodeDataUrl(dataUrl) {
  const m = /^data:(image\/(jpeg|jpg|png|webp));base64,(.+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Unsupported image format');
  return { ext: m[2] === 'jpg' ? 'jpg' : m[2], buffer: Buffer.from(m[3], 'base64') };
}
async function imageToDataUrl(fullPath) {
  if (!fs.existsSync(fullPath)) return null;
  const buf = await fs.promises.readFile(fullPath);
  const ext = path.extname(fullPath).slice(1).toLowerCase() || 'jpeg';
  const mime = ext === 'jpg' ? 'jpeg' : ext;
  return `data:image/${mime};base64,${buf.toString('base64')}`;
}

/* ============================================================
   IPC handlers
   ============================================================ */

// --- QR / version (existing) ---
const PENDING_WIPE_FLAG = '.pending-full-wipe';

function completePendingFullWipe() {
  const userData = app.getPath('userData');
  const flag = path.join(userData, PENDING_WIPE_FLAG);
  if (!fs.existsSync(flag)) return false;
  try {
    fs.unlinkSync(flag);
    // Everything goes except the safety copy hub:request-full-wipe took before
    // it would schedule this — the one thing left to come back from a wipe
    // that was a mistake.
    for (const entry of fs.readdirSync(userData)) {
      const full = path.join(userData, entry);
      if (entry === 'backups' && fs.statSync(full).isDirectory()) {
        for (const f of fs.readdirSync(full)) {
          if (!f.startsWith(upgradeBackup.WIPE_PREFIX)) fs.rmSync(path.join(full, f), { recursive: true, force: true });
        }
        continue;
      }
      fs.rmSync(full, { recursive: true, force: true });
    }
    console.log('Khayt: full data wipe completed on restart');
    return true;
  } catch (e) {
    console.error('completePendingFullWipe failed:', e);
    return false;
  }
}

ipcMain.handle('hub:clipboard-write', async (_e, text) => {
  const s = String(text ?? '').slice(0, 500_000);
  clipboard.writeText(s);
  return { ok: true };
});

ipcMain.handle('hub:save-text-file', async (_e, { content, defaultName, filters } = {}) => {
  const win = BrowserWindow.getFocusedWindow();
  const okFilters = Array.isArray(filters) && filters.length
    ? filters.filter((f) => f && f.name && Array.isArray(f.extensions))
    : [{ name: 'Text', extensions: ['txt'] }];
  const { filePath, canceled } = await dialog.showSaveDialog(win || undefined, {
    defaultPath: defaultName || 'khayt-recovery.txt',
    filters: okFilters.length ? okFilters : [{ name: 'Text', extensions: ['txt'] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  await fs.promises.writeFile(filePath, String(content || ''), 'utf8');
  return { ok: true, filePath };
});

// Write a set of CSV files (one-click "Export all data") into a chosen folder.
ipcMain.handle('hub:export-csv-bundle', async (_e, files) => {
  if (!Array.isArray(files) || files.length === 0) return { ok: false, error: 'nothing-to-export' };
  const win = BrowserWindow.getFocusedWindow();
  const { filePaths, canceled } = await dialog.showOpenDialog(win || undefined, {
    title: 'Choose a folder for the CSV export',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (canceled || !filePaths || !filePaths[0]) return { ok: false, canceled: true };
  const stamp = new Date().toISOString().slice(0, 10);
  const dir = path.join(filePaths[0], `khayt-export-${stamp}`);
  await fs.promises.mkdir(dir, { recursive: true });
  let written = 0;
  for (const f of files) {
    if (!f || typeof f.name !== 'string') continue;
    // Guard against path traversal in the supplied file name.
    const safe = path.basename(f.name);
    await fs.promises.writeFile(path.join(dir, safe), String(f.content || ''), 'utf8');
    written++;
  }
  return { ok: true, dir, count: written };
});

// When main last checked the owner's PIN or the recovery code itself. One check, one wipe.
let ownerProvenAt = 0;
let peopleProvenAt = 0;
/** For the people alone (printer-permission.js guardPeople): the new PIN is typed AFTER the check, so longer than a wipe's. */
const ownerProvenLately = () => { const age = Date.now() - peopleProvenAt; return peopleProvenAt > 0 && age >= 0 && age < 10 * 60 * 1000; };
/** That check, spent: one PIN, one restore. */
const takeOwnerProof = () => { const ok = ownerProvenLately(); peopleProvenAt = 0; return ok; };
/** What the pulls of this session brought about the shop's people: another device's own change is not asked for again. */
const pulledPeople = { rights: new Map(), gone: new Set() };
async function sayNothingWiped(win, why) {
  await dialog.showMessageBox(win || undefined, {
    type: 'error', buttons: ['OK'], title: 'Full wipe',
    message: 'Nothing was deleted.',
    detail: `${FLAVOR_NAME} could not save a safety copy of your book first, so it stopped before deleting anything.\n\n${why}`,
  });
  return { ok: false, error: 'safety-backup-failed', detail: why };
}

ipcMain.handle('hub:request-full-wipe', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const provenAt = ownerProvenAt;
  ownerProvenAt = 0;
  let book = null;
  try { book = recoverStoreRaw(MAX_STORE_BYTES); } catch (e) { console.error('hub:request-full-wipe: reading the book failed:', e); }
  const may = require('./lib/main/wipe-gate.js').mayWipe(book, provenAt, Date.now());
  if (may.error === 'unreadable') return sayNothingWiped(win, 'the book on disk could not be read');
  if (!may.ok) return may;
  const { response } = await dialog.showMessageBox(win || undefined, {
    type: 'warning',
    buttons: ['Cancel', 'Delete everything'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'Full wipe',
    message: `Delete ALL ${FLAVOR_NAME} data on this computer?`,
    detail: 'Store, photos, invoices, backups, and keys will be removed, and the app will restart empty. '
      + 'One safety copy of your book is saved first, in the backups folder, so a wipe made by mistake can be restored from Settings → Backups.',
  });
  if (response !== 1) return { ok: false, canceled: true };
  // The safety copy comes FIRST, and a wipe that cannot take one does not
  // happen. Nothing has been deleted at this point, so refusing costs nothing.
  let kept;
  try { kept = writePreWipeBackup(); } catch (e) {
    const why = String((e && e.message) || e);
    console.error('hub:request-full-wipe: safety backup failed, nothing deleted:', why);
    return sayNothingWiped(win, why);
  }
  if (kept) console.warn('full wipe: kept a safety copy at', kept);
  const flag = path.join(app.getPath('userData'), PENDING_WIPE_FLAG);
  fs.writeFileSync(flag, new Date().toISOString());
  app.relaunch();
  app.exit(0);
  return { ok: true };
});

ipcMain.handle('hub:generate-qr', async (_e, text, options = {}) => {
  const svgStr = await QRCode.toString(String(text || '').slice(0, 4000), {
    type: 'svg',
    errorCorrectionLevel: options.errorCorrectionLevel || 'M',
    margin: options.margin ?? 1,
    width: options.width || 180,
  });
  // When caller wants a data URL (for <img src=...>) return base64-encoded SVG
  if (options.dataUrl) {
    return 'data:image/svg+xml;base64,' + Buffer.from(svgStr).toString('base64');
  }
  return svgStr;
});
ipcMain.handle('hub:app-version', async () => app.getVersion());
// The SYSTEM's 12/24-hour cycle, for "Ends 2:04 PM" (lib/ends-at.js): the renderer's Intl
// only knows the app language's default, and a shop that set its computer to 24-hour
// time should read 14:04 in English too. macOS's switch first, else the system locale's.
ipcMain.handle('hub:system-hour-cycle', async () => {
  const sys = { systemLocale: (typeof app.getSystemLocale === 'function' && app.getSystemLocale()) || undefined };
  if (process.platform === 'darwin') {
    try {
      const { systemPreferences } = require('electron');
      sys.force24 = systemPreferences.getUserDefault('AppleICUForce24HourTime', 'boolean') === true;
      sys.force12 = systemPreferences.getUserDefault('AppleICUForce12HourTime', 'boolean') === true;
    } catch (_) { /* the locale's own default then */ }
  }
  return require('./lib/ends-at.js').hourCycleFrom(sys);
});

// --- Live exchange rates (free, no-key FX API) ---
// Renderer CSP forbids outbound fetch, so the main process pulls rates on demand.
// open.er-api.com returns "1 BASE = rates[X] FOREIGN"; we store base-units-per-1
// -foreign (= 1/rate) to match settings.exchangeRates' convention.
ipcMain.handle('hub:fetch-exchange-rates', async (_e, base) => {
  const code = String(base || 'SAR').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
  if (code.length !== 3) return { ok: false, error: 'Invalid base currency' };
  try {
    const refusal = await outboundRefusal('exchange-rates', `https://open.er-api.com/v6/latest/${code}`);
    if (refusal) return refusal;
    // outbound: exchange-rates
    const res = await fetch(`https://open.er-api.com/v6/latest/${code}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.result !== 'success' || !body.rates || typeof body.rates !== 'object') {
      return { ok: false, error: body['error-type'] || `HTTP ${res.status}` };
    }
    const rates = {};
    for (const [cur, r] of Object.entries(body.rates)) {
      const n = +r;
      if (cur !== code && Number.isFinite(n) && n > 0) rates[cur] = 1 / n;
    }
    return { ok: true, base: code, rates, updatedAt: body.time_last_update_utc || null };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
});

// --- Product images (existing) ---
ipcMain.handle('hub:save-product-image', async (_e, productId, dataUrl, imageId) => {
  const { ext, buffer } = decodeDataUrl(dataUrl);
  const safeId = path.basename(String(productId || '')).replace(/[^a-zA-Z0-9_-]/g, '_');
  /* ONE FILE PER IMAGE, NOT ONE PER PRODUCT.
   *
   * This built the name from the product id alone, which was right while a
   * product had a single picture and silently wrong the moment it could have
   * several: every photo wrote to `PROD-xyz.jpeg`, so the last one overwrote
   * all the others and every image record pointed at the same file. The editor
   * looked correct — three thumbnails, three rows in the store — and on disk
   * there was one picture. Deleting any one of them would have unlinked the
   * file the other two were still using.
   *
   * Existing single-image products keep their original name, so nothing has to
   * be migrated: they are referenced by the path already stored against them.
   */
  const safeImg = path.basename(String(imageId || '')).replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = safeImg ? `${safeId}-${safeImg}.${ext}` : `${safeId}.${ext}`;
  await fs.promises.writeFile(path.join(productsDir(), filename), buffer);
  return filename;
});
ipcMain.handle('hub:load-product-image', async (_e, filename) =>
  imageToDataUrl(path.join(productsDir(), path.basename(filename || ''))));
ipcMain.handle('hub:delete-product-image', async (_e, filename) => {
  const full = path.join(productsDir(), path.basename(filename || ''));
  if (filename && fs.existsSync(full)) await fs.promises.unlink(full);
  return true;
});
ipcMain.handle('hub:reveal-products-folder', async () => shell.openPath(productsDir()));

/**
 * "Open firewall settings" (Phone can't connect?, Figma 217:151, signed off by Dev Hub Dec 3):
 * Windows' own Allowed apps panel. WINDOWS ONLY, and a FIXED command: nothing the window sends
 * reaches the arguments, and it only OPENS the panel. Khayt never changes a firewall rule (no
 * netsh); the shop ticks Private itself.
 */
const FIREWALL_PANEL = Object.freeze(['/name', 'Microsoft.WindowsFirewall', '/page', 'pageConfigureApps']);
ipcMain.handle('hub:open-firewall-settings', async () => {
  if (process.platform !== 'win32') return { ok: false, error: 'not_windows' };
  try {
    const { spawn } = require('node:child_process');
    const child = spawn('control.exe', [...FIREWALL_PANEL], { detached: true, stdio: 'ignore', shell: false });
    child.on('error', () => { /* said below only if it throws now; a late failure has no window to tell */ });
    child.unref();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'spawn_failed' };
  }
});

// --- Order print photos (new in 1.3) ---
/* ── Fitting an image under an upload limit ─────────────────────────────────
 *
 * Storefronts cap what they accept — Medusa at 1 MB an image — and a rejected
 * upload is found at the END of making a listing, after the description is
 * written and the price is set. Khayt holds the photos, so it can answer before
 * anyone finds out the hard way.
 *
 * lib/image-fit.js decides; this encodes. Electron's own nativeImage does the
 * work, so no image library joins the build for this — which matters, because a
 * native dependency is a thing that breaks on one platform at packaging time and
 * is discovered by a user.
 */
/**
 * Does this image actually use its alpha channel?
 *
 * Scans until it finds a pixel that is not fully opaque, so a transparent image
 * usually answers in the first few rows and an opaque one costs a single pass
 * over the bitmap — a few milliseconds, once, against five PNG encodes of a
 * multi-megapixel image if we guess wrong.
 *
 * Sampling would be cheaper and is not safe here: a logo with one small cut-out
 * corner is exactly the image whose transparency matters most, and exactly the
 * one a sparse sample would miss.
 */
function hasTransparency(img) {
  try {
    /* Checked on a DOWNSCALED copy, never the original.
     *
     * toBitmap() allocates width × height × 4 in the JS heap, so a legitimate
     * 100-megapixel phone photo would be a 400 MB allocation just to answer a
     * yes/no question. Any transparency that matters to a listing survives a
     * reduction to 1000px; a single stray transparent pixel does not, and a
     * single stray transparent pixel is not what "does this image use alpha"
     * means. */
    const s = img.getSize();
    const small = Math.max(s.width, s.height) > 1000
      ? img.resize(s.width >= s.height ? { width: 1000 } : { height: 1000 })
      : img;
    const bmp = small.toBitmap(); // BGRA
    for (let i = 3; i < bmp.length; i += 4) if (bmp[i] !== 255) return true;
    return false;
  } catch (_) {
    // Unreadable bitmap: assume transparency rather than flatten something we
    // could not inspect. The cost is a worse-looking image; the alternative is
    // silently destroying one.
    return true;
  }
}

function fitImageBuffer(buf, opts) {
  const Fit = require('./lib/image-fit.js');
  const { nativeImage } = require('electron');
  const o = opts || {};
  const budget = Math.max(1024, Number(o.budgetBytes) || 1024 * 1024);

  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return { ok: false, reason: 'unreadable', bytes: buf.length };
  const size = img.getSize();

  /* ── A PIXEL CAP, NOT ONLY A BYTE CAP ──────────────────────────────────────
   *
   * The caller caps what it will accept at 64 MB of ENCODED image, which sounds
   * like a limit and is not one: compressed formats decide how much memory they
   * become. Measured on this machine, a solid-colour 4000×4000 PNG is 55 KB
   * encoded and 61 MB decoded — 1,135 decoded bytes per encoded byte — so 64 MB
   * of that shape asks for roughly 71 GB.
   *
   * This runs in the MAIN process, so exhausting it takes the whole app down
   * rather than a tab. `getSize()` answers before any pixels are allocated,
   * which is what makes refusing cheap.
   *
   * 60 megapixels is past any real camera a shop would photograph a product with
   * and nowhere near the shapes that make this a weapon.
   */
  const megapixels = (size.width * size.height) / 1e6;
  if (!Number.isFinite(megapixels) || megapixels > 60) {
    return { ok: false, reason: 'too-many-pixels', bytes: buf.length,
      originalWidth: size.width, originalHeight: size.height };
  }
  const originalFormat = buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 ? 'png' : 'jpeg';

  const plan = Fit.fitPlan({
    bytes: buf.length, width: size.width, height: size.height,
    format: originalFormat,
    // LOOKED AT, NOT ASSUMED.
    //
    // The first version took "it is a PNG" for "it has transparency", and a
    // photograph saved as PNG — a screenshot, an export, most of what people
    // actually have — then walked the whole PNG ladder because PNG never gets
    // small enough. Measured on a 13 MB 3000×2200 photo: it fitted at 800×587
    // PNG, when JPEG at 2000px fits with room to spare and looks far better.
    // Assuming cost that image most of its resolution to protect an alpha
    // channel it did not have.
    hasAlpha: originalFormat === 'png' && hasTransparency(img),
    budgetBytes: budget, maxEdge: o.maxEdge,
  });

  const base = {
    originalBytes: buf.length, originalWidth: size.width, originalHeight: size.height,
    originalFormat, note: plan.note,
  };
  if (plan.keep) {
    return { ok: true, keep: true, buffer: buf, bytes: buf.length, format: originalFormat,
      width: size.width, height: size.height, ...base };
  }

  for (const step of plan.steps) {
    const longest = Math.max(size.width, size.height) || step.maxEdge;
    const scaled = longest > step.maxEdge
      ? img.resize(size.width >= size.height
        ? { width: step.maxEdge, quality: 'best' }
        : { height: step.maxEdge, quality: 'best' })
      : img;
    const out = step.format === 'png' ? scaled.toPNG() : scaled.toJPEG(step.quality);
    if (out && out.length && out.length <= budget) {
      const s = scaled.getSize();
      return { ok: true, keep: false, buffer: out, bytes: out.length, format: step.format,
        quality: step.quality, width: s.width, height: s.height, ...base };
    }
  }

  /* NOTHING IN THE PLAN FIT, so this refuses rather than returning the smallest
   * attempt. The floor exists because a shop can crop or re-shoot a picture and
   * cannot undo what we quietly did to its only one. */
  return { ok: false, reason: 'too-large', ...base, bytes: buf.length };
}

/**
 * Fit one image for upload. `dataUrl` in, `dataUrl` out, plus what was done.
 *
 * Returns the sentence as well as the numbers: a photo that was silently
 * recompressed is one a shop will one day notice looks worse than the file on
 * its disk, and wonder what else Khayt changed without saying.
 */
ipcMain.handle('hub:fit-image', async (_e, { dataUrl, budgetBytes, maxEdge } = {}) => {
  try {
    const Fit = require('./lib/image-fit.js');
    const m = /^data:image\/[a-z+.-]+;base64,(.+)$/i.exec(String(dataUrl || ''));
    if (!m) return { ok: false, error: 'Not an image.' };
    const buf = Buffer.from(m[1], 'base64');
    // A cap on what we will even attempt: decoding an arbitrarily large image
    // into memory on the main process is a way to take the app down.
    if (buf.length > 64 * 1024 * 1024) return { ok: false, error: 'That image is too large to process.' };
    const r = fitImageBuffer(buf, { budgetBytes, maxEdge });
    if (!r.ok) return { ok: false, error: Fit.describeResult(r), reason: r.reason };
    return {
      ok: true, keep: !!r.keep,
      dataUrl: `data:image/${r.format};base64,${r.buffer.toString('base64')}`,
      bytes: r.bytes, originalBytes: r.originalBytes,
      width: r.width, height: r.height, format: r.format,
      message: Fit.describeResult(r),
    };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:save-order-photo', async (_e, orderId, idx, dataUrl) => {
  const { ext, buffer } = decodeDataUrl(dataUrl);
  const safeId = path.basename(String(orderId || '')).replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `${safeId}-${parseInt(idx,10)||0}-${Date.now().toString(36)}.${ext}`;
  await fs.promises.writeFile(path.join(orderPhotosDir(), filename), buffer);
  return filename;
});
ipcMain.handle('hub:load-order-photo', async (_e, filename) =>
  imageToDataUrl(path.join(orderPhotosDir(), path.basename(filename || ''))));
ipcMain.handle('hub:delete-order-photo', async (_e, filename) => {
  const full = path.join(orderPhotosDir(), path.basename(filename || ''));
  if (filename && fs.existsSync(full)) await fs.promises.unlink(full);
  return true;
});

// --- Order file attachments (STL, 3MF, G-code, etc.) ---
ipcMain.handle('hub:pick-and-save-order-file', async (event, orderId) => {
  const wc = event.sender;
  const win = BrowserWindow.fromWebContents(wc);
  const result = await dialog.showOpenDialog(win, {
    title: 'Attach File',
    filters: [
      { name: '3D Print Files', extensions: ['stl', '3mf', 'obj', 'gcode', 'gco', 'nc'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths.length) return null;
  const src = result.filePaths[0];
  const originalName = path.basename(src);
  const ext = path.extname(originalName).slice(1).toLowerCase() || 'bin';
  const safeId = path.basename(String(orderId || '')).replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `${safeId}-${Date.now().toString(36)}.${ext}`;
  await fs.promises.copyFile(src, path.join(orderFilesDir(), filename));
  const stat = await fs.promises.stat(src);
  return { filename, originalName, size: stat.size };
});

// Opening an attachment is "open this document", never "run this program". The
// picker offers All Files, so the folder can hold anything: only a kind on
// SafeFilePath.ATTACHMENT_EXTS (agreed with the Mac app) is handed to the OS, only
// where it REALLY is, and only when its content is not a launcher (OpenGuard).
// Any other file that is really there is SHOWN in its folder instead: reveal-only.
async function openAttachmentIn(dir, filename) {
  if (!filename) return { ok: false, error: 'No file' };
  const asked = path.join(dir, path.basename(String(filename)));
  const r = SafeFilePath.realFileWithin(asked, { dirs: [dir], exts: SafeFilePath.ATTACHMENT_EXTS, fs, path });
  if (r.ok && !OpenGuard.refusal(r.real)) {
    await shell.openPath(r.real);
    return { ok: true, opened: true };
  }
  const any = SafeFilePath.realFileWithin(asked, { dirs: [dir], anyKind: true, fs, path });
  if (!any.ok) return { ok: false, error: any.error };
  shell.showItemInFolder(any.real);
  return { ok: true, revealed: true };
}

ipcMain.handle('hub:open-order-file', async (_e, filename) => openAttachmentIn(orderFilesDir(), filename));

ipcMain.handle('hub:delete-order-file', async (_e, filename) => {
  const full = path.join(orderFilesDir(), path.basename(filename || ''));
  if (filename && fs.existsSync(full)) await fs.promises.unlink(full);
  return true;
});

ipcMain.handle('hub:reveal-order-files-folder', async () => shell.openPath(orderFilesDir()));

// --- Moving a job's photo, attached file or job-folder copy to the Trash ---
//
// The job page removes at once (the old editor waited for Save, so its Cancel
// was the undo). So the page MOVES the file to the system Trash, where the
// owner can get it back, and only if that fails does it ask again and delete
// for good through the handlers above (Dev Hub, Nov 18). The same confinement
// as each delete handler: a bare name inside the photos or files folder, or a
// path inside the job-folder root.
//
// KHAYT_E2E_TRASH_DIR, honoured only in an unpackaged build, stands in for
// the Trash: the file is moved there, so a test can see it arrived without
// filling the developer's real Trash.
ipcMain.handle('hub:trash-job-file', async (_e, kind, name) => {
  let full = null;
  if (kind === 'photo') full = path.join(orderPhotosDir(), path.basename(String(name || '')));
  else if (kind === 'file') full = path.join(orderFilesDir(), path.basename(String(name || '')));
  else if (kind === 'vault') {
    const safe = path.resolve(String(name || ''));
    if (safe.startsWith(path.resolve(fileVaultDir()) + path.sep)) full = safe;
  }
  if (!name || !full) return { ok: false, error: 'not allowed' };
  try { await fs.promises.lstat(full); } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, gone: true };  // already gone: the end state
    return { ok: false, error: String(e && e.message || e) };
  }
  try {
    const stand = !app.isPackaged && process.env.KHAYT_E2E_TRASH_DIR;
    if (stand) {
      await fs.promises.mkdir(stand, { recursive: true });
      await fs.promises.rename(full, path.join(stand, path.basename(full)));
    } else {
      await shell.trashItem(full);
    }
    return { ok: true };
  } catch (e) {
    console.error('hub:trash-job-file: could not move to the Trash, kept', full, e);
    return { ok: false, error: String(e && e.message || e) };
  }
});

// --- Product documents (assembly instructions, safety sheets, drawings) ------
//
// Attached to a PRODUCT rather than to a part or an order, and that is the whole
// design decision. A safety sheet is a property of the thing being made, not of
// one order for it — file it against the part and the shop re-attaches the same
// PDF every time somebody orders that product. Filed here, it follows any order
// that names the product, onto the work order the floor reads and the delivery
// note that goes in the box.
//
// Their own directory rather than orderFilesDir(): these outlive any single
// order, and deleting an order's files must never take a product's documents
// with it.
ipcMain.handle('hub:pick-and-save-product-doc', async (event, productId) => {
  const wc = event.sender;
  const win = BrowserWindow.fromWebContents(wc);
  const result = await dialog.showOpenDialog(win, {
    title: 'Attach Document',
    filters: [
      { name: 'Documents', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'txt', 'md', 'doc', 'docx'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const src = result.filePaths[0];
  const originalName = path.basename(src);
  const ext = path.extname(originalName).slice(1).toLowerCase() || 'bin';
  const safeId = path.basename(String(productId || '')).replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `${safeId}-${Date.now().toString(36)}.${ext}`;
  await fs.promises.copyFile(src, path.join(productDocsDir(), filename));
  const stat = await fs.promises.stat(src);
  return { filename, originalName, size: stat.size };
});

ipcMain.handle('hub:open-product-doc', async (_e, filename) => openAttachmentIn(productDocsDir(), filename));

ipcMain.handle('hub:delete-product-doc', async (_e, filename) => {
  const full = path.join(productDocsDir(), path.basename(filename || ''));
  if (filename && fs.existsSync(full)) await fs.promises.unlink(full);
  return true;
});



// --- PDF export & sharing (new in 1.3) ---
// Pulls the current renderer page as a PDF using Chromium's print pipeline.
// The @media print rules in styles.css hide everything except the invoice area.
ipcMain.handle('hub:export-pdf', async (event, { savePath, askWhere = false, defaultName = 'invoice.pdf' } = {}) => {
  const wc = event.sender;
  const pdfBuffer = await wc.printToPDF({
    pageSize: 'A4',
    printBackground: true,
    margins: { top: 0, right: 0, bottom: 0, left: 0 } // CSS @page handles margins
  });
  let finalPath = null;
  if (savePath) {
    // Silent (no-dialog) writes are confined to the app's own invoices dir under
    // userData. A renderer-supplied savePath can therefore only ever land inside
    // userData/invoices (with a sanitized basename) — it can never overwrite an
    // arbitrary file under Documents/Downloads/Desktop. To save elsewhere the
    // caller must request the save dialog (askWhere: true) below.
    const invDir = path.resolve(invoicesDir());
    const safeName = path.basename(String(savePath)).replace(/[^a-zA-Z0-9._-]/g, '_') || 'invoice.pdf';
    finalPath = path.join(invDir, safeName);
  }
  if (askWhere) {
    const win = BrowserWindow.fromWebContents(wc);
    const result = await dialog.showSaveDialog(win, {
      defaultPath: defaultName,
      filters: [{ name: 'PDF Document', extensions: ['pdf'] }]
    });
    if (result.canceled || !result.filePath) return null;
    finalPath = result.filePath;
  }
  if (!finalPath) {
    // Default location: userData/invoices/<safeName>
    const safeName = String(defaultName || 'invoice.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
    finalPath = path.join(invoicesDir(), safeName);
  }
  await fs.promises.writeFile(finalPath, pdfBuffer);
  return finalPath;
});

ipcMain.handle('hub:reveal-in-finder', async (_e, filePath) => {
  if (!filePath) return { ok: false };
  const resolved = path.resolve(String(filePath));
  const allowedReveal = [path.resolve(app.getPath('userData'))];
  if (!allowedReveal.some(d => resolved.startsWith(d + path.sep) || resolved === d)) return { ok: false };
  if (fs.existsSync(resolved)) shell.showItemInFolder(resolved);
  return { ok: true };
});

ipcMain.handle('hub:open-path', async (_e, filePath) => {
  // Where the file REALLY is, and only a kind the app writes for the shop to
  // open (lib/safe-file-path.js): a symlink in Downloads could otherwise name
  // an app, and openPath would launch it.
  const r = SafeFilePath.realFileWithin(filePath, {
    dirs: [app.getPath('userData'), app.getPath('documents'), app.getPath('downloads'), app.getPath('desktop')],
    exts: SafeFilePath.OPENABLE_EXTS, fs, path,
  });
  if (!r.ok) return { ok: false, error: r.error };
  if (OpenGuard.refusal(r.real)) return { ok: false, error: NOT_A_DOCUMENT };
  shell.openPath(r.real);
  return { ok: true };
});

// Share to WhatsApp. The Web/Desktop WhatsApp wa.me link can't actually
// attach a file via URL params — it only carries text. So we open WhatsApp
// with a pre-filled message AND reveal the PDF in Finder so the user can
// drag it into the conversation.
ipcMain.handle('hub:share-whatsapp', async (_e, { phone, message, pdfPath }) => {
  // Normalize: strip everything but digits. wa.me expects country code.
  const clean = (String(phone || '').replace(/[^\d]/g, ''));
  const text = encodeURIComponent(String(message || '').slice(0, 4096));
  const url = clean ? `https://wa.me/${clean}?text=${text}` : `https://wa.me/?text=${text}`;
  // outbound-exempt: browser — hands the address to the person's own browser
  await shell.openExternal(url);
  // Path-confinement: only reveal files inside userData or known download locations
  if (pdfPath) {
    const resolvedPdf = path.resolve(String(pdfPath));
    const allowedPdfDirs = [
      path.resolve(app.getPath('userData')),
      path.resolve(app.getPath('documents')),
      path.resolve(app.getPath('downloads')),
      path.resolve(app.getPath('desktop')),
      path.resolve(app.getPath('temp')),
    ];
    const confined = allowedPdfDirs.some(d => resolvedPdf.startsWith(d + path.sep) || resolvedPdf === d);
    if (confined && fs.existsSync(resolvedPdf)) shell.showItemInFolder(resolvedPdf);
  }
  return true;
});

// --- iCloud Drive backup (new in 1.4) ---
ipcMain.handle('hub:icloud-available', async () => {
  if (process.platform !== 'darwin') return false;
  const icloudBase = path.join(app.getPath('home'), 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
  return fs.existsSync(icloudBase);
});

ipcMain.handle('hub:write-icloud-backup', async (event, jsonString) => {
  if (!jsonString || typeof jsonString !== 'string' || jsonString.length > MAX_STORE_BYTES) {
    return { ok: false, error: 'Backup data too large or invalid' };
  }
  if (process.platform !== 'darwin') return null;
  const icloudBase = path.join(app.getPath('home'), 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
  if (!fs.existsSync(icloudBase)) return null;
  const backupDir = path.join(icloudBase, isBedReady ? 'Bed Ready' : 'Khayt', 'backups');
  if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
  const filename = `${safeNames.localDayName()}.json`;
  const fullPath = path.join(backupDir, filename);
  let parsed;
  try { parsed = safeJsonParse(jsonString); } catch (e) { return null; }
  const encrypted = JSON.stringify(encryptForDisk(parsed));
  await fs.promises.writeFile(fullPath, encrypted, 'utf8');
  return fullPath;
});

/**
 * Copy the store aside, verbatim, the first time a newer build opens it.
 *
 * Runs once per schema version: the filename carries both versions, so if one
 * already exists for this hop the shop has already been upgraded and the
 * original pre-upgrade state is the one worth keeping — never overwrite it with
 * a later, possibly already-damaged, copy.
 */
function writePreUpgradeBackup(raw, diskVersion) {
  if (!upgradeBackup.needsPreUpgradeBackup(diskVersion, STORE_VERSION, true)) return null;
  const dir = backupsDir();
  const from = Number.isFinite(diskVersion) ? diskVersion : 0;
  const already = fs.readdirSync(dir).some((f) =>
    upgradeBackup.isProtectedBackup(f) && f.includes(`v${from}-to-v${STORE_VERSION}-`));
  if (already) return null;
  const name = upgradeBackup.preUpgradeBackupName(diskVersion, STORE_VERSION, new Date().toISOString());
  const fullPath = path.join(dir, name);
  fs.writeFileSync(fullPath, JSON.stringify(encryptForDisk(raw)), 'utf8');
  console.warn(`store upgrade v${from} → v${STORE_VERSION}: kept a pre-upgrade backup at ${fullPath}`);
  return fullPath;
}

/**
 * Copy the book aside the first time a different APP version opens it — see
 * lib/upgrade-backup.js needsAppVersionBackup. Same contract as the schema
 * backup above: verbatim raw bytes, before anything in this build touches them,
 * and best-effort (the caller logs a failure; a shop must still open its app).
 * The marker is written only after the copy is safely on disk, so a failed copy
 * is tried again next launch rather than forgotten.
 */
const LAST_APP_VERSION_FILE = 'last-app-version';
function writeAppVersionBackup(raw) {
  const userData = app.getPath('userData');
  const markerPath = path.join(userData, LAST_APP_VERSION_FILE);
  const current = app.getVersion();
  let last = null;
  try { last = fs.readFileSync(markerPath, 'utf8').trim() || null; } catch (_) { /* never recorded */ }
  if (!upgradeBackup.needsAppVersionBackup(last, current, !!raw)) return null;
  const dir = backupsDir();
  let fullPath = null;
  if (!upgradeBackup.hasBackupForVersion(fs.readdirSync(dir), current)) {
    fullPath = path.join(dir, upgradeBackup.appVersionBackupName(last, current, new Date().toISOString()));
    fs.writeFileSync(fullPath, JSON.stringify(encryptForDisk(raw)), 'utf8');
    console.warn(`app ${last || 'unknown'} → ${current}: kept a backup at ${fullPath}`);
  }
  fs.writeFileSync(markerPath, current + '\n', 'utf8');
  return fullPath;
}

/**
 * The one copy of the book a full wipe keeps: written, then read back, before
 * the wipe is scheduled. Throws if it cannot be both — the caller then deletes
 * nothing. Returns null when there is no book to keep (a fresh install).
 *
 * Read through recoverStoreRaw, as a launch reads it, so a crash's .tmp/.prev
 * is honoured; and written with encryptForDisk, like every other backup, so
 * Settings → Backups restores it exactly as it restores a daily one. The keys
 * that decrypt it live in the OS keychain, not in userData, so they survive
 * the wipe.
 */
function writePreWipeBackup() {
  const rec = recoverStoreRaw(MAX_STORE_BYTES);
  if (!rec.data) {
    if (!rec.existed) return null;
    throw new Error('the book on disk could not be read, so there was nothing safe to copy');
  }
  const fullPath = path.join(backupsDir(), upgradeBackup.preWipeBackupName(new Date().toISOString()));
  fs.writeFileSync(fullPath, JSON.stringify(encryptForDisk(rec.data)), { encoding: 'utf8', flag: 'wx' });
  // Read it back. A copy nobody has read is a copy nobody knows is there.
  const back = safeJsonParse(fs.readFileSync(fullPath, 'utf8'));
  if (!back || typeof back !== 'object') throw new Error('the safety copy did not read back');
  return fullPath;
}

// --- Daily auto-backup (new in 1.3) ---
/* A backup or restore point the WINDOW wrote is restored by the owner, so what
 * it holds must be what this role may write: a manager's file carrying the
 * lock, people's roles, the outbound switch or the sharing opt-ins would
 * otherwise reach the book the day the owner restores it (security review of
 * #2636, LOW-2). The same guard as a save, against the book on disk; no
 * sign-in is spent on it. Lock off on disk: unchanged. Null: refuse. */
function guardedSnapshot(parsed) {
  let disk = null;
  try { disk = readStoreDecryptedFromDisk(); } catch (_) { disk = null; }
  if (!disk || !disk.settings) return parsed;
  try {
    const g = PrinterPermission.guardSave(parsed, disk, { verified: () => false, consume: () => {} });
    return g.store || null;
  } catch (_) { return null; }
}

ipcMain.handle('hub:write-backup', async (event, jsonString, opts) => {
  if (!jsonString || typeof jsonString !== 'string' || jsonString.length > MAX_STORE_BYTES) {
    return { ok: false, error: 'Backup data too large or invalid' };
  }
  // The LOCAL day — the one the renderer compares against. Named by the UTC day,
  // a shop in UTC+3 rewrote yesterday's backup on every call from midnight to
  // 03:00 (lib/safe-names.js).
  // `opts.kind`: 'daily' (the automatic backup, and the default) keeps the day's first good copy;
  // any other kind ('manual', before a restore / import / upgrade) ALWAYS writes a new
  // time-stamped file (lib/safe-names.js backupFileFor).
  const kind = opts && typeof opts === 'object' && typeof opts.kind === 'string' ? opts.kind : 'daily';
  // Before every job is deleted: a name housekeeping never rotates away.
  const target = kind === 'pre-clear' ? { filename: upgradeBackup.preWipeBackupName(new Date().toISOString()), keepIfGood: false } : safeNames.backupFileFor(kind, new Date(), (n) => fs.existsSync(path.join(backupsDir(), n)));
  const filename = target.filename;
  const fullPath = path.join(backupsDir(), filename);
  // Dec 3 review, item 16. A good backup already written today is KEPT: the day's first copy is
  // the one taken before the day's edits, and rewriting it would carry a bad edit into the only
  // copy of the day.
  // GOOD means a book that reads and decrypts (lib/store-io.js isGoodBackupCopy): a 0-byte,
  // short or unreadable file is never kept, it is written over. Kept is SAID ({ kept: true }), so
  // nothing reads a kept day as "this payload was written" (#2956 e2e, Dec 3).
  if (target.keepIfGood && isGoodBackupCopy(fullPath)) return { ok: true, kept: true, path: fullPath };
  // A disk nearly full skips the backup (the book's own save still runs) and says why.
  const room = diskRoom(Buffer.byteLength(jsonString, 'utf8'));
  if (room.low) return { ok: false, error: 'disk_low', freeBytes: room.free };
  let parsed;
  try { parsed = safeJsonParse(jsonString); } catch (e) { return { ok: false, error: 'Invalid JSON in backup data' }; }
  parsed = guardedSnapshot(parsed);
  if (!parsed) return { ok: false, error: 'Invalid JSON in backup data' };
  const encrypted = JSON.stringify(encryptForDisk(parsed));
  // Atomic, as the book is: a temp, fsync'd, then renamed over. A full disk or a crash mid-write
  // left a truncated backup that looked like a good one until the day it was needed.
  const wrote = await writeFileAtomic(fullPath, encrypted);
  if (!wrote.ok) return wrote;
  // Read back: the window deletes every job on the strength of this one, so it must hold as many as it says.
  if (kind === 'pre-clear' && !(Number.isInteger(opts.jobs) && backupJobCount(fullPath) === opts.jobs)) return { ok: false, error: 'the backup did not read back' };
  // Keep only the most recent 30 backups
  // Rotation keeps the 30 most recent DAILY backups. Pre-upgrade backups are
  // excluded from both the count and the deletion: a shop that opens the app on
  // 30 consecutive days would otherwise have its upgrade insurance deleted by
  // routine housekeeping, so the backup would survive exactly as long as nobody
  // needed it.
  // Two pools, one rule shared with the Mac app: the 30 newest dailies and
  // the 48 newest snapshots. Snapshots used to share the dailies' 30 slots,
  // and a Mac syncing every fifteen minutes pushed a month of dailies out in
  // a day. See lib/upgrade-backup.js backupsToDelete.
  const listed = (await fs.promises.readdir(backupsDir())).filter(f => f.endsWith('.json'));
  for (const f of upgradeBackup.backupsToDelete(listed)) {
    await fs.promises.unlink(path.join(backupsDir(), f)).catch(() => {});
  }
  return fullPath;
});
ipcMain.handle('hub:last-backup-date', async () => {
  // Dated dailies only. `pre-update-…`, `pre-upgrade-…` and `pre-wipe-…` all
  // sort after every date, so the newest name was an insurance copy after any
  // update: the settings screen showed it as the date, and the renderer's
  // "has today's backup run?" never matched, so it wrote on every call. The
  // Mac fixed the same thing in Backups.swift.
  const all = (await fs.promises.readdir(backupsDir())).filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  if (all.length === 0) return null;
  return all[all.length - 1].replace('.json', '');
});

// List recent backups (Feature 6)
ipcMain.handle('hub:list-backups', async () => {
  const dir = backupsDir();
  const files = (await fs.promises.readdir(dir)).filter(f => f.endsWith('.json'));
  const entries = await Promise.all(files.map(async (f) => {
    const stat = await fs.promises.stat(path.join(dir, f));
    return { name: f.replace('.json', ''), filename: f, mtime: stat.mtimeMs };
  }));
  return upgradeBackup.backupsToList(entries);
});

// Restore a backup, a restore point or an off-site copy. The MAIN process puts
// it on disk, secrets and all (lib/store-io.js restoreSnapshotToDisk), and the
// window is handed the masked copy to load — exactly what hub:load-store gives
// it. The window's own save afterwards finds the backup's secrets on disk
// behind every mask. Returns the masked store as JSON, or null.
//
// These handlers used to call a decryptStoreSecrets that main.js stopped
// importing when store-io.js was extracted, so every restore threw a
// ReferenceError and reported "could not read the backup".
/** Whether the book may be restored now: no lock on disk, or the owner signed in on it. */
function restoreAllowed() {
  let disk = null;
  try { disk = readStoreDecryptedFromDisk(); } catch (_) { disk = null; }
  if (!disk || !disk.settings) disk = (lanServerStore && lanServerStore.settings) ? lanServerStore : disk;
  if (!disk || !disk.settings || !disk.settings.operatorLockEnabled) return true;
  return require('./lib/api-tokens.js').mayManageTokens(disk);
}

/**
 * A copy of the book about to be replaced, kept in Backups BEFORE a restore or import replaces it
 * (desktop audit item 4: the 'before a restore' backup kind had no caller). Written as a backup is,
 * private to this user. `book` is the decrypted book; a missing book (a fresh install) needs no
 * copy. Returns the file name, or null when there was nothing to keep. Throws when it cannot write:
 * the caller then replaces nothing.
 */
function writePreRestoreCopy(book) {
  if (!book || typeof book !== 'object' || !book.settings) return null;
  const target = safeNames.backupFileFor('before-restore', new Date(), (n) => fs.existsSync(path.join(backupsDir(), n)));
  writePrivateSync(fs, path.join(backupsDir(), target.filename), JSON.stringify(encryptForDisk(book)));
  return target.filename;
}

/** `people`: the window's answer to its question, 'copy' (an owner's PIN was given) or anything else: they stay as they are. */
async function restoreSnapshotForWindow(parsed, event, label, { why = {}, people: wanted } = {}) {
  let refused = [], peopleKept = false;
  if (typeof _diskStoreVersion === 'number' && _diskStoreVersion > STORE_VERSION) {
    console.error(`${label}: the store on disk is from a newer ${FLAVOR_NAME}; not restoring over it`);
    return null;
  }
  // A backup written by a newer build holds collections this one would drop.
  if (parsed && typeof parsed.version === 'number' && parsed.version > STORE_VERSION) {
    console.error(`${label}: the backup is from a newer ${FLAVOR_NAME} (v${parsed.version}); not restoring it with v${STORE_VERSION}`);
    return null;
  }
  // Under the operator lock ON DISK, putting a whole book back is the
  // owner's (rbac security/edit): a backup the window wrote (hub:write-backup)
  // could otherwise carry the lock off and any role, past every later save
  // and gate (#2592 security review). Then the same role guard as a save.
  if (!restoreAllowed()) {
    console.error(`${label}: refused, only the owner may restore while the operator lock is on`);
    return null;
  }
  try {
    const disk = (() => { try { return readStoreDecryptedFromDisk(); } catch (_) { return null; } })() || lanServerStore;
    const g = PrinterPermission.guardSave(parsed, disk, { verified: operatorVerified, consume: consumeVerified });
    if (!g.store) { console.error(`${label}: refused, the backup has no settings`); return null; }
    parsed = g.store;
    // What the guard put back as it is on disk is said in the window, as a
    // refused save is; it used to be dropped here, and the restore reported
    // success over parts it never restored (pre-cut review LOW).
    if (g.refused && g.refused.length) {
      console.warn(`${label}: refused for this role:`, g.refused.join(', '));
      refused = g.refused.slice();
      try { event.sender.send('hub:restore-refused', g.refused.slice()); } catch (_) { /* window gone */ }
    }
    // The people and the recovery code ask for an owner's PIN of the book being replaced; the window asked for it first.
    const people = PrinterPermission.restorePeople(parsed, disk, { proven: wanted === 'copy' && takeOwnerProof() });
    parsed = people.store;
    peopleKept = people.kept;
  } catch (e) { console.error(`${label}: role guard failed:`, e && e.message); return null; }
  // Decrypting the backup and sealing it again are both keychain work. Explain once first.
  await maybeShowKeychainExplanation(BrowserWindow.fromWebContents(event.sender));
  // The book being replaced is copied to Backups first, inside the same write slot as the restore,
  // so the copy is exactly what it replaces; a copy that cannot be written stops the restore.
  let keptAs = null;
  let r;
  try {
    r = await restoreSnapshotToDisk(parsed, { beforeReplace: (book) => { keptAs = writePreRestoreCopy(book); } });
  } catch (e) { why.code = 'no_copy'; console.error(`${label}: no copy of the current book could be kept, so nothing was restored:`, e && e.message); return null; }
  if (!r.ok) { console.error(`${label}:`, r.error); return null; }
  machineSecrets.forget();          // a printer's key may have changed with it
  peopleProvenAt = 0;               // that PIN was the replaced book's
  _diskStoreVersion = typeof r.masked.version === 'number' ? r.masked.version : _diskStoreVersion;
  // `__refused` travels with the book (normalizeStoreSnapshot drops keys it
  // does not know), so the window can skip "Restore successful" over a
  // restore that put parts back as they were (correctness review of #2609).
  // `__reenter`: secrets the restore could not carry forward and left empty,
  // named by area (and machine) for the window's "set these again" line.
  // Never a value (lib/secret-names.js).
  const extra = {};
  if (refused.length) extra.__refused = refused;
  if (Array.isArray(r.reenter) && r.reenter.length) extra.__reenter = r.reenter;
  if (keptAs) extra.__keptAs = keptAs;
  if (peopleKept) extra.__peopleKept = true;
  return JSON.stringify(Object.keys(extra).length ? Object.assign({}, r.masked, extra) : r.masked);
}

// What a backup holds, counted before it replaces the book (lib/book-summary.js): the lists'
// lengths only, so nothing is decrypted.
/** What a copy holds, counted, whose cloud shop it is, and in the same shop what the next sync undoes (lib/book-summary.js).
 *  `unsent`: the window's list of what this computer hasn't sent. */
function copySummary(copy, unsent) {
  let now = null;
  try { now = readStoreDecryptedFromDisk(); } catch (e) { now = null; }
  return Object.assign(require('./lib/book-summary.js').forRestore(copy, now, unsent), { asksOwner: PrinterPermission.restorePeople(copy, now).asks });
}

ipcMain.handle('hub:backup-summary', async (_e, backupPath, unsent) => {
  const safe = path.join(backupsDir(), path.basename(String(backupPath || '')));
  if (!fs.existsSync(safe)) return null;
  try { return copySummary(safeJsonParse(await fs.promises.readFile(safe, 'utf8')), unsent); }
  catch (e) { return null; }
});

// A restore point, counted the same way before it replaces the book.
ipcMain.handle('hub:restore-point-summary', async (_e, filename, unsent) => {
  const safe = path.join(restorePointsDir(), path.basename(String(filename || '')));
  if (!fs.existsSync(safe)) return null;
  try { return copySummary(safeJsonParse(await fs.promises.readFile(safe, 'utf8')), unsent); }
  catch (e) { return null; }
});

// A book the WINDOW holds (an import, a Khayt Cloud copy or snapshot) is restored here, in main's
// write chain, exactly as a backup is: the role guard, the current book kept in Backups first, then
// the write (#3078 review: these used to replace the book in the window and save it from there).
// → { ok: true, json } | { ok: false, code: 'no_copy' | 'refused' }.
ipcMain.handle('hub:restore-snapshot', async (event, snapshot, people) => {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return { ok: false, code: 'refused' };
  const why = {};
  const json = await restoreSnapshotForWindow(snapshot, event, 'hub:restore-snapshot', { why, people });
  return json ? { ok: true, json } : { ok: false, code: why.code || 'refused' };
});

ipcMain.handle('hub:restore-backup', async (event, backupPath, people) => {
  const safe = path.join(backupsDir(), path.basename(String(backupPath || '')));
  if (!fs.existsSync(safe)) return null;
  try {
    const parsed = safeJsonParse(await fs.promises.readFile(safe, 'utf8'));
    return await restoreSnapshotForWindow(parsed, event, 'hub:restore-backup', { people });
  } catch (e) {
    console.error('hub:restore-backup error:', e);
    return null;
  }
});
ipcMain.handle('hub:reveal-order-photos-folder', async () => shell.openPath(orderPhotosDir()));
ipcMain.handle('hub:reveal-backups-folder', async () => shell.openPath(backupsDir()));

// --- Named restore points (disaster recovery) ---
// Stored in a separate folder from the dated auto-backups so they are never
// auto-pruned; each carries a user label. Encrypted on disk like backups.
const restorePointsDir = () => ensureDir('restore-points');
const sanitizeRpLabel = (s) => String(s || 'Restore point').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60) || 'Restore point';

ipcMain.handle('hub:create-restore-point', async (_e, { json, label } = {}) => {
  if (!json || typeof json !== 'string' || json.length > MAX_STORE_BYTES) return { ok: false, error: 'Invalid data' };
  let parsed;
  try { parsed = safeJsonParse(json); } catch (e) { return { ok: false, error: 'Invalid JSON' }; }
  parsed = guardedSnapshot(parsed);
  if (!parsed) return { ok: false, error: 'Invalid data' };
  const safeLabel = sanitizeRpLabel(label);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `${stamp}__${safeLabel.replace(/\s+/g, '_')}.json`;
  // A whole copy of the book: only this user may read it (lib/private-file.js, as the book is 0600).
  writePrivateSync(fs, path.join(restorePointsDir(), filename), JSON.stringify(encryptForDisk(parsed)));
  // Keep the most recent 50 restore points.
  const all = (await fs.promises.readdir(restorePointsDir())).filter(f => f.endsWith('.json')).sort();
  for (const f of all.slice(0, Math.max(0, all.length - 50))) {
    await fs.promises.unlink(path.join(restorePointsDir(), f)).catch(() => {});
  }
  return { ok: true, filename, label: safeLabel };
});

ipcMain.handle('hub:list-restore-points', async () => {
  const dir = restorePointsDir();
  const files = (await fs.promises.readdir(dir)).filter(f => f.endsWith('.json')).sort().reverse();
  return Promise.all(files.map(async (f) => {
    const stat = await fs.promises.stat(path.join(dir, f));
    const label = (f.replace(/\.json$/, '').split('__')[1] || 'Restore point').replace(/_/g, ' ');
    return { filename: f, label, mtime: stat.mtimeMs };
  }));
});

ipcMain.handle('hub:read-restore-point', async (event, filename, people) => {
  const safe = path.join(restorePointsDir(), path.basename(String(filename || '')));
  if (!fs.existsSync(safe)) return null;
  try {
    const parsed = safeJsonParse(await fs.promises.readFile(safe, 'utf8'));
    // Only ever called to restore it (renderer/settings.js openRestorePointsModal).
    return await restoreSnapshotForWindow(parsed, event, 'hub:read-restore-point', { people });
  } catch (e) { console.error('hub:read-restore-point error:', e); return null; }
});

ipcMain.handle('hub:delete-restore-point', async (_e, filename) => {
  const safe = path.join(restorePointsDir(), path.basename(String(filename || '')));
  // The third of these delete handlers. hub:delete-vault-file and hub:printlib-delete were
  // fixed to report the truth; this one still swallowed the error and always claimed
  // success, so a locked file on Windows silently stayed while the list re-rendered.
  try {
    await fs.promises.unlink(safe);
  } catch (e) {
    if (!e || e.code !== 'ENOENT') {   // already gone is the desired end state
      console.error('hub:delete-restore-point:', e);
      return { ok: false, error: String((e && e.message) || e) };
    }
  }
  return { ok: true };
});

// --- Receipt file picker (Feature 5) ---
ipcMain.handle('hub:pick-file', async (event, opts = {}) => {
  const wc = event.sender;
  const win = BrowserWindow.fromWebContents(wc);
  const filters = opts.filters || [{ name: 'All Files', extensions: ['*'] }];
  const result = await dialog.showOpenDialog(win, { filters, properties: ['openFile'] });
  if (result.canceled || !result.filePaths.length) return null;
  notePickedFile(result.filePaths[0]);
  return result.filePaths[0];
});

// --- An expense's receipt, kept in the app's own folder ---
// A receipt used to be filed as the path it was picked from, and hub:open-file
// only opens what is under userData or temp — so the 📎 on an expense never
// opened a receipt picked from Downloads or Desktop, and the path carried this
// computer's user folder into the book on every device. It is copied in
// instead and filed RELATIVE to userData (`receipts/<id>.pdf`); hub:open-file
// resolves that. Only a picture or a PDF, the receipt pickers' own filter.
// The same folder the phone's receipts land in (receiptsDir, above).
const RECEIPT_MAX_BYTES = 64 * 1024 * 1024;
async function fileReceiptCopy(src) {
  const r = SafeFilePath.realFileWithin(src, { exts: SafeFilePath.RECEIPT_EXTS, fs, path });
  if (!r.ok) return null;
  const st = await fs.promises.stat(r.real);
  if (st.size > RECEIPT_MAX_BYTES) return null;
  const ext = path.extname(r.real).slice(1).toLowerCase();
  const name = `receipt-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  await fs.promises.copyFile(r.real, path.join(receiptsDir(), name), fs.constants.COPYFILE_EXCL);
  return `receipts/${name}`;
}

ipcMain.handle('hub:pick-receipt', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    filters: [{ name: 'Images/PDF', extensions: SafeFilePath.RECEIPT_EXTS.slice() }],
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths.length) return null;
  try {
    const stored = await fileReceiptCopy(result.filePaths[0]);
    return stored ? { ok: true, path: stored } : { ok: false, error: 'unsupported' };
  } catch (e) {
    console.error('hub:pick-receipt:', e);
    return { ok: false, error: String((e && e.message) || e) };
  }
});

// --- Add from receipt: the QR code on a photo, screenshot or PDF of a Saudi
//     tax invoice. Finding the code is lib/receipt-qr-image.js; what it says is
//     lib/zatca-qr.js, in the renderer, where the person checks it. Returns
//     { ok, path, code } or { ok:false, path, reason } — 'none_found' or
//     'unreadable'. The path comes back either way: the picture is the
//     receipt, and the form attaches it. ---
ipcMain.handle('hub:read-receipt-qr', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  // A PDF is drawn through the system's thumbnailer, which Linux does not have.
  const pdf = process.platform === 'darwin' || process.platform === 'win32';
  const result = await dialog.showOpenDialog(win, {
    filters: [{ name: 'Receipt', extensions: ['jpg', 'jpeg', 'png'].concat(pdf ? ['pdf'] : []) }],
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const filePath = result.filePaths[0];
  try {
    const Find = require('./lib/receipt-qr-image.js');
    const jsQR = require('jsqr');
    const { nativeImage } = require('electron');
    let img;
    if (/\.pdf$/i.test(filePath)) {
      if (!pdf) return { ok: false, path: filePath, reason: 'unreadable' };
      // The first page, large enough for a receipt's code to have modules
      // several pixels wide.
      img = await nativeImage.createThumbnailFromPath(filePath, { width: 2400, height: 2400 });
    } else {
      const st = await fs.promises.stat(filePath);
      if (!st.isFile() || st.size > 64 * 1024 * 1024) return { ok: false, path: filePath, reason: 'unreadable' };
      img = nativeImage.createFromBuffer(await fs.promises.readFile(filePath));
    }
    if (!img || img.isEmpty()) return { ok: false, path: filePath, reason: 'unreadable' };
    const size = img.getSize();
    const edges = Find.edgesToTry(size.width, size.height);
    if (!edges.length) return { ok: false, path: filePath, reason: 'unreadable' };
    for (const edge of edges) {
      const scaled = edge
        ? img.resize(size.width >= size.height ? { width: edge, quality: 'best' } : { height: edge, quality: 'best' })
        : img;
      const s = scaled.getSize();
      const code = Find.findCode(Find.bgraToRgba(scaled.toBitmap()), s.width, s.height, jsQR);
      // The picture is the receipt the expense is filed with: kept in the
      // app's folder, as hub:pick-receipt keeps one (null if it cannot be).
      if (code) return { ok: true, path: await fileReceiptCopy(filePath).catch(() => null), code };
    }
    return { ok: false, path: filePath, reason: 'none_found' };
  } catch (e) {
    console.error('hub:read-receipt-qr:', e);
    return { ok: false, path: filePath, reason: 'unreadable' };
  }
});

// --- Slice a model with the user's INSTALLED slicer and return its own time +
//     filament estimate (accurate quoting). We never bundle a slicer engine
//     (keeps the license clean); we shell out to one the user installed and parse
//     its G-code summary via lib/gcode-parse. spawn(shell:false) — no injection. ---

// Slice a model with the user's installed slicer. Returns { ok, gcodePath, outDir,
// meta, error } WITHOUT cleaning up outDir — the caller decides (parse only, or
// also upload to a printer, then remove outDir).
// Is this path allowed to be launched as a slicer?
//
// THE ANSWER LIVES IN lib/slicers.js, and this used to answer it a second time.
//
// The slicer path and its argument template both come from settings.slicers[],
// which can arrive in a restored backup or a cloud sync. A poisoned entry must
// not become arbitrary code execution the moment somebody clicks Slice, Test or
// Open in slicer. `spawn` runs shell:false, which stops metacharacter injection
// into a shell and does nothing about the binary itself.
//
// What stood here was a DENYLIST of interpreter names — bash, python, node, and
// thirty more. `lib/slicers.js` replaced it with a positive allowlist and wrote
// down why: a denylist cannot be complete. find, awk, gawk, xargs, gdb, make,
// tclsh, lua, busybox, git and expect each run an arbitrary command from their
// own arguments and not one of them is a shell. GTFOBins is the catalogue and it
// does not fit in a Set.
//
// That module, its reasoning and its tests all shipped. Nothing ever called it:
// all three call sites here kept the denylist, so every one of the binaries
// above was accepted as a slicer for as long as it existed. Measured, not
// assumed — the denylist said yes to all ten.
const { isAllowedSlicerBinary, sliceArgv, sliceFailure, sliceFailureReason, slicerFamily, slicerDisplayName, usesDefaultArgs } = require('./lib/slicers');
const slicerPresets = require('./lib/slicer-presets');

/**
 * Presets for a model with no settings of its own, sliced by an Orca/Bambu fork with the
 * arguments Khayt chose (#1778): the printer the shop last used in that slicer, a process and a
 * filament it accepts, flattened and written into the slice's own temp folder. Returns
 * { presets } or { error } — never throws; a slice without presets is still attempted.
 */
function bareModelPresets(slicerPath, args, modelPath, outDir, jobPrinter, heads, headFacts, material, more) {
  // "Never throws" is a promise runSlice relies on: it already made outDir, and a throw
  // here skipped the cleanup and left the temp folder behind.
  try { return bareModelPresetsUnsafe(slicerPath, args, modelPath, outDir, jobPrinter, heads, headFacts, material, more); }
  catch (e) {
    const error = `Could not read the slicer's settings (${String((e && e.message) || e).slice(0, 120)}).`;
    return { stop: true, error };
  }
}

/**
 * What lib/head-map.js forSlice reads from a 3MF: its own model_settings.config
 * (null when none), whether a model is painted head by head (its filament
 * numbers live in its triangles; one that cannot be read counts as painted,
 * so it is never moved), and the objects its build places. Streamed, so a
 * 400 MB model is searched without being held (lib/zip-read.js).
 */
async function readHeadFacts(modelPath) {
  if (!/\.3mf$/i.test(String(modelPath || ''))) return { settingsXml: null, painted: false, objectIds: ['1'] };
  const ZipRead = require('./lib/zip-read');
  const SlicerProject = require('./lib/slicer-project.js');
  const { sameMember } = require('./lib/main/orca-project.js');
  const buf = await fs.promises.readFile(modelPath);
  const entries = ZipRead.listEntries(buf);
  const text = (name) => {
    const e = entries.find((x) => x && sameMember(x.name, name));
    if (!e || e.size > 8 * 1024 * 1024) return null;
    const raw = ZipRead.readEntry(buf, e);
    return raw ? raw.toString('utf8') : null;
  };
  let painted = false;
  for (const e of entries) {
    if (!/\.model$/i.test(e.name)) continue;
    const hit = await ZipRead.entryContainsAsync(buf, e, ['paint_color', 'mmu_segmentation']);
    if (hit !== false) { painted = true; break; }
  }
  return { settingsXml: text(SlicerProject.MODEL_SETTINGS_MEMBER), painted, objectIds: SlicerProject.buildObjectIds(text('3D/3dmodel.model')) };
}

function bareModelPresetsUnsafe(slicerPath, args, modelPath, outDir, jobPrinter, heads, headFacts, material, { send, byHand } = {}) {
  // The choice sheet's question (hub:slice-plan): what WOULD be sliced, and on
  // which heads. A slicer or project Khayt does not write the settings for
  // is sliced as it is: the sheet says so and maps no heads.
  const planOnly = !!(heads && heads.planOnly);
  const job = jobPrinter && typeof jobPrinter === 'object' ? jobPrinter : { name: jobPrinter };
  if (slicerFamily(slicerPath) !== 'orca' || !usesDefaultArgs(args, slicerPath)) return planOnly ? { planOnly: true, asIs: true } : {};
  let entries = null;
  // A project's own settings, to tell one the slicer will refuse
  // (lib/slicer-presets.js foreignProject): a BambuStudio project for a U1
  // with an H2D process. As the Mac's SlicerRun reads it.
  let projectConfig = null;
  if (/\.3mf$/i.test(modelPath)) {
    try {
      const buf = fs.readFileSync(modelPath);
      const listed = require('./lib/zip-read').listEntries(buf);
      entries = listed.map((e) => e.name);
      projectConfig = require('./lib/main/orca-project.js').readProjectConfig(buf, listed);
    } catch (_) { entries = null; projectConfig = null; }
  }
  const foreign = slicerPresets.foreignProject(projectConfig);
  if (!slicerPresets.needsPresets(modelPath, entries, projectConfig)) return planOnly ? { planOnly: true, asIs: true } : {};
  const io = {
    readText: (p) => fs.readFileSync(p, 'utf8'),
    listDir: (p) => fs.readdirSync(p),
    isFile: (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } },
    join: path.join,
  };
  const roots = slicerPresets.presetRoots(slicerPath, { platform: process.platform, home: require('os').homedir(), env: process.env })
    .find((r) => { try { return fs.statSync(r.dir).isDirectory(); } catch (_) { return false; } });
  if (!roots) {
    const lost = { key: 'slicer.no_profiles', error: 'Khayt can\'t find your slicer\'s settings. Open the slicer once and pick your printer.' };
    return planOnly ? { planOnly: true, presetError: lost } : Object.assign({ stop: true }, lost);
  }
  let conf = '';
  try { conf = fs.readFileSync(roots.confFile, 'utf8'); } catch (_) { /* no config yet */ }
  const presetRoots = { conf, user: roots.user, system: roots.system, bundled: roots.bundled };
  // WHICH printer (lib/slicer-presets.js printerFor): the job's machine, then
  // the project's own printer, then the one last used in the slicer. A U1
  // project is no longer sliced for whatever was picked there last.
  const pick = slicerPresets.printerFor(io, presetRoots, Object.assign({ jobPrinter: job.name, projectConfig },
    job.size ? { nozzle: job.size } : {}, job.stop === 'disagree' ? { nozzleDiffers: job.sizes } : {}));
  if (planOnly) {
    // The sheet (Figma 143:151): the printer and the rule that chose it, the
    // process, and each filament's proposed head. Nothing is written.
    const SlicerProject = require('./lib/slicer-project.js');
    const plan = SlicerProject.plan(modelPath, entries, foreign === true);
    const hf = headFacts || { settingsXml: null, painted: false, objectIds: ['1'] };
    const proposal = heads.loaded && heads.loaded.length
      ? require('./lib/head-map').proposal({ plan, projectConfig, settingsXml: hf.settingsXml, painted: hf.painted,
          loaded: heads.loaded, count: heads.count, material: heads.material, substitutes: heads.substitutes })
      : null;
    // Nobody names the material: asked before the sheet, so that its answer is on it.
    if (pick.ok !== false && proposal && proposal.unsaid.length) return { planOnly: true, plan, proposal, painted: !!hf.painted, names: null, presetError: askMaterial(proposal.unsaid) };
    // Without heads, what it will be sliced with is known here already: named on the sheet, or refused.
    const need = proposal ? null : require('./lib/head-map').needWithoutHeads({ plan, projectConfig, settingsXml: hf.settingsXml, painted: hf.painted, material: heads.material, byHand: handNames(byHand) });
    if (!proposal && !need && pick.ok !== false) return { planOnly: true, plan, proposal, painted: !!hf.painted, names: null, presetError: askMaterial([]) };
    const r = pick.ok === false ? pick : slicerPresets.choosePresets(io, presetRoots, Object.assign({}, pick.machine ? { machine: pick.machine } : {}, need ? { filaments: need } : {}));
    return { planOnly: true, plan, proposal, painted: !!hf.painted,
      forPrinter: r.ok ? printerNames(r.machine.name) : [],
      names: r.ok ? Object.assign({ machine: r.machine.name, process: r.process.name, printerFrom: pick.source }, proposal ? {} : { filament: r.filament.name }) : null,
      presetError: r.ok ? null : Object.assign({ error: r.error, key: r.key || null, params: r.params || {} }, questionOf(r)) };
  }
  // Named and not found, or with a nozzle nobody knows: no slice, and never for the printer used last.
  if (pick.ok === false) return Object.assign({ error: pick.error, code: pick.code, key: pick.key, params: pick.params, stop: true }, questionOf(pick));
  // EACH FILAMENT ON A HEAD THAT HOLDS IT (P0, Nov 29; the Mac's
  // SlicerRun.sliceInput). Where Khayt writes the settings, for a printer with
  // heads: the filaments put on the heads that hold them, one preset per head,
  // the objects moved with them; when no head can take them, nothing is sliced.
  let heady = null;
  if (heads) {
    const SlicerProject = require('./lib/slicer-project.js');
    const plan = SlicerProject.plan(modelPath, entries, foreign === true);
    const hf = headFacts || { settingsXml: null, painted: false, objectIds: ['1'] };
    const baseSettings = hf.settingsXml || SlicerProject.modelSettingsXml(plan === 'stl' ? ['1'] : hf.objectIds);
    // `chosen`: the shop's own heads on the choice sheet, for this send;
    // `substitutes`: the job's saved ones ("Use for this job too").
    heady = require('./lib/head-map').forSlice({ plan, projectConfig, settingsXml: hf.settingsXml, baseSettings,
      painted: hf.painted, loaded: heads.loaded, count: heads.count, material: heads.material,
      chosen: heads.chosen, substitutes: heads.substitutes, byHand: handNames(byHand) });
    if (heady && heady.ask === 'material') return Object.assign({ stop: true }, askMaterial(heady.heads));
    if (heady && !heady.ok) return { stop: true, verdict: heady.verdict, error: 'The printer\'s heads cannot take this job.' };
  }
  // No heads reported: the job's or the project's own material decides, by the same rule.
  const need = heady ? heady.want.filaments : require('./lib/head-map').needWithoutHeads(Object.assign({ plan: require('./lib/slicer-project.js').plan(modelPath, entries, foreign === true), projectConfig, material, byHand: handNames(byHand) }, headFacts || {}));
  // Nobody names the material. A send asks; a quote goes by the slicer's own choice and says which it was.
  if (!need && send) return Object.assign({ stop: true }, askMaterial([]));
  const want = Object.assign({}, pick.machine ? { machine: pick.machine } : {}, need ? { filaments: need } : {});
  const r = slicerPresets.choosePresets(io, presetRoots, Object.keys(want).length ? want : undefined);
  // No profile that fits is no slice: the slicer's own defaults are for no printer the shop has.
  if (!r.ok) return Object.assign({ error: r.error, code: r.code, key: r.key, params: r.params, stop: true }, questionOf(r));
  // Another material's settings, chosen by hand: only with the person's yes to exactly that.
  // And never one the send checks would stop: what the head holds is asked again here, right before the slice.
  const unsure = (need || []).map((n, slot) => {
    if (!n || !n.byHand) return null;
    const type = [].concat((r.filaments[slot] || {}).filament_type)[0] || 'PLA';
    return (slicerPresets.handChoiceDiffers(n.type, type) && !slicerPresets.yesFor(byHand[slot].sure, n.type, type)) || slicerPresets.headHolds(type, heads && heads.reported, slot) ? { slot, material: n.type } : null;
  }).filter(Boolean);
  if (unsure.length) {
    const params = { material: unsure[0].material, printer: r.machine.name };
    return Object.assign({ stop: true, key: 'slicer.no_material_profile', params, error: `The slicer has no ${params.material} profile that fits "${params.printer}".` }, questionOf({ code: 'material-missing', missing: unsure, params }));
  }
  // The plate the slicer's own window would take, named in the project: without one its command line takes
  // the "Cool Plate" (Dec 24: a U1 with PETG got no bed heat). Every filament that goes in is checked.
  const plate = slicerPresets.plateFor(r.machine, slicerPresets.modelOf(io, presetRoots, r.machine));
  const cold = (heady && r.filaments ? r.filaments : [r.filament]).find((f) => slicerPresets.bedStaysCold(f, plate));
  if (cold) {
    return { stop: true, key: 'slicer.bed_cold', params: { plate, filament: cold.name },
      error: `Khayt didn't slice this. With the plate "${plate}", the settings for "${cold.name}" leave the bed cold, and this material needs a warm one.` };
  }
  // The flattened presets, for the PROJECT the model becomes (runSlice). They
  // are never handed to the slicer by flag: Snapmaker Orca 2.4.1 segfaults on
  // --load-settings / --load-filaments (#2731, lib/slicer-project.js).
  return { plate, flat: { machine: r.machine, process: r.process, filament: heady ? (r.filaments || [r.filament]) : r.filament },
           colours: heady ? heady.colours : null, modelSettings: heady ? heady.modelSettings : null, entries, foreign,
           substituted: heady && Array.isArray(heady.substituted) ? heady.substituted : [],
           names: { machine: r.machine.name, process: r.process.name, filament: r.filament.name, printerFrom: pick.source,
             byHand: (need || []).map((n) => n && n.byHand).filter(Boolean), assumed: need ? '' : String([].concat(r.filament.filament_type || '')[0] || 'PLA') } };

  /** What a person can answer to a refusal (Figma 438:169): the nozzle, the material, or a preset by hand. */
  function questionOf(x) {
    if (x.ask === 'nozzle') return { ask: 'nozzle', sizes: x.sizes, forPrinter: printerNames(x.params && x.params.printer) };
    if (x.code !== 'material-missing' || !Array.isArray(x.missing)) return {};
    return { ask: 'filament', lists: slicerPresets.handLists(slicerPresets.filamentChoices(io, presetRoots, x.params.printer), x.missing, heads && heads.reported), forPrinter: printerNames(x.params.printer) };
  }
  /** The printer a question is about, by its preset's name and its model's: a Bambu Lab is refused before it is asked (bambuStop). */
  function printerNames(name) {
    const m = name ? slicerPresets.resolve(io, presetRoots, 'machine', name) : null;
    return [name, m && m.printer_model].filter((n) => typeof n === 'string' && n);
  }
  /** `on`: the heads nobody knows the material of; [] for a printer that reports none. */
  function askMaterial(on) {
    const params = { printer: job.name || 'printer', heads: on.map((h) => h + 1).join(', ') };
    const machineName = pick.machine || slicerPresets.lastUsed(slicerPresets.parseAppConfig(conf)).machine;
    const materials = machineName ? slicerPresets.materialsOf(slicerPresets.filamentChoices(io, presetRoots, machineName)) : [];
    return { key: on.length ? 'slicer.material_unsaid' : 'slicer.material_unsaid_any', params, ask: 'material', askHeads: on, materials, forPrinter: printerNames(machineName),
      error: `Khayt didn't slice this. "${params.printer}" doesn't say which material is loaded${on.length ? ` (head ${params.heads})` : ''}, and the job doesn't name one.` };
  }
}
/** The pair of materials a yes was shown for, or null. */
const cleanYes = (y) => (y && typeof y === 'object' && typeof y.job === 'string' && typeof y.chosen === 'string' ? { job: y.job.slice(0, 200), chosen: y.chosen.slice(0, 200) } : null);
/** What a person said is on a head that doesn't say it itself, kept to its shape: { slot: material }. */
const cleanSaidHeads = (said) => require('./lib/head-map').cleanSaid(said, knownMaterial);
/** The presets chosen by hand, from the window, kept to their shape: { slot: { name, sure: { job, chosen } } }. */
function cleanByHand(byHand) {
  if (!byHand || typeof byHand !== 'object' || Array.isArray(byHand)) return undefined;
  const out = {};
  for (const k of Object.keys(byHand).slice(0, 32)) {
    const slot = Number(k), x = byHand[k];
    if (Number.isInteger(slot) && slot >= 0 && slot < 64 && x && typeof x.name === 'string' && x.name.trim()) out[slot] = { name: x.name.slice(0, 200), sure: cleanYes(x.sure) };
  }
  return Object.keys(out).length ? out : undefined;
}
const handNames = (byHand) => (byHand ? Object.fromEntries(Object.entries(byHand).map(([slot, x]) => [slot, x.name])) : undefined);
/** A question about the nozzle, with what Klipper's own settings say beside it: a hint, never the answer. */
async function withNozzleHint(r, machine) {
  const q = r && (r.ask ? r : r.presetError);
  if (!q || q.ask !== 'nozzle' || !machine.printerApi || machine.printerApi.type !== 'moonraker') return r;
  try { q.hint = moonraker.configNozzle(await moonrakerRead(machine, moonraker.CONFIG_NOZZLE, 5000)); } catch (_) { /* no hint */ }
  return r;
}

/**
 * What the slicer is given for a model that needed presets: a project 3MF
 * with them inside (lib/main/orca-project.js), never preset flags. A model
 * that needed none is sliced as it is.
 */
function sliceTarget(bare, modelPath, outDir) {
  const SlicerProject = require('./lib/slicer-project.js');
  const OrcaProject = require('./lib/main/orca-project.js');
  // FIRST, for every 3MF: what its own settings would RUN (post_process) taken out, so no
  // command-line slice runs a downloaded project's commands (security review, Dec 2;
  // lib/slicer-project.js withoutExecuted). Khayt's own settings, from the shop's presets, are
  // written after this and kept.
  const safe = OrcaProject.withoutExecutedKeys({ modelPath, outPath: path.join(outDir, 'khayt-model.3mf') });
  if (!safe.ok) return safe;
  modelPath = safe.path;
  if (!bare || !bare.flat) return { ok: true, path: modelPath };
  // 'replace-config': a foreign project (bare.foreign) has its own settings
  // swapped for the slicer's presets for its printer; 'add-config': a 3MF with
  // none gets them. Both through addProjectConfig, which writes exactly one.
  const kind = SlicerProject.plan(modelPath, bare.entries, bare.foreign === true);
  if (kind === 'as-is') return { ok: true, path: modelPath };
  if (kind === 'unsupported') return { ok: false, error: 'Khayt can slice an STL or a 3MF with this slicer. Open this file in the slicer itself.' };
  const settingsJson = slicerPresets.projectSettingsJson(bare.flat.machine, bare.flat.process, bare.flat.filament,
    Object.assign({ plate: bare.plate }, bare.colours ? { colours: bare.colours } : {}));
  const outPath = path.join(outDir, 'khayt-project.3mf');
  const modelSettings = bare.modelSettings || undefined;   // the objects on their heads (lib/head-map.js forSlice)
  if (kind === 'stl') return OrcaProject.buildStlProject({ stlPath: modelPath, outPath, settingsJson, machine: bare.flat.machine, modelSettings });
  if (kind === 'add-config' || kind === 'replace-config') return OrcaProject.addProjectConfig({ modelPath, outPath, settingsJson, modelSettings });
  return { ok: false, error: 'Khayt can slice an STL or a 3MF with this slicer. Open this file in the slicer itself.' };
}

/**
 * The printer preset a job's machine names, for printerFor's first choice:
 * its model, which Edit printer offers from the slicer's own printer list
 * (hub:orca-printers). A model the slicer has no preset by is no slice.
 */
function jobPrinterOf(machine, seen) {
  const m = machine && typeof machine === 'object' ? machine : null;
  const n = m && (m.printerModel || m.printerModelName);
  if (typeof n !== 'string' || !n.trim()) return undefined;
  // And its nozzle, as far as Khayt knows it (lib/slicer-presets.js nozzleSize).
  return Object.assign({ name: n.trim() }, slicerPresets.nozzleSize({ reported: seen && seen.nozzleMm, name: n, stored: m.nozzleDiameter,
    stated: require('./lib/machine-edit.js').nozzleStated(m) }));
}

/** PrusaSlicer or its kin, given a model with no Prusa settings, and none in the shop's own arguments. */
function prusaBareDefaults(p, slicerPath, args) {
  if (slicerFamily(slicerPath) !== 'prusa' || /--load(?![A-Za-z0-9_])/.test(String(args || ''))) return false;
  return !/\.3mf$/i.test(p) || !require('./lib/zip-read').listEntries(fs.readFileSync(p)).some((e) => /(^|\/)Metadata\/Slic3r_PE\.config$/i.test(e.name));
}

/** Why this isn't sliced for a Bambu Lab printer (lib/slicer-project.js): null, 'model', 'project' (bambuSliceStop) or 'lists' (studioListsShort). */
function bambuStop(modelPath, slicerPath, args, bare, jobPrinter) {
  const SlicerProject = require('./lib/slicer-project.js');
  const m = (bare && bare.flat && bare.flat.machine) || {};
  // No printer named: the project's or the slicer's last one, also while there is still a question to ask about it.
  const asked = bare ? [].concat(bare.forPrinter || [], (bare.presetError && bare.presetError.forPrinter) || [], (bare.names && bare.names.machine) || []) : [];
  const q = { slicerPath, args, printers: [m.name, m.printer_model, jobPrinter && jobPrinter.name ? jobPrinter.name : jobPrinter, ...asked], needsSettings: true, application: '' };
  const short = (projectConfig) => SlicerProject.studioListsShort({ slicerPath, projectConfig });
  if (!SlicerProject.bambuSliceStop(q)) {   // no Bambu, not Bambu Studio, or arguments that load the shop's own settings
    if (!SlicerProject.isStudio(slicerPath)) return null;
    // Settings Khayt can't read, Bambu Studio may (a very large file): nobody can say what its lists hold.
    try {
      const { config, listed } = projectConfigOf(modelPath);
      if (!config && /\.3mf$/i.test(modelPath) && (!listed.length || listed.some((e) => /(^|\/)Metadata\/project_settings\.config$/i.test(e.name)))) return 'model';
      return short(config) ? 'lists' : null;
    } catch (_) { return 'model'; }
  }
  let lists = false;
  if (/\.3mf$/i.test(modelPath)) try {
    const ZipRead = require('./lib/zip-read');
    const buf = fs.readFileSync(modelPath);
    const listed = ZipRead.listEntries(buf);
    const config = require('./lib/main/orca-project.js').readProjectConfig(buf, listed);
    q.needsSettings = !config || slicerPresets.needsPresets(modelPath, listed.map((e) => e.name), config);
    lists = short(config);
    const model = listed.find((e) => /^\/?3D\/3dmodel\.model$/i.test(e.name));
    if (!q.needsSettings && model) q.application = (/<metadata\s+name="Application"[^>]*>([^<]*)</.exec(ZipRead.readEntry(buf, model).subarray(0, 65536).toString('utf8')) || [])[1] || '';
  } catch (_) { q.needsSettings = true; }   // not read: nobody knows whose settings it has
  return SlicerProject.bambuSliceStop(q) || (lists ? 'lists' : null);
}

/** bambuStop's answer as a refusal, with the file to convert when that helps. */
function bambuRefusal(why, modelPath) {
  if (why === 'lists') return { ok: false, error: 'This project is missing filament settings that Bambu Studio needs here, so its weight and time could be wrong. Open it once in Bambu Studio, save it and slice it again.', said: [{ key: 'slicer.bambu_lists' }] };
  return why === 'project'
    ? { ok: false, error: 'Bambu Studio would ignore this project\'s settings, because another program saved it. Open it in Bambu Studio, choose your printer and slice it there.', said: [{ key: 'slicer.bambu_project' }], convert: { path: modelPath, name: path.basename(modelPath) } }
    : { ok: false, error: 'Khayt can\'t slice this model with Bambu Studio or for a Bambu Lab printer. Slice it in Bambu Studio.', said: [{ key: 'slicer.bambu_model' }] };
}

/** The settings of a project on disk ({ config, listed }): config null when it has none, or isn't a project. */
function projectConfigOf(p) {
  if (!/\.3mf$/i.test(p)) return { config: null, listed: [] };
  const buf = fs.readFileSync(p), listed = require('./lib/zip-read').listEntries(buf);
  return { config: require('./lib/main/orca-project.js').readProjectConfig(buf, listed), listed };
}

/** What is wrong with the start code of the project the slicer is about to get (lib/slicer-project.js startCodeProblem). */
function projectStartCode(p, slicerPath, args) {
  const family = slicerFamily(slicerPath);
  if (!/\.3mf$/i.test(p) || (family !== 'orca' && family !== 'prusa')) return null;
  const { config, listed } = projectConfigOf(p);
  // PrusaSlicer passes over a Bambu or Orca project's settings and slices the shape with its bare
  // defaults: "G28" for a start, whatever the printer. Only with settings the shop loads itself.
  if (family === 'prusa') {
    return config && !listed.some((e) => /(^|\/)Metadata\/Slic3r_PE\.config$/i.test(e.name)) && !/--load(?![A-Za-z0-9_])/.test(String(args || '')) ? 'missing' : null;
  }
  return require('./lib/slicer-project.js').startCodeProblem(config);
}

/** Which objects of the project are not in its finished slice (lib/slicer-project.js objectsLeftOut). */
function objectsMissing(projectPath, gcode, gcodePath) {
  if (!/\.3mf$/i.test(projectPath)) return { left: 0, names: [], unsure: false };
  const ZipRead = require('./lib/zip-read');
  try {
    const buf = fs.readFileSync(projectPath);
    const listed = ZipRead.listEntries(buf);
    const text = (re) => { const e = listed.find((x) => re.test(x.name)); return e ? ZipRead.readEntry(buf, e).toString('utf8') : ''; };
    const model = text(/(^|\/)3D\/3dmodel\.model$/i);
    return require('./lib/slicer-project.js').objectsLeftOut({ gcode, modelSettings: text(/(^|\/)Metadata\/model_settings\.config$/i),
      build: model.slice(Math.max(0, model.lastIndexOf('<build'))), plate: Number((/plate_(\d+)\.gcode$/i.exec(gcodePath) || [])[1] || 1) });
  } catch (_) { return { left: 0, names: [], unsure: true }; }   // not read: no reason to refuse, but it is said
}

const SLICE_TIMEOUT_MS = 180000;
/** The material as a slicer needs it: a name of Khayt's own catalogue that says no type gets the catalogue's (lib/filament-catalog.js). */
let filamentCatalogue;
function knownMaterial(material) {
  if (typeof material !== 'string' || !material.trim()) return undefined;
  if (filamentCatalogue === undefined) {
    try { filamentCatalogue = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets', 'filament-catalog.json'), 'utf8')); } catch (_) { filamentCatalogue = null; }
  }
  return require('./lib/filament-catalog.js').withMaterial(filamentCatalogue, material);
}

async function runSlice({ modelPath, slicerPath, args, densityGPerCm3, jobPrinter, heads, send, material, byHand }) {
  material = knownMaterial(material);
  byHand = cleanByHand(byHand);
  const { spawn } = require('node:child_process');
  const os = require('os');
  // `said`: the same failure as parts the window says in the shop's language
  // (#2758's slicer.* keys); `error` stays the English, for logs and tests.
  // A part is { key, params } for Khayt's own sentence, or { text } for the
  // slicer's own line, which is kept as the slicer wrote it.
  if (!slicerPath || !fs.existsSync(slicerPath)) return { ok: false, error: 'Slicer not found — set its path in Settings → Slicer.', said: [{ key: 'slicer.not_set_up' }] };
  if (!isAllowedSlicerBinary(slicerPath)) return { ok: false, error: 'That program is not allowed as a slicer.', said: [{ key: 'slicer.not_allowed', params: { name: path.basename(String(slicerPath)) } }] };
  if (!modelPath || !fs.existsSync(modelPath)) return { ok: false, error: 'Model file not found.', said: [{ key: 'slicer.no_model' }] };
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-slice-'));
  const outPath = path.join(outDir, 'out.gcode');
  // Split then fill, in `lib/slicers.js` — the same argv the Mac builds, and
  // the reason substitution never happens before the split.
  // The slicer path picks the default template: an Orca/Bambu fork has no --export-gcode.
  // A model with no settings of its own also needs the fork's presets (#1778).
  // The printer's heads (hub:slice-for-send): what the 3MF says about its own.
  let headFacts = null;
  if (heads || slicerFamily(slicerPath) === 'orca') {
    try { headFacts = await readHeadFacts(modelPath); }
    catch (_) { headFacts = { settingsXml: null, painted: true, objectIds: ['1'] }; }   // unread: never moved
  }
  const bare = bareModelPresets(slicerPath, args, modelPath, outDir, jobPrinter, heads, headFacts, material, { send: send === true, byHand });
  // For a Bambu, only a project Bambu Studio saved itself. Before anything is written or run,
  // and before a missing profile: fixing that wouldn't help.
  const bambuWhy = bambuStop(modelPath, slicerPath, args, bare, jobPrinter);
  if (bambuWhy) {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    return bambuRefusal(bambuWhy, modelPath);
  }
  // The heads cannot take this job (lib/head-map.js verdict): nothing is
  // sliced; the window words it (say) in the shop's language.
  if (bare && bare.verdict) {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    return { ok: false, error: bare.error, verdict: bare.verdict };
  }
  // The printer's settings are in OrcaSlicer 2.5's packed profiles, which
  // Khayt cannot read yet (lib/slicer-presets.js). Stop here: slicing the bare
  // model anyway would use the slicer's defaults, not the shop's printer.
  if (bare && (bare.code === 'packed-profiles' || bare.code === 'material-missing' || bare.stop)) {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    const asks = bare.ask ? { ask: bare.ask, params: bare.params || {}, sizes: bare.sizes, askHeads: bare.askHeads, materials: bare.materials, lists: bare.lists } : {};
    return Object.assign({ ok: false, error: bare.error, said: [bare.key ? { key: bare.key, params: bare.params || {} } : { text: bare.error }] }, asks);
  }
  // Made into a project with the presets inside, and sliced with NO preset
  // flags (Snapmaker Orca 2.4.1 segfaults on them; #2731).
  let target;
  try { target = sliceTarget(bare, modelPath, outDir); }
  catch (e) { target = { ok: false, error: `Khayt could not prepare this model for the slicer (${String((e && e.message) || e).slice(0, 80)}).` }; }
  if (!target.ok) {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    return { ok: false, error: target.error, ...(target.said ? { said: target.said } : {}) };
  }
  // Whatever route asked for this slice: never with no start code, or another printer's.
  const start = projectStartCode(target.path, slicerPath, args);
  // To SEND, never with PrusaSlicer's bare defaults: they are for no printer the shop has. A quote
  // may, as it only weighs the shape.
  if (!start && send === true && prusaBareDefaults(target.path, slicerPath, args)) {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    const slicer = slicerDisplayName(slicerPath);
    return { ok: false, error: `${slicer} has no settings for your printer here. Slice the file in ${slicer} and send the finished G-code. Or add your exported settings to "Slice command" in Settings → Slicer: --load /path/to/profile.ini`, said: [{ key: 'slicer.no_settings', params: { slicer } }] };
  }
  if (start) {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    if (start === 'lists') return { ok: false, error: 'The settings in this project don\'t fit a printer with two nozzles, so Khayt won\'t slice it. Open the original file in Bambu Studio, choose your printer and slice it there.', said: [{ key: 'slicer.nozzle_lists' }] };
    return start === 'foreign'
      ? { ok: false, error: 'This project still has G-code written for another printer, so Khayt won\'t slice it. Open it in your slicer, choose your printer and slice it there.', said: [{ key: 'slicer.foreign_start_code' }] }
      : { ok: false, error: 'This project has no start code for its printer, so Khayt can\'t slice it safely. Open it in your slicer, choose your printer and slice it there.', said: [{ key: 'slicer.no_start_code' }] };
  }
  const argv = sliceArgv(args, { model: target.path, output: outPath, outdir: outDir, slicer: slicerPath });
  const startedAt = Date.now();
  const result = await new Promise((resolve) => {
    // Both streams: the Orca forks log their real reason ("File Version 2.3.0.4 not
    // supported…") to STDOUT and leave stderr with a usage dump or nothing.
    let stderr = '';
    let stdout = '';
    let child;
    try { child = spawn(slicerPath, argv, { cwd: outDir, timeout: SLICE_TIMEOUT_MS, windowsHide: true }); }
    catch (err) { return resolve({ code: -1, stderr: String(err && err.message || err), stdout }); }
    child.stderr?.on('data', (d) => { stderr = (stderr + d.toString()).slice(-8000); });
    child.stdout?.on('data', (d) => { stdout = (stdout + d.toString()).slice(-8000); });
    child.on('error', (err) => resolve({ code: -1, stderr: String(err && err.message || err), stdout }));
    child.on('close', (code, signal) => resolve({ code, signal, stderr, stdout }));
  });
  let gpath = fs.existsSync(outPath) ? outPath : null;
  if (!gpath) {
    const gc = fs.readdirSync(outDir).filter((f) => /\.gcode$/i.test(f)).sort();
    if (gc.length) gpath = path.join(outDir, gc[gc.length - 1]);
  }
  if (!gpath) {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    // Why there were no presets says more than the validation error that follows from it.
    const why = bare.error ? ` ${bare.error}` : '';
    // Killed by its own 180 s timeout: it took too long, it did not crash.
    const timedOut = !!result.signal && Date.now() - startedAt >= SLICE_TIMEOUT_MS - 1000;
    const f = timedOut ? { key: 'slicer.too_long', params: { name: path.basename(String(slicerPath)) } } : sliceFailure(result);
    const said = [{ key: 'slicer.no_gcode' }, f.key ? { key: f.key, params: f.params || {} } : { text: f.text }];
    if (bare.error) said.push(bare.key ? { key: bare.key, params: bare.params || {} } : { text: bare.error });
    return { ok: false, error: 'No G-code produced. ' + (timedOut ? `${path.basename(String(slicerPath))} took too long.` : sliceFailureReason(result)) + why, said };
  }
  const buf = fs.readFileSync(gpath);
  if (require('./lib/slicer-project.js').towerOffBed(buf)) {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    return { ok: false, error: 'The prime tower would print outside the printer\'s bed, so Khayt didn\'t keep this slice. Open the project in your slicer, move the tower onto the bed and slice it there.', said: [{ key: 'slicer.tower_off_bed' }] };
  }
  // The start code Khayt put into the project is the one that came out, or nobody gets this file. A shop's
  // own arguments that load settings bring their own.
  if (slicerFamily(slicerPath) === 'orca' && !/--load-settings(?![A-Za-z0-9_-])/.test(String(args || ''))
    && !require('./lib/slicer-project.js').startCodeKept(projectConfigOf(target.path).config, buf.toString('utf8'))) {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    return { ok: false, error: 'The finished slice doesn\'t have the start code of your printer\'s profile, so Khayt didn\'t keep it. Slice this file in your slicer.', said: [{ key: 'slicer.start_code_lost' }] };
  }
  const missing = objectsMissing(target.path, buf, gpath);
  if (missing.left) {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
    const names = missing.names.slice(0, 5).map((n) => n.slice(0, 80)).join(', ') + (missing.names.length > 5 ? ', …' : '');
    const said = [{ key: 'slicer.objects_left_out', params: { n: missing.left } }].concat(names ? [{ text: names }] : []);
    return { ok: false, error: `The slicer left out ${missing.left} object(s) of this plate, probably because they lie outside the printer's bed. Khayt didn't keep this slice. Open the project in your slicer, move everything onto the bed and slice it there. ${names}`.trim(), said };
  }
  const head = buf.subarray(0, 65536).toString('utf8');
  const tail = buf.subarray(Math.max(0, buf.length - 65536)).toString('utf8');
  // The shop's density lets a profile-less slice still be weighed: PrusaSlicer
  // reports the volume exactly but writes 0.00 g when no filament profile is
  // loaded, which is most of the time from a bare STL.
  return { ok: true, gcodePath: gpath, outDir, project: target.path, presets: bare.names || null, substituted: bare.substituted || [], objectsUnsure: missing.unsure, meta: parseGcodeText(head + '\n' + tail, { densityGPerCm3 }) };
}
const rmDir = (d) => { try { if (d) fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } };

ipcMain.handle('hub:slice', async (_e, opts = {}) => {
  try {
    const r = await runSlice(opts);
    if (!r.ok) return r;
    rmDir(r.outDir);
    return { ok: true, ...r.meta, presets: r.presets, objectsUnsure: r.objectsUnsure === true };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// Quick "does this slicer binary run?" check for Settings → Slicer.
ipcMain.handle('hub:slice-test', async (_e, { slicerPath } = {}) => {
  try {
    const { spawn } = require('node:child_process');
    if (!slicerPath || !fs.existsSync(slicerPath)) return { ok: false, error: 'Slicer not found at that path.' };
    if (!isAllowedSlicerBinary(slicerPath)) return { ok: false, error: 'That program is not allowed as a slicer.' };
    return await new Promise((resolve) => {
      let out = '';
      let child;
      try { child = spawn(slicerPath, ['--help'], { timeout: 15000, windowsHide: true }); }
      catch (err) { return resolve({ ok: false, error: String(err && err.message || err) }); }
      child.stdout?.on('data', (d) => { out = (out + d.toString()).slice(0, 4000); });
      child.stderr?.on('data', (d) => { out = (out + d.toString()).slice(0, 4000); });
      child.on('error', (err) => resolve({ ok: false, error: String(err && err.message || err) }));
      child.on('close', () => resolve({ ok: true, info: (out.split('\n').find((l) => l.trim()) || '').slice(0, 120) }));
    });
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// Resolve a macOS .app bundle to the inner Mach-O binary that spawn() needs
// (spawning the .app directory itself does not launch it).
function macAppBinary(appPath, preferred) {
  const macos = path.join(appPath, 'Contents', 'MacOS');
  if (preferred && fs.existsSync(path.join(macos, preferred))) return path.join(macos, preferred);
  try {
    const files = fs.readdirSync(macos);
    const exe = files.find((f) => !/helper|crashpad|update|renderer|gpu/i.test(f)) || files[0];
    if (exe) return path.join(macos, exe);
  } catch (_) {}
  return null;
}

// Scan the machine for every installed slicer so Settings can offer them all,
// not just a single hard-coded default. Returns [{ name, path }] (path = the
// executable spawn() can launch directly).
function detectInstalledSlicers() {
  const home = require('node:os').homedir();
  const out = [];
  const seen = new Set();
  const add = (name, p) => {
    if (!p) return;
    const rp = path.resolve(p);
    if (seen.has(rp) || !fs.existsSync(rp)) return;
    seen.add(rp);
    out.push({ name, path: rp });
  };
  const plat = process.platform;

  if (plat === 'darwin') {
    // macOS Contents/MacOS/ executable names verified from each project's build config / bundle.
    // Orca/Bambu C++ forks use a CamelCase app-key on macOS (OrcaSlicer, BambuStudio, QIDIStudio,
    // ElegooSlicer, CrealityPrint); Snapmaker's .app has a space but its binary an underscore.
    const apps = [
      { name: 'PrusaSlicer', app: 'PrusaSlicer.app', bin: 'PrusaSlicer' },
      { name: 'OrcaSlicer', app: 'OrcaSlicer.app', bin: 'OrcaSlicer' },
      { name: 'Snapmaker Orca', app: 'Snapmaker Orca.app', bin: 'Snapmaker_Orca' },
      { name: 'Bambu Studio', app: 'BambuStudio.app', bin: 'BambuStudio' },
      { name: 'Bambu Studio', app: 'Bambu Studio.app', bin: 'BambuStudio' },
      { name: 'UltiMaker Cura', app: 'UltiMaker-Cura.app', bin: 'UltiMaker-Cura' },
      { name: 'Elegoo Slicer', app: 'ElegooSlicer.app', bin: 'ElegooSlicer' },
      { name: 'QIDIStudio', app: 'QIDIStudio.app', bin: 'QIDIStudio' },
      { name: 'Creality Print', app: 'CrealityPrint.app', bin: 'CrealityPrint' },
      { name: 'SuperSlicer', app: 'SuperSlicer.app', bin: 'SuperSlicer' },
      { name: 'Slic3r', app: 'Slic3r.app', bin: 'Slic3r' },
      { name: 'ideaMaker', app: 'ideaMaker.app', bin: 'ideaMaker' },
      { name: 'Simplify3D', app: 'Simplify3D.app', bin: 'Simplify3D' },
      { name: 'Lychee Slicer', app: 'LycheeSlicer.app', bin: 'LycheeSlicer' },
      { name: 'Lychee Slicer', app: 'Lychee Slicer.app', bin: 'LycheeSlicer' },
      { name: 'CHITUBOX', app: 'CHITUBOX.app', bin: 'CHITUBOX' },
      { name: 'FlashPrint', app: 'FlashPrint.app', bin: 'FlashPrint' },
    ];
    let displayName = null;
    try { displayName = require('./lib/slicers').slicerDisplayName; } catch (_) {}
    const dirs = ['/Applications', path.join(home, 'Applications')];
    for (const d of dirs) {
      for (const k of apps) {
        const appPath = path.join(d, k.app);
        if (fs.existsSync(appPath)) add(k.name, macAppBinary(appPath, k.bin));
      }
      let entries = [];
      try { entries = fs.readdirSync(d); } catch (_) {}
      for (const e of entries) {
        // Any .app whose name looks like a slicer — vendor OrcaSlicer forks
        // (Snapmaker Orca, QIDIStudio, Elegoo, Anker, Creality/Bambu) and Cura
        // builds that are not in the list below.
        //
        // The SAME test that decides whether a path may be LAUNCHED, not a
        // second copy of the token list beside it. Two copies is how a scanner
        // comes to offer a shop a slicer the guard then refuses to run;
        // detection and permission have to be one answer.
        if (!/\.app$/i.test(e) || !isAllowedSlicerBinary(e)) continue;
        const stem = e.replace(/\.app$/i, '');
        add((displayName && displayName(e)) || stem, macAppBinary(path.join(d, e)));
      }
    }
  } else if (plat === 'win32') {
    const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const lad = process.env['LOCALAPPDATA'] || path.join(home, 'AppData', 'Local');
    // Windows/Linux binaries for the Orca/Bambu forks use the lowercase-dash SLIC3R_APP_CMD
    // (orca-slicer, bambu-studio, qidi-studio, elegoo-slicer, snapmaker-orca); Creality is CamelCase.
    const cands = [
      { name: 'PrusaSlicer', rels: ['Prusa3D\\PrusaSlicer\\prusa-slicer.exe'] },
      { name: 'OrcaSlicer', rels: ['OrcaSlicer\\orca-slicer.exe', 'OrcaSlicer\\OrcaSlicer.exe'] },
      { name: 'Snapmaker Orca', rels: ['Snapmaker Orca\\snapmaker-orca.exe', 'Snapmaker Orca\\Snapmaker Orca.exe', 'Snapmaker Orca\\snapmaker_orca.exe', 'Snapmaker_Orca\\Snapmaker_Orca.exe'] },
      { name: 'Bambu Studio', rels: ['Bambu Studio\\bambu-studio.exe', 'Bambu Studio\\BambuStudio.exe'] },
      { name: 'Elegoo Slicer', rels: ['ElegooSlicer\\elegoo-slicer.exe', 'ElegooSlicer\\ElegooSlicer.exe'] },
      { name: 'QIDIStudio', rels: ['QIDIStudio\\qidi-studio.exe', 'QIDIStudio\\QIDIStudio.exe'] },
      { name: 'Sovol Slicer', rels: ['SovolSlicer\\sovol-slicer.exe'] },
      { name: 'SuperSlicer', rels: ['SuperSlicer\\superslicer.exe'] },
      { name: 'ideaMaker', rels: ['Raise3D\\ideaMaker\\ideaMaker.exe'] },
      { name: 'Simplify3D', rels: ['Simplify3D\\Simplify3D.exe'] },
      { name: 'Creality Print', rels: ['Creality\\Creality Print\\CrealityPrint.exe', 'CrealityPrint\\CrealityPrint.exe'] },
      { name: 'FlashPrint', rels: ['FlashForge\\FlashPrint 5\\FlashPrint.exe', 'FlashForge\\FlashPrint\\FlashPrint.exe'] },
      { name: 'Lychee Slicer', rels: ['LycheeSlicer\\LycheeSlicer.exe'] },
      { name: 'CHITUBOX', rels: ['ChiTuBox\\CHITUBOX.exe'] },
    ];
    const roots = [pf, pfx86, path.join(lad, 'Programs')];
    for (const c of cands) for (const root of roots) for (const rel of c.rels) add(c.name, path.join(root, rel));
    // Folder layout varies by version for some vendors — scan for Cura / Creality Print dirs.
    for (const root of [pf, pfx86]) {
      let entries = [];
      try { entries = fs.readdirSync(root); } catch (_) {}
      for (const e of entries) {
        if (/cura/i.test(e)) {
          for (const bin of ['UltiMaker-Cura.exe', 'Ultimaker Cura.exe', 'Cura.exe']) add(e, path.join(root, e, bin));
        } else if (/creality/i.test(e)) {
          for (const bin of ['CrealityPrint.exe', 'Creality Print\\CrealityPrint.exe']) add('Creality Print', path.join(root, e, bin));
        }
      }
    }
  } else {
    const bins = [
      { name: 'PrusaSlicer', cmds: ['prusa-slicer', 'PrusaSlicer'] },
      { name: 'OrcaSlicer', cmds: ['orca-slicer', 'OrcaSlicer'] },
      { name: 'Snapmaker Orca', cmds: ['snapmaker-orca', 'Snapmaker_Orca', 'SnapmakerOrca'] },
      { name: 'Bambu Studio', cmds: ['bambu-studio', 'BambuStudio'] },
      { name: 'Elegoo Slicer', cmds: ['elegoo-slicer', 'ElegooSlicer'] },
      { name: 'QIDIStudio', cmds: ['qidi-studio', 'qidi-slicer', 'QIDIStudio'] },
      { name: 'Creality Print', cmds: ['CrealityPrint', 'creality-print'] },
      { name: 'UltiMaker Cura', cmds: ['cura', 'UltiMaker-Cura'] },
      { name: 'SuperSlicer', cmds: ['superslicer', 'SuperSlicer'] },
      { name: 'Slic3r', cmds: ['slic3r'] },
      { name: 'ideaMaker', cmds: ['ideaMaker', 'ideamaker'] },
      { name: 'Lychee Slicer', cmds: ['lycheeslicer', 'LycheeSlicer'] },
    ];
    const dirs = ['/usr/bin', '/usr/local/bin', path.join(home, '.local', 'bin'),
      '/var/lib/flatpak/exports/bin', path.join(home, '.local', 'share', 'flatpak', 'exports', 'bin')];
    for (const b of bins) for (const cmd of b.cmds) for (const d of dirs) add(b.name, path.join(d, cmd));
    let dn = null;
    try { dn = require('./lib/slicers').slicerDisplayName; } catch (_) {}
    for (const d of [path.join(home, 'Applications'), path.join(home, 'Downloads'), path.join(home, '.local', 'bin')]) {
      let entries = [];
      try { entries = fs.readdirSync(d); } catch (_) {}
      for (const e of entries) {
        if (!/\.AppImage$/i.test(e)) continue;
        if (!/slic|cura|prusa|orca|bambu|snapmaker|elegoo|qidi|creality|lychee|ideamaker|anycubic|sovol/i.test(e)) continue;
        add((dn && dn(e)) || e.replace(/\.AppImage$/i, ''), path.join(d, e));
      }
    }
  }
  return out;
}

// Settings → Slicer: find every slicer installed on this computer.
ipcMain.handle('hub:detect-slicers', async () => {
  try { return { ok: true, slicers: detectInstalledSlicers() }; }
  catch (e) { return { ok: false, error: String(e && e.message || e), slicers: [] }; }
});

// Upload a sliced file to a printer (OctoPrint / Moonraker / PrusaLink / Bambu)
// and optionally start it. Uses the same host allowlist as the status poller
// (SSRF-safe). WHAT each printer is asked — which files it runs, the remote
// name, the request — is `lib/printer-upload.js`, which the Mac app sends with
// too; this function is the wire.
// A person's command to a printer: the background poll leaves that printer
// alone until the reply (lib/poll-yield.js, C6), so a poll read a moment
// before the command cannot come back after it and undo what the card shows.
// Every caller below goes through yieldingFor.
const pollYield = require('./lib/poll-yield.js').createPollYield();
// Sends and commands in flight, by printer, counted across EVERY caller (the window's Send,
// slice-and-send, a job file's send, a phone's; pause, stop). pollYield is not exclusive and lets
// go after 20 s, so it cannot say "someone else is at this printer"; this can, and a phone's start
// is refused while it does (Fable M-2 on #3527).
const printersCommanded = new Map();
// When this computer last sent to or commanded each printer, {from, to}: its polls step aside then, so
// that time is not the printer's silence (lib/printer-poll-cache.js mergePollSuccess `held`).
const printerHolds = require('./lib/main/printer-holds.js').createPrinterHolds();
// The status cache, kept to the printer each record was when it was asked.
const printerMemory = require('./lib/main/printer-memory.js').createPrinterMemory(() => printerStatusCache);
// The phones' printer host lan-server built (lib/phone-printer-send-host.js), for Khayt Cloud's relay.
let phonePrinterHost = null;
async function commanding(machine, fn) {
  const id = machine && machine.id ? String(machine.id) : '';
  if (id) printersCommanded.set(id, (printersCommanded.get(id) || 0) + 1);
  if (id) printerHolds.begin(id, Date.now());
  try { return await fn(); } finally {
    if (id) {
      printerHolds.end(id, Date.now());
      const left = (printersCommanded.get(id) || 1) - 1;
      if (left > 0) printersCommanded.set(id, left); else printersCommanded.delete(id);
    }
  }
}
const yieldingFor = async (machine, fn) => {
  try { return await pollYield.around(machine && machine.id, () => commanding(machine, fn)); }
  finally { pollPrinterSoon(machine); }
};
/* After a command's reply, ask that printer again in a moment rather than
 * leaving its card on the old state for up to 30 s (correctness review of
 * #2612; lib/poll-yield.js justSettled). One printer, through the same merge
 * as the poll, and never beside a full poll: two polls in flight is the
 * completion race the poll loop guards (printerPollInFlight). */
const SETTLE_POLL_MS = 1500;
const printerSoonPolling = new Set();   // ids a soon-poll is reading now
let printerFullPollOn = null;           // the id the full poll is reading now
function pollPrinterSoon(machine, tries = 0) {
  const id = machine && machine.id;
  if (!id || !machine.printerApi?.type || machine.printerApi.type === 'none' || tries > 5) return;
  setTimeout(async () => {
    if (pollYield.yielding(id, Date.now())) return;           // another command went out; its reply polls
    if (tries === 0 && !pollYield.justSettled(id, Date.now())) return;   // settled long ago: the poll has it
    // Per printer, not the fleet's flag: holding printerPollInFlight here made
    // a 30 s tick (or the first poll after start) landing meanwhile skip EVERY
    // printer (re-review of #2612). Two reads of one printer at once is the
    // completion race, so this waits while the full poll is on this printer,
    // and the full poll skips a printer this is reading.
    if (!printerPollInterval) return;
    if (printerFullPollOn === id || printerSoonPolling.has(id)) { pollPrinterSoon(machine, tries + 1); return; }
    printerSoonPolling.add(id);
    const sent = pollYield.seq(id);
    try {
      const status = await fetchPrinterStatus(machine);
      if (pollYield.seq(id) !== sent || pollYield.yielding(id, Date.now())) return;
      const before = printerMemory.before(machine);
      printerStatusCache[id] = mergePollSuccess(before, status, Date.now(), printerHolds.of(id, Date.now()));
      if (completionIsNew(before, printerStatusCache[id])) persistCompletions().catch(() => {});
      noteHeadActuals(machine, before, printerStatusCache[id]);
      BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('printer-status-update', printerStatusCache));
    } catch (_) { /* the next full poll says it */ } finally { printerSoonPolling.delete(id); }
  }, SETTLE_POLL_MS);
}

/** The printer as it says it is right now, merged as the poll merges it, or null when it did not answer. */
async function freshPrinterReading(machine) {
  try {
    const st = await fetchPrinterStatus(machine);
    if (!st || st.ok === false) return null;
    return mergePollSuccess(printerMemory.before(machine), st, Date.now(), printerHolds.of(machine.id, Date.now()));
  } catch (_) { return null; }
}
/**
 * A phone's start, asked again from inside the upload (lib/phone-printer-send-host.js lastLook):
 * refused while anything else is uploading to this printer, else judged on a reading taken now.
 */
async function lastLookNow(machine, lastLook, starts, name) {
  if (typeof lastLook !== 'function') return null;
  const id = machine && machine.id ? String(machine.id) : '';
  if (id && (printersCommanded.get(id) || 0) > 1) return 'not-idle';
  const reading = await freshPrinterReading(machine);
  // Asked again after the read: another send or command may have started while it was out (Fable, #3527).
  if (id && (printersCommanded.get(id) || 0) > 1) return 'not-idle';
  return lastLook(reading, starts, name);
}
async function uploadGcodeToPrinter(machine, gcodePath, startPrint, lastLook, judge) {
  machine = machineSecrets.fill(machine);  // the window holds the mask (lib/main/machine-secrets.js)
  if (machineSecrets.unsaved(machine)) return { ok: false, error: 'connection_unsaved' };
  const { type, host, port, apiKey, accessCode, serial, printerSlug } = (machine && machine.printerApi) || {};
  // Resolved and pinned (lib/main/printer-target.js): the key goes to the LAN
  // address the name resolved to, never to the name looked up again.
  const target = await resolvePrinterTarget(host);
  if (!target.ok) return { ok: false, error: target.error };
  const printerHost = target.urlHost;
  const portNum = parseInt(port || defaultPrinterPort(type), 10);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return { ok: false, error: 'Invalid port' };
  const fit = printerUpload.check(type, gcodePath);
  if (!fit.ok) {
    if (fit.code === 'unsupported') return { ok: false, error: `Send-to-printer isn't supported for ${type || 'this printer'} yet (OctoPrint, Moonraker, PrusaLink, Bambu Lab).` };
    if (fit.code === 'not_sliced') return { ok: false, error: 'That file has to be sliced first.', said: [{ key: 'slicer.not_sliced' }] };
    return { ok: false, error: `This printer cannot run a .${fit.kind} file.` };
  }
  const bytes = fs.readFileSync(gcodePath);
  // Is it made for this printer? Asked of these bytes, which are the ones that go (sendJudge).
  // A caller with no answer to give sends nothing.
  const judged = typeof judge === 'function' ? await judge(bytes, !!startPrint) : { refuse: [] };
  if (judged.refuse) return { ok: false, error: NOT_FOR_PRINTER, blocked: judged.refuse };
  const notStarted = !!startPrint && !!judged.noStart;
  if (notStarted) startPrint = false;
  const name = printerUpload.remoteName(gcodePath, Date.now());
  // Bambu Lab: upload over FTPS (:990), then start it over MQTT (:8883).
  if (type === 'bambu') {
    const dev = String(serial || printerSlug || '').trim();
    if (!dev) return { ok: false, error: 'Bambu needs the printer serial number.' };
    if (!accessCode) return { ok: false, error: 'Bambu needs the LAN access code.' };
    try {
      // Read before it goes: which plate to start, and what each was sliced to use.
      const plan = bambu.slicedPlan(bytes);
      if (startPrint) {
        const why = await lastLookNow(machine, lastLook, false); // the upload alone starts nothing
        if (why) return { ok: false, refused: why };
      }
      await bambuFtpUpload({ host: printerHost, accessCode, remoteName: name, data: bytes });
      if (startPrint) {
        // The upload takes a while: a phone's start is asked once more, on a new reading,
        // between the file landing and the print starting (Fable M-2).
        const why = await lastLookNow(machine, lastLook, true, name);
        if (why) return { ok: false, refused: why, uploaded: true, filename: name };
        await bambu.bambuSendPrint({ host: printerHost, accessCode, serial: dev, fileName: name, plate: plan.plate });
        if (machine && machine.id) {
          bambuSentJobs.set(machine.id, { remoteName: name, plate: plan.plate, plates: plan.plates, at: Date.now() });
        }
      }
      return { ok: true, started: !!startPrint, notStarted, filename: name };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  }
  const req = printerUpload.request(type, { apiKey, name, startPrint });
  let body;
  if (req.body.kind === 'multipart') {
    body = new FormData();
    body.set(req.body.file.field, new Blob([bytes], { type: req.body.file.contentType }), name);
    for (const [k, v] of req.body.fields) body.set(k, v);
  } else {
    body = bytes;
  }
  if (startPrint) {
    const why = await lastLookNow(machine, lastLook, true, name); // the start goes with the file
    if (why) return { ok: false, refused: why };
  }
  try {
    // outbound: lan (a printer: resolvePrinterTarget / isAllowedPrinterHost keep it on the LAN)
    const res = await fetch(`http://${printerHost}:${portNum}${req.path}`,
      { method: req.method, headers: req.headers, body, signal: AbortSignal.timeout(60000) });
    return printerUpload.accepted(res.status)
      ? { ok: true, started: !!startPrint, notStarted, filename: name }
      : { ok: false, error: `Printer responded ${res.status}` };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

// Send an already-sliced G-code file straight to a printer (no slicing).
// P5: who may send to or control a printer is decided HERE, from the store,
// not trusted from the renderer (lib/main/printer-permission.js).
const PrinterPermission = require('./lib/main/printer-permission.js');
function printerGate(verb) {
  if (!lanServerStore || !lanServerStore.settings) syncLanServerStoreFromDisk();
  return PrinterPermission.printerAllowed(lanServerStore, verb);
}
// Operators whose PIN main itself checked, and when: a save may sign in only
// one of these (or one with no PIN). Two minutes covers the PIN pad's own save.
const verifiedOperatorAt = new Map();
const VERIFIED_FOR_MS = 2 * 60 * 1000;
function operatorVerified(id) {
  const at = verifiedOperatorAt.get(id);
  return typeof at === 'number' && Date.now() - at < VERIFIED_FOR_MS;
}
function noteVerified(id) { if (id) verifiedOperatorAt.set(String(id), Date.now()); }
// The save that signs them in USES the verification: it does not stay good
// for another save inside the two minutes (#2592 re-check, L1).
function consumeVerified(id) { verifiedOperatorAt.delete(String(id)); }

ipcMain.handle('hub:printer-send-gcode', async (_e, { machine, gcodePath, startPrint, seen, checked } = {}) => {
  const gate = printerGate('send');
  if (!gate.ok) return gate;
  try {
    if (!gcodePath || !fs.existsSync(gcodePath)) return { ok: false, error: 'G-code file not found.' };
    return await yieldingFor(machine, () => uploadGcodeToPrinter(machine, gcodePath, startPrint, null, sendJudge(machineSecrets.record(machine), path.basename(gcodePath), { route: 'window', seen: seen === true, checked })));
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

/* SEND CHECKS (Figma desktop page 129, S1/S1b/S1c): what the file says about
 * itself, so the window can run lib/send-checks.js before the send instead of
 * a plain "Send to …?". Only a file the person just picked in the open dialog
 * (hub:pick-file), never a path the window names: the same reach rule as
 * hub:parse-print-file's allowlist. Facts only, never the file's text. */
const pickedFiles = [];   // the last few paths hub:pick-file returned
function notePickedFile(p) {
  const r = path.resolve(String(p || ''));
  const i = pickedFiles.indexOf(r);
  if (i !== -1) pickedFiles.splice(i, 1);
  pickedFiles.push(r);
  if (pickedFiles.length > 8) pickedFiles.shift();
}
// What the send checks read from a file, and the rule asked again of the bytes that go (lib/main/send-facts.js).
const { readFacts: readSendFacts, sendJudge, projectNames: projectPrinterNames } = require('./lib/main/send-facts.js');
const SendChecks = require('./lib/send-checks.js');

const NOT_FOR_PRINTER = 'This file is not for that printer, so nothing was sent.';

ipcMain.handle('hub:printer-send-facts', async (_e, { gcodePath, orderFile } = {}) => {
  // A job's attached file, confined to the order-files folder: the job card's
  // send is checked on the same facts as a picked file (P0, Nov 29).
  if (orderFile) {
    const full = path.join(orderFilesDir(), path.basename(String(orderFile)));
    if (!fs.existsSync(full)) return { ok: false, error: 'Attached file not found.' };
    return readSendFacts(full);
  }
  const resolved = path.resolve(String(gcodePath || ''));
  if (!gcodePath || !pickedFiles.includes(resolved)) return { ok: false, error: 'not_picked' };
  // One pick, one read (review): a path picked earlier is not readable for ever.
  pickedFiles.splice(pickedFiles.indexOf(resolved), 1);
  return readSendFacts(resolved);
});

/* SLICE, CHECK, THEN SEND (P0, Nov 29; ~/Khayt-proposals/desktop-send-checks-wiring.md).
 * A model was sliced and uploaded in one call, so nothing checked the G-code
 * that actually went: Turki's U1 got one filament on an empty T0 and paused at
 * 0.1%. Now: hub:slice-for-send slices and returns what the checks read (the
 * same reader as a picked G-code) with a ONE-USE token; the window shows the
 * checks; hub:printer-send-sliced sends by that token only. */
const slicedSends = require('./lib/main/sliced-sends.js').createSlicedSends({
  rmDir: (d) => rmDir(d),
  realpath: (p) => fs.realpathSync(p),
});

/** A PNG scaled to exactly w x h, as a PNG (Electron's own image code); null when it will not decode. */
function scalePng(png, w, h) {
  const { nativeImage } = require('electron');
  const img = nativeImage.createFromBuffer(png);
  if (!img || img.isEmpty()) return null;
  const out = img.resize({ width: w, height: h, quality: 'best' }).toPNG();
  return out && out.length ? out : null;
}

/** A model to slice for a send: a path the window gives (as slice-and-print took it), or a job's attached file. */
function sliceSourceOf({ modelPath, orderFile } = {}) {
  if (orderFile) {
    const full = path.join(orderFilesDir(), path.basename(String(orderFile)));
    return fs.existsSync(full) ? full : null;
  }
  return modelPath && fs.existsSync(String(modelPath)) ? String(modelPath) : null;
}

/**
 * Whose project is it, before anything is sliced (send-checks beforeSlice)? Another printer's comes
 * out of the slicer as that printer's G-code: a Bambu project sent to a U1 without converting ran
 * the Bambu's own start code (Dec 22). Null when it may be sliced, else the answer for the window:
 * `before`, and the file to convert. `sure`: what was shown beside the shop's tick.
 */
async function projectHeld(source, machine, sure) {
  const before = SendChecks.beforeSlice(await projectPrinterNames(source), machine, { route: 'window', sure });
  return before.ok ? null : { ok: false, error: NOT_FOR_PRINTER, before, source, name: path.basename(source) };
}

/**
 * The heads a slice for this machine must land on, read from the printer NOW
 * (GETs only; lib/head-map.js target): null for a one-head printer that
 * reports nothing, and when it cannot be reached (the send then fails, or its
 * checks say the heads were not reported).
 */
async function headsFor(machine, material, choice, seen) {
  if (!machine || !machine.printerApi || !machine.printerApi.type) return null;
  let status = null;
  try { status = await fetchPrinterStatus(machine, { nozzle: !!seen }); } catch (_) { status = null; }
  if (!status || status.ok === false) return null;
  if (seen) seen.nozzleMm = status.nozzleMm;   // what the printer says is in it, for jobPrinterOf
  const t = require('./lib/head-map').target(status);
  const c = choice && typeof choice === 'object' ? choice : {};
  // `reported`: the printer's own word, which is all the send checks will have. `loaded`: with what the person said.
  return t ? Object.assign(t, { reported: t.loaded, loaded: require('./lib/head-map').withSaid(t.loaded, cleanSaidHeads(c.saidHeads)), material: knownMaterial(material),
    chosen: cleanChosen(c.chosen), substitutes: cleanSubstitutes(c.substitutes) }) : null;
}

/** The sheet's choices from the window, kept to their shape: { filamentIndex: head } with small integers. */
function cleanChosen(chosen) {
  if (!chosen || typeof chosen !== 'object' || Array.isArray(chosen)) return undefined;
  const out = {};
  for (const k of Object.keys(chosen).slice(0, 32)) {
    const i = Number(k), h = Number(chosen[k]);
    if (Number.isInteger(i) && i >= 0 && i < 64 && Number.isInteger(h) && h >= 0 && h < 64) out[i] = h;
  }
  return Object.keys(out).length ? out : undefined;
}
/** A job's saved substitutes, kept to their shape: [{ index, from: { type, colour }, type, colour }]. */
function cleanSubstitutes(subs) {
  if (!Array.isArray(subs)) return undefined;
  const str = (v) => (typeof v === 'string' ? v.slice(0, 64) : '');
  const out = subs.slice(0, 32).filter((x) => x && Number.isInteger(x.index) && x.from && typeof x.from === 'object')
    .map((x) => ({ index: x.index, from: { type: str(x.from.type), colour: str(x.from.colour) }, type: str(x.type), colour: str(x.colour) }));
  return out.length ? out : undefined;
}

/**
 * THE CHOICE SHEET'S QUESTION (Figma 143:151, signed off by Turki, Nov 30):
 * what a Slice & print would slice, for which printer (and which rule chose
 * it), with which process, and each filament's proposed head, or why the
 * send would stop. Reads the printer's heads now (GETs); slices nothing.
 */
ipcMain.handle('hub:slice-plan', async (_e, { modelPath, orderFile, slicerPath, args, machine, material, saidHeads, substitutes, byHand, sure } = {}) => {
  const gate = printerGate('send');
  if (!gate.ok) return gate;
  const source = sliceSourceOf({ modelPath, orderFile });
  if (!source) return { ok: false, error: orderFile ? 'Attached file not found.' : 'Model file not found.', said: [{ key: 'slicer.no_model' }] };
  try {
    // The book's record of it, not the window's copy; none is no slice for it.
    const own = machineSecrets.record(machine);
    if (!own) return { ok: false, error: 'connection_unsaved' };
    const held = await projectHeld(source, own, sure);
    if (held) return held;
    const seen = {};
    const heads = await headsFor(machine, material, { substitutes, saidHeads }, seen);
    let headFacts = null;
    try { headFacts = await readHeadFacts(source); } catch (_) { headFacts = { settingsXml: null, painted: true, objectIds: ['1'] }; }
    const asked = Object.assign({ loaded: [], count: 0, material: knownMaterial(material), substitutes: cleanSubstitutes(substitutes) }, heads || {}, { planOnly: true });
    const r = bareModelPresets(slicerPath, args, source, null, jobPrinterOf(own, seen), asked, headFacts, undefined, { send: true, byHand: cleanByHand(byHand) });
    // Refused whatever is answered: said now, before anybody is asked anything.
    const bambuWhy = bambuStop(source, slicerPath, args, r, jobPrinterOf(own, seen));
    if (bambuWhy) return bambuRefusal(bambuWhy, source);
    return await withNozzleHint(Object.assign({ ok: true, name: path.basename(source), headsReported: !!heads }, r || {}), own);
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:slice-for-send', async (_e, { modelPath, orderFile, slicerPath, args, machine, material, saidHeads, chosen, substitutes, byHand, sure } = {}) => {
  const gate = printerGate('send');
  if (!gate.ok) return gate;
  const source = sliceSourceOf({ modelPath, orderFile });
  if (!source) return { ok: false, error: orderFile ? 'Attached file not found.' : 'Model file not found.', said: [{ key: 'slicer.no_model' }] };
  let outDir;
  try {
    // The book's record of it, not the window's copy; none is no slice for it.
    const own = machineSecrets.record(machine);
    if (!own) return { ok: false, error: 'connection_unsaved' };
    const held = await projectHeld(source, own, sure);
    if (held) return held;
    // The machine it is sent to names the printer to slice for, when its model
    // is a slicer printer (lib/slicer-presets.js printerFor, #2776).
    const seen = {};
    const heads = await headsFor(machine, material, { chosen, substitutes, saidHeads }, seen);
    const r = await runSlice({ send: true, modelPath: source, slicerPath, args, material, byHand, jobPrinter: jobPrinterOf(own, seen), heads });
    if (!r.ok) return await withNozzleHint(r, own);
    outDir = r.outDir;
    // The picture a headless slice leaves out, from the project's own plate
    // picture (lib/main/gcode-picture.js; the Mac's SlicerPicture).
    try { require('./lib/main/gcode-picture.js').addPicture(r.gcodePath, r.project, { scale: scalePng }); } catch (_) { /* no picture is not a failed slice */ }
    const facts = await readSendFacts(fs.realpathSync(r.gcodePath));
    if (!facts || facts.ok === false) return { ok: false, error: (facts && facts.error) || 'Khayt could not read the sliced file.' };
    const token = slicedSends.keep({ gcodePath: r.gcodePath, outDir, machineId: machine && machine.id });
    if (!token) return { ok: false, error: 'Khayt could not keep the sliced file for sending.' };
    outDir = null;   // kept: the token owns it now
    // `name` is the model's, for the shop to read; `sentAs` is the G-code's,
    // the file that goes and the one the checks judge (a model's own name read
    // as "has to be sliced first" and blocked every Slice & print).
    return { ok: true, token, facts: Object.assign({}, facts, { name: path.basename(source), sentAs: path.basename(r.gcodePath) }), presets: r.presets || null, meta: r.meta,
      // The heads chosen on the sheet, on purpose: the send checks say them, not stop on them.
      substituted: r.substituted || [], objectsUnsure: r.objectsUnsure === true };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  finally { if (outDir) rmDir(outDir); }
});

// The one send of a model sliced by hub:slice-for-send, by its token only.
ipcMain.handle('hub:printer-send-sliced', async (_e, { token, machine, startPrint, sure } = {}) => {
  const gate = printerGate('send');
  if (!gate.ok) return gate;
  const kept = slicedSends.take(token, machine && machine.id);
  if (!kept) return { ok: false, error: 'This slice was already sent, has expired, or is for another printer. Slice it again.' };
  try {
    return await yieldingFor(machine, () => uploadGcodeToPrinter(machine, kept.gcodePath, startPrint, null, sendJudge(machineSecrets.record(machine), path.basename(kept.gcodePath), { route: 'own-slice', sure })));
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  finally { rmDir(kept.outDir); }
});

// The checks were closed without sending: the slice is deleted.
ipcMain.handle('hub:slice-discard', async (_e, { token } = {}) => ({ ok: slicedSends.discard(token) }));

// Print an order's attached file straight to a machine: resolve the file inside
// the order-files folder (confined), slice it if it's a model or upload directly
// if it's already G-code, then start the print.
ipcMain.handle('hub:print-order-file', async (_e, { orderFile, machine, startPrint, seen, checked } = {}) => {
  const gate = printerGate('send');
  if (!gate.ok) return gate;
  let outDir;
  try {
    const full = path.join(orderFilesDir(), path.basename(String(orderFile || '')));
    if (!orderFile || !fs.existsSync(full)) return { ok: false, error: 'Attached file not found.' };
    // Already sliced, and a kind this printer runs: sent as it is
    // (lib/printer-upload.js sendsAsIs). A .gcode.3mf goes straight to a
    // Bambu; it used to be sliced again.
    if (printerUpload.sendsAsIs(machine && machine.printerApi && machine.printerApi.type, full)) {
      return await yieldingFor(machine, () => uploadGcodeToPrinter(machine, full, startPrint, null, sendJudge(machineSecrets.record(machine), path.basename(full), { route: 'window', seen: seen === true, checked })));
    }
    // A model is never sliced and sent here in one go: it goes through
    // hub:slice-for-send, the checks, then hub:printer-send-sliced (P0, Nov 29).
    return { ok: false, error: 'That file has to be sliced first.', said: [{ key: 'slicer.not_sliced' }] };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  finally { rmDir(outDir); }
});

// --- Open a file the app keeps — a vault file, a status page, a receipt ---
// Confined to userData and temp, checked where the file REALLY is, and only a
// document, picture or print file: the folder check alone let a `.hta`, `.bat`
// or `.command` in there be launched by its OS handler.
// A RELATIVE path is one the app filed under userData (a receipt's
// `receipts/<id>.pdf`), resolved here so the book never carries this
// computer's user folder to the shop's other devices.
const OPEN_FILE_EXTS = Object.freeze([...new Set([...SafeFilePath.OPENABLE_EXTS, ...SafeFilePath.ATTACHMENT_EXTS, ...SafeFilePath.APP_PAGE_EXTS])]);
ipcMain.handle('hub:open-file', async (_e, filePath) => {
  const raw = String(filePath || '');
  if (!raw) return { ok: false, error: 'No file' };
  const full = path.isAbsolute(raw) ? raw : path.join(app.getPath('userData'), raw);
  const r = SafeFilePath.realFileWithin(full, {
    dirs: [app.getPath('userData'), app.getPath('temp')],
    exts: OPEN_FILE_EXTS, fs, path,
  });
  if (!r.ok) return { ok: false, error: r.error };
  if (OpenGuard.refusal(r.real)) return { ok: false, error: NOT_A_DOCUMENT };
  await shell.openPath(r.real);
  return { ok: true };
});

// --- Save HTML to temp and open (Feature 7) ---
ipcMain.handle('hub:save-html', async (_e, html, filename, opts = {}) => {
  const tmpDir = app.getPath('temp');
  // Force a .html extension. The file is written then shell.openPath'd, so a
  // renderer-supplied name like "x.hta" / "x.url" / "x.command" would otherwise
  // be launched by a native OS handler (e.g. mshta) → host code execution.
  // Stripping the extension and appending .html makes it open in the browser.
  const baseName = String(filename || 'status').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.[^.]*$/, '');
  const safeName = (baseName || 'status') + '.html';
  const fullPath = path.join(tmpDir, safeName);
  // Every exported document carries its own Content-Security-Policy (lib/status-html.js withExportCsp);
  // an interactive one (the survey) keeps its inline script under the interactive policy.
  const content = opts?.interactive
    ? prepareInteractiveHtmlForFile(html)
    : withExportCsp(sanitizeHtmlForFile(html));
  await fs.promises.writeFile(fullPath, content, 'utf8');
  // Written into a file already there by that name keeps its Finder alias flag: checked like any other.
  if (OpenGuard.refusal(fullPath)) return null;
  await shell.openPath(fullPath);
  return fullPath;
});

ipcMain.handle('hub:encryption-available', async () => ({
  ok: true,
  available: isEncryptionAvailable(),
}));

// --- Main data store (file-based) ---
// ── One-time keychain explanation ──────────────────────────────────────────
// Shows a native dialog before the OS credential-store permission prompt so
// users understand why macOS/Windows is asking for keychain access.
async function maybeShowKeychainExplanation(win) {
  if (!safeStorage.isEncryptionAvailable()) return;
  const flagPath = path.join(app.getPath('userData'), 'khayt-keychain-ok.flag');
  if (fs.existsSync(flagPath)) return;

  const storeName = process.platform === 'darwin' ? 'macOS Keychain'
                  : process.platform === 'win32'  ? 'Windows Credential Manager'
                  : 'your system keyring';

  try {
    await dialog.showMessageBox(win || undefined, {
      type: 'info',
      title: `${FLAVOR_NAME} — Secure Storage`,
      message: 'Your API keys are encrypted',
      detail:
        `${FLAVOR_NAME} encrypts sensitive credentials — ZATCA keys, printer API tokens, ` +
        `payment gateway secrets, and email passwords — using ${storeName}.\n\n` +
        `This is the same secure storage that protects your browser passwords and ` +
        `iCloud data. Nothing is sent to any server.\n\n` +
        `${process.platform === 'darwin'
          ? `macOS will ask for permission once. Click "Always Allow" so ${FLAVOR_NAME} can read these keys each time it opens.`
          : 'Your OS may ask for permission to access the credential store — please allow it.'}`,
      buttons: ['Allow Secure Access'],
      defaultId: 0,
    });
    fs.writeFileSync(flagPath, '1');
  } catch (e) {
    console.warn('[keychain] explanation dialog failed:', e?.message || e);
    // Do not block store load if the dialog cannot be shown.
  }
}

/**
 * The one-time owner migration (PrinterPermission.migrateLegacyOwner), main's
 * own write: under the lock, when no operator resolves to the owner, the
 * admin the lock made gets roleKey 'owner'. Never runs on a book that has an
 * owner, so it changes nothing twice.
 */
/** btoa operator PINs become real hashes, on disk, once (#2609 security
 * review). Returns id → new hash, so what the window gets matches the disk:
 * a window holding the old value would save it straight back. */
async function upgradeLegacyPinsOnDisk() {
  // Inside the write chain (re-review of #2608/#2609): a write queued ahead
  // of this is kept.
  let out = null;
  await updateStoreOnDiskAllowingLock((cur) => {
    const r = PrinterPermission.upgradeLegacyPins(cur, hashPinSalted);
    if (!r.changed) return cur;
    console.warn('PIN upgrade:', r.count, 'operator PIN(s) from the first releases now hashed');
    out = new Map();
    for (const o of r.store.operators) if (o && o.id) out.set(o.id, o.pinHash);
    return r.store;
  }, ['operators']);
  return out;
}

async function migrateLegacyOwnerOnDisk() {
  // Inside the write chain (lib/store-io.js updateStoreOnDiskAllowingLock).
  let operatorId = null;
  await updateStoreOnDiskAllowingLock((cur) => {
    const m = PrinterPermission.migrateLegacyOwner(cur);
    if (!m.changed) return cur;
    operatorId = m.operatorId;
    return m.store;
  }, ['operators']);
  if (!operatorId) return false;
  console.warn('owner migration: operator', operatorId, 'is the owner by roleKey now (a lock older than #2264)');
  return true;
}

// Once per process, before the first window reads the book: under the lock,
// nobody stays signed in across a restart (lib/main/printer-permission.js
// signedOutAtStart, #2608 security review).
let signedOutThisStart = false;
async function signOutAtStartOnDisk() {
  if (signedOutThisStart) return false;
  signedOutThisStart = true;
  // Inside the write chain: a write queued ahead of this (a LAN order
  // arriving as the window loads) is kept (re-review of #2608).
  let changed = false;
  await updateStoreOnDiskAllowingLock((cur) => {
    const r = PrinterPermission.signedOutAtStart(cur);
    if (!r.changed) return cur;
    changed = true;
    return r.store;
  }, ['settings.activeOperatorId']);
  return changed;
}

ipcMain.handle('hub:load-store', async (event) => {
  // No keychain explanation here. This handler reads raw JSON, validates it and
  // MASKS secrets for the renderer — it never decrypts, so it never touches the
  // keychain. The explanation used to await a modal on this path, which meant a
  // fresh install hung at boot forever if the dialog was missed or dismissed by
  // the OS. It now gates the operations that actually reach the keychain: save
  // (encrypt) and restore (decrypt), below.
  try {
    // Read the best available copy, transparently recovering from a crash (completed .tmp
    // or previous-generation .prev) and quarantining an unreadable primary so it's never
    // overwritten. This closes the window where a corrupt/partial read led the app to run
    // on empty state and then overwrite the good file on the next save.
    const rec = recoverStoreRaw(MAX_STORE_BYTES);
    if (!rec.data) {
      if (!rec.existed) {
        // Genuinely a fresh install. Record the version now, or the second
        // launch would read "never recorded" as an upgrade and copy a new book.
        try { fs.writeFileSync(path.join(app.getPath('userData'), LAST_APP_VERSION_FILE), app.getVersion() + '\n', 'utf8'); } catch (_) { /* best-effort */ }
        return null;
      }
      console.error('hub:load-store: store unreadable; quarantined to', rec.quarantined);
      return { __corrupt: true, error: 'Store unreadable', quarantined: rec.quarantined };
    }
    if (rec.source !== 'primary') console.warn('hub:load-store: recovered store from', rec.source, rec.quarantined ? `(quarantined ${rec.quarantined})` : '');
    // Remember which schema wrote this file, so a save cannot truncate a newer store.
    _diskStoreVersion = (rec.data && typeof rec.data.version === 'number') ? rec.data.version : null;
    // Insurance against THIS build's own migrations being wrong. Taken from
    // rec.data — the raw bytes just read — because the normalize step below drops
    // what it cannot read, and losing that is one of the things being
    // insured against. Best-effort: a shop must still be able to open its app if
    // the backups directory is unwritable, so a failure here is logged, not fatal.
    try { writePreUpgradeBackup(rec.data, _diskStoreVersion); }
    catch (e) { console.error('hub:load-store: pre-upgrade backup failed:', e && e.message || e); }
    try { writeAppVersionBackup(rec.data); }
    catch (e) { console.error('hub:load-store: app-version backup failed:', e && e.message || e); }
    // The bytes just read, not a second read of the file (board speed, Dec 3 review); a book
    // recovered from .prev is also the one main now holds, as the window does.
    syncLanServerStoreFromDisk(rec.data);
    // A lock older than roleKey: its translated admin becomes the owner, once,
    // on disk and in what the window gets (#2592 data review, MED-3).
    try { await migrateLegacyOwnerOnDisk(); } catch (e) { console.error('hub:load-store: owner migration failed:', e && e.message); }
    // The PIN upgrade runs BEFORE the sign-out: hashed first, so the pad can
    // check the person signed out next (#2608 + #2609).
    let upgradedPins = null;
    try { upgradedPins = await upgradeLegacyPinsOnDisk(); } catch (e) { console.error('hub:load-store: PIN upgrade failed:', e && e.message); }
    let signedOut = false;
    try { signedOut = await signOutAtStartOnDisk(); } catch (e) { console.error('hub:load-store: sign-out at start failed:', e && e.message); }
    let { normalized, warnings, errors } = normalizeStoreSnapshot(rec.data);
    if (normalized) normalized = PrinterPermission.migrateLegacyOwner(normalized).store;
    if (normalized && upgradedPins && Array.isArray(normalized.operators)) {
      normalized.operators = normalized.operators.map((o) => (o && upgradedPins.has(o.id) && o.pinHash !== upgradedPins.get(o.id)
        && require('./lib/pin-hash').decodeLegacyBtoaPin(o.pinHash) !== null ? { ...o, pinHash: upgradedPins.get(o.id) } : o));
    }
    if (normalized && signedOut) normalized = PrinterPermission.signedOutAtStart(normalized).store;
    if (!normalized) {
      console.error('hub:load-store: unrecoverable store shape:', errors.join('; '));
      return { __corrupt: true, error: errors[0] || 'Invalid store' };
    }
    if (errors.length) console.warn('hub:load-store: recovered with issues:', errors.join('; '));
    if (warnings.length) console.warn('hub:load-store:', warnings.join('; '));
    // Mask secrets — renderer must not receive plaintext credentials
    const masked = maskStoreSecretsForRenderer(normalized);
    if (rec.source && rec.source !== 'primary') {
      masked.__recovered = rec.source;
      // Recovering from .prev means the LAST save is gone. Sending the age lets the
      // app say so instead of showing a green tick over real loss.
      masked.__recoveredAt = rec.writtenAt || null;
    }
    return masked;
  } catch (e) {
    console.error('hub:load-store error:', e);
    return { __corrupt: true, error: String(e.message || e) };
  }
});


// Printer discovery and the webcam proxy used to be written out here; they are
// the same code, in lib/main/, registered at the point they used to occupy so
// the file still reads in the order things happen.
// Returns the two functions the rest of this file still calls — see the note in
// that module about why a low dependency count did not make it safe to move.
const { scanForPrinters, sweepForPrinters } = registerPrinterDiscovery({ app, ipcMain, sdcpClient });
registerWebcamProxy({ ipcMain, path, lanServerStore });

/* ── Installed themes ────────────────────────────────────────────────────────
 *
 * They live in userData rather than beside the app, because beside the app means
 * inside `app.asar` — read-only, and replaced whole on every update. That is why
 * the existing `themes/custom/index.json` has never had an entry: nobody could
 * add one and keep it.
 *
 * Every path here comes from lib/theme-store.js, which resolves and confines
 * them, and every stylesheet goes through lib/theme-package.js before a byte is
 * written. Neither check is repeated in this file; both are required by it.
 */
function themesRootDir() {
  const Store = require('./lib/theme-store.js');
  return Store.themesRoot(app.getPath('userData'));
}

ipcMain.handle('hub:themes-list', async () => {
  const Store = require('./lib/theme-store.js');
  const root = themesRootDir();
  const out = [];
  try {
    const entries = await fs.promises.readdir(root, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory() || !Store.isValidId(e.name)) continue;
      const dir = Store.themeDir(app.getPath('userData'), e.name);
      if (!dir) continue;
      let manifest = null;
      const problems = [];
      try {
        manifest = JSON.parse(await fs.promises.readFile(path.join(dir, Store.MANIFEST_NAME), 'utf8'));
      } catch (err) {
        problems.push({ id: 'unreadable', why: 'manifest.json is missing or will not parse' });
      }
      out.push(Store.describeInstalled(e.name, manifest, problems));
    }
  } catch (err) { /* no themes directory yet is not an error, it is a new install */ }
  return { ok: true, themes: out, root };
});

ipcMain.handle('hub:themes-install', async (_e, { text } = {}) => themeInstallFromText(text));

async function themeInstallFromText(text) {
  const Store = require('./lib/theme-store.js');
  const Pkg = require('./lib/theme-package.js');

  const parsed = Store.parseBundle(text);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  // The CSS is judged before anything is written, not after. An install that has
  // to be undone is an install that already ran.
  const judged = Pkg.inspectPackage({ manifest: parsed.manifest, files: parsed.files });
  if (!judged.ok) return { ok: false, error: Pkg.explain(judged), problems: judged.problems };

  const plan = Store.planInstall(app.getPath('userData'), parsed.manifest, parsed.files);
  if (!plan) return { ok: false, error: 'This theme could not be installed safely.' };

  try {
    await fs.promises.mkdir(plan.dir, { recursive: true });
    for (const w of plan.writes) await fs.promises.writeFile(w.path, w.contents, 'utf8');
  } catch (err) {
    return { ok: false, error: `Could not write the theme: ${(err && err.message) || err}` };
  }
  return { ok: true, id: parsed.manifest.id, name: parsed.manifest.name || parsed.manifest.id, dir: plan.dir };
}

/**
 * Pick a design file and install it, in one call.
 *
 * Deliberately not "pick a file" followed by "read that file". The second half
 * of that pair is a general-purpose read-any-file capability handed to the
 * renderer, which is a much larger thing to own than this feature needs — and
 * once it exists, every future bug in the renderer inherits it. The path never
 * leaves the main process instead.
 */
ipcMain.handle('hub:themes-install-file', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    filters: [{ name: 'Khayt design', extensions: ['khayttheme', 'json'] }],
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };

  const file = result.filePaths[0];
  let text;
  try {
    const stat = await fs.promises.stat(file);
    // A design is a stylesheet and a few fields. Anything of this size is not
    // one, and reading it into memory to find that out would be the bug.
    if (stat.size > 4 * 1024 * 1024) return { ok: false, error: 'That file is too large to be a design.' };
    text = await fs.promises.readFile(file, 'utf8');
  } catch (err) {
    return { ok: false, error: `Could not read that file: ${(err && err.message) || err}` };
  }
  // Straight into the same handler's logic — the checks live there and are not
  // repeated or relaxed here.
  return themeInstallFromText(text);
});

ipcMain.handle('hub:themes-read', async (_e, { id } = {}) => {
  const Store = require('./lib/theme-store.js');
  const Pkg = require('./lib/theme-package.js');
  const dir = Store.themeDir(app.getPath('userData'), id);
  if (!dir) return { ok: false, error: 'Unknown theme.' };

  let manifest;
  try {
    manifest = JSON.parse(await fs.promises.readFile(path.join(dir, Store.MANIFEST_NAME), 'utf8'));
  } catch (err) {
    return { ok: false, error: 'This theme is missing its manifest.' };
  }

  const files = {};
  for (const field of ['tokens', 'compat', 'shellCss']) {
    const name = manifest[field];
    if (!name || !Store.SAFE_FILENAME.test(String(name))) continue;
    const target = path.join(dir, String(name));
    if (!Store.isInsideRoot(dir, target)) continue;
    try { files[String(name)] = await fs.promises.readFile(target, 'utf8'); } catch (err) { /* reported below as missing */ }
  }

  // Judged AGAIN, on every read.
  //
  // The install-time check proved the file was safe when it arrived. It says
  // nothing about the file now: userData is a directory the owner can open, and
  // anything else running as that user can write to. A theme that passed once
  // and was edited afterwards would otherwise be loaded on that old verdict —
  // which is the same trust-on-first-use mistake as reviewing a dependency at
  // the version you installed and then upgrading it silently.
  //
  // It costs a regex pass over a few KB, once per theme change.
  const judged = Pkg.inspectPackage({ manifest, files });
  if (!judged.ok) {
    return { ok: false, error: Pkg.explain(judged), problems: judged.problems, changedSinceInstall: true };
  }
  return {
    ok: true,
    manifest,
    css: judged.files.map((name) => ({ name, text: files[name] })),
  };
});

ipcMain.handle('hub:themes-remove', async (_e, { id } = {}) => {
  const Store = require('./lib/theme-store.js');
  const dir = Store.themeDir(app.getPath('userData'), id);
  // A null dir means the id would not have been installable, so nothing under
  // that name can be ours to delete. Refusing beats deleting something else.
  if (!dir) return { ok: false, error: 'Unknown theme.' };
  try {
    await fs.promises.rm(dir, { recursive: true, force: true });
  } catch (err) {
    return { ok: false, error: `Could not remove the theme: ${(err && err.message) || err}` };
  }
  return { ok: true, id };
});

ipcMain.handle('hub:relocate-printers', async (_e, { machines, statusCache, requireOffline, timeoutMs } = {}) => {
  const Relocate = require('./lib/printer-relocate.js');
  const scan = await scanForPrinters(timeoutMs);
  if (!scan.ok) return scan;
  // mDNS first, then ask. A printer that announces nothing is still a printer,
  // and it is disproportionately the one whose owner needs this.
  const swept = await sweepForPrinters(machines, timeoutMs);
  const known = new Set(scan.printers.map((p) => String(p.host || '').toLowerCase()));
  scan.printers = scan.printers.concat(swept.filter((p) => !known.has(String(p.host || '').toLowerCase())));
  // TRUST BOUNDARY: `machines` is renderer-supplied, and is used here only to
  // decide which of the scan's own results to describe. Nothing is fetched from
  // it and nothing is written, so a forged entry can at most produce a proposal
  // the owner then declines.
  const list = Array.isArray(machines) ? machines : [];
  const plan = Relocate.planRelocations({
    machines: list,
    discovered: scan.printers,
    statusCache: statusCache || {},
    requireOffline: requireOffline !== false,
  });
  return {
    ok: true,
    printers: scan.printers,
    moves: plan.moves,
    noMoves: plan.noMoves,
    // Identities worth recording while the printers are still answering where
    // they are configured — the only moment a provable one is available.
    learned: Relocate.learnSerials({ machines: list, discovered: scan.printers }),
  };
});


// BNPL checkout links (Tabby, Tamara, Stripe) — lib/main/payment-links.js.
registerPaymentLinks({ ipcMain, resolveStoreSecret });
// The quote pay link: its secret, kept here, and the HMAC the shared rule
// leaves to the device — lib/main/quote-pay-link-sign.js. Signed from the book
// on disk, which the window flushes before it asks.
registerQuotePayLink({ ipcMain, crypto, readBook: () => readStoreDecryptedFromDisk(), updateStoreOnDisk });
// One allocator for invoice and quote numbers, inside the write chain (#3166 review): lib/main/invoice-numbers.js.
// This computer's own id (lib/main/linked-folders.js): a phone job owed BY it is numbered here.
// Its own record of when it first saw each phone job waiting on another computer (adopt): lib/main/owed-seen.js.
require('./lib/main/invoice-numbers.js').registerInvoiceNumbers({ ipcMain, updateStoreOnDisk,
  bookExists: () => fs.existsSync(dataFilePath()), computerId: () => linkedFolders.computerId(),
  owedSeen: require('./lib/main/owed-seen.js').createOwedSeen({ userDataDir: () => app.getPath('userData'), fs, path }),
  readBook: () => readStoreDecryptedFromDisk() });
// Pay link v2 (switched off unless KHAYT_PAYLINK_V2=1): this computer's own
// Ed25519 key and the shop's keys on Khayt Cloud — lib/main/quote-link-keys-ipc.js.
// The cloud address and token are read from the book here, never from the window.
require('./lib/main/quote-link-keys-ipc.js').registerQuoteLinkKeys({
  ipcMain, readBook: () => readStoreDecryptedFromDisk(), updateStoreOnDisk,
  transportFor: (url, token) => cloudClient.httpTransport(url, token),
  deviceName: () => String(require('os').hostname() || '').slice(0, 80),
});
// The nightly off-site backup (lib/main/offsite-backup.js): the Mac's, to the
// same files. Sealed with the Khayt Cloud key, so only while that is unlocked.
require('./lib/main/offsite-backup.js').registerOffsiteBackup({
  app, ipcMain, dialog, BrowserWindow,
  getDek: () => (cloudBackend ? cloudDek : null),
  readBookBytes: () => { try { return fs.readFileSync(dataFilePath()); } catch (_) { return null; } },
  // Counted before it replaces the book (lib/book-summary.js): the lists' lengths, nothing else.
  summarize: (bytes, unsent) => copySummary(safeJsonParse(Buffer.from(bytes).toString('utf8')), unsent),
  // Only reached by hub:offsite-restore: restored on disk here, masked for the window.
  decryptForWindow: async (bytes, event, people) => {
    const parsed = safeJsonParse(Buffer.from(bytes).toString('utf8'));
    const json = await restoreSnapshotForWindow(parsed, event, 'hub:offsite-restore', { people });
    if (!json) throw new Error('The off-site copy could not be restored');
    return json;
  },
  libraryBucket: () => {
    const b = printLibS3();
    if (!b) return null;
    const cfg = printLibS3Settings();
    let host = String(cfg.endpoint || '');
    try { host = new URL(host).host; } catch (_) { /* keep as typed */ }
    return { ...b, label: `${cfg.bucket} · ${host}` };
  },
  libraryDrive: () => printLibDrive(),
});
// Backing library models up into the Khayt Vault (lib/main/vault-backup.js):
// the Mac's library backup, to the same vault objects. Writes no record field.
const vaultBackup = require('./lib/main/vault-backup.js').createVaultBackup({
  outboundFetch: outboundGate.for('cloud'),
  app,
  readBook: () => { try { return readStoreDecryptedFromDisk(); } catch (_) { return null; } },
  getDek: () => (cloudBackend ? cloudDek : null),
  cloudToken: (token, url) => cloudToken(token, url),
  isVaultOn: () => printLibVaultOn(),
  itemDir: (id) => printLibItemDir(id),
  isModelFile: (n) => PLT.isModelFile(n),
  deviceId: 'desktop',
});
ipcMain.handle('hub:vault-backup', async (_e, { recordIds } = {}) => {
  try { return await vaultBackup.backUp(Array.isArray(recordIds) ? recordIds : []); }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// Khayt Vault share links (lib/main/vault-links.js): the Mac's share sheet and
// links sheet, for files already in the vault. Needs Khayt Cloud unlocked.
require('./lib/main/vault-links.js').registerVaultLinks({
  outboundFetch: outboundGate.for('cloud'),
  app, ipcMain, safeStorage,
  readBook: () => { try { return readStoreDecryptedFromDisk(); } catch (_) { return null; } },
  getDek: () => (cloudBackend ? cloudDek : null),
  cloudToken: (token, url) => cloudToken(token, url),
  isVaultOn: () => printLibVaultOn(),
});
// Every printer call takes the machine the window holds, whose credentials are
// masked; this puts the real ones back from the book on disk.
const machineSecrets = require('./lib/main/machine-secrets.js').createMachineSecrets({
  readDisk: () => readStoreDecryptedFromDisk(), isMasked: isStoreSecretMasked,
});

// A printer's smart plug (lib/main/smart-plug.js): read, switch, and the
// auto-off after a cooled print. Same LAN pinning and secret fill as printers.
// The "Before you update" items on the first launch of a new version, for the
// installs the update dialog never sees: the Microsoft Store and installers
// run by hand (lib/main/launch-gate.js).
require('./lib/main/launch-gate.js').registerLaunchGate({
  ipcMain,
  userDataDir: () => app.getPath('userData'),
  current: app.getVersion(),
  gates: (() => { try { return require('./lib/release-gates.json').gates || {}; } catch (_) { return {}; } })(),
  text: (() => { try { const f = require('./lib/release-gates.json'); return (f.i18n && f.i18n.gates) || null; } catch (_) { return null; } })(),
  // Asked once, as the app starts: the window writes a fresh install's first
  // book before it asks for the gate, and that is not an upgrade.
  hasBook: (() => { let had = false; try { had = fs.existsSync(dataFilePath()); } catch (_) { had = false; } return () => had; })(),
  // The app version that last opened the book, read as the app starts, before
  // this launch's app-version backup overwrites the marker (writeAppVersionBackup).
  // Every build since 3.11.6 writes it, so a 4.11.x book counts from 4.11.x and
  // is not asked about 4.11.0 again (review of 4.12.0, L1).
  lastKnownVersion: (() => { let v = null; try { v = fs.readFileSync(path.join(app.getPath('userData'), LAST_APP_VERSION_FILE), 'utf8').trim() || null; } catch (_) { v = null; } return () => v; })(),
  isNewer: (a, b) => isVersionNewer(String(a), String(b)),
  offeredVersion: () => require('./lib/updater').offeredUpdateVersion(),
});

require('./lib/main/smart-plug.js').registerSmartPlug({
  ipcMain,
  // Switching a printer's power is controlling it (P5); reading it is not.
  gate: (verb) => printerGate(verb),
  fill: (m) => machineSecrets.fill(m),
  resolveTarget: (host) => resolvePrinterTarget(host),
  statusCache: () => printerStatusCache,
  readMachines: () => { try { return (readStoreDecryptedFromDisk() || {}).machines || []; } catch (_) { return []; } },
  notify: (m) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('smart-plug-auto-off', { machineId: m.id, name: m.name || '' })),
});

// ── Telemetry (TELEMETRY-SPEC) ──────────────────────────────────────────────
// OFF by default and gated on explicit per-stream consent. Scrubbing happens HERE — the
// single trusted choke point — and the transport only ever accepts scrubber output, so an
// unscrubbed send is impossible by construction.
//
// There IS an endpoint now (khayt-cloud, POST /v1/telemetry) and lib/telemetry-sender.js
// flushes to it. Two things stay true regardless: nothing leaves without the matching
// per-stream consent, checked again at send time because consent can be withdrawn after an
// event was queued; and the ingest ships DORMANT server-side, so today the flush gets a 404,
// keeps the queue and waits. That is the designed state, not a failure — the field starts
// reporting when the flag flips, with no desktop release needed.
const TELEMETRY_QUEUE_FILE = () => path.join(app.getPath('userData'), 'telemetry-queue.json');

function telemetryConsent() {
  const tm = (lanServerStore && lanServerStore.settings && lanServerStore.settings.telemetry) || {};
  // The opt-in AND the "make no internet calls" switch (lib/outbound.js: the
  // switch can only take away). Blocked is DROPPED, never queued (D5):
  // enqueueTelemetry stores nothing a stream may not send, and the sender's
  // backoff does not grow, since it never tries.
  // The opt-in first: a shop that never opted in is not "blocked" by the
  // switch, and must not show hundreds of blocks in the Settings list.
  let crash = false, usage = false;
  try {
    crash = tm.crashOptIn === true && outboundGate.check('crash-reports').allowed;
    usage = tm.usageOptIn === true && outboundGate.check('usage-stats').allowed;
  } catch (_) { crash = false; usage = false; }
  return { crash, usage, installId: tm.installId || '' };
}

function readTelemetryQueue() {
  try { return JSON.parse(fs.readFileSync(TELEMETRY_QUEUE_FILE(), 'utf8')) || []; } catch { return []; }
}

function enqueueTelemetry(kind, rawPayload) {
  try {
    const consent = telemetryConsent();
    if (kind === 'crash' && !consent.crash) return;
    if (kind === 'usage' && !consent.usage) return;
    const Scrub = require('./lib/telemetry-scrub.js');
    // Fail closed: a scrubber throw drops the event rather than risking raw data.
    const payload = kind === 'crash'
      ? Scrub.buildCrashReport({ ...rawPayload, installId: consent.installId })
      : Scrub.buildUsageEvent({ ...rawPayload, installId: consent.installId });
    if (!payload) return;
    let q = readTelemetryQueue();
    q.push({ kind, payload, at: new Date().toISOString() });
    q = Scrub.dedupeCrashes(Scrub.boundQueue(q, 200));
    writePrivateSync(fs, TELEMETRY_QUEUE_FILE(), JSON.stringify(q));   // scrubbed, and still only this user's
  } catch (_) { /* telemetry must never break or crash the app */ }
}

// Opt-out purges everything queued locally, immediately.
// No role check on purpose: emptying this computer's queue can only mean LESS
// is sent, never more (security review of #2636, NIT).
ipcMain.handle('hub:telemetry-purge', async () => {
  try { fs.unlinkSync(TELEMETRY_QUEUE_FILE()); } catch (_) {}
  return { ok: true };
});

ipcMain.handle('hub:telemetry-record', async (_e, { kind, payload } = {}) => {
  enqueueTelemetry(kind === 'usage' ? 'usage' : 'crash', payload || {});
  return { ok: true };
});

/* ── Sending it ─────────────────────────────────────────────────────────────
 *
 * All of the policy lives in lib/telemetry-sender.js with its clock, its fetch
 * and its queue injected, so every branch is reachable from a test. What is left
 * here is the wiring: where the queue file is, what the consent is, and when to
 * try. `backoff` and `nextAttempt` are process state on purpose — a shop that
 * cannot reach the endpoint should not spend its next launch discovering that
 * again, but it SHOULD get a fresh attempt on a new launch, which is often
 * exactly what changed.
 */
let telemetryBackoffMs = 0;
let telemetryNextAttempt = 0;

async function flushTelemetry() {
  try {
    const Sender = require('./lib/telemetry-sender.js');
    const r = await Sender.flushOnce({
      readQueue: readTelemetryQueue,
      writeQueue: (q) => fs.writeFileSync(TELEMETRY_QUEUE_FILE(), JSON.stringify(q), 'utf8'),
      consent: telemetryConsent(),
      // outbound: usage-stats (and crash-reports: telemetryConsent checks both)
      fetchImpl: (...a) => { outboundGate.noteHost(a[0]); return fetch(...a); },
      appVersion: app.getVersion(),
      backoffMs: telemetryBackoffMs,
      nextAttemptAt: telemetryNextAttempt,
    });
    telemetryBackoffMs = r.backoffMs;
    telemetryNextAttempt = r.nextAttemptAt;
  } catch (_) { /* telemetry must never break or crash the app */ }
}

// ── Anonymous active-install count (lib/active-count.js) ────────────────────
// Its own file in userData, never the shop's book: the book syncs between
// machines, and this is one install's switch and one install's dates.
const ActiveCount = require('./lib/active-count.js');
const ACTIVE_COUNT_FILE = () => path.join(app.getPath('userData'), 'active-count.json');
let activeCountSending = false;
let activeCountWaits = 0;
// scripts/e2e-active-count-smoke.mjs points the sender at its own loopback
// server. Honoured for 127.0.0.1 only, so it can never redirect a real count.
const ACTIVE_COUNT_E2E = /^http:\/\/127\.0\.0\.1:\d+\//.test(process.env.KHAYT_ACTIVE_COUNT_E2E || '')
  ? process.env.KHAYT_ACTIVE_COUNT_E2E : '';
// Only an installed build counts: a developer's `npm start` and every CI and
// e2e run start unpackaged, and none of them is a shop using Khayt.
const activeCountReady = () => !!ACTIVE_COUNT_E2E || (ActiveCount.READY && app.isPackaged);

function readActiveCount() {
  try {
    const s = JSON.parse(fs.readFileSync(ACTIVE_COUNT_FILE(), 'utf8'));
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch (_) { return {}; }
}

function writeActiveCount(s) {
  try {
    const f = ACTIVE_COUNT_FILE();
    fs.writeFileSync(f + '.tmp', JSON.stringify({ off: !!s.off, lastCounted: s.lastCounted || null, doneDay: s.doneDay || null }));
    fs.renameSync(f + '.tmp', f);
  } catch (e) { console.warn('[active-count] could not save:', e && e.message); }
}

async function sendActiveCount() {
  if (activeCountSending) return;
  // The shop's switch, this computer's, and the count's own (D3). Checked
  // before due(), so a blocked count is not marked as tried.
  const gate = outboundGate.check('install-count');
  if (!gate.allowed) {
    // The book not read yet (a count due 30 s after launch can beat it on a
    // slow start): ask again shortly rather than an hour later. A few times
    // only; the hourly timer covers the rest.
    if (gate.reason === 'settings-unknown' && activeCountWaits < 12) {
      activeCountWaits += 1;
      setTimeout(() => { sendActiveCount().catch(() => {}); }, 5000).unref?.();
    }
    return;
  }
  activeCountWaits = 0;
  const today = ActiveCount.utcDay(Date.now());
  const state = readActiveCount();
  if (!ActiveCount.due(state, today, activeCountReady())) return;
  const body = ActiveCount.buildBody({ platform: process.platform, version: app.getVersion(), lastCounted: state.lastCounted, today });
  if (!body) { writeActiveCount(ActiveCount.after(state, today, 422)); return; }
  activeCountSending = true;
  let status = 0;
  try {
    // Node's fetch, not Chromium's: no cookie jar and no OS locale. The two
    // headers it does add are pinned to the Mac's fixed values, so every app's
    // count looks the same and says nothing about the machine.
    outboundGate.noteHost(ACTIVE_COUNT_E2E || ActiveCount.ENDPOINT);   // a kept count passes the belt
    // outbound: install-count
    const res = await fetch(ACTIVE_COUNT_E2E || ActiveCount.ENDPOINT, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'content-type': 'application/json', 'user-agent': 'Khayt', 'accept-language': 'en' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    status = res.status;
    if (status === 422) console.warn('[active-count] refused as malformed:', await res.text().catch(() => ''));
  } catch (_) { status = 0; /* offline: tried again within the hour */ }
  finally { activeCountSending = false; }
  // Read again: the switch may have moved while the request was out.
  writeActiveCount(ActiveCount.after(readActiveCount(), today, status));
}

// On launch, then hourly — which also catches the UTC day turning over in an
// app left open, and retries a launch that was offline. Unref'd: never the
// reason the app does not quit.
function startActiveCount() {
  if (!activeCountReady()) return;
  setTimeout(() => { sendActiveCount().catch(() => {}); }, ACTIVE_COUNT_E2E ? 500 : 30 * 1000).unref?.();
  setInterval(() => { sendActiveCount().catch(() => {}); }, 60 * 60 * 1000).unref?.();
}

// The Settings list (P8 PR 5 draws it): every purpose, its state and how
// often the switch has refused it this session. And this computer's own
// stricter switch, which is not in the book.
ipcMain.handle('hub:outbound-describe', async () => {
  const st = (lanServerStore && lanServerStore.settings) || {};
  const net = st.network && typeof st.network === 'object' && !Array.isArray(st.network) ? st.network : {};
  const loc = outboundGate.local();
  let lastChecked = null, blockedSince = null;
  try { const U = require('./lib/updater'); lastChecked = U.lastUpdateCheckAt(); blockedSince = U.updatesBlockedSince(); } catch (_) { /* none */ }
  let library = false;
  try { library = !!printLibS3() || !!printLibDrive(); } catch (_) { library = false; }
  return {
    rows: outboundGate.describe(),
    local: { offline: loc.offline === true, changedAt: loc.changedAt || null },
    // The shop's switch as MAIN reads it from the saved book, so the page never
    // shows a change a refused or failed save did not keep (review of #2633).
    shop: {
      offline: require('./lib/outbound.js').isOffline(st, { local: {} }),
      keep: require('./lib/outbound.js').keptOf(st),
      changedAt: typeof net.changedAt === 'string' ? net.changedAt : null,
      changedBy: typeof net.changedBy === 'string' ? net.changedBy : null,
    },
    // For the Updates row's "Last checked" and the 30-day red row and banner (D2).
    updatesLastCheckedAt: lastChecked,
    updatesBlockedSince: blockedSince,
    // Set up where only main can see it: the library's own bucket or Drive.
    setup: { storageLibrary: library },
  };
});
ipcMain.handle('hub:outbound-set-local', async (_e, patch) => {
  // Only the owner changes the switch under the staff lock, this computer's
  // own included (Turki, Nov 22 round 2). The book's settings.network is held
  // by the save guard (PrinterPermission SECURITY_SETTINGS).
  if (!PrinterPermission.mayChangeNetwork(bookForPrivacyCheck())) return { ok: false, error: 'not_permitted' };
  try { return { ok: true, local: outboundGate.setLocal(patch) }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

/* The book the owner-only switches are judged against. Main's copy is `{}`
 * until a window loads the book, and on a fresh install nothing loads it
 * before the first save, so `{}` read as "locked, nobody signed in" and
 * refused even with no lock (security review of #2636, LOW-1). The disk when
 * main has not read it yet; no book at all is no lock. */
function bookForPrivacyCheck() {
  if (lanServerStore && lanServerStore.settings) return lanServerStore;
  let disk = null;
  try { disk = readStoreDecryptedFromDisk(); } catch (_) { disk = null; }
  if (disk && disk.settings) return disk;
  try { if (fs.existsSync(dataFilePath())) return null; } catch (_) { return null; }   // a book we cannot read: refused
  return { settings: {} };
}

ipcMain.handle('hub:active-count-get', async () => ({ ready: activeCountReady(), on: !readActiveCount().off }));
ipcMain.handle('hub:active-count-set', async (_e, on) => {
  // Owner-only under the staff lock, like the outbound switch (Turki, Nov 22).
  // It is this computer's own file, so no save guard sees it: the check is here.
  if (!PrinterPermission.mayChangePrivacy(bookForPrivacyCheck())) return { ok: false, error: 'not_permitted' };
  // Off keeps the dates, so turning it back on does not count this as new.
  writeActiveCount({ ...readActiveCount(), off: !on });
  if (on) sendActiveCount().catch(() => {});
  return { ok: true, on: !!on };
});

// Once shortly after launch — late enough that it is never racing the window
// onto the screen — and then hourly. The interval is unref'd so it can never be
// the reason the app does not quit.
function startTelemetryFlush() {
  const consent = telemetryConsent();
  if (!consent.crash && !consent.usage) return;
  setTimeout(flushTelemetry, 60 * 1000).unref?.();
  const t = setInterval(flushTelemetry, 60 * 60 * 1000);
  t.unref?.();
}

// Never crash the app in order to report a crash.
process.on('uncaughtException', (err) => {
  console.error('uncaughtException:', err);
  enqueueTelemetry('crash', {
    type: 'uncaughtException', name: err && err.name, message: err && err.message,
    stack: err && err.stack, process: 'main', appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    osFamily: process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux',
    osMajor: String(require('os').release() || '').split('.')[0],
  });
});
process.on('unhandledRejection', (reason) => {
  console.error('unhandledRejection:', reason);
  const err = reason instanceof Error ? reason : new Error(String(reason));
  enqueueTelemetry('crash', {
    type: 'unhandledRejection', name: err.name, message: err.message, stack: err.stack,
    process: 'main', appVersion: app.getVersion(), electronVersion: process.versions.electron,
    osFamily: process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux',
    osMajor: String(require('os').release() || '').split('.')[0],
  });
});

// Mint a scoped API token. Crypto + hashing live in the main process; the renderer
// receives the plaintext ONCE (to show the owner) plus the hash-only record to persist.
ipcMain.handle('hub:mint-api-token', async (_e, { label, scopes } = {}) => {
  try {
    const ApiTokens = require('./lib/api-tokens.js');
    // The owner's alone (rbac security/edit), read from the book on disk —
    // the window flushes its save first, so a just-signed-in owner is seen.
    let book = null;
    try { book = readStoreDecryptedFromDisk(); } catch (_) { book = null; }
    if (!ApiTokens.mayManageTokens(book)) return { ok: false, error: 'not_allowed' };
    const { token, record } = ApiTokens.generateToken({ label, scopes });
    return { ok: true, token, record };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

// Set at load time from the store actually on disk. A store written by a NEWER Khayt
// may hold what this build does not know about. A list it added is carried along
// (lib/store-validate.js isUnknownList); anything else it added at the top of the book is dropped on
// load, so saving once would delete that version's data permanently. Refuse instead.
let _diskStoreVersion = null;

/**
 * Every guard a book that came from the WINDOW passes before it is written:
 * the save (hub:save-store) and the pre-install flush (lib/updater.js). Its
 * secrets are merged from disk; then, against the book on disk (or main's own
 * copy when the disk cannot be read, #2592 M1):
 *   - no settings object over a book that has one is REFUSED (#2592 H1: it
 *     wiped every setting, and skipped both guards);
 *   - API tokens: only the owner adds or revokes (ApiTokens.guardTokenSave);
 *   - the lock, roles, PINs, sign-in and printer connections
 *     (PrinterPermission.guardSave).
 * Returns { store } or { error }. A guard that throws refuses.
 */
function guardWindowStore(normalized) {
  /* THE BOOK ON DISK, READ ONCE (desktop hang plan B, Nov 30). The secrets'
   * merge and the guards each read and parsed the whole file: two reads of a
   * 7 MB book on every save, ~0.4 s of main's time at 16k models. This is
   * synchronous, so nothing can write the file between what were the two
   * reads: one read is what both saw. Each still gets its OWN copy, because
   * the merge hands parts of its copy on by reference.
   *
   * A read that fails does NOT throw: readStoreRawFromDisk catches and gives
   * null for a missing, unreadable, corrupt, partial, oversized (> 50 MB) or
   * too-deep file. The merge then has nothing to put back, and masked
   * secrets the window sent would be written as they are. That is as it was
   * before this read was shared (both reads saw the same null); refusing
   * such a save is its own change (security review of #2793). */
  const disk0 = readStoreDecryptedFromDisk();
  // FAIL CLOSED: the book file is there but read as nothing, and this save
  // still holds masks only that file could put back. Written, the masks would
  // replace the shop's real secrets. Refused, and the file is left as it is
  // (lib/store-io.js masksOverUnreadable; "could not read your data file").
  if (masksOverUnreadable(normalized, disk0)) {
    console.error('store guard: the data file could not be read and this save holds masked secrets: refused');
    return { error: 'store_unreadable' };
  }
  let merged = mergeStoreSecretsFromDisk(normalized, disk0 ? JSON.parse(JSON.stringify(disk0)) : disk0);
  const refused = [];
  let guardDisk = disk0;
  if (!guardDisk || !guardDisk.settings) guardDisk = (lanServerStore && lanServerStore.settings) ? lanServerStore : guardDisk;
  if (guardDisk && guardDisk.settings && !(normalized && normalized.settings && typeof normalized.settings === 'object' && !Array.isArray(normalized.settings))) {
    console.error('store guard: refused a book with no settings');
    return { error: 'settings_missing' };
  }
  try {
    const ApiTokens = require('./lib/api-tokens.js');
    const guarded = ApiTokens.guardTokenSave(merged, guardDisk);
    if (!guarded) return { error: 'settings_missing' };
    if (guarded !== merged) { console.warn('store guard: API token change refused for this role'); refused.push('settings.lanApi.apiTokens'); }
    merged = guarded;
  } catch (e) {
    console.error('store guard: token guard failed:', e && e.message);
    return { error: 'token_guard_failed' };
  }
  try {
    const g = PrinterPermission.guardSave(merged, guardDisk, { verified: operatorVerified, consume: consumeVerified, people: { proven: ownerProvenLately(), pulled: pulledPeople } });
    if (!g.store) return { error: 'settings_missing' };
    if (g.refused.length) { console.warn('store guard: refused for this role:', g.refused.join(', ')); refused.push(...g.refused); }
    merged = g.store;
  } catch (e) {
    console.error('store guard: role guard failed:', e && e.message);
    return { error: 'role_guard_failed' };
  }
  // A switch main applied from Khayt Cloud is not moved back by a window
  // still holding the older one (lib/network-switch.js keepNewerNetwork).
  try {
    const kept = require('./lib/network-switch.js').keepNewerNetwork(merged, guardDisk, Date.now());
    if (kept !== merged) {
      // The window held an older switch: it is told the kept one, so it does
      // not show what was not saved (correctness review of #2645, L2).
      const n = kept.settings && kept.settings.network;
      setImmediate(() => BrowserWindow.getAllWindows().forEach((w) => { try { w.webContents.send('hub:network-applied', n); } catch (_) { /* gone */ } }));
    }
    merged = kept;
  } catch (e) { console.error('store guard: network guard failed:', e && e.message); }
  // What was put back as it is on disk: the window reloads and says so
  // (#2592 review), instead of showing an edit that was never kept.
  return { store: merged, refused };
}

ipcMain.handle('hub:save-store', async (event, data) => {
  // A save is when a credential changes: the next printer call reads it fresh.
  machineSecrets.forget();
  try {
    if (typeof _diskStoreVersion === 'number' && _diskStoreVersion > STORE_VERSION) {
      const msg = `This data file was written by a newer version of ${FLAVOR_NAME} (v${_diskStoreVersion}); this build supports v${STORE_VERSION}. Not saving, so nothing is lost — please update ${FLAVOR_NAME}.`;
      console.error('hub:save-store:', msg);
      return { ok: false, error: msg };
    }
    // Once the quit flush has completed the renderer's state is already on disk.
    // Anything arriving after it is redundant — in practice the `pagehide`
    // backstop in app-boot.js firing as the window tears down. A write killed
    // by app.quit() mid-way leaves an orphaned temp behind (the book itself is
    // never moved away any more; atomicWriteStore links .prev beside it), and
    // there is no reason to start one. Refusing costs nothing (the snapshot is
    // identical).
    // NOT ok (#3091 review): nothing was written, and a caller that waits for its save to land
    // (the cloud's commitView) must not be told it did. The window says nothing about it.
    if (_flushedForQuit) return { ok: false, skipped: 'quit-flush-already-completed' };

    const { normalized, errors } = normalizeStoreSnapshot(data);
    if (!normalized) {
      console.error('hub:save-store: unrecoverable store shape:', errors.join('; '));
      return { ok: false, error: errors[0] || 'Invalid store' };
    }
    if (errors.length) console.warn('hub:save-store: salvaged with issues:', errors.join('; '));
    // Creating or revoking an API token is the owner's (rbac security/edit,
    // as on the Mac): a save from a role that may not changes the token list
    // back to what is on disk, whatever the window sent.
    // Every guard a book from the WINDOW goes through (guardWindowStore).
    const guarded = guardWindowStore(normalized);
    if (guarded.error) return { ok: false, error: guarded.error };
    let merged = guarded.store;
    // First real keychain write. Explain once, before encryptForDisk triggers
    // the OS permission prompt — but only when there is actually a plaintext
    // secret to encrypt, so a shop that never configures a credential is never
    // asked. Never awaited on the load path, so it cannot stall boot.
    // ...but NOT while quitting. This handler is also what the quit flush runs
    // through, and a modal here has no one to dismiss it: the renderer waits on
    // a reply that cannot come, before-quit's 10s bound fires, and app.quit()
    // runs with the write never started — the pending edit is lost, which is
    // precisely what the quit handshake exists to prevent. The explanation is
    // informational; losing the save is not. Explain next launch instead.
    if (!_quittingNow && hasPlaintextSecrets(merged)) {
      await maybeShowKeychainExplanation(BrowserWindow.fromWebContents(event.sender));
    }
    // Built INSIDE the write chain (lib/store-io.js atomicWriteStoreWith; release review
    // Dec 2, desktop MED-1): what only main writes (the LAN outbox, the job fields main
    // writes) is taken again from the newest book at write time, so a phone's move written
    // while this save waited is not overwritten with the older copy read above.
    let tooLarge = false;
    let written = 0;
    try {
      // Atomic + durable: fsync'd temp swap, with .prev and older rollbacks (lib/store-io.js).
      await atomicWriteStoreWith(() => {
        reconcileMainOwned(merged);
        const serialized = JSON.stringify(encryptForDisk(merged));
        written = Buffer.byteLength(serialized, 'utf8');   // bytes on disk: Arabic is multi-byte
        // Write-side guard: mirror the 50 MB read-side limit from hub:load-store.
        // Prevents runaway data-URL or blob embedding from silently bloating the store.
        if (serialized.length > MAX_STORE_BYTES) { tooLarge = true; throw new Error('Store too large'); }
        return serialized;
      }, () => { lanServerStore = merged; });  // keep LAN server in sync (plaintext in-memory), inside the chain
    } catch (e) {
      if (tooLarge) {
        console.error('hub:save-store: refusing to write store exceeding 50 MB');
        return { ok: false, error: 'Store too large' };
      }
      throw e;
    }
    try { outboundGate.observe({ fromSave: true }); } catch (_) { /* the switch's last sync: see lib/main/outbound-fetch.js */ }
    const out = guarded.refused && guarded.refused.length ? { ok: true, refused: guarded.refused } : { ok: true };
    // The save always runs; a disk nearly full is SAID (once a session, by the window), and the
    // daily backup skips itself (Dec 3 review, item 16).
    const room = diskRoom(written);
    if (room.low) { out.diskLow = true; out.freeBytes = room.free; }
    return out;
  } catch (e) {
    console.error('hub:save-store error:', e);
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('hub:store-size', async () => {
  try {
    return fs.statSync(dataFilePath()).size;
  } catch { return 0; }
});

ipcMain.handle('hub:reveal-store-file', async () => {
  const fp = dataFilePath();
  if (fs.existsSync(fp)) shell.showItemInFolder(fp);
  else shell.openPath(path.dirname(fp));
  return true;
});

// --- Feature 2: File vault (per-order 3D files) ---
const fileVaultDir = () => ensureDir('file-vault');
ipcMain.handle('hub:copy-file-to-vault', async (_e, { srcPath, orderId }) => {
  // Checked where the file REALLY is: a `model.stl` in Downloads that links to
  // a key file would otherwise be copied into the job (lib/safe-file-path.js).
  const r = SafeFilePath.realFileWithin(srcPath, {
    dirs: [app.getPath('userData'), app.getPath('documents'), app.getPath('downloads'), app.getPath('desktop'), app.getPath('temp')],
    exts: SafeFilePath.VAULT_EXTS, fs, path,
  });
  if (!r.ok) return { ok: false, error: r.error };
  const src = r.real;
  const safeId = path.basename(String(orderId || '')).replace(/[^a-zA-Z0-9_-]/g, '_');
  const orderVaultDir = path.join(fileVaultDir(), safeId);
  if (!fs.existsSync(orderVaultDir)) fs.mkdirSync(orderVaultDir, { recursive: true });
  // A second file of the same name is a second file, not a replacement: two
  // `part.stl`s from different folders used to leave only the last one.
  const filename = safeNames.uniqueName(path.basename(src), (n) => fs.existsSync(path.join(orderVaultDir, n)));
  const destPath = path.join(orderVaultDir, filename);
  fs.copyFileSync(src, destPath, fs.constants.COPYFILE_EXCL);
  const stat = await fs.promises.stat(destPath);
  return { destPath, filename, size: stat.size };
});
ipcMain.handle('hub:list-vault-files', async (_e, orderId) => {
  const safeId = path.basename(String(orderId || '')).replace(/[^a-zA-Z0-9_-]/g, '_');
  const orderVaultDir = path.join(fileVaultDir(), safeId);
  if (!fs.existsSync(orderVaultDir)) return [];
  const files = await fs.promises.readdir(orderVaultDir);
  return Promise.all(files.map(async (f) => {
    const fullPath = path.join(orderVaultDir, f);
    const stat = await fs.promises.stat(fullPath);
    return { filename: f, fullPath, size: stat.size };
  }));
});
ipcMain.handle('hub:delete-vault-file', async (_e, fullPath) => {
  const safe = path.resolve(String(fullPath || ''));
  const vaultRoot = path.resolve(fileVaultDir());
  // Path-confinement: only allow deletions inside the vault directory
  if (!safe.startsWith(vaultRoot + path.sep)) return false;
  // Report the truth. Swallowing the error and returning true removed the entry from the
  // UI and told the owner the file was deleted while it remained on disk — a locked file
  // on Windows, or a permissions error, both common. Khayt promises customers in the
  // intake notice that their data can be deleted on request, so a delete that only
  // pretends to succeed undermines that.
  try { await fs.promises.unlink(safe); } catch (e) {
    if (e && e.code === 'ENOENT') return true; // already gone — the desired end state
    console.error('hub:delete-vault-file:', e);
    return false;
  }
  return true;
});

/**
 * How big a print file may be to be READ AT ALL, where there used to be four
 * different answers.
 *
 *   hub:intake-model-bytes   150 MB   dropping a file on the calculator
 *   hub:parse-print-file      50 MB   Browse…, and every library import
 *   hub:printlib-read-bytes   60 MB   an STL's mesh, identity key, thumbnail
 *   hub:extract-thumbnail     50 MB   a 3MF's embedded picture
 *
 * Four numbers written at four different times for the same act of reading the
 * same file, so the same 60 MB STL was read when dropped and refused when
 * picked — while `hub:parse-print-file`, the one refusing it, carries a comment
 * saying Browse… and drag-drop "read the identical file through the identical
 * intake, and a shop should not get a different answer for having used a
 * different button".
 *
 * 150 MB is the number that was already in production on the busiest of the
 * four. Measured rather than assumed: lib/model-intake.js reads a 60 MB binary
 * STL (1.2M triangles) in 394 ms, and base64 for the IPC hop costs 8 ms to
 * encode and 14 ms to decode at that size. The low three were arbitrary, not
 * protective.
 *
 * The limit was never the whole bug. Every refusal here is shaped like an
 * answer — `{ok:false,…}` is truthy, `null` is what a missing file returns,
 * `empty` is what a 3MF with no thumbnail returns — and every caller read them
 * as answers, so a big file joined the library looking imported and holding
 * nothing. Whatever this number is, a refusal has to be able to SAY it is one.
 *
 * This is 1 GB and not 150 MB because reading stopped being expensive: see
 * MESH_ANALYSIS_MAX_BYTES below for the one operation that still is, and why it
 * is a SECOND number rather than this one lowered back down.
 */
const PRINT_FILE_MAX_BYTES = 1024 * 1024 * 1024;
const PRINT_FILE_MAX_LABEL = '1 GB';

/**
 * KEEPING every triangle is a different question from MEASURING the mesh, and
 * only one of them is expensive.
 *
 * Measuring is a running total: volume, area, bounding box and a count, folded
 * in one triangle at a time — see lib/stl-parse.js, where that loop stopped
 * materialising a list nobody had asked for. It costs the file buffer and
 * nothing else, which is why the ceiling above is now a generous bound on a
 * read rather than a limit on what can be understood.
 *
 * The overhang report and the rendered thumbnail are the two things that need
 * the triangles themselves, and a list of them costs roughly six times the
 * file's own size in heap. 150 MB is the number the drop-a-file path has been
 * running with in production all along, so it is the one with evidence behind
 * it.
 *
 * PAST THIS LINE THE FILE IS STILL READ. It gets its print time, weight,
 * material, volume, bounding box and identity key; what it does not get is the
 * picture and the overhang lines. Refusing the whole file because one optional
 * report is expensive is how a 200 MB model ended up unaddable — and this is a
 * separate number from the one above precisely so it cannot do that again.
 */
const MESH_ANALYSIS_MAX_BYTES = 150 * 1024 * 1024;

// --- 3.1: Print-file library (standalone, order-independent) ---
// A per-record subfolder under userData/print-files-vault/<id>/ holds the model
// file plus its generated thumbnail/photo. All handlers are path-confined to that
// root; nothing here touches the network (offline contract).
const PLL = require('./lib/print-library-location');
const PLM = require('./lib/print-library-migrate');
const PLT = require('./lib/print-library-tier');
const SPROV = require('./lib/storage-providers');
const GD = require('./lib/gdrive-client');
const ZIPR = require('./lib/zip-read');
const ZIPI = require('./lib/zip-intake');
const S3C = require('./lib/s3-client');

/** The built-in vault — where the library lived when it could only live here. */
const printLibDefaultRoot = () => ensureDir('print-files-vault');

/** settings.printLibrary, from main's live copy of the store, or off disk on the
 *  first call before the renderer has saved anything. */
function printLibSettings() {
  const cached = lanServerStore && lanServerStore.settings && lanServerStore.settings.printLibrary;
  if (cached) return cached;
  try { return readStoreDecryptedFromDisk()?.settings?.printLibrary || {}; } catch (_) { return {}; }
}

const printLibRoots = () => PLL.resolveRoots(printLibSettings(), printLibDefaultRoot());

/**
 * Can the library be written to right now?
 *
 * Probed rather than assumed: a share that was mounted at launch can be gone by
 * the time someone adds a file. Returns the verdict AND the folder, because a
 * message that does not name the folder sends the shop to the app's settings
 * when the problem is in the Finder.
 */
function printLibStatus() {
  const { primary, isCustom } = printLibRoots();
  // The built-in folder is ours to create; a folder the shop chose is not, and
  // silently creating it would hide a mistyped path or an unmounted share.
  if (!isCustom) { printLibDefaultRoot(); return { ok: true, reason: 'ok', root: primary }; }
  let probe = { exists: false, isDirectory: false, writable: false };
  try {
    const st = fs.statSync(primary);
    probe = { exists: true, isDirectory: st.isDirectory(), writable: false };
    fs.accessSync(primary, fs.constants.W_OK);
    probe.writable = true;
  } catch (_) { /* leave the probe as it stands */ }
  const v = PLL.verdict(probe);
  return { ok: v.ok, reason: v.reason, root: primary, error: PLL.explain(v.reason, primary) };
}

/** Throws a message worth showing when the library cannot be written to. */
function requirePrintLib() {
  const st = printLibStatus();
  if (!st.ok) throw new Error(st.error || 'The print library folder is unavailable.');
  return st.root;
}

// Reads do NOT go through requirePrintLib(). A read that throws when the share is
// away turns "no files here" into an unhandled rejection in every caller that
// merely wanted to know whether a record has a file. Writes refuse loudly;
// reads simply find nothing, and hub:printlib-status is what tells the shop why
// the library looks empty.
const printLibDir = () => printLibRoots().primary;
const printLibItemDir = (id) => path.join(printLibRoots().primary, PLL.itemDirName(id));

/** Is this path part of the library, wherever the library has ever lived? */
const printLibContains = (p) => PLL.insideLibrary(p, printLibRoots().roots);

/* Linked folders (parity item 7): models indexed WHERE THEY ARE. lib/main/linked-folders.js keeps
 * this computer's id (userData, never the book), picks and walks folders, and says which paths the
 * renderer may READ: this computer's own linked folders, taken from main's copy of the book. */
const linkedFolders = require('./lib/main/linked-folders').createLinkedFolders({
  fs, path, crypto: require('crypto'),
  userDataDir: () => app.getPath('userData'),
  settings: printLibSettings,
  // The one-set rule reads printFiles from main's own copy of the book, never the renderer's.
  book: () => {
    if (lanServerStore && Array.isArray(lanServerStore.printFiles)) return lanServerStore;
    try { return readStoreDecryptedFromDisk() || {}; } catch (_) { return {}; }
  },
  libraryRoots: () => printLibRoots().roots,
  hashFile: (p) => require('./lib/main/stream-hash').hashFile(p),
  platform: process.platform,
  hostname: () => require('os').hostname(),
  home: require('os').homedir(),
  env: process.env,
});
/** READ only: the library, or a file in one of this computer's linked folders. Never for a
 *  write, a move or a delete: those stay printLibContains, so no linked file is ever changed. */
const printLibReadable = (p) => printLibContains(p) || linkedFolders.readable(p);
/** Ready to read: the library's own files may come back from online storage first; a linked
 *  file is read where it is or not at all (nothing is ever written into a linked folder). */
/** The bytes of a readable file: the library's read as before; a linked file from the descriptor
 *  that was checked (lib/main/linked-folders.js readFile), so it cannot be swapped in between. */
async function printLibReadBytes(p, maxBytes) {
  if (!printLibContains(p)) return linkedFolders.readFile(p, { maxBytes });
  try {
    const stat = await fs.promises.stat(p);
    if (stat.size > maxBytes) return { ok: false, reason: 'too-large' };
    return { ok: true, buf: await fs.promises.readFile(p) };
  } catch (_) { return { ok: false, reason: 'unavailable' }; }
}
const printLibReadyToRead = (p) => (printLibContains(p)
  ? printLibRehydrate(p)
  : Promise.resolve(fs.existsSync(p) ? { ok: true, restored: false } : { ok: false, error: 'File not found.' }));

/** The same record folder under the mirror, or null when no mirror is set. */
function printLibMirrorItemDir(id) {
  const { mirror } = printLibRoots();
  return mirror ? path.join(mirror, PLL.itemDirName(id)) : null;
}

/**
 * The saved object-storage config, with a broken endpoint healed on the way out.
 *
 * A shop that pasted its whole endpoint into the Region box saved an address
 * carrying the provider's suffix twice — one that resolves to nothing — with
 * `enabled: true`. There is no way for them to find out: the library simply
 * never syncs, and no screen says so. `varsFromPastedEndpoint` fixes the shop
 * that does it from now on, because it runs when the settings page SAVES; it
 * does nothing for the book that already holds the bad value, and nobody
 * reopens that tab to press Save on a feature they think is working.
 *
 * So it is healed where it is READ. `SPROV.repair` recomposes the address from
 * the provider and the variable it can recover, returns a working config
 * untouched, and returns anything it cannot make sense of exactly as it is
 * rather than replacing it with a guess.
 *
 * Read-time rather than a migration on load, because the same book is opened by
 * builds that do not have this fix and a migration would have to win a race
 * with them. Healing at the point of use cannot lose one.
 */
function printLibS3Settings() {
  return SPROV.repair((printLibSettings() || {}).s3 || {}) || {};
}

/** The bucket the library is backed up to, or null. */
function printLibS3(opts) {
  const cfg = printLibS3Settings();
  // `evenIfOff`: a configured bucket that is not the remote IN USE. Only for
  // fetching back a model that was moved there before the shop switched.
  if (!cfg || (!cfg.enabled && !(opts && opts.evenIfOff)) || !S3C.isConfigured(cfg)) return null;
  return { client: S3C.createS3(cfg), prefix: cfg.prefix || '', kind: 's3' };
}

/** The connected Google Drive, or null. */
// The Drive client, kept between calls.
//
// Not an optimisation so much as a correctness-of-cost thing: the client caches
// the access token and the folder id in its own closure, and printLibDrive() is
// called once PER FILE during a sweep. Building a fresh one each time would
// re-authenticate and re-find the folder for every model — three extra round
// trips per file, on the one operation that runs over the whole library.
//
// Keyed on the credentials so that reconnecting a different account, or turning
// Drive off, does not keep serving the old one.
let printLibDriveCache = { key: '', client: null };

function printLibDrive(opts) {
  const cfg = (printLibSettings() || {}).gdrive;
  if (!cfg || (!cfg.enabled && !(opts && opts.evenIfOff)) || !GD.isConfigured(cfg)) return null;
  const key = `${cfg.clientId}\u0000${cfg.refreshToken}\u0000${cfg.folderName || ''}`;
  if (printLibDriveCache.key !== key) {
    printLibDriveCache = { key, client: GD.createDrive(cfg) };
  }
  return { client: printLibDriveCache.client, prefix: cfg.prefix || '', kind: 'gdrive' };
}

/**
 * Wherever this library's remote copy lives.
 *
 * S3 and Drive expose the same four methods over the same opaque keys, so
 * everything downstream — the mirror, the tiering sweep, rehydration — is
 * written once and does not know which it is holding. That is the entire reason
 * lib/gdrive-client.js bothers to imitate the S3 client's head() shape.
 *
 * Both configured is a real configuration and not an error: S3 for the off-site
 * backup, Drive for the storage the shop already pays for. The bucket wins,
 * because it is the one that was there first and the one a shop is more likely
 * to have sized for the whole library.
 */
function printLibRemote() {
  // A library the Mac keeps in the Khayt Vault has no remote here: this app
  // has no vault client, and copying to a bucket or Drive beside it would
  // split the library in two (the Mac's choose() turns them off; this is the
  // same rule, read rather than written). Bringing back older files from a
  // bucket or Drive still works — printLibRemotesFor asks them even when off.
  if (printLibVaultOn()) return null;
  return printLibS3() || printLibDrive();
}

/** Whether the Mac has made the Khayt Vault this library's remote. */
function printLibVaultOn() {
  const v = (printLibSettings() || {}).vault;
  return !!(v && v.enabled === true);
}

/**
 * What a tiered model's sidecar records as where it went: 'gdrive' for Drive,
 * the bucket's endpoint for a bucket. The Mac reads it by the same rule
 * (CloudLibrary.route): "gdrive" is Drive, anything else non-empty a bucket.
 * This wrote the bucket endpoint for a model that had gone to Drive.
 */
function printLibSidecarProvider(remote) {
  return remote && remote.kind === 'gdrive' ? 'gdrive' : (printLibS3Settings().endpoint || '');
}

/**
 * The remotes to ask for a tiered model, in order: the one its sidecar names,
 * then the other, so a model moved before the shop switched remotes still
 * comes back. An empty provider (an older sidecar) starts with the remote in
 * use. Same order as the Mac's CloudLibrary.remoteOrder. A configured remote
 * that is not in use is asked too: it is where those older models are.
 */
function printLibRemotesFor(provider) {
  const p = String(provider || '').trim();
  const cur = printLibRemote();
  const first = p === 'gdrive' ? 'gdrive' : (p ? 's3' : ((cur && cur.kind) || 's3'));
  const drive = printLibDrive({ evenIfOff: true });
  const s3 = printLibS3({ evenIfOff: true });
  return (first === 'gdrive' ? [drive, s3] : [s3, drive]).filter(Boolean);
}

/**
 * Copy a file that was just written to wherever the shop keeps its backups.
 *
 * A folder and a bucket are the same job here — write-through, after the primary
 * has succeeded — so they share one function and one report. Both are
 * best-effort and NEITHER is ever read from: a backup you read from is a second
 * primary, and the two drift.
 *
 * Best-effort, but not silent. A backup that can fail a save is a second thing
 * to go wrong; a backup that fails without saying so is worse, because the shop
 * believes it has one. The primary write stands and the handler reports what
 * landed.
 *
 * @returns {null|{folder: boolean|null, s3: boolean|null}} null when no backup
 *   is configured at all.
 */
/**
 * On a library kept in the Khayt Vault, a new model goes there too, in the
 * background, unless the shop turned "back up new models" off (only an
 * explicit false does; absent is on, as on the Mac). Failures are logged and
 * shown by the next manual backup, never undone. lib/main/vault-backup.js.
 */
function printLibVaultBackUpNew(id, filename) {
  if (!printLibVaultOn() || ((printLibSettings() || {}).vault || {}).backUpNew === false || !PLT.isModelFile(filename)) return;
  vaultBackup.backUp([id]).catch((e) => console.error('printlib vault backup:', e && e.message));
}

async function printLibMirrorFile(id, filename, srcPath) {
  printLibVaultBackUpNew(id, filename);
  const dir = printLibMirrorItemDir(id);
  // Each remote's own "keep a copy of every new model" switch
  // (settings.printLibrary.<s3|gdrive>.backUpNew, set on the Mac's storage
  // pane). `enabled` only says which remote is in use; absent `backUpNew`
  // means on, so a book written before the switch backs up as it always did.
  // Tiering is not a backup and still uses the remote either way.
  const remote = printLibRemote();
  const backupOff = !!remote
    && ((printLibSettings() || {})[remote.kind] || {}).backUpNew === false;
  const s3 = backupOff ? null : remote;
  if (!dir && !s3) return null;
  const out = { folder: null, s3: null };
  if (dir) {
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.copyFile(srcPath, path.join(dir, filename));
      out.folder = true;
    } catch (e) {
      console.error('printlib mirror (folder):', e.message);
      out.folder = false;
    }
  }
  if (s3) {
    try {
      // Read once, here, rather than streaming: these are model files, the
      // upload is already bounded by INTAKE_MAX_BYTES upstream, and a Buffer is
      // what keeps the bytes intact — a string round trip corrupts binary.
      const buf = await fs.promises.readFile(srcPath);
      await s3.client.put(S3C.objectKey(s3.prefix, id, filename), buf);
      out.s3 = true;
    } catch (e) {
      console.error('printlib mirror (s3):', e.message);
      out.s3 = false;
    }
  }
  return out;
}

// ── Tiering: keeping the library bigger than the disk ───────────────────────
// The mirror above frees nothing — it is a second copy, by design. Tiering is
// the other use for the same bucket: a cold model lives there ONLY, the local
// copy is deleted, and it comes back the first time anyone opens it.
//
// The rule that keeps this from losing models: nothing is deleted locally until
// the bucket has been asked, in its own round trip, and has answered with an
// etag matching the local content. Not "the upload returned 200" — that is the
// same call that would have failed. See lib/print-library-tier.js.

const printLibTierPolicy = () => PLT.normalisePolicy((printLibSettings() || {}).tier);

/**
 * Both digests in ONE pass over the file.
 *
 * They answer different questions — the MD5 is compared with the bucket's etag
 * to decide whether deleting is safe, the SHA-256 goes in the sidecar to check
 * the file that eventually comes back — but reading a 400 MB model twice to get
 * them separately doubles the slowest part of a sweep for no reason.
 */
function printLibDigests(p) {
  return new Promise((resolve, reject) => {
    const sha = crypto.createHash('sha256');
    const md5 = crypto.createHash('md5');
    const s = fs.createReadStream(p);
    s.on('error', reject);
    s.on('data', (d) => { sha.update(d); md5.update(d); });
    s.on('end', () => resolve({ sha256: sha.digest('hex'), md5: md5.digest('hex') }));
  });
}

/** The sidecars in one item folder, keyed by the filename each stands in for. */
async function printLibSidecarMap(dir) {
  const out = new Map();
  let names;
  try { names = await fs.promises.readdir(dir); } catch (_) { return out; }
  for (const n of names) {
    if (!PLT.isSidecar(n)) continue;
    try {
      const side = PLT.parseSidecar(await fs.promises.readFile(path.join(dir, n), 'utf8'));
      // An unreadable sidecar is deliberately NOT added. The base file then shows
      // as simply absent, which is the honest report: we have no verifiable
      // record of where it went, and claiming it is safely in the bucket would
      // be the one lie that costs a model.
      if (side) out.set(PLT.baseName(n), { ...side, fullPath: path.join(dir, PLT.baseName(n)) });
    } catch (_) { /* skip it; the file reads as missing rather than as safe */ }
  }
  return out;
}

/**
 * The Mac's `.online` markers in one item folder, keyed by the model each
 * stands in for. An unreadable marker is left out, as an unreadable sidecar is:
 * the model then reads as absent rather than as safely in the bucket.
 */
async function printLibOnlineMap(dir) {
  const out = new Map();
  let names;
  try { names = await fs.promises.readdir(dir); } catch (_) { return out; }
  for (const n of names) {
    if (!PLT.isOnlineMarker(n)) continue;
    try {
      const m = PLT.parseOnlineMarker(await fs.promises.readFile(path.join(dir, n), 'utf8'));
      if (m) out.set(PLT.onlineBaseName(n), { ...m, fullPath: path.join(dir, PLT.onlineBaseName(n)) });
    } catch (_) { /* reads as missing rather than as safe */ }
  }
  return out;
}

/**
 * Put a file in the bucket and prove it arrived.
 *
 * Returns the digests as well, because the caller needs the SHA-256 for the
 * sidecar and computing it twice means reading the model twice.
 */
async function printLibEnsureInBucket(s3, id, filename, srcPath) {
  const key = S3C.objectKey(s3.prefix, id, filename);
  const { sha256, md5 } = await printLibDigests(srcPath);
  const local = (await fs.promises.stat(srcPath)).size;

  let head = null;
  try { head = await s3.client.head(key); } catch (e) { return { ok: false, error: `Could not reach the bucket: ${e.message}` }; }

  // Already there and provably identical — the mirror had done its job, and this
  // sweep costs nothing but a HEAD.
  if (head && head.size === local && PLT.etagVerdict(head.etag, md5) === 'match') {
    return { ok: true, key, sha256, uploaded: false };
  }

  try { await s3.client.put(key, await fs.promises.readFile(srcPath)); }
  catch (e) { return { ok: false, error: `Upload failed: ${e.message}` }; }

  // Ask again, as a separate request. A PUT that returns 200 through a proxy
  // that stored nothing is exactly the case this is here to catch.
  let after = null;
  try { after = await s3.client.head(key); } catch (e) { return { ok: false, error: `Could not confirm the upload: ${e.message}` }; }
  if (!after) return { ok: false, error: 'The bucket accepted the upload but does not have the file.' };
  if (after.size !== local) return { ok: false, error: `The bucket holds ${after.size} bytes, not ${local}.` };

  const verdict = PLT.etagVerdict(after.etag, md5);
  if (verdict === 'mismatch') return { ok: false, error: 'The bucket holds different bytes under this name.' };
  if (verdict === 'unusable') {
    // The bucket answered in a form that proves nothing — a multipart etag from
    // some other tool. Rather than delete on a size match alone, pay for the
    // download and check properly.
    try {
      const back = await s3.client.get(key);
      if (!back) return { ok: false, error: 'The bucket lost the file between two requests.' };
      if (crypto.createHash('sha256').update(back).digest('hex') !== sha256) {
        return { ok: false, error: 'The stored file does not match the local one.' };
      }
    } catch (e) { return { ok: false, error: `Could not verify the stored file: ${e.message}` }; }
  }
  return { ok: true, key, sha256, uploaded: true };
}

// One rehydrate per file. Opening a model from two places at once — the grid and
// the slicer button — would otherwise start two downloads writing the same path,
// and the loser truncates the winner's file.
const printLibRehydrating = new Map();

/**
 * Make sure a library path is actually on disk, fetching it back if it was tiered.
 *
 * Every read path goes through this. A file that is present, or that was never
 * tiered, costs one existsSync and nothing else — so this is safe to call on the
 * hot path.
 *
 * @returns {{ok: boolean, error?: string, restored?: boolean}}
 */
async function printLibRehydrate(fullPath) {
  const p = path.resolve(String(fullPath || ''));
  if (fs.existsSync(p)) return { ok: true, restored: false };

  const sidePath = p + PLT.SIDECAR_EXT;
  if (!fs.existsSync(sidePath)) {
    // Not tiered by us — but the Mac may have adopted it from the bucket.
    if (fs.existsSync(p + PLT.ONLINE_MARKER_EXT)) return printLibBringDown(p);
    return { ok: true, restored: false };  // simply not a library file in the cloud
  }

  if (printLibRehydrating.has(p)) return printLibRehydrating.get(p);
  const job = (async () => {
    let side;
    try { side = PLT.parseSidecar(await fs.promises.readFile(sidePath, 'utf8')); }
    catch (_) { side = null; }
    if (!side) return { ok: false, error: 'The record of this file in the cloud is unreadable.' };

    // The Mac can move a model to the Khayt Vault, and only the Mac has a
    // vault client. Asked of the bucket instead (as any other provider would
    // be), it failed with a missing-key error that named the wrong place.
    if (String(side.provider || '').trim() === 'vault') {
      return { ok: false, error: 'This file is in the Khayt Vault, which only the Khayt Mac app can open. Bring it back on the Mac.' };
    }
    const remotes = printLibRemotesFor(side.provider);
    if (!remotes.length) return { ok: false, error: 'This file is in cloud storage, but no bucket or Google Drive is connected. Add the credentials in Settings.' };

    // The remote the sidecar names first, then the other. A miss or an error
    // on one is not the answer while another is left to ask.
    let buf = null;
    let lastErr = null;
    for (const r of remotes) {
      try { buf = await r.client.get(side.key); }
      catch (e) { lastErr = e; buf = null; }
      if (buf) break;
    }
    if (!buf) {
      return lastErr
        ? { ok: false, error: `Could not download the file: ${lastErr.message}` }
        : { ok: false, error: 'The file is no longer in cloud storage.' };
    }

    const v = PLT.verifyRehydrate(side, buf.length, crypto.createHash('sha256').update(buf).digest('hex'));
    if (!v.ok) return { ok: false, error: v.error };

    // Write beside, then rename. A half-written model at the real path would be
    // indistinguishable from a whole one on the next open, and it would parse as
    // a corrupt mesh rather than as a failure.
    const tmp = `${p}.part-${process.pid}`;
    try {
      await fs.promises.mkdir(path.dirname(p), { recursive: true });
      await fs.promises.writeFile(tmp, buf);
      await fs.promises.rename(tmp, p);
    } catch (e) {
      try { await fs.promises.unlink(tmp); } catch (_) { /* nothing to clean up */ }
      return { ok: false, error: `Could not save the downloaded file: ${e.message}` };
    }
    // Only now is the sidecar redundant. Removing it earlier would, on a crash
    // mid-write, leave a file that is neither local nor known to be in the cloud.
    try { await fs.promises.unlink(sidePath); } catch (_) { /* it will be ignored anyway */ }
    return { ok: true, restored: true };
  })();

  printLibRehydrating.set(p, job);
  try { return await job; } finally { printLibRehydrating.delete(p); }
}

/**
 * Fetch a model the Mac adopted from the bucket without downloading
 * (`<model>.online`, lib/print-library-tier.js `parseOnlineMarker`).
 *
 * The same shape as the sidecar path above — one download per file, written
 * beside and renamed, the marker removed only once the model is whole — with
 * the Mac's check: the listed size, and the ETag where it is a plain MD5.
 * Bucket only: the Mac writes no marker for Drive.
 *
 * Then the window is told, so it reads the model the way an import does
 * (hash, measurements, colours, picture). The Mac does the same after its
 * `bringDown`. The object stays in the bucket.
 */
async function printLibBringDown(p) {
  if (printLibRehydrating.has(p)) return printLibRehydrating.get(p);
  const markerPath = p + PLT.ONLINE_MARKER_EXT;
  const job = (async () => {
    let m;
    try { m = PLT.parseOnlineMarker(await fs.promises.readFile(markerPath, 'utf8')); }
    catch (_) { m = null; }
    if (!m) return { ok: false, error: 'The record of this file in the bucket is unreadable.' };

    const cfg = printLibS3Settings();
    const s3 = printLibS3({ evenIfOff: true });
    if (!s3) return { ok: false, error: 'This model is in a storage bucket, but no bucket is connected. Add the bucket in Settings.' };
    // A different bucket would answer "not there" for a key it never held,
    // which reads as the model being lost. Say which bucket it is in instead.
    if (m.bucket && cfg.bucket && m.bucket !== cfg.bucket) {
      return { ok: false, error: `This model is in the bucket "${m.bucket}", but the connected bucket is "${cfg.bucket}".` };
    }

    let buf = null;
    try { buf = await s3.client.get(m.key); }
    catch (e) { return { ok: false, error: `Could not download the file: ${e.message}` }; }
    if (!buf) return { ok: false, error: 'The file is no longer in the bucket.' };

    const v = PLT.verifyOnlineDownload(m, buf.length, crypto.createHash('md5').update(buf).digest('hex'));
    if (!v.ok) return { ok: false, error: v.error };

    const tmp = `${p}.part-${process.pid}`;
    try {
      await fs.promises.mkdir(path.dirname(p), { recursive: true });
      await fs.promises.writeFile(tmp, buf);
      await fs.promises.rename(tmp, p);
    } catch (e) {
      try { await fs.promises.unlink(tmp); } catch (_) { /* nothing to clean up */ }
      return { ok: false, error: `Could not save the downloaded file: ${e.message}` };
    }
    try { await fs.promises.unlink(markerPath); } catch (_) { /* listed as present anyway */ }

    let contentHash = null;
    try { contentHash = modelContentHash(buf); } catch (_) { contentHash = null; }
    const payload = { dirName: path.basename(path.dirname(p)), filename: path.basename(p), fullPath: p, size: buf.length, contentHash };
    for (const w of BrowserWindow.getAllWindows()) {
      try { w.webContents.send('hub:printlib-brought-down', payload); } catch (_) { /* window closing */ }
    }
    return { ok: true, restored: true, online: true };
  })();
  printLibRehydrating.set(p, job);
  try { return await job; } finally { printLibRehydrating.delete(p); }
}

/**
 * Where the library is, and whether it can be reached right now.
 *
 * The renderer asks this to show the shop why the library looks empty, which is
 * the counterpart to writes failing loudly: refusing a save without ever saying
 * the NAS is unmounted just moves the confusion somewhere else.
 */
ipcMain.handle('hub:printlib-status', async () => {
  const { primary, mirror, isCustom, roots } = printLibRoots();
  const st = printLibStatus();
  let mirrorOk = null;
  if (mirror) {
    try { mirrorOk = fs.statSync(mirror).isDirectory(); } catch (_) { mirrorOk = false; }
  }
  const s3cfg = printLibS3Settings();
  const s3 = !!(s3cfg.enabled && S3C.isConfigured(s3cfg));
  return { ok: st.ok, reason: st.reason, error: st.error || '', root: primary, isCustom, mirror, mirrorOk, roots, s3, s3Bucket: s3 ? s3cfg.bucket : '' };
});

/** Choose a folder for the library, or for its mirror. */
/**
 * Prove the bucket works, with a real round trip.
 *
 * Credentials that look right and a bucket that refuses writes are
 * indistinguishable until the first model fails to upload — by which time the
 * shop believes it has a backup. Writes, reads back, compares, deletes.
 */
// ── Google Drive: connecting an account ─────────────────────────────────────
// The loopback flow, which is what Google requires of a desktop app: the consent
// screen opens in the shop's REAL browser, not an embedded window. Embedded
// webviews are blocked by Google outright, and rightly — the app hosting the
// window can read what is typed into it, so the shop has no way to tell a real
// consent screen from a convincing drawing of one.
//
// The redirect comes back to a server on 127.0.0.1 that exists for the seconds
// the flow takes, on a port the OS picks. Nothing is exposed off this machine.

/** Ten minutes. Long enough to find a password, short enough not to sit open. */
const GDRIVE_AUTH_TIMEOUT_MS = 600000;

/**
 * Run one consent flow and return the tokens.
 *
 * @returns {Promise<{ok: boolean, refreshToken?: string, error?: string}>}
 */
function gdriveAuthorize(cfg) {
  return new Promise((resolve) => {
    // outbound-exempt: inbound-server — the Drive sign-in's one-shot loopback listener
    const http = require('node:http');
    const { verifier, challenge } = GD.pkcePair();
    // Binds the redirect to THIS attempt. Without it the loopback server would
    // accept any code delivered to it, including one a local process obtained
    // for a different account.
    const state = crypto.randomBytes(16).toString('hex');
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { server.close(); } catch (_) { /* already closing */ }
      resolve(result);
    };

    const page = (title, body) => `<!doctype html><meta charset="utf-8">`
      + `<title>${title}</title><body style="font-family:system-ui;padding:3rem;max-width:32rem;margin:auto">`
      + `<h2>${title}</h2><p>${body}</p></body>`;

    const server = http.createServer(async (req, res) => {
      let url;
      try { url = new URL(req.url, 'http://127.0.0.1'); } catch (_) { res.writeHead(400).end(); return; }
      if (url.pathname !== '/callback') { res.writeHead(404).end(); return; }

      const err = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      const gotState = url.searchParams.get('state');

      const reply = (title, body) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(page(title, body));
      };

      if (err) { reply('Not connected', `Google reported: ${String(err).replace(/[<>&]/g, '')}`); finish({ ok: false, error: String(err) }); return; }
      // Compared before the code is spent, and in constant time — a timing
      // oracle on the state is a way to have a code redeemed by something else.
      const a = Buffer.from(String(gotState || ''));
      const b = Buffer.from(state);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        reply('Not connected', 'That sign-in did not come from Khayt. Nothing was changed.');
        finish({ ok: false, error: 'The sign-in response did not match this request.' });
        return;
      }
      if (!code) { reply('Not connected', 'Google did not return an authorisation code.'); finish({ ok: false, error: 'No authorisation code.' }); return; }

      try {
        // outbound: storage (the Drive sign-in's code exchange, through the gate)
        const tok = await GD.exchangeCode(outboundGate.for('storage'), {
          clientId: cfg.clientId, clientSecret: cfg.clientSecret, code, verifier, redirectUri,
        });
        if (!tok.refresh_token) {
          // Almost always a re-consent where Google reuses the earlier grant.
          // Naming the fix is the difference between a shop solving this in a
          // minute and filing a bug.
          reply('Almost there', 'Google did not issue a refresh token. Remove Khayt at myaccount.google.com → Security → Third-party access, then connect again.');
          finish({ ok: false, error: 'Google did not issue a refresh token. Remove Khayt from your Google account\'s third-party access and try again.' });
          return;
        }
        reply('Connected', 'Khayt can now use your Google Drive. You can close this tab.');
        finish({ ok: true, refreshToken: String(tok.refresh_token) });
      } catch (e) {
        reply('Not connected', String(e.message || e).replace(/[<>&]/g, ''));
        finish({ ok: false, error: String(e.message || e) });
      }
    });

    const timer = setTimeout(() => finish({ ok: false, error: 'Timed out waiting for the browser sign-in.' }), GDRIVE_AUTH_TIMEOUT_MS);
    let redirectUri = '';
    server.on('error', (e) => finish({ ok: false, error: `Could not start the sign-in listener: ${e.message}` }));
    // Port 0 = let the OS choose a free one. 127.0.0.1 rather than localhost,
    // which can resolve to ::1 and produce a redirect_uri Google will not match.
    server.listen(0, '127.0.0.1', () => {
      redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
      // outbound-exempt: browser — hands the address to the person's own browser
      shell.openExternal(GD.authUrl({ clientId: cfg.clientId, redirectUri, challenge, state }))
        .catch((e) => finish({ ok: false, error: `Could not open the browser: ${e.message}` }));
    });
  });
}

// One flow at a time. Two open consent screens race to write the same token, and
// the shop cannot tell which account they ended up connected to.
let gdriveConnecting = false;

ipcMain.handle('hub:gdrive-connect', async () => {
  if (gdriveConnecting) return { ok: false, error: 'A Google sign-in is already open.' };
  gdriveConnecting = true;
  try {
    const cfg = (printLibSettings() || {}).gdrive || {};
    if (!String(cfg.clientId || '').trim()) {
      return { ok: false, error: 'Add the OAuth client ID from your Google Cloud project first.' };
    }
    const r = await gdriveAuthorize(cfg);
    if (!r.ok) return r;
    // Handed back for the renderer to save through the ordinary settings path,
    // so it goes through store-io's encryption like every other credential
    // rather than getting its own way of reaching the disk.
    return { ok: true, refreshToken: r.refreshToken };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  } finally { gdriveConnecting = false; }
});

/**
 * Who is connected, and is the account actually usable.
 *
 * Round-trips to Drive rather than reporting on the presence of a token: a
 * revoked grant looks exactly like a working one from the settings file, and the
 * shop would find out when a sweep deleted nothing.
 */
ipcMain.handle('hub:gdrive-status', async () => {
  const cfg = (printLibSettings() || {}).gdrive || {};
  if (!GD.isConfigured(cfg)) return { ok: true, connected: false };
  try {
    const about = await GD.createDrive(cfg).about();
    return { ok: true, connected: true, ...about };
  } catch (e) {
    return { ok: true, connected: false, error: String((e && e.message) || e) };
  }
});

/**
 * The provider presets, for the Settings dropdown.
 *
 * Over IPC rather than a renderer script because the table is main-side data the
 * endpoint builder also uses, and two copies of it would drift — the renderer
 * offering a provider main cannot resolve is exactly the bug the presets exist
 * to prevent.
 */
ipcMain.handle('hub:storage-providers', async () => {
  const endpoint = printLibS3Settings().endpoint || '';
  const current = SPROV.detect(endpoint);
  return {
    providers: SPROV.list(),
    pricedOn: SPROV.PRICED_ON,
    current,
    // The account id / region already in use, pulled back out of the saved
    // endpoint. Without this the fields render empty and saving any other
    // setting on the page would overwrite a working endpoint with a broken one.
    vars: current ? SPROV.extractVars(current, endpoint) : {},
    endpoint,
  };
});

/**
 * Turn a provider choice plus its variables into an endpoint.
 *
 * Over IPC rather than duplicated in the renderer: two copies of the table is
 * how the dropdown ends up offering a provider main cannot resolve, which is the
 * exact class of bug the presets were added to remove.
 */
ipcMain.handle('hub:storage-resolve-endpoint', async (_e, { provider, vars } = {}) => (
  SPROV.resolveEndpoint(provider, vars || {})
));

ipcMain.handle('hub:printlib-s3-test', async () => {
  const cfg = printLibS3Settings();
  if (!cfg || !S3C.isConfigured(cfg)) return { ok: false, error: 'Fill in the endpoint, bucket, key and secret first.' };
  const key = S3C.objectKey(cfg.prefix || '', '_khayt-check', `probe-${Date.now().toString(36)}.bin`);
  const payload = crypto.randomBytes(64);
  const s3 = S3C.createS3(cfg);
  try {
    await s3.put(key, payload);
    const back = await s3.get(key);
    await s3.del(key);
    if (!back || !Buffer.from(back).equals(payload)) {
      return { ok: false, error: 'The bucket accepted the file but returned something different.' };
    }
    return { ok: true, bucket: cfg.bucket, endpoint: cfg.endpoint };
  } catch (e) {
    try { await s3.del(key); } catch (_) { /* nothing to clean up */ }
    return { ok: false, error: String((e && e.message) || e) };
  }
});

/**
 * Every model in the library, with the id of the record it belongs to.
 *
 * Tiering needs the id because that is what the object key is built from, so
 * this cannot reuse printLibWalk's relative paths — a file two folders deep
 * under a record still belongs to that record.
 */
async function printLibAllFiles() {
  const root = printLibRoots().primary;
  const out = [];
  let dirs;
  try { dirs = await fs.promises.readdir(root, { withFileTypes: true }); } catch (_) { return out; }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root, d.name);
    let names;
    try { names = await fs.promises.readdir(dir); } catch (_) { continue; }
    for (const n of names) {
      if (n === '.DS_Store') continue;
      const full = path.join(dir, n);
      try {
        const st = await fs.promises.stat(full);
        if (!st.isFile()) continue;
        out.push({ id: d.name, filename: n, fullPath: full, size: st.size, mtimeMs: st.mtimeMs });
      } catch (_) { /* raced with a delete */ }
    }
  }
  return out;
}

/**
 * What a sweep would free, without touching anything.
 *
 * A preview, not a plan to execute later — the run re-scans, for the same reason
 * the migration does: acting on a list gathered minutes ago evicts files the
 * shop has since opened.
 */
/**
 * The library listing with each model's last use and whether an open job needs
 * it (lib/print-library-tier.js usageFromBook): a model a job is still waiting
 * for is never moved off, and "unused" counts from the import, the last print
 * and the last job, not just the copied file's date. Read from the book on disk.
 */
async function printLibFilesWithUsage() {
  const files = await printLibAllFiles();
  let book = null;
  try { book = readStoreDecryptedFromDisk(); } catch (_) { book = null; }
  // No book, no sweep: without it a record's folder and a folder of the shop's
  // own (one the Mac adopted in place) look the same, and the sweep deletes
  // what it uploads. This used to return every file unfiltered.
  if (!book) return [];
  const { itemDirName } = require('./lib/print-library-location');
  // Only records' own folders, never a file a record holds in place
  // (lib/print-library-tier.js ownFilesOnly). The disk on a Mac or Windows
  // machine ignores case, so the comparison does too.
  const fold = process.platform === 'darwin' || process.platform === 'win32';
  const samePath = (p) => { const r = path.resolve(String(p || '')); return fold ? r.toLowerCase() : r; };
  const own = PLT.ownFilesOnly(files, book, { itemDirName, samePath });
  const usage = PLT.usageFromBook({ printFiles: book.printFiles, orders: book.printLog, itemDirName });
  return PLT.annotate(own, usage);
}

ipcMain.handle('hub:printlib-tier-scan', async () => {
  try {
    const policy = printLibTierPolicy();
    const s3 = printLibRemote();
    const files = await printLibFilesWithUsage();
    const p = PLT.plan(files, policy, Date.now());
    const tiered = files.filter((f) => PLT.isSidecar(f.filename)).length;
    return {
      ok: true,
      configured: !!s3,
      enabled: policy.enabled,
      keepDays: policy.keepDays,
      count: p.candidates.length,
      bytes: p.bytes,
      human: PLT.formatBytes(p.bytes),
      skipped: p.skipped,
      alreadyTiered: tiered,
    };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// One at a time, for the same reason the migration is: two sweeps over the same
// files would each be deleting what the other is still verifying.
let printLibSweeping = false;

/**
 * Upload, verify, then delete — in that order, per file, with the verification
 * as its own round trip.
 *
 * Per file rather than in phases: a sweep that uploaded everything and then
 * deleted everything would, if interrupted between the phases, leave the shop
 * paying for a full second copy with nothing freed. Doing one file end to end
 * means an interrupted sweep is just a shorter sweep.
 */
ipcMain.handle('hub:printlib-tier-run', async (event) => {
  if (printLibSweeping) return { ok: false, error: 'A cleanup is already running.' };
  printLibSweeping = true;
  try {
    const policy = printLibTierPolicy();
    if (!policy.enabled) return { ok: false, error: 'Cloud tiering is switched off.' };
    const s3 = printLibRemote();
    if (!s3) return { ok: false, error: 'No object storage is configured. Add the bucket details first.' };
    requirePrintLib();

    const p = PLT.plan(await printLibFilesWithUsage(), policy, Date.now());
    const send = (m) => { try { event.sender.send('hub:printlib-tier-progress', m); } catch (_) { /* window gone */ } };

    let freed = 0;
    let done = 0;
    const failed = [];
    for (const f of p.candidates) {
      send({ phase: 'file', filename: f.filename, done, total: p.candidates.length });
      const r = await printLibEnsureInBucket(s3, f.id, f.filename, f.fullPath);
      if (!r.ok) { failed.push({ filename: f.filename, error: r.error }); continue; }

      // The sidecar is written BEFORE the model is removed. Crash between the
      // two and the shop has a redundant sidecar next to a file that is still
      // there — which mergeListing already treats as present. The other order
      // loses the model on the same crash.
      const side = PLT.makeSidecar({
        size: f.size, sha256: r.sha256, key: r.key,
        provider: printLibSidecarProvider(s3), at: new Date().toISOString(),
      });
      try {
        await fs.promises.writeFile(f.fullPath + PLT.SIDECAR_EXT, JSON.stringify(side));
        await fs.promises.unlink(f.fullPath);
      } catch (e) { failed.push({ filename: f.filename, error: String(e.message || e) }); continue; }

      freed += f.size;
      done += 1;
    }
    send({ phase: 'done', done, total: p.candidates.length });
    return {
      ok: true, moved: done, freed, human: PLT.formatBytes(freed),
      failed, attempted: p.candidates.length,
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  } finally { printLibSweeping = false; }
});

/**
 * Pull everything back down — the way out of tiering.
 *
 * A shop that changes its mind, or is leaving Khayt, must be able to get its
 * models back onto a disk it controls without knowing what an object key is. A
 * feature that deletes local files and has no reverse is a trap.
 */
ipcMain.handle('hub:printlib-tier-restore-all', async (event) => {
  if (printLibSweeping) return { ok: false, error: 'A cleanup is already running.' };
  printLibSweeping = true;
  try {
    requirePrintLib();
    const files = await printLibAllFiles();
    const sidecars = files.filter((f) => PLT.isSidecar(f.filename));
    const send = (m) => { try { event.sender.send('hub:printlib-tier-progress', m); } catch (_) { /* window gone */ } };
    let done = 0;
    const failed = [];
    for (const s of sidecars) {
      const target = s.fullPath.slice(0, -PLT.SIDECAR_EXT.length);
      send({ phase: 'file', filename: path.basename(target), done, total: sidecars.length });
      const r = await printLibRehydrate(target);
      if (r.ok) done += 1; else failed.push({ filename: path.basename(target), error: r.error });
    }
    send({ phase: 'done', done, total: sidecars.length });
    return { ok: true, restored: done, failed, attempted: sidecars.length };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  } finally { printLibSweeping = false; }
});

/**
 * Every file under a root, as paths relative to it.
 *
 * Relative, because that is what makes the destination obvious: the same
 * relative path under the new root. Item folders hold thumbnails and photos
 * beside the models, and nothing here needs to know which is which.
 */
async function printLibWalk(root, rel = '', out = []) {
  let entries;
  try {
    entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true });
  } catch (_) { return out; }              // an unmounted share scans as empty
  for (const e of entries) {
    if (e.name === '.DS_Store') continue;
    const childRel = rel ? path.join(rel, e.name) : e.name;
    if (e.isDirectory()) { await printLibWalk(root, childRel, out); continue; }
    if (!e.isFile()) continue;             // symlinks are not ours to relocate
    try {
      const st = await fs.promises.stat(path.join(root, childRel));
      out.push({ root, rel: childRel, size: st.size });
    } catch (_) { /* vanished mid-scan */ }
  }
  return out;
}

/** Streamed, because a library holds files far larger than we want in memory. */
function printLibHashFile(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(p);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

/** Free bytes on the volume holding a path, or null when we cannot tell. */
async function printLibFreeSpace(dir) {
  try {
    const st = await fs.promises.statfs(dir);       // Node 18.15+
    return Number(st.bavail) * Number(st.bsize);
  } catch (_) { return null; }
}

/** The real filesystem, in the shape PLM.moveOne takes it. */
const printLibMoveIO = {
  hash: printLibHashFile,
  exists: async (p) => fs.existsSync(p),
  readdir: async (d) => { try { return await fs.promises.readdir(d); } catch (_) { return []; } },
  mkdir: (d) => fs.promises.mkdir(d, { recursive: true }),
  copy: (a, b) => fs.promises.copyFile(a, b),
  unlink: (p) => fs.promises.unlink(p),
};

/** Everything sitting somewhere the library no longer reads from. */
async function printLibStrandedFiles() {
  const { primary, mirror, roots } = printLibRoots();
  const from = PLM.sources(roots, primary, mirror);
  const items = [];
  for (const root of from) items.push(...await printLibWalk(root));
  return items;
}

/**
 * What is stranded, and whether it will fit.
 *
 * A preview, not a plan to execute later: the run re-scans. Acting on a list
 * gathered minutes ago would move files the shop has since deleted and miss the
 * ones they added.
 */
ipcMain.handle('hub:printlib-migrate-scan', async () => {
  try {
    const { primary } = printLibRoots();
    const items = await printLibStrandedFiles();
    const sum = PLM.summarize(items);
    const free = await printLibFreeSpace(path.dirname(primary));
    return { ok: true, ...sum, to: primary, space: PLM.enoughSpace(sum.bytes, free) };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// One at a time. Two runs over the same files would each see the other's
// half-finished copies, and "the destination already exists" is a branch that
// ends in a deleted source.
let printLibMigrating = false;

/**
 * Move the stranded files in.
 *
 * Copy, read back, compare hashes, and only then remove the source. Not rename:
 * across volumes it fails outright (EXDEV), and where it does work it leaves no
 * window in which to check that the bytes arrived. A copy that returns without
 * throwing is not proof — a short write to a share that dropped mid-transfer
 * does exactly that.
 *
 * Nothing is overwritten, and no source is removed unless its bytes are proven
 * to exist at the destination. Anything that fails is left exactly as it was
 * and reported by name.
 */
ipcMain.handle('hub:printlib-migrate-run', async (event) => {
  if (printLibMigrating) return { ok: false, error: 'A move is already running.' };
  printLibMigrating = true;
  const report = { ok: true, moved: 0, duplicates: 0, collisions: 0, failed: 0, bytes: 0, errors: [] };
  try {
    requirePrintLib();                                   // refuse before touching anything
    const { primary } = printLibRoots();
    const items = await printLibStrandedFiles();
    const space = PLM.enoughSpace(PLM.summarize(items).bytes, await printLibFreeSpace(path.dirname(primary)));
    if (!space.ok) {
      return { ok: false, error: `Not enough room in ${primary} — ${Math.ceil(space.shortBy / 1e6)} MB short.` };
    }
    const send = (p) => { try { event.sender.send('hub:printlib-migrate-progress', p); } catch (_) { /* window gone */ } };

    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      const src = path.join(it.root, it.rel);
      send({ done: i, total: items.length, file: path.basename(it.rel) });
      try {
        const r = await PLM.moveOne(printLibMoveIO, src, path.join(primary, path.dirname(it.rel)), path.basename(it.rel));
        if (r.action === PLM.SAME) { report.duplicates += 1; continue; }
        if (r.action === PLM.COLLISION) report.collisions += 1;
        report.moved += 1;
        report.bytes += it.size;
      } catch (e) {
        report.failed += 1;
        report.errors.push(`${it.rel}: ${String((e && e.message) || e)}`);
      }
    }
    send({ done: items.length, total: items.length, file: '' });

    // Tidy the folders we emptied. Only ever empty ones, and never a root.
    for (const root of PLM.sources(printLibRoots().roots, primary, printLibRoots().mirror)) {
      const dirs = new Set(items.filter((i) => i.root === root).map((i) => path.dirname(i.rel)).filter((d) => d && d !== '.'));
      for (const d of dirs) {
        try { await fs.promises.rmdir(path.join(root, d)); } catch (_) { /* not empty, and that is fine */ }
      }
    }
    return report;
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  } finally {
    printLibMigrating = false;
  }
});

/**
 * Fold the root we are leaving into the ones this install remembers.
 *
 * The renderer owns the store, so it does the saving — but the decision lives in
 * a tested module rather than in four lines of renderer that nothing checks.
 * Called before the new root is saved, so printLibSettings() still reports the
 * old one. Pass '' to go back to the built-in folder.
 */
ipcMain.handle('hub:printlib-remember-root', async (_e, nextRoot) => (
  { history: PLM.rememberRoot(printLibSettings(), String(nextRoot || ''), printLibDefaultRoot()).history }
));

/* Linked folders (parity item 7). The renderer writes settings.printLibrary.linked itself (lib
 * linked-folders written(), so another computer's entries stay); main only answers who this
 * computer is, checks a picked folder, and walks this computer's own folders. */
ipcMain.handle('hub:linked-computer', () => ({ id: linkedFolders.computerId(), label: linkedFolders.computerLabel(), platform: linkedFolders.platform }));
ipcMain.handle('hub:linked-pick', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  const pick = linkedFolders.checkPick(r.filePaths[0]);
  // Picked in THIS computer's own dialog: the only way a folder becomes readable here.
  if (pick && pick.ok) linkedFolders.confirm(pick.path);
  return pick;
});
// Unlinked: forgotten here (it only ever removes, so it may take a path from the renderer).
ipcMain.handle('hub:linked-forget-all', () => linkedFolders.forgetAll());
ipcMain.handle('hub:linked-forget', (_e, folder) => linkedFolders.forget(typeof folder === 'string' ? folder : ''));
let linkedScanStop = null;
ipcMain.handle('hub:linked-scan', async (event, opts = {}) => {
  if (linkedScanStop) return { ok: false, reason: 'busy' };
  const flag = { stopped: false };
  linkedScanStop = flag;
  const send = (p) => { try { if (!event.sender.isDestroyed()) event.sender.send('hub:linked-scan-progress', p); } catch (_) { /* window gone */ } };
  try {
    const only = Array.isArray(opts.only) ? opts.only.filter((p) => typeof p === 'string') : undefined;
    const r = await linkedFolders.scan({ only, stop: () => flag.stopped, progress: send });
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, reason: 'failed', error: String((e && e.message) || e) };
  } finally { linkedScanStop = null; }
});
ipcMain.handle('hub:linked-scan-stop', () => { if (linkedScanStop) linkedScanStop.stopped = true; return true; });
/* "Sort linked folders" (D7 step 2): every model and picture in this computer's own confirmed
 * folders, by name, relative to its folder. Shares the look-through's busy flag and Stop, so the
 * two never walk at once. The sort itself (lib/linked-regroup.js) runs in the renderer. */
ipcMain.handle('hub:linked-sort-walk', async (event) => {
  if (linkedScanStop) return { ok: false, reason: 'busy' };
  const flag = { stopped: false };
  linkedScanStop = flag;
  const send = (p) => { try { if (!event.sender.isDestroyed()) event.sender.send('hub:linked-scan-progress', p); } catch (_) { /* window gone */ } };
  try {
    const r = await linkedFolders.sortWalk({ stop: () => flag.stopped, progress: send });
    return { ok: true, platform: linkedFolders.platform, ...r };
  } catch (e) {
    return { ok: false, reason: 'failed', error: String((e && e.message) || e) };
  } finally { linkedScanStop = null; }
});
/* Another computer's records found here (recordId → this computer's path). Main's file; the
 * renderer reads it and never writes it. */
ipcMain.handle('hub:linked-located', () => linkedFolders.located());
/* What the Settings card and the library need at once: who this computer is, which of its entries
 * are confirmed here (picked in its own dialog), and another computer's records found here. */
ipcMain.handle('hub:linked-state', () => ({
  computer: { id: linkedFolders.computerId(), label: linkedFolders.computerLabel(), platform: linkedFolders.platform },
  here: linkedFolders.ownFolders(),
  located: linkedFolders.located(),
}));

ipcMain.handle('hub:printlib-pick-folder', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a folder for the print library',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const dir = r.filePaths[0];
  try {
    fs.accessSync(dir, fs.constants.W_OK);
  } catch (_) {
    return { ok: false, error: `No permission to write to ${dir}.` };
  }
  return { ok: true, path: dir };
});

/**
 * A name for a file inside a print record's vault folder.
 *
 * This was `model-<base36 timestamp>.<ext>`, which is unique only if two copies
 * never land in the same MILLISECOND. That held while every import made its own
 * record and therefore its own folder — but a print made of several files puts
 * them all in ONE folder, which is exactly the case that collides, and a
 * collision here is `copyFile` silently overwriting a part with another part.
 *
 * Derived from the file's own name instead, so it is unique BY CONSTRUCTION
 * rather than by timing, and so the vault is readable when somebody opens it:
 * `head.stl` beside `left-arm.stl` rather than two base36 stamps.
 *
 * Existing records keep whatever name they were stored under — this changes the
 * scheme for new files only, and nothing reads the shape of the old one.
 */
function vaultFilename(dir, originalName, ext) {
  const stem = String(originalName || '')
    .replace(/\.[^.]*$/, '')
    .replace(/[^\w\u0600-\u06FF .-]+/g, '')   // keep Arabic; drop separators and control chars
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const base = stem || 'model';
  let name = `${base}.${ext}`;
  for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = `${base}-${n}.${ext}`;
  return name;
}

ipcMain.handle('hub:printlib-pick-and-copy', async (event, id) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    title: 'Add print file',
    filters: [
      { name: '3D Print Files', extensions: ['stl', '3mf', 'obj', 'gcode', 'gco', 'zip'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const src = result.filePaths[0];
  const originalName = path.basename(src);
  const ext = path.extname(originalName).slice(1).toLowerCase() || 'bin';
  let contentHash = null;
  try { contentHash = modelContentHash(await fs.promises.readFile(src)); } catch (_) { contentHash = null; }
  requirePrintLib();                       // refuses, by name, before anything is copied
  const dir = printLibItemDir(id);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const filename = vaultFilename(dir, originalName, ext);
  const destPath = path.join(dir, filename);
  await fs.promises.copyFile(src, destPath);
  const stat = await fs.promises.stat(destPath);
  const mirrored = await printLibMirrorFile(id, filename, destPath);
  return { filename, originalName, size: stat.size, ext, fullPath: destPath, contentHash, mirrored };
});

// Pick MANY print files at once — returns the chosen source paths (no copy). The renderer then copies
// each into its own record's vault via printlib-copy-path, reusing the drag-and-drop ingest path.
ipcMain.handle('hub:printlib-pick-multi', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    title: 'Add print files',
    filters: [
      { name: '3D Print Files', extensions: ['stl', '3mf', 'obj', 'gcode', 'gco', 'zip'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    properties: ['openFile', 'multiSelections'],
  });
  if (result.canceled || !result.filePaths.length) return { ok: false };
  return { ok: true, paths: result.filePaths };
});

// Copy a KNOWN file path (e.g. from a drag-and-drop) into a record's vault — the no-dialog twin of
// pick-and-copy. Extension-gated to real print files so a stray drop can't smuggle in something else.
ipcMain.handle('hub:printlib-copy-path', async (_e, { id, srcPath } = {}) => {
  try {
    // Any folder — a model pack lives on a NAS or a USB stick as often as in
    // Downloads — but the REAL file must be a print file: a `part.stl` that
    // links to a key file would otherwise be copied into the library, and the
    // library mirrors to the shop's cloud storage (lib/safe-file-path.js).
    const r = SafeFilePath.realFileWithin(srcPath, { exts: ['stl', '3mf', 'obj', 'gcode', 'gco'], fs, path });
    if (!r.ok) return { ok: false, error: /not allowed/.test(r.error) ? 'Not a print file (need STL, 3MF, OBJ or G-code).' : r.error };
    const src = r.real;
    const originalName = path.basename(String(srcPath));
    const ext = path.extname(src).slice(1).toLowerCase();
    // Hash the SOURCE, before the copy. A file the shop already has should be
    // recognised without first writing a second copy of it into the library.
    let contentHash = null;
    try { contentHash = modelContentHash(await fs.promises.readFile(src)); } catch (_) { contentHash = null; }

    requirePrintLib();
    const dir = printLibItemDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const filename = vaultFilename(dir, originalName, ext);
    const destPath = path.join(dir, filename);
    await fs.promises.copyFile(src, destPath);
    const stat = await fs.promises.stat(destPath);
    const mirrored = await printLibMirrorFile(id, filename, destPath);
    return { ok: true, filename, originalName, size: stat.size, ext, fullPath: destPath, contentHash, mirrored };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

/**
 * Unpack the print files from a .zip into a temp folder.
 *
 * Model packs arrive as archives — a Drive download, a Patreon bundle — and
 * every file had to be unzipped by hand and dragged in one at a time.
 *
 * This does NOT create records. It extracts, and the renderer then feeds each
 * file through hub:printlib-copy-path — the ordinary single-file intake, which
 * already hashes, names, mirrors and makes a record. So a six-part pack becomes
 * six records exactly as if they had been unzipped and dropped, which is the
 * hand work this removes, and there is still only one path that ingests a file.
 *
 * The first version of this wrote every member into ONE record's folder while
 * the renderer minted a record per file — leaving records 2..n pointing at files
 * inside record 1's directory, where deleting record 1 would take them.
 *
 * Two things it must not get wrong:
 *
 *   The name on disk comes from the PLAN, never from the zip member. That is the
 *   zip-slip defence — lib/zip-intake.js returns a basename with nothing left to
 *   traverse with, so path.join below cannot escape the temp folder.
 *
 *   Everything not extracted is reported. A budget or filter that drops files
 *   silently is the bug lib/mf-convert.js shipped once.
 */
ipcMain.handle('hub:printlib-unpack-zip', async (_e, { srcPath } = {}) => {
  try {
    const src = path.resolve(String(srcPath || ''));
    if (!src || !fs.existsSync(src) || !fs.statSync(src).isFile()) return { ok: false, error: 'File not found.' };
    if (!/\.zip$/i.test(src)) return { ok: false, error: 'Not a zip archive.' };

    requirePrintLib();                                  // refuse before reading a large file
    const buf = await fs.promises.readFile(src);
    const entries = ZIPR.listEntries(buf);              // never throws; [] on junk
    const plan = ZIPI.plan(entries);
    if (ZIPI.summarize(plan).empty) {
      return { ok: false, empty: true, skipped: plan.skipped,
        error: 'No STL, 3MF, OBJ or G-code files in that archive.' };
    }

    const os = require('os');   // not module-scoped in this file; see the requires at the top
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'khayt-zip-'));
    const files = [];
    const failed = [];
    for (const t of plan.take) {
      let bytes = null;
      try { bytes = ZIPR.readEntry(buf, t.entry); } catch (_) { bytes = null; }
      // null for an unsupported method (zip64, encrypted) or a member over its
      // own cap. Named, not swallowed.
      if (!bytes) { failed.push(t.from); continue; }
      try {
        // t.name, NOT t.from — the plan's basename is the zip-slip defence.
        const dest = path.join(dir, t.name);
        await fs.promises.writeFile(dest, bytes);
        files.push({ path: dest, name: t.name, from: t.from });
      } catch (_) { failed.push(t.from); }
    }
    return { ok: files.length > 0, dir, files, failed,
      skipped: plan.skipped, truncated: plan.truncated };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

/** Remove a folder made by hub:printlib-unpack-zip, once its files are in. */
ipcMain.handle('hub:printlib-unpack-cleanup', async (_e, dir) => {
  try {
    const os = require('os');
    const safe = path.resolve(String(dir || ''));
    // Confined to our own temp prefix: this deletes recursively, so it must be
    // impossible to point at anything else.
    if (!safe.startsWith(path.join(os.tmpdir(), 'khayt-zip-'))) return false;
    await fs.promises.rm(safe, { recursive: true, force: true });
    return true;
  } catch (_) { return false; }
});

ipcMain.handle('hub:printlib-list', async (_e, id) => {
  const dir = printLibItemDir(id);
  if (!fs.existsSync(dir)) return [];
  const files = await fs.promises.readdir(dir);
  const entries = [];
  for (const f of files) {
    if (PLT.isSidecar(f) || PLT.isOnlineMarker(f)) continue;   // folded in below, under the name each stands for
    const fullPath = path.join(dir, f);
    try {
      const stat = await fs.promises.stat(fullPath);
      entries.push({ filename: f, fullPath, size: stat.size });
    } catch (_) { /* raced with a delete */ }
  }
  // A tiered model is listed exactly where it was, at its real size, flagged so
  // the row can say so. Dropping it would make "in the cloud" and "gone" look
  // identical to the person staring at the screen — and this listing has to keep
  // working with the bucket unreachable, which is why it reads sidecars off the
  // disk rather than asking the bucket what it holds.
  return PLT.mergeListing(entries, await printLibSidecarMap(dir), await printLibOnlineMap(dir));
});

/**
 * Hash one library model's file for Library Health's duplicate check
 * (lib/library-hash-plan.js plans the run; this reads one file). Read in
 * chunks (lib/main/stream-hash.js), only inside the library, never a tiered
 * or online-only placeholder (reading one would fetch it), and never over
 * PRINT_FILE_MAX_BYTES. Answers the hash; writing it is the window's, which
 * writes contentHash and nothing else. `hub:printlib-hash-stop` stops the
 * file being read, so Stop is immediate even on a 1 GB model.
 */
let printLibHashAbort = null;
ipcMain.handle('hub:printlib-hash', async (_e, id, filename) => {
  const name = path.basename(String(filename || ''));
  if (!id || !name || name !== String(filename) || PLT.isSidecar(name) || PLT.isOnlineMarker(name)) {
    return { ok: false, error: 'not-a-file' };
  }
  const full = path.join(printLibItemDir(String(id)), name);
  if (!printLibContains(full)) return { ok: false, error: 'not-a-file' };
  if (printLibHashAbort) printLibHashAbort.abort();
  const ctl = new AbortController();
  printLibHashAbort = ctl;
  try {
    return await streamHash.hashFile(full, { maxBytes: PRINT_FILE_MAX_BYTES, signal: ctl.signal });
  } finally {
    if (printLibHashAbort === ctl) printLibHashAbort = null;
  }
});
ipcMain.handle('hub:printlib-hash-stop', () => {
  if (printLibHashAbort) printLibHashAbort.abort();
  return true;
});

ipcMain.handle('hub:printlib-delete', async (_e, fullPath) => {
  const safe = path.resolve(String(fullPath || ''));
  if (!printLibContains(safe)) return false; // confine to the library, wherever it lives
  // Report the truth, like hub:delete-vault-file. Swallowing the error and returning true
  // removed the entry from the library while the file stayed on disk.
  // A tiered file's local copy is a sidecar, not the model. Removing the model
  // has to remove that too, or the library keeps listing a file the shop
  // deleted and offers to download it.
  //
  // The OBJECT is deliberately left in the bucket. Mirroring and tiering write
  // the same key, so deleting it here would destroy the off-site backup of a
  // shop that runs both — and an orphaned object costs pennies where a deleted
  // backup costs the model. Settings' sweep reports what is orphaned.
  //
  // Both go to the Trash, not away. A model is the shop's own work and often the
  // only copy; a delete that can be undone costs nothing, and the Mac follows
  // the same rule (#1564). If the Trash refuses (a network drive, a Linux
  // desktop with no trash), the file STAYS and the answer is false, which the
  // renderer already reports as "some files could not be deleted from disk".
  // Never a silent fallback to a permanent delete.
  let ok = true;
  // The Mac's `.online` marker likewise: the model is gone from the library,
  // and the object it named stays in the bucket for the same reason.
  for (const p of [safe + PLT.SIDECAR_EXT, safe + PLT.ONLINE_MARKER_EXT, safe]) {
    try { await fs.promises.lstat(p); } catch (e) {
      if (e && e.code === 'ENOENT') continue;  // the ordinary case: no sidecar, or already gone
      ok = false; continue;
    }
    try { await shell.trashItem(p); } catch (e) {
      console.error('hub:printlib-delete: could not move to the Trash, kept', p, e);
      ok = false;
    }
  }
  return ok;
});

// ── Delete: "Remove from this computer" or "Delete completely" ─────────────
// The Mac's delete question (#1828): by default a model leaves THIS computer
// only, and stays in the library as an online model, when its copy in the
// shop's bucket or Drive is proven to be the same bytes. "Delete completely"
// removes the online copies first, and a model whose online delete fails keeps
// its record and files. Rules: lib/print-library-tier.js classifyForDelete.

/**
 * Is this local file's copy in the remote provably the same bytes? Like
 * printLibEnsureInBucket, but it NEVER uploads: a delete is not a backup. The
 * key is tried under the folder name the tier sweep uses and under the record
 * id the import mirror uses; the two only differ for an id with a slash.
 */
async function printLibProveInBucket(remote, id, filename, srcPath) {
  if (!remote) return { ok: false, error: 'No online storage is configured.' };
  let sha256, md5, local;
  try {
    ({ sha256, md5 } = await printLibDigests(srcPath));
    local = (await fs.promises.stat(srcPath)).size;
  } catch (e) { return { ok: false, error: `Could not read the file: ${e.message}` }; }
  const ids = [...new Set([PLL.itemDirName(id), String(id || '')])].filter(Boolean);
  let last = 'There is no online copy of this file.';
  for (const k of ids) {
    const key = S3C.objectKey(remote.prefix, k, filename);
    let head = null;
    try { head = await remote.client.head(key); } catch (e) { last = `Could not reach the online storage: ${e.message}`; continue; }
    if (!head) continue;
    if (head.size !== local) { last = `The online copy holds ${head.size} bytes, not ${local}.`; continue; }
    const verdict = PLT.etagVerdict(head.etag, md5);
    if (verdict === 'match') return { ok: true, key, sha256 };
    if (verdict === 'mismatch') { last = 'The online copy holds different bytes.'; continue; }
    // A checksum that proves nothing (multipart): download and compare.
    try {
      const back = await remote.client.get(key);
      if (back && crypto.createHash('sha256').update(back).digest('hex') === sha256) return { ok: true, key, sha256 };
      last = 'The online copy does not match this file.';
    } catch (e) { last = `Could not check the online copy: ${e.message}`; }
  }
  return { ok: false, error: last };
}

/** Model files on disk in one record's folder, by name. */
async function printLibModelNames(dir) {
  try { return await fs.promises.readdir(dir); } catch (_) { return []; }
}

ipcMain.handle('hub:printlib-delete-plan', async (_e, ids) => {
  try {
    const remote = printLibRemote();
    let book = null;
    try { book = readStoreDecryptedFromDisk(); } catch (_) { book = null; }
    const recs = new Map(((book && book.printFiles) || []).filter(Boolean).map((r) => [r.id, r]));
    const items = [];
    for (const id of (Array.isArray(ids) ? ids : []).slice(0, 1000)) {
      const dir = printLibItemDir(id);
      const names = await printLibModelNames(dir);
      const proven = [];
      if (remote) {
        for (const n of names) {
          if (!PLT.isModelFile(n)) continue;
          if ((await printLibProveInBucket(remote, id, n, path.join(dir, n))).ok) proven.push(n);
        }
      }
      const c = PLT.classifyForDelete(names, proven);
      const rec = recs.get(id);
      items.push({ id, online: c.online, onlineOnly: c.onlineOnly, local: c.local, inPlace: rec && rec.externalPath ? 1 : 0 });
    }
    return { ok: true, configured: !!remote, items };
  } catch (e) { return { ok: false, configured: false, items: [], error: String((e && e.message) || e) }; }
});

ipcMain.handle('hub:printlib-remove-local', async (_e, id) => {
  if (printLibSweeping) return { ok: false, removed: 0, kept: [], error: 'A cleanup is already running.' };
  const remote = printLibRemote();
  if (!remote) return { ok: false, removed: 0, kept: [], error: 'No online storage is configured.' };
  printLibSweeping = true;
  try {
    const dir = printLibItemDir(id);
    let removed = 0;
    const kept = [];
    for (const n of await printLibModelNames(dir)) {
      if (!PLT.isModelFile(n)) continue;              // previews and notes stay
      const full = path.join(dir, n);
      if (!printLibContains(full)) continue;
      let st;
      try { st = await fs.promises.stat(full); } catch (_) { continue; }
      if (!st.isFile()) continue;
      // Proven again, now, as its own request: a plan made when the question
      // opened is not proof at the moment the file goes.
      const r = await printLibProveInBucket(remote, id, n, full);
      if (!r.ok) { kept.push({ filename: n, error: r.error }); continue; }
      // The sidecar first, as the tier sweep does: a crash between the two
      // leaves a redundant sidecar beside a file still there, never a model
      // with no record of where it went.
      const sidePath = full + PLT.SIDECAR_EXT;
      try {
        await fs.promises.writeFile(sidePath, JSON.stringify(PLT.makeSidecar({
          size: st.size, sha256: r.sha256, key: r.key,
          provider: printLibSidecarProvider(remote), at: new Date().toISOString(),
        })));
      } catch (e) { kept.push({ filename: n, error: String(e.message || e) }); continue; }
      // To the Trash, never unlinked. If the Trash refuses, the model stays
      // and its sidecar goes, so the listing does not claim it left.
      try { await shell.trashItem(full); removed += 1; }
      catch (e) {
        try { await fs.promises.unlink(sidePath); } catch (_) { /* the sidecar beside a present file is harmless */ }
        kept.push({ filename: n, error: String(e.message || e) });
      }
    }
    return { ok: true, removed, kept };
  } catch (e) {
    return { ok: false, removed: 0, kept: [], error: String((e && e.message) || e) };
  } finally { printLibSweeping = false; }
});

ipcMain.handle('hub:printlib-delete-remote', async (_e, id) => {
  try {
    const dir = printLibItemDir(id);
    const names = await printLibModelNames(dir);
    const sidecars = await printLibSidecarMap(dir);
    const markers = await printLibOnlineMap(dir);
    // Every object this record's models may be under, with the remote that holds it.
    const targets = [];
    const add = (filename, remote, key) => {
      if (remote && key && !targets.some((t) => t.remote === remote && t.key === key)) targets.push({ filename, remote, key });
    };
    const inUse = printLibRemote();
    const ids = [...new Set([PLL.itemDirName(id), String(id || '')])].filter(Boolean);
    const models = new Set(names.filter(PLT.isModelFile));
    for (const n of sidecars.keys()) if (PLT.isModelFile(n)) models.add(n);
    for (const n of markers.keys()) if (PLT.isModelFile(n)) models.add(n);
    for (const n of models) {
      if (inUse) for (const k of ids) add(n, inUse, S3C.objectKey(inUse.prefix, k, n));
      const side = sidecars.get(n);
      if (side && side.key) for (const r of printLibRemotesFor(side.provider)) add(n, r, side.key);
      const mark = markers.get(n);
      const bucket = printLibS3({ evenIfOff: true });
      if (mark && mark.key && bucket) add(n, bucket, mark.key);
      if (mark && mark.key && !bucket) targets.push({ filename: n, remote: null, key: mark.key });
    }
    const failed = [];
    for (const t of targets) {
      if (!t.remote) { failed.push({ filename: t.filename, error: 'The bucket this model is in is not set up on this computer.' }); continue; }
      try {
        const before = await t.remote.client.head(t.key);
        if (!before) continue;                         // never there: nothing to delete
        await t.remote.client.del(t.key);
        // The S3 client's delete swallows its errors: only a second look proves it went.
        const after = await t.remote.client.head(t.key);
        if (after) failed.push({ filename: t.filename, error: 'The online copy is still there after the delete.' });
      } catch (e) { failed.push({ filename: t.filename, error: String((e && e.message) || e) }); }
    }
    return failed.length ? { ok: false, failed } : { ok: true };
  } catch (e) { return { ok: false, failed: [{ filename: '', error: String((e && e.message) || e) }] }; }
});

// Save a generated thumbnail / user photo (data URL from the renderer) into the item folder.
ipcMain.handle('hub:printlib-save-image', async (_e, { id, name, dataUrl } = {}) => {
  try {
    const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m) return { ok: false, error: 'Unsupported image data' };
    requirePrintLib();
    const dir = printLibItemDir(id);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const safeName = path.basename(String(name || 'img')).replace(/[^a-zA-Z0-9_.-]/g, '_');
    const dest = path.join(dir, safeName);
    await fs.promises.writeFile(dest, Buffer.from(m[2], 'base64'));
    return { ok: true, filename: safeName, fullPath: dest };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

/**
 * Write a record's thumbnail into its own vault folder AND PROVE IT LANDED.
 *
 * The picture is 94% of a print-file record — 914 bytes without it, 14,900 with
 * — and the store is one encrypted JSON document with a hard 50 MB ceiling. At
 * 5,000 files the thumbnails alone are 71 MB, past which every save is refused
 * and a shop loses its day at the next launch. On disk, 10,000 files is 8.9 MB.
 *
 * The write and the read-back are ONE call, in main, on purpose. The caller has
 * to drop its in-store copy to get the saving, and it must only do that on
 * proof — so the proof cannot be a second round trip the caller might skip,
 * mis-order, or lose to a reload in between. `verified` is true only when the
 * bytes were read back off the disk afterwards and match what went in.
 *
 * A failure returns {ok:false} and the caller keeps its copy. Nothing here ever
 * deletes anything.
 */
ipcMain.handle('hub:printlib-save-thumb', async (_e, { id, dataUrl } = {}) => {
  try {
    const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m) return { ok: false, error: 'Unsupported image data' };
    const bytes = Buffer.from(m[2], 'base64');
    if (!bytes.length) return { ok: false, error: 'Empty image' };
    requirePrintLib();
    const dir = printLibItemDir(id);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const filename = m[1] === 'png' ? 'thumb.png' : (m[1] === 'webp' ? 'thumb.webp' : 'thumb.jpg');
    const dest = path.join(dir, filename);
    await fs.promises.writeFile(dest, bytes);
    /* Read it back. A write that returned without throwing is not evidence the
     * file is there and whole: a full disk, a share that dropped mid-write and
     * a folder that was removed underneath all come back quiet. */
    let verified = false;
    try {
      const back = await fs.promises.readFile(dest);
      verified = back.length === bytes.length && back.equals(bytes);
    } catch (_) { verified = false; }
    return { ok: true, filename, verified };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

/**
 * Thumbnails for many records at once, by record id and filename.
 *
 * By ID rather than by path, because the library can be MOVED — see
 * lib/print-library-location.js — and a full path stored in a record would rot
 * the moment somebody pointed the vault at a different disk. Main resolves the
 * folder each time, so a moved library keeps its pictures.
 *
 * In one call rather than one per card: a thousand-card grid is a thousand IPC
 * round trips otherwise, which is the cost this whole change exists to avoid.
 */
ipcMain.handle('hub:printlib-load-thumbs', async (_e, wanted) => {
  const out = {};
  if (!Array.isArray(wanted)) return out;
  for (const item of wanted.slice(0, 400)) {
    const id = item && item.id;
    const file = item && item.file;
    if (!id || !file) continue;
    try {
      const safeName = path.basename(String(file));
      const full = path.join(printLibItemDir(id), safeName);
      if (!printLibContains(path.resolve(full))) continue;
      const buf = await fs.promises.readFile(full);
      const ext = path.extname(safeName).slice(1).toLowerCase();
      const mime = ext === 'png' ? 'image/png' : (ext === 'webp' ? 'image/webp' : 'image/jpeg');
      out[id] = `data:${mime};base64,${buf.toString('base64')}`;
    } catch (_) { /* a missing picture is a card with no picture, not an error */ }
  }
  return out;
});

// The groups' chosen pictures (the Mac's group-pictures/ in the library folder), for the group
// chips and header: by the names settings give, read only from this computer (D7 step 2, C2).
ipcMain.handle('hub:printlib-group-pictures', async (_e, rels) => {
  return require('./lib/main/group-pictures').readGroupPictures(rels, printLibRoots().roots);
});

// Set Group Picture… (C2b): the window's JPEG, decoded and encoded again here under the Mac's limits,
// written under a new name into group-pictures/ of the library's CURRENT folder only. Deletes nothing.
ipcMain.handle('hub:printlib-group-picture-write', async (_e, req) => {
  const GP = require('./lib/main/group-pictures');
  const { nativeImage } = require('electron');
  return GP.writeGroupPicture({ path: req && req.path, bytes: req && req.bytes,
    root: printLibRoots().primary, encode: GP.encodeWith(nativeImage) });
});

// Load a saved image back as a data URL for display.
ipcMain.handle('hub:printlib-load-image', async (_e, fullPath) => {
  const safe = path.resolve(String(fullPath || ''));
  if (!printLibReadable(safe)) return null;
  try {
    const got = await printLibReadBytes(safe, Infinity);
    if (!got.ok) return null;
    const buf = got.buf;
    const ext = path.extname(safe).slice(1).toLowerCase();
    const mime = ext === 'png' ? 'image/png' : (ext === 'webp' ? 'image/webp' : 'image/jpeg');
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch (_) { return null; }
});

// Open a library model in the user's installed slicer GUI (detached — outlives us).
/**
 * Open a print in the slicer — ALL of it.
 *
 * Spiderman is a head, two arms and a torso, and opening him means opening the
 * four of them together. This took exactly one path, so a four-part print
 * opened its head and nothing else, and the only way to load the rest was four
 * more trips through the library.
 *
 * `filePaths` (a list) is the shape now; `filePath` still works and is what
 * every single-file caller sends. The list is spawned as ONE command with four
 * arguments rather than four commands: every slicer that takes a file on the
 * command line takes several, and four `spawn`s would be four slicer windows
 * each holding one limb.
 *
 * Every path is checked and rehydrated before ANY of them launches. A part that
 * is missing or stuck in the bucket stops the whole open and says which one —
 * a slicer that came up holding three quarters of a print, with the fourth
 * silently dropped, is how you print a Spiderman with one arm.
 */
ipcMain.handle('hub:printlib-open-in-slicer', async (_e, { filePath, filePaths, slicerPath } = {}) => {
  const wanted = (Array.isArray(filePaths) && filePaths.length ? filePaths : [filePath])
    .map((f) => String(f || '')).filter(Boolean);
  if (!wanted.length) return { ok: false, error: 'File not found.' };
  const safes = [];
  for (const w of wanted) {
    const safe = path.resolve(w);
    if (!printLibReadable(safe)) return { ok: false, error: 'File is outside the library.' };
    // The slicer opens a path, so the bytes have to be there before it launches —
    // handing it a tiered file would open an empty window with no explanation.
    // The error is surfaced rather than folded into "File not found": "your bucket
    // credentials expired" and "you deleted this" need different responses.
    const back = await printLibReadyToRead(safe);
    if (!back.ok) return { ok: false, error: back.error };
    if (!fs.existsSync(safe)) return { ok: false, error: `File not found: ${path.basename(safe)}` };
    // From a linked folder only a model is ever handed to a slicer or the system to open: a
    // .command, .exe, .lnk or .app planted on a shared NAS is never run.
    if (!printLibContains(safe) && !linkedFolders.openable(safe)) return { ok: false, error: 'Only a model file opens in the slicer.' };
    safes.push(safe);
  }
  if (slicerPath && fs.existsSync(slicerPath) && isAllowedSlicerBinary(slicerPath)) {
    try {
      const { spawn } = require('node:child_process');
      const child = spawn(slicerPath, safes, { detached: true, stdio: 'ignore', windowsHide: false });
      child.on('error', () => {});
      child.unref();
      return { ok: true, opened: 'slicer', count: safes.length };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  }
  // No slicer configured — fall back to the OS default handler for the file type. The system runs
  // what it is given by its own rules, so each file must be a MODEL where it really is (#3417 review):
  // its real path, a plain file, a model's extension, inside the library's roots or a linked folder,
  // and not a launcher underneath (OpenGuard). All are checked before any opens, and each again just
  // before its own open; the real path is what is opened.
  try {
    const reals = [];
    for (const asked of safes) {
      const inLibrary = printLibContains(asked);
      // Confined by REAL paths on both sides (realFileWithin realpaths each folder), so a linked folder
      // reached through a symlink still opens; the asked path already passed linkedFolders.openable.
      const dirs = inLibrary ? printLibRoots().roots : linkedFolders.ownFolders();
      const r = SafeFilePath.realFileWithin(asked, { dirs, exts: SafeFilePath.MODEL_EXTS, fs, path });
      if (!r.ok) return { ok: false, error: 'Only a model file opens in the slicer.' };
      if (OpenGuard.refusal(r.real)) return { ok: false, error: NOT_A_DOCUMENT };
      reals.push(r.real);
    }
    for (const real of reals) {
      if (OpenGuard.refusal(real)) return { ok: false, error: NOT_A_DOCUMENT };
      await shell.openPath(real);
    }
    return { ok: true, opened: 'os', count: reals.length };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// Read a library model file's raw bytes (base64) so the renderer can parse/render an
// STL preview. Confined to the library vault; capped so a giant file can't blow up IPC.
/**
 * Returns {ok:true, b64} or {ok:false, reason}, and used to return a bare string
 * or `null`.
 *
 * `null` meant four different things — not in the library, gone from the tier it
 * was moved to, unreadable, or simply bigger than the old 60 MB ceiling — and
 * the one caller wrote `if (b64)`, so all four skipped the mesh, the geometry
 * key and the thumbnail with nothing said. A big STL joined the library as an
 * icon with no numbers and no reason given, which is indistinguishable from an
 * import that quietly did not work.
 *
 * Only one caller (renderer/printfiles.js enrichPrintFile), so the shape is
 * changed rather than a second signal bolted on.
 */
ipcMain.handle('hub:printlib-read-bytes', async (_e, fullPath) => {
  const safe = path.resolve(String(fullPath || ''));
  if (!printLibReadable(safe)) return { ok: false, reason: 'unavailable' };
  // Tiered? Fetch it back first. This returns immediately for the overwhelming
  // majority of calls, where the file is simply present.
  const back = await printLibReadyToRead(safe);
  if (!back.ok) return { ok: false, reason: 'unavailable' };
  // The mesh budget, not the read budget: these bytes cross IPC as base64 and
  // become a triangle list in the renderer, purely to draw a picture.
  const got = await printLibReadBytes(safe, MESH_ANALYSIS_MAX_BYTES);
  if (!got.ok && got.reason === 'too-large') return { ok: false, reason: 'too-large' };
  if (!got.ok) return { ok: false, reason: 'unavailable' };
  return { ok: true, b64: got.buf.toString('base64') };
});

// The expensive 3MF/STL work now lives in lib/mf-jobs.js and normally runs in a
// utilityProcess (lib/mf-worker.js) so it can't stop the thread drawing the app.
// mfRun() below is the client every 3MF handler goes through.
const mfJobs = require('./lib/mf-jobs');

// ── the converter's worker process ──────────────────────────────────────────
// One long-lived utilityProcess, forked on first use and reused. Jobs are correlated by
// id, so several can be in flight; the child answers them in order and none of them are
// on this thread.
//
// If the fork fails, jobs run HERE instead — the app converts exactly as it did before,
// freeze and all, rather than losing the feature to a process that wouldn't start. Same
// code either way (lib/mf-jobs.js), so the fallback can't drift from the real path.
//
// The bookkeeping moved to lib/mf-client.js so it could be tested: living here, it
// shipped without a guard for a child that HANGS rather than exits, which left the
// renderer waiting on a promise that would never settle. See test/mf-client.test.js.
const mfClient = require('./lib/mf-client').createMfClient({
  fork: () => utilityProcess.fork(path.join(__dirname, 'lib', 'mf-worker.js'), [], {
    serviceName: 'khayt-3mf',
    stdio: 'ignore',
  }),
  inline: (op, args) => mfJobs.run(op, args),
  onWarn: (m) => { try { console.warn('[3mf]', m); } catch (_) {} },
});

/** Run a lib/mf-jobs op off this thread, or on it if there's no child to run it on. */
function mfRun(op, args) {
  return mfClient.run(op, args);
}

app.on('will-quit', () => { try { mfClient.dispose(); } catch (_) {} });
// Per-phone keys (lib/lan-devices.js), made once. Every accepted request nonce is already on disk
// (an fsync'd log) before it is answered; quitting compacts that log into the snapshot (#3151).
let _lanDevicesStore = null;
function lanDevicesStore() {
  if (!_lanDevicesStore) {
    _lanDevicesStore = require('./lib/lan-devices').createLanDevices({
      fs,
      keyPath: path.join(app.getPath('userData'), 'khayt-lan-devices.key'),
      seal: (s) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(s) : null),
      unseal: (b) => safeStorage.decryptString(b),
    });
  }
  return _lanDevicesStore;
}
app.on('will-quit', () => { try { if (_lanDevicesStore) _lanDevicesStore.flushNonces(); } catch (_) { /* the log keeps them */ } });
app.on('will-quit', () => { try { releaseStoreOwnership(); } catch (_) {} });

/**
 * Jobs that produce a file write it to a temp path; this puts it where it belongs once the
 * destination is known (which, for a save dialog, is only after the work is done). Rename
 * when it can, copy when the temp and the destination are on different volumes.
 */
async function mfFinalize(tmpPath, finalPath) {
  try {
    await fs.promises.rename(tmpPath, finalPath);
  } catch (_) {
    await fs.promises.copyFile(tmpPath, finalPath);
    try { await fs.promises.unlink(tmpPath); } catch (_) {}
  }
}
function mfTempPath(ext) {
  return path.join(app.getPath('temp'), `khayt-3mf-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}.${ext}`);
}
async function mfDiscard(tmpPath) {
  if (tmpPath) { try { await fs.promises.unlink(tmpPath); } catch (_) {} }
}

// Mesh for a print file in the vault (STL or 3MF). Confined to the vault, like read-bytes.
ipcMain.handle('hub:printlib-mesh', async (_e, fullPath) => {
  const safe = path.resolve(String(fullPath || ''));
  if (!printLibReadable(safe)) return { ok: false };
  // The converter runs in a worker that only knows about paths, so a tiered file
  // has to be back on disk before the job is handed over.
  const back = await printLibReadyToRead(safe);
  if (!back.ok) return { ok: false, error: back.error };
  try {
    const stat = await fs.promises.stat(safe);
    if (stat.size > 200_000_000) return { ok: false, error: 'too-large' };
    return await mfRun('mesh', { src: safe, maxBytes: 200_000_000 });
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

/* What a library file says about how it prints (lib/mf-jobs printFacts → lib/print-facts.js),
 * for the Edit print file dialog's "How it prints". Same confinement as the mesh above. A file
 * tiered off to cloud storage is NOT fetched for this: reading the zip would download the model
 * just to show a few lines (the Mac's rule, Shop+Library loadPrintFacts); it says nothing. */
ipcMain.handle('hub:printlib-facts', async (_e, fullPath) => {
  const safe = path.resolve(String(fullPath || ''));
  if (!printLibReadable(safe)) return { ok: false };
  if (!/\.3mf$/i.test(safe)) return { ok: true, facts: null };
  try {
    const stat = await fs.promises.stat(safe);
    if (stat.size > 200_000_000) return { ok: true, facts: null };
    // Read once per version of the file (lib/main/print-facts-cache.js): reopening the dialog
    // read up to 200 MB and built the whole mesh in the shared worker every time.
    return await printFactsCache().get(safe, stat);
  } catch (e) { return { ok: true, facts: null, notHere: true }; }
});
let _printFactsCache = null;
function printFactsCache() {
  if (!_printFactsCache) {
    const { createPrintFactsCache } = require('./lib/main/print-facts-cache.js');
    _printFactsCache = createPrintFactsCache({ run: (src) => mfRun('printFacts', { src, maxBytes: 200_000_000 }) });
  }
  return _printFactsCache;
}

// ── 3MF converter (multi-printer) ───────────────────────────────────────────
// Reading is confined to the app's own folders + any source the user explicitly
// picked through our own open dialog (approved for this session).
//
// Writing is a SEPARATE question, and conflating the two was a hole. Writing needs
// consent for that destination: either the path came back from our own save dialog
// in this same call, or it sits under a folder the user chose in the output-folder
// picker. "The file happens to live somewhere we are allowed to read" is not consent
// to write there — see mfWriteAllowed below.
// A ceiling on the file we're willing to pull into memory at all. 200 MB turned out to be
// under what people actually download: a 229 MB multi-plate poster was refused at every
// converter entry point with "File is too large", which reads as a broken app rather than
// a deliberate limit. 600 MB clears that class of file. What the limit is really guarding —
// unbounded INFLATION — is bounded separately and much more tightly by mf-convert's member
// budget, and normalizing no longer inflates geometry at all.
const MF_MAX_BYTES = 600_000_000;
const approvedConvertSources = new Set();
const approvedConvertDirs = new Set(); // user-picked output folders (batch) — writes allowed under these
function mfAllowedDirs() {
  return [
    app.getPath('userData'), app.getPath('documents'), app.getPath('downloads'),
    app.getPath('desktop'), app.getPath('temp'),
  ].map((d) => path.resolve(d));
}
const convertPaths = require('./lib/convert-paths');

function mfReadAllowed(p) {
  return convertPaths.readAllowed(p, {
    approvedSources: approvedConvertSources,
    approvedDirs: approvedConvertDirs,
    appDirs: mfAllowedDirs(),
  });
}

/**
 * May the renderer have us WRITE here, without asking the user first?
 *
 * Only under a folder the user picked in the output-folder dialog — see
 * lib/convert-paths.js for why that is a different question from reading.
 *
 * Symlinks are resolved on the PARENT directory before the check, and a parent we
 * cannot resolve is refused rather than allowed: the destination file itself usually
 * does not exist yet (that is the point), so it is the directory that has to be real.
 * Without this, a link planted inside an approved output folder would carry the write
 * back out of it.
 */
function mfWriteAllowed(p) {
  const safe = path.resolve(String(p || ''));
  let realParent;
  try {
    realParent = fs.realpathSync(path.dirname(safe));
  } catch (_) {
    return false; // fail closed — an unresolvable destination is not an approved one
  }
  const target = path.join(realParent, path.basename(safe));
  const dirs = [];
  for (const d of approvedConvertDirs) {
    try { dirs.push(fs.realpathSync(d)); } catch (_) { /* dropped folder — no longer approved */ }
  }
  return convertPaths.writeAllowed(target, { approvedDirs: dirs });
}

/**
 * Ask the user where to put a finished file. The answer is theirs, so it needs no
 * further gate; returns null when they cancel.
 */
async function mfAskWhereToSave(sender, { defaultPath, filters }) {
  const win = BrowserWindow.fromWebContents(sender);
  const result = await dialog.showSaveDialog(win, { defaultPath, filters });
  if (result.canceled || !result.filePath) return null;
  return path.resolve(result.filePath);
}

ipcMain.handle('hub:mf-pick', async (_e) => {
  const win = BrowserWindow.fromWebContents(_e.sender);
  const result = await dialog.showOpenDialog(win, {
    filters: [{ name: '3MF model', extensions: ['3mf'] }], properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
  const p = path.resolve(result.filePaths[0]);
  approvedConvertSources.add(p);
  return { ok: true, path: p, name: path.basename(p) };
});

// A file DROPPED on the window counts as picked. Only the preload sends this (droppedFilePath), with
// the path Electron gives for a real File from the person's own disk; the window cannot name a path.
ipcMain.handle('hub:dropped-file', (_e, p) => {
  if (typeof p === 'string' && path.isAbsolute(p) && /\.(3mf|stl)$/i.test(p)) approvedConvertSources.add(path.resolve(p));
  return true;
});

// Multi-select 3MF picker for batch conversion.
ipcMain.handle('hub:mf-pick-multi', async (_e) => {
  const win = BrowserWindow.fromWebContents(_e.sender);
  const result = await dialog.showOpenDialog(win, {
    filters: [{ name: '3MF model', extensions: ['3mf'] }], properties: ['openFile', 'multiSelections'],
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
  const files = result.filePaths.map((fp) => path.resolve(fp));
  files.forEach((fp) => approvedConvertSources.add(fp));
  return { ok: true, files: files.map((fp) => ({ path: fp, name: path.basename(fp) })) };
});

// Output-folder picker for batch conversion (grants write access under the chosen dir).
ipcMain.handle('hub:mf-pick-outdir', async (_e) => {
  const win = BrowserWindow.fromWebContents(_e.sender);
  const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
  if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
  const dir = path.resolve(result.filePaths[0]);
  approvedConvertDirs.add(dir);
  return { ok: true, dir };
});

ipcMain.handle('hub:mf-analyze', async (_e, { path: srcPath } = {}) => {
  try {
    if (!srcPath || !mfReadAllowed(srcPath)) return { ok: false, error: 'File is outside an allowed folder.' };
    return await mfRun('analyze', { src: srcPath, maxBytes: MF_MAX_BYTES });
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// Decimated mesh for a converter SOURCE file (STL or 3MF) — for the "what am I
// converting?" 3D preview. Same allow-list as analyze/convert (picked sources only).
ipcMain.handle('hub:convert-mesh', async (_e, { path: srcPath } = {}) => {
  try {
    if (!srcPath || !mfReadAllowed(srcPath)) return { ok: false, error: 'outside-allowed' };
    return await mfRun('mesh', { src: srcPath, maxBytes: MF_MAX_BYTES });
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

ipcMain.handle('hub:mf-convert', async (_e, { path: srcPath, targetId, mode, slotMap, outPath, intoVaultId, targetProfile, fullSpectrum, fsPhysical, fsPhysicalHex, filaments, process, bandSwap, mergeToSlots, spoolMerge, spoolStrict, growToSlots, slotSpools, colorMix, vlhGuard, leaveOutStops } = {}) => {
  try {
    if (!srcPath || !mfReadAllowed(srcPath)) return { ok: false, error: 'Source file is outside an allowed folder.' };
    // The converted file lands in temp first. The save dialog can only be answered after
    // the work is done, and a 228 MB result has no business travelling back down a pipe
    // just to be written out again from here.
    const tmp = mfTempPath('3mf');
    const r = await mfRun('convert', {
      src: srcPath, maxBytes: MF_MAX_BYTES, tmpOut: tmp,
      opts: { targetId, mode, slotMap, targetProfile, fullSpectrum, fsPhysical, fsPhysicalHex, filaments, process, bandSwap, mergeToSlots: !!mergeToSlots,
        // "Match to loaded spools" (lib/spool-match.js): an explicit merge, checked again in
        // mf-convert, and the flag that refuses rather than writing a file nothing moved in.
        spoolMerge: spoolMerge || null, spoolStrict: !!spoolStrict,
        growToSlots: growToSlots || null, slotSpools: Array.isArray(slotSpools) ? slotSpools : null,
        colorMix: !!colorMix,
        // Variable layer height on a Snapmaker-Orca target (lib/mf-convert.js applyVlhGuard):
        // 'keep-layers' (the default) or 'keep-prime-tower'. Anything else is the default.
        vlhGuard: mfVlhGuard(vlhGuard),
        leaveOutStops: leaveOutStops === true },
    });
    if (!r.ok) { await mfDiscard(tmp); return r; }

    // In-app destination: move the converted 3MF straight into a print-file
    // record's vault (userData/print-files-vault/<id>/), no save dialog.
    if (intoVaultId) {
      const dir = printLibItemDir(intoVaultId);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const tag = String(targetId || 'out').replace(/[^a-zA-Z0-9]/g, '').slice(0, 14) || 'out';
      const filename = `converted-${Date.now().toString(36)}-${tag}.3mf`;
      const dest = path.join(dir, filename);
      await mfFinalize(r.tmpPath, dest);
      const stat = await fs.promises.stat(dest);
      return { ok: true, vault: true, filename, ext: '3mf', size: stat.size, outPath: dest, report: r.report };
    }

    // A renderer-chosen destination is only honoured under a folder the user picked in
    // the output-folder dialog (batch conversion). Anything else asks.
    let finalPath = outPath ? path.resolve(String(outPath)) : null;
    if (finalPath && !mfWriteAllowed(finalPath)) {
      await mfDiscard(r.tmpPath);
      return { ok: false, error: 'Output path is outside the folder you chose for converted files.' };
    }
    if (!finalPath) {
      const base = path.basename(String(srcPath)).replace(/\.3mf$/i, '') + `-${targetId || 'converted'}.3mf`;
      finalPath = await mfAskWhereToSave(_e.sender, {
        defaultPath: base, filters: [{ name: '3MF model', extensions: ['3mf'] }],
      });
      if (!finalPath) { await mfDiscard(r.tmpPath); return { ok: false, canceled: true }; }
    }
    await mfFinalize(r.tmpPath, finalPath);
    return { ok: true, outPath: finalPath, report: r.report };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// ── one plate of a multi-plate 3MF (lib/plates.js) ─────────────────────────
// Same gates as convert: the source must be one the converter may read, and the
// only path that leaves this process for writing is the one the save dialog
// returns. A plate split out to CONVERT goes to a folder of our own under temp,
// named after its source ("poster-plate6.3mf") so the converter, and the save
// dialog after it, show a name the maker recognises. That file is then a source
// like any picked one, and the folders are cleared on quit.
const mfPlateDirs = new Set();
function mfPlateIndex(plate) {
  const n = Number(plate);
  return Number.isInteger(n) && n >= 1 && n <= 10000 ? n : null;
}
ipcMain.handle('hub:mf-plates', async (_e, { path: srcPath } = {}) => {
  try {
    if (!srcPath || !mfReadAllowed(srcPath)) return { ok: false, error: 'Source file is outside an allowed folder.' };
    return await mfRun('plates', { src: srcPath, maxBytes: MF_MAX_BYTES });
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});
ipcMain.handle('hub:mf-plate-extract', async (_e, { path: srcPath, plate, save } = {}) => {
  try {
    if (!srcPath || !mfReadAllowed(srcPath)) return { ok: false, error: 'Source file is outside an allowed folder.' };
    const index = mfPlateIndex(plate);
    if (!index) return { ok: false, error: 'No such plate.' };
    const name = require('./lib/plates').plateFileName(path.basename(String(srcPath)), index);
    const tmp = mfTempPath('3mf');
    const r = await mfRun('extractPlate', { src: srcPath, maxBytes: MF_MAX_BYTES, plate: index, tmpOut: tmp });
    if (!r.ok) { await mfDiscard(tmp); return r; }
    if (save) {
      const finalPath = await mfAskWhereToSave(_e.sender, { defaultPath: name, filters: [{ name: '3MF model', extensions: ['3mf'] }] });
      if (!finalPath) { await mfDiscard(r.tmpPath); return { ok: false, canceled: true }; }
      await mfFinalize(r.tmpPath, finalPath);
      return { ok: true, outPath: finalPath, plate: r.plate, report: r.report };
    }
    const dir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'khayt-plate-'));
    mfPlateDirs.add(dir);
    const dest = path.join(dir, name);
    await mfFinalize(r.tmpPath, dest);
    approvedConvertSources.add(path.resolve(dest));
    return { ok: true, path: dest, name, plate: r.plate, report: r.report };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});
// "Split into plates" (lib/plate-split.js): every plate converted on its own, into a folder
// the maker picks. The folder is asked for FIRST — a split writes several files, and there is
// no single save dialog to answer afterwards. Each file keeps its plate name
// ("poster-plate3.3mf"); one that already exists in the folder gets a number, never overwritten.
function mfVlhGuard(v) { return v === 'keep-prime-tower' || v === 'keep-layers' ? v : undefined; }
ipcMain.handle('hub:mf-split-plates', async (_e, { path: srcPath, targetId, targetProfile, process, vlhGuard } = {}) => {
  let tmpDir = null;
  try {
    if (!srcPath || !mfReadAllowed(srcPath)) return { ok: false, error: 'Source file is outside an allowed folder.' };
    const win = BrowserWindow.fromWebContents(_e.sender);
    const pick = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    if (pick.canceled || !pick.filePaths[0]) return { ok: false, canceled: true };
    const outDir = path.resolve(pick.filePaths[0]);
    tmpDir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'khayt-split-'));
    const r = await mfRun('splitPlates', {
      src: srcPath, maxBytes: MF_MAX_BYTES, tmpDir, sourceName: path.basename(String(srcPath)),
      opts: { targetId, targetProfile, process, vlhGuard: mfVlhGuard(vlhGuard) },
    });
    if (!r || !r.ok) return r || { ok: false, error: 'Split failed.' };
    const files = [];
    for (const f of r.files) {
      if (!f.ok || !f.tmpPath) { files.push({ index: f.index, name: f.name, fileName: f.fileName, ok: false, code: f.code, error: f.error }); continue; }
      const stem = f.fileName.replace(/\.3mf$/i, '');
      let dest = path.join(outDir, f.fileName);
      for (let n = 2; fs.existsSync(dest) && n < 1000; n++) dest = path.join(outDir, `${stem}-${n}.3mf`);
      await mfFinalize(f.tmpPath, dest);
      files.push({ index: f.index, name: f.name, fileName: path.basename(dest), ok: true, outPath: dest, report: f.report });
    }
    return { ok: true, dir: outDir, files };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  finally { if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {} } }
});
app.on('will-quit', () => {
  for (const d of mfPlateDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
});
// ── end one plate ───────────────────────────────────────────────────────────

// Filament presets from the maker's installed Snapmaker Orca / OrcaSlicer, for the converter's
// per-slot "what's loaded" picker. Empty list → the converter falls back to "Generic <type>".
ipcMain.handle('hub:orca-filaments', async () => {
  try {
    const db = require('./lib/orca-db');
    return { ok: true, available: db.available(), filaments: db.listU1Filaments(),
      processes: db.listU1Processes(), defaultProcess: db.defaultU1Process(),
      // Vendors only in a packed OrcaSlicer 2.5 archive (unreadable): the converter says why.
      packed: db.packedOnlyVendors() };
  } catch (e) { return { ok: false, available: false, filaments: [], processes: [], error: String((e && e.message) || e) }; }
});

// The maker's installed-slicer printer catalogue (Snapmaker Orca + OrcaSlicer), for the converter's
// "target any printer" list. Names only — cheap; details resolved on selection via hub:orca-machine-info.
ipcMain.handle('hub:orca-printers', async () => {
  try { const db = require('./lib/orca-db'); return { ok: true, available: db.available(), printers: db.listMachines() }; }
  catch (e) { return { ok: false, available: false, printers: [], error: String((e && e.message) || e) }; }
});

// Resolved details (bed, nozzle, colour slots, process presets) for one catalogue printer.
ipcMain.handle('hub:orca-machine-info', async (_e, { name } = {}) => {
  try {
    const db = require('./lib/orca-db');
    const n = String(name || '');
    return { ok: true, info: db.machineInfo(n), processes: db.listProcessesFor(n), defaultProcess: db.defaultProcessFor(n) };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// Full Spectrum plan preview: which filaments load physically + how the extra colours are mixed.
ipcMain.handle('hub:fs-plan', async (_e, { path: srcPath, targetId, targetProfile, fsPhysical, fsPhysicalHex } = {}) => {
  try {
    if (!srcPath || !mfReadAllowed(srcPath)) return { available: false, error: 'Source file is outside an allowed folder.' };
    return await mfRun('fsPlan', { src: srcPath, maxBytes: MF_MAX_BYTES, opts: { targetId, targetProfile, fsPhysical, fsPhysicalHex } });
  } catch (e) { return { available: false, error: String((e && e.message) || e) }; }
});

// Bambu/Orca → PrusaSlicer project plan (lib/prusa-project.js): which tool each colour lands on,
// merges, ColorMix blends and warnings — or why the file cannot be converted. Read-only.
ipcMain.handle('hub:prusa-plan', async (_e, { path: srcPath, targetId, targetProfile, slotMap, colorMix, spoolMerge, slotSpools, spoolStrict } = {}) => {
  try {
    if (!srcPath || !mfReadAllowed(srcPath)) return { available: false, error: 'Source file is outside an allowed folder.' };
    return await mfRun('prusaPlan', { src: srcPath, maxBytes: MF_MAX_BYTES, opts: { targetId, targetProfile, slotMap, colorMix: !!colorMix,
      // The spool match the convert will send (lib/spool-match.js), so the preview is the output.
      spoolMerge: spoolMerge || null, slotSpools: Array.isArray(slotSpools) ? slotSpools : null, spoolStrict: !!spoolStrict } });
  } catch (e) { return { available: false, error: String((e && e.message) || e) }; }
});

// Colour-band analysis: is this painted model cleanly VERTICALLY banded, so a swap-capable printer can
// print every colour EXACTLY via M600 filament-swap pauses (instead of Full-Spectrum mixing)? Read-only.
ipcMain.handle('hub:mf-bands', async (_e, { path: srcPath, heads, pauseGcode } = {}) => {
  try {
    if (!srcPath || !mfReadAllowed(srcPath)) return { available: false, error: 'Source file is outside an allowed folder.' };
    // heads omitted → U1 4-head default (existing converter flow). heads:1 → single-extruder M600 plan.
    return await mfRun('bands', {
      src: srcPath, maxBytes: MF_MAX_BYTES,
      opts: { heads: heads || undefined, pauseGcode: pauseGcode || undefined },
    });
  } catch (e) { return { available: false, error: String((e && e.message) || e) }; }
});

// STL → 3MF: pick an STL and wrap its mesh into a clean generic 3MF any slicer opens.
ipcMain.handle('hub:stl-pick', async (_e) => {
  const win = BrowserWindow.fromWebContents(_e.sender);
  const result = await dialog.showOpenDialog(win, {
    filters: [{ name: 'STL model', extensions: ['stl'] }], properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
  const p = path.resolve(result.filePaths[0]);
  approvedConvertSources.add(p);
  return { ok: true, path: p, name: path.basename(p) };
});

ipcMain.handle('hub:stl-to-3mf', async (_e, { path: srcPath, intoVaultId } = {}) => {
  try {
    if (!srcPath || !mfReadAllowed(srcPath)) return { ok: false, error: 'Source file is outside an allowed folder.' };
    const tmp = mfTempPath('3mf');
    const r = await mfRun('stlTo3mf', { src: srcPath, maxBytes: MF_MAX_BYTES, tmpOut: tmp });
    if (!r.ok) { await mfDiscard(tmp); return r; }
    const report = r.report;
    if (intoVaultId) {
      const dir = printLibItemDir(intoVaultId);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const filename = `stl2mf-${Date.now().toString(36)}.3mf`;
      const dest = path.join(dir, filename);
      await mfFinalize(r.tmpPath, dest);
      const stat = await fs.promises.stat(dest);
      return { ok: true, vault: true, filename, ext: '3mf', size: stat.size, outPath: dest, report };
    }
    const base = path.basename(String(srcPath)).replace(/\.stl$/i, '') + '.3mf';
    const finalPath = await mfAskWhereToSave(_e.sender, { defaultPath: base, filters: [{ name: '3MF model', extensions: ['3mf'] }] });
    if (!finalPath) { await mfDiscard(r.tmpPath); return { ok: false, canceled: true }; }
    await mfFinalize(r.tmpPath, finalPath);
    return { ok: true, outPath: finalPath, report };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// 3MF → STL: extract the raw mesh from a 3MF and save it as a binary STL.
ipcMain.handle('hub:mf-to-stl', async (_e, { path: srcPath } = {}) => {
  try {
    if (!srcPath || !mfReadAllowed(srcPath)) return { ok: false, error: 'Source file is outside an allowed folder.' };
    const tmp = mfTempPath('stl');
    const r = await mfRun('mfToStl', { src: srcPath, maxBytes: MF_MAX_BYTES, tmpOut: tmp });
    if (!r.ok) { await mfDiscard(tmp); return r; }
    const base = path.basename(String(srcPath)).replace(/\.3mf$/i, '') + '.stl';
    const finalPath = await mfAskWhereToSave(_e.sender, { defaultPath: base, filters: [{ name: 'STL model', extensions: ['stl'] }] });
    if (!finalPath) { await mfDiscard(r.tmpPath); return { ok: false, canceled: true }; }
    await mfFinalize(r.tmpPath, finalPath);
    return { ok: true, outPath: finalPath, triangleCount: r.triangleCount };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// HueForge → U1: build a zero-slicer Snapmaker-Orca 3MF from a solved heightfield + a
// per-band head plan (colour swaps encoded as layer_config_ranges). The relief is rebuilt
// in-process from the compact heightfield (lighter over IPC than the full triangle soup).
ipcMain.handle('hub:hf-export-3mf', async (_e, { heights, width, height, layerH, widthMm, hang, holeMm, baseLayers, tiles, bands, filaments, name, thumbPng, thumbSmallPng } = {}) => {
  try {
    if (!Array.isArray(heights) || !width || !height || !Array.isArray(bands) || !bands.length) return { ok: false, error: 'Nothing to export yet.' };
    const HF = require('./lib/hueforge');
    const HF3 = require('./lib/hueforge-3mf');
    const solve = { heights: Uint16Array.from(heights), width, height };
    const b64ToBuf = (b64) => { try { return b64 ? Buffer.from(String(b64), 'base64') : null; } catch (_) { return null; } };
    // Bigger than the bed: one 3MF per tile, all with the same bands, saved side by side
    // under the one name the maker chose. A hanger belongs to a whole picture, so a tiled
    // one goes without (the panel says so).
    const plan = tiles ? HF.planTiles(width, height, widthMm, { x: 270, y: 270 }) : null;
    if (plan && plan.tiles.length > 1) {
      const base = String(name || 'hueforge').replace(/[^\w.-]+/g, '_') + '-U1.3mf';
      const finalPath = await mfAskWhereToSave(_e.sender, { defaultPath: base, filters: [{ name: '3MF model', extensions: ['3mf'] }] });
      if (!finalPath) return { ok: false, canceled: true };
      const stem = finalPath.replace(/(-U1)?\.3mf$/i, '');
      const written = [];
      for (const t of plan.tiles) {
        const tag = '-r' + (t.row + 1) + 'c' + (t.col + 1);
        const m = HF.heightfieldToMesh(HF.tileSolve(solve, t), { layerH, widthMm: t.widthMm });
        if (!m.triangleCount) continue;
        const buf = HF3.buildU1_3mf({
          triangles: m.triangles, bands, filaments, layerH, name: String(name || 'hueforge') + tag, sizeMm: m.sizeMm, bed: { x: 270, y: 270 },
          thumbnailPng: b64ToBuf(thumbPng), thumbnailSmallPng: b64ToBuf(thumbSmallPng),
        });
        if (!buf) return { ok: false, error: 'Failed to build the 3MF for tile' + tag + '.' };
        const out = stem + tag + '-U1.3mf';
        await fs.promises.writeFile(out, buf);
        written.push(out);
      }
      return { ok: true, outPath: written[0], files: written.length, cols: plan.cols, rows: plan.rows };
    }
    const mesh = HF.heightfieldToMesh(solve, { layerH, widthMm, hang, holeMm, baseLayers });
    if (!mesh.triangleCount) return { ok: false, error: 'Empty model.' };
    const buf = HF3.buildU1_3mf({
      triangles: mesh.triangles, bands, filaments, layerH, name, sizeMm: mesh.sizeMm, bed: { x: 270, y: 270 },
      thumbnailPng: b64ToBuf(thumbPng), thumbnailSmallPng: b64ToBuf(thumbSmallPng),
    });
    if (!buf) return { ok: false, error: 'Failed to build the 3MF.' };
    const base = String(name || 'hueforge').replace(/[^\w.-]+/g, '_') + '-U1.3mf';
    const finalPath = await mfAskWhereToSave(_e.sender, { defaultPath: base, filters: [{ name: '3MF model', extensions: ['3mf'] }] });
    if (!finalPath) return { ok: false, canceled: true };
    await fs.promises.writeFile(finalPath, buf);
    return { ok: true, outPath: finalPath, triangleCount: mesh.triangleCount, sizeMm: mesh.sizeMm };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// HueForge FLAT → U1: the toolchanger mode. Where the relief encodes colour as height and
// ships one mesh plus a Z-band table, this ships one mesh PART per colour, each tagged with
// its head, and no layer ranges at all.
//
// Only the label field crosses IPC, not the geometry. The renderer already computed it for
// the preview, and rebuilding the parts here from labels + palette is far cheaper than
// sending a triangle soup — the same reason the relief path sends a heightfield.
ipcMain.handle('hub:hf-export-flat-3mf', async (_e, { labels, palette, width, height, widthMm, heightMm, capMm, layerH, filaments, baseHead, name, thumbPng, thumbSmallPng } = {}) => {
  try {
    if (!Array.isArray(labels) || !labels.length || !Array.isArray(palette) || !palette.length || !width || !height) {
      return { ok: false, error: 'Nothing to export yet.' };
    }
    const FLAT = require('./lib/hueforge-flat');
    const HF3 = require('./lib/hueforge-3mf');
    const built = FLAT.buildFlatParts({ labels, palette, width, height }, { widthMm, heightMm, capMm });
    if (!built || !built.parts.length) return { ok: false, error: 'Empty model.' };
    const b64ToBuf = (b64) => { try { return b64 ? Buffer.from(String(b64), 'base64') : null; } catch (_) { return null; } };
    const buf = HF3.buildFlatU1_3mf({
      parts: built.parts,
      // The renderer's slot colours win when it sent them: they are what the maker pinned in
      // the stack. buildFlatParts' own palette is the quantiser's, which may differ.
      filaments: (Array.isArray(filaments) && filaments.length) ? filaments : built.filaments,
      sizeMm: built.sizeMm,
      baseHead: Number.isInteger(baseHead) ? baseHead : built.baseHead,
      layerH, name, bed: { x: 270, y: 270 },
      thumbnailPng: b64ToBuf(thumbPng), thumbnailSmallPng: b64ToBuf(thumbSmallPng),
    });
    if (!buf) return { ok: false, error: 'Failed to build the 3MF.' };
    const base = String(name || 'hueforge-flat').replace(/[^\w.-]+/g, '_') + '-flat-U1.3mf';
    const finalPath = await mfAskWhereToSave(_e.sender, { defaultPath: base, filters: [{ name: '3MF model', extensions: ['3mf'] }] });
    if (!finalPath) return { ok: false, canceled: true };
    await fs.promises.writeFile(finalPath, buf);
    return { ok: true, outPath: finalPath, partCount: built.parts.length, sizeMm: built.sizeMm };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// The HueForge calibration card (lib/hueforge-calibrate.js): rows of stepped layers of each
// loaded filament over two backings, photographed afterwards to measure colour and TD. Built
// here from the filament list alone — the layout is deterministic, so the renderer reads the
// photo against the same plan without the geometry ever crossing IPC.
ipcMain.handle('hub:hf-export-card-3mf', async (_e, { filaments, layerH, name } = {}) => {
  try {
    if (!Array.isArray(filaments) || filaments.length < 2 || filaments.length > 4) {
      return { ok: false, error: 'The card needs 2 to 4 filaments.' };
    }
    const CAL = require('./lib/hueforge-calibrate');
    const HF3 = require('./lib/hueforge-3mf');
    const plan = CAL.planCard(filaments.map((f) => String(f)), { layerH: +layerH > 0 ? +layerH : undefined });
    const built = plan && CAL.buildCardParts(plan);
    if (!built || !built.parts.length) return { ok: false, error: 'Needs at least two different filaments.' };
    const buf = HF3.buildFlatU1_3mf({
      parts: built.parts, filaments: built.filaments, sizeMm: built.sizeMm,
      baseHead: built.baseHead, layerH: plan.layerH, name: name || 'calibration-card', bed: { x: 270, y: 270 },
    });
    if (!buf) return { ok: false, error: 'Failed to build the 3MF.' };
    const base = String(name || 'calibration-card').replace(/[^\w.-]+/g, '_') + '-U1.3mf';
    const finalPath = await mfAskWhereToSave(_e.sender, { defaultPath: base, filters: [{ name: '3MF model', extensions: ['3mf'] }] });
    if (!finalPath) return { ok: false, canceled: true };
    await fs.promises.writeFile(finalPath, buf);
    return { ok: true, outPath: finalPath, sizeMm: built.sizeMm };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// Extract an embedded preview + (3MF) colour/swap info from a print file. Local only.
ipcMain.handle('hub:extract-thumbnail', async (_e, filePath) => {
  const empty = { pngBase64: null, colors: [], swapCount: 0, source: null };
  const safe = path.resolve(String(filePath || ''));
  const allowed = [app.getPath('userData'), app.getPath('documents'), app.getPath('downloads'), app.getPath('desktop'), app.getPath('temp')];
  // Or a model in one of this computer's own linked folders (parity item 7): read only, pictured where it is.
  if (!allowed.some(d => safe.startsWith(path.resolve(d) + path.sep) || safe === path.resolve(d))
      && !linkedFolders.readable(safe)) return empty;
  try {
    const ext = path.extname(safe).slice(1).toLowerCase();
    if (ext === 'gcode' || ext === 'gco') {
      const stat = fs.statSync(safe);
      const HEAD = 32 * 1024, TAIL = 64 * 1024;
      let text;
      if (stat.size <= HEAD + TAIL) text = fs.readFileSync(safe, 'latin1');
      else {
        const fd = fs.openSync(safe, 'r');
        try {
          const h = Buffer.alloc(HEAD), tb = Buffer.alloc(TAIL);
          fs.readSync(fd, h, 0, HEAD, 0);
          fs.readSync(fd, tb, 0, TAIL, stat.size - TAIL);
          text = h.toString('latin1') + '\n' + tb.toString('latin1');
        } finally { fs.closeSync(fd); }
      }
      return extractPrintThumb({ ext, text });
    }
    if (ext === '3mf') {
      const stat = fs.statSync(safe);
      // The fourth number that governed reading one print file. `empty` is a
      // legitimate answer here — plenty of 3MFs carry no thumbnail — so past
      // this line a big one was indistinguishable from a plain one, and the
      // caller had nothing to report. The mesh budget, because a picture is
      // exactly what this is: the file is read for its numbers either way.
      if (stat.size > MESH_ANALYSIS_MAX_BYTES) return Object.assign({}, empty, { tooLarge: true });
      // The picture here; the colours in the converter's worker, because they
      // read a painted model's mesh and that takes seconds (lib/mf-jobs.js).
      const th = extractPrintThumb({ ext, buf: fs.readFileSync(safe), colours: false });
      const c = await mfRun('colours', { src: safe, maxBytes: MESH_ANALYSIS_MAX_BYTES }).catch(() => null);
      return Object.assign(th, c && c.ok
        ? { colors: c.colors || [], swapCount: c.swapCount || 0, swapsKnown: c.swapsKnown === true, slotsKnown: c.slotsKnown !== false, coloursReader: c.reader }
        : { colors: [], swapCount: 0, slotsKnown: false });
    }
  } catch (_) { /* silent */ }
  return empty;
});

// A library 3MF's colours, read again: the slots it prints with, not the
// printer's loaded spools (lib/thumbnail-extract.js COLOURS_READER). For the
// re-read of records an older reader wrote. A tiered file is NOT fetched back
// for this; it is read when it is here.
ipcMain.handle('hub:print-colours', async (_e, filePath) => {
  const safe = path.resolve(String(filePath || ''));
  const allowed = [app.getPath('userData'), app.getPath('documents'), app.getPath('downloads'), app.getPath('desktop')];
  if (!printLibContains(safe) && !allowed.some((d) => safe.startsWith(path.resolve(d) + path.sep))) return { ok: false, reason: 'unavailable' };
  if (path.extname(safe).toLowerCase() !== '.3mf') return { ok: false, reason: 'not-3mf' };
  try {
    const stat = await fs.promises.stat(safe);
    if (!stat.isFile()) return { ok: false, reason: 'unavailable' };
    if (stat.size > MESH_ANALYSIS_MAX_BYTES) return { ok: false, reason: 'too-large' };
  } catch (_) { return { ok: false, reason: 'unavailable' }; }
  const c = await mfRun('colours', { src: safe, maxBytes: MESH_ANALYSIS_MAX_BYTES }).catch(() => null);
  return c && c.ok ? { ok: true, colors: c.colors || [], swapCount: c.swapCount || 0, swapsKnown: c.swapsKnown === true, slotsKnown: c.slotsKnown !== false, reader: c.reader }
    : { ok: false, reason: 'unreadable' };
});

// --- Feature 8: Auto-export status page ---
const statusPagesDir = () => ensureDir('status-pages');

async function migrateLegacyStatusPages() {
  const dir = statusPagesDir();
  let files;
  try {
    files = await fs.promises.readdir(dir);
  } catch {
    return;
  }
  for (const name of files) {
    if (!name.startsWith('order-status-') || !name.endsWith('.html')) continue;
    const fullPath = path.join(dir, name);
    try {
      const raw = await fs.promises.readFile(fullPath, 'utf8');
      const next = sanitizeHtmlForFile(redactStatusHtmlClientRow(raw));
      if (next !== raw) await fs.promises.writeFile(fullPath, next, 'utf8');
    } catch (e) {
      console.warn('migrateLegacyStatusPages:', name, e?.message || e);
    }
  }
}

// The PIN pad's attempt limit, the Mac's (lib/main/pin-lockout.js): operator
// PINs, the admin PIN and the recovery code count together; a cooldown always
// ends. Kept in userData, not the book. Separate from the LAN server's throttle.
let _pinLockout = null;
function pinLockout() {
  if (_pinLockout) return _pinLockout;
  const file = path.join(app.getPath('userData'), 'pin-lockout.json');
  _pinLockout = require('./lib/main/pin-lockout.js').createPinLockout({
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } },
    save: (rec) => { try { fs.writeFileSync(file, JSON.stringify(rec)); } catch (_) { /* kept in memory */ } },
  });
  return _pinLockout;
}

ipcMain.handle('hub:verify-operator-pin', async (_event, { operatorId, pin } = {}) => {
  // Refused while the pad cools down: nothing is checked, nothing said about the PIN.
  const cooling = pinLockout().coolingUntil();
  if (cooling) return { ok: false, error: 'cooling_down', until: cooling };
  if (!lanServerStore?.operators?.length) syncLanServerStoreFromDisk();
  const op = (lanServerStore?.operators || []).find(o => o.id === operatorId);
  if (!op) return { ok: false, error: 'operator_not_found' };
  // A deactivated person is nobody to sign in (#2592 re-check, L4).
  if (op.active === false) return { ok: false, error: 'operator_inactive' };
  if (!op.pinHash) { noteVerified(op.id); return { ok: true, noPin: true }; }
  // Verify against either the salted PBKDF2 format or a legacy SHA-256 hash.
  // Unrecognized formats (the very old base64 scheme) report legacy_pin so the
  // renderer re-prompts to set a fresh PIN.
  if (!isManagedHash(op.pinHash)) return { ok: false, error: 'legacy_pin' };
  const ok = verifyPin(String(pin || ''), op.pinHash);
  if (ok) { noteVerified(op.id); pinLockout().right(); }
  else {
    const until = pinLockout().wrong();
    if (until) return { ok: false, error: 'cooling_down', until };
  }
  // A correct PIN against a LEGACY hash is the moment to replace it — the only
  // moment, because it is the only time the plaintext is in hand. See the note
  // on `hub:verify-pin`. The caller writes it; this cannot, because the store's
  // write chain is not here.
  return { ok, upgraded: ok && needsUpgrade(op.pinHash) ? hashPinSalted(String(pin || '')) : null };
});

// Hash a PIN/secret in the salted PBKDF2 format (renderer delegates here so all
// hashing uses Node crypto + a fresh salt).
ipcMain.handle('hub:hash-pin', async (_e, pin) => hashPinSalted(String(pin ?? '')));

// Verify a plaintext against a stored hash (salted PBKDF2 or legacy SHA-256),
// using the salt embedded in the stored hash. Used for admin-PIN + recovery-code.
//
// ── AND UPGRADE THE HASH WHILE THE PLAINTEXT IS IN HAND ──────────────────
//
// `lib/pin-hash.js` has always exported `needsUpgrade`, documented as "should
// this stored hash be upgraded to the salted format on next successful auth?".
// Nothing called it. So a shop that set its PIN before PBKDF2 shipped kept an
// unsalted SHA-256 hash for ever — verified happily on every unlock, upgraded
// never — and a four-to-eight digit PIN under unsalted SHA-256 is a lookup, not
// a search. That hash travels in backups and through cloud sync.
//
// A successful verify is the only moment the plaintext exists, so it is the
// only moment an upgrade is possible. The new hash is RETURNED rather than
// written: this handler does not know which record the caller read it from —
// an operator's `pinHash`, `settings.recoveryCodeHash` — and guessing would be
// worse than handing it back to the one place that does know.
ipcMain.handle('hub:verify-pin', async (_e, plain, stored, forOperatorId) => {
  // The same lock as the pad: the admin PIN and the recovery code count with it.
  const cooling = pinLockout().coolingUntil();
  if (cooling) return { ok: false, error: 'cooling_down', until: cooling };
  // Several owners: `stored` is `[{ id, hash }]`, one try whoever's it is. `by` says whose it was.
  const hit = (Array.isArray(stored) ? stored.slice(0, 50) : [{ id: forOperatorId, hash: stored }])
    .find((o) => o && verifyPin(String(plain ?? ''), o.hash));
  const ok = !!hit;
  if (ok) { stored = hit.hash; forOperatorId = hit.id; pinLockout().right(); }
  else {
    const until = pinLockout().wrong();
    if (until) return { ok: false, error: 'cooling_down', until };
  }
  // Whose PIN was it? The operator the screen asked for when it says (an
  // unsalted legacy hash can be shared by two people, so not every match:
  // #2592 re-check, L5), else the owner's admin PIN / recovery code: main
  // notes it, so the save that signs them in is allowed (P5).
  if (ok && stored) {
    try {
      const disk = readStoreDecryptedFromDisk() || {};
      if (require('./lib/main/wipe-gate.js').provesOwner(disk, stored, forOperatorId)) ownerProvenAt = peopleProvenAt = Date.now();
      const ops = (Array.isArray(disk.operators) ? disk.operators : []).filter((o) => o && o.active !== false);
      if (forOperatorId) {
        const o = ops.find((x) => x.id === forOperatorId);
        if (o && o.pinHash === stored) noteVerified(o.id);
      }
      const st = disk.settings || {};
      if (stored === st.recoveryCodeHash || stored === st.adminPinHash) {
        for (const o of ops) if (o && (o.roleKey || require('./lib/rbac.js').roleFromLegacy(o.role, { hasLock: true })) === 'owner') noteVerified(o.id);
      }
    } catch (_) { /* nothing noted: a later sign-in save is refused, not allowed */ }
  }
  return { ok, by: hit && hit.id, upgraded: ok && needsUpgrade(stored) ? hashPinSalted(String(plain ?? '')) : null };
});

ipcMain.handle('hub:write-status-page', async (_event, { html, orderId }) => {
  const safeId = path.basename(String(orderId || '')).replace(/[^a-zA-Z0-9_-]/g, '_');
  const dir = statusPagesDir();
  const fullPath = path.join(dir, `order-status-${safeId}.html`);
  await fs.promises.writeFile(fullPath, sanitizeHtmlForFile(html), 'utf8');
  return fullPath;
});

// Shared with LAN API live telemetry endpoint (hub:start-printer-polling fills this)
let printerStatusCache = {};

/**
 * Keep a finished job's measured figures across a restart.
 *
 * captureCompletion freezes filament and duration on the edge out of printing,
 * because the printer's counters reset when the next job starts. It froze them
 * into memory, so the window a measurement actually survived was not the 24
 * hours prefillActuals offers it for — it was "until Khayt is next quit".
 *
 * Written under its OWN store key rather than onto the machine record. Machine
 * records are rebuilt from the edit form when a shop saves one, so a field
 * living there is dropped by any unrelated visit to that dialog — which is the
 * failure print-kits already had to carry a comment about for `settings`.
 *
 * Never fails a poll: a completion that cannot be written is one measurement
 * lost, and throwing here would cost the polling loop instead.
 */
const COMPLETIONS_KEY = 'printerCompletions';

async function persistCompletions() {
  try {
    // Read-modify-write INSIDE the write chain.
    //
    // This runs on a background timer and writes the WHOLE store back. Building
    // that write from a long-lived in-memory copy is how a save made in the
    // renderer thirty seconds ago gets overwritten by a snapshot taken before
    // it — the same shape as the restore bug in #708, arriving from a different
    // direction. Re-reading first narrowed that window; it did not close it,
    // because the in-memory copy is only refreshed after a write LANDS, so any
    // write already in flight was still invisible. updateStoreOnDisk takes the
    // read inside the chain, which closes it.
    const saved = completionsToPersist(printerStatusCache);
    // Merged with what is already there, not written over it: another window
    // or the Mac app may have saved completions this session never saw.
    await updateStoreOnDisk((cur) => ({ ...cur, [COMPLETIONS_KEY]: mergePersisted(cur && cur[COMPLETIONS_KEY], saved) }));
  } catch (e) {
    console.error('persistCompletions:', e && e.message ? e.message : e);
  }
}

/** Put yesterday's finished jobs back, and NOTHING that was live at the time. */
function rehydrateCompletions() {
  try {
    // Polling can start before anything has populated the in-memory store, and
    // an empty one here would restore nothing at all — silently, which is the
    // shape of bug this whole change exists to remove. Same guard the operator
    // PIN handler already uses for the same reason.
    if (!lanServerStore || !Object.keys(lanServerStore).length) syncLanServerStoreFromDisk();
    const saved = (lanServerStore || {})[COMPLETIONS_KEY];
    const restored = restoreCompletions(saved);
    for (const [machineId, entry] of Object.entries(restored)) {
      const live = printerStatusCache[machineId];
      if (!live) { printerStatusCache[machineId] = entry; continue; }
      // A poll that has already run since boot keeps its live state, and its
      // completions are merged with the saved ones rather than replacing them.
      const merged = mergePersisted({ [machineId]: entry.completions }, { [machineId]: completionsToPersist({ [machineId]: live })[machineId] || [] })[machineId];
      if (merged && merged.length) { live.completions = merged; live.lastCompleted = merged[0]; }
    }
  } catch (e) {
    console.error('rehydrateCompletions:', e && e.message ? e.message : e);
  }
}

// A job photo a paired phone sends over the LAN (POST /api/orders/:id/photos),
// filed as the order editor's Add Photo files one: a 240px JPEG thumbnail kept
// inline on the record, and a 1600px JPEG copy in order-photos/. The same
// 60-megapixel refusal as fitImageBuffer, before any pixels are decoded, since
// this runs in the main process on bytes from the network.
function encodeLanJobPhoto(buf) {
  const { nativeImage } = require('electron');
  const img = nativeImage.createFromBuffer(buf);
  if (img.isEmpty()) return { ok: false, reason: 'not-an-image' };
  const { width, height } = img.getSize();
  if (!(width > 0 && height > 0) || (width * height) / 1e6 > 60) return { ok: false, reason: 'not-an-image' };
  const scaled = (edge) => {
    const k = Math.min(1, edge / Math.max(width, height));
    return k >= 1 ? img : img.resize({ width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), quality: 'good' });
  };
  const thumb = 'data:image/jpeg;base64,' + scaled(240).toJPEG(85).toString('base64');
  return { ok: true, thumb, full: scaled(1600).toJPEG(88) };
}

const { registerLanServer } = require('./lib/lan-server');
registerLanServer({
  fs,
  ipcMain,
  computerId: () => linkedFolders.computerId(),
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
  updateStoreOnDisk,
  getLanServerStore: () => lanServerStore,
  setLanServerStore(data) { lanServerStore = data; },
  getMainWindow: () => mainWindow,
  statusPagesDir,
  appRoot: __dirname,
  getPrinterStatusCache: () => printerStatusCache,
  // Injected rather than derived inside lan-server, which has no access to
  // Electron's app paths — and so tests can point it at a temp directory.
  receiptsDir,
  // Where a phone's job photo goes, and how it is made into the editor's two
  // sizes (encodeLanJobPhoto above).
  orderPhotosDir,
  encodeJobPhoto: encodeLanJobPhoto,
  // Signed webhooks already accepted, kept 30 days so a replay is refused
  // after a restart too (lib/webhook-replay.js, SEC-010).
  webhookSeenPath: () => path.join(app.getPath('userData'), 'khayt-webhook-seen.json'),
  // The key a paired phone checks this computer against before sending the
  // PIN (lib/lan-identity.js). Made on first use, sealed by the keychain.
  lanIdentity: require('./lib/lan-identity').createLanIdentity({
    fs,
    keyPath: path.join(app.getPath('userData'), 'khayt-lan-identity.key'),
    seal: (s) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(s) : null),
    unseal: (b) => safeStorage.decryptString(b),
  }),
  // Per-phone keys, so a phone sends the PIN once and signs every request
  // after it (lib/lan-devices.js). Beside the identity key, out of the book.
  lanDevices: lanDevicesStore(),
  // The library's own folders, so a paired phone can price a model without
  // the file leaving this computer. Rehydrate fetches back a tiered model.
  printLibrary: { itemDir: printLibItemDir, rehydrate: printLibRehydrate },
  // A phone's "Printed outside Khayt" (page 29, frame 6): the same two reads as the window's sheet.
  printedOutsideReads: (machine) => printedOutsideReads(machine),
  // A phone's "Keep as proof" (lib/lan-server.js; the Mac's phoneKeepTimelapse).
  // Looked up when a request comes, so `timelapseKeep` (declared further down) is
  // there. `discard` removes only a copy this app named (lib/timelapse-attach.js:
  // `<job>-timelapse-<stamp>.mp4`), inside order-files, never a name a request held.
  phoneTimelapse: {
    copying: (id) => timelapseKeep.isCopying(id),
    keep: (id) => timelapseKeep.keep(id),
    // A book from a newer Khayt is never written (restoreSnapshotForWindow), so no copy is made for it.
    readOnly: () => typeof _diskStoreVersion === 'number' && _diskStoreVersion > STORE_VERSION,
    discard: (filename) => {
      const name = path.basename(String(filename || ''));
      if (name !== filename || !/^[A-Za-z0-9_-]+-timelapse-[a-z0-9]+\.mp4$/.test(name)) return;
      try { fs.unlinkSync(path.join(orderFilesDir(), name)); } catch (_) { /* already gone */ }
    },
  },
  // A paired phone's Send to printer (lib/phone-printer-send-host.js; the Mac's Shop+PhonePrinterSend).
  // The files are the job's attached files, as the window's own Send offers them; the facts and the
  // upload are the window's own (readSendFacts, uploadGcodeToPrinter through yieldingFor). NOT
  // printerGate: this computer's staff lock is not asked, the phone's role is (M4, decided for Turki).
  phonePrinterSend: {
    jobFiles: (job) => require('./lib/phone-printer-send-host.js').attachedFiles(job, { dir: orderFilesDir(), fs, path }),
    facts: (fullPath) => readSendFacts(fullPath),
    upload: (machine, fullPath, start, lastLook) => yieldingFor(machine, () => uploadGcodeToPrinter(machine, fullPath, start, lastLook, sendJudge(machineSecrets.record(machine), path.basename(fullPath), { route: 'phone' }))),
    // Pause, resume, stop: the printer card's own command, then the printer read again for the answer.
    command: (machine, verb) => yieldingFor(machine, () => sendPrinterCommand(machine, verb)),
    fresh: (machine) => freshPrinterReading(machine),
    recheck: (machine) => pollPrinterSoon(machine),
    // The host lan-server built: Khayt Cloud's relay answers through the very same one.
    ready: (host) => { phonePrinterHost = host; },
    busy: (id) => pollYield.yielding(id, Date.now()) || printersCommanded.has(String(id)),
    readOnly: () => typeof _diskStoreVersion === 'number' && _diskStoreVersion > STORE_VERSION,
    logPath: path.join(app.getPath('userData'), 'khayt-phone-sends.json'),
  },
  // POST /api/store/deltas (parity item 10, lib/lan-store-deltas.js). The connectors whose signature
  // verifies here (their declared fields are what a phone may change), what the fold replaced kept in
  // sync-conflicts/ beside the book SYNCHRONOUSLY, inside the write and before it (as the Mac's SyncLosses.keep;
  // a loss that cannot be kept throws, and nothing is written), and the guard over the window's next save.
  phoneDeltas: {
    reviewedIds: (settings) => {
      const send = require('./lib/main/plugin-send.js');
      const list = settings && Array.isArray(settings.plugins) ? settings.plugins : [];
      return list.filter((e) => e && typeof e.id === 'string' && e.manifest && send.reviewedBy(e.manifest)).map((e) => e.id);
    },
    keepLosses: (losses) => keepPhoneLosses(losses),
    folded: (before, after, collections) => phoneFolded.note(require('./lib/main/phone-folded.js').entriesFor(before, after, collections)),
  },
  // Pairing a phone by a code, with a role (lib/main/phone-pairing.js). ON
  // (item 48, Option B: phones pair by code and PIN pairing for phones is
  // retired), unless a developer starts Khayt with KHAYT_PHONE_PAIRING_BY_CODE=0,
  // which also brings PIN pairing back. Read here, in main, so nothing the
  // window sends can switch it.
  // POST /api/network/switch: an owner's phone flipping "Make no internet
  // calls" (the Mac's route; lib/main/phone-network-switch.js). The same write,
  // stamp and "tell my other computers" as the window's own change. The
  // functions read networkSwitchSync when called (it is declared further down).
  phoneNetworkSwitch: require('./lib/main/phone-network-switch').createPhoneNetworkSwitch({
    getSettings: () => (lanServerStore && lanServerStore.settings) || null,
    updateNetwork: (fn) => updateStoreOnDiskAllowingLock((cur) => {
      const before = (cur.settings && cur.settings.network && typeof cur.settings.network === 'object') ? cur.settings.network : {};
      const next = fn(before);
      if (next === before) return cur;
      return Object.assign({}, cur, { settings: Object.assign({}, cur.settings, { network: next }) });
    }, ['settings.network']),
    publish: (args) => networkSwitchSync.publish(args),
    highestSeen: () => { try { return networkSwitchSync.state().highestSeen || null; } catch (_) { return null; } },
    notify: (network) => BrowserWindow.getAllWindows().forEach((w) => { try { w.webContents.send('hub:network-applied', network); } catch (_) { /* gone */ } }),
  }),
  // This computer's own copy of the PIN-phone grace date (item 67), outside the book: a book restored
  // without the date gets this one back, never a new "now + 7 days" (lib/pin-phone-grace.js).
  pinPhonesLocal: {
    read: () => { try { const v = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'pin-phones-until.json'), 'utf8')); return v && typeof v.pinPhonesUntil === 'string' ? v.pinPhonesUntil : null; } catch (_) { return null; } },
    write: (iso) => { fs.writeFileSync(path.join(app.getPath('userData'), 'pin-phones-until.json'), JSON.stringify({ pinPhonesUntil: iso })); },
  },
  // The owner's list of phones still on the PIN, kept between runs (at most 50 rows, none older than
  // seven days: lib/pin-phone-grace.js keepRows decides on read and on write).
  pinPhonesSeenLocal: {
    read: () => { try { const v = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'pin-phones-seen.json'), 'utf8')); return v && Array.isArray(v.phones) ? v.phones : []; } catch (_) { return []; } },
    write: (rows) => { fs.writeFileSync(path.join(app.getPath('userData'), 'pin-phones-seen.json'), JSON.stringify({ phones: rows })); },
  },
  phonePairing: require('./lib/main/phone-pairing').createPhonePairing({
    enabled: () => process.env.KHAYT_PHONE_PAIRING_BY_CODE !== '0',
  }),
  // Pairing a slicer plugin (Khayt for OrcaSlicer) and its /api/connectors/*
  // routes (lib/main/connector-pairing.js, connector-routes.js). ON since the
  // plugin's launch (Turki, Nov 30: LAN-only v1, as the Mac's
  // `connectorPairing`); KHAYT_CONNECTOR_PAIRING=0 switches the feature off
  // for a developer. Whether this computer TAKES files is the shop's own
  // "Accept files from slicers" (connectorLocal, below; lib/lan-server.js
  // asks both). Read here, in main, so nothing the window sends can switch
  // it on. Manifest connectors (KHAYT_CONNECTORS) stay off.
  connectorPairing: require('./lib/main/connector-pairing').createConnectorPairing({
    enabled: () => process.env.KHAYT_CONNECTOR_PAIRING !== '0',
  }),
  // "Show prices in OrcaSlicer", "Accept files from slicers" and the
  // OctoPrint key: this computer's own, in userData, never in the book.
  connectorLocal: require('./lib/main/connector-local').createConnectorLocal({
    fs,
    settingsPath: path.join(app.getPath('userData'), 'khayt-slicer-settings.json'),
    keyPath: path.join(app.getPath('userData'), 'khayt-slicer-upload.key'),
    seal: (s) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(s) : null),
    unseal: (b) => safeStorage.decryptString(b),
  }),
  // The "From slicer" inbox and a plugin's slice records beside it.
  ...(() => {
    const root = path.join(app.getPath('userData'), require('./lib/main/slicer-inbox').FOLDER_NAME);
    const slicerInbox = require('./lib/main/slicer-inbox').createSlicerInbox({ fs, root });
    return {
      slicerInbox,
      connectorSlices: require('./lib/main/connector-slices').createConnectorSlices({ fs, dir: slicerInbox.slices }),
    };
  })(),
  // _khayt._tcp over mDNS, only while the LAN server runs bound to the network.
  lanAdvertiser: require('./lib/main/lan-advertise').createLanAdvertiser({
    // outbound-exempt: inbound-server — announces this computer's own LAN server over mDNS (224.0.0.251), never off the network
    createSocket: () => require('dgram').createSocket({ type: 'udp4', reuseAddr: true }),
    interfaces: () => require('os').networkInterfaces(),
    hostname: () => require('os').hostname(),
  }),
});

/**
 * A mailto: may name a subject and a body. It may not name another recipient.
 *
 * The renderer builds these, and one of them interpolated a CLIENT'S EMAIL
 * without encoding it — an address the LAN intake form takes from anyone who can
 * reach it. `customer@example.com?bcc=attacker@evil.example` added a header to
 * the shop's own reply and copied it to a stranger, in a compose window that
 * looked normal. That is fixed where the URL is built; this refuses it here too,
 * because the main process should not open a recipient the shop cannot see.
 *
 * `cc` is refused as well: nothing in Khayt sends one, so its only appearance
 * would be an injected one.
 */
function mailtoHasNoHiddenRecipients(s) {
  const q = s.indexOf('?');
  if (q === -1) return true;                     // address only
  // A second '?' cannot appear in a correctly-encoded mailto, and an address
  // containing one is how the header gets in.
  if (s.indexOf('?', q + 1) !== -1) return false;
  let params;
  try { params = new URLSearchParams(s.slice(q + 1)); } catch { return false; }
  for (const key of params.keys()) {
    if (!/^(subject|body)$/i.test(key)) return false;
  }
  return true;
}

function isAllowedExternalUrl(s) {
  if (s.startsWith('mailto:')) return mailtoHasNoHiddenRecipients(s);
  if (s.startsWith('https://')) {
    try { return !isBlockedHost(new URL(s).hostname); } catch { return false; }
  }
  if (s.startsWith('http://')) {
    try {
      const h = new URL(s).hostname;
      if (/^localhost$/i.test(h)) return true;
      const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
      if (v4) {
        const a = +v4[1], b = +v4[2];
        if (a === 127) return true;
        if (a === 10) return true;
        if (a === 192 && b === 168) return true;
        if (a === 172 && b >= 16 && b <= 31) return true;
      }
    } catch { return false; }
  }
  return false;
}

// Resolved file:// URL of the app's own entry page. Navigation is locked to
// exactly this document — not just any file:// URL — so a compromised renderer
// cannot navigate to other local files and read them under the privileged origin.
const APP_INDEX_PATHNAME = (() => {
  try { return decodeURIComponent(require('url').pathToFileURL(path.join(__dirname, 'renderer', ENTRY_HTML)).pathname); }
  catch { return null; }
})();

function isAppIndexNavigation(navigationUrl) {
  if (!APP_INDEX_PATHNAME) return false;
  try {
    const u = new URL(navigationUrl);
    if (u.protocol !== 'file:') return false;
    // Compare only the resolved pathname (ignore query/hash so in-app reloads work).
    return decodeURIComponent(u.pathname) === APP_INDEX_PATHNAME;
  } catch { return false; }
}

// --- Safe external URL opener (mailto, https, private LAN http) ---
ipcMain.handle('hub:open-external', async (_e, url) => {
  const s = String(url || '');
  if (!isAllowedExternalUrl(s)) return { ok: false, error: 'Blocked URL' };
  // outbound-exempt: browser — hands the address to the person's own browser
  await shell.openExternal(s);
  return { ok: true };
});

// Parse a model the user DROPPED on the calculator. Takes bytes, not a path:
// hub:parse-print-file restricts which directories it will read so a renderer
// cannot name an arbitrary file, and a dropped path arrives from that same
// untrusted renderer. Bytes the OS already gave the page grant nothing new.
/* The drop-a-file path is the mesh budget, not the read budget, and for two
 * reasons at once: the page has already materialised the whole file as an
 * ArrayBuffer before it gets here, and this is the quote screen, which is the
 * one caller that actually wants the overhang report. Adding a large model to
 * the LIBRARY goes through hub:parse-print-file, which reads it off disk and
 * asks for neither. */
const INTAKE_MAX_BYTES = MESH_ANALYSIS_MAX_BYTES;
ipcMain.handle('hub:intake-model-bytes', async (_e, payload) => {
  const filename = String((payload && payload.filename) || '');
  const raw = payload && payload.bytes;
  if (!raw) return { ok: false, error: 'No file data' };
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (!buf.length) return { ok: false, error: 'Empty file' };
  if (buf.length > INTAKE_MAX_BYTES) return { ok: false, error: 'File too large (max 150 MB)', warnings: ['too-large'] };
  try {
    // The mesh analysis is asked for here rather than always, because it needs
    // the triangle list. The nozzle and support angle come from the renderer,
    // which knows which machine the shop is quoting for — a report answering the
    // wrong machine's question is worse than no report.
    const r = intakeModel({ filename, bytes: buf }, {
      risk: true,
      nozzleDiameter: Number(payload && payload.nozzleDiameter) || undefined,
      supportThresholdDeg: Number(payload && payload.supportThresholdDeg) || undefined,
      layerHeight: Number(payload && payload.layerHeight) || undefined,
      bed: (payload && payload.bed) || undefined,
    });
    return {
      ok: true,
      filename: path.basename(filename),
      exact: r.exact,
      source: r.source,
      printTimeMins: r.printTimeMins,
      filamentGrams: r.filamentGrams,
      filamentType: r.filamentType,
      filamentCost: r.filamentCost,
      slicer: r.slicer,
      geometry: r.geometry
        ? { volumeMm3: r.geometry.volumeMm3, bbox: r.geometry.bbox, triangleCount: r.geometry.triangleCount }
        : null,
      risk: r.risk,
      warnings: r.warnings,
      // A project sliced as two or more plates: each plate's own figures, and
      // the filament per slot summed over them (lib/mf-convert.js extractMeta).
      // The totals above already add every plate.
      plates: r.plates,
      filaments: r.filaments,
    };
  } catch (e) {
    return { ok: false, error: 'Could not read that file' };
  }
});

/**
 * The printed envelope of a g-code file — see lib/gcode-geometry.js for what it
 * is and why the usual identity keys cannot survive a re-slice.
 *
 * Best-effort: a file that cannot be read, or is larger than any real print,
 * yields null and the record simply keeps no geometry key, exactly as before.
 */
const SILHOUETTE_MAX_BYTES = 256 * 1024 * 1024;
async function gcodeSilhouette(fullPath, size) {
  if (Number.isFinite(size) && size > SILHOUETTE_MAX_BYTES) return null;
  try {
    const sil = createSilhouette();
    const rl = readline.createInterface({
      input: fs.createReadStream(fullPath, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });
    for await (const line of rl) sil.push(line);
    return sil.result();
  } catch (_) {
    return null;
  }
}

// --- Feature 1 (new batch): G-code / 3MF metadata extraction ---
ipcMain.handle('hub:parse-print-file', async (_e, arg) => {
  // Called with a bare path for most of this handler's life, and now optionally
  // with { filePath, ...riskOpts } so the mesh analysis can answer for the
  // machine being quoted. Both shapes are accepted rather than migrating every
  // caller: the path is the only part this function needs to do its old job.
  const payload = (arg && typeof arg === 'object') ? arg : null;
  const filePath = payload ? payload.filePath : arg;
  /* THE RISK REPORT IS THE EXPENSIVE PART, and it was being computed for a
   * caller that throws it away.
   *
   * It is the only thing here that needs the TRIANGLE LIST — everything else is
   * a running total — and a materialised list of a big mesh is the single
   * heaviest thing this app does. The library import calls this with a bare
   * path, reads printTimeMins / filamentGrams / filamentType / slicer /
   * silhouette / geometry, and never looks at `risk`; only the quote screen
   * asks, and it asks with an object because it has to name the machine.
   *
   * So the object IS the request. A bare path now means "measure it", which is
   * what that caller always wanted, and a 250 MB model costs the buffer instead
   * of the buffer plus 1.5 GB of nested arrays. */
  const wantRisk = !!payload && payload.risk !== false;
  const resolvedParse = path.resolve(String(filePath || ''));
  const allowedParseDirs = [
    app.getPath('userData'),
    app.getPath('documents'),
    app.getPath('downloads'),
    app.getPath('desktop'),
    app.getPath('temp'),
  ];
  // Or a model in one of this computer's own linked folders (parity item 7): read only, measured where it is.
  if (!allowedParseDirs.some(d => resolvedParse.startsWith(path.resolve(d) + path.sep) || resolvedParse === path.resolve(d))
      && !linkedFolders.readable(resolvedParse)) {
    return { ok: false, error: 'Path outside allowed directories' };
  }
  const result = { printTimeMins: null, filamentGrams: null, filename: path.basename(filePath) };
  try {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.gcode' || ext === '.gco') {
      // Read HEAD + TAIL: PrusaSlicer/SuperSlicer/OrcaSlicer write their summary
      // in the footer config block, so a head-only read misses most slicers.
      const stat = fs.statSync(resolvedParse);
      const HEAD = 32 * 1024;
      const TAIL = 64 * 1024;
      let text;
      if (stat.size <= HEAD + TAIL) {
        text = fs.readFileSync(resolvedParse, 'utf8');
      } else {
        const fd = fs.openSync(resolvedParse, 'r');
        try {
          const headBuf = Buffer.alloc(HEAD);
          const tailBuf = Buffer.alloc(TAIL);
          fs.readSync(fd, headBuf, 0, HEAD, 0);
          fs.readSync(fd, tailBuf, 0, TAIL, stat.size - TAIL);
          text = headBuf.toString('utf8') + '\n' + tailBuf.toString('utf8');
        } finally {
          fs.closeSync(fd);
        }
      }
      // The envelope needs the whole toolpath, which the head/tail read above
      // deliberately does not have — that read is for the slicer's summary, and
      // it stops well short of the moves. Streamed rather than slurped so a
      // 60 MB file costs one line at a time, and capped so a pathological one
      // costs a bounded amount of work instead of the app's responsiveness.
      result.silhouette = await gcodeSilhouette(resolvedParse, stat.size);
      const parsed = parseGcodeText(text);
      result.printTimeMins = parsed.printTimeMins;
      result.filamentGrams = parsed.filamentGrams;
      result.filamentType = parsed.filamentType;
      result.filamentCost = parsed.filamentCost;
      result.slicer = parsed.slicer;
      // Same provenance contract as the 3MF/STL/OBJ branch, so the renderer has
      // one shape to reason about rather than two.
      result.exact = !!(parsed.printTimeMins > 0 && parsed.filamentGrams > 0);
      result.source = result.exact ? 'slicer' : null;
    } else if (ext === '.3mf' || ext === '.stl' || ext === '.obj') {
      // A 3MF is a ZIP — its slicer summary lives in a DEFLATE'd member and is
      // not present in the raw bytes, so it has to be unzipped. STL and OBJ
      // carry no slicer data at all and yield a geometric ESTIMATE, which the
      // caller must label as one; `exact` says which kind of answer this is.
      const mfStat = fs.statSync(resolvedParse);
      // `warnings` so the answer is presentable: lib/intake-view.js says WHICH
      // kind of nothing it got, and "too large" is the one kind of nothing with
      // an action attached. Without it both callers reported a generic failure
      // — or, in the library, nothing at all.
      if (mfStat.size > PRINT_FILE_MAX_BYTES) {
        return {
          ok: false,
          error: `File too large (max ${PRINT_FILE_MAX_LABEL})`,
          warnings: ['too-large'],
          filename: path.basename(filePath),
        };
      }
      // Same mesh analysis the drop-a-file path asks for. Browse… and drag-drop
      // read the identical file through the identical intake, and a shop should
      // not get a different answer for having used a different button.
      // Requested and affordable are different things. Past the mesh budget the
      // file is still measured — it simply comes back without the overhang
      // report, rather than not coming back.
      const doRisk = wantRisk && mfStat.size <= MESH_ANALYSIS_MAX_BYTES;
      const r = intakeModel({ filename: path.basename(filePath), bytes: fs.readFileSync(resolvedParse) }, {
        risk: doRisk,
        /* NINE SECONDS IN HERE IS NINE SECONDS OF FROZEN APP, in every window.
         *
         * Folding a real poster's thirteen million facets is small in memory now
         * but not small in time, and this handler runs in the main process. A
         * 3MF that has to be measured is therefore handed to the converter's
         * utilityProcess below — which is what that process exists for — and the
         * geometry merged back.
         *
         * Gated on the EFFECTIVE risk decision, not the request: when the
         * overhang report is actually being computed the triangles are built
         * here anyway, so deferring would walk the same file twice. STL and OBJ
         * never defer — their read is one pass over a buffer. */
        deferMesh: ext === '.3mf' && !doRisk,
        nozzleDiameter: Number(payload && payload.nozzleDiameter) || undefined,
        supportThresholdDeg: Number(payload && payload.supportThresholdDeg) || undefined,
        layerHeight: Number(payload && payload.layerHeight) || undefined,
        bed: (payload && payload.bed) || undefined,
      });
      result.printTimeMins = r.printTimeMins;
      result.filamentGrams = r.filamentGrams;
      result.filamentType = r.filamentType;
      result.filamentCost = r.filamentCost;
      result.slicer = r.slicer;
      result.exact = r.exact;
      result.source = r.source;
      result.geometry = r.geometry
        ? { volumeMm3: r.geometry.volumeMm3, bbox: r.geometry.bbox, triangleCount: r.geometry.triangleCount }
        : null;
      result.risk = r.risk;
      result.warnings = r.warnings;
      result.plates = r.plates;
      result.filaments = r.filaments;

      /* The deferred half. `mesh-deferred` means the file carried no slicer
       * summary, so its numbers can only come from the mesh — the case where a
       * shop gets nothing at all if this does not happen. A worker that cannot
       * answer leaves the record exactly as a 3MF with no geometry already is,
       * rather than failing the whole read. */
      if (Array.isArray(r.warnings) && r.warnings.includes('mesh-deferred')) {
        result.warnings = r.warnings.filter((w) => w !== 'mesh-deferred');
        let m = null;
        try { m = await mfRun('measure', { src: resolvedParse, maxBytes: PRINT_FILE_MAX_BYTES }); } catch (_) { m = null; }
        if (m && m.ok && m.geometry) {
          result.geometry = {
            volumeMm3: m.geometry.volumeMm3,
            bbox: m.geometry.bbox,
            triangleCount: m.geometry.triangleCount,
          };
          result.source = 'geometry';
        } else {
          result.source = null;
          result.warnings = result.warnings.concat(['no-geometry']);
        }
      }
    }
  } catch(e) { /* silent fail */ }
  return result;
});

// --- Feature 2 (new batch): Printer API polling infrastructure ---
let printerPollInterval = null;
let lastRelocateScanAt = 0;

/**
 * Work out WHY a machine stopped answering, rather than only that it did.
 *
 * "offline" is what Khayt says for a printer switched off at the wall and for a
 * printer whose DHCP lease moved it to another address — and those have nothing
 * in common except the symptom. The second one is a two-second fix that nobody
 * makes, because nothing tells them there is one to make: the original bug was
 * found on a bench where the U1 had been polled at a dead address long enough
 * for the shop's entire completion history to be empty.
 *
 * Leaving this behind a button in the machine dialog would not have helped that
 * shop. Nobody scans a printer they have no reason to think has moved, so the
 * one owner who needs the answer is the one who will never ask for it. It has to
 * volunteer itself.
 *
 * The cost is contained by lib/printer-relocate.js `shouldScan`: only when
 * something is offline and not already explained, and at most once every ten
 * minutes however many machines are down. The poll loop itself runs every thirty
 * seconds, so the debounce is doing real work.
 *
 * Annotates the poll cache and writes nothing to the store. Every surface that
 * already renders `entry.error` can render the better sentence instead, and the
 * fix stays the owner's to accept.
 */
async function diagnoseMovedPrinters(machineList) {
  const Relocate = require('./lib/printer-relocate.js');
  const now = Date.now();
  if (!Relocate.shouldScan({
    machines: machineList, statusCache: printerStatusCache, lastScanAt: lastRelocateScanAt, now,
  })) return;
  // Stamped BEFORE the scan, not after: a scan takes seconds and the poll loop
  // does not wait for this, so stamping afterwards would let a second poll start
  // a second scan while the first was still listening.
  lastRelocateScanAt = now;
  let scan;
  try { scan = await scanForPrinters(4000); } catch { return; }
  if (!scan || !scan.ok) return;
  let discovered = scan.printers || [];
  // Nothing announced itself. That is the U1 case rather than an edge case, so
  // go and ask the subnet before giving up and leaving the owner on "offline".
  if (!discovered.length) {
    try { discovered = await sweepForPrinters(machineList, 8000); } catch (e) { discovered = []; }
  }
  const plan = Relocate.planRelocations({
    machines: machineList, discovered, statusCache: printerStatusCache,
  });
  for (const move of plan.moves) {
    const entry = printerStatusCache[move.machineId];
    if (!entry || !entry.error) continue;   // came back while we were scanning
    entry.relocated = {
      from: move.from, to: move.to, port: move.port,
      serial: move.serial, confidence: move.confidence,
    };
  }
  if (plan.moves.length) {
    BrowserWindow.getAllWindows().forEach(w => w.webContents.send('printer-status-update', printerStatusCache));
  }
}

/* Which start is the live one. A start awaits its first poll before it sets
 * its interval, so two starts close together (boot's, whose first poll waits
 * 5 s per printer that is off, and a machine save) would BOTH set one — and
 * the first interval, overwritten, was never cleared: two pollers, each with
 * its own in-flight flag, racing for the completion edge. Only the latest
 * start may set the interval, and only one poll runs at a time across all. */
let printerPollGeneration = 0;
let printerPollInFlight = false;
// The round being run now, for a new start to wait out: it stops at its next printer.
let printerPollRound = null;

ipcMain.handle('hub:start-printer-polling', async (_e, machines) => {
  const generation = ++printerPollGeneration;
  if (printerPollInterval) { clearInterval(printerPollInterval); printerPollInterval = null; }
  // TRUST BOUNDARY: the `machines` array is renderer-supplied and is NOT
  // re-validated against the persisted store here (doing so would require
  // threading the store + machine identity through this handler). The SSRF
  // surface is instead contained downstream in fetchPrinterStatus(), where
  // isAllowedPrinterHost() now restricts every target to RFC1918 / link-local
  // LAN ranges — so even a forged machine entry can only reach a LAN device,
  // never an arbitrary public host or cloud metadata endpoint.
  const machineList = Array.isArray(machines) ? machines : [];
  // Anything captured before the app was last closed, back in the cache before
  // the first poll overwrites the entry it belongs to.
  rehydrateCompletions();
  /* ONE POLL AT A TIME.
   *
   * setInterval does not wait for an async callback, and a poll is SEQUENTIAL:
   * one fetchPrinterStatus per machine, each with a 5-second timeout. Seven
   * machines that do not answer — a shop whose printers are off overnight — take
   * 35 seconds, so the next tick fires 5 seconds before the previous poll has
   * finished, and from then on they stack.
   *
   * Two polls in flight both read `before` from printerStatusCache and both
   * write it back. The one that read the STALE value does not see the edge out
   * of printing, and whichever writes last wins:
   *
   *     completion seen by the poll that read the fresh state : true
   *     completion seen by the poll that read a STALE state   : false
   *
   * That edge is the only moment a job's measured filament and duration are
   * true — captureCompletion exists because the printer's counters reset when
   * the next job starts. Losing the race loses the measurement, silently.
   *
   * Skipping a tick rather than queueing it: the next one is thirty seconds
   * away and the data it wants is "what is the printer doing now", so a queued
   * poll would only ask a stale question late. */
  const poll = async () => {
    if (printerPollInFlight || generation !== printerPollGeneration) return;
    printerPollInFlight = true;
    try {
      printerPollRound = pollOnce();
      await printerPollRound;
    } finally {
      printerPollInFlight = false;
    }
  };
  const pollOnce = async () => {
    let captured = false;
    // A later start has its own list: an answer read for this one may be another printer's by now.
    const superseded = () => generation !== printerPollGeneration;
    for (const machine of machineList) {
      if (superseded()) break;
      if (!machine.printerApi?.type || machine.printerApi.type === 'none') continue;
      // A person's command is on its way to this printer: its reply says
      // what happened, not a poll that may have been read before it landed.
      if (pollYield.yielding(machine.id, Date.now())) continue;
      // Read before the fetch: a command sent while it was in flight makes
      // what it read stale, and it is dropped rather than written over the
      // command's effect (correctness review of #2612).
      const sentBefore = pollYield.seq(machine.id);
      // A soon-poll is reading this printer right now: its answer stands.
      if (printerSoonPolling.has(machine.id)) continue;
      printerFullPollOn = machine.id;
      try {
        const status = await fetchPrinterStatus(machine);
        if (pollYield.seq(machine.id) !== sentBefore || pollYield.yielding(machine.id, Date.now())) continue;
        if (superseded()) break;
        const before = printerMemory.before(machine);
        printerStatusCache[machine.id] = mergePollSuccess(before, status, Date.now(), printerHolds.of(machine.id, Date.now()));
        // A job just ended. This is the only moment its figures are true, and
        // now the only moment they are written down.
        if (completionIsNew(before, printerStatusCache[machine.id])) captured = true;
        noteHeadActuals(machine, before, printerStatusCache[machine.id]);
      } catch(e) {
        if (superseded()) break;
        printerStatusCache[machine.id] = mergePollFailure(
          printerMemory.before(machine), e.message, Date.now(), e && e.status, failureCode(e),
        );
      } finally { printerFullPollOn = null; }
    }
    const wins = BrowserWindow.getAllWindows();
    wins.forEach(w => w.webContents.send('printer-status-update', printerStatusCache));
    // Only when something finished — a write per poll would be a store write
    // every thirty seconds for the life of the app, to save a figure that had
    // not changed.
    if (captured) persistCompletions().catch(() => { /* never break polling */ });
    if (superseded()) return;
    // Deliberately not awaited: a LAN scan takes seconds and polling must not
    // stall behind it. It pushes its own update when it finds something.
    diagnoseMovedPrinters(machineList).catch(() => { /* never break polling */ });
    // What the printers said, to Khayt Cloud when it is due (never throws,
    // never awaited: a slow cloud must not hold the next poll).
    livePrinterPublisher.tick();
  };
  // The round of the start before this one: its first poll was skipped while that ran.
  if (printerPollInFlight) await Promise.resolve(printerPollRound).catch(() => {});
  await poll();
  // A later start took over while this one's first poll ran: it owns the interval.
  if (generation !== printerPollGeneration) return printerStatusCache;
  if (printerPollInterval) clearInterval(printerPollInterval);
  printerPollInterval = setInterval(poll, 30000);
  return printerStatusCache;
});

ipcMain.handle('hub:stop-printer-polling', () => {
  printerPollGeneration++;
  if (printerPollInterval) { clearInterval(printerPollInterval); printerPollInterval = null; }
});

/* "Test connection" in the machine editor: ask ONE printer once, through the
 * same host allowlist, and touch neither the cache nor the fleet's polling.
 * The test used to restart polling with the draft machine alone, so every
 * other printer went unpolled — frozen status, no stall alerts, no finish
 * photos, no completions captured — until the dialog was saved. */
ipcMain.handle('hub:probe-printer', async (_e, machine) => {
  const m = machine && typeof machine === 'object' ? machine : null;
  if (!m || !m.printerApi?.type || m.printerApi.type === 'none') return null;
  const before = printerMemory.peek(m);
  try {
    return mergePollSuccess(before, await fetchPrinterStatus(m), Date.now());
  } catch (e) {
    return mergePollFailure(before, e.message, Date.now(), e && e.status, failureCode(e));
  }
});

ipcMain.handle('hub:get-printer-status', () => printerStatusCache);
// What each printer needs from a person, for the Machines page (Figma 136:153,
// N1): the SAME shared rule as /api/machines/live and the cloud snapshot
// (lib/printer-needs.js), so the window, a paired phone and the Mac say the
// same thing. Read from main's own copy of the book and its poll cache.
ipcMain.handle('hub:printer-needs', () => {
  try {
    const PN = require('./lib/printer-needs.js');
    const book = lanServerStore || {};
    return PN.printerNeeds({
      machines: Array.isArray(book.machines) ? book.machines : [],
      cache: printerStatusCache, polled: PN.polledFrom(printerStatusCache),
      completions: book.printerCompletions || {}, orders: book.printLog || [],
    }) || {};
  } catch (e) { return {}; }
});

/**
 * Pause / resume / cancel the job on a printer.
 *
 * Same host allowlist and no-redirect rule as the status poller: this reaches a
 * LAN device on the user's behalf, so it must not be steerable off the validated
 * address.
 */
/**
 * Read a Klipper/Moonraker machine's OWN job history.
 *
 * Khayt's print log is what a shop sold; this is what the printer actually ran —
 * test prints, reprints, calibration and everything nobody paid for. The
 * nozzle-wear counter needs the second, and had only ever seen the first.
 *
 * STRICTLY READ-ONLY, and deliberately so: this is safe to run mid-print, which
 * is exactly when a shop is most likely to want it. Same host guard as every
 * other printer call — isAllowedPrinterHost keeps it on the LAN.
 */
async function fetchPrinterHistory(machine, limit) {
  machine = machineSecrets.fill(machine);  // the window holds the mask (lib/main/machine-secrets.js)
  if (machineSecrets.unsaved(machine)) return { ok: false, error: 'connection_unsaved' };
  const type = machine && machine.printerApi && machine.printerApi.type;
  if (type !== 'moonraker') {
    return { ok: false, error: `Only Klipper/Moonraker printers keep a job history ${FLAVOR_NAME} can read` };
  }
  const n = Number.isInteger(limit) && limit > 0 && limit <= 1000 ? limit : 500;
  try {
    const body = await moonrakerRead(machine, `/server/history/list?limit=${n}`, 30000);
    const raw = (body && body.result) || {};
    // Mapped in the main process so the renderer never sees the slicer's
    // thumbnails: a hundred base64 previews would land in the store file, which
    // is pushed to the cloud encrypted on every sync.
    return { ok: true, jobs: moonrakerHistory.mapJobs(raw), count: raw.count ?? null };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/**
 * One read-only GET on a Moonraker printer, JSON back; throws on any failure.
 * The secrets come from main (machineSecrets.fill), the address is resolved
 * and pinned (resolvePrinterTarget), the key goes as X-Api-Key only when set,
 * and a redirect is a failure: the same guards as the poll.
 */
async function moonrakerRead(machine, pathAndQuery, timeoutMs) {
  machine = machineSecrets.fill(machine);  // the window holds the mask (lib/main/machine-secrets.js)
  if (machineSecrets.unsaved(machine)) throw new Error('connection_unsaved');
  const { type, host, port, apiKey } = (machine && machine.printerApi) || {};
  if (type !== 'moonraker') throw new Error('not a Moonraker printer');
  // Resolved and pinned (lib/main/printer-target.js): the key goes to the LAN
  // address the name resolved to, never to the name looked up again.
  const target = await resolvePrinterTarget(host);
  if (!target.ok) throw new Error(target.error);
  const portNum = parseInt(port || defaultPrinterPort(type), 10);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) throw new Error('Invalid port number');
  const headers = {};
  if (apiKey) headers['X-Api-Key'] = apiKey;
  // outbound: lan (a printer: resolvePrinterTarget keeps it on the LAN)
  const res = await fetch(`http://${target.urlHost}:${portNum}${pathAndQuery}`, {
    headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs || 10000),
  });
  if (!res.ok) throw new Error(`Printer answered HTTP ${res.status}`);
  // At most MOONRAKER_READ_MAX: a device at the printer's address cannot
  // stream hundreds of MB into this process (review).
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MOONRAKER_READ_MAX) throw new Error('Printer answer too large');
  const chunks = []; let size = 0;
  for await (const c of res.body) {
    size += c.length;
    if (size > MOONRAKER_READ_MAX) throw new Error('Printer answer too large');   // leaving the loop cancels the stream
    chunks.push(Buffer.from(c));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
const MOONRAKER_READ_MAX = 1024 * 1024;

/* What each head of a Snapmaker U1 holds, from its spool tags (Figma 134:282,
 * U1-1): one read-only GET of filament_detect, decoded by lib/rfid-tray.js.
 * Nothing is written; linking a head to a spool is the window's, by a click. */
ipcMain.handle('hub:printer-spool-tags', async (_e, { machine } = {}) => {
  try {
    const body = await moonrakerRead(machine, '/printer/objects/query?filament_detect', 10000);
    const detect = body && body.result && body.result.status && body.result.status.filament_detect;
    if (!detect || typeof detect !== 'object') return { ok: true, heads: [], uids: [] };
    // `uids`: each head's tag id, also where the tag reads as none ("UID
    // only"), so a spool linked to it before is still found by it.
    const RT = require('./lib/rfid-tray.js');
    return { ok: true, heads: RT.trays(detect), uids: RT.uids(detect) };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

/* Filament used per head after a finished U1 (Moonraker) print, with each
 * head's colour and material, on the job (lib/main/head-actuals.js; the Mac's
 * HeadActuals.swift). Two read-only GETs on the printer, a write through
 * updateStoreOnDisk, and the window told so its next save keeps the fields. */
const headActuals = require('./lib/main/head-actuals.js').createHeadActuals({
  read: (machine, p) => moonrakerRead(machine, p, 10000),
  readBook: () => {
    if (!lanServerStore || !lanServerStore.settings) syncLanServerStoreFromDisk();
    return lanServerStore;
  },
  updateStoreOnDisk: (mutate) => updateStoreOnDisk(mutate),
  // A look 20 s or 90 s after the print ends does not run into a quit or
  // after printer polling was switched off.
  stopped: () => _quittingNow || _flushedForQuit || !printerPollInterval,
  notify: (id, fields) => {
    BrowserWindow.getAllWindows().forEach((w) => {
      if (!w.isDestroyed()) w.webContents.send('printer-head-actuals', { id, fields });
    });
  },
});
function noteHeadActuals(machine, before, after) {
  try {
    const p = headActuals.noteEdge(machine, before, after, Date.now());
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (_) { /* never break polling */ }
  // And its time-lapse (Figma 134:359, U1-3): found and named on the job.
  try {
    const q = timelapseKeep.noteEdge(machine, before, after);
    if (q && typeof q.catch === 'function') q.catch(() => {});
  } catch (_) { /* never break polling */ }
}

/* A GET on a Moonraker printer whose body is read as it comes (the
 * time-lapse copy): the same pinned address and key as moonrakerRead, with
 * no size limit of its own; the caller counts what it reads. */
async function moonrakerStream(machine, pathAndQuery, signal) {
  machine = machineSecrets.fill(machine);  // the window holds the mask (lib/main/machine-secrets.js)
  if (machineSecrets.unsaved(machine)) throw new Error('connection_unsaved');
  const { type, host, port, apiKey } = (machine && machine.printerApi) || {};
  if (type !== 'moonraker') throw new Error('not a Moonraker printer');
  const target = await resolvePrinterTarget(host);
  if (!target.ok) throw new Error(target.error);
  const portNum = parseInt(port || defaultPrinterPort(type), 10);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) throw new Error('Invalid port number');
  const headers = {};
  if (apiKey) headers['X-Api-Key'] = apiKey;
  // A printer that never answers is given up on after 8 s; once its reply
  // starts, only the caller's cancel stops the copy (a long video takes time).
  const ctl = new AbortController();
  if (signal) { if (signal.aborted) ctl.abort(); else signal.addEventListener('abort', () => ctl.abort(), { once: true }); }
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    // outbound: lan (a printer: resolvePrinterTarget keeps it on the LAN)
    return await fetch(`http://${target.urlHost}:${portNum}${pathAndQuery}`, { headers, redirect: 'manual', signal: ctl.signal });
  } finally { clearTimeout(timer); }
}

/* A finished U1 print's time-lapse (lib/main/timelapse-keep.js; the Mac's
 * Timelapse.swift): found after the print and named on the job; copied into
 * the job's files only on "Keep as proof". */
const timelapseKeep = require('./lib/main/timelapse-keep.js').createTimelapseKeep({
  read: (machine, p) => moonrakerRead(machine, p, 10000),
  stream: (machine, p, signal) => moonrakerStream(machine, p, signal),
  readBook: () => {
    if (!lanServerStore || !lanServerStore.settings) syncLanServerStoreFromDisk();
    return lanServerStore;
  },
  updateStoreOnDisk: (mutate) => updateStoreOnDisk(mutate),
  filesDir: () => orderFilesDir(),
  fs,
  stopped: () => _quittingNow || _flushedForQuit || !printerPollInterval,
  notify: (id, record) => BrowserWindow.getAllWindows().forEach((w) => { if (!w.isDestroyed()) w.webContents.send('printer-timelapse', { id, record }); }),
  progress: (id, got, total) => BrowserWindow.getAllWindows().forEach((w) => { if (!w.isDestroyed()) w.webContents.send('timelapse-progress', { id, got, total }); }),
});
ipcMain.handle('hub:timelapse-keep', async (_e, { jobId } = {}) => {
  // A job's file, not a printer control (Dev Hub, Nov 23): whoever may edit
  // jobs (orders/edit) under the lock, decided from main's own book.
  if (!lanServerStore || !lanServerStore.settings) syncLanServerStoreFromDisk();
  const { lock, role } = PrinterPermission.activeRole(lanServerStore);
  if (lock && !(role && require('./lib/rbac.js').can(role, 'orders', 'edit', { lockEnabled: true, limits: lanServerStore.settings && lanServerStore.settings.roleLimits }))) {
    return { ok: false, error: 'not_permitted' };
  }
  try { return await timelapseKeep.keep(jobId); } catch (e) { return { ok: false, reason: 'unreachable' }; }
});
ipcMain.handle('hub:timelapse-cancel', (_e, { jobId } = {}) => ({ ok: timelapseKeep.cancel(jobId) }));
/** "Open on printer": the video where the printer keeps it, in the browser. */
ipcMain.handle('hub:timelapse-open', async (_e, { jobId } = {}) => {
  if (!lanServerStore || !lanServerStore.settings) syncLanServerStoreFromDisk();
  const book = lanServerStore || {};
  const order = (book.printLog || []).find((o) => o && String(o.id) === String(jobId || ''));
  const t = order && order.printerTimelapse;
  const machine = t && (book.machines || []).find((m) => m && String(m.id) === String(t.machineId));
  const link = order && machine ? require('./lib/webcam.js').timelapseLink(order, machine) : null;
  if (!link || !link.videoUrl) return { ok: false };
  const host = (() => { try { return new URL(link.videoUrl).hostname.replace(/^\[|\]$/g, ''); } catch (_) { return ''; } })();
  if (!host || !isAllowedPrinterHost(host)) return { ok: false };
  // outbound-exempt: browser — the shop's own browser opens a printer on the LAN
  await shell.openExternal(link.videoUrl);
  return { ok: true };
});

// Bambu's `sequence_id`: "incremented by 1 on each request" (OpenBambuAPI).
// Each command opens its own connection here, so it only has to be distinct
// enough to match the reply; seeded from the clock so a restart does not reuse.
let _bambuSeq = Math.floor(Date.now() / 1000) % 1e9;
function nextBambuSequence() { _bambuSeq = (_bambuSeq + 1) % 1e9; return String(_bambuSeq); }

async function sendPrinterCommand(machine, command) {
  machine = machineSecrets.fill(machine);  // the window holds the mask (lib/main/machine-secrets.js)
  if (machineSecrets.unsaved(machine)) return { ok: false, error: 'connection_unsaved' };
  const { type, host, port, apiKey, printerSlug, accessCode, serial } = (machine && machine.printerApi) || {};
  // Resolved and pinned (lib/main/printer-target.js): the key goes to the LAN
  // address the name resolved to, never to the name looked up again.
  const target = await resolvePrinterTarget(host);
  if (!target.ok) return { ok: false, error: target.error };
  const printerHost = target.urlHost;
  const portNum = parseInt(port || defaultPrinterPort(type), 10);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return { ok: false, error: 'Invalid port number' };
  }
  // ── NOT HTTP: Bambu (MQTT over TLS) and Elegoo SDCP (WebSocket) ──────────
  // The Mac has paused, resumed and cancelled these since PrinterControl.swift;
  // this app polled them but could only watch. The bytes are the shared
  // builder's (lib/printer-commands.js), so both apps send the same frame.
  if (type === 'bambu') {
    const dev = String(serial || printerSlug || '').trim();
    if (!dev) return { ok: false, error: 'Bambu needs the printer serial number (Settings → Device on the printer).' };
    if (!accessCode) return { ok: false, error: 'Bambu needs the LAN access code.' };
    const req = printerCommands.buildCommand(type, command, null, { transports: ['mqtt'], sequenceId: nextBambuSequence() });
    if (req.unsupported) return { ok: false, error: req.unsupported };
    const r = await bambu.bambuSendCommand({ host: printerHost, port: portNum, accessCode, serial: dev, mqtt: req.mqtt });
    return r.ok ? { ok: true, command } : r;
  }
  if (type === 'sdcp') {
    const board = String(serial || printerSlug || '').trim();
    if (!board) return { ok: false, error: 'SDCP needs the printer’s mainboard ID — run a network scan to find it.' };
    const req = printerCommands.buildCommand(type, command, null, { transports: ['sdcp'], mainboardId: board });
    if (req.unsupported) return { ok: false, error: req.unsupported };
    try {
      await sdcpClient.askOnce({
        // outbound: lan (a printer: resolvePrinterTarget / isAllowedPrinterHost keep it on the LAN)
        connect: (url) => new WebSocket(url),
        url: KhaytSdcpProtocol.websocketUrl(printerHost),
        request: JSON.parse(req.sdcp.frame),
        pick: (msg) => {
          const a = KhaytSdcpReply.takeAck(msg, board, req.sdcp.cmd, req.sdcp.requestId);
          if (!a) return null;
          if (!a.ok) throw new Error(a.error);
          return true;
        },
      });
      return { ok: true, command };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e).replace(/^SDCP reply rejected: /, 'The printer refused: ') };
    }
  }

  const base = `http://${printerHost}:${portNum}`;
  const headers = {};
  if (apiKey) {
    if (type === 'octoprint' || type === 'prusalink' || type === 'moonraker') headers['X-Api-Key'] = apiKey;
    if (type === 'repetier') headers['x-api-key'] = apiKey;
  }

  // PrusaLink keys its endpoints by the running job's id, and returns 404 if the
  // id is stale — so read it now rather than trusting anything cached.
  let jobId = null;
  if (printerCommands.requiresJobId(type)) {
    try {
      // outbound: lan (a printer: resolvePrinterTarget / isAllowedPrinterHost keep it on the LAN)
      const res = await fetch(`${base}/api/v1/job`, { headers, redirect: 'manual', signal: AbortSignal.timeout(5000) });
      if (!res.ok) return { ok: false, error: 'No job is running on this printer' };
      jobId = (await res.json())?.id ?? null;
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  // One request from a descriptor. `extra` carries a Duet session key when one
  // has been negotiated; everything else passes nothing.
  const send = async (req, extra) => {
    const init = { method: req.method, headers: { ...headers, ...(extra || {}) }, redirect: 'manual', signal: AbortSignal.timeout(10000) };
    if (req.body !== undefined && req.body !== null) {
      init.headers['Content-Type'] = req.contentType || 'application/json';
      // A Duet takes its G-code as text/plain in the body; every other protocol
      // here sends JSON. Encoding a string as JSON would wrap it in quotes and
      // send `"M25"` to a firmware expecting `M25`.
      init.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    }
    // outbound: lan (a printer: resolvePrinterTarget / isAllowedPrinterHost keep it on the LAN)
    const res = await fetch(`${base}${req.path}`, init);
    if (res.status >= 300 && res.status < 400) { const e = new Error('Unexpected redirect from printer'); e.fatal = true; e.code = 'ERR_REDIRECT'; throw e; }
    if (!res.ok) { const e = new Error(`Printer responded ${res.status}`); e.status = res.status; throw e; }
    return res;
  };

  // Run one descriptor, or a sequence of them in order. A sequence stops at the
  // first failure — for Duet's cancel that leaves the machine paused, which is
  // a safe place for a print to sit and is worth reporting rather than hiding.
  const run = async (req, extra) => {
    if (Array.isArray(req.sequence)) {
      for (const step of req.sequence) await send(step, extra);
      return;
    }
    await send(req, extra);
  };

  try {
    // A DUET IS TWO MACHINES WEARING ONE NAME, and job control only ever spoke
    // to one of them. The poller learned both surfaces and the session
    // handshake when SBC support landed; this path did not, so a Duet 3 + SBC
    // 404'd on every command and a password-protected Duet refused every one
    // with a 401 nobody could act on. It now does exactly what the poller does,
    // from the same endpoint table, including remembering which surface
    // answered so the wasted probe happens once rather than on every command.
    if (type === 'duet') {
      const password = apiKey || '';
      let lastErr = null;
      for (const flavour of duetFlavourFor(base)) {
        const req = printerCommands.buildCommand(type, command, jobId, { duetFlavour: flavour });
        if (req.unsupported) return { ok: false, error: req.unsupported };
        try {
          try {
            await run(req);
          } catch (e) {
            // Only a refusal earns the handshake. A password-less standalone
            // Duet — the common case — pays nothing for this branch.
            if (e.fatal || !isHttpStatus(e, KhaytDuet.ENDPOINTS[flavour].unauthorized)) throw e;
            // outbound: lan (a printer: resolvePrinterTarget / isAllowedPrinterHost keep it on the LAN)
            const raw = await (await fetch(`${base}${KhaytDuet.ENDPOINTS[flavour].connect(password)}`, {
              headers, redirect: 'manual', signal: AbortSignal.timeout(10000),
            })).json();
            const r = flavour === 'standalone' ? KhaytDuet.rrConnectResult(raw) : KhaytDuet.dsfConnectResult(raw);
            if (!r.ok) return { ok: false, error: r.error };
            await run(req, r.sessionKey ? { 'X-Session-Key': r.sessionKey } : {});
          }
          rememberDuetFlavour(base, flavour);
          return { ok: true, command };
        } catch (e) {
          if (e.fatal) return { ok: false, error: e.message };
          lastErr = e;
        }
      }
      return { ok: false, error: String((lastErr && lastErr.message) || 'The Duet refused the command') };
    }

    const req = printerCommands.buildCommand(type, command, jobId, { printerSlug });
    if (req.unsupported) return { ok: false, error: req.unsupported };
    await run(req);
    return { ok: true, command };
  } catch (e) {
    // OctoPrint answers 409 when there is no active job — say so rather than
    // reporting a bare status code the user cannot act on.
    if (isHttpStatus(e, 409)) return { ok: false, error: 'No job is running on this printer' };
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/**
 * What is on a Klipper printer's plate, and dropping one of it.
 *
 * ── WHY THIS IS NOT A FOURTH `printer-command` ────────────────────────────
 *
 * `pause`, `resume` and `cancel` are whole-job verbs that every protocol has a
 * shape for. This is Klipper's alone, it takes an ARGUMENT, and that argument
 * is a name out of a sliced file which ends up inside a G-code script. It gets
 * its own path so the name is checked against what the printer just reported
 * — see `lib/exclude-object.js` for why that check is the whole safety story.
 *
 * The plate is read here, in the main process, immediately before the command
 * is built. Not passed in from the renderer: a list the renderer is holding is
 * a list from some seconds ago, and the object it names may have finished.
 */
async function plateObjects(machine) {
  machine = machineSecrets.fill(machine);  // the window holds the mask (lib/main/machine-secrets.js)
  if (machineSecrets.unsaved(machine)) return { ok: false, error: 'connection_unsaved' };
  const { type, host, port, apiKey } = (machine && machine.printerApi) || {};
  if (type !== 'moonraker') {
    return { ok: false, error: 'Only Klipper/Moonraker printers can drop one object' };
  }
  // Resolved and pinned (lib/main/printer-target.js): the key goes to the LAN
  // address the name resolved to, never to the name looked up again.
  const target = await resolvePrinterTarget(host);
  if (!target.ok) return { ok: false, error: target.error };
  const printerHost = target.urlHost;
  const portNum = parseInt(port || defaultPrinterPort(type), 10);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return { ok: false, error: 'Invalid port number' };
  }
  const headers = {};
  if (apiKey) headers['X-Api-Key'] = apiKey;
  const base = `http://${printerHost}:${portNum}`;
  try {
    // outbound: lan (a printer: resolvePrinterTarget / isAllowedPrinterHost keep it on the LAN)
    const res = await fetch(`${base}/printer/objects/query?${excludeObject.QUERY}`, {
      headers, redirect: 'manual', signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { ok: false, error: `Printer answered HTTP ${res.status}` };
    return { ok: true, base, headers, data: await res.json() };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

ipcMain.handle('hub:printer-plate', async (_e, { machine } = {}) => {
  const read = await plateObjects(machine);
  if (!read.ok) return read;
  const plate = excludeObject.plate(read.data);
  return { ok: true, ...plate, remaining: excludeObject.remaining(read.data) };
});

ipcMain.handle('hub:printer-exclude-object', async (_e, { machine, name } = {}) => {
  const gate = printerGate('control');
  if (!gate.ok) return gate;
  const yieldToken = pollYield.begin(machine && machine.id, Date.now());
  try {
  const read = await plateObjects(machine);
  if (!read.ok) return read;
  const req = excludeObject.excludeRequest(name, read.data);
  if (req.refused) return { ok: false, error: req.refused };
  try {
    // outbound: lan (a printer: resolvePrinterTarget / isAllowedPrinterHost keep it on the LAN)
    const res = await fetch(read.base + req.path, {
      method: req.method, headers: read.headers,
      redirect: 'manual', signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { ok: false, error: `Printer answered HTTP ${res.status}` };
    return { ok: true, dropped: name };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  } finally { pollYield.end(machine && machine.id, Date.now(), yieldToken); pollPrinterSoon(machine); }
});

ipcMain.handle('hub:printer-command', async (_e, { machine, command } = {}) => {
  const gate = printerGate('control');
  return gate.ok ? yieldingFor(machine, () => sendPrinterCommand(machine, command)) : gate;
});

/**
 * A Bambu's speed preset and chamber light — the Mac's PrinterControl.swift
 * `.speed` / `.light`. The request is lib/printer-commands.js `buildControl`,
 * which accepts only its closed set of values, so nothing typed reaches the wire.
 */
async function sendPrinterControl(machine, control, value) {
  machine = machineSecrets.fill(machine);  // the window holds the mask (lib/main/machine-secrets.js)
  if (machineSecrets.unsaved(machine)) return { ok: false, error: 'connection_unsaved' };
  const { type, host, port, accessCode, serial, printerSlug } = (machine && machine.printerApi) || {};
  // The Snapmaker U1's chamber light (Figma 134:153, CAP1): Snapmaker's own
  // Moonraker LED, switched by exactly the two lines lib/webcam.js writes and
  // nothing else (scriptAllowed).
  if (control === 'chamber-light' && type === 'moonraker') {
    const Webcam = require('./lib/webcam.js');
    if (!['on', 'off', true, false].includes(value)) return { ok: false, error: 'invalid light state' };
    const script = Webcam.chamberLightScript(value === 'on' || value === true);
    if (!script || !Webcam.scriptAllowed(script)) return { ok: false, error: 'invalid light state' };
    const target = await resolvePrinterTarget(host);
    if (!target.ok) return { ok: false, error: target.error };
    const portNum = parseInt(port || defaultPrinterPort(type), 10);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return { ok: false, error: 'Invalid port number' };
    const headers = { 'Content-Type': 'application/json' };
    if (machine.printerApi.apiKey) headers['X-Api-Key'] = machine.printerApi.apiKey;
    try {
      // outbound: lan (a printer: resolvePrinterTarget keeps it on the LAN)
      const res = await fetch(`http://${target.urlHost}:${portNum}/printer/gcode/script`, {
        method: 'POST', headers, body: JSON.stringify({ script }), redirect: 'manual', signal: AbortSignal.timeout(10000),
      });
      return res.ok ? { ok: true, control } : { ok: false, error: `Printer answered HTTP ${res.status}` };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }
  if (type !== 'bambu') return { ok: false, error: `${control} is not available for this printer type` };
  const target = await resolvePrinterTarget(host);
  if (!target.ok) return { ok: false, error: target.error };
  const portNum = parseInt(port || defaultPrinterPort(type), 10);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return { ok: false, error: 'Invalid port number' };
  const dev = String(serial || printerSlug || '').trim();
  if (!dev) return { ok: false, error: 'Bambu needs the printer serial number (Settings → Device on the printer).' };
  if (!accessCode) return { ok: false, error: 'Bambu needs the LAN access code.' };
  const req = printerCommands.buildControl(type, control, value, { transports: ['mqtt'], sequenceId: nextBambuSequence() });
  if (req.unsupported) return { ok: false, error: req.unsupported };
  const r = await bambu.bambuSendCommand({ host: target.urlHost, port: portNum, accessCode, serial: dev, mqtt: req.mqtt });
  return r.ok ? { ok: true, control } : r;
}
ipcMain.handle('hub:printer-control', async (_e, { machine, control, value } = {}) => {
  const gate = printerGate('control');
  return gate.ok ? yieldingFor(machine, () => sendPrinterControl(machine, control, value)) : gate;
});
// Read-only: safe to call while the printer is mid-job, which is when a shop is
// most likely to reach for it.
/**
 * The app's language, so the spellchecker can follow it.
 *
 * Chromium picks a dictionary from the SYSTEM locale and never learns what
 * language the app is being used in — so an Arabic shop had every word
 * underlined by an English dictionary. Chromium has no Arabic dictionary at all
 * (nor Japanese or Chinese), and for those this switches spellcheck OFF rather
 * than marking correct text wrong.
 */
// Labels for the right-click menu, sent by the renderer with the language: the
// main process has no access to the locale files, and a menu that says "Cut" to
// an Arabic shop is a smaller version of the same problem this fixes.
let menuStrings = {};

ipcMain.handle('hub:set-app-language', (_e, lang, strings) => {
  if (strings && typeof strings === 'object') {
    menuStrings = strings;
    // The menu bar carries one translated label (Help ▸ Join the Khayt community…).
    try { buildMenu(); } catch (e) { console.error('menu rebuild failed:', e); }
  }
  const win = BrowserWindow.getAllWindows()[0];
  const ses = win && win.webContents && win.webContents.session;
  return contextMenu.applyLanguage(ses, lang);
});

ipcMain.handle('hub:printer-history', async (_e, { machine, limit } = {}) =>
  fetchPrinterHistory(machine, limit));

/* PRINTED OUTSIDE KHAYT (Figma page 29, frame 6; the Mac's #2751). Two
 * read-only GETs on a Klipper printer, its recent history and its camera
 * folder; the rules are lib/printed-outside.js. Nothing is sent to the
 * printer, and nothing is written here: the window keeps the print with the
 * job in its own save.
 *
 * The window is told each print's time-lapse by SIZE only. The stored record
 * (camera file names, lib/webcam.js timelapseRecord) is worked out here from a
 * fresh read when the shop chooses a print, so the window never builds a name.
 *
 * KHAYT_E2E_PRINTER_READS, honoured only in an unpackaged build, names a JSON
 * file of { "<path>": <body> } that stands in for the printer, as
 * KHAYT_E2E_TRASH_DIR stands in for the Trash: an e2e has no printer. */
const PrintedOutside = require('./lib/printed-outside.js');
async function printedOutsideReads(machine) {
  // Asked on every read, and null in a packaged app whatever the variable says.
  const E2EReads = require('./lib/main/e2e-printer-reads.js');
  const stand = E2EReads.standInFile({ isPackaged: app.isPackaged, env: process.env });
  const read = stand
    ? E2EReads.standInReader(stand, fs.promises.readFile)
    : (p) => moonrakerRead(machine, p, 15000);
  const type = machine && machine.printerApi && machine.printerApi.type;
  if (type !== 'moonraker') throw new Error(`Only Klipper/Moonraker printers keep a job history ${FLAVOR_NAME} can read`);
  const history = await read(PrintedOutside.HISTORY_PATH);
  // A camera folder that does not answer only means no time-lapses are offered.
  let files = null;
  try { files = await read(PrintedOutside.CAMERA_PATH); } catch (_) { files = null; }
  return PrintedOutside.prints(history, files);
}

ipcMain.handle('hub:printed-outside-list', async (_e, { machine } = {}) => {
  try {
    const list = await printedOutsideReads(machine);
    return { ok: true, prints: list.map((p) => ({
      id: p.id, filename: p.filename, status: p.status, endedAt: p.endedAt, seconds: p.seconds,
      lapse: p.lapse ? { bytes: p.lapse.bytes } : null,
    })) };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

ipcMain.handle('hub:printed-outside-record', async (_e, { machine, historyId } = {}) => {
  try {
    const p = PrintedOutside.printById(await printedOutsideReads(machine), historyId);
    if (!p) return { ok: false, error: 'not_in_history' };
    return { ok: true, record: p.lapse ? PrintedOutside.record(machine.id, p.lapse, new Date().toISOString()) : null };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// Inventory ▸ Import from Spoolman. Read-only, on this network only (the same
// guard as a printer host), no redirects, 8 s a page — lib/main/spoolman-fetch.js.
// The window maps the rows with lib/spoolman-import.js and adds them.
ipcMain.handle('hub:spoolman-fetch', async (_e, { url } = {}) => {
  try { return await require('./lib/main/spoolman-fetch').fetchSpoolman(url); }
  catch (e) { return { ok: false, code: 'network', error: String((e && e.message) || e) }; }
});


/**
 * The filament stock a machine runs, for turning extruded millimetres into
 * grams. Falls back to lib/printer-actuals' documented defaults when the machine
 * has not been told.
 */
function stockOptsFor(machine) {
  const api = (machine && machine.printerApi) || {};
  return {
    diameterMm: api.filamentDiameterMm,
    densityGPerCm3: api.filamentDensityGPerCm3,
  };
}

async function fetchPrinterStatus(machine, want) {
  machine = machineSecrets.fill(machine);  // the window holds the mask (lib/main/machine-secrets.js)
  if (machineSecrets.unsaved(machine)) return { ok: false, error: 'connection_unsaved' };
  const { type, host, port, apiKey, accessCode, printerSlug, serial } = machine.printerApi || {};
  // sanitizePrinterHost runs inside resolvePrinterTarget (no @, / or : injection).
  // Resolved and pinned (lib/main/printer-target.js): the key goes to the LAN
  // address the name resolved to, never to the name looked up again.
  const target = await resolvePrinterTarget(host);
  if (!target.ok) return { ok: false, error: target.error };
  const printerHost = target.urlHost;
  const portNum = parseInt(port || defaultPrinterPort(type), 10);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return { ok: false, error: 'Invalid port number' };
  }
  // Bambu Lab: MQTT-over-TLS, not HTTP. Needs the device serial for its topics.
  if (type === 'bambu') {
    const dev = String(serial || printerSlug || '').trim();
    if (!dev) return { ok: false, error: 'Bambu needs the printer serial number (Settings → Device on the printer).' };
    if (!accessCode) return { ok: false, error: 'Bambu needs the LAN access code.' };
    const status = await bambu.fetchBambuStatus({ host: printerHost, port: portNum, accessCode, serial: dev });
    // The sliced figures of the job Khayt sent, while the printer is running it.
    return bambuSliced.withSliced(status, bambuSentJobs.get(machine.id), extractActuals);
  }
  // SDCP (Elegoo resin): a WebSocket, not HTTP either. The mainboard id is its
  // address on the protocol — every frame is topic-addressed by it — and
  // discovery is where a shop gets one, since it is not printed on the machine.
  //
  // The global WebSocket is used rather than a dependency: Electron 42 ships
  // Node 22, where it is standard. See lib/sdcp-client.js for why the socket is
  // a parameter rather than opened in there.
  if (type === 'sdcp') {
    const board = String(serial || printerSlug || '').trim();
    if (!board) return { ok: false, error: 'SDCP needs the printer’s mainboard ID — run a network scan to find it.' };
    return sdcpClient.fetchStatus({
      // outbound: lan (a printer: resolvePrinterTarget / isAllowedPrinterHost keep it on the LAN)
      connect: (url) => new WebSocket(url),
      ip: printerHost,
      mainboardId: board,
    });
  }
  const baseUrl = `http://${printerHost}:${portNum}`;
  const headers = {};
  // Moonraker was missing here. It accepts X-Api-Key from untrusted clients, and
  // without it Khayt only works when the printer happens to list this machine in
  // `trusted_clients` — any shop running `force_logins: True`, or an app on a
  // subnet the printer doesn't trust, got a blanket 401 with nothing to explain it.
  //
  // Guarded on a non-empty key: an unset one previously sent the literal string
  // "undefined" as the header value, and Moonraker in trusted-client mode needs
  // no key at all, so sending a junk one is worse than sending none.
  if (apiKey) {
    if (type === 'octoprint' || type === 'prusalink' || type === 'moonraker') headers['X-Api-Key'] = apiKey;
    if (type === 'repetier') headers['x-api-key'] = apiKey;
  }

  const get = async (p, extraHeaders) => {
    // redirect:'manual' so a compromised/misconfigured printer host can't 302 the poller off the
    // validated LAN address to loopback/metadata (the response here IS returned to the renderer).
    // outbound: lan (a printer: resolvePrinterTarget / isAllowedPrinterHost keep it on the LAN)
    const res = await fetch(`${baseUrl}${p}`, {
      headers: extraHeaders ? { ...headers, ...extraHeaders } : headers,
      redirect: 'manual', signal: AbortSignal.timeout(5000),
    });
    if (res.status >= 300 && res.status < 400) { const e = new Error('Unexpected redirect from printer'); e.code = 'ERR_REDIRECT'; throw e; }
    // The status is carried on the error rather than only in its text, because
    // the Duet adapter has to tell "you need a session" (401 standalone, 403 SBC)
    // apart from "this surface does not exist here" (404) to pick a transport.
    if (!res.ok) {
      // The body is read before the message is built because the vendors put the
      // useful half there: Moonraker names which Klippy failure it is, OctoPrint
      // says "Printer is not operational" in words. Failing to read it must not
      // turn a 409 into a network error, hence the catch.
      const body = await res.text().catch(() => '');
      const e = new Error(explainPrinterHttp(type, res.status, body) || `HTTP ${res.status}`);
      e.status = res.status;
      throw e;
    }
    return res.json();
  };

  if (type === 'octoprint') {
    // `/api/printer` is guarded by `abort(409, "Printer is not operational")` —
    // in the 1.11 line and in the 2.0 line alike (server/api/printer.py). That
    // is not a fault: it is OctoPrint running with the printer switched off or
    // not connected, which is most of any working day. Because both requests
    // were awaited together, that 409 failed the WHOLE poll, so the card showed
    // an error where it should have shown "Offline" — and threw away the
    // `/api/job` response, which answers fine in exactly that state (its GET
    // carries no operational guard) and whose `state` reads "Offline" straight
    // from the connection's own string.
    //
    // So the job is asked for unconditionally and the printer tolerantly. Any
    // other status still fails the poll, because any other status is a fault.
    const [printer, job] = await Promise.all([
      get('/api/printer').catch((e) => { if (e && e.status === 409) return null; throw e; }),
      get('/api/job'),
    ]);
    return {
      ...octoprint.readStatus(printer, job),
      // What the job has ACTUALLY used so far. Already in this payload; Khayt
      // fetched it and threw it away until now.
      actuals: extractActuals('octoprint', job, stockOptsFor(machine)),
    };
  }
  if (type === 'moonraker') {
    // The filament sensors, the chamber and the per-head fans are DISCOVERED
    // (`moonraker.discover`), once per machine per run, because a hardcoded
    // object name finds nothing on the printer this was written against — see
    // `lib/filament-sensors.js`. Klipper's object list changes only across a
    // firmware restart. A FAILED discovery is not an answer: it is asked again
    // after a minute rather than kept as "no sensors" until the app restarts,
    // and meanwhile the poll goes on without them.
    let found = moonrakerSensors.get(machine.id);
    if (!found || (!found.watched && Date.now() >= found.retryAt)) {
      try {
        found = { watched: moonraker.discover(await get('/printer/objects/list')) };
        // Which head each sensor watches, in the printer's own words, once.
        // Without it the sensors' names decide, as before.
        if (filamentSensors.needsHeads(found.watched.sensors, found.watched.heads)) {
          try { found.watched.sensorHeads = filamentSensors.sensorHeads(await get(filamentSensors.HEADS_PATH), found.watched.sensors); }
          catch (e) { /* the names decide */ }
        }
      } catch (e) { found = { watched: null, retryAt: Date.now() + MOONRAKER_DISCOVER_RETRY_MS }; }
      moonrakerSensors.set(machine.id, found);
    }
    const sensorNames = found.watched || [];
    const data = await get(`/printer/objects/query?${moonraker.queryWith(sensorNames)}`);
    // On a toolchanger the live head is not toolhead zero, and only the machines
    // that need it pay for the second request. A failure there keeps toolhead
    // zero's reading rather than showing nothing.
    const hotName = moonraker.activeExtruder(data);
    let hot = null;
    if (hotName) {
      try { hot = await get(`/printer/objects/query?${encodeURIComponent(hotName)}`); }
      catch (e) { hot = null; }
    }
    // The slicer's own estimate for this file, so the ETA is not extrapolated
    // from the first two percent of a print — see `etaWithEstimate`.
    const printing = (data && data.result && data.result.status
                      && data.result.status.print_stats && data.result.status.print_stats.filename) || '';
    let held = moonrakerFileMeta.get(machine.id);
    if (!held || held.filename !== printing) {
      const path = moonraker.metadataPath(printing);
      let meta = null;
      if (path) { try { meta = await get(path); } catch (e) { meta = null; } }
      held = { filename: printing, meta };
      moonrakerFileMeta.set(machine.id, held);
    }
    return {
      ...moonraker.readStatus(data, hot, hotName, sensorNames, held.meta),
      // filament_used is a running total across toolchanges, not per-head:
      // print_stats.py rebases its last extruder position on the
      // `extruder:activate_extruder` event, so the jump between heads is not
      // counted as extrusion and a four-colour job sums correctly.
      actuals: extractActuals('moonraker', data, stockOptsFor(machine)),
    };
  }
  if (type === 'prusalink') {
    // `/api/v1/status` carries no file information, so the filename here was
    // always the empty string. Not "usually" — the job object Prusa's Buddy
    // firmware renders is exactly {id, progress, time_remaining,
    // filament_change_in, time_printing} (lib/WUI/nhttp/status_renderer.cpp) and
    // the OpenAPI spec's StatusJob agrees. `job.file` does not exist on this
    // endpoint at any firmware version; it lives on `/api/v1/job`.
    //
    // That second request is allowed to fail: it answers 204 No Content when
    // nothing is printing, and a missing name must not cost us the temperatures
    // and progress the first request did return.
    // Its nozzle size is on a third, asked only for a slice.
    const [data, jobData, info] = await Promise.all([
      get('/api/v1/status'),
      get('/api/v1/job').catch(() => null),
      want && want.nozzle ? get('/api/v1/info').catch(() => null) : null,
    ]);
    return {
      ...prusalink.readStatus(data, jobData),
      ...(info ? { nozzleMm: prusalink.nozzlesOf(info) } : {}),
      actuals: extractActuals('prusalink', data, stockOptsFor(machine)),
    };
  }
  // (Bambu is handled above via MQTT before the HTTP branches.)
  if (type === 'duet') {
    // A Duet answers over one of two entirely different HTTP surfaces —
    // RepRapFirmware standalone (`rr_*`) or a Duet 3 with an SBC attached
    // (`machine/*`) — and this only ever spoke the first. Every request to a
    // Duet 3 + SBC 404'd, so an officially supported configuration read as an
    // unreachable machine rather than a degraded one. See lib/duet.js.
    //
    // Both are session-based. Standalone auto-creates a session for a machine
    // with no password, which is why this worked for everyone who never ran
    // M551 and for nobody who did; SBC always needs `machine/connect` first and
    // its session lasts "at least 8 seconds", so re-authenticating between polls
    // is ordinary operation rather than an error.
    const password = apiKey || '';
    const flavours = duetFlavourFor(baseUrl);

    const tryFlavour = async (flavour) => {
      const ep = KhaytDuet.ENDPOINTS[flavour];
      const withSession = async () => {
        const raw = await get(ep.connect(password));
        const r = flavour === 'standalone' ? KhaytDuet.rrConnectResult(raw) : KhaytDuet.dsfConnectResult(raw);
        if (!r.ok) throw new Error(r.error);
        return r.sessionKey ? { 'X-Session-Key': r.sessionKey } : {};
      };

      // Try unauthenticated first and only pay for a handshake when refused.
      // A password-less standalone Duet — the overwhelmingly common case — then
      // costs exactly what it did before this change.
      let extra = {};
      const fetchModel = async () => {
        const live = await get(ep.live, extra);
        if (!ep.file) return { live, file: null };
        const file = await get(ep.file, extra).catch(() => null);
        return { live, file };
      };

      let got;
      try {
        got = await fetchModel();
      } catch (e) {
        if (!isHttpStatus(e, ep.unauthorized)) throw e;
        extra = await withSession();
        got = await fetchModel();
      }
      return KhaytDuet.statusFromObjectModel(got.live, KhaytDuet.objectModel(got.file), {
        fileProgressPct, extractActuals, stockOpts: stockOptsFor(machine),
      });
    };

    let lastErr = null;
    for (const flavour of flavours) {
      try {
        const status = await tryFlavour(flavour);
        rememberDuetFlavour(baseUrl, flavour);   // skip the wrong surface next time
        return status;
      } catch (e) { lastErr = e; }
    }

    // Both surfaces refused. The pre-RRF-3 status endpoint is the last thing to
    // try — it predates the object model entirely and only exists standalone.
    try {
      // The shape is `lib/duet.js`'s now, not this function's — the Mac app
      // needs the same one, and an inline object needed in two places is two
      // objects that drift. See `legacyStatus` there.
      const data = await get(KhaytDuet.ENDPOINTS.standalone.legacy);
      return KhaytDuet.legacyStatus(data, normalizeProgress);
    } catch (e) { throw lastErr || e; }
  }
  if (type === 'repetier') {
    const slug = printerSlug || 'default';
    // TWO CALLS, BECAUSE THE JOB IS NOT ON THE CALL THIS ASKED.
    //
    // `stateList` is the state of the MACHINE — temperatures, active extruder,
    // layer, position. `listPrinter` is the state of the JOB — `done`, `job`,
    // `paused`, `online`. This adapter read `done` and `job` off `stateList`,
    // where Repetier's own API reference lists neither, so progress was always
    // 0 and the filename always empty, and the machine therefore always looked
    // Idle. See lib/repetier.js for the sources and for why that survived the
    // 2026-08-25 audit, which fixed a different cause of the same symptom.
    //
    // The listing is allowed to fail on its own: losing the job must not cost
    // the temperatures the first call did return — the same rule the PrusaLink
    // branch above follows for its second request.
    const [stateData, listData] = await Promise.all([
      get(`/printer/api/${encodeURIComponent(slug)}?a=stateList`),
      get(`/printer/api/${encodeURIComponent(slug)}?a=listPrinter`).catch(() => null),
    ]);
    return KhaytRepetier.repetierStatus({ stateData, listData, slug, normalizeProgress });
  }
  throw new Error(`Unknown printer type: ${type}`);
}

/**
 * Which Duet surface a given address answered on last time.
 *
 * A Duet is either standalone RepRapFirmware or a Duet 3 with an SBC, and the
 * two share no endpoints. Detection means trying one and falling back, which
 * costs a wasted request — once, not on every poll for the life of the machine.
 * Remembered by address rather than by machine id so the same board reached
 * twice under different names is still only probed once.
 *
 * Deliberately not persisted: a board that gets an SBC bolted to it, or has one
 * removed, should be re-detected on the next launch rather than argued with.
 */
const duetFlavours = new Map();

function duetFlavourFor(baseUrl) {
  const known = duetFlavours.get(baseUrl);
  // Standalone first when nothing is known: it is the far more common build, so
  // the wasted probe lands on the rarer configuration.
  if (known === 'sbc') return ['sbc', 'standalone'];
  return ['standalone', 'sbc'];
}

function rememberDuetFlavour(baseUrl, flavour) { duetFlavours.set(baseUrl, flavour); }

/** Did this error come from a specific HTTP status? */
function isHttpStatus(err, status) { return !!err && err.status === status; }

function defaultPrinterPort(type) {
  const ports = { octoprint: 80, moonraker: 7125, bambu: 8883, prusalink: 80, duet: 80, repetier: 3344, sdcp: 3030 };
  return ports[type] || 80;
}

// --- Feature 5 (new batch): Outbound email notifications ---
ipcMain.handle('hub:send-email', async (event, { to, subject, body, smtpConfig }) => {
  const cfg = smtpConfig ? { ...smtpConfig } : {};
  cfg.apiKey = resolveStoreSecret(cfg.apiKey, d => d?.settings?.emailConfig?.apiKey);
  if (cfg?.provider === 'sendgrid' && cfg?.apiKey) {
    try {
      const refusal = await outboundRefusal('messaging', 'https://api.sendgrid.com/v3/mail/send');
      if (refusal) return refusal;
      // outbound: messaging
      const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: to }] }],
          from: { email: cfg.fromEmail || 'noreply@khaytapp.com', name: cfg.fromName || 'Khayt' },
          subject,
          content: [{ type: 'text/html', value: body }]
        })
      });
      return { ok: res.ok, status: res.status };
    } catch(e) {
      return { ok: false, error: String(e) };
    }
  }
  if (cfg?.provider === 'mailgun' && cfg?.apiKey && cfg?.domain) {
    try {
      const mgDomain = sanitizeMailgunDomain(cfg.domain);
      if (!mgDomain) return { ok: false, error: 'Invalid Mailgun domain' };
      const formData = new URLSearchParams({
        from: `${cfg.fromName||'Khayt'} <mailgun@${mgDomain}>`,
        to, subject, html: body
      });
      const refusal = await outboundRefusal('messaging', 'https://api.mailgun.net/');
      if (refusal) return refusal;
      // outbound: messaging
      const res = await fetch(`https://api.mailgun.net/v3/${mgDomain}/messages`, {
        method: 'POST',
        headers: { 'Authorization': `Basic ${Buffer.from(`api:${cfg.apiKey}`).toString('base64')}` },
        body: formData
      });
      return { ok: res.ok, status: res.status };
    } catch(e) {
      return { ok: false, error: String(e) };
    }
  }
  if (cfg?.provider === 'custom' && cfg?.smtpHost) {
    // The password logs in to the server it was saved for, never one the window names.
    try {
      cfg.smtpPassword = resolveStoreSecretFor(cfg.smtpPassword, d => d?.settings?.emailConfig?.smtpPassword,
        SecretDestination.smtpKey(cfg.smtpHost, cfg.smtpPort),
        d => SecretDestination.smtpKey(d?.settings?.emailConfig?.smtpHost, d?.settings?.emailConfig?.smtpPort));
    } catch (e) { return { ok: false, error: e.message }; }
    return sendCustomSmtp({
      host: cfg.smtpHost,
      port: cfg.smtpPort || 587,
      user: cfg.smtpUser || '',
      pass: cfg.smtpPassword || '',
      secure: !!cfg.smtpSecure,
      from: cfg.fromEmail || cfg.smtpUser || 'noreply@khaytapp.com',
      fromName: cfg.fromName || 'Khayt',
      to,
      subject,
      html: body,
    });
  }
  // Fallback: mailto link
  return { ok: false, fallback: true, mailtoUrl: `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}` };
});

// Outbound SMS / WhatsApp via a configured provider (Twilio / WhatsApp Cloud /
// Unifonic / webhook). Provider secrets resolve from the encrypted store so they
// never round-trip the renderer in plaintext after first save.
ipcMain.handle('hub:send-sms', async (_e, { to, message, channel, smsConfig } = {}) => {
  const cfg = smsConfig ? { ...smsConfig } : {};
  const provider = cfg.provider;
  // The fixed providers' hosts are written into lib/sms.js. The webhook
  // provider's is the shop's own, so there every saved secret is bound to the
  // URL saved with it — whichever field the window put the mask in.
  const smsSecret = (incoming, getter) => (provider === 'webhook'
    ? resolveStoreSecretFor(incoming, getter, SecretDestination.urlKey(cfg.url),
        d => SecretDestination.urlKey(d?.settings?.smsConfig?.url))
    : resolveStoreSecret(incoming, getter));
  try {
    cfg.authToken = smsSecret(cfg.authToken, d => d?.settings?.smsConfig?.authToken);
    cfg.token     = smsSecret(cfg.token,     d => d?.settings?.smsConfig?.token);
    cfg.appSid    = smsSecret(cfg.appSid,    d => d?.settings?.smsConfig?.appSid);
    cfg.secret    = smsSecret(cfg.secret,    d => d?.settings?.smsConfig?.secret);
  } catch (e) { return { ok: false, error: e.message }; }
  return sendSms(provider, cfg, { to, message, channel });
});

// The shop's WhatsApp Business account: an approved template to one customer,
// and the settings check that messages nobody. The number id travels from the
// window; the token resolves from the encrypted store like every SMS secret
// above (the host is fixed, Meta's, so it is not bound to a URL).
const waAccount = (smsConfig) => {
  const cfg = smsConfig ? { ...smsConfig } : {};
  return { phoneNumberId: String(cfg.phoneNumberId || '').trim(),
    token: resolveStoreSecret(cfg.token, d => d?.settings?.smsConfig?.token) };
};
ipcMain.handle('hub:send-whatsapp-template', async (_e, { to, template, params, smsConfig } = {}) => {
  let acct;
  try { acct = waAccount(smsConfig); } catch (e) { return { ok: false, reason: 'bad_token', title: e.message }; }
  return sendWhatsappTemplate(acct, { to, template, params });
});
ipcMain.handle('hub:check-whatsapp', async (_e, { smsConfig } = {}) => {
  let acct;
  try { acct = waAccount(smsConfig); } catch (e) { return { ok: false, reason: 'bad_token', title: e.message }; }
  return checkWhatsapp(acct);
});

// One-way accounting sync: POST a canonical invoice/expense payload to the
// owner's webhook (bridge to QuickBooks/Zoho/Xero via Zapier/Make/own endpoint).
// Idempotent by payload.idempotencyKey; secret resolves from the encrypted store.
ipcMain.handle('hub:accounting-push', async (_e, { url, secret, payload } = {}) => {
  // https only (maintainer, 2026-10-02): this request carries the shop's
  // secret in a header, which plain http would hand to anyone on the path. A
  // shop still set up with http:// sees this on the order and in a toast.
  if (!/^https:\/\//i.test(String(url || ''))) return { ok: false, error: 'Accounting webhook needs an https:// URL' };
  // Same hardening as hub:webhook-post: the URL comes from the store
  // (settings.accountingSync.webhookUrl), which can arrive via restore/sync, so
  // private/loopback/metadata targets are refused, the connection goes to the
  // address that was checked (lib/webhook-send.js, no DNS rebinding) and a
  // redirect is never followed.
  try {
    // Bound to the saved webhook URL (lib/secret-destination.js).
    secret = resolveStoreSecretFor(secret, d => d?.settings?.accountingSync?.secret,
      SecretDestination.urlKey(url), d => SecretDestination.urlKey(d?.settings?.accountingSync?.webhookUrl));
    const headers = { 'content-type': 'application/json' };
    if (secret) headers['X-Khayt-Secret'] = String(secret);
    if (payload && payload.idempotencyKey) headers['Idempotency-Key'] = String(payload.idempotencyKey);
    const r = await webhookSend.postPinned(url, { headers, body: JSON.stringify(payload || {}), timeoutMs: 15000 });
    if (r.error) {
      const error = r.error === 'Webhook redirects are not allowed' ? 'Blocked redirect from accounting webhook'
        : r.error === 'Invalid webhook URL' ? 'Invalid accounting webhook URL' : r.error.replace('cannot send webhooks to', 'cannot send to');
      return { ok: false, status: r.status, error };
    }
    if (!r.ok) {
      let detail = `HTTP ${r.status}`;
      if (r.text) detail += ` — ${r.text.slice(0, 200)}`;
      return { ok: false, status: r.status, error: detail };
    }
    return { ok: true, status: r.status };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// Generic outbound event webhook poster. Signed by lib/webhook-send.js: the
// original `X-Khayt-Signature: sha256=<hex>` unchanged, plus X-Khayt-Timestamp
// and X-Khayt-Signature-V2 so a receiver can refuse a replay. Sends an
// Idempotency-Key (the event id) so retries dedupe. https only, and connected
// to the address that was checked (no DNS rebinding), never redirected.
ipcMain.handle('hub:webhook-post', async (_e, { url, secret, payload } = {}) => {
  if (!url || !String(url).startsWith('https://')) return { ok: false, error: 'Webhook needs an https:// URL' };
  try {
    // Bound to the saved webhook URL: the window cannot have the shop's real
    // secret sign a body it wrote for an address it chose.
    secret = resolveStoreSecretFor(secret, d => d?.settings?.eventWebhooks?.secret,
      SecretDestination.urlKey(url), d => SecretDestination.urlKey(d?.settings?.eventWebhooks?.url));
    const body = JSON.stringify(payload || {});
    const headers = {
      'content-type': 'application/json',
      ...(payload && payload.id ? { 'Idempotency-Key': String(payload.id) } : {}),
      ...webhookSend.signatureHeaders(secret, body, Date.now(), { v1Prefix: true }),
    };
    const r = await webhookSend.postPinned(url, { headers, body, timeoutMs: 15000 });
    if (r.error) return { ok: false, status: r.status, error: r.error };
    return r.ok ? { ok: true, status: r.status } : { ok: false, status: r.status, error: `HTTP ${r.status}` };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// ── Feature R12-1: Outbound Webhooks ────────────────────────────────────────
// AI quote extraction (bring your own key) — opt-in; fails safe (renderer falls
// back to the manual quote form on any error). Key resolved from the encrypted
// store so it never round-trips the renderer in plaintext after first save.
//
// The PROVIDER is the shop's choice. This handler used to be Anthropic and
// nothing else — its URL, auth header, tool shape and reply parsing all written
// inline — so a shop already paying OpenAI, or one that must keep its data on a
// machine inside the building, could use none of these features. The wire
// format lives in lib/ai-providers.js now; what stays here is the fetch, the
// retry policy and the consent gate.
ipcMain.handle('hub:ai-extract', async (_e, { apiKey, model, system, request, image, schema, task } = {}) => {
  apiKey = resolveStoreSecret(apiKey, d => d?.settings?.ai?.apiKey);
  if (!request || !String(request).trim()) return { ok: false, error: 'Empty request' };

  // The tool name/description must describe the CALLING feature — the model
  // leans on them heavily, and one shared 'quote_extract' definition was
  // mis-framing price, reply and assistant calls. See lib/ai-tools.js.
  const { tool, maxTokens, task: resolvedTask } = aiTools.resolveTool(task, schema);

  // Consent is enforced HERE, not only in the renderer. This is the single
  // point where shop data leaves the device, so a call site that forgets to
  // check (or a future one that never knew to) still cannot transmit a feature
  // the owner has not agreed to. See lib/ai-privacy.js.
  const storeAi = readStoreDecryptedFromDisk()?.settings?.ai;
  if (!aiPrivacy.isFeatureEnabled(storeAi, resolvedTask)) {
    return { ok: false, error: 'AI_FEATURE_NOT_CONSENTED', feature: resolvedTask };
  }
  // Shaped by the shop's chosen provider. `buildRequest` throws on a missing
  // key or model — a configuration fault the owner has to see, not a network
  // error worth retrying.
  let shaped;
  try {
    shaped = aiProviders.buildRequest({ ai: Object.assign({}, storeAi, { apiKey }) }, {
      apiKey, model, system, prompt: request, image, tool, maxTokens,
    });
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
  const body = JSON.stringify(shaped.body);

  // Retry transient faults (429/529/5xx) with backoff. Raw fetch gives us none
  // of this for free, so a single rate-limit reply used to kill the feature.
  const refusal = await outboundRefusal('ai', shaped.url);
  if (refusal) return refusal;
  const MAX_ATTEMPTS = 3;
  let lastError = 'AI request failed';
  let shapeRetried = false;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let res;
    try {
      // outbound: ai
      res = await fetch(shaped.url, {
        method: 'POST',
        headers: shaped.headers,
        body,
        // 60s, not 30s: the default model thinks before it answers, and thinking
        // happens before the first byte of the reply. A 30s ceiling was set when
        // the default model did not think, and would now abort a good answer
        // mid-flight — which the shop would see as a network error.
        signal: AbortSignal.timeout(60000),
      });
    } catch (e) {
      // Network fault or timeout — transient by nature, so it retries too.
      lastError = String(e && e.message || e);
      if (attempt + 1 >= MAX_ATTEMPTS) return { ok: false, error: lastError };
      await new Promise(r => setTimeout(r, aiTools.retryDelayMs(attempt)));
      continue;
    }

    if (!res.ok) {
      const errBody = await res.json().catch(() => null);
      lastError = aiTools.describeHttpError(res.status, errBody);
      if (!aiTools.shouldRetry(res.status) || attempt + 1 >= MAX_ATTEMPTS) return { ok: false, error: lastError };
      await new Promise(r => setTimeout(r, aiTools.retryDelayMs(attempt, res.headers.get('retry-after'))));
      continue;
    }

    const data = await res.json();
    // Read by the same provider that shaped it. The usage block arrives on
    // every response and used to be discarded, so a shop on its own key had no
    // way to know what these features were costing — see lib/ai-usage.js. It is
    // normalised, because no two providers count the same way.
    const out = aiProviders.readResponse({ ai: storeAi }, data);
    if (out.ok) {
      return { ok: true, draft: out.draft, usage: out.usage, model: out.model, provider: out.provider };
    }
    // A 200 with no tool call: the stop reason says whether the model refused,
    // ran out of room, or paused — three different fixes, previously one
    // message. Anything else (no call at all, a schema failure, a reason we do
    // not know) gets a plain sentence and is asked again ONCE: each try is a
    // paid answer on the shop's own key.
    lastError = aiTools.describeStop(out.stop);
    if (shapeRetried || !aiTools.retryStop(out.stop) || attempt + 1 >= MAX_ATTEMPTS) return { ok: false, error: lastError };
    shapeRetried = true;
  }
  return { ok: false, error: lastError };
});

// ── Khayt Cloud sync (opt-in, E2E) ────────────────────────────────────────────
// The unlocked backend (with the in-memory DEK) lives only for the session; the
// passphrase is never stored, so the renderer re-unlocks each launch.
let cloudBackend = null;
// The shop's data key while Khayt Cloud is unlocked here, for the off-site
// backup to seal with (lib/main/offsite-backup.js). Cleared on lock.
let cloudDek = null;
// Where the unlocked session talks to, for the network-switch route (the
// token resolved for that server's origin). Cleared with the key.
let cloudSessionInfo = null;

/* The shop's switch through Khayt Cloud (khayt-cloud #223; Turki, Nov 22):
 * GET at unlock and every 15 min, apply a value that opens with the shop key
 * and passes lib/network-switch.js, and publish the owner's change here.
 * This computer's own option and stamps: userData/network-switch-cloud.json. */
const NETWORK_SWITCH_FILE = () => path.join(app.getPath('userData'), 'network-switch-cloud.json');
const networkSwitchSync = require('./lib/main/network-switch-sync.js').createNetworkSwitchSync({
  client: cloudClient,
  crypto: require('./lib/sync-crypto.js'),
  // Only the book's OWN cloud (security review of #2645, MED-2): an unlock the
  // window pointed at another server or shop never reads or writes the switch.
  session: () => {
    if (!cloudBackend || !cloudDek || !cloudSessionInfo) return null;
    let cloud = null;
    try { const b = readStoreDecryptedFromDisk(); cloud = b && b.settings && b.settings.cloud; } catch (_) { cloud = null; }
    if (!cloud || typeof cloud !== 'object') return null;
    const NSS = require('./lib/main/network-switch-sync.js');
    const scope = NSS.scopeOf(cloudSessionInfo.url, cloudSessionInfo.shopId);
    if (!scope || scope !== NSS.scopeOf(cloud.url, cloud.shopId)) return null;
    // The token's role, a hint only: the server refuses a non-owner write.
    // No role recorded is NOT the owner (security review of #2645, LOW-1): it
    // fails closed, so the share option greys and nothing is published.
    return Object.assign({}, cloudSessionInfo, { dek: cloudDek, role: typeof cloud.role === 'string' && cloud.role ? cloud.role : null, scope });
  },
  // Who may change the switch here: the staff lock's rule, as for the switch
  // itself (security review of #2645, MED-1).
  mayChange: () => PrinterPermission.mayChangeNetwork(bookForPrivacyCheck()),
  getSettings: () => (lanServerStore && lanServerStore.settings) || null,
  // Through the write chain, with `network` the one lock field it may change.
  updateNetwork: (fn) => updateStoreOnDiskAllowingLock((cur) => {
    const before = (cur.settings && cur.settings.network && typeof cur.settings.network === 'object') ? cur.settings.network : {};
    const next = fn(before);
    if (next === before) return cur;
    return Object.assign({}, cur, { settings: Object.assign({}, cur.settings, { network: next }) });
  }, ['settings.network']),
  notify: (network) => BrowserWindow.getAllWindows().forEach((w) => { try { w.webContents.send('hub:network-applied', network); } catch (_) { /* gone */ } }),
  // A question or a conflict appeared or went: the window asks state() again (frame G).
  changed: () => BrowserWindow.getAllWindows().forEach((w) => { try { w.webContents.send('hub:network-switch-changed'); } catch (_) { /* gone */ } }),
  // "Keep it on this computer only" (frame G, turning ON only): this computer's own switch, stricter-only.
  setLocalOffline: () => outboundGate.setLocal({ offline: true }),
  // The one person-started switch-sync GET of "Use the newer setting" (Dev Hub, Nov 22).
  allowSwitchSyncOnce: () => outboundGate.allowSwitchSyncOnce(),
  readMine: () => { try { return JSON.parse(fs.readFileSync(NETWORK_SWITCH_FILE(), 'utf8')); } catch (_) { return {}; } },
  writeMine: (v) => { const f = NETWORK_SWITCH_FILE(); fs.writeFileSync(f + '.tmp', JSON.stringify(v)); fs.renameSync(f + '.tmp', f); },
});
/* Each printer's live state to Khayt Cloud (PUT /live/printers), for the phone
 * and the PWA away from the shop: the Mac's LivePrinterPublisher, rule for rule
 * (lib/main/live-printer-publisher.js, lib/live-snapshot.js). Only while Khayt
 * Cloud is unlocked here for the book's OWN shop, the role may write, and the
 * gate allows `cloud`. Started at unlock; stopped at lock and at quit. */
function livePrinterSession() {
    if (!cloudBackend || !cloudDek || !cloudSessionInfo) return null;
    // The book in memory, not a decrypt from disk every 15 s.
    const cloud = lanServerStore && lanServerStore.settings && lanServerStore.settings.cloud;
    if (!cloud || typeof cloud !== 'object' || cloud.enabled === false) return null;
    const NSS = require('./lib/main/network-switch-sync.js');
    const scope = NSS.scopeOf(cloudSessionInfo.url, cloudSessionInfo.shopId);
    if (!scope || scope !== NSS.scopeOf(cloud.url, cloud.shopId)) return null;
    return { url: cloudSessionInfo.url, shopId: cloudSessionInfo.shopId, token: cloudSessionInfo.token, dek: cloudDek,
      role: typeof cloud.role === 'string' ? cloud.role : null, scope };
}
const livePrinterPublisher = require('./lib/main/live-printer-publisher.js').createLivePrinterPublisher({
  session: () => livePrinterSession(),
  rows: () => require('./lib/live-snapshot.js').liveRows(lanServerStore || {}, printerStatusCache),
  allowed: () => outboundGate.check('cloud').allowed === true,
  put: (s, body) => cloudClient.putLivePrinters(s.url, s.shopId, s.token, body),
  seal: (plain, dek) => require('./lib/sync-crypto.js').encryptStore(plain, dek),
  log: (msg) => { try { console.warn(msg); } catch (_) { /* no console */ } },
});
app.on('will-quit', () => { try { livePrinterPublisher.stop(); } catch (_) { /* quitting */ } });

/* "Use this computer for cameras" (Settings › Khayt Cloud; Figma 403:151): a printer's
 * camera to a phone away from the shop's Wi-Fi, sealed with the shop's key, only while
 * someone watches (lib/main/cloud-camera-uploader.js; the Mac's CloudCameraUploader).
 * The same session rule as the publisher above. Started at unlock; stopped at lock and
 * at quit. The camera's address, the key, the token and the frames are never logged. */
const cloudCameraUploader = require('./lib/main/cloud-camera-uploader.js').createCloudCameraUploader({
  session: () => livePrinterSession(),
  allowed: () => outboundGate.check('cloud').allowed === true,
  client: {
    getUploader: (s) => cloudClient.getCameraUploader(s.url, s.shopId, s.token),
    setUploader: (s, on) => cloudClient.setCameraUploader(s.url, s.shopId, s.token, on),
    getWatched: (s) => cloudClient.getCameraWatched(s.url, s.shopId, s.token),
    putFrame: (s, machine, body) => cloudClient.putCameraFrame(s.url, s.shopId, s.token, machine, body),
    openLive: (s, o) => cloudClient.openLiveLines(s.url, s.shopId, s.token, o),
  },
  machines: () => (lanServerStore && Array.isArray(lanServerStore.machines) ? lanServerStore.machines : []),
  hasCamera: (m) => require('./lib/webcam.js').hasCamera(m),
  still: (id) => require('./lib/main/webcam-proxy.js').fetchStill(lanServerStore, id),
  // Decoded once per frame (its size already checked from the header), re-encoded per rung.
  decode: (buf) => {
    const { nativeImage } = require('electron');
    const img = nativeImage.createFromBuffer(buf);
    if (img.isEmpty()) return null;
    const s = img.getSize();
    return {
      encode: (side, quality) => {
        const small = Math.max(s.width, s.height) > side
          ? img.resize(s.width >= s.height ? { width: side, quality: 'good' } : { height: side, quality: 'good' })
          : img;
        const z = small.getSize();
        return { jpeg: small.toJPEG(quality), w: z.width, h: z.height };
      },
    };
  },
  seal: (plain, dek) => require('./lib/sync-crypto.js').encryptStore(plain, dek),
  keepAwake: require('./lib/main/camera-keep-awake.js').createCameraKeepAwake(),
  declined: require('./lib/main/cloud-camera-uploader.js').createDeclinedMemory({
    fs, path: path.join(app.getPath('userData'), 'cloud-camera-declined.json') }),
  changed: () => {
    try { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('hub:cloud-cameras-changed'); } catch (_) { /* no window */ }
  },
  log: (msg) => { try { console.warn(msg); } catch (_) { /* no console */ } },
});
app.on('will-quit', () => { try { cloudCameraUploader.shutdown(); } catch (_) { /* quitting */ } });
// The row's state as main knows it: no network, so a redraw on 'changed' costs nothing (Fable H1).
ipcMain.handle('hub:cloud-cameras-state', () => {
  try { return cloudCameraUploader.state(); } catch (_) { return { shown: false }; }
});
// Asks Khayt Cloud who holds the place: only when the row is opened.
ipcMain.handle('hub:cloud-cameras-refresh', async () => {
  try { return await cloudCameraUploader.refresh(); } catch (_) { return { shown: false }; }
});
ipcMain.handle('hub:cloud-cameras-set', async (_e, on) => {
  try { return await cloudCameraUploader.setUsed(on === true); } catch (_) { return { ok: false, why: 'error' }; }
});
// Khayt Cloud's printer relay: a phone away from the shop's Wi-Fi pausing, stopping or sending to a
// printer through this computer (lib/main/cloud-printer-relay.js; the Mac's CloudPrinterCommands).
// The same session and gate as the live printers above; the same host as the LAN routes.
const cloudPrinterRelay = require('./lib/main/cloud-printer-relay.js').createCloudPrinterRelay({
  session: () => livePrinterSession(),
  allowed: () => outboundGate.check('cloud').allowed === true,
  list: (s, afterId) => cloudClient.getShopEvents(s.url, s.shopId, s.token, afterId),
  post: (s, event) => cloudClient.postShopEvent(s.url, s.shopId, s.token, event),
  open: (blob, dek) => require('./lib/sync-crypto.js').decryptStore(blob, dek),
  seal: (plain, dek) => require('./lib/sync-crypto.js').encryptStore(plain, dek),
  host: () => phonePrinterHost,
  roleAllows: (role, verb) => require('./lib/rbac.js').canPrinter(role, verb, {
    lockEnabled: true, limits: lanServerStore && lanServerStore.settings ? lanServerStore.settings.roleLimits : undefined,
  }) === true,
  computer: () => linkedFolders.computerId(),
  heardAgo: (machineId) => {
    const e = printerStatusCache[machineId];
    const at = e && (e.error ? e.lastOkAt : (e.lastOkAt || e.lastUpdated));
    return typeof at === 'number' ? Date.now() - at : null;
  },
  memory: require('./lib/main/cloud-printer-relay.js').createRelayMemory({
    fs, path: path.join(app.getPath('userData'), 'khayt-cloud-printer-relay.json'),
    log: (msg) => { try { console.warn(msg); } catch (_) { /* no console */ } },
  }),
  log: (msg) => { try { console.warn(msg); } catch (_) { /* no console */ } },
});
app.on('will-quit', () => { try { cloudPrinterRelay.stop(); } catch (_) { /* quitting */ } });
ipcMain.handle('hub:network-switch-state', () => networkSwitchSync.state());
ipcMain.handle('hub:network-switch-share', (_e, on) => networkSwitchSync.setShare(on === true));
ipcMain.handle('hub:network-switch-answer', (_e, apply) => networkSwitchSync.answerPending(apply === true));
ipcMain.handle('hub:network-switch-conflict', (_e, choice) => networkSwitchSync.answerConflict(choice === 'keep' ? 'keep' : 'adopt'));
// The owner changed the switch here: `on` BEFORE the window saves it (the last
// call, while still online), `off` AFTER (the first call back). The network
// sent is the window's; main reads nothing else from it.
ipcMain.handle('hub:network-switch-publish', async (_e, { offline, network } = {}) => {
  try {
    const n = network && typeof network === 'object' && !Array.isArray(network) ? network : null;
    return await networkSwitchSync.publish({ offline: offline === true, network: n });
  } catch (e) { return { ok: false, why: 'error' }; }
});

// The shop's cloud token, for the server it was saved for. Every handler below
// takes the URL from the window; a saved token goes only to the saved server's
// origin (lib/secret-destination.js), so a script in the window cannot read it
// off a server of its own.
function cloudToken(token, url) {
  return resolveStoreSecretFor(token, d => d?.settings?.cloud?.token,
    SecretDestination.originKey(url), d => SecretDestination.originKey(d?.settings?.cloud?.url));
}

// Same probe, but says WHY it failed — timeout, unreachable, wrong server, bad
// address — so the user is told which of those to go and fix.
ipcMain.handle('hub:cloud-health-detail', (_e, url) => cloudClient.healthDetail(url));

ipcMain.handle('hub:cloud-create-keyset', (_e, passphrase) => {
  try { return { ok: true, ...cloudClient.createKeyset(String(passphrase || '')) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-signup', async (_e, { url, email, password, registerSecret } = {}) => {
  try { return { ok: true, ...(await cloudClient.signup(url, { email, password, registerSecret })) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-login', async (_e, { url, email, password } = {}) => {
  try {
    const r = await cloudClient.login(url, { email, password });
    if (!r) return { ok: false, error: 'Wrong email or password' };
    return { ok: true, ...r };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-accept-invite', async (_e, { url, email, password, code } = {}) => {
  try { return { ok: true, ...(await cloudClient.acceptInvite(url, { email, password, code })) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-member-invite', async (_e, { url, shopId, token, email, role } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.inviteMember(url, shopId, token, email, role)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-members-list', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, members: await cloudClient.listMembers(url, shopId, token) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-get-slug', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.getShopSlug(url, shopId, token)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-paylink', async (_e, { url, shopId, token, op, link, label } = {}) => {
  try {
    token = cloudToken(token, url);
    if (op === 'set') return { ok: true, ...(await cloudClient.setPayLink(url, shopId, token, link, label)) };
    if (op === 'delete') return { ok: true, ...(await cloudClient.deletePayLink(url, shopId, token)) };
    return { ok: true, ...(await cloudClient.getPayLink(url, shopId, token)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// The shop's cross-shop portal switch (Cloud "portal crossShop").
ipcMain.handle('hub:cloud-portal-settings', async (_e, { url, shopId, token, crossShop } = {}) => {
  try {
    token = cloudToken(token, url);
    if (typeof crossShop === 'boolean') return { ok: true, ...(await cloudClient.setPortalSettings(url, shopId, token, crossShop)) };
    return { ok: true, ...(await cloudClient.getPortalSettings(url, shopId, token)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e), reason: (e && e.reason) || null }; }
});

// Settings › Sales channels › "Quote form for your store" (khayt-cloud #144):
// read, save `{ enabled, origins }`, or save `{ hideFooter }`. A refusal is an
// answer, not a throw: `{ ok: false, failure: { code, … } }`, read by
// lib/quote-form-embed.js exactly as the Mac's QuoteFormEmbed.swift reads it.
ipcMain.handle('hub:cloud-embed', async (_e, { url, shopId, token, op, enabled, origins, hideFooter } = {}) => {
  try {
    token = cloudToken(token, url);
    let r;
    if (op === 'save') {
      const tidy = quoteFormEmbed.tidy(origins);
      const local = quoteFormEmbed.problem(tidy);
      if (local) return { ok: false, failure: local };
      r = await cloudClient.putEmbed(url, shopId, token, enabled, tidy);
    } else if (op === 'footer') r = await cloudClient.putEmbedFooter(url, shopId, token, hideFooter);
    else r = await cloudClient.getEmbed(url, shopId, token);
    return r.state ? { ok: true, state: r.state } : { ok: false, failure: r.failure };
  } catch (e) {
    if (e && e.code === 'outbound.blocked') return { ok: false, error: 'outbound.blocked', blocked: { purpose: e.purpose, reason: e.reason } };
    return { ok: false, failure: { code: 'network', error: String(e && e.message || e) } };
  }
});

// Customer records for the shop's storefront: PUT the set (`body`), or DELETE
// it (`body` null). The renderer builds the body with lib/customer-records.js
// and decides when; this only carries it (lib/customer-records-send.js).
ipcMain.handle('hub:cloud-customers', async (_e, { url, shopId, token, body, byPerson } = {}) => {
  try {
    token = cloudToken(token, url);
    return await cloudClient.sendCustomers(url, shopId, token, body == null ? null : body, !!byPerson);
  } catch (e) {
    if (e && e.code === 'outbound.blocked') return { ok: false, code: 'outbound.blocked', error: 'outbound.blocked', blocked: { purpose: e.purpose, reason: e.reason } };
    return { ok: false, code: 'network', error: String(e && e.message || e) };
  }
});

ipcMain.handle('hub:cloud-set-slug', async (_e, { url, shopId, token, slug } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.setShopSlug(url, shopId, token, slug)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// Team › "Can watch cameras" (khayt-cloud #295/#296): `{ ok: true, status, body }` for
// any answer the server gave, read by lib/member-cameras.js `answer`; `{ ok: false }` when
// none came back (offline, or the internet-use switch refused it: `blocked`).
ipcMain.handle('hub:cloud-member-cameras', async (_e, { url, shopId, token, email, allowed } = {}) => {
  try {
    if (typeof email !== 'string' || !email || typeof allowed !== 'boolean') return { ok: false, error: 'bad-input' };
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.setMemberCameras(url, shopId, token, email, allowed)) };
  } catch (e) {
    if (e && e.code === 'outbound.blocked') return { ok: false, error: 'outbound.blocked', blocked: { purpose: e.purpose, reason: e.reason } };
    return { ok: false, error: String(e && e.message || e) };
  }
});

ipcMain.handle('hub:cloud-member-remove', async (_e, { url, shopId, token, email } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.removeMember(url, shopId, token, email)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// ── Export and delete the shop (khayt-cloud #267/#268). Each answers { ok, status, body } as the cloud
// gave it; the window reads it with lib/cloud-shop-deletion.js. A transport failure is { ok:false, error }.

// The export is plain JSON, NOT encrypted, with buyers' emails: written only where the person chooses,
// private to this user (0600), never cached and never logged (not even its size).
ipcMain.handle('hub:cloud-export', async (e, { url, shopId, token, title, message } = {}) => {
  try {
    token = cloudToken(token, url);
    const r = await cloudClient.exportAccount(url, shopId, token);
    if (r.status !== 200 || !r.body || typeof r.body !== 'object') return { ok: true, saved: false, status: r.status, body: r.body && r.body.error ? { error: r.body.error, reason: r.body.reason } : null };
    const scope = r.body.scope === 'account' ? 'account' : 'shop';
    const day = new Date().toISOString().slice(0, 10);
    const win = BrowserWindow.fromWebContents(e.sender);
    const pick = await dialog.showSaveDialog(win, {
      title: typeof title === 'string' ? title : undefined,
      message: typeof message === 'string' ? message : undefined,   // macOS shows it: the "keep it safe" note
      defaultPath: `khayt-cloud-${scope}-${day}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (pick.canceled || !pick.filePath) return { ok: true, saved: false, status: 200, cancelled: true };
    fs.writeFileSync(pick.filePath, JSON.stringify(r.body, null, 2), { mode: 0o600 });
    // mode applies only to a NEW file: an export saved over an older one is made private too.
    try { fs.chmodSync(pick.filePath, 0o600); } catch (_) { /* a filesystem without modes (FAT, a share) */ }
    return { ok: true, saved: true, status: 200 };
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});
ipcMain.handle('hub:cloud-delete-shop', async (_e, { url, shopId, token, password, shopName, confirmShopName } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.requestShopDeletion(url, shopId, token, { password, shopName, confirmShopName })) };
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});
ipcMain.handle('hub:cloud-delete-shop-status', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.shopDeletionStatus(url, shopId, token)) };
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});
ipcMain.handle('hub:cloud-delete-shop-cancel', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.cancelShopDeletion(url, shopId, token)) };
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});

/* ── Publishing when this shop could have a new order ready ─────────────────
 *
 * A storefront asks at basket time and has no credential, so the figure has to
 * be somewhere it can read without one — see khayt-cloud
 * GET /v1/shops/{id}/lead-time. This is what puts it there.
 *
 * The queue itself never leaves: lib/lead-time-publish.js folds it into a single
 * `availableFrom` and sums the shop's buffers into one `handlingDays` first.
 *
 * REPUBLISHED ON A TIMER EVEN WHEN NOTHING CHANGED, and that is the point rather
 * than an oversight. The snapshot carries `staleAfterHours`, and a reader that
 * finds it older than that stops quoting — correctly, because a queue shrinks as
 * a shop prints and grows as orders arrive. So silence has to be refreshed or a
 * storefront quietly stops answering; `differs()` decides whether the figure is
 * NEWS, not whether to send it.
 */
let lastLeadTimeSnapshot = null;

async function publishLeadTime() {
  try {
    const Publish = require('./lib/lead-time-publish.js');
    const settings = (lanServerStore && lanServerStore.settings) || {};
    const cloud = settings.cloud || {};
    const now = new Date();
    const snap = Publish.buildSnapshot({
      settings,
      printLog: (lanServerStore && lanServerStore.printLog) || [],
      /* Machines live at the STORE ROOT, not under settings — the same place
         lib/lan-server.js reads them from. An earlier `settings.machines ||`
         here was a fallback that could never fire: it read as a handled case,
         always fell through, and would have hidden a real change of location
         behind a branch that looked like it covered one. */
      machines: (lanServerStore && lanServerStore.machines) || [],
      // The SHOP's local day. lib/lead-time.js does its arithmetic in UTC and
      // never asks a clock, so this is the one place the timezone is decided.
      today: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
      nowIso: now.toISOString(),
      /* What the printers themselves are doing.
       *
       * Without this the promise was built from the order book alone, so a
       * machine running a job sent straight to it from a slicer counted as free
       * and the shop quoted a customer a date that assumed an idle printer. */
      statusCache: printerStatusCache,
    });

    // Turned off, or never turned on. Withdraw once rather than every tick, so a
    // shop that opts out stops answering instead of leaving a frozen date on a
    // public URL — and so opting out does not become an hourly DELETE for ever.
    if (!snap) {
      if (lastLeadTimeSnapshot && cloud.url && cloud.shopId) {
        const token = resolveStoreSecret(cloud.token, d => d?.settings?.cloud?.token);
        if (token) await cloudClient.putLeadTime(cloud.url, cloud.shopId, token, null);
      }
      lastLeadTimeSnapshot = null;
      return;
    }
    if (!cloud.url || !cloud.shopId) return;
    const token = resolveStoreSecret(cloud.token, d => d?.settings?.cloud?.token);
    if (!token) return;
    await cloudClient.putLeadTime(cloud.url, cloud.shopId, token, snap);
    lastLeadTimeSnapshot = snap;
  } catch (_) { /* a promise nobody can read is better than an app that fell over */ }
}

// Once shortly after launch, then every six hours — comfortably inside the
// default 24-hour staleness window, so a storefront keeps quoting even if a
// publish or two fails. Unref'd so it can never hold the app open.
function startLeadTimePublisher() {
  // Beside it, on the same timer: the storefront's pricing inputs (the Mac does the same).
  const both = () => { publishLeadTime(); publishQuoteSheet(); };
  setTimeout(both, 90 * 1000).unref?.();
  const t = setInterval(both, 6 * 60 * 60 * 1000);
  t.unref?.();
}

/* ── The shop's quote sheet (lib/main/quote-sheet-publish.js) ──────────────────
 * Its pricing inputs, so the storefront quotes an upload with Khayt's own
 * calculator; token-only on Khayt Cloud, never public. The window shows what it
 * last did beside "Let customers price their own model" (hub:quote-sheet-status)
 * and asks for a send when the shop changes those settings (hub:quote-sheet-publish).
 */
let _quoteSheetPublisher = null;
function quoteSheetPublisher() {
  if (_quoteSheetPublisher) return _quoteSheetPublisher;
  const { createQuoteSheetPublisher } = require('./lib/main/quote-sheet-publish.js');
  const { publicEstimatorOpts } = require('./lib/lan-server.js');
  _quoteSheetPublisher = createQuoteSheetPublisher({
    getStore: () => lanServerStore,
    resolveToken: () => {
      const cloud = (lanServerStore && lanServerStore.settings && lanServerStore.settings.cloud) || {};
      return resolveStoreSecret(cloud.token, d => d?.settings?.cloud?.token);
    },
    client: cloudClient,
    estimatorOpts: publicEstimatorOpts,
    // Whether a sheet is out there, across restarts (a withdrawal is then still sent).
    memory: {
      read: () => { try { return JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'quote-sheet-published.json'), 'utf8')); } catch (_) { return null; } },
      write: (v) => { fs.writeFileSync(path.join(app.getPath('userData'), 'quote-sheet-published.json'), JSON.stringify(v)); },
    },
  });
  return _quoteSheetPublisher;
}
async function publishQuoteSheet() {
  try { return await quoteSheetPublisher().publish(); } catch (_) { return null; }
}
ipcMain.handle('hub:quote-sheet-status', () => quoteSheetPublisher().status());
ipcMain.handle('hub:quote-sheet-publish', async () => (await publishQuoteSheet()) || quoteSheetPublisher().status());

ipcMain.handle('hub:cloud-catalog-publish', async (_e, { url, shopId, token, catalog } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.putCatalog(url, shopId, token, catalog)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// ── MakerRun library sync (site ↔ app) — pull the user's saved designs from makerrun.com. Separate from
// Khayt Cloud above: read-only, no encryption, no shop token; just the user's MakerRun access token.
ipcMain.handle('hub:bedready-linked', () => {
  try { return { ok: true, linked: makerrunAccount.isLinked(app.getPath('userData')) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:bedready-library', async () => {
  try {
    const userData = app.getPath('userData');
    const token = await makerrunAccount.getAccessToken(userData); // refreshes if needed
    const SyncState = require('./lib/makerrun-sync-state.js');
    const state = SyncState.read(userData);
    // `?since=` is used as a probe, never as a delta feed — it cannot report an
    // unsave, so only "nothing changed" is acted on and anything else re-reads
    // the whole list. See syncLibrary.
    const r = await makerrunLibrary.syncLibrary(token, { state });
    // THE CACHE IS ONLY REPLACED FROM A COMPLETE READ.
    //
    // An incomplete sync — paging that did not reach the end — is still worth
    // showing, because a partial library beats none. It is NOT worth storing as
    // the library: the next sync would compare against it and read the pages we
    // never fetched as designs the shop had removed. Absence only means removal
    // when the read was whole.
    if (r.complete !== false) {
      SyncState.write(userData, { ...state, syncedAt: r.syncedAt, items: r.items });
    }
    return { ok: true, items: r.items, unchanged: r.unchanged, partial: r.complete === false };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:bedready-unlink', () => {
  try { makerrunAccount.clear(app.getPath('userData')); return { ok: true }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:bedready-download-all', async (_e, { items } = {}) => {
  try {
    const { app, shell } = require('electron');
    // Keeps an existing Downloads/BedReady-Library rather than splitting a renamed library across two
    // folders. `folder` goes back so the UI names the folder it actually wrote to, not a guess.
    const dest = makerrunLibrary.downloadsDir(app.getPath('downloads'));
    const userData = app.getPath('userData');
    const SyncState = require('./lib/makerrun-sync-state.js');
    let state = SyncState.read(userData);
    // Remembered as each file lands rather than in one write at the end: a sync
    // interrupted halfway must not re-download what it already fetched, and an
    // all-or-nothing write is exactly the case where it would.
    const r = await makerrunLibrary.downloadAll(items, dest, {
      state,
      onKept: (item, filePath) => { state = SyncState.remember(state, item, filePath); },
    });
    SyncState.write(userData, state);
    // `kept` files are already there, so opening the folder is still the right
    // thing when nothing was newly saved but something was kept.
    if (r.saved.length || r.kept.length) shell.openPath(dest).catch(() => {});
    return { ok: true, dest, folder: require('path').basename(dest), ...r };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// Download one library design straight into a Print-File Library record's vault folder, so a synced
// design lands IN the app (with a thumbnail) instead of orphaned in ~/Downloads. Renderer mints the
// vaultId, calls this, then creates the print-file record via importConvertedAsNew().
ipcMain.handle('hub:bedready-download-into-vault', async (_e, { item, vaultId } = {}) => {
  try {
    if (!vaultId) return { ok: false, error: 'Missing library id.' };
    const dir = printLibItemDir(vaultId);
    fs.mkdirSync(dir, { recursive: true });
    const out = await makerrunLibrary.downloadItem(item, dir);
    if (!out) return { ok: false, skipped: true };
    const stat = fs.statSync(out);
    return { ok: true, filename: path.basename(out), ext: path.extname(out).slice(1).toLowerCase() || '3mf', size: stat.size };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// Fetch a design cover as a data: URI (the renderer CSP forbids remote img-src). SSRF-guarded in the lib.
ipcMain.handle('hub:bedready-cover', async (_e, { url } = {}) => {
  try { return { ok: true, dataUrl: await makerrunLibrary.fetchCoverDataUrl(url) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:bedready-open-signin', () => {
  try {
    bedreadyLinkArmedAt = Date.now(); // arm: the next bedready:// link is user-initiated and expected
    bedreadyLinkNonce = crypto.randomBytes(16).toString('hex'); // bind the handshake to this click
    const url = makerrunLibrary.signInUrl() + '?state=' + encodeURIComponent(bedreadyLinkNonce);
    // outbound-exempt: browser — hands the address to the person's own browser
    require('electron').shell.openExternal(url);
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// ── MakerRun catalogue (Bed Ready only) — browse the public makerrun.com catalogue, download a design
// into the print-file library, and publish a library file as a new MakerRun listing. Browsing needs no
// account; download and publish run under the linked MakerRun account (lib/makerrun-v1 withToken).
//
// THE RENDERER NEVER NAMES A PATH. It names a print-file record (vaultId) and a filename; main resolves
// the file inside that record's own vault folder, by basename, and refuses anything that resolves
// outside it. Errors come back as {ok:false, error, code, retryAfter?, details?} — the code is what the
// panel branches on (mfa_required, age_required, relink, maintenance, invalid, rate_limited, …).
if (isBedReady) {
  const MRV1 = require('./lib/makerrun-v1');
  const mrCatalog = require('./lib/makerrun-catalog');
  const mrPublish = require('./lib/makerrun-publish');
  const { BASE: MAKERRUN_BASE } = require('./lib/makerrun');
  const mrUser = () => app.getPath('userData');

  /** A plain file inside one record's vault folder ({full, size}), or null. Symlinks are refused and
   *  containment is checked on real paths — see mrPublish.resolveVaultFile. */
  const mrVaultFile = (vaultId, filename) =>
    (vaultId ? mrPublish.resolveVaultFile(printLibItemDir(vaultId), filename) : null);

  ipcMain.handle('hub:makerrun-browse', async (_e, opts = {}) => {
    try { return { ok: true, ...(await mrCatalog.listDesigns(opts || {})) }; }
    catch (e) { return MRV1.toIpcError(e); }
  });

  ipcMain.handle('hub:makerrun-design', async (_e, { slug } = {}) => {
    try { return { ok: true, ...(await mrCatalog.getDesign(slug)) }; }
    catch (e) { return MRV1.toIpcError(e); }
  });

  // Same shape back as hub:bedready-download-into-vault, so the renderer creates the record the same
  // way (importConvertedAsNew) whichever door the design came through.
  ipcMain.handle('hub:makerrun-download-into-vault', async (_e, { slug, filename, vaultId, title } = {}) => {
    try {
      if (!vaultId) return { ok: false, error: 'Missing library id.' };
      requirePrintLib();
      const dir = printLibItemDir(vaultId);
      fs.mkdirSync(dir, { recursive: true });
      const out = await MRV1.withToken(mrUser(), (token) =>
        mrCatalog.downloadDesignFile(token, { slug, filename, title: typeof title === 'string' ? title : '' }, dir));
      const stat = fs.statSync(out);
      return { ok: true, filename: path.basename(out), ext: path.extname(out).slice(1).toLowerCase() || '3mf', size: stat.size };
    } catch (e) { return MRV1.toIpcError(e); }
  });

  ipcMain.handle('hub:makerrun-publish-create', async (_e, input = {}) => {
    try {
      // Refuse locally before touching the account, so a form error never costs a token refresh.
      const { errors } = mrPublish.validateCreateInput(input);
      if (errors.length) return MRV1.toIpcError(MRV1.codedError('invalid', 'Some fields need attention.', { details: errors }));
      return { ok: true, ...(await MRV1.withToken(mrUser(), (token) => mrPublish.createDesign(token, input))) };
    } catch (e) { return MRV1.toIpcError(e); }
  });

  ipcMain.handle('hub:makerrun-publish-file', async (_e, { slug, vaultId, filename } = {}) => {
    try {
      // A model moved to cold storage leaves only its sidecar; bring it back first, as every other
      // read of a library file does. A bare name only — resolveVaultFile below re-checks it.
      if (vaultId && typeof filename === 'string' && filename && path.basename(filename) === filename) {
        const back = await printLibRehydrate(path.join(printLibItemDir(vaultId), filename));
        if (!back.ok) return { ok: false, error: back.error, code: 'missing' };
      }
      const vf = mrVaultFile(vaultId, filename);
      if (!vf) return { ok: false, error: 'That print file is missing from the library folder.', code: 'missing' };
      const full = vf.full;
      // Size and extension BEFORE reading: a 2 GB file is refused without being loaded into memory.
      const issue = mrPublish.checkModel(path.basename(full), vf.size);
      if (issue) return MRV1.toIpcError(MRV1.codedError('invalid', issue.message, { details: [issue] }));
      const bytes = await mrPublish.readVaultFile(full, mrPublish.MAX_MODEL_BYTES);
      return { ok: true, ...(await MRV1.withToken(mrUser(), (token) =>
        mrPublish.uploadModel(token, slug, { filename: path.basename(full), bytes }))) };
    } catch (e) { return MRV1.toIpcError(e); }
  });

  // One picture: the record's photo (sent as a data: URL — it lives in the store, not on disk) or its
  // thumbnail from the vault folder. Fitted to MakerRun's 2048px longest edge here, because MakerRun
  // refuses rather than resamples, and it promises to keep exactly what it is sent.
  ipcMain.handle('hub:makerrun-publish-images', async (_e, { slug, vaultId, dataUrl, useThumb, kind } = {}) => {
    try {
      let buf = null;
      if (typeof dataUrl === 'string' && dataUrl) {
        const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
        if (!m) return { ok: false, error: 'That photo is not a JPEG, PNG or WebP image.', code: 'invalid' };
        buf = Buffer.from(m[2], 'base64');
      } else if (useThumb) {
        for (const name of ['thumb.jpg', 'thumb.png', 'thumb.webp']) {
          const vf = mrVaultFile(vaultId, name);
          if (vf) { buf = await mrPublish.readVaultFile(vf.full, 64 * 1024 * 1024); break; }
        }
      }
      if (!buf || !buf.length) return { ok: false, error: 'This print file has no picture to upload.', code: 'missing' };
      if (buf.length > 64 * 1024 * 1024) return { ok: false, error: 'That image is too large to process.', code: 'invalid' };
      let out = buf;
      const fit = fitImageBuffer(buf, { maxEdge: 2048, budgetBytes: 14 * 1024 * 1024 });
      if (fit && fit.ok) out = fit.buffer;
      else if (!(fit && fit.reason === 'unreadable' && mrPublish.sniffImageType(buf) === 'image/webp')) {
        // nativeImage cannot always decode WebP; such a file goes as-is and MakerRun measures it.
        return { ok: false, error: 'That image could not be prepared for upload.', code: 'invalid' };
      }
      const type = mrPublish.sniffImageType(out);
      if (!type) return { ok: false, error: 'That photo is not a JPEG, PNG or WebP image.', code: 'invalid' };
      const ext = type === 'image/png' ? '.png' : type === 'image/webp' ? '.webp' : '.jpg';
      return { ok: true, ...(await MRV1.withToken(mrUser(), (token) =>
        mrPublish.uploadImages(token, slug, [{ filename: 'photo' + ext, bytes: out, type }], { kind: kind === 'print' ? 'print' : 'gallery' }))) };
    } catch (e) { return MRV1.toIpcError(e); }
  });

  // No timer: status is checked when the user asks, which keeps a closed panel from spending requests.
  ipcMain.handle('hub:makerrun-status', async (_e, { slug } = {}) => {
    try { return { ok: true, ...(await MRV1.withToken(mrUser(), (token) => mrPublish.getStatus(token, slug))) }; }
    catch (e) { return MRV1.toIpcError(e); }
  });

  // After a create whose answer was lost (timeout / dropped connection): did MakerRun create it anyway?
  // Looks for the user's own pending listing with this title from the last 15 minutes.
  ipcMain.handle('hub:makerrun-find-recent', async (_e, { title } = {}) => {
    try {
      const since = Date.now() - 15 * 60 * 1000;
      const hit = await MRV1.withToken(mrUser(), (token) => mrPublish.findRecentListing(token, title, since));
      return { ok: true, found: !!hit, ...(hit || {}) };
    } catch (e) { return MRV1.toIpcError(e); }
  });

  // Only reachable from an explicit "Delete half-created listing" button behind a confirm dialog.
  ipcMain.handle('hub:makerrun-delete', async (_e, { slug } = {}) => {
    try { return { ok: true, ...(await MRV1.withToken(mrUser(), (token) => mrPublish.deleteDesign(token, slug))) }; }
    catch (e) { return MRV1.toIpcError(e); }
  });

  // age_required: the website's /age page is the only place an account can confirm its age.
  ipcMain.handle('hub:makerrun-open-age', async () => {
    // outbound-exempt: browser — hands the address to the person's own browser
    try { await shell.openExternal(MAKERRUN_BASE + '/age'); return { ok: true }; }
    catch (e) { return MRV1.toIpcError(e); }
  });

  // A design's own page on makerrun.com — where its Buy button lives. Built from a validated slug, so
  // the renderer can only ever open a makerrun.com address through this.
  ipcMain.handle('hub:makerrun-open-page', async (_e, { slug } = {}) => {
    try {
      if (!mrCatalog.validSlug(slug)) return { ok: false, error: 'That is not a MakerRun design id.', code: 'bad_request' };
      // outbound-exempt: browser — hands the address to the person's own browser
      await shell.openExternal(MAKERRUN_BASE + '/designs/' + encodeURIComponent(slug));
      return { ok: true };
    } catch (e) { return MRV1.toIpcError(e); }
  });
}

// ── Orca filament installer (Bed Ready) — install OrcaSlicer profiles into any Orca-family slicer ──
ipcMain.handle('hub:orca-fila-slicers', () => {
  try { return { ok: true, slicers: orcaFila.targets() }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:orca-fila-manifest', async () => {
  try { return { ok: true, manifest: await orcaFila.fetchManifest() }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:orca-fila-install', async (_e, { item, slicerId, printerLabel } = {}) => {
  try {
    const r = await orcaFila.installProfile(item, { slicerId, printerLabel });
    return { ok: true, path: r.path, slicer: r.slicer, printer: r.printer };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:orca-fila-reveal', async (_e, { slicerId } = {}) => {
  try {
    const { shell } = require('electron');
    const dir = orcaFila.filamentDirFor(slicerId);
    if (!dir) return { ok: false, error: 'No slicer detected yet.' };
    require('fs').mkdirSync(dir, { recursive: true });
    // openPath resolves with an error STRING (not a rejection) when it can't open — surface it so the
    // renderer can tell the user instead of the click silently doing nothing.
    const err = await shell.openPath(dir);
    if (err) return { ok: false, error: err };
    return { ok: true, dir };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:orca-fila-installed', (_e, { slicerId } = {}) => {
  try { return { ok: true, names: orcaFila.installedFilamentNames(slicerId) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// Calibration → tuned OrcaSlicer filament profile (Bed Ready). Targets = detected slicers with their
// printers + the user's own filament presets (bases to tune from); save writes the tuned preset in.
ipcMain.handle('hub:calib-targets', () => {
  try { return { ok: true, targets: calibProfile.calibrationTargets() }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});
ipcMain.handle('hub:calib-save-profile', (_e, opts = {}) => {
  try { return calibProfile.saveCalibratedProfile(opts); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-review-summary', async (_e, { url, shopId } = {}) => {
  try { return { ok: true, summary: await cloudClient.getReviewSummary(url, shopId) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-list-reviews', async (_e, { url, shopId, token, limit } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, reviews: await cloudClient.listReviews(url, shopId, token, limit) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// WhatsApp delivery reports, read from the cloud the way the Mac reads them
// (WhatsAppReports.swift): whether the shop's hook is set up, then the reports
// after this device's place. The token resolves for the saved server only.
ipcMain.handle('hub:cloud-whatsapp-hook', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    const r = await cloudClient.getWhatsappHook(url, shopId, token);
    return { ok: r.status === 200, status: r.status, hook: r.hook };
  } catch (e) { return { ok: false, status: 0, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-whatsapp-statuses', async (_e, { url, shopId, token, since } = {}) => {
  try {
    token = cloudToken(token, url);
    const r = await cloudClient.listWhatsappStatuses(url, shopId, token, since);
    return { ok: r.status === 200, status: r.status, items: r.items, nextSince: r.nextSince };
  } catch (e) { return { ok: false, status: 0, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-delete-review', async (_e, { url, shopId, token, reviewId } = {}) => {
  try {
    token = cloudToken(token, url);
    await cloudClient.deleteReview(url, shopId, token, reviewId);
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-request-reset', async (_e, { url, email } = {}) => {
  try { return { ok: true, ...(await cloudClient.requestReset(url, { email })) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-reset-password', async (_e, { url, email, code, newPassword } = {}) => {
  try { return { ok: true, ...(await cloudClient.resetPassword(url, { email, code, newPassword })) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// The verify steps act for the shop's Cloud account: owner-only under the staff
// lock, like Settings ▸ Khayt Cloud (PrinterPermission.mayUseShopCloud).
ipcMain.handle('hub:cloud-request-verify', async (_e, { url, email } = {}) => {
  if (!PrinterPermission.mayUseShopCloud(bookForPrivacyCheck())) return { ok: false, error: 'not_permitted' };
  try { return { ok: true, ...(await cloudClient.requestVerify(url, { email })) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-verify-email', async (_e, { url, email, code } = {}) => {
  if (!PrinterPermission.mayUseShopCloud(bookForPrivacyCheck())) return { ok: false, error: 'not_permitted' };
  try { return { ok: true, ...(await cloudClient.verifyEmail(url, { email, code })) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// Customer portal: publish/unpublish an owner-curated (plaintext) item; list actions.
ipcMain.handle('hub:cloud-publish', async (_e, { url, shopId, token, pubToken, kind, payload, customerEmail, intakeId, due } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.publishPortal(url, shopId, token, pubToken, kind, payload, customerEmail, intakeId, due)) };
  } catch (e) {
    const out = { ok: false, error: String(e && e.message || e) };
    if (e && Number.isInteger(e.status)) out.status = e.status;
    return out;
  }
});

ipcMain.handle('hub:cloud-unpublish', async (_e, { url, shopId, token, pubToken } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.unpublishPortal(url, shopId, token, pubToken)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-published-list', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, items: await cloudClient.listPublished(url, shopId, token) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-intake-list', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, items: await cloudClient.listIntake(url, shopId, token) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// One computer takes a request before importing it (lib/cloud-client.js claimIntake).
ipcMain.handle('hub:cloud-intake-claim', async (_e, { url, shopId, token, id, device } = {}) => {
  try {
    token = cloudToken(token, url);
    return await cloudClient.claimIntake(url, shopId, token, id, device);
  } catch (e) { return { ok: false, reason: 'error', error: String(e && e.message || e) }; }
});
ipcMain.handle('hub:cloud-intake-release', async (_e, { url, shopId, token, id, device } = {}) => {
  try {
    token = cloudToken(token, url);
    return await cloudClient.releaseIntakeClaim(url, shopId, token, id, device);
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-intake-delete', async (_e, { url, shopId, token, id, fileLevel } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.deleteIntake(url, shopId, token, id, fileLevel === 4 ? 4 : 3)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// A quote-form request's model file, saved as the quote's attached file BEFORE
// the request is deleted — deleting the request deletes the file on the server.
// `{ ok: true, gone: true }` only when the server says the file is past its 14
// days; every other failure is `ok: false` and the caller keeps the request.
ipcMain.handle('hub:cloud-intake-take-file', async (_e, { url, shopId, token, id, orderId, file } = {}) => {
  try {
    token = cloudToken(token, url);
    const r = await cloudClient.downloadIntakeFile(url, shopId, token, id, file || {});
    if (r.gone) return { ok: true, gone: true };
    const originalName = path.basename(String((file && file.name) || 'model')).slice(0, 200) || 'model';
    // A random tag keeps the files of one request apart (lib/safe-names.js intakeFileName), and
    // 'wx' refuses to write over any file already there: a clash is an error, never a lost model.
    const filename = safeNames.intakeFileName(orderId, originalName, Date.now(), crypto.randomBytes(4));
    await fs.promises.writeFile(path.join(orderFilesDir(), filename), r.bytes, { flag: 'wx' });
    return { ok: true, gone: false, attached: { filename, originalName, size: r.bytes.length } };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-storefront-stats', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, stats: await cloudClient.storefrontStats(url, shopId, token) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-portal-messages', async (_e, { url, shopId, token, authToken } = {}) => {
  try {
    authToken = cloudToken(authToken, url);
    return { ok: true, messages: await cloudClient.portalMessages(url, shopId, token, authToken) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-portal-reply', async (_e, { url, shopId, token, authToken, text } = {}) => {
  try {
    authToken = cloudToken(authToken, url);
    return { ok: true, ...(await cloudClient.portalReply(url, shopId, token, authToken, text)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-plans', async (_e, { url } = {}) => {
  try { return { ok: true, ...(await cloudClient.plans(url)) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-set-plan', async (_e, { url, shopId, token, plan } = {}) => {
  try {
    token = cloudToken(token, url);
    const r = await cloudClient.setPlan(url, shopId, token, String(plan || ''));
    return r.refused ? { ok: false, reason: r.reason, error: r.error } : { ok: true, ...r };
  } catch (e) { return { ok: false, reason: '', error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-digest', async (_e, { url, shopId, token, enabled } = {}) => {
  try {
    token = cloudToken(token, url);
    const d = typeof enabled === 'boolean'
      ? await cloudClient.setDigest(url, shopId, token, enabled)
      : await cloudClient.digest(url, shopId, token);
    return { ok: true, ...d };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-billing-me', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.billingMe(url, shopId, token)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// ── "Report a problem or idea…" (lib/beta-thanks.js; Figma 356:278) ──────────
// The helpers-list line for the sheet: { status, body }.
// Both act as the shop's Cloud account, so under the staff lock only a role with
// cloud/edit may (PrinterPermission.mayUseShopCloud). Anyone else is answered
// like a signed-out computer (401), and the sheet sends them to the web form.
ipcMain.handle('hub:beta-thanks-me', async (_e, { url, shopId, token } = {}) => {
  if (!PrinterPermission.mayUseShopCloud(bookForPrivacyCheck())) return { status: 401, body: { error: 'not_permitted' } };
  try { return await cloudClient.betaThanksMe(url, shopId, cloudToken(token, url)); }
  catch (e) { return { status: 0, body: null, error: String(e && e.message || e) }; }
});
// One report. The form is checked again here, by the same rule the sheet used,
// and only the fields that rule returns are sent; the app and its version are
// this process's own, not the window's word.
ipcMain.handle('hub:beta-thanks-report', async (_e, { url, shopId, token, form, needHandle, lang, shot } = {}) => {
  if (!PrinterPermission.mayUseShopCloud(bookForPrivacyCheck())) return { status: 401, body: { error: 'not_permitted' } };
  const BT = require('./lib/beta-thanks.js');
  const bytes = shot && shot.bytes ? Buffer.from(shot.bytes) : null;
  const checked = BT.check(Object.assign({}, form, { shot: bytes ? { type: shot.type, size: bytes.length } : null }), { needHandle: needHandle === true });
  if (!checked.ok) return { status: -1, body: { field: checked.field, code: checked.code } };
  const fields = Object.assign({ shopId: String(shopId || ''), app: isBedReady ? 'bedready' : 'desktop', version: BT.cleanVersion(app.getVersion()) }, checked.fields);
  if (lang === 'ar' || lang === 'en') fields.lang = lang;
  try { return await cloudClient.betaThanksReport(url, cloudToken(token, url), fields, bytes ? { bytes, type: shot.type } : null); }
  catch (e) { return { status: 0, body: null, error: String(e && e.message || e) }; }
});
// A picture of this window for the report: PNG, or JPEG when the PNG is past
// Cloud's 2 MiB. Nothing leaves the computer until the report is sent.
ipcMain.handle('hub:beta-thanks-capture', async (e) => {
  try {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return { ok: false };
    const img = await win.webContents.capturePage();
    const BT = require('./lib/beta-thanks.js');
    let bytes = img.toPNG();
    let type = 'image/png';
    for (const q of [85, 70, 55]) {
      if (bytes.length <= BT.SHOT_MAX) break;
      bytes = img.toJPEG(q); type = 'image/jpeg';
    }
    if (bytes.length > BT.SHOT_MAX) return { ok: false, code: 'shot_too_large' };
    const size = img.getSize();
    return { ok: true, bytes: new Uint8Array(bytes), type, width: size.width, height: size.height };
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});

// Store the (already-encrypted) keyset server-side so other devices can fetch it.
ipcMain.handle('hub:cloud-put-keyset', async (_e, { url, shopId, token, keyset } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.putKeyset(url, shopId, token, keyset)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-unlock', (_e, { url, shopId, token, keyset, passphrase } = {}) => {
  try {
    token = cloudToken(token, url);
    const dek = cloudClient.unlockWithPassphrase(String(passphrase || ''), keyset);
    startCloudSession(url, shopId, token, dek);
    return { ok: true };
  } catch (e) { networkSwitchSync.stop(); livePrinterPublisher.stop(); cloudPrinterRelay.stop(); cloudCameraUploader.shutdown(); cloudBackend = null; cloudDek = null; cloudSessionInfo = null; return { ok: false, error: 'Wrong passphrase or invalid keyset' }; }
});

/**
 * A forgotten sync passphrase (Dev Hub, Dec 6: the recovery key was shown once and nothing could use
 * it). The RECOVERY KEY opens the data key, a NEW passphrase wraps it again (lib/sync-crypto.js
 * recoverWithKey: the data key does not change, so the cloud copy stays readable, and the recovery
 * key keeps working), the new keyset goes to the server FIRST, and only then is the session opened.
 * A key that does not open it, or a server that does not take the new keyset, changes nothing.
 * → { ok, keyset } | { ok: false, error: 'wrong_key' | 'too_short' | 'not_saved' }.
 */
ipcMain.handle('hub:cloud-recover', async (_e, { url, shopId, token, keyset, recoveryKey, newPassphrase } = {}) => {
  // Re-wrapped from the SERVER's keyset, not this computer's copy (another computer may have added a
  // slot, an organisation's), and written back only if it has not changed since it was read: If-Match
  // with the version the GET gave (#3080 review). A 412 is read again and re-wrapped, once. A server
  // that gives no version is written as before. → { ok, keyset } | { ok: false, error }:
  // 'wrong_key' | 'too_short' | 'no_recovery' | 'owner_only' | 'changed' | 'not_saved'.
  try { token = cloudToken(token, url); } catch (e) { return { ok: false, error: 'not_saved' }; }
  for (let attempt = 0; attempt < 2; attempt++) {
    let got;
    try { got = await cloudClient.getKeysetVersioned(url, shopId, token); }
    catch (e) { return { ok: false, error: e && e.status === 403 ? 'owner_only' : 'not_saved' }; }
    let next;
    try {
      next = cloudClient.recoverWithKey(got.keyset || keyset, String(recoveryKey || ''), String(newPassphrase || ''));
    } catch (e) {
      if (e && e.code === 'no_recovery') return { ok: false, error: 'no_recovery' };
      return { ok: false, error: /too short/.test(String(e && e.message)) ? 'too_short' : 'wrong_key' };
    }
    try {
      await cloudClient.putKeyset(url, shopId, token, next.keyset, { ifMatch: got.version });
    } catch (e) {
      if (e && e.status === 412 && attempt === 0) continue;          // changed meanwhile: read it again
      if (e && e.status === 412) return { ok: false, error: 'changed' };
      if (e && e.status === 403) return { ok: false, error: 'owner_only' };
      return { ok: false, error: 'not_saved' };
    }
    try {
      startCloudSession(url, shopId, token, next.dek);
    } catch (e) { return { ok: false, error: 'not_saved' }; }
    return { ok: true, keyset: next.keyset };
  }
  return { ok: false, error: 'changed' };
});

/** The key this computer makes customer codes with (lib/customer-code.js): beside the cloud cache, sealed. */
const customerCodes = (() => {
  const file = () => path.join(ensureDir('cloud-cache'), 'customer-key.json');
  return require('./lib/customer-code').createCustomerCodes({
    read: () => (fs.existsSync(file()) ? fs.readFileSync(file(), 'utf8') : null),
    write: (text) => writePrivateSync(fs, file(), text),
    remove: () => fs.rmSync(file(), { force: true }),
    seal: (text) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : null),
    unseal: (b) => safeStorage.decryptString(b),
  });
})();
// Answered at once, so a job gets its code in the same step that needs it: no save or merge comes between.
ipcMain.on('hub:customer-code', (e, q) => {
  let code = '';
  try { code = customerCodes.code(q && q.url, q && q.shopId, q && q.id); } catch (err) { console.error('hub:customer-code:', err && err.message); }
  e.returnValue = code;
});

/** Open this session's cloud backend with the data key (a passphrase or a recovery key opened it). */
function startCloudSession(url, shopId, token, dek) {
  cloudDek = dek;
  cloudSessionInfo = { url, shopId, token };
  try { customerCodes.open(url, shopId, dek); } catch (e) { console.error('customer key:', e && e.message); }
  cloudBackend = cloudClient.backendFor(url, shopId, token, dek, {
    // Warm launch: let this session start from the server view the last one
    // left behind, so the first pull asks for a slice instead of the base and
    // the whole chain. docs/KHAYT-CLOUD-DELTA-SYNC.md §7.
    cacheDir: ensureDir('cloud-cache'),
    // The highest revision this device has seen per cloud and shop, so a
    // cloud that goes backwards is refused (lib/cloud-revision-memory.js).
    revisionFile: path.join(ensureDir('cloud-cache'), 'highest-revisions.json'),
    // The store as it is ON DISK, which is what the cached view was last
    // reconciled against. Unsaved renderer edits only make local NEWER than
    // disk, and the check refuses on local being OLDER — so reading the file
    // here errs toward a cold pull, never toward adopting a view it should not.
    getLocalSnapshot: () => {
      try { return recoverStoreRaw(MAX_STORE_BYTES).data || null; } catch (e) { return null; }
    },
  });
  // This computer's printers, to the phone away from the shop (a new unlock
  // forgets what the last session learned, a 401 included).
  cloudCameraUploader.shutdown();
  cloudCameraUploader.start();
  cloudPrinterRelay.stop();
  cloudPrinterRelay.start();
  livePrinterPublisher.stop();
  livePrinterPublisher.start();
  // The key exists now: hear the switch at once, then every 15 minutes.
  networkSwitchSync.start();
}

/* ── Organisations (multi-shop) ───────────────────────────────────────────────
 *
 * One org key opens every branch, so the owner unlocks once. See
 * docs/KHAYT-3.0-ORG-DATA-KEY.md.
 *
 * The Org Data Key is held for the session, exactly like a shop DEK: never
 * written to disk, gone when the app closes. Branch backends are built LAZILY —
 * on the first call that names a branch, not all at once on unlock. A branch
 * that is unreachable, or whose keyset is missing, then fails only the work that
 * touched it, instead of failing the unlock and taking every other branch with
 * it. It also matches how the sync loop already works: one shop at a time.
 */
let orgKey = null;                  // Buffer | null — the session's ODK
let orgId = null;                   // which org it belongs to

/** Drop every org-derived secret. Called on lock and on leaving an org. */
function clearOrgSession() {
  orgKey = null;
  orgId = null;
}

ipcMain.handle('hub:org-create-keyset', (_e, passphrase) => {
  try {
    const { orgKeyset, orgKey: key, recoveryKey } = cloudClient.createOrgKeyset(String(passphrase || ''));
    // Hold the key for this session so the caller can enrol branches straight
    // away without a second scrypt pass; the recovery key is shown once and
    // never stored.
    orgKey = key;
    orgId = orgKeyset.orgId;
    return { ok: true, orgKeyset, recoveryKey };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:org-unlock', (_e, { orgKeyset, passphrase, recoveryKey } = {}) => {
  try {
    orgKey = recoveryKey
      ? cloudClient.unlockOrgWithRecovery(String(recoveryKey), orgKeyset)
      : cloudClient.unlockOrgWithPassphrase(String(passphrase || ''), orgKeyset);
    orgId = orgKeyset && orgKeyset.orgId;
    return { ok: true, orgId };
  } catch (e) {
    clearOrgSession();
    return { ok: false, error: recoveryKey ? 'Wrong recovery key for this organisation' : 'Wrong organisation passphrase' };
  }
});

ipcMain.handle('hub:org-status', () => ({ unlocked: !!orgKey, orgId }));
ipcMain.handle('hub:org-lock', () => { clearOrgSession(); return { ok: true }; });

/** Add this shop's DEK to the org, so the org key opens it too. */
ipcMain.handle('hub:org-enrol-shop', (_e, { keyset, passphrase } = {}) => {
  try {
    if (!orgKey) return { ok: false, error: 'locked' };
    const dek = cloudClient.unlockWithPassphrase(String(passphrase || ''), keyset);
    return { ok: true, keyset: cloudClient.joinOrg(keyset, dek, orgKey, orgId) };
  } catch (e) { return { ok: false, error: 'Wrong passphrase or invalid keyset' }; }
});

/** Remove the org's way into this shop. Its own passphrase still opens it. */
ipcMain.handle('hub:org-remove-shop', (_e, { keyset } = {}) => {
  try { return { ok: true, keyset: cloudClient.leaveOrg(keyset) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:org-change-passphrase', (_e, { orgKeyset, currentPassphrase, newPassphrase } = {}) => {
  try {
    const rotated = cloudClient.changeOrgPassphrase(orgKeyset, String(currentPassphrase || ''), String(newPassphrase || ''));
    // The ODK itself does not change, so every branch's wrappedByOrg stays valid
    // and nothing is re-encrypted — the session key is still the right one.
    return { ok: true, orgKeyset: rotated };
  } catch (e) { return { ok: false, error: 'Wrong organisation passphrase' }; }
});

/**
 * The organisation overview: what is happening at every branch.
 *
 * One call, because the interesting failures are per branch and the caller wants
 * them side by side. Each branch is fetched and opened on its own — a branch that
 * has never pushed, or whose keyset is missing, or which this org key cannot open,
 * reports against ITSELF and the rest still come back. That is what the lazy
 * design was for; doing it all-or-nothing would let one bad branch blank the
 * screen.
 *
 * Only the SUMMARY crosses back. A branch store can be megabytes and the overview
 * needs a handful of counts; see lib/branch-summary.js for what is deliberately
 * not counted (money, and anything needing a calendar day).
 */
// `today` is the READER's calendar day, passed in rather than computed here:
// branches may sit in other timezones, and the day that decides what is late is
// the day of the person looking at the screen. Omitted → no late counts at all.
ipcMain.handle('hub:org-overview', async (_e, { url, shopId, token, today } = {}) => {
  if (!orgKey) return { ok: false, error: 'locked' };
  try {
    token = cloudToken(token, url);
    const members = await cloudClient.getOrgKeysets(url, shopId, token);
    const branches = [];
    for (const m of members) {
      const row = { shopId: m.shopId, isSelf: m.shopId === shopId };
      try {
        if (!m.keyset) throw new Error('this branch has not finished setting up sync');
        const dek = cloudClient.unlockWithOrg(orgKey, orgId, m.keyset);
        const blob = await cloudClient.getBranchStore(url, shopId, token, m.shopId);
        if (!blob) { row.empty = true; branches.push(row); continue; }
        row.rev = blob.rev;
        // decryptBranchStore, not decryptStore: a branch may hold a delta chain
        // on top of its base, and summarising the base alone would report figures
        // missing its newest orders with nothing saying so.
        row.summary = summarizeBranch(cloudClient.decryptBranchStore(blob, dek), { today });
      } catch (e) {
        row.error = String(e && e.message || e);
      }
      branches.push(row);
    }
    return { ok: true, branches, total: totalBranches(branches.map((b) => b.summary)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

/* Org membership on the server — the wrapped org keyset and which branches are in. */
ipcMain.handle('hub:org-get', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, org: await cloudClient.getOrg(url, shopId, token) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:org-put', async (_e, { url, shopId, token, orgId: id, keyset } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.putOrg(url, shopId, token, id, keyset)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:org-leave', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    const r = await cloudClient.leaveOrgRemote(url, shopId, token);
    clearOrgSession();
    return { ok: true, ...r };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:org-invite', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.createOrgInvite(url, shopId, token)) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:org-join', async (_e, { url, shopId, token, code } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, ...(await cloudClient.joinOrgRemote(url, shopId, token, String(code || '').trim())) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:org-members', async (_e, { url, shopId, token } = {}) => {
  try {
    token = cloudToken(token, url);
    return { ok: true, members: await cloudClient.listOrgMembers(url, shopId, token) };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

/**
 * Signed in again after Khayt Cloud refused this device's token (401; a password reset replaces it,
 * khayt-cloud #256). The session keeps its data key: the backend is rebuilt with the NEW token, the
 * same shop and the same key, so the person is not asked for the sync passphrase again, and the live
 * printers and the network switch pick the new token up. The window has already checked the shop is
 * the same one. → { ok } | { ok: false, error: 'locked' } (no key in this session: unlock instead).
 */
ipcMain.handle('hub:cloud-retoken', (_e, { url, shopId, token } = {}) => {
  if (!cloudDek || !cloudSessionInfo) return { ok: false, error: 'locked' };
  if (String(shopId || '') !== String(cloudSessionInfo.shopId) || String(url || '') !== String(cloudSessionInfo.url)) {
    return { ok: false, error: 'different_shop' };
  }
  try {
    const dek = cloudDek;
    token = cloudToken(token, url);
    cloudSessionInfo = { url, shopId, token };
    cloudBackend = cloudClient.backendFor(url, shopId, token, dek, {
      // The same options as hub:cloud-unlock (fold into one helper once #3080's startCloudSession lands).
      cacheDir: ensureDir('cloud-cache'),
      revisionFile: path.join(ensureDir('cloud-cache'), 'highest-revisions.json'),
      getLocalSnapshot: () => {
        try { return recoverStoreRaw(MAX_STORE_BYTES).data || null; } catch (e) { return null; }
      },
    });
    cloudCameraUploader.shutdown();
    cloudCameraUploader.start();
    cloudPrinterRelay.stop();
    cloudPrinterRelay.start();
    livePrinterPublisher.stop();
    livePrinterPublisher.start();
    networkSwitchSync.start();
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-lock', () => { networkSwitchSync.stop(); livePrinterPublisher.stop(); cloudPrinterRelay.stop(); cloudCameraUploader.shutdown(); cloudBackend = null; cloudDek = null; cloudSessionInfo = null; clearOrgSession(); customerCodes.forget(); return { ok: true }; });
// The push right after "make no internet calls" is turned on still goes out,
// once, so other computers and the phone hear about it (design §1.4).
ipcMain.handle('hub:cloud-push', async (_e, snapshot) => {
  if (!cloudBackend) return { ok: false, error: 'locked' };
  try { return { ok: true, ...(await outboundGate.lastPush(() => cloudBackend.push(snapshot))) }; }
  catch (e) {
    return { ok: false, error: String(e && e.message || e), status: (e && e.status) || null,
      reason: (e && e.reason) || null, deleteAfter: (e && e.deleteAfter) || null };
  }
});

// What a cloud merge took from this book (lib/sync.js lossesFromConflicts), kept as named losses in
// sync-conflicts/ beside the book, one sealed file per merge, as the Mac keeps them (lib/sync-losses.js).
ipcMain.handle('hub:sync-keep-losses', async (_e, losses) => {
  // The whole body sealed with the OS keychain key (safeStorage), not encryptForDisk, which seals
  // only the store's secret fields (#3071 review). Without a keychain: private (0600) and marked so.
  return require('./lib/sync-losses').keepLosses(ensureDir('sync-conflicts'), losses, {
    fs, path, writePrivateSync,
    seal: (s) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(s) : null),
  });
});

// The window has SAVED the book a pull was merged into: the pulled view may be kept on disk now
// (lib/cloud-backend.js commitView, #3071 review a).
ipcMain.handle('hub:cloud-commit-view', (_e, pullId) => {
  if (!cloudBackend || typeof cloudBackend.commitView !== 'function') return { ok: false };
  try { return { ok: true, kept: cloudBackend.commitView(pullId) }; } catch (e) { return { ok: false }; }
});
// The book did not take that pull (a cancelled Restore, a failed save): forget it (discardPull).
ipcMain.handle('hub:cloud-discard-pull', (_e, pullId) => {
  if (!cloudBackend || typeof cloudBackend.discardPull !== 'function') return { ok: false };
  try { return { ok: true, discarded: cloudBackend.discardPull(pullId) }; } catch (e) { return { ok: false }; }
});

ipcMain.handle('hub:cloud-pull', async () => {
  if (!cloudBackend) return { ok: false, error: 'locked' };
  try {
    const got = await outboundGate.lastPull(() => cloudBackend.pull());
    if (got && got.store) PrinterPermission.notePulled(pulledPeople, got.store);
    return { ok: true, ...got };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e), status: (e && e.status) || null,
      code: (e && e.code) || null, seen: (e && e.seen) ?? null, got: (e && e.got) ?? null,
      reason: (e && e.reason) || null, deleteAfter: (e && e.deleteAfter) || null };
  }
});
// The shop restored its cloud on purpose: trust the older copy the last pull
// refused, so syncing can resume from it.
ipcMain.handle('hub:cloud-accept-rollback', () => {
  if (!cloudBackend) return { ok: false, error: 'locked' };
  return { ok: !!cloudBackend.acceptRollback() };
});

/**
 * A restore or import has replaced local state — make the next sync cold.
 *
 * The restore path is renderer-side: this process only reads and decrypts the
 * file, and `applyStoreFromSnapshot` does the replacing. So the backend cannot
 * notice on its own that local just moved BACKWARDS, and its retained view then
 * claims the server holds records local no longer has at those revs — the one
 * direction that pushes older data over newer, on every device.
 * docs/KHAYT-CLOUD-DELTA-SYNC.md §7.
 *
 * Locked is not an error: with no backend there is no in-memory claim to drop,
 * and the cache on disk is checked against the restored store by
 * `viewSafeForLocal` at the next unlock, which is what that guard is for.
 */
ipcMain.handle('hub:cloud-forget-view', () => {
  if (!cloudBackend) return { ok: true, forgotten: false };
  try { cloudBackend.forgetServerView(); return { ok: true, forgotten: true }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// Cloud snapshot history (cross-device restore). list returns metadata only;
// get decrypts the chosen version with the session DEK held in cloudBackend.
ipcMain.handle('hub:cloud-snapshots-list', async () => {
  if (!cloudBackend) return { ok: false, error: 'locked' };
  try { return { ok: true, snapshots: await cloudBackend.listSnapshots() }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

ipcMain.handle('hub:cloud-snapshot-get', async (_e, { id } = {}) => {
  if (!cloudBackend) return { ok: false, error: 'locked' };
  try {
    const snap = await cloudBackend.getSnapshot(id);
    if (!snap) return { ok: false, error: 'Snapshot not found' };
    return { ok: true, ...snap };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// ── Connectors (plugins v1) ─────────────────────────────────────────────
// The window decides when a connector runs; whether, where and with which
// secret is decided here (lib/main/plugin-send.js). The entry is read from
// DISK — its secrets are in the clear only here — and the window's records
// are the ones it shows, which may be newer than the last save.
// Connectors reach shops on the same day on every device, with the published
// /privacy text (Turki, Nov 8). Until then they are switched off here, and
// only a developer launching with KHAYT_CONNECTORS=1 sees them. Off means the
// window shows nothing and these handlers refuse, whatever the window asks.
const CONNECTORS_ON = process.env.KHAYT_CONNECTORS === '1';
ipcMain.handle('hub:plugins-enabled', () => CONNECTORS_ON);
ipcMain.handle('hub:plugin-check', async (_e, manifest) => {
  if (!CONNECTORS_ON) return { ok: false, error: 'off' };
  try { return pluginSend.checkInstall(manifest); }
  catch (e) { return { ok: false, error: 'invalid' }; }
});
// Which installed connectors are reviewed, by id. The window shows the state;
// it is never stored, so a book edited elsewhere cannot claim it.
ipcMain.handle('hub:plugin-reviewed', async (_e, manifests) => {
  const out = {};
  if (!CONNECTORS_ON) return out;
  for (const m of (Array.isArray(manifests) ? manifests : []).slice(0, 100)) {
    if (m && typeof m.id === 'string') out[m.id] = !!pluginSend.reviewedBy(m);
  }
  return out;
});
// THIS COMPUTER'S confirmation before a connector's first send (v1.1, gap 3): kept in userData,
// never the book, per SHOP and per connector (lib/plugin-manifest.js connectorShopKey), keeping
// the grant it said yes to; it holds while the connector asks for no more (grantWithin), as on
// the Mac. The handlers decide with what is ON DISK (lib/main/connector-ipc.js), so nothing the
// window says can stand in for the shop's yes, and nothing leaves this computer until it has
// confirmed (Dev Hub (a)).
const ConnectorConfirmations = require('./lib/main/connector-confirmations');
const connectorConfirmations = ConnectorConfirmations.createConfirmations({
  file: path.join(app.getPath('userData'), 'connector-confirmations.json'),
});
const BOOK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const connectorIpc = require('./lib/main/connector-ipc').createConnectorIpc({
  on: CONNECTORS_ON,
  readDisk: () => readStoreDecryptedFromDisk(),
  updateStoreOnDisk: (mutate) => updateStoreOnDisk(mutate),
  confirmations: connectorConfirmations,
  pluginSend,
  isAllowedExternalUrl: (url) => isAllowedExternalUrl(url),
  // outbound-exempt: browser — hands the address to the person's own browser
  openExternal: (url) => shell.openExternal(url),
  newId: () => require('crypto').randomUUID(),
});

/** Which installed connectors this computer has confirmed: { [id]: true|false }. */
ipcMain.handle('hub:connector-confirmed', async () => connectorIpc.confirmed());
/** Send / Confirm on this computer: { id, grant } — the grant the sheet showed. */
ipcMain.handle('hub:connector-confirm', async (_e, req) => connectorIpc.confirm(req));
ipcMain.handle('hub:plugin-send', async (_e, req) => connectorIpc.send(req));

/**
 * The window REPLACED the book (an import, a restore it ran, a reset): the book on disk gets the
 * id that book came with when it has a valid one, else a fresh one, written by MAIN. A window
 * save never changes a valid id on disk (lib/store-io.js keepBookIdFromDisk), so this is the one
 * way it changes, and only when the book itself was replaced. Returns the id now on disk.
 *
 * Any valid UUID the window passes is taken, unchecked against the snapshot it came from (main
 * does not hold that snapshot). Under the connector threat model (lib/main/connector-ipc.js) the
 * window is trusted: one that is not could name another shop's id and inherit that shop's yeses
 * on this computer, but it could equally confirm any connector outright, so checking here would
 * close nothing. Main still decides every send from the disk.
 *
 * If the write fails, main CLEARS the id instead (the safe direction: the book's connectors ask
 * again), so a failed replace never leaves the previous shop's id on the new book.
 */
ipcMain.handle('hub:replace-book-id', async (_e, candidate) => {
  try {
    const id = typeof candidate === 'string' && BOOK_ID_RE.test(candidate) ? candidate.toLowerCase() : require('crypto').randomUUID();
    const next = await updateStoreOnDisk((cur) => {
      const st = (cur && cur.settings) || {};
      if (st.bookId === id) return cur;
      return { ...cur, settings: { ...st, bookId: id } };
    });
    return { ok: true, bookId: (next && next.settings && next.settings.bookId) || id };
  } catch (e) {
    let cleared = false;
    try {
      await updateStoreOnDisk((cur) => {
        const st = (cur && cur.settings) || {};
        if (st.bookId === undefined) return cur;
        const { bookId: _gone, ...rest } = st;
        return { ...cur, settings: rest };
      });
      cleared = true;
    } catch (_) { /* the window's save clears it too: it sends bookId null */ }
    return { ok: false, cleared, error: String((e && e.message) || e) };
  }
});

// ── Connector updates (lib/plugin-update.js, lib/main/connector-updates.js) ──
// `settings.connectorUpdates` is written here and nowhere else: a window save
// keeps the disk's (lib/store-io.js keepConnectorUpdatesFromDisk). The CHECK
// against the signed index on khaytapp.com is a second switch, off in every
// build until updates ship: KHAYT_CONNECTOR_UPDATES=1 on top of
// KHAYT_CONNECTORS=1. The shop's answers (Agree, Revert, the switch of a
// withdrawn connector) only act on state a check wrote, so they follow the
// connectors' own switch.
const CONNECTOR_UPDATES_ON = CONNECTORS_ON && process.env.KHAYT_CONNECTOR_UPDATES === '1';
const connectorUpdates = require('./lib/main/connector-updates');
const PluginInstallLinkMain = require('./lib/main/plugin-install-link');
async function connectorFetchBytes(url, maxBytes) {
  if (!/^https:\/\//.test(String(url))) throw new Error('https only');
  await outboundGate.gateFor('catalogues', url);
  // outbound: catalogues
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error('too large');
  return buf;
}
ipcMain.handle('hub:connector-updates-check', async () => {
  if (!CONNECTOR_UPDATES_ON) return { ok: false, refused: 'off' };
  try {
    const disk = readStoreDecryptedFromDisk();
    if (!disk || !disk.settings) return { ok: false, error: 'no store' };
    const U = require('./lib/plugin-update.js');
    const ctx = { platform: 'desktop', appVersion: app.getVersion(), schema: U.SCHEMA, nowMs: Date.now() };
    const prepared = await connectorUpdates.prepare(disk.settings, { fetchBytes: connectorFetchBytes, ctx });
    const dry = connectorUpdates.applyPrepared(disk.settings, prepared);
    if (!dry.ok || !dry.changed) return { ok: dry.ok, reason: dry.reason, changed: false, notes: dry.notes };
    // Applied again inside the write chain to the store as it is NOW, with the
    // manifests already verified above: an edit since the read is not lost.
    let out = dry;
    const next = await updateStoreOnDisk((cur) => {
      out = connectorUpdates.applyPrepared((cur && cur.settings) || {}, prepared);
      return out.changed ? { ...cur, settings: out.settings } : cur;
    });
    return { ok: true, changed: out.changed, notes: out.notes, ...connectorUpdates.forWindow(next.settings, STORE_SECRET_MASK) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});
ipcMain.handle('hub:connector-update', async (_e, req) => {
  if (!CONNECTORS_ON) return { ok: false, refused: 'off' };
  const r = req && typeof req === 'object' ? req : {};
  if (!['agree', 'revert', 'switch'].includes(r.op) || typeof r.id !== 'string') return { ok: false, error: 'invalid' };
  try {
    let applied = false;
    let reason = null;
    const next = await updateStoreOnDisk((cur) => {
      const got = connectorUpdates.applyOp(cur, { op: r.op, id: r.id, enabled: !!r.enabled });
      applied = got.ok;
      reason = got.reason || null;
      return got.store;
    });
    // A Revert to a withdrawn version is refused by the lib ('revoked'): the
    // window is handed the state so it can say why, and drop the button.
    if (!applied && reason === 'revoked') return { ok: false, reason, ...connectorUpdates.forWindow(next.settings, STORE_SECRET_MASK) };
    if (!applied) return { ok: false, error: 'nothing to apply' };
    return { ok: true, ...connectorUpdates.forWindow(next.settings, STORE_SECRET_MASK) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});

ipcMain.handle('hub:fire-webhook', async (event, { url, event: webhookEvent, payload, secret }) => {
  // https only, never a private/loopback address, and connected to the address
  // that was checked rather than one resolved again at connect time: the old
  // check-then-fetch let a rebinding name through. lib/webhook-send.js.
  if (!url || !url.startsWith('https://')) return { ok: false, error: 'Invalid URL — only https:// allowed' };
  try {
    // The order-event webhook comes through here too (deliverWebhook), and its
    // secret reaches the window masked — as does the shop's subscription
    // signing secret (`settings.webhooks.secret`), which a subscription with
    // none of its own signs with. Filled in from the store only for an address
    // the shop saved: the event webhook's, or one of its subscriptions'
    // (`webhookBus.signingSecretFor`). A secret the window typed passes through.
    if (!secret || isStoreSecretMasked(secret)) {
      const masked = !!secret;
      const disk = readStoreDecryptedFromDisk();
      const found = webhookBus.signingSecretFor(disk && disk.settings, url, SecretDestination.urlKey, STORE_SECRET_MASK);
      if (found.found) secret = found.secret;
      else if (masked) throw new Error('The saved secret belongs to a different address. Save the settings first, or enter the secret again.');
      else secret = '';
    }
    const body = JSON.stringify(webhookBus.buildWireBody(webhookEvent, payload));
    // V1 stays bare hex, as this transport has always sent it; V2 and the
    // timestamp are added (see webhook-send.js).
    const headers = { 'Content-Type': 'application/json', 'X-Khayt-Event': webhookEvent,
      ...webhookSend.signatureHeaders(secret, body, Date.now()) };
    const r = await webhookSend.postPinned(url, { headers, body, timeoutMs: 10000 });
    if (r.error) return { ok: false, status: r.status, error: r.error };
    return { ok: r.ok, status: r.status };
  } catch(e) { return { ok: false, error: String(e) }; }
});


/**
 * One ntfy push (ntfy.sh or a self-hosted server) — the Mac's `sendNtfy`.
 *
 * The window sends only WHAT happened ({ type, title, body }). Where it goes is
 * read here from the saved book (lib/alert-routes.js `ntfyRequest` builds it
 * from settings.ntfy), and the access token is opened here too, so a token is
 * only ever sent to the server the shop saved, never to an address a window
 * names. Self-hosted servers are often on the LAN, so http and private hosts
 * are allowed, as the Mac allows them; redirects are not followed.
 */
ipcMain.handle('hub:send-ntfy', async (_e, { type, title, body } = {}) => {
  let book = null;
  try { book = readStoreDecryptedFromDisk(); } catch (_) { book = null; }
  const s = (book && book.settings) || {};
  const req = require('./lib/alert-routes.js').ntfyRequest({ type, title, body }, s);
  if (!req) return { ok: false, error: 'ntfy is not set up: save a topic first' };
  const headers = { ...req.headers, 'Content-Type': 'text/plain; charset=utf-8' };
  const token = String((s.ntfy && s.ntfy.token) || '').trim();
  if (token) headers.Authorization = `Bearer ${token.replace(/[\r\n]/g, '')}`;
  // Header values are Latin-1 on the wire; a title in Arabic goes as RFC 2047.
  for (const k of ['Title']) {
    if (/[^\x20-\x7e]/.test(headers[k] || '')) headers[k] = `=?UTF-8?B?${Buffer.from(headers[k], 'utf8').toString('base64')}?=`;
  }
  const refusal = await outboundRefusal('messaging', req.url);   // a self-hosted ntfy on the LAN is lan
  if (refusal) return refusal;
  try {
    // outbound: messaging
    const res = await fetch(req.url, { method: 'POST', headers, body: req.body, redirect: 'manual', signal: AbortSignal.timeout(10000) });
    if (res.status >= 300 && res.status < 400) return { ok: false, error: 'The ntfy server redirected; check the address' };
    if (!res.ok) return { ok: false, status: res.status, error: res.status === 401 || res.status === 403 ? 'The ntfy server refused the access token' : `ntfy answered ${res.status}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
});

/** The chat-id rule, shared with both windows and the Mac app. */
function telegramChatId(value) {
  try {
    return require('./lib/telegram-message.js').chatId(value);
  } catch (e) {
    return null;
  }
}

ipcMain.handle('hub:send-telegram', async (_e, { botToken, chatId, message } = {}) => {
  botToken = resolveStoreSecret(botToken, d => d?.settings?.telegram?.botToken);
  if (!botToken || !chatId || !message) return { ok: false, error: 'Missing params' };
  if (!/^[0-9]+:[A-Za-z0-9_-]+$/.test(botToken)) return { ok: false, error: 'Invalid bot token format' };
  /* The chat id, by the shared rule — a numeric id or a public @username.
   *
   * This used to be `String(chatId).replace(/[^0-9@-]/g, '')`, which keeps the
   * @ and THROWS THE NAME AWAY: a shop that typed "@khaytshop" was sending to
   * "@", getting a 400 back, and being told nothing. Now a value Telegram
   * could not deliver to is refused here, with a reason the shop can act on. */
  const chatIdStr = telegramChatId(chatId);
  if (!chatIdStr) return { ok: false, error: 'Invalid chat id — use a numeric id or @username' };
  if (isBlockedHost('api.telegram.org')) return { ok: false, error: 'Host is blocked' };
  const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
  const body = JSON.stringify({ chat_id: chatIdStr, text: message.slice(0, 4096) });
  const refusal = await outboundRefusal('messaging', 'https://api.telegram.org/');
  if (refusal) return refusal;
  try {
    // outbound: messaging
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: AbortSignal.timeout(10000)
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

/* ============================================================
   Window
   ============================================================ */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: FLAVOR_NAME,
    icon: appIconPath(),
    backgroundColor: '#0f172a',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,       // explicit — guards against accidental removal via build config
      navigateOnDragDrop: false,
    }
  });

  /* Right-click. Electron ships no default context menu, so Chromium underlined
   * misspellings and there was no way to reach a correction — and no Cut, Copy
   * or Paste anywhere either, which on Windows and Linux is how people copy
   * text at all. */
  contextMenu.attach(mainWindow, { Menu }, (key, fallback) => menuStrings[key] || fallback);

  mainWindow.loadFile(path.join(__dirname, 'renderer', ENTRY_HTML));

  // Prevent same-frame navigation away from the local app file.
  // Without this, renderer JS could do location.href = 'https://evil.com' and retain
  // full access to the contextBridge-exposed hubAPI under a foreign origin.
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    if (!isAppIndexNavigation(navigationUrl)) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      try {
        const parsed = new URL(url);
        // outbound-exempt: browser — hands the address to the person's own browser
        if (!isBlockedHost(parsed.hostname)) shell.openExternal(url);
      } catch { /* invalid URL — deny */ }
    } else if (url.startsWith('mailto:')) {
      // outbound-exempt: browser — hands the address to the person's own browser
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
}

// Block navigation and new-window creation for any web contents spawned after startup.
app.on('web-contents-created', (_event, wc) => {
  wc.on('will-navigate', (event, navigationUrl) => {
    if (!isAppIndexNavigation(navigationUrl)) {
      event.preventDefault();
    }
  });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
});

// Help-menu destinations. Kept as named constants so the menu below reads as a
// list of places rather than a wall of URLs, and so a typo is in one place.
const appMenu = require('./lib/main/app-menu');
const KHAYT_SITE = 'https://khaytapp.com';
const BEDREADY_SITE = 'https://bedready.io';
const KHAYT_SUBREDDIT = 'https://www.reddit.com/r/khayt';
const KHAYT_DISCORD = 'https://discord.gg/A8nQYwUMqq';
const KHAYT_REPO = 'https://github.com/KhaytApp/Khayt';

/**
 * Open a Help-menu destination in the user's browser.
 *
 * Every caller passes a literal from the constants above, so this cannot
 * currently be handed anything hostile. The https check is here for the edit
 * that comes later: shell.openExternal will happily hand `file://` to the OS,
 * and a Help menu is an easy place for someone to wire up a local path without
 * thinking about it.
 */
function openHelpLink(url) {
  const target = String(url || '');
  if (!/^https:\/\//i.test(target)) {
    console.error('refusing to open a non-https help link:', target);
    return;
  }
  // outbound-exempt: browser — hands the address to the person's own browser
  shell.openExternal(target).catch((e) => console.error('help link failed:', e));
}

/**
 * A menu item that asks the renderer to do what one of its own buttons does —
 * so the command has one implementation, in the window, and the menu is only a
 * second way to reach it.
 */
function sendMenuCommand(cmd) {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  if (!win || win.isDestroyed()) return;
  win.webContents.send('hub:menu-command', cmd);
}

function buildMenu() {
  const template = appMenu.menuTemplate({
    isMac: process.platform === 'darwin',
    isPackaged: app.isPackaged,
    isBedReady,
    flavorName: FLAVOR_NAME,
    links: { site: isBedReady ? BEDREADY_SITE : KHAYT_SITE, subreddit: KHAYT_SUBREDDIT, discord: KHAYT_DISCORD, repo: KHAYT_REPO },
    openHelpLink,
    sendMenuCommand,
    t: (key, fallback) => menuStrings[key] || fallback,
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ── MakerRun deep-link sign-in (bedready://auth#access_token=…&refresh_token=…) ────────────────────────
// Single-instance so a protocol activation (Windows/Linux relaunch) forwards its argv to the running app
// instead of opening a second window; macOS delivers the URL via 'open-url'. Also gives Khayt one instance
// (one data store), which is the desired behaviour for a business app.
const makerrunAccount = require('./lib/makerrun-account');
const PluginInstallLink = require('./lib/plugin-install-link');
if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}
// Only the Bed Ready flavor owns the bedready:// scheme — Khayt has no MakerRun-account UI and must
// not claim the scheme (it would cold-launch Khayt and write a token file it can't use).
// Khayt claims khayt:// (the directory's "Install in Khayt" link) on Windows and Linux, packaged
// only; Bed Ready never does, and on macOS the scheme is the native Mac app's
// (lib/plugin-install-link.js protocolSchemes).
for (const scheme of PluginInstallLink.protocolSchemes({ isBedReady, isPackaged: app.isPackaged, platform: process.platform })) {
  try { app.setAsDefaultProtocolClient(scheme); } catch { /* unpackaged/dev — fine */ }
}

function handleBedreadyLink(url) {
  if (!isBedReady) return; // defence in depth — never link a MakerRun account on the Khayt flavor
  if (!url || String(url).indexOf('bedready://') !== 0) return;
  // Login-CSRF defence: accept only a link the app itself initiated within the arm window. A drive-by
  // bedready://auth#refresh_token=… fired by a random web page finds the app un-armed → ignored, so it
  // can't silently re-link the app to an attacker's account (session fixation).
  if (!bedreadyLinkArmedAt || Date.now() - bedreadyLinkArmedAt > BEDREADY_LINK_ARM_WINDOW_MS) return;
  bedreadyLinkArmedAt = 0; // single-use
  const tokens = makerrunAccount.parseDeepLink(url);
  if (!tokens) return;
  // Nonce check (defence-in-depth over the arm window): the link MUST carry a `state` equal to the nonce
  // we minted when we opened this sign-in (the website always echoes it). This closes the login-CSRF
  // residual where a state-less link was accepted on the arm window alone. Timing-safe compare avoids
  // leaking the nonce via response timing.
  const expected = bedreadyLinkNonce;
  bedreadyLinkNonce = ''; // single-use regardless of outcome
  if (!tokens.state || !expected) return;
  const a = Buffer.from(tokens.state);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return;
  if (makerrunAccount.link(app.getPath('userData'), tokens)) {
    const win = mainWindow || BrowserWindow.getAllWindows()[0];
    if (win) { try { if (win.isMinimized()) win.restore(); win.focus(); win.webContents.send('bedready-linked'); } catch { /* window gone */ } }
  }
}
const isBedreadyLink = (a) => typeof a === 'string' && a.indexOf('bedready://') === 0;
let pendingBedreadyLink = process.argv.find(isBedreadyLink) || null; // cold-start (Windows/Linux) via argv

// ── khayt://plugin/install?id=…&version=… ("Install in Khayt", Mac #2622) ──
// The link names a connector; it installs nothing. Main keeps the last one
// handed to the app and pings the window; the window asks for it
// (hub:plugin-install-link-take) once its book is loaded, and main decides
// there — the gate first, then Khayt's own signed index and a manifest Khayt
// signed (lib/main/plugin-install-link.js). The window gets the manifest for
// the same consent sheet as a hand install, or the reason it may not.
let pendingInstallLink = isBedReady ? null : (process.argv.map(PluginInstallLink.parse).find(Boolean) || null);
function receiveKhaytUrl(url) {
  if (isBedReady) return; // Bed Ready never follows khayt:// links
  const link = PluginInstallLink.parse(url);
  if (!link) return;      // not exactly the shape: not a link at all
  pendingInstallLink = link;
  if (mainWindow && !mainWindow.isDestroyed()) { try { mainWindow.webContents.send('plugin-install-link'); } catch { /* window gone */ } }
}

app.on('second-instance', (_e, argv) => {
  const win = mainWindow || BrowserWindow.getAllWindows()[0];
  if (win) { try { if (win.isMinimized()) win.restore(); win.focus(); } catch { /* window gone */ } }
  const link = (argv || []).find(isBedreadyLink);
  if (link) handleBedreadyLink(link);
  const khaytLink = (argv || []).find(PluginInstallLink.isKhaytUrl);
  if (khaytLink) receiveKhaytUrl(khaytLink);
});
app.on('open-url', (event, url) => { // macOS
  event.preventDefault();
  if (PluginInstallLink.isKhaytUrl(url)) { receiveKhaytUrl(url); return; }
  if (mainWindow) handleBedreadyLink(url); else pendingBedreadyLink = url;
});
ipcMain.handle('hub:plugin-install-link-take', async () => {
  const link = pendingInstallLink;
  pendingInstallLink = null;
  if (!link) return { none: true };
  const refused = (refusal) => ({ ok: false, refusal, id: link.id, version: link.version });
  try {
    if (!lanServerStore || !lanServerStore.settings) syncLanServerStoreFromDisk();
    const canWrite = !(typeof _diskStoreVersion === 'number' && _diskStoreVersion > STORE_VERSION);
    const no = PluginInstallLinkMain.gate({ connectorsOn: CONNECTORS_ON, fetchOn: CONNECTOR_UPDATES_ON, store: lanServerStore, canWrite });
    if (no) return refused(no);
    const U = require('./lib/plugin-update.js');
    const r = await PluginInstallLinkMain.offer(link, {
      fetchBytes: connectorFetchBytes,
      nowMs: Date.now(),
      lastSerial: U.lastSerial(lanServerStore.settings),
      platform: 'desktop', appVersion: app.getVersion(), schema: U.SCHEMA,
    });
    return r.ok ? { ok: true, id: link.id, version: link.version, manifest: r.manifest } : refused(r.refusal);
  } catch (_) {
    return refused('index');
  }
});


// --- Store ownership -------------------------------------------------------
//
// Khayt has always had exactly one writer and never said so. `requestSingleInstanceLock`
// keeps the renderer, the LAN handlers, the printer poll and the updater inside one
// process, and store-io's write chain serialises them; the invariant held because
// nothing else on the machine could open the file. The native Mac app can. This
// publishes who owns the book so the newcomer can stay out of the way.
//
// EVERY PATH HERE IS BEST-EFFORT ON PURPOSE. A lock that can stop a shop opening its
// own app is worse than the collision it guards against, so nothing below is allowed
// to throw into startup. Electron is the writer, and it takes ownership even when it
// finds a live foreign holder — today the only other holder is a reader, and refusing
// to launch on the strength of a file would be a far bigger failure than the one being
// prevented. The verdict is recorded so a later release can act on it.
const StoreLock = require('./lib/store-lock');
let _storeLockBeat = null;
let _storeLockMine = null;
// The lock's verdict at launch: 'held' when another live app (the native Mac)
// claimed the book first. Electron takes ownership anyway (above), but a
// repair the app makes on its own — not one the shop asked for — is written
// only when nobody else held the book (hub:store-owned, lib/part-ids.js).
let _storeLockVerdict = null;

/** Does this app own the book: it holds the lock and found nobody else
 *  holding it at launch? Unknown is "no", as on the Mac. */
ipcMain.handle('hub:store-owned', () => StoreLock.ownsBook(_storeLockMine, _storeLockVerdict));

const storeLockPath = () => path.join(app.getPath('userData'), StoreLock.LOCK_FILENAME);

function readStoreLockRecord() {
  try { return JSON.parse(fs.readFileSync(storeLockPath(), 'utf8')); } catch (_) { return null; }
}

/** Is that pid a running process? EPERM means it exists and is not ours. */
function pidIsAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (e) { return !!(e && e.code === 'EPERM'); }
}

function acquireStoreOwnership() {
  try {
    const os = require('os');
    const host = String(os.hostname() || '');
    const existing = readStoreLockRecord();
    const sameHost = existing && String(existing.host || '') === host;
    const alive = sameHost && Number(existing.pid) ? pidIsAlive(Number(existing.pid)) : null;
    const verdict = StoreLock.decide(existing, { pid: process.pid, host, now: Date.now(), alive });
    _storeLockVerdict = verdict.action;
    if (verdict.action === 'held') {
      console.warn('store lock:', StoreLock.describe({ ...verdict, selfHost: host })
        || 'another application claims this store; taking ownership anyway');
    }
    _storeLockMine = StoreLock.claim({ app: 'Khayt', pid: process.pid, host, now: Date.now() });
    fs.writeFileSync(storeLockPath(), JSON.stringify(_storeLockMine));
    // A heartbeat is what lets a lock left by a crash on ANOTHER machine be
    // broken later; on this one, liveness answers it and the beat is belt and braces.
    _storeLockBeat = setInterval(() => {
      try {
        _storeLockMine = StoreLock.beat(_storeLockMine, Date.now());
        fs.writeFileSync(storeLockPath(), JSON.stringify(_storeLockMine));
      } catch (_) { /* a lock we cannot refresh is not worth crashing over */ }
    }, StoreLock.HEARTBEAT_MS);
    if (_storeLockBeat.unref) _storeLockBeat.unref();
  } catch (e) {
    console.warn('store lock: could not take ownership —', (e && e.message) || e);
  }
}

/** Give it up on the way out. A crash skips this, and the next start sees a dead pid. */
function releaseStoreOwnership() {
  try { if (_storeLockBeat) clearInterval(_storeLockBeat); } catch (_) {}
  _storeLockBeat = null;
  try {
    const current = readStoreLockRecord();
    if (current && _storeLockMine && Number(current.pid) === Number(_storeLockMine.pid)
        && String(current.host || '') === String(_storeLockMine.host || '')) {
      fs.unlinkSync(storeLockPath());
    }
  } catch (_) { /* nothing left to release */ }
}

app.whenReady().then(() => {
  acquireStoreOwnership();
  completePendingFullWipe();
  applyDockIcon();
  buildMenu();
  createWindow();
  if (pendingBedreadyLink) { handleBedreadyLink(pendingBedreadyLink); pendingBedreadyLink = null; }
  migrateLegacyStatusPages().catch((e) => console.warn('status page migration:', e?.message || e));
  setupAutoUpdater(mainWindow);
  // Sends nothing without consent, and nothing at all while the server-side
  // ingest is dormant — it 404s, keeps the queue and waits. See the block above
  // TELEMETRY_QUEUE_FILE.
  startTelemetryFlush();
  startActiveCount();
  startLeadTimePublisher();

  const { session } = require('electron');

  // ── Content Security Policy ───────────────────────────────────────────────
  // Applied to every response served to the renderer. Tightens XSS impact:
  //   • script-src 'self'  — only scripts bundled with the app; no inline eval
  //   • connect-src 'self' + external APIs the app legitimately calls
  //   • object-src 'none'  — no Flash / plugin execution
  //   • base-uri 'none'    — prevents <base href="…"> attacks
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          [
            "default-src 'self'",
            "script-src 'self'",  // Renderer uses data-act delegation; exported LAN/survey HTML may use inline scripts outside this CSP
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",  // keep in sync with renderer/index.html meta CSP
            "img-src 'self' data: blob: https://*.supabase.co",  // *.supabase.co: MakerRun library cover thumbnails (Supabase storage) in the Bed Ready flavor
            "font-src 'self' data: https://fonts.gstatic.com",
            "connect-src 'self' https://api.telegram.org https://api.sendgrid.com https://api.mailgun.net https://api.tabby.ai https://api.tamara.co https://api.stripe.com",
            "media-src 'self' blob:",
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'none'",
          ].join('; ')
        ]
      }
    });
  });

  // Grant camera access so the filament label scanner can use getUserMedia({video}).
  // Microphone is intentionally NOT granted — the app never captures audio, so this
  // keeps the permission surface to exactly what the scanner needs.
  //
  // 'clipboard-sanitized-write' is what Chromium asks for on every
  // navigator.clipboard.writeText(). Without it that call rejects with
  // NotAllowedError, which silently killed all ~25 "Copy link" buttons in the
  // renderer — the storefront import/feed links, portal and quote URLs, the
  // colour hex picker, print plans. Reading the clipboard is still denied: the
  // app never pastes on the user's behalf, and clipboard-read is the half that
  // could exfiltrate whatever else the user has copied.
  // The camera (QR and spool scans) and the clipboard, for the app's own pages only; never the
  // microphone (lib/main/media-permission.js, desktop audit item 7). The CHECK handler answers the
  // same rule before a page may even see that a device exists.
  const MediaPermission = require('./lib/main/media-permission');
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    callback(MediaPermission.allowRequest(permission, details));
  });
  // Web Serial (item 103, a USB Marlin printer, read-only): the app window's top page only, and only the
  // port the shop picks on Khayt's own sheet; grants live in memory (lib/main/serial-permission.js).
  // Off unless Settings → Connected Printers → "USB printers (preview)" is on, read here from the book main
  // already holds: with the switch off main grants no port and asks no question. A port with no serial
  // number is one Electron grants for the session itself, out of main's reach; renderer/marlin-usb.js
  // refuses to open any port while the switch is off and forgets its port when it goes off.
  const SerialGate = require('./lib/main/serial-permission').createSerialGate({
    enabled: () => !!(lanServerStore && lanServerStore.settings && lanServerStore.settings.usbPrinters === true),
    appContents: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null),
    ask: (ports, nonce) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('serial:choose', ports, nonce); else throw new Error('no window'); },
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission, origin, details) => {
    const serialOk = SerialGate.check(webContents, permission, origin, details);
    if (serialOk !== null) return serialOk;
    return MediaPermission.allowCheck(permission, origin, details);
  });
  session.defaultSession.on('select-serial-port', (event, portList, webContents, callback) => SerialGate.select(event, portList, webContents, callback));
  session.defaultSession.setDevicePermissionHandler((details) => SerialGate.device(details));
  ipcMain.on('serial:chosen', (e, nonce, portId) => { SerialGate.answer(e.sender, nonce, portId, e.senderFrame); });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// ── Flush the renderer's debounced save before quitting ─────────────────────
// saveAll() debounces ~300ms. With no quit handshake, any edit made within that window
// of Cmd+Q or a window close was simply lost, and an in-flight write was killed
// mid-flight. flushSave() already existed in the renderer; nothing ever called it on
// quit. Bounded so a wedged renderer can never make the app unquittable.
let _flushedForQuit = false;
// Set as soon as a quit begins, and read by hub:save-store so the quit flush is
// never blocked behind a modal nobody can dismiss. Module-level, so it is
// initialised long before any IPC callback can run.
let _quittingNow = false;
app.on('before-quit', (e) => {
  _quittingNow = true;
  if (_flushedForQuit) return;
  const win = BrowserWindow.getAllWindows()[0];
  if (!win || win.webContents.isDestroyed()) { _flushedForQuit = true; return; }
  e.preventDefault();
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    _flushedForQuit = true;
    ipcMain.removeListener('hub:flush-save-done', finish);
    app.quit();
  };
  ipcMain.once('hub:flush-save-done', finish);
  try { win.webContents.send('hub:flush-save-request'); } catch (_) { return finish(); }
  // Quit anyway if the renderer doesn't answer — never trap the user in the app. 3s proved
  // too tight under load (a CI run quit before the write completed); 10s still bounds a
  // wedged renderer while leaving room for a large store to be serialised and fsynced.
  setTimeout(finish, 10_000);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
