#!/usr/bin/env node
'use strict';
/**
 * test/fixtures/new-job-price-vectors.json: a job sent to the computer without a price (Dev Hub, Dec 24).
 * jobs: lib/part-from-print-file.js leftUnpriced(given, order). connectors: which triggers of a connector
 * are refused for a job whose price is still to be set (lib/plugin-payload.js payloadFor).
 */
const fs = require('node:fs');
const path = require('node:path');
const F = require('../lib/part-from-print-file.js');
const P = require('../lib/plugin-payload.js');

const costed = { name: 'Lamp', material: 'PLA', printWeight: 50, printTime: 3, baseCost: 20 };
const lid = { name: 'Lid', material: 'PLA', qty: 1 };
const JOBS = [
  ['nothing given, no parts', null, { price: 0, parts: [] }],
  ['the same without a parts list', null, { price: 0 }],
  ['a typed 0 is a price', 0, { price: 0, parts: [] }],
  ['a price', 80, { price: 80, parts: [] }],
  ['nothing given, a part without a cost: named', null, { price: 26, parts: [costed, lid] }],
  ['nothing given, every part costed', null, { price: 26, parts: [costed] }],
  ['nothing given, only shipping in it', null, { price: 20, shippingCost: 20, parts: [] }],
  ['nothing given, a part agreed at 0: free on purpose', null, { price: 0, parts: [{ ...lid, agreedPrice: 0 }] }],
  ['nothing given, a service at no cost', null, { price: 0, parts: [{ name: 'Gift', baseCost: 0 }] }],
];
const manifest = {
  id: 'com.example.pay', version: '1.0.0', domains: ['api.example.com'],
  actions: [
    { id: 'link', placement: 'order', url: 'https://api.example.com/pay', send: ['order.total'] },
    { id: 'due', placement: 'order', url: 'https://api.example.com/pay', body: { format: 'json-template', template: { cents: '{order.amountDueMinor}' } } },
    { id: 'open', placement: 'order', kind: 'open', url: 'https://api.example.com/p?a={order.amountDue}' },
    { id: 'ship', placement: 'order', url: 'https://api.example.com/ship', send: ['order.id'] },
  ],
  events: [
    { event: 'order.created', url: 'https://api.example.com/e', send: ['order.id', 'order.total'] },
    { event: 'order.completed', url: 'https://api.example.com/e', send: ['order.id'] },
  ],
};
const TRIGGERS = [...manifest.actions.map((a) => ({ action: a.id })), ...manifest.events.map((e) => ({ event: e.event }))];
const ORDERS = [
  ['still to be set', { id: 'J', price: 0, priceToSet: true, parts: [] }],
  ['free on purpose', { id: 'J', price: 0, parts: [] }],
  ['priced', { id: 'J', price: 80, priceSource: 'override', parts: [] }],
];
const settings = { currency: 'SAR' };
const refused = (order, trigger) => {
  const r = P.payloadFor(manifest, trigger, { order, settings, secrets: {}, nowMs: 0 });
  return r.ok ? null : r.error;
};
const out = {
  about: 'jobs: leftUnpriced(given, order) of lib/part-from-print-file.js, null when the job has a price, else the parts without a cost. connectors: payloadFor of lib/plugin-payload.js for each trigger, null when it goes out, else the reason. Written by scripts/write-new-job-price-vectors.js; do not edit by hand.',
  jobs: JOBS.map(([why, given, order]) => ({ why, given, order, unpriced: F.leftUnpriced(given, order) })),
  connectors: { manifest, settings, cases: ORDERS.map(([why, order]) => ({ why, order, triggers: TRIGGERS.map((trigger) => ({ trigger, refused: refused(order, trigger) })) })) },
};
if (require.main === module) fs.writeFileSync(path.join(__dirname, '../test/fixtures/new-job-price-vectors.json'), JSON.stringify(out, null, 1) + '\n');
module.exports = { out };
