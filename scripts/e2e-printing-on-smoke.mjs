/**
 * E2E: "Printing on" in the job sheet (Figma page 29, frame 5; the Mac's
 * EditJobSheet, #2745), with real clicks. Sample data only.
 *
 * A print started outside Khayt has no printer on its job, so its finish photo
 * and time-lapse cannot find it. A PRINTING job's sheet offers the printers in
 * service; with none chosen it says Khayt does not know the printer, with one
 * chosen it says the photo and time-lapse are kept with the job. Save sets
 * machineId only (no printRun, no status change), and only if the job is still
 * printing. A job that is not printing is not asked.
 *
 * Run: npm run test:e2e:printingon
 */
import path from 'node:path';
import { launchApp, dismissWizard, makeUserDataDir, switchTab } from './e2e/helpers.mjs';

const ok = (c, m) => { if (!c) throw new Error('ASSERT FAILED: ' + m); console.log('  ✓ ' + m); };
const shot = process.env.KHAYT_SHOT_DIR || '';
const { electronApp, window } = await launchApp(makeUserDataDir());
let failed = false;
const job = (id) => window.evaluate((i) => {
  const o = printLog.find((x) => x.id === i);
  return { machineId: o.machineId || null, status: o.status, runs: (o.printRuns || []).length, notes: o.notes || '' };
}, id);
const sheet = '#modalMount .job-sheet';
const open = async (id) => {
  await window.evaluate((i) => openJobSheet(i), id);
  await window.waitForSelector(sheet, { state: 'visible', timeout: 5_000 });
};
const save = async () => {
  await window.click('#modalMount [data-act="save"]');
  await window.waitForFunction(() => !document.querySelector('#modalMount .job-sheet'), null, { timeout: 5_000 });
};
const line = () => window.evaluate(() => {
  const p = document.querySelector('#modalMount [data-js-printing-on]');
  return p ? { kind: p.dataset.jsPrintingOn, text: p.innerText.trim() } : null;
});

try {
  await dismissWizard(window);
  await window.evaluate(() => {
    settings.mode = 'professional'; settings.currency = 'SAR'; settings.enableVat = false;
    KhaytShell.applyMode();
    machines.push(
      { id: 'M-U1', name: 'Baby U1', color: '#22c55e', printerModelName: 'Snapmaker U1' },
      { id: 'M-OLD', name: 'Old Ender', color: '#999999', status: 'retired', retiredAt: '2026-01-01' },
      { id: 'M-SVC', name: 'In for service', color: '#f97316', isOffline: true },
    );
    const base = (id, status) => ({
      id, jobNumber: id, status, currency: 'SAR', date: '2026-11-28', project: 'SB Sphere Bolt', price: 50, paidAmount: 0,
      material: 'PLA', statusHistory: [{ status, at: '2026-11-28T08:00:00Z' }],
      parts: [{ name: 'bolt.stl', material: 'PLA', qty: 1, printWeight: 20, baseCost: 5 }],
    });
    printLog.unshift(base('PO-1', 'printing'), base('PO-2', 'pending'), base('PO-3', 'printing'));
    saveAll();
    return flushSave();
  });
  await switchTab(window, 'logs-tab');

  for (const lang of ['en', 'ar']) {
    await window.evaluate((l) => { if (typeof i18n !== 'undefined') i18n.set(l); }, lang);
    await window.evaluate(() => { printLog.find((o) => o.id === 'PO-1').machineId = undefined; });

    // NOT CHOSEN: the in-service printers only, and the warning.
    await open('PO-1');
    const opts = await window.evaluate(() => [...document.querySelectorAll('#modalMount [data-js="printingOn"] option')].map((o) => o.value));
    ok(opts.length === 2 && opts[0] === '' && opts[1] === 'M-U1', `${lang}: "Printing on" offers the printers in service only (${opts.join(',')})`);
    let l = await line();
    ok(l && l.kind === 'unknown', `${lang}: with none chosen, it says Khayt does not know the printer`);
    if (lang === 'en') ok(/does not know which printer/.test(l.text), 'the warning\'s words');
    if (lang === 'ar') ok(await window.evaluate(() => getComputedStyle(document.querySelector('#modalMount [data-js-printing-on]')).direction) === 'rtl', 'ar: the line runs right to left');
    if (shot) await (await window.$('#modalMount .modal')).screenshot({ path: path.join(shot, `printing-on-unknown-${lang}.png`) });

    // CHOSEN: the kept line names it.
    await window.selectOption('#modalMount [data-js="printingOn"]', 'M-U1');
    l = await line();
    ok(l && l.kind === 'kept' && /Baby U1/.test(l.text), `${lang}: with Baby U1 chosen, its photo and time-lapse are kept with the job`);
    if (shot) await (await window.$('#modalMount .modal')).screenshot({ path: path.join(shot, `printing-on-kept-${lang}.png`) });
    await save();
    const after = await job('PO-1');
    ok(after.machineId === 'M-U1' && after.status === 'printing' && after.runs === 0, `${lang}: Save sets machineId only: no printRun, still printing (${JSON.stringify(after)})`);

    // Reopened: its printer is chosen, and the line says so.
    await open('PO-1');
    ok(await window.evaluate(() => document.querySelector('#modalMount [data-js="printingOn"]').value) === 'M-U1', `${lang}: reopened, Baby U1 is chosen`);
    ok((await line()).kind === 'kept', `${lang}: and the kept line shows`);
    await window.click('#modalMount [data-act="cancel"]');
    await window.waitForFunction(() => !document.querySelector('#modalMount .job-sheet'), null, { timeout: 5_000 });
  }

  // A job that is not printing is not asked.
  await open('PO-2');
  ok(!(await window.evaluate(() => !!document.querySelector('#modalMount [data-js="printingOn"]'))), 'a pending job has no "Printing on"');
  await window.click('#modalMount [data-act="cancel"]');
  await window.waitForFunction(() => !document.querySelector('#modalMount .job-sheet'), null, { timeout: 5_000 });

  // It finished while the sheet was open: the printer is not written.
  await open('PO-3');
  await window.selectOption('#modalMount [data-js="printingOn"]', 'M-U1');
  await window.evaluate(() => { printLog.find((o) => o.id === 'PO-3').status = 'completed'; });
  await window.fill('#modalMount [data-js="notes"]', 'done meanwhile');
  await save();
  const po3 = await job('PO-3');
  ok(po3.machineId === null && po3.notes === 'done meanwhile', `a job that stopped printing while the sheet was open keeps no printer; the rest saves (${JSON.stringify(po3)})`);

  console.log('e2e-printing-on: ok');
} catch (err) {
  failed = true;
  console.error('e2e-printing-on FAILED:', err && err.message);
} finally {
  await electronApp.close();
  process.exit(failed ? 1 : 0);
}
