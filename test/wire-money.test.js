'use strict';
/** The currency and rate a phone or an integration sends: what can't be read is noted on the job, never a lost order. */
const test = require('node:test');
const assert = require('node:assert/strict');
for (const f of ['tax', 'pricing', 'order-money', 'spool-edit', 'print-rates', 'calculator-cost', 'part-from-print-file', 'order-new', 'order-edit']) require(`../lib/${f}.js`);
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

test('a phone\'s job in another currency, sent without a price: its cost is converted at its own rate, or it waits for a price', () => {
  // (50 g at 80 per 1000 g + 3 h at 1 + 3 h at 0.1 kW and 0.5 + 0.2 h at 40) x 1.05 = 15.9075; at 30%: 20.68 SAR.
  const part = { id: 'a', name: 'Lamp', qty: 1, material: 'PLA', filamentId: 'S', printWeight: 50, printTime: 3, wearRate: 1, powerDraw: 100, elecRate: 0.5, prepTime: 0.1, postTime: 0.1, laborRate: 40, failureRate: 5 };
  const send = (record, cost = 80) => R.orderImport({ ...store(), machines: [], consumables: [], inventory: [{ id: 'S', material: 'PLA', cost, spoolWeight: 1000, weight: 300 }],
    settings: { ...store().settings, defaultMargin: 30 } }, { id: 'PH-3', project: 'Lamp', parts: [part], ...record }, ctx).store.printLog[0];
  const says = (o) => [o.price, o.currency, o.fxRate, o.priceToSet];
  assert.deepEqual(says(send({ currency: 'USD', fxRate: 3.7 })), [5.59, 'USD', 3.7, undefined]);
  assert.deepEqual(says(send({ currency: 'USD', fxRate: 3.7, clientId: 'C1' })), [5.59, 'USD', 3.7, undefined]);
  assert.deepEqual(says(send({ currency: 'USD', fxRate: 3.7 }, 0)), [0, 'USD', 3.7, true], 'its spool has no price');
  assert.deepEqual(says(send({ currency: 'GBP' })), [0, 'GBP', undefined, true], 'no rate anywhere: riyals are not pounds');
  assert.deepEqual(says(send({ currency: 'GBP', price: 12 })), [12, 'GBP', undefined, undefined], 'its own price stays');
});

test('POST /api/orders in another currency without a price: the internal notes keep the currency', () => {
  const notes = (body) => R.orderCreate(store(), { project: 'Lamp', ...body }, ctx).store.printLog[0].internalNotes;
  assert.equal(notes({ currency: 'USD' }), 'Sent in USD, without a price.');
  assert.equal(notes({ currency: 'USD', price: 0 }), '', 'a 0 is a price');
  assert.equal(notes({ currency: 'SAR' }), '');
  assert.equal(notes({}), '');
});
