#!/usr/bin/env node
'use strict';
/**
 * test/fixtures/credit-note-undone-vectors.json: A CREDIT NOTE TAKEN BACK STAYS TAKEN BACK (Dev Hub, Dec 25), for
 * the Mac's and the iPhone's ports. Undo moves the note from `creditNotes` to `creditNotesUndone`.
 *   undo     lib/order-new.js keepUndone(after, before, { now, currency }) → the job's `creditNotesUndone`
 *   merges   keepNumbers(log, [held], { incoming: [incoming] }), `log` holding the copy the merge kept (`stands`),
 *            → the fields of the job the credit touched; the other way round gives the same notes (checked here)
 *   numbers  lib/invoice-reversal.js allocateCreditNoteNumber({}, 2026, book) → the next number
 *
 *   node scripts/write-credit-note-undone-vectors.js          write the file
 *   node scripts/write-credit-note-undone-vectors.js --check  exit 1 if the file is not what the rule says
 * Every `for` below was written by hand first; the script refuses a rule that says otherwise.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
require('../lib/order-money.js'); require('../lib/tax.js');
const Pay = require('../lib/order-payment.js');
const R = require('../lib/invoice-reversal.js');
const N = require('../lib/order-new.js');
const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'credit-note-undone-vectors.json');
const clone = (v) => JSON.parse(JSON.stringify(v));

const AT = '2026-12-25T09:00:00.000Z', LATER = '2026-12-25T10:00:00.000Z';
const cn = (i, amount, x) => ({ id: `cn-${i}`, amount, reason: 'r', issuedAt: `2026-12-2${i}T08:00:00.000Z`, number: `CN-2026-000${i}`, ...x });
const un = (i, amount, x) => ({ id: `cn-${i}`, number: `CN-2026-000${i}`, amount, currency: 'SAR', at: AT, ...x });
const job = (x) => ({ id: 'INV-2026-0001', status: 'delivered', invoiceNumber: 'INV-2026-0001', invoiceNum: 'INV-2026-0001', price: 100, paidAmount: 0, currency: 'SAR', ...x });

const UNDO = [
  { name: 'the note goes to the second list', before: job({ creditNotes: [cn(1, 30)] }), after: job({ creditNotes: [] }), for: [un(1, 30)] },
  { name: 'only the one taken back', before: job({ creditNotes: [cn(1, 30), cn(2, 20)] }), after: job({ creditNotes: [cn(1, 30)] }), for: [un(2, 20)] },
  { name: 'a second undo keeps the first', before: job({ creditNotes: [cn(2, 20)], creditNotesUndone: [un(1, 30, { at: '2026-12-24T09:00:00.000Z' })] }), after: job({}),
    for: [un(1, 30, { at: '2026-12-24T09:00:00.000Z' }), un(2, 20)] },
  { name: 'the job has no currency of its own: the one the app gives', before: job({ currency: undefined, creditNotes: [cn(1, 30)] }), after: job({ currency: undefined }), currency: 'EUR', for: [un(1, 30, { currency: 'EUR' })] },
  { name: 'a carried note without a number', before: job({ creditNotes: [{ id: 'cn-1', amount: 30, carried: true }] }), after: job({}), for: [{ id: 'cn-1', amount: 30, currency: 'SAR', at: AT }] },
  { name: 'nothing taken back: nothing written', before: job({ creditNotes: [cn(1, 30)] }), after: job({ creditNotes: [cn(1, 30)] }), for: null },
];

// What the credit moved to owed back: paid 100 of 100, 30 credited, so 70 stays paid and 30 is owed back.
const moved = { paidAmount: 70, overpaid: { receipts: [{ key: 'credit:cn-1', at: '2026-12-21', amount: 30, method: 'cash' }], refunds: [] },
  paymentLog: [{ at: '2026-12-01', amount: 100, method: 'cash' }, { at: '2026-12-21', amount: -30, method: 'cash', why: 'credit_note' }] };
const FULL = '2026-12-21T08:00:00.000Z';
const MERGES = [
  { name: 'undone here, an older copy still has it: it stays undone', held: job({ creditNotes: [], creditNotesUndone: [un(1, 30)] }), incoming: job({ creditNotes: [cn(1, 30)] }), for: { notes: [], undone: ['cn-1'] } },
  { name: 'the same, and this copy is the one the merge kept', held: job({ creditNotes: [], creditNotesUndone: [un(1, 30)] }), incoming: job({ creditNotes: [cn(1, 30)] }), stands: 'held', for: { notes: [], undone: ['cn-1'] } },
  { name: 'undone on the other computer', held: job({ creditNotes: [cn(1, 30)] }), incoming: job({ creditNotes: [], creditNotesUndone: [un(1, 30)] }), for: { notes: [], undone: ['cn-1'] } },
  { name: 'a new note there, the old one undone here: both answers stand', held: job({ creditNotes: [], creditNotesUndone: [un(1, 30)] }), incoming: job({ creditNotes: [cn(1, 30), cn(2, 20)] }), for: { notes: ['cn-2'], undone: ['cn-1'] } },
  { name: 'one undone on each computer', held: job({ creditNotes: [cn(2, 20)], creditNotesUndone: [un(1, 30)] }), incoming: job({ creditNotes: [cn(1, 30)], creditNotesUndone: [un(2, 20, { at: LATER })] }), for: { notes: [], undone: ['cn-1', 'cn-2'] } },
  { name: 'undone on both, at different times: once, the first time', held: job({ creditNotesUndone: [un(1, 30, { at: LATER })] }), incoming: job({ creditNotesUndone: [un(1, 30)] }), for: { notes: null, undone: ['cn-1'] } },
  { name: 'the same number and amount under another id is another note (two computers offline)', held: job({ creditNotes: [], creditNotesUndone: [un(1, 30)] }), incoming: job({ creditNotes: [cn(1, 30, { id: 'cn-9' })] }), for: { notes: ['cn-9'], undone: ['cn-1'] } },
  { name: 'a copy whose note has no id: known by number and amount', held: job({ creditNotes: [], creditNotesUndone: [un(1, 30)] }), incoming: job({ creditNotes: [cn(1, 30, { id: undefined })] }), for: { notes: [], undone: ['cn-1'] } },
  { name: 'the same number, another amount: another note', held: job({ creditNotes: [], creditNotesUndone: [un(1, 30)] }), incoming: job({ creditNotes: [cn(1, 40, { id: undefined })] }), for: { notes: ['CN-2026-0001'], undone: ['cn-1'] } },
  { name: 'one note, its id known to one copy only: once, with its id', held: job({ creditNotes: [cn(1, 30)] }), incoming: job({ creditNotes: [cn(1, 30, { id: undefined })] }), for: { notes: ['cn-1'], undone: null } },
  { name: 'two notes alike without id or number on one copy stay two', held: job({ creditNotes: [{ amount: 10 }, { amount: 10 }] }), incoming: job({ creditNotes: [{ amount: 10 }, { amount: 10 }] }), for: { notes: [10, 10], undone: null } },
  { name: 'credited in full on the older copy: no longer', held: job({ creditNotes: [], creditNotesUndone: [un(1, 100)] }), incoming: job({ creditNotes: [cn(1, 100)], creditedAt: FULL, paidAtVoid: 100, paidAmount: 100 }), for: { notes: [], undone: ['cn-1'], creditedAt: null, paidAtVoid: null, paidAmount: 100 } },
  { name: 'credited in full by two notes, one of them undone', held: job({ creditNotes: [cn(1, 60)], creditNotesUndone: [un(2, 40)] }), incoming: job({ creditNotes: [cn(1, 60), cn(2, 40)], creditedAt: FULL }), for: { notes: ['cn-1'], undone: ['cn-2'], creditedAt: null } },
  { name: 'credited in full by another note: it stays so', held: job({ creditNotes: [], creditNotesUndone: [un(1, 30)] }), incoming: job({ creditNotes: [cn(2, 100)], creditedAt: FULL }), for: { notes: ['cn-2'], undone: ['cn-1'], creditedAt: FULL } },
  { name: 'the money the note moved to owed back is paid again', held: job({ paidAmount: 100, creditNotes: [], creditNotesUndone: [un(1, 30)] }), incoming: job({ ...moved, creditNotes: [cn(1, 30)] }), for: { notes: [], undone: ['cn-1'], paidAmount: 100, owedBack: 0 } },
  { name: 'some of it was refunded: that money has left, nothing is moved back', held: job({ paidAmount: 100, creditNotes: [], creditNotesUndone: [un(1, 30)] }),
    incoming: job({ ...moved, overpaid: { ...moved.overpaid, refunds: [{ key: 'r1', at: '2026-12-22', amount: 10 }] }, creditNotes: [cn(1, 30)] }), for: { notes: [], undone: ['cn-1'], paidAmount: 70, owedBack: 20 } },
  { name: 'a voided job stays voided', held: job({ creditNotes: [], creditNotesUndone: [un(1, 30)], voidedAt: AT }), incoming: job({ creditNotes: [cn(1, 30)], voidedAt: AT, paidAtVoid: 50 }), for: { notes: [], undone: ['cn-1'], paidAtVoid: 50 } },
  { name: 'a job never numbered (older, invoiced under its id)', held: job({ invoiceNumber: undefined, invoiceNum: undefined, creditNotes: [], creditNotesUndone: [un(1, 30)] }), incoming: job({ invoiceNumber: undefined, invoiceNum: undefined, creditNotes: [cn(1, 30)] }), for: { notes: [], undone: ['cn-1'] } },
];
// CREDITED IN FULL, AND MONEY MOVED BEFORE THE UNDO CAME (Dev Hub, Dec 25): live again, the invoice owes what the
// credit gave away. 100 paid by card on Dec 1, credited on Dec 21.
const LOG = [{ at: '2026-12-01', amount: 100, method: 'card' }];
const paid = (x) => job({ paidAmount: 100, paidAt: '2026-12-01', paymentMethod: 'card', paymentLog: LOG, paymentStatus: 'paid', ...x });
const credited = (x) => paid({ creditNotes: [cn(1, 100)], creditedAt: FULL, paidAtVoid: 100, paidAtVoidAt: '2026-12-01', ...x });
const refund = (amount, at = '2026-12-22') => ({ amount: 0, refunds: [{ amount, at, method: 'cash' }], refunded: amount });
const card = { giftCardCode: 'GC1', giftCardDiscount: 40, paidAmount: 60, paymentLog: [{ at: '2026-12-01', amount: 60, method: 'card' }] };
const cardBack = { ...card, paidAtVoid: 60, giftCardRestored: 40, giftCardRestoredAt: FULL, giftCardRestores: [{ at: FULL, amount: 40 }] };
const undoneJob = (x) => paid({ creditNotes: [], creditNotesUndone: [un(1, 100)], ...x });
const live = (x) => ({ notes: [], undone: ['cn-1'], creditedAt: null, paidAtVoid: null, ...x });
const LIVE = [
  { name: 'refunded in full: it owes all of it again', held: undoneJob(), incoming: credited({ paidAfterVoid: refund(100) }), for: live({ paidAmount: 0, owedBack: 0, owes: 100, status: 'unpaid' }) },
  { name: 'refunded in part: it owes that part again', held: undoneJob(), incoming: credited({ paidAfterVoid: refund(40) }), for: live({ paidAmount: 60, owedBack: 0, owes: 40, status: 'partial' }) },
  { name: 'the gift card got its part back: it keeps it, and the invoice owes it', held: undoneJob(card), incoming: credited(cardBack), for: live({ paidAmount: 60, owedBack: 0, owes: 40, giftCardDiscount: 0, status: 'partial' }) },
  { name: 'both: the card\'s part back and the money refunded', held: undoneJob(card), incoming: credited({ ...cardBack, paidAfterVoid: refund(60) }), for: live({ paidAmount: 0, owedBack: 0, owes: 100, giftCardDiscount: 0, status: 'unpaid' }) },
  { name: 'one of the cards was deleted, so only 10 of 40 went back', held: undoneJob(card), incoming: credited({ ...cardBack, giftCardRestored: 10, giftCardRestores: [{ at: FULL, amount: 10 }] }), for: live({ paidAmount: 60, owedBack: 0, owes: 10, giftCardDiscount: 30, status: 'partial' }) },
  { name: 'paid after the credit, on an unpaid invoice: it pays the invoice', held: undoneJob({ paidAmount: 0, paymentLog: [], paidAt: undefined, paymentStatus: 'unpaid' }),
    incoming: credited({ paidAmount: 100, paidAtVoid: undefined, paidAtVoidAt: undefined, paidAt: '2026-12-23', paymentLog: [], paidAfterVoid: { receipts: [{ at: '2026-12-23', amount: 100 }], amount: 100, at: '2026-12-23' } }), for: live({ paidAmount: 100, owedBack: 0, owes: 0, status: 'paid' }) },
  { name: 'paid again after the credit: that is owed back', held: undoneJob(), incoming: credited({ paidAmount: 150, paidAt: '2026-12-23', paidAfterVoid: { receipts: [{ at: '2026-12-23', amount: 50 }], amount: 50, at: '2026-12-23' } }), for: live({ paidAmount: 100, owedBack: 50, owes: 0, status: 'paid' }) },
  { name: 'a refund from an older version, without its day', held: undoneJob(), incoming: credited({ paidAfterVoid: { amount: 0, refunded: 30 } }), for: live({ paidAmount: 70, owedBack: 0, owes: 30, status: 'partial' }) },
  { name: 'credited in two notes, both undone, and refunded in full', held: paid({ creditNotes: [], creditNotesUndone: [un(1, 30), un(2, 70)] }),
    incoming: paid({ ...JSON.parse(JSON.stringify(moved).replace(/"cash"/g, '"card"')), creditNotes: [cn(1, 30), cn(2, 70)], creditedAt: FULL, paidAtVoid: 70, paidAtVoidAt: '2026-12-01', paidAfterVoid: refund(100) }), for: live({ undone: ['cn-1', 'cn-2'], paidAmount: 0, owedBack: 0, owes: 100, status: 'unpaid' }) },
  { name: 'the undone copy stands: the refund on the other one counts all the same', held: undoneJob(), incoming: credited({ paidAfterVoid: refund(100) }), stands: 'held', for: live({ paidAmount: 0, owedBack: 0, owes: 100, status: 'unpaid' }) },
  { name: 'the undone copy stands: so does the card\'s part', held: undoneJob(card), incoming: credited(cardBack), stands: 'held', for: live({ paidAmount: 60, owedBack: 0, owes: 40, giftCardDiscount: 0, status: 'partial' }) },
  { name: 'the same after the card\'s part was taken off here already: a refund made later still counts', held: undoneJob({ ...card, giftCardDiscount: 0, paymentStatus: 'partial' }), incoming: credited({ ...cardBack, paidAfterVoid: refund(60) }), stands: 'held', for: live({ paidAmount: 0, owedBack: 0, owes: 100, giftCardDiscount: 0, status: 'unpaid' }) },
  { name: 'the undone copy stands and its payments were changed since: its own money stays', held: undoneJob({ paidAmount: 80, paymentStatus: 'partial', paymentLog: [...LOG, { at: '2026-12-25', amount: -20, method: 'card' }] }), incoming: credited({ paidAfterVoid: refund(100) }), stands: 'held', for: live({ paidAmount: 80, owedBack: 0, owes: 20, status: 'partial' }) },
  { name: 'put back (Redo) as a new note: it stands, the undone one stays cancelled', held: undoneJob({ creditNotes: [cn(2, 100)], creditedAt: LATER, paidAtVoid: 100, paidAtVoidAt: '2026-12-01' }), incoming: undoneJob(), stands: 'held', for: { notes: ['cn-2'], undone: ['cn-1'], creditedAt: LATER, paidAmount: 100, status: 'voided' } },
  { name: 'put back under its old id and number: dropped, so Redo never does that', held: credited({ creditNotesUndone: [un(1, 100)] }), incoming: undoneJob(), stands: 'held', for: live({ paidAmount: 100, owes: 0, status: 'paid' }) },
];
MERGES.push(...LIVE);
const NUMBERS = [
  { name: 'an undone note\'s number is never given again', book: [job({ creditNotes: [cn(1, 30)], creditNotesUndone: [un(7, 20)] })], for: 'CN-2026-0008' },
  { name: 'the only note of the year, undone', book: [job({ creditNotesUndone: [un(1, 20)] })], for: 'CN-2026-0002' },
];
const FIELDS = ['creditNotes', 'creditNotesUndone', 'creditedAt', 'paidAtVoid', 'paidAtVoidAt', 'paidAfterVoid', 'paidAmount', 'paidAt', 'paymentStatus', 'overpaid', 'paymentLog',
  'giftCardDiscount', 'giftCardRestored', 'giftCardRestoredAt', 'giftCardRestores'];
const CTX = { settings: { currency: 'SAR', businessName: 'Shop' }, clients: [], orders: [] };
const owedBack = (o) => (o.overpaid ? o.overpaid.receipts.reduce((s, r) => s + r.amount, 0) - (o.overpaid.refunds || []).reduce((s, r) => s + r.amount, 0) : 0);

function build() {
  const undo = UNDO.map(({ for: want, ...c }) => {
    const got = N.keepUndone(clone(c.after), clone(c.before), { now: AT, currency: c.currency }).creditNotesUndone || null;
    assert.deepStrictEqual(got, want, c.name);
    return { ...clone(c), now: AT, want };
  });
  const merge = (kept, held, incoming) => { const log = [clone(kept)]; N.keepNumbers(log, [clone(held)], { incoming: [clone(incoming)] }); return clone(log[0]); };
  const who = (n) => n.id || n.number || n.amount;
  const merges = MERGES.map(({ for: want, stands = 'incoming', ...c }) => {
    const got = merge(stands === 'held' ? c.held : c.incoming, c.held, c.incoming);
    const said = { notes: got.creditNotes ? got.creditNotes.map(who) : null, undone: got.creditNotesUndone ? got.creditNotesUndone.map(who) : null };
    for (const k of ['creditedAt', 'paidAtVoid', 'paidAmount']) if (k in want) said[k] = got[k] === undefined ? null : got[k];
    if ('giftCardDiscount' in want) said.giftCardDiscount = got.giftCardDiscount;
    if ('status' in want) said.status = Pay.statusOf(got, CTX);
    if ('owes' in want) said.owes = Pay.manualCap(got, CTX).owedNow;
    if ('owedBack' in want) said.owedBack = owedBack(got);
    assert.deepStrictEqual(said, want, c.name);
    // Merged once more, with either copy, it doesn't move; and from the other side the notes are the same.
    for (const again of [c.held, c.incoming]) assert.deepStrictEqual(merge(got, got, again), got, c.name + ': again');
    const other = merge(stands === 'held' ? c.incoming : c.held, c.incoming, c.held);
    assert.deepStrictEqual([other.creditNotes || [], other.creditNotesUndone || []], [got.creditNotes || [], got.creditNotesUndone || []], c.name + ': from the other side');
    const out = {};
    for (const k of FIELDS) if (got[k] !== undefined) out[k] = got[k];
    return { ...clone(c), stands, want: out };
  });
  const numbers = NUMBERS.map(({ for: want, ...c }) => { assert.strictEqual(R.allocateCreditNoteNumber({}, 2026, clone(c.book)), want, c.name); return { ...c, year: 2026, want }; });
  return { about: 'A credit note taken back stays taken back. undo: lib/order-new.js keepUndone(after, before, { now, currency }).creditNotesUndone (null: not there). merges: keepNumbers with the copy that `stands` kept; `want` has the fields a credit touches, a missing one is not on the job; a job live again after a full credit owes what was refunded and what its gift card got back. numbers: lib/invoice-reversal.js allocateCreditNoteNumber. Written by scripts/write-credit-note-undone-vectors.js; do not edit by hand.', undo, merges, numbers };
}
const text = JSON.stringify(build(), null, 1) + '\n';
if (process.argv.includes('--check')) {
  if (!fs.existsSync(OUT) || fs.readFileSync(OUT, 'utf8') !== text) { console.error('credit-note-undone-vectors.json is stale: run node scripts/write-credit-note-undone-vectors.js'); process.exit(1); }
} else { fs.writeFileSync(OUT, text); console.log('wrote ' + path.relative(process.cwd(), OUT)); }
