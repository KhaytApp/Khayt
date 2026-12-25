/**
 * External integrations: email, webhooks, BNPL, LAN API, status pages, surveys,
 * Telegram, iCal, referral analytics, shipping links.
 */
/* ============================================================
   BNPL / Payment-link service catalog (23 global services)
   ============================================================ */
const BNPL_CATALOG = [
  // ── MENA ────────────────────────────────────────────────────────────────────
  { id:'tabby',       name:'Tabby',              regions:['SA','AE','KW','BH','EG','QA'], color:'#6c5ce7', hasApi:true,  dashUrl:'https://business.tabby.ai',                      desc:'Split into 4 payments, 0% interest · MENA' },
  { id:'tamara',      name:'Tamara',             regions:['SA','AE','KW'],               color:'#00b48a', hasApi:true,  dashUrl:'https://merchant.tamara.co',                      desc:'Pay in 2, 3 or 6 instalments · Gulf' },
  { id:'cashew',      name:'Cashew',             regions:['AE','KW','BH','QA'],          color:'#f59e0b', hasApi:false, dashUrl:'https://getcashew.com',                           desc:'Split purchases in the Gulf' },
  { id:'postpay',     name:'Postpay',            regions:['AE','SA'],                    color:'#0ea5e9', hasApi:false, dashUrl:'https://postpay.io',                              desc:'Pay in 3 installments · UAE/KSA' },
  // ── Europe ──────────────────────────────────────────────────────────────────
  { id:'klarna',      name:'Klarna',             regions:['SE','DE','GB','US','AU','NL'], color:'#ffb3c7', hasApi:false, dashUrl:'https://www.klarna.com/merchant',                 desc:'Pay in 3, finance or pay now · 40+ countries' },
  { id:'clearpay',    name:'Clearpay / Afterpay',regions:['AU','NZ','GB','US','CA','FR'], color:'#b2fce4', hasApi:false, dashUrl:'https://www.clearpay.co.uk/merchant',             desc:'Pay in 4 fortnightly instalments' },
  { id:'scalapay',    name:'Scalapay',           regions:['IT','FR','DE','ES','PT'],     color:'#ff6b6b', hasApi:false, dashUrl:'https://scalapay.com',                            desc:'Split into 3 · Southern Europe' },
  { id:'alma',        name:'Alma',               regions:['FR','BE','ES','IT','NL'],     color:'#fa7268', hasApi:false, dashUrl:'https://almapay.com',                             desc:'Pay in 2–12 instalments · France & Europe' },
  { id:'laybuy',      name:'Laybuy',             regions:['NZ','AU','GB'],               color:'#5b2d8e', hasApi:false, dashUrl:'https://business.laybuy.com',                    desc:'6 weekly instalments · NZ/AU/UK' },
  // ── North America ────────────────────────────────────────────────────────────
  { id:'affirm',      name:'Affirm',             regions:['US','CA'],                    color:'#0fa0db', hasApi:false, dashUrl:'https://www.affirm.com/business',                 desc:'Flexible monthly payments · US & Canada' },
  { id:'sezzle',      name:'Sezzle',             regions:['US','CA','IN','DE'],          color:'#392558', hasApi:false, dashUrl:'https://dashboard.sezzle.com',                    desc:'Pay in 4 interest-free · US/CA/EU' },
  { id:'zip',         name:'Zip (Quadpay)',       regions:['AU','NZ','US','GB','ZA'],     color:'#aa8fff', hasApi:false, dashUrl:'https://zip.co/merchants',                        desc:'Pay in 4 fortnightly · AU/US/UK' },
  // ── Asia-Pacific ─────────────────────────────────────────────────────────────
  { id:'paidy',       name:'Paidy',              regions:['JP'],                         color:'#3d5afe', hasApi:false, dashUrl:'https://merchant.paidy.com',                      desc:'Monthly consolidation & 3-instalments · Japan' },
  { id:'atome',       name:'Atome',              regions:['SG','MY','HK','ID','TH','PH'],color:'#00c853', hasApi:false, dashUrl:'https://www.atome.sg/merchants',                  desc:'Pay in 3 equal instalments · Southeast Asia' },
  { id:'kredivo',     name:'Kredivo',            regions:['ID','VN','TH','PH'],          color:'#e53935', hasApi:false, dashUrl:'https://kredivo.com/business',                    desc:'Southeast Asia BNPL leader' },
  // ── India ────────────────────────────────────────────────────────────────────
  { id:'simpl',       name:'Simpl',              regions:['IN'],                         color:'#ff4b00', hasApi:false, dashUrl:'https://getsimpl.com/merchant',                   desc:'Pay in 3 with no-cost EMI · India' },
  { id:'lazypay',     name:'LazyPay',            regions:['IN'],                         color:'#fbbf24', hasApi:false, dashUrl:'https://lazypay.in',                              desc:'Pay later & EMI · India' },
  // ── Africa ───────────────────────────────────────────────────────────────────
  { id:'mpesa',       name:'M-Pesa',             regions:['KE','TZ','GH','EG','LS','MZ'],color:'#4caf50', hasApi:false, dashUrl:'https://developer.safaricom.co.ke',               desc:'Mobile money · East & Central Africa' },
  { id:'flutterwave', name:'Flutterwave',        regions:['NG','GH','KE','ZA','EG','TZ'],color:'#f68b1e', hasApi:false, dashUrl:'https://merchant.flutterwave.com',                desc:'Pan-African payments platform' },
  // ── Latin America ────────────────────────────────────────────────────────────
  { id:'mercadopago', name:'Mercado Pago',       regions:['BR','AR','MX','CO','CL'],     color:'#00b1ea', hasApi:false, dashUrl:'https://www.mercadopago.com.br/developers',       desc:'Largest LATAM platform · cuotas / instalments' },
  { id:'kueski',      name:'Kueski Pay',         regions:['MX'],                         color:'#ff5722', hasApi:false, dashUrl:'https://kueskipay.com/negocios',                  desc:'Buy now, pay later · Mexico' },
  // ── Global ───────────────────────────────────────────────────────────────────
  { id:'stripe',      name:'Stripe',             regions:['*'],                          color:'#635bff', hasApi:true,  dashUrl:'https://dashboard.stripe.com',                    desc:'Global payments — enables Klarna/Afterpay/Affirm via dashboard' },
  { id:'paypal',      name:'PayPal Pay Later',   regions:['US','GB','AU','DE','FR','IT'], color:'#003087', hasApi:false, dashUrl:'https://www.paypal.com/merchant',                 desc:'Pay in 4 or monthly financing via PayPal' },
];

/* ============================================================
   Feature 5 (new batch): Email notification helpers
   ============================================================ */
async function autoSendEmailNotification(order, newStatus) {
  const cfg = settings.emailConfig;
  const client = order.clientId ? clients.find(c => c.id === order.clientId) : null;

  // The message — and the decision to send one at all — is
  // `lib/order-email.js`, so the Mac app sends the same email rather than a
  // second app's idea of one. What stays here is what only this app has: the
  // toasts, and the transport in the main process.
  const mail = KhaytOrderEmail.messageFor(order, newStatus, {
    settings, clients,
    shopName: shopName() || 'Khayt',
    clientName: client ? localName(client) : '',
    statusLabel: t('queue.' + newStatus) || newStatus,
  });
  if (!mail) {
    // A customer with no address on file, on a move the shop DOES want told
    // about, is worth saying out loud — it is the one "not sent" that looks
    // like a bug rather than a setting. Every other no is a silent skip.
    const wanted = cfg && cfg.provider && cfg.provider !== 'none' &&
      (cfg.triggers || []).includes(newStatus) && order.clientId && !client?.email;
    if (wanted) {
      toast(t('notify.no_email') || `No email on file for ${localName(client)} — notification not sent`, 'info', 3000);
    }
    return;
  }
  const { to, subject, html: body } = mail;
  try {
    const result = await window.hubAPI?.sendEmail?.({ to, subject, body, smtpConfig: cfg });
    if (result?.ok) {
      toast(t('notify.email_sent'), 'success', 2000);
    } else if (result?.fallback && result?.mailtoUrl) {
      // mailto fallback — no toast
    } else if (result?.error === 'outbound.blocked') {
      // Held by the shop's own "make no internet calls": not a failure to announce (the Internet
      // use page says what waits). An owed one waits on the gate (lan-owed-drain.js).
    } else {
      const msg = result?.error || t('notify.email_failed') || 'Email notification failed';
      console.warn('autoSendEmailNotification:', msg);
      toast(msg, 'warning', 4000);
    }
    // Returned: an owed message's drain reads the answer to retry a failed send (renderer/lan-owed-drain.js).
    return result || { ok: false, error: 'no answer' };
  } catch (e) {
    console.warn('autoSendEmailNotification:', e);
    toast(t('notify.email_failed') || 'Email notification failed', 'warning', 4000);
    return { ok: false, error: String(e) };
  }
}

// Re-entrancy guard for the periodic digest send. Declared here (where it's used)
// — it must live in integrations.js's top-level scope, not another module's IIFE.
let _digestInFlight = false;
// A refused send waits before it is tried again — 5 minutes, doubling to 6
// hours — rather than every 5-minute tick (288 tries a day at a mail server
// that already said no). In memory: a restart tries once more.
let _digestRetryAt = 0;
let _digestBackoffMs = 0;

async function checkAndSendDigest() {
  if (_digestInFlight || Date.now() < _digestRetryAt) return;
  if (typeof KhaytEmailDigest === 'undefined') return;
  const cfg = settings.emailConfig;
  if (!settings.emailDigest?.enabled || !cfg || cfg.provider === 'none') return;
  // When it is due and which period it is for: `lib/email-digest.js`, shared
  // with the Mac app, so the two cannot both send one period's digest.
  const when = KhaytEmailDigest.due(settings, new Date());
  if (!when.due) return;
  const to = KhaytEmailDigest.recipient(settings.emailDigest, settings);
  const body = buildDigestEmailHtml();
  const subject = KhaytEmailDigest.subject(shopName(), KhaytEmailDigest.frequencyOf(settings.emailDigest));
  _digestInFlight = true;
  try {
    const result = await window.hubAPI?.sendEmail?.({ to, subject, body, smtpConfig: cfg })
      .catch((e) => ({ ok: false, error: e && e.message }));
    if (result?.ok) {
      settings.emailDigest = KhaytEmailDigest.sent(settings, when.periodKey);
      saveAll();
      _digestBackoffMs = 0;
      _digestRetryAt = 0;
    } else if (result) {
      _digestBackoffMs = Math.min(6 * 3600 * 1000, _digestBackoffMs ? _digestBackoffMs * 2 : 5 * 60 * 1000);
      _digestRetryAt = Date.now() + _digestBackoffMs;
      console.warn('[digest] not sent:', result.error || 'refused', '— next try in', Math.round(_digestBackoffMs / 60000), 'min');
    }
  } finally {
    _digestInFlight = false;
  }
}

/* ============================================================
   Feature 8 (new 8-pack): Customer loyalty tiers
   ============================================================ */

/** Get the best matching tier for a client based on their completed order stats */

/** Render the loyalty tier management UI in settings */


/* ============================================================
   Round 12 — Feature 1: Outbound Webhooks
   ============================================================ */
/**
 * Fan an event out to every enabled subscription listening for it (PUBLIC-API-SPEC §2).
 * The POST itself still goes through the hardened main-process handler, so the https-only
 * / blocked-host / DNS-rebinding / no-redirect / HMAC guarantees are unchanged.
 *
 * Retries use the bus's backoff ladder and are scheduled in-process: a retry survives as
 * long as the app is running. A delivery still pending when the app quits is recorded as
 * such in the log rather than resumed (the spec's durable main-process queue is a
 * follow-up); the consumer-side idempotency key makes a manual Resend safe.
 */
function webhookSubscriptions() {
  const wh = settings.webhooks || {};
  const Bus = (typeof KhaytWebhookBus !== 'undefined') ? KhaytWebhookBus : null;
  if (!Bus) return [];
  if (!Array.isArray(wh.subscriptions)) {
    // Lazily migrate the legacy one-URL-per-event config on first use.
    const migrated = Bus.migrateLegacyWebhooks(wh);
    settings.webhooks = { ...wh, subscriptions: migrated };
    if (migrated.length) saveAll();
    return migrated;
  }
  return wh.subscriptions;
}

/**
 * Every subscription a stored retry or a resend may go to: the stored ones
 * (on or off — the caller checks) and the event webhook, derived from its
 * settings with its masked secret, which the main process fills in by URL.
 */
function liveWebhookSubscriptions() {
  const Bus = (typeof KhaytWebhookBus !== 'undefined') ? KhaytWebhookBus : null;
  const stored = Array.isArray((settings.webhooks || {}).subscriptions) ? settings.webhooks.subscriptions : [];
  const ev = Bus && Bus.eventWebhookSubscription ? Bus.eventWebhookSubscription(settings) : null;
  return ev ? stored.concat({ ...ev, secret: (settings.eventWebhooks || {}).secret || '' }) : stored;
}

function recordWebhookDelivery(entry) {
  const Bus = (typeof KhaytWebhookBus !== 'undefined') ? KhaytWebhookBus : null;
  if (!Bus) return;
  const wh = settings.webhooks || {};
  settings.webhooks = { ...wh, deliveries: Bus.appendDelivery(wh.deliveries, entry) };
  saveAll();
}

function disableWebhookSubscription(subId, reason) {
  const wh = settings.webhooks || {};
  settings.webhooks = {
    ...wh,
    subscriptions: (wh.subscriptions || []).map(s => s.id === subId ? { ...s, enabled: false, disabledReason: reason } : s),
  };
  saveAll();
  toast(t('webhook.disabled', { reason }) || `Webhook disabled: ${reason}`, 'warning', 5000);
}

/** Deliveries held by "make no internet calls", by body id: the one minute timer each waits on. */
const heldWebhookTimers = new Map();

/**
 * The subscription a later try goes to, AS IT IS NOW, or null when it no longer wants the event
 * (#2921 read, Dec 3): gone or switched off, webhooks switched off for the shop, or no longer
 * listening to this event. The legacy event webhook has its own switch and its own event names on
 * the wire: it is listed only while that switch is on, and that is its test.
 */
function webhookStillWants(subId, event) {
  return webhookDropReason(subId, event) ? null : liveWebhookSubscriptions().find((x) => x && x.id === subId);
}

/**
 * Why a later try is no longer wanted, or null when it still is (#2936 read): 'webhooks off' (the
 * shop's switch), 'subscription off' (gone or switched off) or 'event no longer wanted'. The legacy
 * event webhook is derived only while its own switch is on, and has a switch per event
 * (settings.eventWebhooks.events: created, status, paid); its bodies are named order.<switch>.
 */
function webhookDropReason(subId, event) {
  const Bus = (typeof KhaytWebhookBus !== 'undefined') ? KhaytWebhookBus : null;
  const live = liveWebhookSubscriptions().find((x) => x && x.id === subId);
  const legacy = Bus && Bus.isEventWebhook && Bus.isEventWebhook(live || { id: subId });
  if (!legacy && !(settings.webhooks && settings.webhooks.enabled)) return 'webhooks off';
  if (!live || live.enabled === false) return 'subscription off';
  if (legacy) {
    const sw = String(event || '').replace(/^order\./, '');
    const switches = (settings.eventWebhooks && settings.eventWebhooks.events) || {};
    return sw && switches[sw] === false ? 'event no longer wanted' : null;
  }
  if (event && Array.isArray(live.events) && !live.events.includes(event)) return 'event no longer wanted';
  return null;
}

/**
 * A retry given up because nothing wants it any more: its last log line says so ('dropped' and the
 * reason) rather than staying 'retrying' for ever, and it leaves the queue (#2936 read).
 */
function dropWebhookDelivery(entry, reason) {
  const Bus = (typeof KhaytWebhookBus !== 'undefined') ? KhaytWebhookBus : null;
  if (Bus) {
    recordWebhookDelivery(Bus.deliveryRecord({
      id: entry.id, subscriptionId: entry.subscriptionId, event: entry.event, at: new Date().toISOString(),
      status: 'dropped', httpStatus: null, attempts: entry.attempts || 1, error: reason, payload: entry.payload || {},
    }));
  }
  clearPendingWebhook(entry.id);
}

/** Deliver one body to one subscription, retrying per the bus policy. */
/**
 * `firstAttemptAt`: when this delivery's first try failed (ISO), carried through every retry and
 * restart so it is given up 48 h after it (lib/send-retry.js). The first attempt, or a retry
 * queued before that was kept, counts from now.
 */
async function deliverWebhook(sub, body, attempt = 1, firstAttemptAt) {
  const Bus = (typeof KhaytWebhookBus !== 'undefined') ? KhaytWebhookBus : null;
  if (!Bus) return;
  const startedAt = (typeof firstAttemptAt === 'string' && Number.isFinite(Date.parse(firstAttemptAt))) ? firstAttemptAt : null;
  // The event webhook's body IS its envelope (lib/webhooks.js), with no
  // `payload` inside: what is logged, retried and resent is the whole body,
  // or a retry after a restart would send an empty one.
  const isEnvelope = Bus.isEventWebhook ? Bus.isEventWebhook(sub) : String(sub.id || '').startsWith('event:');
  const kept = isEnvelope ? body : (body.payload || {});
  let status, error, blocked = false;
  try {
    // A subscription with no secret of its own signs with the shop's one
    // signing secret (`KhaytWebhookBus.subscriptionSecret`) — the Mac stores
    // none per subscription. The event webhook keeps its own.
    const secret = isEnvelope ? (sub.secret || '')
      : Bus.subscriptionSecret(sub, settings.webhooks);
    const r = await window.hubAPI?.fireWebhook?.(sub.url, body.event, body, secret);
    status = r && r.status;
    if (r && r.ok === false) error = r.error || `HTTP ${status || '?'}`;
    blocked = !!(r && r.ok === false && r.error === 'outbound.blocked');
  } catch (e) {
    error = String(e && e.message || e);
  }
  const okDelivered = !error;
  // Refused by the shop's own "make no internet calls" switch: it WAITS (correctness review,
  // Dec 1). No try is used and the 48 h clock does not start; it is looked at again in a
  // minute, at the same attempt, as the Mac's queue holds it while the gate is shut.
  // SAVED ONCE (release review Dec 2, MED-2): every minute after, it is looked at again from
  // memory. Re-saving it moved only its nextAttemptAt, and wrote the whole book each minute.
  // A launch re-arms it from what was saved (resumePendingWebhooks).
  if (blocked) {
    // Already held (Resend on a log row, or a move's fixed id queued again): its one timer stands,
    // at the attempt it was held with. Saving this call's attempt first left memory and disk
    // disagreeing, and a restart reset the tries (#2921 read).
    if (heldWebhookTimers.has(body.id)) return;
    const saved = typeof Bus.alreadyPending === 'function'
      && Bus.alreadyPending((settings.webhooks || {}).pending, body.id, attempt, startedAt);
    if (!saved) persistPendingWebhook({ id: body.id, subscriptionId: sub.id, event: body.event, payload: kept, attempt, firstAttemptAt: startedAt, waitingOnGate: true }, 60_000);
    // ONE minute-loop per delivery (#2894 follow-up): a second call for a delivery already held
    // (Resend pressed twice while the switch is on) used to arm a second loop, and the consumer
    // got it twice once the switch went off.
    heldWebhookTimers.set(body.id, setTimeout(() => {
      heldWebhookTimers.delete(body.id);
      // The subscription as it is NOW: one switched off, deleted or edited while this waited is
      // not sent the old one (it kept the `sub` it was held with).
      const why = webhookDropReason(sub.id, body.event);
      if (why) { dropWebhookDelivery({ id: body.id, subscriptionId: sub.id, event: body.event, attempts: attempt, payload: kept }, why); return; }
      deliverWebhook(webhookStillWants(sub.id, body.event), body, attempt, startedAt || undefined);
    }, 60_000));
    return;
  }
  // The first failed try starts the 48 h (a retry carries it; one queued before this rule starts now).
  const firstAt = startedAt || new Date().toISOString();
  const retry = !okDelivered && Bus.shouldRetry(status, attempt, Date.parse(firstAt), Date.now());
  recordWebhookDelivery(Bus.deliveryRecord({
    id: body.id, subscriptionId: sub.id, event: body.event, at: new Date().toISOString(),
    status: okDelivered ? 'ok' : (retry ? 'retrying' : 'failed'),
    httpStatus: status || null, attempts: attempt, error: error || null,
    // Kept so a resend sends what this attempt did (`resendWebhookDelivery`
    // reads it; nothing wrote it before).
    payload: kept,
  }));
  if (okDelivered) { clearPendingWebhook(body.id); return; }
  // A consumer answering 410 Gone is telling us to stop for good.
  if (Bus.isGone(status)) { clearPendingWebhook(body.id); disableWebhookSubscription(sub.id, 'gone'); return; }
  if (retry) {
    const delay = Bus.backoffDelayMs(attempt + 1);
    // Persist the retry BEFORE arming the timer, so a quit mid-backoff resumes on launch.
    persistPendingWebhook({ id: body.id, subscriptionId: sub.id, event: body.event, payload: kept, attempt: attempt + 1, firstAttemptAt: firstAt }, delay);
    setTimeout(() => {
      // The subscription as it is when the retry fires, not as it was at the failure.
      const why = webhookDropReason(sub.id, body.event);
      if (why) { dropWebhookDelivery({ id: body.id, subscriptionId: sub.id, event: body.event, attempts: attempt, payload: kept }, why); return; }
      deliverWebhook(webhookStillWants(sub.id, body.event), body, attempt + 1, firstAt);
    }, delay);
  } else {
    clearPendingWebhook(body.id);
    toast((t('webhook.failed') || 'Webhook failed') + `: ${body.event}`, 'warning', 4000);
  }
}

function persistPendingWebhook(entry, delayMs) {
  const Bus = (typeof KhaytWebhookBus !== 'undefined') ? KhaytWebhookBus : null;
  if (!Bus) return;
  const wh = settings.webhooks || {};
  settings.webhooks = { ...wh, pending: Bus.schedulePending(wh.pending, entry, delayMs) };
  saveAll();
}

function clearPendingWebhook(deliveryId) {
  const Bus = (typeof KhaytWebhookBus !== 'undefined') ? KhaytWebhookBus : null;
  if (!Bus) return;
  const wh = settings.webhooks || {};
  if (!Array.isArray(wh.pending) || !wh.pending.length) return;
  settings.webhooks = { ...wh, pending: Bus.removePending(wh.pending, deliveryId) };
  saveAll();
}

/**
 * Resume webhook retries left over from a previous run. Anything that came due while the
 * app was closed fires now; anything still in the future gets its timer re-armed. Called
 * once at boot — this is what makes the retry queue durable rather than best-effort.
 */
function resumePendingWebhooks() {
  const Bus = (typeof KhaytWebhookBus !== 'undefined') ? KhaytWebhookBus : null;
  if (!Bus) return;
  const wh = settings.webhooks || {};
  const pending = Array.isArray(wh.pending) ? wh.pending : [];
  if (!pending.length) return;
  // The event webhook is in here too (derived, never stored), so its retries
  // survive a restart; they used to be dropped at boot for want of a match.
  const subById = new Map(liveWebhookSubscriptions().map(s => [s.id, s]));
  const fire = (p) => {
    const why = subById.get(p.subscriptionId) ? webhookDropReason(p.subscriptionId, p.event) : 'subscription off';
    if (why) { dropWebhookDelivery({ id: p.id, subscriptionId: p.subscriptionId, event: p.event, attempts: p.attempt, payload: p.payload }, why); return; }
    const sub = webhookStillWants(p.subscriptionId, p.event);
    if (Bus.isEventWebhook && Bus.isEventWebhook(sub)) { deliverWebhook(sub, p.payload || {}, p.attempt || 1, p.firstAttemptAt); return; }
    deliverWebhook(sub, { id: p.id, event: p.event, version: 1, timestamp: new Date().toISOString(), payload: p.payload || {} }, p.attempt || 1, p.firstAttemptAt);
  };
  for (const p of Bus.duePending(pending)) fire(p);
  for (const p of Bus.futurePending(pending)) setTimeout(() => fire(p), Math.min(p.inMs, 2_147_000_000));
}

/**
 * A status or lifecycle event, with its payload built by the shared rule.
 *
 * The payload is `KhaytWebhookBus.statusPayload` rather than an object literal
 * at each call site, because the Mac app signs the same bytes: a field renamed
 * here — or the keys written in a different order, which changes the JSON and
 * therefore the HMAC — would be a delivery a consumer verifies and rejects from
 * one app and accepts from the other. The Bus is reached for through the same
 * guard as everywhere else in this file: `bedready.html` is a second entry
 * point with its own script list.
 */
function fireStatusWebhook(eventName, order, newStatus, opts) {
  const Bus = (typeof KhaytWebhookBus !== 'undefined') ? KhaytWebhookBus : null;
  if (!Bus) return;
  return fireWebhook(eventName, Bus.statusPayload(eventName, order, newStatus), opts);
}

/**
 * `opts.id`: the delivery's body id. A move's webhook carries its stable id
 * (lib/lan-owed.js effectId), so a retry, on this computer or after a
 * launch, sends the SAME id and a receiver can tell it is one event (both
 * apps). Resolves once every subscription's first attempt has resolved
 * (delivered, or queued in settings.webhooks.pending for its retries).
 */
