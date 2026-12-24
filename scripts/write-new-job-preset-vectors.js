'use strict';
/**
 * test/fixtures/new-job-preset-vectors.json: which printer preset prices a new job (lib/print-rates.js).
 *   `pick`:   newJobPreset(presets) → want: its id, or null for Khayt's defaults with the shop's tariff
 *   `mark`:   markNewJobs(presets, id, now) → want: the changed rows, whole
 *   `copies`: the seven rates of forCopy(part, { settings, preset: newJobPreset(presets) }): a copy, a reprint
 *             made without the window, a phone's import and Recalculate
 */
const fs = require('node:fs');
const path = require('node:path');
const T = (s) => `2026-12-24T09:00:0${s}.000Z`;
const now = Date.parse(T(5));
const shop = { id: 'PRNTR-B', name: 'Workshop', wearRate: 1, powerDraw: 120, elecRate: 0.32, laborRate: 40, failureRate: 5, prepTime: 0.25, postTime: 0.25 };
const resin = { id: 'PRNTR-A', name: 'Resin room', laborRate: 60 };
const at = (p, s) => ({ ...p, newJobsAt: s });
const pick = [
  { why: 'none marked: Khayt\'s defaults', presets: [shop, resin], want: null },
  { why: 'no presets at all', presets: [], want: null },
  { why: 'the marked one', presets: [at(shop, T(1)), resin], want: 'PRNTR-B' },
  { why: 'two computers marked different ones: the newest', presets: [at(shop, T(1)), at(resin, T(2))], want: 'PRNTR-A' },
  { why: 'at the same moment: the smaller id, on every computer', presets: [at(shop, T(1)), at(resin, T(1))], want: 'PRNTR-A' },
  { why: 'the same, in the other order', presets: [at(resin, T(1)), at(shop, T(1))], want: 'PRNTR-A' },
  { why: 'the newest was deleted: the older mark still counts', presets: [at(shop, T(1))], want: 'PRNTR-B' },
  { why: 'an older app saved the preset whole and lost the mark', presets: [{ ...shop }, resin], want: null },
  { why: 'a mark that is no time is none', presets: [at(shop, 'yes'), at(resin, true), at({ ...resin, id: 'PRNTR-C' }, '')], want: null },
  { why: 'a row that is no preset', presets: [null, 'x', { newJobsAt: T(1) }, at(shop, T(1))], want: 'PRNTR-B' },
];
const mark = [
  { why: 'marked: only this one changes', presets: [shop, resin], id: 'PRNTR-B', now, want: [at(shop, T(5))] },
  { why: 'marking another takes the mark off the first', presets: [at(shop, T(1)), resin], id: 'PRNTR-A', now, want: [shop, at(resin, T(5))] },
  { why: 'a mark from a clock that runs ahead: just after it', presets: [at(shop, T(9)), resin], id: 'PRNTR-A', now, want: [shop, at(resin, '2026-12-24T09:00:09.001Z')] },
  { why: 'marked already: nothing to save', presets: [at(shop, T(1)), resin], id: 'PRNTR-B', now, want: [] },
  { why: 'two marks: choosing the winner clears the other', presets: [at(shop, T(2)), at(resin, T(1))], id: 'PRNTR-B', now, want: [at(shop, T(5)), resin] },
  { why: 'switched off: no preset has a mark', presets: [at(shop, T(2)), at(resin, T(1))], id: null, now, want: [shop, resin] },
  { why: 'off, and none was on', presets: [shop, resin], id: null, now, want: [] },
  { why: 'a preset that is gone', presets: [at(shop, T(1))], id: 'PRNTR-X', now, want: [] },
];
const settings = { currency: 'SAR', elecRate: 0.2 };
const D = { wearRate: 0.75, powerDraw: 150, elecRate: 0.2, prepTime: 0.25, postTime: 0.5, laborRate: 90, failureRate: 10 };
const { id: _i, name: _n, ...own } = shop;
const part = { name: 'Lantern', printWeight: 50, printTime: 3, qty: 1, spoolCost: 80, spoolWeight: 1000 };
const copies = [
  { why: 'none marked: Khayt\'s defaults with the shop\'s tariff', part, presets: [shop], settings, want: D },
  { why: 'marked: its rates', part, presets: [at(shop, T(1))], settings, want: own },
  { why: 'marked, but it says only labor: the rest is Khayt\'s, with the shop\'s tariff', part, presets: [at(resin, T(1))], settings, want: { ...D, laborRate: 60 } },
  { why: 'a blank rate on the preset is not said; a 0 is', part, presets: [at({ ...shop, laborRate: '', wearRate: 0 }, T(1))], settings, want: { ...own, laborRate: 90, wearRate: 0 } },
  { why: 'what the part says stays, a 0 too', part: { ...part, laborRate: 0, failureRate: 12 }, presets: [at(shop, T(1))], settings, want: { ...own, laborRate: 0, failureRate: 12 } },
];
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'new-job-preset-vectors.json'), JSON.stringify({ pick, mark, copies }, null, 1) + '\n');
console.log(`${pick.length} picks, ${mark.length} marks, ${copies.length} copies`);
