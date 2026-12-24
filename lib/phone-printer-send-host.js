'use strict';
/**
 * Send to printer from a paired phone, served by THIS computer (docs/LAN_API.md
 * "Send to printer"; the Mac's Shop+PhonePrinterSend.swift, #3504 and #3519).
 *
 * The phone never holds the file and never talks to a printer. It names a
 * printer, a job and a file id this computer listed for that job, and this
 * computer sends its own copy the way its own Send to printer does. What both
 * ends agree on (the list's order, reading the body, whether a start is
 * allowed, the phone's words) is lib/phone-printer-send.js, held to
 * test/fixtures/phone-printer-send-vectors.json with the Mac and the phone.
 * This file is the desktop's side of the three routes:
 *
 *   GET  /api/printer/{machineId}/files?job=   files(machineId, jobId)
 *   POST /api/printer/{machineId}/send         send(machineId, body, who)
 *   GET  /api/printer/sends/{sendId}           status(sendId, who)
 *
 * Three rules it exists to keep, as the Mac does:
 *
 *  - A start only on an idle printer whose bed was said clear after its last
 *    print (startGate) and after the printer last changed what it was doing,
 *    on a reading that is current, asked again by the
 *    upload on a reading it has just taken. Otherwise
 *    the whole request is refused with the reason; nothing is uploaded instead.
 *  - Only a file this computer listed for that job. The phone sends back an id
 *    (a hash of the file's place), never a path; an id not in the job's list
 *    now is `404 no-file`.
 *  - At most once per `sendId`, for 30 days with a start and 24 hours without
 *    (lib/phone-printer-send.js remembers), across a restart (the send log):
 *    a retry is told how the first went and sends nothing. A send the log
 *    cannot save is refused before anything reaches the printer. The claim is made
 *    before the first await, so a second request with the same id arriving
 *    while the first is being checked is a repeat, never a second send.
 *
 * Who may send is decided BEFORE this runs (lib/lan-server.js: a signed,
 * enrolled phone whose role holds machines:control and the shop's per-printer
 * "send"). This computer's staff lock is NOT asked: the phone's role is the
 * authority, as on the Mac (beta.48 review, M4, decided for Turki).
 *
 *  - A Stop reaches a start that is still under way (lib/cloud-printer-commands.js stopPlan): it is
 *    called off, or stopped as soon as the printer has it. What was asked of one printer keeps its
 *    order: a start and a Resume wait for the pause or stop before them, and a later Stop or Pause
 *    calls off a Resume that has not gone out. A Stop waits for nothing before it.
 *
 * Everything that touches Electron, the disk or a printer is injected (main.js
 * builds it), so the whole of this is tested without either.
 */
const crypto = require('crypto');
const PPS = require('./phone-printer-send.js');
const PU = require('./printer-upload.js');
const SC = require('./send-checks.js');
const MS = require('./machine-status.js');
const PR = require('./print-runs.js');
const QFI = require('./quote-form-intake.js');
const PC = require('./printer-commands.js');
const POLL = require('./printer-poll-cache.js');
const PA = require('./printer-activity.js');
const CPC = require('./cloud-printer-commands.js');

/**
 * A printer reading older than this, or one whose last poll failed, says nothing about the
 * printer NOW: its state is not read (Fable M-1; a failed poll keeps the last good state).
 */
const LIVE_FRESH_MS = 90 * 1000;
/** Facts read for the files list, kept by place, time and size (Fable L-3). */
const FACTS_KEPT = 64;
/** A send another computer took: remembered, so no road sends it from here. */
const ELSEWHERE = 'elsewhere';
const SEND_ID = /^[A-Za-z0-9-]{16,64}$/;
const JOB_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** This computer's handle for a file: `f` and 31 hex digits of the SHA-256 of its path. Never a path. */
function fileId(fullPath) {
  return 'f' + crypto.createHash('sha256').update(String(fullPath), 'utf8').digest('hex').slice(0, 31);
}

/** When each machine last finished a job, from the book (the renderer's and the Mac's lastFinishedByMachine). */
function lastFinishedByMachine(jobs) {
  const out = {};
  for (const o of Array.isArray(jobs) ? jobs : []) {
    if (!isObj(o) || typeof o.machineId !== 'string' || !o.machineId) continue;
    const at = Date.parse(o.completedAt || '');
    if (Number.isFinite(at) && !(out[o.machineId] >= at)) out[o.machineId] = at;
  }
  return out;
}

/** The road a requester came by: `device` (the shop's Wi-Fi) or `account` (Khayt Cloud). */
function roadOf(who) {
  const s = String(who || '');
  const i = s.indexOf(':');
  return i > 0 ? s.slice(0, i) : '';
}

/** Whether two read bodies are the same send. */
function sameBody(a, b) {
  return !!a && !!b && a.sendId === b.sendId && a.jobId === b.jobId && a.file === b.file && a.start === b.start;
}

/**
 * The sends still remembered, by sendId, kept in one small JSON file so a
 * computer restarted between a send and its retry still knows it. An entry
 * still `sending` when the app starts was cut off: it reads `failed`.
 *
 * `put` says whether the send is on the disk. A file that is there but cannot
 * be read now is asked again on the next use and never written over: taken for
 * an empty log, it would forget every start in it. One whose contents are
 * damaged takes no send either (`damaged`), until the shop says to clear it
 * (`clear`, which keeps the damaged file beside the new one). How a send ended
 * that could not be written is written on the next use.
 */
const LOG_DAMAGED = { status: 500, body: { ok: false, reason: 'send-failed', why: 'log-damaged',
  message: 'This computer\u2019s list of sends from phones is damaged, so it sent nothing to the printer. On that computer, open Settings, find Paired phones and press Clear the list, then send again.' } };
const LOG_UNREADABLE = { status: 500, body: { ok: false, reason: 'send-failed', why: 'log-unreadable',
  message: 'This computer could not read its list of sends from phones, so it sent nothing to the printer. Check that no other program is using Khayt\u2019s files, then send again.' } };
