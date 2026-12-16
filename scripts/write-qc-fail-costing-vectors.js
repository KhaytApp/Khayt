#!/usr/bin/env node
/**
 * test/fixtures/qc-fail-costing-vectors.json: what a failed print is costed
 * from (renderer/waste.js `failedCostingFor`) and what that writes on the
 * waste row (`attachFailedCost`, lib/failed-print-cost.js `attach`), by the
 * desktop's own code. The Mac and the iPhone run KhaytCore
 * `QcFailureBook.failedCosting` on the same inputs and cost it through the
 * engine's real QC failure (`KhaytEngine.recordQcFailure`), and must give
 * the same answers, field for field
 * (mac/KhaytCore/Tests/KhaytCoreTests/QcFailureBookVectorTests.swift).
 *
 * There are no divergences left: Turki chose the desktop's answer for each
 * (Dec 16) — a stopped print is costed at the progress recorded when it
 * ENDED, a blank machineId is no machine, and a blank tariff is not sent.
 *
 * `live` is what the printer says NOW, when the failure is logged — reset
 * to 0 or absent on a real printer. Neither app reads it; it is in the
 * vectors so a costing that read it would fail.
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
    ended: { orderId: 'J-4', durationS: 5400, progress: 40 }, live: { progress: 0 }, attempt: READING, inspected: false },
  { name: 'the last print on the machine was another job\'s: not this one\'s hours',
    order: { id: 'J-5', machineId: 'M-1', printTime: 3 },
    machines: [PRUSA], settings: { elecRate: 0.25 },
    ended: { orderId: 'J-OTHER', durationS: 7200, progress: 80 }, live: { progress: 0 }, inspected: false },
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
    ended: { orderId: 'J-9', durationS: 9000, progress: 62 }, live: null, inspected: false },
  { name: 'numbers written as text',
    order: { id: 'J-10', machineId: 'M-1', printTime: '3', actualPrintTime: '2.5' },
    machines: [PRUSA], settings: { elecRate: '0.3' }, inspected: true },

  // ── Once divergences, now agreed (Turki, Dec 16: the desktop's answers) ──
  { name: 'a blank tariff is not sent',
    order: { id: 'J-11', machineId: 'M-1', printTime: 2, actualPrintTime: 2 },
    machines: [PRUSA], settings: { elecRate: '' }, inspected: true },
  { name: 'stopped with no duration: the progress recorded when it ENDED, not the printer now',
    order: { id: 'J-12', machineId: 'M-2', printTime: 5 },
    machines: [BAMBU], settings: { elecRate: 0.25 },
    ended: { orderId: 'J-12', durationS: null, progress: 40 }, live: { progress: 0 }, inspected: false },
  { name: 'stopped, and the printer never said how far: nothing to scale by',
    order: { id: 'J-14', machineId: 'M-2', printTime: 5 },
    machines: [BAMBU], settings: { elecRate: 0.25 },
    ended: { orderId: 'J-14', durationS: null, progress: null }, live: null, inspected: false },
  { name: 'no machine: a blank machineId never matches a machine whose id is blank',
    order: { id: 'J-13', machineId: '', printTime: 2, actualPrintTime: 2 },
    machines: [{ id: '', name: 'Unnamed', powerDraw: 500, wearRate: 4 }], settings: { elecRate: 0.25 }, inspected: true },
];

const out = { note: 'Written by scripts/write-qc-fail-costing-vectors.js. The desktop\'s answers (renderer/waste.js); the Mac and the iPhone must give the same.', cases: [] };
for (const c of cases) {
  const r = run(c);
  out.cases.push({ name: c.name, input: { order: c.order, machines: c.machines, settings: c.settings,
    ended: c.ended || null, live: c.live || null, attempt: c.attempt || null, inspected: c.inspected },
    costing: r.costing, attached: r.attached });
}
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'qc-fail-costing-vectors.json'), JSON.stringify(out, null, 2) + '\n');
console.log(out.cases.map((c) => `${String(c.attached.costFull).padStart(6)}  ${c.name}`).join('\n'));
