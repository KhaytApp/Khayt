'use strict';
/** A job sent without a price waits for one, and no connector sends an amount for it (Dev Hub, Dec 24). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const LIB = path.join(__dirname, '..', 'lib');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'working-week', 'content-languages', 'order-new', 'order-edit', 'record-duplicate']) require(path.join(LIB, f + '.js'));
const F = require('../lib/part-from-print-file.js');
const REST = require('../lib/lan-rest.js');
const E = globalThis.KhaytOrderEdit, P = globalThis.KhaytOrderPayment;
const { out } = require('../scripts/write-new-job-price-vectors.js');
const clone = (v) => JSON.parse(JSON.stringify(v));
const now = Date.parse('2026-12-24T09:00:30Z');
const settings = { currency: 'SAR' };
const create = (body) => REST.orderCreate({ settings: clone(settings), printLog: [], clients: [] }, body, { nowMs: now, tokens: {} });

test('the shared cases are what the rule says today', () => {
  assert.deepEqual(clone(out), require('./fixtures/new-job-price-vectors.json'));
});

test('POST /api/orders without a price: marked, answered so, and settled by typing one, 0 too', () => {
  for (const body of [{ project: 'Lamp' }, { project: 'Lamp', price: null }, { project: 'Lamp', status: 'quote' }]) {
    const r = create(body), o = r.store.printLog[0];
    assert.equal(r.status, 201);
    assert.deepEqual([o.price, o.priceToSet, r.body.order.priceToSet, r.body.order.uncosted], [0, true, true, []]);
    assert.ok(F.priceNeeded(o));
    for (const price of [0, 40]) {
      const typed = clone(o);
      E.applyJobEdit(typed, { price }, { now, id: 'e', priceId: 'p', priceSeenOk: true, settings, clients: [], consumables: [] });
      assert.deepEqual([typed.price, F.priceNeeded(typed)], [price, null]);
    }
  }
});

test('a price that was sent stays as sent, 0 included, and says nothing new', () => {
  for (const price of [0, '0', 80]) {
    const r = create({ project: 'Lamp', price }), o = r.store.printLog[0];
    assert.equal(o.price, +price);
    assert.ok(!('priceToSet' in o) && !('priceToSet' in r.body.order) && !('uncosted' in r.body.order));
  }
});

test('POST /api/orders: a price below 0 or impossibly high is refused with its reason, and nothing is saved', () => {
  for (const price of [-5, '-5', 1e308, '1e999', 10000000001]) {
    const r = create({ project: 'Lamp', price });
    assert.deepEqual([r.status, r.body.code, r.store], [400, 'bad_price', undefined]);
    assert.ok(r.body.error);
  }
});

test('a phone\'s job whose discount takes the whole price is free on purpose, and its shipping is kept', () => {
  const part = { name: 'Lamp', material: 'PLA', printWeight: 50, printTime: 3, spoolCost: 80, spoolWeight: 1000, qty: 1, wearRate: 1, laborRate: 20, prepTime: 1 };
  const send = (more) => REST.orderImport({ settings: clone(settings), printLog: [], clients: [] },
    { id: 'aaaa1111-2222-3333-4444-555555555555', project: 'Lamp', status: 'pending', parts: [part], ...more }, { nowMs: now, tokens: {} });
  for (const [more, price] of [[{ discountPct: 100 }, 0], [{ discountPct: 100, shippingCost: 20 }, 20]]) {
    const r = send(more), o = r.store.printLog[0];
    assert.deepEqual([r.status, o.price, F.priceNeeded(o)], [201, price, null]);
    assert.ok(o.priceBeforeDiscount > 0);
    assert.ok(!('priceToSet' in o) && !('priceToSet' in r.body.order));
  }
  // The price before the discount is worked out here; one that was sent is never read, nor kept.
  for (const parts of [undefined, [], [{ name: 'Lid', qty: 1 }]]) {
    const o = send({ discountPct: 100, priceBeforeDiscount: 50, parts }).store.printLog[0];
    assert.ok(F.priceNeeded(o), 'still to be set');
    assert.notEqual(o.priceBeforeDiscount, 50);
  }
  // Without a cost for every part there was no price to discount: still to be set, and the part is named.
  const r = send({ discountPct: 100, parts: [part, { name: 'Lid', qty: 1 }] });
  assert.deepEqual(r.body.order.uncosted, ['Lid']);
  assert.ok(F.priceNeeded(r.store.printLog[0]));
});

test('money taken before there is a price never makes the job paid', () => {
  const c = { settings, clients: [], orders: [], today: '2026-12-24', now, refuseOverCap: true, askOverCap: true, overpaidWrites: true, opening: { paid: 0, kept: 0 } };
  const pay = { amount: 50, method: 'cash', paidAt: '2026-12-24', key: 'manual:1' };
  const o = create({ project: 'Lamp' }).store.printLog[0];
  assert.equal(P.recordPayment(o, pay, c).refused, 'over_owed');
  assert.deepEqual([o.paidAmount, P.statusOf(o, c)], [0, 'unpaid']);
  P.recordPayment(o, pay, { ...c, keepExcessAsOwedBack: true });
  assert.deepEqual([o.paymentStatus, P.overpaidIn(o)], ['unpaid', 50], 'kept as the customer\'s credit');
  E.applyJobEdit(o, { price: 200 }, { now, id: 'e', priceId: 'p', priceSeenOk: true, settings, clients: [], consumables: [] });
  assert.equal(P.statusOf(o, c), 'unpaid');
});

/** The window's own code for what the shop reads and what happens to an event. */
const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'plugins.js'), 'utf8');
const cut = (name) => { const m = new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm').exec(src); assert.ok(m, name); return m[0]; };

test('the button says the invoice\'s own sentence, and the event waits with Retry instead of being lost', async () => {
  const order = { id: 'J', project: 'Lamp', price: 0, priceToSet: true, parts: [] };
  const box = vm.createContext({
    printLog: [order], settings: { plugins: [], pluginOutbox: [{ delivery: 'd1' }] }, KhaytPartFromPrintFile: F, Date,
    t: (k) => k, priceNeededText: (o, n) => `${o.project}: no price (${n.parts.length})`, customerOfOrder: () => null,
    PluginHost: () => require('../lib/plugin-host.js'), PluginPayload: () => null, saveAll: () => { box.saved = true; }, clearPluginOutbox: () => { box.cleared = true; },
    window: { hubAPI: { pluginSend: async () => ({ ok: false, refused: 'price_to_set' }) } },
  });
  vm.runInContext(['pluginRefusalText', 'pluginFailedText', 'deliverPluginEventNow'].map(cut).join('\n'), box);
  assert.equal(box.pluginRefusalText({ manifest: {} }, 'price_to_set', order), 'Lamp: no price (0)');
  await box.deliverPluginEventNow({ delivery: 'd1', id: 'x', event: 'order.created', orderId: 'J', attempt: 1 });
  const [kept] = box.settings.pluginOutbox;
  assert.deepEqual([box.cleared, box.saved, kept.failed.message], [undefined, true, 'price_to_set']);
  assert.equal(box.pluginFailedText(kept), 'Lamp: no price (0)');
});
