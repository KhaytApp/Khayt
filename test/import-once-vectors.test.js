'use strict';
/**
 * "Import once" (item 12). Every assertion here RUNS lib/import-once.js on a
 * case's inputs — none reads an answer out of the fixture — so a change to the
 * rule fails here before it can be written into the vectors. The first test
 * then holds the committed fixture to the lib, for the Mac's ImportOnce
 * (ImportOnceVectorTests), which is held to the same file.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const V = require('../scripts/import-once-vectors.js');
const IO = require('../lib/import-once.js');
const LanRest = require('../lib/lan-rest.js');

const cases = V.applyCases();
const byName = (start) => {
  const c = cases.find((x) => x.name.startsWith(start));
  assert.ok(c, start);
  return c;
};
/** The rule run now, on the case's own inputs. */
const run = (c, ticks, opts) => IO.importApply(c.root, c.request, ticks || c.ticks, Object.assign(V.opts(), opts || {}));
const job = (out, id) => out.root.printLog.find((o) => o.id === id);

test('test/fixtures/import-once-vectors.json is what the lib says', () => {
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/import-once-vectors.json'), 'utf8'));
  assert.deepEqual(file, JSON.parse(JSON.stringify(V.build())));
});

test('every key of a request is in exactly one list of the outcome', () => {
  for (const c of cases) {
    const out = run(c);
    const keys = new Set([...c.request.deltas.map((d) => `${d.collection}:${d.record.id}`),
      ...c.request.tombstones.map((t) => `${t.collection}:${t.id}`)]);
    const lists = Object.values(out.outcome).flat();
    assert.equal(lists.length, keys.size, c.name);
    assert.deepEqual(new Set(lists), keys, c.name);
  }
});

test('a payment is added to the live total: Mac 700, typed 40 → 740', () => {
  const c = byName('a payment is ADDED');
  const o = job(run(c), 'o1');
  assert.equal(o.paidAmount, 740);
  assert.equal(o.paidAt, '2026-12-02');
  assert.equal(o.status, 'completed');
  assert.equal(o.dueDate, '2026-12-09');
  assert.equal(o.paymentAudit.at(-1).added, 40);
});

test('a payment is never more than the phone holds, nor more than is owed; the key is put back whole', () => {
  const more = byName('more than the phone holds');
  const a = run(more);
  assert.deepEqual(a.outcome.couldNotApply, ['printLog:o1']);
  assert.deepEqual(a.root, more.root, 'the fields ticked with it are put back too');
  assert.equal(a.losses[0].reason, 'payment_changed');
  const owed = byName('more than is owed');
  const b = run(owed);
  assert.equal(b.losses[0].reason, 'over_balance');
  assert.equal(job(b, 'o1').paidAmount, 90);
});

test('B1: a price below what was paid is refused, and nothing received disappears', () => {
  const c = byName('a price below what was paid');
  const out = run(c);
  assert.equal(out.losses[0].reason, 'paid_exceeds_price');
  assert.equal(job(out, 'o1').paidAmount, 700);
  assert.equal(job(out, 'o1').price, 1000);
  // The same edit with nothing paid goes through applyJobEdit.
  const free = JSON.parse(JSON.stringify(c));
  free.root.printLog[0].paidAmount = 0;
  free.request.deltas[0].record.paidAmount = 0;
  assert.equal(job(run(free), 'o1').price, 500);
});

test('B1: a discount re-prices forward; a ZATCA-reported job\'s money does not move', () => {
  assert.equal(job(run(byName('a discount re-prices')), 'o1').discountPct, 10);
  const z = run(byName('a job reported to ZATCA'));
  assert.equal(z.losses[0].reason, 'zatca');
  assert.equal(job(z, 'o1').shippingCost, undefined);
});

