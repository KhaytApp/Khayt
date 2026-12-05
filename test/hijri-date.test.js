'use strict';

// lib/hijri-date.js — the Umm al-Qura date an invoice prints beside its issue
// date. Shared by the desktop (renderer/app-helpers.js hijriDate) and the Mac's
// invoice engine, which printed nothing for it until Dec 3.

const test = require('node:test');
const assert = require('node:assert/strict');
const { format } = require('../lib/hijri-date.js');

test('a Gregorian day becomes its Umm al-Qura date, year/month/day', () => {
  // 2 July 2026 is 17 Muharram 1448.
  assert.equal(format('2026-07-02'), '1448/01/17');
  assert.equal(format('2026-07-02', 'short'), '1448/01/17');
});

test('a calendar day is the same day in every time zone (the test file runs under several TZs in CI)', () => {
  // Each zone in a child process: TZ is read once, at start-up.
  const { execFileSync } = require('node:child_process');
  const script = "const { format } = require(process.argv[1]); process.stdout.write(JSON.stringify([format('2026-07-02'), format('2026-07-02', 'long'), format('2026-12-31'), format('2026-01-01')]))";
  const answers = new Set();
  for (const tz of ['America/Los_Angeles', 'Pacific/Kiritimati', 'Asia/Riyadh', 'UTC', 'Pacific/Pago_Pago']) {
    const out = execFileSync(process.execPath, ['-e', script, require.resolve('../lib/hijri-date.js')],
      { env: { ...process.env, TZ: tz } }).toString();
    const [short] = JSON.parse(out);
    assert.equal(short, '1448/01/17', `in ${tz}`);
    answers.add(out);
  }
  assert.equal(answers.size, 1, 'every zone prints every day the same way');
});

test('the long form names the month in Arabic', () => {
  assert.match(format('2026-07-02', 'long'), /محرم/);
  assert.match(format('2026-07-02', 'long'), /1448/);
});

test('no date, or an unreadable one, is empty — never "Invalid Date"', () => {
  for (const bad of ['', null, undefined, 'not a date']) {
    assert.equal(format(bad), '', `format(${JSON.stringify(bad)})`);
  }
});

test('the desktop helper answers with the shared rule', () => {
  const { hijriDate } = require('../renderer/app-helpers.js');
  assert.equal(hijriDate('2026-07-02'), format('2026-07-02'));
  assert.equal(hijriDate('2026-07-02', 'long'), format('2026-07-02', 'long'));
});
