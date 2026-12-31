'use strict';
/**
 * PHONE JOBS NUMBERED HERE INSTEAD (adopt; Dev Hub for Turki, Dec 20, Figma 396-151; Fable on #3497).
 *
 * lib/order-new.js adoptable / adopt / markSeen / isoMs / dateMs, held to
 * test/fixtures/order-adopt-vectors.json (the Mac ports the same file); lib/main/owed-seen.js, this
 * computer's own record of first sight; and main's `adopt` numbering op and `hub:owed-seen`.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const N = require('../lib/order-new.js');
const { numbersOp, registerInvoiceNumbers } = require('../lib/main/invoice-numbers.js');
const { createOwedSeen } = require('../lib/main/owed-seen.js');
const V = require('./fixtures/order-adopt-vectors.json');

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const at = (n) => (n == null ? undefined : new Date(n));

test('the vectors cover every rule, and Fable\'s edge cases', () => {
  assert.ok(V.adoptable.length >= 10 && V.adopt.length >= 10 && V.markSeen.length >= 6);
  const iso = new Map(V.isoMs.map((v) => [v.input, v.expect]));
  for (const k of ['2026-12-19T12:00Z', '2026-12-19T12:00:00.123456Z', '2026-12-19T12:00:00.123456789Z', '2026-12-19T09:00:00-03:00']) {
    assert.equal(typeof iso.get(k), 'number', k);
  }
  assert.equal(iso.get('2026-02-30T00:00:00Z'), null, 'an impossible day is refused, not rolled into March');
  assert.equal(V.dateMs.find((v) => v.input === '2026-02-30').expect, null);
  assert.ok(V.adopt.some((v) => /cancelled job and a quote/.test(v.name)));
  for (const v of V.adopt) for (const l of v.expect.log) {
    assert.equal(l.numberedOnArrival, v.expect.given.some((g) => g.id === l.id), `${v.name}: ${l.id} flagged exactly when adopted`);
  }
});

for (const v of V.isoMs) test(`isoMs: ${JSON.stringify(v.input)}`, () => assert.equal(N.isoMs(v.input), v.expect));
for (const v of V.dateMs) test(`dateMs: ${JSON.stringify(v.input)}`, () => assert.equal(N.dateMs(v.input), v.expect));

test('isoMs agrees with Date.parse wherever the day is a real one', () => {
  for (const v of V.isoMs) if (v.expect != null) assert.equal(v.expect, Date.parse(v.input), v.input);
});

for (const v of V.markSeen) {
  test(`markSeen: ${v.name}`, () => {
    const seen = clone(v.seen);
    const got = N.markSeen(seen, clone(v.book), v.self, at(v.now));
    assert.deepEqual(got, v.expect);
    assert.deepEqual(seen, clone(v.seen), 'the record handed in is not changed');
  });
}

for (const v of V.adoptable) {
  test(`adoptable: ${v.name}`, () => {
    assert.deepEqual(N.adoptable(clone(v.book), v.self == null ? undefined : v.self, at(v.now), clone(v.seen), clone(v.linked)), v.expect);
  });
}

for (const v of V.adopt) {
  test(`adopt: ${v.name}`, () => {
    const book = clone(v.book);
    const given = N.adopt(book, v.self, v.computer, v.ids, v.year, new Date(v.now), clone(v.seen));
    assert.deepEqual(given, v.expect.given);
    assert.deepEqual(book.printLog.map((o) => ({ id: o.id, invoiceNumber: o.invoiceNumber || null, invoiceNum: o.invoiceNum || null,
      numberOwed: o.numberOwed == null ? null : o.numberOwed, numberedOnArrival: o.numberedOnArrival === true })), v.expect.log);
    assert.equal(book.settings.invNumNext, v.expect.invNumNext);
  });
}

test('order-new.js never names a settings key the Mac keeps out of its rules (RuleSettingsGuardTests)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'order-new.js'), 'utf8');
  for (const k of ['bizLogo', 'printLibrary', 'libraryGroups']) assert.ok(!src.includes(k), k);
});

test('a numbered job is a new object; the others are the same objects', () => {
  const v = V.adopt[0];
  const book = clone(v.book);
  const before = book.printLog.slice();
  N.adopt(book, v.self, v.computer, v.ids, v.year, new Date(v.now), clone(v.seen));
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
      const given = N.adopt(book, v.self, row.computer, row.ready, 2026, new Date(v.now), clone(v.seen));
      assert.deepEqual(given.map((g) => g.id), row.ready, `${v.name}: ${row.computer}`);
    }
  }
});

const NOW = new Date('2026-12-20T12:00:00.000Z');
const DAY = 86400e3;
const book = () => ({
  settings: { invNumPrefix: 'INV', invNumNext: 42, invNumFormat: '{prefix}-{year}-{seq4}', invNumYear: 2026 },
  clients: [],
  printLog: [
    { id: 'P2', status: 'pending', numberOwed: 'pc-a', timestamp: '2026-12-12T09:00:00.000Z' },
    { id: 'P1', status: 'completed', numberOwed: 'pc-a', date: '2026-12-10' },
    { id: 'Y', status: 'pending', numberOwed: 'pc-a', timestamp: '2026-12-01T06:00:00.000Z' },
  ],
});
const seenOld = () => ({ P1: NOW - 3 * DAY, P2: NOW - 2 * DAY, Y: NOW - 3600e3 });

test('main numbers them in its write, oldest first, and hands the window each job\'s fields', () => {
  const cur = book();
  const out = numbersOp(cur, { op: 'adopt', computer: 'pc-a', ids: ['P1', 'P2', 'Y'], expect: ['INV-2026-0042', 'INV-2026-0043'] },
    NOW, { computer: 'pc-this', seen: seenOld() });
  assert.equal(out.result.ok, true);
  assert.deepEqual(out.result.given.map((g) => [g.id, g.number]), [['P1', 'INV-2026-0042'], ['P2', 'INV-2026-0043']]);
  for (const g of out.result.given) {
    assert.equal(g.fields.invoiceNumber, g.number);
    assert.equal(g.fields.invoiceNum, g.number);
    assert.ok(!('numberOwed' in g.fields), 'the marker is gone from what the window takes');
    assert.equal(g.fields.numberedOnArrival, true, 'prints its number, not the phone id (#3493)');
  }
  assert.equal(out.result.counters.invNumNext, 44);
  assert.equal(out.book.settings.invNumNext, 44);
  assert.equal(out.book.printLog.find((o) => o.id === 'P1').numberedOnArrival, true);
  assert.equal(out.book.printLog.find((o) => o.id === 'Y').numberedOnArrival, undefined, 'not numbered, not flagged');
  assert.equal(out.book.printLog.find((o) => o.id === 'Y').numberOwed, 'pc-a', 'seen an hour ago: stays owed, however old the job');
  assert.equal(cur.printLog[0].invoiceNumber, undefined, 'the book handed in is not changed in place');
  assert.equal(cur.settings.invNumNext, 42);
  assert.deepEqual(out.seen, { Y: NOW - 3600e3 }, 'the numbered ones leave the record');
});

test('main refuses `changed` when the numbers differ from the ones the shop was told, and writes nothing', () => {
  const cur = book();
  for (const expect of [['INV-2026-0041', 'INV-2026-0042'], ['INV-2026-0042'], ['INV-2026-0042', 'INV-2026-0043', 'INV-2026-0044'], undefined, 'INV-2026-0042']) {
    const out = numbersOp(cur, { op: 'adopt', computer: 'pc-a', ids: ['P1', 'P2'], expect }, NOW, { computer: 'pc-this', seen: seenOld() });
    assert.deepEqual({ ...out.result }, { ok: false, error: 'changed' }, JSON.stringify(expect));
    assert.equal(out.book, cur);
  }
});

test('main records first sight in the same write: a job it had not seen is stamped now and not numbered', () => {
  const cur = book();
  const out = numbersOp(cur, { op: 'adopt', computer: 'pc-a', ids: ['P1', 'P2'], expect: ['INV-2026-0042'] }, NOW,
    { computer: 'pc-this', seen: { P1: NOW - 3 * DAY } });
  assert.equal(out.result.ok, true);
  assert.deepEqual(out.result.given.map((g) => g.id), ['P1']);
  assert.deepEqual(out.seen, { P2: +NOW, Y: +NOW }, 'P2 and Y first seen now; P1, numbered, gone');
});

test('main refuses without an id of its own, and writes nothing when nothing is numbered', () => {
  const cur = book();
  const none = numbersOp(cur, { op: 'adopt', computer: 'pc-a', ids: ['P1'], expect: [] }, NOW, { seen: seenOld() });
  assert.deepEqual({ ...none.result }, { ok: false, error: 'no_computer' });
  assert.equal(none.book, cur);
  const own = numbersOp(cur, { op: 'adopt', computer: 'pc-a', ids: ['P1'], expect: [] }, NOW, { computer: 'pc-a', seen: seenOld() });
  assert.equal(own.result.ok, true);
  assert.deepEqual(own.result.given, []);
  assert.equal(own.book, cur, 'nothing written');
  const same = numbersOp(cur, { op: 'adopt', computer: 'pc-a', ids: ['Y'], expect: [] }, NOW, { computer: 'pc-this', seen: seenOld() });
  assert.equal(same.result.ok, true);
  assert.equal(same.seen, undefined, 'nothing numbered, nothing new seen: the record is not rewritten');
});

test('the record lives in this computer\'s folder, written whole; a missing or broken file is an empty record', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owed-seen-'));
  try {
    const store = createOwedSeen({ userDataDir: () => dir, fs, path });
    assert.deepEqual(store.read(), {});
    assert.equal(store.write({ A: 1, B: 2 }), true);
    assert.deepEqual(store.read(), { A: 1, B: 2 });
    assert.deepEqual(fs.readdirSync(dir), ['owed-first-seen.json'], 'no temporary file left behind');
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'owed-first-seen.json')).mode & 0o777, 0o600);
    fs.writeFileSync(path.join(dir, 'owed-first-seen.json'), '{"seen":{"A":"x","B":3,"C":null}}');
    assert.deepEqual(store.read(), { B: 3 }, 'only times are kept');
    for (const bad of ['not json', '[]', '{"seen":[]}', '{}']) {
      fs.writeFileSync(path.join(dir, 'owed-first-seen.json'), bad);
      assert.deepEqual(store.read(), {}, bad);
    }
    const gone = createOwedSeen({ userDataDir: () => path.join(dir, 'missing', 'deeper'), fs, path });
    assert.equal(gone.write({ A: 1 }), false, 'a write that cannot land says so');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** registerInvoiceNumbers against a fake ipcMain and an in-memory book and record. */
