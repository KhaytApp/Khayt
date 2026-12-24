'use strict';
/**
 * #2958 read (Dev Hub): the wizard's Arabic auto-tick (D1), enthusiast mode and VAT (D2), Phase 2
 * remembered across ZATCA off and on (D3), and the defaults through the REAL load, restore and
 * cloud-pull paths. Every path that brings a book in runs applyStoreFromSnapshot.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SE = require('../lib/settings-edit.js');


function app() {
  const dom = setupDom();
  dom.loadI18n();
  require('../lib/store.js');
  globalThis.KhaytStoreValidate = require('../lib/store-validate.js');
  require('../renderer/util.js');
  globalThis.KhaytInvoiceLanguage = require('../lib/invoice-language.js');
  globalThis.window.KhaytInvoiceDocument = require('../lib/invoice-document.js');
  const S = require('../renderer/app-state.js');
  for (const f of ['saveAll', 'applyTheme', 'applyMode', 'loadSettingsIntoForm', 'applyOperatorPermissions', 'initialRender', 'refreshCurrencyLabels', 'toast']) globalThis[f] = () => {};
  return { dom, S };
}

test('D1: Arabic + SAR, clicking straight through setup: the VAT box is never ticked for the shop, so VAT and ZATCA stay off', async () => {
  const { dom, S } = app();
  try {
    // app-boot registers the app's own start-up on DOMContentLoaded; only the wizard is tested.
    const doc0 = globalThis.document;
    const add = doc0.addEventListener.bind(doc0);
    doc0.addEventListener = (type, fn, o) => (type === 'DOMContentLoaded' ? undefined : add(type, fn, o));
    delete require.cache[require.resolve('../renderer/app-boot.js')];
    const boot = require('../renderer/app-boot.js');
    doc0.addEventListener = add;
    const s = S.defaultSettings(); s.firstRun = true; s.firstRunDone = false; s.lang = 'ar';
    globalThis.settings = s;
    const doc = globalThis.document;
    boot.initWizard();
    const click = (sel) => { const b = doc.querySelector(sel); assert.ok(b, sel); b.click(); };
    doc.querySelector('#wizLang').value = 'ar';
    click('#wiz-step-1 [data-next]');
    click('#wiz-step-2 [data-next]');
    click('#wizSecuritySkip');
    click('#wiz-step-4 [data-next]');
    doc.querySelector('#wizCurrency').value = 'SAR';
    assert.equal(doc.querySelector('#wizEnableZatca').checked, false, 'not ticked for an Arabic setup');
    click('#wizFinish');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(globalThis.settings.firstRunDone, true, 'setup finished');
    assert.equal(globalThis.settings.enableVat, false);
    assert.equal(globalThis.settings.enableZatca, false);
  } finally { dom.teardown(); }
});

test('D2: enthusiast mode clears VAT and its rate along with ZATCA', () => {
  const boot = read('renderer/app-boot.js');
  assert.match(boot, /if \(selectedMode === 'enthusiast'\) \{\n\s+settings\.enableZatca = false;\n\s+settings\.onlineEnabled = false;[\s\S]{0,160}settings\.enableVat = false;\n\s+settings\.vatRate = 0;/);
  assert.doesNotMatch(boot, /zatcaDefaultFor\(/, 'no auto-tick left in the wizard');
});

test('the real load path: a book saved before (no key) has ZATCA on when it charges VAT; an explicit choice is kept; a new book is off', () => {
  const { dom, S } = app();
  try {
    S.applyStoreFromSnapshot({ settings: { currency: 'SAR', businessName: 'Old shop', enableVat: true, vatRate: 15 } });
    assert.deepEqual([globalThis.settings.enableZatca, globalThis.settings.zatcaAssumed], [true, true], 'loaded old book, VAT charged');
    assert.equal(SE.apply(globalThis.settings, { enableZatca: true, bizEn: 'New name' }, {}).zatcaAssumed, true, 'a save of Settings keeps the mark');
    S.applyStoreFromSnapshot({ settings: { currency: 'SAR', enableVat: false, vatRate: 15 } });
    assert.deepEqual([globalThis.settings.enableZatca, globalThis.settings.zatcaAssumed], [false, undefined], 'no VAT: off, and nothing is marked');
    S.applyStoreFromSnapshot({ settings: { currency: 'SAR', enableZatca: false } });
    assert.equal(globalThis.settings.enableZatca, false, 'an explicit off stays off');
    S.applyStoreFromSnapshot({ settings: { currency: 'USD', enableZatca: true } });
    assert.equal(globalThis.settings.enableZatca, true, 'an explicit on stays on');
    assert.equal(S.defaultSettings().enableZatca, false, 'a new book');
  } finally { dom.teardown(); }
});

test('a restored book and a cloud-pulled book go through the same rule', () => {
  const { dom, S } = app();
  try {
    assert.equal(S.replaceStoreFromSnapshot({ settings: { currency: 'SAR', enableVat: true, vatRate: 15 }, printLog: [] }), true);
    assert.equal(globalThis.settings.enableZatca, true, 'restored old book, VAT charged');
    S.replaceStoreFromSnapshot({ settings: { currency: 'SAR', enableZatca: false }, printLog: [] });
    assert.equal(globalThis.settings.enableZatca, false);
  } finally { dom.teardown(); }
  // The cloud pull applies the pulled book with applyStoreFromSnapshot itself.
  assert.match(read('renderer/settings.js'), /applySnapshot: \(snap\) => applyStoreFromSnapshot\(snap\),/);
});

const Z2 = { enabled: true, environment: 'production', csid: 'C', pcsid: 'P', cn: 'cn', invoiceCounter: 9, lastInvoiceHash: 'H', submissions: [{ id: 'S' }] };

test('D3: ZATCA off then on brings Phase 2 reporting back, and the credentials survive the cycle', () => {
  let s = { enableZatca: true, enableVat: true, zatcaPhase2: { ...Z2 } };
  s = SE.apply(s, { enableZatca: false, zatcaPhase2: { enabled: true } }, {});
  assert.equal(s.zatcaPhase2.enabled, false);
  assert.equal(s.zatcaPhase2.wasEnabled, true, 'remembered');
  // Back on, the Phase 2 box as it was shown (off): reporting comes back.
  s = SE.apply(s, { enableZatca: true, zatcaPhase2: { enabled: false } }, {});
  assert.equal(s.zatcaPhase2.enabled, true, 'reporting restored');
  assert.equal('wasEnabled' in s.zatcaPhase2, false);
  for (const k of ['csid', 'pcsid', 'cn', 'invoiceCounter', 'lastInvoiceHash']) assert.equal(s.zatcaPhase2[k], Z2[k], k);
  assert.deepEqual(s.zatcaPhase2.submissions, Z2.submissions);
});

test('D3: the shop\'s own choice in the same save wins; an unrelated save restores nothing', () => {
  const off = SE.apply({ enableZatca: true, zatcaPhase2: { ...Z2 } }, { enableZatca: false }, {});
  // ZATCA back on with Phase 2 ticked on in the same save: on, as the shop said.
  assert.equal(SE.apply(off, { enableZatca: true, zatcaPhase2: { enabled: true } }, {}).zatcaPhase2.enabled, true);
  assert.equal(SE.apply(off, { shopName: 'x' }, {}).zatcaPhase2.enabled, false, 'a save that says nothing of ZATCA changes nothing');
  assert.equal(SE.apply(off, { enableZatca: false }, {}).zatcaPhase2.wasEnabled, true, 'still remembered while off');
});

test('D3: registered with ZATCA, ZATCA on, reporting off is SAID in the Phase 2 section, in nine languages', () => {
  const src = read('renderer/settings.js');
  assert.match(src, /const unreported = settings\.enableZatca !== false && \(hasCsid \|\| hasPcsid\) && !z2\.enabled;/);
  assert.match(src, /role="alert"[^`]*zatca2\.reporting_off/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const s = read(`renderer/locales/${l}.js`);
    for (const k of ['zatca2.reporting_off', 'set.vat_registered_q', 'set.vat_registered_yes', 'set.vat_registered_no']) assert.ok(s.includes(`"${k}"`), l + ' ' + k);
  }
});

test('D4c: switching the currency to SAR later asks the same VAT question; yes turns on VAT and ZATCA together', () => {
  const src = read('renderer/settings.js');
  assert.match(src, /const currencyBefore = settings\.currency;/);
  assert.match(src, /askVatRegisteredIfNowSaudi\(currencyBefore\);\n\}/);
  assert.match(src, /if \(currencyBefore === 'SAR' \|\| settings\.currency !== 'SAR' \|\| settings\.enableZatca\) return;/);
  assert.match(src, /settings\.enableVat = true;\n\s+if \(!\(\+settings\.vatRate > 0\)\) settings\.vatRate = 15;\n\s+settings\.enableZatca = true;/);
});
