'use strict';
// #3123: KPI and top-list revenue take the tax out of each job with that job's issued tax (profileForOrder).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { execFileSync } = require('child_process');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/order-money.js');
require('../lib/business-scope.js');
require('../lib/content-languages.js');
const K = require('../lib/kpi-rows.js');
const L = require('../lib/top-lists.js');
const V = require('./fixtures/issued-tax-revenue-vectors.json');

test('issued-tax revenue vectors are what the rule says (--check)', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-issued-tax-revenue-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('issued-tax revenue vectors replay: each job is netted in its own tax, today\'s only without a stamp', () => {
  const r2 = (n) => Math.round(n * 100) / 100;
  for (const v of V.vectors) {
    const job = JSON.parse(JSON.stringify(v.job));
    const rows = K.kpiRows({ orders: [job], settings: v.now, money: (o) => ({ revenue: +o.price, cost: 0, outstanding: 0 }) });
    assert.equal(r2(rows[0].revenue), v.kpiRevenue, v.name);
    const top = L.topClients([job], { settings: v.now, clients: [{ id: 'C1', name: 'Synthetic customer' }] });
    assert.equal(r2(top[0].revenue), v.topRevenue, v.name);
  }
  assert.ok(V.vectors.some((v) => v.job.invoiceTax && v.kpiRevenue === 100 && v.job.price === 115), 'the issue\'s case (115 at 15%, shop now at 20%) is in the file');
});

test('a host that hands one taxProfile still gets that one for every job', () => {
  const T = globalThis.KhaytTax;
  const v = V.vectors.find((x) => x.job.invoiceTax && x.job.price === 115 && x.kpiRevenue === 100);
  const profile = T.profileFromSettings(v.now);
  const rows = K.kpiRows({ orders: [v.job], settings: v.now, taxProfile: profile, money: (o) => ({ revenue: +o.price, cost: 0, outstanding: 0 }) });
  assert.equal(Math.round(rows[0].revenue * 100) / 100, Math.round(T.netOfTax(115, profile) * 100) / 100);
});
