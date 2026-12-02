/**
 * Library ranges — the Mac's LibraryQuery.Ranges rules, case for case
 * (mac/KhaytCore/Tests/KhaytCoreTests/LibraryQueryTests.swift and
 * KhaytAppTests/LibrarySmartFolderTests.swift), so a range and a saved search
 * mean the same on the desktop as on the Mac.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/library-ranges.js');

test('an unknown figure never matches a range; open ends and reversed bounds behave', () => {
  const b = R.bound(60, 120);
  assert.ok(R.boundContains(b, 90) && !R.boundContains(b, 30) && !R.boundContains(b, 150));
  assert.ok(!R.boundContains(b, null), 'unknown is never inside a range');
  assert.ok(R.boundContains(R.bound(), null), 'no range at all asks nothing');
  assert.ok(R.boundContains(R.bound(120, 60), 90), 'typed the wrong way round');
  assert.ok(R.boundContains(R.bound(null, 10), 0));
});

test('date added: last N days counts back from today; between dates either way round; unknown never', () => {
  const last7 = { from: null, to: null, lastDays: 7 };
  assert.deepEqual(R.daysSpan(last7, '2026-12-01'), { from: '2026-11-25', to: '2026-12-01' });
  assert.ok(R.daysContains(last7, '2026-11-25', '2026-12-01') && !R.daysContains(last7, '2026-11-24', '2026-12-01'));
  assert.deepEqual(R.daysSpan({ from: '2026-12-10', to: '2026-12-01' }, '2026-12-31'), { from: '2026-12-01', to: '2026-12-10' });
  assert.ok(!R.daysContains(last7, null, '2026-12-01'));
  assert.equal(R.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(R.addDays('2028-03-01', -1), '2028-02-29', 'leap year');
});

test('matches: every set range must pass; activeCount counts the five', () => {
  const r = R.empty();
  r.minutes = R.bound(null, 120); r.grams = R.bound(null, 80); r.added = { from: null, to: null, lastDays: 30 };
  assert.equal(R.activeCount(r), 3);
  const today = '2026-12-01';
  assert.ok(R.matches(r, { minutes: 100, grams: 62, addedDay: '2026-11-20' }, today));
  assert.ok(!R.matches(r, { minutes: 100, grams: null, addedDay: '2026-11-20' }, today), 'grams unknown');
  assert.ok(!R.matches(r, { minutes: 100, grams: 62, addedDay: '2026-10-01' }, today));
  assert.ok(R.matches(R.empty(), {}, today), 'no ranges: everything');
});

test('unknownCount says how many a range leaves out only because the figure is not known', () => {
  const r = R.empty(); r.minutes = R.bound(null, 120);
  const figs = [{ minutes: 50 }, { minutes: null }, {}, { minutes: 500 }];
  assert.equal(R.unknownCount(r, 'minutes', figs), 2);
  assert.equal(R.unknownCount(r, 'grams', figs), 0, 'an inactive range leaves nothing out');
  r.added = { from: null, to: null, lastDays: 7 };
  assert.equal(R.unknownCount(r, 'added', [{ addedDay: '2026-11-30' }, {}]), 1);
});

test('the book shape is the Mac\'s: only what is set, read back leniently', () => {
  const r = R.empty(); r.grams = R.bound(null, 90); r.added = { from: '2026-02-03', to: null, lastDays: null };
  assert.deepEqual(R.toJson(r), { grams: { max: 90 }, added: { from: '2026-02-03' } });
  assert.deepEqual(R.toJson(R.empty()), {});
  const back = R.fromJson(R.toJson(r));
  assert.deepEqual(R.toJson(back), R.toJson(r), 'round trip');
  const last = R.empty(); last.added = { from: null, to: null, lastDays: 30 };
  assert.deepEqual(R.toJson(R.fromJson(R.toJson(last))), { added: { lastDays: 30 } });
  // Lenient: wrong types are off, unknown keys ignored, never a throw.
  const odd = R.fromJson({ grams: { max: '90' }, minutes: 'x', added: { from: 'yesterday', lastDays: -2 }, future: 1 });
  assert.equal(R.isActive(odd), false);
  assert.equal(R.isActive(R.fromJson([])), false);
});

test('a range figure: the Mac\'s RangeNumber.parse cases, in either language\'s digits', () => {
  const cases = [['1,000', 1000], ['1,000.5', 1000.5], ['1,000,000', 1e6], ['1,5', 1.5], ['0,125', 0.125], ['12.5', 12.5],
    ['١٬٠٠٠', 1000], ['١٫٥', 1.5], ['', null], ['abc', null], ['-3', null]];
  for (const [typed, want] of cases) assert.equal(R.parseNumber(typed), want, JSON.stringify(typed));
});

test('pricesByFile: a product made of ONE library model gives it its final price; first in catalogue order wins', () => {
  const products = [
    { id: 'p1', parts: [{ printFileId: 'a' }, { printFileId: 'a' }] },
    { id: 'p2', parts: [{ printFileId: 'a' }] },
    { id: 'p3', parts: [{ printFileId: 'b' }, { printFileId: 'c' }] },
    { id: 'p4', parts: [{ printFileId: 'd' }] },
    { id: 'p5', parts: [] },
  ];
  const finals = { p1: 85, p2: 99, p3: 40, p4: 0 };
  const m = R.pricesByFile(products, (p) => finals[p.id]);
  assert.equal(m.get('a'), 85);
  assert.ok(!m.has('b') && !m.has('c'), 'a product from two models prices neither');
  assert.ok(!m.has('d'), 'a zero price is no price');
});

test('figuresOf: sliced figures first, colour grams next, nothing guessed; times printed 0 when none', () => {
  const dayOf = (v) => (v ? '2026-11-20' : null);
  assert.deepEqual(R.figuresOf({ parsed: { printTimeMins: 100, filamentGrams: 62 }, timesPrinted: 3, createdAt: 1 }, { price: 85, dayOf }),
    { minutes: 100, grams: 62, price: 85, timesPrinted: 3, addedDay: '2026-11-20' });
  assert.equal(R.figuresOf({ colors: [{ grams: 10 }, { grams: 5.5 }] }, {}).grams, 15.5);
  const none = R.figuresOf({ geometryKey: '120:5000:20x20x20' }, {});
  assert.deepEqual([none.minutes, none.grams, none.price, none.addedDay], [null, null, null, null], 'a mesh alone is no figure on the desktop');
  assert.equal(none.timesPrinted, 0);
});
