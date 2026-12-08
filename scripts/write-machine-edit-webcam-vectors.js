#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/machine-edit-webcam-vectors.json: what lib/machine-edit.js
 * applyEdit does with a `webcam` input, so the Mac (KhaytCore) replays the same
 * stories through its own save path. Run after changing the rule:
 *   node scripts/write-machine-edit-webcam-vectors.js
 */
const fs = require('fs');
const path = require('path');
const E = require('../lib/machine-edit.js');

const U1 = { type: 'moonraker', host: '192.168.68.56', port: 7125 };
const CASES = [
  { name: 'a Snapmaker U1 off on the :8080 guess: "Found a camera" (monitor.jpg on :7125) is saved and switched on',
    machine: { printerApi: U1, webcam: { enabled: false, snapshotUrl: 'http://192.168.68.56:8080/?action=snapshot',
      streamUrl: 'http://192.168.68.56:8080/?action=stream', streamType: 'mjpeg', timelapse: 'snapshot', cloudRelay: false } },
    input: { webcam: { enabled: true, snapshotUrl: 'http://192.168.68.56:7125/server/files/camera/monitor.jpg', rotate: 0, flipH: false, flipV: false } } },
  { name: 'a machine with no camera block at all gets one',
    machine: { printerApi: U1 },
    input: { webcam: { enabled: true, snapshotUrl: 'http://192.168.68.56:7125/server/files/camera/monitor.jpg' } } },
  { name: 'a path is made absolute on the printer\'s host',
    machine: { printerApi: { type: 'moonraker', host: '192.168.1.20' } },
    input: { webcam: { enabled: true, snapshotUrl: '/webcam/?action=snapshot' } } },
  { name: 'what the input does not carry is kept (stream, timelapse, cloud relay)',
    machine: { printerApi: U1, webcam: { enabled: true, snapshotUrl: 'http://192.168.68.56/webcam/?action=snapshot',
      streamUrl: 'http://192.168.68.56/webcam/?action=stream', streamType: 'mjpeg', timelapse: 'off', cloudRelay: true, rotate: 90 } },
    input: { webcam: { enabled: true, snapshotUrl: 'http://192.168.68.56/webcam/?action=snapshot', rotate: 180, flipH: true } } },
  { name: 'a new still on the same address keeps the stored stream',
    machine: { printerApi: U1, webcam: { enabled: true, snapshotUrl: 'http://192.168.68.56/webcam/?action=snapshot', streamUrl: 'http://192.168.68.56/webcam/?action=stream' } },
    input: { webcam: { enabled: true, snapshotUrl: 'http://192.168.68.56/webcam/?action=snapshot&cache=0' } } },
  { name: 'a Crowsnest pair (still on :80, stream on :8080): editing the still keeps the stream',
    machine: { printerApi: U1, webcam: { enabled: true, snapshotUrl: 'http://192.168.68.56/webcam/?action=snapshot', streamUrl: 'http://192.168.68.56:8080/?action=stream' } },
    input: { webcam: { enabled: true, snapshotUrl: 'http://192.168.68.56/webcam2/?action=snapshot' } } },
  { name: 'an RTSP camera with no still: setting a still keeps the RTSP address',
    machine: { printerApi: U1, webcam: { enabled: true, snapshotUrl: '', streamUrl: 'rtsp://192.168.68.60/live', streamType: 'rtsp' } },
    input: { webcam: { enabled: true, snapshotUrl: 'http://192.168.68.56:7125/server/files/camera/monitor.jpg' } } },
  { name: 'switched off: the address stays, the camera is off',
    machine: { printerApi: U1, webcam: { enabled: true, snapshotUrl: 'http://192.168.68.56:7125/server/files/camera/monitor.jpg' } },
    input: { webcam: { enabled: false, snapshotUrl: 'http://192.168.68.56:7125/server/files/camera/monitor.jpg' } } },
  { name: 'a rotation that is not one of the four is 0; an address with no http(s) scheme is read as a path on the printer, never another host',
    machine: { printerApi: U1 },
    input: { webcam: { enabled: true, snapshotUrl: 'file:///etc/passwd', rotate: 45 } } },
  { name: 'the camera is made absolute against the printer address saved in the SAME edit',
    machine: { printerApi: { type: 'moonraker', host: '192.168.1.20' } },
    input: { printerApi: { type: 'moonraker', host: '192.168.1.30', port: 7125 }, webcam: { enabled: true, snapshotUrl: '/server/files/camera/monitor.jpg' } } },
  { name: 'an edit without a webcam leaves the stored camera alone',
    machine: { printerApi: U1, webcam: { enabled: true, snapshotUrl: 'http://192.168.68.56:7125/server/files/camera/monitor.jpg' } },
    input: { name: 'Big U1' } },
];

const vectors = CASES.map((c) => {
  const m = JSON.parse(JSON.stringify({ id: 'MACH-1', name: 'Big U1', ...c.machine }));
  const out = E.applyEdit(m, JSON.parse(JSON.stringify(c.input)), { settings: {} });
  return { name: c.name, machine: { id: 'MACH-1', name: 'Big U1', ...c.machine }, input: c.input,
           refused: (out && out.refused) || null, webcam: m.webcam === undefined ? null : m.webcam };
});
const file = path.join(__dirname, '..', 'test', 'fixtures', 'machine-edit-webcam-vectors.json');
fs.writeFileSync(file, JSON.stringify({ about: 'lib/machine-edit.js applyEdit with a `webcam` input (the Mac machine sheet\'s save). Written by scripts/write-machine-edit-webcam-vectors.js.', vectors }, null, 2) + '\n');
console.log(`wrote ${vectors.length} vectors`);
