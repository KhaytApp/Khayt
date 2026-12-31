'use strict';
/**
 * A phone's job without a price and with a part no cost can be made of (Dev Hub, Dec 24): it comes in with
 * its price still to be set, never a 0 that reads as free, and nothing is sent for it until one is typed.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const LIB = path.join(__dirname, '..', 'lib');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'print-rates', 'calculator-cost', 'working-week', 'content-languages', 'order-new', 'order-edit', 'record-duplicate']) require(path.join(LIB, f + '.js'));
const F = require('../lib/part-from-print-file.js');
const REST = require('../lib/lan-rest.js');
const QP = require('../lib/lan-quote-page.js');
const E = globalThis.KhaytOrderEdit;
const clone = (v) => JSON.parse(JSON.stringify(v));
const settings = { currency: 'SAR', defaultMargin: 30 };
const now = Date.parse('2026-12-24T09:00:30Z');
const nowIso = new Date(now).toISOString();   // the quote's own day: by the real clock it has expired
const book = () => ({ settings: clone(settings), printLog: [], clients: [] });
const lid = { name: 'Lid', material: 'PLA', qty: 1 };
const imported = (extra) => REST.orderImport(book(), Object.assign({ id: 'aaaa1111-2222-3333-4444-555555555555', project: 'Lamp', status: 'quote', parts: [lid] }, extra), { nowMs: now });
const ctx = (extra) => Object.assign({ now, id: 'e', priceId: 'p', priceSeenOk: true, settings, clients: [], consumables: [] }, extra);

test('without a price it waits for one, and the answer names the part', () => {
  const r = imported({ shippingCost: 5 });
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.order.priceToSet, r.body.order.uncosted], [true, ['Lid']]);
  const o = r.store.printLog[0];
  assert.deepEqual([o.price, o.priceToSet, o.shippingCost], [0, true, 5]);
  assert.deepEqual(clone(F.priceNeeded(o)), { parts: ['Lid'] });
});

test('a price the phone sent stays, 0 included; so does a job every part of which has a price', () => {
  for (const [extra, price] of [[{ price: 80 }, 80], [{ price: 0 }, 0], [{ parts: [{ ...lid, agreedPrice: 30 }] }, 30]]) {
    const r = imported(extra), o = r.store.printLog[0];
    assert.equal(o.price, price);
    assert.ok(!('priceToSet' in o) && !('priceToSet' in r.body.order));
  }
});

test('typing a price sets it, 0 too; a note or a new part does not', () => {
  for (const price of [50, 0]) {
    const o = imported().store.printLog[0];
    const r = E.applyJobEdit(o, { price }, ctx());
    assert.deepEqual([r.ok, r.changed, o.price, 'priceToSet' in o, o.priceSource], [true, true, price, false, 'override']);
    assert.equal(F.priceNeeded(o), null);
    assert.equal(o.editHistory[o.editHistory.length - 1].fields.price.to, price);
  }
  const o = imported().store.printLog[0];
  E.applyJobEdit(o, { notes: 'call first' }, ctx());
  E.applyJobEdit(o, { price: '' }, ctx());
  assert.ok(F.priceNeeded(o));
});

test('figures added: still no price until Recalculate, which gives the one a new job would have', () => {
  const o = imported().store.printLog[0];
  assert.equal(E.applyJobEdit(o, { reprice: {} }, ctx()).ok, false, 'no cost yet');
  const parts = o.parts.map((p) => ({ ...p, printWeight: 50, printTime: 3, unitCost: 20, baseCost: 20 }));
  assert.equal(E.applyJobEdit(o, { parts }, ctx({ costUncosted: true })).ok, true);
  assert.equal(o.price, 0);
  assert.deepEqual(clone(F.priceNeeded(o)), { parts: [] });
  assert.equal(E.applyJobEdit(o, { reprice: {} }, ctx()).ok, true);
  assert.equal(o.price, 26);
  assert.equal(F.priceNeeded(o), null);
});

test('no quote link and no acceptance until the price is set', () => {
  const store = imported().store, id = store.printLog[0].id;
  const r = REST.orderQuoteUrl(store, id, 'http://x', { today: '2026-12-24' });
  assert.deepEqual([r.status, r.body.code, r.body.parts], [409, 'price_to_set', ['Lid']]);
  assert.equal(QP.applyQuoteApprovalToStore(clone(store), id, nowIso).error, 'cannot_approve');
  E.applyJobEdit(store.printLog[0], { price: 0 }, ctx());
  assert.equal(QP.applyQuoteApprovalToStore(store, id, nowIso).order.status, 'pending');
});

test('the desktop refuses and says why, before it writes or sends anything', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'renderer', f), 'utf8');
  const inv = read('invoicing.js');
  const said = [];
  const box = { KhaytPartFromPrintFile: F, toast: (m) => said.push(m), jobRef: () => 'J-1', t: (k, v) => k + JSON.stringify(v) };
  const at = inv.indexOf('function refuseWithoutPrice(');
  vm.runInNewContext(inv.slice(at, inv.indexOf('function stampIssuedInvoice(')) + '\nthis.f = refuseWithoutPrice;', box);
  const o = imported().store.printLog[0];
  assert.equal(box.f(o), true);
  assert.deepEqual(said, ['job.price_to_set{"project":"Lamp","parts":"Lid"}']);
  assert.equal(box.f(o, { quiet: true }), true);
  assert.equal(said.length, 1);
  assert.equal(box.f({ price: 0, parts: [lid] }), false);
  const body = (src, name) => { const i = src.indexOf('function ' + name + '('); assert.ok(i > 0, name); return src.slice(i, src.indexOf('\n}\n', i)); };
  const before = (src, name, later) => {
    const b = body(src, name), g = b.indexOf('refuseWithoutPrice(');
    assert.ok(g > 0 && (!later || g < b.indexOf(later)), name);
  };
  before(inv, 'renderInvoiceForOrder', 'refuseInvoiceWithoutNumber(');
  before(inv, 'generateMilestoneInvoice', 'issuedAt =');
  before(inv, 'sendQuoteFollowUp');
  const net = read('integrations.js');
  before(net, 'openBnplModal', 'checkoutArgs');
  before(net, 'publishOrderToCloudPortal');
  before(net, 'openQuoteApprovalLinkModal');
  before(read('app-exports.js'), 'exportQuoteApprovalPage');
  assert.match(read('operations-extras.js'), /selectQuotesDueForFollowUp\([^\n]*\n\s*\.filter\([^\n]*refuseWithoutPrice/, 'nor counted as followed up');
});

test('priceNeeded: the shared cases, among them a price 4.0.0-beta.49 worked out from the parts', () => {
  const cases = require('./fixtures/price-needed-vectors.json').needed;
  assert.equal(cases.length, 24);
  for (const c of cases) assert.deepEqual(F.priceNeeded(c.job), c.needed, c.why);
});

test('once such a price counts, a part added moves it again; a price still to be set stays where it is', () => {
  const E = globalThis.KhaytOrderEdit || require('../lib/order-edit.js');
  const part = { id: 'p1', name: 'Shade', qty: 1, printTime: 2, printWeight: 50, baseCost: 40 };
  const lamp = { name: 'Base', qty: 1, printTime: 1, printWeight: 20, baseCost: 15 };
  const job = (x) => ({ id: 'J1', status: 'pending', project: 'Lamp', price: 40, priceToSet: true, paidAmount: 0, parts: [part], ...x });
  const ctx = { settings: { currency: 'SAR', defaultMargin: 0 }, clients: [], id: 'e2', priceId: 'e3', ids: [] };
  const old = job({ editHistory: [{ id: 'e1', fields: { parts: { from: 'a', to: 'b' }, price: { from: 0, to: 40 } } }] });
  E.applyParts(old, [part, lamp], ctx);
  const plain = job({ priceToSet: undefined });
  E.applyParts(plain, [part, lamp], ctx);
  assert.notEqual(plain.price, 40);
  assert.equal(old.price, plain.price);
  const open = job({ price: 0 });
  E.applyParts(open, [part, lamp], ctx);
  assert.equal(open.price, 0);
  assert.deepEqual(F.priceNeeded(open), { parts: [] });
});
