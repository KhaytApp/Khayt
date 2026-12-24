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
require('../lib/linked-regroup.js');   // and print-sort, loose-sort, tags: the sort (KhaytLinkedRegroup)

const ME = { id: 'pc-aaaaaaaaaaaaaaaa', label: 'Workshop PC', platform: 'win' };
const OTHER = { path: '/Volumes/NAS/prints', computer: 'mac-bbbbbbbbbbbbbbbb', label: 'Studio Mac' };

function world(o = {}) {
  const calls = { forget: [], scan: [], saves: 0, stops: 0, walks: 0 };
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
    linkedScanStop: async () => { calls.stops++; return true; },
    linkedSortWalk: async () => { calls.walks++; return o.walk ? (typeof o.walk === 'function' ? o.walk() : o.walk) : { ok: true, platform: ME.platform, stopped: false, folders: [] }; },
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
  assert.doesNotMatch(other.slice(0, other.indexOf('</div>\n    </div>')), /data-lf=/, 'another computer\'s entry has no buttons');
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
  // The marker the Mac writes on a model indexed in place: the app gave no group, and this name.
  assert.equal(g.autoGroup, '');
  assert.equal(g.autoName, 'gridfinity-2x3');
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

test('in a shop that syncs, unlinking takes no model out of the book, it hides them here: another computer may link the same path', async () => {
  const { UI, calls } = world({ linked: [{ path: 'D:\\Prints', computer: ME.id }], here: ['D:\\Prints'], records: [{ id: 'A', externalPath: 'D:\\Prints\\a.stl' }, { id: 'C' }] });
  globalThis.settings.cloud = { enabled: false, shopId: 's1' };
  let asked = '';
  globalThis.openFormModal = (o) => { asked = o.bodyHtml; return o.onSave(); };
  try { await UI.refresh(); await UI.unlink('D:\\Prints'); } finally { delete globalThis.openFormModal; }
  assert.match(asked, /plib\.linked_unlink_ask_stay/);
  assert.deepEqual(globalThis.printFiles.map((r) => r.id), ['A', 'C']);
  assert.deepEqual(globalThis.settings.printLibrary.linked || [], []);
  assert.deepEqual(calls.forget, ['D:\\Prints']);
  assert.match(String(UI.cardHtml()), /plib\.linked_unlinked_stay\{&quot;n&quot;:&quot;1&quot;\}/);
  // Not a dead tile: gone from this library, with the way back at its end.
  assert.deepEqual(UI.shown(globalThis.printFiles).map((r) => r.id), ['C']);
  assert.match(UI.hiddenLineHtml(), /plib\.hidden_here\{&quot;n&quot;:&quot;1&quot;\}[\s\S]*pf-show-hidden/);
  UI.showHidden();
  assert.deepEqual(UI.shown(globalThis.printFiles).map((r) => r.id), ['A', 'C']);
  assert.equal(UI.hiddenLineHtml(), '');
  assert.equal(UI.canHide(globalThis.printFiles[0]), true, 'shown again without its folder, it can be hidden again');
});

test('a restored backup of another computer hides nothing here', async () => {
  const { UI } = world({ linked: [], records: [{ id: 'A', externalPath: 'D:\\Prints\\a.stl' }] });
  globalThis.settings.printLibrary.forgottenHere = [{ computer: 'another', ids: ['A'] }];
  await UI.refresh();
  assert.deepEqual(UI.shown(globalThis.printFiles).map((r) => r.id), ['A']);
  UI.hide(['A']); UI.showHidden();
  assert.deepEqual(globalThis.settings.printLibrary.forgottenHere, [{ computer: 'another', ids: ['A'] }]);
});

test('the library asks once which computer this is, and draws again when it hides something', async () => {
  const { UI } = world({ linked: [], records: [{ id: 'A', externalPath: 'D:\\Prints\\a.stl' }] });
  globalThis.settings.printLibrary.forgottenHere = [{ computer: ME.id, ids: ['A'] }];
  let drawn = 0; const was = globalThis.renderPrintFiles; globalThis.renderPrintFiles = () => { drawn += 1; };
  try { UI.shown(globalThis.printFiles); UI.shown(globalThis.printFiles); await new Promise((r) => setTimeout(r, 5)); } finally { globalThis.renderPrintFiles = was; }
  assert.equal(drawn, 1);
  assert.deepEqual(UI.shown(globalThis.printFiles), []);
});

test('deleting a linked model in a shop that syncs hides it here only; linking its folder again shows it', async () => {
  const here = ['D:\\Prints'];
  const { UI } = world({ linked: [{ path: 'D:\\Prints', computer: ME.id }], here, records: [{ id: 'A', externalPath: 'D:\\Prints\\a.stl' }, { id: 'B', externalPath: 'E:\\Other\\b.stl' }, { id: 'C' }], pick: { ok: true, path: 'D:\\Prints' } });
  await UI.refresh();
  const [A, B, C] = globalThis.printFiles;
  assert.equal(UI.canHide(A), false, 'a shop of one computer: unlink the folder, as before');
  globalThis.settings.cloud = { shopId: 's1' };
  assert.deepEqual([A, B, C].map(UI.canHide), [true, true, false], 'every linked model: "Show again" brings it back');
  assert.equal(UI.shown(globalThis.printFiles), globalThis.printFiles, 'nothing hidden: the list itself');
  UI.hide(['A']);
  assert.deepEqual(globalThis.settings.printLibrary.forgottenHere, [{ computer: ME.id, ids: ['A'] }]);
  assert.equal(globalThis.printFiles.length, 3, 'the book keeps it');
  assert.deepEqual(UI.shown(globalThis.printFiles).map((r) => r.id), ['B', 'C']);
  assert.match(String(UI.cardHtml()), /plib\.linked_models\{&quot;n&quot;:&quot;0&quot;\}/, 'nor is it counted under its folder');
  await UI.link();
  assert.deepEqual(globalThis.settings.printLibrary.forgottenHere, []);
  assert.deepEqual(UI.shown(globalThis.printFiles).map((r) => r.id), ['A', 'B', 'C']);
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

// ── Sort linked folders (D7 step 2 part C) ──────────────────────────────────

const ROOT = 'D:\\Prints';
const WALK = { ok: true, platform: 'win', stopped: false,
  folders: [{ root: ROOT, models: ['Dragon/body.stl', 'Dragon/head.stl', 'Gridcube/cube.3mf'], images: ['Dragon/hero.jpg'], births: {} }] };
// Indexed by v4.15: in no group, and without the marker.
const v415 = (id, rel) => ({ id, name: rel.split('/').pop().replace(/\.[^.]+$/, ''), externalPath: ROOT + '\\' + rel.replace(/\//g, '\\'), group: '', folder: '' });
const MINE = [{ path: ROOT, computer: ME.id, label: ME.label }];

test('sort: the row shows only with a folder confirmed here, and is off while a look-through runs', async () => {
  let w = world({ linked: MINE, here: [] });
  await w.UI.refresh();
  assert.doesNotMatch(String(w.UI.cardHtml()), /data-lf="sort"/, 'no folder of this computer\'s: no Sort');
  w = world({ linked: MINE, here: [ROOT] });
  await w.UI.refresh();
  assert.match(String(w.UI.cardHtml()), /<button type="button" class="btn" data-lf="sort" >plib\.sort_button<\/button>/);
  w.UI._setScanning({ done: 0, total: 0, found: 0 });
  assert.match(String(w.UI.cardHtml()), /data-lf="sort" disabled/);
});

test('sort: the Mac\'s help line, picture and all, now that the sort puts pictures on (C2c)', async () => {
  const { UI } = world({ linked: MINE, here: [ROOT] });
  await UI.refresh();
  assert.match(String(UI.cardHtml()), /<div class="lf-sort-help">plib\.sort_help<\/div>/);
  const en = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', 'en.js'), 'utf8');
  assert.equal(/^  "plib\.sort_help": "(.*)",$/m.exec(en)[1],
    'Find the prints in your linked folders and make each one a group, with its picture. Shows what would change before anything moves.');
  assert.ok(!/plib\.sort_help_groups/.test(en), 'the interim line is gone');
});

test('sort: the preview counts what Apply would change, counting the v4.15 records as the app\'s', async () => {
  const { UI } = world({ linked: MINE, here: [ROOT] });
  await UI.refresh();
  const recs = [v415('a', 'Dragon/body.stl'), v415('b', 'Dragon/head.stl'), v415('c', 'Gridcube/cube.3mf')];
  const p = UI.sortPreview(WALK, { printFiles: recs, settings: {} });
  assert.equal(p.moved, 2, 'the two Dragon parts go to the Dragon group');
  assert.equal(p.empty, false);
  assert.deepEqual(p.rows.map((r) => [r.name, r.models]), [['Dragon', 2], ['Gridcube', 1]]);
  const h = String(UI.sortSheetHtml(p));
  assert.match(h, /plib\.sort_summary\{&quot;prints&quot;:&quot;2&quot;/);
  assert.match(h, /plib\.sort_moved\{&quot;n&quot;:&quot;2&quot;\}/);
  assert.match(h, /plib\.sort_here_note/);
  assert.doesNotMatch(h, /NEW|جديد/, 'no design annotation reaches the screen');
  // Filed already: nothing to change, and the sheet says so.
  // (Gridcube is a print of one model: it is named after its print, not filed in a group.)
  const filed = recs.map((r) => (r.id === 'c' ? Object.assign({}, r, { name: 'Gridcube', autoName: 'Gridcube', autoGroup: '' })
    : Object.assign({}, r, { group: 'Dragon', folder: 'Dragon', autoGroup: 'Dragon' })));
  const none = UI.sortPreview(WALK, { printFiles: filed, settings: {} });
  assert.equal(none.empty, true);
  assert.match(String(UI.sortSheetHtml(none)), /plib\.sort_nothing/);
});

test('sort: Apply refiles the app\'s records, marks and stamps them, and leaves the shop\'s and another computer\'s alone', async () => {
  const theirs = { id: 'm', name: 'body', externalPath: '/Volumes/NAS/Dragon/body.stl', group: '', folder: '' };
  const shops = Object.assign(v415('s', 'Gridcube/cube.3mf'), { group: 'Desk Toys', folder: 'Desk Toys' });
  const { UI, calls } = world({ linked: MINE, here: [ROOT], records: [v415('a', 'Dragon/body.stl'), v415('b', 'Dragon/head.stl'), shops, theirs] });
  await UI.refresh();
  const before = Date.now();
  const p = UI.sortPreview(WALK, { printFiles: globalThis.printFiles, settings: globalThis.settings });
  const n = UI.applySort(p);
  assert.equal(n, 2);
  const by = Object.fromEntries(globalThis.printFiles.map((r) => [r.id, r]));
  for (const id of ['a', 'b']) {
    assert.equal(by[id].group, 'Dragon'); assert.equal(by[id].autoGroup, 'Dragon');
    assert.ok(by[id].updatedAt >= before, 'stamped, so sync carries it');
  }
  assert.equal(by.s.group, 'Desk Toys', 'the shop\'s group stays');
  assert.equal(by.s.updatedAt, undefined);
  assert.deepEqual(by.m, theirs, 'another computer\'s record is never touched, not even marked');
  assert.equal(calls.saves, 1, 'one save');
  assert.match(String(UI.cardHtml()), /lf-sort-done[^>]*>plib\.sort_done_other\{&quot;n&quot;:&quot;2&quot;\}/);
});

test('sort: Apply judges the book as it is then, so a group the shop set after the preview stays', async () => {
  const { UI } = world({ linked: MINE, here: [ROOT], records: [v415('a', 'Dragon/body.stl'), v415('b', 'Dragon/head.stl')] });
  await UI.refresh();
  const p = UI.sortPreview(WALK, { printFiles: globalThis.printFiles, settings: {} });
  globalThis.printFiles[0] = Object.assign({}, globalThis.printFiles[0], { group: 'Mine', folder: 'Mine' });
  assert.equal(UI.applySort(p), 1);
  assert.equal(globalThis.printFiles[0].group, 'Mine');
  assert.equal(globalThis.printFiles[1].group, 'Dragon');
});

test('sort: the after-Apply count takes the language\'s plural form (Arabic zero/one/two/few/many/other)', () => {
  const { UI } = world({});
  globalThis.i18n = { current: 'ar' };
  try {
    const form = (n) => /plib\.sort_done_(\w+)/.exec(UI.counted('plib.sort_done', n))[1];
    assert.deepEqual([0, 1, 2, 3, 11, 100].map(form), ['zero', 'one', 'two', 'few', 'many', 'other']);
    globalThis.i18n = { current: 'en' };
    assert.deepEqual([1, 2].map(form), ['one', 'other']);
  } finally { delete globalThis.i18n; }
  // A form the language has no line for falls back to the plain key (the real t returns the key).
  globalThis.t = (k, v) => (k === 'plib.sort_done' ? `done ${v.n}` : k);
  globalThis.i18n = { current: 'en' };
  try { assert.equal(UI.counted('plib.sort_done', 5), 'done 5'); } finally { delete globalThis.i18n; }
});

test('every plural form the sort uses exists in the locales that need it, and ships no design note', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const load = (l) => { const s = read(`renderer/locales/${l}.js`); return (k) => { const m = new RegExp(`^  "${k.replace(/\./g, '\\.')}": "(.*)",$`, 'm').exec(s); return m && m[1]; }; };
  const ar = load('ar');
  for (const f of ['zero', 'one', 'two', 'few', 'many']) assert.ok(ar(`plib.sort_done_${f}`), `ar ${f}`);
  assert.match(ar('plib.sort_done_few'), /\{n\} نماذج/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = load(l);
    for (const k of ['plib.sort_title', 'plib.sort_here_note', 'plib.sort_nothing', 'plib.sort_done', 'plib.sort_done_one', 'plib.sort_so_far']) {
      assert.ok(g(k), `${l} ${k}`);
      assert.doesNotMatch(g(k), /^(NEW|جديد) ·/, `${l} ${k}: the frames' "NEW ·" label is not app text`);
    }
  }
});

test('sort: the sheet — working, then the preview with Apply on; Cancel while it looks stops the listing', async () => {
  const fakeModal = () => {
    const els = {};
    return { els, querySelector: (sel) => (els[sel] = els[sel] || { disabled: false, innerHTML: '', textContent: '' }) };
  };
  const recs = [v415('a', 'Dragon/body.stl'), v415('b', 'Dragon/head.stl')];
  let opts = null, modal = null;
  globalThis.openFormModal = (o) => { opts = o; modal = fakeModal(); o.onMount(modal); };
  try {
    const { UI, calls } = world({ linked: MINE, here: [ROOT], records: recs, walk: WALK });
    await UI.refresh();
    const going = UI.openSort();
    assert.match(opts.bodyHtml, /plib\.linked_scanning/);
    assert.equal(modal.els['[data-act="save"]'].disabled, true, 'Apply is off while it looks');
    await going;
    assert.equal(calls.walks, 1);
    assert.match(String(modal.els['.modal-body'].innerHTML), /plib\.sort_moved\{&quot;n&quot;:&quot;2&quot;\}/);
    assert.equal(modal.els['[data-act="save"]'].disabled, false);
    assert.equal(await opts.onSave(), true);
    assert.equal(globalThis.printFiles[0].group, 'Dragon');
    assert.equal(calls.stops, 0, 'nothing to stop once it has looked');

    // Cancelled while still looking: the listing is stopped and nothing is applied.
    let release;
    const w2 = world({ linked: MINE, here: [ROOT], records: recs, walk: () => new Promise((r) => { release = r; }) });
    await w2.UI.refresh();
    const p2 = w2.UI.openSort();
    opts.onClose();
    release({ ok: true, platform: 'win', stopped: true, folders: [] });
    await p2;
    assert.equal(w2.calls.stops, 1);
    assert.equal(w2.calls.saves, 0);
  } finally { delete globalThis.openFormModal; }
});

test('sort: Apply needs inventory/edit, as the Mac\'s applyLinkedSort — the Mac\'s words, nothing refiled, the preview still open to all', async () => {
  const fakeModal = () => {
    const els = {};
    return { els, querySelector: (sel) => (els[sel] = els[sel] || { disabled: false, innerHTML: '', textContent: '' }) };
  };
  const recs = () => [v415('a', 'Dragon/body.stl'), v415('b', 'Dragon/head.stl')];
  let opts = null;
  globalThis.openFormModal = (o) => { opts = o; o.onMount(fakeModal()); };
  const asked = [];
  try {
    for (const [who, lock, active, may, says] of [
      ['signed out under the lock', true, null, false, 'plib.lock_sign_in_first'],
      ['a role that may not edit the library', true, 'op-1', false, 'plib.lock_not_allowed'],
    ]) {
      const { UI, calls } = world({ linked: MINE, here: [ROOT], records: recs(), walk: WALK });
      Object.assign(globalThis.settings, { operatorLockEnabled: lock, activeOperatorId: active });
      globalThis.operatorCan = (area, action) => { asked.push([area, action]); return may; };
      await UI.refresh();
      await UI.openSort();
      assert.match(String(opts.bodyHtml) + '', /plib\.linked_scanning/, who + ': the preview opens');
      assert.equal(await opts.onSave(), true, who + ': the sheet closes');
      assert.deepEqual(globalThis.printFiles.map((r) => r.group || ''), ['', ''], who + ': nothing refiled');
      assert.equal(calls.saves, 0, who);
      const card = String(UI.cardHtml());
      assert.match(card, new RegExp(`lf-note is-bad" role="status">${says.replace(/\./g, '\\.')}<`), who + ': says why');
      assert.doesNotMatch(card, /lf-sort-done/, who);
      // Called directly, too: applySort refuses on its own.
      assert.equal(UI.applySort(UI.sortPreview(WALK, { printFiles: globalThis.printFiles, settings: globalThis.settings })), 0, who);
      assert.equal(calls.saves, 0, who);
    }
    assert.ok(asked.every(([a, x]) => a === 'inventory' && x === 'edit'), 'the Mac\'s permission: inventory/edit');

    // Allowed under the lock: refiled as before.
    const { UI, calls } = world({ linked: MINE, here: [ROOT], records: recs(), walk: WALK });
    Object.assign(globalThis.settings, { operatorLockEnabled: true, activeOperatorId: 'op-1' });
    globalThis.operatorCan = (area, action) => area === 'inventory' && action === 'edit';
    await UI.refresh();
    await UI.openSort();
    assert.equal(await opts.onSave(), true);
    assert.deepEqual(globalThis.printFiles.map((r) => r.group), ['Dragon', 'Dragon']);
    assert.equal(calls.saves, 1);
  } finally { delete globalThis.openFormModal; delete globalThis.operatorCan; }
});

test('sort: the refusal words are the Mac\'s, in every language', () => {
  const dir = path.join(__dirname, '..', 'renderer', 'locales');
  const mac = path.join(__dirname, '..', 'mac', 'KhaytCore', 'Sources', 'KhaytApp', 'Resources');
  const line = (src, k) => { const m = new RegExp(`^  "${k.replace(/\./g, '\\.')}": (".*"),$`, 'm').exec(src); return m ? JSON.parse(m[1]) : null; };
  const en = fs.readFileSync(path.join(dir, 'en.js'), 'utf8');
  assert.equal(line(en, 'plib.lock_sign_in_first'), 'Sign in first.');
  assert.equal(line(en, 'plib.lock_not_allowed'), 'Your access level does not allow this.');
  for (const l of ['de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const src = fs.readFileSync(path.join(dir, `${l}.js`), 'utf8');
    const words = JSON.parse(fs.readFileSync(path.join(mac, `mac-words-${l}.json`), 'utf8'));
    assert.equal(line(src, 'plib.lock_sign_in_first'), words['mac.lock_sign_in_first'], l);
    assert.equal(line(src, 'plib.lock_not_allowed'), words['mac.lock_not_allowed'], l);
  }
});
