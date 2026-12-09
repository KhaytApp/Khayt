#!/usr/bin/env node
/**
 * A backup must accept any store the app is willing to save.
 *
 * `hub:write-backup` refused anything over 20 MB while `hub:save-store` accepts
 * 50 MB. A shop in between went on saving normally and silently stopped being
 * backed up — and the same gate sat on the iCloud copy, on restore points, and
 * on the pre-update snapshot, so every net switched off at once, at exactly the
 * size where a shop has the most to lose.
 *
 * The unit test drives the renderer's reporting with a stub. This drives the
 * real IPC in a real app: a 30 MB payload used to come back refused.
 */
import fs from 'fs';
import path from 'path';
import { dismissWizard, launchApp, makeUserDataDir } from './e2e/helpers.mjs';

const userData = makeUserDataDir();
let electronApp;
let failed = 0;
const say = (ok, what) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };

try {
  let window;
  ({ electronApp, window } = await launchApp(userData));
  await dismissWizard(window);

  // ~30 MB of JSON: over the old 20 MB backup gate, under the 50 MB store ceiling.
  // The app's OWN book, padded: hub:write-backup guards a backup against the book on disk
  // (guardedSnapshot), and a payload that is not a book (no settings) is refused as soon as
  // there IS a book on disk. The old `{ schemaVersion, note }` passed only while the app had
  // not saved yet, so it failed when the first save won the race (CI, Nov 30: "Invalid JSON
  // in backup data"). The book is flushed first, so the guard always runs, as for a shop.
  // The app takes the day's first backup when it opens (renderer/app-exports.js maybeAutoBackup),
  // and a good copy already written today is KEPT (main.js hub:write-backup, Dec 3 review item 16).
  // So the day's copy is removed first: this checks the first backup of a day, at 30 MB.
  //
  // DETERMINISTIC (CI flake, Dec 5, run 47500542957): the app's boot backup is NOT awaited by
  // anything (app-boot.js calls maybeAutoBackup and moves on). Clearing the folder while it was
  // still on its way let it land AFTER the clear, so the 30 MB write below was, correctly, KEPT over
  // that small good copy ({ kept: true }, "0.0 MB"). So: wait until the boot backup has LANDED —
  // today's file is there and no atomic-write temp is left — and only then clear it. The app runs
  // maybeAutoBackup once, at boot, so nothing writes the day's copy after that.
  // And the day is the APP's local day (localDateStr, what main names the file by), never the
  // UTC day: the two differ for hours either side of midnight in any zone but UTC.
  const backupsDir = path.join(userData, 'backups');
  const appDay = await window.evaluate(() => localDateStr());
  const dailyName = `${appDay}.json`;
  const tempsLeft = () => fs.existsSync(backupsDir) && fs.readdirSync(backupsDir).some((f) => /\.tmp\.\d+\.\d+$/.test(f));
  const autoBackupOn = await window.evaluate(() => !!(typeof settings !== 'undefined' && settings.autoBackup));
  if (autoBackupOn) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline && !(fs.existsSync(path.join(backupsDir, dailyName)) && !tempsLeft())) {
      await new Promise((r) => setTimeout(r, 100));
    }
    say(fs.existsSync(path.join(backupsDir, dailyName)), `the app's own boot backup landed first (${dailyName})`);
  }
  const clearToday = () => {
    if (!fs.existsSync(backupsDir)) return;
    for (const f of fs.readdirSync(backupsDir)) if (/^\d{4}-\d{2}-\d{2}\.json$/.test(f)) fs.unlinkSync(path.join(backupsDir, f));
  };
  await window.evaluate(async () => { if (typeof flushSave === 'function') await flushSave(); });
  clearToday();
  say(!fs.existsSync(path.join(backupsDir, dailyName)) && !tempsLeft(), 'the day starts with no copy and nothing on its way');
  const r = await window.evaluate(async () => {
    if (typeof flushSave === 'function') await flushSave();
    const big = buildStoreSnapshot();
    big.note = 'x'.repeat(30 * 1000 * 1000);
    const json = JSON.stringify(big);
    const res = await window.hubAPI.writeBackup(json);
    return { bytes: json.length, res };
  });

  console.log(`payload ${(r.bytes / 1e6).toFixed(1)} MB → ${JSON.stringify(r.res).slice(0, 120)}`);
  say(r.bytes > 20e6 && r.bytes < 50e6, 'the payload sits between the two old ceilings');
  say(r.res && r.res.ok !== false, 'a 30 MB store was accepted for backup');

  // And it is really on disk, not merely reported: the DAILY file of the app's own day (a manual
  // backup's stamped name starts with the same day, so the name is matched whole).
  const dir = backupsDir;
  const onDisk = fs.existsSync(path.join(dir, dailyName)) ? [dailyName] : [];
  const size = onDisk.length ? fs.statSync(path.join(dir, onDisk[0])).size : 0;
  say(onDisk.length > 0, `a backup file was written (${onDisk.join(',') || 'none'})`);
  say(size > 20e6, `the file holds the whole store (${(size / 1e6).toFixed(1)} MB)`);
  say(!(r.res && r.res.kept), 'it was written, not kept over');

  // A second backup the same day keeps the first, and SAYS so; the file is unchanged.
  const again = await window.evaluate(async () => window.hubAPI.writeBackup(JSON.stringify(buildStoreSnapshot())));
  const after = onDisk.length ? fs.statSync(path.join(dir, onDisk[0])).size : 0;
  say(again && again.kept === true && after === size, `a second backup the same day keeps the first (${JSON.stringify(again).slice(0, 80)})`);

  // A MANUAL backup the same day is never kept: it writes a new, time-stamped file with the new content.
  const manual = await window.evaluate(async () => {
    const book = buildStoreSnapshot();
    book.note = 'manual-' + Date.now();
    return window.hubAPI.writeBackup(JSON.stringify(book), { kind: 'manual' });
  });
  const stamped = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}T\d{4}(-\d+)?\.json$/.test(f)) : [];
  say(typeof manual === 'string' && !(manual && manual.kept) && stamped.length === 1,
    `a manual backup writes its own file (${stamped.join(',') || 'none'})`);
  say(fs.statSync(path.join(dir, onDisk[0])).size === size, 'and the day\'s automatic copy is untouched');

  console.log(failed ? `\n${failed} check(s) failed` : '\nbackup size ok — the net covers every store that can be saved');
} finally {
  if (electronApp) await electronApp.close();
}
process.exit(failed ? 1 : 0);
