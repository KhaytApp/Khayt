'use strict';
/**
 * Khayt Cloud's printer relay, answered by THIS computer: a phone away from the shop's Wi-Fi
 * pausing, resuming or stopping a print, or listing, sending and following a Send to printer
 * (docs/LAN_API.md, "the same away from the shop"). The Mac's CloudPrinterCommands.swift.
 *
 * Every 15 s, while Khayt Cloud is unlocked here for the book's own shop with a role that may
 * write, and the "make no internet calls" gate allows `cloud`: `GET /events?afterId=` (the
 * server's cursor, which cannot skip an event or hand one out twice), the `cmd-printer` rows
 * read by lib/cloud-printer-commands.js against the SERVER's clock (`now`), each run through
 * the same host as the LAN routes (lib/phone-printer-send-host.js), and answered with a sealed
 * `cmd-result` carrying the LAN answer's body and the command's `id`.
 *
 * WHO: the server stamps `by: {role, account}` from the posting token. The role is asked against
 * the shop's own per-printer limits (`control` for pause/resume/stop, `send` for the rest), as
 * the LAN gate asks a phone's role; this computer's staff lock is not asked (M4). A send is
 * answered only to the account that made it (`account:<id>`).
 *
 * ONCE: every command that opened is remembered by its sealed id (in a small file, so a
 * restart inside the command window does not see a stop as new), run or not. A row is marked
 * spent, and the cursor moved past it, just before its command starts, so a crash mid-run never runs
 * one twice. An id
 * outside the cloud's own event-id alphabet (`[A-Za-z0-9._:-]{1,64}`) is never run.
 *
 * NOTHING WAITS IN LINE: a page's commands are started in the server's order, each without waiting for
 * the one before, and a poll is over once they have started. A Stop is not held up by a claim, an upload
 * or a slow Pause. What one printer needs in order, the host keeps in order. Only file lists take turns.
 *
 * QUIET: an answer that is another computer's to give (`not-found`, `not-connected`,
 * `not-watched`, `unknown-send`), and a send meant for another computer, is not answered, so
 * with two computers in a shop the one that can see the printer is the one heard. The same for a
 * computer that has not heard from the printer for 3 minutes (the owner's laptop at home): it does
 * not answer a file list, and it holds back the answer of a pause, resume or stop that FAILED, so
 * the computer beside the printer can report its success first (failureWait, someoneDidIt). It may
 * be the shop's only computer, with the printer off, and it cannot know: so it does answer in the
 * end. It TRIES the command at once, and a success is said at once (whenToAnswer).
 *
 * ONE COMPUTER PER SEND: two computers can carry the same computer id (a copied home folder), so a
 * send is claimed in the cloud before its upload (lib/cloud-printer-commands.js claimId, claimOutcome):
 * "sending", or a refusal the other must hear, posted once under an id both make alike. A duplicate:
 * the other computer has it, and this one says and sends nothing. No clear answer: nothing is sent.
 *
 * ANSWERED: a `cmd-result` the cloud did not take (anything but 200) is logged by its status, never
 * its body, and a pause, resume, stop or send answer is posted once more on a 429, a 5xx or no
 * answer, under the same event id so the cloud keeps one. That id is this computer's own (`r.<command
 * id>.<word>`), or the cloud would drop one computer's answer as another's. The cloud takes a sealed answer of at
 * most 3 KB: a file list that would pass it is cut from the end and says how many were left out
 * (`filesLeftOut`).
 *
 * It never throws: `tick()` swallows everything. No token, key or body is ever logged.
 */

const CPC = require('../cloud-printer-commands.js');
const { FRESH_MS } = require('../live-snapshot.js');

/**
 * When this computer answers a phone's relayed command (test/fixtures/relay-quiet-vectors.json):
 * 'now', 'later' (a failure another computer may have done better) or 'never' (another's to give).
 * `heardAgo`: ms since the printer last answered THIS computer, null when it never did. The live
 * printers' own line (lib/live-snapshot.js hasFreshPoll). `unsure`: the host refused without a current
 * reading of the printer.
 * @param {{kind: string, ok: boolean, heardAgo: number|null}} c
 */
