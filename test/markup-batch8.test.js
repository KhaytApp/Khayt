// #128, eighth area: the job page and its cards on the html`` tag. The real renderer files are
// drawn in jsdom with hostile values and every money branch switched on (the money rules are
// stubbed: what is under test is how the page writes what they say, not what they say).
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
};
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
  order('J2', { aboveBillAsk: { amount: 30, at: '2026-12-09' } }),
  order('J3', { status: 'quote', carriedFrom: null }),
  order('J0', {}),
];
require('../renderer/job-page-cards.js');
require('../renderer/job-page.js');
const page = (id) => { g.openJobPage(id); return document.getElementById('jobPage'); };
const $$ = (el, s) => [...el.querySelectorAll(s)];

test('job page: hostile names, words and amounts show as text everywhere on the page', () => {
  for (const id of ['J1', 'J2', 'J3']) {
    const el = page(id);
    assert.equal($$(el, 'b b, h2 b, .jp-row b, span b').length, 0, id + ': no markup from a value');
    assert.equal(el.querySelector('.jp-title').firstChild.textContent.trim(), H + 'proj');
    assert.ok(el.querySelector('.jp-eyebrow').textContent.includes(JSON.stringify({ ref: '#' + id + H })));
    assert.equal(el.querySelector('.jp-part-name').textContent, H + 'part');
    assert.ok(el.querySelector('.jp-part .jp-sub').textContent.includes(H + 'm'));
    assert.ok(el.querySelector('.jp-head .jp-sub').textContent.includes(H + 'client · '));
    assert.deepEqual($$(el, 'select[data-jp-op] option').map((o) => o.textContent), ['jp.no_operator' + H, H + 'op', 'old']);
    assert.equal($$(el, '[data-jp-step]').find((b) => b.dataset.jpStep === 'done' + H).textContent, 'jp.step.done' + H + H);
    assert.equal(el.querySelector('[data-jp-step="hold"]').getAttribute('aria-describedby'), 'jpBlocked', 'a blocked step points at its reason');
    assert.equal(el.querySelector('#jpBlocked').textContent, 'jp.blocked.needs' + H + H);
    assert.equal($$(el, '.jp-track-step').length, 2);
    assert.ok(el.querySelector('.jp-track-step').classList.contains('is-done' + H));
  }
});

test('job page: the money card writes each figure as text, in its own row', () => {
  const el = page('J1');
  const money = $$(el, '.jp-card').find((c) => c.querySelector('.jp-card-head').textContent.startsWith('jp.money'));
  // The money block (C1, Figma 294:151): the headline figure, then rows in two groups, the
  // customer's (total, paid, owed back) and, under a rule, the shop's (cost, labour, margin).
  const rows = $$(money, '.jp-money-rows > .jp-row');
  assert.equal(rows.length, 6, 'total, paid, owed back, cost, labour, margin');
  assert.ok(rows.every((r) => r.querySelectorAll('span').length >= 2), 'each a label and a figure');
  assert.ok(rows.some((r) => r.textContent.includes('SAR 100.00' + H)), 'the total, as text');
  assert.equal(money.querySelector('.jp-money-amount').textContent, 'SAR 100.00' + H, 'the headline, as text');
  assert.ok(rows.some((r) => r.textContent.includes('42 %')), 'the margin');
  assert.equal(el.querySelector('.jp-pav b').textContent, 'jp.mismatch_line' + H + JSON.stringify({ amount: '9', paid: 'USD' + H, job: 'SAR' }));
  assert.equal($$(el, '.jp-pav').length, 3, 'mismatch, Tamara, owed back: one card each');
  assert.equal(el.querySelector('[data-jp="bnpl-apply"]').dataset.link, 'L1' + H);
  assert.ok(el.querySelector('[data-jp="pav-reinvoice"]'), 'a void: New invoice');
  assert.ok(el.querySelector('[data-jp="pav-fix"]'), 'carry excess: Fix');
  assert.ok(page('J2').querySelector('[data-jp="pav-uncarry"]'), 'a live job carried from another: its row');
  assert.equal($$(el, '.jp-cn-row').length, 2);
  assert.equal(el.querySelector('[data-jp="cn-print"]').dataset.note, 'n1' + H);
  assert.ok(el.querySelector('.jp-cn-line').textContent.startsWith('CN-n1' + H + H + ' #1 · '), 'two unnumbered notes told apart, once escaped');
  assert.ok(el.querySelector('.jp-note.jp-pav-excess'), 'the portal note');
  assert.equal(el.querySelector('.qpl-line-host i').textContent, 'pay', 'the pay-link line stays markup');
  assert.ok(el.querySelector('.jp-profit table.prof'), 'profitability stays markup');
  assert.ok(el.querySelector('[data-jp="plan"]').textContent.endsWith(' · 2'));
  const ask = page('J2').querySelector('.jp-ask');
  assert.ok(ask && ask.querySelector('[data-jp="above-refund"]') && ask.querySelector('[data-jp="above-keep"]'), 'the above-the-bill question');
  assert.ok(page('J3').querySelector('.jp-note').textContent.startsWith('jp.quote_money_note'), 'a quote: its note');
});

