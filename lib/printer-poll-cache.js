/**
 * How a printer's cached status survives a missed poll.
 *
 * The poller used to replace the whole cache entry with `{ error, lastUpdated }`
 * on any failure, which threw away the last known job and progress. A single
 * blip — a Wi-Fi hiccup, or a CORE One taking its usual 20-30s to answer after a
 * power cycle — flipped a card from "printing 61%" to a red "offline" and back.
 *
 * Vendors hit this too and fixed it the same way: Bambu shipped a distinct
 * "Connecting" status specifically so short reconnects stop reading as Offline,
 * and Prusa's most-reported Connect complaint is false "Attention" alerts. A
 * panel that cries wolf gets ignored, and then the real fault is missed — so the
 * cache keeps the last good reading and counts misses, letting the UI decide
 * when a machine is actually gone.
 */

(function (global) {
  /**
   * Is this machine mid-job? Matched on the state strings the pollers actually
   * return across OctoPrint, Moonraker, PrusaLink, Duet and Repetier.
   */
  const PRINTING = /^(printing|busy|running|working)/i;
  const isPrintingState = (s) => PRINTING.test(String(s || ''));

  /**
   * Paused is not printing, but it is not finished either.
   *
   * `captureCompletion` fires on the edge out of printing, and pause is such an
   * edge — so pausing a job recorded its mid-print filament and duration as if the
   * job had ended. With one completion slot that was invisible: the real
   * completion overwrote it minutes or hours later. Keeping a history would have
   * preserved both and started handing out the wrong one, so the edge has to mean
   * "the job is over" before anything remembers more than the last of them.
   */
  const PAUSED = /^(paus)/i;
  const isInJob = (s) => isPrintingState(s) || PAUSED.test(String(s || ''));

  /** How many finished jobs a machine remembers. */
  const COMPLETIONS_KEPT = 8;

  /**
   * Freeze what a finished job actually used.
   *
   * A printer's filament and duration counters are per-job and reset when the next
   * one starts, so "read them when the shop gets round to marking the order done"
   * is not a plan — by then the machine may be two jobs further on. The moment
   * they are true is the transition out of printing, so that is when they are kept.
   *
   * The finished reading is preferred over the last mid-print one because
   * Moonraker and OctoPrint both retain a completed job's stats until the next
   * print begins, and the last poll before the end can be several percent short.
   * The previous reading is the fallback for a printer that clears them instantly.
   */
  function captureCompletion(prev, status, now) {
    const p = prev || {};
    const was = isInJob(p.state);
    const is = isInJob(status && status.state);
    if (!was || is) return p.lastCompleted || null;

    const usable = (a) => !!(a && (a.filamentGrams > 0 || a.durationS > 0));
    const finished = status && status.actuals;
    const during = p.actuals;
    let actuals = usable(finished) ? finished : (usable(during) ? during : null);
    // A Bambu reports no duration of its own, so the time is the one Khayt
    // watched it take — when it watched the whole job (see `tickJobClock`).
    // That replaces a slice prediction, never a printer's own reading.
    if (isBambu(prev, status)) {
      const observed = observedDurationS(p.jobClock, now);
      if (observed !== null && !(actuals && actuals.durationS > 0 && !actuals.timeBasis)) {
        const base = actuals || { filamentMm: null, filamentGrams: null, durationS: null, source: 'bambu' };
        // The time is now the watch's own reading, so the source is the
        // printer ('bambu'), not the sliced file: the completion records
        // `actualsSource.time` from it. The grams keep `gramsBasis: 'sliced'`.
        actuals = { ...base, durationS: observed, timeBasis: 'observed', source: 'bambu' };
      }
    }
    if (!actuals) return p.lastCompleted || null;

    const out = {
      at: now,
      // The job these figures belong to, so the shop is not offered last week's
      // numbers for today's order.
      filename: (status && status.filename) || p.filename || '',
      actuals,
    };
    // How it ended, when the printer's word says (P4): finished, cancelled or
    // failed. A printer that went straight back to "idle" did not say, and
    // the shop's mark decides (lib/run-result.js).
    const result = endedAs(status && status.state, status && status.fault);
    if (result) out.result = result;
    return out;
  }

  /* Bambu's two "cancelled" print_error codes (lib/bambu-faults.js, the same
   * test as lib/printer-alerts.js). A Bambu printer ends a print the shop
   * cancelled on FAILED, and only `fault` (the decoded print_error) tells it
   * from one that went wrong: without this every cancel counted against the
   * printer's success rate (correctness review of #2613). */
  const CANCELLED_FAULT = /\((?:0300_400C|0500_400E)\)/;

  /** 'finished' | 'cancelled' | 'failed' | null from the word a job ended on
   *  and, for Bambu, the fault it named. */
  function endedAs(state, fault) {
    const cls = activityClass(state);
    const w = String(state || '').trim().toLowerCase();
    if (cls === 'finished') return /cancel|stopp/.test(w) ? 'cancelled' : 'finished';
    if (cls === 'person') return CANCELLED_FAULT.test(String(fault || '')) ? 'cancelled' : 'failed';
    return null;
  }

  /* ── HOW LONG A BAMBU JOB TOOK, BY WATCHING IT ───────────────────────────
   *
   * Bambu's report has `mc_remaining_time` and `mc_percent` and no elapsed
   * time, and "remaining ÷ percent" is badly behaved at both ends of a job —
   * which is why `printer-actuals` refuses it. What Khayt CAN know is when it
   * saw the job start printing and when it saw it stop: the poll that first
   * read RUNNING, the poll that first read FINISH (or FAILED, or IDLE), and
   * the polls in between that read PAUSE, whose time is taken off — the same
   * rule as Moonraker's `print_duration`, which excludes pauses because a
   * slicer never predicts somebody swapping a spool.
   *
   * Accurate to the poll interval at each end (30 s on the desktop, 10 s on
   * the Mac), and only claimed when the watch was unbroken:
   *   - Khayt saw the poll before the job say it was not printing, and the
   *     job was at ≤ CLOCK_START_MAX_PCT — it saw the start rather than
   *     opening on a job already running;
   *   - no gap between answered polls longer than CLOCK_MAX_GAP_MS, because a
   *     pause that began and ended inside a gap is a pause nobody counted;
   *   - the printer's job name did not change underneath.
   * Anything else is no observation at all, and the slice prediction (labelled
   * sliced) or the shop's own figure stands instead.
   *
   * Bambu only, deliberately. Every other protocol Khayt speaks reports its
   * own duration, and a printer's reading beats Khayt's watching. */
  const CLOCK_START_MAX_PCT = 2;
  const CLOCK_MAX_GAP_MS = 10 * 60 * 1000;

  function isBambu(prev, status) {
    const t = (status && status.type) || (prev && prev.type) || '';
    return String(t).toLowerCase() === 'bambu';
  }

  function tickJobClock(prev, status, now) {
    const p = prev || {};
    const st = status || {};
    if (!isInJob(st.state)) return null;
    const paused = !isPrintingState(st.state);
    const c = p.jobClock;
    const fresh = () => ({
      startedAt: now,
      // Watched from the start only if Khayt SAW the edge into the job — the
      // poll before this one answered with a state that was not a job (Idle,
      // Preparing, Finished) — and the job is at its beginning. A first poll
      // after launch has no state before it, so a job Khayt opened on is
      // clocked (to keep the edges consistent) and never trusted.
      watched: typeof p.state === 'string' && p.state !== '' && !isInJob(p.state)
        && !paused && !(Number(st.progress) > CLOCK_START_MAX_PCT),
      pausedMs: 0,
      pausedSince: paused ? now : null,
      lastSeenAt: now,
      filename: String(st.filename || ''),
    });
    if (!isInJob(p.state) || !c || typeof c !== 'object') return fresh();
    let watched = !!c.watched;
    if (!(now - c.lastSeenAt <= CLOCK_MAX_GAP_MS)) watched = false;
    if (String(st.filename || '') !== String(c.filename || '')) watched = false;
    let pausedMs = Number(c.pausedMs) || 0;
    let pausedSince = c.pausedSince;
    if (paused && pausedSince == null) pausedSince = now;
    if (!paused && pausedSince != null) { pausedMs += now - pausedSince; pausedSince = null; }
    return { ...c, watched, pausedMs, pausedSince, lastSeenAt: now };
  }

  /** Seconds the job spent printing, or null when the watch was not unbroken. */
  function observedDurationS(clock, now) {
    const c = clock;
    if (!c || typeof c !== 'object' || !c.watched) return null;
    if (!(now - c.lastSeenAt <= CLOCK_MAX_GAP_MS)) return null;
    const paused = (Number(c.pausedMs) || 0) + (c.pausedSince != null ? now - c.pausedSince : 0);
    const ms = now - c.startedAt - paused;
    return ms > 0 ? Math.round(ms / 1000) : null;
  }

  /**
   * The finished jobs this machine still remembers, newest first.
   *
   * One slot was not enough. A shop with two printers, or one printer running
   * overnight, finishes a second job before anyone opens the first job's dialog —
   * and the only record of what the first one cost was gone, silently, with the
   * UI still offering a confident "Measured" figure belonging to the wrong print.
   *
   * `lastCompleted` remains the head of this list, so every existing reader keeps
   * working unchanged; the list is what stops the older ones being destroyed.
   */
  function pushCompletion(prevList, entry) {
    const list = Array.isArray(prevList) ? prevList : [];
    if (!entry) return list;
    // A completion is captured once, on the edge — but a caller that re-merges the
    // same poll must not grow the list. Same job at the same instant is the same
    // event, not a second one.
    if (list.some((c) => c && c.at === entry.at && c.filename === entry.filename)) return list;
    return [entry, ...list].slice(0, COMPLETIONS_KEPT);
  }

  /**
   * TIME LEFT BETWEEN WHOLE-PERCENT STEPS (the Dec 13 printer watch).
   *
   * A slicer's `M73 P` moves `display_status.progress` in whole percents, and
   * `etaWithEstimate` past 25% is `elapsed / f × (1 − f)`: with `f` held while the
   * clock runs, the figure CLIMBS until the next step drops it again. On a 12h45m
   * job a percent is ~7.6 minutes, so a shop watching the card saw time left go up
   * for minutes at a time, and the printer's own screen counting down beside it.
   * The recorded durations were right to the second; this sawtooth was the gap.
   *
   * So the figure is anchored where the step happened: what it said when the
   * percent last changed, minus the time since. Measured against when the three
   * Dec 13 jobs actually ended (mean |error| / worst, minutes):
   *
   *     12h45m   5.2 / +10.6   →   1.2 / +3.0
   *     2h43m    1.2 /  +2.4   →   0.8 / +1.8
   *     1h38m    3.7 /  −8.6   →   3.8 / −8.6   (that job's slicer was the error)
   *
   * Only for `progressSource: 'm73'`, the one that steps and was measured. Bytes
   * move every poll (the anchor would reset every poll anyway), and the other
   * protocols report the printer's OWN countdown, which an anchor would freeze.
   *
   * A fresh anchor, and the figure as the reading gave it, whenever the percent
   * changes (a new step, or a smaller one), the file changes, the machine is not
   * printing (a pause drops it; the resume starts a new one, so a pause is never
   * counted as printing), or the clock went backwards. Nothing is rounded beyond
   * the whole seconds it already was: the label rounds as it always has.
   *
   * @returns {{ timeRemaining: number|null|undefined, anchor: object|null }}
   */
  function anchorTimeLeft(prevAnchor, status, now) {
    const st = status || {};
    const left = st.timeRemaining;
    if (!isPrintingState(st.state) || st.progressSource !== 'm73'
        || typeof left !== 'number' || !Number.isFinite(left) || !Number.isFinite(now)) {
      return { timeRemaining: left, anchor: null };
    }
    const progress = Number(st.progress);
    const filename = String(st.filename || '');
    const a = prevAnchor && typeof prevAnchor === 'object' ? prevAnchor : null;
    const same = a && a.filename === filename && a.progress === progress
      && Number.isFinite(a.left) && Number.isFinite(a.at) && now >= a.at;
    if (!same) return { timeRemaining: left, anchor: { filename, progress, left, at: now } };
    return { timeRemaining: Math.max(0, Math.round(a.left - (now - a.at) / 1000)), anchor: a };
  }

  /** Silence longer than this may have held a whole print (review of Dec 22, H1). */
  const GAP_MS = 90 * 1000;

  /**
   * Whether the printer was silent for more than GAP_MS before this answer. `held` ({from, to}) is
   * when this computer was itself sending to it or commanding it, which its polls step aside for:
   * a long upload is not silence, but time before or after it is.
   */
  function wasSilent(p, now, held) {
    const last = p.error ? p.lastOkAt : p.lastUpdated;
    if (!Number.isFinite(last)) return false;   // the first reading, or none ever: counted as a change already
    const h = held && Number.isFinite(held.from) && Number.isFinite(held.to) && held.to > last && held.from <= now ? held : null;
    return h ? h.from - last > GAP_MS || now - h.to > GAP_MS : now - last > GAP_MS;
  }

  const latest = (...times) => {
    const known = times.filter((v) => typeof v === 'number' && Number.isFinite(v));
    return known.length ? Math.max(...known) : null;
  };
  /** When the printer last changed what it was doing, as far as this computer can know (ms), or null. */
  function changedAt(entry) {
    const e = entry || {};
    return latest(e.lastActivityAt, e.unheardUntil);
  }
  /**
   * When something may last have reached its BED (ms), or null: the same, but a finished or failed
   * print going to idle put nothing there, so "Bed is clear" said while it read "finished" stands;
   * and progress that ROSE, even under an idle word, was a print (a fall is a file loaded or reset).
   */
  function bedTouchedAt(entry) {
    const e = entry || {};
    return latest(Number.isFinite(e.bedChangedAt) ? e.bedChangedAt : e.lastActivityAt, e.unheardUntil, e.progressRoseAt);
  }

  /** Progress falling from the first or more to under the second is a print begun again, not a step back. */
  const WELL_IN_PCT = 10;
  /** The busy words that say a print is on; the others (preparing, resuming, homing, updating) are on the way to or from one. */
  const PRINTING_WORDS = ['printing', 'printing from sd', 'running', 'dropping', 'exposing', 'lifting',
    'processing'];   // Duet's word for it
  /** Where a printer rests: printing, paused, idle, finished; null for everything on the way between them. */
  function restOf(cls, state) {
    if (cls === 'busy') return PRINTING_WORDS.includes(stateWord(state)) ? 'printing' : null;
    return cls === 'paused' || cls === 'idle' || cls === 'finished' ? cls : null;
  }
  const START_PCT = 5;

  /** A print on its way in; and on its way out. */
  const STARTING_WORDS = ['preparing', 'starting', 'slicing', 'sending file to sd', 'transferring', 'file checking', 'homing'];
  const ENDING_WORDS = ['finishing', 'cancelling', 'canceling', 'stopping'];

  /**
   * Whether this answer shows a NEW print, given the last reading the printer RESTED in (`rest`:
   * {cls, filename, progress}; so idle → preparing → printing counts, and printing A → preparing B →
   * printing B by its name). It cancels a Stop said earlier (lib/cloud-printer-commands.js
   * lateControl), so only what is certain counts: printing now, and another file, or from idle or
   * finished, or the same file back at its start.
   */
  function beganNewPrint(rest, status, now) {
    if (now !== 'printing' || !rest) return false;
    const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? null : +v);
    const was = num(rest.progress);
    const is = num(status.progress);
    const before = fileStem(rest.filename);
    const after = fileStem(status.filename);
    if (before && after && before !== after) return true;
    if (rest.cls === 'idle' || rest.cls === 'finished') {
      // One idle word in the middle of a print is not a new one: the same file simply went on.
      return !(before && before === after && was !== null && is !== null && is >= WELL_IN_PCT && is >= was);
    }
    if (status.type === 'sdcp') return false;   // its progress may be a layer's, not the print's
    // Read another way (Moonraker's layers, then its bytes), a lower figure is not a step back.
    if ((rest.progressSource || '') !== (status.progressSource || '')) return false;
    return was !== null && is !== null && was >= WELL_IN_PCT && is < START_PCT;
  }

  /** A poll that answered. Fresh object — a previous `error` must not survive. */
  function mergePollSuccess(prev, status, now, held) {
    // "Not set up" (no address, a bad port, a missing serial: nothing was
    // asked) comes back as { ok: false, error } rather than a throw. It is
    // not an answer: it must not stamp lastOkAt (the Mac's not-set-up).
    if (status && status.ok === false && status.error) return mergePollFailure(prev, status.error, now, null, 'not-set-up');
    const p = prev || {};
    const lastCompleted = captureCompletion(prev, status, now);
    // captureCompletion hands back the PREVIOUS completion when nothing finished,
    // so an identity change is exactly "a job just ended".
    const isNew = lastCompleted && lastCompleted !== p.lastCompleted;
    const completions = isNew
      ? pushCompletion(p.completions, lastCompleted)
      : (Array.isArray(p.completions) ? p.completions : []);

    const jobClock = isBambu(prev, status) ? tickJobClock(prev, status, now) : null;

    // WHEN THE PRINTER LAST CHANGED WHAT IT WAS DOING (printing → finished,
    // idle → printing…), by the closed word classes of lib/printer-activity.js.
    // A stopped or cancelled print writes no completedAt, so the dispatcher's
    // bed check had nothing to compare the shop's "bed cleared" against; this
    // is that moment. The first reading this app sees counts as a change: a
    // print that ended before Khayt started is not known to be off the bed.
    const cls = activityClass(status && status.state);
    const keep = p.activityClass === cls && Number.isFinite(p.lastActivityAt);
    const lastActivityAt = keep ? p.lastActivityAt : now;
    // And when its PROGRESS last moved. A cancelled job keeps its last
    // progress under an idle word; a print started outside Khayt can climb
    // under one. Only the second moves, and the dispatcher needs to tell them
    // apart after a "bed cleared" (correctness review of #2607).
    const pct = status && Number.isFinite(+status.progress) ? +status.progress : null;
    const prevPct = p && Number.isFinite(+p.progress) ? +p.progress : null;
    const progressChangedAt = pct === prevPct && Number.isFinite(p.progressChangedAt) ? p.progressChangedAt : now;
    // The bed's own two (bedTouchedAt).
    const tidied = cls === 'idle' && (p.activityClass === 'finished' || p.activityClass === 'person');
    const bedChangedAt = (keep || tidied) && Number.isFinite(p.bedChangedAt) ? p.bedChangedAt : now;
    const progressRoseAt = (pct || 0) > (prevPct || 0) ? now : p.progressRoseAt;
    const ticked = anchorTimeLeft(p.timeLeftAnchor, status, now);
    // Idle, silent, idle again: the word never changed, but nobody knows what happened between.
    // Its own field: the dispatcher and the send checks read lastActivityAt as they always have.
    const silent = wasSilent(p, now, held);
    const unheardUntil = silent ? now : p.unheardUntil;
    // When a new print was last SEEN to begin. Not across a silence: it may have begun hours ago.
    const rests = restOf(cls, status && status.state);
    const was = silent ? null : p.rest;
    const began = beganNewPrint(was, status || {}, rests);
    // Dated from the first word that it was on its way (a Stop tapped while the phone says
    // "Preparing" is for that print), or from the end of this computer's own send, whichever came
    // first; with neither, from this answer. A word that the one before is ending starts afresh.
    const word = stateWord(status && status.state);
    let startingAt = silent || ENDING_WORDS.includes(word) ? null : (p.startingAt || null);
    if (startingAt === null && STARTING_WORDS.includes(word)) startingAt = now;
    const sentAt = was && held && Number.isFinite(held.to) && held.to > was.at && held.to < now ? held.to : now;
    const newPrintAt = began ? Math.min(sentAt, startingAt === null ? now : startingAt) : p.newPrintAt;
    const rest = rests ? { cls: rests, filename: status.filename, progress: status.progress, progressSource: status.progressSource, at: now } : was;
    if (rests) startingAt = null;

    return {
      ...(status || {}),
      // Counted down from the last whole-percent step, not climbing between them.
      ...(ticked.anchor ? { timeRemaining: ticked.timeRemaining, timeLeftAnchor: ticked.anchor } : {}),
      ...(lastCompleted ? { lastCompleted } : {}),
      ...(completions.length ? { completions } : {}),
      ...(jobClock ? { jobClock } : {}),
      consecutiveFailures: 0,
      lastOkAt: now,
      lastUpdated: now,
      activityClass: cls,
      lastActivityAt,
      progressChangedAt,
      bedChangedAt,
      ...(Number.isFinite(progressRoseAt) ? { progressRoseAt } : {}),
      ...(Number.isFinite(unheardUntil) ? { unheardUntil } : {}),
      ...(rest ? { rest } : {}),
      ...(startingAt ? { startingAt } : {}),
      ...(Number.isFinite(newPrintAt) ? { newPrintAt } : {}),
    };
  }

  function printerActivity() {
    return (typeof globalThis !== 'undefined' && globalThis.KhaytPrinterActivity)
      || (typeof require === 'function' ? (() => { try { return require('./printer-activity.js'); } catch (_) { return null; } })() : null);
  }
  function stateWord(state) {
    const PA = printerActivity();
    return PA ? PA.word(state) : String(state || '').toLowerCase().trim();
  }
  /** The word class of a state (printer-activity), else the word itself. */
  function activityClass(state) {
    const PA = printerActivity();
    const w = stateWord(state);
    return PA && Object.prototype.hasOwnProperty.call(PA.WORDS, w) ? PA.WORDS[w] : 'word:' + w;
  }

  /**
   * The remembered completion that belongs to a given job, or the most recent.
   *
   * Matching on the printer's filename is the only honest link between an order
   * and a set of figures. When the caller knows it, the right job's numbers are
   * returned even if three more have finished since. When it does not, this
   * returns the newest — the previous behaviour, unchanged.
   *
   * @param {object} entry     a machine's poll-cache entry
   * @param {{filename?: string}} [want]
   */
  function findCompletion(entry, want = {}) {
    const e = entry || {};
    const list = Array.isArray(e.completions) && e.completions.length
      ? e.completions
      : (e.lastCompleted ? [e.lastCompleted] : []);
    if (!list.length) return null;

    const wanted = String(want.filename || '').trim().toLowerCase();
    if (wanted) {
      const hit = list.find((c) => String((c && c.filename) || '').trim().toLowerCase() === wanted);
      if (hit) return hit;
      // The same model through a printer's path or a slicer's extension:
      // `/usb/Bracket.gcode.3mf` is the job that filed `bracket.3mf`.
      const stem = fileStem(wanted);
      const near = stem ? list.find((c) => fileStem(c && c.filename) === stem) : null;
      // NO MATCH IS NO MEASUREMENT. This fell back to the machine's newest
      // print, so a job whose file was never printed on this machine — or
      // whose print has rolled out of the eight kept — was handed ANOTHER
      // job's grams and hours, labelled "Measured". Only a job that names no
      // file gets the newest.
      return near || null;
    }
    return list[0];
  }

  /** A filename without its folder and without the extensions slicers stack. */
  function fileStem(name) {
    let s = String(name || '').trim().toLowerCase();
    s = s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1);
    let prev;
    do {
      prev = s;
      s = s.replace(/\.(gcode|gco|g|bgcode|3mf|stl|obj|ufp|ctb|goo|pwmx)$/, '');
    } while (s !== prev && s);
    return s;
  }

  /**
   * A poll that threw. Keep the telemetry, count the miss. `status` is the
   * HTTP status when the printer answered one (the poller's `e.status`), so
   * a refused key reads as unauthorized from the code, not from the words
   * (lib/printer-activity.js); absent otherwise, and dropped from an earlier
   * failure. A good poll builds a fresh entry, so it never outlives one.
   */
  /* WHY there is no status, in a word no language changes: the Mac's
   * PrinterWatch.failure, carried on the live rows as `errorCode`
   * (docs/LAN_API.md). `error` is a sentence in the shop's language; a phone
   * cannot match on that. A client treats a word it does not know as
   * `unreachable`. */
  const ERROR_CODES = ['access-refused', 'http', 'not-set-up', 'certificate', 'unreadable', 'unreachable'];
  /** A failed poll's Error as one of ERROR_CODES, from its status and code, never its words. */
  function failureCode(err) {
    const e = err || {};
    const st = Number(e.status);
    if (Number.isInteger(st) && st >= 100 && st <= 599) return st === 401 || st === 403 ? 'access-refused' : 'http';
    const code = String(e.code || '');
    const msg = String(e.message || '');
    // A Bambu CONNACK: 4 (bad user name or password) and 5 (not authorised)
    // are the access code turned down; any other code (3: server
    // unavailable, …) is the printer not taking connections now.
    const connack = /CONNACK (\d+)/.exec(msg);
    if (connack) return connack[1] === '4' || connack[1] === '5' ? 'access-refused' : 'unreachable';
    if (code === 'ERR_REDIRECT') return 'unreadable';                      // the Mac's .redirected
    if (/^(CERT_|ERR_TLS_CERT|DEPTH_ZERO_SELF_SIGNED|SELF_SIGNED|UNABLE_TO_VERIFY)/.test(code)) return 'certificate';
    if (e.name === 'SyntaxError' || code === 'ERR_INVALID_JSON') return 'unreadable';
    return 'unreachable';
  }

  function mergePollFailure(prev, message, now, status, errorCode) {
    const p = prev || {};
    const code = Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
    const { httpStatus: _old, errorCode: _oldCode, ...rest } = p;
    // A config error is not a printer that moved: an old "found it at X"
    // hint must not show in place of it (Test connection with a bad port).
    if (errorCode === 'not-set-up') delete rest.relocated;
    const why = ERROR_CODES.includes(errorCode) ? errorCode
      : (code ? (code === 401 || code === 403 ? 'access-refused' : 'http') : 'unreachable');
    return {
      ...rest,
      ...(code ? { httpStatus: code } : {}),
      errorCode: why,
      error: message,
      consecutiveFailures: (p.consecutiveFailures || 0) + 1,
      // Only stamp lastOkAt from lastUpdated on the FIRST failure — after that
      // lastUpdated is itself a failure timestamp and would falsely advance it.
      lastOkAt: p.error ? (p.lastOkAt || null) : (p.lastUpdated || null),
      lastUpdated: now,
    };
  }

  /**
   * Has this machine missed enough polls to be called offline rather than
   * reconnecting? Threshold is the caller's, since display and alerting use
   * different tolerances.
   */
  function isOffline(entry, threshold) {
    if (!entry || !entry.error) return false;
    // Not set up is not "gone quiet": nothing was asked, so there is nothing
    // to look for on the network (no relocation scan, no "offline").
    if (entry.errorCode === 'not-set-up') return false;
    return (entry.consecutiveFailures || 0) >= threshold;
  }

  /* ── Surviving a restart ─────────────────────────────────────────────────
   *
   * captureCompletion exists because "read the figures when the shop gets round
   * to marking the order done" is not a plan — the printer's counters reset when
   * the next job starts. So the numbers are frozen on the edge out of printing.
   *
   * They were frozen into MEMORY. Nothing wrote them anywhere, so the window in
   * which a measurement survives was not the 24 hours prefillActuals offers it
   * for — it was "until Khayt is next quit". Finish an overnight print, close the
   * app in the morning, open it and mark the order done: the job is offered an
   * ESTIMATE, correctly labelled as one, and the measurement it actually took is
   * gone. Same shape as a printer polled at a stale address — not a number
   * displayed wrongly, a number that stops existing.
   *
   * Only the completions are worth keeping. A saved STATUS would come back as a
   * confident "Printing · 47%" for a machine that has been off all night, which
   * is the exact failure the dashboard's freshness check was added to prevent —
   * so this deliberately cannot carry one.
   */

  /** The part of the cache worth writing to disk: finished jobs, nothing live. */
  function completionsToPersist(cache) {
    const out = {};
    for (const [machineId, entry] of Object.entries(cache || {})) {
      const list = Array.isArray(entry && entry.completions) ? entry.completions
        : (entry && entry.lastCompleted ? [entry.lastCompleted] : []);
      const clean = list.filter((c) => c && c.at && c.actuals).slice(0, COMPLETIONS_KEPT);
      if (clean.length) out[machineId] = clean;
    }
    return out;
  }

  /**
   * Rebuild a cache from what was saved — completions ONLY.
   *
   * Every entry comes back with no `state`, no `progress` and no `lastUpdated`,
   * so a restored machine reads as "not polled yet" rather than as whatever it
   * was doing when the app last closed. The first real poll fills the rest in.
   */
  function restoreCompletions(saved) {
    const cache = {};
    for (const [machineId, list] of Object.entries(saved || {})) {
      const clean = (Array.isArray(list) ? list : [])
        .filter((c) => c && c.at && c.actuals)
        .slice(0, COMPLETIONS_KEPT);
      if (!clean.length) continue;
      cache[machineId] = { completions: clean, lastCompleted: clean[0] };
    }
    return cache;
  }

  /**
   * Two saved completion maps made one — what is on disk and what this
   * session froze.
   *
   * A poller starts with an EMPTY cache after a relaunch, so writing its
   * `completionsToPersist` over the book replaced every completion saved
   * before the restart with the one job it had just seen: the measurement the
   * persisting exists to keep was lost on the first print after reopening the
   * app. Merged instead, per machine: both lists, the same event once (same
   * instant, same file), newest first, `COMPLETIONS_KEPT` at most.
   */
  function mergePersisted(saved, mine) {
    const out = {};
    const when = (c) => (typeof c.at === 'number' ? c.at : (Date.parse(c.at) || 0));
    const ids = new Set([...Object.keys(saved || {}), ...Object.keys(mine || {})]);
    for (const id of ids) {
      const all = [].concat(
        Array.isArray(mine && mine[id]) ? mine[id] : [],
        Array.isArray(saved && saved[id]) ? saved[id] : []
      ).filter((c) => c && c.at && c.actuals);
      const seen = new Set();
      const list = [];
      for (const c of all) {
        const k = String(c.at) + '\u0000' + String(c.filename || '');
        if (seen.has(k)) continue;
        seen.add(k);
        list.push(c);
      }
      list.sort((a, b) => when(b) - when(a));
      if (list.length) out[id] = list.slice(0, COMPLETIONS_KEPT);
    }
    return out;
  }

  /**
   * Did this merge just capture a job that was not there before?
   *
   * Compared by value, not identity: the Mac hands both entries across a JSON
   * bridge on every call, so the same completion arrives as two distinct objects
   * and an identity test called every poll after a machine's first finish "new" —
   * a full write of the book every thirty seconds per printer. Same instant, same
   * file is the same event, the rule pushCompletion and mergePersisted use too.
   */
  function completionIsNew(before, after) {
    const b = before && before.lastCompleted;
    const a = after && after.lastCompleted;
    if (!a) return false;
    if (!b) return true;
    return a.at !== b.at || String(a.filename || '') !== String(b.filename || '');
  }

  const api = {
    GAP_MS, changedAt, bedTouchedAt, fileStem,
    mergePollSuccess, mergePollFailure, failureCode, ERROR_CODES, isOffline, captureCompletion, endedAs,
    isPrintingState, isInJob, findCompletion, mergePersisted, COMPLETIONS_KEPT,
    completionsToPersist, restoreCompletions, completionIsNew,
    tickJobClock, observedDurationS, CLOCK_START_MAX_PCT, CLOCK_MAX_GAP_MS, anchorTimeLeft,
  };

  // Dual export. This runs in main.js as a CommonJS module AND as a plain <script>
  // in the renderer, where every module shares one global scope — hence the IIFE,
  // without which PRINTING, captureCompletion and friends would all be globals.
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytPollCache = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
