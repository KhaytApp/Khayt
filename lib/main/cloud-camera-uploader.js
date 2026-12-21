'use strict';
/**
 * "Use this computer for cameras": this computer sends a printer's camera to a phone away
 * from the shop's Wi‑Fi, through Khayt Cloud (khayt-cloud docs/api-contract.md, "Remote
 * camera"; Figma 403:151, approved by Dev Hub for Turki, Dec 21). The Mac's
 * CloudCameraUploader (#3484), rule for rule; the rules themselves are lib/camera-upload.js,
 * held to the Mac's test/fixtures/camera-upload-vectors.json.
 *
 * ── ONLY WHILE SOMEBODY WATCHES ─────────────────────────────────────────────
 *
 * The phone holds a watch lease on one machine. `/live` says when a machine's first lease
 * starts (`camera` `watching: true`) and when its last one ends; on (re)connect
 * `GET …/camera` says what is watched now. While a machine is watched this computer keeps
 * its camera awake (a Snapmaker U1's monitor, lib/main/camera-keep-awake.js), asks it for
 * a still, and sends the still, sealed with the shop's key, at most every 2 s. Nothing is
 * sent when nobody watches: the watch ends with the `camera` stop, with an upload answered
 * `watching: false`, or when the lease's `until` passes, whichever comes first. A picture
 * that has not changed for 20 s is not sent again: it is not live.
 *
 * ── ONE COMPUTER SENDS ──────────────────────────────────────────────────────
 *
 * Khayt Cloud takes frames only from the shop's registered uploader. A free place is taken
 * by itself by the first owner's computer that sends; the owner moves it with the switch in
 * Settings › Khayt Cloud (`setUsed`). Switched off here, this computer also remembers not to
 * take a free place by itself (`declined`), or the next watch would undo the switch; and if
 * a frame already on its way took the place back, the next tick gives it up again.
 *
 * ── NEVER ────────────────────────────────────────────────────────────────────
 *
 * Never logged: the shop's key, a token, a frame, its plaintext, or a camera's address. A
 * machine's id and a status code are all that is ever said. With "Make no internet calls"
 * on (`allowed()` false) nothing is sent and the `/live` stream is let go.
 */

const CU = require('../camera-upload.js');

const CHECK_MS = 15000;
/** How long a holder answer is believed before it is asked again; after no answer, sooner. */
const HOLDER_FOR_MS = 300000;
const HOLDER_RETRY_MS = 60000;
/** After a refusal, how long until the same sign-in is tried again. */
const REFUSED_FOR_MS = 600000;
/** How often the send loop wakes: well inside the 2 s per frame. */
const WAKE_MS = 500;
/** A picture unchanged for this long is not sent again. */
const SAME_FRAME_MS = 20000;
/** How often a failed `GET …/camera` is tried again while `/live` is open. */
const SEED_EVERY_MS = 10000;
/** A watch heard with no `until`: the contract's lease. */
const LEASE_MS = 75000;
/** A send that brought no answer, or a 5xx: tried again this much later. */
const LATER_MS = 10000;
/** The size ladder: longest side, JPEG quality (0–100). The first that seals under the
 *  server's line is sent; a 413 starts the next frame one step down. The Mac's, in its units. */
const LADDER = Object.freeze([[960, 60], [800, 50], [640, 45], [480, 40], [360, 35]]);

/**
 * @param {object} d
 * @param {() => ({url, shopId, token, dek, role, scope}|null)} d.session   unlocked for the book's own shop
 * @param {() => boolean} d.allowed               the outbound gate's answer for `cloud`
 * @param {object} d.client                       {getUploader(s), setUploader(s, on), getWatched(s),
 *                                                 putFrame(s, machine, body), openLive(s, {signal})}
 * @param {() => Array} d.machines                the book's machines
 * @param {(machine) => boolean} d.hasCamera      lib/webcam.js hasCamera
 * @param {(machineId) => Promise<{ok, buf, tag}>} d.still   lib/main/webcam-proxy.js fetchStill
 * @param {(buf, side, quality) => ({jpeg: Buffer, w, h}|null)} d.shrink   re-encoded as JPEG
 * @param {(plain, dek) => object} d.seal         lib/sync-crypto.js encryptStore
 * @param {{hold, release, releaseAll}} d.keepAwake   lib/main/camera-keep-awake.js
 * @param {{get(shopId): boolean, set(shopId, on: boolean)}} d.declined   "switched off here", kept on disk
 * @param {() => void} [d.changed]                the row's state changed (the window asks again)
 */
