'use strict';
/**
 * CONNECTING A USB MARLIN PRINTER (item 103 (a), Turki Dec 11; Figma 270:151). The window's side of
 * lib/marlin-session.js: it picks a port, ASKS BEFORE EVERY OPEN, opens it, feeds the session from Web
 * Serial, ticks it, and lets it go. Read-only, as the session is (#3229): the transport is handed to the
 * session and to nothing else, so every byte written goes through lib/marlin-read.js checkCommand.
 *
 * WHY IT ASKS EVERY TIME (frame B): opening a serial port raises DTR, which restarts most printers with
 * an Arduino-style board, and a print from the card stops. Web Serial's open() has no way to keep DTR
 * low (setSignals works only once the port is open), so the restart cannot be avoided from here. The
 * question ("Connecting may restart this printer") is asked before EVERY open, Cancel is its answer
 * unless the shop says otherwise, and nothing is remembered to skip it (item 103 (a), not (b)).
 *
 * NEVER RECONNECTS BY ITSELF (frame D): an unplug, a closed port or a failed write leaves the printer
 * disconnected. Only the shop's "Connect again" opens it again, and that goes back through the question.
 *
 * The order is: the shop picks the port (Khayt never lists or opens a port it was not given), the
 * question is asked, and only a yes opens it. Cancel at either step opens nothing.
 *
 * Pure of the DOM: the window passes `serial` (navigator.serial), `ask` (the question; resolves true only
 * on "It's idle — connect"), and its clock and timers, so the tests drive it against the practice printer.
 */
