'use strict';
/**
 * What Slice & print asks (Figma 438:169, approved Dec 24 2026): the shared cases, and the dialogs in a page.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const { run, wanted } = require('../scripts/write-slice-questions-vectors.js');
const V = require('./fixtures/slice-questions-vectors.json');

for (const kind of Object.keys(run)) test(`the shared cases: ${kind}`, () => {
  const cases = kind === 'order' ? V.lists.filter((l) => l.order) : V[kind];
  assert.ok(cases.length >= (kind === 'order' ? 1 : 2));
  for (const c of cases) assert.deepEqual(run[kind](c), JSON.parse(JSON.stringify(wanted(kind, c))), c.why);
});

const ROOT = path.join(__dirname, '..');
/** The app's own dialogs in a page of their own, with its English words. */
function page(more) {
  const dom = new JSDOM('<!doctype html><button id="under">x</button><div id="modalMount"></div>', { runScripts: 'outside-only' });
  const w = dom.window, words = {};
  for (const [, k, v] of fs.readFileSync(path.join(ROOT, 'renderer/locales/en.js'), 'utf8').matchAll(/^ {2}"([^"]+)": ("(?:[^"\\]|\\.)*"),?$/gm)) words[k] = JSON.parse(v);
  Object.assign(w, { t: (k, p) => { if (!(k in words)) throw new Error('no words: ' + k); return words[k].replace(/\{(\w+)\}/g, (_, n) => String(p[n])); },
    escapeHtml: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'), _escHandlerStack: [],
    appendStackedModal: (html) => { const o = w.document.createElement('div'); o.innerHTML = html; w.document.getElementById('modalMount').appendChild(o); return o; } }, more);
  for (const f of ['lib/machine-edit.js', 'lib/send-checks.js', 'renderer/slice-choice-sheet.js', 'renderer/send-checks-dialog.js', 'renderer/slice-questions.js']) w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
  const $ = (s) => w.document.querySelector(s);
  const pick = (value) => { const el = [...w.document.querySelectorAll('input[type=radio]')].find((x) => x.value === String(value)); el.checked = true; el.dispatchEvent(new w.Event('change', { bubbles: true })); };
  const press = (key) => { const e = new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); $('[data-act=go]').dispatchEvent(e); return e.defaultPrevented; };
  return { w, $, pick, press, go: () => $('[data-act=go]'), text: () => $('.modal').textContent.replace(/\s+/g, ' ') };
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const c = (name, material, more) => Object.assign({ name, material, nozzle: 255, bed: 80, cold: false, fast: false, differs: false }, more);
const LIST = (slots = [0]) => ({ ok: false, ask: 'filament', params: { material: 'PETG', printer: 'Snapmaker U1 (0.4 nozzle)' },
  lists: slots.map((slot) => ({ slot, material: 'PETG', choices: [c('Shop PETG', 'PETG'), c('Generic PETG HF', 'PETG', { fast: true }), c('Generic PLA', 'PLA', { differs: true }), c('Other PLA', 'PLA', { differs: true }), c('My ABS', 'ABS', { cold: true, differs: true })] })) });
const machine = { id: 'm1', name: 'Workshop <U1>', printerModelName: 'K1', nozzleDiameter: 0.4 };

test('the nozzle: nothing chosen beforehand, and the answer is kept on the printer before main reads it', async () => {
  const log = [];
  const p = page({ machines: [Object.assign({}, machine)], saveAll: () => log.push('save'), flushSave: async () => { log.push('written'); } });
  const said = p.w.KhaytSliceQuestions.answer({ ok: true, presetError: { ask: 'nozzle', sizes: [0.4, 0.2, 0.6], hint: 0.4 } }, { machine });
  assert.match(p.text(), /Which nozzle is in Workshop <U1>\?.*settings say 0\.4 mm.*0\.4 mm 0\.2 mm 0\.6 mm.*Another size\?/);
  assert.equal(p.$('input:checked'), null);
  assert.equal(p.go().disabled, true);
  assert.equal(p.w.document.activeElement.dataset.act, 'cancel');
  p.pick(0.6);
  p.go().click();
  const m = plain((await said).machine);
  assert.deepEqual([m.nozzleDiameter, m.nozzleSaidFor, log], [0.6, 'K1', ['save', 'written']]);
  assert.equal(p.w.machines[0].nozzleDiameter, 0.6);
});