test('job page: milestones and activity, including the time editor', () => {
  const el = page('J1');
  const ms = el.querySelector('.jp-milestones');
  assert.ok(ms.querySelector('.jp-banner strong'));
  assert.ok(ms.querySelector('.jp-row span').textContent.startsWith(H + 'deposit · 50%'), 'the label as text, once');
  assert.ok(ms.querySelector('[data-jp="ms-diff"]') && ms.querySelector('[data-jp="ms-refresh"]'));
  assert.ok(ms.querySelector('.jp-row.is-strong.is-warn'), 'the "adds up to" row');
  el.querySelector('[data-jp="time-edit"]').click();
  const input = document.querySelector('#jobPage [data-jp-time]');
  assert.equal(input.getAttribute('value'), '2026-12-02T11:00' + H);
  assert.equal(input.getAttribute('aria-label'), 'jp.actual_start' + H);
  document.querySelector('#jobPage [data-jp="time-cancel"]').click();
});

test('job page cards: photos, files, the time-lapse and the foreign cards', async () => {
  const el = page('J2');
  const cards = el.querySelector('.jp-cards');
  assert.equal(cards.dataset.jpcJob, 'J2');
  assert.equal($$(cards, '.jp-photo img').length, 1);
  assert.ok(cards.querySelector('.jp-photo-star'), 'its product: use as the product photo');
  assert.equal(cards.querySelector('.jp-file .jp-row-name').textContent, H + 'a.3mf');
  assert.ok(cards.querySelector('[data-jpc="comments"]'), 'the comments box is an element, not text');
  assert.ok(cards.querySelector('.jp-updates ul.cu') && cards.querySelector('.jp-apps .pe input'), 'the foreign cards stay markup');
  assert.equal($$(cards, '.jp-card-head').map((h) => h.textContent)[0], 'oe.photos' + H + ' · 1');
  const lapse = cards.querySelector('.jp-lapse');
  assert.equal($$(lapse, '.jp-hint bdi').length, 3, 'the file, its size and when, each isolated');
  assert.equal(lapse.querySelector('.jp-hint bdi').textContent, H + 'v');
  assert.equal(lapse.querySelector('.jp-row-name bdi').textContent, H + 'u1', 'the printer, isolated');
  // Keep → copying → too large.
  let resolve; g.hubAPI.timelapseKeep = () => new Promise((r) => { resolve = r; });
  lapse.querySelector('[data-jpc="lapse-keep"]').click();
  await new Promise((r) => setTimeout(r, 0));
  const copying = document.querySelector('#jobPage .jp-lapse');
  assert.ok(copying.querySelector('.jp-lapse-bar[role="progressbar"]'), 'copying: the bar');
  assert.equal(copying.querySelector('.jp-row-name bdi').textContent, H + 'u1');
  resolve({ ok: false, reason: 'over-budget', bytes: 300 * 1048576, maxBytes: 150 * 1048576 });
  await new Promise((r) => setTimeout(r, 0));
  const large = document.querySelector('#jobPage .jp-lapse');
  assert.ok(large.querySelector('[data-jpc="lapse-open"]'), 'too large: open it on the printer');
  assert.equal(large.querySelector('b'), null);
});

test('job page cards: no connected app, no empty card', () => {
  const was = g.pluginEditorHtml;
  g.pluginEditorHtml = () => '';
  try { assert.equal(page('J3').querySelector('.jp-apps'), null); } finally { g.pluginEditorHtml = was; }
});

test('job page: milestones in sync draw no empty button row, and an empty track no empty list (#3269 review)', () => {
  const gap = g.KhaytPaymentReminder.milestoneGap;
  const steps = g.KhaytOrderNextStep.nextSteps;
  try {
    // Neither button: nothing unissued is off, and no issued row is short.
    g.KhaytPaymentReminder.milestoneGap = () => ({ stale: false, price: 93, unissuedDiff: 0,
      rows: [{ id: 'm1', issued: true, diff: 0, expected: 50, amount: 50 }, { id: 'm2', issued: false, diff: 0, expected: 43, amount: 43 }] });
    g.KhaytOrderNextStep.nextSteps = (o) => Object.assign(steps(o), { track: [] });
    const el = page('J1');
    const ms = el.querySelector('.jp-milestones');
    assert.ok(ms, 'the card is still drawn');
    assert.equal(ms.querySelector('.jp-actions'), null, 'no empty row of actions');
    assert.equal(el.querySelector('.jp-track'), null, 'no empty track');
    // One button alone still gets its row.
    g.KhaytPaymentReminder.milestoneGap = () => ({ stale: false, price: 97, unissuedDiff: 0,
      rows: [{ id: 'm1', issued: true, diff: 4, expected: 54, amount: 50 }] });
    const one = page('J1').querySelector('.jp-milestones .jp-actions');
    assert.ok(one && one.querySelector('[data-jp="ms-diff"]') && !one.querySelector('[data-jp="ms-refresh"]'));
  } finally {
    g.KhaytPaymentReminder.milestoneGap = gap;
    g.KhaytOrderNextStep.nextSteps = steps;
  }
});
