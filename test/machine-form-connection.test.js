'use strict';
/**
 * The printer form's connection fields, in the real page (Dec 23): Save keeps the serial a Bambu is
 * addressed by, typing and then Cancel leaves the stored printer as it was, and a printer given
 * another address loses the "Bed is clear" said of the old one.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

const stored = () => ({ id: 'M1', name: 'Left', color: '#3366ff', bedClearedAt: '2026-12-23T09:00:00.000Z',
  printerApi: { type: 'bambu', host: '192.0.2.10', port: null, apiKey: '', accessCode: 'code', serial: 'SERIAL1', printerSlug: '',
    mac: 'aa:bb:cc:dd:ee:ff', other: 'kept' } });

/** The form open on one printer: `type(id, value)` as a person types, and `save()`. */
async function form(run) {
  const dom = setupDom();
  // The printers tab's camera cards ask again on a timer: the test must not wait for them.
  const later = globalThis.setTimeout;
  globalThis.setTimeout = (...a) => { const h = later(...a); if (h && h.unref) h.unref(); return h; };
  try {
    dom.loadI18n();
    for (const f of fs.readdirSync(path.join(__dirname, '..', 'lib'))) {
      if (f.endsWith('.js')) { try { require('../lib/' + f); } catch (_) { /* a Node-only module */ } }
    }
    for (const m of ['../renderer/format.js', '../renderer/currency.js', '../renderer/app-helpers.js']) {
      try { require(m); } catch (_) { /* not every helper is needed here */ }
    }
    dom.seedState({ settings: { currency: 'SAR', mode: 'pro' }, machines: [stored()] });
    window.hubAPI = { discoverPrinters: async () => ({ ok: true, printers: [] }) };
    if (typeof globalThis.CSS === 'undefined') globalThis.CSS = { escape: (v) => String(v) };   // jsdom has none
    let opened = null;
    Object.assign(globalThis, {
      toast() {}, saveAll() {}, updateNotifBadge() {}, renderMachines() {}, renderMachineDropdown() {}, clearOverheadCache() {},
      secretInputValue: (v) => v || '', secretInputSave: (was, typed) => (typed || '').trim() || was || '', secretFieldPlaceholder: () => '', usbOn: () => false,
      operatorCan: () => true, activeMachines: () => globalThis.machines,
      openFormModal: (o) => {
        const el = document.createElement('div');
        el.innerHTML = String(o.bodyHtml);
        document.body.appendChild(el);
        opened = o;
        if (o.onMount) o.onMount(el);
      },
    });
    delete require.cache[require.resolve('../renderer/machines.js')];
    const M = require('../renderer/machines.js');
    await M.openMachineEditor('M1');
    assert.ok(opened, 'the form opened');
    await run({
      type(id, value) {
        const el = document.getElementById(id);
        assert.ok(el, id);
        el.value = value;
        el.dispatchEvent(new window.Event('input', { bubbles: true }));
      },
      save: () => opened.onSave(),
    });
    // What Save starts (the polls' first answer) lands before the page goes.
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  } finally { globalThis.setTimeout = later; dom.teardown(); }
}

test('Save keeps the serial, and saving a name alone keeps "Bed is clear"', () => form(async ({ type, save }) => {
  type('machName', 'Left one');
  await save();
  const m = globalThis.machines[0];
  assert.equal(m.name, 'Left one');
  assert.equal(m.printerApi.serial, 'SERIAL1');
  assert.equal(m.printerApi.host, '192.0.2.10');
  assert.equal(m.bedClearedAt, stored().bedClearedAt);
}));

test('typing another address and leaving without Save changes nothing', () => form(async ({ type }) => {
  type('machApiHost', '192.0.2.99');
  type('machApiSerial', 'OTHER');
  assert.deepEqual(globalThis.machines[0], stored());
}));

test('another address, saved: the bed must be said clear again', () => form(async ({ type, save }) => {
  type('machApiHost', '192.0.2.99');
  await save();
  const m = globalThis.machines[0];
  assert.equal(m.printerApi.host, '192.0.2.99');
  assert.equal(m.bedClearedAt, undefined);
  assert.equal(m.printerApi.accessCode, 'code');
}));

/** Press "Scan network" with these printers announced, and pick the first. */
async function pick(printers) {
  window.hubAPI.discoverPrinters = async () => ({ ok: true, printers });
  document.getElementById('btnScanNetwork').click();
  await new Promise((r) => setImmediate(r));
  document.querySelector('[data-scan-pick]').click();
}

test('a Bambu picked from the network scan is saved with its own serial', () => form(async ({ save }) => {
  await pick([{ name: 'P1S', connection: 'bambu', host: '192.0.2.50', serial: 'SERIAL2' }]);
  assert.equal(document.getElementById('machApiSerial').value, 'SERIAL2', 'shown in the form');
  await save();
  const m = globalThis.machines[0];
  assert.equal(m.printerApi.host, '192.0.2.50');
  assert.equal(m.printerApi.serial, 'SERIAL2');
  assert.equal(m.printerApi.mac, undefined, "the other printer's network card");
  assert.equal(m.bedClearedAt, undefined);
}));