async function fireWebhook(eventName, payload, opts) {
  // Connectors listening to this event (renderer/plugins.js) — their own
  // switch, independent of the shop's webhooks being on.
  if (typeof firePluginEvent === 'function') firePluginEvent(eventName, payload && payload.orderId);
  const wh = settings.webhooks;
  if (!wh?.enabled) return;
  const Bus = (typeof KhaytWebhookBus !== 'undefined') ? KhaytWebhookBus : null;
  if (!Bus) return;
  const subs = Bus.matchSubscriptions(webhookSubscriptions(), eventName);
  if (!subs.length) return;   // no listener → no-op, exactly as before
  const body = Bus.buildDeliveryBody(eventName, payload, (opts && typeof opts.id === 'string' && opts.id) || undefined);
  await Promise.all(subs.map((sub) => Promise.resolve(deliverWebhook(sub, { ...body, id: body.id + '_' + sub.id })).catch(() => {})));
}

/** Manual resend from the delivery log. */
function resendWebhookDelivery(deliveryId) {
  const wh = settings.webhooks || {};
  const rec = (wh.deliveries || []).find(d => d.id === deliveryId);
  const sub = liveWebhookSubscriptions().find(s => s.id === (rec && rec.subscriptionId));
  if (!rec || !sub) return;
  const Bus = (typeof KhaytWebhookBus !== 'undefined') ? KhaytWebhookBus : null;
  if (!Bus) return;
  if (Bus.isEventWebhook && Bus.isEventWebhook(sub)) deliverWebhook(sub, rec.payload || {});
  else deliverWebhook(sub, Bus.buildDeliveryBody(rec.event, rec.payload || {}, rec.id + '_resend'));
  toast(t('webhook.resent') || 'Resent', 'info');
}


/* ============================================================
   Round 12 — Feature 3: Post-Delivery NPS / Star Rating Survey
   ============================================================ */
