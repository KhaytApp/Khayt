#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/qc-fail-route-vectors.json: what a QC failure asked for
 * from another device may do (lib/qc-failure.js `plan`), the rule behind
 * POST /api/orders/:id/qc-fail on the desktop (lib/lan-rest.js orderQcFail)
 * and on the Mac's LanServer.
 *
 * Each case: the job, the body the phone sent, the shop's QC settings, and the
 * answer the status rule gives for the move back to Pending (`gate`, an
 * input, so a port is held to this rule and not to its own gate). `expected`
 * is what `plan` returns.
 *
 *   node scripts/write-qc-fail-route-vectors.js
 */
const fs = require('fs');
const path = require('path');
const Q = require('../lib/qc-failure.js');

const inQc = { id: 'J-1', status: 'qc', statusHistory: [{ status: 'qc', at: '2026-12-17T08:00:00.000Z' }] };
// A job estimated at (40 + 10 support) x 2 + 13.3 = 113.3 g: a failure of it is held to 227 g.
const sized = { id: 'J-2', status: 'qc', parts: [{ printWeight: 40, supportWeight: 10, qty: 2 }, { colours: [{ grams: 13.3 }], qty: 1 }] };
// Estimated at 100.2 g: twice is 200.4, and the cap is rounded UP to 201.
const small = { id: 'J-3', status: 'qc', parts: [{ printWeight: 100.2 }] };
const on = { qc: { enabled: true } };
const off = { qc: { enabled: false } };
const strict = { qc: { enabled: true, requireInspector: true } };
const pass = { ok: true };
const wip = { ok: false, block: { code: 'wip_blocked', params: { col: 'pending', n: 2 } } };

