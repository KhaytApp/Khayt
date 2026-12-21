'use strict';
/**
 * The desktop says what the Mac says (UI review Dec 13: "Mac's words everywhere"). Each row pairs a desktop
 * locale key with the Mac's own key in mac/KhaytCore/Sources/KhaytApp/Words.swift, and the two must read the
 * same in Arabic. RETIRED lists wordings the Mac has replaced: no desktop Arabic string may still use one.
 *
 * Add a row whenever a desktop wording is brought into line with the Mac.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

require('../renderer/locales/ar.js');
const AR = globalThis.KhaytLocales.ar;
const WORDS = fs.readFileSync(path.join(__dirname, '../mac/KhaytCore/Sources/KhaytApp/Words.swift'), 'utf8');

/** The Mac's Arabic for one key, read from its Words.swift row. */
function macArabic(key) {
  const at = WORDS.indexOf(`"${key}": [`);
  assert.ok(at >= 0, `Words.swift has no ${key}`);
  const line = WORDS.slice(at, WORDS.indexOf('\n', at));
  const m = line.match(/"ar": "((?:[^"\\]|\\.)*)"/);
  assert.ok(m, `Words.swift ${key} has no Arabic`);
  return JSON.parse(`"${m[1]}"`);
}

// [desktop key, Mac key]: the same words, exactly.
const PAIRS = [
  ['iu.shop_switch', 'mac.net_switch'],          // "Make no internet calls" (Dev Hub, Dec 21)
];

// [retired Arabic, the Mac's wording that replaced it]
const RETIRED = [
  ['عدم الاتصال بالإنترنت', 'عدم إجراء أي اتصال بالإنترنت'],
];

test('each paired desktop string reads as the Mac\'s, in Arabic', () => {
  for (const [desk, mac] of PAIRS) {
    assert.equal(AR[desk], macArabic(mac), `${desk} should read as the Mac's ${mac}`);
  }
});

test('no desktop Arabic string keeps a wording the Mac retired', () => {
  const bad = [];
  for (const [old, now] of RETIRED) {
    for (const k of Object.keys(AR)) {
      if (String(AR[k]).includes(old)) bad.push(`${k}: says «${old}», the Mac says «${now}»`);
    }
  }
  assert.deepEqual(bad, []);
});

test('the "Make no internet calls" lines all use the Mac\'s phrase', () => {
  for (const k of ['lan.qs_held', 'iu.entry_on', 'iu.shop_switch', 'outbound.blocked.offline',
    'outbound.blocked.offline-here', 'outbound.blocked.lan-host-public', 'outbound.blocked.lan-host-missing',
    'err.refused_network']) {
    assert.match(AR[k], /عدم إجراء أي اتصال بالإنترنت/, k);
  }
});
