#!/usr/bin/env node
/**
 * E2E: Library Health and Find Similar on the desktop library.
 *
 * The rules are unit-tested (test/library-health.test.js,
 * test/library-similar.test.js). What only a running app can show is the
 * wiring: the disk is asked through hub:printlib-list (stubbed here — the
 * real one reads userData, and a missing file is the case under test), the
 * groups reach the panel with the right counts, Show puts a group on the
 * grid, and Find Similar narrows the grid to a model's geometric twin and
 * leaves an unrelated model out. Every press is a real click.
 *
 * And finding duplicates (Mac file page 44, frame F), in light, dark and
 * Arabic: the button is drawn amber with its count, and both it and a card's
 * "Compare" open Health on the copies. With KHAYT_SHOT_DIR set each look is
 * also saved as a picture, which CI keeps for a few days.
 *
 * Requires display (use xvfb-run on Linux CI).
 */
import fs from 'fs';
import path from 'path';
import { dismissWizard, launchApp, makeUserDataDir, switchTab } from './e2e/helpers.mjs';

const userData = makeUserDataDir();
let electronApp;
const shots = process.env.KHAYT_SHOT_DIR || '';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const KEY = '1000:5000:40x30x20';

function rec(id, name, o = {}) {
  return {
    id, name, originalName: id + '.stl', createdAt: Date.now(), updatedAt: Date.now(),
    sourceFile: { filename: id + '.stl', originalName: id + '.stl', size: 1000, ext: 'stl', kind: 'model' },
    parsed: { printTimeMins: 60, filamentGrams: 20 }, colors: [], tags: ['e2e'], folder: '',
    thumb: 'thumb' in o ? o.thumb : PNG, contentHash: o.hash || ('hash-' + id),
    geometryKey: 'key' in o ? o.key : null, group: o.group || '',
  };
}

async function stubDisk() {
  await electronApp.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('hub:printlib-list');
    // Every model's file is on disk except E2E-MISS's.
    ipcMain.handle('hub:printlib-list', async (_e, id) => (id === 'E2E-MISS'
      ? []
      : [{ filename: id + '.stl', fullPath: '/nonexistent/' + id + '.stl', size: 1000, tiered: false }]));
    ipcMain.removeHandler('hub:printlib-status');
    ipcMain.handle('hub:printlib-status', async () => ({ ok: true, reason: 'ok', root: '/nonexistent' }));
  });
}

async function seed(window) {
  await window.evaluate(([records]) => {
    printFiles.length = 0;
    for (const r of records) printFiles.push(r);
    renderPrintFiles();
  }, [[
    rec('E2E-MISS', 'Lost bracket', { key: '500:900:10x10x10' }),
    rec('E2E-NOPIC', 'Plain hook', { thumb: null, key: '600:800:12x12x12' }),
    rec('E2E-LEFT', 'Arm left', { key: KEY, group: 'Robots' }),
    rec('E2E-RIGHT', 'Arm right', { key: KEY, group: 'Robots' }),
    rec('E2E-GEAR', 'Gear', { key: '20:3:300x2x1', group: 'Parts' }),
  ]]);
}

const shownIds = (window) => window.evaluate(() =>
  [...document.querySelectorAll('#pfList .pf-card')].map((c) => c.dataset.id));

async function testHealthCounts(window) {
  await window.click('[data-act="pf-health"]');
  await window.waitForSelector('#pfHealth .pf-hg[data-kind="missing"]');
  const groups = await window.evaluate(() => Object.fromEntries(
    [...document.querySelectorAll('#pfHealth .pf-hg')].map((s) => [s.dataset.kind, {
      n: s.querySelector('.pf-hg-n')?.textContent.trim(),
      ids: [...s.querySelectorAll('.pf-hg-list li[data-id]')].map((li) => li.dataset.id),
    }])));
  if (!groups.missing || groups.missing.n !== '1' || groups.missing.ids.join() !== 'E2E-MISS') {
    throw new Error('missing group wrong: ' + JSON.stringify(groups.missing));
  }
  if (!groups.noPicture || groups.noPicture.n !== '1' || groups.noPicture.ids.join() !== 'E2E-NOPIC') {
    throw new Error('no-picture group wrong: ' + JSON.stringify(groups.noPicture));
  }
  // The mirrored pair is a look, never a duplicate.
  if (!groups.looksSame || groups.looksSame.n !== '2') throw new Error('looks-same group wrong: ' + JSON.stringify(groups.looksSame));
  if (groups.sameFile) throw new Error('different bytes were called the same file');
  const title = await window.textContent('#pfHealth .pf-hg[data-kind="missing"] .pf-hg-title');
  if (!/computer/i.test(title || '') || /\bMac\b/.test(title || '')) throw new Error('the desktop should not say "Mac": ' + title);

  // Show in Library puts exactly that group on the grid.
  await window.click('[data-act="pf-health-show"][data-kind="missing"]');
  await window.waitForSelector('#pfFocusChip');
  const ids = await shownIds(window);
  if (ids.join() !== 'E2E-MISS') throw new Error('Show in Library showed ' + ids.join());
  await window.click('[data-act="pf-focus-clear"]');
  await window.waitForSelector('#pfFocusChip', { state: 'detached' });
  if ((await shownIds(window)).length !== 5) throw new Error('clearing the focus did not bring the library back');
}

