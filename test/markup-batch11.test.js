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
  const { dom, doc } = page({ machines: [MACH], machineStatusCache: {} });   // no reading yet: the badge with a hint
  try {
    delete require.cache[require.resolve('../renderer/machines.js')];
    const M = require('../renderer/machines.js');
    const box = doc.createElement('div');
    box.innerHTML = String(M.machineLiveBadge(MACH));
    clean(box, 'badge');
    const b = box.querySelector('.machine-live-state');
    assert.ok(b, 'a badge');
    assert.ok(b.hasAttribute('title'), 'the hint is a title attribute');
    assert.ok(!/&(quot|amp|lt);/.test(b.getAttribute('title')), 'the title is the words, not escaped quotes');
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
    inventory: [{ id: 'S1', material: 'PLA' + H, color: '#ff0000', weight: 500, usageHistory: [{ date: new Date().toISOString().slice(0, 10), weightUsed: 120 }] }],
  });
  try {
    delete require.cache[require.resolve('../renderer/dashboard.js')];
    const D = require('../renderer/dashboard.js');
    let host = doc.getElementById('materialUsageChart');
    if (!host) { host = doc.createElement('div'); host.id = 'materialUsageChart'; doc.body.appendChild(host); }
    D.renderMaterialUsageChart();
    const svg = doc.querySelector('#materialUsageChart svg, svg[viewBox]');
    assert.ok(svg, 'the chart is drawn'); {
      assert.ok(svg.querySelectorAll('text').length > 0, 'labels are SVG text, not one escaped string');
      assert.ok(!svg.parentNode.textContent.includes('<line'), 'never the SVG as text');
    }
  } finally { dom.teardown(); }
});

