'use strict';
// Money fuzz r5 (Dec 9): the cash flow converts a job in its CUSTOMER's currency with the customers in
// hand. Without them 500 dinars paid before a void read 500 riyals, while the journal booked 6,100 and
// the Mac (#3188) read 6,100 too.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('the shared vectors are what the rules say (regenerate with scripts/write-cash-flow-customer-currency-vectors.js)', { timeout: 60000 }, () => {
  execFileSync(process.execPath, [path.join(root, 'scripts', 'write-cash-flow-customer-currency-vectors.js'), '--check'], { stdio: 'pipe', env: Object.assign({}, process.env, { TZ: 'UTC' }) });
});

test('the cash flow is handed the customers, and converts and bills with them', () => {
  const cf = read('lib/cash-flow.js');
  assert.match(cf, /M\.orderToBase\(amount, order, \{ settings: i\.settings \|\| \{\}, clients \}\)/);
  assert.match(cf, /const billed = billedOf\(order, i\.settings, price, clients\);/);
  assert.match(read('renderer/analytics.js'), /clients: typeof clients !== 'undefined' \? clients : \[\],\s*\}, \{ revenueOf: orderNetRevenueBase/);
});

test('not handed the customers: a customer-currency job is counted (missingRates) and said once, with no names', () => {
  for (const f of ['tax', 'currencies', 'business-scope', 'order-money']) require('../lib/' + f + '.js');
  const { cashFlow } = require('../lib/cash-flow.js');
  const M = global.KhaytOrderMoney;
  const settings = { currency: 'SAR', exchangeRates: { KWD: 12.2 } };
  const job = { id: 'K', clientId: 'c1', status: 'completed', date: '2026-10-01', price: 500, paidAmount: 500, paidGross: true, paidAt: '2026-10-03',
    voidedAt: '2026-10-20T09:00:00.000Z', paidAtVoid: 500, paidAtVoidAt: '2026-10-03' };
  const shop = Object.assign({}, job, { id: 'S', clientId: undefined });
  const deps = { revenueOf: (x) => M.orderNetRevenueBase(x, { settings, clients: [] }), countsForBusiness: () => true };
  const said = [];
  const warn = console.warn;
  console.warn = (m) => said.push(String(m));
  try {
    const without = cashFlow({ orders: [job, shop], expenses: [], endMonth: '2026-12', months: 6, settings }, deps);
    assert.equal(without.totals.missingRates, 1, 'the customer job, not the shop-currency one');
    cashFlow({ orders: [job], expenses: [], endMonth: '2026-12', months: 6, settings }, deps);
    assert.equal(said.length, 1, 'said once, not on every draw');
    assert.match(said[0], /1 job\(s\) in a customer's currency read 1:1/);
    assert.doesNotMatch(said[0], /Kuwait|c1|K\b/, 'a count, no names or ids');
    const withClients = cashFlow({ orders: [job], expenses: [], endMonth: '2026-12', months: 6, settings, clients: [{ id: 'c1', currency: 'KWD' }] }, deps);
    assert.equal(withClients.totals.missingRates, 0);
    const shopOnly = cashFlow({ orders: [shop], expenses: [], endMonth: '2026-12', months: 6, settings }, deps);
    assert.equal(shopOnly.totals.missingRates, 0, 'a shop-currency job needs no customer');
  } finally { console.warn = warn; }
});
