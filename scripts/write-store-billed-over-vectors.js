'use strict';
/**
 * test/fixtures/store-billed-over-vectors.json: which Salla and Zid jobs lib/store-order-job.js billedOver
 * lists. Expected values by hand. Run: node scripts/write-store-billed-over-vectors.js
 */
const fs = require('fs');
const path = require('path');
const tax = (mode, percent) => ({ currency: 'SAR', tax: { name: 'Tax', mode, rates: percent ? [{ id: 't', label: 'Tax', percent }] : [] } });
const onTop = tax('exclusive', 15);
const job = (x) => ({ id: 'J', source: 'salla', sourceOrderId: 'S1', status: 'pending', price: 115, ...x });
const edit = (from, to) => ({ at: '2026-12-01T09:00:00.000Z', fields: { price: { from, to } } });
const stamp = (mode) => ({ name: 'Tax', mode, rates: [{ id: 't', label: 'Tax', percent: 15 }], vatNumber: '', seller: {} });
const hit = (x) => ({ platform: 'salla', reported: 115, billed: 132.25, over: 17.25, invoiced: false, ...x });
const C = (why, order, want, x = {}) => ({ why, settings: x.settings || onTop, order, ...(x.orders ? { orders: x.orders } : {}), want });
const parts = [{ id: 'A', status: 'pending', price: 57.5, invoiceNumber: 'INV-1' }, { id: 'B', status: 'pending', price: 57.5 }];
const cases = [
  C('Salla, tax on top, the price is the platform\'s total', job(), hit()),
  C('Zid', job({ source: 'zid' }), hit({ platform: 'zid' })),
  C('invoiced', job({ invoiceNumber: 'INV-1' }), hit({ invoiced: true })),
  C('in dollars', job({ currency: 'USD', fxRate: 3.75 }), hit()),
  C('recorded since the fix: never listed', job({ price: 100, platformTotal: 115 }), null),
  C('recorded since the fix and raised by the shop: never listed', job({ price: 120, platformTotal: 115 }), null),
  C('the price was corrected by hand', job({ price: 100, editHistory: [edit(115, 100)] }), null),
  C('the price was changed and is still over', job({ price: 110, editHistory: [edit(115, 120), edit(120, 110)] }), hit({ billed: 126.5, over: 11.5 })),
  C('a change that was not the price', job({ editHistory: [{ at: 'x', fields: { dueDate: { from: null, to: '2026-12-30' } } }] }), hit()),
  C('came in at 0 (before 3.7.0), priced by the shop', job({ price: 200, editHistory: [edit(0, 200)] }), null),
  C('a history that is full has lost the first price', job({ editHistory: Array.from({ length: 100 }, () => edit(115, 115)) }), null),
  C('the difference was credited', job({ invoiceNumber: 'INV-1', creditNotes: [{ amount: 17.25 }] }), null),
  C('tax included in the prices', job(), null, { settings: tax('inclusive', 15) }),
  C('no tax', job(), null, { settings: tax('exclusive', 0) }),
  C('invoiced with tax on top, the shop includes it now', job({ invoiceNumber: 'INV-1', invoiceTax: stamp('exclusive') }), hit({ invoiced: true }), { settings: tax('inclusive', 15) }),
  C('invoiced with tax included, the shop adds it now', job({ invoiceNumber: 'INV-1', invoiceTax: stamp('inclusive') }), null),
  C('one cent over is only rounding', job({ price: 0.05 }), null),
  C('cancelled', job({ status: 'cancelled' }), null),
  C('voided', job({ voidedAt: '2026-12-01T09:00:00.000Z' }), null),
  C('not business', job({ nonBusiness: true }), null),
  C('checked by the shop', job({ storeTotalCheckedAt: '2026-12-24T09:00:00.000Z' }), null),
  C('not from Salla or Zid', job({ source: 'manual' }), null),
  C('split: its parts are what is billed', job({ status: 'split', splitInto: ['A', 'B'] }), hit({ billed: 132.26, over: 17.26, invoiced: true }), { orders: parts }),
  C('split, a part is missing: not known', job({ status: 'split', splitInto: ['A', 'C'] }), null, { orders: parts }),
];
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'store-billed-over-vectors.json'),
  JSON.stringify({ note: 'lib/store-order-job.js billedOver(order, { settings, orders, clients: [] }) -> want. Written by scripts/write-store-billed-over-vectors.js, the wanted values by hand; do not edit.', cases }, null, 1) + '\n');
