'use strict';
/**
 * Another device's edit that this book's newer copy replaced (lib/sync.js replacedByOurs): the cases every
 * app must answer alike. Expected answers come from the rule itself; test/replaced-by-ours.test.js states
 * the ones that matter by hand.
 *   node scripts/write-replaced-by-ours-vectors.js [--check]
 */
const fs = require('fs');
const path = require('path');
const S = require('../lib/sync.js');
const Pay = require('../lib/order-payment.js');
const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'replaced-by-ours-vectors.json');

const T1 = '2026-12-24T08:00:00.000Z', T2 = '2026-12-24T09:00:00.000Z', T3 = '2026-12-24T10:00:00.000Z';
const DAY = '2026-12-24';
const job = (rev, at, x) => Object.assign({ id: 'J1', project: 'Desk sign', rev, updatedAt: at, status: 'pending', price: 100, paidAmount: 0 }, x);
const row = (amount, x) => Object.assign({ at: DAY, amount, method: 'cash' }, x);
const paid = (rows, x) => Object.assign({ paidAmount: rows.reduce((s, r) => s + r.amount, 0), paidAt: DAY, paymentMethod: 'cash', paymentLog: rows }, x);
const printing = { status: 'printing' };
/** A job with 40 on it, cleared with the app's own Clear (4.15.0 and later: a dated reversal). */
function cleared(rev, at) {
  const o = job(rev, at, paid([row(40)]));
  Pay.clearPayment(o, { settings: { currency: 'SAR' }, clients: [], orders: [o], today: DAY });
  return JSON.parse(JSON.stringify(o));
}

