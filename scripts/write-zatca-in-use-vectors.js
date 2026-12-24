'use strict';
/**
 * Writes test/fixtures/zatca-in-use-vectors.json: whether Phase 2 is in use (lib/zatca-submit.js
 * zatcaPhase2InUse). `sending` is what the build does; `inUse` is typed by hand.
 *
 *   node scripts/write-zatca-in-use-vectors.js
 */
const fs = require('fs');
const path = require('path');
const on = (z2, o) => Object.assign({ enableZatca: true, zatcaPhase2: Object.assign({ enabled: true }, z2) }, o || {});
const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022';
const cases = [
  { name: 'this build sends nothing: never in use, whatever the book says', sending: false, settings: on({ csid: 'c', pcsid: 'p' }), inUse: false },
  { name: 'sending, switched on, live certificate', sending: true, settings: on({ pcsid: 'p' }), inUse: true },
  { name: 'sending, switched on, test certificate only', sending: true, settings: on({ csid: 'c' }), inUse: true },
  { name: 'sending, the certificate masked for a phone', sending: true, settings: on({ pcsid: MASK }), inUse: true },
  { name: 'sending, no certificate', sending: true, settings: on({ csid: '', pcsid: '' }), inUse: false },
  { name: 'sending, switched off', sending: true, settings: on({ enabled: false, pcsid: 'p' }), inUse: false },
  { name: 'sending, ZATCA invoices off', sending: true, settings: on({ pcsid: 'p' }, { enableZatca: false }), inUse: false },
  { name: 'a new shop', sending: true, settings: {}, inUse: false },
];
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'zatca-in-use-vectors.json'), JSON.stringify({
  about: 'lib/zatca-submit.js zatcaPhase2InUse. Written by scripts/write-zatca-in-use-vectors.js; do not edit by hand.',
  sendingNow: false, cases }, null, 1) + '\n');
