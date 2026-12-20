'use strict';
/**
 * Vectors for a phone's purchase orders (Dec 2026): what the iPhone sends when it
 * raises an order or Receives one, and the book after the Mac or the desktop folds
 * it. The phone applies the rule itself (lib/purchase-orders.js draft / receive,
 * through its engine) and sends every record it changed WHOLE, in one
 * POST /api/store/deltas batch: the order, the spool or consumable (or the new
 * spool a new lot becomes), and the expense. No stockMove, and no field patches.
 *
 * Held to it: test/po-phone-write.test.js (lib/lan-store-deltas.js screen, then
 * lib/sync.js applyDeltas) and the Mac's PoPhoneWriteVectorTests (the real
 * LanServer route, phoneWritable and the engine's fold).
 *
 * Run: node scripts/write-po-phone-write-vectors.js
 */
const fs = require('fs');
const path = require('path');
const PO = require('../lib/purchase-orders.js');

const TODAY = '2026-12-20';
const clone = (v) => JSON.parse(JSON.stringify(v));
const bump = (rec) => Object.assign(clone(rec), { rev: (rec.rev || 0) + 1 });
const put = (collection, record) => ({ collection, record });

/** The book after the fold, as the phone meant it: each record replaced by id, or added. */
function folded(book, deltas) {
  const out = clone(book);
  for (const { collection, record } of deltas) {
    const rows = out[collection] || (out[collection] = []);
    const at = rows.findIndex((r) => r.id === record.id);
    if (at === -1) rows.push(clone(record)); else rows[at] = clone(record);
  }
  return out;
}

function received(name, about, book, po, args) {
  const r = PO.receive(Object.assign({ po, today: TODAY }, args));
  if (!r.ok) throw new Error(name + ': ' + r.reason);
  // Each changed record one rev past the book's copy; a record the phone minted starts at 1.
  const next = (collection, id) => ((book[collection] || []).find((x) => x.id === id) || { rev: 0 }).rev + 1;
  const deltas = [put('purchaseOrders', Object.assign(r.po, { rev: next('purchaseOrders', po.id) }))];
  if (r.item) deltas.push(put('inventory', Object.assign(r.item, { rev: next('inventory', r.item.id) })));
  if (r.newItem) deltas.push(put('inventory', Object.assign(r.newItem, { rev: 1 })));
  if (r.consumable) deltas.push(put('consumables', Object.assign(r.consumable, { rev: next('consumables', r.consumable.id) })));
  if (r.expense) deltas.push(put('expenses', Object.assign(r.expense, { rev: 1 })));
  return { name, about, book, batch: { deltas, tombstones: [], cursor: null }, after: folded(book, deltas), applied: deltas.length };
}

const spool = { id: 'INV-1', material: 'PLA', color: 'Black', brand: 'Bambu', weight: 400, spoolWeight: 1000, cost: 80,
  lot: 'L-100', usageHistory: [], rev: 4 };
const box = { id: 'CON-1', name: 'Mailer box S', unit: 'pcs', stock: 12, cost: 1.5, rev: 2 };
const order = (extra) => Object.assign({ id: 'PO-1', itemId: 'INV-1', itemName: 'PLA', supplierId: 'SUP-1',
  supplierName: 'Filament Co', qty: 1000, unitPrice: 0.08, status: 'ordered', orderedAt: '2026-12-10',
  receivedAt: null, notes: '', rev: 1 }, extra || {});

const cases = [];

// 0. Raised on the phone: the order alone, whole, as draft() makes it.
{
  const po = PO.draft({ item: spool, ask: { qty: 1000, unitPrice: 0.08, supplierName: 'Filament Co' }, id: 'PO-9',
    today: TODAY, supplierName: 'Filament Co' });
  const book = { purchaseOrders: [], inventory: [spool], expenses: [] };
  const deltas = [put('purchaseOrders', Object.assign(clone(po), { rev: 1 }))];
  cases.push({ name: 'raise', about: 'A new order raised on the phone: one whole record, rev 1.',
    book, batch: { deltas, tombstones: [], cursor: null }, after: folded(book, deltas), applied: 1 });
}

// 1. A plain top-up: the same lot onto the spool, by its own id, and the expense.
cases.push(received('top-up', 'Part of an order received onto the spool it was raised for: the order goes partial, the spool gains the grams and a received row, and a filament expense is booked.',
  { purchaseOrders: [order()], inventory: [spool], expenses: [] },
  order(), { item: spool, quantity: 600, notes: '', expenseId: 'EXP-1', expenseLabel: 'PO receive' }));

// 2. A new lot onto a spool that still holds filament: a NEW spool (newItem), named in receivedInto.
const split = received('new-lot', 'A different lot onto a spool that still holds filament becomes a new spool (newItem, minted on the phone), named in the order\'s receivedInto; the old spool is untouched.',
  { purchaseOrders: [order()], inventory: [spool], expenses: [] },
  order(), { item: spool, quantity: 250, lot: 'L-200', newSpoolId: 'INV-1-PO-1-a', expenseId: 'EXP-2', expenseLabel: 'PO receive' });
cases.push(split);

// 3. The second part of that same new lot: tops up the split spool by ITS OWN id.
{
  const po2 = split.after.purchaseOrders[0];
  const newSpool = split.after.inventory.find((s) => s.id === 'INV-1-PO-1-a');
  cases.push(received('new-lot-second-part', 'A second delivery of the same new lot tops up the spool the first part became (by its own id), not the original, and its spoolWeight and cost grow with it.',
    clone(split.after), po2, { item: spool, receivedSpools: [newSpool], quantity: 250, lot: 'L-200',
      newSpoolId: 'INV-1-PO-1-b', expenseId: 'EXP-3', expenseLabel: 'PO receive' }));
}

// 4. A consumable order: the stock count rises and the expense is `other`, not filament.
cases.push(received('consumable', 'A consumable order received in full: the consumable\'s stock rises, the order is received, and the expense is booked as other.',
  { purchaseOrders: [order({ id: 'PO-2', itemId: 'CON-1', itemName: 'Mailer box S', kind: 'consumable', unit: 'pcs',
    qty: 100, unitPrice: 0.5 })], consumables: [box], expenses: [] },
  order({ id: 'PO-2', itemId: 'CON-1', itemName: 'Mailer box S', kind: 'consumable', unit: 'pcs', qty: 100, unitPrice: 0.5 }),
  { consumable: box, quantity: 100, notes: 'Shelf B', expenseId: 'EXP-4', expenseLabel: 'PO receive' }));

const out = {
  about: 'A phone\'s purchase orders through POST /api/store/deltas (Dec 2026). The phone applies lib/purchase-orders.js '
    + '(draft, receive) and sends each record it changed WHOLE in one batch: purchaseOrders, inventory or consumables, '
    + 'expenses. Folded, the book is `after`: every record replaced by id or added, nothing dropped, `applied` records '
    + 'applied. Generated by scripts/write-po-phone-write-vectors.js; the Mac\'s PoPhoneWriteVectorTests reads it.',
  today: TODAY,
  cases,
};
const file = path.join(__dirname, '..', 'test/fixtures/po-phone-write-vectors.json');
fs.writeFileSync(file, JSON.stringify(out, null, 1) + '\n');
console.log('wrote', path.relative(process.cwd(), file), cases.length, 'cases');