function createSendLog({ fs, path, now }) {
  let unsaved = false;
  let unreadable = false;
  let entries = {};
  let loaded = false;
  let damaged = false;
  const clock = () => (typeof now === 'function' ? now() : Date.now());
  function prune(t) {
    for (const [id, e] of Object.entries(entries)) {
      if (!isObj(e) || !PPS.remembers({ start: isObj(e.body) && e.body.start === true, at: Date.parse(e.at) }, t)) delete entries[id];
    }
  }
  function save() {
    if (!fs || !path || !loaded) return false;
    try {
      const tmp = path + '.tmp';
      // Flushed before it takes the old file's place, so a power cut leaves one or the other whole.
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, sends: entries }), { flush: true });
      fs.renameSync(tmp, path);
      unsaved = false;
      return true;
    } catch (_) { return false; }
  }
  function load() {
    if (loaded) { if (unsaved) save(); return; }
    if (damaged || !fs || !path) return;
    let text = null;
    unreadable = false;
    try { text = fs.readFileSync(path, 'utf8'); } catch (e) { if (!e || e.code !== 'ENOENT') { unreadable = true; return; } }
    if (text !== null) {
      let raw = null;
      try { raw = JSON.parse(text); } catch (_) { raw = null; }
      if (!isObj(raw) || !isObj(raw.sends)) { damaged = true; return; }
      entries = raw.sends;
    }
    loaded = true;
    for (const e of Object.values(entries)) {
      if (isObj(e) && e.state === 'sending') Object.assign(e, { state: 'failed', reason: 'send-failed', message: 'interrupted' });
    }
    prune(clock());
    save();
  }
  load();
  return {
    entry(sendId) { load(); prune(clock()); const e = entries[sendId]; return isObj(e) ? e : null; },
    /** True once the send is on the disk; false leaves nothing held. */
    put(sendId, e) {
      load();
      prune(clock());
      entries[sendId] = e;
      if (save()) return true;
      delete entries[sendId];
      return false;
    },
    damaged() { load(); return damaged; },
    unreadable() { return unreadable; },
    /** Start an empty list in place of a damaged one, which is kept beside it. Never clears one that is well. */
    clear() {
      if (!this.damaged()) return false;
      // Taken away by hand since it was read: there is nothing left to keep.
      try { fs.renameSync(path, `${path}.damaged-${clock()}`); } catch (e) { if (!e || e.code !== 'ENOENT') return false; }
      damaged = false;
      load();
      return true;
    },
    release(sendId) { delete entries[sendId]; unsaved = !save(); },
    finish(sendId, patch) {
      const e = entries[sendId];
      if (!isObj(e)) return;
      Object.assign(e, patch);
      for (const k of ['reason', 'message']) if (e[k] == null) delete e[k];
      unsaved = !save();
    },
  };
}

/** What a held send says: `{ok, sendId, state, reason?, message?}`. */
/** How long a relayed Stop or Resume waits for the printer's own word before it is judged without it. */
const FRESH_WAIT_MS = 5000;
/** `p`, or null when it takes longer than `ms`. */
function within(p, ms) {
  let timer;
  return Promise.race([Promise.resolve(p), new Promise((res) => { timer = setTimeout(res, ms, null); })]).finally(() => clearTimeout(timer));
}

/** A start or a Resume waits this long for the pause or stop said before it, and a Stop this long for a Resume on its way out. */
const TURN_WAIT_MS = 10000;
const RESUME_WAIT_MS = 5000;
/** A Stop for a start that is going out: how often the printer is asked whether it prints, and when the phone hears that it is not known yet. */
const STOP_LOOK_MS = 2000;
const STOP_SAY_MS = 20000;
/** A send another computer took is remembered this long for a Stop said after it (as long as a Stop may take: LATE_MS). */
const GONE_MS = 90 * 1000;
const NOT_PRINTING = 'The printer isn\u2019t printing now. If a print was just sent to it, look at the printer.';
const STOPPING = 'The print was just being sent, so it isn\u2019t known yet whether it stopped. Khayt stops it as soon as the printer has it. Look at the printer.';

function answerOf(sendId, e) {
  const out = { ok: true, sendId, state: e.state };
  if (e.reason) out.reason = e.reason;
  if (e.why) out.why = e.why;
  if (e.message) out.message = String(e.message).slice(0, 300);
  return out;
}

/**
 * @param {object} deps
 * @param {() => object|null} deps.getStore        the book (null while starting)
 * @param {(id:string) => object} deps.getLive     the printer's last reading (printerStatusCache[id])
 * @param {(job:object) => Array<{name:string, fullPath:string, slicedAt?:string|null}>} deps.jobFiles
 *        the files this computer's own Send offers for the job, each where it is on disk
 * @param {(fullPath:string) => Promise<object>} deps.facts   what the send checks read from a file (main's readSendFacts)
 * @param {(machine:object, fullPath:string, start:boolean, lastLook:(null|((reading:object|null, starts?:boolean, name?:string) => (string|null)))) => Promise<{ok:boolean, refused?:string, started?:boolean, filename?:string, error?:string}>} deps.upload
 *        the upload; with a start it asks `lastLook(a fresh reading)` right before the bytes go (and, on a
 *        Bambu, before the start; `starts` false for a look that no start follows, `name` the file's name there), and answers `{ok:false, refused: why}` when that says why not
 * @param {(run:{jobId:string, machineId:string, started:boolean, file:string, sentAs?:string, at:string}) => Promise<void>} deps.recordRun
 * @param {(id:string) => boolean} [deps.busy]     this computer is commanding that printer now
 * @param {() => boolean} [deps.readOnly]          a book from a newer Khayt: nothing is written
 * @param {{entry, put, release, finish}} deps.log the send log (createSendLog)
 * @param {() => number} [deps.now]
 */
