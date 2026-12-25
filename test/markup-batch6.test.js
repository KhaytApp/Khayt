// #128, sixth area: screens that build markup with the html`` tag. Each test renders the real
// renderer file in jsdom with a hostile name and checks it is shown as text, exactly once escaped.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { JSDOM } = require('jsdom');

const H = `<b>&"'x</b>`;
// The app's escaper is a global; defined here so a stray second escape shows as one, not as a crash.
global.escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function notifPanel(data) {
  const dom = new JSDOM('<div id="notifPanel" style="display:none"></div><button id="btnNotifBell"></button>');
  global.window = dom.window;
  global.document = dom.window.document;
  global.$ = (s) => dom.window.document.querySelector(s);
  require('../lib/order-status.js');
  delete global.KhaytHtml; // the renderer must find the tag by itself under Node
  global.t = (k) => k;
  global.switchTab = () => {};
  global.jobRef = (o) => '#' + o.id;
  global.machineServiceStatus = () => ({ due: true, warning: true });
  global.localName = (c) => c.name;
  global.machineName = () => H;
  Object.assign(global, data);
  const p = path.join(__dirname, '../renderer/notifications.js');
  delete require.cache[require.resolve(p)];
  require(p).openNotifPanel();
  return dom.window.document.querySelector('#notifPanel');
}

