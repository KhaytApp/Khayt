'use strict';
// Item 103 (a), Figma 270:151: the USB printer screens (renderer/marlin-usb-ui.js) in jsdom against the
// practice printer. Off unless the preview switch is on; Khayt's own port sheet; the "may restart"
// question before every open with Cancel the default; text from the printer stays text; no reconnect.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
require('../renderer/locales/en.js');
const UI = require('../renderer/marlin-usb-ui.js');
const { createFakeMarlin } = require('./helpers/fake-marlin.js');

const EN = globalThis.KhaytLocales.en;
const t = (k, p) => {
  const s = EN[k];
  if (typeof s !== 'string') throw new Error('missing string ' + k);
  return s.replace(/\{(\w+)\}/g, (m, n) => (p && n in p ? p[n] : m));
};
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const HOSTILE = '<img src=x onerror="alert(1)">';

function world(opts) {
  const o = opts || {};
  const dom = new JSDOM('<!doctype html><html><body><div id="modalMount"></div><div data-usb-card="M1"></div></body></html>');
  const doc = dom.window.document;
  let on = o.on !== false;
  const machines = [{ id: 'M1', name: 'Ender', usb: { baudRate: o.baud || 115200 } }];
  const printers = [];
  const opened = [];
  const port = { open: async (cfg) => { opened.push(cfg); } };
  const PORTS = o.ports || [{ portId: 'p1', name: HOSTILE }, { portId: 'p2', name: 'cu.Bluetooth' }];
  let chooseFn = null;
  const answers = [];
  let waiting = null;
  const hub = {
    onSerialChoose: (fn) => { chooseFn = fn; },
    serialChosen: (nonce, id) => { answers.push({ nonce, id }); if (waiting) { const w = waiting; waiting = null; w(id); } },
  };
  // requestPort is what makes main send serial:choose; the sheet's answer decides it.
  const serial = {
    requests: 0,
    requestPort: () => { serial.requests++; return new Promise((resolve, reject) => { waiting = (id) => (id ? resolve(port) : reject(new Error('No port selected'))); chooseFn(PORTS, 'n' + serial.requests); }); },
    addEventListener() {}, removeEventListener() {},
  };
  const asked = [];
  const confirmModal = async (msg, opt) => { asked.push({ msg, opt }); const a = o.answer; return typeof a === 'function' ? a(asked.length) : a; };
  const appendStackedModal = (markup) => { const ov = doc.createElement('div'); ov.className = 'modal-backdrop'; ov.innerHTML = markup; doc.getElementById('modalMount').appendChild(ov); return ov; };
  let now = 1000;
  const timers = new Map();
  let nextId = 1;
  const toasts = [];
  const ui = UI.init({
    document: doc, enabled: () => on, t, machines: () => machines, hub, serial, confirmModal, appendStackedModal,
    toast: (m, k) => toasts.push([m, k]), now: () => now,
    connectorEnv: {
      now: () => now,
      setInterval: (fn) => { const id = nextId++; timers.set(id, fn); return id; },
      clearInterval: (id) => timers.delete(id),
      transport: () => { const p = createFakeMarlin(o.printer); printers.push(p); return p; },
    },
  });
  const step = (ms) => { const end = now + ms; while (now < end) { now += 1000; for (const fn of [...timers.values()]) fn(); } };
  const card = () => doc.querySelector('[data-usb-card="M1"]');
  const sheet = () => doc.querySelector('.usb-sheet');
  return { dom, doc, ui, hub, serial, port, opened, printers, asked, answers, toasts, timers, step, card, sheet, machines, turn: (v) => { on = v; } };
}