function wired({ computer = 'pc-this', seen = {}, disk = book() } = {}) {
  const handlers = {};
  const state = { seen: clone(seen), writes: 0, book: disk };
  registerInvoiceNumbers({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    updateStoreOnDisk: async (mutate) => { state.book = mutate(state.book); },
    bookExists: () => true,
    computerId: () => computer,
    owedSeen: { read: () => clone(state.seen), write: (s) => { state.seen = clone(s); state.writes++; return true; } },
    readBook: () => clone(state.book),
  });
  return { handlers, state };
}

test('hub:owed-seen brings the record up to date from the book on disk, and only writes when it changed', async () => {
  const { handlers, state } = wired({ seen: { P1: 5 } });
  const r = await handlers['hub:owed-seen']();
  assert.equal(r.ok, true);
  assert.equal(r.seen.P1, 5, 'an earlier sight is kept');
  assert.ok(r.seen.P2 > Date.now() - 60e3 && r.seen.Y > Date.now() - 60e3, 'new ones are seen now');
  assert.equal(state.writes, 1);
  await handlers['hub:owed-seen']();
  assert.equal(state.writes, 1, 'nothing new: not written again');
  assert.equal(state.book.printLog[0].invoiceNumber, undefined, 'the book is not written');
});

test('hub:owed-seen refuses without an id of its own or a book', async () => {
  assert.deepEqual(await wired({ computer: '' }).handlers['hub:owed-seen'](), { ok: false, error: 'no_computer' });
  const w = wired();
  w.state.book = null;
  assert.deepEqual(await w.handlers['hub:owed-seen'](), { ok: false, error: 'no_book' });
});