test('the nozzle isn\'t asked of someone who may not change a printer', async () => {
  const p = page({ machines: [machine], operatorCan: () => false });
  assert.equal(await p.w.KhaytSliceQuestions.answer({ ask: 'nozzle', sizes: [0.4] }, { machine }), false);
});

test('the material: one head named, several or none not; only for this print', async () => {
  const p = page(), Q = p.w.KhaytSliceQuestions;
  const said = Q.answer({ ask: 'material', askHeads: [1], materials: ['PLA', 'PETG'] }, { machine, order: { id: 'a' } });
  assert.match(p.text(), /loaded in head 2\?.*For this print only/);
  assert.equal(p.$('input:checked'), null);
  p.pick('PETG'); p.go().click();
  assert.deepEqual(plain(await said), { heads: { 1: 'PETG' } }, 'what is on that head, not what the job is in');
  const whole = Q.answer({ ask: 'material', askHeads: [], materials: ['PLA', 'PETG'] }, { machine, order: { id: 'a' } });
  p.pick('PLA'); p.go().click();
  assert.deepEqual(plain(await whole), { material: 'PLA' });
  for (const askHeads of [[], [0, 2]]) {
    const html = Q.questionHtml({ ask: 'material', askHeads, materials: ['PLA'] }, { machine });
    assert.match(html, /Which material is loaded\?/);
    assert.doesNotMatch(html, /For this print only/, 'without a job there is no part to choose a spool on');
  }
  assert.equal(await Q.answer({ ask: 'material', askHeads: [], materials: [] }, { machine }), false);
});

test('settings by hand: another material needs its own yes, Enter never gives it, a new choice takes it back', async () => {
  const p = page();
  const said = p.w.KhaytSliceQuestions.answer(LIST(), { machine, order: { id: 'a', project: 'Kit' }, file: 'kit.3mf' });
  assert.match(p.text(), /no profile for PETG that fits.*high speed · nozzle 255 °C · bed 80 °C.*ABS · leaves the bed cold/);
  assert.equal(p.$('input:checked'), null);
  assert.equal([...p.w.document.querySelectorAll('input[type=radio]')].find((x) => x.value === 'My ABS').disabled, true);
  p.pick('Generic PLA');
  const box = p.$('[data-differs]'), yes = box.querySelector('input');
  assert.deepEqual([box.hidden, p.go().disabled], [false, true]);
  assert.match(box.textContent.replace(/[\u2068\u2069]/g, ''), /Job: PETG\. Settings: PLA\./);
  yes.click();
  assert.equal(p.go().disabled, false);
  assert.equal(p.press('Enter'), true, 'Enter is stopped');
  p.pick('Other PLA');
  assert.deepEqual([yes.checked, p.go().disabled], [false, true], 'the yes was to the other one');
  p.pick('Shop PETG');
  assert.deepEqual([box.hidden, p.go().disabled, p.press('Enter')], [true, false, false]);
  p.pick('Generic PLA'); yes.click(); p.go().click();
  assert.deepEqual(plain(await said), { byHand: { 0: { name: 'Generic PLA', sure: { job: 'PETG', chosen: 'PLA' } } } });
});

test('one list per head, all answered; Escape is no answer', async () => {
  const p = page(), Q = p.w.KhaytSliceQuestions;
  const st = (picked, yes) => plain(Q.listState(LIST([1, 3]), picked, yes || {}));
  assert.equal(st({ 1: 'Shop PETG' }).ready, false);
  assert.deepEqual(st({ 1: 'Shop PETG', 3: 'Shop PETG' }), { ready: true, differs: {}, byHand: { 1: { name: 'Shop PETG' }, 3: { name: 'Shop PETG' } } });
  assert.equal(st({ 1: 'Shop PETG', 3: 'My ABS' }).ready, false, 'a cold one is no choice');
  const said = Q.answer(LIST([1, 3]), { machine, order: { id: 'a' }, heads: [{ slot: 1, hex: '#000000' }] });
  assert.match(p.text(), /material on heads 2 and 4 that fits.*Head 2 · .*Head 4 · /);
  // The lists scroll; the warning, each head's yes and the buttons are outside them.
  const lists = p.$('.sq-scroll');
  for (const el of ['.scs-warn', '[data-differs]', '.sc-actions']) assert.equal(lists.contains(p.$(el)), false, el);
  assert.equal(lists.querySelectorAll('[data-slot]').length, 2);
  const at = (slot, value) => { const el = p.$(`[data-slot="${slot}"] input[value="${value}"]`); el.checked = true; el.dispatchEvent(new p.w.Event('change', { bubbles: true })); };
  at(1, 'Shop PETG'); at(3, 'Generic PLA');
  assert.deepEqual([p.$('[data-differs="1"]').hidden, p.$('[data-differs="3"]').hidden, p.go().disabled], [true, false, true]);
  assert.match(p.$('[data-differs="3"]').textContent.replace(/[\u2068\u2069]/g, ''), /Head 4 · Job: PETG\. Settings: PLA\./, 'whose yes it is');
  p.w.document.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(await said, null);
});