const cases = [
  ['QC on: scrapped, the defaults filled in', inQc, {}, on, pass],
  ['QC off: back to Pending', inQc, {}, off, pass],
  ['no qc settings at all: QC is off, back to Pending', inQc, {}, {}, pass],
  ['QC on, the phone showed scrap: scrapped', inQc, { outcome: 'scrap' }, on, pass],
  ['QC off, the phone showed requeue: back to Pending', inQc, { outcome: 'requeue' }, off, pass],
  ['QC on, the phone showed requeue: the setting changed, refused with the ending', inQc, { outcome: 'requeue' }, on, pass],
  ['QC off, the phone showed scrap: refused with the ending', inQc, { outcome: 'scrap' }, off, pass],
  ['outcome cancel: never an ending', inQc, { outcome: 'cancel' }, on, pass],
  ['outcome cancelled: never an ending', inQc, { outcome: 'cancelled' }, off, pass],
  ['an unknown outcome', inQc, { outcome: 'reprint' }, on, pass],
  ['outcome null is not asked', inQc, { outcome: null }, on, pass],
  ['outcome empty is not asked', inQc, { outcome: '' }, off, pass],
  ['not an object: an array', inQc, [], on, pass],
  ['not an object: a string', inQc, 'fail', on, pass],
  ['no body at all', inQc, null, on, pass],
  ['weight as a number', inQc, { weight: 42.5 }, on, pass],
  ['weight as a numeric string', inQc, { weight: ' 18 ' }, on, pass],
  ['weight zero', inQc, { weight: 0 }, on, pass],
  ['weight empty string is none', inQc, { weight: '' }, on, pass],
  ['weight negative', inQc, { weight: -1 }, on, pass],
  ['weight not a number', inQc, { weight: 'lots' }, on, pass],
  ['weight in another notation', inQc, { weight: '1e3' }, on, pass],
  ['weight a boolean', inQc, { weight: true }, on, pass],
  ['weight past 100 kg', inQc, { weight: 100001 }, on, pass],
  ['weight exactly 100 kg', inQc, { weight: 100000 }, on, pass],
  ['weight not finite', inQc, { weight: 'Infinity' }, on, pass],
  ['weight within twice the job\'s own estimate', sized, { weight: 227 }, on, pass],
  ['weight past twice the job\'s own estimate: refused with the cap', sized, { weight: 227.5 }, on, pass],
  ['weight past the cap as a string', sized, { weight: '300' }, off, pass],
  ['the cap is rounded up to whole grams', small, { weight: 201 }, on, pass],
  ['past the rounded-up cap', small, { weight: 201.5 }, on, pass],
  ['the cap is asked before the job: a sized job not in QC', Object.assign({}, sized, { status: 'printing' }), { weight: 500 }, on, pass],
  ['severity minor', inQc, { severity: 'minor' }, on, pass],
  ['severity unknown', inQc, { severity: 'critical' }, on, pass],
  ['severity in capitals is unknown', inQc, { severity: 'Major' }, on, pass],
  ['failure type canonical', inQc, { failureType: 'warping' }, on, pass],
  ['failure type an old alias', inQc, { failureType: 'clog' }, on, pass],
  ['failure type unknown is other', inQc, { failureType: 'gremlins' }, on, pass],
  ['failure type not a string is other', inQc, { failureType: 7 }, on, pass],
  ['reason trimmed', inQc, { reason: '  stringing on the top  ' }, on, pass],
  ['reason cut at 500', inQc, { reason: 'x'.repeat(520) }, on, pass],
  ['reason not a string is empty', inQc, { reason: { a: 1 } }, on, pass],
  ['inspector named', inQc, { inspector: ' Noura ' }, on, pass],
  ['inspector cut at 120', inQc, { inspector: 'n'.repeat(130) }, on, pass],
  ['inspector required and named', inQc, { inspector: 'Noura' }, strict, pass],
  ['inspector required and missing', inQc, {}, strict, pass],
  ['inspector required and blank', inQc, { inspector: '   ' }, strict, pass],
  ['inspector required, QC off: not asked', inQc, {}, { qc: { enabled: false, requireInspector: true } }, pass],
  ['a job printing: not in QC', { id: 'J-2', status: 'printing' }, {}, on, pass],
  ['a job pending: not in QC', { id: 'J-3', status: 'pending' }, {}, off, pass],
  ['a scrapped job in QC', { id: 'J-4', status: 'qc', scrapped: true }, {}, on, pass],
  ['a bad body is refused before the job is read', { id: 'J-5', status: 'printing' }, [], on, pass],
  ['a bad weight is refused before the job is read', { id: 'J-6', status: 'printing' }, { weight: -3 }, on, pass],
  ['QC off and the move refused: the gate code and params', inQc, {}, off, wip],
  ['QC off and the move refused with no code', inQc, {}, off, { ok: false }],
  ['QC on: the gate is not asked', inQc, {}, on, wip],
  ['the ending is checked before the inspector', inQc, { outcome: 'requeue' }, strict, pass],
  // THE ROSTER (Fable on #3432, L3): the 6th field is the shop's active operator ids, what the
  // desk's and the phone's pickers offer. Left out, any name is taken (the cases above).
  ['inspector on the roster', inQc, { inspector: 'OP-1' }, on, pass, ['OP-1', 'OP-2']],
  ['inspector on the roster, trimmed first', inQc, { inspector: ' OP-2 ' }, on, pass, ['OP-1', 'OP-2']],
  ['inspector not on the roster', inQc, { inspector: 'Noura' }, on, pass, ['OP-1', 'OP-2']],
  ['inspector named, the roster empty', inQc, { inspector: 'OP-1' }, on, pass, []],
  ['no inspector named: the roster is not asked', inQc, {}, on, pass, ['OP-1']],
  ['required and missing is refused before the roster', inQc, {}, strict, pass, ['OP-1']],
  ['not on the roster, QC off: refused all the same', inQc, { inspector: 'Noura' }, off, pass, ['OP-1']],
  ['a job not in QC is refused before the roster', { id: 'J-2', status: 'printing' }, { inspector: 'Noura' }, on, pass, ['OP-1']],
];

