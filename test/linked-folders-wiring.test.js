'use strict';
/**
 * main.js wiring for linked folders (parity item 7): which handlers may READ a linked file, and
 * that none that writes, moves or deletes can. A source scan, because these handlers need a
 * running Electron; lib/main/linked-folders.js itself is tested in linked-folders-main.test.js.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
const handlers = [...src.matchAll(/ipcMain\.handle\('([^']+)'/g)].map((m) => m[1]);
const blockOf = (name) => {
  const a = src.indexOf(`ipcMain.handle('${name}'`);
  assert.ok(a >= 0, `no handler ${name}`);
  // The handler's own body: to its closing `});` at the start of a line, not into the helpers below it.
  const close = src.indexOf('\n});', a);
  return src.slice(a, close < 0 ? undefined : close + 4);
};

test('only the seven READ handlers take linked files', () => {
  const readers = handlers.filter((h) => /printLibReadable\(|linkedFolders\.readable\(/.test(blockOf(h)));
  assert.deepEqual(readers.sort(), ['hub:extract-thumbnail', 'hub:parse-print-file', 'hub:printlib-facts', 'hub:printlib-load-image', 'hub:printlib-mesh', 'hub:printlib-open-in-slicer', 'hub:printlib-read-bytes']);
  // The two parse handlers add it beside their own folders, and write nothing.
  for (const h of ['hub:parse-print-file', 'hub:extract-thumbnail']) {
    assert.ok(!/\b(unlink|rm|rename|copyFile|writeFile)(Sync)?\(/.test(blockOf(h)), h + ' writes');
  }
});

test('every write, move and delete stays inside the library', () => {
  for (const h of handlers.filter((x) => /^hub:printlib-/.test(x))) {
    const b = blockOf(h);
    if (/printLibReadable\(/.test(b)) {
      assert.ok(!/\b(unlink|rm|rename|copyFile|writeFile)(Sync)?\(|printLibTier|deleteRemote/.test(b), `${h} reads linked files and must not write`);
    }
  }
  for (const h of ['hub:printlib-delete', 'hub:printlib-copy-path', 'hub:printlib-remove-local', 'hub:printlib-delete-plan', 'hub:printlib-hash']) {
    assert.ok(!/printLibReadable|linkedFolders\.readable/.test(blockOf(h)), `${h} must not take linked files`);
  }
});

test('the linked check is defined once, and a linked file is never fetched back from online storage', () => {
  // printLibReadable, and the two parse handlers: nowhere else.
  assert.equal((src.match(/linkedFolders\.readable\(/g) || []).length, 3);
  assert.match(src, /const printLibReadable = \(p\) => printLibContains\(p\) \|\| linkedFolders\.readable\(p\);/);
  // Rehydrating would write into the linked folder: only the library's own files come back.
  assert.match(src, /const printLibReadyToRead = \(p\) => \(printLibContains\(p\)\s*\? printLibRehydrate\(p\)/);
});

test('the folders the renderer may read come from main\'s copy of the book, not from the renderer', () => {
  assert.match(src, /createLinkedFolders\(\{[\s\S]{0,200}settings: printLibSettings,/);
  const scan = blockOf('hub:linked-scan');
  assert.match(scan, /linkedFolders\.scan\(\{ only, stop:/);
  assert.ok(!/known/.test(scan), 'what is already in the library comes from main\'s book, not the renderer');
  assert.match(src, /book: \(\) => \{\s*if \(lanServerStore/);
  assert.match(blockOf('hub:linked-located'), /=> linkedFolders\.located\(\)\)/);
  assert.ok(!/saveLocated|linked-located\.json/.test(src), 'only lib/main/linked-folders.js writes the located map');
  assert.ok(!/readable|ownFolders\s*=/.test(scan));
});

test('preload exposes the four calls and the progress listener', () => {
  for (const ch of ['hub:linked-computer', 'hub:linked-pick', 'hub:linked-located', 'hub:linked-state', 'hub:linked-scan', 'hub:linked-scan-stop', 'hub:linked-scan-progress']) {
    assert.ok(preload.includes(`'${ch}'`), ch);
  }
});

test('review: only a model from a linked folder is opened, linked bytes come from the checked descriptor, and only the pick confirms', () => {
  assert.match(blockOf('hub:printlib-open-in-slicer'), /if \(!printLibContains\(safe\) && !linkedFolders\.openable\(safe\)\) return/);
  for (const h of ['hub:printlib-load-image', 'hub:printlib-read-bytes']) {
    const b = blockOf(h);
    assert.match(b, /await printLibReadBytes\(safe,/, h);
    assert.ok(!/fs\.promises\.readFile\(safe\)/.test(b), h + ' reads by path');
  }
  assert.match(src, /async function printLibReadBytes\(p, maxBytes\) \{\s*if \(!printLibContains\(p\)\) return linkedFolders\.readFile\(p, \{ maxBytes \}\);/);
  // Confirmed only by this computer's own dialog; the renderer can only forget.
  assert.equal((src.match(/linkedFolders\.confirm\(/g) || []).length, 1);
  assert.match(blockOf('hub:linked-pick'), /showOpenDialog[\s\S]*if \(pick && pick\.ok\) linkedFolders\.confirm\(pick\.path\);/);
  assert.match(src, /ipcMain\.handle\('hub:linked-forget', \(_e, folder\) => linkedFolders\.forget\(/);
  assert.ok(preload.includes("'hub:linked-forget'"));
});

test('sort listing: one channel, nothing taken from the renderer, and the look-through\'s busy flag and Stop', () => {
  assert.ok(preload.includes("linkedSortWalk:     ()                  => ipcRenderer.invoke('hub:linked-sort-walk')"), 'preload: no argument passed');
  const b = blockOf('hub:linked-sort-walk');
  assert.match(b, /async \(event\) =>/, 'the handler reads no argument: which folders is main\'s to say');
  assert.match(b, /if \(linkedScanStop\) return \{ ok: false, reason: 'busy' \}/);
  assert.match(b, /linkedFolders\.sortWalk\(\{ stop: \(\) => flag\.stopped, progress: send \}\)/);
  assert.match(b, /finally \{ linkedScanStop = null; \}/);
});
