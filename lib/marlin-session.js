'use strict';
/**
 * A READ-ONLY SESSION WITH ONE USB MARLIN PRINTER (item 99, phase 1). It asks the printer who it is
 * (M115), then keeps asking how it is: temperatures (auto-reported with M155 when the firmware offers
 * it, else M105), position (M114) and SD progress (M27), and turns the replies into a state a screen
 * can show. It sends NOTHING else: every line goes through lib/marlin-read.js checkCommand, the one
 * gate, and a refused line never reaches the transport.
 *
 * ONE COMMAND IN FLIGHT (#3229 review): a line is sent only when the previous one has had its `ok`, or
 * cmdTimeoutMs has passed. A USB-serial Marlin with a full receive buffer drops bytes, and with no
 * checksum framing two half-received queries can join into a different command; so the session never
 * piles queries up.
 * A TIMEOUT DOES NOT FORGET THE BYTES (#3229 re-check): a line that timed out may still sit unread in the
 * printer's buffer (a blocked Marlin reads nothing), so it stays OUTSTANDING until its ok arrives (oks
 * come in order) or the printer resets (`start`). Nothing is sent while the outstanding bytes plus the
 * next line would pass OUTSTANDING_BUDGET (16), so at most a query or two is ever unread, far under any
 * board's receive buffer. In the quiet states (busy, runout, halted, not_responding) it does not poll at all:
 * one slow heartbeat (M105, then M27, every heartbeatMs) until the printer answers normally again.
 *
 * BOUNDED (#3229 review): a line is clipped to MAX_LINE before anything reads it, Cap: keys stop at
 * MAX_CAPS, and the M115 re-handshake after a `start` (a reboot) is sent at most once per
 * handshakeMinMs however many `start` lines arrive.
 *
 * Transport-agnostic: { write(line) → Promise|void, onLine(fn), onClose(fn), close() }. The window feeds
 * it from Web Serial through MarlinRead.createLineSplitter; the tests use test/helpers/fake-marlin.js.
 * No timers of its own: the host calls tick(now) on an interval and clears it on close.
 *
 * STATE (session.state): status is one of
 *   'connecting'      opened; the printer has not said who it is yet
 *   'ready'           answering; polled
 *   'busy'            the printer said echo:busy; heartbeat only, until an ok (not a temperature line:
 *                     those keep coming through a heating wait)
 *   'runout'          a filament runout was reported; heartbeat only. It clears when the SD print moves
 *                     on (M27's byte passes where it stood at the runout), or on a reboot
 *   'halted'          the printer said Error: (a halt, a thermal fault); heartbeat only; clears on reboot
 *   'rebooted'        the printer sent `start`; asked again who it is
 *   'not_responding'  nothing heard for staleMs (heartbeatMs + staleMs in a quiet state); heartbeat
 *                     only; the next line brings back the status it interrupted
 *   'disconnected'    the cable or the port went away, or a write threw
 * plus temps, position, sd, firmware, lastLineAt, lastError, garbled, refused, timeouts.
 * firmware.name / machineType and lastError are TEXT FROM THE DEVICE: render with textContent only.
 */
