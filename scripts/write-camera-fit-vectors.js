#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for lib/webcam.js fitBox: the box a camera picture is shown in (Mac page 46,
 * 363:221). Aspect = the frame's width / height, swapped for 90/270 (rotation mod 360), 16:9 before
 * the first frame; fitted inside the cap, so bars only where a cap forces them; imgW/imgH is the
 * picture's size before its rotation.
 *
 *   node scripts/write-camera-fit-vectors.js          write test/fixtures/camera-fit-vectors.json
 *   node scripts/write-camera-fit-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
const W = require('../lib/webcam.js');
const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'camera-fit-vectors.json');
const TILE = { w: 160, h: 160 };
const LIVE = { w: 720, h: 480 };
const CASES = [
  { name: 'tile, before the first frame: 16:9', frame: null, rotate: 0, max: TILE },
  { name: 'tile, a 16:9 camera (the U1): the frame\'s own shape, no bars', frame: { w: 1280, h: 720 }, rotate: 0, max: TILE },
  { name: 'tile, a 4:3 camera', frame: { w: 640, h: 480 }, rotate: 0, max: TILE },
  { name: 'tile, a 16:9 camera turned 90: 9:16, capped by the height', frame: { w: 1280, h: 720 }, rotate: 90, max: TILE },
  { name: 'tile, turned 270 is a quarter too', frame: { w: 1280, h: 720 }, rotate: 270, max: TILE },
  { name: 'tile, turned -90 is 270 (mod 360)', frame: { w: 1280, h: 720 }, rotate: -90, max: TILE },
  { name: 'tile, turned 180 keeps the shape', frame: { w: 1280, h: 720 }, rotate: 180, max: TILE },
  { name: 'tile, turned 450 is 90 (mod 360)', frame: { w: 1280, h: 720 }, rotate: 450, max: TILE },
  { name: 'tile, a bad frame size reads as no frame yet (16:9)', frame: { w: 0, h: 720 }, rotate: 0, max: TILE },
  { name: 'live view, a 16:9 camera: 720 wide', frame: { w: 1920, h: 1080 }, rotate: 0, max: LIVE },
  { name: 'live view, a 4:3 camera: capped by 480 high', frame: { w: 640, h: 480 }, rotate: 0, max: LIVE },
  { name: 'live view, a 16:9 camera turned 90: a 9:16 box, 480 high', frame: { w: 1920, h: 1080 }, rotate: 90, max: LIVE },
  { name: 'live view, a small window caps it smaller', frame: { w: 1920, h: 1080 }, rotate: 0, max: { w: 400, h: 300 } },
];
const vectors = CASES.map((c) => Object.assign({}, c, { out: W.fitBox(c.frame, c.rotate, c.max) }));
const text = JSON.stringify({
  about: 'lib/webcam.js fitBox(frame {w,h}|null, rotate, max {w,h}) → {w, h, quarter, imgW, imgH}. The box takes the frame\'s own aspect (swapped for a quarter turn; 16:9 with no frame), as wide as the cap allows and shorter when the height cap would be passed; imgW×imgH is the picture before its rotation. Written by scripts/write-camera-fit-vectors.js.',
  vectors,
}, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/camera-fit-vectors.json is not what the rule says: run node scripts/write-camera-fit-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/camera-fit-vectors.json');
}
