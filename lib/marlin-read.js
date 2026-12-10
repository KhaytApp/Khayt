'use strict';
/**
 * A USB MARLIN PRINTER, READ-ONLY (item 99, phases 1–2; Turki chose them Dec 10). Phase 3 — streaming
 * G-code, starting, pausing or stopping a print — is NOT approved, and nothing here can do it.
 *
 * THE ONE RULE THAT MATTERS: Khayt may only ASK a USB printer things. The allowlist below is every
 * line Khayt can ever send, and each is a query that moves nothing, heats nothing, extrudes nothing and
 * starts or stops nothing. `checkCommand` is the only door to the port (lib/marlin-session.js sends
 * through it and nothing else); anything that is not EXACTLY one of these lines is refused, including
 * a query with an extra parameter, two commands on one line, a line number or checksum prefix, a
 * comment, or a control character.
 *
 *   M105          temperatures, once
 *   M155 S<0-60>  temperature AUTO-REPORT every S seconds (S0 stops it); a reporting interval only
 *   M114          the head's position
 *   M27           SD print progress, once
 *   M115          firmware name, version and capabilities
 *
 * The parsers read Marlin's replies into fields, the same on every host: the Mac reads them natively
 * in Swift and is held to test/facts in test/fixtures/marlin-reply-vectors.json. Pure: no I/O, no clock.
 */