test('B2: a spool\'s weight is stock, never a field; the move is the only deduction', () => {
  const c = byName('a spool\'s weight is stock');
  const plan = IO.importPlan(c.root, c.request).rows[0];
  assert.deepEqual(plan.stock, [{ path: 'weight', mac: 520, phone: 400 }]);
  assert.ok(!plan.fields.some((f) => f.path === 'weight'));
  const out = run(c);
  assert.equal(out.root.inventory[0].weight, 520);
  assert.equal(out.root.inventory[0].color, 'jet black');
});

test('B3: only allowlisted fields are takeable; the rest are shown as not importable', () => {
  const c = byName('not on the allowlist');
  const rows = IO.importPlan(c.root, c.request).rows[0].fields;
  // The payment log is never shown at all: money received comes in only as a payment.
  assert.ok(!rows.some((x) => x.path === 'paymentLog'));
  for (const p of ['giftCardDiscount', 'carriedFrom', 'instalments']) {
    const f = rows.find((x) => x.path === p);
    assert.ok(f, p);
    assert.equal(f.takeable, false, p);
    assert.equal(f.block, 'not_importable', p);
  }
  assert.equal(run(c).losses[0].reason, 'not_importable');
  for (const [coll, paths] of Object.entries(IO.IMPORTABLE)) {
    for (const p of paths) assert.ok(!IO.NEVER_SHOWN.includes(p), `${coll}.${p}`);
    for (const p of paths) assert.ok(!(IO.STOCK_FIELDS[coll] || []).includes(p), `${coll}.${p} is stock`);
  }
});

test('B4: expenses wait for the filed-period rules', () => {
  const out = run(byName('expenses wait'));
  assert.deepEqual(out.outcome.couldNotApply, ['expenses:e1', 'expenses:e2']);
  assert.ok(out.losses.every((l) => l.reason === 'expense_on_mac'));
});

test('B5: a new job is created at a pre-production stage, then moved; paid only as a confirmed payment', () => {
  const c = byName('a new finished job');
  const plan = IO.importPlan(c.root, c.request).rows[0];
  assert.deepEqual(plan.status, { mac: 'pending', phone: 'completed' });
  assert.equal(plan.defaultTick, false);
  const created = run(c, { 'printLog:n1': { create: true } });
  const n0 = job(created, 'n1');
  assert.equal(n0.status, 'pending');
  for (const k of ['giftCardDiscount', 'creditNotes', 'zatcaUuid', 'materialDeducted', 'paidAmount']) {
    assert.ok(!n0[k], `${k} is not copied`);
  }
  const all = run(c);
  const n = job(all, 'n1');
  assert.equal(n.status, 'completed');
  assert.ok(n.invoiceNum, 'numbered at creation');
  assert.equal(n.paidAmount, 300);
  assert.deepEqual(all.effects.filter((e) => e.type === 'deduct_filament').length, 1, 'the deduction is asked for once');
});

test('a quote accepted in an import is numbered in the write; the preview numbers nothing', () => {
  const c = byName('a quote accepted');
  const out = run(c);
  assert.ok(job(out, 'q1').invoiceNum);
  assert.equal(c.root.printLog[0].invoiceNum, undefined);
  const before = JSON.stringify(c.root);
  const p = IO.importPreview(c.root, c.request, c.ticks, V.opts());
  assert.deepEqual(p.outcome, out.outcome);
  assert.equal(JSON.stringify(c.root), before, 'the dry run consumed nothing');
});

test('S2/S3: planRev is required; a moved record is never forced; ticks that do nothing are not "taken"', () => {
  assert.equal(run(byName('planRev is required')).losses[0].reason, 'plan_required');
  assert.equal(run(byName('the record moved')).losses[0].reason, 'changed_since_shown');
  const nothing = run(byName('ticks that change nothing'));
  assert.deepEqual(nothing.outcome.taken, []);
  assert.equal(nothing.losses[0].reason, 'nothing_to_take');
});

