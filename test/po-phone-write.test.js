/**
 * A phone's purchase orders (Dec 2026), held to test/fixtures/po-phone-write-vectors.json:
 * what the iPhone sends when it raises or Receives an order passes POST /api/store/deltas'
 * screen whole (lib/lan-store-deltas.js) and folds into the book exactly as the phone meant
 * (lib/sync.js applyDeltas). The Mac's PoPhoneWriteVectorTests reads the same file through
 * its real route.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const D = require(path.join(ROOT, 'lib/lan-store-deltas.js'));
const S = require(path.join(ROOT, 'lib/sync.js'));
const IO = require(path.join(ROOT, 'lib/import-once.js'));
const PO = require(path.join(ROOT, 'lib/purchase-orders.js'));
const v = require(path.join(ROOT, 'test/fixtures/po-phone-write-vectors.json'));
const copy = (x) => JSON.parse(JSON.stringify(x));

test('purchase orders are phone-writable on both lists, and the vectors cover raise, top-up, new lot, its second part and a consumable', () => {
  assert.ok(D.PHONE_WRITABLE.includes('purchaseOrders'));
  assert.ok(IO.PHONE_WRITABLE.includes('purchaseOrders'), 'an imported purchase-order change would be refused as not phone-writable');
  assert.ok(!D.LEDGER.includes('purchaseOrders'), 'an order is deleted like any record, not kept as a ledger');
  assert.deepEqual(v.cases.map((c) => c.name), ['raise', 'top-up', 'new-lot', 'new-lot-second-part', 'consumable']);
});

for (const c of v.cases) {
  test(`${c.name}: the batch passes whole and folds to the book the phone meant`, () => {
    const screened = D.screen(copy(c.batch));
    assert.equal(screened.dropped, 0, 'a record of the Receive was dropped with a 200: the phone counts it delivered');
    assert.equal(screened.idRefused.length, 0);
    assert.equal(screened.deltas.length, c.batch.deltas.length);
    const book = copy(c.book);
    const r = S.applyDeltas(book, { deltas: screened.deltas, tombstones: screened.tombstones });
    assert.equal(r.applied, c.applied);
    assert.equal(r.skipped, 0);
    assert.deepEqual(book, c.after);
  });
}

test('the vectors are what lib/purchase-orders.js gives today (regenerate with scripts/write-po-phone-write-vectors.js)', () => {
  const split = v.cases.find((c) => c.name === 'new-lot');
  const po = split.book.purchaseOrders[0];
  const spool = split.book.inventory[0];
  const r = PO.receive({ po, item: spool, quantity: 250, lot: 'L-200', newSpoolId: 'INV-1-PO-1-a', today: v.today,
    expenseId: 'EXP-2', expenseLabel: 'PO receive' });
  const sent = (coll) => split.batch.deltas.find((d) => d.collection === coll).record;
  // `rev` is the sender's: the rule's clone keeps the old roll's, and the phone sends a
  // record it minted at 1.
  const { rev: _r1, ...newItem } = sent('inventory');
  const { rev: _r0, ...ruled } = r.newItem;
  assert.deepEqual(newItem, ruled);
  assert.equal(_r1, 1);
  const { rev: _r2, ...expense } = sent('expenses');
  assert.deepEqual(expense, r.expense);
  const consumable = v.cases.find((c) => c.name === 'consumable');
  assert.equal(consumable.batch.deltas.find((d) => d.collection === 'expenses').record.category, 'other');
});
