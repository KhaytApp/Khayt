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
      + 'Written by scripts/write-credit-note-number-vectors.js; do not edit by hand.',
    vectors,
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
