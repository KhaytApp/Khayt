'use strict';
/** After a restore or an import, no invoice, quote or credit note number of the replaced book is given again. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./helpers/store-io-harness.js');
const { numbersOp } = require('../lib/main/invoice-numbers.js');

const Y = new Date().getFullYear();
const pad = (n) => String(n).padStart(4, '0');
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i + 1));
/** `own`: how far this computer's counters are; `top`: the highest number in the jobs (another computer gave the rest). */
const book = (own, top, zatca, over = {}) => ({
  version: 1,
  settings: { invNumNext: own + 1, invNumYear: Y, quoteNumNext: own + 1, quoteNumYear: Y, cnNumNext: own + 1, cnNumYear: Y,
    zatcaPhase2: { environment: 'sandbox', invoiceCounter: zatca, lastInvoiceHash: 'h' + zatca }, ...over },
  printLog: [
    ...range(top, (i) => ({ id: 'J' + i, status: 'completed', price: 10, invoiceNumber: `INV-${Y}-${pad(i)}`, creditNotes: [{ id: 'c' + i, number: `CN-${Y}-${pad(i)}`, amount: 1 }] })),
    ...range(top, (i) => ({ id: 'Q' + i, status: 'quote', price: 10, jobNumber: `QUO-${Y}-${pad(i)}` })),
  ],
});
async function after(now, back) {
  const io = harness();
  if (now) io.putOnDisk(now);
  const r = await io.restoreSnapshotToDisk(back);
  assert.equal(r.ok, true);
  const disk = io.readStoreDecryptedFromDisk();
  const next = (op) => { const x = numbersOp(disk, { op }).result; return x.number || x.seq; };
  return { next: [next('invoice'), next('quote'), next('creditNote')], z: disk.settings.zatcaPhase2 };
}
const at = (n) => [`INV-${Y}-${pad(n)}`, pad(n), `CN-${Y}-${pad(n)}`];

test('numbers this computer gave itself', async () => assert.deepEqual((await after(book(57, 57, 0), book(40, 40, 0))).next, at(58)));
test('numbers another computer gave: they are in the jobs, not in this counter', async () =>
  assert.deepEqual((await after(book(10, 57, 0), book(10, 40, 0))).next, at(58)));
test('the copy is further than the replaced book', async () => assert.deepEqual((await after(book(10, 20, 0), book(10, 40, 0))).next, at(41)));
test('onto a fresh install', async () => assert.deepEqual((await after(null, book(40, 40, 0))).next, at(41)));
test('a format without a year', async () => {
  const over = { invNumFormat: '{prefix}-{seq4}' };
  const now = book(10, 57, 0, over);
  for (const j of now.printLog) if (j.invoiceNumber) j.invoiceNumber = j.invoiceNumber.replace(`-${Y}`, '');
  assert.equal((await after(now, book(10, 40, 0, over))).next[0], 'INV-0058');
});
test("ZATCA's count and hash stay together, the higher count's", async () => {
  assert.deepEqual((await after(book(1, 1, 57), book(1, 1, 40))).z, { environment: 'sandbox', invoiceCounter: 57, lastInvoiceHash: 'h57' });
  assert.deepEqual((await after(book(1, 1, 40), book(1, 1, 57))).z, { environment: 'sandbox', invoiceCounter: 57, lastInvoiceHash: 'h57' });
});
