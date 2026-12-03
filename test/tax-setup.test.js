'use strict';
/**
 * Dec 3 review, item 10: "tax setup is confusing — New Saudi shops set tax up wrong."
 *  - New books: ZATCA invoices OFF (they were ON with VAT off, for every shop in every country),
 *    and the setup ASKS a Saudi shop whether it is VAT-registered. Books saved before keep theirs.
 *  - The Phase 2 pane saves through the same rule as the Invoices pane (lib/settings-edit.js).
 *  - The Phase 2 steps say what they do instead of EGS/CSR/CSID/OTP.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SE = require('../lib/settings-edit.js');

const HELD_Z2 = { enabled: true, environment: 'production', csid: 'C', pcsid: 'P', cn: 'old', org: 'Org', city: 'Riyadh', industry: '3D Printing',
  invoiceCounter: 41, lastInvoiceHash: 'H', autoSubmit: true, emailAfterSubmit: false, submissions: [{ id: 'S1' }] };
const held = () => ({ enableZatca: true, enableVat: true, vatRate: 15, zatcaPhase2: { ...HELD_Z2 } });

test('a new book: ZATCA invoices off, VAT off (both asked, never assumed)', () => {
  require('../lib/store.js');
  require('../renderer/util.js');
  const { defaultSettings } = require('../renderer/app-state.js');
  const d = defaultSettings();
  assert.equal(d.enableZatca, false);
  assert.equal(d.enableVat, false);
});

test('a book saved before the change, which never stored enableZatca, keeps it ON; an explicit choice stays', () => {
  const src = read('renderer/app-state.js');
  assert.match(src, /if \(saved && typeof saved === 'object' && !Object\.prototype\.hasOwnProperty\.call\(saved, 'enableZatca'\)\) saved\.enableZatca = true;\n\s+settings = Object\.assign\(\{\}, defaultSettings\(\), saved\);/);
});

test('setup: only a Saudi shop that says it is VAT-registered gets ZATCA invoices, and VAT at 15% with them', () => {
  const boot = read('renderer/app-boot.js');
  assert.match(boot, /const vatRegistered = \(\$\('#wizCurrency'\)\?\.value \|\| settings\.currency\) === 'SAR' && \$\('#wizEnableZatca'\)\?\.checked === true;/);
  assert.match(boot, /settings\.enableZatca = vatRegistered;\n\s+if \(vatRegistered\) \{\n\s+settings\.enableVat = true;\n\s+if \(!\(\+settings\.vatRate > 0\)\) settings\.vatRate = 15;/);
  assert.match(boot, /row\.style\.display = \(\$\('#wizCurrency'\)\?\.value === 'SAR'\) \? 'flex' : 'none';/, 'asked of a Saudi shop only');
  const html = read('renderer/index.html');
  assert.match(html, /<input type="checkbox" id="wizEnableZatca" style="width:auto;margin:3px 0 0;">/, 'unticked');
  assert.doesNotMatch(html, /id="wizEnableZatca"[^>]*checked/);
});

test('Phase 2 saves through the shared rule: what a person edits changes, the credentials and counters never do', () => {
  const out = SE.apply(held(), { zatcaPhase2: { enabled: true, environment: 'production', cn: '  1-Khayt|2-M|3-SN9  ', org: 'Shop', city: 'Jeddah', industry: 'Printing', autoSubmit: false, emailAfterSubmit: true } }, {});
  const z = out.zatcaPhase2;
  assert.equal(z.cn, '1-Khayt|2-M|3-SN9');
  assert.equal(z.city, 'Jeddah');
  assert.equal(z.autoSubmit, false);
  assert.equal(z.emailAfterSubmit, true);
  for (const k of ['csid', 'pcsid', 'invoiceCounter', 'lastInvoiceHash']) assert.equal(z[k], HELD_Z2[k], k);
  assert.deepEqual(z.submissions, HELD_Z2.submissions);
  assert.equal(SE.apply(held(), { zatcaPhase2: { environment: 'nonsense' } }, {}).zatcaPhase2.environment, 'production', 'an unknown environment keeps the held one');
  assert.deepEqual(SE.apply(held(), { shopName: 'x' }, {}).zatcaPhase2, HELD_Z2, 'a form without Phase 2 leaves it alone');
});

test('ZATCA invoices off turns Phase 2 off with them; a form that says neither changes neither', () => {
  assert.equal(SE.apply(held(), { enableZatca: false }, {}).zatcaPhase2.enabled, false);
  assert.equal(SE.apply(held(), { enableZatca: false, zatcaPhase2: { enabled: true } }, {}).zatcaPhase2.enabled, false, 'the master switch wins');
  const odd = { enableZatca: false, zatcaPhase2: { ...HELD_Z2 } };
  assert.equal(SE.apply(odd, { shopName: 'x' }, {}).zatcaPhase2.enabled, true, 'an existing book is not rewritten by an unrelated save');
});

test('the window: Phase 2 is read with the form, and its Save is the pane\'s Save', () => {
  const src = read('renderer/settings.js');
  assert.match(src, /zatcaPhase2: group\(\[\['enabled', '#z2_enabled', 'tick'\], \['environment', '#z2_env'\]/);
  assert.match(src, /el\.querySelector\('#btnZ2Save'\)\?\.addEventListener\('click', \(\) => saveSettingsFromForm\(\)\);/);
  assert.doesNotMatch(src, /settings\.zatcaPhase2 = \{\n\s+\.\.\.settings\.zatcaPhase2,\n\s+enabled:/, 'no direct write any more');
});

test('the Phase 2 steps are in plain words, in all nine languages', () => {
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const s = read(`renderer/locales/${l}.js`);
    for (const k of ['zatca2.step1', 'zatca2.step2', 'zatca2.step3', 'zatca2.gen_csr', 'zatca2.get_csid', 'zatca2.get_pcsid']) {
      const v = (s.match(new RegExp(`"${k.replace('.', '\\.')}": "([^"]*)"`)) || [])[1] || '';
      assert.doesNotMatch(v, /\bCSID\b|\bCSR\b|ECDSA|secp256k1/, `${l} ${k}: ${v}`);
    }
    for (const k of ['wiz.vat_registered', 'wiz.vat_registered_desc']) assert.ok(s.includes(`"${k}"`), l + ' ' + k);
    assert.ok(!s.includes('"onboard.zatca"') && !s.includes('"zatca2.saved"'), l + ': the strings nothing reads are gone');
  }
});
