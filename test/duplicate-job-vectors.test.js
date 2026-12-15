/**
 * Another of a job, as a paired phone asks for it (POST /api/orders/:id/duplicate,
 * ~/Khayt-proposals/duplicate-job-lan.md): lib/record-duplicate.js jobInput and
 * lib/lan-rest.js orderDuplicate, held to test/fixtures/duplicate-job-vectors.json.
 * The Mac (its LanServer route and its ⌘D sheet) and the iPhone (its offline
 * path) run the same file.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const LanRest = require(path.join(ROOT, 'lib/lan-rest.js'));
const Dup = require(path.join(ROOT, 'lib/record-duplicate.js'));
const Roles = require(path.join(ROOT, 'lib/device-roles.js'));
const Idem = require(path.join(ROOT, 'lib/lan-idempotency.js'));
const PQ = require(path.join(ROOT, 'lib/public-quote.js'));
const VECTORS = require(path.join(ROOT, 'test/fixtures/duplicate-job-vectors.json'));
const { build } = require(path.join(ROOT, 'scripts/gen-duplicate-job-vectors.js'));

const bytes = (t) => ({ id: Buffer.from(t.id, 'hex'), tracking: Buffer.from(t.tracking, 'hex'), quoteApproval: Buffer.from(t.quoteApproval, 'hex') });
const plain = (v) => JSON.parse(JSON.stringify(v));

test('the vectors file is what the lib answers today (regenerate: node scripts/gen-duplicate-job-vectors.js)', () => {
  assert.deepEqual(plain(build()), VECTORS);
});

test('every case: the answer, the record written, the input, the scope', () => {
  assert.ok(VECTORS.cases.length >= 20);
  for (const c of VECTORS.cases) {
    const cur = plain(c.book);
    const before = JSON.stringify(cur);
    // The route works the overhead out from the book itself; the case holds the answer.
    assert.equal(PQ.overheadPerHourFor(c.book, new Date(VECTORS.now).toISOString().slice(0, 10)), c.overheadPerHour, c.name + ': overhead');
    const out = LanRest.orderDuplicate(cur, c.id, c.body, { nowMs: VECTORS.now, tokens: bytes(VECTORS.tokens), viaToken: c.viaToken === true });
    assert.equal(JSON.stringify(cur), before, c.name + ': the book handed in is untouched');
    assert.equal(out.status, c.expect.status, c.name);
    assert.deepEqual(plain(out.body), c.expect.body, c.name);
    if (c.expect.order) assert.deepEqual(plain(out.store.printLog[0]), c.expect.order, c.name);
    else assert.equal(out.store, undefined, c.name + ': nothing written');
    const original = c.book.printLog.find((o) => o.id === c.id);
    if (c.expect.input) {
      assert.deepEqual(plain(Dup.jobInput(original, { settings: c.book.settings, inventory: c.book.inventory, consumables: c.book.consumables, clients: c.book.clients, overheadPerHour: c.overheadPerHour })), c.expect.input, c.name);
    }
    const p = `/api/orders/${encodeURIComponent(c.id)}/duplicate`;
    assert.equal(Roles.requiredScopeFor(p, 'POST', JSON.stringify(c.body), original || null), c.expect.scope, c.name);
    assert.equal(Roles.allowsRequest(c.role, p, 'POST', JSON.stringify(c.body), original || null).ok, c.expect.allowed, c.name);
  }
});

const byName = (s) => VECTORS.cases.find((c) => c.name.startsWith(s));

test('what a copy never carries: run, payments, shipping, archive, tags, priority, a typed price', () => {
  const c = byName('a paid, shipped, archived job');
  const o = c.expect.order;
  assert.equal(o.paidAmount || 0, 0);
  assert.deepEqual(o.paymentLog || [], []);
  for (const k of ['trackingNumber', 'carrier', 'shippedAt']) assert.equal(o[k] || null, null, k);
  assert.ok(!o.archived);
  assert.deepEqual(o.tags || [], []);
  assert.ok(!o.priorityLevel || o.priorityLevel === 'normal');
  assert.ok(!o.priceOverride && o.priceSource === undefined, 'priced by the rules, not the original\'s override');
  assert.ok(!o.fromStock);
  assert.notEqual(o.machineId, 'M2', 'its machine is not carried');
  assert.notEqual(o.dueDate, '2025-11-05');
  assert.equal(o.notes, 'two holes');
  for (const p of o.parts) for (const k of ['partMachineId', 'startedAt', 'completedAt', 'actualGrams', 'actualWeight', 'qcStatus']) assert.equal(p[k], undefined, k);
});

test('a once-job carries labour and packaging once; a hand part beside keeps its own (#2599)', () => {
  const once = byName('a once-job: product parts');
  assert.equal(once.expect.order.labourCost, 70);
  assert.equal(once.expect.order.packagingCost, 9.75);
  for (const p of once.expect.order.parts) assert.equal(p.onceGroup, undefined, 'the cart\'s bookkeeping is not the job\'s');
  const mixed = byName('a once-job with a hand part');
  const [product, hand] = mixed.expect.input.parts;
  assert.equal(product.orderLevelCosts, true);
  assert.equal(hand.orderLevelCosts, undefined);
  const noLabour = require(path.join(ROOT, 'lib/calculator-cost.js')).partTotalCost(hand, { settings: mixed.book.settings, inventory: [] }, { labour: false });
  assert.ok(hand.baseCost > noLabour + 15, 'the hand part\'s 0.5 h × 40 is in its cost');
  const legacy = byName('a once-job from before the mark');
  assert.equal(legacy.expect.input.parts[0].orderLevelCosts, true);
  assert.equal(legacy.expect.order.labourCost, 70);
});

test('Fable on #3373: delivered, on hold, overhead, a rate below 1, the raw keys, the name', () => {
  const d = byName('a delivered part');
  for (const p of d.expect.order.parts) { assert.equal(p.delivered, undefined); assert.equal(p.deliveredAt, undefined); }
  assert.ok(Dup.PART_RUN_KEYS.includes('delivered'));
  const held = byName('a quote on hold, never answered');
  assert.equal(held.expect.scope, 'quote:write');
  assert.equal(held.expect.allowed, false, 'an operator may not copy a quote');
  assert.equal(byName('the same quote on hold by a manager').expect.order.status, 'quote', 'a waiting quote copies as a quote');
  const oh = byName('the shop charges overhead');
  assert.equal(oh.overheadPerHour, 5);
  assert.equal(oh.expect.input.overheadPerHour, 5);
  assert.equal(oh.expect.order.overheadCost, 10, '2 print hours at 5');
  assert.ok(oh.expect.order.price > byName('a deleted customer').expect.order.price + 13, 'the overhead is priced, with its margin');
  const jpy = byName('a rate below 1');
  assert.equal(jpy.expect.input.shippingCost, 20, '800 JPY at 0.025');
  assert.equal(jpy.expect.order.currency, 'JPY');
  const proto = byName('a __proto__ key');
  assert.deepEqual([proto.expect.status, proto.expect.body.code, proto.expect.body.field], [400, 'bad_field', '__proto__']);
  assert.equal(Object.keys(proto.body)[0], '__proto__', 'the fixture holds the key as sent');
  assert.equal(byName('direction and control characters').expect.order.project, 'batch two');
  assert.equal(byName('a name of nothing but direction').expect.body.code, 'bad_project');
  const viaToken = byName('an API token copying a quote');
  assert.equal(viaToken.expect.status, 403);
  assert.equal(byName('an API token copying a job').expect.status, 201);
});

test('a deleted customer is dropped; a live one kept', () => {
  assert.equal(Dup.liveClientId({ clientId: 'C1' }, [{ id: 'C1' }]), 'C1');
  assert.equal(Dup.liveClientId({ clientId: 'C2' }, [{ id: 'C1' }]), null);
  assert.equal(Dup.liveClientId({ clientId: 'C2' }, undefined), 'C2', 'no list: nothing to judge against');
  assert.equal(Dup.liveClientId({}, []), null);
  const c = byName('a deleted customer');
  assert.equal(c.expect.order.clientId, null);
  assert.equal(c.expect.order.client, null);
  assert.equal(c.expect.order.clientRef, 'PO-77');
});

test('a copy\'s retry replays: the route is keyed, and a money key (kept 48 h)', () => {
  assert.equal(Idem.applies('POST', '/api/orders/J1/duplicate'), true);
  assert.equal(Idem.isMoney('POST', '/api/orders/J1/duplicate'), true);
  assert.equal(Idem.keptFor('POST', '/api/orders/J1/duplicate'), Idem.keptFor('POST', '/api/orders'));
  assert.equal(Idem.applies('POST', '/api/orders/J1/duplicate/x'), false);
});

test('an API token may copy a job and not a quote', () => {
  const q = byName('a quote copies as a quote');
  const out = LanRest.orderDuplicate(plain(q.book), q.id, {}, { nowMs: VECTORS.now, tokens: bytes(VECTORS.tokens), viaToken: true });
  assert.equal(out.status, 403);
  assert.deepEqual(out.body, { error: 'insufficient_scope', required: 'quotes:write' });
  const j = byName('a plain job');
  assert.equal(LanRest.orderDuplicate(plain(j.book), j.id, {}, { nowMs: VECTORS.now, tokens: bytes(VECTORS.tokens), viaToken: true }).status, 201);
});

