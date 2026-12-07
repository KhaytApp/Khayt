'use strict';
// Seven days' grace for phones still on the PIN (item 67). The vectors are the Mac lane's file, byte
// for byte (test/fixtures/pin-phone-grace-vectors.json, also in the Mac's item-67 PR).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const G = require('../lib/pin-phone-grace.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'pin-phone-grace-vectors.json'), 'utf8'));

test('every request case: asToday or 401, and the x-khayt-pair-by value', () => {
  assert.ok(V.cases.length >= 11);
  for (const c of V.cases) {
    const d = G.decide({ headers: c.headers, now: c.now, until: V.pinPhonesUntil });
    assert.equal(d.answer, c.expect.answer, c.name);
    assert.equal(d.pairBy, c.expect.pairBy, c.name);
    if (c.expect.body === 'afterBody') assert.deepEqual(G.afterBody(V.pinPhonesUntil), V.afterBody, c.name);
  }
});

test('every stamp case: written once, never later, the earlier of two, nothing with code pairing off', () => {
  assert.ok(V.stamp.length >= 5);
  for (const c of V.stamp) assert.equal(G.stamp(c), c.expect, c.name);
});

test('the build a phone names', () => {
  assert.equal(G.buildOf('KhaytCompanion/202612022324 CFNetwork/3826.500.111 Darwin/25.0.0'), '202612022324');
  assert.equal(G.buildOf('curl/8.7.1'), null);
});

test('Settings → LAN lists the phones still on the PIN (Figma 256:151), by date, with Pair a phone', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const s = read('renderer/settings.js');
  assert.match(s, /<div id="lanPinPhones" style="margin:12px 0;" hidden><\/div>/);
  assert.match(s, /const res = await window\.hubAPI\?\.lanPinPhones\?\.\(\)/);
  assert.match(s, /if \(!res \|\| !res\.pairBy \|\| !phones\.length\) \{ box\.hidden = true;/, 'nothing shown with no date or no phone');
  assert.match(s, /t\(after \? 'lan\.pinphones_since' : 'lan\.pinphones_by', \{ date \}\)/);
  assert.match(s, /window\.KhaytPhonePairing\.openDialog\(/, 'Pair a phone opens the same pairing window');
  assert.match(read('preload.js'), /lanPinPhones:\s+\(\)\s+=> ipcRenderer\.invoke\('hub:lan-pin-phones'\)/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {}; new Function('globalThis', 'window', read(`renderer/locales/${l}.js`))(g, g);
    const L = g.KhaytLocales[l];
    for (const k of ['lan.pinphones_head', 'lan.pinphones_by', 'lan.pinphones_by_body', 'lan.pinphones_since', 'lan.pinphones_since_body', 'lan.pinphones_build', 'lan.pinphones_seen', 'lan.pinphones_how']) assert.ok(L[k], `${l} ${k}`);
    assert.ok(L['lan.pinphones_by'].includes('{date}') && L['lan.pinphones_build'].includes('{build}') && L['lan.pinphones_seen'].includes('{when}'), l);
  }
});
