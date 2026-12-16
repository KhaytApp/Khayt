'use strict';
/**
 * Run the desktop's own QC-fail costing on one vector: renderer/waste.js
 * `failedCostingFor` builds the costing, and `attachFailedCost` — the very
 * function the desktop's QC form calls — writes the machine time and
 * electricity onto a waste row (lib/failed-print-cost.js `attach`). For
 * scripts/write-qc-fail-costing-vectors.js and its test.
 *
 * The waste row starts at a material cost of 0 (no grams typed), so the
 * figures are the machine's and the electricity's alone, which is what the
 * two apps must agree on.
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

/** The fields `attach` writes, and nothing else. */
const ATTACHED = ['costMaterial', 'costMachine', 'costPower', 'costFull', 'failedHours', 'hoursSource', 'powerSource', 'energyWh'];

/** `{ costing, attached }` for one case. */
function run(c) {
  load();
  globalThis.machines = c.machines || [];
  globalThis.settings = c.settings || {};
  globalThis.KhaytPrintEnds = {
    endedFor: () => c.ended || null,
    attemptFor: () => c.attempt || null,
    consumeAttempt: () => {},
  };
  const opts = { inspected: !!c.inspected };
  const costing = globalThis.KhaytWaste.failedCostingFor(c.order, opts).costing;
  const entry = { cost: 0 };
  globalThis.attachFailedCost(entry, c.order, opts);
  const attached = {};
  for (const k of ATTACHED) if (entry[k] !== undefined) attached[k] = entry[k];
  return { costing: JSON.parse(JSON.stringify(costing)), attached };
}

module.exports = { run, ATTACHED };