test('hub:numbers adopt reads the record, numbers, and saves what it newly saw', async () => {
  const old = Date.now() - 3 * DAY;
  // This handler reads the real clock, and a new year starts its numbers again: the book is in this year's.
  const year = new Date().getFullYear();
  const disk = book();
  disk.settings.invNumYear = year;
  const { handlers, state } = wired({ seen: { P1: old }, disk });
  const r = await handlers['hub:numbers'](null, { op: 'adopt', computer: 'pc-a', ids: ['P1', 'P2'], expect: [`INV-${year}-0042`] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.given.map((g) => g.id), ['P1']);
  assert.equal(state.book.printLog.find((o) => o.id === 'P1').invoiceNumber, `INV-${year}-0042`);
  assert.equal(state.seen.P1, undefined, 'numbered: no longer waiting, dropped from the record');
  assert.ok(state.seen.P2 > Date.now() - 60e3);
  assert.equal(state.writes, 1);
});

test('an adopted job\'s paper prints the number it was given here, not the phone\'s id (#3493)', () => {
  const D = require('../lib/invoice-document.js');
  const out = numbersOp(book(), { op: 'adopt', computer: 'pc-a', ids: ['P1'], expect: ['INV-2026-0042'] }, NOW,
    { computer: 'pc-this', seen: seenOld() });
  assert.equal(out.result.ok, true);
  const p1 = out.book.printLog.find((o) => o.id === 'P1');
  assert.equal(D.documentNumber(p1, out.book.settings), 'INV-2026-0042');
  const still = out.book.printLog.find((o) => o.id === 'Y');
  assert.equal(D.documentNumber(still, out.book.settings), 'Y', 'not adopted: no number to print');
});
