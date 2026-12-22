/**
 * A phone's purchase orders (Dec 2026), held to test/fixtures/po-phone-write-vectors.json:
 * what the iPhone sends when it raises, Receives or deletes an order passes POST /api/store/deltas'
 * screen whole (lib/lan-store-deltas.js) and folds into the book exactly as the phone meant; and a
 * batch that cannot be checked, or that is stale or refused, is answered 409 with nothing applied
 * (Fable, #3500). The Mac's PoPhoneWriteVectorTests reads the same file through its real route.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const D = require(path.join(ROOT, 'lib/lan-store-deltas.js'));
const IO = require(path.join(ROOT, 'lib/import-once.js'));
const PO = require(path.join(ROOT, 'lib/purchase-orders.js'));
const v = require(path.join(ROOT, 'test/fixtures/po-phone-write-vectors.json'));
const copy = (x) => JSON.parse(JSON.stringify(x));
const opts = { now: v.today + 'T09:00:00.000Z', uid: () => 'AL-1', computer: 'mac-1' };

/** screen, then fold inside the "write", as lib/lan-server.js does: → { status, body } or the fold. */
function post(book, batch) {
  const screened = D.screen(copy(batch));
  if (screened.status) return screened;
  return D.fold(book, Object.assign({}, batch, { deltas: screened.deltas, tombstones: screened.tombstones }), opts);
}

test('purchase orders are phone-writable on both lists, and the vectors cover what was agreed', () => {
  assert.ok(D.PHONE_WRITABLE.includes('purchaseOrders'));
  assert.ok(IO.PHONE_WRITABLE.includes('purchaseOrders'), 'an imported purchase-order change would be refused as not phone-writable');
  assert.ok(!D.LEDGER.includes('purchaseOrders'), 'an order is deleted like any record, not kept as a ledger');
  assert.deepEqual(v.cases.map((c) => c.name), ['raise', 'top-up', 'new-lot', 'new-lot-second-part', 'consumable', 'delete']);
  assert.deepEqual(v.refusals.map((c) => c.name), ['no-handles', 'no-base-rev', 'stale-spool', 'order-deleted',
    'order-deleted-no-base', 'filed-expense', 'delete-no-base', 'unsafe-id']);
});

for (const c of v.cases) {
  test(`${c.name}: the batch passes whole and folds to the book the phone meant`, () => {
    const screened = D.screen(copy(c.batch));
    assert.equal(screened.dropped, 0, 'a record of the Receive was dropped with a 200: the phone counts it delivered');
    assert.equal(screened.idRefused.length, 0);
    const book = copy(c.book);
    const r = post(book, c.batch);
    assert.equal(r.status, undefined, JSON.stringify(r.body));
    assert.equal(r.applied, c.applied);
    assert.equal(r.skipped, 0);
    assert.equal(r.removed || 0, c.removed || 0);
    for (const k of Object.keys(c.after)) assert.deepEqual(r.store[k], c.after[k], k);
  });
}

for (const c of v.refusals) {
  test(`${c.name}: 409 and nothing applied`, () => {
    const book = copy(c.book);
    const r = post(book, c.batch);
    assert.equal(r.status, 409);
    assert.deepEqual(r.body, c.body);
    assert.deepEqual(book, c.book, 'the book changed on a refusal');
  });
}

test('the gate is for purchase-order batches only: a batch without one folds as before', () => {
  const c = v.cases.find((x) => x.name === 'top-up');
  const plain = { deltas: [{ collection: 'inventory', record: c.batch.deltas[1].record }], tombstones: [], cursor: null };
  assert.equal(D.purchaseOrderRefusal(plain, c.book), null);
  assert.equal(D.touchesPurchaseOrders(plain), false);
  // An unsafe id outside a purchase-order batch is still left out and named, never the batch refused.
  const odd = { deltas: [{ collection: 'clients', record: { id: "C'1", rev: 1 } }], tombstones: [], cursor: null };
  const s = D.screen(odd);
  assert.equal(s.status, undefined);
  assert.equal(s.idRefused.length, 1);
});

test('the vectors are what lib/purchase-orders.js gives today (regenerate with scripts/write-po-phone-write-vectors.js)', () => {
  const split = v.cases.find((c) => c.name === 'new-lot');
  const po = split.book.purchaseOrders[0];
  const spool = split.book.inventory[0];
  const r = PO.receive({ po, item: spool, quantity: 250, lot: 'L-200', newSpoolId: 'INV-1-PO-1-a', today: v.today,
    expenseId: 'EXP-2', expenseLabel: 'PO receive' });
  const sent = (coll) => split.batch.deltas.find((d) => d.collection === coll);
  // `rev` is the sender's: the rule's clone keeps the old roll's, and the phone sends a record it minted at 1.
  const { rev: minted, ...newItem } = sent('inventory').record;
  const { rev: _inherited, ...ruled } = r.newItem;
  assert.deepEqual(newItem, ruled);
  assert.equal(minted, 1);
  assert.equal(sent('inventory').baseRev, undefined, 'a record the phone minted carries no baseRev');
  assert.equal(sent('purchaseOrders').baseRev, 1);
  const { rev: _r2, ...expense } = sent('expenses').record;
  assert.deepEqual(expense, r.expense);
  const consumable = v.cases.find((c) => c.name === 'consumable');
  assert.equal(consumable.batch.deltas.find((d) => d.collection === 'expenses').record.category, 'other');
});
