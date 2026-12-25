// The bell: a dot when something new has come, no number on the bar in the refined look; the open
// list and the button's name say how many, and the count is the true one.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { JSDOM } = require('jsdom');
require('../lib/order-status.js');

const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];
for (const l of LANGS) require(`../renderer/locales/${l}.js`);
const TEXT = Object.fromEntries(LANGS.map((l) => [l, globalThis.KhaytLocales[l]]));
const late = (id) => ({ id, project: id, dueDate: '2020-01-01', status: 'pending', date: '2020-01-01' });
let N;
const $ = (s) => document.querySelector(s);
const dot = () => $('#notifBadge').style.display !== 'none';
const name = () => $('#btnNotifBell').getAttribute('aria-label');
const open = () => { $('#notifPanel').style.display = 'none'; N.openNotifPanel(); };
const close = () => { $('#notifPanel').style.display = 'none'; };

beforeEach(() => {
  const dom = new JSDOM('<body class="khayt-workbench"><button id="btnNotifBell"></button><span id="notifBadge" style="display:none"></span><div id="notifPanel" style="display:none"></div>', { url: 'http://localhost' });
  Object.assign(global, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, $,
    settings: { dismissedNotifs: {}, lowStockThreshold: 200, staleHours: {}, mode: 'professional' }, printLog: [], inventory: [], machines: [], consumables: [], clients: [],
    i18n: { current: 'en' }, t: (k, v) => String(TEXT[i18n.current][k] ?? k).replace(/\{(\w+)\}/g, (m, x) => (v && x in v ? v[x] : m)),
    escapeHtml: (s) => String(s ?? ''), jobRef: (o) => o.id, localName: (c) => c.name, saveAll() {}, switchTab() {}, machineServiceStatus: () => ({}) });
  const p = path.join(__dirname, '../renderer/notifications.js');
  delete require.cache[require.resolve(p)];
  N = require(p);
});

test('a dot for something new, gone once the list was open, back for the next one', () => {
  N.updateNotifBadge();
  assert.equal(dot(), false);
  assert.equal(name(), 'Notifications, ' + TEXT.en['notif.all_clear']);
  printLog.push(late('A'));
  N.updateNotifBadge();
  assert.equal(dot(), true);
  assert.equal($('#notifBadge').textContent, '', 'no number on the bar');
  assert.equal(name(), 'Notifications, 1 notice, something new');
  open();
  assert.equal(dot(), false);
  assert.equal(name(), 'Notifications, 1 notice');
  close(); N.updateNotifBadge();
  assert.equal(dot(), false, 'nothing new since');
  printLog.push(late('B')); N.updateNotifBadge();
  assert.equal(dot(), true);
});

test('a notice that went and came back is new, and so is the next stage of one', () => {
  printLog.push(late('A')); open(); close();
  const [a] = printLog.splice(0); N.updateNotifBadge();
  printLog.push(a); N.updateNotifBadge();
  assert.equal(dot(), true);
  open(); close();
  machines.push({ id: 'M', name: 'M' });
  global.machineServiceStatus = () => ({ warning: true });
  open(); close();
  assert.equal(dot(), false);
  global.machineServiceStatus = () => ({ due: true, warning: true });
  N.updateNotifBadge();
  assert.equal(dot(), true, 'service soon, now due');
});

test('the count is true: what the list cuts off is counted, and a new one among it lights the dot', () => {
  for (let i = 0; i < 11; i++) printLog.push(late('J' + i));
  for (let i = 0; i < 9; i++) inventory.push({ id: 'S' + i, material: 'PLA', weight: 1 });
  for (let i = 0; i < 6; i++) consumables.push({ id: 'C' + i, name: 'C' + i, minStock: 5, stock: 1 });
  open();
  assert.equal(name(), 'Notifications, 26 notices');
  assert.match($('#notifPanel').textContent, /26 notices/);
  assert.deepEqual($('#notifPanel').textContent.match(/\+\d+ more/g), ['+3 more', '+3 more', '+2 more']);
  assert.equal($('#notifPanel').getAttribute('aria-label'), 'Notifications, 26 notices');
  close(); inventory.push({ id: 'new', material: 'PLA', weight: 1 }); N.updateNotifBadge();
  assert.equal(dot(), true, 'the tenth spool is under "+4 more"');
});