test("another printer picked with no serial known does not keep the old one's", () => form(async ({ save }) => {
  await pick([{ name: 'Voron', connection: 'moonraker', host: '192.0.2.51', port: 7125 }]);
  await save();
  assert.equal(globalThis.machines[0].printerApi.serial, '');
  assert.equal(globalThis.machines[0].printerApi.mac, undefined);
}));

test('Save keeps the network card and anything else stored about the connection', () => form(async ({ type, save }) => {
  type('machName', 'Left one');
  await save();
  assert.equal(globalThis.machines[0].printerApi.mac, 'aa:bb:cc:dd:ee:ff');
  assert.equal(globalThis.machines[0].printerApi.other, 'kept');
}));

test('a printer whose address another computer changed is polled there; an unchanged list starts nothing', () => form(async () => {
  const asked = [];
  window.hubAPI.startPrinterPolling = async (list) => { asked.push(list.map((m) => m.printerApi.host)); return {}; };
  const M = globalThis.KhaytMachines;
  M.printerPollingMayHaveChanged();
  assert.deepEqual(asked, [], 'before the app has started polling, boot does it');
  M.refreshPrinterPolling();
  M.printerPollingMayHaveChanged();
  globalThis.machines[0].name = 'Renamed';
  M.printerPollingMayHaveChanged();
  assert.deepEqual(asked, [['192.0.2.10']]);
  globalThis.machines = [{ ...stored(), printerApi: { ...stored().printerApi, host: '192.0.2.77' } }];
  M.printerPollingMayHaveChanged();
  assert.deepEqual(asked, [['192.0.2.10'], ['192.0.2.77']]);
}));

test('the book read again, by a sync, a restore or another shop, asks whether the printers changed', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app-state.js'), 'utf8');
  const body = src.slice(src.indexOf('function applyStoreFromSnapshot('));
  assert.match(body.slice(0, body.indexOf('\nfunction ', 10)), /printerPollingMayHaveChanged/);
  const boot = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app-boot.js'), 'utf8');
  assert.match(boot, /notePrinterPolling\(\)/, 'boot says what it started with');
});

/** The code, key and card the saved printer holds. */
const held = () => { const a = globalThis.machines[0].printerApi; return [a.accessCode, a.apiKey, a.mac]; };

test("another printer picked from the scan does not get the old one's code or key, and the form says so", async () => {
  for (const found of [
    { name: 'P1S', connection: 'bambu', host: '192.0.2.50', serial: 'SERIAL2' },
    { name: 'P1S', connection: 'bambu', host: '192.0.2.10', serial: 'SERIAL2' },
    { name: 'Voron', connection: 'moonraker', host: '192.0.2.51', port: 7125 },
  ]) {
    await form(async ({ save }) => {
      globalThis.machines[0].printerApi.apiKey = 'key';
      await pick([found]);
      assert.equal(document.getElementById('machApiAccessCode').value, '');
      assert.ok(document.getElementById('machScanStatus').textContent.includes(t('mach.code_needed')), found.host);
      await save();
      assert.deepEqual(held(), ['', '', undefined], found.host + ' ' + found.serial);
    });
  }
});

test('the code typed for the new printer is saved', () => form(async ({ type, save }) => {
  await pick([{ name: 'P1S', connection: 'bambu', host: '192.0.2.50', serial: 'SERIAL2' }]);
  type('machApiAccessCode', 'new');
  await save();
  assert.deepEqual(held(), ['new', '', undefined]);
}));

test('the same printer announced at its new address keeps its code', () => form(async ({ save }) => {
  await pick([{ name: 'P1S', connection: 'bambu', host: '192.0.2.50', serial: 'serial1' }]);
  assert.ok(!document.getElementById('machScanStatus').textContent.includes(t('mach.code_needed')));
  await save();
  assert.equal(held()[0], 'code');
}));

test('an address typed, then the printer there picked with no serial, is still another printer', () => form(async ({ type, save }) => {
  type('machApiHost', '192.0.2.51');
  await pick([{ name: 'Voron', connection: 'moonraker', host: '192.0.2.51', port: 7125 }]);
  await save();
  assert.deepEqual(held(), ['', '', undefined]);
  assert.equal(globalThis.machines[0].printerApi.serial, '');
}));

test('a typed address keeps the code and drops the network card; with another serial the code goes too', async () => {
  await form(async ({ type, save }) => {
    type('machApiHost', '192.0.2.99');
    await save();
    assert.deepEqual(held(), ['code', '', undefined]);
  });
  await form(async ({ type, save }) => {
    type('machApiHost', '192.0.2.99');
    type('machApiSerial', 'SERIAL2');
    await save();
    assert.deepEqual(held(), ['', '', undefined]);
  });
  await form(async ({ type, save }) => {
    type('machApiSerial', 'SERIAL2');
    await save();
    assert.deepEqual(held(), ['code', '', 'aa:bb:cc:dd:ee:ff'], 'a serial corrected at the same address');
  });
});

test('a model changed on another computer restarts the polls', () => form(async () => {
  let starts = 0;
  window.hubAPI.startPrinterPolling = async () => { starts++; return {}; };
  const M = globalThis.KhaytMachines;
  M.refreshPrinterPolling();
  globalThis.machines = [{ ...stored(), printerModelName: 'P1S' }];
  M.printerPollingMayHaveChanged();
  assert.equal(starts, 2);
}));
