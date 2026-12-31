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
  assert.match(wb, /if \(target\.keepIfGood && isGoodBackupCopy\(fullPath\)\) return \{ ok: true, kept: true, path: fullPath \};/, 'today\'s GOOD copy kept, and said');
  assert.match(wb, /if \(room\.low\) return \{ ok: false, error: 'disk_low', freeBytes: room\.free \};/);
  assert.match(wb, /const wrote = await writeFileAtomic\(fullPath, encrypted\);/, 'written atomically (lib/store-io.js)');
  assert.doesNotMatch(wb, /fs\.promises\.writeFile\(fullPath/, 'no direct write over the backup');
  assert.ok(wb.indexOf('isGoodBackupCopy(fullPath)') < wb.indexOf('diskRoom('), 'a kept copy never trips the disk check');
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

test('#2956 read: good saves at 22–30, then two bad ones at 31 and 32: the last good copy (G) survives', async () => {
  const w = world();
  try {
    const t0 = Date.now() / 1000 - 3 * 3600;
    const saves = [[0, 's0'], [10, 's10'], [22, 's22'], [24, 's24'], [26, 's26'], [28, 's28'], [30, 'G'], [31, 'B1'], [32, 'B2']];
    for (const [min, id] of saves) {
      await w.io.atomicWriteStore(w.book(id));
      const at = t0 + min * 60;
      fs.utimesSync(w.fp, at, at);
    }
    assert.equal(w.which(w.fp), 'VB2');
    assert.equal(w.which(w.fp + '.prev'), 'VB1');
    assert.equal(w.which(w.fp + '.prev.1'), 'VG', 'the save before .prev is always kept');
    const older = w.io.generationPaths(w.fp).slice(1).map(w.which);
    assert.ok(older.every(Boolean), 'and two older copies behind it: ' + JSON.stringify(older));
  } finally { w.done(); }
});

/** fs whose rename is refused (EBUSY, as an antivirus holding the file) when `when(from, to)` says. */
function refusingFs(when) {
  const promises = Object.assign(Object.create(fs.promises), {
    rename: async (from, to) => {
      if (when(String(from), String(to))) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; }
      return fs.promises.rename(from, to);
    },
  });
  return Object.create(fs, { promises: { value: promises } });
}

test('#2956 read: a rename refused at ANY step of the rotation loses no older copy, and the book is still written', async () => {
  const steps = [
    ['.prev aside', (f, to) => to.endsWith('.prev.rot')],
    ['the shift down', (f, to) => to.endsWith('.prev.3')],
    ['.prev.1 into place', (f, to) => f.endsWith('.prev.rot') && to.endsWith('.prev.1')],
  ];
  for (const [name, when] of steps) {
    let refusing = false;
    const w = world(refusingFs((f, to) => refusing && when(f, to)));
    try {
      const t0 = Date.now() / 1000 - 3 * 3600;
      for (let v = 1; v <= 5; v++) { await w.io.atomicWriteStore(w.book(v)); fs.utimesSync(w.fp, t0 + v * 660, t0 + v * 660); }
      const everywhere = () => fs.readdirSync(w.dir).filter((f) => f.startsWith(path.basename(w.fp))).map((f) => w.which(path.join(w.dir, f))).filter(Boolean);
      const before = new Set(everywhere());
      refusing = true;
      await w.io.atomicWriteStore(w.book(6));
      assert.equal(w.which(w.fp), 'V6', name + ': the book is written');
      const after = new Set(everywhere());
      // When the refusal comes AFTER the shift, the oldest (V1) was pruned by count, as designed;
      // the refusal itself loses nothing.
      const pruned = name === '.prev.1 into place' ? 'V1' : null;
      for (const id of before) if (id !== 'V4' && id !== pruned) assert.ok(after.has(id), `${name}: ${id} kept, got ${JSON.stringify([...after])}`);
      if (name !== '.prev aside') assert.ok(after.has('V4'), name + ': the copy being rotated is kept too');
    } finally { w.done(); }
  }
});

test('#2956 read: a copy left aside by a stopped rotation is recovered like the rest', () => {
  const w = world();
  try {
    fs.writeFileSync(w.fp, '{ broken');
    fs.writeFileSync(w.fp + '.prev.rot', w.book('aside'));
    const rec = w.io.recoverStoreRaw();
    assert.equal(rec.source, 'prev', 'the save before .prev: told as one save lost (#2956 second read)');
    assert.equal(rec.data.printLog[0].id, 'Vaside');
  } finally { w.done(); }
});