test('snoozing one brings the next one in and keeps the list open; "Snooze all" takes the cut-off ones too', () => {
  for (let i = 0; i < 10; i++) printLog.push(late('J' + i));
  open();
  $('#notifPanel .nl-hide').click();
  assert.notEqual($('#notifPanel').style.display, 'none');
  assert.equal(name(), 'Notifications, 9 notices');
  assert.match($('#notifPanel').textContent, /J8/);
  $('#notifDismissAll').click();
  assert.equal(name(), 'Notifications, ' + TEXT.en['notif.all_clear']);
  assert.equal(Object.keys(settings.dismissedNotifs).length, 10);
});

test('the other looks and Bed Ready keep the number, never a dot', () => {
  document.body.className = 'khayt-vivid';
  printLog.push(late('A'), late('B')); N.updateNotifBadge();
  assert.equal($('#notifBadge').textContent, '2');
  open(); close();
  assert.equal(dot(), true); assert.equal($('#notifBadge').classList.contains('is-dot'), false);
  assert.equal(name(), 'Notifications, 2 notices');
});

test('in every language: its plural, and the name follows a change of language', () => {
  const said = { ar: ['إشعار واحد', 'إشعاران', '3 إشعارات', '11 إشعارًا', '100 إشعار'], de: ['1 Hinweis', '2 Hinweise', '3 Hinweise', '11 Hinweise', '100 Hinweise'], ja: ['1件の通知', '2件の通知', '3件の通知', '11件の通知', '100件の通知'] };
  for (const l of LANGS) {
    [1, 2, 3, 11, 100].forEach((n, i) => {
      printLog.length = 0; for (let k = 0; k < n; k++) printLog.push(late('J' + k));
      i18n.current = l; document.dispatchEvent(new window.Event('languagechange'));
      assert.doesNotMatch(name(), /notif\.|\{/, l);
      assert.ok(name().startsWith(TEXT[l]['notif.title']), l);
      if (said[l]) assert.ok(name().includes(said[l][i]), `${l} ${n}: ${name()}`);
    });
  }
});

test('a storage that refuses or holds something else only costs the dot', () => {
  printLog.push(late('A'));
  localStorage.setItem('khayt.notifSeen.v1', '{"a":1}'); N.updateNotifBadge(); assert.equal(dot(), true);
  global.localStorage = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } };
  open(); assert.equal(name(), 'Notifications, 1 notice, something new');
});

test('the open list: the job first, under it the customer and how late, the latest first, and no emoji', () => {
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  clients.push({ id: 'C', name: 'Najd Robotics' });
  printLog.push({ ...late('Arm'), clientId: 'C', dueDate: day(1) }, { ...late('Case'), dueDate: day(5) });
  const rows = () => [...document.querySelectorAll('.nl-row')].map((r) => [r.querySelector('.nl-name').textContent, r.querySelector('.nl-sub')?.textContent]);
  open();
  assert.deepEqual(rows(), [['Case', '5 days late'], ['Arm', 'Najd Robotics · 1 day late']]);
  assert.equal($('.nl-group').textContent, 'Late jobs');
  i18n.current = 'ar'; open();
  assert.deepEqual([$('.nl-group').textContent, rows()[0][1]], [TEXT.ar['dash.late_jobs'], 'متأخر 5 أيام']);
  assert.doesNotMatch($('#notifPanel').textContent, /\p{Extended_Pictographic}/u);
  // A hobbyist's list names no customer.
  i18n.current = 'en'; settings.mode = 'enthusiast'; open();
  assert.deepEqual(rows()[1], ['Arm', '1 day late']);
});

test('the open list by keyboard: every row and its × are buttons, × says what it does, Escape closes', () => {
  printLog.push(late('A'), late('B')); open();
  const buttons = [...document.querySelectorAll('.nl button')];
  assert.equal(buttons.length, 5);
  assert.equal(document.querySelector('.nl-hide').getAttribute('aria-label'), 'Snooze until tomorrow, A');
  document.querySelector('.nl-hide').click();
  assert.deepEqual([...document.querySelectorAll('.nl-name')].map((x) => x.textContent), ['B']);
  assert.equal(document.activeElement, $('.nl-hide'), 'the next one has the focus');
  assert.ok(Date.parse(settings.dismissedNotifs['overdue:A']) > Date.now());
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.deepEqual([$('#notifPanel').style.display, document.activeElement.id], ['none', 'btnNotifBell']);
});
