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
  assert.deepEqual([...ids].sort(), ['a', 'b', 'z'], 'archived products count, as on the Mac');
});

test('a new id looks like the Mac\'s', () => {
  assert.match(S.newId(), /^LSS-[0-9a-f]{8}$/);
  assert.equal(S.newId('ABCDEF12-3456-7890-ABCD-EF1234567890'), 'LSS-abcdef12');
});

// ── Dec 2 review (Dev Hub): Mac search words, folding, names, catalogue ──

test('the Mac\'s search words: parsed as the Mac parses them', () => {
  const r = S.searchWords('bust tag:dragon group:"Saudi Kings"  وسم:تنين printer: by:«Ahmed K» 12');
  assert.equal(r.free, 'bust 12');
  assert.deepEqual(r.words.map((w) => [w.field, w.value, w.source]), [
    ['tag', 'dragon', 'tag:dragon'],
    ['group', 'Saudi Kings', 'group:"Saudi Kings"'],
    ['tag', 'تنين', 'وسم:تنين'],
    ['creator', 'Ahmed K', 'by:«Ahmed K»'],
  ]);
  // "printer:" with nothing after it is neither a word nor free text; an unknown field is free text.
  assert.deepEqual(S.searchWords('size:big').words, []);
  assert.equal(S.searchWords('size:big').free, 'size:big');
  assert.deepEqual(S.searchWords('ＴＡＧ：x').words.map((w) => w.field), ['tag']);
});

test('a Mac search with search words opens on its free words and says what it is not applying', () => {
  const mac = { text: 'tag:resin bust printer:U1', category: 'Busts' };
  const { bar, macOnly, words } = S.barOf(mac);
  assert.equal(bar.text, 'bust', 'the desktop searches the free words, not "tag:resin bust printer:u1"');
  assert.ok(macOnly.includes('words'));
  assert.deepEqual(words, ['tag:resin', 'printer:U1']);
  // Unchanged: written back exactly as the Mac wrote it (no "Update Search").
  assert.ok(S.sameQuery(S.queryOf(bar, mac), mac));
  assert.equal(S.queryOf(bar, mac).text, 'tag:resin bust printer:U1');
  // The free words changed: the search words stay, the new words follow.
  assert.equal(S.queryOf({ ...bar, text: 'dragon' }, mac).text, 'tag:resin printer:U1 dragon');
  assert.equal(S.queryOf({ ...bar, text: '' }, mac).text, 'tag:resin printer:U1');
  // Only search words: nothing for the desktop's box, and the note still shows.
  const only = S.barOf({ text: 'printer:U1' });
  assert.equal(only.bar.text, '');
  assert.deepEqual(only.macOnly, ['words']);
  // No search words: text is the desktop's, as before.
  assert.deepEqual(S.barOf({ text: 'dragon 2' }).macOnly, []);
});

test('folding: the shared cases the Mac is tested on too', () => {
  const ST = require('../lib/search-text.js');
  for (const [typed, folded] of FX.fold) assert.equal(ST.fold(typed), folded, typed);
  assert.ok(ST.contains('تمثال أحمد النصفي', 'احمد'));
  assert.ok(ST.contains('ORD-01002', '١٠٠٢'));
  assert.ok(ST.contains('anything', '  '));
});

test('names are cut at 60 characters as the Mac counts them, not code points', () => {
  const vowelled = 'تِمْثَالٌ '.repeat(8).trim(); // 8 words with harakat: 47 characters, 79 code points
  assert.ok(Array.from(vowelled).length > 60);
  assert.equal(S.clean(vowelled), vowelled, 'kept whole, as the Mac keeps it');
  // Reading the book never cuts a Mac-written name it would keep.
  assert.equal(S.all({ librarySavedSearches: [{ id: 'X', name: vowelled }] })[0].name, vowelled);
  const flags = '🇸🇦'.repeat(70);
  assert.equal(S.clean(flags), '🇸🇦'.repeat(60), 'a flag is one character');
});

test('"Sells in catalogue" is the Mac\'s rule: any part of any product, archived included', () => {
  const ids = S.catalogueFileIds([
    { parts: [{ printFileId: 'a' }] },
    { archived: true, parts: [{ printFileId: 'z' }] },
    { printFileId: 'top', parts: [] },
    { deletedAt: 5, parts: [{ printFileId: 'gone' }] },
    { parts: [{ printFileId: '' }, null] },
  ]);
  assert.deepEqual([...ids].sort(), ['a', 'z']);
});