function whenToAnswer(c) {
  if (c.unsure === true && c.ok !== true) return 'later';
  if (Number.isFinite(c.heardAgo) && c.heardAgo <= FRESH_MS) return 'now';
  if (c.kind === 'files') return 'never';
  return c.kind === 'control' && c.ok !== true ? 'later' : 'now';
}

/** A held failure waits at least this long, */
const FAIL_WAIT_MS = 5000;
/** and until the command is this old: every computer asks every CHECK_MS, so by then each has seen
 *  it. The phone gives up 45 s after it was said (PrinterControl.swift). */
const FAIL_SAID_MS = 20000;
/** How long to hold a failure, `saidAgo` ms after the command reached the cloud (its `receivedAt`). */
function failureWait(saidAgo) {
  const ago = Number.isFinite(saidAgo) ? Math.max(0, saidAgo) : 0;
  return Math.max(FAIL_WAIT_MS, FAIL_SAID_MS - ago);
}

const CHECK_MS = 15000;
/** Handled command ids are kept this long (the Mac's maxAge × 5). */
const HANDLED_MS = CPC.MAX_AGE_MS * 5;
/** One command's answer is waited for this long; past it the phone hears nothing and polling goes on. */
const ANSWER_MS = 60000;
/** A claim's answer is waited for this long: past it nothing is sent (a start must begin within 40 s of being said). */
const CLAIM_MS = 8000;
/** After a 403 the relay asks again this much later, not never (a role or plan can change back). */
const REFUSED_RETRY_MS = 30 * 60 * 1000;
/** The second post of a control or send answer that was not taken. */
const RETRY_MS = 5000;
/** The cloud's cap on an event's ciphertext: `JSON.stringify(ciphertext).length` (khayt-cloud EVENT_CIPHERTEXT_MAX). */
const EVENT_CIPHERTEXT_MAX = 3 * 1024;
/** A command id, as the cloud's own event ids: anything else is never run or kept. */
const ID = /^[A-Za-z0-9._:-]{1,64}$/;
/** Shops (scopes) whose handled ids and cursor are kept; the least recently used goes first. */
const SCOPES_KEPT = 8;

/** `2026-12-21T09:30:05Z`: the stamp the cloud stores (second precision, UTC). */
function stamp(ms) { return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z'); }

/** `{id: ms}` read from anywhere, as a Map: ids outside ID and stamps that are not numbers are dropped. */
function handledFrom(raw) {
  const out = new Map();
  if (raw instanceof Map) raw = Object.fromEntries(raw);
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, at] of Object.entries(raw)) if (ID.test(id) && Number.isFinite(Number(at))) out.set(id, Number(at));
  return out;
}

/**
 * The handled ids and the cursor, per shop (scope), kept beside the book so a restart remembers
 * them and a switch to another shop and back does not forget them.
 * On disk `{v:2, scopes: {<scope>: {afterId, handled: {id: ms}}}}`; a v1 file (one scope) is read.
 * Written only when something changed. A write that fails is logged once and kept in memory.
 */
