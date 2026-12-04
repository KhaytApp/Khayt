'use strict';
/**
 * Files beside the book that hold the shop's data are only this user's (Dev Hub, Dec 4: an audit of
 * the desktop's side files after #2987). The book and the daily backups were already 0600 (lib/
 * store-io.js); restore points and the pre-update backup — whole copies of the book — and the crash
 * queue were written with the default mode. They now go through lib/private-file.js writePrivateSync:
 * a 0600 temp made exclusively ('wx'), fsync'd, renamed over.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writePrivateSync } = require('../lib/private-file.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('writePrivateSync: 0600 (off Windows), replaces a looser file, leaves no temp, opens the temp wx 0600', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-private-'));
  try {
    const p = path.join(dir, 'restore.json');
    fs.writeFileSync(p, 'old', { mode: 0o644 });
    writePrivateSync(fs, p, '{"book":1}');
    assert.equal(fs.readFileSync(p, 'utf8'), '{"book":1}');
    assert.deepEqual(fs.readdirSync(dir), ['restore.json']);
    if (process.platform !== 'win32') assert.equal(fs.statSync(p).mode & 0o777, 0o600);
    const calls = [];
    const spy = Object.assign(Object.create(fs), { openSync: (f, fl, m) => { calls.push([fl, m]); return fs.openSync(f, fl, m); } });
    writePrivateSync(spy, p, '{}');
    assert.deepEqual(calls, [['wx', 0o600]]);
    // A failure leaves the old file whole and no temp behind.
    const broken = Object.assign(Object.create(fs), { renameSync: () => { throw new Error('disk gone'); } });
    assert.throws(() => writePrivateSync(broken, p, 'NEW'), /disk gone/);
    assert.equal(fs.readFileSync(p, 'utf8'), '{}');
    assert.deepEqual(fs.readdirSync(dir), ['restore.json']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('restore points, the pre-update backup and the crash queue go through it', () => {
  const main = read('main.js');
  assert.match(main, /writePrivateSync\(fs, path\.join\(restorePointsDir\(\), filename\), JSON\.stringify\(encryptForDisk\(parsed\)\)\);/);
  assert.match(main, /writePrivateSync\(fs, TELEMETRY_QUEUE_FILE\(\), JSON\.stringify\(q\)\);/);
  assert.match(read('lib/updater.js'), /writePrivateSync\(fs, fullPath, JSON\.stringify\(encryptForDisk\(parsed\)\)\);/);
  assert.doesNotMatch(main, /fs\.promises\.writeFile\(path\.join\(restorePointsDir\(\)/);
});
