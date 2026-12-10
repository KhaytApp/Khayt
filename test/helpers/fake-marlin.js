'use strict';
/**
 * A PRACTICE MARLIN PRINTER (item 99, phase 2): a fake USB serial port for tests. It answers the
 * read-only queries the way Marlin does, records EVERY line it was sent (so a test can prove nothing
 * else ever reached it), and injects the faults a real one has:
 *
 *   unplug()        the cable goes: the port closes, nothing more is read or written
 *   reboot()        a reset or power blip: `start`, the banner, and every setting lost (auto-report off)
 *   garble(n)       the next n reply lines arrive corrupted (noise on the line)
 *   runout()        a filament runout: `//action:paused filament_runout` and `echo:Insert filament…`
 *   halt(msg)       a halt: `Error:<msg>` (a thermal fault, kill())
 *   busy()          `echo:busy: processing`
 *   block()/unblock()  a heating wait or runout pause: lines are taken but not read (unreadBytes)
 *   silence(on)     stops answering (a hung board), to test not_responding
 *   advanceSd(n)    moves an SD print forward n bytes
 *
 * It implements the transport the session takes: { write(line), onLine(fn), onClose(fn), close() }.
 * Replies are delivered synchronously after each write, so a test reads straight through without timers.
 */
function createFakeMarlin(opts) {
  const o = Object.assign({
    firmware: 'FIRMWARE_NAME:Marlin 2.1.2.1 (Oct 20 2023 10:00:00) SOURCE_CODE_URL:github.com/MarlinFirmware/Marlin PROTOCOL_VERSION:1.0 MACHINE_TYPE:Practice Printer EXTRUDER_COUNT:1 UUID:00000000-0000-4000-8000-000000000001',
    autoReport: true,
    hotend: { current: 25.0, target: 0 }, bed: { current: 24.5, target: 0 },
    position: { x: 0, y: 0, z: 0, e: 0 },
    sd: null,   // { byte, total } when an SD print is running
  }, opts || {});
  const written = [];
  const lineFns = [];
  const closeFns = [];
  let open = true;
  let garbleLeft = 0;
  let silent = false;
  let autoReportEvery = 0;   // seconds; 0 = off (M155 S0, or after a reboot)
  let blocked = false;       // a heating wait, a runout pause: lines are received but not read
  let unread = [];           // lines received while blocked, read in order when it ends
  let maxUnreadBytes = 0;

  const temps = () => `T:${o.hotend.current.toFixed(2)} /${o.hotend.target.toFixed(2)} B:${o.bed.current.toFixed(2)} /${o.bed.target.toFixed(2)} @:0 B@:0`;
  const out = (line) => {
    if (!open || silent) return;
    let l = line;
    if (garbleLeft > 0) { garbleLeft -= 1; l = l.split('').map((ch, i) => (i % 3 === 1 ? String.fromCharCode(0xfffd) : ch)).join('') + '\u0007'; }
    for (const fn of lineFns) fn(l);
  };

  function reply(line) {
    switch (line.split(' ')[0]) {
      case 'M115':
        out(o.firmware);
        out('Cap:SERIAL_XON_XOFF:0');
        out('Cap:AUTOREPORT_TEMP:' + (o.autoReport ? 1 : 0));
        out('Cap:AUTOREPORT_POS:0');
        out('ok');
        break;
      case 'M155': {
        const s = Number(line.split(' S')[1]);
        autoReportEvery = o.autoReport ? s : 0;
        out('ok');
        break;
      }
      case 'M105': out('ok ' + temps()); break;
      case 'M114': {
        const p = o.position;
        out(`X:${p.x.toFixed(2)} Y:${p.y.toFixed(2)} Z:${p.z.toFixed(2)} E:${p.e.toFixed(2)} Count X:0 Y:0 Z:0`);
        out('ok');
        break;
      }
      case 'M27':
        out(o.sd ? `SD printing byte ${o.sd.byte}/${o.sd.total}` : 'Not SD printing');
        out('ok');
        break;
      default:
        // A real Marlin would act on it. This one records it (the tests assert it never happens) and says so.
        out('echo:Unknown command: "' + line + '"');
        out('ok');
    }
  }

  return {
    written,
    write(line) {
      if (!open) return Promise.reject(new Error('port closed'));
      written.push(line);
      if (blocked) {
        unread.push(line);
        maxUnreadBytes = Math.max(maxUnreadBytes, unread.reduce((n, l) => n + l.length + 1, 0));
      } else reply(line);
      return Promise.resolve();
    },
    onLine(fn) { lineFns.push(fn); },
    onClose(fn) { closeFns.push(fn); },
    close() { if (!open) return; open = false; for (const fn of closeFns) fn(); },
    // ── what a test makes happen ──
    autoReportTick() { if (autoReportEvery > 0) out(' ' + temps()); },
    get autoReportEvery() { return autoReportEvery; },
    unplug() { if (!open) return; open = false; for (const fn of closeFns) fn(); },
    reboot() { autoReportEvery = 0; out('start'); out('echo:Marlin 2.1.2.1'); out('echo: Last Updated: 2023-10-20'); },
    garble(n) { garbleLeft = n == null ? 1 : n; },
    runout() { out('//action:paused filament_runout'); out('echo:Insert filament and send M108'); },
    halt(msg) { out('Error:' + (msg || 'Printer halted. kill() called!')); },
    busy() { out('echo:busy: processing'); },
    silence(on) { silent = on !== false; },
    /** Blocked (M190/M109 wait, a runout pause): it still talks, but reads nothing until unblock(). */
    block() { blocked = true; },
    unblock() { blocked = false; const q = unread; unread = []; for (const l of q) reply(l); },
    get unreadBytes() { return unread.reduce((n, l) => n + l.length + 1, 0); },
    get maxUnreadBytes() { return maxUnreadBytes; },
    heat(hotend, bed) { o.hotend = { current: hotend, target: hotend }; o.bed = { current: bed, target: bed }; },
    startSd(total) { o.sd = { byte: 0, total }; },
    advanceSd(n) { if (o.sd) o.sd.byte = Math.min(o.sd.total, o.sd.byte + n); },
    get isOpen() { return open; },
  };
}

module.exports = { createFakeMarlin };
