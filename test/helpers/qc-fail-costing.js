'use strict';
/**
 * Run renderer/waste.js `failedCostingFor` (the desktop's) on one vector, and
 * cost what it builds with lib/failed-print-cost.js `breakdown` — the same
 * rule the Mac's engine runs on its own costing. For
 * scripts/write-qc-fail-costing-vectors.js and its test.
 */
const { setupDom } = require('./dom.js');

let dom = null;
function load() {
  if (dom) return;
  dom = setupDom();
  dom.loadI18n();
  for (const f of ['../../lib/tax.js', '../../lib/currencies.js', '../../lib/order-status.js', '../../lib/kpi-rows.js',
    '../../lib/waste-entry.js', '../../lib/print-rates.js', '../../lib/print-energy.js', '../../lib/failed-print-cost.js',
    '../../lib/qc-failure.js', '../../renderer/format.js', '../../renderer/currency.js', '../../renderer/app-helpers.js']) require(f);
  dom.seedState({ settings: {}, clients: [], machines: [], inventory: [], printLog: [], wasteLog: [] });
  require('../../renderer/waste.js');
}

/** `{ costing, cost }` for one case; `costingOverride` costs a given costing instead (the Mac's). */
function run(c) {
  load();
  globalThis.machines = c.machines || [];
  globalThis.settings = c.settings || {};
  globalThis.KhaytPrintEnds = {
    endedFor: () => c.ended || null,
    attemptFor: () => c.attempt || null,
  };
  const costing = c.costingOverride || globalThis.KhaytWaste.failedCostingFor(c.order, { inspected: !!c.inspected }).costing;
  const FC = require('../../lib/failed-print-cost.js');
  const cost = FC.breakdown(c.order, { materialCost: 10, ...costing },
    { machine: costing.machine || null, preset: null, settings: costing.settings || null });
  return { costing: JSON.parse(JSON.stringify(costing)), cost };
}

module.exports = { run };
