#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/webcam-userinfo-vectors.json: which camera addresses lib/webcam.js
 * normalizeWebcamUrl refuses (returns '') because they carry credentials, and which it keeps.
 * The Mac replays them through engine.normalizeWebcamUrl.
 *   node scripts/write-webcam-userinfo-vectors.js
 */
const fs = require('fs');
const path = require('path');
const W = require('../lib/webcam.js');

const api = { type: 'moonraker', host: '192.168.68.56', port: 7125 };
const CASES = [
  ['http://user:pw@192.168.68.56/webcam/?action=snapshot', true],
  ['http:///user:pw@192.168.68.56/webcam/?action=snapshot', true],
  ['http:////user:pw@192.168.68.56/webcam/', true],
  ['http:\\\\user:pw@192.168.68.56/webcam/', true],
  ['HTTPS:///admin@192.168.68.56/snap.jpg', true],
  ['rtsp://user:pw@192.168.68.60/live', true],
  ['http://\t/u:p@192.168.1.5/s.jpg', true],
  ['http://\n/u:p@192.168.1.5/s.jpg', true],
  ['http:/\r/u:p@192.168.1.5/s.jpg', true],
  ['http://192.168.68.56/webcam/?action=snapshot', false],
  ['http://192.168.68.56:7125/server/files/camera/monitor.jpg', false],
  ['http://192.168.68.56/webcam/?user=a@b', false],
  ['/webcam/?action=snapshot', false],
  ['rtsp://192.168.68.60/live', false],
];
const vectors = CASES.map(([input, credentials]) => {
  const out = W.normalizeWebcamUrl(input, api);
  if ((out === '') !== credentials) throw new Error(`${input}: ${credentials ? 'kept' : 'refused'} (${JSON.stringify(out)})`);
  return { input, credentials, normalized: out };
});
const file = path.join(__dirname, '..', 'test', 'fixtures', 'webcam-userinfo-vectors.json');
fs.writeFileSync(file, JSON.stringify({ about: 'lib/webcam.js normalizeWebcamUrl: a camera address carrying credentials is refused (\'\'), in every form a URL parser reads as credentials. Written by scripts/write-webcam-userinfo-vectors.js.', printerApi: api, vectors }, null, 2) + '\n');
console.log(vectors.map((v) => `${v.credentials ? 'refused' : 'kept   '} ${v.input} -> ${JSON.stringify(v.normalized)}`).join('\n'));
