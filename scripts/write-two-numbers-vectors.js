#!/usr/bin/env node
'use strict';
/**
 * test/fixtures/two-numbers-vectors.json: ONE JOB, TWO INVOICE NUMBERS, for a job no phone made (Dev Hub, Dec 24).
 * lib/order-new.js keepNumbers(log, [held], { incoming: [incoming], settled }), with `log` holding the copy the
 * merge kept (`held` where `stands` is 'held', else `incoming`) → `job` (its number fields), and `settled`: is the
 * shop told? A phone's jobs are in number-on-arrival-vectors.json.
 */
const fs = require('node:fs');
const path = require('node:path');
const N = require('../lib/order-new.js');
const job = (n, x) => ({ id: 'QUO-2026-0007', status: 'pending', quoteAcceptedAt: '2026-12-24', jobNumber: 'QUO-2026-0007', invoiceNumber: n, invoiceNum: n, ...x });
const by = (pc, at) => ({ issuedAt: `2026-12-24T${at}:00.000Z`, numberedBy: pc });
const N10 = 'INV-2026-0010', N11 = 'INV-2026-0011', N12 = 'INV-2026-0012';
const rows = [
  ['approved on two computers: the number given first stands', job(N11, by('pc-a', '09:00')), job(N10, by('pc-b', '09:05'))],
  ['the same, the later number is the one here', job(N10, by('pc-b', '09:05')), job(N11, by('pc-a', '09:00'))],
  ['neither says when (older versions): the lower', job(N11), job(N10)],
  ['one says when: the other came from an older version, so before it', job(N10, by('pc-a', '09:00')), job(N11)],
  ['given by a link or the API, which name no computer', job(N10, { issuedAt: '2026-12-24T09:05:00.000Z' }), job(N11, { issuedAt: '2026-12-24T09:00:00.000Z' })],
  ['the later one is on paper already (a credit note was issued): it stands', job(N10, by('pc-a', '09:00')), job(N11, { ...by('pc-b', '09:05'), creditNotes: [{ id: 'CN1', issuedAt: '2026-12-24' }] })],
  ['the shop gave it a new number: taken, nothing to check', job(N10, by('pc-a', '09:00')), job(N12, { ...by('pc-a', '09:00'), renumberedFrom: N10 })],
  ['the same without a time', job(N10), job(N12, { renumberedFrom: N10 })],
  ['a new number twice before the other computer heard: taken, the first written down, nothing to check', job(N10, by('pc-a', '09:00')), job(N12, { ...by('pc-a', '09:00'), renumberedFrom: N11 })],
  ['the same without a time', job(N10), job(N12, { renumberedFrom: N11 })],
  ['an older copy won over the new number: the new number is written down, and the shop is told', job(N10, by('pc-a', '09:00')), job(N12, { ...by('pc-a', '09:00'), renumberedFrom: N10 }), 'held'],
  ['given a new number here, and numbered on another computer too: the first given', job(N11, { ...by('pc-a', '09:00'), renumberedFrom: N10 }), job(N12, by('pc-b', '09:05'))],
  ['a new number on two computers from the same old one, no times: the edit stands, the other is told', job(N11, { renumberedFrom: N10 }), job(N12, { renumberedFrom: N10 })],
  ['voided before, and back again: it never stands', job(N10, { ...by('pc-b', '09:00'), voidedNumbers: [{ number: N11, reason: 'duplicate', ok: true }] }), job(N11, by('pc-a', '08:00'))],
  ['the same number on both: nothing to settle', job(N10, by('pc-a', '09:00')), job(N10, by('pc-a', '09:00'))],
  ['numbered on both, and the older copy is what the merge kept', job(N11, by('pc-a', '09:00')), job(N10, by('pc-b', '09:05')), 'held'],
];
const FIELDS = ['invoiceNumber', 'invoiceNum', 'jobNumber', 'renumberedFrom', 'numberedOnArrival', 'issuedAt', 'numberedBy', 'voidedNumbers'];
const clone = (v) => JSON.parse(JSON.stringify(v));
const cases = rows.map(([name, held, incoming, stands = 'incoming']) => {
  const log = [clone(stands === 'held' ? held : incoming)], settled = [];
  N.keepNumbers(log, [clone(held)], { incoming: [clone(incoming)], settled });
  const out = {};
  for (const k of FIELDS) if (log[0][k] !== undefined) out[k] = log[0][k];
  return { name, held, incoming, stands, want: { job: out, settled: settled.length > 0 } };
});
const text = JSON.stringify({ about: 'One job, two invoice numbers, for a job no phone made: lib/order-new.js keepNumbers. Written by scripts/write-two-numbers-vectors.js.', cases }, null, 1) + '\n';
const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'two-numbers-vectors.json');
if (process.argv.includes('--print')) process.stdout.write(text); else { fs.writeFileSync(OUT, text); console.log(`${cases.length} cases`); }
