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
 * restart inside the command window does not see a stop as new), run or not.
 *
 * QUIET: an answer that is another computer's to give (`not-found`, `not-connected`,
 * `not-watched`, `unknown-send`), and a send meant for another computer, is not answered, so
 * with two computers in a shop the one that can see the printer is the one heard.
 *
 * It never throws: `tick()` swallows everything. No token, key or body is ever logged.
 */

const CPC = require('../cloud-printer-commands.js');

const CHECK_MS = 15000;
/** Handled command ids are kept this long (the Mac's maxAge × 5). */
const HANDLED_MS = CPC.MAX_AGE_MS * 5;

/** `2026-12-21T09:30:05Z`: the stamp the cloud stores (second precision, UTC). */
function stamp(ms) { return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z'); }

/**
 * The handled ids and the cursor, kept beside the book so a restart remembers them.
 * `{v:1, afterId, scope, handled: {id: ms}}`.
 */
function createRelayMemory({ fs, path }) {
  let state = { afterId: null, scope: null, handled: {} };
  if (fs && path) {
    try {
      const raw = JSON.parse(fs.readFileSync(path, 'utf8'));
      if (raw && typeof raw === 'object' && raw.handled && typeof raw.handled === 'object') {
        state = { afterId: Number.isInteger(raw.afterId) ? raw.afterId : null, scope: typeof raw.scope === 'string' ? raw.scope : null, handled: raw.handled };
      }
    } catch (_) { /* none yet, or unreadable: start empty */ }
  }
  function save() {
    if (!fs || !path) return;
    try {
      fs.writeFileSync(path + '.tmp', JSON.stringify({ v: 1, ...state }));
      fs.renameSync(path + '.tmp', path);
    } catch (_) { /* kept in memory for this session */ }
  }
  return {
    get: () => state,
    set(next) { state = next; save(); },
  };
}

/**
 * @param {object} d
 * @param {() => ({url, shopId, token, dek, role?, scope}|null)} d.session
 * @param {() => boolean} d.allowed                 the outbound gate's answer for `cloud`
 * @param {(s, afterId:number|null) => Promise<{status:number, body:any}>} d.list   GET /events
 * @param {(s, event:{kind, at, ciphertext}) => Promise<{status:number, body:any}>} d.post   POST /events
 * @param {(ciphertext, dek) => object|null} d.open   lib/sync-crypto.js decryptStore
 * @param {(plain, dek) => object} d.seal            lib/sync-crypto.js encryptStore
 * @param {() => object|null} d.host                 the LAN routes' host (lib/phone-printer-send-host.js)
 * @param {(role:string, verb:'control'|'send') => boolean} d.roleAllows   the shop's rule (rbac canPrinter)
 * @param {() => string|undefined} d.computer        this computer's id (/api/devices/self `computer`)
 * @param {{get, set}} d.memory                      createRelayMemory
 * @param {() => number} [d.now]
 * @param {(msg: string) => void} [d.log]
 */
function createCloudPrinterRelay(d) {
  const now = typeof d.now === 'function' ? d.now : () => Date.now();
  const log = typeof d.log === 'function' ? d.log : () => {};
  const every = typeof d.setInterval === 'function' ? d.setInterval : setInterval;
  const clear = typeof d.clearInterval === 'function' ? d.clearInterval : clearInterval;

  let timer = null;
  let inFlight = false;
  let refused = false;   // 403
  let signIn = false;    // 401
  let gen = 0;

  /** What this computer answers `command`, or null to stay quiet. */
  async function answer(command, at) {
    const verb = CPC.printerVerbOf(command);
    let allowed = false;
    try { allowed = CPC.ROLES.includes(command.role) && d.roleAllows(command.role, verb) === true; } catch (_) { allowed = false; }
    if (!allowed) return { ok: false, reason: 'role-scope', required: 'machines:control' };
    const host = d.host ? d.host() : null;
    if (!host) return null;   // not serving phones' printers on this computer
    const who = 'account:' + command.account;
    const a = command.action;
    let out;
    if (a.kind === 'control') out = await host.control(command.machineId, a.verb);
    else if (a.kind === 'files') out = await host.files(command.machineId, a.jobId);
    else if (a.kind === 'send') {
      // Meant for another computer: its to answer. Without `computer` it is refused, never guessed.
      const mine = d.computer ? d.computer() : undefined;
      if (a.computer != null && a.computer !== mine) return null;
      if (a.computer == null) return { ok: false, reason: 'bad-body', field: 'computer' };
      out = await host.send(command.machineId, a.body, who, { relayedAt: a.at, now: at });
    } else if (a.kind === 'status') out = host.status(a.sendId, who);
    else return null;
    const body = out && out.body && typeof out.body === 'object' ? out.body : null;
    if (!body || CPC.quiet(body)) return null;
    return body;
  }

  async function poll() {
    if (!timer || inFlight) return { polled: false, why: 'idle' };
    const s = d.session();
    if (!s || !s.dek || !s.url || !s.shopId || !s.token) return { polled: false, why: 'signed-out' };
    if (typeof s.role === 'string' && s.role.toLowerCase() === 'viewer') return { polled: false, why: 'viewer' };
    if (refused) return { polled: false, why: 'refused' };
    if (signIn) return { polled: false, why: 'signin' };
    if (!d.allowed()) return { polled: false, why: 'blocked' };
    inFlight = true;
    const mine = gen;
    try {
      let mem = d.memory.get();
      // Another shop or server: its cursor and its handled ids do not carry over.
      if (mem.scope !== s.scope) mem = { afterId: null, scope: s.scope, handled: {} };
      let r;
      try { r = await d.list(s, mem.afterId); } catch (e) { return { polled: false, why: e && e.code === 'outbound.blocked' ? 'blocked' : 'network' }; }
      if (mine !== gen) return { polled: false, why: 'stopped' };
      const status = r && Number.isInteger(r.status) ? r.status : 0;
      if (status === 401) { signIn = true; log('[cloud-printers] Khayt Cloud refused the sign-in (401): stopped until it is signed in again'); return { polled: false, why: 'signin' }; }
      if (status === 403) { refused = true; log('[cloud-printers] Khayt Cloud refused this computer (403): stopped for this session'); return { polled: false, why: 'refused' }; }
      if (status !== 200 || !r.body || !Array.isArray(r.body.events)) return { polled: false, why: 'error', status };
      const fetchedAt = now();
      const serverClock = CPC.clock(r.body.now, fetchedAt);
      const rows = r.body.events.filter((e) => e && typeof e === 'object');
      // The cursor: the largest id seen. Rows without an integer id leave it where it was.
      let afterId = mem.afterId;
      for (const e of rows) if (Number.isInteger(e.id) && (afterId == null || e.id > afterId)) afterId = e.id;
      const handled = {};
      for (const [id, at] of Object.entries(mem.handled || {})) if (serverClock - Number(at) < HANDLED_MS) handled[id] = Number(at);
      const read = CPC.read(rows, {
        open: (blob) => { try { return d.open(blob, s.dek); } catch (_) { return null; } },
        now: serverClock,
        handled: new Set(Object.keys(handled)),
      });
      // Every command that opened is spent, run or not, BEFORE any runs: a crash mid-run never
      // runs one twice.
      for (const id of read.spent) handled[id] = serverClock;
      d.memory.set({ afterId, scope: s.scope, handled });
      let answered = 0;
      for (const command of read.run) {
        if (mine !== gen) break;
        // The server's clock moved on while earlier commands ran: a start queued behind a slow
        // one is judged at the time it actually runs.
        const at = serverClock + (now() - fetchedAt);
        let reply = null;
        try { reply = await answer(command, at); } catch (_) { reply = null; }
        if (!reply) continue;
        try {
          const ciphertext = d.seal(Object.assign({}, reply, { id: command.id }), s.dek);
          await d.post(s, { kind: 'cmd-result', at: stamp(now()), ciphertext });
          answered += 1;
        } catch (_) { /* the phone hears nothing, which it shows as no answer */ }
      }
      return { polled: true, ran: read.run.length, answered };
    } finally { if (mine === gen) inFlight = false; }
  }

  function tick() {
    let p;
    try { p = poll(); } catch (_) { return Promise.resolve({ polled: false, why: 'error' }); }
    return p.catch(() => ({ polled: false, why: 'error' }));
  }

  function start() {
    if (timer) return Promise.resolve({ polled: false, why: 'running' });
    gen += 1;
    refused = false;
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
    refused = false;
    signIn = false;
  }

  function state() { return { running: !!timer, signIn, refused }; }

  return { start, stop, tick, state, answer };
}

module.exports = { createCloudPrinterRelay, createRelayMemory, stamp, CHECK_MS, HANDLED_MS };
