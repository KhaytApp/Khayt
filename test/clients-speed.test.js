'use strict';
/**
 * Dec 3 review, item 9: the customer CSV export asked clientOutstandingBalance once per customer
 * (a scan of the book each: O(n²)), and the customer search re-totalled every customer on each
 * keystroke. The export now sums balances in its one pass, and the search is debounced.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const pick = (r, a) => a[Math.floor(r() * a.length)];

test('the CSV export\'s Outstanding column equals clientOutstandingBalance for every customer', async () => {
  const dom = setupDom();
  try {
    dom.loadI18n();
    require('../lib/loyalty.js');
    require('../renderer/format.js');
    require('../renderer/currency.js');
    require('../lib/tax.js');
    require('../lib/order-status.js');
    require('../lib/client-sources.js');
    require('../renderer/app-helpers.js');
    const C = require('../renderer/clients.js');
    const r = rng(17);
    const ids = ['c1', 'c2', 'c3', 'c4', 'c5'];
    dom.seedState({
      settings: { enableVat: false, currency: 'SAR' },
      clients: ids.map((id) => ({ id, nameEn: id })),
      printLog: Array.from({ length: 120 }, (_, i) => ({ id: 'o' + i, clientId: pick(r, [...ids, undefined]), project: 'p',
        status: pick(r, ['quote', 'pending', 'printing', 'completed', 'cancelled']), price: pick(r, [0, 50, 120, 400]),
        payments: r() < 0.4 ? [{ amount: pick(r, [10, 50, 120]), date: '2026-11-02' }] : [], paid: r() < 0.2, date: '2026-11-0' + (1 + (i % 9)) })),
      giftCards: [], loyaltyLedger: [],
    });
    let csv = '';
    globalThis.downloadBlob = (blob) => { csv = blob; };
    C.exportClientsCsv();
    const text = typeof csv.text === 'function' ? await csv.text() : String(csv);
    const lines = text.replace(/^﻿/, '').split('\r\n').slice(1);
    assert.equal(lines.length, ids.length);
    let nonZero = 0;
    for (const line of lines) {
      const cells = line.split(',');
      const id = cells[0].replace(/"/g, '');
      const want = globalThis.clientOutstandingBalance(id).toFixed(2);
      assert.equal(cells[8].replace(/"/g, ''), want, id);
      if (+want !== 0) nonZero++;
    }
    assert.ok(nonZero >= 2, 'the fixture owes real money');
  } finally { dom.teardown(); }
});

test('the customer search waits for a pause in typing before redrawing', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/wire-events.js'), 'utf8');
  assert.match(src, /clientSearchTimer = setTimeout\(\(\) => \{ clientSearchTimer = null; renderClients\(\); \}, 150\);/);
  assert.doesNotMatch(src, /'#clientSearch'\)\?\.addEventListener\('input', \(e\) => \{ clientSearchTerm = e\.target\.value; clientDisplayLimit = 50; renderClients\(\); \}\);/);
  const cl = fs.readFileSync(path.join(__dirname, '..', 'renderer/clients.js'), 'utf8');
  const exp = cl.slice(cl.indexOf('function exportClientsCsv('), cl.indexOf('function exportClientPortal('));
  assert.doesNotMatch(exp, /clientOutstandingBalance\(/, 'no per-customer scan');
});