test('S1: removals go through record-delete', () => {
  const c = byName('removals by record-delete');
  const out = run(c);
  assert.deepEqual(out.outcome.taken.sort(), ['printLog:o2', 'waitingList:w1']);
  const reasons = Object.fromEntries(out.losses.map((l) => [l.key, l.reason]));
  assert.equal(reasons['printLog:o1'], 'paid');
  assert.equal(reasons['clients:c1'], 'has_jobs');
  assert.equal(out.root.wasteLog[0].orderId, null, 'what pointed at the job is unlinked, not deleted');
});

test('defaults: nothing ticked on an edit; new money and maybe-duplicates unticked; a new customer takes its allowlist only', () => {
  assert.ok(IO.importPlan(byName('a payment is ADDED').root, byName('a payment is ADDED').request).rows.every((r) => r.defaultTick === false));
  const c = byName('a new customer');
  const rows = IO.importPlan(c.root, c.request).rows;
  assert.equal(rows.find((r) => r.id === 'c2').defaultTick, true);
  assert.equal(rows.find((r) => r.id === 'c3').maybeDuplicateOf, 'c1');
  const made = run(c).root.clients.find((x) => x.id === 'c2');
  assert.equal(made.name, 'Acme Robotics');
  assert.equal(made.tier, undefined);
  assert.equal(made.creditBalance, undefined);
});

test('S7: a masked secret is never written, on an edit or a new record', () => {
  const c = byName('a masked secret');
  const plan = IO.importPlan(c.root, c.request);
  const tok = plan.rows.find((r) => r.key === 'clients:c1').fields.find((f) => f.path === 'portalToken');
  assert.equal(tok.block, 'masked');
  assert.equal(tok.phone, null, 'the mask is not even shown');
  assert.equal(plan.rows.find((r) => r.key === 'suppliers:p1').untakeable, 'masked');
  const out = run(c);
  assert.ok(!JSON.stringify(out.root).includes(IO.MASK));
});

test('S6: paidAt never moves backwards; the audit names the import and who approved it', () => {
  const o = job(run(byName('an imported payment never moves paidAt')), 'o1');
  assert.equal(o.paidAt, '2026-12-04');
  assert.equal(o.paidAmount, 150);
  const a = o.paymentAudit.at(-1);
  assert.equal(a.via, 'import');
  assert.equal(a.day, '2026-11-30');
  assert.equal(a.phoneDevice, 'phone-1');
  assert.equal(a.approvedBy, 'owner-1');
  assert.equal(a.device, 'mac-1');
});

test('no customer messages from an import; webhooks only when the owner asks', () => {
  const c = byName('a payment is ADDED');
  assert.deepEqual(run(c).effects.map((e) => e.type).filter((t) => /email|telegram|webhook/.test(t)), []);
  const asked = run(c, null, { notifyApps: true }).effects.map((e) => e.type);
  assert.ok(asked.includes('webhook') && !asked.includes('email'));
  assert.ok(run(c).effects.some((e) => e.type === 'accounting'), 'accounting still follows the book');
});

test('there is no quiet flag: a route body carrying quiet:true still emits', () => {
  const root = V.baseRoot({ printLog: [V.job('o1', { paidAmount: 100, paymentStatus: 'partial' })] });
  const r = LanRest.orderPayment(root, 'o1', { amount: 50, quiet: true }, { nowMs: 1, today: '2026-12-05', rand: '1', actor: { device: 'd', role: 'owner' } });
  const types = r.emit.payload.effects.map((e) => e.type);
  assert.ok(types.includes('email') && types.includes('webhook'), types.join(','));
});