test('the form: nothing while the preview is off; a tick and a speed when it is on', () => {
  assert.equal(String(UI.formHtml({}, t, false)), '');
  const dom = new JSDOM('<!doctype html><body></body>');
  const doc = dom.window.document;
  doc.body.innerHTML = String(UI.formHtml({ usb: { baudRate: 250000 } }, t, true));
  assert.equal(doc.querySelector('#machUsbOn').checked, true);
  assert.deepEqual([...doc.querySelectorAll('#machUsbBaud option')].map((x) => [x.value, x.selected]), [['115200', false], ['250000', true]]);
  assert.match(doc.body.textContent, /can.t start, stop or move anything over USB/);
  assert.deepEqual(UI.readForm(doc, null, true), { baudRate: 250000 });
  doc.querySelector('#machUsbBaud').value = '115200';
  assert.deepEqual(UI.readForm(doc, null, true), { baudRate: 115200 });
  doc.querySelector('#machUsbOn').checked = false;
  assert.equal(UI.readForm(doc, { baudRate: 250000 }, true), null, 'unticked: the printer is no longer USB');
  // Off: the section is not drawn, and what the printer had is kept, not forgotten.
  assert.deepEqual(UI.readForm(doc, { baudRate: 250000 }, false), { baudRate: 250000 });
  doc.body.innerHTML = String(UI.formHtml({}, t, true));
  assert.equal(doc.querySelector('#machUsbOn').checked, false);
  assert.equal(doc.querySelector('#machUsbBaud').value, '115200', '115200 unless said otherwise');
  assert.equal(UI.baudOf({ usb: { baudRate: 9600 } }), 115200, 'a speed not offered is the default');
});

test('connect: Khayt\'s sheet lists the ports as text, then B is asked with Cancel the default, then it opens', async () => {
  const w = world({ answer: true });
  w.ui.paintAll();
  assert.equal(w.card().querySelector('[data-usb-status]').getAttribute('data-usb-status'), 'idle');
  w.card().querySelector('[data-usb-act="connect"]').click();
  await flush();
  const s = w.sheet();
  assert.ok(s, 'the sheet is shown');
  assert.equal(s.querySelector('img'), null, 'a port name is never markup');
  assert.equal(s.querySelectorAll('.usb-port span')[0].textContent, HOSTILE);
  assert.equal(w.asked.length, 0, 'nothing is asked before a port is picked');
  assert.equal(w.opened.length, 0);
  const use = s.querySelector('[data-act="use"]');
  use.click();
  use.click();   // a double click answers main once
  w.doc.dispatchEvent(new w.dom.window.KeyboardEvent('keydown', { key: 'Escape' }));
  await flush();
  assert.deepEqual(w.answers, [{ nonce: 'n1', id: 'p1' }]);
  assert.equal(w.sheet(), null, 'the sheet closes');
  assert.equal(w.asked.length, 1);
  assert.equal(w.asked[0].opt.title, 'Connecting may restart this printer');
  assert.equal(w.asked[0].opt.focusCancel, true, 'Cancel is the default button');
  assert.equal(w.asked[0].opt.okText, 'It\'s idle — connect');
  assert.match(w.asked[0].msg, /Connect only while it is idle\./);
  assert.deepEqual(w.opened, [{ baudRate: 115200 }]);
  w.step(3000);
  await flush();
  const c = w.card();
  assert.equal(c.querySelector('[data-usb-status]').getAttribute('data-usb-status'), 'ready');
  assert.equal(c.querySelector('.usb-meta').textContent, 'USB cable · Marlin 2.1.2.1 · Practice Printer');
  assert.match(c.textContent, /Read-only over USB/);
  assert.ok(c.querySelector('[data-usb-act="disconnect"]'));
  assert.ok(w.printers[0].written.length > 0);
});

test('Cancel on the sheet asks nothing and opens nothing; Cancel on B opens nothing', async () => {
  const a = world({ answer: true });
  a.ui.paintAll();
  a.card().querySelector('[data-usb-act="connect"]').click();
  await flush();
  a.sheet().querySelector('[data-act="cancel"]').click();
  await flush();
  assert.deepEqual(a.answers, [{ nonce: 'n1', id: '' }]);
  assert.equal(a.asked.length, 0);
  assert.equal(a.opened.length, 0);
  assert.equal(a.toasts.length, 0, 'closing the sheet is not an error');
  // Escape on the sheet is Cancel too.
  a.card().querySelector('[data-usb-act="connect"]').click();
  await flush();
  a.doc.dispatchEvent(new a.dom.window.KeyboardEvent('keydown', { key: 'Escape' }));
  await flush();
  assert.deepEqual(a.answers[1], { nonce: 'n2', id: '' });
  assert.equal(a.opened.length, 0);

  for (const answer of [false, undefined, 'yes']) {
    const b = world({ answer });
    b.ui.paintAll();
    b.card().querySelector('[data-usb-act="connect"]').click();
    await flush();
    b.sheet().querySelector('[data-act="use"]').click();
    await flush();
    assert.equal(b.asked.length, 1);
    assert.equal(b.opened.length, 0, String(answer));
    assert.equal(b.card().querySelector('[data-usb-status]').getAttribute('data-usb-status'), 'idle');
  }
});

