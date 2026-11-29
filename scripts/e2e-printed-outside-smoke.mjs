/**
 * E2E: "Printed outside Khayt…" (Figma page 29, frame 6; the Mac's #2751),
 * with real clicks. Sample data only.
 *
 * A job printed from the U1's own screen: the job page's More menu offers it,
 * the sheet reads the printer's history and camera folder (here a stand-in:
 * main.js honours KHAYT_E2E_PRINTER_READS only in an unpackaged build), and
 * "Keep with this job" sets the printer and the time-lapse in one save, with
 * no printRun. "Mark the job finished" then runs the ordinary finish. A quote
 * is not offered it; a job that has a time-lapse keeps its own.
 *
 * Run: npm run test:e2e:printedoutside
 */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { launchApp, dismissWizard, makeUserDataDir, switchTab } from './e2e/helpers.mjs';

const ok = (c, m) => { if (!c) throw new Error('ASSERT FAILED: ' + m); console.log('  ✓ ' + m); };
const shot = process.env.KHAYT_SHOT_DIR || '';

// The U1's answers, the shapes lib/webcam.js matchTimelapse was measured on.
const START = Math.floor(Date.now() / 1000) - 3 * 3600;
const stamp = (s) => new Date(s * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14);
const reads = {
  '/server/history/list?limit=10': { result: { count: 3, jobs: [
    { job_id: '0000A1', filename: 'SB_SPHERE_BOLT_PLA_18m.gcode', status: 'completed', start_time: START, end_time: START + 1080, print_duration: 1080 },
    { job_id: '0000A0', filename: 'Gold_Whip_Handle.gcode', status: 'cancelled', start_time: START - 13000, end_time: START - 12800, print_duration: 180 },
    { job_id: '00009E', filename: 'Cable_Clip_x8.gcode', status: 'completed', start_time: START - 90000, end_time: START - 86880, print_duration: 3120 },
  ] } },
  '/server/files/list?root=camera': { result: [
    { path: `SB_SPHERE_BOLT_PLA_18m_${stamp(START)}.mp4`, modified: START + 1115, size: 35651584 },
    { path: `SB_SPHERE_BOLT_PLA_18m_${stamp(START)}.jpg`, modified: START + 1081, size: 90000 },
  ] },
};
const readsFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-e2e-reads-')), 'reads.json');
fs.writeFileSync(readsFile, JSON.stringify(reads));
process.env.KHAYT_E2E_PRINTER_READS = readsFile;