function createCloudCameraUploader(d) {
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const log = typeof d.log === 'function' ? d.log : () => {};
  const later = typeof d.setTimeout === 'function' ? d.setTimeout : setTimeout;
  const cancel = typeof d.clearTimeout === 'function' ? d.clearTimeout : clearTimeout;
  const every = typeof d.setInterval === 'function' ? d.setInterval : setInterval;
  const clearEvery = typeof d.clearInterval === 'function' ? d.clearInterval : clearInterval;
  const changed = () => { try { if (typeof d.changed === 'function') d.changed(); } catch (_) { /* no window */ } };
  const sleep = (ms, signal) => new Promise((resolve) => {
    const t = later(resolve, ms);
    if (signal) signal.addEventListener('abort', () => { cancel(t); resolve(); }, { once: true });
  });

  let timer = null;
  let holder = null;
  let holderAskedAt = null;
  let problem = null;
  let changing = false;
  let ticking = null;
  let refusedToken = null;
  let refusedAt = null;
  // Every stop moves this on: a send or a stream under way checks it after each wait.
  let generation = 0;
  let live = null;            // { scope, abort: AbortController, run }
  let sendLoop = null;        // the running send loop's promise
  let sendNow = null;         // the send under way, so switching off can wait for it
  const watched = new Map();  // machine id → lease end (ms)
  const lastSent = new Map();
  const sentTag = new Map();
  const sentTagSince = new Map();
  const notBefore = new Map();
  const step = new Map();

  /** A session this computer may send for: unlocked, the book's own shop, not a viewer. */
  function ready() {
    let s = null;
    try { s = d.session(); } catch (_) { s = null; }
    if (!s || !s.dek || !s.url || !s.shopId || !s.token) return null;
    const role = typeof s.role === 'string' && s.role ? s.role.toLowerCase() : null;
    if (role === 'viewer') return null;
    return Object.assign({}, s, { role });
  }
  const gateOpen = () => { try { return d.allowed() === true; } catch (_) { return false; } };
  const declinedHere = (r) => { try { return d.declined.get(r.shopId) === true; } catch (_) { return false; } };
  const machineOf = (id) => {
    let list = [];
    try { list = d.machines() || []; } catch (_) { list = []; }
    return list.find((m) => m && m.id === id) || null;
  };

  function refusedNow(r) { refusedToken = r.token; refusedAt = now(); }
  /** Still refused: the same sign-in, inside REFUSED_FOR_MS. A new sign-in clears it at once. */
  function stillRefused(r) {
    if (refusedToken == null) return false;
    if (refusedToken !== r.token || now() - refusedAt >= REFUSED_FOR_MS) {
      refusedToken = null;
      refusedAt = null;
      if (problem === 'sign_in') problem = null;
      return false;
    }
    return true;
  }

  /** `GET …/camera-uploader`. */
  async function readHolder(r) {
    holderAskedAt = now();
    let res;
    try { res = await d.client.getUploader(r); } catch (_) { return; }
    const status = res && Number.isInteger(res.status) ? res.status : 0;
    if (status === 401) { refusedNow(r); problem = 'sign_in'; changed(); return; }
    if (status !== 200) return;
    holder = CU.holder(res.body);
    refusedToken = null;
    refusedAt = null;
    changed();
  }

  /** One switch change; the row takes the server's answer, never its own guess. */
  async function change(r, on) {
    let res;
    try { res = await d.client.setUploader(r, on); } catch (_) { problem = 'offline'; changed(); return false; }
    const status = res && Number.isInteger(res.status) ? res.status : 0;
    if (status >= 200 && status < 300) {
      const h = CU.holder(res.body);
      if (h) { holder = h; holderAskedAt = now(); changed(); } else await readHolder(r);
      return true;
    }
    problem = status === 401 ? 'sign_in' : status === 403 ? 'owner_only' : 'failed';
    changed();
    await readHolder(r);
    return false;
  }

  /**
   * The owner's switch: on registers this computer (PUT) and forgets "declined"; off
   * remembers "declined", stops, waits for any frame already on its way, and only then
   * clears the place (DELETE) if this computer holds it. In that order, no frame of ours
   * can land after the DELETE and take the place back (Fable, #3484).
   */
  async function setUsed(on) {
    const r = ready();
    if (!r || !CU.mayChange(r.role)) return { ok: false, why: 'owner-only' };
    if (changing) return { ok: false, why: 'busy' };
    changing = true;
    problem = null;
    changed();
    try {
      if (!on) {
        d.declined.set(r.shopId, true);
        const pending = sendNow;
        stop();
        if (pending) { try { await pending; } catch (_) { /* its own */ } }
        if (holder && holder.kind === 'this') await change(r, false);
        return { ok: true };
      }
      const ok = await change(r, true);
      if (ok) d.declined.set(r.shopId, false);
      await tick();
      return { ok };
    } finally {
      changing = false;
      changed();
    }
  }

  /** Start or stop, as the rule says. Run every 15 s, at unlock and after the switch. */
  async function check() {
    const r = ready();
    if (!r || !gateOpen() || stillRefused(r)) { stop(); return; }
    const askAgain = holderAskedAt == null || now() - holderAskedAt > (holder ? HOLDER_FOR_MS : HOLDER_RETRY_MS);
    if (askAgain) await readHolder(r);
    const declined = declinedHere(r);
    // Holding the place though switched off here (a frame on its way took it back): give it up.
    if (CU.mustGiveUp(holder, r.role, declined)) {
      stop();
      await change(r, false);
      return;
    }
    if (!CU.maySend(holder, r.role, declined)) { stop(); return; }
    if (live && live.scope !== r.scope) stop();
    if (!live) startLive(r.scope);
  }

  /** One check at a time; never throws. */
  function tick() {
    if (ticking) return ticking;
    ticking = check().catch(() => {}).finally(() => { ticking = null; });
    return ticking;
  }

  function startLive(scope) {
    const abort = new AbortController();
    const me = { scope, abort, run: generation };
    live = me;
    (async () => {
      let wait = 5000;
      while (live === me && !abort.signal.aborted) {
        const r = ready();
        if (!r || !gateOpen()) break;
        let lines = null;
        try { lines = await d.client.openLive(r, { signal: abort.signal }); } catch (_) { lines = null; }
        if (lines && live === me) {
          wait = 5000;
          // Connected first, then what is watched now: a start that comes between the two is
          // heard on the stream, never lost between them.
          let seeded = await seed(r, me);
          let nextSeed = now() + SEED_EVERY_MS;
          const parser = CU.eventLines();
          try {
            for await (const line of lines) {
              if (live !== me || abort.signal.aborted) return;
              // The "no internet calls" switch, or a sign-out, while connected: let it go.
              if (!gateOpen() || !ready()) break;
              const event = parser.feed(line);
              const w = event ? CU.watch(event) : null;
              if (w) heard(w);
              if (!seeded && now() >= nextSeed) { seeded = await seed(r, me); nextSeed = now() + SEED_EVERY_MS; }
            }
          } catch (_) { /* dropped */ }
        }
        if (live !== me || abort.signal.aborted) return;
        await sleep(wait, abort.signal);
        wait = Math.min(wait * 2, 60000);
      }
      // Ended on its own (signed out, offline): cleared, so the next check may start one.
      if (live === me) stop();
    })().catch(() => {});
  }

  /** `GET …/camera` on (re)connect: every machine watched now. False: not read. */
  async function seed(r, me) {
    let res;
    try { res = await d.client.getWatched(r); } catch (_) { return false; }
    if (live !== me || !res || res.status !== 200) return false;
    const watchedNow = CU.watched(res.body);
    for (const id of [...watched.keys()]) if (!(id in watchedNow)) end(id);
    for (const [id, until] of Object.entries(watchedNow)) begin(id, CU.leaseEnd(until, now()));
    return true;
  }

  function heard(w) {
    if (w.watching) begin(w.machine, CU.leaseEnd(w.until, now()));
    else end(w.machine);
  }

  function begin(id, until) {
    const machine = machineOf(id);
    let camera = false;
    try { camera = !!machine && d.hasCamera(machine) === true; } catch (_) { camera = false; }
    if (!camera || !CU.machineIdOK(id)) return;
    const t = now();
    const endAt = until == null ? t + LEASE_MS : until;
    if (endAt <= t) return;
    const fresh = !watched.has(id);
    watched.set(id, Math.max(watched.get(id) || 0, endAt));
    if (!fresh) return;
    try { d.keepAwake.hold(machine); } catch (_) { /* the still is asked for anyway */ }
    changed();
    startSending();
  }

  function end(id) {
    if (!watched.delete(id)) return;
    try { d.keepAwake.release(id); } catch (_) { /* gone */ }
    for (const m of [lastSent, sentTag, sentTagSince, notBefore]) m.delete(id);
    changed();
  }

  function startSending() {
    if (sendLoop) return;
    const run = generation;
    sendLoop = (async () => {
      while (run === generation && watched.size) {
        sendNow = sendDue(run);
        try { await sendNow; } catch (_) { /* never stops the loop */ }
        sendNow = null;
        if (run !== generation || !watched.size) break;
        await sleep(WAKE_MS);
      }
    })().finally(() => { sendLoop = null; if (run !== generation && watched.size) startSending(); });
  }

  /** Still the same run, and still allowed to send: asked after every wait. */
  function mayGoOn(run) {
    if (run !== generation || !gateOpen()) return null;
    const r = ready();
    if (!r || !CU.maySend(holder, r.role, declinedHere(r))) return null;
    return r;
  }

  /** One pass: every watched machine whose next frame is due. */
  async function sendDue(run) {
    if (!mayGoOn(run)) return;
    for (const [id, until] of [...watched]) {
      const r = mayGoOn(run);
      if (!r) return;
      const t = now();
      // The lease's end passed with no stop heard: stop on our own.
      if (until <= t) { end(id); continue; }
      if (notBefore.has(id) && notBefore.get(id) > t) continue;
      if (lastSent.has(id) && t - lastSent.get(id) < CU.MIN_INTERVAL_MS) continue;
      let got = null;
      try { got = await d.still(id); } catch (_) { got = null; }
      if (run !== generation || !watched.has(id)) return;
      if (!got || !got.ok || !got.buf) { notBefore.set(id, t + CU.MIN_INTERVAL_MS); continue; }
      // The same picture for 20 s: frozen, not live. Not sent again until it changes.
      if (sentTag.get(id) === got.tag && t - (sentTagSince.get(id) || t) >= SAME_FRAME_MS) continue;
      await send(id, got, r, run, t);
    }
  }

  /** The still made small enough, sealed: the first rung (from `from`) under the server's line. */
  function sealed(machine, buf, at, dek, from) {
    for (let rung = Math.max(0, Math.min(from, LADDER.length - 1)); rung < LADDER.length; rung += 1) {
      const [side, quality] = LADDER[rung];
      let small = null;
      try { small = d.shrink(buf, side, quality); } catch (_) { small = null; }
      if (!small || !small.jpeg || !small.jpeg.length) continue;
      const plain = CU.plaintext({ machine, at, w: small.w, h: small.h, jpegBase64: small.jpeg.toString('base64') });
      const body = CU.body(plain, at, (p) => d.seal(p, dek));
      if (body) return { body, rung };
    }
    return null;
  }

  async function send(id, got, r, run, t) {
    const at = new Date(t).toISOString();
    const out = sealed(id, got.buf, at, r.dek, step.get(id) || 0);
    if (!out) { notBefore.set(id, t + LATER_MS); return; }
    if (!mayGoOn(run) || !watched.has(id)) return;
    lastSent.set(id, t);
    let res;
    try { res = await d.client.putFrame(r, id, out.body); } catch (_) { res = null; }
    // Stopped while it was on its way: what it brought back is not this run's to write.
    if (run !== generation) return;
    if (!res) { notBefore.set(id, t + LATER_MS); return; }
    const a = CU.answer(res.status, res.body);
    switch (a.kind) {
      case 'sent': {
        if (sentTag.get(id) !== got.tag) sentTagSince.set(id, t);
        sentTag.set(id, got.tag);
        step.set(id, out.rung);
        const u = CU.leaseEnd(a.until, t);
        if (u != null && watched.has(id) && u > watched.get(id)) watched.set(id, u);
        if (problem === 'taken') { problem = null; changed(); }
        return;
      }
      case 'notWatched': end(id); return;
      case 'notUploader':
        log(`[cloud-cameras] camera upload refused: not the uploader (registered: ${a.registered})`);
        problem = 'taken';
        stop();
        await readHolder(r);
        return;
      case 'refused':
        log(`[cloud-cameras] camera upload refused: ${a.reason || 'no reason'}`);
        refusedNow(r);
        stop();
        return;
      case 'signIn':
        problem = 'sign_in';
        refusedNow(r);
        stop();
        return;
      case 'slowDown': notBefore.set(id, t + a.ms); return;
      case 'tooLarge': step.set(id, Math.min(out.rung + 1, LADDER.length - 1)); return;
      default: notBefore.set(id, t + LATER_MS);
    }
  }

  /** Stop sending and listening, and give back the cameras the watches kept awake. */
  function stop() {
    generation += 1;
    if (live) { try { live.abort.abort(); } catch (_) { /* done */ } }
    live = null;
    for (const id of [...watched.keys()]) end(id);
    try { d.keepAwake.releaseAll(); } catch (_) { /* gone */ }
  }

  /** Started at unlock: a check every 15 s. */
  function start() {
    if (!timer) {
      timer = every(() => { tick(); }, CHECK_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }
    return tick();
  }

  /** Locked, signed out or quitting: everything stops, and what was learned is forgotten. */
  function shutdown() {
    if (timer) clearEvery(timer);
    timer = null;
    stop();
    holder = null;
    holderAskedAt = null;
    problem = null;
    refusedToken = null;
    refusedAt = null;
    changed();
  }

  /** The row's state (Figma 403:151). `shown: false`: not shown (locked, signed out, a viewer). */
  function state() {
    const r = ready();
    if (!r) return { shown: false };
    const declined = declinedHere(r);
    const names = [...watched.keys()].map((id) => { const m = machineOf(id); return (m && m.name) || id; });
    return {
      shown: true,
      owner: CU.mayChange(r.role),
      on: CU.switchOn(holder, r.role, declined),
      known: holder != null,
      holder: holder ? { kind: holder.kind, since: holder.since || null } : null,
      declined,
      sending: names,
      problem,
      changing,
    };
  }

  /** Ask who holds the place now (the row opening). */
  async function refresh() {
    const r = ready();
    if (r && gateOpen()) await readHolder(r);
    return state();
  }

  return {
    start, shutdown, tick, stop, setUsed, state, refresh,
    // For tests: what the loop sees.
    heard, watching: () => new Map(watched),
  };
}

/**
 * "Switched off here", per shop, kept beside the book: `{ "<shopId>": true }`. A write that
 * fails is kept in memory for this session.
 */
function createDeclinedMemory({ fs, path } = {}) {
  let state = {};
  if (fs && path) {
    try {
      const raw = JSON.parse(fs.readFileSync(path, 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [k, v] of Object.entries(raw)) if (v === true && typeof k === 'string') state[k] = true;
      }
    } catch (_) { /* none yet */ }
  }
  return {
    get: (shopId) => Object.prototype.hasOwnProperty.call(state, String(shopId)) && state[String(shopId)] === true,
    set(shopId, on) {
      const next = Object.assign({}, state);
      if (on) next[String(shopId)] = true; else delete next[String(shopId)];
      state = next;
      if (!fs || !path) return;
      try {
        fs.writeFileSync(path + '.tmp', JSON.stringify(state));
        fs.renameSync(path + '.tmp', path);
      } catch (_) { /* kept in memory */ }
    },
  };
}

module.exports = {
  createCloudCameraUploader, createDeclinedMemory,
  CHECK_MS, HOLDER_FOR_MS, HOLDER_RETRY_MS, REFUSED_FOR_MS, WAKE_MS, SAME_FRAME_MS, LEASE_MS, LADDER,
};
