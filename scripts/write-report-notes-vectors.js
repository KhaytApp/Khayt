'use strict';
/* Writes test/fixtures/report-notes-vectors.json: lib/print-rates.js KhaytReportNotes and the reports that use it, over made-up jobs. */
const fs = require('fs');
const path = require('path');
for (const m of ['tax', 'order-money', 'calculator-cost', 'print-rates', 'part-from-print-file']) require(`../lib/${m}.js`);
const N = require('../lib/print-rates.js').reportNotes;
const { breakEven } = require('../lib/break-even.js');
const { productProfit } = require('../lib/product-profit.js');
const { productRates } = require('../lib/profit-per-hour.js');
const { pnlByPeriod, computePnl, stockedCost, pnlToCsv, periodsToCsv } = require('../lib/pnl-report.js');
const { kpiRows, kpiNotes, orderCost } = require('../lib/kpi-rows.js');
const { locationPl } = require('../lib/location-pl.js');
const { machineProfit } = require('../lib/machine-pl.js');
const CC = globalThis.KhaytCalculatorCost;
const M = globalThis.KhaytOrderMoney;

const RATES = { wearRate: 1, powerDraw: 150, elecRate: 0.2, prepTime: 0.1, postTime: 0.1, laborRate: 60, failureRate: 5 };
const bare = { name: 'Shade', qty: 1, printWeight: 50, printTime: 3, spoolCost: 80, spoolWeight: 1000, baseCost: 20 };
const rated = { ...bare, ...RATES, baseCost: 21 };
const SHELF = [{ id: 'S1', material: 'PLA', cost: 60, weight: 700, spoolWeight: 1000 }, { id: 'S2', material: 'PLA', cost: 0, weight: 900, spoolWeight: 1000 }];
const PRESET = { id: 'PR1', name: 'Shop', ...RATES, laborRate: 30 };
const settings = { currency: 'SAR', exchangeRates: { EUR: 4 } };
const ctx = { settings, clients: [{ id: 'C1', name: 'Berlin', currency: 'GBP' }], inventory: SHELF, preset: null };

const { spoolCost: _c, spoolWeight: _w, ...noPrice } = bare;
const PARTS = [
  ['saved without its rates: today\'s are filled in', bare],
  ['every rate its own: as saved', rated],
  ['one rate missing', { ...rated, failureRate: null }],
  ['a rate of 0 is a rate', { ...rated, wearRate: 0, laborRate: 0 }],
  ['no price for its filament, the spool in the book has one', { ...noPrice, filamentId: 'S1' }],
  ['no price for its filament anywhere: as saved', noPrice],
  ['every rate its own, and only the book knows the price of its filament', { ...noPrice, ...RATES, filamentId: 'S1', baseCost: 17 }],
  ['every rate its own, and its spool has no price: as saved', { ...noPrice, ...RATES, filamentId: 'S2', baseCost: 17 }],
  ['a filament price of 0 it says itself: as saved', { ...rated, spoolCost: 0, filamentId: 'S1' }],
  ['neither weight nor time: as saved', { name: 'Shade', printFileId: 'F1', baseCost: 20 }],
  ['an agreed price: as saved', { ...bare, agreedPrice: 90 }],
  ['an agreed price saved as text: as saved', { ...bare, agreedPrice: '30' }],
  ['an empty agreed price is none', { ...bare, agreedPrice: '' }],
  ['a time and no weight, no rate: as saved', { ...bare, printWeight: 0, spoolCost: null }],
  ['not a record', null],
].map(([why, part]) => {
  const plain = N.filled(part, ctx);
  const withPreset = N.filled(part, { ...ctx, preset: PRESET });
  return { why, part, filled: plain, preset: withPreset };
});

const job = (id, over) => ({ id, project: id, status: 'completed', date: '2026-12-02', price: 120, costBasis: 20, productId: 'P1', parts: [bare], ...over });
const ORDERS = [
  ['costed with its own rates', job('Lamp', { parts: [rated] })],
  ['one part without rates', job('Lamp', { parts: [rated, bare] })],
  ['a dollar job and no dollar rate', job('Desk sign', { currency: 'USD', parts: [rated] })],
  ['a dollar job with the rate it was taken at', job('Desk sign', { currency: 'USD', fxRate: 3.75, parts: [rated] })],
  ['a euro job: the rate is in Settings', job('Gear set', { currency: 'EUR', parts: [rated] })],
  ['the customer\'s currency has no rate', job('Gear set', { clientId: 'C1', parts: [rated] })],
  ['nobody has set its price', job('Phone job', { price: 0, priceToSet: true, parts: [{ ...noPrice, baseCost: null }] })],
  ['a free job: a typed 0 is a price', job('Gift', { price: 0, priceSource: 'override', parts: [rated] })],
  ['no project: its number', job('JOB-7', { project: ' ', currency: 'USD' })],
].map(([why, order]) => ({ why, order, estimated: N.estimated(order, ctx), unconverted: N.unconverted(order, ctx), unpriced: N.unpriced(order) }));

