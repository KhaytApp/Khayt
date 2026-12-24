#!/usr/bin/env node
'use strict';
/**
 * Shared cases: what Settings shows for VAT and what "VAT on/off" writes outside the form (lib/settings-edit.js
 * vatShown, setVat). Dev Hub, Dec 25 2026: the bills go by `tax.rates`; Settings shows what they do and says so when
 * the switch says otherwise. The Mac's setup sheet takes them too.
 *
 *   node scripts/write-vat-shown-vectors.js [--check]
 */
const fs = require('fs');
const path = require('path');
const T = require('../lib/tax.js');
const D = require('../lib/invoice-document.js');
const E = require('../lib/settings-edit.js');
const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'vat-shown-vectors.json');

const rate = (percent, label) => ({ id: 'vat', label: label || 'VAT', percent });
const profile = (...rates) => ({ country: 'SA', name: 'VAT', mode: 'inclusive', registration: 'VAT No.', rates });
const two = profile(rate(9, 'CGST'), rate(9, 'SGST'));
// [name, settings, on, rate, line, percent]: `on` and `rate` fill the form
const SHOWN = [
  ['an older book, on at 15', { enableVat: true, vatRate: 15 }, true, 15, null],
  ['an older book, off', { enableVat: false, vatRate: 15 }, false, 15, null],
  ['a new book', {}, false, 15, null],
  ['both on', { enableVat: true, vatRate: 15, tax: profile(rate(15)) }, true, 15, null],
  ['both off', { enableVat: false, vatRate: 15, tax: profile() }, false, 15, null],
  ['off beside a listed rate: the bills carry it', { enableVat: false, vatRate: 15, tax: profile(rate(15)) }, true, 15, 'carry', 15],
  ['no switch at all beside a listed rate', { tax: profile(rate(5)) }, true, 5, 'carry', 5],
  ['off beside two rates: the line says their sum', { enableVat: false, tax: two }, true, 9, 'carry', 18],
  ['off beside a rate stored as text', { enableVat: false, vatRate: 15, tax: profile(rate('15')) }, true, 15, 'carry', 15],
  ['on beside an empty list: the bills carry none', { enableVat: true, vatRate: 15, tax: profile() }, false, 15, 'none', 15],
  ['on beside an empty list, no stored rate', { enableVat: true, tax: profile() }, false, 15, 'none', 15],
  ['on at 0%, as Settings writes it', { enableVat: true, vatRate: 0, tax: profile() }, true, 0, null],
  ['on beside a listed 0%', { enableVat: true, vatRate: 15, tax: profile(rate(0)) }, true, 0, null],
  ['the profile says 5, the older field 15', { enableVat: true, vatRate: 15, tax: profile(rate(5)) }, true, 5, null],
  ['a rate that is no number is none', { enableVat: false, vatRate: 15, tax: profile(rate('')) }, false, 15, null],
];
// [name, settings, on, the rates listed after]
const SET = [
  ['on, a new book', { enableVat: false, vatRate: 15 }, true, [15]],
  ['on, saved before with VAT off: the bills carry it now', { enableVat: false, vatRate: 15, tax: profile() }, true, [15]],
  ['on, the stored rate is another', { enableVat: false, vatRate: 5, tax: profile() }, true, [5]],
  ['on, no usable rate', { enableVat: false, vatRate: 0, tax: profile() }, true, [15]],
  ['on, the bills carry 5 already', { enableVat: false, vatRate: 15, tax: profile(rate(5)) }, true, [5]],
  ['on, two rates stay', { enableVat: false, tax: two }, true, [9, 9]],
  ['off beside a listed rate: gone from the bills', { enableVat: true, vatRate: 15, tax: profile(rate(15)) }, false, []],
  ['off beside two rates', { enableVat: true, tax: two }, false, []],
  ['off, a new book', { enableVat: false, vatRate: 15 }, false, []],
];

function build() {
  const shown = SHOWN.map(([name, settings, on, r, line, percent]) => {
    const want = Object.assign({ on, rate: r, line }, line ? { percent } : {}), got = E.vatShown(settings);
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)}`);
    const taxed = T.profileFromSettings(settings).rates.length > 0;
    if (taxed !== (on && r > 0)) throw new Error(`${name}: the bills say ${taxed}`);
    // Saving the form as it was filled changes no bill.
    const after = E.apply(settings, { enableVat: got.on, vatRate: String(got.rate) }, { year: 2026 });
    const sum = (s) => T.computeTax(100, T.profileFromSettings(s)).taxTotal;
    if (sum(after) !== sum(settings) || E.vatShown(after).line) throw new Error(`${name}: a save changed the bills or left them apart`);
    return Object.assign({ name, settings }, want);
  });
  const set = SET.map(([name, settings, on, rates]) => {
    const out = E.setVat(settings, on), got = out.tax.rates.map((x) => x.percent);
    if (out.enableVat !== on || JSON.stringify(got) !== JSON.stringify(rates) || E.vatShown(out).line) throw new Error(`${name}: ${JSON.stringify(out)}`);
    if (on === D.chargesNoTax(out)) throw new Error(`${name}: the papers say otherwise`);
    return { name, settings, on, enableVat: on, vatRate: out.vatRate, rates };
  });
  return { about: 'What Settings shows for VAT (vatShown): what the bills do, by the listed rates (tax.rates), never the switch (enableVat) alone. on and rate fill the form; line says that the two disagree: '
    + 'carry = "Your bills carry {percent}% VAT.", none = "Your bills carry no VAT. Turn it on to charge {percent}%.". Nothing is repaired by itself; saving the form as shown changes no bill. '
    + 'set (setVat): VAT on or off outside the form, for example in setup, writes the switch, the older rate and the list together. Written by scripts/write-vat-shown-vectors.js; do not edit by hand.', shown, set };
}
const text = JSON.stringify(build(), null, 1) + '\n';
if (process.argv.includes('--check')) {
  if ((fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '') !== text) { console.error('vat-shown-vectors.json is stale: run node scripts/write-vat-shown-vectors.js'); process.exit(1); }
  console.log('vat-shown vectors ok');
} else { fs.writeFileSync(OUT, text); console.log('wrote ' + path.relative(process.cwd(), OUT)); }