test('#2956 read: a failed write unlinks its temp, and the disk check counts bytes', async () => {
  const promises = Object.assign(Object.create(fs.promises), {
    open: async (p, flags, mode) => {
      const fh = await fs.promises.open(p, flags, mode);
      return {
        writeFile: async () => { const e = new Error('no space'); e.code = 'ENOSPC'; throw e; },
        sync: () => fh.sync(),
        close: () => fh.close(),
      };
    },
  });
  const w = world(Object.create(fs, { promises: { value: promises } }));
  try {
    await assert.rejects(() => w.io.atomicWriteStore(w.book(1)), /no space/);
    assert.deepEqual(fs.readdirSync(w.dir).filter((f) => f.includes('.tmp')), [], 'no orphan temp');
  } finally { w.done(); }
  const src = read('main.js');
  assert.match(src, /written = Buffer\.byteLength\(serialized, 'utf8'\);/);
  assert.match(src, /diskRoom\(Buffer\.byteLength\(jsonString, 'utf8'\)\)/);
});

// ── #2956 e2e (Dec 3): the daily backup's write and the "keep today's good copy" rule ─────────
test('a 30 MB backup round-trips byte for byte through writeFileAtomic, and no temp is left', async () => {
  const w = world();
  try {
    const fp = path.join(w.dir, '2026-12-03.json');
    const text = JSON.stringify({ settings: { biz: 'متجر' }, note: 'x'.repeat(30 * 1000 * 1000) + 'ع' });
    const r = await w.io.writeFileAtomic(fp, text);
    assert.equal(r.ok, true);
    assert.equal(r.bytes, Buffer.byteLength(text, 'utf8'));
    const back = fs.readFileSync(fp);
    assert.equal(back.length, Buffer.byteLength(text, 'utf8'));
    assert.ok(back.equals(Buffer.from(text, 'utf8')), 'every byte, Arabic included');
    assert.deepEqual(fs.readdirSync(w.dir).filter((f) => f.includes('.tmp.')), []);
    assert.equal(w.io.isGoodBackupCopy(fp), true);
  } finally { w.done(); }
});

test('a 0-byte, short, truncated, non-book or oversize file never counts as a good copy', async () => {
  const w = world();
  try {
    const put = (name, body) => { const p = path.join(w.dir, name); fs.writeFileSync(p, body); return p; };
    const good = JSON.stringify({ settings: {}, printLog: [{ id: 'A' }] });
    assert.equal(w.io.isGoodBackupCopy(put('good.json', good)), true);
    assert.equal(w.io.isGoodBackupCopy(put('empty.json', '')), false, '0 bytes');
    assert.equal(w.io.isGoodBackupCopy(put('tiny.json', '{}')), false, 'short');
    assert.equal(w.io.isGoodBackupCopy(put('cut.json', good.slice(0, good.length - 5))), false, 'truncated');
    assert.equal(w.io.isGoodBackupCopy(put('notbook.json', JSON.stringify({ schemaVersion: 3, note: 'not a book at all' }))), false, 'JSON, not a book');
    assert.equal(w.io.isGoodBackupCopy(put('arr.json', JSON.stringify([{ settings: {} }, 1, 2, 3]))), false, 'an array');
    assert.equal(w.io.isGoodBackupCopy(path.join(w.dir, 'missing.json')), false, 'no file');
    // How many jobs it holds: what "Delete all jobs" compares with the book.
    const n = w.io.backupJobCount(path.join(w.dir, 'good.json'));
    assert.equal(n, (JSON.parse(good).printLog || []).length || -1);
    assert.equal(w.io.backupJobCount(put('three.json', JSON.stringify({ ...JSON.parse(good), printLog: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }))), 3);
    assert.equal(w.io.backupJobCount(path.join(w.dir, 'cut.json')), -1);
    assert.equal(w.io.isGoodBackupCopy(w.dir), false, 'a folder');
  } finally { w.done(); }
});

