'use strict';
/**
 * A QC reprint made on the PHONE (`KhaytReprint.create` with `ctx.offline`).
 *
 * The phone never writes `settings` back (no outbox carries them), so a number
 * taken from its copy would be handed out again by the Mac, which owns the
 * counter: a duplicated TAX invoice number. Offline, a reprint takes no number
 * and moves no counter, exactly as every job the phone makes
 * (test/order-new-offline.test.js). And, as for every phone-made plain job, the
 * Mac does NOT number it later: its counter-free id is what its paper prints
 * (`invoiceNumberOwed` is false; it never began as a quote). Changing that is
 * a numbering decision for every phone-made job, not this one's.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../lib/pricing.js');
require('../lib/working-week.js');
require('../lib/calculator-cost.js');
const N = require('../lib/order-new.js');
const R = require('../lib/reprint.js');
const Doc = require('../lib/invoice-document.js');

const NOW = new Date('2026-12-16T10:00:00.000Z');
const SHOP = () => ({ invNumNext: 41, invNumYear: 2026, quoteNumNext: 7, quoteNumYear: 2026 });
const job = (over) => Object.assign({
  id: 'INV-2026-0040-k7qx', jobNumber: 'INV-2026-0040', invoiceNumber: 'INV-2026-0040', status: 'qc',
  project: 'Bracket', material: 'PLA', price: 100,
  parts: [{ id: 'p1', name: 'a', printWeight: 10, printTime: 1, qty: 1 }],
}, over || {});
const reprint = (original, settings, extra) => R.create(original.id, [original], Object.assign({
  settings, now: NOW, inventory: [], consumables: [], clients: [], reason: 'qc_fail', cost: 'shop', partIdBase: 'PRT-x',
  tokens: { tracking: new Uint8Array(16).fill(1), quoteApproval: new Uint8Array(16).fill(2), id: new Uint8Array([0xab, 0xcd]) },
}, extra || {}));

test('on the Mac a reprint takes the next number, as before', () => {
  const out = reprint(job(), SHOP());
  assert.equal(out.order.invoiceNumber, 'INV-2026-0041');
  assert.equal(out.settings.invNumNext, 42);
});

test('on the phone: no number, no counter moved, the phone\'s own id', () => {
  for (const original of [job(), job({ id: 'QUO-2026-0003-x1y2', jobNumber: 'QUO-2026-0003', quoteAcceptedAt: '2026-12-01' })]) {
    const settings = SHOP();
    const out = reprint(original, settings, { offline: true });
    assert.equal(out.order.id, `INV-2026-${NOW.getTime()}-abcd`);
    assert.ok(!('jobNumber' in out.order));
    assert.equal(out.order.invoiceNumber || out.order.invoiceNum || null, null);
    assert.deepEqual(out.settings, SHOP(), 'the phone writes no settings back, so none may move');
    assert.equal(out.order.reprintOf, original.id);
  }
});

test('the Mac numbers it never: owed nothing, and its paper prints its id, as every phone-made job', () => {
  const out = reprint(job(), SHOP(), { offline: true });
  const book = [out.order, job()];
  const s = SHOP();
  assert.equal(N.invoiceNumberOwed(out.order, s), false);
  assert.equal(N.ensureInvoiceNumber(out.order, s, 2026, book, []), null);
  assert.deepEqual(s, SHOP(), 'no number taken when its invoice is asked for');
  assert.equal(Doc.documentNumber(out.order, s), out.order.id);
});

test('two phones never print the same number: each id is its own (time and tag)', () => {
  const a = reprint(job(), SHOP(), { offline: true }).order.id;
  const b = R.create('INV-2026-0040-k7qx', [job()], {
    settings: SHOP(), now: NOW, inventory: [], consumables: [], clients: [], reason: 'qc_fail', cost: 'shop', partIdBase: 'PRT-y',
    tokens: { tracking: [9], quoteApproval: [9], id: [0x12, 0x34] }, offline: true,
  }).order.id;
  assert.notEqual(a, b);
  // And neither drags the Mac's counter: its next job is 0041, not a number in the trillions.
  const s = SHOP();
  const next = N.newOrder({ parts: [{ name: 'a', material: 'PLA', baseCost: 10, printTime: 1, qty: 1 }], project: 'n', margin: 0 },
    { settings: s, orders: [job(), { id: a }, { id: b }], now: NOW, tokens: { tracking: [1], quoteApproval: [2], id: [3, 4] } });
  assert.equal(next.invoiceNumber, 'INV-2026-0041');
});

test('without the flag, or with anything but true, the reprint is the Mac\'s, byte for byte', () => {
  // The id's tail is random on the Mac (four bytes it was not handed); everything else is fixed.
  const fixed = (out) => {
    const o = JSON.parse(JSON.stringify(out).split(out.order.id).join('NEW'));
    o.order.parts = o.order.parts.map(({ id, ...p }) => p);
    return o;
  };
  const plain = fixed(reprint(job(), SHOP()));
  for (const offline of [false, undefined, 'true', 1, null]) {
    assert.deepEqual(fixed(reprint(job(), SHOP(), { offline })), plain, String(offline));
  }
});
