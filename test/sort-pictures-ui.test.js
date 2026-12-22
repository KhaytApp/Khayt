'use strict';
/**
 * The prints' pictures after "Sort linked folders" (D7 step 2, C2c): renderer/linked-folders-ui.js
 * sortPictures, the Mac's Shop.fetchPrintPictures, driven with a fake hub. The decisions are
 * lib/print-photos.js (held to the Mac's own code in test/print-photos.test.js); this holds what the
 * screen does with them: what it reads, what main is asked to write, what goes into the book, what
 * is never overwritten, and that nothing is ever deleted.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

require('../lib/html-tag.js');
require('../lib/linked-folders.js');
require('../lib/linked-regroup.js');
require('../lib/group-cover.js');
require('../lib/print-photos.js');

const ME = { id: 'mac-aaaaaaaaaaaaaaaa', label: 'Studio Mac', platform: 'mac' };
const ROOT = '/Users/shop/Prints';
const MB = 1024 * 1024;
const WALK = {
  ok: true, platform: 'mac', stopped: false,
  folders: [{
    root: ROOT,
    models: ['Dragon/body.stl', 'Dragon/head.stl', 'Vase/vase.stl', 'cup.stl', 'Bare/bare.stl'],
    images: ['Dragon/Images/render.jpg', 'Dragon/head.jpg', 'Vase/vase.png', 'cup.jpg'],
    births: {},
    sizes: { 'Dragon/Images/render.jpg': 1000, 'Dragon/head.jpg': 2000, 'Vase/vase.png': 3000, 'cup.jpg': 4000 },
  }],
};
const rec = (id, rel, o = {}) => Object.assign({ id, name: id, externalPath: ROOT + '/' + rel, group: '' }, o);
const RECORDS = () => [
  rec('PF-body', 'Dragon/body.stl', { group: 'Dragon' }),
  rec('PF-head', 'Dragon/head.stl', { group: 'Dragon' }),
  rec('PF-vase', 'Vase/vase.stl'),
  rec('PF-cup', 'cup.stl', { userPhotoRemoved: true }),
  rec('PF-bare', 'Bare/bare.stl', { group: 'Bare' }),
];

function world(o = {}) {
  const calls = { reads: [], writes: [], encodes: [], saves: 0, renders: 0, deletes: 0 };
  globalThis.t = (k, v) => (v ? `${k}${JSON.stringify(v)}` : k);
  globalThis.settings = Object.assign({ printLibrary: { linked: [{ path: ROOT, computer: ME.id, label: ME.label }] } }, o.settings || {});
  globalThis.printFiles = o.records || RECORDS();
  globalThis.saveAll = () => { calls.saves++; };
  globalThis.renderPrintFiles = () => { calls.renders++; };
  // The decoder stands in for the canvas: it says which file, at what size and quality.
  globalThis.KhaytPrintFiles = {
    pictureJpeg: async (blob, side, quality) => {
      const file = Buffer.from(await blob.arrayBuffer()).toString();
      calls.encodes.push([file, side, quality]);
      return o.undecodable && o.undecodable.includes(file) ? null : new Uint8Array(Buffer.from(`jpeg:${file}@${side}`));
    },
  };
  let n = 0;
  globalThis.window = { hubAPI: {
    linkedState: async () => ({ computer: ME, here: [ROOT], located: {} }),
    linkedSortWalk: async () => WALK,
    onLinkedScanProgress: () => () => {},
    printLibLoadImage: async (file) => { calls.reads.push(file); return 'data:image/jpeg;base64,' + Buffer.from(file).toString('base64'); },
    printLibGroupPictureWrite: async (req) => {
      calls.writes.push({ path: req.path, bytes: Buffer.from(req.bytes).toString() });
      if (o.onWrite) o.onWrite(req);
      if (o.writeFails) return { ok: false, reason: 'no-library' };
      return { ok: true, rel: `group-pictures/${req.path}-${++n}.jpg` };
    },
    printLibDelete: async () => { calls.deletes++; },
  } };
  delete require.cache[require.resolve('../renderer/linked-folders-ui.js')];
  const UI = require('../renderer/linked-folders-ui.js');
  return { UI, calls };
}

async function run(w) {
  await w.UI.refresh();
  const preview = w.UI.sortPreview(WALK, { printFiles: globalThis.printFiles, settings: globalThis.settings });
  return w.UI.sortPictures(preview);
}
const photoOf = (id) => globalThis.printFiles.find((r) => r.id === id).userPhoto;

test('a group wears its print\'s best picture, written by main; a print of one model and a model of its picture\'s name wear theirs as photos', async () => {
  const w = world();
  const put = await run(w);
  assert.equal(put, 3, 'the Dragon group, the Dragon head, the vase');
  assert.deepEqual(w.calls.writes, [{ path: 'Dragon', bytes: `jpeg:${ROOT}/Dragon/Images/render.jpg@600` }], 'the group\'s picture: the best one, at 600 px, written by main');
  assert.deepEqual(w.calls.encodes.map((e) => [e[0].slice(ROOT.length + 1), e[1], e[2]]), [
    ['Dragon/Images/render.jpg', 600, 0.85],
    ['Dragon/head.jpg', 480, 0.82],
    ['Vase/vase.png', 480, 0.82],
  ], 'the Mac\'s two sizes: a group picture and a model\'s photo');
  assert.deepEqual(globalThis.settings.libraryGroups, { Dragon: { cover: { image: 'group-pictures/Dragon-1.jpg' } } });
  assert.equal(photoOf('PF-head'), 'data:image/jpeg;base64,' + Buffer.from(`jpeg:${ROOT}/Dragon/head.jpg@480`).toString('base64'));
  assert.equal(photoOf('PF-vase'), 'data:image/jpeg;base64,' + Buffer.from(`jpeg:${ROOT}/Vase/vase.png@480`).toString('base64'));
  assert.equal(photoOf('PF-body'), undefined, 'no picture of its own name');
  assert.equal(photoOf('PF-cup'), undefined, 'a photo the shop took off stays off');
  assert.ok(globalThis.printFiles.find((r) => r.id === 'PF-vase').updatedAt > 0, 'stamped, so sync carries it');
  assert.deepEqual(globalThis.settings.printLibrary.printPhotos, [ROOT + '/Dragon', ROOT + '/Vase', ROOT + '/cup.stl#photo'],
    'settled, so remembered; the print with no picture is not');
  assert.deepEqual(globalThis.settings.printLibrary.linked, [{ path: ROOT, computer: ME.id, label: ME.label }], 'the rest of printLibrary kept');
  assert.equal(w.calls.saves, 1, 'one save');
  assert.equal(w.calls.deletes, 0);
});

test('looked at once: the next sort reads nothing and writes nothing', async () => {
  const w = world();
  await run(w);
  const reads = w.calls.reads.length;
  assert.equal(await run(w), 0);
  assert.equal(w.calls.reads.length, reads);
  assert.equal(w.calls.writes.length, 1);
  assert.equal(w.calls.saves, 1);
});

test('a group the shop gave a picture while this one was read keeps the shop\'s; the written file stays (nothing deleted), and the print is settled', async () => {
  const w = world({ onWrite: () => { globalThis.settings.libraryGroups = { Dragon: { cover: { model: 'PF-body' } } }; } });
  const put = await run(w);
  assert.equal(put, 2, 'the two photos only');
  assert.deepEqual(globalThis.settings.libraryGroups, { Dragon: { cover: { model: 'PF-body' } } });
  assert.equal(w.calls.deletes, 0);
  assert.ok(globalThis.settings.printLibrary.printPhotos.includes(ROOT + '/Dragon'));
});

test('a group nobody is filed in by the write: no picture on, the print not remembered, the file left', async () => {
  const w = world({ onWrite: () => { for (const r of globalThis.printFiles) if (r.group === 'Dragon') r.group = 'Elsewhere'; } });
  await run(w);
  assert.equal(globalThis.settings.libraryGroups, undefined);
  assert.ok(!globalThis.settings.printLibrary.printPhotos.includes(ROOT + '/Dragon'), 'tried again next time');
  assert.equal(w.calls.deletes, 0);
});

test('main refusing the write: nothing named, the print tried again next time', async () => {
  const w = world({ writeFails: true });
  const put = await run(w);
  assert.equal(put, 2);
  assert.equal(globalThis.settings.libraryGroups, undefined);
  assert.ok(!globalThis.settings.printLibrary.printPhotos.includes(ROOT + '/Dragon'));
});

test('never over what a record has: a photo already there, or a group that wears one already', async () => {
  const records = RECORDS();
  records[1].userPhoto = 'data:image/jpeg;base64,b3du';
  const w = world({ records, settings: { libraryGroups: { Dragon: { cover: { image: 'group-pictures/mine.jpg' } } } } });
  const put = await run(w);
  assert.equal(put, 1, 'the vase only');
  assert.deepEqual(w.calls.writes, []);
  assert.equal(photoOf('PF-head'), 'data:image/jpeg;base64,b3du');
  assert.ok(!w.calls.reads.some((f) => /Dragon/.test(f)), 'not even read');
  assert.deepEqual(globalThis.settings.libraryGroups, { Dragon: { cover: { image: 'group-pictures/mine.jpg' } } });
});

test('a picture over 8 MB, of a kind this computer does not read, or of unknown size is never read', async () => {
  const walk = JSON.parse(JSON.stringify(WALK));
  const f = walk.folders[0];
  f.images = ['Dragon/Images/render.heic', 'Dragon/big.jpg', 'Vase/vase.png'];
  f.sizes = { 'Dragon/Images/render.heic': 10, 'Dragon/big.jpg': 8 * MB + 1 };
  const w = world();
  await w.UI.refresh();
  const put = await w.UI.sortPictures(w.UI.sortPreview(walk, { printFiles: globalThis.printFiles, settings: globalThis.settings }));
  assert.equal(put, 0);
  assert.deepEqual(w.calls.reads, []);
  assert.equal(globalThis.settings.printLibrary.printPhotos, undefined, 'the too-big and the unknown are tried again: nothing remembered');
  assert.equal(w.calls.saves, 0, 'nothing to write');
});

test('a picture the decoder cannot read: no photo, and nothing else spoiled', async () => {
  const w = world({ undecodable: [ROOT + '/Vase/vase.png'] });
  const put = await run(w);
  assert.equal(put, 2);
  assert.equal(photoOf('PF-vase'), undefined);
});

test('judged again at the write: a photo the shop put on while the pictures were read stays', async () => {
  const w = world({ onWrite: () => { globalThis.printFiles.find((r) => r.id === 'PF-vase').userPhoto = 'data:image/jpeg;base64,c2hvcA=='; } });
  const put = await run(w);
  assert.equal(put, 2, 'the group and the head');
  assert.equal(photoOf('PF-vase'), 'data:image/jpeg;base64,c2hvcA==');
});

test('nothing went on and nothing settled: the book is not written', async () => {
  const records = RECORDS().filter((r) => /^PF-(body|head)$/.test(r.id));
  records[1].userPhoto = 'data:image/jpeg;base64,b3du';
  const w = world({ records, writeFails: true });
  assert.equal(await run(w), 0);
  assert.equal(w.calls.writes.length, 1, 'tried');
  assert.equal(w.calls.saves, 0);
  assert.equal(globalThis.settings.printLibrary.printPhotos, undefined);
});

test('a role that may not edit the library: nothing read, nothing written', async () => {
  const w = world();
  globalThis.operatorCan = (area, what) => !(area === 'inventory' && what === 'edit');
  try {
    assert.equal(await run(w), 0);
    assert.deepEqual([w.calls.reads, w.calls.writes, w.calls.saves], [[], [], 0]);
  } finally { delete globalThis.operatorCan; }
});

test('after Apply, the Mac\'s lines: refiled (unless only pictures went on), then the pictures', () => {
  const { UI } = world();
  // counted() asks for the plural form first (plib.sort_done_other here); the line is the same either way.
  assert.equal(UI.sortDoneLine(3, 0), UI.counted('plib.sort_done', 3));
  assert.equal(UI.sortDoneLine(0, 0), UI.counted('plib.sort_done', 0), 'nothing at all: still says what was sorted');
  assert.equal(UI.sortDoneLine(2, 5), UI.counted('plib.sort_done', 2) + ' plib.sort_pictures_added{"n":"5"}');
  assert.equal(UI.sortDoneLine(0, 4), 'plib.sort_pictures_added{"n":"4"}', 'only pictures: not "sorted: 0"');
});

test('wiring: Apply runs the pictures after the refile, busy while it does; the rule loads in both entry points', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'linked-folders-ui.js'), 'utf8');
  const at = src.indexOf('const n = applySort(preview);');
  const save = src.slice(src.lastIndexOf('async onSave()', at), src.indexOf('return true;', at));
  assert.match(save, /const n = applySort\(preview\);[\s\S]*sortBusy = true;[\s\S]*await sortPictures\(preview\)[\s\S]*finally \{ sortBusy = false; \}[\s\S]*sortedLine = sortDoneLine\(n, pictures\);/);
  for (const page of ['index.html', 'bedready.html']) {
    const h = fs.readFileSync(path.join(__dirname, '..', 'renderer', page), 'utf8');
    const at = (s) => h.indexOf(`<script src="${s}"></script>`);
    assert.ok(at('../lib/print-photos.js') > at('../lib/group-cover.js') && at('../lib/group-cover.js') > at('../lib/linked-regroup.js'), page);
    assert.ok(at('../lib/print-photos.js') < at('linked-folders-ui.js') || at('linked-folders-ui.js') < at('printfiles.js'), page);
  }
  const pass = src.slice(src.indexOf('async function sortPictures'), src.indexOf('function sortDoneLine'));
  assert.ok(!/printLibDelete|Remove\w*\(|\bunlink|\.delete\w*\(|\bdelete /.test(pass), 'the pass deletes nothing');
});
