'use strict';
/**
 * A part with nothing to price it from (lib/part-from-print-file.js, Dev Hub Dec 23):
 * the vectors the Mac and the phone run, and the rule where it is used:
 * Recalculate, Duplicate from a phone and from the desk, the storefront.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const LIB = path.join(__dirname, '..', 'lib');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'product-price', 'product-pricing', 'content-languages', 'product-images', 'product-specs', 'order-new', 'order-edit', 'record-duplicate']) require(path.join(LIB, f + '.js'));
const F = require('../lib/part-from-print-file.js');
const E = globalThis.KhaytOrderEdit;
const D = globalThis.KhaytRecordDuplicate;
const SC = require('../lib/storefront-catalog.js');
const REST = require('../lib/lan-rest.js');
const V = require('./fixtures/part-figures-vectors.json');
const clone = (v) => JSON.parse(JSON.stringify(v));

test('the shared vectors', () => {
  for (const c of V.parts) assert.equal(F.figures(c.part), c.figures, c.why);
  for (const c of V.jobs) {
    assert.deepEqual(clone(F.repriceRefusal(c.job)), c.refusal, c.why);
    assert.deepEqual(F.labourOnlyParts(c.job), c.labourOnly, c.why);
  }
  for (const c of V.copies) {
    const costed = c.job.parts.filter(Boolean).map((p, i) => ({ ...p, unitCost: c.fresh[i], baseCost: c.fresh[i] }));
    assert.deepEqual(clone(F.copyRefusal(c.job, costed)), c.refusal, c.why);
    const marked = F.copyMarked(c.job, costed);
    assert.deepEqual(marked.map((p) => p.uncosted === true), c.marked, c.why);
    marked.forEach((p, i) => (c.marked[i] ? assert.ok(!('baseCost' in p) && !('unitCost' in p), c.why) : assert.deepEqual(p, costed[i], c.why)));
  }
  for (const c of V.needed) assert.deepEqual(clone(F.priceNeeded(c.job)), c.needed, c.why);
  for (const c of V.products) {
    assert.equal(F.labourOnly(c.product), c.labourOnly, c.why);
    assert.deepEqual(F.missing(c.product.parts), c.missing, c.why);
  }
});

const settings = { currency: 'SAR', defaultMargin: 30 };
const ctx = (extra) => Object.assign({ now: Date.parse('2026-12-23T09:00:00Z'), id: 'e', priceId: 'p', priceSeenOk: true, settings, clients: [], consumables: [] }, extra || {});
const link = { id: 'p1', name: 'Lantern', printFileId: 'PF1', qty: 1 };

test('Recalculate keeps the price, writes nothing and names the parts; a costed job is still priced', () => {
  for (const c of V.jobs) {
    const job = Object.assign({ id: 'A', status: 'pending', price: 120 }, clone(c.job));
    const before = clone(job);
    const r = E.applyJobEdit(job, { reprice: {} }, ctx());
    if (!c.refusal) { assert.equal(r.ok, true, c.why); continue; }
    assert.equal(r.ok, false, c.why);
    assert.deepEqual([r.reason, r.step, r.parts], [c.refusal.reason, 'reprice', c.refusal.parts], c.why);
    assert.deepEqual(job, before, c.why);
  }
});

test('a part that never had a cost gets one when the shop edits it, and only then', () => {
  const job = { id: 'A', status: 'pending', price: 120, parts: [{ ...link, printWeight: 50, printTime: 3 }] };
  const sent = [{ ...job.parts[0], unitCost: 20, baseCost: 20 }];
  E.applyJobEdit(job, { parts: clone(sent) }, ctx());
  assert.equal(job.parts[0].baseCost, undefined, 'a host that re-costs every part it sends moves nothing');
  assert.equal(E.applyJobEdit(job, { parts: clone(sent) }, ctx({ costUncosted: true })).ok, true);
  assert.deepEqual([job.parts[0].baseCost, job.price], [20, 120], 'the price stays until Recalculate');
  assert.equal(E.applyJobEdit(job, { reprice: {} }, ctx()).ok, true);
  assert.equal(job.price, 26);
  // Neither figure: a new name does not bring the labour alone (74.25) in as its cost.
  const bare = { id: 'B', status: 'pending', price: 120, parts: [{ ...link }] };
  assert.equal(E.applyJobEdit(bare, { parts: [{ ...link, name: 'Lamp', unitCost: 74.25, baseCost: 74.25 }] }, ctx({ costUncosted: true })).ok, true);
  assert.deepEqual([bare.parts[0].name, bare.parts[0].baseCost, bare.price], ['Lamp', undefined, 120]);
  assert.equal(E.applyJobEdit(bare, { reprice: {} }, ctx()).reason, 'parts_uncosted');
  // A cost that was there stays the one it was taken at.
  E.applyJobEdit(job, { parts: [{ ...job.parts[0], unitCost: 99, baseCost: 99 }] }, ctx({ costUncosted: true }));
  assert.equal(job.parts[0].baseCost, 20);
});

test('Duplicate from a phone: refused with the names, nothing written', () => {
  const book = (parts) => ({ settings, printLog: [{ id: 'J1', status: 'pending', price: 120, project: 'Lamp', parts }], clients: [], machines: [], inventory: [], consumables: [] });
  const dup = Object.entries(REST).find(([k]) => /duplicate/i.test(k));
  assert.ok(dup, 'the route');
  const go = (parts) => dup[1](book(parts), 'J1', {}, { now: Date.parse('2026-12-23T09:00:00Z'), rand: 'aaaa', overheadPerHour: 0 });
  const no = go([link]);
  assert.deepEqual([no.status, no.body.code, no.body.parts, no.store], [409, 'parts_uncosted', ['Lantern'], undefined]);
  assert.equal(go([]).body.code, 'no_parts');
  // Sold at a cost, but no rate to cost the copy by: 120 became 17.
  const noRate = go([{ ...link, printWeight: 50, printTime: 3, baseCost: 20 }]);
  assert.deepEqual([noRate.status, noRate.body.parts, noRate.store], [409, ['Lantern'], undefined]);
  // A damaged entry is no part: not copied, and it does not shift the others' costs.
  const fine = { ...link, printWeight: 50, printTime: 3, spoolCost: 80, spoolWeight: 1000 };
  assert.deepEqual(go([null, { ...link, name: 'Lid' }, fine]).body.parts, ['Lid']);
  assert.equal(go([null, fine]).store.printLog[0].parts.length, 1);
  const yes = go([{ ...link, printWeight: 50, printTime: 3, spoolCost: 80, spoolWeight: 1000 }]);
  assert.equal(yes.status, 201, JSON.stringify(yes.body));
  assert.ok(yes.body.order.price > 0);
});

test('the storefront: a 0 nobody typed is not published, takes no slot and is named', () => {
  const p = (id, more) => ({ id, nameEn: id, ...more });
  const items = [p('zero', { price: 0 }), p('base zero', { basePrice: 0 }), p('text zero', { price: '0' }), p('typed zero', { price: 0, priceOverride: 0 }),
    p('store zero', { price: 0 }), p('none'), p('labour', { price: 111.38, parts: [link] }), p('labour, store price', { price: 111.38, parts: [link] }), p('fine', { price: 12 })];
  const s = { ...settings, storefront: { prices: { 'store zero': '0', 'labour, store price': '90' } } };
  const live = SC.build({ products: items, settings: s }).items.map((i) => [i.id, i.price]);
  assert.deepEqual(live, [['typed zero', '0'], ['store zero', '0'], ['none', undefined], ['labour', '111.38'], ['labour, store price', '90'], ['fine', '12']]);
  const rv = SC.review(items, s, 'en');
  assert.equal(rv.held, 3);
  const price = Object.fromEntries(rv.listings.map((l) => [l.id, l.issues.filter((i) => ['zero_unconfirmed', 'labour_only', 'no_price'].includes(i))]));
  assert.deepEqual(price, { zero: ['zero_unconfirmed'], 'base zero': ['zero_unconfirmed'], 'text zero': ['zero_unconfirmed'], 'typed zero': [], 'store zero': [],
    none: ['no_price'], labour: ['labour_only'], 'labour, store price': [], fine: [] });
  assert.equal(SC.publishedPrice(items[0], s), null, 'an order is not priced at it either');
  assert.equal(SC.publishedPrice(items[3], s), 0);
  const many = [...Array(3)].map((_, i) => p('z' + i, { price: 0 })).concat([...Array(60)].map((_, i) => p('n' + i, { price: 1 })));
  assert.equal(SC.build({ products: many, settings }).items.length, 60);
  assert.equal(SC.publishable(items, s, 'en', { includeHidden: true }).length, items.length, 'the dialog still lists them, so a price can be typed');
});

test('the desktop screens use the rule', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'renderer', f), 'utf8');
  const editor = read('inventory.js');
  const guard = editor.indexOf('KhaytPartFromPrintFile.labourOnly(draft)');
  assert.ok(guard > 0 && guard < editor.indexOf('window.hubAPI.saveProductImage(draft.id'), 'before a picture is written');
  for (const f of ['index.html', 'bedready.html']) assert.match(read(f), /lib\/part-from-print-file\.js/);
  assert.match(read('settings.js'), /store\.zero_out/);
  assert.match(read('job-sheet.js'), /labourOnlyParts/);
});

test('the job window: a new name gives an uncosted part no cost, a weight does', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'job-sheet.js'), 'utf8');
  const at = src.indexOf('    function takeRow() {');
  const run = (old, form) => {
    const els = {}; const q = (k) => (els[k] = els[k] || { value: '' });
    Object.assign(q('pName'), { value: form.name || old.name }); q('pGrams').value = String(form.grams || 0); q('pHours').value = '0'; q('pQty').value = String(form.qty || 1);
    const st = { parts: [old], editing: 0 };
    vm.runInNewContext(src.slice(at, src.indexOf('\n    }\n', at) + 6) + '\ntakeRow();', { st, q, global: globalThis, order: {}, lock: {}, num: Number, Math, Object, String,
      t: (k) => k, filamentFields: () => ({}), costedHere: (p) => ({ ...p, baseCost: 74.25 }), drawParts() {}, refresh() {} });
    return [st.parts[0].name, st.parts[0].baseCost, st.gaveCost === true];
  };
  assert.deepEqual(run(link, { name: 'Lamp' }), ['Lamp', undefined, false]);
  assert.deepEqual(run(link, { qty: 3 }), ['Lantern', undefined, false]);
  assert.deepEqual(run({ ...link, baseCost: 0 }, { qty: 3 }), ['Lantern', 0, false]);
  assert.deepEqual(run(link, { grams: 50 }), ['Lantern', 74.25, true]);
  assert.deepEqual(run({ ...link, printWeight: 50, baseCost: 20 }, { grams: 50, name: 'Lamp' }), ['Lamp', 20, false]);
});