test('S4: a restore reopens only on evidence, on the same book; a reopened request offers no payment', () => {
  const v = V.build().stub;
  const i = v.inputs;
  assert.equal(IO.stampLost(i.committedRoot, v.stamp), false);
  assert.equal(IO.stampLost(i.restoredRoot, v.stamp), true, 'an older rev');
  assert.equal(IO.stampLost(i.sameRevOtherContent, v.stamp), true, 'the same rev, other content');
  assert.equal(IO.stampLost(i.deletedSince, v.stamp), false, 'deleted since is not a restore');
  assert.equal(IO.stampLost(i.movedOn, v.stamp), false);
  assert.equal(IO.stampLost(i.otherBook, v.stamp), false, 'another book is not this one');
  assert.deepEqual(IO.importPrune([i.entry], i.restoredRoot, i.days.d2).reopened, [{ requestId: 'r30', keysOnly: false }]);
  const reopened = IO.importPrune([i.entry], i.restoredRoot, i.days.d2).entries[0].request;
  assert.equal(reopened.reopened, true);
  assert.equal(IO.importPlan(i.restoredRoot, Object.assign({}, reopened, { deltas: [V.edit(V.job('o1'), { paidAmount: 50 })] })).rows[0].payment, null);
  assert.equal(IO.importPrune([i.unreadable], i.committedRoot, i.days.d1).entries.length, 0, 'an unreadable date is pruned, never kept for ever');
  const d1 = IO.importPrune([i.entry], i.committedRoot, i.days.d1);
  assert.ok(d1.entries[0].request);
  const d91 = IO.importPrune(d1.entries, i.committedRoot, i.days.d91);
  assert.equal(d91.entries[0].request, null);
  assert.equal(IO.importPrune(d91.entries, i.committedRoot, i.days.d366).entries.length, 0);
});

test('a waiting-list entry\'s status and reminder go through waitingListPatch', () => {
  const out = run(byName('a waiting-list entry'));
  assert.deepEqual(out.outcome.taken, ['waitingList:w1']);
  assert.equal(out.root.waitingList[0].status, 'reminded');
  assert.equal(out.root.waitingList[0].reminderDate, '2026-12-09');
});

test('the split is by key in UTF-16 order, so a resend rebuilds the same requests', () => {
  const entries = ['printLog:b', 'clients:z', 'printLog:a', 'clients:é', 'clients:Z'].map((key) => ({ key }));
  assert.deepEqual(IO.splitKeys(entries, 2).flat().map((e) => e.key), ['clients:Z', 'clients:z', 'clients:é', 'printLog:a', 'printLog:b']);
  assert.deepEqual(IO.splitKeys(entries.slice().reverse(), 2), IO.splitKeys(entries, 2));
});

test('bidi controls never reach the sheet; a title is never cut inside a surrogate pair', () => {
  const c = byName('the Mac\'s title');
  const rows = IO.importPlan(c.root, c.request).rows;
  assert.equal(rows.find((r) => r.key === 'waitingList:w9').title, 'evil enquiry');
  assert.equal(rows.find((r) => r.key === 'printLog:o1').title, 'Old name');
  const long = 'a'.repeat(199) + '\u{1F600}';
  const t = IO.importPlan(V.baseRoot(), V.req('x', [], [V.tomb('waitingList', 'w1')], { 'waitingList:w1': long })).rows[0].title;
  assert.equal(t, 'a'.repeat(199));
});

// ── The re-review at 5c3e30ea4 (R1–R6) ─────────────────────────────────────

test('R1: a new record carries its create allowlist; what it does not carry is named, never dropped in silence', () => {
  const out = run(byName('R1:'));
  assert.deepEqual(out.outcome.taken.sort(), ['clients:c7', 'consumables:k1', 'printLog:n2', 'waitingList:w5']);
  const w = out.root.waitingList.find((x) => x.id === 'w5');
  assert.deepEqual([w.name, w.phone, w.description, w.project], ['Sami', '0551234567', 'two arms', 'Drone frame']);
  const c = out.root.clients.find((x) => x.id === 'c7');
  assert.deepEqual([c.vatNumber, c.nameAr, c.crNumber, c.currency], ['300000000000003', 'دلتا', '1010', 'SAR']);
  assert.equal(c.tier, undefined);
  assert.equal(out.root.consumables[0].stock, 40);
  const named = Object.fromEntries(out.losses.map((l) => [l.key, l.fields]));
  assert.deepEqual(named['clients:c7'], ['creditBalance', 'tier']);
  assert.deepEqual(named['waitingList:w5'], ['mood']);
  assert.deepEqual(named['printLog:n2'], ['depositAmount', 'extraLines', 'quoteExpiresAt']);
});

