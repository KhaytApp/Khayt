'use strict';
/**
 * Group pictures in the desktop's Print library (D7 step 2, C2; Figma 390:271–390:432).
 *
 * The rule is lib/group-cover.js (test/group-cover.test.js holds it to the Mac's answers). This drives
 * the window's half in a real DOM: the group-pictures block of renderer/printfiles.js, run as it is
 * written, over a small library. A chip and the open group's header wear the chosen picture when it
 * is on this computer, else a model's, else the plain mark; the pictures arrive after the bar is
 * drawn and are patched in; and nothing but a plain group-pictures/ name is ever asked of main.
 * Plus the wiring main, preload and both windows need. Groups here are made-up names only.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const PF = read('renderer/printfiles.js');
const START = PF.indexOf('  /* ── GROUP PICTURES (D7 step 2, C2');
const END = PF.indexOf('  /** Whether a record\'s swap count');
const BLOCK = PF.slice(START, END);
/** The window's arrays, compared as plain values (a vm realm has its own Array). */
const plain = (v) => JSON.parse(JSON.stringify(v));

function strings(lang) {
  const ctx = vm.createContext({ globalThis: null });
  ctx.globalThis = ctx;
  new vm.Script(read(`renderer/locales/${lang}.js`)).runInContext(ctx);
  return ctx.KhaytLocales[lang];
}

const LIB = [
  { id: 'PF-1', name: 'Ring a', group: 'Rings', thumbFile: 'thumb.jpg' },
  { id: 'PF-2', name: 'Ring b', group: 'Rings/small', thumb: 'data:image/jpeg;base64,UklORzI=' },
  { id: 'PF-3', name: 'Vase a', group: 'Vases' },
  { id: 'PF-4', name: 'Vase b', group: 'Vases' },
  { id: 'PF-5', name: 'Gear a', group: 'Gears', thumb: 'data:image/jpeg;base64,R0VBUkE=' },
  { id: 'PF-6', name: 'Gear b', group: 'Gears', userPhoto: 'data:image/jpeg;base64,R0VBUkI=' },
  { id: 'PF-7', name: 'Lamp', group: 'Lamps', thumb: 'data:image/jpeg;base64,TEFNUA==' },
  { id: 'PF-8', name: 'Loose' },
];
const SETTINGS = { libraryGroups: {
  Rings: { kind: 'collection', cover: { image: 'group-pictures/Rings-a1.jpg' } },
  Gears: { cover: { model: 'PF-6' } },
  Lamps: { cover: { image: 'group-pictures/Lamps-b2.jpg' } },   // not on this computer
} };

