'use strict';
/**
 * test/fixtures/linked-sort-vectors.json through lib/print-sort.js,
 * lib/loose-sort.js and lib/linked-regroup.js: the desktop sorts a linked
 * folder into prints, and refiles the book's records, exactly as the Mac does
 * (D7 step 2, Dec 2026). Every expectation in the file is the Mac's own answer
 * on that input, so a case that fails here is the desktop disagreeing with the
 * Mac, never the reverse.
 *
 * Strings compare in NFC on both sides: Swift's `==` is canonical, so a name
 * the Mac writes as e + accent and the desktop as é is the same name.
 *
 * Below the vectors: what only the desktop has — a linked folder read on
 * Windows, case and separators folded the way `linked-folders.js` reads it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const PS = require('../lib/print-sort.js');
const LS = require('../lib/loose-sort.js');
const LR = require('../lib/linked-regroup.js');
const V = require('./fixtures/linked-sort-vectors.json');

const clone = (o) => JSON.parse(JSON.stringify(o));
const canon = (v) => (Array.isArray(v) ? v.map(canon)
  : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).map((k) => [k.normalize('NFC'), canon(v[k])])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)))
    : typeof v === 'string' ? v.normalize('NFC') : v);
const same = (got, want, msg) => assert.deepEqual(canon(got), canon(want), msg);
const sortedSet = (s) => [...s].sort(PS.text.scalarCompare);

function planOf(r) {
  return LR.plan({ models: r.models || [], images: r.images || [], births: r.births || {},
    answers: { roles: r.roles || {}, names: r.names || {}, loose: r.loose || {} } });
}

/** What the Mac's harness answers for each op, worked out by the desktop's modules. */
function run(r) {
  const t = () => PS.tree(r.models || [], r.images || []);
  switch (r.op) {
    case 'words': return PS.words(r.name || '');
    case 'core': return sortedSet(PS.core(r.name || ''));
    case 'strip': return PS.strip(r.name || '');
    case 'meaningful': return PS.meaningful(r.name || '');
    case 'display': return PS.display(r.name || '');
    case 'isWrapper': return PS.isWrapper(r.name || '');
    case 'isAssetName': return PS.isAssetName(r.name || '');
    case 'isFormatName': return PS.isFormatName(r.name || '', new Set(r.printCore || []));
    case 'isCollectionName': return PS.isCollectionName(r.name || '');
    case 'isPartName': return PS.isPartName(r.name || '', new Set(r.printCore || []));
    case 'isNumbered': return PS.isNumbered(r.name || '');
    case 'cleanName': return PS.cleanName(r.name || '', !!r.keepWrapping);
    case 'fit': return PS.fit(r.name || '');
    case 'assistantName': return PS.assistantName(r.name || '');
    case 'modelPictures': return PS.modelPictures(t(), r.print, r.models || []);
    case 'isDistinctive': return LS.isDistinctive(r.tokens || []);
    case 'order': return LS.order(r.rels || [], r.births || {});
    case 'read': { const x = LS.read(r.file || ''); return x ? { tokens: x.tokens, text: x.text } : null; }
    case 'tokens': return LS.tokenize(r.text || '').map((x) => x[0]);
    case 'stripped': return LS.stripped(r.file || '');
    case 'loose': return LS.sort(r.models || [], r.images || [], r.births || {}, r.assistant || {});
    case 'plan': {
      const p = planOf(r);
      return { roles: p.roles, placed: p.placed, loose: p.loose, looseSingles: p.looseSingles,
        looseOwn: p.looseOwn, looseUnattached: p.looseUnattached, suggestions: p.suggestions,
        pictures: Object.fromEntries(LR.prints(p).map((k) => [k, LR.picturesOfPrint(p, k)])),
        groups: Object.fromEntries(LR.prints(p).map((k) => [k, LR.groupOfPrint(p, k)])) };
    }
    default: throw new Error('no such op in the vectors: ' + r.op);
  }
}

function regroup(r, platform = 'mac') {
  if (r.op === 'apply') return LR.apply(clone(r.changes || []), clone(r.book || {}));
  if (r.op === 'sharedGroup') return LR.sharedGroup(new Set(r.paths || []));
  const book = clone(r.book || {});
  const changes = LR.changes(Array.isArray(book.printFiles) ? book.printFiles : [], planOf(r),
    { root: r.root || '/linked/Root', platform });
  LR.apply(changes, book);
  return { changes, book };
}