// FAILING THE SAME JOB TWICE. A QC failure always ends the inspection, so there is no separate
// "already failed" refusal (Dev Hub for Turki, Dec 19): QC on, the job is kept in QC as a
// scrapped record and a second failure is refused `scrapped`; QC off, it goes back to Pending
// and a second failure is refused `not_in_qc`. The job after the first failure is derived from
// the rule itself: `plan`'s ending, applied as the hosts apply it (lib/reprint.js markScrapped,
// or the move back to Pending).
const Reprint = require('../lib/reprint.js');
function afterFirstFailure(order, settings) {
  const first = Q.plan(order, { severity: 'major' }, { settings, gate: () => pass });
  if (!first.ok) throw new Error('the first failure must be allowed: ' + first.code);
  const job = JSON.parse(JSON.stringify(order));
  if (first.ending === 'scrap') Reprint.markScrapped(job, '2026-12-17T09:00:00.000Z');
  else if (first.ending === 'requeue') {
    job.status = 'pending';
    job.statusHistory = (job.statusHistory || []).concat([{ status: 'pending', at: '2026-12-17T09:00:00.000Z', note: 'QC failed' }]);
  } else throw new Error('unknown ending ' + first.ending);
  return job;
}
cases.push(
  ['failed twice, QC on: the job was kept as a scrapped record, so the second is refused scrapped', afterFirstFailure(inQc, on), {}, on, pass],
  ['failed twice, QC off: the job went back to Pending, so the second is refused not_in_qc', afterFirstFailure(inQc, off), {}, off, pass],
);

// A SEVERITY IS REQUIRED (#3488): no failure is filed as major unless the phone said so. Every case
// above is about something else, so each body that is an object and names no severity says major,
// as the fixture has since #3488. Those that ask about the severity itself follow, as written.
const withSeverity = (b) => (b && typeof b === 'object' && !Array.isArray(b)
  && !Object.prototype.hasOwnProperty.call(b, 'severity') ? Object.assign({}, b, { severity: 'major' }) : b);
for (const c of cases) c[2] = withSeverity(c[2]);

// Asked about the severity (#3488). Written with the input's keys in the order the fixture has them.
const late = [
  ['no severity: refused, never filed as major', inQc, {}, on, pass],
  ['severity null: refused', inQc, { severity: null }, on, pass],
  ['severity empty: refused', inQc, { severity: '' }, on, pass],
  ['no severity on a job not in QC: the severity is asked first', { id: 'J-1', status: 'printing' }, {}, on, pass],
  ['no severity and a bad weight: the weight is asked first', inQc, { weight: -1 }, on, pass],
];
// The Mac's beta.48 review (#3519): a job already failed this round, still in QC, is refused
// already_failed, the code the desktop says it with.
const failedThisRound = { id: 'J-7', status: 'qc', qcStatus: 'fail', qcFailedAt: '2026-12-17T09:00:00.000Z',
  statusHistory: [{ status: 'qc', at: '2026-12-17T08:00:00.000Z' }] };
const mac = [
  ['already failed this round, still in QC: refused already_failed, as the desktop says it (beta.48 review)', failedThisRound, { severity: 'major' }, on, pass],
];

const out = {
  note: 'lib/qc-failure.js plan, the rule of POST /api/orders/:id/qc-fail. Input: order, body, settings, gate (the status rule\'s answer for the move back to Pending, used only when QC is off), and roster when given (the shop\'s active operator ids; absent, any inspector name is taken). Written by scripts/write-qc-fail-route-vectors.js.',
  cases: cases.map(([name, order, body, settings, gate, roster]) => {
    const expected = Q.plan(order, body, { settings, gate: () => gate, roster });
    const input = { order, body, settings, gate };
    if (roster) input.roster = roster;
    return { name, input, expected };
  }).concat(late.map(([name, order, body, settings, gate]) => {
    const expected = Q.plan(order, body, { settings, gate: () => gate });
    return { name, input: { order, settings, gate, body }, expected };
  }), mac.map(([name, order, body, settings, gate]) => {
    const expected = Q.plan(order, body, { settings, gate: () => gate });
    return { name, input: { order, body, settings, gate }, expected };
  })),
};
const file = path.join(__dirname, '..', 'test', 'fixtures', 'qc-fail-route-vectors.json');
fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
console.log(`wrote ${out.cases.length} cases to ${path.relative(process.cwd(), file)}`);