const RULE = [
  // versions
  ['version 9 against the phone\'s 8 with a payment', { base: 7, ours: job(9, T3, printing), theirs: job(8, T2, paid([row(40)])) }],
  ['both version 8, ours saved later', { base: 7, ours: job(8, T3, printing), theirs: job(8, T2, paid([row(40)])) }],
  ['an edit from another computer, no money in it', { base: 7, ours: job(9, T3, printing), theirs: job(8, T2, { notes: 'call first' }) }],
  ['a customer\'s record', { collection: 'clients', base: 2, ours: { id: 'C1', name: 'Noor', rev: 4, updatedAt: T3 }, theirs: { id: 'C1', name: 'Noor', phone: '0500000000', rev: 3, updatedAt: T2 } }],
  ['an ordinary old copy: the version both sides agreed on', { base: 7, ours: job(9, T3, printing), theirs: job(7, T1) }],
  ['a copy older than the agreed one', { base: 7, ours: job(9, T3, printing), theirs: job(6, T1, paid([row(40)])) }],
  ['a copy this book held itself', { base: 7, held: true, ours: job(9, T3, printing), theirs: job(8, T2, { notes: 'x' }) }],
  ['another copy held under the very version agreed on: theirs is somebody else\'s edit', { base: 8, held: false, ours: job(9, T3, printing), theirs: job(8, T2, paid([row(40)])) }],
  ['the version agreed on, and nobody knows what was held under it: the ordinary old copy', { base: 8, held: null, ours: job(9, T3, printing), theirs: job(8, T2, paid([row(40)])) }],
  ['the same content under two versions', { base: 7, ours: job(9, T3, printing), theirs: job(8, T2, printing) }],
  ['agreed version not known, no money: say nothing', { base: null, ours: job(9, T3, printing), theirs: job(8, T2, { notes: 'x' }) }],
  ['agreed version not known, money ours lacks', { base: null, ours: job(9, T3, printing), theirs: job(8, T2, paid([row(40)])) }],
  // cleared here
  ['cleared here with a reversal, agreed version not known', { base: null, ours: cleared(9, T3), theirs: job(8, T2, paid([row(40)])) }],
  ['cleared here with a reversal, edited there as well', { base: 7, ours: cleared(9, T3), theirs: job(8, T2, paid([row(40)], { notes: 'x' })) }],
  ['cleared by 4.14 (the row is gone), agreed version not known: asked', { base: null, ours: job(9, T3), theirs: job(8, T2, paid([row(40)])) }],
  ['cleared by 4.14, on top of the very version that held it', { base: 8, ours: job(9, T3), theirs: job(8, T2, paid([row(40)])) }],
  // matching
  ['the same payment on both sides, in another place in the list', { base: 7, ours: job(9, T3, paid([row(25, { method: 'card' }), row(40)])), theirs: job(8, T2, paid([row(40)])) }],
  ['two equal payments against one', { base: 7, ours: job(9, T3, paid([row(40)])), theirs: job(8, T2, paid([row(40), row(40)])) }],
  ['same sum, another day', { base: 7, ours: job(9, T3, paid([row(40, { at: '2026-12-23' })])), theirs: job(8, T2, paid([row(40)])) }],
  ['same sum and day, another method', { base: 7, ours: job(9, T3, paid([row(40, { method: 'card' })])), theirs: job(8, T2, paid([row(40)])) }],
  ['two payments ours lacks', { base: 7, ours: job(9, T3), theirs: job(8, T2, paid([row(40), row(25, { method: 'card' })])) }],
  ['thousandths of a dinar', { base: 7, ours: job(9, T3, { currency: 'KWD' }), theirs: job(8, T2, paid([row(12.345)], { currency: 'KWD' })) }],
  // older records
  ['an older app\'s payment, with no log', { base: 7, ours: job(9, T3), theirs: job(8, T2, { paidAmount: 40, paidAt: DAY, paymentMethod: 'cash' }) }],
  ['ours has no log, theirs starts one with a combined row', { base: 7, ours: job(9, T3, { paidAmount: 50, paidAt: DAY, paymentMethod: 'cash' }), theirs: job(8, T2, paid([row(50, { method: null, combined: true }), row(30, { method: 'card' })])) }],
  ['a combined row with no day', { base: 7, ours: job(9, T3, { paidAmount: 50, paidAt: null }), theirs: job(8, T2, paid([row(50, { method: null, combined: true, noDate: true }), row(30)])) }],
  ['paid more than the log says', { base: 7, ours: job(9, T3, paid([row(50)])), theirs: job(8, T2, paid([row(50)], { paidAmount: 90 })) }],
  // kept above the bill, refunds, after a void
  ['one payment above the bill is one payment', { base: 7, ours: job(9, T3), theirs: job(8, T2, paid([row(100)], { overpaid: { receipts: [{ key: 'manual:1', at: DAY, amount: 50, method: 'cash', total: 150 }], refunds: [] } })) }],
  ['a price cut there moved money it already held: no new payment', { base: 7, ours: job(9, T3, paid([row(100)])), theirs: job(8, T2, paid([row(100), { at: DAY, amount: -20, method: 'cash', why: 'price_cut' }], { price: 80, paidAmount: 80, overpaid: { receipts: [{ key: 'cut:1', at: DAY, amount: 20, method: 'cash' }], refunds: [] } })) }],
  ['a refund of money above the bill', { base: 7, ours: job(9, T3, { overpaid: { receipts: [{ key: 'manual:1', at: DAY, amount: 50, method: 'cash' }], refunds: [] } }), theirs: job(8, T2, { overpaid: { receipts: [{ key: 'manual:1', at: DAY, amount: 50, method: 'cash' }], refunds: [{ amount: 50, at: DAY, method: 'cash' }] } }) }],
  ['a refund after a void', { base: 7, ours: job(9, T3, { voidedAt: DAY, paidAtVoid: 60, paidAmount: 60, paidAt: DAY }), theirs: job(8, T2, { voidedAt: DAY, paidAtVoid: 60, paidAmount: 60, paidAt: DAY, paidAfterVoid: { refunds: [{ amount: 60, at: DAY, method: 'bank' }], refunded: 60 } }) }],
  ['a payment after a void', { base: 7, ours: job(9, T3, { voidedAt: DAY }), theirs: job(8, T2, { voidedAt: DAY, paidAmount: 40, paidAt: DAY, paidAfterVoid: { receipts: [{ at: DAY, amount: 40 }], amount: 40, at: DAY } }) }],
];

// A record deleted here (refusedByDelete): tombRev, base, held, theirs.
const DELETED = [
  ['deleted at 9, the phone\'s 8 with a payment on the agreed 7', { tombRev: 9, base: 7, theirs: job(8, T2, paid([row(40)])) }],
  ['deleted at 7, the phone\'s 8', { tombRev: 7, base: 7, theirs: job(8, T2, paid([row(40)])) }],
  ['deleted at 9, the cloud\'s own old 7', { tombRev: 9, base: 7, theirs: job(7, T1, paid([row(40)])) }],
  ['deleted at 9, a copy this book held', { tombRev: 9, base: 7, held: true, theirs: job(8, T2, paid([row(40)])) }],
  ['deleted at 9, another copy held under 8', { tombRev: 9, base: 8, held: false, theirs: job(8, T2, paid([row(40)])) }],
  ['deleted, nobody knows more: the old copy', { tombRev: 9, base: null, theirs: job(8, T2, paid([row(40)])) }],
  ['deleted, an edit with no money', { tombRev: 9, base: 7, theirs: job(8, T2, { notes: 'call first' }) }],
  ['a customer deleted, edited elsewhere', { collection: 'clients', tombRev: 2, base: 2, theirs: { id: 'C1', name: 'Noor', rev: 3, updatedAt: T2 } }],
];

