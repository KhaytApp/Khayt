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
    KhaytMaintenance: { dueTasks: () => [{ id: 'T1', machineId: 'M1', name: H + 't', status: 'overdue' }] },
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