function createPhonePrinterSendHost(deps) {
  const d = deps || {};
  const now = () => (typeof d.now === 'function' ? d.now() : Date.now());
  const log = d.log;
  /** What is under way, by printer: starts not over yet ({seq, order, saidAt, relayed, turn, stopped, out, name, over, answered}), controls
   *  not answered yet ({verb, stopped, out, done}), and starts another computer has or may have. */
  const starts = new Map();
  const controls = new Map();
  const gone = new Map();
  /** The last start or Resume that went out to each printer: a Stop still waiting for an older start ends there. */
  const lastOut = new Map();
  const on = (map, id) => (map.has(id) ? [...map.get(id)] : []);
  const enter = (map, id, x) => { if (!map.has(id)) map.set(id, new Set()); map.get(id).add(x); };
  const leave = (map, id, x) => { const set = map.get(id); if (set) { set.delete(x); if (!set.size) map.delete(id); } };
  /** Sends being checked or claimed, by sendId: a repeat waits for the answer instead of hearing "busy". */
  const underway = new Map();
  /** When something was said, on this computer's clock. */
  const saidHere = (opts, t) => (opts && typeof opts.relayedAt === 'number' ? t - ((typeof opts.now === 'number' ? opts.now : t) - opts.relayedAt) : t);
  /** What was asked of any printer, in the order it came. */
  let seqNow = 0;
  const orderOf = (opts) => (opts && Number.isInteger(opts.order) ? opts.order : null);
  /** Printers this computer is sending to now, by id, and how many sends: busy for a start until they are done. */
  const sendingTo = new Map();
  const holdPrinter = (id) => sendingTo.set(id, (sendingTo.get(id) || 0) + 1);
  const freePrinter = (id) => { const n = (sendingTo.get(id) || 0) - 1; if (n > 0) sendingTo.set(id, n); else sendingTo.delete(id); };
  /** When a phone's last command to each printer ran, by id ({from, to}): the change it makes is its own. */
  const phoneCommands = new Map();
  /** Starts refused because the log could not take them, by sendId: refused again until the app restarts
   *  (or in the new list, when a damaged one is cleared). */
  const refusedUnsaved = new Map();
  /** A refusal as the log keeps it: a repeat is told the same, and `status` reads it as a failed send. */
  const refusedEntry = (r) => Object.assign({ state: 'failed', refusal: { status: r.status, body: r.body } },
    // One that came too late reads as the last look's own refusal does (PPS.refusedAtLastLook).
    r.body.reason === 'stale' ? { reason: 'start-refused', why: 'stale' } : { reason: r.body.reason },
    r.body.why ? { why: r.body.why } : {}, r.body.message ? { message: r.body.message } : {});
  const heldFor = (sendId) => log.entry(sendId) || refusedUnsaved.get(sendId) || null;

  const refuse = (status, reason, more) => ({ status, body: Object.assign({ ok: false, reason }, more || {}) });

  function book() { const s = d.getStore ? d.getStore() : null; return isObj(s) ? s : null; }
  function jobsOf(s) { return Array.isArray(s.printLog) ? s.printLog : []; }

  /** The machine a phone named, or why not: not-found, not-connected, not-watched. */
  function machineFor(s, machineId) {
    const list = Array.isArray(s.machines) ? s.machines : [];
    const m = list.find((x) => isObj(x) && x.id === machineId);
    if (!m || MS.isRetired(m)) return { refusal: refuse(404, 'not-found') };
    if (MS.isUnderService(m)) return { refusal: refuse(409, 'not-watched') };
    const api = isObj(m.printerApi) ? m.printerApi : {};
    const type = typeof api.type === 'string' ? api.type : '';
    if (!type || type === 'none' || !api.host) return { refusal: refuse(409, 'not-connected') };
    return { machine: m };
  }

  /** A reading with its state left out when it is stale or its last poll failed. */
  function current(l) {
    if (!isObj(l)) return {};
    const at = Number(l.lastUpdated);
    if (!l.error && Number.isFinite(at) && now() - at <= LIVE_FRESH_MS) return l;
    const { state: _stale, ...rest } = l;
    return rest;
  }
  function liveOf(id) {
    try { return current(d.getLive ? d.getLive(id) : null); } catch (_) { return {}; }
  }

  /**
   * Whether a phone could start a print on `machine` now: null, or why not. `reading` is the
   * last look's fresh reading, from inside this send's own upload (main.js): that look is not
   * refused for being this send, and asks no cache. `own`: how many of the sends to that printer
   * are the asker's own.
   */
  function startGate(s, machine, reading, own = 0) {
    const jobs = jobsOf(s);
    const last = reading !== undefined;
    let busy = last ? false : (sendingTo.get(machine.id) || 0) > own;
    try { if (!busy && !last && typeof d.busy === 'function') busy = !!d.busy(machine.id); } catch (_) { busy = true; }
    const live = last ? current(reading) : liveOf(machine.id);
    // The bed's own time: a change, a silence, or progress that moved (lib/printer-poll-cache.js bedTouchedAt).
    return PPS.startGate(machine, Object.assign({}, live, { lastActivityAt: POLL.bedTouchedAt(live) }), {
      busy,
      lastFinishedByMachine: lastFinishedByMachine(jobs),
      lastStartedByMachine: PPS.lastStartedByMachine(jobs),
    });
  }

  /** Whether this computer has a current reading of what the printer is doing. */
  const seen = (id) => { const l = liveOf(id); return typeof l.state === 'string' && !!l.state; };

  /** The job's files with their handles, first of each place only. */
  function filesFor(job) {
    let list = [];
    try { list = d.jobFiles ? d.jobFiles(job) : []; } catch (_) { list = []; }
    const seen = new Set();
    const out = [];
    for (const f of Array.isArray(list) ? list : []) {
      if (!isObj(f) || typeof f.fullPath !== 'string' || !f.fullPath) continue;
      const id = fileId(f.fullPath);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name: String(f.name || ''), fullPath: f.fullPath, slicedAt: f.slicedAt || null, mtimeMs: f.mtimeMs, size: f.size });
    }
    return out;
  }

  const factsKept = new Map();
  async function factsOf(f) {
    const key = Number.isFinite(f.mtimeMs) && Number.isFinite(f.size) ? `${f.fullPath}|${f.mtimeMs}|${f.size}` : null;
    if (key && factsKept.has(key)) return factsKept.get(key);
    const facts = d.facts ? await d.facts(f.fullPath) : null;
    if (key && isObj(facts) && facts.ok !== false) {
      factsKept.set(key, facts);
      if (factsKept.size > FACTS_KEPT) factsKept.delete(factsKept.keys().next().value);
    }
    return facts;
  }

  /** The shared rule for one file on one printer (lib/send-checks.js sendRule), or null when it could not be asked. */
  async function ruleFor(f, machine, s) {
    let facts;
    try { facts = await factsOf(f); } catch (_) { return null; }
    if (!isObj(facts) || facts.ok === false) return null;
    const live = liveOf(machine.id);
    const loaded = Array.isArray(live.loaded) && live.loaded.length ? live.loaded
      : (Array.isArray(machine.loaded) ? machine.loaded : []);
    try {
      return SC.sendRule({ route: 'phone', file: SC.fileOf(facts), machine, loaded, live, opts: { lastFinishedByMachine: lastFinishedByMachine(jobsOf(s)) } });
    } catch (_) { return null; }
  }

  const findingJSON = (f) => ({ code: f.code, severity: f.severity });

  /**
   * The fit, judged on the name the file is shown by AND on the file that would go: both must
   * pass, as the same kind (Fable H-1). The list and the send ask this one rule.
   */
  function fitOf(type, f) {
    const byName = PU.check(type, f.name);
    if (!byName.ok) return byName;
    const byPlace = PU.check(type, f.fullPath);
    if (!byPlace.ok) return byPlace;
    if (byPlace.kind !== byName.kind) return { ok: false, code: 'wrong_kind', kind: byPlace.kind };
    return byName;
  }
  /** A job that is done or cancelled takes no send: nothing would record it (Fable L-2). */
  const closed = (job) => PR.fields(job, { machineId: '-', at: '-' }) === null;

  async function files(machineId, jobId) {
    const s = book();
    if (!s) return refuse(503, 'busy');
    const got = machineFor(s, machineId);
    if (got.refusal) return got.refusal;
    const machine = got.machine;
    const job = typeof jobId === 'string' && JOB_ID.test(jobId) ? jobsOf(s).find((o) => isObj(o) && o.id === jobId) : null;
    if (!job || closed(job)) return refuse(404, 'no-job');
    const type = machine.printerApi.type;
    const listed = filesFor(job);
    const byId = new Map(listed.map((f) => [f.id, f]));
    const rows = PPS.fileRows(type, listed.map((f) => ({ id: f.id, name: f.name, slicedAt: f.slicedAt })));
    const out = [];
    for (const row of rows) {
      const r = Object.assign({}, row);
      const f = byId.get(r.id);
      if (r.sendable && f) {
        const fit = fitOf(type, f);
        if (!fit.ok) { r.sendable = false; r.code = fit.code; }
      }
      // `findings` on a sendable row: [] when the file was read and nothing was found, LEFT OUT
      // when it was not read or could not be asked, so a phone never reads "not checked" as "clean".
      if (r.sendable && f) {
        const rule = await ruleFor(f, machine, s);
        if (rule && rule.findings) r.findings = rule.findings.map(findingJSON);
      }
      out.push(r);
    }
    const why = startGate(s, machine);
    const state = liveOf(machine.id).state;
    return {
      status: 200,
      body: { ok: true, files: out, printer: { state: typeof state === 'string' ? state : null, mayStart: why == null, why: why || null } },
    };
  }

  /**
   * @param {object} [opts]
   * @param {number} [opts.relayedAt]  a relayed command: when it was said (ms, the oldest of its
   *        stamps; -Infinity for one stamped ahead). A start older than 40 s when its
   *        upload would begin is `409 stale` (lib/cloud-printer-commands.js lateControl).
   * @param {number} [opts.now]        the clock a relayed command is judged by (the server's)
   * @param {(body:object) => Promise<'go'|'elsewhere'|'unchecked'>} [opts.claim]  a relayed command:
   *        posts `body` as this computer's claim on the send (lib/cloud-printer-commands.js, ONE
   *        COMPUTER PER SEND). Nothing is uploaded before it says 'go'.
   * @param {number} [opts.order]      the command's row in the cloud
   */
  async function send(machineId, value, who, opts, again) {
    const relayedAt = opts && typeof opts.relayedAt === 'number' ? opts.relayedAt : null;
    if (!book()) return refuse(503, 'busy');
    const read = PPS.readBody(value);
    if (!read.ok) return refuse(400, 'bad-body', { field: read.field == null ? null : read.field });
    const body = { sendId: read.sendId, jobId: read.jobId, file: read.file, start: read.start };
    const t = now();
    // ONCE PER sendId, before anything else is asked: a retry is told how the
    // first went, whatever has changed since, and never sends again.
    const held = heldFor(body.sendId);
    if (held) {
      // Another requester's sendId is not this one's to ask about (Fable L-1), but the SAME send
      // over the other road (Wi-Fi ↔ Khayt Cloud) is a retry, told how it went: a phone that changed
      // roads mid-send asks again with the same body (the phone's PrinterSend.state, #3504). The
      // desktop cannot tell which account a paired phone belongs to (its records hold none), so a
      // different road is believed; a different requester on the SAME road is not (Dev Hub, Dec 21).
      const me = String(who || '');
      const sameRoad = roadOf(held.who) === roadOf(me);
      if ((sameRoad && held.who !== me) || held.machineId !== machineId || !sameBody(held.body, body)) return refuse(409, 'changed');
      // Another computer's: quiet to the relay; over the Wi-Fi the phone waits for this one, so it is told.
      if (held.state === ELSEWHERE) return sameRoad ? refuse(404, 'unknown-send') : CPC.elsewhere(body.sendId);
      // Its claim is still being asked: whose it is is not known yet.
      if (held.relayed && !held.claimed && held.state === 'sending') {
        if (again === true || !underway.has(body.sendId)) return refuse(503, 'busy');
        await within(underway.get(body.sendId), TURN_WAIT_MS);
        return send(machineId, value, who, opts, true);
      }
      if (isObj(held.refusal)) return Object.assign({ status: held.refusal.status, body: Object.assign({}, held.refusal.body) }, held.unsure ? { unsure: true } : {});
      return { status: 200, body: answerOf(body.sendId, held) };
    }
    // CLAIMED NOW, before the first await, and on the disk or not at all. A refused START keeps its id
    // for the same 30 days (Dev Hub, Dec 22): with its answer lost, the phone asks it again long after
    // the bed was cleared or the spool changed, and that must not print. Only `busy` gives it back,
    // which the phone retries with the same id; so does a file alone. A new tap is a new id.
    const sendId = body.sendId;
    const mine = { machineId, body, who: String(who || ''), state: 'sending', at: new Date(t).toISOString() };
    const claim = opts && typeof opts.claim === 'function' ? opts.claim : null;
    if (claim) mine.relayed = true;
    if (!log.put(sendId, mine)) {
      const no = typeof log.damaged === 'function' && log.damaged() ? LOG_DAMAGED
        : (typeof log.unreadable === 'function' && log.unreadable() ? LOG_UNREADABLE : PPS.NOT_SAVED);
      if (body.start) refusedUnsaved.set(sendId, Object.assign({}, mine, refusedEntry(no)));
      return { status: no.status, body: Object.assign({}, no.body) };
    }
    const seq = ++seqNow;
    const start = body.start ? { seq, order: orderOf(opts), saidAt: saidHere(opts, t), relayed: !!claim, turn: null, stopped: false, out: false, name: '', over: null, answered: null } : null;
    let over = () => {};
    if (start) { start.over = new Promise((res) => { over = res; }); enter(starts, machineId, start); }
    const end = (patch) => {
      if (!start) return;
      leave(starts, machineId, start);
      // Not this computer's: another may have it, and its answer to a Stop is the one that counts.
      if (start.relayed && start.turn !== 'go') enter(gone, machineId, { order: start.order, saidAt: start.saidAt, at: now(), turn: start.turn });
      over({ started: !!patch && patch.state === 'printing', at: now() });
    };
    const going = carryOut(end);
    underway.set(sendId, going.catch(() => {}));
    if (start) start.answered = underway.get(sendId);
    try { return await going; } finally { underway.delete(sendId); }

    async function carryOut(done) {
      let handed = false;
      try {
        return await check(() => { handed = true; });
      } finally { if (!handed) done(); }
    }
    async function check(handOver) {
    /** This computer's claim on a relayed send, asked at most once: 'go', 'elsewhere' or 'unchecked'. */
    let turn = null;
    const claimWith = async (said) => {
      try { turn = await claim(said); } catch (_) { turn = 'unchecked'; }
      if (turn === 'go') log.finish(sendId, { claimed: true });
      else if (turn === 'elsewhere') {
        // `finish` holds it even when the disk takes nothing now; `put` for one already given back.
        log.finish(sendId, { state: ELSEWHERE, reason: null, message: null });
        if (!log.entry(sendId)) log.put(sendId, Object.assign({}, mine, { state: ELSEWHERE }));
      }
      else turn = 'unchecked';
      if (start) start.turn = turn;
      return turn;
    };
    const giveBack = async (r) => {
      if (PPS.keepsRefusal(body.start, r.body.reason)) log.finish(sendId, refusedEntry(r));
      else log.release(sendId);
      // A refusal the other computer must hear too takes the send, when it is made on a current reading
      // of the printer. Without one it is `unsure`: the relay lets a computer that can see it speak first.
      if (claim && turn === null && CPC.claims(r.body) && !CPC.claims(r.body, false, seen(machineId))) {
        log.finish(sendId, { unsure: true });
        return Object.assign({}, r, { unsure: true });
      }
      // Another had it first: quiet.
      if (claim && turn === null && CPC.claims(r.body)) {
        const first = await claimWith(r.body);
        if (first === 'elsewhere') return refuse(404, 'unknown-send');
        // "Stopped" is only said by the computer that had the send: here nobody knows.
        if (first !== 'go' && r.body.reason === 'stopped') {
          const no = CPC.unchecked(sendId);
          log.finish(sendId, Object.assign(refusedEntry(no), { state: no.body.state }));
          return no;
        }
      }
      return r;
    };
    // Judged on the clock the relay read the command by (the server's `now`), when it gave one.
    const judged = opts && typeof opts.now === 'number' && Number.isFinite(opts.now) ? opts.now : t;
    const tooLate = () => body.start && relayedAt != null && CPC.lateControl({ verb: 'start', saidAgo: judged + (now() - t) - relayedAt });
    if (tooLate()) return giveBack(refuse(409, 'stale'));
    const s = book();
    if (!s) return giveBack(refuse(503, 'busy'));
    const got = machineFor(s, machineId);
    if (got.refusal) return giveBack(got.refusal);
    const machine = got.machine;
    if (typeof d.readOnly === 'function' && d.readOnly()) return giveBack(refuse(409, 'read-only'));
    const job = jobsOf(s).find((o) => isObj(o) && o.id === body.jobId);
    if (!job || closed(job)) return giveBack(refuse(404, 'no-job'));
    const file = filesFor(job).find((f) => f.id === body.file);
    if (!file) return giveBack(refuse(404, 'no-file'));
    // The shared fit, then the shared checks: what this computer's own Send
    // would refuse, said to the phone with its code rather than as a failed send.
    const fit = fitOf(machine.printerApi.type, file);
    if (!fit.ok) {
      const code = fit.code || 'unsupported';
      return giveBack(refuse(422, code, code === 'wrong_kind' ? { kind: fit.kind || null } : {}));
    }
    // A file made for another printer does not go from a phone, and only one certainly made for this
    // printer is started (Dec 22). Not asked is not a pass. A start the FILE does not allow is
    // `blocked` too: today's phones read `start-refused` as the printer's own state.
    const rule = await ruleFor(file, machine, s);
    if (!rule || !rule.send) return giveBack(refuse(422, 'blocked', { findings: (rule ? rule.blocked : [{ code: 'not-checked', severity: 'block' }]).map(findingJSON) }));
    if (body.start && !rule.start) {
      return giveBack(refuse(422, 'blocked', { findings: (rule.findings && rule.findings.length ? rule.findings : [{ code: 'not-checked', severity: 'block' }]).map(findingJSON) }));
    }
    if (body.start) {
      // A pause or stop said before this start is done with the printer first.
      const before = on(controls, machine.id).filter((c) => c.seq < seq).map((c) => c.done);
      if (before.length) await within(Promise.all(before), TURN_WAIT_MS);
      if (start.stopped) return giveBack(CPC.stopped(sendId));
      // Two starts at once: the one said first has the printer.
      const taken = on(starts, machine.id).some((x) => x.seq < start.seq && !x.stopped);
      const why = taken ? 'not-idle' : startGate(book() || s, machine);
      if (why) return giveBack(refuse(409, 'start-refused', { why }));
      // Asked again after the checks: the phone gives up at 45 s, so a start may not begin later.
      if (tooLate()) return giveBack(refuse(409, 'stale'));
    }
    holdPrinter(machine.id);
    const sending = { ok: true, sendId, state: 'sending' };
    if (claim) {
      const got = await claimWith(sending);
      if (got !== 'go') {
        freePrinter(machine.id);
        if (got === 'elsewhere') return refuse(404, 'unknown-send');
        // Kept, a file alone too: the claim may have been taken with its reply lost, so this sendId is over.
        const no = CPC.unchecked(sendId);
        log.finish(sendId, { state: no.body.state, reason: no.body.reason });
        return no;
      }
      // Asked again: the claim took time, and somebody may have started the printer meanwhile.
      if (body.start) {
        const why = startGate(book() || s, machine, undefined, 1);
        if (start.stopped || why || tooLate()) {
          freePrinter(machine.id);
          return giveBack(start.stopped ? CPC.stopped(sendId) : tooLate() ? refuse(409, 'stale') : refuse(409, 'start-refused', { why }));
        }
      }
    }
    handOver();
    Promise.resolve()
      .then(() => deliver(machine, job.id, file, body.start, start))
      .catch((e) => ({ state: 'failed', reason: 'send-failed', message: String((e && e.message) || e) }))
      .then((patch) => { try { log.finish(sendId, patch); } finally { freePrinter(machine.id); end(patch); } });
    return { status: 202, body: sending };
    }
  }

  /** The send itself, with the start gate asked again by the upload. */
  async function deliver(machine, jobId, file, start, mine) {
    // The start gate is asked AGAIN by the upload itself (main.js uploadGcodeToPrinter), on a
    // reading it has just taken from the printer: once immediately before the bytes go and, on a
    // Bambu, once more between the upload and the start (Fable M-2; the Mac's sendToPrinter
    // startGate). No reading (the printer did not answer) is no start.
    // From the look that lets the start go, a Stop can no longer call it off (`out`).
    const lastLook = start ? (reading, starts, name) => {
      if (mine && mine.stopped) return 'stopped';
      const s = book();
      if (!s || !isObj(reading)) return 'not-idle';
      const why = startGate(s, machine, reading);
      if (!why && mine && starts !== false) { Object.assign(mine, { out: true, name: name || '' }); lastOut.set(machine.id, mine.seq); }
      return why;
    } : null;
    const out = await d.upload(machine, file.fullPath, !!start, lastLook);
    if (out && out.refused && mine && mine.stopped) return { state: 'failed', reason: 'stopped' };
    if (out && out.refused) return PPS.refusedAtLastLook(out.refused);
    // The rule, asked again of the bytes, said no: the file or the printer's record changed since the
    // answer to the phone. Its own code, and no English for the phone to show.
    if (out && Array.isArray(out.blocked)) return { state: 'failed', reason: 'blocked', why: 'changed' };
    if (!out || out.ok !== true) {
      return { state: 'failed', reason: 'send-failed', message: (out && out.error) || null };
    }
    const started = !!(start && out.started);
    try {
      await d.recordRun({ jobId, machineId: machine.id, started, file: file.name, sentAs: out.filename || '', at: new Date(now()).toISOString() });
    } catch (_) { /* the send went; a run that could not be written does not undo it */ }
    return { state: started ? 'printing' : 'sent' };
  }

  function status(sendId, who) {
    const held = typeof sendId === 'string' && SEND_ID.test(sendId) ? heldFor(sendId) : null;
    if (!held || held.who !== String(who || '')) return refuse(404, 'unknown-send');
    // A relayed send is answered for by the computer that has it, and by no other.
    if (held.relayed && !held.claimed) return refuse(404, 'unknown-send');
    return { status: 200, body: answerOf(sendId, held) };
  }

  /**
   * A phone pausing, resuming or stopping a print (POST /api/printer/{id}/{pause|resume|stop},
   * and the relay's verbs): the window's own command path (main.js sendPrinterCommand through
   * yieldingFor), then the printer read again so the answer carries what it says now. The Mac's
   * Shop.phonePrinterCommand.
   * @param {'pause'|'resume'|'cancel'} verb
   * @param {{relayedAt?: number, now?: number}} [opts]  a relayed command: when it was said and the
   *        clock it is judged by (the server's). A Resume or Stop that comes late is refused
   *        (lib/cloud-printer-commands.js lateControl, lateAnswer). One from the shop's Wi-Fi is not judged.
   */
  async function control(machineId, verb, opts) {
    const s = book();
    if (!s) return refuse(503, 'busy');
    const got = machineFor(s, machineId);
    if (got.refusal) return got.refusal;
    const machine = got.machine;
    const built = PC.buildCommand(machine.printerApi.type, verb, null, { transports: ['mqtt', 'sdcp'] });
    if (built && built.unsupported) return refuse(409, 'unsupported');
    // No await before this: what is under way is asked as it was when this was said.
    const id = machine.id;
    const me = { verb, seq: ++seqNow, stopped: false, out: false, done: null };
    const before = on(controls, id);
    const resumes = before.filter((c) => c.verb === 'resume');
    if (verb !== 'resume') for (const c of resumes) c.stopped = true;
    const stop = { order: orderOf(opts), saidAt: saidHere(opts, now()) };
    const hit = verb === 'cancel' ? on(starts, id).filter((x) => CPC.stopReaches(stop, x)) : [];
    for (const x of hit) if (!x.out) x.stopped = true;
    let over;
    me.done = new Promise((res) => { over = res; });
    enter(controls, id, me);
    try {
      if (verb === 'resume' && before.length) await within(Promise.all(before.map((c) => c.done)), TURN_WAIT_MS);
      else {
        const out = resumes.filter((c) => c.out).map((c) => c.done);
        if (out.length) await within(Promise.all(out), RESUME_WAIT_MS);
      }
      return verb === 'cancel' ? await stopWith(machine, stop, hit, opts) : await command(machine, verb, opts, me);
    } finally { leave(controls, id, me); over(); }
  }

  /** Whether a reading says the printer is printing or paused; true also when it says nothing. */
  function activeOf(machine, reading) {
    if (!isObj(reading) || typeof reading.state !== 'string' || !reading.state) return true;
    const st = PA.machineStatus({ printerApi: machine.printerApi || {} }, { state: reading.state });
    return !st || (st.cls !== 'idle' && st.cls !== 'finished');
  }
  const freshOf = async (machine) => { try { return d.fresh ? await within(d.fresh(machine), FRESH_WAIT_MS) : null; } catch (_) { return null; } };

  /** A Stop, with the starts it is for (lib/cloud-printer-commands.js stopPlan). */
  async function stopWith(machine, stop, hit, opts) {
    // Whose a start is, is known once its claim is answered.
    for (const x of hit) if (x.relayed && !x.out) await within(x.answered, TURN_WAIT_MS);
    for (const g of on(gone, machine.id)) if (now() - g.at > GONE_MS) leave(gone, machine.id, g);
    const out = hit.find((x) => x.out);
    const notOurs = hit.filter((x) => x.relayed && x.turn !== 'go').concat(on(gone, machine.id).filter((g) => CPC.stopReaches(stop, g)));
    const kind = out ? 'out' : notOurs.some((x) => x.turn === 'elsewhere') ? 'elsewhere' : notOurs.length ? 'maybe' : hit.length ? 'waiting' : null;
    if (!kind) return command(machine, 'cancel', opts);
    if (kind === 'out') {
      const r = await within(stopAsItStarts(machine, out), d.stopSayMs || STOP_SAY_MS);
      return r || refuse(502, 'refused', { why: 'stopping', message: STOPPING });
    }
    const reading = await freshOf(machine);
    const plan = CPC.stopPlan({ start: kind, active: activeOf(machine, reading) });
    const r = plan.command === 'now' ? await command(machine, 'cancel', opts) : null;
    // This may be the shop's only computer, so it answers; one the printer does not answer lets another speak first.
    if (plan.say === 'idle') return refuse(502, 'refused', { why: 'not-printing', message: NOT_PRINTING });
    if (plan.say === 'printer') return kind === 'maybe' && !isObj(reading) && r.body.ok !== true ? Object.assign({}, r, { unsure: true }) : r;
    if (plan.say === 'done') return { status: 200, body: { ok: true, state: isObj(reading) && typeof reading.state === 'string' ? reading.state : null } };
    if (r && r.body.ok === true) return r;
    // Quiet to the relay, for the other computer answers; over the Wi-Fi the phone waits for this one.
    return opts && typeof opts.relayedAt === 'number' ? refuse(404, 'unknown-send') : refuse(502, 'refused', { why: 'stopping', message: STOPPING });
  }

  /** What the printer says it prints, against a start's own file: 'ours', 'other', or null when it does not say. */
  function fileOf(reading, x) {
    const said = POLL.fileStem(reading.filename), own = POLL.fileStem(x.name);
    return !said || !own ? null : said === own ? 'ours' : 'other';
  }

  /**
   * The printer's Stop for a start that is going out (lib/cloud-printer-commands.js followStop): when it
   * prints that file or the upload says it started, for up to a minute after an upload that failed. A
   * second tap waits for the same one. Not judged as late: it is for this very print. Null: dropped.
   */
  function stopAsItStarts(machine, x) {
    if (x.follow) return x.follow;
    x.follow = (async () => {
      let ended = null;
      x.over.then((e) => { ended = e; });
      const look = d.stopLookMs || STOP_LOOK_MS;
      for (;;) {
        if (ended) { if (!ended.started) await new Promise((res) => setTimeout(res, look)); } else await within(x.over, look);
        const reading = ended && ended.started ? null : await freshOf(machine);
        const said = isObj(reading) && typeof reading.state === 'string' && !!reading.state;
        const next = CPC.followStop({
          newer: lastOut.get(machine.id) !== x.seq,
          over: !!ended, started: !!ended && ended.started, overAgo: ended ? now() - ended.at : null,
          active: said && activeOf(machine, reading), file: said ? fileOf(reading, x) : null,
        });
        if (next === 'wait') continue;
        if (next === 'drop') return null;
        const r = await command(machine, 'cancel', null);
        if (r.body.ok === true || (ended && ended.started)) return r;
      }
    })().catch(() => null);
    return x.follow;
  }

  /** The command itself, judged by its age when it was relayed. */
  async function command(machine, verb, opts, me) {
    if (opts && typeof opts.relayedAt === 'number' && verb !== 'pause') {
      // Asked of the printer now: this computer's last reading may be old, and the
      // print its Stop was for may be over. No answer: the time since it was said decides alone.
      // A Resume is judged after the asking, right before it goes. A Stop's age is taken before it:
      // the time spent asking is this computer's, and must not be what refuses it.
      const t = now();
      let reading = null;
      try { reading = d.fresh ? await within(d.fresh(machine), FRESH_WAIT_MS) : null; } catch (_) { reading = null; }
      const at = now();
      const changed = isObj(reading) ? POLL.changedAt(reading) : null;
      const own = phoneCommands.get(machine.id);
      // Inside the command itself counts as at its end.
      const settled = own && changed != null && changed >= own.from && changed < own.to ? own.to : changed;
      const asOf = verb === 'cancel' ? t : at;
      const late = CPC.lateControl({
        verb,
        saidAgo: (typeof opts.now === 'number' ? opts.now : t) + (asOf - t) - opts.relayedAt,
        changedAgo: settled == null ? null : at - settled,
        commandAgo: own ? at - own.to : null,
        newPrintAgo: isObj(reading) && Number.isFinite(reading.newPrintAt) ? asOf - reading.newPrintAt : null,
      });
      if (late) {
        // That reading is not kept: without a poll soon, the next tap finds the same change "now" again.
        try { if (d.recheck) d.recheck(machine); } catch (_) { /* the ordinary poll comes */ }
        return CPC.lateAnswer(verb);
      }
      // A Resume starts the machine moving, so never on a guess; a Stop goes without an answer.
      if (verb === 'resume' && !isObj(reading)) return refuse(502, 'refused', { why: 'no-answer', message: 'The printer did not answer, so nothing was sent to it.' });
    }
    if (me && me.stopped) return refuse(409, 'refused', { why: 'stopped', message: 'A Stop or Pause said after this Resume took its place, so nothing was sent to the printer.' });
    if (me) { me.out = true; if (verb === 'resume') lastOut.set(machine.id, me.seq); }
    let out;
    const from = now();
    try { out = d.command ? await d.command(machine, verb) : null; } catch (e) { out = { ok: false, error: String((e && e.message) || e) }; }
    phoneCommands.set(machine.id, { from, to: now() });
    if (!out || out.ok !== true) {
      const said = out && out.error ? String(out.error).slice(0, 300) : null;
      return refuse(502, 'refused', said ? { message: said } : {});
    }
    let reading = null;
    try { reading = d.fresh ? await d.fresh(machine) : null; } catch (_) { reading = null; }
    const state = isObj(reading) && typeof reading.state === 'string' ? reading.state : null;
    return { status: 200, body: { ok: true, state } };
  }

  /** Whether the list of sends is damaged or cannot be read now, so none is taken; and starting a new one when the shop says so. */
  function sendLog() {
    const damaged = typeof log.damaged === 'function' && log.damaged() === true; // reads the list again first
    return { damaged, unreadable: !damaged && typeof log.unreadable === 'function' && log.unreadable() === true };
  }
  function clearSendLog() {
    const ok = typeof log.clear === 'function' && log.clear() === true;
    // The starts refused while there was no list to take them go into the new one.
    if (ok) for (const [id, e] of refusedUnsaved) if (log.put(id, e)) refusedUnsaved.delete(id);
    return { ok };
  }

  return { files, send, status, control, sendLog, clearSendLog };
}

