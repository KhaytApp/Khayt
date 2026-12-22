/**
 * Settings › Khayt Cloud › "Use this computer for cameras" (renderer/cloud-cameras.js,
 * Figma 403:151 A–F) drawn from main's state; and the wiring that makes it run: main
 * starts the uploader with the publisher at unlock, stops it at lock and quit, sends only
 * through the gate's `cloud`; the row is in Settings and never in Bed Ready; every
 * language has every word.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
require('../renderer/locales/en.js');
const EN = globalThis.KhaytLocales.en;
globalThis.t = (k, vars) => String(EN[k] || k).replace(/\{(\w+)\}/g, (_, v) => (vars && v in vars ? vars[v] : `{${v}}`));
require('../lib/html-tag.js');
const Rows = require('../renderer/cloud-cameras.js');
const Row = { rowHtml: (s) => String(Rows.rowHtml(s)) };

const owner = { shown: true, owner: true, known: true, changing: false, declined: false, problem: null, sending: [] };

test('A: on, sending — the switch on, this computer\'s caption, and what is sent', () => {
  const h = Row.rowHtml(Object.assign({}, owner, { on: true, holder: { kind: 'this' }, sending: ['Prusa CORE One'] }));
  assert.match(h, /Cameras away from the shop/);
  assert.match(h, /Use this computer for cameras/);
  assert.match(h, /aria-checked="true"/);
  assert.match(h, /through this computer, only while someone is watching/);
  assert.match(h, /Sending now: Prusa CORE One\./);
  assert.doesNotMatch(h, / disabled/);
});

test('B, C: nobody holds the place — on by itself for the owner, off once switched off here', () => {
  const auto = Row.rowHtml(Object.assign({}, owner, { on: true, holder: { kind: 'nobody' } }));
  assert.match(auto, /This computer will, the first time a phone/);
  const off = Row.rowHtml(Object.assign({}, owner, { on: false, declined: true, holder: { kind: 'nobody' } }));
  assert.match(off, /aria-checked="false"/);
  assert.match(off, /Turn this on to send them from this computer\./);
});

test('another computer holds it: said with since; D: a manager sees it dimmed and cannot change it', () => {
  const other = Row.rowHtml(Object.assign({}, owner, { on: false, holder: { kind: 'another', since: '2026-12-18T14:05:00.000Z' } }));
  assert.match(other, /Another computer sends the cameras now \(since [^)—]*\d[^)]*\)/);
  const member = Row.rowHtml(Object.assign({}, owner, { owner: false, on: false, holder: { kind: 'another' } }));
  assert.match(member, /cloud-cameras-card dim/);
  assert.match(member, / disabled/);
  assert.match(member, /Only the shop’s owner chooses/);
});

test('E: each refusal is said under the row', () => {
  const said = {
    owner_only: /Only the shop’s owner can change this/, taken: /This computer has stopped/,
    sign_in: /sign-in has ended/, offline: /could not be reached\. Nothing changed/, failed: /did not take that change/,
  };
  for (const [problem, re] of Object.entries(said)) {
    assert.match(Row.rowHtml(Object.assign({}, owner, { on: false, holder: { kind: 'nobody' }, problem })), re, problem);
  }
});

test('not shown, not known yet, and a machine name is escaped', () => {
  assert.equal(Row.rowHtml({ shown: false }), '');
  assert.match(Row.rowHtml(Object.assign({}, owner, { known: false, on: false, holder: null })), / disabled/);
  const h = Row.rowHtml(Object.assign({}, owner, { on: true, holder: { kind: 'this' }, sending: ['<img src=x onerror=1>'] }));
  assert.doesNotMatch(h, /<img/);
});

test('every language has every word, with "this computer" and never "Mac"', () => {
  const keys = Object.keys(EN).filter((k) => k.startsWith('cloud.cam_up_'));
  assert.equal(keys.length, 14);
  for (const l of ['ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    require(`../renderer/locales/${l}.js`);
    const L = globalThis.KhaytLocales[l];
    for (const k of keys) {
      assert.ok(typeof L[k] === 'string' && L[k], `${l} ${k}`);
      assert.doesNotMatch(L[k], /Mac\b|الماك/, `${l} ${k}`);
      for (const v of (EN[k].match(/\{\w+\}/g) || [])) assert.ok(L[k].includes(v), `${l} ${k} keeps ${v}`);
    }
  }
  assert.match(globalThis.KhaytLocales.ar['cloud.cam_up_switch'], /هذا الجهاز/);
});

test('wiring: started and stopped with the publisher, gated on cloud, and the row only in Khayt', () => {
  const main = read('main.js');
  const starts = main.match(/cloudCameraUploader\.start\(\)/g) || [];
  const publisherStarts = main.match(/livePrinterPublisher\.start\(\)/g) || [];
  assert.equal(starts.length, publisherStarts.length, 'started wherever the publisher starts (unlock)');
  assert.equal((main.match(/livePrinterPublisher\.stop\(\);(?: \w+\.stop\(\);)* cloudCameraUploader\.shutdown\(\);/g) || []).length, 2, 'lock and a failed unlock');
  assert.match(main, /app\.on\('will-quit', \(\) => \{ try \{ cloudCameraUploader\.shutdown\(\);/);
  assert.match(main, /createCloudCameraUploader\(\{\s*session: \(\) => livePrinterSession\(\),\s*allowed: \(\) => outboundGate\.check\('cloud'\)\.allowed === true,/);
  assert.match(main, /still: \(id\) => require\('\.\/lib\/main\/webcam-proxy\.js'\)\.fetchStill\(lanServerStore, id\)/);
  assert.match(main, /seal: \(plain, dek\) => require\('\.\/lib\/sync-crypto\.js'\)\.encryptStore\(plain, dek\)/);
  assert.match(read('renderer/index.html'), /<script src="cloud-cameras\.js"><\/script>/);
  assert.doesNotMatch(read('renderer/bedready.html'), /cloud-cameras/);
  assert.match(read('renderer/settings.js'), /window\.KhaytCloudCameras\.wire\(el\)/);
  // Fable H1 (#3531): only opening the row asks Khayt Cloud; a 'changed' redraw reads main's state.
  const row = read('renderer/cloud-cameras.js');
  assert.match(row, /onCloudCamerasChanged\(\(\) => \{ if \(shownIn && shownIn\.isConnected\) draw\(shownIn\); \}\)/);
  assert.match(row, /if \(!el\) return;\n    draw\(el, true\);/);
  assert.match(main, /ipcMain\.handle\('hub:cloud-cameras-state', \(\) => \{\n  try \{ return cloudCameraUploader\.state\(\); \}/);
});