test('the vectors are the Mac\'s, and there are enough of them to mean something', () => {
  assert.ok(V.sort.length >= 400, String(V.sort.length));
  assert.ok(V.regroup.length >= 80, String(V.regroup.length));
  assert.ok(V.settle.length >= 25, String(V.settle.length));
  assert.ok(V.sort.filter((c) => /^Mac test:/.test(c.from)).length >= 50, 'the Mac tests\' own inputs are in');
  for (const op of ['plan', 'loose', 'cleanName', 'read', 'isDistinctive', 'order', 'fit']) {
    assert.ok(V.sort.some((c) => c.op === op), op);
  }
  // The markers, both ways: books the Mac wrote, read back by the desktop.
  assert.ok(V.regroup.some((c) => /^markers:/.test(c.name)));
  assert.ok(V.settle.some((c) => /^markers:/.test(c.name)));
});

test('sort: every case answers as the Mac does', () => {
  const bad = [];
  V.sort.forEach((c, i) => {
    let got;
    try { got = run(c); } catch (e) { bad.push(`#${i} ${c.op} threw ${e.message}`); return; }
    if (JSON.stringify(canon(got)) !== JSON.stringify(canon(c.expect))) {
      bad.push(`#${i} ${c.op} (${c.from}) ${JSON.stringify(c.name || c.file || c.models || '').slice(0, 120)}`);
    }
  });
  assert.deepEqual(bad, []);
});

for (const c of V.regroup) {
  test('regroup: ' + c.name, () => same(regroup(c), c.expect));
}

for (const c of V.settle) {
  test('settle: ' + c.name, () => {
    const r = regroup(c);
    assert.deepEqual(r.changes, [], 'the desktop moves nothing the Mac already filed');
    same(r.book, c.book, 'and writes nothing');
  });
}

test('settle, the other way: a book the desktop wrote, refiled again, moves nothing', () => {
  for (const c of V.regroup.filter((x) => x.op === 'regroup')) {
    const once = regroup(c);
    const twice = regroup(Object.assign({}, c, { book: once.book }));
    assert.deepEqual(twice.changes, [], c.name);
  }
});

// ── Windows: the same folder, read with backslashes, a drive letter, a UNC share, and other case ──

// `base` is the folder the linked one sits in; the linked folder keeps its own name, which the
// first rule wrote into the groups it gave ("Auto_Copied_Shared (1)/…").
const asWin = (base, c) => {
  const root = base + '\\' + (c.root || '/linked/Root').split('/').pop();
  const book = clone(c.book);
  for (const o of book.printFiles || []) {
    if (typeof o.externalPath !== 'string') continue;
    const at = c.root || '/linked/Root';
    if (o.externalPath.startsWith(at + '/')) o.externalPath = root + '\\' + o.externalPath.slice(at.length + 1).replace(/\//g, '\\');
  }
  return Object.assign({}, c, { root, book });
};
const winPaths = (book, c) => {
  const out = clone(book);
  (out.printFiles || []).forEach((o, i) => {
    if (o && 'externalPath' in o) o.externalPath = c.book.printFiles[i].externalPath;
  });
  return out;
};

for (const root of ['C:\\Users\\x\\Google Drive', '\\\\nas\\prints']) {
  test('Windows (' + (root.startsWith('\\\\') ? 'a UNC share' : 'a drive letter') + '): the same changes as the Mac\'s, every case', () => {
    let n = 0;
    for (const c of V.regroup.filter((x) => x.op === 'regroup' && !/outside|starts like/.test(x.name))) {
      const w = asWin(root, c);
      const r = regroup(w, 'win');
      same(r.changes, c.expect.changes, c.name);
      same(winPaths(r.book, c), c.expect.book, c.name);
      n += 1;
    }
    assert.ok(n >= 60, String(n));
  });
}

test('Windows reads its paths without case: a record spelled in other case is the same file', () => {
  const c = V.regroup.find((x) => /refile moves only what the app filed/.test(x.name));
  const w = asWin('C:\\Drive', c);
  for (const o of w.book.printFiles) o.externalPath = o.externalPath.toUpperCase();
  same(regroup(w, 'win').changes, c.expect.changes);
  // On a Mac the walk's own spelling is the only one: no record matches, nothing moves.
  const m = Object.assign({}, c, { book: clone(c.book) });
  for (const o of m.book.printFiles) o.externalPath = o.externalPath.replace('/STLs/', '/stls/');
  assert.deepEqual(regroup(m).changes.filter((x) => x.id === 'a'), []);
});

test('a record under a sibling whose name only starts like the linked folder is not in it, on Windows too', () => {
  const c = V.regroup.find((x) => /starts like/.test(x.name));
  assert.deepEqual(c.expect.changes, []);
  const w = clone(c);
  w.root = 'C:\\Drive\\Root';
  for (const o of w.book.printFiles) o.externalPath = 'C:\\Drive\\Rootx\\' + o.name + '.stl';
  assert.deepEqual(regroup(w, 'win').changes, []);
});
