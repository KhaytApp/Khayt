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
global.KhaytOrderNew = global.KhaytOrderNew || N;
const Doc = require('../lib/invoice-document.js');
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
      assert.equal(o.numberedOnArrival, true, 'and the flag the paper prints by stays');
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
    assert.equal(order.numberedOnArrival === true, v.numberedOnArrival, 'numberedOnArrival');
  });
}

// What the accountant sees: a phone job still owed its number is no invoice yet (Fable, #3493).
const Rows = require('../lib/accounting-rows.js');
for (const v of V.accounting) {
  test(`accounting: ${v.name}`, () => {
    assert.equal(Rows.isInvoice(copy(v.order)), v.isInvoice);
  });
}

// What the paper prints (PR C found the gap): a phone job numbered on arrival prints that number.
for (const v of V.document) {
  test(`document: ${v.name}`, () => {
    assert.equal(Doc.documentNumber(copy(v.order), copy(v.settings)), v.prints);
  });
}

test('renumber: a job numbered on arrival is renumbered by its invoice number only, flag kept', () => {
  const order = { id: 'INV-2026-1766000000001-aaaa', status: 'pending', invoiceNumber: 'INV-2026-0012',
                  invoiceNum: 'INV-2026-0012', numberedOnArrival: true };
  const settings = { invPrefix: 'ATH', invNumNext: 20, invNumYear: 2026 };
  const given = N.renumber(order, settings, [order], 2026, []);
  assert.equal(given, 'INV-2026-0020');
  assert.equal(order.invoiceNumber, 'INV-2026-0020');
  assert.equal(order.jobNumber, undefined, 'no ATH- job number: the paper prints the invoice number');
  assert.equal(order.numberedOnArrival, true);
  assert.equal(Doc.documentNumber(order, settings), 'INV-2026-0020', 'the paper prints what renumber gave');
  assert.equal(order.renumberedFrom, 'INV-2026-0012');
});

test('renumber: a marked job numbered there is numbered on arrival, and the undo takes the flag back', () => {
  const order = { id: 'INV-2026-1766000000001-aaaa', status: 'pending', numberOwed: OWN };
  const settings = { invNumNext: 5, invNumYear: 2026 };
  const before = N.renumberSnapshot(order, settings);
  assert.equal(N.renumber(order, settings, [order], 2026, []), 'INV-2026-0005');
  assert.equal(order.numberedOnArrival, true);
  assert.equal(order.numberOwed, undefined);
  N.undoRenumber(order, settings, before, N.renumberSnapshot(order, settings));
  assert.equal(order.numberedOnArrival, undefined, 'back as it was');
  assert.equal(order.numberOwed, OWN);
});

test('renumber: a plain phone job without the flag keeps the ATH rule', () => {
  const order = { id: 'ATH-2026-1766000000002-bbbb', status: 'pending' };
  const settings = { invPrefix: 'ATH', invNumNext: 7, invNumYear: 2026 };
  assert.equal(N.renumber(order, settings, [order], 2026, []), 'ATH-2026-0007');
  assert.equal(order.numberedOnArrival, undefined);
});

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

// A marker dropped by the merge or the fold is named, so the host stamps the job and the cleared copy
// reaches the phones (Fable, Mac #3481 review).
for (const v of V.dropMarkers) {
  const check = (log, where) => {
    for (const [id, want] of Object.entries(v.expect)) {
      const o = byId(log, id);
      assert.ok(o, `${where}: ${id} is in the book`);
      for (const [k, x] of Object.entries(want)) assert.deepEqual(o[k] === undefined ? null : o[k], x, `${where}: ${id}.${k}`);
    }
  };
  test(`dropMarkers (cloud merge): ${v.name}`, () => {
    const m = Inbox.merge({ printLog: copy(v.book) }, { printLog: copy(v.incoming) });
    assert.deepEqual(m.droppedMarkers, v.droppedMarkers);
    assert.deepEqual(m.keptNumbers, v.keptNumbers);
    check(m.store.printLog, 'merge');
  });
  test(`dropMarkers (LAN fold): ${v.name}`, () => {
    const r = Deltas.fold({ settings: { invNumNext: 9, invNumYear: 2026 }, printLog: copy(v.book) },
      { deltas: v.incoming.map((record) => ({ collection: 'printLog', record: copy(record) })), tombstones: [] },
      { now: '2026-12-18T09:00:00Z', computer: 'mac-0000000000000001' });
    assert.equal(r.status, undefined);
    assert.deepEqual(r.droppedMarkers, v.droppedMarkers);
    assert.deepEqual(r.numbered, v.stamp, 'the jobs the window stamps and sends on');
    if (v.stamp.length) assert.ok(r.collections.includes('printLog'));
    check(r.store.printLog, 'fold');
  });
}

