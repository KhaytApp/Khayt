'use strict';
/**
 * EVERY SEND TO A PRINTER WENT THROUGH THE CHECKS (Dev Hub, Nov 29; the Mac's
 * SendPathsAreCheckedTests). Turki's U1 got a G-code nothing had checked: one
 * filament on an empty head, paused at 0.1%. This pins every road to an
 * upload, so a new one that skips the checks fails here, not on a printer.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/** An ipcMain handler's body: from its line to the matching close. */
function handlerBody(src, name) {
  const at = src.indexOf(`ipcMain.handle('${name}'`);
  if (at < 0) return null;
  let depth = 0;
  for (let i = src.indexOf('{', src.indexOf('=>', at)); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(at, i + 1); }
  }
  return null;
}

test('main: exactly three handlers upload to a printer, and each uploads only a checked file', () => {
  const main = read('main.js');
  const uploading = [...main.matchAll(/ipcMain\.handle\('([^']+)'/g)].map((m) => m[1])
    .filter((name) => /uploadGcodeToPrinter\(/.test(handlerBody(main, name) || ''));
  assert.deepEqual(uploading.sort(), ['hub:print-order-file', 'hub:printer-send-gcode', 'hub:printer-send-sliced'],
    'a new handler that uploads must go through sendToPrinterChecked and be added here on purpose');
  assert.equal(main.indexOf("ipcMain.handle('hub:slice-and-print'"), -1, 'slice-and-upload in one call is gone');
  // The sliced send uploads only what the one-use token names (lib/main/sliced-sends.js).
  const sliced = handlerBody(main, 'hub:printer-send-sliced');
  assert.match(sliced, /const kept = slicedSends\.take\(token, machine && machine\.id\);/);
  assert.match(sliced, /uploadGcodeToPrinter\(machine, kept\.gcodePath, startPrint, null, sendJudge\(machineSecrets\.record\(machine\), [^)]*\), \{ route: 'own-slice', sure \}\)\)/);
  // A job's file is uploaded as it is only when already sliced; a model is refused there.
  const order = handlerBody(main, 'hub:print-order-file');
  assert.match(order, /if \(printerUpload\.sendsAsIs\([^)]*, full\)\) \{\s*return await yieldingFor\(machine, \(\) => uploadGcodeToPrinter\(machine, full, startPrint, null, sendJudge\(machineSecrets\.record\(machine\), [^)]*\), \{ route: 'window', seen: seen === true, checked \}\)\)\);/);
  assert.match(order, /said: \[\{ key: 'slicer\.not_sliced' \}\]/);
  assert.doesNotMatch(order, /runSlice\(/, 'no slicing and sending in one go');
  // Judged on the book's record of the printer, never the window's copy; no record, no slice.
  assert.doesNotMatch(main, /sendJudge\(machine,/);
  for (const name of ['hub:slice-plan', 'hub:slice-for-send']) {
    const body = handlerBody(main, name);
    assert.match(body, /const own = machineSecrets\.record\(machine\);\s*if \(!own\) return \{ ok: false, error: 'connection_unsaved' \};\s*const held = await projectHeld\(source, own, sure\);/, name);
    assert.match(body, /jobPrinterOf\(own, seen\)/, name);
  }
});

test('the window: the three send calls exist only inside sendToPrinterChecked, each after the checks said yes', () => {
  const calls = /hubAPI\.(printerSendGcode|printerSendSliced|printOrderFile)\(|api\.(printerSendGcode|printerSendSliced|printOrderFile)\(/g;
  const files = fs.readdirSync(path.join(ROOT, 'renderer')).filter((f) => f.endsWith('.js'));
  for (const f of files) {
    if (f === 'send-checks-dialog.js') continue;
    assert.equal((read(`renderer/${f}`).match(calls) || []).length, 0, `renderer/${f} sends without sendToPrinterChecked`);
  }
  const dlg = read('renderer/send-checks-dialog.js');
  const fn = dlg.slice(dlg.indexOf('async function sendToPrinterChecked('), dlg.indexOf('const api = { rows'));
  const sends = [...fn.matchAll(calls)].map((m) => m.index);
  assert.equal(sends.length, 3, 'the sliced send, a job file, a picked G-code');
  const checks = [...fn.matchAll(/const ok = await openSendChecks\(/g)].map((m) => m.index);
  for (const at of sends) assert.ok(checks.some((c) => c < at), 'every send comes after a checks dialog');
  assert.equal((fn.match(/if \(!ok\) /g) || []).length, 2, 'and only when it said yes');
});

test('both send buttons go through sendToPrinterChecked', () => {
  assert.match(read('renderer/machines.js'), /await sendToPrinterChecked\(\{ machine, model: !isGcode, path: filePath, slicer: \{ path: sl\.path, args: sl\.args \} \}\)/);
  // The job card also passes the job's material, for a model that names none (the Mac's headTarget).
  assert.match(read('renderer/kanban.js'), /await sendToPrinterChecked\(\{ machine, model: !isGcode, orderFile: file\.filename, material, order, slicer: \{ path: sl\.path, args: sl\.args \} \}\)/);
});

test('a job card\'s MODEL is not a dead end: slice-for-send takes the job\'s file, the checks, then the sliced send', () => {
  const dlg = read('renderer/send-checks-dialog.js');
  const fn = dlg.slice(dlg.indexOf('async function sendToPrinterChecked('), dlg.indexOf('const api = { rows'));
  // A model (the job card passes its attached file, not a path).
  assert.match(fn, /if \(o\.model\) \{[\s\S]*?api\.sliceForSend\(\{ modelPath: o\.path, orderFile: o\.orderFile,/, 'the job\'s file is handed to slice-for-send');
  assert.match(fn, /api\.printerSendSliced\(\{ token: r\.token, machine, startPrint: ok\.start, sure: ok\.sure \}\)/);
  const main = read('main.js');
  const slice = handlerBody(main, 'hub:slice-for-send');
  assert.match(slice, /const source = sliceSourceOf\(\{ modelPath, orderFile \}\);/);
  assert.match(main, /function sliceSourceOf\(\{ modelPath, orderFile \} = \{\}\) \{\s*if \(orderFile\) \{\s*const full = path\.join\(orderFilesDir\(\), path\.basename\(String\(orderFile\)\)\);/,
    'a job\'s file is found in the order-files folder, confined to its own name');
  // And the job card sends a model that way (model: !isGcode), never through print-order-file.
  assert.match(read('renderer/kanban.js'), /sendToPrinterChecked\(\{ machine, model: !isGcode, orderFile: file\.filename,/);
});
