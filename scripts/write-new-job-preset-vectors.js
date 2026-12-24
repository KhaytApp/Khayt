'use strict';
/**
 * test/fixtures/new-job-preset-vectors.json: which printer preset prices a new job (lib/print-rates.js).
 *   `pick`:   newJobPreset(presets) → want: its id, or null for Khayt's defaults with the shop's tariff
 *   `mark`:   markNewJobs(presets, id, now) → want: the changed rows, whole. Deleting the marked preset is this
 *             with id null on the rows that are left
 *   `tidy`:   after a merge, tidyNewJobs(presets) → want: the changed rows, whole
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
  { why: 'an older app saved the preset whole and lost the mark', presets: [{ ...shop }, resin], want: null },
  { why: 'a mark that is no time is none', presets: [at(shop, 'yes'), at(resin, true), at({ ...resin, id: 'PRNTR-C' }, '')], want: null },
  ...['0', '2030', 'Dec 25, 2030', '2026-12-24 09:00', '2026-12-24T09:00:01Z', '2026-12-24T12:00:01.000+03:00', '2026-02-31T09:00:01.000Z']
    .map((s) => ({ why: `only the exact form counts, not "${s}"`, presets: [at(shop, s)], want: null })),
  { why: 'a mark in the future counts as made now: the newest', presets: [at(shop, '2026-12-25T09:00:05.000Z'), at(resin, T(1))], want: 'PRNTR-B' },
  { why: 'two days ahead of this computer\'s clock: the same winner as on the other', presets: [at(resin, T(1)), at(shop, '2026-12-26T09:00:05.000Z')], want: 'PRNTR-B' },
  { why: 'the only mark, and in the future', presets: [at(shop, '2027-06-01T09:00:00.000Z'), resin], want: 'PRNTR-B' },
  { why: 'two in the future: the newer', presets: [at(shop, '2026-12-27T09:00:00.000Z'), at(resin, '2026-12-28T09:00:00.000Z')], want: 'PRNTR-A' },
  { why: 'a year no clock writes', presets: [at(shop, '+275760-09-13T00:00:00.000Z')], want: null },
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
  { why: 'the marked one was deleted, an older mark was left: it goes too', presets: [at(resin, T(1))], id: null, now, want: [resin] },
  { why: 'over one with a year no clock writes: dated now', presets: [at(shop, '+275760-09-13T00:00:00.000Z'), resin], id: 'PRNTR-A', now, want: [shop, at(resin, T(5))] },
  { why: 'over one a whole day ahead: no further', presets: [at(shop, '2026-12-25T09:00:05.000Z'), resin], id: 'PRNTR-A', now, want: [shop, at(resin, '2026-12-25T09:00:05.000Z')] },
  { why: 'over one two days ahead: a day ahead, no further', presets: [at(shop, '2026-12-26T09:00:05.000Z'), resin], id: 'PRNTR-A', now, want: [shop, at(resin, '2026-12-25T09:00:05.000Z')] },
  { why: 'a preset that is gone', presets: [at(shop, T(1))], id: 'PRNTR-X', now, want: [] },
];
const tidy = [
  { why: 'two marks met: the older one goes', presets: [at(shop, T(1)), at(resin, T(2))], want: [shop] },
  { why: 'one mark: nothing to do', presets: [at(shop, T(1)), resin], want: [] },
  { why: 'none', presets: [shop, resin], want: [] },
  { why: 'one that does not count goes, beside one that does', presets: [at(shop, 'yes'), at(resin, T(2))], want: [shop] },
  { why: 'one two days in the future, alone: it stays', presets: [at(shop, '2026-12-26T09:00:00.000Z'), resin], want: [] },
  { why: 'the same beside an older one: the older goes, on both computers', presets: [at(shop, '2026-12-26T09:00:00.000Z'), at(resin, T(4))], want: [resin] },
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
  { why: 'a rate below 0 is not said', part, presets: [at({ ...shop, laborRate: -5, wearRate: '-1' }, T(1))], settings, want: { ...own, laborRate: 90, wearRate: 0.75 } },
  { why: 'the most a preset can say', part, presets: [at({ ...shop, laborRate: 1e300, elecRate: 20000, failureRate: 250, wearRate: 1e6 }, T(1))], settings, want: { ...own, laborRate: 1e6, elecRate: 10000, failureRate: 100, wearRate: 1e6 } },
  { why: 'what the part says stays, a 0 too', part: { ...part, laborRate: 0, failureRate: 12 }, presets: [at(shop, T(1))], settings, want: { ...own, laborRate: 0, failureRate: 12 } },
];
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'new-job-preset-vectors.json'), JSON.stringify({ pick, mark, tidy, copies }, null, 1) + '\n');
console.log(`${pick.length} picks, ${mark.length} marks, ${tidy.length} tidied, ${copies.length} copies`);