async function generateSurveyPage(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  if (!order.surveyToken) {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    order.surveyToken = 'srv-' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    saveAll();
  }
  const token = order.surveyToken;

  const lanInfo = await window.hubAPI?.getLanUrl?.();
  const surveyUrl = lanInfo?.ok ? lanInfo.url + '/api/survey' : null;

  const shopName = escapeHtml(shopField('biz') || 'Khayt');
  // A value inside an inline <script> is JSON with <, > and & escaped, so no value can close the
  // script element (lib/lan-order-page.js scriptSafeJson).
  const scriptJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${shopName} — Order Feedback</title>
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#0f172a;color:#e2e8f0;display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0;padding:20px;}
  .card{background:#1e293b;border-radius:16px;padding:40px 36px;max-width:480px;width:100%;text-align:center;box-shadow:0 20px 60px rgba(0,0,0,.5);}
  h1{font-size:22px;margin:0 0 6px;} p{color:#94a3b8;margin:0 0 24px;}
  .stars{display:flex;justify-content:center;gap:8px;margin-bottom:24px;}
  .star{font-size:40px;cursor:pointer;transition:transform .15s;} .star:hover,.star.sel{transform:scale(1.2);}
  textarea{width:100%;box-sizing:border-box;background:#0f172a;border:1px solid #334155;color:#e2e8f0;border-radius:8px;padding:12px;font-size:14px;resize:vertical;min-height:90px;margin-bottom:16px;}
  button{background:#5E2E14;color:#fff;border:none;border-radius:8px;padding:12px 28px;font-size:15px;cursor:pointer;font-weight:600;}
  button:hover{background:#7c3d1b;} .thanks{display:none;font-size:18px;font-weight:600;color:#4ade80;}
</style></head>
<body><div class="card">
  <h1>📦 ${shopName}</h1>
  <p>Order <strong>${escapeHtml(jobRef(order))}</strong>${order.project ? ' — ' + escapeHtml(order.project) : ''}</p>
  <p>How would you rate your experience?</p>
  <div class="stars" id="stars">
    <span class="star" data-v="1">⭐</span>
    <span class="star" data-v="2">⭐</span>
    <span class="star" data-v="3">⭐</span>
    <span class="star" data-v="4">⭐</span>
    <span class="star" data-v="5">⭐</span>
  </div>
  <div id="ratingErr" style="display:none;color:#f87171;font-size:13px;margin:-16px 0 12px;">Please select a rating first.</div>
  <textarea id="comment" placeholder="Any comments? (optional)"></textarea>
  <button onclick="submit()">Submit Feedback</button>
  <div class="thanks" id="thanks">🎉 Thank you for your feedback!</div>
</div>
<script id="survey-config" type="application/json">{"token":${scriptJson(token)},"orderId":${scriptJson(orderId)}}</script>
<script>
  let _cfg = {};
  try {
    _cfg = JSON.parse(document.getElementById('survey-config').textContent);
  } catch (e) {
    console.error('survey-config parse:', e);
  }
  let rating = 0;
  document.querySelectorAll('.star').forEach(s => {
    s.addEventListener('click', () => {
      rating = parseInt(s.dataset.v);
      document.querySelectorAll('.star').forEach((st, i) => st.classList.toggle('sel', i < rating));
    });
  });
  async function submit() {
    if (!rating) { document.getElementById('ratingErr').style.display='block'; return; }
    document.getElementById('ratingErr').style.display='none';
    const btn = document.querySelector('button');
    btn.disabled = true; btn.textContent = 'Sending…';
    const data = { token: _cfg.token, orderId: _cfg.orderId, rating, comment: document.getElementById('comment').value.trim() };
    ${surveyUrl ? `
    try {
      const r = await fetch(${scriptJson(surveyUrl)}, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      if (r.ok) {
        document.getElementById('thanks').style.display = 'block';
        btn.style.display = 'none';
        document.getElementById('stars').style.pointerEvents = 'none';
      } else {
        btn.disabled = false; btn.textContent = 'Submit Feedback';
        document.getElementById('thanks').textContent = '⚠ Submission failed. Please try again.';
        document.getElementById('thanks').style.cssText = 'display:block;color:#f87171;';
      }
    } catch(e) {
      btn.disabled = false; btn.textContent = 'Submit Feedback';
      document.getElementById('thanks').textContent = '⚠ Could not connect. Make sure you are on the same network.';
      document.getElementById('thanks').style.cssText = 'display:block;color:#f87171;';
    }
    ` : `
    document.getElementById('thanks').textContent = '⚠ Survey endpoint not available. Please contact the shop directly.';
    document.getElementById('thanks').style.cssText = 'display:block;color:#f87171;font-size:14px;';
    btn.disabled = false; btn.textContent = 'Submit Feedback';
    `}
  }
</script>
</body></html>`;

  window.hubAPI?.saveHtml?.(html, `survey-${orderId}.html`, { interactive: true });
  toast(t('cl.portal_generated'), 'success', 4000);
}

function openRecordSurveyModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  openFormModal({
    title: t('survey.title'),
    saveLabel: t('common.save'),
    bodyHtml: `
      <p style="color:var(--text-muted);margin:0 0 16px;">${t('survey.intro').split('{id}').map(escapeHtml).join(`<strong>${escapeHtml(orderId)}</strong>`)}</p>
      <label>${escapeHtml(t('survey.star_rating'))}</label>
      <div style="display:flex;gap:8px;margin-bottom:16px;" id="surveyStarRow">
        ${[1,2,3,4,5].map(n => `<button class="btn${(order.survey?.rating||0)>=n ? ' primary' : ' ghost'}" data-star="${n}" style="font-size:var(--fs-figure, 20px);padding:6px 10px;" type="button">⭐</button>`).join('')}
      </div>
      <label>${escapeHtml(t('survey.comment_optional'))}</label>
      <textarea id="surveyComment" rows="3">${escapeHtml(order.survey?.comment||'')}</textarea>`,
    onMount: () => {
      $$('#surveyStarRow button').forEach(btn => {
        btn.addEventListener('click', () => {
          const v = parseInt(btn.dataset.star);
          $$('#surveyStarRow button').forEach((b, i) => {
            b.className = 'btn ' + (i < v ? 'primary' : 'ghost');
          });
        });
      });
    },
    onSave: () => {
      const rating = $$('#surveyStarRow button').filter(b => b.className.includes('primary')).length;
      order.survey = { rating, comment: $('#surveyComment').value.trim(), recordedAt: new Date().toISOString() };
      saveAll();
      toast(`Rating saved: ${rating}/5`, 'success');
    }
  });
}


/* ============================================================
   Round 12 — Feature 6: Recurring job auto-clone improvements
   (Existing checkRecurringOrders extended with leadDays + template selection)
   ============================================================ */
// (checkRecurringOrders is extended in-place below its existing definition via post-load call)

/* ============================================================
   Round 12 — Feature 7: LAN API settings
   ============================================================ */

/* ============================================================
   ZATCA Phase 2 Settings
   ============================================================ */

/* ============================================================
   Feature H3: Exchange Rates Settings
   ============================================================ */

/* ============================================================
   BNPL / Payment Link Settings
   ============================================================ */

async function openBnplModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  // No payment link for a voided or fully credited invoice, by any provider, Stripe included.
  if (order.voidedAt || order.creditedAt) { toast(t('inv.already_voided'), 'warning'); return; }
  if (typeof refuseWithoutPrice === 'function' && refuseWithoutPrice(order)) return;
  // Nor for a phone job still waiting for its number: the link's reference would be its long id.
  if (typeof refuseInvoiceWithoutNumber === 'function' && await refuseInvoiceWithoutNumber(order)) return;
  const client = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  const buyer  = { name: client ? localName(client) : (order.client || ''), phone: client?.phone || '', email: client?.email || '' };
  // What the customer still OWES — the bill (price + tax on a tax-on-top shop)
  // less what was paid — by lib/bnpl-requests.js checkoutArgs, which the Mac's
  // pay-later sheet builds its checkout from too. It used to be order.price: a
  // job with a deposit was asked for the whole price again.
  const bnplCtx = { settings, clients, orders: printLog, buyerName: buyer.name };
  // Shown in the JOB's currency, which is what is owed; each service asks in its own (lib/bnpl-requests.js asked).
  const owedCode = orderCurrency(order);
  const owedAsk = KhaytBnplRequests.asked(order, owedCode, bnplCtx);
  const amount = owedAsk.refused ? 0 : owedAsk.jobAmount;
  if (typeof storeLetsAsk === 'function' && !(await storeLetsAsk(order, 'pay_link', () => fmtMoneyMinor(amount, owedCode)))) return;
  const b      = settings.bnpl || {};

  const apiSvcs = BNPL_CATALOG.filter(s => s.hasApi && b[s.id]?.enabled && b[s.id]?.apiKey);

  const svcRows = apiSvcs.length
    ? apiSvcs.map(svc => `
        <div class="bnpl-modal-svc" data-svc="${escapeHtml(svc.id)}" style="padding:12px;background:var(--bg-elev);border-radius:var(--radius);margin-bottom:10px;border-inline-start:3px solid ${escapeHtml(svc.color)};">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span style="font-weight:600;">${escapeHtml(svc.name)}</span>
            <button class="btn ghost small" id="bnplGen_${escapeHtml(svc.id)}">${t('bnpl.generate')}</button>
          </div>
          <div id="bnplResult_${escapeHtml(svc.id)}" style="margin-top:8px;font-size:var(--fs-meta, 12px);"></div>
        </div>`
    ).join('')
    : `<p style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${t('bnpl.configure_first')}</p>`;

  const infoCards = BNPL_CATALOG.filter(s => !s.hasApi).map(s =>
    `<a href="#" class="bnpl-info-card" data-url="${escapeHtml(s.dashUrl)}" style="padding:8px 10px;background:var(--bg-elev);border-radius:var(--radius);border-inline-start:2px solid ${escapeHtml(s.color)};text-decoration:none;color:inherit;cursor:pointer;display:block;">
      <span style="font-weight:600;font-size:var(--fs-meta, 12px);">${escapeHtml(s.name)}</span>
      <span style="font-size:var(--fs-eyebrow, 10px);color:var(--text-muted);margin-inline-start:6px;">${s.regions.slice(0,4).join('·')}</span>
    </a>`
  ).join('');

  openFormModal({
    title: `${t('bnpl.payment_modal')} — ${escapeHtml(order.project || jobRef(order))}`,
    fields: [],
    extraHtml: `
      <div style="margin-bottom:6px;font-size:var(--fs-meta, 12px);color:var(--text-muted);">${t('bnpl.amount_label')}: <strong>${escapeHtml(fmtMoneyMinor(amount, owedCode))}</strong></div>
      <h4 style="font-size:var(--fs-body, 13px);margin-bottom:8px;">${t('bnpl.integrated')}</h4>
      ${svcRows}
      <details style="margin-top:12px;">
        <summary style="font-size:var(--fs-meta, 12px);cursor:pointer;color:var(--text-muted);">${t('bnpl.directory')} (${BNPL_CATALOG.filter(s=>!s.hasApi).length} ${t('bnpl.services')})</summary>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:6px;margin-top:8px;">${infoCards}</div>
      </details>`,
    onSubmit: () => {},
  });

  // Wire up generate buttons
  for (const svc of apiSvcs) {
    document.getElementById(`bnplGen_${svc.id}`)?.addEventListener('click', async () => {
      const btn = document.getElementById(`bnplGen_${svc.id}`);
      const res_el = document.getElementById(`bnplResult_${svc.id}`);
      if (btn) { btn.disabled = true; btn.textContent = t('bnpl.generating'); }
      let result;
      const cfg = b[svc.id];
      const ask = KhaytBnplRequests.asked(order, cfg.currency, bnplCtx);
      const commonArgs = { amount: ask.amount, currency: ask.currency, description: order.project || jobRef(order), buyer, orderId: KhaytInvoiceDocument.documentNumber(order, settings), itemName: order.project || jobRef(order) };
      // Nothing owed: no link for nothing (the same refusal the Mac gives).
      const bnplArgs = (svc.id === 'tabby' || svc.id === 'tamara') ? KhaytBnplRequests.checkoutArgs(order, svc.id, bnplCtx) : null;
      // No rate between the job's currency and the service's: no link, and why (never the bare number).
      if (ask.refused === 'no_rate') result = { ok: false, error: t('bnpl.no_rate', { job: ask.jobCurrency, currency: ask.currency, service: svc.name }) };
      else if ((bnplArgs && bnplArgs.refused) || ask.refused) result = { ok: false, error: t('inst.nothing_owed') };
      else if (svc.id === 'tabby')  result = await window.hubAPI?.bnplTabby?.({ ...bnplArgs, apiKey: cfg.apiKey });
      else if (svc.id === 'tamara') result = await window.hubAPI?.bnplTamara?.({ ...bnplArgs, apiKey: cfg.apiKey });
      else if (svc.id === 'stripe') result = await window.hubAPI?.bnplStripe?.({ ...commonArgs, apiKey: cfg.apiKey, successUrl: cfg.successUrl, cancelUrl: cfg.cancelUrl, customerEmail: buyer.email });
      if (btn) { btn.disabled = false; btn.textContent = t('bnpl.generate'); }
      if (!res_el) return;
      if (result?.ok && result.url) {
        // Remember the link on its job, so the app can finish the payment once the
        // customer has paid — Tamara's authorise, Tabby's capture (renderer/bnpl-watch.js).
        if ((svc.id === 'tabby' || svc.id === 'tamara') && typeof KhaytBnplConfirm !== 'undefined') {
          const link = KhaytBnplConfirm.linkRecord(svc.id, result, { amount: bnplArgs.amount, currency: bnplArgs.currency,
            jobAmount: bnplArgs.jobAmount, jobCurrency: bnplArgs.jobCurrency, rate: bnplArgs.rate });
          if (link) { KhaytBnplConfirm.addLink(order, link); saveAll(); }
        }
        // Generate QR for the link
        let qrHtml = '';
        try { const svg = await window.hubAPI?.generateQR?.(result.url, { width: 120, margin: 1 }); if (svg) qrHtml = svg; } catch {}
        const waMsg = t('bnpl.wa_message',{name:buyer.name,url:result.url,service:svc.name}) || `Hi ${buyer.name}, here is your payment link: ${result.url}`;
        res_el.innerHTML = `
          <div style="display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap;">
            <div>${qrHtml}</div>
            <div style="flex:1;min-width:120px;">
              <div style="word-break:break-all;font-size:var(--fs-eyebrow, 11px);margin-bottom:6px;"><a href="#" class="bnpl-open-link" data-url="${escapeHtml(result.url)}" style="color:var(--primary);">${escapeHtml(result.url)}</a></div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button class="btn ghost small bnpl-copy-link" data-url="${escapeHtml(result.url)}">${t('bnpl.copy_link')}</button>
                <button class="btn ghost small bnpl-share-wa" data-wa-phone="${escapeHtml(buyer.phone||'')}" data-wa-msg="${escapeHtml(waMsg)}">${t('bnpl.share_wa')}</button>
              </div>
            </div>
          </div>`;
        // What the customer is asked for, when it isn't the figure at the top.
        if (ask.currency !== ask.jobCurrency) {
          const line = document.createElement('div');
          line.style.marginBottom = '6px';
          line.textContent = t('bnpl.asks', { amount: fmtMoneyMinor(ask.amount, ask.currency) });
          res_el.prepend(line);
        }
        res_el.querySelectorAll('.bnpl-open-link').forEach(a => {
          a.addEventListener('click', e => { e.preventDefault(); window.hubAPI?.openExternal?.(a.dataset.url); });
        });
        res_el.querySelectorAll('.bnpl-copy-link').forEach(btn => {
          btn.addEventListener('click', async () => {
            const ok = await copyText(btn.dataset.url);
            window._toast?.(ok ? (window._t?.('bnpl.link_copied') || 'Copied')
                               : (window._t?.('common.copy_failed') || 'Copy failed'), ok ? 'success' : 'warning');
          });
        });
        res_el.querySelectorAll('.bnpl-share-wa').forEach(btn => {
          btn.addEventListener('click', () => { window.hubAPI?.shareWhatsApp?.({ phone: btn.dataset.waPhone, message: btn.dataset.waMsg, pdfPath: null }); });
        });
        toast(t('bnpl.link_generated'), 'success');
      } else {
        res_el.innerHTML = `<span style="color:var(--danger);font-size:var(--fs-meta, 12px);">✗ ${escapeHtml(result?.error || 'Failed')}</span>`;
      }
    });
  }

  // Info card clicks
  document.querySelectorAll('.bnpl-info-card').forEach(card => {
    card.addEventListener('click', e => { e.preventDefault(); window.hubAPI?.openExternal?.(card.dataset.url); });
  });
}

/** Sync LAN bind/enabled from the settings form when present (Start without Save). */
function syncLanApiFromFormIfPresent() {
  const section = $('#lanApiSection');
  if (!section) return;
  const prev = settings.lanApi || {};
  const bindEl = section.querySelector('#lan_bind_lan');
  const enabledEl = section.querySelector('#lan_enabled');
  const portEl = section.querySelector('#lan_port');
  settings.lanApi = {
    ...prev,
    ...(enabledEl ? { enabled: enabledEl.checked } : {}),
    ...(portEl ? { port: parseInt(portEl.value, 10) || prev.port || 3219 } : {}),
    ...(bindEl ? { bindLan: bindEl.checked } : {}),
  };
}

/** Online intake requires LAN bind — not localhost-only. */
function ensureLanNetworkAccess() {
  if (!settings.onlineEnabled && !settings.lanApi?.bindLan) return;
  settings.lanApi = {
    ...(settings.lanApi || {}),
    enabled: true,
    bindLan: true,
  };
}

async function startLanServer(opts) {
  syncLanApiFromFormIfPresent();
  ensureLanNetworkAccess();
  const lan = settings.lanApi || {};
  const bindLan = lan.bindLan || settings.onlineEnabled;
  // Windows, once: say Windows is about to ask, and what to tick (renderer/connect-help.js, A).
  // The start at launch passes { boot: true }: that server has opened before, so it is not said.
  if (bindLan && typeof window !== 'undefined' && window.KhaytConnectHelp) {
    try { await window.KhaytConnectHelp.beforeOpening(opts); } catch (_) { /* a notice never stops the server */ }
  }
  // Main reads the book from disk and will not start on one without settings
  // (#2592: it used to write an empty book over one it could not read). A save
  // still waiting out saveAll's 300 ms would not be there yet, so write it now.
  if (typeof flushSave === 'function') { try { await flushSave(); } catch (_) { /* main says why */ } }
  const res = await window.hubAPI?.startLanServer?.({
    port: lan.port || 3219,
    pin: lan.pin || '',
    bindLan: bindLan ? 'lan' : 'loopback',
  });
  const statusRow = $('#lanStatusRow');
  const qrWrap    = $('#lanQrWrap');
  if (res?.ok) {
    settings.lanApi = { ...settings.lanApi, enabled: true, bindLan: !res.loopbackOnly };
    if (res.intakeToken) settings.lanApi.intakeToken = res.intakeToken;
    else if (res.intakeTokenGenerated) settings.lanApi.intakeToken = STORE_SECRET_MASK;
    // Keep the plaintext PIN in memory so the Online panel can display it; mask after first save
    if (res.intakePin) settings.lanApi.intakePin = res.intakePin;
    else if (res.intakePinGenerated) settings.lanApi.intakePin = STORE_SECRET_MASK;
    if (res.calendarToken) settings.lanApi.calendarToken = res.calendarToken;
    else if (res.calendarTokenGenerated) settings.lanApi.calendarToken = STORE_SECRET_MASK;
    saveAll();
    const loopbackWarn = res.loopbackOnly
      ? `<div style="font-size:var(--fs-eyebrow, 11px);color:var(--warn);margin-top:6px;">${escapeHtml(t('lan.loopback_warn') || 'Listening on this computer only — enable “Listen on all network interfaces” for other devices on Wi‑Fi.')}</div>`
      : `<div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-top:6px;">${escapeHtml(t('lan.same_wifi_hint') || 'Other devices: same Wi‑Fi, open this URL. Test intake: /intake')}</div>`;
    if (statusRow) {
      statusRow.dataset.state = 'on';
      statusRow.innerHTML = `Active at <a href="#" class="lan-url-link" data-url="${escapeHtml(res.url)}" style="color:var(--primary);">${escapeHtml(res.url)}</a>${loopbackWarn}`;
      statusRow.querySelectorAll('.lan-url-link').forEach(a => { a.addEventListener('click', e => { e.preventDefault(); window.hubAPI?.openExternal?.(a.dataset.url); }); });
    }
    if (res.pinTooShort) {
      // The Mac refuses a short PIN too, so the phone and the queue page stop
      // opening until the shop sets a longer one.
      const msg = t('lan.pin_too_short', { n: 8 });
      if (statusRow) statusRow.insertAdjacentHTML('beforeend', `<div style="font-size:var(--fs-eyebrow, 11px);color:var(--danger);margin-top:6px;">${escapeHtml(msg)}</div>`);
      toast(msg, 'warning', 10000);
    }
    if (res.loopbackOnly && settings.onlineEnabled) {
      toast(t('lan.loopback_warn') || 'LAN is localhost-only — other devices cannot connect. Enable network listen in Settings → Online.', 'warning', 8000);
    }
    loadLanQr(res.url);
    refreshLanIntakePinLive();
    updateWebhookUrlDisplay(res.url);
    refreshOnlineIntakeUrlDisplay?.($('#onlineDetails'));
    renderOnlineCustomerLinks?.();
    renderWaitingOnlinePanel?.();
    renderOnlineSettings?.();
  } else if (res?.error === 'store_unreadable') {
    // Main refused to start on a book it could not read, and wrote nothing (#2592).
    if (statusRow) { statusRow.textContent = t('lan.store_unreadable'); statusRow.dataset.state = 'err'; }
    toast(t('lan.store_unreadable'), 'error', 12000);
  } else {
    if (statusRow) { statusRow.textContent = `Failed: ${res?.error || 'unknown error'}`; statusRow.dataset.state = 'err'; }
    toast((t('lan.start_failed') || 'LAN server failed to start') + ': ' + (res?.error || 'unknown'), 'error', 8000);
  }
}

function updateWebhookUrlDisplay(baseUrl) {
  const section = document.getElementById('lanWebhookSection');
  const display = document.getElementById('webhookUrlDisplay');
  if (!section || !display) return;
  const token = settings.lanApi?.webhookToken || '';
  if (!baseUrl || !token) { section.style.display = 'none'; return; }
  const firstMachine = machines[0];
  const machineId = firstMachine?.id || 'machine-id';
  const url = `${baseUrl}/api/webhook/printer/${encodeURIComponent(machineId)}`;
  display.textContent = url;
  let hint = section.querySelector('.webhook-token-hint');
  if (!hint) {
    hint = document.createElement('p');
    hint.className = 'webhook-token-hint';
    hint.style.cssText = 'font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin:6px 0 0;';
    display.insertAdjacentElement('afterend', hint);
  }
  hint.textContent = t('lan.webhook_header_hint') || 'Send webhook token via x-khayt-webhook-token header (not in URL)';
  section.style.display = 'block';
}

async function reconcileLanServerStatus() {
  const res = await window.hubAPI?.getLanUrl?.().catch(() => null);
  const live = !!res?.ok;
  settings.lanApi = { ...settings.lanApi, enabled: live };
  const statusRow = document.getElementById('lanStatusRow');
  if (statusRow) {
    if (live) {
      statusRow.dataset.state = 'on';
      statusRow.innerHTML = `Active at <a href="#" class="lan-url-link" data-url="${escapeHtml(res.url)}" style="color:var(--primary);">${escapeHtml(res.url)}</a>`;
      statusRow.querySelectorAll('.lan-url-link').forEach((a) => {
        a.addEventListener('click', (e) => { e.preventDefault(); window.hubAPI?.openExternal?.(a.dataset.url); });
      });
    } else if (!settings.lanApi?.enabled) {
      statusRow.textContent = 'Server stopped'; statusRow.dataset.state = 'off';
      document.getElementById('lanQrWrap')?.style && (document.getElementById('lanQrWrap').style.display = 'none');
    }
  }
  return live;
}

async function startTunnelFromSettings({ confirm = false } = {}) {
  if (!settings.lanApi?.enabled) {
    toast(t('lan.tunnel_need_server') || 'Start the LAN server first', 'warning');
    return { ok: false };
  }
  saveLanApiSettingsFromForm?.({ restartServer: false });
  const port = settings.lanApi?.port || 3219;
  if (confirm) {
    const confirmMsg = t('lan.tunnel_confirm_msg') || t('lan.tunnel_security_warning');
    if (!window.confirm(confirmMsg)) return { ok: false };
  }
  const tRow = document.getElementById('tunnelStatusRow');
  if (tRow) { tRow.textContent = 'Connecting…'; tRow.dataset.state = 'wait'; }
  const res = await window.hubAPI?.startTunnel?.(port, { acknowledgedRisk: true });
  if (res?.ok) {
    if (tRow) {
      tRow.dataset.state = 'on';
      tRow.innerHTML = `Active at <a href="#" class="lan-url-link" data-url="${escapeHtml(res.url)}" style="color:var(--primary)">${escapeHtml(res.url)}</a>`;
      tRow.querySelectorAll('.lan-url-link').forEach((a) => {
        a.addEventListener('click', (e) => { e.preventDefault(); window.hubAPI?.openExternal?.(a.dataset.url); });
      });
    }
    toast(t('lan.tunnel_active'), 'success');
    updateWebhookUrlDisplay(res.url);
  } else if (tRow) {
    tRow.textContent = res?.error || 'Failed to connect'; tRow.dataset.state = 'err';
    toast(res?.error || t('lan.tunnel_failed'), 'error');
  }
  return res;
}

async function refreshLanIntakePinLive() {
  const el = document.getElementById('lanIntakePinLive');
  const input = document.getElementById('lan_intake_pin');
  if (!el) return;
  const res = await window.hubAPI?.getLanUrl?.().catch(() => null);
  if (!res?.ok) {
    el.style.display = 'none';
    return;
  }
  if (res.intakePin) {
    settings.lanApi = { ...settings.lanApi, intakePin: res.intakePin };
    if (input && (!input.value || isSecretMasked(settings.lanApi.intakePin))) {
      input.value = res.intakePin;
    }
    el.style.display = 'block';
    el.textContent = (t('lan.intake_pin_live') || 'Current intake PIN (legacy): {pin}').replace('{pin}', res.intakePin);
  } else {
    el.style.display = 'none';
  }
}

async function loadLanQr(urlOverride) {
  const qrWrap = $('#lanQrWrap');
  if (!qrWrap) return;
  let url = urlOverride;
  if (!url) {
    const res = await window.hubAPI?.getLanUrl?.();
    if (!res?.ok) return;
    url = res.url;
  }
  const base = String(url || '').replace(/\/$/, '');
  const qrUrl = typeof intakeUrlFromBase === 'function' ? intakeUrlFromBase(base) : `${base}/intake`;
  let qrVisual = await window.hubAPI?.generateQR?.(qrUrl, { width: 150, dataUrl: true });
  if (!qrVisual) qrVisual = await window.hubAPI?.generateQR?.(qrUrl, { width: 150 });
  if (qrVisual) {
    qrWrap.style.display = 'block';
    const label = t('lan.qr_intake_label') || 'Scan from phone to open the customer intake form';
    const qrBlock = String(qrVisual).startsWith('data:')
      ? `<img src="${qrVisual}" alt="QR code" width="150" height="150" style="display:block;border-radius:var(--r-sm, 8px);">`
      : qrVisual;
    qrWrap.innerHTML = `<div style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin-bottom:6px;">${escapeHtml(label)} <span style="font-size:var(--fs-eyebrow, 11px);opacity:0.7;">(tap QR to copy URL)</span></div>
      <div style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-bottom:4px;">${escapeHtml(t('lan.qr_url_hint') || 'Open this exact link on your phone (same Wi‑Fi). It must end with /intake')}</div>
      <div style="font-size:var(--fs-body, 13px);margin-bottom:8px;padding:8px 10px;background:var(--bg);border:1px solid var(--border);border-radius:var(--radius);word-break:break-all;"><a href="#" class="lan-qr-url-link" data-url="${escapeHtml(qrUrl)}" style="color:var(--primary);font-weight:600;">${escapeHtml(qrUrl)}</a></div>
      <div id="lanQrSvgWrap" style="cursor:pointer;display:inline-block;" title="Click to copy URL">${qrBlock}</div>`;
    qrWrap.querySelector('.lan-qr-url-link')?.addEventListener('click', (e) => {
      e.preventDefault();
      window.hubAPI?.openExternal?.(e.currentTarget.dataset.url);
    });
    document.getElementById('lanQrSvgWrap')?.addEventListener('click', async () => {
      await copyAndToast(qrUrl, t('common.copied') || 'URL copied to clipboard');
    });
  }
}

/* ============================================================
   Round 12 — Feature 8: Accounting Export (double-entry CSV)
   ============================================================ */
function exportAccountingCSV() {
  const rows = [['Date','DocNumber','Type','Description','Account','Debit','Credit','VAT','Currency']];
  // Per-order currency, not the shop's base symbol. Stamping the base symbol on every row
  // while emitting the order's own price exported a 1,200 USD invoice as "1200.00, SAR" —
  // every other money path uses orderCurrency(), and lib/accounting-export.js carries the
  // invoice's own currency per row. This renderer copy was the odd one out.
  const rowCur = (o) => (typeof orderCurrency === 'function' ? orderCurrency(o) : currencySymbol());
  const cur = currencySymbol(); // base currency — used by the expense rows below

  // Each finished job's entries: lib/journal-rows.js (invoice, credit notes, cash, gift cards, the
  // void, money after a void as the customer's credit, refunds of it, and a carry onto this job with
  // its later adjustment), so every job balances and Customer Credit / A/R net to what the book says.
  printLog.filter(o => KhaytOrderStatus.isFinished(o)).forEach(o => {
    // The job's own tax, as its invoice was issued (lib/tax.js profileForOrder, #3120): today's split
    // booked 1000 + 15% as 1200 of receivable after a move to 20%, while 1150 is owed.
    const profile = KhaytTax.profileForOrder(o, settings);
    for (const r of KhaytJournalRows.journalRowsFor(o, {
      orders: printLog, settings, clients, currency: rowCur(o), today: localDateStr(),
      docText: escapeHtml, jobRef,
      net: (p) => { const t = KhaytTax.computeTax(p, profile); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; },
    })) rows.push(r);
  });

  // Expense entries
  // The account is what the category MEANS (lib/expense-book.js
  // `categoryOf`): a phone's old `power` row posts to Expense: electricity.
  const catOf = (e) => (typeof KhaytExpenseBook !== 'undefined' ? KhaytExpenseBook.categoryOf(e) : e.category);
  expenses.forEach(e => {
    rows.push([e.date||'', e.id||'', 'Expense', escapeHtml(e.note||e.category||'Expense'), `Expense: ${escapeHtml(catOf(e)||'Other')}`, (+e.amount||0).toFixed(2), '', '', cur]);
    rows.push([e.date||'', e.id||'', 'Expense', escapeHtml(e.note||e.category||'Expense'), 'Cash / Bank', '', (+e.amount||0).toFixed(2), '', cur]);
  });

  downloadBlob(new Blob([rows.map(r => r.map(csvEsc).join(',')).join('\n')], { type: 'text/csv' }), 'khayt-accounting-journal.csv');
  // Not inside the CSV (a free-text row breaks an accounting import): said once, as it downloads.
  toast(t('an.accounting_reimport_note'), 'info', 9000);
  toast(t('notify.journal_exported'), 'success');
}

/* ============================================================
   Round 12 — Feature 9: Saved filter presets
   ============================================================ */

/* ============================================================
   Round 12 — Feature 10: Per-job internal comment thread
   ============================================================ */
// `host`: where to draw it. The old editor's section by default; the job page
// passes its own Comments card (renderer/job-page-cards.js).
function renderOrderComments(orderId, host) {
  const el = host || $('#orderCommentsSection');
  if (!el) return;
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const comments = order.comments || [];
  const opName = settings.activeOperatorId
    ? (operators.find(op => op.id === settings.activeOperatorId)?.name || t('comments.operator'))
    : (shopName() || t('comments.admin'));

  el.innerHTML = `
    <div id="commentFeed" style="max-height:260px;overflow-y:auto;margin-bottom:12px;display:flex;flex-direction:column;gap:8px;">
      ${comments.length === 0 ? `<p style="color:var(--text-muted);font-size:var(--fs-meta, 12.5px);margin:0;">${escapeHtml(t('comments.none'))}</p>` :
        comments.map(c => `
          <div style="background:var(--bg-elev);border-radius:var(--radius);padding:8px 12px;border-inline-start:3px solid var(--primary);">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
              <span style="font-size:var(--fs-meta, 12px);font-weight:600;color:var(--primary);">${escapeHtml(c.authorName||'—')}</span>
              <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${new Date(c.createdAt).toLocaleString()}</span>
            </div>
            <p style="margin:0;font-size:var(--fs-body, 13px);white-space:pre-wrap;">${escapeHtml(c.text)}</p>
          </div>`).join('')
      }
    </div>
    <div style="display:flex;gap:8px;align-items:flex-end;">
      <textarea id="commentInput" rows="2" placeholder="${escapeHtml(t('comments.placeholder'))}" style="flex:1;resize:vertical;font-size:var(--fs-body, 13px);"></textarea>
      <button class="btn primary" id="btnPostComment">${escapeHtml(t('comments.post'))}</button>
    </div>`;

  // Auto-scroll to bottom
  const feed = el.querySelector('#commentFeed');
  if (feed) feed.scrollTop = feed.scrollHeight;

  el.querySelector('#btnPostComment')?.addEventListener('click', () => {
    const text = el.querySelector('#commentInput')?.value?.trim();
    if (!text) return;
    if (!order.comments) order.comments = [];
    order.comments.push({
      id: Date.now().toString(36),
      authorName: opName,
      text,
      createdAt: new Date().toISOString(),
    });
    saveAll();
    if (el.isConnected) renderOrderComments(orderId, el);
  });
}

/* ============================================================
   Feature 7: Shareable order status page (local HTML export)
   ============================================================ */
async function exportOrderStatusPage(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  ensureTrackingToken(order);
  const bizName = shopField('biz') || 'Khayt';
  const accentColor = safeCssColor(settings.invAccentColor, '#5E2E14');

  // qc and delivered were missing here too, and the fallback prints the raw key
  // — so a customer read "qc" and "delivered" as the status of their order.
  const STATUS_LABELS = {
    quote:     'Quote',
    pending:   'Pending',
    on_hold:   'On Hold',
    printing:  'Printing',
    post:      'Post-Processing',
    qc:        'Final Checks',
    completed: 'Completed',
    delivered: 'Delivered',
  };

  // One shared progress map — see lib/order-progress.js. This used to be
  // STATUS_ORDER.indexOf(order.status), and `qc` and `delivered` were not in
  // that list: indexOf returned -1, every step compared false, and a customer
  // who had ALREADY RECEIVED their print saw a tracker with nothing reached.
  const curIdx = KhaytOrderProgress.progressIndex(order.status);
  const stepsHtml = ['Quote', 'Pending', 'Printing', 'Post-Processing', 'Completed']
    .map((lbl, i) => {
      const stepStatus = KhaytOrderProgress.STEPS[i];
      const done    = KhaytOrderProgress.stepReached(order.status, i);
      const current = curIdx === i;
      return `<div style="display:flex;flex-direction:column;align-items:center;flex:1;">
        <div style="width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:var(--fs-head, 16px);font-weight:700;
          background:${done ? accentColor : '#e5e7eb'};color:${done ? '#fff' : '#9ca3af'};
          ${current ? 'box-shadow:0 0 0 4px ' + accentColor + '33;' : ''}">
          ${done ? '✓' : (i + 1)}
        </div>
        <div style="font-size:var(--fs-eyebrow, 11px);margin-top:6px;text-align:center;color:${done ? '#111827' : '#9ca3af'};font-weight:${current ? '700' : '400'};">${lbl}</div>
      </div>`;
    });
  const connectors = stepsHtml.map((s, i) => i < stepsHtml.length - 1
    ? s + `<div style="flex:0 0 24px;height:2px;background:${curIdx > i ? accentColor : '#e5e7eb'};margin-top:15px;"></div>`
    : s
  ).join('');

  const isReady = KhaytOrderStatus.isFinished(order);
  const msg = isReady
    ? 'Your order is ready for pickup / delivery!'
    : order.status === 'on_hold'
      ? `Your order is temporarily on hold.${order.holdReason ? ' Reason: ' + escapeHtml(order.holdReason) : ''}`
      : 'Your order is being processed. We\'ll notify you when it\'s ready.';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Order Status — ${escapeHtml(jobRef(order))}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f9fafb; color: #111827; padding: 24px 16px; }
    .card { background: #fff; border-radius: 16px; box-shadow: 0 2px 16px rgba(0,0,0,0.08); max-width: 480px; margin: 0 auto; overflow: hidden; }
    .header { background: ${accentColor}; color: #fff; padding: 24px; }
    .header h1 { font-size: 22px; font-weight: 700; }
    .header p { font-size: 13px; opacity: 0.8; margin-top: 4px; }
    .body { padding: 24px; }
    .info-row { display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px; }
    .info-row:last-child { border-bottom: none; }
    .info-label { color: #6b7280; }
    .info-value { font-weight: 600; }
    .stepper { display: flex; align-items: flex-start; margin: 24px 0; }
    .message { background: ${isReady ? '#d1fae5' : '#fffbeb'}; border-inline-start: 4px solid ${isReady ? '#10b981' : '#f59e0b'}; padding: 14px 16px; border-radius: 8px; margin-top: 16px; font-size: 14px; color: #374151; }
    .footer { text-align: center; padding: 16px 24px; background: #f9fafb; font-size: 12px; color: #9ca3af; border-top: 1px solid #f3f4f6; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <h1>${escapeHtml(bizName)}</h1>
      <p>Order Status Update</p>
    </div>
    <div class="body">
      <div class="stepper">${connectors}</div>
      <div class="info-row"><span class="info-label">Order #</span><span class="info-value">${escapeHtml(jobRef(order))}</span></div>
      <div class="info-row"><span class="info-label">Project</span><span class="info-value">${escapeHtml(order.project || '—')}</span></div>
      <div class="info-row"><span class="info-label">Status</span><span class="info-value">${escapeHtml(STATUS_LABELS[order.status] || order.status)}</span></div>
      ${order.dueDate ? `<div class="info-row"><span class="info-label">Estimated completion</span><span class="info-value">${escapeHtml(order.dueDate)}</span></div>` : ''}
      <div class="message">${msg}</div>
    </div>
    <div class="footer">Generated by ${escapeHtml(bizName)} · ${new Date().toLocaleDateString(localeTag())}</div>
  </div>
</body>
</html>`;

  if (window.hubAPI?.saveHtml) {
    await window.hubAPI.saveHtml(html, `order-status-${order.id}.html`);
    toast(t('ord.status_page_saved'), 'success');
  } else {
    // Fallback: download as blob
    downloadBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), `order-status-${order.id}.html`);
    toast(t('ord.status_page_saved'), 'success');
  }
}

/* ============================================================
   New 8-pack Feature 6: Split order across machines
   ============================================================ */

/* ============================================================
   New 8-pack Feature 8: Auto-export status page on status change
   ============================================================ */
async function autoExportStatusPage(order) {
  if (!order || !order.clientId) return;
  if (!window.hubAPI?.writeStatusPage) return;
  try {
    // Build the same HTML as exportOrderStatusPage but don't open it
    const bizName = shopField('biz') || 'Khayt';
    const accentColor = safeCssColor(settings.invAccentColor, '#5E2E14');
    // Same shared map as exportOrderStatusPage — see lib/order-progress.js.
    const curIdx = KhaytOrderProgress.progressIndex(order.status);
    const stepsHtml = ['Quote', 'Pending', 'Printing', 'Post-Processing', 'Completed']
      .map((lbl, i) => {
        const stepStatus = KhaytOrderProgress.STEPS[i];
        const done    = KhaytOrderProgress.stepReached(order.status, i);
        const current = curIdx === i;
        return `<div style="display:flex;flex-direction:column;align-items:center;flex:1;">
          <div style="width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:var(--fs-head, 16px);font-weight:700;
            background:${done ? accentColor : '#e5e7eb'};color:${done ? '#fff' : '#9ca3af'};
            ${current ? 'box-shadow:0 0 0 4px ' + accentColor + '33;' : ''}">
            ${done ? '✓' : (i + 1)}
          </div>
          <div style="font-size:var(--fs-eyebrow, 11px);margin-top:6px;text-align:center;color:${done ? '#111827' : '#9ca3af'};font-weight:${current ? '700' : '400'};">${lbl}</div>
        </div>`;
      });
    const connectors = stepsHtml.map((s, i) => i < stepsHtml.length - 1
      ? s + `<div style="flex:0 0 24px;height:2px;background:${curIdx > i ? accentColor : '#e5e7eb'};margin-top:15px;"></div>`
      : s
    ).join('');
    const isReady = KhaytOrderStatus.isFinished(order);
    const msg = isReady
      ? 'Your order is ready for pickup / delivery!'
      : order.status === 'on_hold'
        ? `Your order is temporarily on hold.${order.holdReason ? ' Reason: ' + escapeHtml(order.holdReason) : ''}`
        : 'Your order is being processed. We\'ll notify you when it\'s ready.';
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>Order Status — ${escapeHtml(jobRef(order))}</title>
<style>* { box-sizing: border-box; margin: 0; padding: 0; }body { font-family: -apple-system, sans-serif; background: #f9fafb; color: #111827; padding: 24px 16px; }.card { background: #fff; border-radius: 16px; box-shadow: 0 2px 16px rgba(0,0,0,0.08); max-width: 480px; margin: 0 auto; overflow: hidden; }.header { background: ${accentColor}; color: #fff; padding: 24px; }.header h1 { font-size: 22px; font-weight: 700; }.body { padding: 24px; }.info-row { display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px; }.info-label { color: #6b7280; }.info-value { font-weight: 600; }.stepper { display: flex; align-items: flex-start; margin: 24px 0; }.message { background: ${isReady ? '#d1fae5' : '#fffbeb'}; border-inline-start: 4px solid ${isReady ? '#10b981' : '#f59e0b'}; padding: 14px 16px; border-radius: 8px; margin-top: 16px; font-size: 14px; color: #374151; }.footer { text-align: center; padding: 16px 24px; background: #f9fafb; font-size: 12px; color: #9ca3af; border-top: 1px solid #f3f4f6; }</style></head><body>
<div class="card"><div class="header"><h1>${escapeHtml(bizName)}</h1><p>Order Status Update</p></div>
<div class="body"><div class="stepper">${connectors}</div>
<div class="info-row"><span class="info-label">Order #</span><span class="info-value">${escapeHtml(jobRef(order))}</span></div>
<div class="info-row"><span class="info-label">Project</span><span class="info-value">${escapeHtml(order.project || '—')}</span></div>
<div class="info-row"><span class="info-label">Status</span><span class="info-value">${escapeHtml(order.status)}</span></div>
${order.dueDate ? `<div class="info-row"><span class="info-label">Due</span><span class="info-value">${escapeHtml(order.dueDate)}</span></div>` : ''}
<div class="message">${escapeHtml(msg)}</div></div>
<div class="footer">Generated by ${escapeHtml(bizName)} · ${new Date().toLocaleDateString(localeTag())}</div></div></body></html>`;
    const filePath = await window.hubAPI.writeStatusPage(html, order.id);
    return filePath || null;
  } catch (e) { console.error('autoExportStatusPage error', e); return null; }
}

async function openSavedStatusPage(orderId) {
  if (!window.hubAPI?.writeStatusPage || !window.hubAPI?.openFile) return;
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const filePath = await autoExportStatusPage(order);
  if (filePath) {
    await window.hubAPI.openFile(filePath);
  }
  toast(t('ord.status_page_open'), 'success');
}

// Feature G1: Customer Portal QR modal (LAN) + Khayt Cloud public status link.
async function openCustomerPortalModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;

  const cloudOn = !!(settings.cloud?.enabled && settings.cloud?.shopId);
  const cloudBtn = cloudOn
    ? `<button class="btn small" id="portalCloudPublish">${escapeHtml(t('ord.portal_cloud_publish') || '☁ Publish public link (Khayt Cloud)')}</button>`
    : '';
  const wireCloud = (modal) => modal.querySelector('#portalCloudPublish')
    ?.addEventListener('click', () => publishOrderToCloudPortal(orderId)); // replaces this modal

  const lanInfo = await window.hubAPI?.getLanUrl?.();
  if (!lanInfo?.ok) {
    openFormModal({
      title: t('ord.portal_qr_title') || 'Customer Portal QR',
      noSave: true,
      sizeLg: false,
      bodyHtml: `
        <div style="text-align:center;padding:16px 0;">
          <div style="font-size:32px;margin-bottom:12px;">${cloudOn ? '☁' : '⚠'}</div>
          <p style="${cloudOn ? '' : 'color:var(--warning);'}font-weight:600;margin-bottom:8px;">${escapeHtml(t('lan.not_running') || 'LAN server is not running')}</p>
          <p style="font-size:var(--fs-body, 13px);color:var(--text-muted);margin-bottom:16px;">${escapeHtml(cloudOn ? (t('ord.portal_cloud_hint') || 'Publish a public status link via Khayt Cloud — works anywhere, no LAN needed.') : (t('lan.start_hint') || 'Start the LAN server in Settings first'))}</p>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            <button type="button" class="btn ${cloudOn ? '' : 'primary'}" data-act="open-settings-from-modal">${escapeHtml(t('nav.settings') || 'Go to Settings')}</button>
            ${cloudBtn}
          </div>
        </div>`,
      onMount(modal) { wireCloud(modal); },
    });
    return;
  }

  const url = buildLanOrderTrackingUrl(lanInfo.url, order);
  let qrHtml = '';
  try {
    const qrDataUrl = await window.hubAPI.generateQR(url, { width: 200, dataUrl: true });
    if (qrDataUrl) qrHtml = `<img src="${escapeHtml(qrDataUrl)}" alt="QR" style="width:200px;height:200px;display:block;margin:0 auto;">`;
  } catch(e) { /* silent */ }

  openFormModal({
    title: t('ord.portal_qr_title') || 'Customer Portal QR',
    noSave: true,
    sizeLg: false,
    bodyHtml: `
      <div style="text-align:center;padding:12px 0;">
        ${qrHtml || '<p style="color:var(--text-muted);">QR unavailable</p>'}
        <p style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin:12px 0 6px;word-break:break-all;">${escapeHtml(url)}</p>
        <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:8px;">
          <button class="btn small" id="portalQrCopy">${escapeHtml(t('common.copy') || 'Copy URL')}</button>
          <button class="btn small primary" id="portalQrWa">${escapeHtml(t('inv.share_whatsapp') || 'Share WhatsApp')}</button>
          ${cloudBtn}
        </div>
        ${cloudOn ? `<p style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);margin-top:8px;">${escapeHtml(t('ord.portal_cloud_note') || 'The cloud link works outside your network.')}</p>` : ''}
      </div>`,
    onMount(modal) {
      modal.querySelector('#portalQrCopy')?.addEventListener('click', async () => {
        if (await copyText(url)) toast(t('common.copied') || 'Copied!', 'success');
        else toast(url, 'info', 6000);
      });
      modal.querySelector('#portalQrWa')?.addEventListener('click', async () => {
        const waMsg = `${t('ord.portal_track_msg') || 'Track your order'}: ${url}`;
        const cl = order.clientId ? clients.find(c => c.id === order.clientId) : null;
        const phone = cl?.phone || '';
        if (window.hubAPI?.shareWhatsApp) {
          await window.hubAPI.shareWhatsApp({ phone, message: waMsg, pdfPath: null });
        } else {
          const waUrl = `https://wa.me/?text=${encodeURIComponent(waMsg)}`;
          window.open(waUrl, '_blank');
        }
      });
      wireCloud(modal);
    },
  });
}

const CLOUD_PORTAL_STATUS_LABELS = {
  quote: 'Quote', pending: 'Pending', on_hold: 'On hold',
  printing: 'Printing', post: 'Post-processing', qc: 'Final checks',
  completed: 'Completed', delivered: 'Delivered',
};

/** AI assist: draft a customer message for an order (status update, quote
 *  follow-up, payment reminder, …). Uses the existing aiExtract IPC + the
 *  owner's Anthropic key. The draft is always editable before sending. */
async function aiDraftReply(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const ai = settings.ai || {};
  if (!ai.apiKey || !window.KhaytAiPrivacy.isFeatureEnabled(ai, 'reply')) {
    toast(t('ai.reply_need_key') || 'Enable AI assist (with your API key) in Settings first', 'error');
    return;
  }
  if (typeof KhaytAiReply === 'undefined') { toast(t('common.feature_missing'), 'error'); return; }
  const client = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  const cur = (typeof orderCurrencySymbol === 'function') ? orderCurrencySymbol(order) : ((typeof currencySymbol === 'function') ? currencySymbol() : '');
  const intents = KhaytAiReply.REPLY_INTENTS;

  const generate = async (intent, extra, statusEl) => {
    statusEl.textContent = t('ai.reply_drafting') || 'Drafting…';
    try {
      const system = KhaytAiReply.buildReplySystem({ shopName: shopField('biz') || 'Khayt', lang: settings.lang });
      const request = KhaytAiReply.buildReplyRequest({ order, client, intent, currency: cur, extra });
      const r = await khaytAiExtract({ apiKey: ai.apiKey, model: ai.model || 'claude-opus-5-6', task: 'reply', system, request, schema: KhaytAiReply.REPLY_SCHEMA });
      if (!r || !r.ok || !r.draft) return { ok: false, error: (r && r.error) || 'AI request failed' };
      return { ok: true, message: KhaytAiReply.pickMessage(r.draft) };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  };

  const intentOpts = intents.map(i =>
    `<option value="${escapeHtml(i.id)}">${escapeHtml(t('ai.reply_intent_' + i.id) || i.label)}</option>`).join('');

  openFormModal({
    title: t('ai.reply_title') || 'Draft message with AI',
    saveLabel: t('ai.reply_generate') || 'Generate',
    bodyHtml: `
      <label>${escapeHtml(t('ai.reply_intent') || 'What kind of message?')}</label>
      <select id="arIntent">${intentOpts}</select>
      <label style="margin-top:8px;">${escapeHtml(t('ai.reply_extra') || 'Extra note (optional)')}</label>
      <input type="text" id="arExtra" placeholder="${escapeHtml(t('ai.reply_extra_ph') || 'e.g. mention free delivery this week')}">
      <p id="arStatus" style="font-size:var(--fs-meta, 12px);color:var(--text-muted);min-height:14px;margin:8px 0 0;"></p>
      <textarea id="arDraft" rows="5" style="width:100%;margin-top:6px;display:none;"></textarea>
      <div id="arSend" style="display:none;gap:8px;flex-wrap:wrap;margin-top:8px;">
        <button type="button" class="btn small" id="arCopy">${escapeHtml(t('common.copy') || 'Copy')}</button>
        <button type="button" class="btn small primary" id="arWa">${escapeHtml(t('inv.share_whatsapp') || 'Share WhatsApp')}</button>
        ${client?.email ? `<button type="button" class="btn small" id="arEmail">${escapeHtml(t('ai.reply_email') || 'Email')}</button>` : ''}
      </div>`,
    onMount(modal) {
      const draftEl = modal.querySelector('#arDraft');
      modal.querySelector('#arCopy')?.addEventListener('click', async () => {
        if (await copyText(draftEl.value)) toast(t('common.copied') || 'Copied!', 'success');
        else toast(draftEl.value, 'info', 6000);
      });
      modal.querySelector('#arWa')?.addEventListener('click', async () => {
        const msg = draftEl.value;
        if (window.hubAPI?.shareWhatsApp) await window.hubAPI.shareWhatsApp({ phone: client?.phone || '', message: msg, pdfPath: null });
        else window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
      });
      modal.querySelector('#arEmail')?.addEventListener('click', () => {
        const subj = (shopField('biz') || 'Khayt') + ' — ' + (order.project || jobRef(order));
        // encodeURIComponent the ADDRESS too. A client's email is not the shop's
        // text: the LAN intake form accepts one from anyone who can reach it and
        // stores it after nothing but trim+slice(500). An address ending
        // `...?bcc=someone@else` injected a header into the shop's own reply and
        // copied it to a stranger, in a compose window that looked normal.
        window.hubAPI?.openExternal?.(
          `mailto:${encodeURIComponent(client.email || '')}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(draftEl.value)}`);
      });
    },
    // "Generate" fills the draft area for editing instead of closing.
    async onSave(modal) {
      const intent = modal.querySelector('#arIntent').value;
      const extra = modal.querySelector('#arExtra').value.trim();
      const status = modal.querySelector('#arStatus');
      const draftEl = modal.querySelector('#arDraft');
      const r = await generate(intent, extra, status);
      if (!r.ok) { status.textContent = '✗ ' + r.error; status.style.color = 'var(--danger)'; return false; }
      status.textContent = t('ai.reply_review') || 'Review & edit, then send:';
      status.style.color = 'var(--text-muted)';
      draftEl.value = r.message; draftEl.style.display = 'block';
      modal.querySelector('#arSend').style.display = 'flex';
      return false; // keep the modal open for editing/sending
    },
  });
}

/** Publish an order's status to Khayt Cloud as a public link (owner-curated,
 *  plaintext — only what's shown below; the rest of your data stays encrypted). */
/** Build the owner-curated portal payload for an order (plaintext, minimal).
 *
 *  The payload is `lib/portal-refresh.js`, so the Mac app publishes the same
 *  words to the same link instead of a second app's idea of them. What stays
 *  here is only what a host knows: the shop's name and address in the language
 *  it reads, and the five timeline words. */
function buildPortalPayload(order) {
  return KhaytPortalRefresh.payloadFor(order, {
    settings, clients, orders: printLog, today: localDateStr(),
    shopName: shopField('biz') || 'Khayt',
    shopAddress: shopField('addr') || '',
    stages: [
      t('track.received') || 'Received',
      t('track.printing') || 'Printing',
      t('track.finishing') || 'Finishing',
      t('track.done') || 'Done',
      t('track.ready') || 'Ready for pickup',
    ],
  });
}

/** What every published page is built from. */
function portalPageCtx() {
  return {
    settings, clients, orders: printLog, today: localDateStr(),
    shopName: shopField('biz') || 'Khayt',
    shopAddress: shopField('addr') || '',
    stages: [
      t('track.received') || 'Received',
      t('track.printing') || 'Printing',
      t('track.finishing') || 'Finishing',
      t('track.done') || 'Done',
      t('track.ready') || 'Ready for pickup',
    ],
    now: Date.now(),
  };
}

/** Every published job's page as it stands (lib/portal-refresh.js pageOf): id to text. */
function publishedPages() {
  const ctx = portalPageCtx();
  const pages = new Map();
  for (const o of printLog) { const page = o && KhaytPortalRefresh.pageOf(o, ctx); if (page) pages.set(o.id, page); }
  return pages;
}

/**
 * A phone's change was just read into the book: the phone publishes nothing itself, so each page it
 * changed (a payment, "it wasn't paid", a status) is published again here. `before` is publishedPages()
 * from before the read. One at a time; a failure is retried like any other. A page another computer
 * published last is only marked: that one sends it, or this one later (portal-watch.js portalPageTurn).
 * Resolves to the ids sent.
 */
async function republishMovedPages(before) {
  const moved = [...publishedPages()].filter(([id, page]) => before.get(id) !== page).map(([id]) => id);
  if (moved.length && typeof adoptSelf === 'function') await adoptSelf();
  const sent = [];
  let marked = false;
  for (const id of moved) {
    const o = printLog.find((x) => x && x.id === id);
    const by = typeof portalPageTurn === 'function' ? KhaytPortalRefresh.pageBy(o) : null;
    if (by && by.id !== knownComputer()) {
      // Marked first: the shorter wait of a phone's change runs from here, and its look is set by the mark.
      if (o.portalRepublishOwed !== true) { o.portalRepublishOwed = true; marked = true; }
      if (!portalPageTurn(o, Date.now())) continue;
    }
    sent.push(id);
    await republishPortalIfPublished(id, { still: true });
  }
  if (marked) saveAll();
  return sent;
}

/** Keep a published portal link current: re-publish when the order changes
 *  (e.g. status advances). No-op unless the order is published + cloud is on.
 *  Fire-and-forget; never blocks the caller. */
/**
 * Publish the job's portal page again, when it is published. → a promise of 'published' (the cloud
 * answered 2xx), 'skipped' (nothing to publish: not published, cloud off, trial out, no job) or
 * 'failed' (#3049 review). A FAILED republish marks the job `portalRepublishOwed` (saved), and the
 * portal look (renderer/portal-watch.js) tries it again until it goes through: the page and the
 * `due` the cloud matches payments against must not stay on an old figure because one PUT failed.
 */
function republishPortalIfPublished(orderId, { still = false } = {}) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return Promise.resolve('skipped');
  // The guards are `lib/portal-refresh.js`'s now — published at all, a token to
  // publish under, cloud on with a shop id, and a portal trial that has not run
  // out. They were written out here AND in `order-status.outboundFor`, which
  // never checked the trial, so the two disagreed about whether a move on a
  // published job reached anybody. One rule, asked by both.
  //
  // Still silent on a no: this fires on every status change, and a toast per
  // kanban drag would be its own bug.
  const req = KhaytPortalRefresh.requestFor(order, portalPageCtx());
  // Assign a lib/portal-refresh.js answer onto the job (undefined = remove), and save when it moved.
  const settle = (fields) => {
    let moved = false;
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) { if (k in order) { delete order[k]; moved = true; } }
      else if (order[k] !== v) { order[k] = v; moved = true; }
    }
    if (moved) saveAll();
  };
  if (!req) {
    // Nothing to publish now (unpublished, cloud off): nothing is owed either.
    settle(KhaytPortalRefresh.republishSettled());
    return Promise.resolve('skipped');
  }
  const c = settings.cloud || {};
  // This computer's page from here on, saved with the change that moved it (lib/portal-refresh.js publishedBy).
  // `still`: nothing here changed the job, so its own mark stays as it is and nothing is written, unless the
  // shop's details have changed since.
  const self = typeof knownComputer === 'function' ? knownComputer() : undefined;
  const by = KhaytPortalRefresh.pageBy(order);
  const print = KhaytPortalRefresh.shopPrint(settings);
  const marked = by && by.id === self && order.portalPageBy.shop === print.shop && order.portalPageBy.pay === print.pay;
  if (self && !(still && marked)) settle(KhaytPortalRefresh.publishedBy(order, self, Date.now(), print));
  return Promise.resolve(window.hubAPI.cloudPublish({
    url: c.url, shopId: c.shopId, token: c.token,
    pubToken: req.pubToken, kind: req.kind, payload: req.payload,
    customerEmail: req.customerEmail, intakeId: req.intakeId, due: req.due,
  })).then((r) => (r && r.ok ? 'published' : Promise.reject(Object.assign(new Error((r && r.error) || 'publish failed'), { status: r && r.status }))))
    .then(() => {
      settle(KhaytPortalRefresh.republishSettled());
      return 'published';
    })
    .then((said) => { if (typeof takeDownIfDeleted === 'function') takeDownIfDeleted(order); return said; })
    .catch((e) => {
      console.error('portal auto-refresh:', e);
      // Retried later with a growing wait; refused (4xx) five times running, it stops and the job
      // page says the customer's page was not updated (lib/portal-refresh.js republishFailed).
      settle(KhaytPortalRefresh.republishFailed(order, { status: e && e.status, now: Date.now() }));
      return 'failed';
    });
}

