'use strict';
/**
 * A READ-ONLY SESSION WITH ONE USB MARLIN PRINTER (item 99, phase 1). It asks the printer who it is
 * (M115), then keeps asking how it is: temperatures (auto-reported with M155 when the firmware offers
 * it, else M105), position (M114) and SD progress (M27), and turns the replies into a state a screen
 * can show. It sends NOTHING else: every line goes through lib/marlin-read.js checkCommand, the one
 * gate, and a refused line never reaches the transport.
 *
 * Transport-agnostic, so the same session runs on Web Serial in the window and on the practice printer
 * in tests (test/helpers/fake-marlin.js). The transport is { write(line) → Promise, onLine(fn),
 * onClose(fn), close() }. No timers of its own: the host calls tick(now) on an interval (the window, every
 * second) and the tests call it by hand, so a session is testable without waiting.
 *
 * STATE (session.state): status is one of
 *   'connecting'      opened, the printer has not said who it is yet
 *   'ready'           answering
 *   'busy'            the printer said echo:busy (it is doing something long; still answering)
 *   'runout'          the printer reported a filament runout (held until it sends a temperature again
 *                     with no runout since, or reboots)
 *   'halted'          the printer said Error: (a halt, a thermal fault): read-only, Khayt only shows it
 *   'rebooted'        the printer sent `start` (a reset or a power blip); asked again who it is
 *   'not_responding'  nothing heard for staleMs
 *   'disconnected'    the cable or the port went away
 * plus temps, position, sd, firmware, lastLineAt, lastError, garbled (count of lines it could not read).
 */
(function (global) {
  const MR = global.KhaytMarlinRead || (typeof require === 'function' ? require('./marlin-read.js') : null);

  const DEFAULTS = Object.freeze({ tempEveryMs: 2000, positionEveryMs: 5000, sdEveryMs: 5000, staleMs: 10000 });

  function createSession(transport, options) {
    const o = Object.assign({}, DEFAULTS, options || {});
    const state = {
      status: 'connecting', temps: null, position: null, sd: null,
      firmware: null, lastLineAt: null, lastError: null, garbled: 0, refused: 0,
    };
    let fw = null;            // the M115 reply as it accumulates
    let autoTemps = false;    // M155 accepted: temperatures arrive on their own
    let closed = false;
    const due = { temp: 0, position: 0, sd: 0 };
    const listeners = new Set();
    const emit = () => { for (const fn of listeners) { try { fn(state); } catch (e) { /* a listener never breaks the session */ } } };

    /** The only way out to the printer: refused lines are counted and never written. */
    function send(line) {
      const c = MR.checkCommand(line);
      if (!c.ok) { state.refused += 1; return Promise.resolve({ ok: false, reason: c.reason }); }
      if (closed) return Promise.resolve({ ok: false, reason: 'closed' });
      return Promise.resolve(transport.write(c.line)).then(() => ({ ok: true }), (e) => ({ ok: false, reason: 'write_failed', error: String(e && e.message || e) }));
    }

    function handshake() {
      fw = { name: null, version: null, machineType: null, extruders: null, caps: {} };
      autoTemps = false;
      return send('M115');
    }

    function onLine(raw, now) {
      if (closed) return;
      const line = String(raw == null ? '' : raw).replace(/\r$/, '');
      state.lastLineAt = typeof now === 'number' ? now : state.lastLineAt;
      const kind = MR.classify(line);
      switch (kind) {
        case 'start':
          state.status = 'rebooted';
          state.temps = null; state.position = null; state.sd = null; state.firmware = null;
          handshake();
          break;
        case 'firmware':
        case 'cap':
          MR.parseFirmware(line, fw || (fw = { name: null, version: null, machineType: null, extruders: null, caps: {} }));
          state.firmware = Object.assign({}, fw, { caps: Object.assign({}, fw.caps) });
          break;
        case 'temps':
          state.temps = MR.parseTemps(line);
          if (state.status !== 'halted') state.status = state.status === 'runout' ? 'runout' : 'ready';
          break;
        case 'position':
          state.position = MR.parsePosition(line);
          break;
        case 'sd':
          state.sd = MR.parseSdProgress(line);
          break;
        case 'busy':
          if (state.status !== 'halted') state.status = 'busy';
          break;
        case 'runout':
          state.status = 'runout';
          break;
        case 'error':
          state.status = 'halted';
          state.lastError = line.replace(/^Error:\s*/i, '').slice(0, 200);
          break;
        case 'ok':
          // The reply to M115 ends with ok: the printer has said who it is. Ask for auto-reported
          // temperatures when it can do that, else they are polled.
          if (state.status === 'connecting' || state.status === 'rebooted') {
            state.status = 'ready';
            if (fw && fw.caps && fw.caps.AUTOREPORT_TEMP) { autoTemps = true; send('M155 S' + Math.max(1, Math.round(o.tempEveryMs / 1000))); }
          }
          break;
        case 'echo':
        case 'resend':
          break;
        default:
          state.garbled += 1;
      }
      emit();
    }

    /** Called by the host on an interval: asks what is due, and notices a printer gone quiet. */
    function tick(now) {
      if (closed) return;
      if (state.lastLineAt !== null && now - state.lastLineAt > o.staleMs && state.status !== 'not_responding') {
        state.status = 'not_responding';
        emit();
      }
      if (state.status === 'connecting' || state.status === 'rebooted') return;
      if (!autoTemps && now >= due.temp) { due.temp = now + o.tempEveryMs; send('M105'); }
      if (now >= due.position) { due.position = now + o.positionEveryMs; send('M114'); }
      if (now >= due.sd) { due.sd = now + o.sdEveryMs; send('M27'); }
    }

    transport.onLine((line) => onLine(line, typeof Date !== 'undefined' ? Date.now() : null));
    transport.onClose(() => { if (!closed) { closed = true; state.status = 'disconnected'; emit(); } });

    return {
      state,
      start: () => handshake(),
      tick,
      /** For a test, or a host that stamps time itself: the same path the transport's lines take. */
      receive: onLine,
      /** Exposed for tests of the gate: anything not on the allowlist is refused and never written. */
      send,
      onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      close: () => { if (closed) return; closed = true; state.status = 'disconnected'; try { transport.close(); } catch (e) { /* already gone */ } emit(); },
    };
  }

  const api = Object.freeze({ createSession, DEFAULTS });
  global.KhaytMarlinSession = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
