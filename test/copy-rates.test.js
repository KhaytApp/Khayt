'use strict';
/** A part saved without the shop's rates is not taken again at filament alone (lib/print-rates.js forCopy, Dec 24). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'content-languages', 'working-week', 'order-new', 'order-edit', 'part-from-print-file', 'record-duplicate', 'reprint', 'lan-rest']) require('../lib/' + f + '.js');
const G = globalThis;
const V = require('./fixtures/copy-rates-vectors.json');
const clone = (v) => JSON.parse(JSON.stringify(v));
const RATES = Object.keys(G.KhaytPrintRates.DEFAULTS);
const near = (a, b, why) => assert.ok(Math.abs(a - b) < 0.001, `${why}: ${a} is not ${b}`);
function same(part, want, why) {
  if (want.rates === null) assert.ok(RATES.every((k) => part[k] === undefined), why + ': no rates');
  else assert.deepEqual(Object.fromEntries(RATES.map((k) => [k, +part[k]])), want.rates, why);
}

test('a copy and a reprint, by the shared vectors; the old job is not touched', () => {
  for (const c of V.copies) {
    const book = { settings: clone(c.settings), inventory: clone(c.inventory || []), rates: c.rates, consumables: [], clients: [] };
    const order = clone(c.order);
    const copy = G.KhaytRecordDuplicate.jobInput(order, book);
    const again = G.KhaytReprint.input(order, book, 'x');
    assert.deepEqual(order, c.order, c.why);
    const refused = G.KhaytRecordDuplicate.refusal(order, copy);
    assert.deepEqual(refused ? refused.parts : [], c.want.uncosted, c.why);
    assert.deepEqual(again.uncosted, c.want.uncosted, c.why);
    c.want.parts.forEach((w, i) => {
      same(copy.parts[i], w, c.why); same(again.parts[i], w, c.why);
      if (w.baseCost === null) { assert.ok(!('baseCost' in again.parts[i]), c.why); return; }
      near(copy.parts[i].baseCost, w.baseCost, c.why); near(again.parts[i].baseCost, w.baseCost, c.why);
    });
  }
});

test('the new job keeps the rates, so a copy of the copy costs the same', () => {
  const c = V.copies[0], settings = clone(c.settings);
  const take = (o) => G.KhaytOrderNew.newOrder(G.KhaytRecordDuplicate.jobInput(o, { settings, inventory: [], consumables: [], clients: [] }),
    { settings, orders: [], clients: [], now: Date.parse('2026-12-24T09:00:30Z'), tokens: {} });
  const one = take(clone(c.order)), two = take(one);
  same(one.parts[0], c.want.parts[0], 'saved');
  assert.deepEqual([one.price, two.price], [105.58, 105.58]);
});

test('an import from a phone, by the shared vectors', () => {
  for (const c of V.imports) {
    const r = G.KhaytLanRest.orderImport({ settings: clone(c.settings), inventory: clone(c.inventory), printLog: [], clients: [] }, clone(c.order), { nowMs: Date.parse('2026-12-24T09:00:30Z') });
    if (c.want.refused) { assert.equal(r.body.code, c.want.refused, c.why); continue; }
    const o = r.store.printLog[0];
    near(o.price, c.want.price, c.why);
    assert.deepEqual(r.body.order.uncosted, c.want.priceToSet, c.why);
    if (c.want.unitCost) near(o.parts[0].unitCost, c.want.unitCost, c.why);
    c.want.parts.forEach((w, i) => {
      same(o.parts[i], w, c.why);
      if (w.baseCost === null) assert.ok(!('baseCost' in o.parts[i]), c.why); else near(o.parts[i].baseCost, w.baseCost, c.why);
    });
  }
});

test('the desktop\'s own reprint window fills them too', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'order-flows.js'), 'utf8');
  assert.match(src, /const copy = \{ \.\.\.KhaytPrintRates\.forCopy\(p, \{ settings, inventory, preset: newJobPresetRow\(\) \}\), id: uid\('PRT'\) \};/);
  for (const f of ['index.html', 'bedready.html']) assert.match(fs.readFileSync(path.join(__dirname, '..', 'renderer', f), 'utf8'), /lib\/print-rates\.js/);
});

test('a job made where nobody sees the cart says in its history which parts were costed at today\'s rates', () => {
  const now = Date.parse('2026-12-24T09:00:30Z'), said = (o) => (o.editHistory || []).filter((h) => h.fields.ratesFilled).map((h) => [h.at, h.fields.ratesFilled.to]);
  const again = (parts) => G.KhaytReprint.create('O', [{ ...clone(V.copies[0].order), parts }], { settings: clone(V.copies[0].settings), now, tokens: {}, inventory: [], consumables: [], clients: [], cost: 'billable' }).order;
  const bare = V.copies[0].order.parts[0], own = V.copies[1].order.parts[0];
  assert.deepEqual(said(again([bare, { ...own, id: 'PB', name: 'Lid' }])), [['2026-12-24T09:00:30.000Z', 'Lantern']]);
  assert.deepEqual(said(again([own])), []);
  const im = (c) => G.KhaytLanRest.orderImport({ settings: clone(c.settings), inventory: clone(c.inventory), printLog: [], clients: [] }, clone(c.order), { nowMs: now }).store.printLog[0];
  assert.deepEqual(said(im(V.imports[0])), [['2026-12-24T09:00:30.000Z', 'Lantern']]);
  assert.deepEqual(said(im(V.imports.find((c) => c.why.startsWith('the phone\'s own cost stays')))), [], 'the phone\'s own cost');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'order-flows.js'), 'utf8'), /k === 'ratesFilled'\s*\? [^\n]*js\.reprice_rates/);
});

test('a part that arrives without a name takes the job\'s: its line on the invoice is not blank', () => {
  const book = { settings: {}, inventory: [], printLog: [], clients: [] };
  const got = G.KhaytLanRest.orderImport(book, { id: 'N1', project: 'Planter', price: 35, parts: [{ qty: 1, material: 'PLA' }, { name: 'Lid', qty: 1 }] }, { nowMs: Date.parse('2026-12-24T09:00:30Z') });
  assert.deepEqual(got.store.printLog[0].parts.map((p) => p.name), ['Planter', 'Lid']);
});
