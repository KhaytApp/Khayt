'use strict';
/**
 * PHONE JOBS NUMBERED ON ARRIVAL (Dev Hub, Dec 18).
 *
 * A job a phone made offline carries `numberOwed`; the first computer that sees it gives it the
 * next number from the counter it owns, inside its write, and no device's stale copy ever takes a
 * number away. The shared vectors (test/fixtures/invoice-number-owed-vectors.json) hold the rule;
 * the Mac and the phone are held to the same file.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

require('../lib/sync.js');
require('../lib/pricing.js');
require('../lib/working-week.js');
require('../lib/calculator-cost.js');
const N = require('../lib/order-new.js');
const Reprint = require('../lib/reprint.js');
const Deltas = require('../lib/lan-store-deltas.js');
const Inbox = require('../lib/cloud-inbox.js');
const { numbersOp } = require('../lib/main/invoice-numbers.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/invoice-number-owed-vectors.json'), 'utf8'));
const copy = (v) => JSON.parse(JSON.stringify(v));
const byId = (log, id) => log.find((o) => o && o.id === id);
const OWN = 'pc-0a1b2c3d4e5f6a7b';

for (const v of V.owed) {
  test(`owed: ${v.name}`, () => {
    assert.equal(N.invoiceNumberOwed(copy(v.order), {}), v.owed);
  });
}

for (const v of V.arrival) {
  test(`arrival: ${v.name}`, () => {
    const book = copy(v.book);
    const before = copy(v.book.printLog);
    const given = N.numberOnArrival(book, v.year, v.computer);
    assert.deepEqual(given, v.numbered);
    for (const [id, n] of Object.entries(v.numbers)) {
      const o = byId(book.printLog, id);
      assert.equal(o.invoiceNumber, n);
      assert.equal(o.invoiceNum, n);
      assert.equal(o.numberOwed, undefined, 'the marker goes with the number');
      assert.equal(o.id, id, 'the id never changes');
    }
    assert.equal(book.settings.invNumNext, v.invNumNext);
    assert.deepEqual(v.book.printLog, before, 'the jobs numbered are new objects');
    assert.deepEqual(N.numberOnArrival(book, v.year, v.computer), [], 'a second pass gives nothing');
  });
}

for (const v of V.ensure) {
  test(`ensure: ${v.name}`, () => {
    const order = copy(v.order);
    const settings = { invNumNext: 3, invNumYear: 2026 };
    const opts = Object.assign(v.computer ? { computer: v.computer } : {}, v.adopt ? { adopt: true } : {});
    assert.equal(N.ensureInvoiceNumber(order, settings, 2026, [order], [], opts), v.number);
    assert.equal(order.invoiceNumber, v.number || undefined);
    assert.equal(settings.invNumNext, v.number ? 4 : 3, 'the counter moves only with a number');
    if (v.number) assert.equal(order.numberOwed, undefined);
  });
}

for (const v of V.keep) {
  test(`keep: ${v.name}`, () => {
    const log = copy(v.log);
    assert.deepEqual(N.keepNumbers(log, copy(v.held)), v.kept);
    for (const [id, want] of Object.entries(v.expect)) {
      const o = byId(log, id);
      for (const [k, x] of Object.entries(want)) assert.deepEqual(o[k] === undefined ? null : o[k], x, `${id}.${k}`);
    }
  });
}

test('an offline job is marked only on the phone\'s say, and never a quote', () => {
  const ctx = (extra) => Object.assign({ settings: { invNumNext: 3, invNumYear: 2026 }, orders: [], now: new Date('2026-12-18T09:00:00Z'),
    tokens: { id: new Uint8Array(8).fill(7) }, offline: true }, extra);
  const input = { project: 'Job', margin: 0, parts: [{ name: 'a', material: 'PLA', baseCost: 100, printTime: 4, qty: 1 }] };
  const marked = N.newOrder(input, ctx({ numberOwed: OWN }));
  assert.equal(marked.numberOwed, OWN);
  assert.equal(N.newOrder(input, ctx({ numberOwed: true })).numberOwed, undefined, 'a mark names a computer');
  assert.equal(marked.invoiceNumber, null, 'no number drawn from the phone\'s copy of the counter');
  assert.equal(N.invoiceNumberOwed(marked, {}), true);
  assert.equal(N.newOrder(input, ctx({})).numberOwed, undefined, 'without the flag: numbered by its id, as before');
  assert.equal(N.newOrder(Object.assign({ asQuote: true }, input), ctx({ numberOwed: OWN })).numberOwed, undefined);
  const online = N.newOrder(input, Object.assign(ctx({ numberOwed: OWN }), { offline: false }));
  assert.equal(online.numberOwed, undefined, 'a computer numbers its own job when it makes it');
  assert.ok(online.invoiceNumber);
});

test('a phone\'s offline reprint carries the mark through', () => {
  const log = [{ id: 'INV-2026-0004-ab12', status: 'qc', client: 'A', invoiceNumber: 'INV-2026-0004', project: 'Job', parts: [{ name: 'a', material: 'PLA', baseCost: 100, printTime: 4, qty: 1 }] }];
  const base = { settings: { invNumNext: 5, invNumYear: 2026 }, now: new Date('2026-12-18T09:00:00Z'), tokens: { id: new Uint8Array(8).fill(9) }, offline: true };
  assert.equal(Reprint.create('INV-2026-0004-ab12', log, Object.assign({ numberOwed: OWN }, base)).order.numberOwed, OWN);
  assert.equal(Reprint.create('INV-2026-0004-ab12', log, base).order.numberOwed, undefined);
  const online = Reprint.create('INV-2026-0004-ab12', log, Object.assign({}, base, { offline: false, numberOwed: OWN }));
  assert.equal(online.order.numberOwed, undefined);
});

test('the desktop\'s LAN fold numbers a phone job on arrival, from this computer\'s counter', () => {
  const book = { settings: { invNumNext: 8, invNumYear: 2026 }, printLog: [] };
  const job = { id: 'INV-2026-1766000000001-aaaa', status: 'pending', numberOwed: OWN, rev: 1 };
  const r = Deltas.fold(book, { deltas: [{ collection: 'printLog', record: job }], tombstones: [] }, { now: '2026-12-18T09:00:00Z', computer: OWN });
  assert.equal(r.status, undefined);
  const o = byId(r.store.printLog, job.id);
  assert.equal(o.invoiceNumber, 'INV-2026-0008');
  assert.equal(o.numberOwed, undefined);
  assert.equal(r.store.settings.invNumNext, 9);
  assert.ok(r.collections.includes('printLog') && r.collections.includes('settings'), 'the window is told both changed');
});

test('a phone\'s edit made before it pulled the number never takes it away (LAN fold)', () => {
  const numbered = { id: 'J1', status: 'pending', rev: 2, invoiceNumber: 'INV-2026-0008', invoiceNum: 'INV-2026-0008' };
  const book = { settings: { invNumNext: 9, invNumYear: 2026 }, printLog: [numbered] };
  const stale = { id: 'J1', status: 'printing', numberOwed: OWN, rev: 3 };
  const r = Deltas.fold(book, { deltas: [{ collection: 'printLog', record: stale }], tombstones: [] }, { now: '2026-12-18T09:00:00Z', computer: OWN });
  const o = byId(r.store.printLog, 'J1');
  assert.equal(o.status, 'printing', 'the phone\'s edit is taken');
  assert.equal(o.invoiceNumber, 'INV-2026-0008', 'and the number kept');
  assert.equal(o.numberOwed, undefined);
  assert.equal(r.store.settings.invNumNext, 9, 'no second number');
});

test('a cloud merge never takes a number away either', () => {
  const local = { printLog: [{ id: 'J1', status: 'pending', rev: 2, invoiceNumber: 'INV-2026-0008', invoiceNum: 'INV-2026-0008' }] };
  const server = { printLog: [{ id: 'J1', status: 'printing', numberOwed: OWN, rev: 3 }] };
  const m = Inbox.merge(local, server);
  const o = byId(m.store.printLog, 'J1');
  assert.equal(o.status, 'printing');
  assert.equal(o.invoiceNumber, 'INV-2026-0008');
  assert.deepEqual(m.keptNumbers, ['J1']);
});

test('main\'s ensure (the desktop\'s cloud path) numbers a marked job and clears the mark', () => {
  const book = { settings: { invNumNext: 3, invNumYear: 2026 }, printLog: [{ id: 'P1', status: 'pending', numberOwed: OWN }] };
  assert.equal(numbersOp(book, { op: 'ensure', orderId: 'P1' }, new Date('2026-12-18T09:00:00Z'), { computer: 'pc-ffffffffffffffff' }).result.number, null, 'not this computer\'s to number');
  const { book: next, result } = numbersOp(book, { op: 'ensure', orderId: 'P1' }, new Date('2026-12-18T09:00:00Z'), { computer: OWN });
  assert.equal(result.number, 'INV-2026-0003');
  assert.equal(next.printLog[0].numberOwed, undefined);
  assert.equal(next.settings.invNumNext, 4);
});

test('a window save over a numbered job drops the mark with the number kept', () => {
  const kept = N.keepIssuedFromDisk({ id: 'P1', numberOwed: OWN, status: 'qc' }, { id: 'P1', invoiceNumber: 'INV-2026-0003' });
  assert.equal(kept.invoiceNumber, 'INV-2026-0003');
  assert.equal(kept.numberOwed, undefined);
});

test('the fold names the jobs it numbered, for the window to stamp and send on', () => {
  const book = { settings: { invNumNext: 8, invNumYear: 2026 }, printLog: [] };
  const job = { id: 'INV-2026-1766000000001-aaaa', status: 'pending', numberOwed: OWN, rev: 1 };
  const r = Deltas.fold(book, { deltas: [{ collection: 'printLog', record: job }], tombstones: [] }, { now: '2026-12-18T09:00:00Z', computer: OWN });
  assert.deepEqual(r.numbered, [job.id]);
});

test('a retried push of the phone\'s copy, number aside the same, keeps no loss', () => {
  const sent = { id: 'P1', status: 'pending', numberOwed: OWN, rev: 1, updatedAt: '2026-12-18T08:00:00.000Z' };
  const book = { settings: { invNumNext: 8, invNumYear: 2026 }, printLog: [] };
  const first = Deltas.fold(book, { deltas: [{ collection: 'printLog', record: sent }], tombstones: [] }, { now: '2026-12-18T09:00:00Z', computer: OWN });
  const again = Deltas.fold(JSON.parse(JSON.stringify(first.store)), { deltas: [{ collection: 'printLog', record: sent }], tombstones: [] }, { now: '2026-12-18T09:01:00Z', computer: OWN });
  assert.equal(byId(again.store.printLog, 'P1').invoiceNumber, 'INV-2026-0008');
  assert.equal(again.store.settings.invNumNext, 9, 'one number, once');
  assert.deepEqual(again.losses, []);
});

test('the fold on another computer numbers nothing, and still keeps a number that came back', () => {
  const book = { settings: { invNumNext: 8, invNumYear: 2026 }, printLog: [] };
  const job = { id: 'INV-2026-1766000000001-aaaa', status: 'pending', numberOwed: OWN, rev: 1 };
  const r = Deltas.fold(book, { deltas: [{ collection: 'printLog', record: job }], tombstones: [] }, { now: '2026-12-18T09:00:00Z', computer: 'mac-0000000000000001' });
  assert.equal(byId(r.store.printLog, job.id).invoiceNumber, undefined);
  assert.equal(r.store.settings.invNumNext, 8);
  assert.deepEqual(r.numbered, []);
});
