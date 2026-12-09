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