const orders = [
  job('Lamp', { parts: [rated] }), job('Bare lamp'),
  job('Desk sign', { currency: 'USD', price: 40, productId: 'P2', parts: [rated] }),
  job('Phone job', { price: 0, priceToSet: true, parts: [{ ...noPrice, baseCost: null }], costBasis: 30 }),
  job('Last quarter', { date: '2026-08-11' }),
  job('Shelf price', { productId: 'P3', costBasis: 17, parts: [{ ...noPrice, ...RATES, filamentId: 'S1', baseCost: 17 }] }),
];
const products = [{ id: 'P1', name: 'Lamp', price: 120, basePrice: 120, parts: [rated] }, { id: 'P2', name: 'Sign', price: 40, basePrice: 40, parts: [rated] }, { id: 'P3', name: 'Vase', price: 120, basePrice: 120, parts: [rated] }];
const deps = { revenueOf: (o) => M.orderEarnedBase(o, ctx), partCostOf: (p) => CC.partTotalCost(p, ctx), nameOf: (p) => p.name };
const input = {
  fixedCosts: [{ name: 'Rent', amount: 500 }], since: '2026-09-25', month: '2026-12', now: '2026-12-24', orders, products,
};
const round = (v) => JSON.parse(JSON.stringify(v, (k, x) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 : x)));
const out = {
  about: 'lib/print-rates.js KhaytReportNotes. ctx: { settings, clients, inventory, preset }. parts: filled(part) with ctx, and with `preset`; null = costed as saved. '
    + 'orders: estimated(order), unconverted(order), unpriced(order). notes: notesOf(input.orders). reports: the four reports over `input` with noteCtx = ctx '
    + '(break-even, profit by product, best use of the printer; period = pnlByPeriod\'s rows, some fields). Amounts to 6 places. Written by scripts/write-report-notes-vectors.js.',
  ctx, preset: PRESET, parts: round(PARTS), orders: ORDERS, input, notes: N.notesOf(orders, ctx),
  reports: round({
    breakEven: breakEven({ fixedCosts: input.fixedCosts, completed: orders, since: input.since, month: input.month, noteCtx: ctx }, deps),
    productProfit: productProfit({ orders, products, settings, noteCtx: ctx }, deps),
    productRates: productRates({ orders, products, settings, inventory: SHELF, noteCtx: ctx }, deps),
    period: pnlByPeriod(orders, [], { ...ctx, now: new Date(2026, 11, 24), noteCtx: ctx })
      .map(({ period, orders: n, revenue, cogs, net, marginPct, unpriced, notes }) => ({ period, orders: n, revenue, cogs, net, marginPct, unpriced, notes })),
  }),
};
const pick = ({ period, orders: n, revenue, cogs, net, marginPct, unpriced, notes }) => ({ period, orders: n, revenue, cogs, net, marginPct, unpriced, ...(notes ? { notes } : {}) });
const NOW = new Date(2026, 11, 24);
const view = { orders, settings, money: (o) => ({ revenue: M.orderNetRevenueBase(o, ctx), cost: orderCost(o, { ...ctx, noteCtx: ctx }), outstanding: 0 }), noteCtx: ctx };
// The same reports without `noteCtx`: an app that shows neither the sign nor the lines keeps the figures it had.
out.unasked = round({
  period: pnlByPeriod(orders, [], { ...ctx, now: NOW }).map(pick),
  kpiCosts: orders.map((o) => orderCost(o, ctx)),
  kpiRows: kpiRows({ ...view, noteCtx: undefined, money: (o) => ({ cost: orderCost(o, ctx) }) }).length,
});
out.asked = round({
  stocked: orders.map((o) => stockedCost(o, { ...ctx, noteCtx: ctx })),
  kpiCosts: orders.map((o) => orderCost(o, { ...ctx, noteCtx: ctx })),
  kpiRows: kpiRows(view).map((r) => ({ productName: r.productName, revenue: r.revenue, cost: r.cost })), kpiNotes: kpiNotes(view),
  location: locationPl({ ...ctx, orders, expenses: [], machines: [], locations: [{ id: 'L1', name: 'Riyadh' }], now: NOW, noteCtx: ctx }),
  machines: machineProfit({ machines: [], completed: orders, orders, noteCtx: ctx }, { ...deps, partCostOf: (p) => CC.partTotalCost(p, ctx) })
    .rows.map(({ machineId, jobs, revenue, materialCost, estimated }) => ({ machineId, jobs, revenue, materialCost, estimated })),
  csv: pnlToCsv(computePnl({ orders: [{ revenue: 120, cogs: 4, vat: 0 }], expenses: [] }), { currency: 'SAR', notes: out.notes, noteLines: ['a sentence'] }).split('\r\n'),
  statement: periodsToCsv(pnlByPeriod(orders, [], { ...ctx, now: NOW, noteCtx: ctx }), null, { noteLines: ['a sentence'] }).split('\r\n'),
});
out.about += ' unasked: the period report and the KPI rows without noteCtx, as they were before. asked: what else takes noteCtx.';
module.exports = out;
if (require.main === module) {
  fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'report-notes-vectors.json'), JSON.stringify(out, null, 1) + '\n');
}