test('an empty port list: the sheet says so and offers only Cancel', async () => {
  const w = world({ answer: true, ports: [] });
  w.ui.paintAll();
  w.card().querySelector('[data-usb-act="connect"]').click();
  await flush();
  assert.match(w.sheet().textContent, /No USB printer found/);
  assert.equal(w.sheet().querySelector('[data-act="use"]'), null);
});

test('the preview off: no sheet, no question, no card; switching it off closes an open port', async () => {
  const w = world({ answer: true, on: false });
  w.ui.paintAll();
  assert.equal(w.card().innerHTML, '');
  assert.deepEqual(await w.ui.connect('M1'), { ok: false, reason: 'off' });
  assert.equal(w.serial.requests, 0);
  // A serial:choose nobody asked for (or with the switch off) is answered empty, with no sheet.
  w.ui.onChoose([{ portId: 'p1', name: 'x' }], 'stray');
  assert.deepEqual(w.answers, [{ nonce: 'stray', id: '' }]);
  assert.equal(w.sheet(), null);
  w.turn(true);
  w.ui.onChoose([{ portId: 'p1', name: 'x' }], 'stray2');
  assert.deepEqual(w.answers[1], { nonce: 'stray2', id: '' }, 'on, but no connect waiting: still empty');

  const v = world({ answer: true });
  v.ui.paintAll();
  v.card().querySelector('[data-usb-act="connect"]').click();
  await flush();
  v.sheet().querySelector('[data-act="use"]').click();
  await flush();
  v.step(2000);
  assert.equal(v.printers[0].isOpen, true);
  v.turn(false);
  v.ui.paintAll();
  assert.equal(v.printers[0].isOpen, false, 'the port is closed, not just hidden');
  assert.equal(v.card().innerHTML, '');
  assert.equal(v.timers.size, 0, 'and its tick cleared');
});

test('B answered yes after the switch went off opens nothing', async () => {
  let w;
  w = world({ answer: () => { w.turn(false); return true; } });
  w.ui.paintAll();
  w.card().querySelector('[data-usb-act="connect"]').click();
  await flush();
  w.sheet().querySelector('[data-act="use"]').click();
  await flush();
  assert.equal(w.asked.length, 1);
  assert.equal(w.opened.length, 0);
});

test('unplugged: Disconnected with Connect again, never reconnecting; Connect again skips the sheet but asks B again', async () => {
  const w = world({ answer: true });
  w.ui.paintAll();
  w.card().querySelector('[data-usb-act="connect"]').click();
  await flush();
  w.sheet().querySelector('[data-act="use"]').click();
  await flush();
  w.step(3000);
  await flush();
  w.printers[0].unplug();
  await flush();
  w.step(60000);
  assert.equal(w.opened.length, 1, 'nothing reopens it');
  const c = w.card();
  assert.equal(c.querySelector('[data-usb-status]').getAttribute('data-usb-status'), 'disconnected');
  assert.match(c.textContent, /The cable was unplugged or the port closed\./);
  assert.match(c.textContent, /Last seen/);
  const again = c.querySelector('[data-usb-act="connect"]');
  assert.equal(again.textContent, 'Connect again…');
  again.click();
  await flush();
  assert.equal(w.serial.requests, 1, 'the port this window has: no sheet');
  assert.equal(w.sheet(), null);
  assert.equal(w.asked.length, 2, 'the question is asked again');
  assert.equal(w.opened.length, 2);
});

test('the speed the printer keeps is the one the port opens at', async () => {
  const w = world({ answer: true, baud: 250000 });
  w.ui.paintAll();
  w.card().querySelector('[data-usb-act="connect"]').click();
  await flush();
  w.sheet().querySelector('[data-act="use"]').click();
  await flush();
  assert.deepEqual(w.opened, [{ baudRate: 250000 }]);
});