function boot({ lang = 'en', filter = '', here = { 'group-pictures/Rings-a1.jpg': 'data:image/jpeg;base64,UklOR1M=' }, thumbs = { 'PF-1': 'data:image/jpeg;base64,UklORzE=' }, settings = SETTINGS, may = true, write = null } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="pfList"></div></body></html>');
  const w = dom.window;
  const words = strings(lang);
  const calls = { pictures: [], thumbs: [], writes: [], saves: 0, renders: 0, toasts: [] };
  const hub = {
    printLibGroupPictures: async (rels) => { calls.pictures.push(rels); const o = {}; for (const r of rels) if (here[r]) o[r] = here[r]; return o; },
    printLibGroupPictureWrite: async (req) => { calls.writes.push(req); return write ? write(req) : { ok: true, rel: 'group-pictures/Rings-new.jpg' }; },
    printLibLoadThumbs: async (wanted) => { calls.thumbs.push(wanted); const o = {}; for (const x of wanted) if (thumbs[x.id]) o[x.id] = thumbs[x.id]; return o; },
  };
  const ctx = vm.createContext(w);
  vm.runInContext(read('lib/group-cover.js'), ctx, { filename: 'group-cover.js' });
  // In a vm-contextified jsdom window, a script's globalThis is not `window`; in Electron it is.
  vm.runInContext('window.KhaytGroupCover = globalThis.KhaytGroupCover', ctx);
  assert.ok(w.KhaytGroupCover && typeof w.KhaytGroupCover.pick === 'function');
  Object.assign(w, {
    settings: JSON.parse(JSON.stringify(settings)), printFiles: LIB,
    operatorCan: (area, what) => may && area === 'inventory' && what === 'edit',
    saveAll: () => { calls.saves++; },
    renderPrintFiles: () => { calls.renders++; },
    toast: (msg, kind) => { calls.toasts.push([msg, kind]); }, UNFILED: '\u0000unfiled', _folderFilter: filter,
    t: (k, vars) => { let s = words[k] || k; for (const [a, b] of Object.entries(vars || {})) s = s.split('{' + a + '}').join(String(b)); return s; },
    localeTag: () => lang,
    escapeHtml: (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    safeImageSrc: (s) => (/^data:image\//.test(s) ? s : ''),
    api: () => hub,
  });
  vm.runInContext(`
    const _thumbCache = new Map(); const _thumbUnavailable = new Set();
    const cacheThumb = (id, src) => _thumbCache.set(id, src);
    const pool = () => printFiles;
    const _bi = (name) => '<span class="pf-ico" data-icon="' + name + '"></span>';
    const groupOf = (r) => String((r && (r.group || r.folder)) || '').trim();
    ${BLOCK}
    window.__gp = { groupIndex, groupPictureHtml, groupHeadHtml, warmGroupPictures, countedWords, covers: () => KhaytGroupCover.covers(settings),
      applyGroupCover, chooseGroupPicture, groupPictureJpeg, settingsNow: () => settings };
  `, ctx, { filename: 'printfiles-group-pictures.js' });
  const gp = w.__gp;
  const bar = (names) => {
    const index = gp.groupIndex(names);
    const covers = gp.covers();
    w.document.getElementById('pfList').innerHTML = names.map((n) => `<button data-folder="${n}">${gp.groupPictureHtml(n, 'chip', index, covers)}${n}</button>`).join('')
      + gp.groupHeadHtml();
  };
  const box = (n, size = 'chip') => w.document.querySelector(`#pfList .pf-gpic-${size}[data-gpath="${n}"]`);
  return { w, gp, calls, bar, box };
}

test('the block is found in printfiles.js, whole', () => {
  assert.ok(START > 0 && END > START, 'the group-pictures block is where the test slices it');
  for (const fn of ['groupIndex', 'groupPictureHtml', 'groupHeadHtml', 'warmGroupPictures', 'patchGroupPictures']) {
    assert.ok(BLOCK.includes('function ' + fn), fn);
  }
});

test('drawn first: a picture already in the book shows at once; a chosen file waits in an empty box', () => {
  const { bar, box } = boot();
  bar(['Rings', 'Vases', 'Gears', 'Lamps']);
  assert.equal(box('Rings').querySelector('img'), null, 'the chosen file is on its way');
  assert.ok(!box('Rings').classList.contains('pf-gpic-none'));
  assert.equal(box('Gears').querySelector('img').getAttribute('src'), 'data:image/jpeg;base64,R0VBUkI=', 'the chosen model\'s photo');
  assert.ok(box('Vases').classList.contains('pf-gpic-none'), 'no picture anywhere: the plain mark');
  assert.equal(box('Lamps').querySelector('img').getAttribute('src'), 'data:image/jpeg;base64,TEFNUA==', 'not loaded yet, so borrowed meanwhile');
});

test('then patched: the chosen file from this computer; one that is not here stays borrowed', async () => {
  const { bar, box, gp, calls } = boot();
  bar(['Rings', 'Vases', 'Gears', 'Lamps']);
  await gp.warmGroupPictures();
  assert.deepEqual(plain(calls.pictures), [['group-pictures/Rings-a1.jpg', 'group-pictures/Lamps-b2.jpg']], 'one call for the bar');
  assert.equal(box('Rings').querySelector('img').getAttribute('src'), 'data:image/jpeg;base64,UklOR1M=');
  assert.equal(box('Lamps').querySelector('img').getAttribute('src'), 'data:image/jpeg;base64,TEFNUA==', 'borrowed, never downloaded');
  assert.ok(box('Vases').classList.contains('pf-gpic-none'));
  await gp.warmGroupPictures();
  assert.equal(calls.pictures.length, 1, 'a picture asked once is not asked again');
});

test('a chosen file not here: the first model with a picture, its preview read from the library', async () => {
  const { bar, box, gp, calls } = boot({ here: {} });
  bar(['Rings']);
  await gp.warmGroupPictures();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(plain(calls.thumbs[0]), [{ id: 'PF-1', file: 'thumb.jpg' }], 'the first model in the library\'s order');
  assert.equal(box('Rings').querySelector('img').getAttribute('src'), 'data:image/jpeg;base64,UklORzE=');
});

test('a borrowed preview that cannot be read moves on to the next model, which may sit a level down', async () => {
  const { bar, box, gp } = boot({ here: {}, thumbs: {} });
  bar(['Rings']);
  await gp.warmGroupPictures();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(box('Rings').querySelector('img').getAttribute('src'), 'data:image/jpeg;base64,UklORzI=', 'Rings/small counts towards Rings');
});

test('the open group\'s header: its picture, name, count and the Mac\'s kind', async () => {
  const { bar, box, gp, w } = boot({ filter: 'Rings' });
  bar([]);
  const head = w.document.querySelector('.pf-group-head');
  assert.ok(head);
  assert.equal(head.querySelector('.pf-group-head-name').textContent, 'Rings');
  assert.equal(head.querySelector('.pf-group-head-sub').textContent, '1 model · Separate prints');
  await gp.warmGroupPictures();
  assert.equal(box('Rings', 'head').querySelector('img').getAttribute('src'), 'data:image/jpeg;base64,UklOR1M=');
});

test('the header in Arabic: the plural form, and parts when no kind is set', () => {
  const { bar, w } = boot({ lang: 'ar', filter: 'Vases' });
  bar([]);
  assert.equal(w.document.querySelector('.pf-group-head-sub').textContent, 'نموذجان · طباعة واحدة من أجزاء');
});

test('no header when no group is open, or for Ungrouped', () => {
  for (const filter of ['', '\u0000unfiled', 'Nothing here']) {
    const { gp } = boot({ filter });
    assert.equal(gp.groupHeadHtml(), '', JSON.stringify(filter));
  }
});

test('plural words exist for every form the header can ask', () => {
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const s = strings(lang);
    for (const k of ['plib.group_models', 'plib.group_kind_parts', 'plib.group_kind_collection']) assert.ok(s[k], `${lang} ${k}`);
    for (const n of [0, 1, 2, 3, 11, 100]) {
      const { gp } = boot({ lang });
      assert.ok(gp.countedWords('plib.group_models', n).includes(String(n)) || !/\{n\}/.test(gp.countedWords('plib.group_models', n)), `${lang} ${n}`);
    }
  }
});

// ── C2b: the Group Picture menu ────────────────────────────────────────────────────────────────

test('the menu: the Mac\'s three items, Remove only when a picture is chosen, the models by title with a tick', () => {
  const { bar, w } = boot({ filter: 'Gears' });
  bar([]);
  const d = w.document;
  const btn = d.querySelector('.pf-gp-btn');
  assert.equal(btn.textContent, 'Group Picture ▾');
  assert.equal(btn.getAttribute('popovertarget'), 'pfGroupPicMenu');
  const items = [...d.querySelectorAll('#pfGroupPicMenu .pf-sf-item')].map((b) => [b.dataset.act, b.textContent, b.disabled]);
  assert.deepEqual(items, [['pf-gp-set', 'Set Group Picture…', false], ['pf-gp-models', 'Use a Model’s Picture', false], ['pf-gp-remove', 'Remove Group Picture', false]]);
  const models = [...d.querySelectorAll('#pfGroupPicModels .pf-gp-model')].map((b) => [b.dataset.id, b.textContent.trim(), b.getAttribute('aria-checked'), !!b.querySelector('.pf-gp-tick [data-icon=check]')]);
  assert.deepEqual(models, [['PF-5', 'Gear a', 'false', false], ['PF-6', 'Gear b', 'true', true]]);
});

test('the menu without a chosen picture, or without models to lend one, or without the right to edit', () => {
  let b = boot({ filter: 'Vases' }); b.bar([]);
  const st = (w) => [...w.document.querySelectorAll('#pfGroupPicMenu .pf-sf-item')].map((x) => x.disabled);
  assert.deepEqual(st(b.w), [false, true, true], 'Vases: no model has a picture, and none is chosen');
  b = boot({ filter: 'Rings', may: false }); b.bar([]);
  assert.deepEqual(st(b.w), [true, true, true], 'a role that may not edit the library sees them all off');
});

test('Use a Model\'s Picture and Remove: written through setCover, the kind kept, saved once and drawn', () => {
  const { gp, calls } = boot();
  assert.equal(gp.applyGroupCover('Rings', { model: 'PF-2' }), true);
  assert.deepEqual(plain(gp.settingsNow().libraryGroups.Rings), { kind: 'collection', cover: { model: 'PF-2' } });
  assert.deepEqual([calls.saves, calls.renders], [1, 1]);
  assert.equal(gp.applyGroupCover('Rings', { model: 'PF-2' }), false, 'the same again writes nothing');
  assert.equal(calls.saves, 1);
  assert.equal(gp.applyGroupCover('Gears', null), true);
  assert.equal(plain(gp.settingsNow().libraryGroups).Gears, undefined, 'an entry left empty goes');
  assert.equal(plain(gp.settingsNow().libraryGroups).Rings.kind, 'collection', 'other groups untouched');
});

/** Drive Set Group Picture… with a picked file, a decoder and a canvas the test controls. */
async function pick(env, file, { bitmap = { width: 1200, height: 800 }, decodes = true } = {}) {
  const { w, gp } = env;
  const drawn = [];
  w.createImageBitmap = async () => { if (!decodes) throw new Error('not a picture'); return Object.assign({ close() {} }, bitmap); };
  const make = w.document.createElement.bind(w.document);
  w.document.createElement = (tag) => {
    const el = make(tag);
    if (tag === 'canvas') {
      el.getContext = () => ({ set fillStyle(v) { drawn.push(['fill', v]); }, fillRect: (...a) => drawn.push(['rect', ...a]), drawImage: (_b, ...a) => drawn.push(['draw', ...a]) });
      el.toBlob = (done, type, q) => { drawn.push(['blob', type, q, el.width, el.height]); done({ arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 1]).buffer }); };
    }
    if (tag === 'input') el.click = () => { Object.defineProperty(el, 'files', { value: [file] }); el.dispatchEvent(new w.Event('change')); };
    return el;
  };
  gp.chooseGroupPicture('Rings');
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  return drawn;
}

