// Item 105 (a), Figma 274:151 A4-1: the job page's question when a payment plan holds money above the bill.
// Keep {amount} as owed back answers it through lib/order-payment.js answerAboveBill (whose money is held
// by test/fixtures/synced-above-bill-vectors.json); Not now folds only the buttons, until the page is opened
// again. Drawn in jsdom from the real renderer files, the payment rules stubbed with a spy.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { JSDOM } = require('jsdom');

const H = `<b>&"'x&lt;</b>`;
const dom = new JSDOM('<!doctype html><html><body><main id="mainContent"></main></body></html>', { url: 'http://localhost/' });
const g = globalThis;
g.document = dom.window.document;
g.CSS = { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };
g.shownMaterial = require('../lib/invoice-document.js').shownMaterial;
g.escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
g.safeImageSrc = (s) => (/^data:image\//.test(String(s || '')) ? String(s) : '');
g.t = (k, v) => k + H + (v ? JSON.stringify(v) : '');
g.localeTag = () => 'en-US';
g.localDateStr = () => '2026-12-11';
g.fmtMoney = (n) => 'SAR ' + Number(n).toFixed(2) + H;
g.jobRef = (o) => '#' + o.id + H;
g.isoToLocalInput = (s) => String(s).slice(0, 16) + H;
g.mayEditInvoicing = () => true;
g.toast = () => {}; g.saveAll = () => {}; g.uid = () => 'u';
g.settings = {}; g.clients = [{ id: 'C1', name: H + 'client' }]; g.localName = (c) => c.name;
g.machines = [{ id: 'M1', name: H + 'u1' }];
g.operators = [{ id: 'P1', name: H + 'op' }, { id: 'P2', name: 'old', active: false }];
g.products = [{ id: 'PR1' }];
g.KhaytOrderMoney = { jobCost: () => 30, jobFixedCost: () => 5, orderCurrency: () => 'SAR' };
g.KhaytOrderEdit = { marginOf: () => 42 };
g.KhaytOrderPayment = {
  paidBeforeVoidOf: () => 10, owedBackOf: () => 50, carryExcessOf: () => 7, aboveBillNow: () => 5,
  overpaidReceipts: () => [{ at: '2026-11-03', amount: 50, method: 'cash' }], overpaidIn: () => 50,
  effectiveCarry: () => 20, carryProblemOf: () => ({ reason: 'excess', counts: 20 }),
  aboveBillNow: () => 150, answerAboveBill: (j, a) => { calls.push([j.id, a]); return answer; },
  settleAboveBill: (j) => { settles.push(j.id); return 0; },
};
const settles = [];
const calls = [];
let answer = { ok: true };
const toasts = [];
g.toast = (m, kind) => toasts.push([m, kind]);
let saves = 0;
g.saveAll = () => { saves++; };
g.KhaytPortalOwner = { unresolvedMismatches: () => [{ amount: 9, paidIn: 'USD' + H, currency: 'SAR' }] };
g.KhaytBnplConfirm = { paidIn: (l) => l, canApply: () => true, unappliedLinks: () => [{ id: 'L1' + H, provider: 'tamara', amount: 12 }] };
g.KhaytInvoiceReversal = { creditNoteNumber: (o, n) => 'CN-' + n.id + H };
g.KhaytPaymentReminder = { milestoneGap: () => ({ stale: true, price: 100, unissuedDiff: 3,
  rows: [{ id: 'm1', issued: true, diff: 4, expected: 54, amount: 50 }, { id: 'm2', issued: false, diff: 0, expected: 46, amount: 43 }] }) };
g.KhaytPrintedOutside = { mayOffer: () => true }; g.openPrintedOutside = () => {};
g.openPaymentPlanDialog = () => {};
// Markup other screens build and escape themselves: kept as markup (rawHtml) until they move to the tag.
g.payLinkLineHtml = (o) => `<div class="qpl-line-host" data-id="${g.escapeHtml(o.id)}"><i>pay</i></div>`;
g.buildProfitabilityHtml = () => '<table class="prof"><tr><td>p</td></tr></table>';
g.customerUpdatesHtml = () => '<ul class="cu"><li>u</li></ul>';
g.pluginEditorHtml = () => '<div class="pe"><input data-x></div>';
g.hubAPI = { pickAndSaveOrderFile: () => {}, pickFile: () => {}, copyFileToVault: () => {} };
g.KhaytOrderNextStep = { nextSteps: (o) => ({
  stage: o.status === 'quote' ? 'quote' : 'printing', owed: 25, late: true,
  pill: { stage: 'printing' + H },
  primary: { code: 'done' + H }, secondary: [{ code: 'hold', blocked: { code: 'needs' + H } }],
  track: [{ state: 'done' + H, stage: 'pending', at: '2026-12-01' }, { state: 'now', stage: 'printing', at: '' }],
}) };
const order = (id, extra) => Object.assign({
  id, project: H + 'proj', clientId: 'C1', dueDate: '2026-12-20', material: H + 'PLA', price: 100, paidAmount: 60, paidAt: '2026-12-02',
  fxRate: 1, operatorId: 'P2', currency: 'SAR', productId: 'PR1',
  parts: [{ name: H + 'part', quantity: 2, material: H + 'm', weight: 12 }, { name: '' }],
  statusHistory: [{ status: 'pending', at: '2026-12-01T10:00:00Z' }],
  printingStartedAt: '2026-12-02T11:00:00Z',
  carriedFrom: { jobId: 'J0', amount: 20 }, creditNotes: [{ id: 'n1' + H, amount: 5, issuedAt: '2026-12-04' }, { id: 'n2', amount: 3 }],
  milestoneInvoices: [{ id: 'm1', label: H + 'deposit', percentage: 50, amount: 50, issuedAt: '2026-12-01' }, { id: 'm2', label: 'rest', amount: 43 }],
  instalments: [{}, {}], portalRepublishGaveUp: true,
  printPhotos: [{ thumb: 'data:image/png;base64,AAAA' }],
  attachedFiles: [{ originalName: H + 'a.3mf', size: 2048 }],
  printerTimelapse: { video: H + 'v.mp4', machineId: 'M1', at: '2026-12-03T11:00:00Z', bytes: 5 * 1048576 },
}, extra);
g.printLog = [
  order('J1', { voidedAt: '2026-12-06', paidAfterVoid: { amount: 40, at: '2026-12-07' } }),
  order('J2', { aboveBillAsk: { key: 'synced:1000.00:1150.00', amount: 150, at: '2026-12-09', planHeld: true } }),
  order('J3', { status: 'quote', carriedFrom: null }),
  order('J0', {}),
];
require('../renderer/job-page-cards.js');
require('../renderer/job-page.js');
const page = (id) => { g.openJobPage(id); return document.getElementById('jobPage'); };

const $$ = (el, s) => [...el.querySelectorAll(s)];

test('the plan\'s question asks Keep {amount} as owed back, with Not now; no Refund', () => {
  const el = page('J2');
  const ask = el.querySelector('.jp-ask');
  assert.ok(ask.querySelector('span').textContent.startsWith('jp.above_plan_held' + H), 'the plan\'s words');
  assert.ok(ask.querySelector('span').textContent.includes('"date"'), 'with the day it was asked');
  const keep = ask.querySelector('[data-jp="above-keep"]');
  assert.ok(keep.textContent.startsWith('jp.above_plan_keep' + H), 'Keep with its amount');
  assert.ok(keep.textContent.includes('SAR 150.00'));
  assert.ok(ask.querySelector('[data-jp="above-later"]'));
  assert.equal(ask.querySelector('[data-jp="above-refund"]'), null, 'no Refund until it is kept');
});

test('Not now folds the buttons, keeps the question, and they come back when the page opens again', () => {
  calls.length = 0;
  page('J2').querySelector('[data-jp="above-later"]').click();
  const el = document.getElementById('jobPage');
  assert.ok(el.querySelector('.jp-ask'), 'the question stays');
  assert.equal(el.querySelector('[data-jp="above-keep"]'), null);
  assert.ok(g.printLog.find((o) => o.id === 'J2').aboveBillAsk, 'nothing cleared');
  assert.equal(calls.length, 0, 'nothing answered');
  assert.ok(page('J2').querySelector('[data-jp="above-keep"]'), 'back on the next open');
});

test('Keep answers the question as keep, and saves', () => {
  calls.length = 0; answer = { ok: true, kept: 150, short: [{ id: 'r2', taken: 350 }] };
  const was = saves;
  page('J2').querySelector('[data-jp="above-keep"]').click();
  assert.deepEqual(calls, [['J2', 'keep']]);
  assert.ok(saves > was, 'saved');
});

test('a Keep the plan cannot make room for says why, and the question stays', () => {
  calls.length = 0; toasts.length = 0; settles.length = 0; answer = { ok: false, refused: 'base_above_bill' };
  page('J2').querySelector('[data-jp="above-keep"]').click();
  assert.deepEqual(settles, [], 'only a changed refusal settles');
  assert.deepEqual(toasts.map((x) => x[1]), ['error']);
  assert.ok(toasts[0][0].startsWith('jp.above_plan_base'));
  assert.ok(document.querySelector('#jobPage [data-jp="above-keep"]'), 'still asked');
});

test('a Keep on a question the job has moved past says the figure changed, with what is above now', () => {
  calls.length = 0; toasts.length = 0; settles.length = 0; answer = { ok: false, refused: 'changed', above: 150 };
  page('J2').querySelector('[data-jp="above-keep"]').click();
  assert.deepEqual(settles, ['J2'], 'that one job is settled after the refusal, so the new question is asked');
  assert.deepEqual(toasts.map((x) => x[1]), ['error']);
  assert.ok(toasts[0][0].startsWith('pay.price_below_changed'), toasts[0][0]);
  assert.ok(toasts[0][0].includes('150'), 'the amount above the bill now');
  assert.ok(document.querySelector('#jobPage [data-jp="above-keep"]'), 'still asked');
});