test('frames C and D: each state, and text from the printer stays text', () => {
  const dom = new JSDOM('<!doctype html><body><div id="x"></div></body>');
  const el = dom.window.document.getElementById('x');
  const m = { id: 'M1', usb: { baudRate: 250000 } };
  const fw = { name: 'Marlin', version: '2.1.2.1', machineType: HOSTILE };
  const base = { temps: { hotends: [{ index: 0, current: 187.4, target: 210 }], bed: { current: 60, target: 60 } }, position: { x: 112.4, y: 98, z: 3.2 }, sd: null, firmware: fw, lastLineAt: 1000, lastError: null, garbled: 0, timeouts: 0 };
  const draw = (state, phase, now, seen) => { el.innerHTML = String(UI.cardHtml({ phase: phase || 'open', state }, m, t, now || 1000, seen)); return el; };
  const status = () => el.querySelector('[data-usb-status]').getAttribute('data-usb-status');

  draw(Object.assign({}, base, { status: 'ready', sd: { printing: true, byte: 1258291, total: 3040870, percent: 42.9 } }));
  assert.equal(el.querySelector('img'), null);
  assert.equal(el.querySelector('.usb-meta').textContent, 'USB cable · Marlin 2.1.2.1 · ' + HOSTILE);
  assert.equal(el.querySelector('.usb-status').textContent, 'Printing from card · 42%');
  assert.match(el.textContent, /Nozzle187 \/ 210 °C/);
  assert.match(el.textContent, /HeadX 112\.4 · Y 98\.0 · Z 3\.20/);
  assert.match(el.textContent, /Card1\.2 MB of 2\.9 MB/);

  draw(Object.assign({}, base, { status: 'busy' }));
  assert.equal(status(), 'busy');
  assert.match(el.textContent, /Temperatures keep updating/);

  draw(Object.assign({}, base, { status: 'runout', sd: { printing: true, byte: 5, total: 10, percent: 61.2 } }));
  assert.match(el.textContent, /Out of filament/);
  assert.match(el.textContent, /paused at 61%/);

  draw(Object.assign({}, base, { status: 'halted', lastError: HOSTILE }));
  assert.equal(el.querySelector('img'), null, 'the printer\'s message is never markup');
  assert.equal(el.querySelector('.usb-row .usb-v').textContent, HOSTILE);
  assert.match(el.textContent, /restart it on its own screen/);

  draw(Object.assign({}, base, { status: 'not_responding', lastLineAt: 1000 }), 'open', 121000);
  assert.match(el.textContent, /Last heard2 min ago/);
  assert.match(el.textContent, /every 30 s/);

  draw(Object.assign({}, base, { status: 'rebooted', firmware: null }));
  assert.match(el.textContent, /The printer restarted/);
  assert.equal(el.querySelector('.usb-meta').textContent, 'USB cable · not identified yet');

  for (const phase of ['picking', 'asking', 'opening']) {
    draw(null, phase);
    assert.equal(status(), phase);
    assert.equal(el.querySelector('button'), null, 'no second Connect while one is under way');
  }

  // Not identified, and the line is garbled or nothing came back: check the speed (no other speed is tried).
  draw(Object.assign({}, base, { status: 'connecting', firmware: null }));
  assert.equal(el.querySelector('.usb-speed'), null, 'no hint before anything went wrong');
  draw(Object.assign({}, base, { status: 'connecting', firmware: null, garbled: 3 }));
  assert.match(el.querySelector('.usb-speed').textContent, /check the speed in this printer's settings \(now 250000\)/);
  draw(Object.assign({}, base, { status: 'connecting', firmware: null, timeouts: 1 }));
  assert.ok(el.querySelector('.usb-speed'));
  draw(Object.assign({}, base, { status: 'ready', garbled: 3 }));
  assert.equal(el.querySelector('.usb-speed'), null, 'identified: the speed is right');

  draw(Object.assign({}, base, { status: 'disconnected' }), 'idle', 5000, new Date(2026, 11, 11, 10, 42).getTime());
  assert.equal(status(), 'disconnected');
  assert.equal(el.querySelector('[data-usb-act="connect"]').textContent, 'Connect again…');
  assert.equal(el.querySelector('[data-usb-act="disconnect"]'), null);
});

test('every string the screens use exists in all nine languages', () => {
  const src = read('renderer/marlin-usb-ui.js');
  const keys = [...new Set([...src.matchAll(/t\('(usb\.[a-z_]+)'/g)].map((x) => x[1]))];
  assert.ok(keys.length > 30);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    require('../renderer/locales/' + lang + '.js');
    const L = globalThis.KhaytLocales[lang];
    for (const k of keys.concat(['usb.setting', 'usb.setting_hint'])) assert.equal(typeof L[k], 'string', lang + ' ' + k);
    for (const k of ['usb.paused_at', 'usb.s_printing']) assert.match(L[k], /\{pct\}/, lang + ' ' + k);
    assert.match(L['usb.check_speed'], /\{baud\}/, lang);
    assert.match(L['usb.d_stale'], /\{n\}/, lang);
  }
});

test('wiring: USB lives in machine.usb (never printerApi), behind settings.usbPrinters, saved at once', () => {
  const m = read('renderer/machines.js');
  assert.match(m, /const usbOn = \(\) => typeof settings !== 'undefined' && !!settings && settings\.usbPrinters === true;/);
  assert.match(m, /KhaytMarlinUsbUi\.readForm\(document, draft\.usb, usbOn\(\)\);\s*if \(usb\) draft\.usb = usb; else delete draft\.usb;/);
  assert.doesNotMatch(m, /['"]usb['"]|printerApi\.usb|value="usb"/, 'USB is never a printerApi type');
  assert.match(m, /\(!retired && m\.usb && usbOn\(\)\) \? html`<div class="usb-slot" data-usb-card=/);
  const html = read('renderer/index.html');
  assert.match(html, /<input type="checkbox" id="set_usbPrinters"/);
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map((x) => x[1]);
  const at = (s) => scripts.indexOf(s);
  for (const s of ['../lib/marlin-read.js', '../lib/marlin-session.js', 'marlin-usb.js', 'marlin-usb-ui.js']) assert.ok(at(s) > -1, s);
  assert.ok(at('../lib/marlin-read.js') < at('../lib/marlin-session.js') && at('../lib/marlin-session.js') < at('marlin-usb.js') && at('marlin-usb.js') < at('marlin-usb-ui.js') && at('marlin-usb-ui.js') < at('machines.js'));
  assert.ok(at('../lib/html-tag.js') < at('marlin-usb-ui.js'));
  const s = read('renderer/settings.js');
  assert.match(s, /if \(usbEl\.checked\) settings\.usbPrinters = true; else delete settings\.usbPrinters;\s*saveAll\(\);/);
  assert.match(html, /href="css\/usb-printers\.css"/);
});

test('a USB-only printer is never a network one: auto-dispatch skips it and the phone reads hasPrinterApi false', () => {
  const AD = require('../lib/auto-dispatch.js');
  const Rest = require('../lib/lan-rest.js');
  const Live = require('../lib/live-snapshot.js');
  for (const usb of [{ baudRate: 115200 }, { baudRate: 250000 }]) {
    const m = { id: 'U1', name: 'Ender over USB', usb };
    // Even a poll entry that says idle (none should exist) does not make it a dispatch target.
    assert.equal(AD.machineBlocked(m, { state: 'idle' }), 'ad.no_printer');
    const store = { machines: [m], printLog: [] };
    assert.equal(Rest.machinesList(store)[0].hasPrinterApi, false);
    assert.equal(Live.liveRows(store, {})[0].hasPrinterApi, false);
  }
  // The same check passes for a network printer, so it is the type that decides, not the test.
  const net = { id: 'N1', name: 'Klipper', printerApi: { type: 'moonraker', host: '192.0.2.10' } };
  assert.notEqual(AD.machineBlocked(net, { state: 'idle' }), 'ad.no_printer');
  assert.equal(Rest.machinesList({ machines: [net] })[0].hasPrinterApi, true);
  assert.equal(Live.liveRows({ machines: [net], printLog: [] }, {})[0].hasPrinterApi, true);
});
