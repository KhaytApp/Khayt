'use strict';
/**
 * Printed outside Khayt (Figma page 29, frame 6; the Mac's #2751): the shared
 * rules in lib/printed-outside.js. The printer answers are a Snapmaker U1's
 * shape (Moonraker history and camera folder, as lib/webcam.js matchTimelapse
 * was measured against on the bench).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const PO = require('../lib/printed-outside.js');

const START = Date.UTC(2026, 10, 28, 22, 40, 0) / 1000;   // 22:40 UTC
const stamp = (s) => new Date(s * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14);
const history = { result: { count: 4, jobs: [
  { job_id: '0000A1', filename: 'SB_SPHERE_BOLT_PLA_18m.gcode', status: 'completed', start_time: START, end_time: START + 1080, print_duration: 1080 },
  { job_id: '0000A0', filename: 'Gold_Whip_Handle.gcode', status: 'cancelled', start_time: START - 13000, end_time: START - 12800, print_duration: 180 },
  { job_id: '00009F', filename: 'Now_printing.gcode', status: 'in_progress', start_time: START + 2000 },
  { job_id: '00009E', filename: 'Cable_Clip_x8.gcode', status: 'error', start_time: START - 90000, end_time: START - 87000, print_duration: 3000 },
] } };
const files = { result: [
  { path: `SB_SPHERE_BOLT_PLA_18m_${stamp(START)}.mp4`, modified: START + 1115, size: 35651584 },
  { path: `SB_SPHERE_BOLT_PLA_18m_${stamp(START)}.jpg`, modified: START + 1081, size: 90000 },
  // A reprint of the same file a day earlier: the stem matches, the time does not.
  { path: `SB_SPHERE_BOLT_PLA_18m_${stamp(START - 86400)}.mp4`, modified: START - 85000, size: 1 },
] };

test('the ended prints, newest first, with a time-lapse matched by name and time (completed only)', () => {
  const list = PO.prints(history, files);
  assert.deepEqual(list.map((p) => [p.id, p.status]), [['0000A1', 'completed'], ['0000A0', 'cancelled'], ['00009E', 'error']],
    'one still printing is not "printed outside"');
  assert.equal(list[0].endedAt, START + 1080);
  assert.equal(list[0].seconds, 1080);
  assert.equal(list[0].lapse.video, `SB_SPHERE_BOLT_PLA_18m_${stamp(START)}.mp4`, 'this run\'s video, not the reprint\'s');
  assert.equal(list[0].lapse.cover, `SB_SPHERE_BOLT_PLA_18m_${stamp(START)}.jpg`);
  assert.equal(list[0].lapse.bytes, 35651584);
  assert.equal(list[1].lapse, null, 'a cancelled print offers no time-lapse');
  assert.deepEqual(PO.prints(history, null).map((p) => p.lapse), [null, null, null], 'no camera folder: no time-lapses, the prints still listed');
  assert.deepEqual(PO.prints(null, files), [], 'no history: nothing');
});

test('keeping a print sets the printer, and the time-lapse only when the job has none; never the status', () => {
  const rec = PO.record('M-U1', PO.prints(history, files)[0].lapse, '2026-11-28T23:00:00Z');
  assert.deepEqual(Object.keys(rec).sort(), ['at', 'bytes', 'cover', 'machineId', 'video']);
  assert.ok(!/https?:|\/\//.test(JSON.stringify(rec)), 'names, never a URL');
  const job = { id: 'J1', status: 'printing', machineId: '' };
  const out = PO.kept(job, 'M-U1', rec);
  assert.equal(out.machineId, 'M-U1');
  assert.deepEqual(out.printerTimelapse, rec);
  assert.equal(out.status, 'printing', 'finishing is the ordinary move, after');
  assert.equal(job.machineId, '', 'the job given is not changed');
  const had = { id: 'J2', printerTimelapse: { machineId: 'M-X', video: 'old.mp4' } };
  assert.equal(PO.kept(had, 'M-U1', rec).printerTimelapse.video, 'old.mp4', 'a job that has one keeps its own');
  assert.equal(PO.kept({ id: 'J3' }, 'M-U1', null).printerTimelapse, undefined);
});

test('offered for a job that is not a quote, cancelled, shipped or delivered, when a Klipper printer is in service', () => {
  const U1 = { id: 'M-U1', name: 'Baby U1', printerApi: { type: 'moonraker', host: '192.168.1.20' } };
  const X1 = { id: 'M-X1', name: 'X1C', printerApi: { type: 'bambu', host: '192.168.1.21' } };
  const retired = { id: 'M-OLD', status: 'retired', retiredAt: '2026-01-01', printerApi: { type: 'moonraker', host: '192.168.1.22' } };
  for (const s of ['pending', 'printing', 'completed', 'on_hold']) assert.equal(PO.mayOffer({ status: s }, [U1]), true, s);
  for (const s of ['quote', 'cancelled', 'shipped', 'delivered']) assert.equal(PO.mayOffer({ status: s }, [U1]), false, s);
  assert.equal(PO.mayOffer({ status: 'pending' }, [X1, retired]), false, 'a Bambu keeps no history Khayt reads; a retired U1 is not offered');
  assert.deepEqual(PO.historyPrinters([X1, U1, retired]).map((m) => m.id), ['M-U1']);
});

test('the two reads are the Mac\'s: ten jobs of history, and the camera folder', () => {
  assert.equal(PO.HISTORY_PATH, '/server/history/list?limit=10');
  assert.equal(PO.CAMERA_PATH, '/server/files/list?root=camera');
});

test('the e2e stand-in for a printer is dead in a packaged app, whatever the environment says', async () => {
  const R = require('../lib/main/e2e-printer-reads.js');
  const env = { KHAYT_E2E_PRINTER_READS: '/tmp/fake.json' };
  assert.equal(R.standInFile({ isPackaged: true, env }), null, 'packaged: the real printer');
  assert.equal(R.standInFile({ env }), null, 'not known to be unpackaged: the real printer');
  assert.equal(R.standInFile({ isPackaged: 'false', env }), null, 'only an explicit false counts');
  assert.equal(R.standInFile({ isPackaged: false, env: {} }), null, 'no file named: the real printer');
  assert.equal(R.standInFile({ isPackaged: false, env }), '/tmp/fake.json', 'an unpackaged e2e run');
  const read = R.standInReader('x', async () => JSON.stringify({ '/a': { ok: 1 } }));
  assert.deepEqual(await read('/a'), { ok: 1 });
  await assert.rejects(read('/b'), /404/);
  await assert.rejects(read('__proto__'), /404/, 'no inherited keys');
  // main.js asks it at the read, with the app's own isPackaged, every time.
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'main.js'), 'utf8');
  const fn = src.slice(src.indexOf('async function printedOutsideReads('), src.indexOf("ipcMain.handle('hub:printed-outside-list'"));
  assert.match(fn, /E2EReads\.standInFile\(\{ isPackaged: app\.isPackaged, env: process\.env \}\)/);
  assert.ok(!/process\.env\.KHAYT_E2E_PRINTER_READS/.test(src), 'main.js never reads the variable itself; only the gated module does');
});