test('Set Group Picture…: made upright on white at 600 px, JPEG 0.85, written by main, then named in settings', async () => {
  const env = boot();
  const drawn = await pick(env, { size: 3e6 });
  assert.deepEqual(drawn, [['fill', '#ffffff'], ['rect', 0, 0, 600, 400], ['draw', 0, 0, 600, 400], ['blob', 'image/jpeg', 0.85, 600, 400]]);
  assert.equal(env.calls.writes.length, 1);
  assert.equal(env.calls.writes[0].path, 'Rings');
  assert.deepEqual([...env.calls.writes[0].bytes], [0xff, 0xd8, 0xff, 1]);
  assert.deepEqual(plain(env.gp.settingsNow().libraryGroups.Rings), { kind: 'collection', cover: { image: 'group-pictures/Rings-new.jpg' } });
  assert.equal(env.calls.saves, 1);
  assert.deepEqual(env.calls.toasts, []);
});

test('Set Group Picture…: a small picture is never made bigger, and a tall one is fitted by its height', async () => {
  let drawn = await pick(boot(), { size: 10 }, { bitmap: { width: 300, height: 200 } });
  assert.deepEqual(drawn[drawn.length - 1], ['blob', 'image/jpeg', 0.85, 300, 200]);
  drawn = await pick(boot(), { size: 10 }, { bitmap: { width: 900, height: 1800 } });
  assert.deepEqual(drawn[drawn.length - 1], ['blob', 'image/jpeg', 0.85, 300, 600]);
});