function createRelayMemory({ fs, path, log } = {}) {
  const say = typeof log === 'function' ? log : () => {};
  const scopes = new Map();   // scope -> {afterId, handled: Map}
  const keep = (scope, afterId, handled) => {
    if (typeof scope !== 'string' || !scope || scope.length > 512) return;
    scopes.set(scope, { afterId: Number.isInteger(afterId) ? afterId : null, handled: handledFrom(handled) });
  };
  if (fs && path) {
    try {
      const raw = JSON.parse(fs.readFileSync(path, 'utf8'));
      if (raw && typeof raw === 'object' && raw.v === 2 && raw.scopes && typeof raw.scopes === 'object') {
        for (const [scope, m] of Object.entries(raw.scopes)) if (m && typeof m === 'object') keep(scope, m.afterId, m.handled);
      } else if (raw && typeof raw === 'object' && raw.handled && typeof raw.handled === 'object') {
        keep(raw.scope, raw.afterId, raw.handled);
      }
    } catch (_) { /* none yet, or unreadable: start empty */ }
  }
  while (scopes.size > SCOPES_KEPT) scopes.delete(scopes.keys().next().value);
  function serialize() {
    const out = Object.create(null);
    for (const [scope, m] of scopes) {
      const handled = Object.create(null);
      for (const [id, at] of m.handled) handled[id] = at;
      out[scope] = { afterId: m.afterId, handled };
    }
    return JSON.stringify({ v: 2, scopes: out });
  }
  let written = serialize();
  let warned = false;
  function save() {
    if (!fs || !path) return;
    const text = serialize();
    if (text === written) return;
    try {
      fs.writeFileSync(path + '.tmp', text);
      fs.renameSync(path + '.tmp', path);
      written = text;
      warned = false;
    } catch (e) {
      if (!warned) say(`[cloud-printers] the handled commands could not be kept on disk (${(e && e.code) || 'error'}): kept in memory for this session`);
      warned = true;
    }
  }
  return {
    /** This scope's cursor and handled ids (a copy). */
    get(scope) {
      const m = scopes.get(scope);
      return { afterId: m ? m.afterId : null, handled: new Map(m ? m.handled : []) };
    },
    set(scope, { afterId, handled } = {}) {
      if (typeof scope !== 'string' || !scope) return;
      scopes.delete(scope);   // most recently used last
      scopes.set(scope, { afterId: Number.isInteger(afterId) ? afterId : null, handled: handledFrom(handled) });
      while (scopes.size > SCOPES_KEPT) scopes.delete(scopes.keys().next().value);
      save();
    },
  };
}

/**
 * @param {object} d
 * @param {() => ({url, shopId, token, dek, role?, scope}|null)} d.session
 * @param {() => boolean} d.allowed                 the outbound gate's answer for `cloud`
 * @param {(s, afterId:number|null) => Promise<{status:number, body:any}>} d.list   GET /events
 * @param {(s, event:{kind, at, ciphertext, id?}) => Promise<{status:number, body:any}>} d.post   POST /events
 * @param {(ciphertext, dek) => object|null} d.open   lib/sync-crypto.js decryptStore
 * @param {(plain, dek) => object} d.seal            lib/sync-crypto.js encryptStore
 * @param {() => object|null} d.host                 the LAN routes' host (lib/phone-printer-send-host.js)
 * @param {(role:string, verb:'control'|'send') => boolean} d.roleAllows   the shop's rule (rbac canPrinter)
 * @param {() => string|undefined} d.computer        this computer's id (/api/devices/self `computer`)
 * @param {{get, set}} d.memory                      createRelayMemory
 * @param {string} [d.word]                          this start's random word for its answers' event ids
 * @param {() => number} [d.now]
 * @param {(msg: string) => void} [d.log]
 * @param {Function} [d.setTimeout] @param {Function} [d.clearTimeout]   for tests
 */
