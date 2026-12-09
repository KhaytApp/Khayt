'use strict';
// #3174: the job page lists the credit notes issued on a job with Print again / Send, AS ISSUED; a
// carried note (a split's share) is numbered once, at its first print or send, by main's one allocator.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'order-new', 'invoice-reversal']) require('../lib/' + f + '.js');
const { numbersOp } = require('../lib/main/invoice-numbers.js');

const YEAR = new Date().getFullYear();
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const book = () => ({
  settings: { cnNumNext: 7, cnNumYear: YEAR },
  printLog: [
    { id: 'A', status: 'completed', price: 100, creditNotes: [{ id: 'n1', amount: 20, carried: true }, { id: 'n2', amount: 5, number: `CN-${YEAR}-0003` }] },
    { id: 'B', status: 'completed', price: 50, creditNotes: [{ id: 'old', amount: 10 }] },
  ],
});

test('ensureCreditNote numbers a carried note once, on disk, from the shop\'s one sequence', () => {
  const b = book();
  const first = numbersOp(b, { op: 'ensureCreditNote', orderId: 'A', noteId: 'n1' });
  assert.equal(first.result.ok, true);
  assert.equal(first.result.number, `CN-${YEAR}-0007`);
  assert.equal(first.book.printLog[0].creditNotes[0].number, `CN-${YEAR}-0007`, 'written in main\'s write');
  assert.equal(first.book.settings.cnNumNext, 8);
  const again = numbersOp(first.book, { op: 'ensureCreditNote', orderId: 'A', noteId: 'n1' });
  assert.equal(again.result.number, `CN-${YEAR}-0007`, 'asked twice: the same number');
  assert.equal(again.book, first.book, 'nothing written the second time');
  assert.equal(again.book.settings.cnNumNext, 8);
});

test('ensureCreditNote leaves a numbered note and an old un-carried note as they are', () => {
  const b = book();
  const numbered = numbersOp(b, { op: 'ensureCreditNote', orderId: 'A', noteId: 'n2' });
  assert.equal(numbered.result.number, `CN-${YEAR}-0003`);
  assert.equal(numbered.book, b);
  const old = numbersOp(b, { op: 'ensureCreditNote', orderId: 'B', noteId: 'old' });
  assert.equal(old.result.number, 'CN-B', 'an old note prints CN-<job>, as its paper always said');
  assert.equal(old.book, b);
  assert.equal(numbersOp(b, { op: 'ensureCreditNote', orderId: 'Z', noteId: 'n1' }).result.error, 'not_found');
  assert.equal(numbersOp(b, { op: 'ensureCreditNote', orderId: 'A', noteId: 'zz' }).result.error, 'no_note');
});

test('the job page lists the notes with Print again / Send, wired to the paper as issued (source)', () => {
  const jp = read('renderer/job-page.js');
  assert.match(jp, /data-jp="cn-print" data-note=/);
  assert.match(jp, /data-jp="cn-send" data-note=/);
  assert.match(jp, /b\.dataset\.jp === 'cn-print'\) \{ reprintCreditNote\(openId, b\.dataset\.note\)/);
  assert.match(jp, /b\.dataset\.jp === 'cn-send'\) \{ sendCreditNote\(openId, b\.dataset\.note\)/);
  const inv = read('renderer/invoicing.js');
  assert.match(inv, /numbersFromMain\(\{ op: 'ensureCreditNote', orderId: order\.id, noteId: note\.id \}\)/);
  assert.match(inv, /issued: creditNoteIssuedNow\(order, S, R, linkedClient\), reprint: true/);
  // The first print and a reprint draw the same paper.
  assert.equal((inv.match(/await renderCreditNotePaper\(/g) || []).length, 2);
  assert.match(read('renderer/index.html'), /css\/credit-notes\.css/);
});