const { electronApp, window } = await launchApp(makeUserDataDir());
let failed = false;
const job = (id) => window.evaluate((i) => {
  const o = printLog.find((x) => x.id === i);
  return { machineId: o.machineId || null, video: (o.printerTimelapse && o.printerTimelapse.video) || null,
    lapseMachine: (o.printerTimelapse && o.printerTimelapse.machineId) || null, runs: (o.printRuns || []).length,
    status: o.status, finished: KhaytOrderStatus.isFinished(o) };
}, id);
const openMenu = async (id) => {
  await window.evaluate((i) => { document.querySelector('#modalMount [data-act="cancel"]')?.click(); openJobPage(i); }, id);
  await window.waitForSelector('#jobPage .jp-more', { timeout: 8000 });
  await window.evaluate(() => { document.querySelector('#jobPage .jp-more').open = true; });
};
// Isolates (U+2068/U+2069) keep a figure's own direction inside Arabic; they are invisible, so read without them.
const runs = () => window.evaluate(() => [...document.querySelectorAll('#modalMount .pout-run')].map((r) => r.innerText.replace(/[\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim()));

try {
  await dismissWizard(window);
  await window.evaluate(() => {
    settings.mode = 'professional'; settings.currency = 'SAR'; settings.enableVat = false;
    KhaytShell.applyMode();
    machines.push(
      { id: 'M-U1', name: 'Baby U1', color: '#22c55e', printerModelName: 'Snapmaker U1', printerApi: { type: 'moonraker', host: '192.168.1.20' } },
      { id: 'M-X1', name: 'Bambu X1C', color: '#3b82f6', printerModelName: 'Bambu Lab X1 Carbon', printerApi: { type: 'bambu', host: '192.168.1.21', serial: 'SN', accessCode: 'x' } },
    );
    const base = (id, status, extra) => Object.assign({
      id, jobNumber: id, status, currency: 'SAR', date: '2026-11-28', project: 'SB Sphere Bolt', price: 50, paidAmount: 0,
      material: 'PLA', statusHistory: [{ status, at: '2026-11-28T08:00:00Z' }],
      parts: [{ name: 'bolt.stl', material: 'PLA', qty: 1, printWeight: 20, baseCost: 5 }],
    }, extra || {});
    printLog.unshift(base('OUT-1', 'printing'), base('OUT-Q', 'quote'), base('OUT-2', 'pending'),
      base('OUT-3', 'pending', { printerTimelapse: { machineId: 'M-U1', video: 'Earlier_20260101000000.mp4', at: '2026-01-01T00:00:00Z' } }));
    saveAll();
    return flushSave();
  });
  await switchTab(window, 'logs-tab');

  // A quote is not offered it.
  await openMenu('OUT-Q');
  ok(!(await window.$('#jobPage [data-jp="outside"]')), 'a quote has no "Printed outside Khayt…"');

  for (const lang of ['en', 'ar']) {
    await window.evaluate((l) => { if (typeof i18n !== 'undefined') i18n.set(l); }, lang);
    await openMenu(lang === 'en' ? 'OUT-1' : 'OUT-2');
    const item = await window.$('#jobPage [data-jp="outside"]');
    ok(!!item, `${lang}: the job page's More menu offers it`);
    if (lang === 'en') ok(/Printed outside Khayt…/.test(await item.innerText()), 'its words');
    await item.click();
    await window.waitForSelector('#modalMount .pout-run', { timeout: 10_000 });
    const list = await runs();
    ok(list.length === 3, `${lang}: the U1's three ended prints are listed (${list.length})`);
    ok(await window.evaluate(() => [...document.querySelectorAll('#modalMount [data-pout="machine"] option')].map((o) => o.value).join(',')) === 'M-U1',
      `${lang}: only the printer that keeps a history is offered`);
    ok(await window.evaluate(() => document.querySelector('#modalMount [data-act="save"]').disabled), `${lang}: nothing is kept until a print is chosen`);
    if (lang === 'en') {
      ok(/SB_SPHERE_BOLT_PLA_18m\.gcode/.test(list[0]) && /Finished/.test(list[0]) && /18 min/.test(list[0]) && /Time-lapse · 34 MB/.test(list[0]), `print 1: finished, 18 min, its time-lapse (${list[0]})`);
      ok(/Cancelled/.test(list[1]) && !/Time-lapse/.test(list[1]), 'print 2: cancelled, no time-lapse');
    } else {
      ok(await window.evaluate(() => getComputedStyle(document.querySelector('#modalMount .pout')).direction) === 'rtl', 'ar: the sheet runs right to left');
      // "34 MB" inside an Arabic line stays "34 MB", not "MB 34" (bidi): the size is isolated.
      ok(await window.evaluate(() => /\u206834 MB\u2069/.test(document.querySelector('#modalMount .pout-lapse').textContent)), 'ar: the size keeps its own order inside Arabic');
      ok(await window.evaluate(() => /\u2068SB Sphere Bolt · OUT-2\u2069/.test(document.querySelector('#modalMount .pout-for').textContent)), 'ar: the job keeps its own order inside Arabic');
    }
    await window.click('#modalMount .pout-run input[value="0000A1"]');
    ok(await window.$('#modalMount [data-pout="keepLapse"]') !== null, `${lang}: a print with a time-lapse offers to keep it`);
    if (shot) await (await window.$('#modalMount .modal')).screenshot({ path: path.join(shot, `printed-outside-${lang}.png`) });
    if (lang === 'en') await window.click('#modalMount [data-pout="finish"]');
    await window.click('#modalMount [data-act="save"]');
    const id = lang === 'en' ? 'OUT-1' : 'OUT-2';
    await window.waitForFunction((i) => printLog.find((o) => o.id === i).machineId === 'M-U1', id, { timeout: 10_000 });
    const after = await job(id);
    ok(after.machineId === 'M-U1' && after.lapseMachine === 'M-U1' && /^SB_SPHERE_BOLT_PLA_18m_\d{14}\.mp4$/.test(after.video) && after.runs === 0,
      `${lang}: one save: the printer and the time-lapse (names, no URL), no printRun (${JSON.stringify(after)})`);
    if (lang === 'en') {
      // "Mark the job finished": the ordinary finish, which asks what the job took.
      await window.waitForSelector('#modalMount .modal', { timeout: 5_000 });
      ok(!(await window.$('#modalMount .pout')), 'the ordinary finish opens its own sheet');
      await window.click('#modalMount [data-act="save"]');
      await window.waitForFunction(() => KhaytOrderStatus.isFinished(printLog.find((o) => o.id === 'OUT-1')), null, { timeout: 5_000 });
      ok((await job('OUT-1')).finished, 'and the job is finished');
    } else {
      ok(!(await job('OUT-2')).finished, 'ar: not asked to finish: the status is left as it was');
    }
  }

  // A job that already has a time-lapse keeps its own; it is not offered another.
  await window.evaluate(() => i18n.set('en'));
  await openMenu('OUT-3');
  await window.click('#jobPage [data-jp="outside"]');
  await window.waitForSelector('#modalMount .pout-run', { timeout: 10_000 });
  await window.click('#modalMount .pout-run input[value="0000A1"]');
  ok(!(await window.$('#modalMount [data-pout="keepLapse"]')), 'a job with a time-lapse is not offered another');
  await window.click('#modalMount [data-act="save"]');
  await window.waitForFunction(() => printLog.find((o) => o.id === 'OUT-3').machineId === 'M-U1', null, { timeout: 10_000 });
  ok((await job('OUT-3')).video === 'Earlier_20260101000000.mp4', 'and it keeps its own');

  console.log('e2e-printed-outside: ok');
} catch (err) {
  failed = true;
  console.error('e2e-printed-outside FAILED:', err && err.message);
} finally {
  await electronApp.close();
  process.exit(failed ? 1 : 0);
}
