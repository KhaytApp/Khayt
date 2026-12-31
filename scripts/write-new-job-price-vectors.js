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
  ['nothing given, a 100% discount on a worked-out price: free on purpose', null, { price: 0, discountPct: 100, priceBeforeDiscount: 26, parts: [costed] }],
  ['the same with shipping: only the shipping is paid', null, { price: 20, shippingCost: 20, discountPct: 100, priceBeforeDiscount: 26, parts: [costed] }],
  ['a discount that rounds a small price to 0', null, { price: 0, discountPct: 99.9, priceBeforeDiscount: 1, parts: [costed] }],
  ['a 100% discount, but a part without a cost: named', null, { price: 0, discountPct: 100, priceBeforeDiscount: 26, parts: [costed, lid] }],
  ['a 100% discount on nothing', null, { price: 0, discountPct: 100, priceBeforeDiscount: 0, parts: [] }],
  ['a 100% discount, the price before it not kept', null, { price: 0, discountPct: 100, priceBeforeDiscount: null, parts: [costed] }],
  ['a price before a discount that is gone says nothing', null, { price: 0, discountPct: 0, priceBeforeDiscount: 26, parts: [costed] }],
];
// What was sent as `price`, and the number it means (null = none; POST /api/orders refuses one below 0 or above ten billion,
// an import takes it as none).
const SENT = [null, 0, 40, 12.5, -5, '0', '40', ' 40 ', '12.5', '1e3', '-5', '', ' ', 'abc', '40 SAR', '0x10', '1,5', 'Infinity', false, true, [], [40], {}, 1e10, 10000000001, 1e308, '1e999'];
const REST = require('../lib/lan-rest.js');
const BUS = require('../lib/webhook-bus.js');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'working-week', 'content-languages', 'order-new', 'order-edit']) require('../lib/' + f + '.js');
/** What each road makes of it: 'refused', or the saved price and whether it is still to be set. */
const road = (r) => (r.status === 201 ? { price: r.store.printLog[0].price, priceToSet: r.store.printLog[0].priceToSet === true } : { refused: r.body.code });
const book = () => ({ settings: { currency: 'SAR' }, printLog: [], clients: [] });
const at = { nowMs: Date.parse('2026-12-24T09:00:30Z'), tokens: {} };
const posted = (price) => road(REST.orderCreate(book(), { project: 'Lamp', price }, at));
const imported = (price) => road(REST.orderImport(book(), { id: 'aaaa1111-2222-3333-4444-555555555555', project: 'Lamp', status: 'pending', price }, at));
// A phone's whole job without a price, with parts and a discount: lib/lan-rest.js orderImport.
const priced = { name: 'Lamp', material: 'PLA', printWeight: 50, printTime: 3, spoolCost: 80, spoolWeight: 1000, qty: 1, wearRate: 1, laborRate: 20, prepTime: 1 };
const atNothing = { name: 'Test piece', printTime: 1, wearRate: 0, powerDraw: 0, elecRate: 0, prepTime: 0, postTime: 0, laborRate: 0, failureRate: 0, qty: 1 };
const phoneJob = (more) => ({ id: 'aaaa1111-2222-3333-4444-555555555555', project: 'Lamp', status: 'pending', ...more });
const DISCOUNTED = [
  ['no discount', phoneJob({ parts: [priced] })],
  ['50% off', phoneJob({ parts: [priced], discountPct: 50 })],
  ['100% off', phoneJob({ parts: [priced], discountPct: 100 })],
  ['100% off, shipping stays', phoneJob({ parts: [priced], discountPct: 100, shippingCost: 20 })],
  ['100% off, a part without a cost', phoneJob({ parts: [priced, lid], discountPct: 100 })],
  ['100% off nothing', phoneJob({ discountPct: 100 })],
  // The price before the discount is this computer's own: one that was sent is never read.
  ['100% off no parts, a price before the discount in the body', phoneJob({ discountPct: 100, priceBeforeDiscount: 50 })],
  ['100% off an empty parts list, the same', phoneJob({ parts: [], discountPct: 100, priceBeforeDiscount: 50 })],
  ['100% off parts that come to 0, the same', phoneJob({ parts: [atNothing], discountPct: 100, priceBeforeDiscount: 50 })],
  ['100% off a part without a cost, the same', phoneJob({ parts: [lid], discountPct: 100, priceBeforeDiscount: 50 })],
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
  about: 'prices: what is sent as a new job\'s price: given = givenPrice(sent) of lib/part-from-print-file.js, posted = POST /api/orders, imported = a phone\'s job. discounted: a phone\'s job without a price that has a discount. webhook: the order_created body of lib/webhook-bus.js. jobs: leftUnpriced(given, order) of lib/part-from-print-file.js, null when the job has a price, else the parts without a cost. connectors: payloadFor of lib/plugin-payload.js for each trigger, null when it goes out, else the reason. Written by scripts/write-new-job-price-vectors.js; do not edit by hand.',
  prices: SENT.map((sent) => ({ sent, given: F.givenPrice(sent), posted: posted(sent), imported: imported(sent) })),
  discounted: DISCOUNTED.map(([why, sent]) => ({ why, sent, imported: road(REST.orderImport(book(), sent, at)) })),
  webhook: ORDERS.map(([why, order]) => ({ why, order, body: BUS.statusPayload('order_created', order) })),
  jobs: JOBS.map(([why, given, order]) => ({ why, given, order, unpriced: F.leftUnpriced(given, order) })),
  connectors: { manifest, settings, cases: ORDERS.map(([why, order]) => ({ why, order, triggers: TRIGGERS.map((trigger) => ({ trigger, refused: refused(order, trigger) })) })) },
};
if (require.main === module) fs.writeFileSync(path.join(__dirname, '../test/fixtures/new-job-price-vectors.json'), JSON.stringify(out, null, 1) + '\n');
module.exports = { out };
