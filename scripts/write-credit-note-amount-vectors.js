#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for the credit note's AMOUNT (lib/invoice-reversal.js creditNote, UI review Dec 13): an
 * amount is required. An empty, 0, negative or non-numeric amount issues nothing (`no_amount`, with the room
 * left to credit); crediting what is left is asked for by name (`full: true`); a typed amount is taken to the
 * cent and held to the room. It used to read an empty or 0 amount as the WHOLE invoice (`typed || room`).
 * This is the shared fixture. The Mac replays it through its engine crossing
 * (mac/KhaytCore/Tests/KhaytAppTests/CreditNoteAmountTests.swift); the iPhone has no reader yet. Their
 * sheets never send below 0.01.
 *
 *   node scripts/write-credit-note-amount-vectors.js          write test/fixtures/credit-note-amount-vectors.json
 *   node scripts/write-credit-note-amount-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
const R = require('../lib/invoice-reversal.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'credit-note-amount-vectors.json');

// Each case: the job (price, earlier notes), what the caller passes, and what the rule must answer.
// `amount` null means the field is left out of the call.
const CASES = [
  { name: 'empty text: nothing issued (it used to credit the whole invoice)', price: 200, amount: '', expect: { ok: false, error: 'no_amount', room: 200 } },
  { name: 'zero: nothing issued', price: 200, amount: 0, expect: { ok: false, error: 'no_amount', room: 200 } },
  { name: 'left out: nothing issued', price: 200, amount: null, expect: { ok: false, error: 'no_amount', room: 200 } },
  { name: 'negative: nothing issued (it used to issue a cent)', price: 200, amount: -5, expect: { ok: false, error: 'no_amount', room: 200 } },
  { name: 'under half a cent: nothing issued', price: 200, amount: 0.004, expect: { ok: false, error: 'no_amount', room: 200 } },
  { name: 'not a number: nothing issued', price: 200, amount: 'abc', expect: { ok: false, error: 'no_amount', room: 200 } },
  { name: 'half a cent rounds to a cent', price: 200, amount: 0.005, expect: { ok: true, amount: 0.01 } },
  { name: 'a typed amount, as typed', price: 200, amount: 60, expect: { ok: true, amount: 60 } },
  { name: 'a typed amount to the cent', price: 200, amount: 60.456, expect: { ok: true, amount: 60.46 } },
  { name: 'text that is a number', price: 200, amount: '25.5', expect: { ok: true, amount: 25.5 } },
  { name: 'above what is left: held to it', price: 200, earlier: [150], amount: 500, expect: { ok: true, amount: 50 } },
  { name: 'Credit in full, by name: what is left', price: 200, full: true, expect: { ok: true, amount: 200 } },
  { name: 'Credit in full after an earlier note: the rest', price: 200, earlier: [150], full: true, expect: { ok: true, amount: 50 } },
  { name: 'Credit in full wins over a stray amount', price: 200, amount: 0, full: true, expect: { ok: true, amount: 200 } },
  { name: '`full` must be true itself, not truthy', price: 200, amount: '', full: 'yes', expect: { ok: false, error: 'no_amount', room: 200 } },
  { name: 'nothing left: refused before the amount is read', price: 200, earlier: [200], amount: 10, expect: { ok: false, error: 'nothing_to_credit' } },
];

// `seenRoom`: what the sheet showed as left when it opened (#3317 review). Kept apart from CASES so a reader that
// cannot pass it (the Mac's crossing, today) replays `vectors` unchanged and adds `seenRoom` when it can.
const SEEN = [
  { name: 'seen and unchanged: in full issues what is left', price: 200, seenRoom: 200, full: true, expect: { ok: true, amount: 200 } },
  { name: 'seen and unchanged: a typed amount, as typed', price: 200, seenRoom: 200, amount: 60, expect: { ok: true, amount: 60 } },
  { name: 'credited meanwhile: in full is refused, with what is left now', price: 200, earlier: [50], seenRoom: 200, full: true, expect: { ok: false, error: 'changed', room: 150 } },
  { name: 'credited meanwhile: a typed amount above what is left is refused, not held to it', price: 200, earlier: [50], seenRoom: 200, amount: 180, expect: { ok: false, error: 'changed', room: 150 } },
  { name: 'credited meanwhile: a typed amount within what is left is refused too (any move, as the phone)', price: 200, earlier: [50], seenRoom: 200, amount: 100, expect: { ok: false, error: 'changed', room: 150 } },
  { name: 'the price went up meanwhile: refused, with the larger room', price: 250, seenRoom: 200, full: true, expect: { ok: false, error: 'changed', room: 250 } },
  { name: 'seen to the cent: under half a cent off is the same room', price: 200, seenRoom: 200.004, full: true, expect: { ok: true, amount: 200 } },
  { name: 'a cent off is a move', price: 200, seenRoom: 199.99, full: true, expect: { ok: false, error: 'changed', room: 200 } },
  { name: 'everything credited meanwhile: nothing to credit, before the seen room', price: 200, earlier: [200], seenRoom: 200, full: true, expect: { ok: false, error: 'nothing_to_credit' } },
  { name: 'seenRoom null is left out: the old reading', price: 200, earlier: [50], seenRoom: null, full: true, expect: { ok: true, amount: 150 } },
];

function run(c) {
  const order = { id: 'J', price: c.price, status: 'completed', date: '2026-12-01',
    creditNotes: (c.earlier || []).map((a, i) => ({ id: 'e' + i, amount: a })) };
  const opts = { now: '2026-12-13T09:00:00.000Z', id: 'CN-x', reason: 'r' };
  if (c.amount !== null && c.amount !== undefined) opts.amount = c.amount;
  if (c.full !== undefined) opts.full = c.full;
  if ('seenRoom' in c) opts.seenRoom = c.seenRoom;
  const out = R.creditNote(order, opts);
  const got = out.ok ? { ok: true, amount: out.note.amount } : out;
  if (JSON.stringify(got) !== JSON.stringify(c.expect)) throw new Error(c.name + ': ' + JSON.stringify(got));
  const v = { name: c.name, price: c.price, earlier: c.earlier || [] };
  if (c.amount !== null && c.amount !== undefined) v.amount = c.amount;
  if (c.full !== undefined) v.full = c.full;
  if ('seenRoom' in c) v.seenRoom = c.seenRoom;
  v.expect = c.expect;
  return v;
}

const text = JSON.stringify({
  about: 'lib/invoice-reversal.js creditNote(order { price, creditNotes: earlier amounts }, { amount?, full? }): '
    + 'ok + the note\'s amount, or the refusal exactly ({ ok: false, error: "no_amount", room } or { ok: false, error: '
    + '"nothing_to_credit" }). An amount is required: below 0.01 to the cent issues nothing; `full: true` credits what '
    + 'is left; a typed amount is held to it. A missing `amount` key means the caller left it out. '
    + '`seenRoom` holds the same calls with { seenRoom } (what the sheet showed as left): what is left now, to '
    + 'the cent, must be it, or { ok: false, error: "changed", room }; null is left out. '
    + 'Written by scripts/write-credit-note-amount-vectors.js.',
  vectors: CASES.map(run),
  seenRoom: SEEN.map(run),
}, null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/credit-note-amount-vectors.json is not what the rule says: run node scripts/write-credit-note-amount-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/credit-note-amount-vectors.json');
}
