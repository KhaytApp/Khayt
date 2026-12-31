'use strict';
/**
 * lib/linked-folders.js against the shared cases the Mac's LinkedFolderList.swift runs
 * (test/fixtures/linked-folders-vectors.json, parity item 7). The fixture is the Mac's: this
 * file reads it and never writes it. A written list is compared by value, not by key order
 * (the Mac's JSON writer never kept an object's key order).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const LF = require('../lib/linked-folders.js');
const V = require('./fixtures/linked-folders-vectors.json');

const SECTIONS = {
  unlinked: (c) => assert.deepEqual(LF.unlinked(c.records, c.folder, c.platform, c.cloud, c.hidden, c.still), c.want, c.name),
  hide: (c) => assert.deepEqual(LF.hide(c.list, c.more, c.computer), c.want, c.name),
  showAgain: (c) => assert.deepEqual(LF.showAgain(c.list, c.records, c.folder, c.platform, c.computer), c.want, c.name),
  hiddenHere: (c) => assert.deepEqual(LF.hiddenHere(c.list, c.computer), c.want, c.name),
  showAll: (c) => assert.deepEqual(LF.showAll(c.list, c.computer, c.some), c.want, c.name),
  under: (c) => assert.equal(LF.under(c.path, c.folder, c.platform), c.under),
  linkedHere: (c) => assert.equal(LF.linkedHere(c.path, c.linked, c.platform), c.here),
  notVault: (c) => {
    assert.equal(LF.refusedAsVault(c.folder, c.roots, c.platform), c.refused);
    assert.equal(LF.vaultRefusal(c.folder, c.roots, c.platform), c.why);
    assert.equal(c.why !== null, c.refused, 'a reason exactly when refused');
  },
  own: (c) => assert.deepEqual(LF.own(c.rows, c.computer, c.platform), c.paths),
  write: (c) => {
    const rows = structuredClone(c.rows);
    assert.deepEqual(LF.written(rows, c.computer, c.label, c.paths, c.platform), c.out);
    assert.deepEqual(rows, c.rows, 'the book\'s list is not changed in place');
  },
  // Turki's rule (b), Dec 15: one NAS linked on two computers is one set of models.
  sameModel: (c) => {
    assert.equal(LF.sameModel(c.a, c.b), c.same);
    assert.equal(LF.sameModel(c.b, c.a), c.same, 'either way round');
  },
  // #3394's guard, shared with the Mac (Dec 16): never a system or private folder, nor one around it.
  linkRefusal: (c) => assert.equal(LF.linkRefusal(c.forms, c.guard, c.platform), c.why),
  systemFolders: (c) => {
    const got = LF.systemFolders(c.platform, c.home, c.env);
    for (const [k, want] of Object.entries(c.contains)) for (const p of want) assert.ok(got[k].includes(p), `${k} holds ${p}`);
    for (const [k, never] of Object.entries(c.excludes)) for (const p of never) assert.ok(!got[k].includes(p), `${k} never ${p}`);
  },
  openableName: (c) => assert.equal(LF.openableName(c.path), c.ok),
};

test('every section of the shared file is one this side runs, and none is empty', () => {
  const sections = Object.keys(V).filter((k) => !k.startsWith('_'));
  assert.deepEqual(sections.filter((k) => !SECTIONS[k]), [], 'a section the desktop does not run yet');
  for (const k of Object.keys(SECTIONS)) assert.ok(Array.isArray(V[k]) && V[k].length > 0, k);
});

for (const [section, check] of Object.entries(SECTIONS)) {
  test(`linked-folders vectors: ${section}`, () => {
    for (const c of V[section]) {
      for (const p of c.platform !== undefined ? [c.platform] : [c.a.platform, c.b.platform]) {
        assert.ok(LF.PLATFORMS.includes(p), `${c.name}: platform ${p}`);
      }
      try { check(c); } catch (e) { e.message = `${c.name}: ${e.message}`; throw e; }
    }
  });
}

test('a PC never takes the Mac\'s plain strings as its own, and its writes keep them', () => {
  const rows = ['/Volumes/Old', { path: 'C:\\Prints', computer: 'pc-1', label: 'Workshop PC' }];
  assert.deepEqual(LF.own(rows, 'pc-1', 'win'), ['C:\\Prints']);
  assert.deepEqual(LF.written(rows, 'pc-1', 'Workshop PC', [], 'win'), ['/Volumes/Old']);
  assert.deepEqual(LF.written(rows, 'pc-1', 'Workshop PC', ['C:\\Prints', 'D:\\NAS'], 'win'),
    [...rows, { path: 'D:\\NAS', computer: 'pc-1', label: 'Workshop PC' }]);
});

test('a list that is not a list reads as empty and writes as this computer\'s alone', () => {
  for (const junk of [undefined, null, 'x', { path: '/a' }, 7]) {
    assert.deepEqual(LF.own(junk, 'pc-1', 'win'), []);
    assert.deepEqual(LF.written(junk, 'pc-1', '', ['C:\\P'], 'win'), [{ path: 'C:\\P', computer: 'pc-1' }]);
  }
});

test('a drive keeps its own separator: a bare `C:` (relative on Windows) is not the root of C', () => {
  assert.equal(LF.under('C:', 'C:\\', 'win'), false);
  assert.equal(LF.under('C:\\', 'C:\\\\', 'win'), true);
});

test('the platform of a Node process.platform', () => {
  assert.equal(LF.platformOf('win32'), 'win');
  assert.equal(LF.platformOf('darwin'), 'mac');
  assert.equal(LF.platformOf('linux'), 'linux');
});
