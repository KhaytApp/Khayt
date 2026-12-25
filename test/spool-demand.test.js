'use strict';
/** The demand card, the reorder list, the shelf and the over-commit check read one rule (lib/reorder.js partDraws, reserves). */
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const R = require('../lib/reorder.js');
const { partGramsConsumed, claimsFor } = require('../lib/order-deduction.js');
const { text, file } = require('../scripts/write-spool-demand-vectors.js');
const cases = JSON.parse(fs.readFileSync(file, 'utf8')).cases, opts = { partGrams: partGramsConsumed };
const named = (s) => { const c = cases.find((x) => x.name.startsWith(s)); assert.ok(c, s); return c.expect; };

test('the shared cases are what the rule says today', () => { assert.ok(cases.length >= 19); assert.equal(fs.readFileSync(file, 'utf8'), text); });

test('the figures, by hand', () => {
  assert.equal(named('ten pieces').spools[0].needG, 500);
  assert.equal(named('support').spools[0].needG, 550);
  assert.deepEqual(named('a multicolour').spools.map((r) => [r.id, r.needG]), [['A', 90], ['B', 30]]);
  assert.deepEqual(named('one spool, two jobs').spools, [{ id: 'B', needG: 270, haveG: 200, shortG: 70, jobs: 2 }]);
  assert.equal(named('on hold').spools[0].needG, 100);
  assert.equal(named('printing, post').spools[0].needG, 7);
  assert.deepEqual(named('material already'), { jobs: 0, spools: [], unchosen: null, committed: {} });
  assert.deepEqual(named('what a spool switch').spools.map((r) => [r.id, r.needG]), [['A', 40]]);
  assert.deepEqual(named('no spool at all').unchosen, { needG: 65, jobs: [{ id: 1, project: 'Job 1' }, { id: 2, project: 'Job 2' }] });
  assert.deepEqual(named('short spools').spools.map((r) => r.id), ['B', 'C', 'A']);
  assert.equal(named('exactly').spools[0].shortG, 0);
});

test('the card and the reorder list name the same need for every spool, and it is what the finished job takes', () => {
  let compared = 0;
  for (const c of cases) for (const r of c.expect.spools) {
    assert.equal(r.needG, c.expect.committed[r.id], c.name);
    const list = R.reorderSuggestions(c.inventory, c.orders, { ...opts, now: 1, isLow: () => true });
    assert.equal(list.find((s) => s.id === r.id).committedG, Math.round(r.needG), c.name);
    compared++;
  }
  assert.ok(compared >= 14);
  // A plain or a multicolour part without a separately chosen spool: the same grams the completion claims.
  for (const s of ['ten pieces', 'support', 'a multicolour', 'what a spool switch']) {
    const c = cases.find((x) => x.name.startsWith(s)), got = {};
    for (const o of c.orders) for (const x of claimsFor(o, c.inventory)) got[x.spool.id] = (got[x.spool.id] || 0) + x.grams;
    assert.deepEqual(c.expect.committed, got, s);
  }
});

test('used up by the hour of finished jobs: each colour, and each switched spool, on its own', () => {
  const now = Date.parse('2026-12-25T12:00:00Z'), completedAt = '2026-12-20T12:00:00Z', per = (g) => g / 30;
  const orders = [{ status: 'completed', completedAt, parts: [{ qty: 2, colours: [{ filamentId: 'A', grams: 30 }, { filamentId: 'B', grams: 15 }] },
    { filamentId: 'A', printWeight: 100, qty: 1, additionalSpools: [{ spoolId: 'C', weight: 40 }] }] }];
  assert.deepEqual(R.consumptionByItem(orders, { ...opts, now }), { A: per(120), B: per(30), C: per(40) });
});

test('over-committed asks the same rule, and leaves out the job being edited', () => {
  const inv = [{ id: 'B', material: 'PLA', weight: 200 }], job = (id, more) => ({ id, status: 'pending', parts: [{ filamentId: 'B', printWeight: 150, qty: 1 }], ...more });
  const parts = [{ filamentId: 'B', printWeight: 100, qty: 1 }];
  assert.equal(R.overcommitWarnings(parts, [job(1)], inv, opts)[0].available, 50);
  assert.deepEqual(R.overcommitWarnings(parts, [job(1)], inv, { ...opts, excludeOrderId: 1 }), []);
  assert.deepEqual(R.overcommitWarnings(parts, [job(1, { materialDeducted: true })], inv, opts), []);
});

test('at one location: its spools, and the count of the jobs behind those rows', () => {
  const inventory = [{ id: 'A', weight: 100, locationId: 'n' }, { id: 'B', weight: 100, locationId: 's' }];
  const job = (id, ...spools) => ({ id, status: 'pending', parts: spools.map((spoolId) => ({ spoolId, printWeight: 10, qty: 1 })) });
  const orders = [job('1', 'A'), job('2', 'B'), job('3', 'A', 'B')];
  const at = (where) => { const d = R.demandByItem(orders, inventory, { ...opts, ...(where ? { shows: (i) => i.locationId === where } : {}) }); return [d.jobs, d.spools.map((r) => r.id), d.unchosen]; };
  assert.deepEqual(at('n'), [2, ['A'], null], 'a spool at the other location is not "no spool chosen"');
  assert.deepEqual(at('s'), [2, ['B'], null]);
  assert.deepEqual(at(''), [3, ['A', 'B'], null]);
  // The window asks with the location it really keeps (app-state.js activeLocation), not a setting nobody writes.
  const src = fs.readFileSync(require('node:path').join(__dirname, '../renderer/inventory.js'), 'utf8');
  assert.equal(src.includes('settings.activeLocationId'), false);
});