// ── The printers tab's sheets, opened with hostile values (the #3277 review's ask, carried to this area) ──
function modalPage(state) {
  const p = page(state);
  for (const m of require('node:fs').readdirSync(require('node:path').join(__dirname, '..', 'lib'))) {
    if (m.endsWith('.js')) { try { require('../lib/' + m); } catch (_) { /* a Node-only module */ } }
  }
  const out = [];
  const mk = (o, body) => { const d = p.doc.createElement('div'); d.className = 'overlay'; d.innerHTML = String(body); p.doc.body.appendChild(d); out.push({ title: o && o.title, el: d }); try { if (o && o.onMount) o.onMount(d); } catch (_) { /* a mount's wiring is not under test */ } return d; };
  globalThis.openFormModal = (o) => mk(o, o.bodyHtml);
  globalThis.appendStackedModal = (b) => mk(null, b);
  globalThis._escHandlerStack = [];
  // app-state.js's secret-field helpers (a top-level script, so not reachable through require).
  globalThis.secretFieldPlaceholder = (v) => (v ? 'Leave blank to keep current' : '');
  globalThis.secretInputValue = (v) => (v === '••••' ? '' : (v || ''));
  globalThis.usbOn = globalThis.usbOn || (() => false);
  delete require.cache[require.resolve('../renderer/machines.js')];
  return Object.assign(p, { out, M: require('../renderer/machines.js') });
}
const strict = (el, label, title) => {
  clean(el, label);
  for (const e of el.querySelectorAll('*')) for (const a of e.attributes) {
    assert.ok(!/&(amp|lt|gt|quot|#39);/.test(a.value), `${label}: an attribute escaped twice: ${a.name}=${a.value.slice(0, 60)}`);
    assert.ok(!/\[object Object\]/.test(a.value), `${label}: an object in ${a.name}`);
  }
  const walker = el.ownerDocument.createTreeWalker(el, 4); let n;
  while ((n = walker.nextNode())) assert.ok(!/^\s*,[\s,]*$/.test(n.textContent), `${label}: a stray comma in <${n.parentNode.tagName}>`);
  if (title != null) assert.ok(!/&(amp|lt|gt|quot|#39);/.test(String(title)), `${label}: the title is escaped before the modal escapes it`);
};
const MST = () => JSON.parse(JSON.stringify({
  machines: [{ ...MACH, id: 'M1', nozzle: { installedAt: '2026-11-01', diameter: 0.4 }, serviceIntervalHours: 100 }],
  machMaintTasks: [{ id: 'T1', machineId: 'M1', name: 'Belts' + H, intervalHours: 50 }],
  machMaintLog: [{ id: 'L1', machineId: 'M1', date: '2026-11-01', note: 'Oiled' + H, cost: 3 }],
  waTemplates: [{ id: 'W1', name: 'Tpl' + H, body: 'Hi {client}' + H }],
  printLog: [{ id: 'O1', project: 'Job' + H, client: 'Cl' + H, status: 'pending' }],
  clients: [{ id: 'C1', name: 'Client' + H, phone: '+9665' }],
}));
for (const [fn, args] of [
  ['openMachineEditor', ['M1']], ['openMaintLog', ['M1']], ['logMachineService', ['M1']], ['logNozzleChange', ['M1']],
  ['openPartsToBuy', []], ['openWaTemplateEditor', ['W1']],
]) {
  test(`printers sheet ${fn}: escaped once, every attribute and the title too`, async () => {
    const p = modalPage(MST());
    try {
      globalThis.machMaintTasks = MST().machMaintTasks;
      globalThis.machMaintLog = MST().machMaintLog;
      await (p.M[fn] || globalThis[fn])(...args);
      assert.ok(p.out.length, fn + ' opened');
      p.out.forEach((o, i) => strict(o.el, fn + (i ? '#' + i : ''), o.title));
    } finally { p.dom.teardown(); }
  });
}

// ── Mutation gaps: the plug line's id, the needs box through its real wrapper, the unpaid badge, an offline tile ──
test('printers: a smart plug line carries the machine id escaped once', () => {
  const { dom, doc } = page({ machines: [{ ...MACH, smartPlug: { type: 'tasmota', host: '10.0.0.9' } }] });
  try {
    delete require.cache[require.resolve('../renderer/machines.js')];
    const M = require('../renderer/machines.js');
    M.renderMachines();
    const line = doc.querySelector('#machinesList [data-plug-line]');
    assert.ok(line, 'the plug line is drawn');
    assert.equal(line.getAttribute('data-plug-line'), 'M1' + H);
    for (const b of line.querySelectorAll('button[data-id]')) assert.equal(b.getAttribute('data-id'), 'M1' + H);
  } finally { dom.teardown(); }
});

test('printers: the needs box, drawn the way renderMachineNeeds draws it, is rows and not text', async () => {
  const { dom, doc } = page({ machines: [MACH] });
  try {
    delete require.cache[require.resolve('../renderer/machines.js')];
    const M = require('../renderer/machines.js');
    let list = doc.getElementById('machinesList');
    if (!list) { list = doc.createElement('div'); list.id = 'machinesList'; doc.body.appendChild(list); }
    const box = doc.createElement('div');
    box.setAttribute('data-machine-needs', 'M1' + H);
    list.appendChild(box);
    await M.renderMachineNeeds({ ['M1' + H]: {
      problems: [{ code: 'printer-error', message: 'Jam' + H, severity: 'bad', action: 'look' }],
      waiting: [{ reason: 'bed-to-clear', since: Date.now() - 60000 }],
    } });
    clean(box, 'needs box');
    assert.equal(box.querySelectorAll('.mn-row').length, 2, 'one problem and one wait, as rows');
    const walker = doc.createTreeWalker(box, 4); let n;
    while ((n = walker.nextNode())) assert.ok(!/^\s*,[\s,]*$/.test(n.textContent), 'no comma between the rows');
  } finally { dom.teardown(); }
});

test('dashboard: an unpaid finished job shows its payment badge as markup; an offline printer its error once', () => {
  const today = new Date().toISOString().slice(0, 10);
  const { dom, doc } = page({
    machines: [MACH],
    machineStatusCache: { ['M1' + H]: { error: 'refused' + H } },
    printLog: [{ id: 'O9', project: 'Done' + H, status: 'delivered', price: 80, date: today, printTime: 1, paymentStatus: 'unpaid' }],
  });
  try {
    for (const k of ['updateNotifBadge', 'renderSimpleDashboard', 'populateFilamentDropdown']) globalThis[k] = globalThis[k] || (() => {});
    globalThis.payStatus = () => 'unpaid';
    globalThis.paymentBadge = () => '<span class="badge pay-test">Unpaid</span>';
    delete globalThis.KhaytPrinterRelocate;
    delete require.cache[require.resolve('../renderer/dashboard.js')];
    const D = require('../renderer/dashboard.js');
    D.renderDashboard();
    const host = doc.getElementById('dashboardContent');
    clean(host, 'dashboard');
    assert.ok(host.querySelector('.pay-test'), 'the payment badge is an element');
    const st = host.querySelector('.dash-printer-state');
    assert.ok(st, 'the printer tile says why');
    assert.equal(st.textContent.replace(/^⚠\s*/, ''), 'refused' + H);
  } finally { dom.teardown(); }
});

test('printers: linking a head with no spool to offer says so (an html`` value is truthy even when empty)', async () => {
  const p = modalPage({ machines: [{ ...MACH, id: 'M1' }], machineStatusCache: { M1: { heads: 1, lastUpdated: Date.now() } }, inventory: [] });
  try {
    delete globalThis.operatorCan;
    p.M.openHeadLink('M1', 0);
    assert.ok(p.out.length, 'the sheet opened');
    const el = p.out[0].el;
    strict(el, 'head link', p.out[0].title);
    const box = el.querySelector('.mlink-list');
    assert.ok(box, 'the list box');
    assert.equal(box.querySelectorAll('input[name="mlinkPick"]').length, 0, 'nothing to pick');
    assert.ok(box.textContent.trim().length > 0, 'and it says why, not nothing');
  } finally { p.dom.teardown(); }
});

// ── The #3282 review: the screens no test drew, each with hostile values (Fable, FIX FIRST) ──────────────
// The state's hostile value holds no 'error' (H's onerror would read as an error state and hide the layer).
const SH = '<b title=\'x\'>"&';
const LIVE = () => ({ state: 'printing' + SH, progress: 40, filename: 'job' + H + '.gcode', message: 'msg' + H, fault: 'fault' + H,
  tempNozzle: 210, tempBed: 60, layer: 3, totalLayers: 9, timeRemaining: 3600, lastUpdated: Date.now() });

test('printers: a connected card shows its temperatures and layer as markup, never "<bdi>" as text (#3282 HIGH)', () => {
  const today = new Date().toISOString().slice(0, 10);
  const m = { ...MACH, id: 'M1', nozzle: { material: 'brass' + H, installedAt: today, gramsPrinted: 100 }, nozzleDiameter: '0.4' + H,
    extruderType: 'DD' + H, compatMaterials: ['PLA' + H], serviceInterval: 1 };
  // Five hours printed on a one-hour service interval: the service-due badge is drawn too.
  const { dom, doc } = page({ machines: [m], machineStatusCache: { M1: LIVE() },
    printLog: [{ id: 'O1', project: 'Job' + H, status: 'delivered', machineId: 'M1', printTime: 5, date: today, completedAt: today, price: 10, paymentStatus: 'paid', paidAmount: 10 }] });
  try {
    delete require.cache[require.resolve('../renderer/machines.js')];
    const M = require('../renderer/machines.js');
    M.renderMachines();
    M.updateMachinesLiveStatus();
    const list = doc.getElementById('machinesList');
    clean(list, 'machine card');
    const bdis = [...list.querySelectorAll('bdi')].map((b) => b.textContent);
    assert.ok(bdis.some((x) => x.includes('210')), 'the nozzle temperature is a <bdi>: ' + JSON.stringify(bdis));
    assert.ok(bdis.some((x) => x.includes('60')), 'the bed temperature is a <bdi>');
    assert.ok(bdis.some((x) => x.includes('3') && x.includes('9')), 'the layer is a <bdi>');
    assert.ok(!/<bdi>|&lt;bdi/.test(list.textContent), 'the pieces are joined as markup, not as a string');
    const txt = list.textContent;
    for (const w of ['msg' + H, 'fault' + H, 'brass' + H, '0.4' + H, 'DD' + H, 'PLA' + H]) assert.ok(txt.includes(w), 'reads as written: ' + w.slice(0, 6));
    assert.ok(list.querySelector('.nozzle-progress-bar'), 'the nozzle bar is markup');
    assert.ok([...list.querySelectorAll('.machine-jobs-badge')].some((x) => x.textContent.includes('⚠')), 'the service-due badge is markup');
    assert.ok(list.querySelector('.machine-hrs-stat'), 'the hours line is markup');
  } finally { dom.teardown(); }
});

test('printers: camera tiles take a checked still and only an http(s) stream (#3282 LOW 2, 3)', async () => {
  const good = 'data:image/png;base64,iVBORw0KGgo=';
  const bad = 'data:image/png;base64,AAAA" onerror="alert(1)';
  const stream = 'http://10.0.0.9/stream?a=1&b="' + H;
  const ms = [
    { ...MACH, id: 'C1', webcam: { enabled: true, snapshotUrl: 'http://10.0.0.5/snap' } },
    { ...MACH, id: 'C2', webcam: { enabled: true, snapshotUrl: 'http://10.0.0.6/snap' } },
    { ...MACH, id: 'C3', webcam: { enabled: true, streamUrl: 'javascript:alert(1)//' + H } },
    { ...MACH, id: 'C4', webcam: { enabled: true, streamUrl: stream } },
    // An https still with a quote (Fable, #3282 re-check): safeImageSrc passes it escaped, so rawHtml of the raw value would inject.
    { ...MACH, id: 'C5', webcam: { enabled: true, snapshotUrl: 'http://10.0.0.7/snap' } },
  ];
  const httpsStill = 'https://c.example/x" onerror="alert(1)';
  const { dom, doc } = page({ machines: ms, machineStatusCache: {} });
  try {
    require('../renderer/util.js');
    require('../lib/webcam.js');
    const asked = [];
    globalThis.window.hubAPI = globalThis.hubAPI = {
      webcamSnapshot: async ({ machineId }) => { asked.push(machineId); return { ok: true, dataUrl: machineId === 'C1' ? good : machineId === 'C5' ? httpsStill : bad }; },
    };
    delete require.cache[require.resolve('../renderer/machines.js')];
    const M = require('../renderer/machines.js');
    M.renderMachines();
    await M.refreshMachineCameras();
    const tile = (id) => doc.querySelector(`[data-cam="${id}"]`);
    clean(doc.getElementById('machinesList'), 'camera tiles');
    assert.equal(tile('C1').querySelector('img').getAttribute('src'), good, 'a real still, escaped once');
    assert.equal(tile('C2').querySelectorAll('img').length, 0, 'a still that only starts like a data URL is never drawn');
    assert.equal(doc.querySelectorAll('[onerror]').length, 0);
    for (const img of doc.querySelectorAll('[data-cam] img')) assert.ok(!/^javascript:/i.test(img.getAttribute('src')), 'never a javascript: src');
    // Proxied stills only since Dec 19 2026 (the CSP allows no http: images): a stream-only camera
    // says it is offline, and its address never reaches the page.
    assert.equal(tile('C4').querySelectorAll('img').length, 0, 'a stream is never put in an <img>');
    assert.ok(!doc.documentElement.outerHTML.includes('10.0.0.9'), 'the stream address is not in the page');
    assert.equal(tile('C5').querySelector('img').getAttribute('src'), httpsStill, 'an https still with a quote, escaped once');
    assert.ok(!asked.includes('C4'), 'a stream camera is never asked for a still');
  } finally { delete globalThis.hubAPI; dom.teardown(); }
});

test('printers: network scan results read as written (#3282 LOW 2)', async () => {
  const p = modalPage({ machines: [{ ...MACH, id: 'M1' }] });
  try {
    globalThis.window.hubAPI = globalThis.hubAPI = {
      discoverPrinters: async () => ({ ok: true, printers: [
        { name: 'Found' + H, host: '10.0.0.7' + H, port: 7125, connection: 'moonraker' },
        { name: 'Other' + H, host: 'h' + H },
      ] }),
    };
    await p.M.openMachineEditor('M1');
    const el = p.out[0].el;
    const btn = el.querySelector('#btnScanNetwork');
    assert.ok(btn, 'the scan button');
    btn.click();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    const box = el.querySelector('#machScanResults');
    strict(box, 'scan results');
    assert.equal(box.querySelectorAll('[data-scan-pick]').length, 2, 'two results, each a button');
    assert.ok(box.textContent.includes('Found' + H) && box.textContent.includes('10.0.0.7' + H + ':7125'), 'name and host read as written');
  } finally { delete globalThis.hubAPI; p.dom.teardown(); }
});

test('dashboard: live printer and filament tiles, and the chart legend, read as written (#3282 LOW 2)', () => {
  const today = new Date().toISOString().slice(0, 10);
  const { dom, doc } = page({
    machines: [{ ...MACH, id: 'M1' }],
    machineStatusCache: { M1: LIVE() },
    inventory: [{ id: 'S1', name: 'Spool' + H, material: 'PETG' + H, weight: 20, weightTotal: 1000, hex: '#ff0000',
      usageHistory: [{ date: today, weightUsed: 120 }] }],
    printLog: [{ id: 'O1', project: 'Job', status: 'delivered', price: 10, date: today, completedAt: today, material: 'PETG' + H, weight: 30, filamentId: 'S1', paymentStatus: 'paid', paidAmount: 10 }],
  });
  try {
    for (const k of ['updateNotifBadge', 'renderSimpleDashboard', 'populateFilamentDropdown']) globalThis[k] = globalThis[k] || (() => {});
    globalThis.isLowStock = () => true;   // inventory.js's, not loaded here: the spool is low
    delete require.cache[require.resolve('../renderer/dashboard.js')];
    const D = require('../renderer/dashboard.js');
    D.renderDashboard();
    D.updateDashLivePrinters();
    const host = doc.getElementById('dashboardContent');
    clean(host, 'dashboard tiles');
    const job = host.querySelector('.dash-printer-job');
    assert.ok(job, 'the printer tile is drawn');
    assert.equal(job.textContent, 'job' + H + '.gcode', 'the file name reads as written');
    assert.equal(job.getAttribute('title'), 'job' + H + '.gcode', 'and its title, escaped once');
    const st = host.querySelector('#dashLivePrinters .dash-printer-state');
    assert.ok(st.textContent.startsWith('printing' + SH), 'the state reads as written');
    const names = [...host.querySelectorAll('.dash-printer-name')].map((n) => n.textContent);
    assert.ok(names.includes('Spool' + H), 'the low spool tile reads as written: ' + JSON.stringify(names));
    let chart = doc.getElementById('materialUsageChart');
    if (!chart) { chart = doc.createElement('div'); chart.id = 'materialUsageChart'; doc.body.appendChild(chart); }
    D.renderMaterialUsageChart();
    clean(chart, 'chart');
    assert.ok(chart.textContent.includes('PETG' + H), 'the legend names the material as written');
  } finally { delete globalThis.isLowStock; dom.teardown(); }
});

test('repo-wide: an array of html`` pieces is never .join()ed (the string it makes is escaped as text) (#3282 HIGH)', () => {
  // `bits.join(' · ')` after bits started holding html`` pieces made one plain string, which the tag then
  // escaped: every connected printer card read "Nozzle <bdi>210°</bdi> · Bed …" as text. Interleave with
  // map instead: bits.map((b, i) => (i ? html` · ${b}` : b)).
  const fs = require('node:fs'), path = require('node:path');
  const acorn = require('acorn'), walk = require('acorn-walk');
  const root = path.join(__dirname, '..', 'renderer');
  const files = [];
  (function list(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'locales') list(p); } else if (e.name.endsWith('.js')) files.push(p); } })(root);
  const isTag = (n) => n && n.type === 'TaggedTemplateExpression' && n.tag.type === 'Identifier' && n.tag.name === 'html';
  const returnsTag = (fn) => {
    if (!fn || !/Function/.test(fn.type)) return false;
    if (fn.body.type !== 'BlockStatement') return isTag(fn.body) || (fn.body.type === 'ConditionalExpression' && (isTag(fn.body.consequent) || isTag(fn.body.alternate)));
    let yes = false;
    walk.simple(fn.body, { ReturnStatement(r) { if (isTag(r.argument)) yes = true; } });
    return yes;
  };
  const isMapOfTags = (n) => n && n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed
    && /^(map|flatMap)$/.test(n.callee.property.name) && returnsTag(n.arguments[0]);
  const isTagArray = (n) => n && ((n.type === 'ArrayExpression' && n.elements.some(isTag)) || isMapOfTags(n));
  const found = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    let ast; try { ast = acorn.parse(src, { ecmaVersion: 'latest', locations: true }); } catch (_) { continue; }
    const scopeOf = (anc) => { for (let i = anc.length - 2; i >= 0; i--) if (/Function/.test(anc[i].type)) return anc[i]; return ast; };
    const names = new Map();   // scope node → Set of names holding html`` pieces
    const mark = (anc, name) => { const s = scopeOf(anc); if (!names.has(s)) names.set(s, new Set()); names.get(s).add(name); };
    walk.ancestor(ast, {
      VariableDeclarator(n, anc) { if (n.id.type === 'Identifier' && isTagArray(n.init)) mark(anc, n.id.name); },
      CallExpression(n, anc) {
        const c = n.callee;
        if (c.type === 'MemberExpression' && !c.computed && c.property.name === 'push' && c.object.type === 'Identifier' && n.arguments.some(isTag)) mark(anc, c.object.name);
      },
    });
    const at = (n) => found.push(path.relative(path.join(__dirname, '..'), f) + ':' + n.loc.start.line);
    walk.ancestor(ast, {
      CallExpression(n, anc) {
        const c = n.callee;
        if (c.type !== 'MemberExpression' || c.computed || c.property.name !== 'join') return;
        if (isTagArray(c.object)) return at(n);
        if (c.object.type === 'Identifier') {
          // The name in this function or any enclosing one.
          for (let i = anc.length - 2; i >= -1; i--) {
            const s = i >= 0 ? anc[i] : ast;
            if ((i < 0 || /Function/.test(s.type)) && names.has(s) && names.get(s).has(c.object.name)) return at(n);
          }
        }
      },
    });
  }
  assert.deepEqual(found, [], 'an array of html`` pieces joined into a string:\n' + found.join('\n'));
});
