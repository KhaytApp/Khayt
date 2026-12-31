'use strict';
/**
 * The order editor's profitability box (renderer/expenses.js
 * buildProfitabilityHtml) for a job taken in another currency.
 *
 * 4.11.0 release review, L2: the job's cost (its parts' partTotalCost, plus a
 * product's labour and packaging) is in the SHOP's currency and `order.price`
 * is in the JOB's, and the box subtracted one from the other. The price is now
 * converted at the job's `fxRate` (shop currency per one unit of the job's),
 * the rule renderer/job-page.js moneyHtml uses: no rate, a non-positive one or
 * 1 means the job is already in shop currency.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../renderer/util.js');

// The renderer globals the box reads, kept to what this test needs: each part
// costs its `cost` field, prices print as plain numbers with two decimals.
global.partTotalCost = (p) => +p.cost || 0;
global.computePartBreakdown = (p) => ({ material: +p.cost || 0, machine: 0, labor: 0, buffer: 0 });
global.fmtPrice = (v) => `#${(+v).toFixed(2)}#`;
global.t = (k) => k;
if (typeof global.escapeHtml !== 'function') {
  global.escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
const { buildProfitabilityHtml } = require('../renderer/expenses.js');

const figures = (html) => [...html.matchAll(/#(-?[\d.]+)#/g)].map((m) => +m[1]);

test('a USD job priced 100 at 3.75 with 150 SAR of cost makes 225 SAR, not -50', () => {
  const html = buildProfitabilityHtml({ price: 100, fxRate: 3.75, parts: [{ cost: 150 }] });
  // revenue, estimated cost, profit
  assert.deepEqual(figures(html).slice(0, 3), [375, 150, 225]);
  assert.match(html, /\(60%\)/, '225 / 375');
});

test('a job already in shop currency is unchanged: no rate, a rate of 1, or a bad one', () => {
  for (const fxRate of [undefined, null, 1, 0, -2, 'abc']) {
    const html = buildProfitabilityHtml({ price: 200, fxRate, parts: [{ cost: 150 }] });
    assert.deepEqual(figures(html).slice(0, 3), [200, 150, 50], `fxRate ${String(fxRate)}`);
  }
});

test('the actual row converts the price the same way', () => {
  const html = buildProfitabilityHtml({
    price: 100, fxRate: 3.75, actualWeight: 10,
    parts: [{ cost: 150, printWeight: 10 }],
  });
  // estimated row (3), then the actual row: revenue, actual cost, profit
  assert.deepEqual(figures(html).slice(3, 6), [375, 150, 225]);
});

// The real rules in place of the stand-ins: 100 g at 0.08, 2 h at 1 an hour, 6 of preparation for the line, 1 after
// each piece, 10% for failures. Each piece costs 14.30, three cost 42.90.
const THREE = { qty: 3, printWeight: 90, supportWeight: 10, printTime: 2, spoolCost: 80, spoolWeight: 1000,
  wearRate: 1, powerDraw: 0, elecRate: 0, prepTime: 0.6, postTime: 0.1, laborRate: 10, failureRate: 10, labourPerLine: true };
function rows(order) {
  for (const f of ['tax', 'pricing', 'currencies', 'order-money', 'part-from-print-file', 'print-rates']) require(`../lib/${f}.js`);
  const CC = require('../lib/calculator-cost.js');
  const was = [global.partTotalCost, global.computePartBreakdown];
  const ctx = { settings: { currency: 'SAR' }, inventory: [] };
  global.partTotalCost = (p) => CC.partTotalCost(p, ctx);
  global.computePartBreakdown = (p) => CC.computePartBreakdown(p, ctx);
  try {
    const [, planned, , , actual] = figures(buildProfitabilityHtml({ price: 200, printTime: 2, parts: [THREE], ...order }));
    return { planned, actual };
  } finally { [global.partTotalCost, global.computePartBreakdown] = was; }
}

test('three pieces, finished exactly as planned: both rows show the same cost', () => {
  const typed = rows({ actualWeight: 300, actualPrintTime: 2, actualsSource: { time: 'manual', weight: 'manual' } });
  assert.equal(typed.planned, 42.9);
  assert.equal(typed.actual, typed.planned);
  const read = rows({ actualWeight: 300, actualPrintTime: 6, actualsSource: { time: 'moonraker', weight: 'moonraker' } });
  assert.equal(read.actual, read.planned, 'the printer ran for all three');
});

test('three pieces, 60 g less than planned: only the filament comes down, by 60 g', () => {
  const r = rows({ actualWeight: 240, actualPrintTime: 2 });
  assert.equal(r.actual, +(r.planned - 60 * 0.08).toFixed(2));
});