// A phone's push over the shop's Wi-Fi (replacedOverWifi): `book` is the book AFTER the fold.
const WIFI = [
  ['the phone\'s 8 with a payment, the book at 9', { book: { printLog: [job(9, T3, printing)] }, payload: { deltas: [{ collection: 'printLog', baseRev: 7, record: job(8, T2, paid([row(40)])) }] } }],
  ['a push sent twice: the payment is in the book', { book: { printLog: [job(9, T3, paid([row(40)], printing))] }, payload: { deltas: [{ collection: 'printLog', baseRev: 7, record: job(8, T2, paid([row(40)])) }] } }],
  ['the phone\'s copy was taken', { book: { printLog: [job(8, T2, paid([row(40)]))] }, payload: { deltas: [{ collection: 'printLog', baseRev: 7, record: job(8, T2, paid([row(40)])) }] } }],
  ['a change with no money in it: not said here', { book: { printLog: [job(9, T3, printing)] }, payload: { deltas: [{ collection: 'printLog', baseRev: 7, record: job(8, T2, { notes: 'x' }) }] } }],
  ['a customer, and a job that is not in the book', { book: { printLog: [] }, payload: { deltas: [{ collection: 'clients', record: { id: 'C1', rev: 3, updatedAt: T2 } }, { collection: 'printLog', record: job(8, T2, paid([row(40)])) }] } }],
];

// A payment cleared (0) or lowered on purpose, by the real functions, on the next version of the job.
const takenBack = (o, to) => {
  const ctx = { settings: { currency: 'SAR' }, clients: [], orders: [], today: DAY, now: T3 };
  if (to) Pay.recordPayment(o, to, ctx); else Pay.clearPayment(o, ctx);
  return Object.assign(o, { rev: 7, updatedAt: T3 });
};
// This book's copy (`ours`) replaced by another device's (`theirs`): the money that goes with it (moneyTaken).
const TAKEN = [
  ['a payment here, a newer copy without it', { ours: job(6, T2, paid([row(40)])), theirs: job(7, T3, { notes: 'two' }) }],
  ['the same version, theirs saved later', { ours: job(6, T2, paid([row(40)])), theirs: job(6, T3, { notes: 'one' }) }],
  ['the newer copy has the payment', { ours: job(6, T2, paid([row(40)])), theirs: job(7, T3, paid([row(40)], { notes: 'two' })) }],
  ['the newer copy has it and one more', { ours: job(6, T2, paid([row(40)])), theirs: job(7, T3, paid([row(40), row(10)])) }],
  ['two equal payments here, one there', { ours: job(6, T2, paid([row(40), row(40)])), theirs: job(7, T3, paid([row(40)])) }],
  ['a refund here', { ours: job(6, T2, { overpaid: { receipts: [{ key: 'manual:1', at: DAY, amount: 50, method: 'cash' }], refunds: [{ amount: 50, at: DAY, method: 'cash' }] } }), theirs: job(7, T3, { overpaid: { receipts: [{ key: 'manual:1', at: DAY, amount: 50, method: 'cash' }], refunds: [] } }) }],
  ['a payment taken off here, still on the newer copy: no money went back', { ours: cleared(6, T2), theirs: job(7, T3, paid([row(40)])) }],
  ['a total with no rows, grown in the newer copy', { ours: job(6, T2, { paidAmount: 40, paidAt: DAY }), theirs: job(7, T3, { paidAmount: 60, paidAt: DAY }) }],
  ['a total with no rows, smaller in the newer copy', { ours: job(6, T2, { paidAmount: 40, paidAt: DAY }), theirs: job(7, T3, { paidAmount: 25, paidAt: DAY }) }],
  ['cleared on another device, from a copy that had it', { ours: job(6, T2, paid([row(40)])), theirs: takenBack(job(6, T2, paid([row(40)])), 0) }],
  ['the same, a job with a total and no rows', { ours: job(6, T2, { paidAmount: 40, paidAt: DAY }), theirs: takenBack(job(6, T2, { paidAmount: 40, paidAt: DAY }), 0) }],
  ['lowered on another device, from a copy that had it', { ours: job(6, T2, paid([row(40)])), theirs: takenBack(job(6, T2, paid([row(40)])), 25) }],
  ['no money here', { ours: job(6, T2, { notes: 'mine' }), theirs: job(7, T3, { notes: 'two' }) }],
];
// What is still to be said when the notice is shown: `now` is the job as it is then (stillTaken).
const STILL = [
  ['still missing', { ours: job(6, T2, paid([row(40)])), now: job(7, T3, { notes: 'two' }) }],
  ['entered again since', { ours: job(6, T2, paid([row(40)])), now: job(8, T3, paid([row(40)])) }],
  ['one of two entered again', { ours: job(6, T2, paid([row(40), row(10)])), now: job(8, T3, paid([row(10)])) }],
  ['the job is gone: said as it was', { ours: job(6, T2, paid([row(40)])), now: null }],
];