test('Set Group Picture…: too big, not a picture, or main refusing: said, and settings untouched', async () => {
  const before = JSON.stringify(SETTINGS);
  let env = boot();
  await pick(env, { size: 9 * 1048576 });
  assert.deepEqual(plain(env.calls.toasts), [['The picture is 9 MB; the limit is 8 MB.', 'error']]);
  assert.equal(env.calls.writes.length, 0);
  env = boot();
  await pick(env, { size: 10 }, { decodes: false });
  assert.deepEqual(plain(env.calls.toasts), [['That file is not a picture Khayt can read.', 'error']]);
  assert.equal(env.calls.writes.length, 0);
  env = boot({ write: () => ({ ok: false, reason: 'no-library' }) });
  await pick(env, { size: 10 });
  assert.deepEqual(plain(env.calls.toasts), [['The picture could not be saved in the library folder.', 'error']]);
  assert.equal(JSON.stringify(env.gp.settingsNow()), before);
  assert.equal(env.calls.saves, 0);
  env = boot({ may: false });
  await pick(env, { size: 10 });
  assert.equal(env.calls.writes.length, 0, 'no right to edit: nothing is even asked');
});

test('wiring: the menu\'s three acts reach the open group only', () => {
  for (const act of ['pf-gp-set', 'pf-gp-model', 'pf-gp-remove']) {
    const at = PF.indexOf(`case '${act}':`);
    assert.ok(at > 0, act);
    assert.ok(PF.slice(at, PF.indexOf('\n', at)).includes('_folderFilter !== UNFILED'), act + ' never on Ungrouped');
  }
  assert.match(read('main.js'), /ipcMain\.handle\('hub:printlib-group-picture-write', async \(_e, req\) => \{[\s\S]{0,200}root: printLibRoots\(\)\.primary, encode: GP\.encodeWith\(nativeImage\) \}\);\s*\}\);/);
  assert.match(read('preload.js'), /printLibGroupPictureWrite: \(req\)\s*=> ipcRenderer\.invoke\('hub:printlib-group-picture-write', req\)/);
});

test('wiring: main reads only from the library folders, preload exposes it, both windows load the rule', () => {
  const main = read('main.js');
  assert.match(main, /ipcMain\.handle\('hub:printlib-group-pictures', async \(_e, rels\) => \{\s*return require\('\.\/lib\/main\/group-pictures'\)\.readGroupPictures\(rels, printLibRoots\(\)\.roots\);\s*\}\);/);
  assert.match(read('preload.js'), /printLibGroupPictures: \(rels\)\s*=> ipcRenderer\.invoke\('hub:printlib-group-pictures', rels\)/);
  for (const html of ['renderer/index.html', 'renderer/bedready.html']) {
    const s = read(html);
    const rule = s.indexOf('<script src="../lib/group-cover.js"></script>');
    assert.ok(rule > 0 && rule < s.indexOf('<script src="printfiles.js"></script>'), html + ': the rule loads before the library');
    assert.ok(s.includes('<link rel="stylesheet" href="css/group-pictures.css" />'), html + ': its css');
  }
  assert.ok(PF.includes("fitsBarHtml() + groupHeadHtml() + grid"), 'the header sits above the files');
  assert.equal(PF.split('warmGroupPictures();').length - 1, 2, 'warmed after both list paints');
});
