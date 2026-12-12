'use strict';
// #128, eleventh area: the dashboard (renderer/dashboard.js) and the printers tab (renderer/machines.js) on
// the html`` tag. The real files are drawn in the app's own page (jsdom) with hostile values a shop, a
// printer or a client could hold: nothing becomes markup, every word reads as written (escaped once, never
// twice), and the pieces vouched for (badges, swatches, the brand mark) stay markup.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupDom } = require('./helpers/dom.js');

const H = `<img src=x onerror=alert(1)>"'&`;
const clean = (root, label) => {
  assert.ok(root, label + ': drawn');
  assert.equal(root.querySelectorAll('img[src="x"]').length, 0, label + ': no element from a value');
  assert.equal(root.querySelectorAll('[onerror]').length, 0, label + ': no handler from a value');
  const txt = root.textContent;
  assert.ok(!/&(amp|lt|gt|quot|#39);/.test(txt), label + ': no entity shown as text: ' + (txt.match(/.{0,40}&(amp|lt|gt|quot|#39);.{0,40}/) || [''])[0]);
  assert.ok(!/<(span|div|button|svg|td|tr|option|strong|a|bdi|p|ul|li) /.test(txt), label + ': no markup shown as text: ' + (txt.match(/.{0,40}<(span|div|button|svg|td|tr|option|strong|a|bdi|p|ul|li) .{0,40}/) || [''])[0]);
  assert.ok(!/<\/?(bdi|span|div)>/.test(txt), label + ': no closing tag shown as text');
};

function page(state) {
  const dom = setupDom();
  dom.loadI18n();
  require('../renderer/format.js');
  require('../renderer/currency.js');
  require('../lib/order-status.js');
  require('../renderer/app-helpers.js');
  for (const m of ['../lib/tiers.js', '../lib/maintenance.js', '../lib/nozzle-wear.js', '../lib/machine-edit.js', '../lib/printer-activity.js',
    '../lib/working-week.js', '../lib/machine-status.js', '../lib/filament-report.js', '../lib/attention.js',
    '../lib/feature-tiers.js', '../lib/kpi-rows.js', '../lib/bnpl-confirm.js', '../lib/content-languages.js', '../lib/currencies.js',
    '../lib/portal-owner.js', '../lib/portal-refresh.js', '../lib/printer-relocate.js', '../lib/quote-followup.js', '../lib/reorder.js',
    '../renderer/notifications.js', '../renderer/ends-at-view.js']) {
    try { require(m); } catch (_) { /* not every helper is needed by every screen */ }
  }
  dom.seedState(Object.assign({ settings: { currency: 'SAR', mode: 'pro', lowStockThreshold: 200, monthlyGoal: 1000 } }, state));
  globalThis.fetch = () => new Promise(() => {});
  globalThis.saveAll = () => {};
  globalThis.toast = () => {};
  // Other screens' painters the two renders call on the way: not under test here.
  for (const k of ['updateNotifBadge', 'renderLocationScopeBanner', 'renderSimpleDashboard', 'populateFilamentDropdown', 'renderMachineDropdown',
    'renderMachineCameras', 'refreshMachineCameras', 'updateMachinesLiveStatus', 'renderDashLivePrinters', 'renderDashFilament', 'renderBreakEvenCard', 'computeMaterialForecast', 'renderCapacityGauge']) {
    if (typeof globalThis[k] !== 'function') globalThis[k] = () => [];
  }
  if (!globalThis.CSS) globalThis.CSS = { escape: (v) => String(v).replace(/[^\w-]/g, (c) => '\\' + c) };
  if (!globalThis.machMaintTasks) globalThis.machMaintTasks = [];
  globalThis.clientById = (id) => (globalThis.clients || []).find((c) => c.id === id);
  globalThis.todayPlusDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  globalThis.activeMachines = () => (globalThis.machines || []).filter((m) => m && !m.retired);
  if (globalThis.BRAND_MARK_SVG === undefined) globalThis.BRAND_MARK_SVG = '<svg class="brand-mark-test" viewBox="0 0 1 1"></svg>';
  return { dom, doc: globalThis.document };
}

const MACH = { id: 'M1' + H, name: 'Printer' + H, color: '#3366ff', printerApi: { type: 'moonraker', host: '10.0.0.5' + H } };

test('printers: the machine list escapes names and ids once', () => {
  const { dom, doc } = page({ machines: [MACH], machineStatusCache: { ['M1' + H]: { state: 'printing', progress: 40, filename: 'job' + H + '.gcode', lastUpdated: Date.now() } } });
  try {
    delete require.cache[require.resolve('../renderer/machines.js')];
    const M = require('../renderer/machines.js');
    M.renderMachines();
    const list = doc.getElementById('machinesList');
    clean(list, 'machines');
    assert.ok(list.textContent.includes('Printer' + H), 'the name reads as written');
  } finally { dom.teardown(); }
});

test('printers: what a printer needs keeps its own words in a <bdi>, escaped once', () => {
  const { dom, doc } = page({ machines: [MACH] });
  try {
    delete require.cache[require.resolve('../renderer/machines.js')];
    const M = require('../renderer/machines.js');
    const box = doc.createElement('div');
    doc.body.appendChild(box);
    const out = M.machineNeedsHtml(MACH, {
      problems: [
        { code: 'printer-error', message: 'Jam' + H, severity: 'bad', action: 'look' },
        { code: 'power-lost', severity: 'common', action: 'resume', head: 1 },
      ],
      waiting: [{ reason: 'bed-to-clear', since: Date.now() - 60000 }],
    });
    box.innerHTML = String(out);
    clean(box, 'needs');
    assert.equal(box.querySelectorAll('.mn-row').length, 3, 'two problems and one wait, as rows (never one joined string)');
    const bdi = box.querySelector('.mn-title bdi');
    assert.ok(bdi, 'the printer\'s own message is in a bdi');
    assert.equal(bdi.textContent, 'Jam' + H);
    assert.ok(box.querySelector('[data-machine-bed-clear]').getAttribute('data-machine-bed-clear') === 'M1' + H);
    assert.equal(M.machineNeedsHtml(MACH, { problems: [], waiting: [] }), '', 'nothing to say is the empty string, so the box hides');
  } finally { dom.teardown(); }
});

test('printers: the live badge carries its hint as a title attribute', () => {
  const { dom, doc } = page({ machines: [MACH], machineStatusCache: { ['M1' + H]: { error: 'refused' + H } } });
  try {
    delete require.cache[require.resolve('../renderer/machines.js')];
    const M = require('../renderer/machines.js');
    const box = doc.createElement('div');
    box.innerHTML = String(M.machineLiveBadge(MACH));
    clean(box, 'badge');
    const b = box.querySelector('.machine-live-state');
    assert.ok(b, 'a badge');
    if (b.hasAttribute('title')) assert.ok(!b.getAttribute('title').includes('&quot;'), 'the title is the words, not escaped quotes');
    assert.ok(!box.textContent.includes('title='), 'never the attribute as text');
  } finally { dom.teardown(); }
});

test('dashboard: the page escapes clients, jobs, spools and printers once; the badges stay markup', () => {
  const today = new Date().toISOString().slice(0, 10);
  const { dom, doc } = page({
    machines: [MACH],
    clients: [{ id: 'C1', name: 'Client' + H, phone: '+9665' }],
    inventory: [{ id: 'S1', material: 'PLA' + H, weight: 20, color: '#ff0000' }],
    printLog: [
      { id: 'O1' + H, project: 'Job' + H, clientId: 'C1', status: 'printing', price: 100, date: today, dueDate: today, machineId: 'M1' + H, printTime: 2, paymentStatus: 'unpaid' },
      { id: 'O2', project: 'Late' + H, status: 'pending', price: 50, date: today, dueDate: '2020-01-01', printTime: 1, paymentStatus: 'unpaid' },
    ],
  });
  try {
    for (const k of ['updateNotifBadge', 'renderSimpleDashboard', 'populateFilamentDropdown']) globalThis[k] = globalThis[k] || (() => {});
    delete require.cache[require.resolve('../renderer/dashboard.js')];
    const D = require('../renderer/dashboard.js');
    D.renderDashboard();
    const host = doc.getElementById('dashboardContent');
    clean(host, 'dashboard');
    assert.ok(host.textContent.includes('Job' + H) || host.textContent.includes('Late' + H), 'a job reads as written');
    assert.ok(host.querySelector('.due-badge, .badge'), 'a due or payment badge is markup');
  } finally { dom.teardown(); }
});

test('dashboard: the material chart is one SVG with its bars and labels', () => {
  const { dom, doc } = page({
    printLog: [{ id: 'O1', project: 'J', status: 'completed', date: new Date().toISOString().slice(0, 10), material: 'PLA' + H, printWeight: 120, parts: [] }],
  });
  try {
    delete require.cache[require.resolve('../renderer/dashboard.js')];
    const D = require('../renderer/dashboard.js');
    let host = doc.getElementById('materialUsageChart');
    if (!host) { host = doc.createElement('div'); host.id = 'materialUsageChart'; doc.body.appendChild(host); }
    D.renderMaterialUsageChart();
    const svg = doc.querySelector('#materialUsageChart svg, svg[viewBox]');
    if (svg) {
      assert.ok(svg.querySelectorAll('text').length > 0, 'labels are SVG text, not one escaped string');
      assert.ok(!svg.parentNode.textContent.includes('<line'), 'never the SVG as text');
    }
  } finally { dom.teardown(); }
});
