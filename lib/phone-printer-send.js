'use strict';
/**
 * Send to printer from a phone: the rules of the two LAN routes
 * (docs/LAN_API.md, "GET /api/printer/{machineId}/files" and
 * "POST /api/printer/{machineId}/send") and of the same requests through
 * Khayt Cloud's relay (`cmd-printer` kind `send` / `send-status`).
 *
 * The phone never holds the file and never talks to a printer: it asks the
 * computer, which checks the file with the shared rules (printer-upload
 * `check`, send-checks `sendChecks`) and sends it the way its own Send to
 * printer sheet does. This module is what both ends agree on:
 *
 *   - `fileRows`: what the files list says, in its order;
 *   - `readBody`: a send request read strictly (an unknown or loose field is
 *     refused, never guessed);
 *   - `startGate`: whether a print may be STARTED from a phone (Dev Hub,
 *     Dec 20: on either road, only a printer that is idle AND whose bed was
 *     said clear after its last print). Upload-only has no such gate;
 *   - `replyKey`: the phone's words for each answer;
 *   - `remembers`: how long a `sendId` is kept, and `NOT_SAVED`: the answer
 *     when it could not be.
 *
 * The native Mac does not run this file (no JavaScript on the Mac): it holds
 * itself to test/fixtures/phone-printer-send-vectors.json, as the phone does.
 *
 * Pure: times are the caller's.
 */
