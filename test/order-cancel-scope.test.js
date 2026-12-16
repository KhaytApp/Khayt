'use strict';
/**
 * Cancel and Delivered over the LAN for phones without the book (J11 B2).
 *
 *   - lib/device-roles.js: orders:cancel is a GRANT the owner ticks on one phone, honoured only on
 *     a manager; a quote's decline stays quote:write; /delivered is orders:write. Held to
 *     test/fixtures/order-cancel-scope-vectors.json, which the Mac reads too.
 *   - No widening: a record with no `grants` is answered exactly as its role is, on every route.
 *   - lib/lan-devices.js: only setGrant writes `grants`; a change of role clears them; pairing and
 *     re-pairing start without them.
 *   - lib/lan-rest.js: the cancel's refusals and no-ops, and the delivered route.
 * The signed, over-HTTP half is in test/lan-phone-pairing.test.js.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Roles = require('../lib/device-roles.js');
const Devices = require('../lib/lan-devices.js');
const R = require('../lib/lan-rest.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'order-cancel-scope-vectors.json'), 'utf8'));

test('the grant is a scope, carried by no role but the owner', () => {
  assert.deepEqual([...Roles.GRANTS], ['orders:cancel']);
  assert.deepEqual([...Roles.GRANT_ROLES], ['manager']);
  assert.ok(Roles.SCOPES.includes('orders:cancel'));
  for (const role of ['viewer', 'operator', 'manager']) assert.ok(!Roles.scopesFor(role).includes('orders:cancel'), role);
  assert.ok(Roles.scopesFor('owner').includes('orders:cancel'));
});

for (const c of V.cases) {
  test(`vector: ${c.name}`, () => {
    const v = Roles.allowsDeviceRequest(c.device, c.path, c.method, c.body, c.job);
    assert.equal(v.ok, c.ok);
    assert.equal(v.required, c.required);
  });
}

test('NO WIDENING: a record without grants is answered exactly as its role, on every route', () => {
  // The records a shop has today, before this change: none carries `grants`.
  const records = [{}, { kind: 'connector' }, ...['owner', 'manager', 'operator', 'viewer', 'nonsense'].map((role) => ({ role, rolesVersion: 1 }))];
  const segs = (r) => r.path.map((s) => (s === 'id' ? 'X1' : s));
  const bodies = [{}, { status: 'printing' }, { status: 'quote' }, { status: 'cancelled' }, { price: 5 }];
  const jobs = [null, { id: 'X1', status: 'pending' }, { id: 'X1', status: 'quote' }];
  let n = 0;
  for (const rec of records) {
    for (const route of Roles.ROUTES) {
      const p = '/api/' + segs(route).join('/');
      for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
        for (const body of bodies) {
          for (const job of jobs) {
            const byRole = Roles.allowsRequest(Roles.roleOf(rec), p, method, body, job);
            assert.deepEqual(Roles.allowsDeviceRequest(rec, p, method, body, job), byRole, `${JSON.stringify(rec)} ${method} ${p}`);
            n++;
          }
        }
      }
    }
  }
  assert.ok(n > 5000);
});

test('heldScopes: the role\'s, plus orders:cancel only on a ticked manager phone', () => {
  assert.deepEqual(Roles.heldScopes({ role: 'manager', rolesVersion: 1 }), [...Roles.scopesFor('manager')]);
  assert.deepEqual(Roles.heldScopes({ role: 'manager', rolesVersion: 1, grants: ['orders:cancel', 'orders:cancel', 'x'] }),
    [...Roles.scopesFor('manager'), 'orders:cancel']);
  assert.deepEqual(Roles.heldScopes({ role: 'operator', rolesVersion: 1, grants: ['orders:cancel'] }), [...Roles.scopesFor('operator')]);
  assert.deepEqual(Roles.heldScopes({ kind: 'connector', role: 'manager', grants: ['orders:cancel'] }), [...Roles.scopesFor('manager')]);
  assert.deepEqual(Roles.grantsOf({ role: 'manager', rolesVersion: 1, grants: 'orders:cancel' }), []);
});

// ── The device record ──────────────────────────────────────────────────────

const seal = (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a));
const unseal = (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8');
const rawPub = (k) => crypto.createPublicKey(k).export({ type: 'spki', format: 'der' }).subarray(12).toString('base64');

function freshDevices() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-grant-'));
  const store = Devices.createLanDevices({ fs, keyPath: path.join(dir, 'devices.key'), seal, unseal });
  const server = crypto.generateKeyPairSync('x25519');
  const admit = (deviceId, role, extra) => store.admitPhone(Object.assign({
    serverPrivate: server.privateKey, phonePublic: rawPub(crypto.generateKeyPairSync('x25519').privateKey),
    deviceId, name: 'Phone', role, pin: '43218765',
  }, extra || {}));
  return { store, admit, dir };
}
const ID = 'dev_' + 'A'.repeat(20);

test('setGrant: only orders:cancel, only on a code-paired manager phone', () => {
  const { store, admit } = freshDevices();
  assert.deepEqual(admit(ID, 'operator'), { deviceId: ID });
  assert.equal(store.setGrant(ID, 'orders:cancel', true), false, 'an operator is not offered it');
  assert.equal(store.setRole(ID, 'manager'), true);
  assert.equal(store.setGrant(ID, 'book:write', true), false, 'no other grant exists');
  assert.equal(store.setGrant(ID, 'orders:cancel', true), true);
  assert.deepEqual(store.rulesRecord(ID).grants, ['orders:cancel']);
  assert.deepEqual(store.list().find((d) => d.deviceId === ID).grants, ['orders:cancel']);
  assert.ok(Roles.heldScopes(store.rulesRecord(ID)).includes('orders:cancel'));
  assert.equal(store.setGrant(ID, 'orders:cancel', true), true, 'ticking twice is one grant');
  assert.deepEqual(store.rulesRecord(ID).grants, ['orders:cancel']);
  assert.equal(store.setGrant(ID, 'orders:cancel', false), true);
  assert.equal(store.rulesRecord(ID).grants, undefined);
  assert.equal(store.setGrant('dev_' + 'B'.repeat(20), 'orders:cancel', true), false, 'not paired');
});

test('A CHANGE OF ROLE CLEARS THE GRANT: demoted it cannot cancel, re-promoted it still cannot until re-ticked', () => {
  const { store, admit } = freshDevices();
  admit(ID, 'manager');
  store.setGrant(ID, 'orders:cancel', true);
  const cancel = () => Roles.allowsDeviceRequest(store.rulesRecord(ID), `/api/orders/J-1`, 'PATCH', { status: 'cancelled' }, { id: 'J-1', status: 'pending' }).ok;
  assert.equal(cancel(), true);
  store.setRole(ID, 'viewer');
  assert.equal(store.rulesRecord(ID).grants, undefined);
  assert.equal(cancel(), false);
  store.setRole(ID, 'manager');
  assert.equal(cancel(), false, 'promoted again, still not until the owner ticks it');
  store.setGrant(ID, 'orders:cancel', true);
  assert.equal(cancel(), true);
  // Setting the same role again is no change, and keeps it.
  store.setRole(ID, 'manager');
  assert.equal(cancel(), true);
});

test('re-pairing the same phone starts with no grant, whatever the pairing carries', () => {
  const { store, admit } = freshDevices();
  admit(ID, 'manager');
  store.setGrant(ID, 'orders:cancel', true);
  admit(ID, 'manager', { grants: ['orders:cancel'] });
  assert.equal(store.rulesRecord(ID).grants, undefined);
  assert.equal(Roles.heldScopes(store.rulesRecord(ID)).includes('orders:cancel'), false);
});

test('NO LAN WRITER SETS grants: setGrant is the only assignment, setRole the only clearing', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'lan-devices.js'), 'utf8');
  // Assignments to a stored record (`out.grants` in rulesRecord is the reply, not the record).
  const writes = src.match(/\b(?!out\b)\w+\.grants\s*=(?!=)/g) || [];
  assert.deepEqual(writes, ['dev.grants ='], 'one assignment of a record\'s grants');
  const setGrant = src.slice(src.indexOf('function setGrant('), src.indexOf('\n  }\n', src.indexOf('function setGrant(')));
  assert.match(setGrant, /dev\.grants = next/);
  assert.equal((src.match(/delete dev\.grants/g) || []).length, 2, 'setRole clears; setGrant unticks');
  // Every record a pairing builds is a fresh literal with no grants in it.
  for (const fn of ['function admitPhone(', 'function admitConnector(', 'function enrol(']) {
    const at = src.indexOf(fn);
    const body = src.slice(at, src.indexOf('\n  }\n', at));
    assert.ok(!/grants/.test(body), `${fn} never mentions grants`);
  }
  // The LAN server reaches the store's writers only through these, and setGrant only from the owner's IPC.
  const server = fs.readFileSync(path.join(__dirname, '..', 'lib', 'lan-server.js'), 'utf8');
  const calls = server.match(/lanDevices\.setGrant\(/g) || [];
  assert.equal(calls.length, 1);
  const ipcAt = server.indexOf("ipcMain.handle('hub:lan-device-grant'");
  const callAt = server.indexOf('lanDevices.setGrant(');
  assert.ok(ipcAt > 0 && callAt > ipcAt && callAt - ipcAt < 900, 'inside the owner\'s IPC');
  assert.match(server.slice(ipcAt, callAt), /approver\(\)\.role !== 'owner'/);
});

// ── The rules over the LAN ─────────────────────────────────────────────────

const book = () => ({
  printLog: [
    { id: 'J-1', project: 'Bracket', status: 'printing', price: 100, paidAmount: 40, payments: [{ amount: 40, at: '2026-12-01' }], invoiceNum: 'INV-0007' },
    { id: 'Q-1', project: 'Quote', status: 'quote', price: 50 },
    { id: 'QC-1', project: 'Inspect', status: 'qc', price: 70 },
    { id: 'V-1', project: 'Voided', status: 'completed', voidedAt: '2026-12-02', price: 70 },
    { id: 'C-1', project: 'Done', status: 'cancelled', cancelledAt: '2026-12-01', price: 70 },
    { id: 'F-1', project: 'Finished', status: 'completed', completedAt: '2026-12-10T10:00:00.000Z', price: 70 },
  ],
  settings: {}, machines: [], inventory: [],
});
// The host says whether the caller holds orders:cancel (ctx.mayCancel): the owner and a ticked
// phone do; a manager declining a quote need not (#3409 review).
const ctx = { nowMs: Date.UTC(2026, 11, 16, 9, 0, 0), mayCancel: true };
const declineCtx = { nowMs: Date.UTC(2026, 11, 16, 9, 0, 0), nowIso: '2026-12-16T09:00:00.000Z' };

test('cancel: through the rule; history, cancelledAt and payments kept', () => {
  const b = book();
  const out = R.orderPatch(b, 'J-1', { status: 'cancelled' }, ctx);
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.deepEqual(out.body, { ok: true, order: { id: 'J-1', status: 'cancelled', machineId: undefined, machine: undefined } });
  const j = out.store.printLog.find((o) => o.id === 'J-1');
  assert.equal(j.status, 'cancelled');
  assert.equal(typeof j.cancelledAt, 'string');
  assert.ok(j.statusHistory.some((h) => h.status === 'cancelled'));
  assert.equal(j.paidAmount, 40);
  assert.deepEqual(j.payments, [{ amount: 40, at: '2026-12-01' }]);
  assert.equal(b.printLog[0].status, 'printing', 'the book handed in is not touched');
});

test('cancel: a quote declines', () => {
  const out = R.orderPatch(book(), 'Q-1', { status: 'cancelled' }, declineCtx);
  assert.equal(out.status, 200, 'a decline needs no cancel scope');
  assert.equal(out.store.printLog.find((o) => o.id === 'Q-1').status, 'cancelled');
  assert.ok(!out.store.printLog.find((o) => o.id === 'Q-1').invoiceNum, 'a declined quote takes no number');
});

test('cancel: a job in QC gets the gate\'s refusal as is, nothing written', () => {
  const out = R.orderPatch(book(), 'QC-1', { status: 'cancelled' }, ctx);
  assert.deepEqual([out.status, out.body], [409, { error: 'Move refused', code: 'qc_fail_not_cancel', params: {} }]);
  assert.equal(out.store, undefined);
});

test('cancel: a voided or credited job is not cancellable', () => {
  const out = R.orderPatch(book(), 'V-1', { status: 'cancelled' }, ctx);
  assert.deepEqual([out.status, out.body], [409, { error: 'This job is voided or credited.', code: 'not_cancellable' }]);
  const b = book(); b.printLog[3].voidedAt = undefined; b.printLog[3].creditedAt = '2026-12-03';
  assert.equal(R.orderPatch(b, 'V-1', { status: 'cancelled' }, ctx).body.code, 'not_cancellable');
});

test('cancel: already cancelled is the same answer and nothing written', () => {
  const out = R.orderPatch(book(), 'C-1', { status: 'cancelled' }, ctx);
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true, order: { id: 'C-1', status: 'cancelled', machineId: undefined, machine: undefined } });
  assert.equal(out.store, undefined);
  assert.equal(out.emit, undefined);
});

test('cancel: an API token cannot cancel a job (orders:cancel is no token\'s scope)', () => {
  const out = R.orderPatch(book(), 'J-1', { status: 'cancelled' }, { ...ctx, viaToken: true });
  assert.deepEqual([out.status, out.body], [403, { error: 'insufficient_scope', required: 'orders:cancel' }]);
  const q = R.orderPatch(book(), 'Q-1', { status: 'cancelled' }, { ...ctx, viaToken: true });
  assert.equal(q.status, 403, 'nor decline a quote');
});

test('delivered: a finished job is handed over; again is unchanged; not finished is 409', () => {
  const out = R.orderDelivered(book(), 'F-1', ctx);
  assert.equal(out.status, 200);
  const j = out.store.printLog.find((o) => o.id === 'F-1');
  assert.deepEqual(out.body, { ok: true, order: { id: 'F-1', status: 'completed', deliveredAt: j.deliveredAt } });
  assert.equal(j.deliveredAt, new Date(ctx.nowMs).toISOString());
  assert.equal(j.status, 'completed', 'the status does not move');
  const again = R.orderDelivered(out.store, 'F-1', ctx);
  assert.deepEqual([again.status, again.body.unchanged, again.store], [200, true, undefined]);
  assert.deepEqual(again.body.order, out.body.order);
  const early = R.orderDelivered(book(), 'J-1', ctx);
  assert.deepEqual([early.status, early.body], [409, { error: 'Only a finished job can be marked delivered.', code: 'not_completed' }]);
  assert.equal(R.orderDelivered(book(), 'nope', ctx).status, 404);
});

test('delivered and a cancel are keyed actions (Idempotency-Key replays them)', () => {
  const I = require('../lib/lan-idempotency.js');
  assert.ok(I.applies('POST', '/api/orders/F-1/delivered'));
  assert.ok(I.applies('PATCH', '/api/orders/J-1'));
});

test('an API token cannot mark delivered either (the manager routes\' orders:manage)', () => {
  const T = require('../lib/api-token-scopes.js');
  assert.equal(T.requiredScope('/v1/orders/F-1/delivered', 'POST'), 'orders:manage');
  assert.ok(!T.SCOPES.includes('orders:manage') && !T.SCOPES.includes('orders:cancel'));
});

test('cancel: judged again on the job inside the write: a Decline that loses the race to the customer\'s yes is refused (#3409 review)', () => {
  // The gate saw a quote: a manager without the grant may decline it (quote:write).
  const V = require('../lib/device-roles.js');
  const seen = book();
  const gate = V.allowsDeviceRequest({ role: 'manager', rolesVersion: 1 }, '/api/orders/Q-1', 'PATCH', '{\"status\":\"cancelled\"}', seen.printLog.find((o) => o.id === 'Q-1'));
  assert.deepEqual([gate.ok, gate.required], [true, 'quote:write']);
  // Between the gate and the write, the customer says yes: an order, numbered.
  const approved = R.orderApprove(seen, 'Q-1', declineCtx);
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const fresh = approved.store;
  const job = fresh.printLog.find((o) => o.id === 'Q-1');
  assert.notEqual(job.status, 'quote');
  // The write reads the fresh book: no longer a quote, and the caller holds no cancel scope.
  const out = R.orderPatch(fresh, 'Q-1', { status: 'cancelled' }, declineCtx);
  assert.deepEqual([out.status, out.body], [403, { reason: 'role-scope', required: 'orders:cancel' }]);
  assert.equal(out.store, undefined, 'nothing written');
  // With the scope (the owner, a ticked phone) the same cancel goes through.
  assert.equal(R.orderPatch(fresh, 'Q-1', { status: 'cancelled' }, ctx).status, 200);
});

test('cancel: with no word from the host on the cancel scope, a job is refused (fail closed)', () => {
  const out = R.orderPatch(book(), 'J-1', { status: 'cancelled' }, { nowMs: 1 });
  assert.deepEqual([out.status, out.body], [403, { reason: 'role-scope', required: 'orders:cancel' }]);
  assert.equal(R.orderPatch(book(), 'J-1', { status: 'cancelled' }, { nowMs: 1, mayCancel: 'yes' }).status, 403, 'only true counts');
});
