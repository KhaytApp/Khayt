'use strict';
/**
 * The picture a library group wears (D7 step 2, C2): lib/group-cover.js against the Mac's own answers
 * (test/fixtures/group-cover-vectors.json: leaf, covers and under from a harness running the Mac's
 * functions; pick from Shop.groupThumbnail).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const G = require('../lib/group-cover.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/group-cover-vectors.json'), 'utf8'));

test('leaf: a picture is named only as the Mac could have written it', () => {
  assert.ok(V.leaf.length > 200 && V.leaf.some((v) => v.leaf) && V.leaf.some((v) => !v.leaf));
  for (const v of V.leaf) assert.equal(G.leaf(v.rel), v.leaf, JSON.stringify(v.rel));
});

test('covers: the pictures chosen, by group path, malformed entries skipped', () => {
  for (const v of V.covers) assert.deepEqual(G.covers(v.settings), v.covers, JSON.stringify(v.settings));
});

test('kinds: collection only where the entry says so, else parts (the Mac\'s assumed kind)', () => {
  assert.ok(V.kinds.some((v) => v.kind === 'collection') && V.kinds.some((v) => v.kind === 'parts'));
  for (const v of V.kinds) assert.equal(G.kindOf(v.settings, v.path), v.kind, JSON.stringify(v));
});

test('under: a group and every level below it, and nothing that only starts the same', () => {
  for (const v of V.under) assert.equal(G.isUnder(v.group, v.folder), v.under, `${v.group} under ${v.folder}`);
});

for (const v of V.pick) {
  test(`pick: ${v.name}`, () => {
    const asked = [];
    const got = G.pick(v.path, v.cover, v.members, (rel) => { asked.push(rel); return v.here.includes(rel); });
    assert.deepEqual(got, v.expect);
    for (const rel of asked) assert.ok(rel.startsWith('group-pictures/') && !rel.slice(15).includes('/'), 'only a plain name in group-pictures/ is looked for');
  });
}

test('files: a new name for each picture, from the group\'s last level and the moment', () => {
  for (const v of V.files) assert.equal(G.filename(v.path, v.ms), v.name, JSON.stringify(v));
  assert.notEqual(G.filename('Kings', 1766000000000), G.filename('Kings', 1766000000001), 'a replaced picture is a different file');
  for (const v of V.files) assert.equal(G.leaf(G.FOLDER + '/' + v.name), v.name, 'every name written is one the reader takes');
});

for (const v of V.sets) {
  test(`sets: ${v.name}`, () => {
    const before = JSON.stringify(v.root);
    const r = G.setCover(v.root, v.path, v.cover);
    assert.equal(r.changed, v.changed);
    assert.deepEqual(JSON.parse(JSON.stringify(r.settings)), v.settings);
    assert.deepEqual(r.had, v.had);
    assert.equal(JSON.stringify(v.root), before, 'the book given is not changed');
    if (!r.changed) assert.equal(r.settings, v.root.settings || r.settings, 'unchanged: the book\'s own settings');
  });
}

for (const v of V.candidates) {
  test(`candidates: ${v.name}`, () => {
    assert.deepEqual(G.candidates(v.path, v.models, v.limit).map((m) => m.id), v.expect);
  });
}

test('a path key is read in either Unicode form', () => {
  const covers = G.covers({ libraryGroups: { 'Café': { cover: { model: 'PF-1' } } } });
  assert.deepEqual(covers['Café'], { model: 'PF-1' });
});