test('several heads are listed the way each language does it; Arabic has a form for two', () => {
  for (const [lang, two, three] of [['en', '2 and 4', '2, 4, and 5'], ['de', '2 und 4', '2, 4 und 5'], ['ar', '2 و4', '2 و4 و5']]) {
    const p = page({ i18n: { current: lang } }), t0 = p.w.t;
    let key;
    p.w.t = (k, v) => { if (k.startsWith('slice.no_profile_heads')) { key = k; return v ? '[' + v.heads + ']' : '[{heads}]'; } return t0(k, v); };
    for (const [slots, want] of [[[1, 3], two], [[1, 3, 4], three]]) {
      assert.ok(p.w.KhaytSliceQuestions.questionHtml(LIST(slots), { machine }).replace(/<\/?bdi[^>]*>/g, '').includes(want), `${lang}: ${want}`);
      assert.equal(key, lang === 'ar' && slots.length === 2 ? 'slice.no_profile_heads_two' : 'slice.no_profile_heads');
    }
  }
});

test('nothing fits: no list, only the way on', async () => {
  const p = page(), q = LIST(); q.lists[0].choices = [];
  const said = p.w.KhaytSliceQuestions.answer(q, { machine, order: { id: 'a' } });
  assert.match(p.text(), /Or slice the file in your slicer\. Close/);
  assert.equal(p.go(), null);
  p.$('[data-act=cancel]').click();
  assert.equal(await said, null);
  assert.equal(await p.w.KhaytSliceQuestions.answer(q, { machine }), false, 'without a job, the sentence it always had');
});

test('the whole send: material, then settings, then the checks; the job\'s note names the settings once', async () => {
  const order = { id: 'a', internalNotes: 'Fragile' }, asked = [];
  const p = page({ printLog: [order], saveAll: () => asked.push('saved') });
  const w = p.w;
  w.openSliceChoiceSheet = async () => { throw new Error('the sheet has nothing to add'); };
  w.hubAPI = {
    slicePlan: async (o) => { asked.push(['plan', o.material, plain(o.byHand || null)]); return !o.material ? { ok: true, name: 'kit.stl', presetError: { ask: 'material', askHeads: [], materials: ['PLA', 'PETG'] } } : o.byHand ? { ok: true, name: 'kit.stl' } : { ok: true, name: 'kit.stl', presetError: LIST() }; },
    sliceForSend: async (o) => { asked.push(['slice', o.material, plain(o.byHand)]); return { ok: true, token: 't', facts: { name: 'kit.stl', read: true }, presets: { byHand: ['Shop PETG'] } }; },
    printerSendSliced: async () => ({ ok: true, started: true }), sliceDiscard: async () => {},
  };
  const step = async (value) => { while (!p.go() || !p.w.document.querySelector(`input[value="${value}"]`)) await new Promise((r) => setTimeout(r, 1)); p.pick(value); p.go().click(); };
  const sent = w.sendToPrinterChecked({ machine: Object.assign({ printerApi: { type: 'moonraker' } }, machine), model: true, orderFile: 'kit.stl', order, slicer: {} });
  await step('PETG'); await step('Shop PETG');
  while (!p.$('[data-act=send]')) await new Promise((r) => setTimeout(r, 1));
  for (const tick of w.document.querySelectorAll('[data-sc-tick]')) tick.click();
  p.$('[data-act=send]').click();
  assert.equal((await sent).ok, true);
  assert.deepEqual(asked, [['plan', undefined, null], ['plan', 'PETG', null], ['plan', 'PETG', { 0: { name: 'Shop PETG' } }], ['slice', 'PETG', { 0: { name: 'Shop PETG' } }], 'saved']);
  assert.equal(order.internalNotes, 'Fragile\nFilament settings: Shop PETG, chosen by hand.');
  w.KhaytSendChecksView.noteByHand(order, ['Shop PETG']);
  assert.equal(order.internalNotes.match(/chosen by hand/g).length, 1);
});

