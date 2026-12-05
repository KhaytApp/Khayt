'use strict';
/**
 * "Import once" (item 12): the vectors are what lib/import-once.js says
 * today, and the rules the design was approved on hold. The Mac's KhaytCore
 * ImportOnce is held to the same file (ImportOnceVectorTests).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { build } = require('../scripts/import-once-vectors.js');
const IO = require('../lib/import-once.js');

const file = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/import-once-vectors.json'), 'utf8'));
const byName = (v, start) => v.apply.find((c) => c.name.startsWith(start));

test('test/fixtures/import-once-vectors.json is what the lib says', () => {
  assert.deepEqual(file(), JSON.parse(JSON.stringify(build())));
});

test('every key of a request is in exactly one list of the outcome', () => {
  for (const c of file().apply) {
    const keys = new Set([...c.request.deltas.map((d) => `${d.collection}:${d.record.id}`),
      ...c.request.tombstones.map((t) => `${t.collection}:${t.id}`)]);
    const lists = Object.values(c.out.outcome).flat();
    assert.equal(lists.length, keys.size, c.name);
    assert.deepEqual(new Set(lists), keys, c.name);
  }
});

test('a payment is added to the live total: Mac 700, typed 40 → 740', () => {
  const c = byName(file(), 'a payment is ADDED');
  const o = c.out.root.printLog[0];
  assert.equal(o.paidAmount, 740);
  assert.equal(o.paidAt, '2026-12-02', 'dated the day the owner confirmed');
  assert.equal(o.status, 'completed');
  assert.equal(o.dueDate, '2026-12-09');
  assert.equal(o.paymentAudit.at(-1).added, 40);
});

test('over the balance: nothing of the key is kept, and it is never capped in silence', () => {
  const c = byName(file(), 'more than is owed');
  assert.deepEqual(c.out.outcome.couldNotApply, ['printLog:o1']);
  assert.deepEqual(c.out.root, c.root, 'the fields ticked with it are put back too');
  assert.equal(c.out.losses[0].reason, 'over_balance');
});

test('no customer messages from an import; webhooks only when the owner asks', () => {
  const v = file();
  assert.deepEqual(byName(v, 'a payment is ADDED').out.effects.map((e) => e.type).filter((t) => /email|telegram|webhook/.test(t)), []);
  const [quietDefault, notify] = v.effects;
  assert.ok(!quietDefault.out.some((e) => /email|telegram|whatsapp|webhook/.test(e.type)));
  assert.ok(notify.out.some((e) => e.type === 'webhook') && notify.out.some((e) => e.type === 'order_webhook'));
  assert.ok(!notify.out.some((e) => e.type === 'email' || e.type === 'telegram'));
  assert.ok(notify.out.some((e) => e.type === 'accounting'), 'accounting still follows the book');
});

test('there is no quiet flag: a route body carrying quiet:true still emits', () => {
  const q = file().quiet;
  assert.ok(q.types.includes('email') && q.types.includes('webhook'), q.types.join(','));
});

test('paid totals, status and invoice numbers are never offered as fields', () => {
  for (const c of file().apply) {
    for (const row of c.plan.rows) {
      for (const f of row.fields) {
        assert.ok(!IO.NEVER_OFFERED.includes(f.path), `${c.name}: ${f.path}`);
      }
    }
  }
});

test('stock is information only; a re-pricing field is shown and not taken', () => {
  const v = file();
  const s = byName(v, 'stock is information only');
  assert.deepEqual(s.plan.rows[0].stock, [{ path: 'remaining', mac: 520, phone: 400 }]);
  assert.ok(!s.plan.rows[0].fields.some((f) => f.path === 'remaining'));
  assert.equal(s.out.root.inventory[0].remaining, 520);
  assert.equal(s.out.root.inventory[0].color, 'jet black');
  const d = byName(v, 'a discount re-prices');
  assert.equal(d.plan.rows[0].fields[0].block, 'reprices_on_mac');
  assert.deepEqual(d.out.root, d.root);
});

test('defaults: nothing ticked on an edit; a new money record and a maybe-duplicate are unticked', () => {
  const v = file();
  assert.ok(byName(v, 'a payment is ADDED').plan.rows.every((r) => r.defaultTick === false));
  const people = byName(v, 'a new customer').plan.rows;
  assert.equal(people.find((r) => r.id === 'c2').defaultTick, true);
  const maybe = people.find((r) => r.id === 'c3');
  assert.equal(maybe.maybeDuplicateOf, 'c1');
  assert.equal(maybe.defaultTick, false);
  const newJob = byName(v, 'a new job with a price');
  assert.equal(newJob.plan.rows[0].defaultTick, false);
  assert.equal(newJob.out.root.printLog[0].paidAmount, undefined, 'the phone\'s paid total is offered as a payment, never copied');
  assert.equal(newJob.plan.rows[0].payment.suggested, 300);
});

test('a quote accepted by an import is numbered inside the write; the preview numbers nothing', () => {
  const c = byName(file(), 'a quote accepted');
  assert.equal(c.out.root.printLog[0].invoiceNum, 'INV-2026-0001');
  assert.equal(c.root.printLog[0].invoiceNum, undefined);
  const before = JSON.stringify(c.root);
  const p = IO.importPreview(c.root, c.request, c.ticks, c.opts);
  assert.deepEqual(p.outcome, c.out.outcome);
  assert.equal(JSON.stringify(c.root), before, 'the dry run consumed nothing');
});

test('a restored book that lost the decision reopens it; keys only once the request is pruned', () => {
  const s = file().stub;
  assert.equal(s.survives, true);
  assert.equal(s.survivesRestored, false);
  assert.equal(s.survivesRemovalUndone, false);
  assert.deepEqual(s.reopenRestored.reopened, [{ requestId: 'r20', keysOnly: false }]);
  assert.deepEqual(s.reopenAfterRequestPruned.reopened, [{ requestId: 'r20', keysOnly: true }]);
  assert.ok(s.pruneDay1.entries[0].request, 'kept while the stamp has held under 90 days');
  assert.equal(s.pruneDay91.entries[0].request, null, 'gone once decided and held 90 days');
  assert.equal(s.pruneDay366.entries.length, 0, 'the stub goes after a year');
  assert.equal(s.prunedAnswer.status, 410);
  assert.deepEqual(s.prunedAnswer.body.taken, ['printLog:o1']);
});

test('the split is by key in UTF-16 order, so a resend rebuilds the same requests', () => {
  const sp = file().split;
  assert.deepEqual(sp.byTwo.flat().map((e) => e.key), ['clients:Z', 'clients:z', 'clients:é', 'printLog:a', 'printLog:b']);
  assert.deepEqual(IO.splitKeys(sp.entries.slice().reverse(), 2), sp.byTwo);
});

test('bidi controls never reach the sheet from a phone\'s name', () => {
  const row = byName(file(), 'the Mac\'s title').plan.rows.find((r) => r.key === 'expenses:e9');
  assert.equal(row.title, 'evil receipt');
  assert.equal(byName(file(), 'the Mac\'s title').plan.rows.find((r) => r.key === 'printLog:o1').title, 'Old name');
});
