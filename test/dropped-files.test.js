/**
 * A file dropped on the Library or the converter. Electron 32 removed File.path, so both read
 * nothing and said nothing; the preload asks Electron for the path instead.
 * The real drop, with a real file, is scripts/e2e-model-dedupe-smoke.mjs.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function preload(getPathForFile) {
  let api = null;
  const sent = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (name, obj) => { if (name === 'hubAPI') api = obj; } },
    ipcRenderer: { on() {}, invoke: async (...a) => { sent.push(a); return true; }, send() {}, removeListener() {}, sendSync: () => null },
    webUtils: { getPathForFile },
  };
  const ctx = { require: (m) => (m === 'electron' ? electron : require(m)), process: { platform: 'darwin', versions: {}, env: {}, argv: [] }, console, setTimeout, clearTimeout, URL, Buffer };
  ctx.globalThis = ctx;
  vm.runInNewContext(read('preload.js'), ctx);
  return { api, sent };
}

test('the preload gives a dropped file\'s path and tells main it was picked; no path is an empty string', async () => {
  const ok = preload((f) => f.where);
  assert.equal(await ok.api.droppedFilePath({ where: '/Volumes/USB/part.stl' }), '/Volumes/USB/part.stl');
  assert.deepEqual(ok.sent, [['hub:dropped-file', '/Volumes/USB/part.stl']]);
  const web = preload(() => '');
  assert.equal(await web.api.droppedFilePath({}), '');
  const bad = preload(() => { throw new TypeError('not a File'); });
  assert.equal(await bad.api.droppedFilePath('x'), '');
  assert.deepEqual([...web.sent, ...bad.sent], []);
});

/** The Library's own drop wiring, run with a stand-in page. */
async function dropOnLibrary(paths) {
  const src = read('renderer/printfiles.js');
  const code = src.slice(src.indexOf('  let _dropWired = false;'), src.indexOf('  // ---- 3MF converter integration'));
  const on = {};
  const added = [];
  const said = [];
  const hub = { printLibCopyPath() {}, droppedFilePath: async (f) => f.where };
  vm.runInNewContext(code + ';wirePfDrop();', {
    document: { getElementById: () => ({ addEventListener: (n, fn) => { on[n] = fn; }, querySelector: () => null }) },
    api: () => hub, addDroppedFiles: (p) => added.push(...p), toast: (...a) => said.push(a), t: (k) => k, Promise, Array,
  });
  await on.drop({ preventDefault() {}, stopPropagation() {}, dataTransfer: { files: paths.map((where) => ({ where })) } });
  return { added, said };
}

test('the Library takes what was dropped, and says so when nothing could be read', async () => {
  assert.deepEqual(await dropOnLibrary(['/a/x.stl', '', '/a/y.3mf']), { added: ['/a/x.stl', '/a/y.3mf'], said: [] });
  assert.deepEqual(await dropOnLibrary(['']), { added: [], said: [['plib.drop_no_path', 'error']] });
  assert.deepEqual(await dropOnLibrary([]), { added: [], said: [['plib.drop_no_path', 'error']] });
});

test('nothing in the window reads a path off a File', () => {
  for (const f of fs.readdirSync(path.join(__dirname, '../renderer')).filter((n) => n.endsWith('.js'))) {
    const src = read('renderer/' + f);
    if (!/dataTransfer|\.files\b/.test(src)) continue;
    assert.doesNotMatch(src, /files\[0\]\.path|files\.map\(\(?f\)? => f\.path\)|const p = f\.path/, f);
  }
});