/**
 * Which of the three send routes a path is, or null (the Mac's parsers). The
 * path is the one lan-server routes on: one trailing slash dropped, /v1 read
 * as /api. A job id of "sends" is not a files route.
 */
function routeOf(pathname) {
  const parts = String(pathname || '').split('/');
  if (parts.length !== 5 || parts[0] !== '' || parts[1] !== 'api' || parts[2] !== 'printer') return null;
  let id;
  try { id = decodeURIComponent(parts[3]); } catch (_) { return null; }
  if (!id) return null;
  if (parts[3] === 'sends') return null;
  if (parts[4] === 'files') return { route: 'files', machineId: id };
  if (parts[4] === 'send') return { route: 'send', machineId: id };
  // `stop` is the phone's word for `cancel`, which is accepted too (the Mac's printerPath).
  const verb = { pause: 'pause', resume: 'resume', stop: 'cancel', cancel: 'cancel' }[parts[4]];
  if (verb) return { route: 'control', machineId: id, verb };
  return null;
}
function sendStatusRoute(pathname) {
  const parts = String(pathname || '').split('/');
  if (parts.length !== 5 || parts[0] !== '' || parts[1] !== 'api' || parts[2] !== 'printer' || parts[3] !== 'sends') return null;
  let id;
  try { id = decodeURIComponent(parts[4]); } catch (_) { return null; }
  return id ? { route: 'status', sendId: id } : null;
}
/** "send" for the three send routes, so the shop's per-printer limit is asked for SEND, not control (H1). */
function printerVerb(pathname) {
  const r = routeOf(pathname);
  return (r && r.route !== 'control') || sendStatusRoute(pathname) ? 'send' : 'control';
}

