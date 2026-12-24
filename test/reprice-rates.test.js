'use strict';
/** Recalculate fills the shop's rates where a part was saved without them, and says so (Dev Hub, Dec 24). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'part-from-print-file', 'order-new', 'product-pricing', 'order-edit']) require('../lib/' + f + '.js');
const E = globalThis.KhaytOrderEdit, PR = globalThis.KhaytPrintRates;
const V = require('./fixtures/reprice-rates-vectors.json');
const clone = (v) => JSON.parse(JSON.stringify(v));
const run = (c, order, more) => E.applyJobEdit(order, { reprice: {} }, { now: Date.parse('2026-12-24T09:00:30Z'), id: 'e', priceId: 'p', clients: [], settings: clone(c.settings), ...(c.shelf ? { shelf: clone(c.shelf) } : {}), priceSeenOk: true, ...(c.products ? { products: clone(c.products) } : {}), ...more });

for (const c of V.cases) {
  test(c.why, () => {
    const order = clone(c.order), r = run(c, order);
    assert.equal(r.ok, true, r.reason);
    assert.ok(Math.abs(order.price - c.want.price) < 0.011, `${order.price} is not ${c.want.price}`);
    order.parts.forEach((p, i) => assert.ok(Math.abs(p.baseCost - c.want.costs[i]) < 0.001, `${p.name}: ${p.baseCost}`));
    assert.deepEqual(r.ratesFilled || null, c.want.filled);
    order.parts.forEach((p, i) => {
      if ((c.want.filled || []).includes(p.name)) assert.equal(PR.missing(p), false, 'the rates it was priced with are on the part');
      else assert.deepEqual(p, { ...clone(c.order).parts[i], ...(c.marked ? { orderLevelCosts: true } : {}) }, 'left as saved');
      if (c.marked) assert.equal(p.orderLevelCosts, true, 'every part, or none');
    });
    if (c.kept) assert.deepEqual(r.costKept, c.kept);
    assert.equal('priceToSet' in order, false);
    const again = run(c, order);
    assert.equal(again.ratesFilled, undefined, 'once saved, a second Recalculate fills nothing');
    assert.ok(Math.abs(order.price - c.want.price) < 0.011);
  });
}

for (const c of V.refused) test(`refused: ${c.why}`, () => {
  const order = clone(c.order), before = clone(order);
  const r = run({ settings: {}, shelf: { inventory: [], consumables: [] }, products: c.products }, order);
  assert.deepEqual([r.ok, r.reason, r.parts], [false, 'lines_unpriced', c.want]);
  assert.deepEqual(order, before, 'the mark and the price stay');
});

test('a copy costs the same before Recalculate and after it, labour once (58.01, was 74.39)', () => {
  require('../lib/record-duplicate.js');
  const c = V.cases.find((x) => x.marked);
  const copy = (o) => globalThis.KhaytRecordDuplicate.jobInput(clone(o), { settings: clone(c.settings), inventory: [], consumables: [], clients: [] }).parts.map((p) => +p.baseCost.toFixed(2));
  const order = clone(c.order), was = copy(order);
  assert.ok(run(c, order).ok);
  assert.deepEqual(copy(order), was);
});

test('a line the shop matched to a product is no longer the reason', () => {
  const J = require('../lib/store-order-job.js');
  const o = J.assignLine({ id: 'O', parts: [], storeLines: [{ name: 'Mystery', qty: 1, productId: null, unpriced: true }] }, 0, V.cases.find((x) => x.products).products[0], { settings: {}, inventory: [], consumables: [] });
  assert.equal('unpriced' in o.storeLines[0], false);
});

test('a refusal, or a question, writes nothing: the stored job keeps its bare parts', () => {
  const c = V.cases[0];
  for (const [set, more, reason] of [[{ status: 'quote', quoteSentAt: '2026-12-01' }, { priceSeenOk: false }, 'ask_price'], [{ voidedAt: '2026-12-02' }, {}, 'voided']]) {
    const order = Object.assign(clone(c.order), set), before = clone(order), r = run(c, order, more);
    assert.equal(r.reason, reason);
    assert.deepEqual(order, before);
  }
});

test('the job\'s components keep their frozen cost though the shelf is handed over', () => {
  const c = V.cases[0], order = Object.assign(clone(c.order), { components: [{ consumableId: 'K', qtyPerUnit: 1 }], componentsCost: 10 });
  assert.ok(run({ ...c, shelf: { inventory: [], consumables: [{ id: 'K', cost: 500 }] } }, order).ok);
  assert.ok(Math.abs(order.price - (c.want.costs[0] + 10) * 1.3) < 0.011, String(order.price));
});

test('the desktop\'s sheet hands its shelf and says which parts, in every language', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'job-sheet.js'), 'utf8');
  assert.match(src, /shelf: \{ inventory: list\('inventory'\), consumables: list\('consumables'\) \}/);
  assert.match(src, /say\('js\.reprice_rates', dry\.ratesFilled\) \+ say\('js\.reprice_kept', dry\.costKept\)/);
  assert.match(src, /products: list\('products'\)/);
  const dir = path.join(__dirname, '..', 'renderer', 'locales');
  for (const l of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) assert.match(fs.readFileSync(path.join(dir, l + '.js'), 'utf8'), /"js\.reprice_rates": ".*\{parts\}.*\n  "js\.reprice_kept": ".*\{parts\}.*\n  "js\.reprice_lines": "(?=.*\{price\}).*\{parts\}/, l);
});
