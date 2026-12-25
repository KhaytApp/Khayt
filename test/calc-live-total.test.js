'use strict';

/**
 * The calculator's project total follows the part in the form, and nothing
 * that saves the build can drop that part (a tester's report, via the Mac lane).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the total counts the pending part, and says so', () => {
  const b = read('renderer/build.js');
  const at = b.indexOf('function updateGrandTotal');
  // The whole function: a fixed 9000-character window sat 60 characters short
  // of the note on main, so any addition earlier in the function failed it.
  const end = b.indexOf('\nfunction ', at + 10);
  const body = b.slice(at, end > at ? end : at + 20000);
  assert.match(body, /if \(formHasPendingPart\(\)\) \{/);
  assert.match(body, /totalBase \+= pendingBase;/);
  assert.match(body, /calcPendingNote/);
  for (const page of ['renderer/index.html', 'renderer/bedready.html']) assert.match(read(page), /id="calcPendingNote"/, page);
});

test('a pending part is "a weight or a time in the form", which addPart clears', () => {
  const b = read('renderer/build.js');
  assert.match(b, /function formHasPendingPart\(\) \{\n[^\n]+\n\s+return \(clampPositive\(\$\('#printWeight'\)\?\.value\) > 0 \|\| clampPositive\(\$\('#printTime'\)\?\.value\) > 0\)/);
  // The whole function, not a fixed 1500 characters: lines added near its top
  // (the once-costs mark, #2581) pushed the clearing out of the window.
  const addAt = b.indexOf('function addPart()');
  const add = b.slice(addAt, b.indexOf('\nfunction ', addAt + 10));
  assert.match(add, /\$\('#printWeight'\)\.value = '';/);
  assert.match(add, /\$\('#printTime'\)\.value = '';/);
});

test('creating a job, a Bed Ready job or a template keeps the part in the form', () => {
  assert.match(read('renderer/order-flows.js'), /if \(currentBuild\.length === 0 \|\| formHasPendingPart\(\) \|\| uncostedInForm\(\)\) \{/);
  assert.match(read('renderer/bedready-jobs.js'), /if \(currentBuild\.length === 0 \|\| pending\) \{/);
  const b = read('renderer/build.js');
  const tpl = b.slice(b.indexOf('function saveQuoteTemplate'), b.indexOf('function saveQuoteTemplate') + 300);
  assert.match(tpl, /if \(formHasPendingPart\(\) \|\| uncostedInForm\(\)\) addPart\(\);/);
});

test('the page\'s own example is no part beside parts that came from elsewhere, until somebody touches it', () => {
  const vm = require('node:vm');
  const src = read('renderer/build.js');
  const fn = (name) => { const at = src.indexOf(`function ${name}(`); return src.slice(at, src.indexOf('\n}\n', at) + 3); };
  const el = (v) => ({ value: v, defaultValue: v });
  const listen = src.slice(src.indexOf('const EXAMPLE_FIELDS'), src.indexOf('function formIsExample('));
  const run = (cart, touch = () => {}, thenTouch) => {
    const els = { '#printWeight': el('150'), '#printTime': el('5.5'), '#supportWeight': el('0'), '#partQty': el('1'), '#partName': el(''), '#partFileRef': el(''), '#btnAddPart': { dataset: {} } };
    const box = { $: (id) => els[id], clampPositive: (v) => Math.max(0, +v || 0), currentBuild: cart, currentExtraMaterials: [], currentColourLines: [], currentConsumableLines: [], currentPriceTiers: [] };
    touch(els, box);
    let heard = null;
    box.document = { addEventListener: (kind, f) => { heard = f; } };
    vm.runInNewContext(`let calcExampleOver = false; function endExample() { calcExampleOver = true; }\n${listen}\n${fn('formHasPendingPart')}\n${fn('formIsExample')}\nthis.ask = formHasPendingPart;`, box);
    const said = box.ask();
    if (!thenTouch) return said;
    thenTouch(els, (id) => heard({ target: { id } }), box.ask);
    return box.ask();
  };
  assert.equal(run([]), true, 'an empty cart: a quote from the example alone, as always');
  assert.equal(run([{}]), false, 'a copied job, a product, a template, a restored cart');
  for (const [id, v] of [['#printWeight', '40'], ['#printTime', '2'], ['#supportWeight', '3'], ['#partQty', '2'], ['#partName', 'Mine'], ['#partFileRef', 'a.stl']]) {
    assert.equal(run([{}], (els) => { els[id].value = v; }), true, id + ' was changed');
  }
  assert.equal(run([{}], (els, box) => { box.currentColourLines = [{}]; }), true, 'a second colour was added');
  assert.equal(run([{}], (els) => { els['#btnAddPart'].dataset.editing = 'P1'; }), true, 'a part is being edited, whatever its figures');
  assert.equal(run([{}], (els) => { els['#printWeight'].value = ''; els['#printTime'].value = ''; }), false, 'emptied');
  // The same figures, typed by a person, are a part (Dev Hub, Dec 25).
  assert.equal(run([{}], undefined, (els, typed) => { typed('printWeight'); }), true, '150 typed over 150');
  assert.equal(run([{}], undefined, (els, typed, ask) => {
    els['#printWeight'].value = ''; els['#printTime'].value = ''; assert.equal(ask(), false);
    els['#printWeight'].value = '150'; els['#printTime'].value = '5.5';
  }), true, 'emptied, then 150 and 5.5 again');
  assert.equal(run([{}], undefined, (els, typed) => { typed('filamentSelect'); typed('partMachineId'); }), false, 'a spool or a printer chosen says nothing about a second part');
  for (const page of ['renderer/index.html', 'renderer/bedready.html']) {
    assert.match(read(page), /id="printWeight" value="150"/, page); assert.match(read(page), /id="printTime" value="5\.5"/, page);
  }
});