function createCloudPrinterRelay(d) {
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const log = typeof d.log === 'function' ? d.log : () => {};
  const every = typeof d.setInterval === 'function' ? d.setInterval : setInterval;
  const clear = typeof d.clearInterval === 'function' ? d.clearInterval : clearInterval;
  const later = typeof d.setTimeout === 'function' ? d.setTimeout : setTimeout;
  const cancel = typeof d.clearTimeout === 'function' ? d.clearTimeout : clearTimeout;
  const wait = (ms) => new Promise((resolve) => later(resolve, ms));

  const word = typeof d.word === 'string' && d.word ? d.word : require('node:crypto').randomBytes(4).toString('hex');

  let timer = null;
  let inFlight = false;
  let refusedAt = null;  // 403: asked again REFUSED_RETRY_MS later
  let signIn = false;    // 401
  let gen = 0;
  let filesTurn = Promise.resolve();   // file lists are read one after another

  const TIMED_OUT = Symbol('timed-out');
  /** `answer()`, but never longer than ANSWER_MS, so one stuck printer cannot hold the relay. */
  function answerWithin(command, at, s, order) {
    let t;
    const deadline = new Promise((resolve) => { t = later(() => resolve(TIMED_OUT), ANSWER_MS); });
    return Promise.race([answer(command, at, s, order), deadline]).finally(() => cancel(t));
  }

  /**
   * The sealed answer, at most EVENT_CIPHERTEXT_MAX. A file list that would pass it keeps as many
   * rows from the top as fit and says how many it left out; anything else too big is null.
   */
  function sealFitting(reply, id, dek) {
    const sealOf = (body) => d.seal(Object.assign({}, body, { id }), dek);
    const fits = (c) => JSON.stringify(c).length <= EVENT_CIPHERTEXT_MAX;
    const whole = sealOf(reply);
    if (fits(whole)) return whole;
    if (!Array.isArray(reply.files)) return null;
    const all = reply.files;
    let lo = 0;
    let hi = all.length - 1;
    let best = null;
    while (lo <= hi) {
      const k = (lo + hi) >> 1;
      const c = sealOf(Object.assign({}, reply, { files: all.slice(0, k), filesLeftOut: all.length - k }));
      if (fits(c)) { best = c; lo = k + 1; } else hi = k - 1;
    }
    return best;
  }

  /** Posts the answer; true when the cloud took it (200). */
  async function deliver(s, reply, command) {
    const ciphertext = sealFitting(reply, command.id, s.dek);
    if (!ciphertext) { log('[cloud-printers] an answer was too large for Khayt Cloud: not sent'); return false; }
    // The same id on the second try, so the cloud keeps one answer (POST /events `id`, 24 h).
    const event = { kind: 'cmd-result', at: stamp(now()), ciphertext };
    const eventId = CPC.answerId(command.id, word);
    if (eventId) event.id = eventId;
    const again = command.action && (command.action.kind === 'control' || command.action.kind === 'send');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let status = 0;
      try {
        const r = await d.post(s, event);
        status = r && Number.isInteger(r.status) ? r.status : 0;
      } catch (_) { status = 0; }
      if (status === 200) return true;
      log(`[cloud-printers] Khayt Cloud did not take an answer (${status || 'no answer'})`);
      if (!(again && attempt === 0 && (status === 0 || status === 429 || status >= 500))) return false;
      await wait(RETRY_MS);
    }
    return false;
  }

  /**
   * Posts `reply` as this computer's claim on a relayed send, ONCE: after a lost reply a second post
   * would be called a duplicate of our own. 'go', 'elsewhere' or 'unchecked'.
   */
  async function claimSend(s, reply, command) {
    const id = CPC.claimId(command.id, command.action.body.sendId);
    if (!id || !d.allowed()) return 'unchecked';
    let status = 0;
    let body = null;
    try {
      const ciphertext = sealFitting(reply, command.id, s.dek);
      if (!ciphertext) return 'unchecked';
      let t;
      const given = new Promise((resolve) => { t = later(() => resolve(null), CLAIM_MS); });
      const asked = Promise.resolve(d.post(s, { kind: 'cmd-result', at: stamp(now()), ciphertext, id }));
      asked.catch(() => {});
      const r = await Promise.race([asked, given]).finally(() => cancel(t));
      status = r && Number.isInteger(r.status) ? r.status : 0;
      body = r && r.body;
    } catch (_) { status = 0; }
    const got = CPC.claimOutcome(status, body);
    if (got === 'elsewhere') log('[cloud-printers] another computer has this send: nothing was sent from here');
    if (got === 'unchecked') log(`[cloud-printers] a send could not be claimed (${status || 'no answer'}): nothing was sent`);
    return got;
  }

  /** Whether another computer answered, after the command's own row, that it worked. */
  async function someoneDidIt(s, command, rowId) {
    if (!Number.isInteger(rowId)) return false;
    try {
      const r = await d.list(s, rowId);
      if (!r || r.status !== 200 || !r.body || !Array.isArray(r.body.events)) return false;
      return r.body.events.some((e) => {
        if (!e || e.kind !== 'cmd-result') return false;
        let o = null;
        try { o = d.open(e.ciphertext, s.dek); } catch (_) { o = null; }
        return !!o && typeof o === 'object' && o.id === command.id && o.ok === true;
      });
    } catch (_) { return false; }
  }

  /** A failure held for the computer beside the printer, then said if none reported a success. */
  async function deliverLater(s, reply, command, rowId, saidAgo, mine) {
    await wait(failureWait(saidAgo));
    if (mine !== gen || !d.allowed()) return false;
    if (await someoneDidIt(s, command, rowId)) return false;
    if (mine !== gen || !d.allowed()) return false;
    return deliver(s, reply, command);
  }

  /** What this computer answers `command` (`later`: held first; `said`: already posted, as its claim), or null to stay quiet. */
  async function answer(command, at, s, order) {
    const verb = CPC.printerVerbOf(command);
    let allowed = false;
    try { allowed = CPC.ROLES.includes(command.role) && d.roleAllows(command.role, verb) === true; } catch (_) { allowed = false; }
    if (!allowed) return { ok: false, reason: 'role-scope', required: 'machines:control' };
    const host = d.host ? d.host() : null;
    if (!host) return null;   // not serving phones' printers on this computer
    const who = 'account:' + command.account;
    const a = command.action;
    let out;
    if (a.kind === 'control') out = await host.control(command.machineId, a.verb, { relayedAt: command.saidAt, now: at, order });
    else if (a.kind === 'files') out = await host.files(command.machineId, a.jobId);
    else if (a.kind === 'send') {
      // Meant for another computer: its to answer. Without `computer` it is refused, never guessed.
      const mine = d.computer ? d.computer() : undefined;
      if (a.computer != null && a.computer !== mine) return null;
      if (a.computer == null) return { ok: false, reason: 'bad-body', field: 'computer' };
      let taken = null;
      const claim = async (reply) => { const got = await claimSend(s, reply, command); if (got === 'go') taken = reply; return got; };
      out = await host.send(command.machineId, a.body, who, { relayedAt: a.at, now: at, claim, order });
      if (taken && out && out.body === taken) return { said: true };
    } else if (a.kind === 'status') out = host.status(a.sendId, who);
    else return null;
    const body = out && out.body && typeof out.body === 'object' ? out.body : null;
    if (!body || CPC.quiet(body)) return null;
    const when = d.heardAgo ? whenToAnswer({ kind: a.kind, ok: body.ok === true, heardAgo: d.heardAgo(command.machineId), unsure: out.unsure === true }) : 'now';
    if (when === 'never') return null;
    return when === 'later' ? { later: true, body } : body;
  }

  async function poll() {
    if (!timer || inFlight) return { polled: false, why: 'idle' };
    const s = d.session();
    if (!s || !s.dek || !s.url || !s.shopId || !s.token) return { polled: false, why: 'signed-out' };
    if (typeof s.role === 'string' && s.role.toLowerCase() === 'viewer') return { polled: false, why: 'viewer' };
    if (refusedAt != null) {
      if (now() - refusedAt < REFUSED_RETRY_MS) return { polled: false, why: 'refused' };
      refusedAt = null;
    }
    if (signIn) return { polled: false, why: 'signin' };
    if (!d.allowed()) return { polled: false, why: 'blocked' };
    inFlight = true;
    const mine = gen;
    try {
      const mem = d.memory.get(s.scope);
      let r;
      try { r = await d.list(s, mem.afterId); } catch (e) { return { polled: false, why: e && e.code === 'outbound.blocked' ? 'blocked' : 'network' }; }
      if (mine !== gen) return { polled: false, why: 'stopped' };
      const status = r && Number.isInteger(r.status) ? r.status : 0;
      if (status === 401) { signIn = true; log('[cloud-printers] Khayt Cloud refused the sign-in (401): stopped until it is signed in again'); return { polled: false, why: 'signin' }; }
      if (status === 403) { refusedAt = now(); log('[cloud-printers] Khayt Cloud refused this computer (403): asking again in 30 minutes'); return { polled: false, why: 'refused' }; }
      if (status !== 200 || !r.body || !Array.isArray(r.body.events)) return { polled: false, why: 'error', status };
      const fetchedAt = now();
      const serverClock = CPC.clock(r.body.now, fetchedAt);
      const rows = r.body.events.filter((e) => e && typeof e === 'object');
      let afterId = mem.afterId;
      const handled = new Map();
      for (const [id, at] of mem.handled) if (serverClock - at < HANDLED_MS) handled.set(id, at);
      const keep = () => d.memory.set(s.scope, { afterId, handled });
      const open = (blob) => { try { return d.open(blob, s.dek); } catch (_) { return null; } };
      // What other computers of the shop already answered on this page; opened only when asked.
      let results = null;
      const settledElsewhere = (command) => {
        if (command.action.kind !== 'control') return false;
        if (!results) results = rows.filter((e) => e.kind === 'cmd-result').map((e) => open(e.ciphertext)).filter((o) => o && typeof o === 'object');
        return results.some((o) => o.id === command.id && CPC.settledBy(command.action.verb, o));
      };
      const work = [];
      const carry = async (command, row) => {
        // The server's clock moved on while this waited its turn.
        const at = serverClock + (now() - fetchedAt);
        let reply = null;
        try { reply = await answerWithin(command, at, s, row.id); } catch (_) { reply = null; }
        if (reply === TIMED_OUT) { log('[cloud-printers] a command took over 60 s: not answered'); return false; }
        if (!reply) return false;
        if (reply.said === true) return true;
        // Stopped while it ran (a retoken's stop/start): this poll speaks no more.
        if (mine !== gen || !d.allowed()) return false;
        if (reply.later === true) {
          // From when it reached the cloud, not from the tap: a phone tries the shop's Wi-Fi first and can
          // hand a send over long after it, and the computer beside the printer sees it only from then on.
          const got = Date.parse(row.receivedAt);
          const saidAgo = serverClock + (now() - fetchedAt) - (Number.isFinite(got) ? got : command.saidAt ?? command.action.at);
          deliverLater(s, reply.body, command, row.id, saidAgo, mine).catch(() => {});
          return false;
        }
        return deliver(s, reply, command);
      };
      // In the server's order, the row spent and the cursor moved past it (on disk) just before its
      // command starts. No await in here: a Stop starts right behind what is before it on the page.
      for (const row of rows) {
        const read = CPC.read([row], { open, now: serverClock, handled: new Set(handled.keys()) });
        for (const id of read.spent) if (ID.test(id)) handled.set(id, serverClock);
        if (Number.isInteger(row.id) && (afterId == null || row.id > afterId)) afterId = row.id;
        const run = read.run.filter((c) => ID.test(c.id));
        if (!run.length) continue;
        keep();
        for (const command of run) {
          if (settledElsewhere(command)) continue;
          let p;
          if (command.action.kind === 'files') { p = filesTurn.then(() => (mine === gen ? carry(command, row) : false)); filesTurn = p.catch(() => {}); } else p = carry(command, row);
          work.push(p.catch(() => false));
        }
      }
      keep();
      // The next poll need not wait for the answers; whoever asked for this one may.
      return { polled: true, ran: work.length, work };
    } finally { if (mine === gen) inFlight = false; }
  }

  /** Polls; settles once this poll's answers are given (the next poll does not wait for that). */
  function tick() {
    let p;
    try { p = poll(); } catch (_) { return Promise.resolve({ polled: false, why: 'error' }); }
    return p.then(async (r) => {
      if (!r.work) return r;
      const { work, ...out } = r;
      return { ...out, answered: (await Promise.all(work)).filter((ok) => ok === true).length };
    }).catch(() => ({ polled: false, why: 'error' }));
  }

  function start() {
    if (timer) return Promise.resolve({ polled: false, why: 'running' });
    gen += 1;
    refusedAt = null;
    signIn = false;
    timer = every(() => { tick(); }, CHECK_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return tick();
  }

  function stop() {
    if (timer) clear(timer);
    timer = null;
    gen += 1;
    inFlight = false;
    refusedAt = null;
    signIn = false;
  }

  function state() { return { running: !!timer, signIn, refused: refusedAt != null }; }

  return { start, stop, tick, state, answer };
}

module.exports = {
  whenToAnswer, failureWait,
  createCloudPrinterRelay, createRelayMemory, stamp,
  CHECK_MS, HANDLED_MS, ANSWER_MS, CLAIM_MS, REFUSED_RETRY_MS, RETRY_MS, EVENT_CIPHERTEXT_MAX, SCOPES_KEPT,
};
