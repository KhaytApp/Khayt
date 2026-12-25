'use strict';
/**
 * A failed slice is said in the shop's language on Windows/Linux (#2758's
 * slicer.* keys; Dev Hub, Nov 29). main.js runSlice returns `said` beside the
 * English `error`; the window says it through sliceFailureText. The slicer's
 * own line is kept as the slicer wrote it.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/** sliceFailureText, loaded as the window loads it, with a stand-in `t`. */
function helperWith(tFn) {
  const src = read('renderer/app-helpers.js');
  const start = src.indexOf('function sliceFailureText(');
  const end = src.indexOf('\n}\n', start) + 3;
  const ctx = { t: tFn };
  vm.runInNewContext(src.slice(start, end) + '\nthis.sliceFailureText = sliceFailureText;', ctx);
  return ctx.sliceFailureText;
}

test('the parts are said in the shop\'s language; the slicer\'s own line is kept as written; no parts, the English', () => {
  const ar = { 'slicer.no_gcode': 'لم يُنتج المقطّع G-code.', 'slicer.crashed': 'تعطّل المقطّع ({why}).' };
  const say = helperWith((k, p) => (ar[k] || k).replace(/\{(\w+)\}/g, (m, n) => (p && p[n] != null ? p[n] : m)));
  assert.equal(say([{ key: 'slicer.no_gcode' }, { key: 'slicer.crashed', params: { why: 'signal 11' } }], 'No G-code produced.'),
    'لم يُنتج المقطّع G-code. تعطّل المقطّع (signal 11).');
  assert.equal(say([{ key: 'slicer.no_gcode' }, { text: 'File Version 2.3.0.4 not supported' }], 'x'),
    'لم يُنتج المقطّع G-code. File Version 2.3.0.4 not supported', 'the slicer\'s line, verbatim');
  assert.equal(say(undefined, 'Printer refused'), 'Printer refused', 'an answer with no parts: the English, as before');
  assert.equal(say([{ key: 'not.a.slicer.key' }], 'fallback'), 'fallback', 'only slicer.* keys are looked up');
});

test('every key runSlice can say is in all nine languages', () => {
  const main = read('main.js');
  const run = main.slice(main.indexOf('async function runSlice('), main.indexOf('\n}\n', main.indexOf('async function runSlice(')));
  const keys = new Set([...run.matchAll(/key: '(slicer\.[a-z_]+)'/g)].map((m) => m[1]));
  keys.add('slicer.crashed');          // from lib/slicers.js sliceFailure
  keys.add('slicer.packed_profiles');  // from lib/slicer-presets.js choosePresets
  keys.add('slicer.no_material_profile');  // from lib/slicer-presets.js choosePresets
  keys.add('slicer.bed_cold');         // from main.js bareModelPresets
  for (const k of ['slicer.not_set_up', 'slicer.not_allowed', 'slicer.no_model', 'slicer.no_gcode', 'slicer.too_long']) assert.ok(keys.has(k), k);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const loc = read(`renderer/locales/${lang}.js`);
    for (const k of keys) assert.match(loc, new RegExp(`"${k.replace('.', '\\.')}":`), `${lang}: ${k}`);
  }
});

test('runSlice says each failure as parts, keeps the English, and a timeout is "took too long", not a crash', () => {
  const main = read('main.js');
  const run = main.slice(main.indexOf('async function runSlice('), main.indexOf('\n}\n', main.indexOf('async function runSlice(')));
  assert.match(run, /error: 'Slicer not found — set its path in Settings → Slicer\.', said: \[\{ key: 'slicer\.not_set_up' \}\]/);
  assert.match(run, /said: \[\{ key: 'slicer\.not_allowed', params: \{ name: path\.basename/);
  assert.match(run, /said: \[\{ key: 'slicer\.no_model' \}\]/);
  assert.match(run, /said: \[bare\.key \? \{ key: bare\.key, params: bare\.params \|\| \{\} \} : \{ text: bare\.error \}\]/, 'the packed-profiles stop says its key');
  assert.match(run, /const timedOut = !!result\.signal && Date\.now\(\) - startedAt >= SLICE_TIMEOUT_MS - 1000;/);
  assert.match(run, /timeout: SLICE_TIMEOUT_MS/);
  assert.match(run, /\{ key: 'slicer\.no_gcode' \}, f\.key \? \{ key: f\.key, params: f\.params \|\| \{\} \} : \{ text: f\.text \}/);
  assert.match(main, /if \(!r\.ok\) return Object\.assign\(\{ error: r\.error, code: r\.code, key: r\.key, params: r\.params, stop: true \}, questionOf\(r\)\);/, 'bareModelPresets passes the key on');
});

test('the three slice toasts say it through sliceFailureText', () => {
  const sites = {
    'renderer/wire-events.js': /sliceFailureText\(err\.said, err\.message\)/,
    // A refusal by the printer's heads is its own sentence (lib/head-map.js say), not "slicing failed".
    'renderer/kanban.js': /e\.refusal \|\| `\$\{t\('slicer\.fail'\)\} \$\{sliceFailureText\(e\.said, explainRefusal\(e\.message\)\)\}`/,
    'renderer/machines.js': /e\.refusal \|\| `\$\{t\('slicer\.fail'\)\} \$\{sliceFailureText\(e\.said, explainRefusal\(e\.message\)\)\}`/,
  };
  for (const [f, re] of Object.entries(sites)) assert.match(read(f), re, f);
  // The calculator throws its own; the two sends throw from sendToPrinterChecked (Nov 29), once.
  assert.match(read('renderer/wire-events.js'), /Object\.assign\(new Error\(\(r && r\.error\) \|\| 'failed'\), \{ said: r && r\.said \}\)/, 'the calculator carries the parts');
  const dlg = read('renderer/send-checks-dialog.js');
  assert.match(dlg, /const e = Object\.assign\(new Error\(\(r && r\.error\) \|\| 'failed'\), \{ said: r && r\.said, verdict: r && r\.verdict \}\);/, 'the sends carry the parts');
  assert.match(dlg, /e\.refusal = KhaytHeadMap\.say\(r\.verdict, \(k, p\) => tr\(k, p\), lang, \(machine && machine\.name\) \|\| ''\);/, 'and a heads refusal as one sentence');
});