(function (global) {
  const MR = global.KhaytMarlinRead || (typeof require === 'function' ? require('./marlin-read.js') : null);

  const DEFAULTS = Object.freeze({
    tempEveryMs: 2000, positionEveryMs: 5000, sdEveryMs: 5000,
    heartbeatMs: 30000, staleMs: 10000, cmdTimeoutMs: 5000, handshakeMinMs: 10000,
  });
  const QUIET = new Set(['busy', 'runout', 'halted', 'not_responding']);
  const OUTSTANDING_BUDGET = 16;   // bytes sent and not yet acknowledged, at most
  const bytesOf = (line) => line.length + 1;   // the line and its newline

  function createSession(transport, options) {
    const o = Object.assign({}, DEFAULTS, options || {});
    // M155 takes whole seconds, 1 to 60 (the allowlist's range; 0 would stop it).
    const autoSeconds = Math.min(60, Math.max(1, Math.round(o.tempEveryMs / 1000)));
    const state = {
      status: 'connecting', temps: null, position: null, sd: null,
      firmware: null, lastLineAt: null, lastError: null, garbled: 0, refused: 0, timeouts: 0,
    };
    let fw = null;              // the M115 reply as it accumulates (state.firmware points at it)
    let autoTemps = false;      // M155 answered ok: temperatures arrive on their own
    let lastTempsAt = null;     // when a temperature line last arrived
    let closed = false;
    let inflight = null;        // { line, sentAt }: the command waiting for its ok (one at a time)
    let unacked = [];           // every sent line without its ok yet, oldest first, timed out or not
    let pendingHandshake = false;
    let nextHandshakeAt = 0;
    let runoutAtByte = null;
    let heartbeatFlip = false;
    let beforeStale = 'ready';  // the status not_responding interrupted: a line brings it back, not 'ready'
    let now0 = 0;               // the newest time seen (a line's or a tick's)
    let ticked = false;         // once the host ticks, lines are stamped on ITS clock (one clock, #3229)
    const due = { temp: 0, position: 0, sd: 0, heartbeat: 0 };
    const listeners = new Set();
    const emit = () => { for (const fn of listeners) { try { fn(state); } catch (e) { /* a listener never breaks the session */ } } };

    function disconnect(reason) {
      if (closed) return;
      closed = true;
      inflight = null;
      unacked = [];
      state.status = 'disconnected';
      if (reason) state.lastError = String(reason).slice(0, MR.MAX_LINE);
      emit();
    }

    /**
     * The only way out to the printer. Refused: not on the allowlist (counted, never written), the
     * session closed, another command still waiting for its ok, or the unacknowledged bytes over budget.
     */
    function send(line, now) {
      const c = MR.checkCommand(line);
      if (!c.ok) { state.refused += 1; return Promise.resolve({ ok: false, reason: c.reason }); }
      if (closed) return Promise.resolve({ ok: false, reason: 'closed' });
      if (inflight) return Promise.resolve({ ok: false, reason: 'in_flight' });
      if (outstandingBytes() + bytesOf(c.line) > OUTSTANDING_BUDGET) return Promise.resolve({ ok: false, reason: 'unacknowledged' });
      inflight = { line: c.line, sentAt: typeof now === 'number' ? now : now0 };
      unacked.push(c.line);
      let p;
      try {
        p = transport.write(c.line);
      } catch (e) {
        // A write that throws outright: the port is gone (#3229 review).
        disconnect('write failed: ' + (e && e.message || e));
        return Promise.resolve({ ok: false, reason: 'write_failed' });
      }
      return Promise.resolve(p).then(() => ({ ok: true }), (e) => {
        // Never written: neither waiting nor outstanding.
        if (inflight && inflight.line === c.line) inflight = null;
        const k = unacked.lastIndexOf(c.line);
        if (k !== -1) unacked.splice(k, 1);
        if (c.cmd === 'M155') autoTemps = false;   // fall back to polling M105
        return { ok: false, reason: 'write_failed', error: String(e && e.message || e) };
      });
    }

    function outstandingBytes() { let n = 0; for (const l of unacked) n += bytesOf(l); return n; }

    function handshake(now) {
      pendingHandshake = true;
      if (now >= nextHandshakeAt && !inflight && outstandingBytes() + bytesOf('M115') <= OUTSTANDING_BUDGET) {
        pendingHandshake = false;
        nextHandshakeAt = now + o.handshakeMinMs;
        fw = { name: null, version: null, machineType: null, extruders: null, caps: {} };
        autoTemps = false;
        send('M115', now);
      }
    }

    function acked(now) {
      // Oks come in the order the lines were read: this one answers the oldest unacknowledged line.
      const line = unacked.shift();
      if (inflight && (!unacked.length || unacked.indexOf(inflight.line) === -1)) inflight = null;
      if (state.status === 'busy') state.status = 'ready';   // only an ok ends busy (#3229 re-check)
      if (line === undefined) return;
      const was = { line };
      if (was.line === 'M115' && (state.status === 'connecting' || state.status === 'rebooted')) {
        state.status = 'ready';
        if (fw && fw.caps && fw.caps.AUTOREPORT_TEMP) send('M155 S' + autoSeconds, now);
      } else if (was.line.startsWith('M155 ')) {
        autoTemps = true;
        lastTempsAt = now;
      }
    }

    function onLine(raw, now) {
      if (closed) return;
      if (typeof now === 'number') now0 = Math.max(now0, now);
      const t = typeof now === 'number' ? now : now0;
      const line = MR.clipLine(String(raw == null ? '' : raw).replace(/\r$/, ''));
      state.lastLineAt = t;
      if (state.status === 'not_responding') state.status = beforeStale;
      const kind = MR.classify(line);
      switch (kind) {
        case 'start':
          state.status = 'rebooted';
          state.temps = null; state.position = null; state.sd = null; state.firmware = null;
          inflight = null;          // a reset printer owes no ok, and has dropped what it had unread
          unacked = [];
          runoutAtByte = null;
          handshake(t);
          break;
        case 'firmware':
        case 'cap':
          fw = MR.parseFirmware(line, fw || undefined);
          state.firmware = fw;
          break;
        case 'temps':
          state.temps = MR.parseTemps(line);
          lastTempsAt = t;
          // An auto-reported temperature line comes during a heating wait too: only an ok ends busy.
          if (/^ok\b/.test(line)) acked(t);
          break;
        case 'position':
          state.position = MR.parsePosition(line);
          break;
        case 'sd':
          state.sd = MR.parseSdProgress(line);
          if (state.status === 'runout' && state.sd && state.sd.printing && runoutAtByte !== null && state.sd.byte > runoutAtByte) state.status = 'ready';
          break;
        case 'busy':
          if (!QUIET.has(state.status) || state.status === 'not_responding') state.status = 'busy';
          break;
        case 'runout':
          if (state.status !== 'halted') { state.status = 'runout'; runoutAtByte = state.sd && state.sd.printing ? state.sd.byte : null; }
          break;
        case 'error':
          state.status = 'halted';
          state.lastError = line.replace(/^(?:Error:|!!)\s*/i, '');
          break;
        case 'ok':
          acked(t);
          break;
        case 'echo':
        case 'resend':
          break;
        default:
          state.garbled += 1;
      }
      emit();
    }

    /** Called by the host on an interval: at most ONE query per call, and none while one is in flight. */
    function tick(now) {
      if (closed) return;
      if (!ticked) {
        // The first tick: anything stamped before it (the handshake, on the wall clock) moves onto the
        // host's clock, so the two never mix.
        ticked = true;
        now0 = now;
        if (state.lastLineAt !== null) state.lastLineAt = now;
        if (inflight) inflight.sentAt = now;
        nextHandshakeAt = Math.min(nextHandshakeAt, now + o.handshakeMinMs);
      }
      now0 = Math.max(now0, now);
      // In a quiet state lines come only with the heartbeat, so silence is judged against that.
      const staleAfter = QUIET.has(state.status) ? o.heartbeatMs + o.staleMs : o.staleMs;
      if (state.lastLineAt !== null && now - state.lastLineAt > staleAfter && state.status !== 'not_responding'
          && state.status !== 'connecting') {
        beforeStale = state.status === 'rebooted' ? 'ready' : state.status;
        state.status = 'not_responding';
        emit();
      }
      if (inflight && now - inflight.sentAt > o.cmdTimeoutMs) {
        state.timeouts += 1;
        if (inflight.line.startsWith('M155 ')) autoTemps = false;
        inflight = null;
      }
      if (inflight) return;
      if (pendingHandshake) { handshake(now); return; }
      if (state.status === 'connecting' || state.status === 'rebooted') return;
      if (QUIET.has(state.status)) {
        if (now >= due.heartbeat) {
          due.heartbeat = now + o.heartbeatMs;
          heartbeatFlip = !heartbeatFlip;
          send(heartbeatFlip ? 'M105' : 'M27', now);
        }
        return;
      }
      // An auto-report that went quiet (M155 answered ok but nothing comes): poll again.
      if (autoTemps && lastTempsAt !== null && now - lastTempsAt > 3 * autoSeconds * 1000) autoTemps = false;
      if (!autoTemps && now >= due.temp) { due.temp = now + o.tempEveryMs; send('M105', now); return; }
      if (now >= due.position) { due.position = now + o.positionEveryMs; send('M114', now); return; }
      if (now >= due.sd) { due.sd = now + o.sdEveryMs; send('M27', now); }
    }

    // A line from the port is stamped on the clock the host ticks with (the last tick's time), so
    // "nothing heard for staleMs" and a command's timeout compare like with like; before the first tick,
    // the wall clock.
    transport.onLine((line) => onLine(line, ticked ? now0 : (typeof Date !== 'undefined' ? Date.now() : 0)));
    // The transport ended on its own (a read error, not only an unplug): the port is closed too, so Connect
    // again can open it (#3272 review: an open port refuses a second open).
    transport.onClose(() => {
      const was = closed;
      disconnect(null);
      if (!was) { try { transport.close(); } catch (e) { /* already gone */ } }
    });

    return {
      state,
      start: (now) => { handshake(typeof now === 'number' ? now : now0); return Promise.resolve(); },
      tick,
      /** For a test, or a host that stamps time itself: the same path the transport's lines take. */
      receive: onLine,
      /** Exposed for tests of the gate: anything not on the allowlist is refused and never written. */
      send,
      get inFlight() { return inflight ? inflight.line : null; },
      /** Bytes sent and not yet acknowledged (never above OUTSTANDING_BUDGET). */
      get outstanding() { return outstandingBytes(); },
      onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      // Marked closed first, so the transport's own close report (onClose above) does not close it twice.
      close: () => { if (closed) return; disconnect(null); try { transport.close(); } catch (e) { /* already gone */ } },
    };
  }

  const api = Object.freeze({ createSession, DEFAULTS, OUTSTANDING_BUDGET });
  global.KhaytMarlinSession = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
