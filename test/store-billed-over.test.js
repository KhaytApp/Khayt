'use strict';
// Salla and Zid orders that may be billed with the tax twice are listed, never changed (Dev Hub, Dec 24).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'order-payment', 'order-new']) require(`../lib/${f}.js`);
const J = require('../lib/store-order-job.js');
const H = require('../lib/storefront-webhook.js');
const A = require('../lib/attention.js');
const { cases } = require('./fixtures/store-billed-over-vectors.json');
for (const c of cases) test(c.why, () => {
  const before = JSON.stringify([c.order, c.orders]);
  assert.deepEqual(J.billedOver(c.order, { settings: c.settings, clients: [], orders: c.orders || [c.order] }), c.want);
  assert.equal(JSON.stringify([c.order, c.orders]), before, 'only read');
});
test('checked once, and then never listed again; the price stays', () => {
  const o = JSON.parse(JSON.stringify(cases[0].order)), ctx = { settings: cases[0].settings, clients: [], orders: [o] };
  assert.equal(J.overChecked(o, '2026-12-24T10:00:00Z').ok, true);
  assert.equal(J.billedOver(o, ctx), null);
  assert.equal(o.price, 115);
  assert.equal(J.overChecked(o, 'later').repeat, true);
});
test('an order recorded now carries the platform\'s total and is not listed', () => {
  const payload = { event: 'order.created', data: { id: 7, reference_id: 7, amounts: { total: { amount: 115, currency: 'SAR' } }, items: [] } };
  const { settings } = cases[0];
  const { order } = H.record('salla', payload, { printLog: [], settings }, { id: 'w', day: '2026-12-24', at: '2026-12-24T09:00:00.000Z' });
  assert.deepEqual([order.price, order.platformTotal], [100, 115]);
  assert.equal(J.billedOver(order, { settings, clients: [], orders: [order] }), null);
});
test('it is an attention item, on both renders of the bar and in Today', () => {
  const { items } = A.selectAttention({ machines: [], orders: [], statusCache: {}, now: Date.now(),
    storeOver: [{ order: { id: 'J', project: 'Salla: Vase' }, ...cases[0].want, currency: 'SAR' }] });
  assert.deepEqual(items, [{ severity: 'warn', kind: 'store_over', id: 'J', name: 'Salla: Vase', ...cases[0].want, currency: 'SAR' }]);
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.equal((read('renderer/dashboard.js').match(/storeOver: storeOverOf\(/g) || []).length, 2);
  assert.match(read('renderer/themes/workbench/screens.js'), /a\.kind === 'store_over'/);
  assert.match(read('renderer/job-page.js'), /data-jp="store-over-checked"/);
  // Somebody who may not edit invoicing isn't shown a button that does nothing for them.
  assert.match(read('renderer/job-page.js'), /operatorCan\('invoicing', 'edit'\) \? ''\n\s*: html`<div class="jp-actions"><button type="button" class="btn small" data-jp="store-over-checked">/);
});