test('notifications: a hostile project, spool and machine name show as text, escaped once', () => {
  const panel = notifPanel({
    settings: { dismissedNotifs: {}, lowStockThreshold: 200, staleHours: {} },
    printLog: [{ id: 'O1', project: H, dueDate: '2020-01-01', status: 'pending', date: '2020-01-01' }],
    inventory: [{ id: 'S1', material: H, weight: 50, reorderPoint: 200 }],
    machines: [{ id: 'M1', name: H + 'm' }],
    consumables: [],
    clients: [],
    // A maintenance task due on that machine, named by the shop: it reaches the title.
    KhaytMaintenance: { statusWord: (task) => task.status, dueTasks: () => [{ id: 'T1', machineId: 'M1', name: H + 't', status: 'overdue' }] },
    machMaintTasks: [{ id: 'T1' }],
    machineHoursMeter: () => 0,
    // A translation is text too: the group heading is escaped like a name.
    t: (k) => (k === 'notif.group_stock' ? H + 'g' : k),
  });
  delete global.KhaytMaintenance;
  assert.equal(panel.querySelector('b'), null, 'no markup from a name reaches the panel');
  const rows = [...panel.querySelectorAll('.notif-row')].map((r) => {
    const divs = r.querySelectorAll(':scope > div > div');
    return divs.length === 2 ? [divs[0].textContent, divs[1].textContent] : ['', divs[0].textContent];
  });
  const bodies = rows.map((r) => r[1]);
  const titles = rows.map((r) => r[0]);
  assert.ok(bodies.includes(H), 'the overdue order shows its name as typed: ' + JSON.stringify(bodies));
  assert.ok(bodies.includes(H + ' — 50g remaining'), 'the low spool shows its material as typed');
  assert.equal(bodies.filter((b) => b === H + 'm').length, 2, 'the machine name, as typed, on its service and maintenance rows');
  assert.ok(titles.includes('notif.maint_overdue: ' + H + 't'), 'the task name in the title, as typed: ' + JSON.stringify(titles));
  assert.ok([...panel.children].some((d) => d.textContent === H + 'g'),
    'the group heading is its own element, showing the translation as text');
  assert.doesNotMatch(panel.innerHTML, /&amp;(amp|lt|gt|quot|#39);/, 'nothing is escaped twice');
});

test('notifications: the alerts carry plain text; only the panel escapes', () => {
  global.settings = { dismissedNotifs: {}, lowStockThreshold: 200, staleHours: {} };
  global.printLog = [{ id: 'O1', project: 'A & B', dueDate: '2020-01-01', status: 'pending', date: '2020-01-01' }];
  Object.assign(global, { inventory: [], machines: [], consumables: [], clients: [] });
  const p = path.join(__dirname, '../renderer/notifications.js');
  delete require.cache[require.resolve(p)];
  const overdue = require(p).buildNotifications().find((a) => a.type === 'overdue');
  assert.equal(overdue.body, 'A & B');
});

test('notifications: the all-clear panel is tagged too', () => {
  global.t = (k) => (k === 'notif.all_clear' ? H : k);
  const panel = notifPanel({ settings: { dismissedNotifs: {} }, printLog: [], inventory: [], machines: [], consumables: [], clients: [], t: global.t });
  assert.equal(panel.querySelector('b'), null);
  assert.ok(panel.textContent.includes(H));
});

// ── Connect help ("Phone can't connect?") ─────────────────────────────────────────────────────
function connectHelp(plat, t) {
  const dom = new JSDOM('<!doctype html><html><body><div id="modalMount"></div></body></html>', { url: 'http://localhost/' });
  global.window = dom.window; global.document = dom.window.document; global.localStorage = dom.window.localStorage;
  global.hubAPI = { platform: plat, getLanUrl: async () => ({ ok: true, url: 'http://1.2.3.4:3219/' + H }) };
  global.t = t;
  dom.window.hubAPI = global.hubAPI; dom.window.t = t;
  const p = path.join(__dirname, '../renderer/connect-help.js');
  delete require.cache[require.resolve(p)];
  require(p);
  return dom.window;
}
const asDom = (w, safe) => { const d = w.document.createElement('div'); d.innerHTML = String(safe); return d; };

test('connect help: hostile words in every part show as text', async () => {
  const w = connectHelp('win32', (k) => k + H);
  const C = w.KhaytConnectHelp;
  for (const kind of ['phone', 'slicer']) {
    for (const plat of ['win32', 'darwin', 'linux']) {
      const d = asDom(w, C.helpHtml(kind, '', plat));
      assert.equal(d.querySelector('b'), null, kind + ' ' + plat);
      assert.ok(d.querySelector('h3').textContent.endsWith(H));
      assert.equal(d.querySelectorAll('.cc-cause').length, 3, 'three steps, as elements');
      assert.ok([...d.querySelectorAll('.cc-cause h4')].every((h) => h.textContent.endsWith(H)), 'each step heading');
      assert.equal(d.querySelectorAll('.cc-cause p').length, 3, 'each step body is a paragraph, not text');
      assert.ok([...d.querySelectorAll('.cc-cause p')].every((p) => p.textContent.endsWith(H)), 'each step body');
      assert.ok(d.querySelector('.cc-muted').textContent.endsWith(H));
      assert.ok(d.querySelector('[data-cc-act="close"]').textContent.endsWith(H));
      if (plat === 'win32') assert.ok(d.querySelector('[data-cc-act="firewall"]').textContent.endsWith(H));
    }
    const none = asDom(w, C.noneYetHtml(1, false, kind, 60_001));
    assert.equal(none.querySelectorAll('b').length, 1, 'only the note\'s own <b>');
    assert.ok(none.querySelector('b').textContent.endsWith(H));
    assert.ok(none.querySelector('.cc-none-yet > span').textContent.endsWith(H));
    assert.ok(none.querySelector('button').textContent.includes(H));
    const link = asDom(w, C.linkHtml(kind));
    assert.equal(link.querySelector('button').textContent, (kind === 'slicer' ? 'cc.link_slicer' : 'cc.link') + H);
  }
  C.firewallNotice();
  const ov = w.document.getElementById('firewallNoticeOverlay');
  assert.equal(ov.querySelector('b'), null);
  assert.equal(ov.querySelectorAll('.cc-steps li').length, 3, 'three steps, as elements');
  assert.ok([...ov.querySelectorAll('.cc-steps li > span:last-child')].every((s) => s.textContent.endsWith(H)));
  assert.ok(ov.querySelector('#fwnTitle').textContent.endsWith(H));
  assert.ok(ov.querySelector('.cc-p').textContent.endsWith(H));
  assert.ok(ov.querySelector('.cc-muted').textContent.endsWith(H));
  assert.ok(ov.querySelector('[data-cc-act="continue"]').textContent.endsWith(H));
  await C.openHelp('phone');
  const help = w.document.getElementById('connectHelpOverlay');
  assert.equal(help.querySelector('b'), null);
  assert.ok(help.querySelector('.cc-dialog'), 'the dialog is markup, not text');
});

test('connect help: the address goes into the sentence as typed, escaped once', () => {
  const w = connectHelp('win32', (k, p) => (p ? 'reach ' + p.address : k));
  const d = asDom(w, w.KhaytConnectHelp.helpHtml('phone', '1.2.3.4:3219' + H, 'win32'));
  assert.equal(d.querySelector('.cc-p').textContent, 'reach ⁦1.2.3.4:3219' + H + '⁩');
  assert.equal(d.querySelector('b'), null);
});

// ── Connected apps ────────────────────────────────────────────────────────────────────────────
function connectedApps() {
  const dom = new JSDOM('<div id="r"></div>');
  global.window = dom.window; global.document = dom.window.document;
  global.t = (k, v) => (k === 'ca.via_printer' ? 'sent by ' + v.slicer + ' as a printer'
    : k === 'ca.asked_print' ? 'print on ' + v.machine : k + H);
  global.machines = [{ id: 'M1', name: H + 'm' }];
  global.printLog = [];
  const p = path.join(__dirname, '../renderer/connected-apps.js');
  delete require.cache[require.resolve(p)];
  const CA = require(p);
  return { CA, dom: (safe) => { const d = dom.window.document.getElementById('r'); d.innerHTML = String(safe); return d; } };
}
const caState = (o) => Object.assign({
  pair: { enabled: true, mayPair: true },
  prices: { on: false, mayChange: true, connectors: [{ deviceId: 'D1', name: H + 'dev', priceGrant: 'price' }] },
  items: [
    { id: 'I1', name: H + '.3mf', source: 'printer', slicer: H + 'slicer', grams: 12.3, material: H + 'mat' },
    { id: 'I2', name: 'b', source: 'connector', connectorId: 'D1', connectorName: H + 'c', suggested: { intent: 'print', machineId: 'M1' } },
  ],
  accept: { on: false, mayChange: true, key: null, url: null },
}, o);

test('connected apps: hostile names show as text; a machine-supplied name sits in its own <bdi>', () => {
  const { CA, dom } = connectedApps();
  const d = dom(CA.screenHtml(caState({}), Date.now()));
  assert.equal(d.querySelector('b'), null, 'no markup from a name');
  assert.equal(d.querySelector('[data-ca-slicer="D1"] .ca-name bdi').textContent, H + 'dev');
  const file = d.querySelector('[data-ca-item="I1"]');
  assert.equal(file.querySelector('.ca-file bdi').textContent, H + '.3mf');
  const meta = file.querySelector('.ca-line');
  assert.equal(meta.querySelectorAll('bdi').length, 2, 'the slicer and the material, each isolated');
  assert.match(meta.textContent, /^sent by <b>&"'x<\/b>slicer as a printer · ca\.grams.* · <b>&"'x<\/b>mat$/, meta.textContent);
  const origin = d.querySelector('[data-ca-item="I2"] .ca-line bdi');
  assert.equal(origin && origin.textContent, H + 'c', 'the paired slicer\'s name, isolated');
  const asked = d.querySelector('[data-ca-item="I2"] .ca-asked');
  assert.equal(asked.textContent, 'print on ' + H + 'm');
  assert.equal(asked.querySelector('bdi').textContent, H + 'm');
  assert.equal(d.querySelectorAll('[data-ca-slicer]').length, 1, 'the slicer row is markup');
  assert.equal(d.querySelectorAll('[data-ca-item]').length, 2, 'each inbox row is markup');
  assert.equal(d.querySelectorAll('select[data-ca-grant] option').length, 3, 'the grant choices are options');
});

test('connected apps: a switch that is off says aria-checked="false", not an empty value', () => {
  const { CA, dom } = connectedApps();
  const d = dom(CA.screenHtml(caState({}), Date.now()));
  assert.equal(d.querySelector('[data-ca-accept]').getAttribute('aria-checked'), 'false');
  assert.equal(d.querySelector('[data-ca-prices]').getAttribute('aria-checked'), 'false');
  const on = dom(CA.screenHtml(caState({ accept: { on: true, mayChange: true, key: 'K'.repeat(32), url: 'http://1.2.3.4:3219/' + H }, prices: { on: true, mayChange: true, connectors: [] } }), Date.now()));
  assert.equal(on.querySelector('[data-ca-accept]').getAttribute('aria-checked'), 'true');
  assert.equal(on.querySelector('code.ca-v').textContent, 'http://1.2.3.4:3219/' + H, 'the address as text');
  assert.equal(on.querySelectorAll('.ca-accept .ca-kv').length, 2, 'the address and key rows are markup');
});

test('connected apps: Pair a slicer keeps its reason as a whole title', () => {
  const { CA, dom } = connectedApps();
  const d = dom(CA.screenHtml(caState({}), Date.now()));
  const btn = d.querySelector('[data-ca-pair]');
  assert.equal(btn.disabled, true);
  assert.equal(btn.getAttribute('title'), 'ca.pair_needs_accept' + H);
  assert.equal(btn.textContent, 'ca.pair_btn' + H);
});