test('the daily handler keeps only a GOOD copy, says kept, and writes through writeFileAtomic', () => {
  const src = read('main.js');
  const h = src.slice(src.indexOf("ipcMain.handle('hub:write-backup'"), src.indexOf('// Keep only the most recent 30 backups'));
  assert.match(h, /if \(target\.keepIfGood && isGoodBackupCopy\(fullPath\)\) return \{ ok: true, kept: true, path: fullPath \};/);
  assert.match(h, /const wrote = await writeFileAtomic\(fullPath, encrypted\);\s*if \(!wrote\.ok\) return wrote;/);
  assert.doesNotMatch(h, /safeJsonParse\(fs\.readFileSync\(fullPath/, 'the old "it parses" check is gone');
  assert.ok(h.indexOf('isGoodBackupCopy(fullPath)') < h.indexOf('diskRoom('), 'a kept day needs no disk room');
});

// ── #2956 read (Dec 3): the automatic backup keeps the day's first copy; a manual one never does ──
const safeNames = require('../lib/safe-names');
const upgradeBackup = require('../lib/upgrade-backup');

test('a manual backup in the afternoon, after the morning\'s automatic one, writes a NEW file with the new content', async () => {
  const w = world();
  try {
    const taken = (n) => fs.existsSync(path.join(w.dir, n));
    const morning = new Date(2026, 11, 3, 8, 5);
    const afternoon = new Date(2026, 11, 3, 15, 30);
    // 08:05, the automatic daily backup.
    const auto = safeNames.backupFileFor('daily', morning, taken);
    assert.deepEqual(auto, { filename: '2026-12-03.json', keepIfGood: true });
    await w.io.writeFileAtomic(path.join(w.dir, auto.filename), w.book('MORNING'));
    // 12:00, the automatic one again (a second window, a relaunch): it keeps the morning's.
    const again = safeNames.backupFileFor('daily', new Date(2026, 11, 3, 12, 0), taken);
    assert.equal(again.filename, auto.filename);
    assert.equal(again.keepIfGood && w.io.isGoodBackupCopy(path.join(w.dir, again.filename)), true, 'kept');
    // 15:30, a manual backup: a new file, never the morning's, never kept.
    const manual = safeNames.backupFileFor('manual', afternoon, taken);
    assert.deepEqual(manual, { filename: '2026-12-03T1530.json', keepIfGood: false });
    await w.io.writeFileAtomic(path.join(w.dir, manual.filename), w.book('AFTERNOON'));
    assert.equal(w.which(path.join(w.dir, manual.filename)), 'VAFTERNOON', 'the new content');
    assert.equal(w.which(path.join(w.dir, auto.filename)), 'VMORNING', 'the morning copy untouched');
    // A second manual backup in the same minute is a third file, not an overwrite.
    const twice = safeNames.backupFileFor('before-restore', afternoon, taken);
    assert.deepEqual(twice, { filename: '2026-12-03T1530-2.json', keepIfGood: false });
  } finally { w.done(); }
});

test('time-stamped copies are pruned in their own pool; the dailies keep their 30; last-backup-date counts dailies only', () => {
  const days = Array.from({ length: 35 }, (_, i) => `2026-10-${String(1 + (i % 28)).padStart(2, '0')}.json`).filter((v, i, a) => a.indexOf(v) === i);
  const stamped = Array.from({ length: 50 }, (_, i) => `2026-11-01T${String(10 + Math.floor(i / 6)).padStart(2, '0')}${String((i % 6) * 10).padStart(2, '0')}.json`);
  const gone = upgradeBackup.backupsToDelete(days.concat(stamped));
  assert.equal(gone.filter((f) => f.includes('T')).length, 2, 'the newest 48 time-stamped copies stay');
  assert.ok(gone.every((f) => !days.includes(f)), 'no daily is pushed out by manual copies');
  const src = read('main.js');
  assert.match(src.slice(src.indexOf("ipcMain.handle('hub:last-backup-date'")), /filter\(f => \/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\\\.json\$\/\.test\(f\)\)/);
});

test('the handler: daily keeps a good copy, any other kind always writes; the auto backup says daily', () => {
  const src = read('main.js');
  const h = src.slice(src.indexOf("ipcMain.handle('hub:write-backup'"), src.indexOf('// Keep only the most recent 30 backups'));
  assert.match(h, /const target = kind === 'pre-clear' \? \{ filename: upgradeBackup\.preWipeBackupName\([^\n]*\), keepIfGood: false \} : safeNames\.backupFileFor\(kind, new Date\(\), \(n\) => fs\.existsSync\(path\.join\(backupsDir\(\), n\)\)\);/);
  assert.match(h, /if \(target\.keepIfGood && isGoodBackupCopy\(fullPath\)\) return \{ ok: true, kept: true, path: fullPath \};/);
  assert.match(read('renderer/app-exports.js'), /window\.hubAPI\.writeBackup\(localJson, \{ kind: 'daily' \}\)/);
  assert.match(read('preload.js'), /writeBackup: +\(json, opts\) => ipcRenderer\.invoke\('hub:write-backup', json,/);
});

test('#2956 second read: with .prev.1 locked across saves, a copy left aside is never renamed over', async () => {
  let locked = false;
  const lock = (f, to) => locked && (f.endsWith('.prev.1') || to.endsWith('.prev.1'));
  const w = world(refusingFs(lock));
  try {
    const t0 = Date.now() / 1000 - 3 * 3600;
    for (let v = 1; v <= 5; v++) { await w.io.atomicWriteStore(w.book(v)); fs.utimesSync(w.fp, t0 + v * 660, t0 + v * 660); }
    locked = true;
    await w.io.atomicWriteStore(w.book(6));
    fs.utimesSync(w.fp, t0 + 6 * 660, t0 + 6 * 660);
    const aside = w.which(w.fp + '.prev.rot');
    assert.ok(aside, 'the first locked save leaves its copy aside');
    for (let v = 7; v <= 9; v++) { await w.io.atomicWriteStore(w.book(v)); fs.utimesSync(w.fp, t0 + v * 660, t0 + v * 660); }
    assert.equal(w.which(w.fp + '.prev.rot'), aside, 'still there after three more saves');
    assert.equal(w.which(w.fp + '.prev.1'), 'V3', 'the locked copy is untouched');
    assert.ok(w.which(w.fp + '.prev.2') && w.which(w.fp + '.prev.3'), 'and the older ones too');
    locked = false;
    await w.io.atomicWriteStore(w.book(10));
    assert.equal(w.which(w.fp + '.prev.rot'), null, 'unlocked: the copy aside goes into the line');
  } finally { w.done(); }
});

test('#2956 second read: a refusal while staging the shift destroys nothing; the oldest is pruned only after staging succeeds', async () => {
  let refusing = false;
  const w = world(refusingFs((f, to) => refusing && to.endsWith('.prev.2.next')));
  try {
    const t0 = Date.now() / 1000 - 3 * 3600;
    for (let v = 1; v <= 5; v++) { await w.io.atomicWriteStore(w.book(v)); fs.utimesSync(w.fp, t0 + v * 660, t0 + v * 660); }
    const before = [w.fp + '.prev', ...w.io.generationPaths(w.fp)].map(w.which);   // V4 V3 V2 V1
    refusing = true;
    await w.io.atomicWriteStore(w.book(6));
    const all = fs.readdirSync(w.dir).filter((f) => f.startsWith(path.basename(w.fp) + '.prev')).map((f) => w.which(path.join(w.dir, f)));
    for (const id of before) assert.ok(all.includes(id), `${id} kept, got ${JSON.stringify(all)}`);
    assert.equal(w.which(w.fp + '.prev.3'), 'V1', 'the oldest is not pruned when the shift could not be staged');
    assert.deepEqual(fs.readdirSync(w.dir).filter((f) => f.endsWith('.next')), [], 'what was staged is put back');
  } finally { w.done(); }
});

test('#2956 second read: a copy staged as .next by an interrupted shift is recovered, and settled by the next save', async () => {
  const w = world();
  try {
    fs.writeFileSync(w.fp, '{ broken');
    fs.writeFileSync(w.fp + '.prev.3.next', w.book('staged'));
    assert.equal(w.io.recoverStoreRaw().data.printLog[0].id, 'Vstaged');
    await w.io.atomicWriteStore(w.book('a'));
    await w.io.atomicWriteStore(w.book('b'));
    assert.equal(w.which(w.fp + '.prev.3'), 'Vstaged', 'settled into its place');
    assert.equal(fs.existsSync(w.fp + '.prev.3.next'), false);
  } finally { w.done(); }
});
