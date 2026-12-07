'use strict';
// The printer webhook token's 16-character minimum (#3103 review; Figma page 254:151). The shared
// minimum is lib/lan-auth.js MIN_WEBHOOK_TOKEN: a right token of 16+ passes a lockout, a shorter one
// does not, so a NEW short token is not saved and a SAVED short one is pointed out.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('the minimum is one shared number', () => {
  assert.equal(require('../lib/lan-auth.js').MIN_WEBHOOK_TOKEN, 16);
});

test('main answers short-or-not, never the token', () => {
  const src = read('lib/lan-server.js');
  const at = src.indexOf("ipcMain.handle('hub:lan-webhook-token-state'");
  assert.ok(at > 0);
  const body = src.slice(at, src.indexOf('});', at));
  assert.match(body, /return \{ set: !!token, short: !!token && token\.length < LanAuth\.MIN_WEBHOOK_TOKEN, min: LanAuth\.MIN_WEBHOOK_TOKEN \};/);
  assert.doesNotMatch(body, /token:\s*token|webhookToken:/, 'the token itself never crosses to the window');
  assert.match(read('preload.js'), /lanWebhookTokenState: \(\) => ipcRenderer\.invoke\('hub:lan-webhook-token-state'\)/);
});

test('the settings form: a note for a saved short token; a new short one is not saved, and the toast says why', () => {
  const s = read('renderer/settings.js');
  assert.match(s, /<div id="lanWhShort" role="status"[^>]*hidden><\/div>/);
  assert.match(s, /note\.textContent = t\('lan\.wh_token_short', \{ n: st\.min \}\);/);
  assert.match(s, /const whRefused = !!typedWh && typedWh\.length < whMin && typedWh !== String\(secretInputValue\(prev\.webhookToken\) \|\| ''\);/);
  assert.match(s, /webhookToken: whRefused \? prev\.webhookToken : secretInputSave\(prev\.webhookToken, whEl\?\.value\),/);
  assert.match(s, /toast\(t\('lan\.wh_token_min', \{ n: whMin \}\), 'error', 8000\)/);
  // Generate fills 32 characters (16 random bytes, hex): over the minimum.
  assert.match(s, /const arr = new Uint8Array\(16\);[\s\S]{0,200}padStart\(2,'0'\)\)\.join\(''\);/);
});

test('both strings in all nine languages, each keeping {n}', () => {
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {}; new Function('globalThis', 'window', read(`renderer/locales/${l}.js`))(g, g);
    const L = g.KhaytLocales[l];
    for (const k of ['lan.wh_token_short', 'lan.wh_token_min']) assert.ok(L[k] && L[k].includes('{n}'), `${l} ${k}`);
  }
});
