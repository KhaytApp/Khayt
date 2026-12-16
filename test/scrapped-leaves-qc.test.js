'use strict';
/**
 * `scrapped` belongs to one visit to QC: lib/order-status.js apply() clears it
 * when a job leaves `qc` (test/fixtures/scrapped-leaves-qc-vectors.json). The
 * Mac moves jobs with the same synced apply(), so this holds both.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const OrderStatus = require('../lib/order-status.js');
const QcFailure = require('../lib/qc-failure.js');
const V = require(path.join(__dirname, 'fixtures', 'scrapped-leaves-qc-vectors.json'));

for (const c of V.cases) {
  test(c.name, () => {
    const order = JSON.parse(JSON.stringify(c.order));
    OrderStatus.apply(order, c.to, { now: Date.parse('2026-12-16T12:00:00Z'), inventory: [] });
    assert.equal(order.status, c.to);
    if (c.scrappedAfter === null) assert.ok(!('scrapped' in order), 'scrapped left on the job: ' + order.scrapped);
    else assert.equal(order.scrapped, c.scrappedAfter);
  });
}

test('the whole loop: scrapped in QC, reprinted, back in QC, and it can fail again', () => {
  const order = { id: 'J-1', status: 'qc', scrapped: true };
  assert.equal(QcFailure.check(order).refusal, 'scrapped');
  for (const to of ['pending', 'printing', 'post', 'qc']) OrderStatus.apply(order, to, { inventory: [] });
  assert.equal(order.status, 'qc');
  assert.deepEqual(QcFailure.check(order), { allowed: true });
});

test('the Mac runs this apply(): its synced copy carries the rule', () => {
  const fs = require('node:fs');
  const mac = fs.readFileSync(path.join(__dirname, '..', 'mac', 'KhaytCore', 'Sources', 'KhaytCore', 'JS', 'order-status.js'), 'utf8');
  assert.match(mac, /prevStatus === 'qc' && newStatus !== 'qc' && 'scrapped' in order/);
});
