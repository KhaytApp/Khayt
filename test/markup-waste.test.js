'use strict';
// The waste log on html`…` (#128): a value is text once, the breakdown cells stay cells (not escaped
// into the row), and an empty failure breakdown draws no box.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupDom } = require('./helpers/dom.js');

const H = '<b>&"\'x</b>';   // synthetic: every character the tag escapes

test('the waste log: names as text, breakdown cells as cells, no empty breakdown box', () => {
  const dom = setupDom();
  try {
    dom.loadI18n();
    for (const f of ['../lib/tax.js', '../lib/currencies.js', '../lib/order-status.js', '../lib/kpi-rows.js', '../lib/waste-entry.js',
      '../lib/failed-print-cost.js', '../lib/qc-failure.js', '../renderer/format.js', '../renderer/currency.js', '../renderer/app-helpers.js']) require(f);
    dom.seedState({
      settings: { currency: 'SAR', mode: 'professional' },
      clients: [{ id: 'c1', nameEn: 'Ann ' + H }],
      machines: [{ id: 'm1', name: 'Printer ' + H }],
      inventory: [],
      printLog: [{ id: 'o1', project: H, clientId: 'c1', status: 'completed', price: 500, date: '2026-12-01', payments: [] }],
      wasteLog: [
        { id: 'w"1', date: '2026-12-02', material: 'PLA ' + H, weight: 30, failureType: 'spaghetti', reason: H, cost: 12.5, orderId: 'o1',
          machineId: 'm1', costMachine: 4, costPower: 1.25, energyWh: 800, costFull: 17.75 },
        { id: 'w2', date: '2026-12-03', material: '', weight: 0, reason: '', cost: 0 },
      ],
    });
    Object.assign(globalThis, { wasteMaterialFilter: '', wasteFailureFilter: '', wasteSearchTerm: '', wasteDateFilter: 'all', inRange: () => true });
    require('../renderer/waste.js');
    globalThis.renderWasteLog();

    const all = [...document.querySelectorAll("#wasteTable tbody tr")];   // newest first on screen
    const costed = all.find((r) => r.textContent.includes("PLA "));
    const rows = [costed, ...all.filter((r) => r !== costed)];
    assert.equal(rows.length, 2, 'rows joined with nothing');
    assert.equal(rows[0].querySelector('[data-act="del-waste"]').dataset.id, 'w"1');
    assert.equal(rows[0].querySelectorAll('td.waste-breakdown').length, 2, 'machine and power are cells');
    assert.equal(rows[0].querySelectorAll('td.waste-full').length, 1);
    assert.equal(rows[0].querySelector('td.waste-breakdown[title]').getAttribute('title'), '0.80 kWh');
    assert.ok(rows[0].textContent.includes('PLA ' + H) && rows[0].textContent.includes(H));
    assert.ok(!rows[0].textContent.includes('<td'), 'no cell escaped into text');

    const stats = document.querySelector('#wasteStats');
    assert.ok(stats.querySelector('#wasteTrueCost'));
    assert.ok(stats.querySelector('#wasteWhereBy option'));
    const top = document.querySelector('#wasteTopOrdersSection');
    assert.ok(top.querySelector('tbody tr').textContent.includes(H));
    for (const el of [stats, top, document.querySelector('#wasteTable')]) assert.equal(el.querySelector('b'), null, 'no element made from a name');

    globalThis.wasteLog = [];
    globalThis.renderWasteLog();
    assert.ok(!stats.innerHTML.includes('margin-top:8px'), 'no failure breakdown box for an empty log');
    assert.ok(document.querySelector('#btnLogWasteEmpty'));
  } finally { dom.teardown(); }
});
