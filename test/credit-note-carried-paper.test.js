'use strict';
/**
 * A CARRIED credit note prints with its own number or not at all, and a counter that can't be counted on from
 * gives no number (Dev Hub, Dec 24 2026). The window's own prepareCreditNotePaper, run on a small book.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'order-new']) require('../lib/' + f + '.js');
const R = require('../lib/invoice-reversal.js');
const D = require('../lib/invoice-document.js');
const { numbersOp } = require('../lib/main/invoice-numbers.js');
const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/invoicing.js'), 'utf8');
const fn = src.slice(src.indexOf('async function prepareCreditNotePaper'), src.indexOf('/** "Print again": the note as issued, on paper. */'));

function windowWith({ answer, main = true, settings = {} }) {
  const said = [], printed = [];
  const ctx = {
    printLog: [{ id: 'J1', price: 100, creditNotes: [{ id: 'n', amount: 5, carried: true }] }], clients: [], settings,
    Reversal: () => R, InvoiceDocument: () => D, KhaytTax: require('../lib/tax.js'), creditNoteDigits: () => 2,
    creditNoteIssuedNow: () => ({ clientName: 'A' }), hasMainNumbers: () => main, flushSave: async () => {}, saveAll: () => {},
    toast: (m) => said.push(m), t: (k) => k, Date, Error, Object, String,
    renderCreditNotePaper: async (order, note) => { printed.push(R.creditNoteNumber(order, note)); },
  };
  ctx.numbersFromMain = (req) => answer(ctx, req);
  vm.createContext(ctx);
  vm.runInContext(fn, ctx);
  return { ctx, said, printed, go: () => ctx.prepareCreditNotePaper('J1', 'n') };
}
const refused = (error) => { const e = new Error(error); e.result = { ok: false, error }; throw e; };

test('numbered: prints its number', async () => {
  const w = windowWith({ answer: async () => ({ number: 'CN-2026-0004', note: { id: 'n', amount: 5, carried: true, number: 'CN-2026-0004', issuedAt: 'x' } }) });
  const got = await w.go();
  assert.deepEqual(w.printed, ['CN-2026-0004']);
  assert.equal(got.note, w.ctx.printLog[0].creditNotes[0], 'the note of the book, so "printed" is written on it');
});

test('not numbered: nothing is printed, and the reason is said', async () => {
  for (const [error, key] of [['counter', 'cn.counter_stuck'], ['store_unreadable', 'cn.not_numbered']]) {
    const w = windowWith({ answer: async () => refused(error) });
    assert.equal(await w.go(), null);
    assert.deepEqual(w.printed, []);
    assert.deepEqual(w.said, [key]);
  }
});

test('not numbered here, but another computer had: a sync in the meantime brings the number, and that one prints', async () => {
  const w = windowWith({ answer: async (ctx) => {
    ctx.printLog = [{ id: 'J1', price: 100, creditNotes: [{ id: 'n', amount: 5, carried: true, number: 'CN-2026-0009', issuedAt: 'x' }] }];
    return refused('store_unreadable');
  } });
  await w.go();
  assert.deepEqual(w.printed, ['CN-2026-0009']);
  assert.deepEqual(w.said, []);
});

test('numbered here while a sync replaced the job: the number goes on the job the book holds now', async () => {
  const w = windowWith({ answer: async (ctx) => {
    ctx.printLog = [{ id: 'J1', price: 100, creditNotes: [{ id: 'n', amount: 5, carried: true }] }];
    return { number: 'CN-2026-0004', note: { id: 'n', amount: 5, carried: true, number: 'CN-2026-0004', issuedAt: 'x' } };
  } });
  await w.go();
  assert.equal(w.ctx.printLog[0].creditNotes[0].number, 'CN-2026-0004');
  assert.deepEqual(w.printed, ['CN-2026-0004']);
});

test('the note left the job meanwhile: nothing is printed', async () => {
  const w = windowWith({ answer: async (ctx) => { ctx.printLog = [{ id: 'J1', creditNotes: [] }]; return { number: 'CN-2026-0004' }; } });
  assert.equal(await w.go(), null);
  assert.deepEqual([w.printed, w.said], [[], ['cn.gone']]);
});

test('without main, a stuck counter prints nothing and freezes nothing', async () => {
  const w = windowWith({ main: false, settings: { cnNumYear: new Date().getFullYear(), cnNumNext: 1e300 } });
  assert.equal(await w.go(), null);
  assert.deepEqual([w.printed, w.said], [[], ['cn.counter_stuck']]);
  assert.deepEqual(JSON.parse(JSON.stringify(w.ctx.printLog[0].creditNotes[0])), { id: 'n', amount: 5, carried: true });
});

test('main refuses a stuck counter in all three operations and writes nothing', () => {
  const y = new Date().getFullYear();
  const book = { settings: { cnNumYear: y, cnNumNext: 1e300 }, printLog: [{ id: 'J1', price: 100, status: 'completed', creditNotes: [{ id: 'n', amount: 5, carried: true }, { id: 'm', amount: 1, number: `CN-${y}-0001` }] }] };
  const before = JSON.stringify(book);
  for (const req of [{ op: 'creditNote', orderId: 'J1' }, { op: 'ensureCreditNote', orderId: 'J1', noteId: 'n' }, { op: 'renumberCreditNote', order: book.printLog[0], noteId: 'm' }]) {
    const out = numbersOp(book, req);
    assert.deepEqual([out.result.ok, out.result.error, out.book === book], [false, 'counter', true], req.op);
  }
  assert.equal(JSON.stringify(book), before);
});

test('a note asked for with no number is refused, never written as CN-<job id>', () => {
  const order = { id: 'J1', price: 100, status: 'completed' };
  assert.deepEqual(R.creditNote(order, { amount: 5, now: '2026-12-25T10:00:00.000Z', id: 'x', number: null }), { ok: false, error: 'counter' });
  assert.equal(order.creditNotes, undefined);
});