(function (global) {
  const Session = global.KhaytMarlinSession || (typeof require === 'function' ? require('../lib/marlin-session.js') : null);
  const Read = global.KhaytMarlinRead || (typeof require === 'function' ? require('../lib/marlin-read.js') : null);

  const BAUD_RATES = Object.freeze([115200, 250000]);
  const DEFAULT_BAUD = 115200;
  const TICK_MS = 1000;

  /**
   * A session transport over an OPEN Web Serial port: { write, onLine, onClose, close }. Lines in are
   * split and clipped by MarlinRead.createLineSplitter; a line out gets its newline here. The read loop
   * ending for any reason (unplugged, cancelled, an error) is a close, reported once.
   */
  function webSerialTransport(port, enc, dec) {
    const encoder = enc || new TextEncoder();
    const decoder = dec || new TextDecoder();
    const split = Read.createLineSplitter();
    const lineFns = [];
    const closeFns = [];
    let reader = null;
    let closed = false;
    const fireClose = () => { if (closed) return; closed = true; for (const fn of closeFns) { try { fn(); } catch (e) { /* never breaks the close */ } } };
    (async () => {
      try {
        while (!closed && port.readable) {
          reader = port.readable.getReader();
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              for (const line of split.push(decoder.decode(value, { stream: true }))) for (const fn of lineFns) fn(line);
            }
          } finally {
            try { reader.releaseLock(); } catch (e) { /* already released */ }
            reader = null;
          }
          break;
        }
      } catch (e) { /* a read error is a close */ }
      fireClose();
    })();
    return {
      async write(line) {
        if (closed || !port.writable) throw new Error('closed');
        const w = port.writable.getWriter();
        try { await w.write(encoder.encode(line + '\n')); } finally { w.releaseLock(); }
      },
      onLine(fn) { lineFns.push(fn); },
      onClose(fn) { closeFns.push(fn); },
      close() {
        const r = reader;
        closed = true;
        Promise.resolve(r && r.cancel()).catch(() => {}).then(() => Promise.resolve(port.close()).catch(() => {}));
      },
    };
  }

  /**
   * One printer's connector. connect({ port?, baudRate? }) → { ok: true } | { ok: false, reason }:
   *   'no_serial'   this window has no Web Serial
   *   'no_port'     the shop closed the port chooser without picking
   *   'cancelled'   the question was answered Cancel (or closed, or failed)
   *   'busy'        already connected or connecting
   *   'open_failed' the port would not open (in use by another program, gone)
   * Given `port` (Connect again on the port this window already has), the chooser is skipped; the
   * question never is.
   */
  function createConnector(env) {
    const e = env || {};
    const now = e.now || (() => Date.now());
    const setInt = e.setInterval || ((fn, ms) => setInterval(fn, ms));
    const clearInt = e.clearInterval || ((h) => clearInterval(h));
    const listeners = new Set();
    let session = null;
    let timer = null;
    let port = null;
    let phase = 'idle';   // idle | picking | asking | opening | open
    let offDisconnect = null;
    // Each connect is one generation; Disconnect (or forget) starts a new one, so a connect still asking
    // or opening when the shop disconnected never goes on to open, or keeps, the port (#3272 review).
    let gen = 0;
    // THE WINDOW'S OWN GATE (#3272 review): env.enabled() is the preview switch. A port with no serial
    // number is granted by Electron for the session without asking main, so main's gate cannot refuse it;
    // this one does: no open while the switch is off, checked before the chooser, after the question and
    // after the open. No enabled given means on (the tests' practice printer).
    const allowed = () => { try { return typeof e.enabled !== 'function' || e.enabled() === true; } catch (err) { return false; } };
    const emit = () => { for (const fn of listeners) { try { fn(view()); } catch (err) { /* a listener never breaks it */ } } };
    const view = () => ({ phase, state: session ? session.state : null, port });

    function stop() {
      if (timer != null) { clearInt(timer); timer = null; }
      if (offDisconnect) { offDisconnect(); offDisconnect = null; }
    }

    async function connect(opts) {
      const o = opts || {};
      if (phase !== 'idle') return { ok: false, reason: 'busy' };
      if (!allowed()) return { ok: false, reason: 'off' };
      if (!e.serial || typeof e.serial.requestPort !== 'function') return { ok: false, reason: 'no_serial' };
      const baudRate = BAUD_RATES.includes(o.baudRate) ? o.baudRate : DEFAULT_BAUD;
      const g = ++gen;
      const stale = () => g !== gen;
      let picked = o.port || null;
      if (!picked) {
        phase = 'picking'; emit();
        try { picked = await e.serial.requestPort(); } catch (err) { picked = null; }
        if (stale()) return { ok: false, reason: 'cancelled' };
        if (!picked) { phase = 'idle'; emit(); return { ok: false, reason: 'no_port' }; }
      }
      // BEFORE EVERY OPEN: only a plain `true` connects. Anything else, a throw included, is Cancel.
      phase = 'asking'; emit();
      let yes = false;
      try { yes = (await (typeof e.ask === 'function' ? e.ask(picked) : false)) === true; } catch (err) { yes = false; }
      // Disconnected while asking: that generation is over, and the phase is already the disconnect's.
      if (stale()) return { ok: false, reason: 'cancelled' };
      if (!yes || !allowed()) { phase = 'idle'; emit(); return { ok: false, reason: 'cancelled' }; }
      phase = 'opening'; emit();
      try { await picked.open({ baudRate }); } catch (err) {
        if (stale()) return { ok: false, reason: 'cancelled' };
        phase = 'idle'; emit(); return { ok: false, reason: 'open_failed', error: String(err && err.message || err) };
      }
      // Disconnected (or switched off) while the port opened: it is closed again, never kept.
      if (stale() || !allowed()) {
        Promise.resolve().then(() => picked.close()).catch(() => {});
        if (!stale()) { phase = 'idle'; emit(); }
        return { ok: false, reason: 'cancelled' };
      }
      port = picked;
      const transport = (e.transport || webSerialTransport)(picked);
      session = Session.createSession(transport, e.sessionOptions);
      session.onChange((s) => {
        // Gone: the tick stops and NOTHING reopens it. Connect again is the shop's, through the question.
        if (s.status === 'disconnected' && phase === 'open') { stop(); phase = 'idle'; }
        emit();
      });
      // The cable pulled out: Web Serial says so on navigator.serial (the read loop ends too).
      if (typeof e.serial.addEventListener === 'function') {
        const onGone = (ev) => { if (ev && ev.target === picked && session) session.close(); };
        e.serial.addEventListener('disconnect', onGone);
        offDisconnect = () => e.serial.removeEventListener('disconnect', onGone);
      }
      phase = 'open';
      timer = setInt(() => { if (session) session.tick(now()); }, TICK_MS);
      await session.start(now());
      emit();
      return { ok: true };
    }

    /** The shop's Disconnect (or the window closing): the port is closed and the tick cleared. */
    function disconnect() {
      gen++;
      stop();
      if (session) session.close();
      phase = 'idle';
      emit();
    }

    /**
     * The preview switch turned off: disconnect, and give up the port, so this window holds no grant for
     * it (port.forget(), where Electron has it; a port Electron granted for the session is otherwise kept
     * until the app quits). The next connect goes back through the chooser.
     */
    function forget() {
      const p = port;
      disconnect();
      port = null;
      if (p && typeof p.forget === 'function') Promise.resolve().then(() => p.forget()).catch(() => {});
      emit();
    }

    return {
      connect,
      disconnect,
      forget,
      get phase() { return phase; },
      get session() { return session; },
      get port() { return port; },
      onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    };
  }

  const api = Object.freeze({ createConnector, webSerialTransport, BAUD_RATES, DEFAULT_BAUD, TICK_MS });
  global.KhaytMarlinUsb = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