function build() {
  return {
    about: 'Another device\'s edit that this book\'s newer copy replaced (lib/sync.js replacedByOurs). Generated by scripts/write-replaced-by-ours-vectors.js; do not edit by hand. expect: null = nothing was lost; else { key, money }: `key` names the edit so it is said once (collection:id:rev of theirs:FNV-1a 32 of the fingerprint, over UTF-16 units), `money` the payments and refunds of `theirs` that `ours` lacks. base null: the agreed version is not known. held: true when this book once held exactly `theirs`, false when it held ANOTHER copy under that version, null when nobody knows. Money is never added to the job. `deleted` (refusedByDelete): the record was deleted here at tombRev; money is every payment and refund on their copy. `wifi` (replacedOverWifi): a phone\'s push over Wi-Fi, `book` as the fold left it; expect lists { key, id, money }. `taken` (moneyTaken): the other way round, this book\'s copy (ours) is replaced by theirs, whatever the versions; expect null = no money lost, else { key, money }, key = own:id:rev of ours:FNV-1a 32 of its fingerprint. `still` (stillTaken): that loss asked again of the job as it is when the notice is shown (now; null = gone); expect the money still to name, null = say nothing.',
    cases: RULE.map(([name, c]) => {
      const info = { collection: c.collection || 'printLog', base: c.base, held: c.held === undefined ? null : c.held };
      return { name, ...info, ours: c.ours, theirs: c.theirs, expect: S.replacedByOurs(c.ours, c.theirs, info) };
    }),
    deleted: DELETED.map(([name, c]) => {
      const info = { collection: c.collection || 'printLog', base: c.base, held: c.held === undefined ? null : c.held };
      return { name, tombRev: c.tombRev, ...info, theirs: c.theirs, expect: S.refusedByDelete(c.tombRev, c.theirs, info) };
    }),
    wifi: WIFI.map(([name, c]) => ({ name, book: c.book, payload: c.payload, expect: S.replacedOverWifi(c.book, c.payload).map((x) => ({ key: x.key, id: x.id, money: x.money })) })),
    taken: TAKEN.map(([name, c]) => ({ name, ours: c.ours, theirs: c.theirs, expect: S.moneyTaken(c.ours, c.theirs) })),
    still: STILL.map(([name, c]) => {
      const lost = S.moneyTaken(c.ours, job(7, T3, { notes: 'two' }));
      const [left] = S.stillTaken([{ collection: 'printLog', id: c.ours.id, own: true, key: lost.key, money: lost.money, discarded: c.ours }], c.now ? [c.now] : []);
      return { name, ours: c.ours, now: c.now, expect: left ? left.money : null };
    }),
  };
}
function text() { return JSON.stringify(build(), null, 1) + '\n'; }

if (require.main === module) {
  const want = text();
  if (process.argv.includes('--check')) {
    const have = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
    if (have !== want) { console.error('test/fixtures/replaced-by-ours-vectors.json is out of date: node scripts/write-replaced-by-ours-vectors.js'); process.exit(1); }
    console.log('replaced-by-ours vectors up to date');
  } else { fs.writeFileSync(OUT, want); console.log('wrote', path.relative(process.cwd(), OUT)); }
}
module.exports = { build, text, OUT };
