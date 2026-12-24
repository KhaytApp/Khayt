#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for credit note numbers (lib/invoice-reversal.js allocateCreditNoteNumber,
 * creditNote's `number`, creditNoteNumber), for the Mac's port. A VAT compliance bug (Website lane
 * #16): every credit note on a job printed the same number, CN-<job id>. Each story runs steps on one
 * book and states what each number is FOR; the generator refuses a file where the rule says otherwise
 * and refuses any book in which two notes print the same number.
 *
 *   node scripts/write-credit-note-number-vectors.js          write test/fixtures/credit-note-number-vectors.json
 *   node scripts/write-credit-note-number-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
const R = require('../lib/invoice-reversal.js');
const D = require('../lib/invoice-document.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'credit-note-number-vectors.json');
const job = (id, over) => Object.assign({ id, price: 1000, paidAmount: 0, status: 'delivered', creditNotes: [] }, over || {});

const CASES = [
  { name: 'two credit notes on ONE job get two distinct, sequential numbers',
    settings: {}, book: [job('J1')],
    steps: [{ job: 'J1', amount: 100, year: 2026, for: 'CN-2026-0001' }, { job: 'J1', amount: 50, year: 2026, for: 'CN-2026-0002' }] },
  { name: 'notes on two jobs share one shop sequence',
    settings: {}, book: [job('J1'), job('J2')],
    steps: [{ job: 'J1', amount: 100, year: 2026, for: 'CN-2026-0001' }, { job: 'J2', amount: 100, year: 2026, for: 'CN-2026-0002' }] },
  { name: 'a number another computer already issued is never issued again (the counter reads the book)',
    settings: { cnNumYear: 2026, cnNumNext: 3 }, book: [job('J1', { creditNotes: [{ id: 'x', amount: 10, number: 'CN-2026-0007' }] }), job('J2')],
    steps: [{ job: 'J2', amount: 100, year: 2026, for: 'CN-2026-0008' }] },
  { name: 'the sequence starts again in January; the year keeps the numbers apart',
    settings: { cnNumYear: 2026, cnNumNext: 42 }, book: [job('J1', { creditNotes: [{ id: 'x', amount: 10, number: 'CN-2026-0041' }] })],
    steps: [{ job: 'J1', amount: 100, year: 2027, for: 'CN-2027-0001' }] },
  { name: 'an EXISTING note keeps the number it printed (CN-<job id>); the new one gets its own',
    settings: {}, book: [job('J1', { creditNotes: [{ id: 'old', amount: 100, reason: 'r', issuedAt: '2026-10-01T00:00:00.000Z' }] })],
    steps: [{ job: 'J1', amount: 50, year: 2026, for: 'CN-2026-0001' }], legacy: { job: 'J1', note: 0, for: 'CN-J1' } },
];

/**
 * TWO DEVICES OFFLINE (#3075 review): each allocates from the same book before the other's note
 * arrives, so both issue CN-2026-0001. duplicateNumbers finds them (kind credit_note); the owner's
 * "New number" renumbers only a note that never left the shop; a printed one is refused.
 */
function twoDevices() {
  const book = [job('J1'), job('J2')];
  const a = { cnNumYear: 2026, cnNumNext: 1 };
  const b = { cnNumYear: 2026, cnNumNext: 1 };
  const nA = R.allocateCreditNoteNumber(a, 2026, JSON.parse(JSON.stringify(book)));
  const nB = R.allocateCreditNoteNumber(b, 2026, JSON.parse(JSON.stringify(book)));
  if (nA !== 'CN-2026-0001' || nB !== 'CN-2026-0001') throw new Error('two devices: both should issue 0001 offline');
  R.creditNote(book[0], { amount: 100, reason: 'r', now: '2026-11-01T09:00:00.000Z', id: 'cn-a', number: nA });
  R.creditNote(book[1], { amount: 100, reason: 'r', now: '2026-11-01T09:05:00.000Z', id: 'cn-b', number: nB });
  book[0].creditNotes[0].printedAt = '2026-11-01T09:00:01.000Z';   // A printed its note at once
  const dups = D.duplicateNumbers(book, {}).filter((g) => g.kind === 'credit_note');
  if (dups.length !== 1 || dups[0].jobs.length !== 2) throw new Error('two devices: the shared number is not found');
  const printed = R.renumberCreditNote(book[0], 'cn-a', a, book);
  if (printed.ok || printed.refused !== 'out') throw new Error('two devices: a printed note must never be renumbered');
  const fixed = R.renumberCreditNote(book[1], 'cn-b', b, book);
  if (!fixed.ok || fixed.number !== 'CN-2026-0002') throw new Error('two devices: the unprinted note should take 0002, got ' + JSON.stringify(fixed));
  if (D.duplicateNumbers(book, {}).some((g) => g.kind === 'credit_note')) throw new Error('two devices: still a shared number');
  return {
    name: 'TWO DEVICES offline both issue CN-2026-0001; the shared number is found; the printed note is never renumbered; "New number" gives the unprinted one CN-2026-0002',
    issued: { deviceA: nA, deviceB: nB },
    found: dups.map((g) => ({ number: g.number, kind: g.kind, year: g.year, jobs: g.jobs.map((j) => ({ id: j.id, noteId: j.noteId, sent: j.sent })) })),
    renumberPrinted: printed,
    renumberUnprinted: fixed,
    printedAfter: book.map((o) => R.creditNoteNumber(o, o.creditNotes[0])),
  };
}

/**
 * NO NUMBER TO GIVE (Dev Hub, Dec 24 2026): a counter, or a number in the book, past 2^53 - 1 can't be counted on
 * from. allocateCreditNoteNumber answers null and changes nothing; a "New number" is refused (`counter`).
 */
const stuck = [
  { name: 'a counter of 1e300', settings: { cnNumYear: 2026, cnNumNext: 1e300 }, book: [job('J1')], for: null },
  { name: 'a counter as text, 1e300', settings: { cnNumYear: 2026, cnNumNext: '1e300' }, book: [job('J1')], for: null },
  { name: 'a counter of 2^53 - 1', settings: { cnNumYear: 2026, cnNumNext: 9007199254740991 }, book: [job('J1')], for: null },
  { name: 'one below it still counts', settings: { cnNumYear: 2026, cnNumNext: 9007199254740990 }, book: [job('J1')], for: 'CN-2026-9007199254740990' },
  { name: "last year's broken counter doesn't matter: this year starts at 1", settings: { cnNumYear: 2025, cnNumNext: 1e300 }, book: [job('J1')], for: 'CN-2026-0001' },
  { name: 'a number in the book that is too large', settings: { cnNumYear: 2026, cnNumNext: 3 }, book: [job('J1', { creditNotes: [{ id: 'x', amount: 10, number: 'CN-2026-9007199254740991' }] })], for: null },
  { name: 'a broken counter from last year stays as it is when the book refuses', settings: { cnNumYear: 2025, cnNumNext: 7 }, book: [job('J1', { creditNotes: [{ id: 'x', amount: 10, number: 'CN-2026-99999999999999999999' }] })], for: null },
  { name: 'a counter that is no number starts at 1', settings: { cnNumYear: 2026, cnNumNext: 'abc' }, book: [job('J1')], for: 'CN-2026-0001' },
  { name: 'a negative counter starts at 1', settings: { cnNumYear: 2026, cnNumNext: -5 }, book: [job('J1')], for: 'CN-2026-0001' },
].map((c) => {
  const settings = JSON.parse(JSON.stringify(c.settings));
  const number = R.allocateCreditNoteNumber(settings, 2026, c.book);
  if (number !== c.for) throw new Error(`${c.name}: ${number}, the case is for ${c.for}`);
  if (number === null && JSON.stringify(settings) !== JSON.stringify(c.settings)) throw new Error(`${c.name}: the settings changed`);
  return { name: c.name, settings: c.settings, book: c.book, year: 2026, number, settingsAfter: settings };
});

/**
 * WHAT A NOTE'S PAPER MAY SAY. The host asks for a number, then reads the note again from the book (`found`) and
 * prints paperNumber(order, found); null prints nothing. A carried note never prints as CN-<job id>.
 */
const paper = [
  { name: 'a carried note that was numbered', job: 'J1', found: { id: 'a', amount: 5, carried: true, number: 'CN-2026-0004' }, for: 'CN-2026-0004' },
  { name: 'a carried note whose numbering failed', job: 'J1', found: { id: 'a', amount: 5, carried: true }, for: null },
  { name: 'a carried note with an empty number', job: 'J1', found: { id: 'a', amount: 5, carried: true, number: '' }, for: null },
  { name: 'the numbering failed here, but another computer had numbered it: its number', job: 'J1', found: { id: 'a', amount: 5, carried: true, number: 'CN-2026-0009', printedAt: '2026-12-24T10:00:00.000Z' }, for: 'CN-2026-0009' },
  { name: 'a note from before notes were numbered', job: 'J1', found: { id: 'a', amount: 5 }, for: 'CN-J1' },
  { name: 'the note is no longer on the job', job: 'J1', found: null, for: null },
].map((c) => {
  const number = R.paperNumber({ id: c.job }, c.found);
  if (number !== c.for) throw new Error(`${c.name}: ${number}, the case is for ${c.for}`);
  return { name: c.name, job: c.job, found: c.found, number };
});

function build() {
  const vectors = CASES.map((c) => {
    const settings = JSON.parse(JSON.stringify(c.settings));
    const book = JSON.parse(JSON.stringify(c.book));
    const steps = c.steps.map((st, i) => {
      const o = book.find((j) => j.id === st.job);
      const number = R.allocateCreditNoteNumber(settings, st.year, book);
      if (number !== st.for) throw new Error(`${c.name}: step ${i} numbered ${number}, the case is for ${st.for}`);
      const r = R.creditNote(o, { amount: st.amount, reason: 'r', now: `${st.year}-11-0${i + 1}T09:00:00.000Z`, id: `cn-${i}`, number });
      if (!r.ok) throw new Error(`${c.name}: step ${i} refused`);
      return { job: st.job, amount: st.amount, year: st.year, number, printed: R.creditNoteNumber(o, r.note), settingsAfter: { cnNumYear: settings.cnNumYear, cnNumNext: settings.cnNumNext } };
    });
    const printed = [];
    for (const o of book) for (const n of o.creditNotes || []) printed.push(R.creditNoteNumber(o, n));
    if (new Set(printed).size !== printed.length) throw new Error(`${c.name}: two notes print one number: ${printed.join(', ')}`);
    const out = { name: c.name, settings: c.settings, book: c.book, steps, printedAfter: printed };
    if (c.legacy) {
      const o = book.find((j) => j.id === c.legacy.job);
      const got = R.creditNoteNumber(o, o.creditNotes[c.legacy.note]);
      if (got !== c.legacy.for) throw new Error(`${c.name}: the old note prints ${got}, the case is for ${c.legacy.for}`);
      out.legacy = { job: c.legacy.job, note: c.legacy.note, printed: got };
    }
    return out;
  });
  return {
    about: 'Credit note numbers (lib/invoice-reversal.js): allocateCreditNoteNumber(settings, year, book) -> CN-{year}-{seq4}, '
      + 'mutating settings.cnNumYear / cnNumNext; the counter moves past every CN-{year}-NNNN already in the book and starts again in January. '
      + 'creditNote(order, { number }) keeps it on the note; creditNoteNumber(order, note) prints note.number, or CN-<job id> for a note without one. '
      + 'twoDevices: lib/invoice-document.js duplicateNumbers finds a shared credit-note number (kind credit_note, per note: id, noteId, sent = printed or sent); '
      + 'renumberCreditNote(order, noteId, settings, book) refuses a printed or sent note (refused: out) and gives an unprinted one the next number of its own year. '
      + 'stuck: a counter or a number in the book of 2^53 - 1 or more gives no number (null) and changes nothing; renumberCreditNote then refuses with counter. '
      + 'paper: what a note read again from the book may print (paperNumber); null = print nothing and say why. '
      + 'Written by scripts/write-credit-note-number-vectors.js; do not edit by hand.',
    vectors,
    twoDevices: twoDevices(),
    stuck,
    paper,
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('credit-note-number-vectors.json is stale: run node scripts/write-credit-note-number-vectors.js'); process.exit(1); }
  console.log('credit-note-number vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + path.relative(process.cwd(), OUT));
}
