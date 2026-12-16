#!/usr/bin/env node
/**
 * test/fixtures/qc-fail-costing-vectors.json: what a failed print is costed
 * from, by the desktop (renderer/waste.js `failedCostingFor`) and the Mac /
 * iPhone (KhaytCore `QcFailureBook.failedCosting`), and what that costs
 * (lib/failed-print-cost.js `breakdown`).
 *
 * The DESKTOP's answers are worked out here, by its own code. The MAC's are
 * the desktop's except in the named `divergence` cases, where the Mac's
 * costing is written down here and proven by the Swift test
 * (mac/KhaytCore/Tests/KhaytCoreTests/QcFailureBookVectorTests.swift), which
 * runs the moved Swift on the same inputs. A divergence is documented, not
 * fixed: which side is right is a decision (Dev Hub, Dec 16).
 *
 * node scripts/write-qc-fail-costing-vectors.js   (needs jsdom, as the tests do)
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('../test/helpers/qc-fail-costing.js');

const PRUSA = { id: 'M-1', name: 'Prusa MK4', powerDraw: 120, wearRate: 1.5 };
const BAMBU = { id: 'M-2', name: 'Bambu X1C', powerDraw: 350, wearRate: 2.25 };
const READING = { wh: 310, coveredS: 3300, spanS: 3400, coverage: 0.97, samples: 55, gaps: 1 };

const cases = [
  { name: 'inspected: the job\'s own time and its own plug reading',
    order: { id: 'J-1', machineId: 'M-1', printTime: 3, actualPrintTime: 2.75, actualEnergyWh: 450, actualEnergy: { coverage: 0.92 } },
    machines: [PRUSA, BAMBU], settings: { elecRate: 0.25 }, inspected: true },
  { name: 'inspected: the job\'s reading wins over a kept meter attempt',
    order: { id: 'J-2', machineId: 'M-2', printTime: 4, actualPrintTime: 4.1, actualEnergyWh: 900 },
    machines: [PRUSA, BAMBU], settings: { elecRate: 0.25 }, attempt: READING, inspected: true },
  { name: 'meter attempt: inspected with no reading on the job takes the kept attempt',
    order: { id: 'J-3', machineId: 'M-1', printTime: 2, actualPrintTime: 1.9 },
    machines: [PRUSA], settings: { elecRate: 0.18 }, attempt: READING, inspected: true },
  { name: 'stopped print: the printer\'s own duration and progress, and the kept attempt',
    order: { id: 'J-4', machineId: 'M-2', printTime: 5 },
    machines: [PRUSA, BAMBU], settings: { elecRate: 0.3 },
    ended: { orderId: 'J-4', durationS: 5400, progress: 40 }, live: { progress: 40 }, attempt: READING, inspected: false },
  { name: 'the last print on the machine was another job\'s: not this one\'s hours',
    order: { id: 'J-5', machineId: 'M-1', printTime: 3 },
    machines: [PRUSA], settings: { elecRate: 0.25 },
    ended: { orderId: 'J-OTHER', durationS: 7200, progress: 80 }, live: { progress: 80 }, inspected: false },
  { name: 'no machine: the job\'s machine is not in the book',
    order: { id: 'J-6', machineId: 'M-9', printTime: 2 },
    machines: [PRUSA], settings: { elecRate: 0.25 }, inspected: true },
  { name: 'no machine: the job is on none',
    order: { id: 'J-7', printTime: 1.5, actualPrintTime: 1.25 },
    machines: [PRUSA], settings: {}, inspected: true },
  { name: 'multi-plate: the whole job\'s estimate, at 100% for an inspected print',
    order: { id: 'J-8', machineId: 'M-2', printTime: 3.5,
             plates: [{ id: 'P-1', name: 'Plate 1', printTime: 2, grams: 60 }, { id: 'P-2', name: 'Plate 2', printTime: 1.5, grams: 40 }] },
    machines: [PRUSA, BAMBU], settings: { elecRate: 0.25 }, inspected: true },
  { name: 'multi-plate, stopped on the printer partway',
    order: { id: 'J-9', machineId: 'M-1', printTime: 6,
             plates: [{ id: 'P-1', printTime: 4 }, { id: 'P-2', printTime: 2 }] },
    machines: [PRUSA], settings: { elecRate: 0.25 },
    ended: { orderId: 'J-9', durationS: 9000, progress: 62 }, live: { progress: 62 }, inspected: false },
  { name: 'numbers written as text',
    order: { id: 'J-10', machineId: 'M-1', printTime: '3', actualPrintTime: '2.5' },
    machines: [PRUSA], settings: { elecRate: '0.3' }, inspected: true },

  // ── Known divergences: both answers recorded, neither fixed here ──
  { name: 'divergence: a blank tariff',
    divergence: 'blank-elecRate',
    why: 'The desktop drops an elecRate of "" from the costing; the Mac passes it through. print-rates.js reads a blank tariff as not said either way.',
    order: { id: 'J-11', machineId: 'M-1', printTime: 2, actualPrintTime: 2 },
    machines: [PRUSA], settings: { elecRate: '' }, inspected: true,
    mac: { machine: PRUSA, settings: { elecRate: '' }, actualHours: 2, progress: 100 } },
  { name: 'divergence: progress from the end, or from the printer now',
    divergence: 'progress-source',
    why: 'A stopped print with no duration from the printer: the desktop takes the progress recorded when it ended; the Mac takes the printer\'s live progress, which has gone back to 0 by the time the failure is logged.',
    order: { id: 'J-12', machineId: 'M-2', printTime: 5 },
    machines: [BAMBU], settings: { elecRate: 0.25 },
    ended: { orderId: 'J-12', durationS: null, progress: 40 }, live: { progress: 0 }, inspected: false,
    mac: { machine: BAMBU, settings: { elecRate: 0.25 } } },
  { name: 'divergence: a machine whose id is blank',
    divergence: 'blank-machine-id',
    why: 'A job on no machine in a book holding a machine whose id is "": the desktop finds no machine; the Mac matches it (a blank id equals a blank machineId).',
    order: { id: 'J-13', machineId: '', printTime: 2, actualPrintTime: 2 },
    machines: [{ id: '', name: 'Unnamed', powerDraw: 500, wearRate: 4 }], settings: { elecRate: 0.25 }, inspected: true,
    mac: { machine: { id: '', name: 'Unnamed', powerDraw: 500, wearRate: 4 }, settings: { elecRate: 0.25 }, actualHours: 2, progress: 100 } },
];

const out = { note: 'Written by scripts/write-qc-fail-costing-vectors.js. Desktop answers are renderer/waste.js; Mac answers equal them except in `divergence` cases.', cases: [] };
for (const c of cases) {
  const r = run(c);
  const row = { name: c.name, input: { order: c.order, machines: c.machines, settings: c.settings,
    ended: c.ended || null, live: c.live || null, attempt: c.attempt || null, inspected: c.inspected },
    desktop: { costing: r.costing, cost: r.cost } };
  if (c.divergence) {
    const macCost = run({ ...c, costingOverride: c.mac }).cost;
    Object.assign(row, { divergence: c.divergence, why: c.why, mac: { costing: c.mac, cost: macCost },
      moneyDiffers: JSON.stringify(macCost) !== JSON.stringify(r.cost) });
  }
  out.cases.push(row);
}
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'qc-fail-costing-vectors.json'), JSON.stringify(out, null, 2) + '\n');
console.log(out.cases.map((c) => (c.divergence ? `${c.divergence}: money ${c.moneyDiffers ? 'DIFFERS' : 'same'}` : 'ok ') + ' ' + c.name).join('\n'));
