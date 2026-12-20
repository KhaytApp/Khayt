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
const D = require('../lib/lan-store-deltas.js');

const TODAY = '2026-12-20';
const clone = (v) => JSON.parse(JSON.stringify(v));
const bump = (rec) => Object.assign(clone(rec), { rev: (rec.rev || 0) + 1 });
const put = (collection, record) => ({ collection, record });
/** A shop that files VAT quarterly and has filed Q3: an expense dated in Q3 is refused. */
const SETTINGS = { enableVat: true, vatFilingFrequency: 'quarterly', vatFiledPeriods: [{ period: '2026-Q3' }] };
/** What every purchase-order batch says it reads (Fable, #3500): the stale and the refused answers. */
const HANDLES = { handlesStale: true, handlesRefused: true };
/** A delta for a record the book holds carries the rev the phone read it at. */
const based = (collection, record, book) => {
  const held = (book[collection] || []).find((x) => x.id === record.id);
  return held ? { collection, record, baseRev: held.rev } : { collection, record };
};
const batchOf = (deltas, tombstones) => Object.assign({ deltas, tombstones: tombstones || [], cursor: null }, HANDLES);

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
  const deltas = [based('purchaseOrders', Object.assign(r.po, { rev: next('purchaseOrders', po.id) }), book)];
  if (r.item) deltas.push(based('inventory', Object.assign(r.item, { rev: next('inventory', r.item.id) }), book));
  if (r.newItem) deltas.push(put('inventory', Object.assign(r.newItem, { rev: 1 })));
  if (r.consumable) deltas.push(based('consumables', Object.assign(r.consumable, { rev: next('consumables', r.consumable.id) }), book));
  if (r.expense) deltas.push(put('expenses', Object.assign(r.expense, { rev: 1 })));
  return { name, about, book, batch: batchOf(deltas), after: folded(book, deltas), applied: deltas.length };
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
  const book = { settings: SETTINGS, purchaseOrders: [], inventory: [spool], expenses: [] };
  const deltas = [put('purchaseOrders', Object.assign(clone(po), { rev: 1 }))];
  cases.push({ name: 'raise', about: 'A new order raised on the phone: one whole record, rev 1, no baseRev (the phone minted it).',
    book, batch: batchOf(deltas), after: folded(book, deltas), applied: 1 });
}

// 1. A plain top-up: the same lot onto the spool, by its own id, and the expense.
cases.push(received('top-up', 'Part of an order received onto the spool it was raised for: the order goes partial, the spool gains the grams and a received row, and a filament expense is booked.',
  { settings: SETTINGS, purchaseOrders: [order()], inventory: [spool], expenses: [] },
  order(), { item: spool, quantity: 600, notes: '', expenseId: 'EXP-1', expenseLabel: 'PO receive' }));

// 2. A new lot onto a spool that still holds filament: a NEW spool (newItem), named in receivedInto.
const split = received('new-lot', 'A different lot onto a spool that still holds filament becomes a new spool (newItem, minted on the phone), named in the order\'s receivedInto; the old spool is untouched.',
  { settings: SETTINGS, purchaseOrders: [order()], inventory: [spool], expenses: [] },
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
    qty: 100, unitPrice: 0.5 })], consumables: [box], expenses: [], settings: SETTINGS },
  order({ id: 'PO-2', itemId: 'CON-1', itemName: 'Mailer box S', kind: 'consumable', unit: 'pcs', qty: 100, unitPrice: 0.5 }),
  { consumable: box, quantity: 100, notes: 'Shelf B', expenseId: 'EXP-4', expenseLabel: 'PO receive' }));

// 5. An order deleted on the phone: a tombstone with the rev it was deleted from.
{
  const book = { settings: SETTINGS, purchaseOrders: [order()], inventory: [spool], expenses: [] };
  const batch = batchOf([], [{ collection: 'purchaseOrders', id: 'PO-1', rev: 2, baseRev: 1 }]);
  const after = clone(book);
  after.purchaseOrders = [];
  cases.push({ name: 'delete', about: 'An order deleted on the phone, from the rev the book holds: removed.', book, batch, after,
    applied: 0, removed: 1 });
}

