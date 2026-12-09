'use strict';
// #3166 review: what a token may do to a quote, and what /approve records.
//  - A token cannot move a HELD quote (On hold, quote attached, no yes) on by PATCH.
//  - POST /api/orders/:id/approve records the customer's yes AND numbers the invoice inside the write.
//  - The phone rule and lib/order-new.js agree on what "still a quote" means.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const LR = require('../lib/lan-rest.js');
const D = require('../lib/device-roles.js');
const N = require('../lib/order-new.js');

const book = (job) => ({ settings: { currency: 'SAR', invoicePrefix: 'INV-', invNumNext: 7 },
  printLog: [Object.assign({ id: 'QUO-1', project: 'Lamp', price: 500, paidAmount: 0, date: '2026-12-01' }, job)], clients: [] });
const NOW = Date.UTC(2026, 11, 8, 12);

test('a token cannot move a held quote on by PATCH; the PIN or a phone can', () => {
  const held = { status: 'on_hold', hasQuote: true };
  for (const to of ['pending', 'completed', 'printing']) {
    const cur = book(held);
    const before = JSON.stringify(cur);
    const out = LR.orderPatch(cur, 'QUO-1', { status: to }, { nowMs: NOW, viaToken: true });
    assert.equal(out.status, 403, to);
    assert.deepEqual(out.body, { error: 'insufficient_scope', required: 'quotes:write' });
    assert.equal(JSON.stringify(cur), before, 'a refused move changed the book');
  }
  const ok = LR.orderPatch(book(held), 'QUO-1', { status: 'pending' }, { nowMs: NOW, viaToken: false });
  assert.notEqual(ok.status, 403);
});

test('a token may move a held job whose quote was accepted, or one that never had a quote', () => {
  for (const job of [{ status: 'on_hold', hasQuote: true, quoteAcceptedAt: '2026-12-01' }, { status: 'on_hold' }]) {
    const out = LR.orderPatch(book(Object.assign({ id: 'J1' }, job)), 'J1', { status: 'pending' }, { nowMs: NOW, viaToken: true });
    assert.notEqual(out.status, 403, JSON.stringify(job));
  }
});

test('/approve records the yes and numbers the invoice in the same write, once', () => {
  for (const job of [{ status: 'quote' }, { status: 'on_hold', hasQuote: true }]) {
    const cur = book(job);
    const out = LR.orderApprove(cur, 'QUO-1', { nowIso: '2026-12-08T12:00:00.000Z', nowMs: NOW });
    assert.equal(out.status, 200, JSON.stringify(job));
    const written = out.store.printLog.find((o) => o.id === 'QUO-1');
    assert.equal(written.status, 'pending');
    assert.ok(written.quoteAcceptedAt, 'quoteAcceptedAt');
    assert.ok(written.invoiceNumber && written.invoiceNum === written.invoiceNumber, 'numbered');
    assert.equal(out.body.order.invoiceNumber, written.invoiceNumber);
    assert.notDeepEqual(out.store.settings, cur.settings, 'the counter moved in the written book');
    assert.ok(Object.keys(out.emit.payload.settingsChanged).length > 0, 'the window is told the counter moved');
    assert.equal(cur.printLog[0].invoiceNumber, undefined, 'the book it was handed is not touched');
  }
});

test('/approve on a quote that already has a number keeps it and moves no counter', () => {
  const cur = book({ status: 'quote', invoiceNum: 'INV-0003', invoiceNumber: 'INV-0003' });
  const out = LR.orderApprove(cur, 'QUO-1', { nowIso: '2026-12-08T12:00:00.000Z', nowMs: NOW });
  assert.equal(out.status, 200);
  assert.equal(out.store.printLog[0].invoiceNumber, 'INV-0003');
  assert.deepEqual(out.emit.payload.settingsChanged, {});
});

test('the phone rule and order-new agree on what is still a quote', () => {
  const jobs = [
    { status: 'quote' }, { status: 'on_hold', hasQuote: true }, { status: 'on_hold', hasQuote: true, quoteAcceptedAt: 'x' },
    { status: 'on_hold', hasQuote: true, clientApprovedAt: 'x' }, { status: 'on_hold' }, { status: 'pending', hasQuote: true },
    { status: 'pending' }, { status: 'cancelled', hasQuote: true },
  ];
  for (const j of jobs) assert.equal(D.awaitingQuote(j), N.awaitingApproval(j), JSON.stringify(j));
});
