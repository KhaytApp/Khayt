'use strict';
/**
 * PHONE JOBS NUMBERED HERE INSTEAD (adopt; Dev Hub for Turki, Dec 20, Figma 396-151).
 *
 * lib/order-new.js adoptable / adopt, held to test/fixtures/order-adopt-vectors.json (the Mac ports
 * the same file), and main's `adopt` numbering op (lib/main/invoice-numbers.js), which gives the
 * numbers inside the store's write.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const N = require('../lib/order-new.js');
const { numbersOp } = require('../lib/main/invoice-numbers.js');
const V = require('./fixtures/order-adopt-vectors.json');

const clone = (v) => JSON.parse(JSON.stringify(v));

test('the vectors cover both rules', () => {
  assert.ok(V.adoptable.length >= 8 && V.adopt.length >= 8);
});

for (const v of V.adoptable) {
  test(`adoptable: ${v.name}`, () => {
    const got = N.adoptable(clone(v.book), v.self == null ? undefined : v.self, v.now == null ? undefined : new Date(v.now));
    assert.deepEqual(got, v.expect);
  });
}

for (const v of V.adopt) {
  test(`adopt: ${v.name}`, () => {
    const book = clone(v.book);
    const given = N.adopt(book, v.self, v.computer, v.ids, v.year, new Date(v.now));
    assert.deepEqual(given, v.expect.given);
    assert.deepEqual(book.printLog.map((o) => ({ id: o.id, invoiceNumber: o.invoiceNumber || null, invoiceNum: o.invoiceNum || null, numberOwed: o.numberOwed == null ? null : o.numberOwed })), v.expect.log);
    assert.equal(book.settings.invNumNext, v.expect.invNumNext);
  });
}

test('a numbered job is a new object; the others are the same objects', () => {
  const v = V.adopt[0];
  const book = clone(v.book);
  const before = book.printLog.slice();
  N.adopt(book, v.self, v.computer, v.ids, v.year, new Date(v.now));
  book.printLog.forEach((o, i) => {
    if (o.invoiceNumber) assert.notEqual(o, before[i], `${o.id} is copied, not changed in place`);
    else assert.equal(o, before[i], `${o.id} is untouched`);
  });
});

test('the ask and the run agree: numbering what adoptable called ready numbers all of it', () => {
  for (const v of V.adoptable) {
    if (!v.book || v.self == null || v.now == null) continue;
    for (const row of v.expect) {
      const book = clone(v.book);
      book.clients = [];
      const given = N.adopt(book, v.self, row.computer, row.ready, 2026, new Date(v.now));
      assert.deepEqual(given.map((g) => g.id), row.ready, `${v.name}: ${row.computer}`);
    }
  }
});

const NOW = new Date('2026-12-20T12:00:00.000Z');
const book = () => ({
  settings: { invNumPrefix: 'INV', invNumNext: 42, invNumFormat: '{prefix}-{year}-{seq4}', invNumYear: 2026 },
  clients: [],
  printLog: [
    { id: 'P2', status: 'pending', numberOwed: 'pc-a', timestamp: '2026-12-12T09:00:00.000Z' },
    { id: 'P1', status: 'completed', numberOwed: 'pc-a', date: '2026-12-10' },
    { id: 'Y', status: 'pending', numberOwed: 'pc-a', timestamp: '2026-12-20T06:00:00.000Z' },
  ],
});

test('main numbers them in its write, oldest first, and hands the window each job\'s fields', () => {
  const cur = book();
  const out = numbersOp(cur, { op: 'adopt', computer: 'pc-a', ids: ['P1', 'P2', 'Y'] }, NOW, { computer: 'pc-this' });
  assert.equal(out.result.ok, true);
  assert.deepEqual(out.result.given.map((g) => [g.id, g.number]), [['P1', 'INV-2026-0042'], ['P2', 'INV-2026-0043']]);
  for (const g of out.result.given) {
    assert.equal(g.fields.invoiceNumber, g.number);
    assert.equal(g.fields.invoiceNum, g.number);
    assert.ok(!('numberOwed' in g.fields), 'the marker is gone from what the window takes');
  }
  assert.equal(out.result.counters.invNumNext, 44);
  assert.equal(out.book.settings.invNumNext, 44);
  const y = out.book.printLog.find((o) => o.id === 'Y');
  assert.equal(y.numberOwed, 'pc-a', 'a job under a day old stays owed');
  assert.equal(cur.printLog[0].invoiceNumber, undefined, 'the book handed in is not changed in place');
  assert.equal(cur.settings.invNumNext, 42);
});

test('main refuses without an id of its own, and writes nothing when nothing is numbered', () => {
  const cur = book();
  const none = numbersOp(cur, { op: 'adopt', computer: 'pc-a', ids: ['P1'] }, NOW, {});
  assert.deepEqual({ ...none.result }, { ok: false, error: 'no_computer' });
  assert.equal(none.book, cur);
  const own = numbersOp(cur, { op: 'adopt', computer: 'pc-a', ids: ['P1'] }, NOW, { computer: 'pc-a' });
  assert.equal(own.result.ok, true);
  assert.deepEqual(own.result.given, []);
  assert.equal(own.book, cur, 'nothing written');
  const young = numbersOp(cur, { op: 'adopt', computer: 'pc-a', ids: ['Y'] }, NOW, { computer: 'pc-this' });
  assert.deepEqual(young.result.given, []);
  assert.equal(young.book, cur);
});

test('madeAt reads a zoned ISO time or a plain date, nothing looser', () => {
  assert.equal(N.madeAt({ timestamp: '2026-12-19T15:00:00+03:00' }), Date.parse('2026-12-19T12:00:00Z'));
  assert.equal(N.madeAt({ timestamp: '2026-12-19T12:00:00.123456Z' }), Date.parse('2026-12-19T12:00:00.123Z'));
  assert.equal(N.madeAt({ date: '2026-12-10' }), Date.parse('2026-12-10T00:00:00Z'));
  assert.equal(N.madeAt({ timestamp: '2026-12-19T12:00:00', date: '2026-12-10' }), Date.parse('2026-12-10T00:00:00Z'));
  for (const o of [{}, { timestamp: 'Dec 1 2026' }, { date: '10/12/2026' }, { timestamp: 5 }, null]) assert.equal(N.madeAt(o), null);
  assert.equal(N.ADOPT_AFTER_MS, 86400000);
});
