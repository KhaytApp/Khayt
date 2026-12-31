#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/maintenance-word-vectors.json: the WORD a printer-care task gets, for
 * lib/maintenance.js statusWord, the Mac and the phone. `status` is the level, which decides
 * sorting, colours and counts and is unchanged; `word` is only what the badge or notice says.
 *
 *   node scripts/write-maintenance-word-vectors.js
 */
const fs = require('fs');
const path = require('path');
const M = require('../lib/maintenance.js');

const NOW = '2026-12-24T12:00:00.000Z';
const hours = (used) => ({ task: { intervalHours: 100, lastDoneHours: 50 }, meter: 50 + used });
const days = (last) => ({ task: { intervalDays: 30, lastDoneAt: last }, meter: 0 });
const CASES = [
  ['well inside the interval', hours(40)],
  ['nine tenths of the interval: soon', hours(90)],
  ['exactly on it', hours(100)],
  ['over by less than a tenth of an hour: still due', hours(100.04)],
  ['over by a tenth of an hour', hours(100.125)],
  ['a fifth over: the level is still due, the word is overdue', hours(120)],
  ['one and a half intervals: the level turns overdue too', hours(150)],
  ['the date is soon', days('2026-11-26T12:00:00.000Z')],
  ['the date falls due this moment', days('2026-11-24T12:00:00.000Z')],
  ['due earlier today, not yet a day over', days('2026-11-23T18:00:00.000Z')],
  ['a whole day over', days('2026-11-23T12:00:00.000Z')],
  ['both clocks: hours just due, date a week over', { task: { intervalHours: 100, lastDoneHours: 0, intervalDays: 30, lastDoneAt: '2026-11-17T12:00:00.000Z' }, meter: 100 }],
  ['both clocks: hours well over, date far off', { task: { intervalHours: 100, lastDoneHours: 0, intervalDays: 365, lastDoneAt: '2026-12-01T12:00:00.000Z' }, meter: 110 }],
  ['put off after an inspection, and past the new hour', { task: { intervalHours: 100, lastDoneHours: 0, lastDoneAt: '2026-10-01T12:00:00.000Z', inspectedAt: '2026-11-01T12:00:00.000Z', inspectedHours: 100, deferUntilHours: 125 }, meter: 130 }],
  ['no interval at all', { task: {}, meter: 500 }],
];
const out = {
  about: 'What a printer-care task is called (lib/maintenance.js statusWord). `status` is the level and keeps deciding order, colour and counts; `word` is the badge and the notice. Written by scripts/write-maintenance-word-vectors.js.',
  now: NOW,
  cases: CASES.map(([name, { task, meter }]) => {
    const st = M.taskStatus(task, meter, NOW);
    return { name, task, meter, status: st.status, word: M.statusWord(st) };
  }),
};
const file = path.join(__dirname, '..', 'test', 'fixtures', 'maintenance-word-vectors.json');
fs.writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
