/**
 * lib/library-saved-searches.js: the Mac's LibrarySavedSearch rules, and the
 * shared fixture both apps must agree on (parity item 8B). The Mac half is
 * mac/KhaytCore/Tests/KhaytCoreTests/LibrarySavedSearchFixtureTests.swift.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/library-saved-searches.js');
const FX = require('./fixtures/library-saved-searches.json');

test('shared fixture: the desktop reads the Mac list and writes it back unchanged', () => {
  assert.deepEqual(S.encode(S.all({ librarySavedSearches: FX.macWritten })), FX.macWritten);
});

test('shared fixture: the five edits give exactly the list the Mac makes', () => {
  let l = S.all({ librarySavedSearches: FX.macWritten });
  l = S.replacing('LSS-a1b2c3d4', S.queryOf({ smart: 'readyAnywhere', ranges: { grams: { max: 80 } } }, l[0].query), l);
  l = S.renaming('LSS-0f9e8d7c', '  Quick   prints ', l);
  l = S.saving('Never printed busts', S.queryOf({ category: 'Busts', smart: 'neverPrinted', text: 'bust' }), l, 'LSS-deadbeef', '2026-12-01T10:00:00.000Z');
  l = S.duplicating('LSS-11223344', l, 'LSS-cafef00d', '2026-12-01T10:01:00.000Z', (n, i) => `${n} ${i}`);
  l = S.saving('busts 2', S.queryOf({ text: 'bust', fitsOn: 'M-2' }), l, 'LSS-unused00', '2026-12-01T10:02:00.000Z');
  assert.deepEqual(S.encode(l), FX.desktopWritten);
  // Each row is exactly the four Mac fields.
  for (const r of S.encode(l)) assert.deepEqual(Object.keys(r), ['id', 'name', 'query', 'createdAt']);
});

test('reading: junk dropped, first of a repeated id kept, names cleaned', () => {
  const got = S.all({ librarySavedSearches: [
    null, 'x', { id: '', name: 'a' }, { id: 'A', name: '   ' }, { id: 'B', name: 3 },
    { id: 'C', name: '  two \n  words ', query: 'nope' },
    { id: 'C', name: 'second C' },
    { id: 'D', name: 'x'.repeat(80), createdAt: 7 },
  ] });
  assert.deepEqual(got.map((s) => s.id), ['C', 'D']);
  assert.equal(got[0].name, 'two words');
  assert.deepEqual(got[0].query, {});
  assert.equal(got[1].name.length, 60);
  assert.equal(got[1].createdAt, '');
  assert.deepEqual(S.all({}), []);
  assert.deepEqual(S.all({ librarySavedSearches: {} }), []);
});

test('the list rules refuse what the Mac refuses', () => {
  const l = S.all({ librarySavedSearches: FX.macWritten });
  assert.equal(S.saving('   ', {}, l, 'LSS-1', ''), null);
  assert.equal(S.renaming('LSS-0f9e8d7c', 'busts', l), null, 'another search has it (case folded)');
  assert.equal(S.renaming('LSS-0f9e8d7c', ' ', l), null);
  assert.equal(S.renaming('nope', 'X', l), null);
  assert.ok(S.renaming('LSS-11223344', 'BUSTS', l), 'its own name in another case is fine');
  assert.equal(S.replacing('nope', {}, l), null);
  assert.equal(S.deleting('nope', l), null);
  assert.deepEqual(S.deleting('LSS-0f9e8d7c', l).map((s) => s.id), ['LSS-a1b2c3d4', 'LSS-11223344']);
  // A copy name already taken moves on to the next number.
  const two = S.duplicating('LSS-11223344', l, 'LSS-2', 'at', (n, i) => `${n} ${i}`);
  const three = S.duplicating('LSS-11223344', two, 'LSS-3', 'at', (n, i) => `${n} ${i}`);
  assert.deepEqual(three.map((s) => s.name), ['Ready for the market', 'Under 2 hours', 'Busts', 'Busts 3', 'Busts 2']);
});

test('the bar and a query: desktop keys set, Mac-only keys kept and listed', () => {
  const mac = FX.macWritten[0].query;
  const { bar, macOnly } = S.barOf(mac);
  assert.equal(bar.smart, 'readyAnywhere');
  assert.deepEqual(bar.ranges, { minutes: { max: 120 } });
  assert.deepEqual(macOnly.sort(), ['colours', 'creator']);
  assert.deepEqual(S.barOf(FX.macWritten[1].query).macOnly, ['fileTypes'], 'sort is an order, not a filter');
  // Writing the same bar back gives the same query.
  assert.ok(S.sameQuery(S.queryOf(bar, mac), mac));
  // Clearing the bar keeps only the Mac's own filters.
  assert.deepEqual(S.queryOf({}, mac), { colours: ['red', 'multi'], creator: 'Printables' });
  // Only Mac keys are written, and nothing empty.
  assert.deepEqual(S.queryOf({ text: '  ', tag: '', category: ' Busts ', unfiled: 'yes', smart: 'bogus', ranges: {} }), { category: 'Busts' });
  const busts = S.barOf(FX.macWritten[2].query).bar;
  assert.deepEqual([busts.category, busts.tag, busts.fitsOn, busts.unfiled, busts.archived, busts.smart], ['Busts', 'relief', 'M-1', true, true, 'neverPrinted']);
});

test('built-ins, in the Mac order, and who is in each', () => {
  assert.deepEqual(S.BUILT_INS.map((b) => b.flag), ['readyAnywhere', 'neverPrinted', 'noFigures', 'inCatalogue']);
  assert.equal(S.inBuiltIn('readyAnywhere', { readyAnywhere: true }), true);
  assert.equal(S.inBuiltIn('readyAnywhere', {}), false);
  assert.equal(S.inBuiltIn('neverPrinted', { printed: true }), false);
  assert.equal(S.inBuiltIn('neverPrinted', {}), true);
  assert.equal(S.inBuiltIn('noFigures', { hasFigures: true }), false);
  assert.equal(S.inBuiltIn('inCatalogue', { inCatalogue: true }), true);
  const ids = S.catalogueFileIds([{ parts: [{ printFileId: 'a' }, { printFileId: 'b' }] }, { archived: true, parts: [{ printFileId: 'z' }] }, null]);
  assert.deepEqual([...ids].sort(), ['a', 'b']);
});

test('a new id looks like the Mac\'s', () => {
  assert.match(S.newId(), /^LSS-[0-9a-f]{8}$/);
  assert.equal(S.newId('ABCDEF12-3456-7890-ABCD-EF1234567890'), 'LSS-abcdef12');
});
