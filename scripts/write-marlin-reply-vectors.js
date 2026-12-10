#!/usr/bin/env node
'use strict';
/**
 * Shared vectors: reading a USB Marlin printer (item 99), lib/marlin-read.js. For the Mac, which reads
 * the printer natively in Swift: the same lines must give the same fields and the same verdicts.
 *   gate      checkCommand(line) → { ok, reason }   (the allowlist: the only lines Khayt may send)
 *   temps     parseTemps(line)
 *   position  parsePosition(line)
 *   sd        parseSdProgress(line)
 *   firmware  parseFirmware over the reply's lines in order
 *   classify  classify(line)
 *   node scripts/write-marlin-reply-vectors.js [--check]
 */
const fs = require('fs');
const path = require('path');
const MR = require('../lib/marlin-read.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'marlin-reply-vectors.json');

const GATE = ['M105', 'M114', 'M27', 'M115', 'M155 S0', 'M155 S2', 'M155 S60', 'M155 S61', 'M155', 'G28', 'G1 X10 Y10', 'M104 S200',
  'M140 S60', 'M106 S255', 'M24', 'M25', 'M600', 'M108', 'M112', 'M500', 'm105', ' M105', 'M105 ', 'M105 ;c', 'N1 M105*39',
  'M105\nG28', 'M105\u0000', '', 'M27 S5',
  // #3229 review, for the Swift port: ICU's $ matches before U+2028 and its \d takes Arabic digits.
  'M0105', 'M155 S061', 'M155 S\u0665', 'M105\u2028', 'M105\u2029', 'M114 R', 'M155 S\uff15', '\uff2d105', 'M105\u0085'];

const TEMPS = [
  'ok T:210.5 /210.0 B:60.1 /60.0 @:64 B@:127',
  ' T:20.1 /0.0 B:19.8 /0.0 @:0 B@:0',
  'ok T0:210.5 /210.0 T1:25.0 /0.0 B:60.1 /60.0 C:30.2 /0.0 @:64 B@:127',
  'T:-15.0 /0.0 B:22.0 /0.0',
  'ok',
  'X:0.00 Y:0.00 Z:0.00 E:0.00',
];
const POSITION = [
  'X:10.00 Y:20.00 Z:0.30 E:1.20 Count X:800 Y:1600 Z:120',
  'X:-5.50 Y:235.00 Z:10.00 E:-2.00 Count A:1 B:2 Z:3',
  'X:1.0 Y:2.0 Z:3.0',
  'ok',
];
const SD = ['SD printing byte 1234/56789', 'SD printing byte 56789/56789', 'SD printing byte 0/0', 'Not SD printing', 'ok', 'SD init fail'];
const FIRMWARE = [
  ['FIRMWARE_NAME:Marlin 2.1.2.1 (Oct 20 2023 10:00:00) SOURCE_CODE_URL:github.com/MarlinFirmware/Marlin PROTOCOL_VERSION:1.0 MACHINE_TYPE:Ender-3 V2 EXTRUDER_COUNT:1 UUID:cede2a2f-41a2-4748-9b12-c55c62f367ff',
    'Cap:SERIAL_XON_XOFF:0', 'Cap:AUTOREPORT_TEMP:1', 'Cap:AUTOREPORT_POS:0', 'ok'],
  ['FIRMWARE_NAME:Marlin bugfix-2.1.x (Dec  1 2026) SOURCE_CODE_URL:github.com/MarlinFirmware/Marlin PROTOCOL_VERSION:1.0 MACHINE_TYPE:Prusa i3 MK3S EXTRUDER_COUNT:2', 'Cap:AUTOREPORT_TEMP:0'],
  ['FIRMWARE_NAME:Marlin V1.1.9 SOURCE_CODE_URL:https://github.com/MarlinFirmware/Marlin PROTOCOL_VERSION:1.0 MACHINE_TYPE:Anet A8 EXTRUDER_COUNT:1'],
];
const CLASSIFY = ['echo:  M412 S1 ; Filament runout sensor ON', '//action:out_of_filament', 'ok', 'ok T:20.0 /0.0 B:20.0 /0.0 @:0 B@:0', ' T:20.0 /0.0 B:20.0 /0.0 @:0 B@:0', 'X:0.00 Y:0.00 Z:0.00 E:0.00 Count X:0 Y:0 Z:0',
  'SD printing byte 1/2', 'Not SD printing', 'FIRMWARE_NAME:Marlin 2.1.2', 'Cap:AUTOREPORT_TEMP:1', 'echo:busy: processing', 'start',
  'Error:Printer halted. kill() called!', '!! Thermal runaway', '//action:paused filament_runout', 'echo:Insert filament and send M108',
  'Resend: 5', 'echo:Marlin 2.1.2.1', 'echo:Unknown command: "G28"', '\u0000\u0001~~', '', 'wait'];

const vectors = {
  _about: 'scripts/write-marlin-reply-vectors.js: reading a USB Marlin printer, read-only (item 99). gate = checkCommand (the only lines Khayt may send); temps/position/sd/firmware = the parsers; classify = what a line is. Phase 3 (sending prints) is not approved: the gate allows queries only.',
  allowed: MR.ALLOWED,
  gate: GATE.map((line) => { const r = MR.checkCommand(line); return { line, ok: r.ok, reason: r.ok ? null : r.reason }; }),
  temps: TEMPS.map((line) => ({ line, out: MR.parseTemps(line) })),
  position: POSITION.map((line) => ({ line, out: MR.parsePosition(line) })),
  sd: SD.map((line) => ({ line, out: MR.parseSdProgress(line) })),
  firmware: FIRMWARE.map((lines) => { let f = null; for (const l of lines) f = MR.parseFirmware(l, f || undefined); return { lines, out: f }; }),
  classify: CLASSIFY.map((line) => ({ line, kind: MR.classify(line) })),
};
const text = JSON.stringify(vectors, null, 1) + '\n';
if (process.argv.includes('--check')) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have !== text) { console.error('test/fixtures/marlin-reply-vectors.json is not what lib/marlin-read.js says; regenerate it'); process.exit(1); }
  console.log('marlin reply vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/marlin-reply-vectors.json');
}
