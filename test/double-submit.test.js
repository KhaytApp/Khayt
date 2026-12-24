'use strict';
/**
 * A double click or a double Enter does one thing (Dev Hub, Nov 30: on the
 * Mac, "take a job" made TWO jobs from a second click while the first was
 * saving). The desktop's create paths were found safe by ordering, not by a
 * guard (the audit in this PR's body); these pin the guards added so that
 * stays true:
 *   - openFormModal: one save at a time, Save disabled until it settles;
 *   - confirmModal: focus inside the dialog, one answer;
 *   - approveQuote: only a quote; the quotes list ignores a second Approve.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function boot() {
  const dom = new JSDOM('<!doctype html><html><body><button id="opener">Save quote</button><div id="modalMount"></div><div id="toastContainer"></div></body></html>',
    { pretendToBeVisual: true, runScripts: 'outside-only' });
  const { window } = dom;
  window.t = (k) => k;
  window.toasts = [];
  const ctx = vm.createContext(window);
  vm.runInContext(read('renderer/util.js'), ctx);
  vm.runInContext(read('renderer/shell.js'), ctx);
  window.toast = (m, kind) => window.toasts.push([m, kind]);
  return window;
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('openFormModal: a second click on Save while the first is still saving does NOT save again; Save is disabled meanwhile', async () => {
  const w = boot();
  let calls = 0;
  let finish;
  w.openFormModal({ title: 'New job', bodyHtml: '<input>', onSave: () => { calls++; return new Promise((r) => { finish = r; }); } });
  const save = w.document.querySelector('[data-act="save"]');
  save.click();
  save.click();
  save.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));   // even a click a disabled button would not get
  assert.equal(calls, 1, 'one save');
  assert.equal(save.disabled, true, 'Save is off while it saves');
  finish(true);
  await tick();
  assert.equal(w.document.querySelector('#modalMount').innerHTML, '', 'closed after the save');
});

test('openFormModal: a save that is refused (false) or throws gives Save back, so the shop can fix it and save once more', async () => {
  const w = boot();
  let calls = 0;
  let answer = false;
  w.openFormModal({ title: 'x', bodyHtml: '<input>', onSave: async () => { calls++; if (answer === 'throw') throw new Error('nope'); return answer; } });
  const save = w.document.querySelector('[data-act="save"]');
  save.click(); await tick();
  assert.equal(save.disabled, false, 'refused: Save is back');
  answer = 'throw';
  save.click(); await tick();
  assert.equal(save.disabled, false, 'failed: Save is back');
  answer = true;
  save.click(); await tick();
  assert.equal(calls, 3);
  assert.equal(w.document.querySelector('#modalMount').innerHTML, '');
});

test('confirmModal: focus moves INTO the dialog (not onto OK), so a second Enter cannot press the button underneath; one answer', async () => {
  const w = boot();
  const opener = w.document.getElementById('opener');
  opener.focus();
  const p = w.confirmModal('Save this as a job?');
  const dialog = w.document.querySelector('.confirm-modal-overlay .modal');
  assert.equal(w.document.activeElement, dialog, 'the dialog has focus');
  assert.notEqual(w.document.activeElement, w.document.querySelector('[data-act="ok"]'), 'not OK: Enter alone does not confirm');
  const ok = w.document.querySelector('[data-act="ok"]');
  ok.click(); ok.click();
  assert.equal(await p, true);
  assert.equal(w.document.querySelectorAll('.confirm-modal-overlay').length, 0);
});

test('approveQuote: only a quote is approved; a repeat on the same job changes nothing (no second history entry, no new number)', () => {
  const src = read('renderer/invoicing.js');
  const body = src.slice(src.indexOf('function approveQuote('), src.indexOf('async function rejectQuote('));
  let n = 0;
  const stamped = [];
  const ctx = vm.createContext({
    printLog: [{ id: 'Q1', status: 'quote', statusHistory: [] }],
    localDateStr: () => '2026-11-30',
    refuseWithoutPrice: () => false,
    // No main (#3166 review): the approve numbers with the shared rule on this copy, as before.
    hasMainNumbers: () => false, settings: {}, OrderNew: () => ({ hasInvoiceNumber: require('../lib/order-new.js').hasInvoiceNumber, allocateInvoiceNumber: () => 'INV-' + (++n) }),
    // #2930: an approval that gives the number stamps the buyer as issued (renderer/invoicing.js); its
    // FIRST number, so what the job carried is dropped and stamped fresh (#3251 review).
    stampNewlyIssuedInvoice: (o) => stamped.push(o.id),
    saveAll() {}, renderKanban() {}, renderLogs() {}, renderDashboard() {}, toast() {}, t: (k) => k, Date,
  });
  vm.runInContext(body + '\nglobalThis.approveQuote = approveQuote;', ctx);
  ctx.approveQuote('Q1');
  ctx.approveQuote('Q1');
  const o = ctx.printLog[0];
  assert.equal(o.status, 'pending');
  assert.equal(o.statusHistory.length, 1, 'one move');
  assert.equal(o.invoiceNum, 'INV-1');
  assert.equal(n, 1, 'one number taken');
  assert.deepEqual(stamped, ['Q1'], 'stamped once, with the one number');
});

test('approveQuote with main: never numbered here; main numbers the saved job once (ensureNumberOnDisk)', async () => {
  const src = read('renderer/invoicing.js');
  const body = src.slice(src.indexOf('function approveQuote('), src.indexOf('async function rejectQuote('));
  const asked = [];
  const ctx = vm.createContext({
    printLog: [{ id: 'Q1', status: 'quote', statusHistory: [] }],
    localDateStr: () => '2026-11-30', hasMainNumbers: () => true, ensureNumberOnDisk: (id) => { asked.push(id); },
    refuseWithoutPrice: () => false,
    OrderNew: () => ({ hasInvoiceNumber: require('../lib/order-new.js').hasInvoiceNumber, allocateInvoiceNumber: () => { throw new Error('no local allocation with main'); } }), Promise,
    stampIssuedInvoice() {}, saveAll() {}, renderKanban() {}, renderLogs() {}, renderDashboard() {}, toast() {}, t: (k) => k, Date,
  });
  vm.runInContext(body + '\nglobalThis.approveQuote = approveQuote;', ctx);
  ctx.approveQuote('Q1');
  ctx.approveQuote('Q1');
  await new Promise((r) => setImmediate(r));
  assert.equal(ctx.printLog[0].invoiceNum, undefined, 'not numbered on this copy');
  assert.deepEqual(asked, ['Q1'], 'main asked once');
});

test('the quotes list: a second Approve (or Reject) right after one is ignored, so it cannot land on the NEXT quote', () => {
  const src = read('renderer/wire-events.js');
  const at = src.indexOf("$('#quotesSection')?.addEventListener('click'");
  const block = src.slice(at - 400, at + 1200);
  assert.match(block, /const QUOTE_ACT_GAP_MS = \d+;/);
  assert.match(block, /if \(approve \|\| reject\) \{\s*if \(Date\.now\(\) - quoteActAt < QUOTE_ACT_GAP_MS\) return;\s*quoteActAt = Date\.now\(\);\s*\}\s*if \(approve\) approveQuote\(approve\.dataset\.id\);/);
});