test('R2: a part-used spool is created with what is left', () => {
  const s = run(byName('R2:')).root.inventory[0];
  assert.equal(s.weight, 750);
  assert.equal(s.weightRemaining, 750);
  assert.equal(s.weightTotal, 1000);
});

test('R3: a step that throws fails its key only, and a malformed part never stops the Apply', () => {
  const c = byName('R3/R4:');
  const out = run(c);
  assert.deepEqual(out.outcome.couldNotApply, ['printLog:n3']);
  assert.deepEqual(out.outcome.taken, ['waitingList:w6']);
  const boom = IO.importApply(c.root, c.request, c.ticks, Object.assign(V.opts(), {
    steps: { rest(op) { if (op === 'orderImport') throw new Error('boom'); return { ok: false, code: 'x' }; } },
  }));
  assert.equal(boom.losses.find((l) => l.key === 'printLog:n3').reason, 'step_failed');
  assert.deepEqual(boom.outcome.taken, ['waitingList:w6']);
});

test('R4: a phone part is cleaned to the part allowlist; a negative weight refuses the job', () => {
  const parts = run(byName('R4: a phone part')).root.printLog[0].parts;
  assert.equal(parts.length, 1);
  for (const k of ['delivered', 'additionalSpools', 'junk']) assert.equal(parts[0][k], undefined, k);
  assert.equal('baseCost' in parts[0], false, 'a cost that came without the price of its filament is not taken');
  assert.notEqual(parts[0].partStatus, 'done');
  assert.equal(parts[0].printWeight, 12);
  assert.equal(run(byName('R4: a negative part')).losses[0].reason, 'bad_part');
});

test('R6: an unconfirmed day, a leaked effect, the phone\'s invoice number, a reopened request, an unmovable stage', () => {
  assert.equal(run(byName('R6: a payment without a confirmed day')).losses[0].reason, 'payment_not_confirmed');
  const failed = run(byName('R6: a failed key'));
  assert.deepEqual(failed.effects, [], 'a key put back owes nothing');
  assert.equal(failed.root.inventory[0].weight, 1000);
  const n7 = run(byName('R6: the phone\'s invoice')).root.printLog[0];
  assert.notEqual(n7.invoiceNum, 'INV-PHONE-9');
  assert.notEqual(n7.invoiceNumber, 'INV-PHONE-9');
  assert.equal(run(byName('R6: a reopened request')).losses[0].reason, 'payment_changed');
  assert.equal(run(byName('R6: a stage a move cannot reach')).losses[0].reason, 'status_not_movable');
});

test('R6: a field of the wrong type is shown and not taken', () => {
  const c = byName('R6: a field of the wrong type');
  for (const row of IO.importPlan(c.root, c.request).rows) {
    assert.ok(row.fields.some((f) => f.block === 'bad_type'), row.key);
  }
  assert.ok(run(c).losses.every((l) => l.reason === 'bad_type'));
});

test('R6: no LAN route names orderImport: it is reachable only through an import', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  assert.ok(!/orderImport/.test(read('lib/lan-server.js')), 'lib/lan-server.js');
  const dir = path.join(__dirname, '..', 'mac/KhaytCore/Sources/KhaytApp');
  for (const f of fs.readdirSync(dir).filter((x) => /^LanServer.*\.swift$/.test(x))) {
    assert.ok(!/orderImport/.test(fs.readFileSync(path.join(dir, f), 'utf8')), f);
  }
});
