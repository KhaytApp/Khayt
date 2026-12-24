'use strict';
/** The currency and rate a phone or an integration sends: what can't be read is noted on the job, never a lost order. */
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/lan-rest.js');
const V = require('./fixtures/wire-money-vectors.json');
const ctx = { nowMs: Date.parse('2026-12-24T09:00:30Z') };
const store = () => ({ settings: JSON.parse(JSON.stringify(V.settings)), printLog: [], clients: [{ id: 'C1', nameEn: 'Dollar Co', currency: 'USD' }] });

for (const c of V.cases) {
  test(c.why, () => assert.deepEqual(R.wireMoney(c.currency, c.fxRate, V.settings), c.want));
}

test('POST /api/orders with a currency nobody can read: saved in the shop\'s, and the notes say what was sent', () => {
  const r = R.orderCreate(store(), { project: 'Lamp', price: 100, currency: 'Riyal' }, ctx);
  assert.equal(r.status, 201);
  const job = r.store.printLog[0];
  assert.equal(job.price, 100);
  assert.equal(job.currency || 'SAR', 'SAR');
  assert.equal(job.internalNotes, 'Currency sent as "Riyal" could not be read. Taken as SAR.');
  assert.doesNotMatch(String(job.notes || ''), /Riyal/, 'not on the customer\'s papers');
  assert.equal(R.orderCreate(store(), { project: 'Lamp', price: 100, currency: 'SAR' }, ctx).store.printLog[0].internalNotes, '');
});

test('Import once: a wild rate gives way to the shop\'s; the phone\'s own notes stay above the line', () => {
  const r = R.orderImport(store(), { id: 'PH-1', project: 'Lamp', clientId: 'C1', price: 26.67, currency: 'USD', fxRate: 1e-7, internalNotes: 'gift' }, ctx);
  assert.equal(r.status, 201);
  const job = r.store.printLog[0];
  assert.deepEqual([job.price, job.currency, job.fxRate], [26.67, 'USD', 3.75]);
  assert.equal(job.internalNotes, 'gift\nExchange rate sent as "1e-7" was not used. The shop\'s rate is 3.75.');
  const bad = R.orderImport(store(), { id: 'PH-2', project: 'Lamp', price: 100, currency: '$$', fxRate: 3 }, ctx);
  assert.equal(bad.status, 201);
  assert.equal(bad.store.printLog[0].price, 100);
});
