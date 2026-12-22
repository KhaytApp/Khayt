// #128, seventh area: screens that build markup with the html`` tag. Each test drives the real
// renderer file in jsdom with hostile values and checks they are shown as text.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const H = `<b>&"'x&lt;</b>`;

// ── The update dialog ─────────────────────────────────────────────────────────────────────────
const UPD = fs.readFileSync(path.join(__dirname, '..', 'renderer/update-ui.js'), 'utf8');
function updateUI(notes, t) {
  const dom = new JSDOM('<!doctype html><html><body><div id="modalMount"></div></body></html>', { url: 'http://localhost/' });
  const { window } = dom; const cb = {};
  window.toast = () => {};
  window.hubAPI = {
    formatReleaseNotes: async () => notes,
    startUpdateDownload: () => {}, installUpdate: async () => {}, writeUpdateBackup: async () => {},
    launchGate: async () => ({ version: '9.9' + H, items: ['one' + H, 'two'] }),
    onUpdateAvailable: (fn) => { cb.available = fn; }, onUpdateDownloadProgress: (fn) => { cb.progress = fn; },
    onUpdateDownloaded: (fn) => { cb.downloaded = fn; }, onUpdateError: (fn) => { cb.error = fn; },
  };
  window.appendStackedModal = (h) => { const el = window.document.createElement('div'); el.innerHTML = h; window.document.body.appendChild(el); return el; };
  window.t = t || ((key) => key + H);
  window.KhaytHtml = require('../lib/html-tag.js');
  vm.runInContext(UPD, vm.createContext(window), { filename: 'update-ui.js' });
  window.KhaytUpdateUI.wireUpdateUI({});
  return { window, cb, U: window.KhaytUpdateUI, $: (s) => window.document.querySelector(s), $$: (s) => [...window.document.querySelectorAll(s)] };
}

test('update dialog: versions, words and the consent items show as text; the notes stay markup', async () => {
  const notes = { html: '<p class="n">Notes <i>ok</i></p>' };
  const { U, $, $$ } = updateUI(notes);
  await U.showUpdateChangesModal({ version: '2.0' + H, majorChanges: { needsConsent: true, items: ['item' + H, 'b'] } }, { currentVersion: '1.0' + H });
  assert.equal($$('b').length, 0, 'no markup from a value');
  assert.ok($('#updateModalTitle').textContent.endsWith('Khayt 2.0' + H));
  assert.equal($('[data-upd="later"]').getAttribute('aria-label'), 'common.close' + H);
  assert.deepEqual($$('.update-consent-list li').map((li) => li.textContent), ['item' + H, 'b'], 'each item is its own <li>');
  assert.ok($('.update-consent-head').textContent.endsWith(H));
  assert.deepEqual($$('.update-notes-meta strong').map((s) => s.textContent), ['1.0' + H, '2.0' + H]);
  assert.ok($('.update-notes-intro').textContent.endsWith(H));
  assert.equal($('.update-notes-panel .n i').textContent, 'ok', 'the release notes main formatted are markup, kept');
  assert.equal($('[data-upd="download"]').disabled, true, 'gated: the download waits for the box');
  assert.ok($('[data-upd="download"]').textContent.endsWith(H));
});

test('update dialog: no notes → the fallback line; downloading, ready, installing and error are tagged', async () => {
  const { U, cb, window, $, $$ } = updateUI('');
  await U.showUpdateChangesModal({ version: '2.0' }, { currentVersion: '' });
  assert.ok($('.update-notes-panel .update-notes-paragraph').textContent.endsWith(H), 'the fallback paragraph');
  assert.equal($('.update-notes-meta'), null, 'no current version: no "from" line');
  $('[data-upd="download"]').click();
  assert.equal($('.update-progress-bar').getAttribute('aria-valuenow'), '0');
  assert.ok($('.update-notes-intro').textContent.endsWith(H));
  assert.ok($('[data-upd="later"]:not(.small)').textContent.endsWith(H), 'Continue in background');
  cb.downloaded({ version: '2.0' + H });
  assert.equal($$('b').length, 0);
  assert.equal($$('#updateModalBody p').length, 3, 'ready: three paragraphs');
  assert.ok($('[data-upd="install"]').textContent.endsWith(H));
  $('[data-upd="install"]').click();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal($('#updateModalFooter button[disabled]').textContent, 'upd.installing' + H);
  cb.error({ message: 'boom' + H });
  assert.equal($('.update-notes-error').textContent, 'boom' + H);
  assert.equal($$('#updateModalFooter button').length, 2, 'error: Close and Retry');
  assert.equal($$('b').length, 0);
  window.close();   // the install arms a 30 s fallback timer
});

test('update dialog: the launch gate and the source-build line', async () => {
  const { U, window, $, $$ } = updateUI('');
  await U.showLaunchGateIfNeeded();
  assert.equal($$('#launchGateOverlay b').length, 0);
  assert.deepEqual($$('#launchGateOverlay .update-consent-list li').map((li) => li.textContent), ['one' + H, 'two']);
  assert.ok($('#launchGateTitle').textContent.startsWith('upd.launch_title'));
  assert.ok($('#launchGateContinue').disabled && $('#launchGateContinue').textContent.endsWith(H));
  const status = window.document.createElement('div');
  await U.handleManualUpdateCheckResult({ status: 'dev', currentVersion: '1.2' + H }, { statusEl: status });
  assert.ok(status.textContent.startsWith('Source build (1.2' + H + '). New features'), status.textContent);
  assert.equal(status.querySelector('b'), null);
  assert.equal(status.querySelectorAll('code').length, 2, 'its own markup is kept');
  assert.equal(status.querySelector('a').getAttribute('href'), 'https://github.com/khaytapp/Khayt/blob/main/docs/RELEASE-HOLD.md');
});