/** Owner view + reply for an order's portal message thread (cloud). */
async function openPortalMessages(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  const c = settings.cloud || {};
  if (!(c.enabled && c.shopId) || !order.trackingToken) { toast(t('pm.need_publish') || 'Publish this order to the portal first', 'info'); return; }

  const render = async (modal) => {
    const body = modal.querySelector('#pmBody');
    let msgs = [], err = '';
    try {
      const r = await window.hubAPI.cloudPortalMessages({ url: c.url, shopId: c.shopId, token: order.trackingToken, authToken: c.token });
      if (r && r.ok) msgs = r.messages || [];
      // This read is authenticated now, so it can fail for a reason worth
      // acting on — a token that no longer works. Swallowing that showed the
      // same "No messages yet." as a thread nobody has written in.
      else err = (r && r.error) || (t('pm.load_failed') || 'Could not load messages');
    } catch (e) { err = String((e && e.message) || e); }
    const emptyLine = err
      ? `<div style="color:var(--danger);font-size:var(--fs-body, 13px);">${escapeHtml(err)}</div>`
      : `<div style="color:var(--text-muted);font-size:var(--fs-body, 13px);">${escapeHtml(t('pm.empty') || 'No messages yet.')}</div>`;
    const thread = msgs.length ? msgs.map(m => {
      const mine = m.from === 'shop';
      return `<div style="align-self:${mine ? 'flex-end' : 'flex-start'};max-width:80%;background:${mine ? 'var(--primary)' : 'var(--bg-elev)'};color:${mine ? '#fff' : 'var(--text)'};border:1px solid var(--border-soft);border-radius:var(--r-md, 12px);padding:7px 11px;font-size:var(--fs-body, 13px);">${escapeHtml(m.text)}</div>`;
    }).join('') : emptyLine;
    body.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:8px;max-height:300px;overflow-y:auto;margin-bottom:12px;">${thread}</div>
      <div style="display:flex;gap:8px;">
        <input id="pmText" type="text" maxlength="2000" placeholder="${escapeHtml(t('pm.reply_ph') || 'Write a reply…')}" style="flex:1;">
        <button id="pmSend" class="btn small primary">${escapeHtml(t('pm.send') || 'Send')}</button>
      </div>`;
    const send = async () => {
      const txt = body.querySelector('#pmText').value.trim();
      if (!txt) return;
      const r = await window.hubAPI.cloudPortalReply({ url: c.url, shopId: c.shopId, token: order.trackingToken, authToken: c.token, text: txt });
      if (r && r.ok) render(modal); else toast((r && r.error) || 'Failed', 'error');
    };
    body.querySelector('#pmSend').addEventListener('click', send);
    body.querySelector('#pmText').addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
  };

  openFormModal({
    title: (t('pm.title') || 'Portal messages') + ' · ' + escapeHtml(jobRef(order)),
    noSave: true,
    bodyHtml: `<div id="pmBody"><p style="color:var(--text-muted);">${escapeHtml(t('common.loading') || '…')}</p></div>`,
    onMount(modal) { render(modal); },
  });
}

/**
 * Where this shop stands on the free tier's portal trial.
 *
 * Guarded on the global because integrations.js is shared with the other
 * flavor, which has no commerce and loads no plan modules — same pattern as
 * KhaytTiers in build.js. A missing module means "no trial to enforce", which
 * is the safe direction: it can only ever leave the portal working.
 */
function portalTrialNow() {
  if (typeof KhaytPortalTrial === 'undefined') return null;
  const Trial = KhaytPortalTrial;
  const c = settings.cloud || {};
  const betaFree = (typeof KhaytCloudPlans !== 'undefined') ? KhaytCloudPlans.isBetaFree() : true;
  return Trial.portalTrialState({
    betaFree,
    subscribed: c.planActive === true,
    startedAt: c.portalTrialStartedAt || null,
    now: Date.now(),
  });
}

/**
 * Gate + clock start for publishing to the portal.
 *
 * Returns false and explains itself when the trial is over. It also STARTS the
 * clock, because first publish is the moment the trial is actually about — a
 * shop that connects the cloud and never publishes has not used the thing it
 * would be paying for, and charging its window down would be dishonest.
 *
 * During beta this cannot refuse and cannot start a clock; see lib/portal-trial.js.
 */
function portalTrialAllows() {
  // `lib/portal-owner.js trialGate`: whether the trial still allows a publish,
  // and the timestamp to start its clock with — the write stays here.
  const gate = (typeof KhaytPortalOwner !== 'undefined')
    ? KhaytPortalOwner.trialGate(settings.cloud || {}, Date.now())
    : { allowed: true, startAt: null };
  if (!gate.allowed) {
    toast((t('trial.portal_over') || 'Your 30-day portal trial has ended — subscribe to keep publishing links'), 'error');
    return false;
  }
  if (gate.startAt) {
    settings.cloud = settings.cloud || {};
    settings.cloud.portalTrialStartedAt = gate.startAt;
    saveAll();
  }
  return true;
}

async function publishOrderToCloudPortal(orderId) {
  let order = printLog.find(o => o.id === orderId);
  if (!order) return;
  if (typeof refuseWithoutPrice === 'function' && refuseWithoutPrice(order)) return;
  const c = settings.cloud || {};
  if (!(c.enabled && c.shopId)) { toast(t('cloud.portal_need_connect') || 'Connect Khayt Cloud first (Settings)', 'error'); return; }
  // Made here, for a job that came without one (a store's order, a phone's): on use, never at start, where every
  // computer made its own before the first sync and the sync took it away again with a notice of a lost edit.
  const pubToken = ensureTrackingToken(order);
  if (!pubToken) { toast(t('cloud.portal_no_token') || 'This order has no tracking token yet', 'error'); return; }
  // Its customer was fully erased and the page is still coming down: never put it back up.
  if (order.portalTakedownPending) {
    if (pageKnownElsewhere(order)) sayPageElsewhere(pubToken, order.id);
    else toast(t('cloud.portal_takedown_pending'), 'error');
    return;
  }
  if (!portalTrialAllows()) return;

  // For a quote, first let the owner attach an optional deposit + their own pay link.
  if (order.status === 'quote' && !order._skipDepositPrompt) {
    openFormModal({
      title: t('cloud.portal_quote_title') || 'Quote approval link',
      saveLabel: t('cloud.deposit_publish') || 'Publish link',
      bodyHtml: `
        <label>${escapeHtml(t('cloud.deposit_amount') || 'Deposit to request (optional)')}</label>
        <input id="qpDep" type="number" min="0" step="0.01" value="${escapeHtml(order.cloudDeposit != null ? order.cloudDeposit : '')}">
        <label style="margin-top:8px;">${escapeHtml(t('cloud.deposit_payurl') || 'Payment link (optional)')}</label>
        <input id="qpPay" type="url" placeholder="https://… your provider's pay link" value="${escapeHtml(order.cloudPayUrl || settings.cloud?.lastPayUrl || '')}">
        <p style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin-top:6px;">${escapeHtml(t('cloud.deposit_hint') || 'Paste a payment link from any provider. The customer pays there; "paid" updates via your provider webhook. Leave blank for no deposit.')}</p>`,
      onSave: async (modal) => {
        // `lib/portal-owner.js depositForm`: a positive amount or none, and an
        // http(s) pay link or none. "abc" stored NaN and "-50" asked the
        // customer for a negative deposit; a `javascript:` link went public.
        const form = KhaytPortalOwner.depositForm(modal.querySelector('#qpDep').value,
          modal.querySelector('#qpPay').value);
        if (!form.ok) {
          toast(form.error === 'pay_url'
            ? (t('cloud.deposit_bad_url') || 'The payment link must start with https://')
            : (t('cloud.deposit_bad_amount') || 'The deposit must be a positive amount'), 'error');
          return false;
        }
        order.cloudDeposit = form.cloudDeposit;
        order.cloudPayUrl = form.cloudPayUrl;
        if (form.lastPayUrl) { settings.cloud = settings.cloud || {}; settings.cloud.lastPayUrl = form.lastPayUrl; }
        saveAll();
        order._skipDepositPrompt = true;
        await publishOrderToCloudPortal(orderId); // re-enter; now skips the prompt
        delete order._skipDepositPrompt;
      },
    });
    return;
  }

  const { kind, payload, customerEmail, intakeId, due } = buildPortalPayload(order);
  // The dialog below speaks of a quote or an order in several places; the
  // module already decided which this is, so read it from there rather than
  // testing the status a second time.
  const isQuote = kind === 'quote';

  const r = await window.hubAPI.cloudPublish({ url: c.url, shopId: c.shopId, token: c.token, pubToken, kind, payload, customerEmail, intakeId, due });
  if (!r.ok) { toast(t('cloud.publish_failed', { error: r.error || '—' }), 'error', 8000); return; }
  const self = typeof adoptSelf === 'function' ? await adoptSelf() : null;   // this computer's page now
  if (typeof takeDownIfDeleted === 'function' && takeDownIfDeleted(order)) return;
  // Looked up again after the waiting: a sync may have put another computer's copy of the job in its place.
  order = printLog.find(o => o.id === orderId) || order;
  order.cloudPublished = true;
  // Published by hand: anything owed or given up on is settled (the job page's "not updated" note goes).
  for (const [k, v] of Object.entries(KhaytPortalRefresh.republishSettled())) if (v === undefined) delete order[k];
  if (self) Object.assign(order, KhaytPortalRefresh.publishedBy(order, self, Date.now(), KhaytPortalRefresh.shopPrint(settings)));
  saveAll(); // track so status changes auto-refresh the link

  const portalUrl = KhaytPortalOwner.portalUrl(c.url, pubToken);
  let qrHtml = '';
  try {
    const qr = await window.hubAPI.generateQR(portalUrl, { width: 200, dataUrl: true });
    if (qr) qrHtml = `<img src="${escapeHtml(qr)}" alt="QR" style="width:200px;height:200px;display:block;margin:0 auto;">`;
  } catch (e) { /* silent */ }

  openFormModal({
    title: isQuote ? (t('cloud.portal_quote_title') || 'Quote approval link') : (t('cloud.portal_published_title') || 'Public status link'),
    noSave: true,
    sizeLg: false,
    bodyHtml: `
      <div style="text-align:center;padding:12px 0;">
        ${qrHtml}
        <p style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin:12px 0 6px;word-break:break-all;">${escapeHtml(portalUrl)}</p>
        <p style="font-size:var(--fs-meta, 11.5px);color:var(--text-muted);margin:0 0 10px;">${escapeHtml(isQuote ? (t('cloud.portal_quote_note') || 'The customer can Approve/Decline. Shares: shop name, ref, amount.') : (t('cloud.portal_shared_note') || 'Shares only: shop name, order #, status, due date. Updates when you re-publish.'))}</p>
        <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
          <button class="btn small" id="cpCopy">${escapeHtml(t('common.copy') || 'Copy URL')}</button>
          <button class="btn small primary" id="cpWa">${escapeHtml(t('inv.share_whatsapp') || 'Share WhatsApp')}</button>
          ${isQuote ? `<button class="btn small" id="cpCheck">${escapeHtml(t('cloud.portal_check') || 'Check response')}</button>` : ''}
          <button class="btn small danger" id="cpUnpub">${escapeHtml(t('cloud.portal_unpublish') || 'Unpublish')}</button>
        </div>
        <p id="cpResp" style="font-size:var(--fs-body, 13px);margin-top:10px;min-height:16px;"></p>
      </div>`,
    onMount(modal) {
      modal.querySelector('#cpCopy')?.addEventListener('click', async () => {
        if (await copyText(portalUrl)) { toast(t('common.copied') || 'Copied!', 'success'); if (isQuote) markQuoteShared(order); }
        else toast(portalUrl, 'info', 6000);
      });
      modal.querySelector('#cpWa')?.addEventListener('click', async () => {
        const waMsg = `${(isQuote ? (t('cloud.portal_quote_msg') || 'Please review your quote') : (t('ord.portal_track_msg') || 'Track your order'))}: ${portalUrl}`;
        const cl = order.clientId ? clients.find(x => x.id === order.clientId) : null;
        if (window.hubAPI?.shareWhatsApp) await window.hubAPI.shareWhatsApp({ phone: cl?.phone || '', message: waMsg, pdfPath: null });
        else window.open(`https://wa.me/?text=${encodeURIComponent(waMsg)}`, '_blank');
        if (isQuote) markQuoteShared(order);
      });
      modal.querySelector('#cpCheck')?.addEventListener('click', async () => {
        const resp = modal.querySelector('#cpResp');
        resp.textContent = t('cloud.portal_checking') || 'Checking…'; resp.style.color = 'var(--text-muted)';
        const lst = await window.hubAPI.cloudPublishedList({ url: c.url, shopId: c.shopId, token: c.token });
        if (!lst.ok) { resp.textContent = '✗ ' + (lst.error || 'failed'); resp.style.color = 'var(--danger)'; return; }
        // The same function the automatic look runs (portal-watch.js).
        const said = applyPortalResponse(order, lst.items, pubToken, { quiet: false });
        // `lib/portal-owner.js responseLine` words it, the same on every app.
        const line = KhaytPortalOwner.responseLine(said);
        const paidNote = line.paidNote ? ('  💰 ' + t('cloud.portal_deposit_paid')) : '';
        resp.textContent = (line.mark ? line.mark + ' ' : '') + t(line.key) + paidNote;
        resp.style.color = { live: 'var(--success)', late: 'var(--danger)', wait: 'var(--st-wait-ink, var(--text-muted))', muted: 'var(--text-muted)' }[line.tone];
      });
      modal.querySelector('#cpUnpub')?.addEventListener('click', async () => {
        const u = await window.hubAPI.cloudUnpublish({ url: c.url, shopId: c.shopId, token: c.token, pubToken });
        if (pageOfAnotherShop(u)) sayPageElsewhere(pubToken, order.id);   // still online: the job keeps its mark
        else if (u.ok) { order.cloudPublished = false; saveAll(); heldAsItWentDown(pubToken, u.held); toast(t('cloud.portal_unpublished') || 'Link unpublished', 'success'); }
        else toast(t('cloud.unpublish_failed', { error: u.error || '—' }), 'error', 8000);
      });
    },
  });
}

/**
 * What the customer did with one job's portal link, acted on: a paid deposit
 * is RECORDED, once (`recordPortalPayment` keys it on the provider's
 * reference), through the shop's own payment rule; an approved quote advances
 * to Pending via the normal status-change path (history, webhooks, re-renders
 * all fire). Run by the sheet's "Check response" button and by the automatic
 * look (portal-watch.js) alike.
 *
 * `opts.quiet`: the automatic look says only what changed (a toast for an
 * advanced quote; not even that with `opts.told`, whose caller says it). `opts.mayMove`: false leaves an approved quote for the
 * person who may move jobs. Returns `responseFor`'s answer plus `advanced`.
 */
