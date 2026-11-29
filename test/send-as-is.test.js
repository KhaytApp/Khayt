'use strict';
/**
 * Send a file as it is, or slice it first (lib/printer-upload.js sendsAsIs).
 *
 * A sliced Bambu project (`.gcode.3mf`) was sent through the slicer again on
 * Windows/Linux: the window's "is it G-code?" test only knew
 * .gcode/.gco/.g/.nc, so it re-sliced a project the printer could print as it
 * was (found reviewing #2764). The three send paths now ask the shared rule.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const PU = require('../lib/printer-upload.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('already sliced, by its own name: G-code, .bgcode and a .gcode.3mf; never a plain .3mf or a model', () => {
  for (const n of ['a.gcode', 'A.GCODE', 'a.gco', 'a.g', 'a.nc', 'a.bgcode', 'Plate_1.gcode.3mf', 'X.GCODE.3MF']) assert.equal(PU.isSliced(n), true, n);
  for (const n of ['a.3mf', 'a.stl', 'a.obj', 'a.step', 'gcode.3mf.stl', '', null]) assert.equal(PU.isSliced(n), false, String(n));
});

test('sent as it is only when it is sliced AND the printer runs it; everything else is sliced first', () => {
  const cases = [
    ['bambu', 'Plate_1.gcode.3mf', true, 'a sliced project goes straight to a Bambu (it was re-sliced)'],
    ['bambu', 'model.3mf', false, 'a plain .3mf to a Bambu is sliced: a project never sliced fails on the printer'],
    ['bambu', 'part.gcode', true, 'G-code to a Bambu, as before'],
    ['moonraker', 'Plate_1.gcode.3mf', false, 'a Klipper printer cannot run a .gcode.3mf: sliced, as before'],
    ['moonraker', 'model.3mf', false, 'a plain .3mf to a U1 is sliced (#2764)'],
    ['moonraker', 'part.gcode', true, 'G-code to a U1, as before'],
    ['octoprint', 'part.nc', true, '.nc is G-code'],
    ['prusalink', 'part.bgcode', true, 'binary G-code to a Prusa'],
    ['moonraker', 'part.bgcode', false, 'binary G-code to a printer that cannot run it'],
    ['moonraker', 'part.stl', false, 'a model is sliced'],
    ['elegoo-sdcp', 'part.gcode', true, 'a printer Khayt cannot send to takes G-code as it is, so the send says "not supported" rather than slicing G-code'],
  ];
  for (const [type, name, want, why] of cases) assert.equal(PU.sendsAsIs(type, name), want, `${type} ${name}: ${why}`);
});

test('the three send paths ask the shared rule, not a regex of their own', () => {
  const main = read('main.js');
  const order = main.slice(main.indexOf("ipcMain.handle('hub:print-order-file'"), main.indexOf("ipcMain.handle('hub:print-order-file'") + 1400);
  assert.match(order, /printerUpload\.sendsAsIs\(machine && machine\.printerApi && machine\.printerApi\.type, full\)/);
  assert.doesNotMatch(order, /\/\\\.\(gcode\|gco\|g\|nc\)\$\/i\.test\(full\)/, 'the old regex is gone');
  assert.match(read('renderer/machines.js'), /const isGcode = KhaytPrinterUpload\.sendsAsIs\(machine\.printerApi && machine\.printerApi\.type, filePath\);/);
  assert.match(read('renderer/kanban.js'), /const isGcode = KhaytPrinterUpload\.sendsAsIs\(machine\.printerApi && machine\.printerApi\.type, file\.filename \|\| file\.originalName \|\| ''\);/);
  // Both pages that run machines.js load the rule (read when a send is
  // clicked, not at load, so its place among the scripts does not matter).
  for (const page of ['renderer/index.html', 'renderer/bedready.html']) {
    assert.ok(read(page).includes('<script src="../lib/printer-upload.js"></script>'), page);
  }
});

test('"has to be sliced first" is said in the shop\'s language', () => {
  assert.match(read('main.js'), /if \(fit\.code === 'not_sliced'\) return \{ ok: false, error: 'That file has to be sliced first\.', said: \[\{ key: 'slicer\.not_sliced' \}\] \};/);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    assert.match(read(`renderer/locales/${lang}.js`), /"slicer\.not_sliced": "[^"]{6,}"/, lang);
  }
});