(function (global) {
  const ALLOWED = Object.freeze([
    { cmd: 'M105', re: /^M105$/ },
    { cmd: 'M155', re: /^M155 S(?:[0-9]|[1-5][0-9]|60)$/ },
    { cmd: 'M114', re: /^M114$/ },
    { cmd: 'M27', re: /^M27$/ },
    { cmd: 'M115', re: /^M115$/ },
  ]);

  /**
   * The ONLY gate to the port. Returns { ok: true, line } (the exact bytes to send, newline added by
   * the transport) or { ok: false, reason }. Reasons: 'not_text', 'control_char', 'not_allowed'.
   * The command is matched as written: no trimming, no case-folding, nothing added or taken away, so
   * what was checked is what is sent.
   */
  function checkCommand(line) {
    if (typeof line !== 'string') return { ok: false, reason: 'not_text' };
    // Any control character (a newline would smuggle a second command), and DEL.
    if (/[\u0000-\u001f\u007f]/.test(line)) return { ok: false, reason: 'control_char' };
    for (const a of ALLOWED) if (a.re.test(line)) return { ok: true, line, cmd: a.cmd };
    return { ok: false, reason: 'not_allowed' };
  }

  const num = (s) => { const n = Number(s); return Number.isFinite(n) ? n : null; };

  /**
   * M105 / auto-report: "ok T:210.5 /210.0 B:60.1 /60.0 T0:210.5 /210.0 T1:25.0 /0.0 C:30.2 /0.0 @:64 B@:127"
   * → { hotends: [{ index, current, target }], bed: { current, target } | null, chamber: … | null }.
   * Hotends are T0, T1… when given, else the bare T. Null when the line carries no temperature.
   */
  function parseTemps(line) {
    const s = String(line || '');
    const pairs = [];
    const re = /(?:^|\s)(T\d*|B|C):\s*(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)/g;
    let m;
    while ((m = re.exec(s))) pairs.push({ key: m[1], current: num(m[2]), target: num(m[3]) });
    if (!pairs.length) return null;
    const numbered = pairs.filter((p) => /^T\d+$/.test(p.key));
    const bare = pairs.find((p) => p.key === 'T');
    const hotends = numbered.length
      ? numbered.map((p) => ({ index: Number(p.key.slice(1)), current: p.current, target: p.target })).sort((a, b) => a.index - b.index)
      : bare ? [{ index: 0, current: bare.current, target: bare.target }] : [];
    const one = (k) => { const p = pairs.find((x) => x.key === k); return p ? { current: p.current, target: p.target } : null; };
    return { hotends, bed: one('B'), chamber: one('C') };
  }

  /** M114: "X:10.00 Y:20.00 Z:0.30 E:1.20 Count X:800 Y:1600 Z:120" → { x, y, z, e } (the part before Count). */
  function parsePosition(line) {
    const s = String(line || '').split(/\sCount\s/)[0];
    const get = (axis) => { const m = s.match(new RegExp('(?:^|\\s)' + axis + ':\\s*(-?\\d+(?:\\.\\d+)?)')); return m ? num(m[1]) : null; };
    const out = { x: get('X'), y: get('Y'), z: get('Z'), e: get('E') };
    return out.x === null && out.y === null && out.z === null ? null : out;
  }

  /**
   * M27: "SD printing byte 1234/56789" → { printing: true, byte, total, percent } (percent to one place);
   * "Not SD printing" → { printing: false }. Null for anything else.
   */
  function parseSdProgress(line) {
    const s = String(line || '').trim();
    if (/^Not SD printing/i.test(s)) return { printing: false, byte: null, total: null, percent: null };
    const m = s.match(/^SD printing byte (\d+)\s*\/\s*(\d+)/i);
    if (!m) return null;
    const byte = Number(m[1]);
    const total = Number(m[2]);
    const percent = total > 0 ? Math.round(Math.min(1, byte / total) * 1000) / 10 : null;
    return { printing: true, byte, total, percent };
  }

  /**
   * M115: "FIRMWARE_NAME:Marlin 2.1.2.1 (Oct 20 2023) SOURCE_CODE_URL:… PROTOCOL_VERSION:1.0 MACHINE_TYPE:Ender-3 V2
   * EXTRUDER_COUNT:1 UUID:…" plus "Cap:AUTOREPORT_TEMP:1" lines → { name, version, machineType, extruders,
   * caps }. Pass each reply line; caps accumulate into `into` when given.
   */
  function parseFirmware(line, into) {
    const out = into || { name: null, version: null, machineType: null, extruders: null, caps: {} };
    const s = String(line || '');
    const cap = s.match(/^Cap:([A-Z0-9_]+):([01])\s*$/);
    if (cap) { out.caps[cap[1]] = cap[2] === '1'; return out; }
    const field = (k) => { const m = s.match(new RegExp(k + ':(.*?)(?=\\s+[A-Z_]{4,}:|$)')); return m ? m[1].trim() : null; };
    const fw = field('FIRMWARE_NAME');
    if (fw) {
      // The name, then the next word as the version ("2.1.2.1", "V1.1.9" → 1.1.9, "bugfix-2.1.x").
      const m = fw.match(/^(\S+)\s+v?([^\s(]+)/i);
      out.name = m ? m[1] : fw;
      out.version = m ? m[2] : null;
    }
    const mt = field('MACHINE_TYPE');
    if (mt) out.machineType = mt;
    const ec = field('EXTRUDER_COUNT');
    if (ec && /^\d+$/.test(ec)) out.extruders = Number(ec);
    return out;
  }

  /**
   * What a line from the printer IS, so the session can react: 'ok', 'temps' (an auto-report),
   * 'position', 'sd', 'firmware', 'cap', 'busy' (echo:busy), 'start' (the printer rebooted), 'error'
   * (Error:…), 'runout' (filament runout), 'resend', 'echo', or 'unknown' (garbled or unseen).
   */
  function classify(line) {
    const s = String(line || '').trim();
    if (!s) return 'unknown';
    if (/^start$/i.test(s)) return 'start';
    if (/filament[ _-]?runout|\/\/action:\s*(?:paused|pause)\b.*filament|^echo:.*insert filament/i.test(s)) return 'runout';
    if (/^Error:/i.test(s) || /^!!/.test(s)) return 'error';
    if (/^echo:busy/i.test(s)) return 'busy';
    if (/^(?:Resend|rs)[: ]/i.test(s)) return 'resend';
    if (/^Cap:[A-Z0-9_]+:[01]\s*$/.test(s)) return 'cap';
    if (/FIRMWARE_NAME:/.test(s)) return 'firmware';
    if (/^(?:SD printing byte|Not SD printing)/i.test(s)) return 'sd';
    if (parseTemps(s)) return 'temps';
    if (/^X:-?\d/.test(s) && parsePosition(s)) return 'position';
    if (/^ok\b/.test(s)) return 'ok';
    if (/^echo:/i.test(s)) return 'echo';
    return 'unknown';
  }

  const api = Object.freeze({ ALLOWED: ALLOWED.map((a) => a.cmd), checkCommand, parseTemps, parsePosition, parseSdProgress, parseFirmware, classify });
  global.KhaytMarlinRead = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
