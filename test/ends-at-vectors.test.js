/**
 * The Mac's finish-clock vectors (test/fixtures/ends-at-vectors.json, written with the
 * Mac's EndsAt, #3260) replayed through the desktop's lib/ends-at.js: every case's day,
 * local end and estimate, and every phrase, in the words the desktop's own locale files
 * hold. The weekday and date cases carry no phrase (their names are ICU's).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const E = require('../lib/ends-at.js');
const { localeTagFor } = require('../lib/print-date.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'ends-at-vectors.json'), 'utf8'));

function words(lang) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', lang + '.js'), 'utf8');
  const get = (k) => JSON.parse('"' + new RegExp('"' + k.replace('.', '\\.') + '": "((?:[^"\\\\]|\\\\.)*)"').exec(src)[1] + '"');
  return { endsAt: get('mach.ends_at'), endsTomorrow: get('mach.ends_tomorrow') };
}

test('the vectors are the Mac\'s: 13 cases, 30 phrases, in Riyadh', () => {
  assert.equal(V.zone, 'Asia/Riyadh');
  assert.equal(V.cases.length, 13);
  assert.equal(V.cases.reduce((n, c) => n + Object.keys(c.text || {}).length, 0), 30);
});

for (const c of V.cases) {
  test(`vector: ${c.name}`, () => {
    const base = { nowMs: Date.parse(c.now), timeRemaining: c.left, paused: c.paused, approx: c.estimate, timeZone: V.zone };
    const r = E.endsAt({ ...base, localeTag: 'en-US', hourCycle: 'h12', words: words('en') });
    if (c.out === null) { assert.equal(r, null); return; }
    assert.deepEqual({ day: r.day, local: r.local, approx: r.approx }, c.out);
    for (const [key, want] of Object.entries(c.text || {})) {
      const [lang, digits, cycle] = key.split('-');
      const got = E.endsAt({ ...base, localeTag: localeTagFor(lang), digits, hourCycle: cycle, words: words(lang) });
      assert.equal(got.text, want, key);
    }
  });
}
