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
    assert.deepEqual(clone(F.copyRefusal(c.job, c.fresh.map((baseCost, i) => ({ ...c.job.parts[i], baseCost })))), c.refusal, c.why);
  }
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
  const yes = go([{ ...link, printWeight: 50, printTime: 3, spoolCost: 80, spoolWeight: 1000 }]);
  assert.equal(yes.status, 201, JSON.stringify(yes.body));
  assert.ok(yes.body.order.price > 0);
});

test('Duplicate on the desk: says why and leaves the cart alone', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'order-flows.js'), 'utf8');
  const at = src.indexOf('\nfunction duplicateOrder(');
  const said = [];
  const box = { KhaytRecordDuplicate: D, settings, inventory: [], consumables: [], clients: [], currentBuild: ['mine'],
    printLog: [{ id: 'J1', price: 120, parts: [link] }, { id: 'J2', price: 120, parts: [] }], t: (k, v) => k + (v ? ':' + v.parts : ''), toast: (m, kind) => said.push([m, kind]) };
  vm.createContext(box);
  vm.runInContext(src.slice(at + 1, src.indexOf('\n}\n', at) + 3) + '\nduplicateOrder("J1"); duplicateOrder("J2");', box);
  assert.deepEqual(said, [['oe.dup_uncosted:Lantern', 'error'], ['oe.dup_nothing', 'error']]);
  assert.deepEqual(box.currentBuild, ['mine']);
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