function applyPortalResponse(order, items, pubToken, opts) {
  const o = opts || {};
  // `lib/portal-owner.js responseFor` reads the customer's answer.
  const said = KhaytPortalOwner.responseFor(items, pubToken, order, { settings, clients, orders: printLog, today: localDateStr() });
  noteHeldApproval(order, said);
  if (said.paid) recordPortalDepositFrom(items, pubToken, order);
  let advanced = false;
  if (said.advance && o.mayMove !== false && typeof updateStatus === 'function') {
    updateStatus(order.id, 'pending', { auto: o.quiet === true });
    advanced = order.status === 'pending';
    if (advanced && o.quiet && !o.told) {
      const ref = order.project || (typeof jobRef === 'function' ? jobRef(order) : order.id);
      toast(`${t('cloud.portal_approved_advanced')} · ${ref}`, 'success', 8000);
    }
  }
  return { ...said, advanced };
}

/**
 * BEFORE PUBLISHED JOBS ARE DELETED (Dev Hub, Dec 24): one look at their pages for an answer this computer
 * has not seen. Taking a page down also deletes what the customer did on it, so an approval or a payment
 * given since the last look went with it. What is found is taken in as any answer is, and the job stays.
 *
 * → Map of job id to 'approved' | 'paid' | 'unchecked', the jobs to keep. 'unchecked' (Dev Hub, Dec 25): the
 * look was tried and failed (too slow, refused, no connection), so every published job stays, page and all:
 * taking the page down a moment later could delete an answer nobody has seen. Empty when there is nothing new,
 * and when there is no cloud to ask (signed out, or no page).
 * Seen counts per answer, so a second delete goes through; an approval that moved the job on, and a payment
 * on it, are the delete rule's own matter from then on.
 */
const ANSWER_WAIT_MS = 5000;
const _answersSaid = new Set();
async function answersBeforeDelete(orders) {
  const kept = new Map();
  if (typeof KhaytPortalOwner === 'undefined' || !window.hubAPI?.cloudPublishedList) return kept;
  const c = settings.cloud || {};
  if (!(c.enabled && c.shopId)) return kept;
  const asked = (orders || []).filter((o) => o && o.id && o.trackingToken && o.cloudPublished === true)
    .map((o) => ({ id: o.id, token: String(o.trackingToken), wasQuote: o.status === 'quote', notes: Array.isArray(o.portalPayments) ? o.portalPayments.length : 0 }));
  if (!asked.length) return kept;
  const slow = setTimeout(() => toast(t('cloud.portal_checking'), 'info', 3000), 700);
  let over;
  const lst = await Promise.race([
    Promise.resolve().then(() => window.hubAPI.cloudPublishedList({ url: c.url, shopId: c.shopId, token: c.token })).catch(() => null),
    new Promise((done) => { over = setTimeout(() => done(null), ANSWER_WAIT_MS); }),
  ]);
  clearTimeout(slow); clearTimeout(over);
  if (!lst || !lst.ok || !Array.isArray(lst.items)) { for (const a of asked) kept.set(a.id, 'unchecked'); return kept; }
  const ctx = { settings, clients, orders: printLog, today: localDateStr() };
  const mayMove = typeof operatorCan !== 'function' || operatorCan('orders', 'edit');
  for (const a of asked) {
    // The job as it is now: a merge, or the automatic look, may have changed it while we waited.
    const order = printLog.find((o) => o && o.id === a.id);
    if (!order || String(order.trackingToken) !== a.token) continue;
    const item = (Array.isArray(lst.items) ? lst.items : []).find((x) => x && String(x.token) === a.token);
    if (!item) continue;
    const pay = KhaytPortalOwner.portalPaymentQuestion(lst.items, a.token, order, ctx);
    const paid = pay.ask || pay.outcome === 'record' || pay.outcome === 'no_amount'
      || (Array.isArray(order.portalPayments) ? order.portalPayments.length : 0) > a.notes;
    const said = KhaytPortalOwner.responseFor(lst.items, a.token, order, ctx);
    const key = `${a.token}|${(item.action && item.action.at) || ''}`;
    const approved = a.wasQuote && said.response === 'approved' && !said.stale && !_answersSaid.has(key);
    if (!paid && !approved) continue;
    if (approved) _answersSaid.add(key);
    kept.set(a.id, paid ? 'paid' : 'approved');
    applyPortalResponse(order, lst.items, a.token, { quiet: true, told: true, mayMove });
  }
  return kept;
}
/** What the shop is told about jobs that stayed: the answer itself for one, a count for several, and names where
 *  the cloud couldn't be asked. */
function saidKept(kept, one) {
  if (!kept.size) return;
  const unchecked = [...kept].filter(([, why]) => why === 'unchecked').map(([id]) => id);
  let text;
  if (unchecked.length && one) text = t('oe.not_checked');
  else if (unchecked.length) {
    const names = unchecked.slice(0, 3).map((id) => { const o = printLog.find((x) => x && x.id === id); return (o && o.project) || jobRef(id); }).join(' · ');
    text = t('oe.kept_unchecked', { list: unchecked.length > 3 ? t('sync.and_more', { list: names, n: unchecked.length - 3 }) : names });
  } else text = one ? t([...kept.values()][0] === 'paid' ? 'oe.just_paid' : 'oe.just_approved') : countPhrase('oe.kept_answered', kept.size);
  toast(text, 'warning', 12000);
  renderLogs(); renderKanban();
}

/**
 * The approvals that wait on the shop (responseFor `held`), by job: the job's page and Today say them, not
 * the link sheet alone. In memory only: every look at the portal works them out again (the first 20 seconds
 * after launch), and a mark on the job would be an edit of it on every device.
 */
const _heldApprovals = new Map();
function noteHeldApproval(order, said) {
  const key = said.held ? KhaytPortalOwner.responseLine(said).key : '';
  if ((_heldApprovals.get(order.id) || '') === key) return;
  if (key) _heldApprovals.set(order.id, key); else _heldApprovals.delete(order.id);
  if (typeof renderDashboard === 'function') renderDashboard();
}
/** The line for a job whose approval waits, or '' (gone once the job is no longer a quote). */
function heldApprovalLine(order) {
  const key = order && order.status === 'quote' && !order.voidedAt ? _heldApprovals.get(order.id) : '';
  return key ? t(key) : '';
}
/** Those jobs in a list, for Today: [{ order, line }]. */
function heldApprovalsOf(orders) {
  return (Array.isArray(orders) ? orders : []).map((order) => ({ order, line: heldApprovalLine(order) })).filter((x) => x.line);
}

/**
 * Record a deposit the customer paid through the portal, and say what
 * happened. `lib/portal-owner.js recordPortalPayment` decides; a second check,
 * or the Mac having recorded it already, changes nothing and says nothing.
 */
function recordPortalDepositFrom(items, pubToken, order) {
  if (typeof KhaytPortalOwner === 'undefined' || !KhaytPortalOwner.recordPortalPayment) return;
  const out = KhaytPortalOwner.recordPortalPayment(items, pubToken, order,
    // overpaidWrites: this app keeps money received above the bill as owed back (order.overpaid).
    { today: localDateStr(), settings, clients, orders: printLog, overpaidWrites: true });
  if (out.outcome === 'none' || out.outcome === 'already') return;
  if (out.outcome === 'currency_mismatch') {
    // Nothing recorded, the payment left for the owner to sort out; said once, not on every look.
    if (!out.repeat) { saveAll(); toast(t('pay.currency_mismatch', { paid: out.paidIn, job: out.currency || '?' }), 'warning', 15000); }
    return;
  }
  // In the job's own currency: the portal asked for the job's own figures.
  const code = (typeof KhaytOrderMoney !== 'undefined' && KhaytOrderMoney.orderCurrency)
    ? KhaytOrderMoney.orderCurrency(order, { settings, clients }) : settings.currency;
  const amount = fmtMoneyIn(out.amount, code);
  if (out.outcome === 'recorded') {
    runPaymentEffects(order, out.effects.filter((e) => e.type !== 'toast_saved'), { auto: true });
    if ((out.notices || []).some((n) => n && n.type === 'paid_after_void')) toast(t('inv.paid_after_void'), 'warning', 12000);
    // More came in than the bill: the rest is owed back to the customer (lib/order-payment.js overpaid).
    if (out.overpaid > 0) toast(t('pay.overpaid', { amount: fmtMoneyIn(out.overpaid, code) }), 'warning', 12000);
    // Undo for the one case the rule cannot see: the same deposit typed in by
    // hand more than a few days apart. The note stays, marked undone, so no
    // later check records it again.
    toast(t('cloud.portal_deposit_recorded', { amount }), 'success', 10000, {
      undo: () => {
        const back = KhaytPortalOwner.undoPortalPayment(order, out.key,
          { settings, clients, orders: printLog, now: new Date().toISOString() });
        if (!back.ok) {
          if (back.refused === 'already_refunded') toast(t('pay.undo_refunded'), 'error', 9000);
          return;
        }
        saveAll();
        if (typeof renderLogs === 'function') renderLogs();
        if (typeof renderKanban === 'function') renderKanban();
        toast(t('cloud.portal_deposit_undone', { amount }), 'info', 5000);
      },
    });
  } else if (out.outcome === 'overpaid') {
    // A confirmed second payment on a job that owed nothing: all of it is owed back.
    runPaymentEffects(order, out.effects);
    toast(t('pay.overpaid', { amount }), 'warning', 12000);
  } else {
    saveAll();
    const key = out.outcome === 'matched' ? 'cloud.portal_deposit_matched'
      : out.outcome === 'settled' ? 'cloud.portal_deposit_settled' : 'cloud.portal_deposit_no_amount';
    toast(t(key, { amount }), 'info', 7000);
  }
}

async function openQuoteApprovalLinkModal(orderId) {
  const order = printLog.find(o => o.id === orderId);
  if (!order) return;
  if (typeof refuseWithoutPrice === 'function' && refuseWithoutPrice(order)) return;

  const lanInfo = await window.hubAPI?.getLanUrl?.();
  if (!lanInfo?.ok) {
    // SEND QUOTE NO LONGER DEAD-ENDS (UI review Dec 13): the link is served by this computer's LAN server, and
    // with it off the sheet only said so. It now says why, and offers the other ways to send the quote: a cloud
    // link (the portal's, when Khayt Cloud is connected and the job can be published) or the quote as a PDF.
    const c = settings.cloud || {};
    const canCloud = !!(c.enabled && c.shopId && !order.portalTakedownPending
      && typeof publishOrderToCloudPortal === 'function');
    openFormModal({
      title: t('ord.quote_approval_link_title') || 'Quote Approval Link',
      noSave: true,
      sizeLg: false,
      bodyHtml: `
        <div class="quote-lan-off">
          <p style="font-weight:600;margin:0 0 6px;">${escapeHtml(t('lan.not_running') || 'LAN server is not running')}</p>
          <p style="font-size:var(--fs-body, 13px);color:var(--text-muted);margin:0 0 6px;">${escapeHtml(t('quote.lan_off_why'))}</p>
          <p style="font-size:var(--fs-body, 13px);color:var(--text-muted);margin:0 0 14px;">${escapeHtml(t('quote.lan_off_choose'))}</p>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${canCloud ? `<button type="button" class="btn primary" id="quoteLanOffCloud">${escapeHtml(t('quote.send_cloud'))}</button>` : ''}
            <button type="button" class="btn${canCloud ? '' : ' primary'}" id="quoteLanOffPdf">${escapeHtml(t('quote.share_pdf'))}</button>
            <button type="button" class="btn ghost" data-act="open-settings-from-modal">${escapeHtml(t('quote.start_lan'))}</button>
          </div>
          ${canCloud ? '' : `<p id="quoteLanOffCloudHint" style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin:12px 0 0;">${escapeHtml(t('quote.cloud_hint'))}</p>`}
        </div>`,
      onMount(modal) {
        const closeThis = () => modal.querySelector('[data-act="cancel"]')?.click();
        modal.querySelector('#quoteLanOffCloud')?.addEventListener('click', () => { closeThis(); publishOrderToCloudPortal(order.id); });
        modal.querySelector('#quoteLanOffPdf')?.addEventListener('click', () => {
          closeThis();
          if (typeof exportInvoicePDF === 'function') exportInvoicePDF(order.id, { askWhere: true, openAfter: true });
        });
      },
    });
    return;
  }

  const url = buildLanQuoteApprovalUrl(lanInfo.url, order);
  let qrHtml = '';
  try {
    const qrDataUrl = await window.hubAPI.generateQR(url, { width: 200, dataUrl: true });
    if (qrDataUrl) qrHtml = `<img src="${escapeHtml(qrDataUrl)}" alt="QR" style="width:200px;height:200px;display:block;margin:0 auto;">`;
  } catch (e) { /* silent */ }

  openFormModal({
    title: t('ord.quote_approval_link_title') || 'Quote Approval Link',
    noSave: true,
    sizeLg: false,
    bodyHtml: `
      <div style="text-align:center;padding:12px 0;">
        ${qrHtml || '<p style="color:var(--text-muted);">QR unavailable</p>'}
        <p style="font-size:var(--fs-meta, 12px);color:var(--text-muted);margin:12px 0 6px;word-break:break-all;">${escapeHtml(url)}</p>
        <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:8px;">
          <button class="btn small" id="quoteApprovalCopy">${escapeHtml(t('common.copy') || 'Copy URL')}</button>
          <button class="btn small primary" id="quoteApprovalWa">${escapeHtml(t('inv.share_whatsapp') || 'Share WhatsApp')}</button>
        </div>
      </div>`,
    onMount(modal) {
      modal.querySelector('#quoteApprovalCopy')?.addEventListener('click', async () => {
        if (await copyText(url)) { toast(t('common.copied') || 'Copied!', 'success'); markQuoteShared(order); }
        else toast(url, 'info', 6000);
      });
      modal.querySelector('#quoteApprovalWa')?.addEventListener('click', async () => {
        const waMsg = `${t('ord.quote_approve_msg') || 'Please review and approve your quote'}: ${url}`;
        const cl = order.clientId ? clients.find(c => c.id === order.clientId) : null;
        const phone = cl?.phone || '';
        if (window.hubAPI?.shareWhatsApp) {
          await window.hubAPI.shareWhatsApp({ phone, message: waMsg, pdfPath: null });
        } else {
          window.open(`https://wa.me/?text=${encodeURIComponent(waMsg)}`, '_blank');
        }
        markQuoteShared(order);
      });
    },
  });
}

/** What "Delete all jobs" is about to take: shown in its question. */
function clearAllCounts() {
  const jobs = printLog.filter((o) => o && typeof o === 'object'), rows = jobs.flatMap((o) => (Array.isArray(o.paymentLog) ? o.paymentLog : []));
  const owed = jobs.filter((o) => !o.voidedAt && o.status !== 'quote' && payStatus(o) !== 'paid').map((o) => orderOwedBase(o)).filter((n) => n > 0);
  return { jobs: fmtCount(jobs.length), invoices: fmtCount(jobs.filter((o) => o.invoiceNumber).length), payments: fmtCount(rows.filter((p) => p && +p.amount > 0).length),
    unpaid: `${fmtPrice(owed.reduce((a, b) => a + b, 0))} (${fmtCount(owed.length)})` };
}

/**
 * Linked to Khayt Cloud, now or before (signing out keeps the shop's id): the deletions would go to every device, at the
 * latest at the next sign-in, and a deletion always wins there, so no backup could bring a job back (review of Dec 25).
 */
function clearAllAnswer() { return (settings.cloud || {}).shopId ? 'linked' : 'ok'; }
/** The button in Settings, Data: grey, with the reason under it, in such a shop. */
function drawClearAll() {
  const b = $('#btnClearLogs'), why = $('#clearLogsWhy');
  if (!b || !why) return;
  const no = clearAllAnswer() !== 'ok';
  b.disabled = no;
  why.hidden = !no;
}

/**
 * Settings, Data: every job goes. Not in a shop that syncs (clearAllAnswer). The owner only (Dev Hub, Dec 24 2026). A backup of the
 * book as it is now is written and read back FIRST; without it nothing is deleted. A job that isn't in it as it stands stays.
 */
async function clearAllLogs() {
  if (typeof currentOperatorRoleKey === 'function' && currentOperatorRoleKey() !== 'owner') { toast(t('log.clear_owner_only'), 'error', 7000); return; }
  if (clearAllAnswer() !== 'ok') { drawClearAll(); toast(t('log.clear_linked'), 'error', 9000); return; }
  const biz = typeof KhaytTiers === 'undefined' || KhaytTiers.showsBusiness(settings.mode), n = clearAllCounts();
  const ok = await confirmModal([t('log.clear_q'), t(biz ? 'log.clear_counts' : 'log.clear_counts_jobs', n), t('log.clear_backup_first')].join('\n\n'), { danger: true, okText: t('log.clear_yes'), focusCancel: true });
  if (!ok) return;
  const saved = new Map(printLog.map((o) => [o && o.id, JSON.stringify(o)]));
  // The counters read the highest number in the book: past it first, or the next invoice would get a used one.
  try { await numbersFromMain({ op: 'pastBook', orders: printLog }); } catch (e) { console.warn('delete all jobs: the counters:', e); toast(t('log.clear_numbers_failed'), 'error', 9000); return; }
  let file = null;
  try { file = await window.hubAPI.writeBackup(JSON.stringify(buildExportPayload({ redactSecrets: false })), { kind: 'pre-clear', jobs: printLog.length }); } catch (_) { file = null; }
  if (typeof file !== 'string' || !file) { toast(t('log.clear_failed'), 'error', 9000); return; }
  // A job that came in or changed while the backup was written is not one the shop said to clear.
  if (clearAllAnswer() !== 'ok') { drawClearAll(); toast(t('log.clear_linked'), 'error', 9000); return; }   // signed in meanwhile
  const stays = (o) => !!o && saved.get(o.id) !== JSON.stringify(o);
  const gone = printLog.filter((o) => !stays(o));
  printLog = printLog.filter(stays);
  /* NOT WRITTEN DOWN AS DELETED (review of Dec 25). This book has no shop to tell. Kept, the deletions would wait in it: a copy
   * of a shop's book used for a trial, or a backup from before the link, signed in later, would delete the jobs everywhere. */
  const ids = new Set(gone.map((o) => String(o.id)));
  if (window.KhaytSync && KhaytSync.markKnown) KhaytSync.markKnown('printLog', [], undefined, [...ids]);
  tombstones = tombstones.filter((x) => !(x && x.collection === 'printLog' && ids.has(String(x.id))));
  saveAll();
  takeDownDeletedPages(gone);
  renderLogs(); renderKanban(); renderAnalytics();
  toast(printLog.length ? t('log.cleared_some', { gone: fmtCount(gone.length), left: fmtCount(printLog.length), file }) : t('log.cleared', { file }), 'success', 0, { sticky: true });
}

const CARRIER_TRACKING_URLS = {
  aramex:     n => `https://www.aramex.com/express/track?mode=0&ShipmentNumber=${n}`,
  dhl:        n => `https://www.dhl.com/en/express/tracking.html?AWB=${n}&brand=DHL`,
  fedex:      n => `https://www.fedex.com/fedextrack/?trknbr=${n}`,
  ups:        n => `https://www.ups.com/track?loc=en_US&tracknum=${n}`,
  'saudi post': n => `https://www.splonline.com.sa/en/track-your-shipment/?awb=${n}`,
  spl:        n => `https://www.splonline.com.sa/en/track-your-shipment/?awb=${n}`,
  smsa:       n => `https://www.smsaexpress.com/en/tracking?trackno=${n}`,
  dpd:        n => `https://tracking.dpd.de/status/en_US/parcel/${n}`,
  'j&t':      n => `https://www.jtexpress.sa/index/query/giftSearch.html?billcode=${n}`,
};

function getCarrierTrackingUrl(courierName, trackingNumber) {
  if (!courierName || !trackingNumber) return null;
  const key = courierName.toLowerCase().trim();
  const fn = CARRIER_TRACKING_URLS[key] ||
    Object.entries(CARRIER_TRACKING_URLS).find(([k]) => key.includes(k))?.[1];
  return fn ? fn(trackingNumber) : null;
}


/* ── Feature 10: Telegram Notification Settings ─────────────── */

function sendTelegramForOrder(order, newStatus) {
  // The message is lib/telegram-message.js's, so the Mac app says the same
  // thing — it had no way to, which is why it refused to finish a job for any
  // shop with a bot configured.
  const TG = (typeof globalThis !== 'undefined' && globalThis.KhaytTelegramMessage)
    || (() => { try { return require('../lib/telegram-message.js'); } catch (e) { return null; } })();
  if (!TG) return;
  const out = TG.forStatus(order, newStatus, { settings, fmtPrice });
  if (!out) return;
  // Returned: an owed message's drain reads the answer to retry a failed send (renderer/lan-owed-drain.js).
  const p = window.hubAPI?.sendTelegram?.(out);
  if (!p) return;
  return p.then((r) => { if (r && r.ok === false) console.warn('Telegram notify failed:', r.error || r.status); return r; })
    .catch((e) => { console.warn('Telegram notify failed:', e); return { ok: false, error: String(e) }; });
}

/* ── Printer alerting ───────────────────────────────────────────
 * Diffs each printer poll against the previous snapshot (pure logic in
 * lib/printer-alerts.js) and fires the resulting alerts through the EXISTING
 * Telegram / email / webhook transports — no new transport is introduced. */
let _printerAlertState = {};
let _printerAlertPrevCache = {};

// Per-machine phase tracker for print-done/failed desktop notifications. We only
// notify on a transition OUT of a "printing" phase we actually observed, so the
// app never fires a spurious "complete" on the first poll of an idle printer.
let _printPhase = {};

/**
 * Fire a local desktop notification when a monitored printer finishes or fails a
 * print. Purely local/offline (telemetry → OS notification), opt-out via
 * settings.notifyPrintDone === false. Self-contained: derives the previous phase
 * from _printPhase rather than the alert cache, so it's robust even if the alert
 * engine isn't loaded.
 */
function notifyPrintTransitions(currCache) {
  // The local notification is opt-out (notifyPrintDone); the same transitions
  // also go to Telegram / ntfy for a shop that switched those on per channel
  // (lib/alert-routes.js NOTICE_TYPES, opt-in) — the Mac's PrintNotices.
  const local = typeof Notification !== 'undefined' && !(settings && settings.notifyPrintDone === false);
  const curr = currCache || {};
  Object.keys(curr).forEach((mid) => {
    const c = curr[mid];
    if (!c || c.error === undefined && !c.state && c.progress == null) return;
    const st = String(c.state || '').toLowerCase();
    const paused = /paus/.test(st);
    const printing = !paused && /print|run|busy/i.test(st) && !/error|fault|halt/i.test(st);
    const isError = !!c.error || /error|fault|halt|attention|fail/i.test(st);
    const isDone = /finish|complete|success|done|standby/i.test(st) || (!printing && !paused && !isError && Number(c.progress) >= 99);
    const prev = _printPhase[mid];
    if (printing) { _printPhase[mid] = 'printing'; return; }
    const machine = (typeof machines !== 'undefined') ? machines.find((m) => m.id === mid) : null;
    const name = (machine && (machine.name || machine.label)) || t('notif.print_a_printer') || 'Your printer';
    const fn = c.filename ? String(c.filename).replace(/[\r\n\t]/g, ' ').slice(0, 120) : '';
    // The printer's own reason (a Bambu print_error / HMS notice, decoded by
    // lib/bambu-faults.js in the main process) — said with the pause or the
    // failure, so the notice sends someone to the right part of the machine.
    const fault = typeof c.fault === 'string' ? c.fault.replace(/[\r\n\t]/g, ' ').trim().slice(0, 200) : '';
    if (paused) {
      // Told once per pause; a resume puts it back to printing and re-arms it.
      if (prev === 'printing') { _printPhase[mid] = 'paused'; sendPrintNotice('paused', name, fn, fault); }
      return;
    }
    if ((prev === 'printing' || prev === 'paused') && isDone) {
      _printPhase[mid] = 'done';
      if (local) _firePrintNotification('✅ ' + (t('notif.print_done_title', { name }) || (name + ' — print complete')), fn);
      sendPrintNotice('finished', name, fn);
    } else if ((prev === 'printing' || prev === 'paused') && isError) {
      _printPhase[mid] = 'error';
      if (local) _firePrintNotification('⚠️ ' + (t('notif.print_fail_title', { name }) || (name + ' — print failed')), [fn, fault].filter(Boolean).join('\n') || (c.error ? String(c.error).slice(0, 120) : ''));
      sendPrintNotice('failed', name, fn, fault);
    }
  });
}

/** Where a print's own news goes beyond this screen: Telegram and ntfy, each
 *  only when the shop switched that notice on for it. The file name is left
 *  out unless the shop ticked "include job and file names" for that channel,
 *  because a file is often named after the customer. */