(function (global) {
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const lib = (name, file) => {
    if (global[name]) return global[name];
    try { return require(file); } catch (_) { return null; }
  };

  /** A send id: what the phone makes once per tap and sends again on a retry. */
  const SEND_ID = /^[A-Za-z0-9-]{16,64}$/;
  /** A file id: the computer's own handle from the files list, never a path. */
  const FILE_ID = /^[A-Za-z0-9_-]{1,64}$/;
  /** A job id the book could hold. */
  const JOB_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
  const BODY_KEYS = ['sendId', 'jobId', 'file', 'start'];

  /**
   * The files list for one job and one printer, as `GET …/files` answers it.
   *
   * `files`: `{id, name, slicedAt|null}` beside the job's models, as the
   * computer found them. Sliced files first, newest first, then models (which
   * a phone cannot send: it does not slice), each by name. Every row says
   * whether it can go to THIS printer, and why not.
   *
   * @returns {Array<{id: string, name: string, kind: string|null, slicedAt: string|null, sendable: boolean, code?: string}>}
   */
  function fileRows(printerType, files) {
    const PU = lib('KhaytPrinterUpload', './printer-upload.js');
    const list = Array.isArray(files) ? files.filter((f) => isObj(f) && typeof f.id === 'string' && FILE_ID.test(f.id) && typeof f.name === 'string' && f.name) : [];
    const rows = list.map((f) => {
      const verdict = PU ? PU.check(printerType, f.name) : { ok: false, code: 'unsupported' };
      const at = typeof f.slicedAt === 'string' && Number.isFinite(Date.parse(f.slicedAt)) ? f.slicedAt : null;
      const row = { id: f.id, name: f.name, kind: PU ? PU.kindOf(f.name) : null, slicedAt: at, sendable: !!verdict.ok };
      if (!verdict.ok) row.code = verdict.code;
      return row;
    });
    const model = (r) => r.code === 'not_sliced';
    return rows.sort((a, b) => (model(a) - model(b))
      || (Date.parse(b.slicedAt || 0) || 0) - (Date.parse(a.slicedAt || 0) || 0)
      || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /**
   * A send request's body, read strictly.
   *
   * `{ok: true, sendId, jobId, file, start}`, or `{ok: false, reason: 'bad-body', field}`.
   * `start` is false unless the body says JSON `true`: absent is false, and
   * anything that is not a boolean (`"true"`, `1`) is refused, so no loose
   * value can ever start a print.
   */
  function readBody(body) {
    if (!isObj(body)) return { ok: false, reason: 'bad-body', field: null };
    for (const k of Object.keys(body)) if (BODY_KEYS.indexOf(k) === -1) return { ok: false, reason: 'bad-body', field: k };
    if (typeof body.sendId !== 'string' || !SEND_ID.test(body.sendId)) return { ok: false, reason: 'bad-body', field: 'sendId' };
    if (typeof body.jobId !== 'string' || !JOB_ID.test(body.jobId)) return { ok: false, reason: 'bad-body', field: 'jobId' };
    if (typeof body.file !== 'string' || !FILE_ID.test(body.file)) return { ok: false, reason: 'bad-body', field: 'file' };
    if (body.start !== undefined && typeof body.start !== 'boolean') return { ok: false, reason: 'bad-body', field: 'start' };
    return { ok: true, sendId: body.sendId, jobId: body.jobId, file: body.file, start: body.start === true };
  }

  /**
   * Whether a phone may START a print on this printer now.
   *
   * `null` when it may; otherwise the `why` of a `409 start-refused`:
   *   - `not-idle`: the printer is printing, paused, finished (its bed holds
   *     the last print until someone says otherwise), offline, or says nothing
   *     we know;
   *   - `bed-not-clear`: a print ended after the last "Bed is clear";
   *   - `bed-unknown`: nobody has said the bed is clear.
   * The bed rule is auto-dispatch `bedState`, the one that offers a printer
   * work; a printer that clears its own bed (`clearsOwnBed`) passes it.
   *
   * Two more, for a start (Fable, #3504 review):
   *   - `opts.busy`: the computer is already sending to or commanding this
   *     printer. Its state may still read idle; it is `not-idle`.
   *   - `opts.lastStartedByMachine`: when a print was last STARTED on each
   *     machine (`lastStartedByMachine`). A print started after the last "Bed is
   *     clear" is on the bed until someone says otherwise, even before the
   *     printer reports it or the job is finished: `bed-not-clear`.
   *
   * And what the printer itself did (review of Dec 22, H1): the book knows only
   * the prints started for a job. A print from the touchscreen, a slicer or the
   * printer card ends in an idle word on many printers, with its part on the
   * bed. So the bed must have been said clear AFTER `live.lastActivityAt` (ms),
   * when the printer last changed what it was doing; not known is
   * `bed-not-clear`. Not asked of a printer that clears its own bed.
   */
  function startGate(machine, live, opts) {
    const PA = lib('KhaytPrinterActivity', './printer-activity.js');
    const AD = lib('KhaytAutoDispatch', './auto-dispatch.js');
    const m = isObj(machine) ? machine : {};
    const l = isObj(live) ? live : {};
    const o = isObj(opts) ? opts : {};
    if (o.busy === true) return 'not-idle';
    const st = PA && typeof l.state === 'string' && l.state ? PA.machineStatus({ printerApi: m.printerApi || {} }, { state: l.state }) : null;
    if (!st || st.cls !== 'idle') return 'not-idle';
    if (!AD || typeof AD.bedState !== 'function') return 'bed-unknown';
    // A start counts as a finish for the bed: what it printed is on the plate.
    const id = typeof m.id === 'string' ? m.id : '';
    const started = isObj(o.lastStartedByMachine) ? Number(o.lastStartedByMachine[id]) : NaN;
    const finishedBy = isObj(o.lastFinishedByMachine) ? o.lastFinishedByMachine : {};
    const finished = Number(finishedBy[id]);
    let bedOpts = o;
    if (id && Number.isFinite(started) && !(Number.isFinite(finished) && finished >= started)) {
      bedOpts = Object.assign({}, o, { lastFinishedByMachine: Object.assign({}, finishedBy, { [id]: started }) });
    }
    const bed = AD.bedState(m, l, bedOpts);
    if (bed === 'ad.bed_not_clear') return 'bed-not-clear';
    if (bed) return 'bed-unknown';
    if (m.clearsOwnBed === true) return null;
    const changed = l.lastActivityAt;
    const cleared = Date.parse(typeof m.bedClearedAt === 'string' ? m.bedClearedAt : '');
    if (typeof changed !== 'number' || !Number.isFinite(changed) || !(cleared > changed)) return 'bed-not-clear';
    return null;
  }

  /**
   * When a print was last started on each machine, from the jobs' print runs
   * (`print-runs.js`: `printRuns: [{machineId, at, started}]`), as milliseconds.
   * Only runs the printer was told to start; an upload alone leaves the bed as it was.
   */
  function lastStartedByMachine(orders) {
    const out = {};
    for (const o of Array.isArray(orders) ? orders : []) {
      const runs = isObj(o) && Array.isArray(o.printRuns) ? o.printRuns : [];
      for (const r of runs) {
        if (!isObj(r) || r.started !== true || typeof r.machineId !== 'string' || !r.machineId) continue;
        const at = Date.parse(typeof r.at === 'string' ? r.at : '');
        if (Number.isFinite(at) && !(out[r.machineId] >= at)) out[r.machineId] = at;
      }
    }
    return out;
  }

  /** The states a send moves through (`send-status`). */
  const STATES = ['sending', 'sent', 'printing', 'failed'];

  /**
   * The phone's words for an answer: a Localizable.strings key. A `refused`
   * answer carries the printer's own `message` beside it.
   */
  function replyKey(answer) {
    const a = isObj(answer) ? answer : {};
    if (a.ok === true) {
      if (a.state === 'printing') return 'send.done.printing';
      if (a.state === 'sent') return 'send.done.sent';
      if (a.state === 'sending') return 'send.sending';
      // A send that ended badly is still an ok answer (`send-status`), a
      // refused start kept under its id included: the words of its reason. A
      // reason this table does not know says neither that it started nor that
      // it did not: a later computer may mean either.
      if (a.state === 'failed') return refusalKey(a) || 'send.why.start_unknown';
      return 'send.why.unreadable';
    }
    return refusalKey(a) || 'send.why.unreadable';
  }

  /** `replyKey` for a refusal's reason and why, or null for one it does not know. */
  function refusalKey(a) {
    switch (a.reason) {
      case 'start-refused':
        // `stale`: taken, then too late at the last look before the start.
        return a.why === 'bed-not-clear' ? 'send.why.bed_not_clear'
          : a.why === 'bed-unknown' ? 'send.why.bed_unknown'
            : a.why === 'stale' ? 'send.why.stale' : 'send.why.not_idle';
      case 'blocked': return 'send.why.blocked';
      case 'not_sliced': return 'send.why.not_sliced';
      case 'wrong_kind': return 'send.why.wrong_kind';
      case 'unsupported': return 'send.why.unsupported';
      case 'no-file': return 'send.why.no_file';
      case 'no-job': return 'send.why.no_job';
      case 'changed': return 'send.why.changed';
      case 'not-found': return 'printer.why.not_found';
      case 'not-connected': case 'not-watched': return 'printer.why.not_connected';
      case 'refused': return 'printer.refused';
      case 'send-failed':
        // Refused before any upload: the computer could not record the send.
        return a.why === 'not-saved' ? 'send.why.not_saved'
          : a.why === 'log-damaged' ? 'send.why.log_damaged'
            : a.why === 'log-unreadable' ? 'send.why.log_unreadable' : 'send.why.failed';
      case 'device-key-required': return 'printer.why.device';
      case 'role-scope': return 'printer.why.role';
      case 'read-only': return 'printer.why.read_only';
      case 'busy': return 'printer.why.busy';
      case 'not-offered': return 'printer.why.old_mac';
      case 'unknown-send': return 'send.why.unknown_send';
      case 'stale': return 'send.why.stale';
      default: return null;
    }
  }

  /** How long a `sendId` is remembered: a file alone, and a send that asked for a start. */
  /**
   * How a send ends when its start is refused at the last look, after the 202 (review of Dec 22,
   * M12): the gate's own code, as on arrival. It was `refused` with the code as the printer's
   * `message`, so the phone read "The printer said: not-idle".
   */
  function refusedAtLastLook(why) {
    return { state: 'failed', reason: 'start-refused', why };
  }

  const KEEP_MS = 24 * 60 * 60 * 1000;
  const KEEP_START_MS = 30 * KEEP_MS;

  /**
   * Whether the computer still holds a send: `entry` is `{start, at}`, times
   * in ms. A start is held for 30 days (Dev Hub, Dec 22): a phone asleep for a
   * day asked its send again with the start in it, and to a computer that had
   * forgotten the id that was a new print. A start whose time cannot be read
   * is held.
   */
  function remembers(entry, now) {
    const e = isObj(entry) ? entry : {};
    const start = e.start === true;
    if (typeof e.at !== 'number' || !Number.isFinite(e.at)) return start;
    return now - e.at < (start ? KEEP_START_MS : KEEP_MS);
  }

  /** Whether a refused send keeps its sendId as one that went does (vectors `refusedKept`): every start but `busy`. */
  function keepsRefusal(start, reason) { return start === true && reason !== 'busy'; }

  /**
   * The answer when a send could not be written to the log. Nothing goes to the
   * printer: after a restart the computer would not know it had. The words are
   * the ones every phone already has for `send-failed`, with this beside them.
   */
  const NOT_SAVED = { status: 500, body: { ok: false, reason: 'send-failed', why: 'not-saved',
    message: 'This computer could not save its record of the send, so it sent nothing to the printer. Check that its disk is not full, then send again.' } };

  const api = { fileRows, readBody, startGate, lastStartedByMachine, replyKey, remembers, refusedAtLastLook, keepsRefusal, NOT_SAVED, STATES, BODY_KEYS, KEEP_MS, KEEP_START_MS };
  global.KhaytPhonePrinterSend = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