async function testFindSimilar(window) {
  await window.click('.pf-card[data-id="E2E-LEFT"] details.ovf > summary');
  await window.click('.pf-card[data-id="E2E-LEFT"] [data-act="pf-similar"]');
  await window.waitForSelector('#pfFocusChip');
  const ids = await shownIds(window);
  if (ids[0] !== 'E2E-LEFT') throw new Error('the model asked about should lead: ' + ids.join());
  if (!ids.includes('E2E-RIGHT')) throw new Error('its geometric twin was not found: ' + ids.join());
  if (ids.includes('E2E-GEAR')) throw new Error('an unrelated model was offered as similar: ' + ids.join());
  const note = await window.evaluate(() => document.querySelector('.pf-focus-note')?.textContent || '');
  if (!/mirror/i.test(note)) throw new Error('a same-shape match must carry the mirror caveat: ' + note);
}

async function shot(window, name) {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  await window.screenshot({ path: path.join(shots, `duplicates-${name}.png`) });
}

async function testDuplicates(window) {
  const looks = [
    { name: 'light', theme: 'light', lang: 'en' },
    { name: 'dark', theme: 'dark', lang: 'en' },
    { name: 'arabic', theme: 'light', lang: 'ar' },
  ];
  await window.evaluate((records) => {
    printFiles.length = 0;
    for (const r of records) printFiles.push(r);
    renderPrintFiles();
  }, [
    rec('E2E-BENCHY', 'Benchy', { hash: 'same-1' }), rec('E2E-BENCHY2', 'Benchy (1)', { hash: 'same-1' }),
    rec('E2E-HOOK', 'Wall hook', { hash: 'same-2' }), rec('E2E-HOOK2', 'Wall hook copy', { hash: 'same-2' }),
    rec('E2E-ALONE', 'Gear', {}),
  ]);
  for (const { name, theme, lang } of looks) {
    await window.evaluate(([th, l]) => {
      applyTheme(th);
      i18n.set(l);
      document.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr';
      renderPrintFiles();
    }, [theme, lang]);
    await window.waitForSelector('.pf-dups-btn .pf-dups-n');
    await window.waitForTimeout(400); // colour transitions
    const btn = await window.evaluate(() => {
      const b = document.querySelector('.pf-dups-btn'), n = b.querySelector('.pf-dups-n');
      const health = document.querySelector('[data-act="pf-health"]');
      return {
        n: n.textContent.trim(), says: b.textContent.trim(), key: t('plib.dups'), back: getComputedStyle(b).backgroundColor,
        same: getComputedStyle(b).color === getComputedStyle(health).color, ink: getComputedStyle(n).color, fill: getComputedStyle(n).backgroundColor,
        compares: [...document.querySelectorAll('.pf-dup-compare')].map((c) => c.dataset.id).sort(),
        line: [...document.querySelectorAll('.pf-dup-compare')].every((c) => getComputedStyle(c).color === getComputedStyle(c.parentElement).color),
      };
    });
    if (btn.n !== '4' || !btn.says.startsWith(btn.key)) throw new Error(`${name}: the button should count four copies: ` + JSON.stringify(btn));
    if (btn.back === 'rgba(0, 0, 0, 0)' || btn.same) throw new Error(`${name}: the button is not drawn amber: ` + JSON.stringify(btn));
    if (btn.ink === btn.fill) throw new Error(`${name}: the count cannot be read: ` + JSON.stringify(btn));
    if (btn.compares.join() !== 'E2E-BENCHY,E2E-BENCHY2,E2E-HOOK,E2E-HOOK2' || !btn.line) throw new Error(`${name}: Compare on the wrong cards or in the wrong colour: ` + JSON.stringify(btn));
    await shot(window, `${name}-library`);

    // The button: Health opens on the copies.
    await window.click('.pf-dups-btn');
    await window.waitForSelector('#pfHealth .pf-hg[data-kind="sameFile"]');
    const count = (await window.textContent('#pfHealth .pf-hg[data-kind="sameFile"] .pf-hg-n')).trim();
    if (count !== btn.n) throw new Error(`${name}: Health counts ${count}, the button ${btn.n}`);
    await window.click('[data-act="pf-health-back"]');

    // A card's Compare: its own pair first, and that card marked.
    await window.click('.pf-dup-compare[data-id="E2E-HOOK"]');
    await window.waitForSelector('#pfHealth .pf-hg[data-kind="sameFile"] li.is-focus');
    const got = await window.evaluate(() => ({
      ids: [...document.querySelectorAll('#pfHealth .pf-hg[data-kind="sameFile"] li[data-id]')].map((li) => li.dataset.id),
      marked: [...document.querySelectorAll('#pfHealth li.is-focus')].map((li) => li.dataset.id),
    }));
    if (got.ids.slice(0, 2).sort().join() !== 'E2E-HOOK,E2E-HOOK2') throw new Error(`${name}: Compare did not lead with the card's own pair: ` + JSON.stringify(got));
    if (got.marked.join() !== 'E2E-HOOK') throw new Error(`${name}: Compare marked ${got.marked.join()}`);
    await window.waitForTimeout(600); // the smooth scroll
    await shot(window, `${name}-compare`);
    await window.click('[data-act="pf-health-back"]');
  }
}

try {
  ({ electronApp } = await launchApp(userData));
  const window = await electronApp.firstWindow();
  window.setDefaultTimeout(60_000);
  await dismissWizard(window);
  await stubDisk();
  await switchTab(window, 'printfiles-tab');
  await seed(window);

  await testHealthCounts(window);
  await testFindSimilar(window);
  await window.click('[data-act="pf-focus-clear"]');
  await testDuplicates(window);

  console.log('e2e-library-health: ok (missing + no-picture counted, Show focuses, Find Similar finds the twin and not the gear, Duplicates counts and compares in light, dark and Arabic)');
} finally {
  if (electronApp) await electronApp.close().catch(() => {});
  fs.rmSync(userData, { recursive: true, force: true });
}
