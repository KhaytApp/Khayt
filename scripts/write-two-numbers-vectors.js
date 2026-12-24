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
const ACC = { accountingPushedAt: '2026-12-24T10:00:00.000Z' };
const ZAT = { zatcaSubmission: { status: 'accepted', uuid: 'u-1', at: '2026-12-24T10:30:00.000Z' } };
const CN = (id, at) => ({ id, number: `CN-2026-${id}`, amount: 5, issuedAt: `2026-12-24T${at}:00.000Z` });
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
  // The paper with the new number may be with the customer (Dev Hub, Dec 24).
  ['an older copy won over the new number: the new number stands on it, nothing to check', job(N10, by('pc-a', '09:00')), job(N12, { ...by('pc-a', '09:00'), renumberedFrom: N10 }), 'held'],
  ['the same, seen from the computer that gave the new number', job(N12, { ...by('pc-a', '09:00'), renumberedFrom: N10 }), job(N10, by('pc-a', '09:00'))],
  ['the same, and the new number went to the accounts', job(N12, { ...by('pc-a', '09:00'), renumberedFrom: N10, ...ACC }), job(N10, by('pc-a', '09:00'))],
  ['the same without a time', job(N12, { renumberedFrom: N10 }), job(N10)],
  ['a new number twice, and the copy from before both won: the last one stands, the first written down', job(N12, { ...by('pc-a', '09:00'), renumberedFrom: N11 }), job(N10, by('pc-a', '09:00'))],
  ['a job whose number is its job number: both change together', job(N12, { ...by('pc-a', '09:00'), jobNumber: N12, renumberedFrom: N10 }), job(N10, { ...by('pc-a', '09:00'), jobNumber: N10 })],
  ['each says it is the other one renumbered: the copy the merge kept stands', job(N12, { ...by('pc-a', '09:00'), renumberedFrom: N10 }), job(N10, { ...by('pc-a', '09:00'), renumberedFrom: N12 })],
  ['the new number was undone: the old one stands, and a copy with the new one doesn\'t bring it back', job(N10, { ...by('pc-a', '09:00'), voidedNumbers: [{ number: N12, reason: 'renumbered', ok: true }] }), job(N12, { ...by('pc-a', '09:00'), renumberedFrom: N10 })],
  ['given a new number here, and numbered on another computer too: the first given', job(N11, { ...by('pc-a', '09:00'), renumberedFrom: N10 }), job(N12, by('pc-b', '09:05'))],
  ['a new number on two computers from the same old one, no times: the edit stands, the other is told', job(N11, { renumberedFrom: N10 }), job(N12, { renumberedFrom: N10 })],
  ['voided before, and back again: it never stands', job(N10, { ...by('pc-b', '09:00'), voidedNumbers: [{ number: N11, reason: 'duplicate', ok: true }] }), job(N11, by('pc-a', '08:00'))],
  ['the same number on both: nothing to settle', job(N10, by('pc-a', '09:00')), job(N10, by('pc-a', '09:00'))],
  ['numbered on both, and the older copy is what the merge kept', job(N11, by('pc-a', '09:00')), job(N10, by('pc-b', '09:05')), 'held'],
  // The proof travels with the number (Fable F1): the used one is on the copy the merge did NOT keep.
  ['sent to the accounts, and the older copy: its number and the proof stand', job(N11, { ...by('pc-b', '09:05'), ...ACC }), job(N10, by('pc-a', '09:00'))],
  ['the same, the other way round', job(N10, by('pc-a', '09:00')), job(N11, { ...by('pc-b', '09:05'), ...ACC }), 'held'],
  ['accepted by ZATCA, and the older copy', job(N11, { ...by('pc-b', '09:05'), ...ZAT }), job(N10, by('pc-a', '09:00'))],
  ['a credit note, and the older copy', job(N11, { ...by('pc-b', '09:05'), creditNotes: [CN('CN1', '10:00')] }), job(N10, by('pc-a', '09:00'))],
  ['both sent to the accounts: the first given stands with its own proof, the other row says where it went', job(N11, { ...by('pc-b', '09:05'), ...ACC }), job(N10, { ...by('pc-a', '09:00'), accountingPushedAt: '2026-12-24T11:00:00.000Z' })],
  ['one at ZATCA, one at the accounts: the first given stands, the job is not sent again', job(N11, { ...by('pc-b', '09:05'), ...ACC }), job(N10, { ...by('pc-a', '09:00'), ...ZAT })],
  ['credit notes on both: joined, none lost, each says whose it is', job(N11, { ...by('pc-b', '09:05'), creditNotes: [CN('CN2', '10:00')] }), job(N10, { ...by('pc-a', '09:00'), creditNotes: [CN('CN1', '11:00')] })],
  ['a carried proof is not the standing number\'s: a third number that was used stands over it',
    job(N10, { ...by('pc-a', '09:00'), ...ACC, accountingPushedFor: N11, voidedNumbers: [{ number: N11, reason: 'duplicate', used: true, accounts: true }] }), job(N12, { ...by('pc-c', '09:10'), ...ZAT })],
  ['the same number, the copy edited since doesn\'t know it was sent', job(N10, { ...by('pc-a', '09:00'), ...ACC, ...ZAT }), job(N10, by('pc-a', '09:00'))],
  ['the same, and the copy that lost on rev is the one that was sent', job(N10, by('pc-a', '09:00')), job(N10, { ...by('pc-a', '09:00'), ...ACC }), 'held'],
];
const FIELDS = ['invoiceNumber', 'invoiceNum', 'jobNumber', 'renumberedFrom', 'numberedOnArrival', 'issuedAt', 'numberedBy', 'voidedNumbers',
  'accountingPushedAt', 'accountingPushedFor', 'zatcaSubmission', 'zatcaSubmittedFor', 'creditNotes'];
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