test('the cloud pull stamps a job whose marker the merge dropped (renderer/cloud-sync.js)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../renderer/cloud-sync.js'), 'utf8');
  const at = src.indexOf("markChanged('printLog', merged.droppedMarkers)");
  assert.ok(at > 0, 'droppedMarkers are marked changed');
  assert.ok(at > src.indexOf('seedIndex(deps.buildSnapshot())') && at < src.indexOf('deps.save();', at),
    'after the baseline is seeded and before the save, so the save gives them a new rev');
});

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
  const log = [{ id: 'INV-2026-0004-ab12', status: 'qc', client: 'A', invoiceNumber: 'INV-2026-0004', project: 'Job', parts: [{ name: 'a', material: 'PLA', baseCost: 100, printTime: 4, wearRate: 25, qty: 1 }] }];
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

// ── #3446 re-review (Fable, Dec 19): exp.js / exp2.js as tests ────────────────────────────────

test('MED 1: a stale marked copy with older parts and payments is a loss, not a retried push', () => {
  const held = { id: 'J1', status: 'pending', rev: 5, invoiceNumber: 'INV-2026-0008', invoiceNum: 'INV-2026-0008',
    parts: [{ name: 'a', qty: 5, baseCost: 900, material: 'PETG' }], payments: [{ amount: 500, method: 'cash' }] };
  const stale = { id: 'J1', status: 'pending', rev: 6, numberOwed: OWN,
    parts: [{ name: 'a', qty: 1, baseCost: 100, material: 'PLA' }], payments: [{ amount: 0, method: 'cash' }] };
  const r = Deltas.fold({ settings: { invNumNext: 9, invNumYear: 2026 }, printLog: [copy(held)] },
    { deltas: [{ collection: 'printLog', record: stale, baseRev: 1 }], tombstones: [] }, { now: '2026-12-18T09:00:00Z', computer: OWN });
  assert.deepEqual(r.losses.map((l) => [l.kind, l.recordId]), [['replaced', 'J1']], 'the shop\'s qty 5 and payment of 500 were replaced');
  assert.equal(byId(r.store.printLog, 'J1').invoiceNumber, 'INV-2026-0008', 'the number is kept all the same');
  // The control: the same edit with no number involved reports the same loss.
  const held2 = copy(held); delete held2.invoiceNumber; delete held2.invoiceNum;
  const stale2 = copy(stale); delete stale2.numberOwed;
  const r2 = Deltas.fold({ settings: {}, printLog: [held2] }, { deltas: [{ collection: 'printLog', record: stale2, baseRev: 1 }], tombstones: [] },
    { now: '2026-12-18T09:00:00Z', computer: OWN });
  assert.deepEqual(r2.losses.map((l) => [l.kind, l.recordId]), [['replaced', 'J1']]);
});

test('MED 2: a stale UNMARKED copy never drops an issued number (LAN fold and cloud merge)', () => {
  const book = { settings: { invNumNext: 9, invNumYear: 2026 }, printLog: [{ id: 'J1', status: 'pending', rev: 2, invoiceNumber: 'INV-2026-0008', invoiceNum: 'INV-2026-0008' }] };
  for (const mark of [undefined, true, 'bad id!']) {
    const stale = { id: 'J1', status: 'printing', rev: 3 };
    if (mark !== undefined) stale.numberOwed = mark;
    const r = Deltas.fold(copy(book), { deltas: [{ collection: 'printLog', record: stale }], tombstones: [] }, { now: '2026-12-18T09:00:00Z', computer: OWN });
    const o = byId(r.store.printLog, 'J1');
    assert.equal(o.invoiceNumber, 'INV-2026-0008', `LAN, marker ${JSON.stringify(mark)}`);
    assert.equal(o.status, 'printing');
    assert.equal(r.store.settings.invNumNext, 9, 'no second number');
    const m = Inbox.merge(copy({ printLog: book.printLog }), { printLog: [copy(stale)] });
    assert.equal(byId(m.store.printLog, 'J1').invoiceNumber, 'INV-2026-0008', `cloud, marker ${JSON.stringify(mark)}`);
    assert.deepEqual(m.keptNumbers, ['J1']);
  }
});

