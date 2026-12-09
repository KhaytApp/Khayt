'use strict';
/**
 * A customer's request can carry up to five files (khayt-cloud #237), taken in a loop. Each was
 * saved as `<order>-<ms base 36>.<ext>`: two with the same extension inside one millisecond had the
 * same name, and the second silently replaced the first — the quote lost a model. Now each name
 * carries a random tag (lib/safe-names.js intakeFileName) and the write refuses to overwrite ('wx').
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { intakeFileName } = require('../lib/safe-names');

test('five files of one request in the same millisecond get five names', () => {
  const now = Date.parse('2026-12-03T10:00:00Z');
  const names = Array.from({ length: 5 }, () => intakeFileName('QUO-2026-0042-ab12', 'part.stl', now, crypto.randomBytes(4)));
  assert.equal(new Set(names).size, 5);
  for (const n of names) assert.match(n, /^QUO-2026-0042-ab12-[0-9a-z]+-[0-9a-f]{8}\.stl$/);
});

test('the name keeps only safe characters: no path, no traversal, a known extension', () => {
  const r = Buffer.from([1, 2, 3, 4]);
  assert.equal(intakeFileName('../../etc/x y', '../../a/b/Model.3MF', 36, r), 'x_y-10-01020304.3mf');
  assert.equal(intakeFileName('Q1', 'C:\\Users\\shop\\model.Step', 36, r), 'Q1-10-01020304.step');
  assert.equal(intakeFileName('Q1', 'no-extension', 36, r), 'Q1-10-01020304.bin');
  assert.equal(intakeFileName('Q1', 'weird.$$$', 36, r), 'Q1-10-01020304.bin');
  assert.equal(intakeFileName('Q1', '', 36, r), 'Q1-10-01020304.bin');
});

test("the handler writes with 'wx': a name already taken is an error, never an overwrite", () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const h = src.slice(src.indexOf("ipcMain.handle('hub:cloud-intake-take-file'"), src.indexOf("ipcMain.handle('hub:cloud-storefront-stats'"));
  assert.match(h, /safeNames\.intakeFileName\(orderId, originalName, Date\.now\(\), crypto\.randomBytes\(4\)\)/);
  assert.match(h, /writeFile\(path\.join\(orderFilesDir\(\), filename\), r\.bytes, \{ flag: 'wx' \}\)/);
  // And 'wx' does what it says, on this platform's file system.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-intake-names-'));
  try {
    const p = path.join(dir, 'same.stl');
    fs.writeFileSync(p, 'first', { flag: 'wx' });
    assert.throws(() => fs.writeFileSync(p, 'second', { flag: 'wx' }), /EEXIST/);
    assert.equal(fs.readFileSync(p, 'utf8'), 'first');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