/**
 * The files this computer's own Send to printer offers for a job: its attached
 * files (order-files), each shown by the name it was attached under. The window
 * offers the same list (renderer/kanban.js kanbanPrintable reads attachedFiles).
 */
function attachedFiles(job, { dir, fs, path }) {
  const list = isObj(job) && Array.isArray(job.attachedFiles) ? job.attachedFiles : [];
  const out = [];
  for (const a of list) {
    if (!isObj(a) || typeof a.filename !== 'string' || !a.filename) continue;
    // A machine file a quote-form visitor sent is kept for the shop to look at, never run
    // (the window's kanbanPrintable; lib/quote-form-intake.js offeredToPrinter). Fable H-1.
    if (!QFI.offeredToPrinter(a)) continue;
    const stored = path.basename(a.filename);
    if (stored !== a.filename) continue;                 // a name that is a path is not ours
    const fullPath = path.join(dir, stored);
    let st;
    try { st = fs.lstatSync(fullPath); } catch (_) { continue; }
    if (!st.isFile()) continue;                           // a link here is not sent
    const name = typeof a.originalName === 'string' && a.originalName ? path.basename(a.originalName) : stored;
    out.push({ name, fullPath, slicedAt: PU.kindOf(name) ? new Date(st.mtimeMs).toISOString() : null, mtimeMs: st.mtimeMs, size: st.size });
  }
  return out;
}

/** The fields a send writes on its job (print-runs.js), or null. */
function runFields(job, run) {
  return PR.fields(job, { machineId: run.machineId, at: run.at, started: run.started, file: run.file, sentAs: run.sentAs });
}

const api = { createPhonePrinterSendHost, createSendLog, fileId, lastFinishedByMachine, routeOf, sendStatusRoute, printerVerb, attachedFiles, runFields, roadOf, KEEP_MS: PPS.KEEP_MS, LIVE_FRESH_MS };
module.exports = api;