test('LOW 1: a marker an edit adds to a legacy job the book held is not honoured', () => {
  const legacy = { id: 'INV-2026-1766000000001-aaaa', status: 'done', rev: 2, invoiceNumber: null };
  const edit = Object.assign({}, legacy, { rev: 3, numberOwed: OWN });
  const r = Deltas.fold({ settings: { invNumNext: 9, invNumYear: 2026 }, printLog: [copy(legacy)] },
    { deltas: [{ collection: 'printLog', record: edit, baseRev: 2 }], tombstones: [] }, { now: '2026-12-18T09:00:00Z', computer: OWN });
  const o = byId(r.store.printLog, legacy.id);
  assert.equal(o.invoiceNumber, null, 'its id stays its number');
  assert.equal(o.numberOwed, undefined, 'and the marker is dropped');
  assert.equal(r.store.settings.invNumNext, 9);
  const m = Inbox.merge({ printLog: [copy(legacy)] }, { printLog: [copy(edit)] });
  assert.equal(byId(m.store.printLog, legacy.id).numberOwed, undefined, 'the cloud merge drops it too');
  // A job new to the book, or one already marked, keeps its marker.
  assert.deepEqual(N.dropAddedMarkers([{ id: 'N1', numberOwed: OWN }], []), []);
  assert.deepEqual(N.dropAddedMarkers([{ id: 'M1', numberOwed: OWN, rev: 2 }], [{ id: 'M1', numberOwed: OWN }]), []);
});

test('LOW 3: the renumber tool on a non-owner clears the marker, and its undo puts it back', () => {
  const job = { id: 'P1', status: 'pending', numberOwed: OWN };
  const book = { settings: { invNumNext: 3, invNumYear: 2026 }, printLog: [job] };
  const out = numbersOp(book, { op: 'renumber', order: copy(job) }, new Date('2026-12-18T09:00:00Z'), { computer: 'pc-ffffffffffffffff' });
  assert.equal(out.result.ok, true);
  assert.equal(out.result.owedCleared, true, 'the window is told to drop the marker');
  assert.equal(out.result.fields.numberOwed, undefined);
  const local = copy(job);
  assert.ok(N.renumber(local, { invNumNext: 3, invNumYear: 2026 }, [local], 2026, []));
  assert.equal(local.numberOwed, undefined, 'the window\'s own renumber clears it too');
  const back = copy(local);
  N.undoRenumber(back, {}, out.result.before, out.result.after);
  assert.equal(back.numberOwed, OWN, 'undone: owed again, as it was');
});

test('main\'s renumber undo never gives the number back to the counter: a gap, never a duplicate (Dev Hub for Turki, #3446)', () => {
  const job = { id: 'X', status: 'pending', jobNumber: 'INV-2026-0007', invoiceNumber: 'INV-2026-0007', invoiceNum: 'INV-2026-0007' };
  const book = { settings: { invNumNext: 20, invNumYear: 2026 }, printLog: [job] };
  const at = new Date('2026-12-18T09:00:00Z');
  const re = numbersOp(book, { op: 'renumber', order: copy(job) }, at, { computer: OWN });
  assert.equal(re.result.ok, true);
  const given = re.result.given;
  const saved = copy(re.book);
  saved.printLog[0] = Object.assign({}, saved.printLog[0], re.result.fields);
  const counter = saved.settings.invNumNext;
  const un = numbersOp(saved, { op: 'undoRenumber', orderId: 'X', before: re.result.before, after: re.result.after }, at, { computer: OWN });
  assert.equal(un.result.ok, true);
  assert.equal(un.book.printLog[0].invoiceNumber, 'INV-2026-0007', 'the job\'s previous number is back');
  assert.equal(un.book.settings.invNumNext, counter, 'the counter stays past the withdrawn number');
  const next = numbersOp(un.book, { op: 'invoice' }, at, { computer: OWN }).result.number;
  assert.notEqual(next, given, `${given} is never printed on a second job`);
});
