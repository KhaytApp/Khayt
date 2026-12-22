/**
 * A phone away from the shop's Wi-Fi asking this computer about a printer, through Khayt
 * Cloud's relay: shop events of kind `cmd-printer` (khayt-cloud docs/api-contract.md, "Shop
 * events", the `cmd-*` relay), sealed with the shop's key and stamped by the server with who
 * sent them (`by: {role, account}`). The Mac's CloudPrinterCommands.swift `read`, rule for
 * rule; held to test/fixtures/cloud-printer-commands-vectors.json.
 *
 * WHICH COMMANDS RUN (`read`):
 *  - `cmd-printer` only; one whose seal does not open, or whose `id` is empty, is skipped.
 *  - Once per sealed `id`: one already handled, or seen earlier on this page, is skipped.
 *    Every command that opened is SPENT (`spent`), run or not, so one refused now (too old,
 *    stamped ahead, unstamped, unknown verb) never runs later when its clock catches up.
 *  - Stamped by the server (`by`): an unstamped command is never run, pause and stop included.
 *    The role is carried through as sent ('' when missing) and judged by the caller.
 *  - Fresh: the event's `at`, the phone's sealed `at` (required) and the server's `receivedAt`
 *    (when sent) are each at most 120 s old and at most 30 s ahead of `now`.
 *  - A known verb: pause, resume, stop (`cancel`), files, send, send-status.
 *
 * A `send` carries `at`: the OLDEST of its stamps, so no one clock alone can make a start look
 * fresh; -Infinity when any of them is more than 5 s ahead (the host then refuses a start as
 * `stale`). And `computer`: the computer the phone meant.
 */
(function (global) {
  'use strict';

  const MAX_AGE_MS = 120 * 1000;
  const SKEW_MS = 30 * 1000;
  const START_AHEAD_MS = 5 * 1000;
  const ROLES = Object.freeze(['owner', 'manager', 'operator']);
  /** Answers that are another computer's to give: this one stays quiet (two computers, one shop). */
  const QUIET = Object.freeze(['not-found', 'not-connected', 'not-watched', 'unknown-send']);
  const RELAY_KEYS = Object.freeze(['id', 'machineId', 'verb', 'at', 'computer']);

  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = (v) => (typeof v === 'string' ? v : null);

  /** An ISO 8601 instant in ms, or NaN. */
  function instant(s) {
    if (typeof s !== 'string' || !s) return NaN;
    return Date.parse(s);
  }

  /** Whether a stamp is within the command window of `now` (ms). */
  function fresh(stamp, now) {
    const at = instant(stamp);
    if (!Number.isFinite(at)) return false;
    const age = now - at;
    return age <= MAX_AGE_MS && age >= -SKEW_MS;
  }

  /** The clock a page is judged by: the server's `now` when it reads, else this computer's. */
  function clock(serverNow, local) {
    const t = instant(serverNow);
    return Number.isFinite(t) ? t : local;
  }

  /**
   * @param {Array} events  `GET /events` rows
   * @param {{open: (ciphertext) => (object|null), now: number, handled: Set<string>|string[]}} ctx
   * @returns {{run: Array<object>, spent: string[]}}
   */
  function read(events, ctx) {
    const c = isObj(ctx) ? ctx : {};
    const now = Number(c.now);
    const seen = new Set(c.handled instanceof Set ? c.handled : (Array.isArray(c.handled) ? c.handled : []));
    const run = [];
    const spent = [];
    for (const event of Array.isArray(events) ? events : []) {
      if (!isObj(event) || event.kind !== 'cmd-printer') continue;
      let o = null;
      try { o = typeof c.open === 'function' ? c.open(event.ciphertext) : null; } catch (_) { o = null; }
      if (!isObj(o)) continue;
      const id = str(o.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      spent.push(id);
      // Unstamped: who sent it is the whole question.
      if (!isObj(event.by)) continue;
      const role = str(event.by.role) || '';
      const account = str(event.by.account) || '';
      const machineId = str(o.machineId);
      const verb = str(o.verb);
      if (!machineId || !verb) continue;
      if (typeof event.at !== 'string' || !fresh(event.at, now)) continue;
      if (typeof o.at !== 'string' || !fresh(o.at, now)) continue;
      if (event.receivedAt != null && !fresh(event.receivedAt, now)) continue;
      let action;
      switch (verb) {
        case 'pause': action = { kind: 'control', verb: 'pause' }; break;
        case 'resume': action = { kind: 'control', verb: 'resume' }; break;
        case 'stop': action = { kind: 'control', verb: 'cancel' }; break;
        case 'files': action = { kind: 'files', jobId: str(o.jobId) }; break;
        case 'send': {
          const body = {};
          for (const k of Object.keys(o)) if (!RELAY_KEYS.includes(k)) body[k] = o[k];
          const stamps = [event.at, o.at];
          if (event.receivedAt != null) stamps.push(event.receivedAt);
          const known = stamps.map(instant);
          if (known.some((t) => !Number.isFinite(t))) continue;
          const oldest = Math.min(...known);
          const newest = Math.max(...known);
          action = { kind: 'send', body, at: newest - now > START_AHEAD_MS ? -Infinity : oldest, computer: str(o.computer) };
          break;
        }
        case 'send-status': {
          const sendId = str(o.sendId);
          if (sendId == null) continue;
          action = { kind: 'status', sendId };
          break;
        }
        default: continue;
      }
      run.push({ id, machineId, action, role, account });
    }
    return { run, spent };
  }

  /** The per-printer verb the shop's limits are asked for: "control" for pause/resume/stop, else "send". */
  function printerVerbOf(command) {
    return command && command.action && command.action.kind === 'control' ? 'control' : 'send';
  }

  /** Whether an answer is another computer's to give (stay quiet). */
  function quiet(answer) {
    return isObj(answer) && answer.ok === false && QUIET.includes(answer.reason);
  }

  const api = { read, fresh, clock, printerVerbOf, quiet, MAX_AGE_MS, SKEW_MS, START_AHEAD_MS, ROLES, QUIET };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytCloudPrinterCommands = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