// REFUSED: 409, nothing applied. Each is the lib's own answer (screen, then fold's refusal).
const refusals = [];
function refused(name, about, book, batch) {
  const screened = D.screen(clone(batch));
  let status, body;
  if (screened.status) { status = screened.status; body = screened.body; } else {
    const allowed = Object.assign({}, batch, { deltas: screened.deltas, tombstones: screened.tombstones });
    const r = D.fold(clone(book), allowed, { now: TODAY + 'T09:00:00.000Z', uid: () => 'AL-1', computer: 'mac-1' });
    if (!r.status) throw new Error(name + ': not refused');
    status = r.status; body = r.body;
  }
  refusals.push({ name, about, book, batch, status, body });
}
const topUp = cases.find((c) => c.name === 'top-up');
{
  const b = clone(topUp.batch); delete b.handlesStale;
  refused('no-handles', 'A purchase-order batch from a phone that does not read the stale answer: not taken.', topUp.book, b);
}
{
  const b = clone(topUp.batch); delete b.deltas[1].baseRev;
  refused('no-base-rev', 'The spool the book holds, sent without the rev the phone read it at: not taken.', topUp.book, b);
}
{
  const b = clone(topUp.batch);
  const book = clone(topUp.book); book.inventory[0].rev = 5; book.inventory[0].weight = 380;
  refused('stale-spool', 'The spool was used on the computer since the phone read it (rev 5, the phone read 4): stale, nothing applied, the order and the expense included.', book, b);
}
{
  const b = clone(topUp.batch);
  const book = clone(topUp.book); book.purchaseOrders = []; book.tombstones = [{ collection: 'purchaseOrders', id: 'PO-1', rev: 2 }];
  refused('order-deleted', 'The order was deleted on the computer after the phone read it: stale, nothing applied.', book, b);
}
{
  const b = clone(topUp.batch); delete b.deltas[0].baseRev;
  const book = clone(topUp.book); book.purchaseOrders = []; book.tombstones = [{ collection: 'purchaseOrders', id: 'PO-1', rev: 2 }];
  refused('order-deleted-no-base', 'The order was deleted on the computer and the phone sent it without a baseRev: not taken (folded, the order would be skipped and the rest land).', book, b);
}
{
  const filed = received('filed-x', '', { settings: SETTINGS, purchaseOrders: [order()], inventory: [spool], expenses: [] },
    order(), { item: spool, quantity: 600, notes: '', expenseId: 'EXP-9', expenseLabel: 'PO receive', today: '2026-09-30' });
  refused('filed-expense', 'The Receive\'s expense is dated in a filed VAT return (2026-Q3): refused, nothing applied.', filed.book, filed.batch);
}
{
  const b = clone(topUp.batch); b.deltas = [];
  b.tombstones = [{ collection: 'purchaseOrders', id: 'PO-1', rev: 3 }];
  refused('delete-no-base', 'An order deleted on the phone without the rev it was deleted from: not taken.', topUp.book, b);
}
{
  const b = clone(topUp.batch); b.deltas[2].record.id = "EXP'1";
  refused('unsafe-id', 'One record of the Receive has an id that cannot be carried safely: the whole batch is refused, not the rest landed.', topUp.book, b);
}

const out = {
  about: 'A phone\'s purchase orders through POST /api/store/deltas (Dec 2026). The phone applies lib/purchase-orders.js '
    + '(draft, receive) and sends each record it changed WHOLE in one batch: purchaseOrders, inventory or consumables, '
    + 'expenses. Folded, the book is `after`: every record replaced by id or added, nothing dropped, `applied` records '
    + 'applied. Generated by scripts/write-po-phone-write-vectors.js; the Mac\'s PoPhoneWriteVectorTests reads it.',
  today: TODAY,
  cases,
  refusals,
};
const file = path.join(__dirname, '..', 'test/fixtures/po-phone-write-vectors.json');
fs.writeFileSync(file, JSON.stringify(out, null, 1) + '\n');
console.log('wrote', path.relative(process.cwd(), file), cases.length, 'cases', refusals.length, 'refusals');
