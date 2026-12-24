'use strict';
/**
 * VAT in Settings (Dev Hub, Dec 25 2026): the bills go by the listed rates, so Settings shows those, never the
 * switch alone. A switch Off beside a listed rate was shown as Off, and any save then took VAT off the bills.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setupDom } = require('./helpers/dom.js');
const T = require('../lib/tax.js');
const E = require('../lib/settings-edit.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const listed = { country: 'SA', name: 'VAT', mode: 'inclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] };

test('the shared cases are what the rule says', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'write-vat-shown-vectors.js'), '--check'], { stdio: 'pipe' });
  const v = JSON.parse(read('test/fixtures/vat-shown-vectors.json'));
  assert.deepEqual([v.shown.length, v.set.length, v.saudi.length], [17, 9, 7]);
});

/** The two functions of renderer/settings.js that draw it, run on a page. */
function drawn(settings) {
  const dom = setupDom();
  try {
    dom.loadI18n();
    const doc = globalThis.document;
    doc.body.innerHTML = '<input type="checkbox" id="set_enableVat"><input id="set_vatRate"><p id="vatBillsLine" hidden></p>';
    const src = read('renderer/settings.js');
    const sync = src.slice(src.indexOf('function syncTaxControls() {'), src.indexOf('function loadSettingsIntoForm() {'));
    const fill = /const vatNow = KhaytSettingsEdit\.vatShown\(settings\);\n.*\n.*\n/.exec(src)[0];
    new Function('settings', '$', 't', 'KhaytTax', 'KhaytSettingsEdit', 'fmtMoney', `${sync}\n${fill}\nsyncTaxControls();`)(
      settings, (q) => doc.querySelector(q), globalThis.t || ((k, p) => globalThis.i18n.t(k, p)), T, E, String);
    const line = doc.querySelector('#vatBillsLine');
    return [doc.querySelector('#set_enableVat').checked, doc.querySelector('#set_vatRate').value, line.hidden ? null : line.textContent];
  } finally { dom.teardown(); }
}

test('the form shows what the bills do, with one line when the switch says otherwise', () => {
  assert.deepEqual(drawn({ enableVat: false, vatRate: 5, tax: listed }), [true, '15', 'Your bills carry 15% VAT.']);
  assert.deepEqual(drawn({ enableVat: true, vatRate: 15, tax: { ...listed, rates: [] } }), [false, '15', 'Your bills carry no VAT. Turn it on to charge 15%.']);
  assert.deepEqual(drawn({ enableVat: true, vatRate: 15, tax: listed }), [true, '15', null]);
  for (const f of ['renderer/index.html', 'renderer/bedready.html']) assert.match(read(f), /id="vatBillsLine" role="status" hidden/, f);
});

test('nothing writes the switch without the profile', () => {
  for (const f of ['renderer/app-boot.js', 'renderer/settings.js']) assert.doesNotMatch(read(f), /settings\.(enableVat|vatRate) = /, f);
  // "Registered for VAT", in setup and after a change to SAR: Saudi Arabia's own rate, never the one it had.
  for (const f of ['renderer/app-boot.js', 'renderer/settings.js']) {
    assert.equal(read(f).split('KhaytSettingsEdit.saudiVat(settings)').length - 1, 1, f);
    assert.doesNotMatch(read(f), /setVat\(settings, true\)/, f);
  }
});
