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
  // A rate as text: "15" is a rate for the bills and the papers alike; "15%" is none for both. Settings writes neither.
  ['a listed rate stored as "15%" is none', { enableVat: false, vatRate: 15, tax: profile(rate('15%')) }, false, 15, null],
  ['the older field stored as "15"', { enableVat: true, vatRate: '15' }, true, 15, null],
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

// [name, settings, mode if not in the price]: "registered for VAT" answered yes by a shop in SAR: always one rate of 15% in the price, Saudi Arabia
const SAUDI = [
  ['a new book', { currency: 'SAR' }],
  ['a UK shop, 20% on top', { currency: 'SAR', enableVat: true, vatRate: 20, tax: { country: 'GB', name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [rate(20)] } }],
  ['an Indian shop, 9 + 9', { currency: 'SAR', enableVat: true, vatRate: 9, tax: { ...two, country: 'IN' } }],
  ['an older book with 5 stored', { currency: 'SAR', enableVat: false, vatRate: 5 }],
  ['Saudi Arabia with VAT off', { currency: 'SAR', enableVat: false, vatRate: 0, tax: profile() }],
  ['Saudi Arabia at 15 already', { currency: 'SAR', enableVat: true, vatRate: 15, tax: profile(rate(15)) }],
  ['Saudi Arabia at 15 on top already: its own choice stays', { currency: 'SAR', enableVat: true, vatRate: 15, tax: { ...profile(rate(15)), mode: 'exclusive' } }, 'exclusive'],
];

function build() {
  const shown = SHOWN.map(([name, settings, on, r, line, percent]) => {
    const want = Object.assign({ on, rate: r, line }, line ? { percent } : {}), got = E.vatShown(settings);
    if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)}`);
    const taxed = T.profileFromSettings(settings).rates.length > 0;
    if (taxed !== (on && r > 0)) throw new Error(`${name}: the bills say ${taxed}`);
    // The papers read a rate as the bills do (invoice-document.js chargesNoTax).
    if (line !== 'none' && D.chargesNoTax(settings) !== !on) throw new Error(`${name}: the papers say otherwise`);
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
  const saudi = SAUDI.map(([name, settings, mode = 'inclusive']) => {
    const out = E.saudiVat(settings), p = T.profileFromSettings(out);
    const got = [out.enableVat, out.vatRate, out.enableZatca, out.tax.country, p.mode, p.rates.map((x) => x.percent)];
    if (JSON.stringify(got) !== JSON.stringify([true, 15, true, 'SA', mode, [15]]) || E.vatShown(out).line) throw new Error(`${name}: ${JSON.stringify(got)}`);
    // Settings writes numbers, never "15%".
    if (out.tax.rates.some((x) => typeof x.percent !== 'number')) throw new Error(`${name}: a rate as text`);
    return { name, settings, enableVat: true, vatRate: 15, enableZatca: true, country: 'SA', mode, rates: [15] };
  });
  return { about: 'What Settings shows for VAT (vatShown): what the bills do, by the listed rates (tax.rates), never the switch (enableVat) alone. on and rate fill the form; line says that the two disagree: '
    + 'carry = "Your bills carry {percent}% VAT.", none = "Your bills carry no VAT. Turn it on to charge {percent}%.". Nothing is repaired by itself; saving the form as shown changes no bill. '
    + 'set (setVat): VAT on or off outside the form, for example in setup, writes the switch, the older rate and the list together. saudi (saudiVat): "registered for VAT" answered yes by a shop in SAR writes Saudi Arabia\'s 15% in the price and turns ZATCA invoices on, whatever rate it had. Written by scripts/write-vat-shown-vectors.js; do not edit by hand.', shown, set, saudi };
}
const text = JSON.stringify(build(), null, 1) + '\n';
if (process.argv.includes('--check')) {
  if ((fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '') !== text) { console.error('vat-shown-vectors.json is stale: run node scripts/write-vat-shown-vectors.js'); process.exit(1); }
  console.log('vat-shown vectors ok');
} else { fs.writeFileSync(OUT, text); console.log('wrote ' + path.relative(process.cwd(), OUT)); }
