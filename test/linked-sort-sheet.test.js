'use strict';
/**
 * The "Sort linked folders" sheet's figures, the cached assistant answers read back, and the
 * desktop's marker repair (D7 step 2 part C). "counts" and "cache" are the Mac's own answers
 * (Shop.sortCounts, SortCache.answers + LooseCache.answers); "repair" is the desktop's alone.
 * See test/fixtures/linked-sort-sheet-vectors.json.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const RG = require('../lib/linked-regroup.js');
const V = require('./fixtures/linked-sort-sheet-vectors.json');

const sortedKeys = (v) => Array.isArray(v) ? v.map(sortedKeys) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortedKeys(v[k])])) : v;
// Swift answers in the settings' spelling, the desktop in the walk's: one string either way.
const nfc = (v) => JSON.parse(JSON.stringify(sortedKeys(v)).normalize('NFC'));

test('the vectors are all there', () => {
  assert.ok(V.cache.length >= 100, 'cache cases');
  assert.ok(V.counts.length >= 100, 'counts cases');
  assert.ok(V.repair.length >= 10, 'repair cases');
  // Not vacuous: answers that change the filing, and every figure non-zero somewhere.
  assert.ok(V.cache.filter((c) => Object.keys(c.expect.roles).length).length > 20);
  assert.ok(V.cache.filter((c) => Object.keys(c.expect.loose).length).length > 5);
  for (const k of ['moved', 'renamed', 'tagged', 'kept', 'collections']) {
    assert.ok(V.counts.some((c) => c.expect[k] > 0), k + ' is non-zero in some case');
  }
});

for (const c of V.cache) {
  test(c.name, () => {
    const first = RG.plan({ models: c.models, images: c.images, births: c.births });
    assert.deepEqual(nfc(RG.cached(c.settings, first, { root: c.root, platform: 'mac' })), nfc(c.expect));
  });
}

for (const c of V.counts) {
  test(c.name, () => {
    const p = RG.plan({ models: c.models, images: c.images, births: c.births,
      answers: { roles: c.roles, names: c.names, loose: c.loose } });
    assert.deepEqual(RG.counts(c.book.printFiles, [{ plan: p, root: c.root, platform: 'mac' }]), c.expect);
  });
}

for (const c of V.repair) {
  test('repair: ' + c.name, () => {
    const before = JSON.parse(JSON.stringify(c.row));
    const r = RG.repair([c.row], c.roots, c.platform);
    assert.deepEqual(c.row, before, 'the book passed in is not changed');
    if (c.expect === null) {
      assert.deepEqual(r.repaired, []);
      assert.equal(r.rows[0], c.row, 'the same record, untouched');
    } else {
      assert.deepEqual(r.repaired, [c.row.id]);
      assert.deepEqual(r.rows[0], Object.assign({}, c.row, c.expect));
    }
  });
}

test('sortedPlan lays the cached answers over the heuristic, and is the plain plan without them', () => {
  const withAnswers = V.cache.find((c) => Object.keys(c.expect.roles).length || Object.keys(c.expect.names).length);
  const o = { models: withAnswers.models, images: withAnswers.images, births: withAnswers.births };
  const where = { root: withAnswers.root, platform: 'mac' };
  const first = RG.plan(o);
  const answers = RG.cached(withAnswers.settings, first, where);
  assert.deepEqual(RG.sortedPlan(o, withAnswers.settings, where).placed, RG.plan(Object.assign({}, o, { answers })).placed);
  assert.deepEqual(RG.sortedPlan(o, {}, where).placed, first.placed);
});

test('a repaired record is then the app\'s: Sort files it', () => {
  // Indexed by v4.15 (no marker) in a folder the old rule groups: the shop's until repaired.
  const models = ['Dragon/body.stl', 'Dragon/head.stl'];
  const root = '/linked/Root';
  const rows = models.map((m, i) => ({ id: 'r' + i, name: m.split('/')[1].replace('.stl', ''), externalPath: root + '/' + m, group: '', folder: '' }));
  const p = RG.plan({ models });
  assert.deepEqual(RG.changes(rows, p, { root, platform: 'mac' }), [], 'unmarked "" is the shop\'s');
  const fixed = RG.repair(rows, [root], 'mac').rows;
  const ch = RG.changes(fixed, p, { root, platform: 'mac' });
  assert.deepEqual(ch.map((c) => [c.id, c.group]), [['r0', 'Dragon'], ['r1', 'Dragon']]);
});

test('rows: one per print, merged by name across folders, Finder order, with the first picture', () => {
  const a = RG.plan({ models: ['Kit B/x.stl', 'Kit B/y.stl', 'Kit A/z.stl'], images: ['Kit B/b.jpg'] });
  const b = RG.plan({ models: ['Kit B/w.stl', 'Kit B/v.stl'] });
  const r = RG.rows([{ plan: a, root: '/one' }, { plan: b, root: '/two' }]);
  assert.deepEqual(r.map((x) => [x.name, x.models]), [['Kit A', 1], ['Kit B', 4]]);
  assert.deepEqual(r.find((x) => x.name === 'Kit B').picture, { root: '/one', rel: 'Kit B/b.jpg' });
});
