'use strict';
/**
 * Dec 3 review, item 17 (Figma 221:151), the customers half:
 *  C. "Owes money · N" shows only customers with an unpaid balance, by the Outstanding column's
 *     own figure (orderOwedBase: credit notes off, a voided job owes 0); ticked customers get a bar
 *     with Tag… to add or remove a tag on all of them.
 *  D. Statement asks for the range first; the presets are lib/shop-documents.js statementRangeFor.
 *     (The statement's numbers are test/statement-ledger.test.js.)
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('C: Owes money uses the owed rule (credits off, voided owes 0); the tick bar tags and untags', () => {
  const dom = setupDom();
  try {
    dom.loadI18n();
    require('../lib/order-status.js');
    const M = require('../lib/order-money.js');
    require('../lib/client-sources.js');
    require('../renderer/format.js');
    require('../renderer/currency.js');
    const settings = { currency: 'SAR' };
    dom.seedState({
      settings,
      clients: [
        { id: 'C1', name: 'Sara', tags: ['vip'] },
        { id: 'C2', name: 'Omar' },
        { id: 'C3', name: 'Lina' },
        { id: 'C4', name: 'Noor' },
      ],
      printLog: [
        { id: 'o1', clientId: 'C1', status: 'completed', date: '2026-11-01', price: 100, paidAmount: 20 },               // owes 80
        { id: 'o2', clientId: 'C2', status: 'completed', date: '2026-11-01', price: 100, creditNotes: [{ amount: 100 }] }, // credited away: 0
        { id: 'o3', clientId: 'C3', status: 'completed', date: '2026-11-01', price: 100, voidedAt: '2026-11-02' },        // voided: 0
        { id: 'o4', clientId: 'C4', status: 'quote', date: '2026-11-01', price: 100 },                                   // a quote: 0
      ],
    });
    const ctx = { settings, clients: globalThis.clients };
    globalThis.orderOwedBase = (o) => M.orderOwedBase(o, ctx);
    globalThis.orderNetRevenueBase = (o) => M.orderNetRevenueBase(o, ctx);
    globalThis.payStatus = () => 'unpaid';
    globalThis.clientLoyaltyAvailable = () => 0;
    globalThis.altLocalName = () => '';
    globalThis.localName = (c) => c.name;
    globalThis.initials = (s) => String(s || '').slice(0, 1);
    let saved = 0;
    globalThis.saveAll = () => { saved++; };
    const toasts = [];
    globalThis.toast = (m) => toasts.push(m);
    const W = require('../renderer/clients.js');
    const doc = globalThis.document;
    const names = () => [...doc.querySelectorAll('#clientsTable tbody [data-cl-sel]')].map((b) => b.getAttribute('data-cl-sel'));
    W.renderClients();
    assert.deepEqual(names().sort(), ['C1', 'C2', 'C3', 'C4']);
    assert.match(doc.getElementById('clientOwesChip').textContent, /· 1$/, 'one customer owes money');
    W.toggleClientOwes(true);
    assert.deepEqual(names(), ['C1'], 'credited and voided jobs owe nothing, as on the Owing report');

    W.toggleClientOwes(false);
    W.selectClients(['C1', 'C2'], true);
    assert.equal(doc.getElementById('clientBulkBar').hidden, false);
    assert.match(doc.querySelector('[data-cl-bulk-count]').textContent, /2/);
    assert.equal(W.applyClientTag(' VIP ', 'add'), 1, 'Sara already has vip, whatever its case');
    assert.deepEqual(globalThis.clients.find((c) => c.id === 'C2').tags, ['VIP']);
    assert.equal(W.applyClientTag('vip', 'remove'), 2);
    assert.deepEqual(globalThis.clients.find((c) => c.id === 'C1').tags, []);
    assert.equal(globalThis.clients.find((c) => c.id === 'C3').tags, undefined, 'an unticked customer is untouched');
    W.selectClients(null, false);
    assert.equal(doc.getElementById('clientBulkBar').hidden, true);
  } finally { dom.teardown(); }
  const wire = read('renderer/wire-events.js');
  assert.match(wire, /\$\('#clientOwesChip'\)\?\.addEventListener\('click', \(\) => toggleClientOwes\(\)\);/);
  assert.match(wire, /if \(one\) \{ selectClients\(\[one\.dataset\.clSel\], one\.checked\); return; \}/);
  assert.match(wire, /\$\('#btnClientTag'\)\?\.addEventListener\('click', \(\) => openClientTagDialog\(\)\);/);
});

test('D: the presets; Statement asks for the range first and prints with it', () => {
  const SD = require('../lib/shop-documents.js');
  assert.deepEqual(SD.statementRangeFor('month', '2026-12-03'), { from: '2026-12-01', to: '2026-12-03' });
  assert.deepEqual(SD.statementRangeFor('year', '2026-12-03'), { from: '2026-01-01', to: '2026-12-03' });
  assert.deepEqual(SD.statementRangeFor('3m', '2026-12-03'), { from: '2026-09-03', to: '2026-12-03' });
  assert.deepEqual(SD.statementRangeFor('3m', '2026-05-31'), { from: '2026-02-28', to: '2026-05-31' }, 'the last day of a shorter month');
  assert.deepEqual(SD.statementRangeFor('3m', '2026-02-15'), { from: '2025-11-15', to: '2026-02-15' }, 'across a year');
  assert.deepEqual(SD.statementRangeFor('all', '2026-12-03'), {});
  const inv = read('renderer/invoicing.js');
  const fn = inv.slice(inv.indexOf('function generateClientStatement'), inv.indexOf('function openStatementRange'));
  assert.match(fn, /if \(!range\) \{ openStatementRange\(c\); return; \}/);
  // With the range (and, #3136, the shop currency's digits).
  assert.match(fn, /clientStatementHtml\(c, printLog, Object\.assign\(shopDocumentContext\(null\), \{ range, fmtPrice: stPrice \}\)\)/);
  assert.match(inv, /if \(from && to && from > to\) \{ toast\(t\('cl\.stmt_bad_range'\), 'warning'\); return false; \}/);
});
