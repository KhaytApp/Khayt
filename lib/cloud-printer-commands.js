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
 *
 * ONE COMPUTER PER SEND (test/fixtures/relayed-send-turn-vectors.json): two computers can carry the
 * same computer id (a home folder copied or restored), and both would run a relayed send. So the
 * computer CLAIMS it in the cloud before its upload, by posting its answer under an event id every
 * computer makes alike (`claimId`): the cloud takes an event id once in 24 hours and calls the second
 * a `duplicate`. Looking at the others' answers first would not do: `GET /events?afterId` holds back
 * the last 2 seconds. A claim is posted ONCE, and never given back.
 */
(function (global) {
  'use strict';

  const MAX_AGE_MS = 120 * 1000;
  const SKEW_MS = 30 * 1000;
  const START_AHEAD_MS = 5 * 1000;
  /**
   * A relayed command said longer ago than this is stale when it would act. The phone says "no
   * answer" at 45 s, so what moves a machine (Resume, a start) must not run after that; a Stop may.
   */
  const LATE_MS = Object.freeze({ resume: 40 * 1000, start: 40 * 1000, cancel: 60 * 1000 });
  /** A change this soon after this computer's own phone command is that command's doing. */
  const OWN_CHANGE_MS = 20 * 1000;
  /**
   * A new print seen up to this long after a Stop was said is still the one it was meant for: the
   * phone's clock may be a few seconds slow, and the print is dated when a poll noticed it.
   */
  const NEW_PRINT_MS = 15 * 1000;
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
      const command = { id, machineId, action, role, account };
      // When a control was said, for lateControl. A Stop: when the server received it, for a phone
      // whose clock is slow must still be able to stop a print; without that, the older of the
      // phone's stamps. A Resume: the oldest of all, and one stamped ahead with nothing of the
      // server's to check it by is not known (-Infinity, as a start).
      if (action.kind === 'control') {
        const got = instant(event.receivedAt);
        const phone = [event.at, o.at].map(instant);
        if (action.verb === 'resume') {
          command.saidAt = !Number.isFinite(got) && phone.some((x) => x > now + START_AHEAD_MS) ? -Infinity
            : Math.min(...phone, ...(Number.isFinite(got) ? [got] : []));
        } else command.saidAt = Number.isFinite(got) ? got : Math.min(...phone);
      }
      run.push(command);
    }
    return { run, spent };
  }

  /**
   * Whether a relayed Resume, Stop or start comes too late to run (`409 stale`; review of Dec 22,
   * M1), asked right before the act (a start's: before its upload begins). Pause is never late here.
   *
   *  - All three: said longer ago than LATE_MS.
   *  - Resume: said before the printer last changed what it was doing. A late one started a head
   *    somebody had paused by hand. (A start has startGate.)
   *  - Stop: only when a NEW PRINT was seen to begin after it was said (`newPrintAgo`), by
   *    more than NEW_PRINT_MS, which it would cancel. Silence, a pause, a first answer do not refuse it: when it is not certain the
   *    Stop goes through, for an emergency Stop that does nothing is worse (Dev Hub, Dec 22).
   *
   * Ages in ms, not times: the stamps are on the server's clock and the change on this computer's.
   * `changedAgo` null: not known, so the age alone. `commandAgo`: this computer's last phone
   * command to that printer (null: none). The change within 20 s after it is its own, not news.
   */
  function lateControl(o) {
    const c = isObj(o) ? o : {};
    const num = (v) => typeof v === 'number' && Number.isFinite(v);
    if (!Object.prototype.hasOwnProperty.call(LATE_MS, c.verb)) return false;
    if (!num(c.saidAgo) || c.saidAgo > LATE_MS[c.verb]) return true;
    if (c.verb === 'start') return false;
    if (c.verb === 'cancel') return num(c.newPrintAgo) && c.newPrintAgo + NEW_PRINT_MS < c.saidAgo;
    if (!num(c.changedAgo) || !(c.saidAgo > c.changedAgo)) return false;
    const after = num(c.commandAgo) ? c.commandAgo - c.changedAgo : NaN;
    return !(after >= 0 && after <= OWN_CHANGE_MS);
  }

  /**
   * The answer to a Resume or Stop that came too late. `refused` with a message is what phones
   * already out there can show; `why` is for those that have their own words. (A start's is `stale`,
   * which every phone that can send one knows.)
   */
  function lateAnswer(verb) {
    return { status: 409, body: { ok: false, reason: 'refused', why: 'stale',
      message: verb === 'cancel'
        ? 'The printer was NOT stopped. Your Stop arrived too late. If it still needs to stop, press Stop again.'
        : 'Not resumed: it came too late, or the printer has changed since. Check the printer, then try again.' } };
  }

  /**
   * Whether another computer's answer to a Resume settles it, so this one does not run it again (two
   * computers in a shop: a Resume done by one, the printer then paused by hand, and the other
   * resuming it). Only one that WORKED, or that found it too late: a computer away from the printers
   * answers `refused` for the one that is there. A Stop or a Pause is NEVER skipped for another
   * computer's word (Dev Hub, Dec 22): done twice it harms nobody, swallowed by a wrong answer it does.
   */
  function settledBy(verb, answer) {
    if (verb !== 'resume' || !isObj(answer)) return false;
    return answer.ok === true || answer.why === 'stale';
  }

  /** The per-printer verb the shop's limits are asked for: "control" for pause/resume/stop, else "send". */
  function printerVerbOf(command) {
    return command && command.action && command.action.kind === 'control' ? 'control' : 'send';
  }

  /** Whether an answer is another computer's to give (stay quiet). */
  function quiet(answer) {
    return isObj(answer) && answer.ok === false && QUIET.includes(answer.reason);
  }

  /** What the cloud takes as a device's own event id. */
  const EVENT_ID = /^[A-Za-z0-9._:-]{1,64}$/;
  const eventId = (s) => (EVENT_ID.test(s) ? s : null);

  /**
   * The event id a relayed send is claimed under, the same on every computer: `s.<sendId>` (a phone's
   * retry is a new command with the same sendId), or `c.<command id>` when the phone sent no sendId.
   * null: it does not fit the cloud's rule, so it cannot be claimed and must not go.
   */
  function claimId(commandId, sendId) {
    if (sendId != null) return typeof sendId === 'string' && sendId ? eventId('s.' + sendId) : null;
    return typeof commandId === 'string' && commandId ? eventId('c.' + commandId) : null;
  }

  /**
   * The event id of every other answer: this computer's own, so the cloud never drops one computer's
   * answer as another's. `word`: random, made once each time the app starts. null: too long, so the
   * answer is posted without an id.
   */
  function answerId(commandId, word) {
    if (typeof commandId !== 'string' || !commandId || typeof word !== 'string' || !word) return null;
    return eventId('r.' + commandId + '.' + word);
  }

  /**
   * Whether a relayed send's answer is posted as the claim: "sending", and the refusals that must
   * stop the other computer too (it may hold an older picture of the bed), and a start a Stop cancelled. Busy, no such file and the
   * rest leave the send free, for the other computer may still do it. `repeat`: the answer to a
   * sendId this computer already holds, which claims nothing. `knows` false: no current reading of the
   * printer, so its "not idle" is only "I can't see it" (a laptop away from the shop) and must not take
   * the send from the computer that can. "Too late" and "stopped" need no reading.
   */
  const CLAIMING = Object.freeze(['start-refused', 'stale', 'blocked']);
  const SEEN = Object.freeze(['start-refused', 'blocked']);
  function claims(answer, repeat, knows) {
    if (repeat === true || !isObj(answer)) return false;
    if (knows === false && answer.ok !== true && SEEN.includes(answer.reason)) return false;
    return answer.ok === true ? answer.state === 'sending' || (answer.state === 'failed' && answer.reason === 'stopped') : CLAIMING.includes(answer.reason);
  }

  /**
   * What the cloud's answer to the claim says: 'go' (this computer has the send), 'elsewhere' (another
   * was first: say nothing, send nothing, and remember it) or 'unchecked' (not known: nothing is sent,
   * not the file alone either). `status` 0: no answer.
   */
  function claimOutcome(status, body) {
    if (status !== 200 || !isObj(body) || body.ok !== true) return 'unchecked';
    return body.duplicate === true ? 'elsewhere' : 'go';
  }

  /**
   * What the phone is told when the claim could not be checked, and over the shop's Wi-Fi for a send
   * another computer took. A send that ENDED, not a refusal: a refusal the phone has no word for reads
   * "Nothing was started", which nobody knows here. An ended send with a reason it does not know reads
   * "couldn't tell whether it started, look at the printer", on phones already out there too.
   */
  const unchecked = (sendId) => ({ status: 200, body: { ok: true, sendId, state: 'failed', reason: 'not-claimed' } });
  const elsewhere = (sendId) => ({ status: 200, body: { ok: true, sendId, state: 'failed', reason: 'elsewhere' } });

  /**
   * STOP AGAINST A START UNDER WAY (Dev Hub, Dec 24). A Stop said while a start is still being checked,
   * claimed or uploaded found an idle printer and did nothing, and then the print began. Both roads.
   *
   * Whether a Stop is for that start: `{order, saidAt}` each, `order` the event's row in the cloud when
   * it came that way, `saidAt` on this computer's clock. Two rows: their order. Otherwise the times,
   * with SAME_MS in the Stop's favour (a cloud stamp is cut to the second). Not known: it is.
   */
  const SAME_MS = 2000;
  function stopReaches(stop, start) {
    const a = isObj(stop) ? stop : {};
    const b = isObj(start) ? start : {};
    if (Number.isInteger(a.order) && Number.isInteger(b.order)) return a.order > b.order;
    if (!Number.isFinite(a.saidAt) || !Number.isFinite(b.saidAt)) return true;
    return a.saidAt + SAME_MS >= b.saidAt;
  }
  /**
   * What the Stop does. `start`: 'waiting' (nothing has told the printer to start), 'out' (that may be on
   * its way), 'elsewhere' (another computer has the send) or 'maybe' (this one did not take it, and there
   * may be no other). `active`: the printer is
   * printing or paused now; true also when it did not say.
   *  - cancel: the start is called off here.
   *  - command: the printer's own Stop, 'now', 'after' (as soon as it prints or the upload returns: before
   *    that an idle printer has nothing to stop) or 'none'.
   *  - say: 'done' (stopped: it will not start), 'printer' (how the printer's Stop went), 'success'
   *    (that, when it worked; else quiet, for the other computer's answer is the one that counts) or
   *    'idle' (it isn't printing now; a print may be on its way from elsewhere).
   */
  function stopPlan(c) {
    const o = isObj(c) ? c : {};
    const active = o.active !== false;
    if (o.start === 'out') return { cancel: false, command: 'after', say: 'printer' };
    if (o.start === 'elsewhere') return { cancel: false, command: active ? 'now' : 'none', say: 'success' };
    return { cancel: true, command: active ? 'now' : 'none', say: active ? 'printer' : o.start === 'maybe' ? 'idle' : 'done' };
  }
  /**
   * A Stop for a start that was going out ('after' above), asked again every couple of seconds: 'stop'
   * (send the printer's Stop now), 'wait' or 'drop'. It belongs to that one send, never to the printer:
   * left over from an upload that failed it would end a later print.
   * `over`: the upload returned; `started`: with the start taken; `overAgo` ms since. `active`: the
   * printer SAYS it prints or is paused. `file`: what it prints, 'ours', 'other' or null (not said).
   * `newer`: a later start or Resume went out to it. FOLLOW_MS after an upload without a start it is over,
   * whatever prints: else a printer that refuses the Stop is asked again for as long as it prints.
   */
  const FOLLOW_MS = 60 * 1000;
  function followStop(c) {
    const o = isObj(c) ? c : {};
    if (o.newer === true) return 'drop';
    if (o.over === true && o.started === true) return 'stop';
    if (o.over === true && !(o.overAgo < FOLLOW_MS)) return 'drop';
    if (o.active === true) return o.file === 'other' ? 'drop' : 'stop';
    return 'wait';
  }
  /** How a start ends that a Stop called off. Kept, so a retry with its sendId never starts it. */
  const stopped = (sendId) => ({ status: 200, body: { ok: true, sendId, state: 'failed', reason: 'stopped' } });

  const api = { stopReaches, stopPlan, followStop, FOLLOW_MS, stopped, SAME_MS, claimId, answerId, claims, claimOutcome, unchecked, elsewhere, read, lateControl, lateAnswer, settledBy, fresh, clock, printerVerbOf, quiet, MAX_AGE_MS, SKEW_MS, START_AHEAD_MS, LATE_MS, OWN_CHANGE_MS, NEW_PRINT_MS, ROLES, QUIET };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytCloudPrinterCommands = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