test('settings the send checks would stop for what the head holds: shown greyed with the reason, never chosen', async () => {
  const list = LIST(); list.lists[0].choices[2].holds = 'PETG HF'; list.lists[0].choices[3].holds = 'PETG HF';
  const p = page(), Q = p.w.KhaytSliceQuestions, order = { id: 'J1', project: 'Clip' };
  const said = Q.answer(list, { machine, order, file: 'clip.stl' });
  const radio = [...p.w.document.querySelectorAll('input[type=radio]')].find((x) => x.value === 'Generic PLA');
  assert.equal(radio.disabled, true);
  assert.equal(radio.closest('.sq-opt').textContent.replace(/\s+/g, ' ').trim(), 'Generic PLA PLA · the printer reports PETG HF on this head, so it can’t be used here'.replace('Generic PLA PLA', 'Generic PLAPLA'));
  p.pick('Generic PLA');   // forced past the disabled button: still no way on
  assert.equal(p.go().disabled, true);
  p.pick('Shop PETG'); p.go().click();
  assert.deepEqual(plain(await said), { byHand: { 0: { name: 'Shop PETG' } } });
});

test('main asks what the head holds again right before the slice, whatever the window answered', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /slicerPresets\.headHolds\(type, heads && heads\.reported, slot\) \? \{ slot, material: n\.type \}/);
  assert.match(main, /x\.missing, heads && heads\.reported\)/);
  // The yes is held against the pair it was shown for, not taken as a bare yes.
  assert.match(main, /handChoiceDiffers\(n\.type, type\) && !slicerPresets\.yesFor\(byHand\[slot\]\.sure, n\.type, type\)/);
  assert.doesNotMatch(main, /sure: x\.sure === true/);
});

test('the line about hand-chosen settings stays with this print: no copy, no repeat, no label', () => {
  const D = require('../lib/record-duplicate.js');
  const lines = fs.readdirSync(path.join(ROOT, 'renderer/locales')).filter((f) => /^[a-z-]+(BR)?\.js$/.test(f)).map((f) => [f, (/"slice\.by_hand_note": (".*"),/.exec(fs.readFileSync(path.join(ROOT, 'renderer/locales', f), 'utf8')) || [])[1]]).filter((x) => x[1]).map(([f, s]) => [f, JSON.parse(s)]);
  assert.equal(lines.length, 9);
  assert.equal(D.PRINT_NOTES.length, 9);
  for (const [f, s] of lines) {
    assert.ok(D.PRINT_NOTES.includes(s), f);
    const internalNotes = 'Ring twice\n' + s.replace('{preset}', 'Generic PLA @U1 (0.4), Shop PETG');
    assert.equal(D.withoutStoreNotes(internalNotes), 'Ring twice', f);
    assert.equal(D.jobInput({ id: 'J', price: 5, parts: [], internalNotes }).internalNotes, 'Ring twice', f);
  }
  assert.equal(D.withoutStoreNotes('Filament settings: ask Sara'), 'Filament settings: ask Sara', 'a person\'s own line stays');
  assert.match(fs.readFileSync(path.join(ROOT, 'lib/recurring-orders.js'), 'utf8'), /job\.internalNotes = D\.withoutStoreNotes\(job\.internalNotes\)/);
  const label = fs.readFileSync(path.join(ROOT, 'renderer/order-flows.js'), 'utf8');
  const body = label.slice(label.indexOf('async function generateOrderLabel('), label.indexOf("window.open('', '_blank'", label.indexOf('async function generateOrderLabel(')));
  assert.equal((body.match(/order\.internalNotes/g) || []).length, 1);
  assert.match(body, /const ownNotes = window\.KhaytRecordDuplicate\.withoutStoreNotes\(order\.internalNotes\)/);
});
