'use strict';
/**
 * Dec 3 review, item 16: "One backup generation; no disk-space check — two bad saves in a row lose
 * the good copy." The book keeps older rollbacks behind .prev, spaced in time and pruned by count;
 * recovery reaches them; a disk nearly full is said and skips the daily backup, never the save.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createStoreIo } = require('../lib/store-io');
const { safeJsonParse } = require('../lib/safe-json');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function world(fsOverride) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-gens-'));
  let held = null;
  const io = createStoreIo({ app: { getPath: () => dir }, fs: fsOverride || fs, crypto, safeJsonParse,
    safeStorage: { isEncryptionAvailable: () => false },
    getStore: () => held, onStoreUpdated: (s) => { held = s; } });
  const fp = io.dataFilePath();
  const book = (v) => JSON.stringify({ settings: {}, printLog: [{ id: 'V' + v }] });
  const which = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')).printLog[0].id; } catch (_) { return null; } };
  return { dir, io, fp, book, which, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('saves 11 minutes apart keep .prev plus three older copies, newest first, the oldest pruned', async () => {
  const w = world();
  try {
    const t0 = Date.now() / 1000 - 10 * 3600;
    for (let v = 1; v <= 6; v++) {
      await w.io.atomicWriteStore(w.book(v));
      const at = t0 + v * 11 * 60;
      fs.utimesSync(w.fp, at, at);   // as though this save happened 11 minutes after the last
    }
    assert.equal(w.which(w.fp), 'V6');
    assert.equal(w.which(w.fp + '.prev'), 'V5');
    assert.deepEqual(w.io.generationPaths(w.fp).map(w.which), ['V4', 'V3', 'V2'], 'V1 pruned by count');
    assert.equal(fs.existsSync(w.fp + '.prev.4'), false);
  } finally { w.done(); }
});

test('a burst of saves does not push the good copies out: .prev.1 moves only when 10 minutes older', async () => {
  const w = world();
  try {
    const t0 = Date.now() / 1000 - 3600;
    await w.io.atomicWriteStore(w.book('good'));
    fs.utimesSync(w.fp, t0, t0);
    await w.io.atomicWriteStore(w.book('good2'));
    fs.utimesSync(w.fp, t0 + 60, t0 + 60);
    // Twenty bad saves within seconds of each other.
    for (let i = 0; i < 20; i++) await w.io.atomicWriteStore(w.book('bad' + i));
    const kept = [w.fp + '.prev', ...w.io.generationPaths(w.fp)].map(w.which);
    assert.ok(kept.includes('Vgood'), 'a good copy survives the burst: ' + JSON.stringify(kept));
  } finally { w.done(); }
});

test('recovery reaches an older copy when the book and .prev will not read, and says it was older', async () => {
  const w = world();
  try {
    const t0 = Date.now() / 1000 - 3600;
    for (let v = 1; v <= 4; v++) { await w.io.atomicWriteStore(w.book(v)); fs.utimesSync(w.fp, t0 + v * 700, t0 + v * 700); }
    fs.writeFileSync(w.fp, '{ broken');
    fs.writeFileSync(w.fp + '.prev', '{ broken too');
    fs.utimesSync(w.fp + '.prev', t0 + 4 * 700, t0 + 4 * 700);
    const rec = w.io.recoverStoreRaw();
    assert.equal(rec.source, 'older');
    assert.equal(rec.data.printLog[0].id, 'V2', 'the newest older copy');
    assert.equal(rec.existed, true);
    // A book whose only surviving copy is an older one still "existed": never the setup wizard.
    for (const f of fs.readdirSync(w.dir)) if (!f.includes('.prev.')) fs.rmSync(path.join(w.dir, f), { force: true });
    assert.equal(w.io.recoverStoreRaw().existed, true);
  } finally { w.done(); }
});

test('diskRoom: low under three times the book, never under 100 MB; unknown is never low', () => {
  const MB = 1024 * 1024;
  const fake = (free) => Object.assign(Object.create(fs), { statfsSync: () => ({ bavail: free, bsize: 1 }) });
  const at = (free, size) => { const w = world(fake(free)); try { return w.io.diskRoom(size); } finally { w.done(); } };
  assert.deepEqual(at(50 * MB, 1 * MB), { free: 50 * MB, low: true }, 'the 100 MB floor');
  assert.equal(at(200 * MB, 1 * MB).low, false);
  assert.equal(at(140 * MB, 50 * MB).low, true, '3 × a 50 MB book');
  assert.equal(at(160 * MB, 50 * MB).low, false);
  const none = world(Object.assign(Object.create(fs), { statfsSync: () => { throw new Error('nope'); } }));
  try { assert.deepEqual(none.io.diskRoom(1), { free: null, low: false }); } finally { none.done(); }
});

test('main: the save always runs and reports a low disk; the daily backup keeps today\'s good copy, skips on a low disk, and is written atomically', () => {
  const src = read('main.js');
  const save = src.slice(src.indexOf("ipcMain.handle('hub:save-store'"), src.indexOf("ipcMain.handle('hub:save-store'") + 6000);
  assert.match(save, /const room = diskRoom\(written\);\n\s+if \(room\.low\) \{ out\.diskLow = true; out\.freeBytes = room\.free; \}\n\s+return out;/);
  const wb = src.slice(src.indexOf("ipcMain.handle('hub:write-backup'"), src.indexOf("ipcMain.handle('hub:last-backup-date'"));
  assert.match(wb, /if \(st\.size > 2 && safeJsonParse\(fs\.readFileSync\(fullPath, 'utf8'\)\)\) return fullPath;/, 'today\'s good copy kept');
  assert.match(wb, /if \(room\.low\) return \{ ok: false, error: 'disk_low', freeBytes: room\.free \};/);
  assert.match(wb, /await fh\.sync\(\); \} finally \{ await fh\.close\(\); \}\n\s+await fs\.promises\.rename\(tmp, fullPath\);/);
  assert.doesNotMatch(wb, /fs\.promises\.writeFile\(fullPath/, 'no direct write over the backup');
  assert.ok(wb.indexOf('return fullPath;') < wb.indexOf('diskRoom('), 'a kept copy never trips the disk check');
});

test('window: the disk warning is said once a session; a skipped backup says skipped, not failed; an older recovery is an error', () => {
  const st = read('renderer/app-state.js');
  assert.match(st, /if \(res && res\.diskLow\) warnDiskLowOnce\(res\.freeBytes\);/);
  assert.match(st, /function warnDiskLowOnce\(freeBytes\) \{\n\s+if \(_diskLowSaid\) return;\n\s+_diskLowSaid = true;/);
  assert.match(st, /store\.__recovered === 'older' \? 'store\.recovered_older'/);
  const ex = read('renderer/app-exports.js');
  assert.match(ex, /r\.error === 'disk_low'[\s\S]{0,300}warnDiskLowOnce\(r\.freeBytes\)[\s\S]{0,200}set\.backup_skipped_disk/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const s = read(`renderer/locales/${l}.js`);
    for (const k of ['disk.low', 'set.backup_skipped_disk', 'store.recovered_older']) assert.ok(s.includes(`"${k}"`), l + ' ' + k);
    assert.match(s, /"disk\.low": "[^"]*\{free\}/, l);
  }
});