function sendPrintNotice(kind, machineName, filename, fault) {
  const AR = (typeof KhaytAlertRoutes !== 'undefined') ? KhaytAlertRoutes : null;
  if (!AR) return;
  const routes = AR.routes(kind, settings);
  if (!routes.telegram && !routes.ntfy) return;
  const names = AR.noticeNames(settings);
  const title = t('alerts.notice_' + kind, { machine: machineName });
  const icon = kind === 'finished' ? '✅' : kind === 'failed' ? '❌' : '⏸';
  const tg = settings.telegram || {};
  if (routes.telegram && window.hubAPI?.sendTelegram) {
    const message = `${icon} ${title}` + (fault ? '\n' + fault : '') + (names.telegram && filename ? '\n' + filename : '');
    window.hubAPI.sendTelegram({ botToken: tg.botToken, chatId: tg.chatId, message })
      .catch(e => console.warn('Telegram print notice failed:', e));
  }
  if (routes.ntfy && window.hubAPI?.sendNtfy) {
    window.hubAPI.sendNtfy({ type: kind, title, body: [fault || '', names.ntfy ? filename : ''].filter(Boolean).join('\n') })
      .then(r => { if (r && !r.ok) console.warn('ntfy print notice failed:', r.error); })
      .catch(e => console.warn('ntfy print notice failed:', e));
  }
}

function _firePrintNotification(title, body) {
  try { new Notification(title, { body: body || undefined, tag: 'hub-print-done' }); }
  catch (e) { /* notifications unavailable — non-fatal */ }
}

/* ── The printer's own photo, the moment a print finishes ──────────────
 * lib/print-finish-photo.js decides WHEN (the edge out of a job, once per
 * print, and only for one that FINISHED — a failed or cancelled print is a
 * picture of a failure) and WHICH JOB (none rather than a guess). This is the
 * plumbing, as the Mac's FinishCamera: the camera, then the book. Best-effort:
 * a snapshot that fails leaves the print, the poll and the book as they were. */
let _finishMemo = {};
async function captureFinishPhotos(currCache) {
  const FP = globalThis.KhaytPrintFinishPhoto;
  if (!FP || !window.hubAPI?.webcamSnapshot || !window.hubAPI?.saveOrderPhoto) return;
  for (const mid of Object.keys(currCache || {})) {
    const st = currCache[mid];
    if (!st || st.error) continue;          // a missed poll is not an edge
    const r = FP.track(_finishMemo, mid, st);
    _finishMemo = r.memo;
    if (!r.capture) continue;
    const jobId = FP.jobFor(printLog, mid, r.filename);
    const job = jobId && printLog.find((o) => o && o.id === jobId);
    if (!job) continue;
    try {
      const snap = await window.hubAPI.webcamSnapshot({ machineId: mid });
      if (!snap || !snap.ok || !snap.dataUrl) continue;   // no camera, or it did not answer
      const filename = await window.hubAPI.saveOrderPhoto(job.id, 'finish-' + Date.now().toString(36), snap.dataUrl);
      const thumb = await _finishThumb(snap.dataUrl);
      // Looked up again: a sync may have put another copy of the job in its place while the camera answered.
      const now = printLog.find((o) => o && o.id === jobId);
      if (!now) continue;
      now.printPhotos = [...(Array.isArray(now.printPhotos) ? now.printPhotos : []), { thumb, filename, source: 'printer' }];
      saveAll();
      const name = (machines.find((m) => m.id === mid) || {}).name || '';
      toast(t('finphoto.taken', { name, job: job.project || job.jobNumber || job.id }), 'success', 6000);
    } catch (e) { console.warn('finish photo failed:', e && e.message); }
  }
}
/* ── How each print ended, on its run (gap 6; the Mac's RunResults, #2624) ─
 * The edge out of a job is print-finish-photo's `track` (its own memo here, so
 * the photo and the meter keep theirs); the job is its `jobFor`, the Mac's
 * printFinishJob. How it ended asks the shared rule first with the printer's
 * last state and fault (printer-poll-cache `endedAs`: a Bambu print the shop
 * cancelled is `cancelled`, not a failure), and its word wins only when it
 * turns a failure into a cancel or agrees, exactly as the Mac's runResult;
 * otherwise the edge's own outcome stands if it is one of the three, and
 * "unknown" records nothing. lib/run-result.js `withResult` writes it ONCE on
 * the run it belongs to, source 'printer': a re-poll, a restart or the Mac
 * finding the same end change nothing, and the shop's own mark is never
 * replaced. No UI: the success rate (#2613) reads it. */
let _runEndMemo = {};
function runResultFor(outcome, st) {
  const RESULTS = ['finished', 'failed', 'cancelled'];
  const PC = globalThis.KhaytPollCache;
  const said = PC && typeof PC.endedAs === 'function' ? PC.endedAs(st && st.state, st && st.fault) : null;
  if (said && (said === 'cancelled' || said === outcome)) return said;
  return RESULTS.includes(outcome) ? outcome : null;
}
function recordRunResults(currCache) {
  const FP = globalThis.KhaytPrintFinishPhoto, RR = globalThis.KhaytRunResult;
  if (!FP || !RR) return;
  let wrote = false;
  for (const mid of Object.keys(currCache || {})) {
    const st = currCache[mid];
    if (!st || st.error) continue;          // a missed poll is not an edge
    const r = FP.track(_runEndMemo, mid, st);
    _runEndMemo = r.memo;
    if (!r.outcome) continue;
    const result = runResultFor(r.outcome, st);
    if (!result) continue;
    const jobId = FP.jobFor(printLog, mid, r.filename);
    const job = jobId && printLog.find((o) => o && o.id === jobId);
    if (!job) continue;
    const runs = RR.withResult(job, { machineId: mid, at: Date.now(), result, source: 'printer' });
    if (runs) { job.printRuns = runs; wrote = true; }
  }
  if (wrote && typeof saveAll === 'function') saveAll();
}

/* ── What each print drew from the wall, from its smart plug ──────────
 * lib/print-energy.js owns the rules (the trapezoid between readings, the gap
 * never bridged, the plug shared by two printers never metered) and names the
 * job with the finish photo's own rule. This is the Mac's EnergyMeter: it holds
 * the memory the rule is handed back each reading, keeps it across a restart,
 * and writes `actualEnergyWh` onto a FINISHED print's job. A failed or
 * cancelled print's reading is kept a day for the waste row the shop logs
 * against it (`KhaytPrintEnds.attemptFor`), never written on the job: the job
 * goes back to be printed again, and its actuals belong to the print that
 * succeeds. In memory only, as on the Mac — a failure logged after a restart
 * is costed at the machine's wattage instead. */
const ENERGY_KEY = 'khayt.energyMeters';
const ENERGY_READ_MS = 55 * 1000;
let _energyMemo = (() => { try { return JSON.parse(localStorage.getItem(ENERGY_KEY) || '{}') || {}; } catch (_) { return {}; } })();
let _energyEndMemo = {};
const _energyReadAt = {};
let _energyBusy = false;
/* How each print ended, and a failed print's reading, live in
 * renderer/print-ends.js (KhaytPrintEnds) — the waste forms read them in both
 * windows. */
function _energySave() { try { localStorage.setItem(ENERGY_KEY, JSON.stringify(_energyMemo)); } catch (_) { /* private window */ } }
async function meterPrintEnergy(currCache) {
  const PE = globalThis.KhaytPrintEnergy;
  const FP = globalThis.KhaytPrintFinishPhoto;
  if (!PE || !FP || _energyBusy) return;
  _energyBusy = true;
  try {
    const shared = new Set(PE.sharedPlugIds(machines));
    const now = Date.now();
    for (const m of machines) {
      if (!m || !m.id) continue;
      const st = (currCache || {})[m.id];
      const hasPlug = !!(m.smartPlug && m.smartPlug.type && m.smartPlug.type !== 'none' && !m.retiredAt);
      // The END first, off the same edge the photo uses.
      if (st && !st.error) {
        const before = _energyEndMemo[m.id] || {};
        const r = FP.track(_energyEndMemo, m.id, st);
        _energyEndMemo = r.memo;
        if (r.outcome) {
          const jobId = PE.jobFor(printLog, m.id, r.filename) || null;
          // How far it got: what the printer says now, else its last word
          // while printing — some firmware zero the progress on a cancel.
          const progress = Number(st.progress) > 0 ? Number(st.progress)
            : (Number(before.progress) > 0 ? Number(before.progress) : null);
          if (globalThis.KhaytPrintEnds) KhaytPrintEnds.recordEnd(m.id, { orderId: jobId, outcome: r.outcome, durationS: r.durationS || null, progress, at: now });
          const t = PE.take(_energyMemo, m.id);
          _energyMemo = t.memo; _energySave();
          if (r.outcome === 'finished' && t.reading) {
            const job = jobId && printLog.find((o) => o && o.id === jobId);
            const fields = job && PE.jobFields(t.reading, new Date(now).toISOString());
            if (fields) { Object.assign(job, fields); saveAll(); }
          } else if (t.reading && jobId) {
            if (globalThis.KhaytPrintEnds) KhaytPrintEnds.keepAttempt(m.id, { orderId: jobId, reading: t.reading, at: now });
          }
          continue;
        }
      }
      // While a job is on, read the plug about once a minute and fold it in.
      if (!hasPlug || !st || st.error || !PE.inJob(st.state) || !window.hubAPI?.smartPlug) continue;
      if (now - (_energyReadAt[m.id] || 0) < ENERGY_READ_MS) continue;
      _energyReadAt[m.id] = now;
      const p = await window.hubAPI.smartPlug(m, 'status').catch(() => null);
      const watts = p && p.ok && Number.isFinite(p.watts) ? p.watts : null;
      if (p && p.ok && typeof _plugState === 'object') _plugState[m.id] = { on: p.on, watts: p.watts, at: Date.now() };
      const t = PE.tick(_energyMemo, m.id,
        { at: Date.now(), watts, state: st.state, filename: st.filename || '' },
        { shared: shared.has(String(m.id)) });
      _energyMemo = t.memo; _energySave();
    }
  } catch (e) {
    console.warn('energy meter failed:', e && e.message);
  } finally {
    _energyBusy = false;
  }
}
function _finishThumb(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 240 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function dispatchPrinterAlerts(currCache) {
  // Local print-done/failed desktop notification (independent of the Telegram/
  // webhook alert engine below, and of whether it's even loaded).
  try { notifyPrintTransitions(currCache); } catch (e) { /* non-fatal */ }
  captureFinishPhotos(currCache).catch(() => {});
  meterPrintEnergy(currCache).catch(() => {});
  try { recordRunResults(currCache); } catch (e) { /* never break the alerts */ }

  const compute = (typeof computePrinterAlerts === 'function')
    ? computePrinterAlerts
    : (window.KhaytPrinterAlerts && window.KhaytPrinterAlerts.computePrinterAlerts);
  if (!compute) return;
  let result;
  try {
    const AR = (typeof KhaytAlertRoutes !== 'undefined') ? KhaytAlertRoutes : null;
    result = compute(_printerAlertPrevCache, currCache || {}, settings, Date.now(), {
      alertState: _printerAlertState,
      machines,
      // Which types to compute at all: whatever Telegram OR ntfy asked for
      // (a runout is on by default; a stall only when a channel wants it).
      ...(AR ? { enable: AR.enable(settings) } : {}),
    });
  } catch (e) {
    console.warn('computePrinterAlerts failed:', e);
    _printerAlertPrevCache = currCache || {};
    return;
  }
  _printerAlertState = result.state;
  _printerAlertPrevCache = currCache || {};
  for (const alert of result.alerts) firePrinterAlert(alert);
}

function firePrinterAlert(alert) {
  // tgSafe: strip control chars and truncate to prevent message manipulation
  const tgSafe = s => String(s ?? '').replace(/[\r\n\t]/g, ' ').slice(0, 200);
  const icon = alert.type === 'error' ? '❌' : alert.type === 'offline' ? '📴' : alert.type === 'runout' ? '🧵' : '⏸';
  const message = `${icon} ${tgSafe(alert.message)}`;

  // Which channels: the shared rule (lib/alert-routes.js), so each channel's own
  // switches are honoured — the Mac asks the same question. Without it, the old
  // answer: Telegram whenever it is set up.
  const AR = (typeof KhaytAlertRoutes !== 'undefined') ? KhaytAlertRoutes : null;
  const tg = settings.telegram;
  const routes = AR ? AR.routes(alert.type, settings) : { telegram: !!(tg && tg.botToken && tg.chatId), ntfy: false };
  if (routes.telegram) {
    window.hubAPI?.sendTelegram?.({ botToken: tg.botToken, chatId: tg.chatId, message })
      .catch(e => console.warn('Telegram printer alert failed:', e));
  }
  if (routes.ntfy && window.hubAPI?.sendNtfy) {
    window.hubAPI.sendNtfy({ type: alert.type, title: tgSafe(alert.message), body: '' })
      .then(r => { if (r && !r.ok) console.warn('ntfy printer alert failed:', r.error); })
      .catch(e => console.warn('ntfy printer alert failed:', e));
  }

  // Webhook (reuses fireWebhook with a dedicated event name)
  if (typeof KhaytWebhookBus !== 'undefined') fireWebhook('printer_alert', KhaytWebhookBus.printerAlertPayload(alert));

  // Email digest recipient (reuses hub:send-email; only when an SMTP/provider is configured)
  const cfg = settings.emailConfig;
  const to = (settings.emailDigest && settings.emailDigest.recipientEmail) || settings.email;
  if (cfg && cfg.provider && cfg.provider !== 'none' && to) {
    // Renamed, not shadowed — see the note in `emailOrderToClient`. This alert
    // has thrown before sending on every printer alert since #822.
    const shop = shopName() || 'Khayt';
    const subject = `${shop} — Printer ${alert.type} alert`;
    const body = `<div style="font-family:sans-serif;max-width:500px;margin:0 auto;padding:20px;">
      <h2 style="color:#5E2E14;">${escapeHtml(shop)}</h2>
      <p>${escapeHtml(message)}</p>
    </div>`;
    window.hubAPI?.sendEmail?.({ to, subject, body, smtpConfig: cfg })
      .catch(e => console.warn('Email printer alert failed:', e));
  }
}

function checkTelegramLowStock() {
  // The conditions and the words are `lib/low-stock-alert.js` now, and WHICH
  // spools are low is `KhaytOrderDeduction.isLowStock` — the same rule the
  // shelf badges use. This function carried its own copy of both: a `< 200`
  // threshold read straight from settings, which is not what `isLowStock`
  // decides, so a spool could be badged low on the shelf and never warned
  // about (or warned about and not badged).
  const low = (inventory || []).filter(s => KhaytOrderDeduction.isLowStock(s, settings));
  const warning = KhaytLowStockAlert.wouldWarn({ settings, low });
  if (!warning.send) return;
  window.hubAPI?.sendTelegram?.({
    botToken: warning.botToken, chatId: warning.chatId, message: warning.message,
  }).catch(e => console.warn('Telegram low-stock notify failed:', e));
}

/* ── Feature 11: iCal Export ────────────────────────────────── */
async function exportIcalFeed() {
  const lanUrl = await window.hubAPI?.getLanUrl?.().catch(() => null);
  if (!lanUrl?.ok) { toast(t('ical.need_server') || 'Start LAN server first to use iCal', 'error'); return; }
  if (!lanUrl.calendarToken) {
    toast(t('ical.need_token') || 'Restart the LAN server to generate a calendar link', 'warning');
    return;
  }
  const icalUrl = `${lanUrl.url}/calendar.ics?token=${encodeURIComponent(lanUrl.calendarToken)}`;
  await copyAndToast(icalUrl, t('ical.copied') || 'Calendar subscription link copied');
  window.hubAPI?.openExternal?.(icalUrl);
}

/* ── Feature 12: Referral Attribution ──────────────────────── */
function renderReferralAnalytics() {
  const el = document.getElementById('acquisitionSourcesContainer');
  if (!el) return;

  // The known list seeds the chart, but the DENOMINATOR counts every source present —
  // so a value missing from the list (orders created through the online intake/quote path
  // are written with source:'online') inflated the total, never appeared as a bar, and
  // silently understated every other channel. Build the display list from what is
  // actually there, so percentages sum to 100%.
  const sources = ['instagram','referral','walk_in','website','exhibition','salla','zid','intake_form','online','other'];
  const counts = {};
  sources.forEach(s => { counts[s] = 0; });
  for (const o of printLog) {
    const s = o.source || 'other';
    counts[s] = (counts[s] || 0) + 1;
  }
  // Anything still unknown gets its own bar rather than vanishing from the chart.
  for (const key of Object.keys(counts)) {
    if (!sources.includes(key)) sources.push(key);
  }

  const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
  const colors = {
    instagram:'#e1306c', referral:'#22c55e', walk_in:'#3b82f6',
    website:'#f59e0b',   exhibition:'#a855f7', salla:'#10b981',
    zid:'#6366f1',       intake_form:'#f97316', online:'#0ea5e9', other:'#6b7280',
  };

  const bars = sources.filter(s => counts[s] > 0)
    .sort((a, b) => counts[b] - counts[a])
    .map(s => {
      const pct = Math.round((counts[s] / total) * 100);
      return `<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
        <span style="min-width:100px;font-size:var(--fs-meta, 12px);text-align:end;">${escapeHtml(s.replace(/_/g,' '))}</span>
        <div style="flex:1;background:var(--border);border-radius:3px;height:12px;overflow:hidden;">
          <div style="width:${pct}%;height:100%;background:${colors[s] || '#888'};border-radius:3px;"></div>
        </div>
        <span style="min-width:40px;font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);">${counts[s]} (${pct}%)</span>
      </div>`;
    }).join('');

  // Top referrers (clients whose referralCode appears on orders as referredBy)
  const referralMap = {};
  for (const o of printLog) {
    if (o.referredBy) referralMap[o.referredBy] = (referralMap[o.referredBy] || 0) + 1;
  }
  const topReferrers = Object.entries(referralMap)
    .sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([cid, cnt]) => {
      const cl = clients.find(c => c.id === cid);
      return `<tr><td>${cl ? escapeHtml(localName(cl)) : escapeHtml(cid)}</td><td>${cnt}</td></tr>`;
    }).join('');

  el.innerHTML = `
    <div class="card" style="margin-bottom:16px;padding:14px;">
      <h4 style="margin-bottom:10px;">${escapeHtml(t('ref.acquisition_sources'))}</h4>
      ${bars || `<span style="color:var(--text-muted);font-size:var(--fs-meta, 12px);">${escapeHtml(t('ref.no_data'))}</span>`}
    </div>
    ${topReferrers ? `<div class="card" style="padding:14px;">
      <h4 style="margin-bottom:10px;">${escapeHtml(t('ref.top_referrers'))}</h4>
      <table><thead><tr><th>${escapeHtml(t('ref.client'))}</th><th>${escapeHtml(t('ref.referrals'))}</th></tr></thead><tbody>${topReferrers}</tbody></table>
    </div>` : ''}`;
}

/* ── Feature 13: Change Order Workflow ──────────────────────── */

/* ── Feature 14: Print Failure Photo Capture ────────────────── */

