'use strict';
// An API token cannot move a job into or out of quote (#3154 review): the vectors the Mac replays.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const LR = require('../lib/lan-rest.js');
const fx = require('./fixtures/token-quote-move-vectors.json');

test('token quote moves: every vector', () => {
  assert.ok(fx.vectors.length >= 5);
  for (const v of fx.vectors) {
    const cur = { settings: { currency: 'SAR', invoicePrefix: 'INV-' },
      printLog: [Object.assign({ id: 'J1', project: 'Lamp', status: v.from, price: 500, paidAmount: 0, date: '2026-12-01' }, v.extra || {})], clients: [] };
    const before = JSON.stringify(cur);
    const out = LR.orderPatch(cur, 'J1', { status: v.to }, { nowMs: Date.UTC(2026, 11, 8, 12), viaToken: v.viaToken });
    assert.equal(out.status, v.status, v.name);
    if (v.status === 403) {
      assert.deepEqual(out.body, { error: 'insufficient_scope', required: 'quotes:write' }, v.name);
      assert.equal(JSON.stringify(cur), before, `${v.name}: a refused move changed the book`);
    }
  }
});

test('the body cannot claim to be a token or not one: only ctx.viaToken counts', () => {
  const cur = { settings: {}, printLog: [{ id: 'J1', status: 'quote', price: 1 }], clients: [] };
  const out = LR.orderPatch(cur, 'J1', { status: 'pending', viaToken: false }, { nowMs: 0, viaToken: true });
  assert.equal(out.status, 403);
});
