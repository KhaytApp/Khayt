#!/usr/bin/env node
'use strict';
/**
 * Shared vectors: lib/store-validate.js isSafeRecordId, the rule a record id from outside this computer
 * is held to (the cloud inbox, a restore, a phone import; markup hardening PR A). For the Mac's and the
 * iPhone's twins. Length is in UTF-16 code units, as JavaScript counts it.
 *   node scripts/write-safe-record-id-vectors.js [--check]
 */
const fs = require('fs');
const path = require('path');
const V = require('../lib/store-validate.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'safe-record-id-vectors.json');

// `id` is written as JSON; a non-string id is written as itself.
const CASES = [
  { name: 'one character', id: 'a' },
  { name: 'exactly SAFE_ID_MAX characters', id: 'x'.repeat(V.SAFE_ID_MAX) },
  { name: 'one past SAFE_ID_MAX', id: 'x'.repeat(V.SAFE_ID_MAX + 1) },
  { name: 'empty', id: '' },
  { name: 'not a string (number)', id: 7 },
  { name: 'not a string (null)', id: null },
  { name: 'a hex order id', id: '19a3f0c2b7' },
  { name: 'a UUID', id: '00000000-0000-4000-8000-000000000001' },
  { name: 'a printer found on the network (pipe, dot, space)', id: 'Prusa CORE One|_octoprint._tcp.local' },
  { name: 'a sweep key (pipes and an address)', id: 'sweep|moonraker|10.0.0.5' },
  { name: 'colon, at and underscore', id: 'm:abc@shop_1' },
  { name: 'a stock ledger id', id: 'checkpoint|S1|00000000-0000-4000-8000-000000000001' },
  { name: 'Arabic letters', id: 'طلب-١٢' },
  { name: 'a surrogate pair counts as two', id: '😀'.repeat(100) },
  { name: 'a surrogate pair past the length', id: '😀'.repeat(100) + 'x' },
  ...['<', '>', '"', "'", '`', '&', '\\'].map((c) => ({ name: 'contains ' + c, id: 'a' + c + 'b' })),
  { name: 'contains a newline', id: 'a\nb' },
  { name: 'contains a NUL', id: 'a\u0000b' },
  { name: 'contains a tab', id: 'a\tb' },
  { name: 'contains DEL (U+007F)', id: 'a\u007fb' },
  { name: 'contains U+001F', id: 'a\u001fb' },
  { name: 'a space alone is allowed', id: ' ' },
];

const vectors = {
  _about: 'scripts/write-safe-record-id-vectors.js: lib/store-validate.js isSafeRecordId. True when the id is a string of 1..SAFE_ID_MAX UTF-16 code units with no U+0000-U+001F, no U+007F and none of < > " \' ` & \\. Replay: isSafeRecordId(id) === safe.',
  SAFE_ID_MAX: V.SAFE_ID_MAX,
  cases: CASES.map((c) => ({ name: c.name, id: c.id, safe: V.isSafeRecordId(c.id) })),
};
const text = JSON.stringify(vectors, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (have !== text) { console.error('test/fixtures/safe-record-id-vectors.json is not what the rule says: run node scripts/write-safe-record-id-vectors.js'); process.exit(1); }
  console.log('safe-record-id vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/safe-record-id-vectors.json');
}