/* ── Feature 15: Shipping Carrier Integration ───────────────── */
function trackShipment(trackingNumber, carrier) {
  if (!trackingNumber) { toast(t('ship.no_tracking'), 'error'); return; }
  let url = '';
  const tn = encodeURIComponent(trackingNumber.trim());
  const c  = (carrier || '').toLowerCase();
  if (c === 'aramex') {
    url = `https://www.aramex.com/track/results?ShipmentNumber=${tn}`;
  } else if (c === 'saudipost' || c === 'saudi_post' || c === 'saudi post') {
    url = `https://www.saudipost.com.sa/en/tools/track?num=${tn}`;
  } else if (c === 'dhl') {
    url = `https://www.dhl.com/en/express/tracking.html?AWB=${tn}`;
  } else if (c === 'fedex') {
    url = `https://www.fedex.com/fedextrack/?trknbr=${tn}`;
  } else {
    toast(t('ship.copy_and_check') + ': ' + trackingNumber, 'info', 6000);
    return;
  }
  window.hubAPI?.openExternal?.(url) || window.open(url, '_blank');
}
(function (global) {
  /* ── Customer order intake (inbound requests → draft quotes) ──────
   * Customers submit a request at {cloudUrl}/intake/{shopId}; the owner pulls
   * the inbox here and turns a request into a draft quote (+ a linked client). */
  function cloudCfgForIntake() {
    const c = (typeof settings !== 'undefined' && settings.cloud) || {};
    return (c.shopId && c.token && c.url) ? c : null;
  }

  async function copyIntakeLink() {
    const c = cloudCfgForIntake();
    if (!c) { toast(t('intake.connect_first'), 'error'); return; }
    const link = `${String(c.url).replace(/\/+$/, '')}/intake/${c.shopId}`;
    if (await copyText(link)) toast(t('intake.link_copied'), 'success');
    else toast(link, 'info', 6000);
  }

  // A quote-form request can carry the customer's model file, kept on Khayt
  // Cloud until the request is deleted or 14 days pass (`expiresAt`).
  const intakeFileExpired = (f) => !!(f && f.expiresAt && Date.parse(f.expiresAt) <= Date.now());
  function intakeFileLine(f) {
    if (!f || !f.name) return '';
    const size = Number.isFinite(+f.bytes) ? ` · ${(+f.bytes / 1048576).toFixed(1)} MB` : '';
    const label = intakeFileExpired(f)
      ? t('intake.file_expired', { name: f.name })
      : `📎 ${f.name}${size}`;
    return `<div style="font-size:var(--fs-meta, 12.5px);margin-top:4px;color:var(--text-muted);">${escapeHtml(label)}</div>`;
  }

  function intakeRequestRow(it) {
    const p = it.payload || {};
    const when = it.createdAt ? new Date(it.createdAt).toLocaleString() : '';
    const meta = [
      p.qty ? `× ${escapeHtml(p.qty)}` : '',
      p.material ? `🧵 ${escapeHtml(shownMaterial(p.material))}` : '',
      // Several files (khayt-cloud #237): how many came with it; each is listed below.
      Array.isArray(p.files) && p.files.length > 1 ? `📎 ${escapeHtml(t('intake.file_count', { n: p.files.length }))}` : '',
      p.name ? `👤 ${escapeHtml(p.name)}` : '',
      p.contact ? `✉ ${escapeHtml(p.contact)}` : '',
    ].filter(Boolean).join('  ·  ');
    return `<div class="card" data-intake="${escapeHtml(it.id)}" style="padding:12px;margin-bottom:10px;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:6px;">
        <strong style="font-size:var(--fs-body, 14px);">${escapeHtml(p.title || (p.description || '').slice(0, 60) || '—')}</strong>
        <span style="font-size:var(--fs-eyebrow, 11px);color:var(--text-muted);white-space:nowrap;">${escapeHtml(when)}</span>
      </div>
      ${p.description ? `<div style="font-size:var(--fs-body, 13px);white-space:pre-wrap;margin-bottom:6px;">${escapeHtml(p.description)}</div>` : ''}
      ${meta ? `<div style="font-size:var(--fs-meta, 12.5px);color:var(--text-muted);">${meta}</div>` : ''}
      ${p.link ? `<div style="font-size:var(--fs-meta, 12.5px);margin-top:4px;"><a href="#" data-intake-link="${escapeHtml(p.link)}" style="color:var(--primary);">${escapeHtml(p.link)}</a></div>` : ''}
      ${p.photo ? `<img src="${escapeHtml(p.photo)}" alt="" style="max-width:160px;border-radius:var(--r-sm, 8px);margin-top:8px;border:1px solid var(--border-soft);">` : ''}
      ${(Array.isArray(p.files) && p.files.length ? p.files : [p.file]).map(intakeFileLine).join('')}
      ${intakeChoiceNotes(p).map((line) => `<div style="font-size:var(--fs-meta, 12.5px);margin-top:4px;color:var(--text-muted);">${escapeHtml(line)}</div>`).join('')}
      ${intakeShelfLine(p)}
      ${((said) => (said ? `<div role="note" style="font-size:var(--fs-meta, 12.5px);margin-top:4px;">${escapeHtml(said)}</div>` : ''))(intakeStoreSaid(p))}
      <div style="display:flex;gap:8px;margin-top:10px;">
        <button class="btn primary small" data-intake-import="${escapeHtml(it.id)}">${escapeHtml(t(intakeMakesJob(p) ? 'intake.import_job' : 'intake.import'))}</button>
        <button class="btn ghost small" data-intake-dismiss="${escapeHtml(it.id)}">${escapeHtml(t('intake.dismiss'))}</button>
      </div>
    </div>`;
  }

  async function openOrderRequestsModal() {
    const c = cloudCfgForIntake();
    if (!c) { toast(t('intake.connect_first'), 'error'); return; }
    let items = [];
    try {
      const r = await window.hubAPI.cloudIntakeList({ url: c.url, shopId: c.shopId, token: c.token });
      if (!r || !r.ok) throw new Error((r && r.error) || 'failed');
      items = r.items || [];
    } catch (e) { toast(`${t('intake.load_fail')} ${e.message}`, 'error'); return; }

    openFormModal({
      title: `${t('intake.requests')} (${items.length})`,
      noSave: true,
      bodyHtml: items.length
        ? `<div id="intakeList">${items.map(intakeRequestRow).join('')}</div>`
        : `<p style="color:var(--text-muted);">${escapeHtml(t('intake.empty'))}</p>`,
      onMount(modal) {
        const byId = (id) => items.find(x => x.id === id);
        modal.querySelectorAll('[data-intake-link]').forEach(a =>
          a.addEventListener('click', (e) => { e.preventDefault(); window.hubAPI?.openExternal?.(a.dataset.intakeLink); }));
        modal.querySelectorAll('[data-intake-import]').forEach(btn =>
          btn.addEventListener('click', async () => {
            const it = byId(btn.dataset.intakeImport);
            if (it && await importIntakeAsQuote(it, c)) modal.querySelector('[data-act="cancel"]')?.click();
          }));
        modal.querySelectorAll('[data-intake-dismiss]').forEach(btn =>
          btn.addEventListener('click', async () => {
            const it = byId(btn.dataset.intakeDismiss);
            const p = (it && it.payload) || {};
            // EVERY listed file counts for the level, expired or not (#2948 read): the cloud counts its
            // own list, so one expired file made this send 3 and get a 409.
            const listed = (Array.isArray(p.files) && p.files.length ? p.files : [p.file]).filter(Boolean);
            const files = listed.filter((f) => !intakeFileExpired(f));
            // Several files (khayt-cloud #237): the confirm names every one still kept and says they
            // are deleted from Khayt Cloud; only then is the delete sent at level 4 — the shop
            // deliberately deleting its own request (Dev Hub, Dec 3). Enter never confirms; Cancel is first.
            if (listed.length > 1) {
              const names = files.map((f) => '• ' + (f.name || 'model')).join('\n');
              if (!(await confirmModal(t('intake.dismiss_files_q', { n: files.length, names }), { danger: true }))) return;
              await dismissIntake(btn.dataset.intakeDismiss, c, false, 4);
            } else {
              const f = files[0];
              if (f && !(await confirmModal(t('intake.dismiss_file_q', { name: f.name || '' }), { danger: true }))) return;
              await dismissIntake(btn.dataset.intakeDismiss, c);
            }
            modal.querySelector(`[data-intake="${CSS.escape(btn.dataset.intakeDismiss)}"]`)?.remove();
          }));
      },
    });
  }

  // Find-or-create a client from the request's name/contact.
  // A STORE order goes on the customer whose email or phone it gave (phones
  // compared with their country, `phoneKey`); anyone else is a new customer,
  // filed as from online (lib/webstore-order.js `customerFor`, the Mac's rule
  // too). A request somebody TYPED (the quote form, the order form) is never
  // put on a customer already in the book: anybody can type Sara's email. It
  // gets a customer of its own holding the contact it gave, and
  // `contactSuggestionOf` says who it looks like, for the shop to Link or
  // Keep separate (openContactSuggestion).
  function clientFromIntake(p) {
    const W = webstoreApi();
    const looksLike = W.contactSuggestionOf(p, clients);
    const who = W.customerFor(p, looksLike ? [] : clients);
    if (!who) return { clientId: null, suggestion: null };
    if (who.clientId) return { clientId: who.clientId, suggestion: null };
    // The same requester again while their first request still waits for the
    // shop's answer: the customer made for that one, not one more duplicate.
    // lib/webstore-order.js madeForPending, the Mac's rule too.
    const again = looksLike ? W.madeForPending(p, { clients, printLog }) : null;
    if (again) return { clientId: again.clientId, suggestion: { ...looksLike, madeClientId: again.clientId, madeAs: again.madeAs } };
    const created = { id: uid('CLI'), ...who.create, source: 'online' };
    // What it was made as, for madeCustomerUntouched when the shop Links.
    const { id: _madeId, ...madeAs } = created;
    clients.push(created);
    return { clientId: created.id, suggestion: looksLike ? { ...looksLike, madeClientId: created.id, madeAs } : null };
  }

  /** lib/webstore-order.js, however this file was loaded. */
  function webstoreApi() {
    return global.KhaytWebstoreOrder
      || (() => { try { return require('../lib/webstore-order.js'); } catch (e) { return null; } })();
  }

  /**
   * The job's pending "looks like" customer, when there still is one to ask
   * about (lib/quote-followup.js contactSuggestionPending, the Mac's rule too).
   */
  function pendingSuggestion(order) {
    const F = global.KhaytQuoteFollowUp
      || (() => { try { return require('../lib/quote-followup.js'); } catch (e) { return null; } })();
    if (!F || !F.contactSuggestionPending(order, clients)) return null;
    const s = order.contactSuggestion;
    return { ...s, target: clients.find((c) => c && c.id === s.clientId) };
  }

  /**
   * "This looks like Sara, link?" — Link puts the quote on the customer the
   * request looks like; Keep separate leaves it on its own. Closing it decides
   * nothing: the badge stays on the job. Link is ticked first only when the
   * request gave that customer's email AND phone, and is still the shop's to
   * press. Nothing is linked without it.
   */
  function openContactSuggestion(orderId) {
    const order = printLog.find((o) => o && o.id === orderId);
    const s = pendingSuggestion(order);
    if (!s) return false;
    const name = localName(s.target) || s.name || '';
    const made = order.clientId ? clients.find((c) => c && c.id === order.clientId) : null;
    const gave = [made && made.email, made && made.phone].filter(Boolean).join(' · ');
    openFormModal({
      title: t('intake.looks_like_title'),
      sizeLg: false,
      saveLabel: t('common.save'),
      bodyHtml: `
        <p style="margin-bottom:12px;">${escapeHtml(t('intake.looks_like_' + s.matched, { name }))}</p>
        ${gave ? `<p style="font-size:var(--fs-meta, 12.5px);color:var(--text-muted);margin:-4px 0 12px;">${escapeHtml(t('intake.looks_like_gave', { contact: gave }))}</p>` : ''}
        <label style="display:flex;gap:8px;align-items:flex-start;font-weight:400;cursor:pointer;margin-bottom:8px;">
          <input type="radio" name="contactSuggest" value="link" ${s.preselect ? 'checked' : ''} style="width:auto;margin-top:3px;">
          <span>${escapeHtml(t('intake.looks_like_link', { name }))}</span>
        </label>
        <label style="display:flex;gap:8px;align-items:flex-start;font-weight:400;cursor:pointer;">
          <input type="radio" name="contactSuggest" value="keep" style="width:auto;margin-top:3px;">
          <span>${escapeHtml(t('intake.looks_like_keep'))}</span>
        </label>`,
      onSave(modal) {
        const pick = modal.querySelector('input[name="contactSuggest"]:checked')?.value;
        if (!pick) { toast(t('intake.looks_like_pick'), 'info'); return false; }
        resolveContactSuggestion(orderId, pick === 'link');
        return true;
      },
    });
    return true;
  }

  /**
   * The shop's answer. Link: the job goes on the customer it looked like, and
   * the customer the import made for it is removed only when it is untouched
   * and nothing else uses it; otherwise it stays, and the shop is told why.
   * Keep separate: the job stays where it is. Either way the question is gone.
   */
  function resolveContactSuggestion(orderId, link) {
    const order = printLog.find((o) => o && o.id === orderId);
    const s = pendingSuggestion(order);
    if (!order || !order.contactSuggestion) return false;
    if (link && s) {
      const was = order.clientId;
      // The job keeps the currency it is in: with none written it is read in its customer's, so a 50 SAR
      // request linked to a customer kept in dollars became 50 USD. The desk's own rule for a changed
      // customer (lib/order-edit.js changeCustomer).
      if (!order.currency && typeof orderCurrency === 'function' && orderCurrency(order) !== clientCurrency(s.target.id)) {
        order.currency = orderCurrency(order);
      }
      order.clientId = s.target.id;
      const made = s.madeClientId && s.madeClientId === was ? clients.find((c) => c && c.id === s.madeClientId) : null;
      if (made) {
        // lib/webstore-order.js madeClientRemovable: the Mac's decision too.
        const book = {
          clients, printLog,
          waitingList: typeof waitingList !== 'undefined' ? waitingList : [],
          waitingListHistory: typeof waitingListHistory !== 'undefined' ? waitingListHistory : [],
          giftCards: typeof giftCards !== 'undefined' ? giftCards : [],
          loyaltyLedger: typeof loyaltyLedger !== 'undefined' ? loyaltyLedger : [],
        };
        const verdict = webstoreApi().madeClientRemovable(book, order);
        const name = localName(made) || made.email || made.phone || '';
        if (verdict.ok) clients = clients.filter((c) => c.id !== made.id);
        else if (verdict.reason === 'edited') toast(t('intake.looks_like_kept_edited', { name }), 'info', 8000);
        else toast(t('intake.looks_like_kept_used', { name }), 'info', 8000);
      }
    }
    delete order.contactSuggestion;
    saveAll();
    if (typeof renderLogs === 'function') renderLogs();
    return true;
  }

  // The instant price the quote form showed the customer, signed by Khayt Cloud
  // (`payload.quote`, only when verified). Kept as a note, not as the quote's
  // price: it is the published sheet's estimate, never binding.
  function intakeQuoteNote(q) {
    if (!q || q.verified !== true || !Number.isFinite(+q.price)) return '';
    const details = [
      Number.isFinite(+q.grams) && +q.grams > 0 ? `${Math.round(+q.grams)} g` : '',
      Number.isFinite(+q.hours) && +q.hours > 0 ? `${(+q.hours).toFixed(1)} h` : '',
    ].filter(Boolean).join(' · ');
    return t('intake.instant_quote_note', {
      price: (+q.price).toFixed(2), currency: String(q.currency || ''),
      details: details ? ` · ${details}` : '',
    }) + (q.reliable === false ? t('intake.instant_quote_rough') : '');
  }

  // The quote form's signed figures as one costed part (`payload.quote`, only
  // when verified): grams (waste included) and hours are PER PIECE, the qty is
  // the request's. Costed at this shop's own rates, through the quote sheet's
  // material and printer preset (settings.lanApi.intakeQuote) when it has them,
  // so the quote opens at a real cost instead of 0. The price is not set from
  // the customer's figure: see intakeQuotePrice.
  /**
   * The spool a request's part is costed with. The customer's chosen material (khayt-cloud #237
   * `choice.material.name`) where Inventory has it: the spool in their colour if there is one, else
   * the dearest per kg of that material (Dev Hub, Dec 3: the form's own pricing rule, so the quote
   * never opens below what a spool cost). Otherwise the quote sheet's filament, else its flat basis,
   * else none (material at 0 for the shop to pick). Net of a reclaimed tax, as lib/public-quote.js.
   */
  function intakeSpool(choice) {
    const cfg = (settings.lanApi && settings.lanApi.intakeQuote) || {};
    const inv = (typeof inventory !== 'undefined' && Array.isArray(inventory)) ? inventory : [];
    const T = global.KhaytTax, SE = global.KhaytSpoolEdit;
    const reclaimsTax = !!(T && T.profileFromSettings && (T.profileFromSettings(settings).rates || []).length);
    const costOf = (i) => ((SE && typeof SE.netCost === 'function' && i.cost != null) ? SE.netCost(i, reclaimsTax) : (+i.cost || 0));
    const weightOf = (i) => +i.spoolWeight || 1000;   // its size, never what is left of it
    const low = (s) => String(s || '').trim().toLowerCase();
    let item = null;
    if (choice && choice.material) {
      // Only spools with filament left, and a spool's colour read as the form offered it
      // (lib/quote-sheet.js colourOf: its name, else a name for its hex): `i.color` is a HEX, and
      // compared with the customer's colour NAME it never matched (#2948 read).
      const QS = global.KhaytQuoteSheet, CN = global.KhaytColourName;
      const lang = (global.i18n && global.i18n.current) || 'en';
      const colourOf = (i) => (QS && QS.colourOf ? QS.colourOf(i, { colourName: (hex) => (CN ? CN.colourName(hex, lang) : null) }) : String(i.colourVariant || ''));
      const same = inv.filter((i) => i && low(i.material) === low(choice.material) && costOf(i) > 0 && +i.weight > 0);
      item = (choice.color && !choice.colorOther && same.find((i) => low(colourOf(i)) === low(choice.color)))
        || same.slice().sort((a, b) => costOf(b) / weightOf(b) - costOf(a) / weightOf(a))[0] || null;
    }
    if (!item && cfg.filamentId) item = inv.find((i) => i && i.id === cfg.filamentId) || null;
    if (item) return { item, spoolCost: costOf(item), spoolWeight: weightOf(item) };
    if (+cfg.spoolCost > 0) return { item: null, spoolCost: +cfg.spoolCost, spoolWeight: +cfg.spoolWeight || 1000 };
    return { item: null, spoolCost: 0, spoolWeight: 1000 };
  }

  /**
   * The request's parts: ONE PER FILE the cloud measured (khayt-cloud #237 `quote.files[]`, each its
   * own grams and hours per piece; a file it could not price is still a part, without a cost, for the
   * shop to fill), else the one part of a request from before (`quote.grams` / `quote.hours`). [] when the
   * quote is not verified or carries nothing to cost.
   */
  function intakeQuoteParts(p) {
    const q = p && p.quote;
    if (!q || q.verified !== true) return [];
    const PR = global.KhaytPrintRates, CC = global.KhaytCalculatorCost;
    if (!PR || !CC) return [];
    const Q = global.KhaytQuoteFormIntake;
    const cfg = (settings.lanApi && settings.lanApi.intakeQuote) || {};
    const inv = (typeof inventory !== 'undefined' && Array.isArray(inventory)) ? inventory : [];
    const presets = (typeof printers !== 'undefined' && Array.isArray(printers)) ? printers : [];
    // The form's own preset; none chosen there (or it is gone): the one for new jobs.
    const preset = (cfg.presetId && presets.find((x) => x && x.id === cfg.presetId)) || PR.newJobPreset(presets);
    const spool = intakeSpool(Q && Q.choiceOf ? Q.choiceOf(p) : null);
    const qty = Math.max(1, Math.round(+p.qty || +q.qty || 1));
    const ok = (n) => Number.isFinite(+n) && +n > 0;
    const make = (name, grams, hours) => {
      const part = PR.withRates({
        id: uid('PRT'), name, qty,
        printWeight: ok(grams) ? +grams : 0, supportWeight: 0, printTime: ok(hours) ? +hours : 0,
        ...(spool.spoolCost > 0 ? { spoolCost: spool.spoolCost } : {}), spoolWeight: spool.spoolWeight,
        filamentId: spool.item ? spool.item.id : '',
        material: spool.item ? (spool.item.material || '') : '',
        extraMaterials: [],
        labourPerLine: true,   // a new part: prep once, post per piece
      }, { settings, preset });
      // A LINE total, as every part's baseCost is (lib/calculator-cost.js).
      // A file with neither figure: labour alone would be its cost. It has none,
      // so the quote has no price (intakeQuotePrice) until the shop fills it in.
      // Nor one with a weight and no price for its filament.
      if ((!ok(grams) && !ok(hours)) || KhaytPartFromPrintFile.withoutMaterialPrice([part]).length) return part;
      part.baseCost = CC.partTotalCost(part, { inventory: inv, settings });
      return part;
    };
    const files = Array.isArray(q.files) ? q.files.filter((f) => f && typeof f === 'object') : [];
    if (files.length) {
      return files.slice(0, 20).map((f, i) => make(String(f.name || (p.files && p.files[i] && p.files[i].name) || `${t('intake.requests')} ${i + 1}`).slice(0, 120), f.grams, f.hours));
    }
    if (!ok(q.grams) || !ok(q.hours)) return [];
    return [make(p.title || (p.file && p.file.name) || t('intake.requests'), q.grams, q.hours)];
  }

  /** The customer's own words for what the offered list did not have: notes lines, or []. */
  function intakeChoiceNotes(p) {
    const Q = global.KhaytQuoteFormIntake;
    const c = Q && Q.choiceOf ? Q.choiceOf(p) : null;
    if (!c) return [];
    return [
      c.other && c.otherMaterial ? t('intake.other_material', { text: c.otherMaterial }) : '',
      c.colorOther && c.color ? t('intake.other_colour', { text: c.color }) : '',
    ].filter(Boolean);
  }

  /** The first part (a request from before had one), or null. */
  function intakeQuotePart(p) { return intakeQuoteParts(p)[0] || null; }

  /* What the imported quote opens at: the part's cost plus the shop's default
   * margin (30 when unset), through the shared KhaytPricing.quoteTotal, with no
   * discount, shipping, rush or overhead. This is what the Mac does
   * (OnlineOrders.swift: a quote-form line carries no unitPrice, so its
   * PriceRule() prices cost × defaultMargin) and what the LAN owner quote does
   * (lib/lan-library.js). It used to be 0 here.
   *
   * NOT the figure the customer was shown. That stays a note: the quote sheet's
   * figure and this book's VAT mode can disagree, and Turki's rule (Oct 29) is
   * that the signed estimate is carried as grams, hours and a note, never as an
   * override. The shop can still edit the price before sending. */
  function intakeQuotePrice(part) {
    const P = global.KhaytPricing;
    if (!part || !P || !(+part.baseCost > 0)) return 0;
    const margin = typeof settings.defaultMargin === 'number' && Number.isFinite(settings.defaultMargin) ? settings.defaultMargin : 30;
    try {
      const q = P.quoteTotal({
        baseCost: +part.baseCost, qty: 1, margin, discountPct: 0, shippingCost: 0,
        rushEnabled: false, business: true, agreedAmount: 0,
      });
      const total = Math.round((Number(q && q.total) || 0) * 100) / 100;
      return total > 0 ? total : 0;
    } catch (_) { return 0; }
  }

  /** `settings.storefront.stockQty` — what the shop counted on the shelf. */
  function intakeShelfCounts() {
    const sf = (settings && settings.storefront) || {};
    return (sf.stockQty && typeof sf.stockQty === 'object') ? sf.stockQty : {};
  }

  /** Partly paid, refunded, cancelled or not paid at the store: what the shop must look at, or ''. The state is
   *  the one at import; a later payment there never reaches Khayt. */
  function intakeStoreSaid(p) {
    const W = global.KhaytWebstoreOrder;
    if (!W || (p && p.quote) || !W.platformOf(p)) return '';
    const key = W.storeState(p) === 'unknown' ? 'store.unknown'
      : { partly_paid: 'store.partly_paid', refunded: 'store.refunded', cancelled: 'store.cancelled', unpaid: 'store.unpaid' }[W.paidState(p)];
    return key ? t(key) : '';
  }

  /** A store order paid in full comes in as a job; its button says so. */
  function intakeMakesJob(p) {
    const W = global.KhaytWebstoreOrder;
    return !!W && !(p && p.quote) && W.comesInAsJob(p, null, { settings, clients });
  }

  /** What the shelf would answer for a request, for its row: "2 off the
   *  shelf, 1 to print", or nothing when no line comes off the shelf. */
  function intakeShelfLine(p) {
    const S = global.KhaytShelfSale;
    if (!S || (p && p.quote)) return '';
    const list = (typeof products !== 'undefined' && Array.isArray(products)) ? products : [];
    let r;
    try { r = S.read(p || {}, { products: list, stock: intakeShelfCounts() }); } catch (_) { return ''; }
    if (!r || !(r.fromShelf > 0)) return '';
    const text = r.toPrint > 0 ? t('intake.shelf_part', { shelf: r.fromShelf, print: r.toPrint }) : t('intake.off_shelf', { n: r.fromShelf });
    return `<div style="font-size:var(--fs-meta, 12.5px);margin-top:4px;color:var(--success, #2f855a);">📦 ${escapeHtml(text)}</div>`;
  }

  function intakeStoreJob(p, orderId) {
    const S = global.KhaytShelfSale, J = global.KhaytStoreOrderJob;
    if (!S || !J) return null;
    const list = (typeof products !== 'undefined' && Array.isArray(products)) ? products : [];
    // THE SHELF FIRST, as the Mac's Online orders and both webhook paths do:
    // a line for something already made comes off the shelf, and only what
    // the shelf cannot cover is printed. Read here, at the moment of import,
    // against the count the book holds now.
    const reading = S.read(p, { products: list, stock: intakeShelfCounts() });
    if (!reading.lines.length) return null;
    const job = J.build(reading, {
      products: list,
      inventory: (typeof inventory !== 'undefined' && Array.isArray(inventory)) ? inventory : [],
      consumables: (typeof consumables !== 'undefined' && Array.isArray(consumables)) ? consumables : [],
      settings, printers: typeof printers !== 'undefined' ? printers : [],
    }, orderId);
    return Object.assign(job, { reading });
  }

  // Requests being imported right now, by the button or the automatic pass
  // (renderer/quote-form-auto-import.js): one import of a request at a time.
  const intakeInFlight = new Set();

  /** The Import button: the quote, then a toast and the Orders tab. */
  async function importIntakeAsQuote(it, c) {
    if (!it || intakeInFlight.has(it.id)) return false;
    intakeInFlight.add(it.id);
    try {
      const r = await takeIntakeAsQuote(it, c, false);
      if (!r.ok) { toast(intakeRefusalText(r), 'error', 8000); return false; }
      if (r.already) toast(t('intake.already_recorded'), 'info');
      else toast(r.soldFromShelf ? `${t('intake.record_sale')} ✓` : t(r.asJob ? 'intake.imported_job' : 'intake.imported'), 'success');
      if (typeof switchTab === 'function') switchTab('logs-tab');
      // The question is asked once the requests list has closed (it shares
      // the one modal mount); unanswered, it waits as the job's badge.
      if (r.suggested) setTimeout(() => openContactSuggestion(r.jobId), 0);
      return true;
    } finally { intakeInFlight.delete(it.id); }
  }

  /** Why a request stayed in Order requests, in the shop's words. */
  function intakeRefusalText(r) {
    if (r && r.code === 'file') return t('intake.file_failed', { error: r.error || '' });
    if (r && r.code === 'missing-early') return t('intake.file_missing_early');
    if (r && (r.code === 'write' || r.code === 'number')) return t('intake.kept_not_saved');
    if (r && r.code === 'unconfirmed') return t('intake.save_unconfirmed');
    if (r && r.code === 'claimed') return t('intake.claimed_elsewhere');
    if (r && r.code === 'gone') return t('intake.gone_elsewhere');
    if (r && r.code === 'claim-error') return t('intake.claim_unanswered');
    return t('intake.kept_not_saved');
  }

  /**
   * A request off Khayt Cloud and into the book as a quote. The ORDER is the
   * design (lib/quote-form-intake.js): the file downloaded and checked, the
   * quote written AND ON DISK, and only then the request deleted — which
   * deletes the customer's file on the cloud. Anything that fails first leaves
   * the request, and its file, in the queue.
   *
   * `automatic` is the pass the shop switched on: it also leaves for a person a
   * request whose file the cloud lost before its own expiry date.
   *
   * `{ ok: true, jobId, already?, soldFromShelf?, fileGone?, drained }` or
   * `{ ok: false, code: 'file' | 'missing-early' | 'write' | 'unconfirmed', error? }`
   * ('unconfirmed': automatic only — the quote is made, the save could not
   * confirm it reached the disk, so the request is kept).
   */
  // This computer, as Khayt Cloud's intake claim knows it: a random id kept per
  // computer (as the automatic import's switch is), never anything about it.
  function intakeDevice() {
    const KEY = 'khayt.intake.device';
    try {
      let d = global.localStorage.getItem(KEY);
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(d || '')) {
        const b = crypto.getRandomValues(new Uint8Array(12));
        d = 'pc-' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
        global.localStorage.setItem(KEY, d);
      }
      return d;
    } catch { return null; }
  }

  /**
   * Import one request, held by this computer while it does: two of a shop's
   * computers (or one's automatic import and another's button) never both make
   * it a quote. Khayt Cloud says who holds it (POST /intake/{id}/claim); one
   * from before claims answers `no-route`, and the import goes on as it always
   * did. An import that made no quote (its file could not be taken) lets go at
   * once, so another computer, or a person, need not wait out the hold.
   */
  async function takeIntakeAsQuote(it, c, automatic) {
    const api = window.hubAPI || {};
    const device = typeof api.cloudIntakeClaim === 'function' ? intakeDevice() : null;
    const ask = { url: c.url, shopId: c.shopId, token: c.token, id: it.id, device };
    let held = false;
    if (device) {
      let cl;
      try { cl = await api.cloudIntakeClaim(ask); } catch (e) { cl = { ok: false, reason: 'error', error: String((e && e.message) || e) }; }
      const reason = cl && cl.ok ? 'held' : (cl && cl.reason) || 'error';
      if (reason !== 'error') claimErrorSince.delete(it.id);
      if (reason === 'held') held = true;
      else if (reason === 'claimed') return { ok: false, code: 'claimed' };
      else if (reason === 'gone') return { ok: false, code: 'gone' };
      else if (reason !== 'no-route') {
        // The cloud did not say who holds it (a 5xx, 401/403, 429, a timeout,
        // the outbound gate). Another computer may hold it, so this one waits,
        // as for 'claimed'. Only a claim that has failed for this request for
        // an hour gives way, so a broken claim endpoint cannot stall the shop's
        // requests for good. Only `no-route` (a Khayt Cloud from before claims)
        // imports unheld at once.
        const now = Date.now();
        if (!claimErrorSince.has(it.id)) claimErrorSince.set(it.id, now);
        if (now - claimErrorSince.get(it.id) < CLAIM_ERROR_GRACE_MS) {
          return { ok: false, code: 'claim-error', error: (cl && cl.error) || 'failed' };
        }
        console.warn('[intake] Khayt Cloud has not answered a claim on this request for an hour; importing it unheld', it.id, cl && cl.error);
      }
    }
    // RE-CLAIMED WHILE IT RUNS (khayt-cloud #228): a hold lasts ten minutes, and a long download
    // can outlast it. Every RECLAIM_DURING_MS the claim is posted again from this computer, which
    // extends this computer's own hold. A re-claim answered 'claimed' (409: the hold ran out and
    // another computer took it) stops the import before its next file and before any quote is
    // made; an error is simply tried again next time.
    const guard = { lost: false };
    let reclaim = null;
    if (held) {
      reclaim = setInterval(async () => {
        let cl;
        try { cl = await api.cloudIntakeClaim(ask); } catch (_) { cl = null; }
        if (cl && !cl.ok && cl.reason === 'claimed') guard.lost = true;
      }, RECLAIM_DURING_MS);
    }
    let r;
    try { r = await takeIntakeAsQuoteHeld(it, c, automatic, guard); }
    finally {
      if (reclaim) clearInterval(reclaim);
      // Let go only when NO quote was made (the file could not be taken).
      if (held && r && !r.ok && (r.code === 'file' || r.code === 'missing-early' || r.code === 'number') && typeof api.cloudIntakeRelease === 'function') {
        try { await api.cloudIntakeRelease(ask); } catch { /* the hold runs out by itself */ }
      }
    }
    // A quote made here whose request is not yet deleted on the cloud (its save
    // or its delete did not go through): another computer cannot see this book
    // yet, so the hold is renewed while Khayt is open, until the delete lands.
    const madeHere = r && ((r.ok && r.drained === false) || (!r.ok && (r.code === 'write' || r.code === 'unconfirmed')));
    if (held && madeHere) keepHolding(it.id, ask);
    else if (r && r.ok) stopHolding(it.id);
    return r;
  }

  // A request whose claim the cloud did not answer, since when (takeIntakeAsQuote).
  const CLAIM_ERROR_GRACE_MS = 60 * 60 * 1000;
  // How often a claim is posted again while its import is still running (well inside the
  // ten-minute hold, as the Mac does).
  const RECLAIM_DURING_MS = 3 * 60 * 1000;
  const claimErrorSince = new Map();
  // Requests made quotes here and not yet deleted on Khayt Cloud: their hold
  // is renewed every few minutes, well inside its ten (claimIntake again from
  // the same computer extends it).
  const HOLD_RENEW_MS = 4 * 60 * 1000;
  const heldMade = new Map(); // id -> the claim's ask
  let holdTimer = null;
  function keepHolding(id, ask) {
    heldMade.set(id, ask);
    if (!holdTimer) holdTimer = setInterval(() => { renewIntakeHolds(); }, HOLD_RENEW_MS);
  }
  function stopHolding(id) {
    heldMade.delete(id);
    if (!heldMade.size && holdTimer) { clearInterval(holdTimer); holdTimer = null; }
  }
  async function renewIntakeHolds() {
    const api = window.hubAPI || {};
    if (typeof api.cloudIntakeClaim !== 'function') return;
    for (const [id, ask] of [...heldMade]) {
      let cl;
      try { cl = await api.cloudIntakeClaim(ask); } catch { cl = null; }
      if (cl && cl.ok) continue;
      // Deleted (by hand, or a later try here): nothing left to hold.
      if (cl && (cl.reason === 'gone' || cl.reason === 'no-route')) stopHolding(id);
      else if (cl && cl.reason === 'claimed') {
        console.warn('[intake] the hold on a request made a quote here ran out and another computer took it', id);
        stopHolding(id);
      }
      // An error: tried again next time.
    }
  }

  // Requests this computer made a quote of (and saved), by id and filing time,
  // kept per computer for 90 days. A request whose delete failed stays on
  // Khayt Cloud; if the shop then deletes the quote, the book no longer shows
  // it was imported, and without this the next look made it a quote again.
  const IMPORTED_KEY = 'khayt.intake.imported';
  const IMPORTED_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
  function importedKey(it) {
    const Q = global.KhaytQuoteFormIntake;
    return `${it.id}|${(Q && Q.filedAt(it)) || ''}`;
  }
  function importedList() {
    try {
      const v = JSON.parse(global.localStorage.getItem(IMPORTED_KEY) || '[]');
      return Array.isArray(v) ? v.filter((x) => Array.isArray(x) && typeof x[0] === 'string' && Number.isFinite(x[1])) : [];
    } catch { return []; }
  }
  function wasImportedHere(it) { return importedList().some((x) => x[0] === importedKey(it)); }
  function rememberImported(it) {
    const now = Date.now();
    const keep = importedList().filter((x) => now - x[1] < IMPORTED_KEEP_MS && x[0] !== importedKey(it));
    keep.push([importedKey(it), now]);
    try { global.localStorage.setItem(IMPORTED_KEY, JSON.stringify(keep.slice(-1000))); } catch { /* storage refused: the book still knows */ }
  }

  async function takeIntakeAsQuoteHeld(it, c, automatic, guard) {
    const lost = () => !!(guard && guard.lost);
    const Q = global.KhaytQuoteFormIntake;
    const p = it.payload || {};
    // Already in the book — an earlier import whose delete did not go through.
    // The quote is not made twice; it is made sure of on disk, and the request
    // that is still owed its delete gets it.
    const had = Q ? Q.recorded(printLog, it) : null;
    // A several-file request is deleted at level 4 (khayt-cloud #237) on EVERY path that deletes it.
    const several = Q && Q.fileMetas ? Q.fileMetas(p).length > 1 : false;
    if (had) {
      // Deleted on a save that LANDED only (true): one that failed, or that
      // cannot say, keeps the request.
      const saved = await intakeSavedToDisk();
      if (saved !== true) return { ok: false, code: saved === false ? 'write' : 'unconfirmed', jobId: had.id };
      // Made as a job by a first import whose save failed: its number was never asked for. Maybe on another
      // computer, so by whose turn it is.
      if (had.pendingNumber && typeof sweepUnnumbered === 'function') await sweepUnnumbered();
      // Several files: level 4 here too (#2948 read). A retried import (the quote made, its delete
      // refused or unconfirmed) sent 3, the cloud answered 409 needs 4, and the request stayed for ever.
      return { ok: true, already: true, jobId: had.id, drained: await dismissIntake(it.id, c, true, several ? 4 : 3) };
    }
    // Imported here before, and the quote since deleted by the shop: not made
    // again. The request only gets the delete it is still owed.
    if (wasImportedHere(it)) return { ok: true, already: true, jobId: null, drained: await dismissIntake(it.id, c, true, several ? 4 : 3) };
    const now = new Date();
    // The quote's number is a write of main's (hub:numbers). One that did not land (a full or refusing
    // disk, #3178 E2E) is a failed save: NO quote is made, nothing is counted in, the request is not
    // deleted, and the hold is let go so it can be tried again (code 'number').
    let seq;
    try {
      seq = (typeof nextQuoteSeq === 'function') ? await nextQuoteSeq() : String(now.getTime()).slice(-4);
    } catch (e) {
      return { ok: false, code: 'number', error: String((e && e.message) || e) };
    }
    const prefix = (settings.quotePrefix || 'QUO');
    // A readable number plus a random tag (lib/order-new.js `mintOrderId`), so a
    // quote taken in here cannot share an id with one another computer made.
    const jobNumber = `${prefix}-${now.getFullYear()}-${seq}`;
    const orderId = window.KhaytOrderNew
      ? window.KhaytOrderNew.mintOrderId(jobNumber, crypto.getRandomValues(new Uint8Array(4)))
      : jobNumber;
    // Deleting the request below deletes its kept model file on the server, so
    // the file is saved with the quote first. If that fails, nothing is created
    // and the request stays in the list to try again.
    const attachedFiles = [];
    let fileGone = false;
    // Asked even past `expiresAt`: the server, not this computer's clock, says
    // whether the file is gone.
    // A file object with no name is still a file: skipping it would delete it
    // with the request (lib/quote-form-intake.js `fileMeta`).
    // EVERY file the customer sent (khayt-cloud #237: up to five), each by its id, each checked
    // against its own size and hash; one that fails stops the import, so nothing is created and the
    // request (with all its files) stays to try again.
    const metas = Q && Q.fileMetas ? Q.fileMetas(p)
      : (Q ? [Q.fileMeta(p)].filter(Boolean) : ((p.file && p.file.name) ? [{ name: p.file.name, bytes: p.file.bytes, sha256: p.file.sha256, id: '' }] : []));
    const goneNames = [];
    for (const meta of metas) {
      const r = await window.hubAPI.cloudIntakeTakeFile({
        url: c.url, shopId: c.shopId, token: c.token, id: it.id, orderId,
        file: { name: meta.name, bytes: meta.bytes >= 0 ? meta.bytes : undefined, sha256: meta.sha256, ...(meta.id ? { id: meta.id } : {}) },
      });
      if (!r || !r.ok) { await discardTaken(attachedFiles); return { ok: false, code: 'file', error: (r && r.error) || 'failed' }; }
      if (lost()) {
        // Another computer took the request while this one downloaded: what was taken goes, no quote.
        if (!r.gone && r.attached) attachedFiles.push({ ...r.attached, fromVisitor: true });
        await discardTaken(attachedFiles);
        return { ok: false, code: 'claimed' };
      }
      if (r.gone) {
        // Gone well before the date the cloud gave for it: a storage fault,
        // and the file may still turn up. Left for a person to decide.
        if (automatic && Q && Q.goneEarly(meta, now.getTime())) { await discardTaken(attachedFiles); return { ok: false, code: 'missing-early' }; }
        fileGone = true;
        goneNames.push(meta.name);
      } else {
        // A stranger's file: Slice & print never offers it if it is a machine
        // file (lib/quote-form-intake.js `offeredToPrinter`).
        attachedFiles.push({ ...r.attached, fromVisitor: true });
      }
    }
    if (lost()) { await discardTaken(attachedFiles); return { ok: false, code: 'claimed' }; }
    const meta = metas[0] || null;
    const { clientId, suggestion } = clientFromIntake(p);
    const notes = [
      p.description || '',
      p.qty ? `Qty: ${p.qty}` : '',
      p.material ? `Material: ${shownMaterial(p.material)}` : '',
      p.link ? `Model: ${p.link}` : '',
      p.contact ? `Contact: ${p.contact}` : '',
      ...goneNames.map((name) => t('intake.file_gone_note', { name })),
      // The customer's choice beyond the offered list (khayt-cloud #237): a colour or a material of
      // their own words, which no part can carry.
      ...intakeChoiceNotes(p),
      intakeQuoteNote(p.quote),
    ].filter(Boolean).join('\n');
    const quotedParts = intakeQuoteParts(p);
    const quotedPart = quotedParts[0] || null;
    // NOT a quote-form request: read its lines with the one matching rule
    // (lib/shelf-sale.js — SKU, then exact name, else unmatched) and build the
    // matched products' parts the way a job from the catalogue does
    // (lib/store-order-job.js), as both webhook paths and the Mac's queue do.
    const storeJob = quotedPart ? null : intakeStoreJob(p, orderId);
    const W = global.KhaytWebstoreOrder;
    const fromStore = !quotedPart && !!W && !!W.platformOf(p);
    const storeSaid = fromStore ? intakeStoreSaid(p) : '';
    const order = {
      id: orderId,
      ...(orderId !== jobNumber ? { jobNumber } : {}),
      date: localDateStr(now),
      timestamp: now.toISOString(),
      project: p.title || p.description?.slice(0, 60) || t('intake.requests'),
      clientId: clientId || null,
      material: (quotedPart && quotedPart.material) || p.material || '',
      // Per piece, as lib/order-new.js sums a job's parts.
      printTime: quotedParts.length ? +quotedParts.reduce((s, x) => s + (+x.printTime || 0), 0).toFixed(1) : 0,
      price: intakeQuotePrice(quotedParts.length && quotedParts.every((x) => x.baseCost !== undefined) ? { baseCost: quotedParts.reduce((s, x) => s + (+x.baseCost || 0), 0) } : null),
      status: 'quote',
      statusHistory: [{ status: 'quote', at: now.toISOString() }],
      paymentStatus: 'unpaid',
      paidAmount: 0,
      notes: notes,
      internalNotes: [automatic ? `↳ ${t('intake.requests')} · ${t('qfe.auto_imported')}` : `↳ ${t('intake.requests')}`, storeSaid].filter(Boolean).join('\n'),
      // On a customer of its own, though its email or phone is a customer
      // already in the book: who it looks like, for the shop to Link or Keep
      // separate (openContactSuggestion). Never linked by the import.
      ...(suggestion ? { contactSuggestion: {
        clientId: suggestion.clientId, name: suggestion.name, matched: suggestion.matched,
        preselect: suggestion.preselect, madeClientId: suggestion.madeClientId, madeAs: suggestion.madeAs,
      } } : {}),
      // Which request this came from (and when the cloud filed it), as the Mac
      // stamps it: a second pass finds it instead of making it again, and the
      // customer's quote page links back to their request (portal-refresh).
      intakeId: it.id,
      ...((Q && Q.filedAt(it)) ? { intakeAt: Q.filedAt(it) } : {}),
      attachedFiles,
      parts: quotedParts,
      tags: ['portal'],
      quoteSentAt: null,
      quoteExpiresAt: null,
      quoteVersion: 1,
      quoteRevisions: [],
      source: 'online',
      trackingToken: (() => { const b = new Uint8Array(16); crypto.getRandomValues(b); return Array.from(b, x => x.toString(16).padStart(2, '0')).join(''); })(),
    };
    let priced = order.price > 0;
    if (storeJob && storeJob.storeLines.length) {
      const J = global.KhaytStoreOrderJob;
      Object.assign(order, J.apply(order, storeJob));
      // AT THE MONEY THAT MOVED, whole or not at all (lib/store-order-job.js askingPrice): a line nothing
      // can price is named, and the price waits, instead of the other lines' total standing for it.
      const ask = J.askingPrice(storeJob.reading, p, {
        products: (typeof products !== 'undefined' && Array.isArray(products)) ? products : [],
        inventory: (typeof inventory !== 'undefined' && Array.isArray(inventory)) ? inventory : [],
        consumables: (typeof consumables !== 'undefined' && Array.isArray(consumables)) ? consumables : [],
        settings, printers: typeof printers !== 'undefined' ? printers : [],
      }, (cost) => intakeQuotePrice({ baseCost: cost }));
      order.price = ask.price === null ? 0 : ask.price;
      priced = ask.price !== null;
      order.storeLines = order.storeLines.map((l, i) => (ask.unpriced.includes(i) ? { ...l, unpriced: true } : l));
    } else if (fromStore && global.KhaytStoreOrderJob) {
      // A store order with no line Khayt can read: what the store received is still its price.
      const ask = global.KhaytStoreOrderJob.askingPrice({ lines: [] }, p, { settings }, () => 0);
      if (ask.price !== null) { order.price = ask.price; priced = true; }
    }
    // THE BUYER SAW THE SHOP'S CURRENCY: put on a customer kept in another one, a job that says none is
    // read in the customer's, and 50 SAR became 50 USD (test/fixtures/job-currency-vectors.json, 'web').
    if (order.clientId && typeof clientCurrency === 'function') {
      const shopCur = settings.currency || 'SAR';
      if (clientCurrency(order.clientId) !== shopCur) order.currency = shopCur;
    }
    if (!priced) order.priceToSet = true;   // lib/part-from-print-file.js priceNeeded: no invoice, link or approval at 0
    // What came off the shelf: the count goes down (and is re-dated, because
    // a count carries the date it is current as of), and an order the shelf
    // covers whole is a SALE — recorded completed from stock, nothing queued.
    // lib/storefront-webhook.js `takeOffTheShelf` and the Mac's
    // putOnlineOrder write the same fields.
    let soldFromShelf = false;
    const reading = storeJob && storeJob.reading;
    if (reading && reading.fromShelf > 0) {
      const at = now.toISOString();
      const sf = { ...(settings.storefront || {}) };
      const stockQty = { ...(sf.stockQty || {}) };
      const stockCountedAt = { ...(sf.stockCountedAt || {}) };
      for (const e of global.KhaytShelfSale.effects(reading, at)) {
        if (e.type !== 'deduct') continue;
        stockQty[e.productId] = e.to;
        stockCountedAt[e.productId] = e.countedAt;
      }
      settings.storefront = { ...sf, stockQty, stockCountedAt };
      order.shelfTaken = reading.fromShelf;
      order.notes = [order.notes, `${reading.fromShelf} off the shelf` + (reading.toPrint > 0 ? `, ${reading.toPrint} to print` : '')]
        .filter(Boolean).join('\n');
      if (reading.allFromShelf) {
        soldFromShelf = true;
        Object.assign(order, {
          fromStock: true, status: 'completed', completedAt: at,
          statusHistory: [{ status: 'completed', at }],
          quoteVersion: undefined, quoteRevisions: undefined,
        });
        delete order.quoteVersion; delete order.quoteRevisions;
      }
    }
    // Its price is the shop's (cost plus margin, or the catalogue's), so it
    // says so: unstamped, a customer who bills in EUR read it as EUR.
    stampJobCurrency(order);
    // WHAT THE STORE SAYS OF THE PAYMENT, on the job before it is saved, so one import records it once.
    const paid = fromStore && global.KhaytOrderPayment
      ? global.KhaytOrderPayment.applyStorePayment(order, p, { settings, clients, orders: printLog, today: localDateStr(now) }) : { effects: [] };
    // Paid in full: a job, with an invoice number, not a quote (lib/store-order-job.js fileAsJob).
    const bought = fromStore && global.KhaytWebstoreOrder.comesInAsJob(p, order, { settings, clients });
    if (bought && global.KhaytStoreOrderJob) global.KhaytStoreOrderJob.fileAsJob(order, now.toISOString(), localDateStr(now), typeof knownComputer === 'function' ? knownComputer() : undefined);
    if (order.pendingNumber && typeof holdAccounting === 'function') holdAccounting(order);
    printLog.unshift(order);
    // ON DISK before the request is deleted. This used to delete first and
    // save 300 ms later: a crash or a failed write in between lost the request
    // and the customer's file on the cloud with nothing in the book.
    const saved = await intakeSavedToDisk();
    // Deleted only on a save the store CONFIRMED (true), by the pass and the
    // button alike. One that failed (false), or that cannot say (undefined: a
    // Khayt without hubAPI.saveStore), keeps the request: the quote is made,
    // and the request waits in the list, where Import finds the quote and only
    // deletes.
    if (saved !== true) return { ok: false, code: saved === false ? 'write' : 'unconfirmed', jobId: order.id };
    // Its number first: what goes to the accounts carries it. One that fails is asked for again by itself.
    if (order.pendingNumber && typeof ensureNumberOnDisk === 'function') await ensureNumberOnDisk(order.id, { mine: true });
    // The payment's webhooks and the customer's page, as the Mac sends them. No receipt by mail (the store
    // sent the buyer one), and nothing to the accounts for what is still a quote.
    const later = paid.effects.filter((e) => ['webhook', 'order_webhook', 'republish_portal'].includes(e.type) || (e.type === 'accounting' && order.status !== 'quote'));
    if (later.length && typeof runPaymentEffects === 'function') runPaymentEffects(order, later);
    // A sale, or an order for this shop's products, whose price waits: say which lines, now.
    if (!priced && (soldFromShelf || (storeJob && storeJob.parts.length)) && typeof priceNeededText === 'function') {
      toast(priceNeededText(order, global.KhaytPartFromPrintFile.priceNeeded(order)), 'warning', 9000);
    }
    rememberImported(it);
    // Every file is saved with the quote, so the request (and its files on the cloud) may go: a
    // several-file request at level 4, which only this path sends (khayt-cloud #237).
    return { ok: true, jobId: order.id, soldFromShelf, asJob: order.status === 'pending', priceToSet: !priced, fileGone, suggested: !!suggestion, drained: await dismissIntake(it.id, c, true, metas.length > 1 ? 4 : 3) };
  }

  /**
   * The files an import already saved, removed when a later one fails (#2948 read): nothing is
   * created, so nothing refers to them, and each retry would otherwise leave another copy behind.
   */
  async function discardTaken(attached) {
    for (const f of attached || []) {
      try { if (f && f.filename && window.hubAPI && window.hubAPI.deleteOrderFile) await window.hubAPI.deleteOrderFile(f.filename); } catch (_) { /* best effort */ }
    }
  }

  /** The pending save, written now: true (confirmed), false (failed) or undefined (this Khayt's save cannot say). */
  async function intakeSavedToDisk() {
    if (typeof flushSave === 'function') return flushSave();
    if (typeof saveAll === 'function') saveAll();
    return undefined;
  }

  /** True when Khayt Cloud deleted the request. */
  async function dismissIntake(id, c, silent, fileLevel) {
    try {
      const r = await window.hubAPI.cloudIntakeDelete({ url: c.url, shopId: c.shopId, token: c.token, id, ...(fileLevel === 4 ? { fileLevel: 4 } : {}) });
      if (!r || !r.ok) throw new Error((r && r.error) || 'failed');
      // A request the automatic pass could not delete is deleted now: its warning goes.
      if (typeof global.quoteFormAutoImportDeleted === 'function') global.quoteFormAutoImportDeleted(id);
      stopHolding(id);
      return true;
    } catch (e) { if (!silent) toast(e.message, 'error'); return false; }
  }

  /* A store order line nothing in the catalogue matched (lib/store-order-job.js
   * keeps it on the job as `storeLines[i]` with no productId). The shop picks
   * the product here; its parts are added and reserve their filament like any
   * other open job's. Never guessed for them. */
  function openStoreLinesModal(orderId) {
    const J = global.KhaytStoreOrderJob;
    const order = printLog.find((o) => o && o.id === orderId);
    if (!J || !order) return;
    const waiting = J.unmatched(order);
    if (!waiting.length) return;
    const list = (typeof products !== 'undefined' && Array.isArray(products)) ? products : [];
    const name = (pr) => (typeof localName === 'function' ? localName(pr) : String(pr.id));
    const options = `<option value="">${escapeHtml(t('store.pick_none'))}</option>`
      + list.map((pr) => `<option value="${escapeHtml(pr.id)}">${escapeHtml(name(pr))}${pr.sku ? ` (${escapeHtml(pr.sku)})` : ''}</option>`).join('');
    openFormModal({
      title: t('store.pick_title'),
      sizeLg: false,
      bodyHtml: `<p style="font-size:var(--fs-body, 13px);color:var(--text-dim);margin-bottom:12px;">${escapeHtml(t('store.pick_hint'))}</p>`
        + waiting.map(({ index, line }) => `
          <label for="storeLine${index}">${escapeHtml(line.name)} × ${escapeHtml(String(line.qty))}${line.sku ? ` · SKU ${escapeHtml(line.sku)}` : ''}</label>
          <select id="storeLine${index}" data-line="${index}" style="margin-bottom:10px;">${options}</select>`).join(''),
      onSave(modal) {
        let next = order;
        for (const sel of modal.querySelectorAll('select[data-line]')) {
          const product = list.find((pr) => pr.id === sel.value);
          if (!product) continue;
          const placed = J.assignLine(next, +sel.dataset.line, product,
            { settings, inventory, consumables: (typeof consumables !== 'undefined' ? consumables : []), printers: typeof printers !== 'undefined' ? printers : [] });
          if (placed) next = placed;
        }
        if (next === order) return true;
        Object.assign(order, next);
        saveAll();
        if (typeof renderKanban === 'function') renderKanban();
        if (typeof renderLogs === 'function') renderLogs();
        toast(t('store.placed'), 'success');
        return true;
      },
    });
  }

  global.BNPL_CATALOG = BNPL_CATALOG;
  const api = {
    // The LAN outbox's drain sends a move's webhook with its stable id (renderer/lan-owed-drain.js).
    fireStatusWebhook,
    openStoreLinesModal,
    openOrderRequestsModal,
    importIntakeAsQuote,
    openContactSuggestion,
    resolveContactSuggestion,
    takeIntakeAsQuote,
    renewIntakeHolds,
    intakeRefusalText,
    intakeInFlight,
    copyIntakeLink,
    autoSendEmailNotification,
    checkAndSendDigest,
    fireWebhook,
    generateSurveyPage,
    openRecordSurveyModal,
    getCarrierTrackingUrl,
    openBnplModal,
    startLanServer,
    updateWebhookUrlDisplay,
    webhookSubscriptions,
    resumePendingWebhooks,
    resendWebhookDelivery,
    disableWebhookSubscription,
    loadLanQr,
    refreshLanIntakePinLive,
    reconcileLanServerStatus,
    startTunnelFromSettings,
    exportAccountingCSV,
    renderOrderComments,
    exportOrderStatusPage,
    autoExportStatusPage,
    openSavedStatusPage,
    openCustomerPortalModal,
    aiDraftReply,
    publishOrderToCloudPortal,
    republishPortalIfPublished,
    publishedPages, republishMovedPages,
    openPortalMessages,
    openQuoteApprovalLinkModal,
    clearAllLogs, drawClearAll,
    answersBeforeDelete,
    saidKept,
    sendTelegramForOrder,
    checkTelegramLowStock,
    dispatchPrinterAlerts,
    firePrinterAlert,
    exportIcalFeed,
    renderReferralAnalytics,
    trackShipment,
    // operations-extras.js guards on `typeof deliverWebhook === 'function'`,
    // which was always false from outside this IIFE, so that path never
    // delivered a webhook.
    deliverWebhook,
    // The dashboard and the job page ask for these behind a typeof guard: unexported, the notice never showed.
    heldApprovalLine,
    heldApprovalsOf,
  };
  Object.assign(global, api);
  // NOTE: do NOT set global.KhaytIntegrations here — that name is owned by the
  // market registry (lib/integrations-registry.js: MARKETS/forLocale/…), which
  // loads first. Assigning the feature api to it clobbered the registry and broke
  // KhaytIntegrations.forLocale() (settings market selectors). Feature functions
  // are already exposed as globals via Object.assign(global, api) above.
  if (typeof module !== 'undefined' && module.exports) module.exports = { BNPL_CATALOG, ...api };
})(typeof globalThis !== 'undefined' ? globalThis : window);
