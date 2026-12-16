'use strict';
/**
 * Item 7 PR 2: the linked folders card, the scan and the tile (renderer/linked-folders-ui.js), driven
 * with a fake hub. The rules it leans on (lib/linked-folders.js) and main's checks
 * (lib/main/linked-folders.js) have their own suites; this one holds what the screen does with them:
 * whose entry gets which buttons, what a link writes into the book, what a scan adds, what an unlink
 * takes away (records only, never a file), and where a linked model is opened from.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

require('../lib/html-tag.js');
require('../lib/linked-folders.js');

const ME = { id: 'pc-aaaaaaaaaaaaaaaa', label: 'Workshop PC', platform: 'win' };
const OTHER = { path: '/Volumes/NAS/prints', computer: 'mac-bbbbbbbbbbbbbbbb', label: 'Studio Mac' };

function world(o = {}) {
  const calls = { forget: [], scan: [], saves: 0 };
  globalThis.t = (k, v) => (v ? `${k}${JSON.stringify(v)}` : k);
  globalThis.settings = { printLibrary: { linked: JSON.parse(JSON.stringify(o.linked || [])) } };
  globalThis.printFiles = JSON.parse(JSON.stringify(o.records || []));
  globalThis.saveAll = () => { calls.saves++; };
  globalThis.renderPrintFiles = () => {};
  let n = 0;
  globalThis.uid = (p) => `${p}-${++n}`;
  globalThis.window = { hubAPI: {
    linkedState: async () => ({ computer: ME, here: o.here || [], located: o.located || {} }),
    linkedPick: async () => o.pick,
    linkedForget: async (f) => { calls.forget.push(f); return true; },
    linkedScan: async (opts) => { calls.scan.push(opts); return o.scan || { ok: true, stopped: false, folders: [], found: [], same: 0 }; },
    linkedScanStop: async () => true,
    onLinkedScanProgress: () => () => {},
  } };
  delete require.cache[require.resolve('../renderer/linked-folders-ui.js')];
  const UI = require('../renderer/linked-folders-ui.js');
  return { UI, calls };
}

test('the card: this computer\'s confirmed folder has its buttons, an unconfirmed one asks to confirm, another computer\'s is read-only', async () => {
  const { UI } = world({
    linked: [{ path: 'D:\\Prints', computer: ME.id, label: ME.label }, { path: '\\\\NAS\\old', computer: ME.id, label: ME.label }, OTHER],
    here: ['D:\\Prints'],
    records: [{ id: 'PF1', externalPath: 'D:\\Prints\\a.stl' }, { id: 'PF2', externalPath: 'D:\\Prints\\b\\c.3mf' }],
  });
  await UI.refresh();
  const h = String(UI.cardHtml());
  const rowOf = (p) => h.slice(h.indexOf(p), h.indexOf('</div>\n    </div>', h.indexOf(p)));
  assert.match(rowOf('D:\\Prints'), /data-lf="rescan"/);
  assert.match(rowOf('D:\\Prints'), /data-lf="unlink"/);
  assert.match(h, /plib\.linked_models\{&quot;n&quot;:&quot;2&quot;\}/, 'two models counted under it');
  assert.match(rowOf('\\\\NAS\\old'), /data-lf="confirm"/);
  assert.doesNotMatch(rowOf('\\\\NAS\\old'), /data-lf="rescan"/, 'nothing is read from a folder not confirmed here');
  const other = h.slice(h.indexOf('lf-row is-other'));
  assert.doesNotMatch(other.slice(0, other.indexOf('lf-link')), /data-lf=/, 'another computer\'s entry has no buttons');
  assert.match(other, /plib\.linked_another/);
  assert.match(other, /Studio Mac/);
  assert.match(h, /<div class="lf-path" dir="ltr"><bdi>D:\\Prints<\/bdi><\/div>/, 'a path is its own LTR line');
});

test('a path is text, never markup', async () => {
  const { UI } = world({ linked: [{ path: 'D:\\<img src=x onerror=1>', computer: ME.id }], here: [] });
  await UI.refresh();
  const h = String(UI.cardHtml());
  assert.ok(!h.includes('<img'), 'escaped');
  assert.ok(h.includes('&lt;img'));
});

test('linking: the book gets this computer\'s entry, other entries stay as they were, and the new folder is looked through', async () => {
  const { UI, calls } = world({ linked: [OTHER, '/Users/me/Old'], pick: { ok: true, path: 'E:\\', computer: ME.id, label: ME.label } });
  await UI.refresh();
  await UI.link();
  assert.deepEqual(globalThis.settings.printLibrary.linked, [OTHER, '/Users/me/Old', { path: 'E:\\', computer: ME.id, label: ME.label }]);
  assert.deepEqual(calls.scan, [{ only: ['E:\\'] }]);
  assert.ok(calls.saves >= 1);
});

test('linking refused: the book is not touched, and the refusal is in its own words', async () => {
  for (const [reason, key] of [['inside', 'plib.linked_not_vault'], ['around', 'plib.linked_holds_library'], ['system', 'plib.linked_system'],
    ['already', 'plib.linked_already'], ['unreadable', 'plib.linked_unreadable']]) {
    const { UI, calls } = world({ linked: [OTHER], pick: { ok: false, reason } });
    await UI.refresh();
    await UI.link();
    assert.deepEqual(globalThis.settings.printLibrary.linked, [OTHER], reason);
    assert.equal(calls.scan.length, 0, reason);
    const h = String(UI.cardHtml());
    assert.match(h, new RegExp(`lf-note is-bad[^>]*>${key.replace('.', '\\.')}`), reason);
  }
  const { UI, calls } = world({ linked: [OTHER], pick: null });
  await UI.link();
  assert.equal(calls.scan.length, 0, 'cancelled: nothing');
});

test('a scan adds a record for each new model, in the Mac\'s shape, read where it is', async () => {
  const found = [
    { folder: 'E:\\', path: 'E:\\bins\\gridfinity-2x3.3mf', rel: 'bins/gridfinity-2x3.3mf', name: 'gridfinity-2x3.3mf', size: 1234, mtimeMs: 1, contentHash: 'h1' },
    { folder: 'E:\\', path: 'E:\\clip.stl', rel: 'clip.stl', name: 'clip.stl', size: 99, mtimeMs: 1, contentHash: 'h2' },
  ];
  const { UI } = world({ linked: [{ path: 'E:\\', computer: ME.id }], here: ['E:\\'], scan: { ok: true, stopped: false, folders: ['E:\\'], found, same: 3 } });
  await UI.refresh();
  await UI.scan(['E:\\']);
  const recs = globalThis.printFiles;
  assert.equal(recs.length, 2);
  const g = recs.find((r) => r.originalName === 'gridfinity-2x3.3mf');
  assert.equal(g.name, 'gridfinity-2x3');
  assert.equal(g.externalPath, 'E:\\bins\\gridfinity-2x3.3mf');
  assert.equal(g.contentHash, 'h1');
  assert.deepEqual(g.sourceFile, { filename: 'gridfinity-2x3.3mf', originalName: 'gridfinity-2x3.3mf', size: 1234, ext: '3mf', kind: 'model' });
  assert.equal(recs.find((r) => r.originalName === 'clip.stl').sourceFile.kind, 'model');
  const h = String(UI.cardHtml());
  assert.match(h, /plib\.linked_scanned\{&quot;n&quot;:&quot;5&quot;,&quot;same&quot;:&quot;3&quot;\}/);
  assert.match(h, /plib\.linked_same_sub/);
});

test('a stopped scan says what it added; nothing new says so', async () => {
  let w = world({ linked: [{ path: 'E:\\', computer: ME.id }], here: ['E:\\'], scan: { ok: true, stopped: true, folders: [], found: [], same: 0 } });
  await w.UI.refresh(); await w.UI.scan();
  assert.match(String(w.UI.cardHtml()), /plib\.linked_stopped/);
  w = world({ linked: [{ path: 'E:\\', computer: ME.id }], here: ['E:\\'] });
  await w.UI.refresh(); await w.UI.scan();
  assert.match(String(w.UI.cardHtml()), /plib\.linked_up_to_date/);
  w = world({ linked: [], scan: { ok: false, reason: 'failed' } });
  await w.UI.refresh(); await w.UI.scan();
  assert.match(String(w.UI.cardHtml()), /lf-note is-bad[^>]*>plib\.linked_failed/);
});

test('unlinking takes the folder\'s models out of the library and forgets the folder; no file is touched, other entries stay', async () => {
  const { UI, calls } = world({
    linked: [{ path: 'D:\\Prints', computer: ME.id }, { path: 'E:\\', computer: ME.id }, OTHER],
    here: ['D:\\Prints', 'E:\\'],
    records: [{ id: 'A', externalPath: 'D:\\Prints\\a.stl' }, { id: 'B', externalPath: 'E:\\b.stl' }, { id: 'C' }, { id: 'D', externalPath: '/Volumes/NAS/prints/d.stl' }],
  });
  await UI.refresh();
  await UI.unlink('D:\\Prints');
  assert.deepEqual(globalThis.printFiles.map((r) => r.id), ['B', 'C', 'D']);
  assert.deepEqual(globalThis.settings.printLibrary.linked, [{ path: 'E:\\', computer: ME.id }, OTHER]);
  assert.deepEqual(calls.forget, ['D:\\Prints']);
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'linked-folders-ui.js'), 'utf8');
  assert.doesNotMatch(src, /printLibDelete|trashItem|\.(unlink|rm|rmdir)(Sync)?\(/, 'the screen never deletes a file');
});

test('where a linked model opens from: its own path here, where a scan found another computer\'s copy, or nowhere', async () => {
  const { UI } = world({
    linked: [{ path: 'E:\\', computer: ME.id }, { path: 'F:\\', computer: ME.id }, OTHER],
    here: ['E:\\'],
    located: { M: 'E:\\bins\\gridfinity-2x3.3mf' },
  });
  await UI.refresh();
  assert.equal(UI.pathHere({ id: 'A', externalPath: 'E:\\a.stl' }), 'E:\\a.stl');
  assert.equal(UI.pathHere({ id: 'B', externalPath: 'F:\\b.stl' }), null, 'not confirmed here: not read');
  assert.equal(UI.pathHere({ id: 'M', externalPath: '/Volumes/NAS/prints/bins/gridfinity-2x3.3mf' }), 'E:\\bins\\gridfinity-2x3.3mf');
  assert.equal(UI.pathHere({ id: 'Z', externalPath: '/Volumes/NAS/prints/z.stl' }), null);
  assert.equal(UI.isHere({ id: 'M', externalPath: '/Volumes/NAS/prints/bins/gridfinity-2x3.3mf' }), false);
  // The tile: one badge, and the two lines of frame 316:239 as its tooltip.
  const b = UI.badgeHtml({ id: 'M', externalPath: '/Volumes/NAS/prints/bins/gridfinity-2x3.3mf' });
  assert.match(b, /^<span class="lf-badge" title="plib\.linked_where_label E:\\bins\\gridfinity-2x3\.3mf\nplib\.linked_also_label\{&quot;computer&quot;:&quot;Studio Mac&quot;\} \/Volumes\/NAS\/prints\/bins\/gridfinity-2x3\.3mf">plib\.linked_badge<\/span>$/);
  assert.equal(UI.badgeHtml({ id: 'V' }), '', 'a model in the vault has no badge');
});

test('wired: the card in Settings › Library, the scripts in order in both pages, the CSS, and the library\'s hooks', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const index = read('renderer/index.html');
  assert.match(index, /id="plibLinkedCard"/);
  assert.match(index, /href="css\/linked-folders\.css"/);
  for (const page of [index, read('renderer/bedready.html')]) {
    const a = page.indexOf('src="../lib/linked-folders.js"'), b = page.indexOf('src="linked-folders-ui.js"'), c = page.indexOf('src="printfiles.js"');
    assert.ok(a > 0 && a < b && b < c, 'the rule, then the screen, then the library');
    assert.ok(page.indexOf('src="../lib/html-tag.js"') < b);
  }
  const pf = read('renderer/printfiles.js');
  assert.match(pf, /async function resolveModelPath\(rec\) \{[\s\S]{0,400}KhaytLinkedUI\.pathHere\(rec\)/);
  assert.match(pf, /KhaytLinkedUI\.badgeHtml\(rec\)/);
  assert.match(pf, /LU\.isHere\(r\)[\s\S]{0,200}plib\.linked_here_no_delete/);
  assert.match(read('renderer/settings.js'), /KhaytLinkedUI\.renderCard\(\)/);
});
