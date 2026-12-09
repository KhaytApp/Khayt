'use strict';
/**
 * Connectors v1.1, gap 3 (Figma 283:221 B/E) and grantedAt:
 *  - consent records WHEN it was given (grantedAt), at the one place both
 *    apps give it, and keeps it through auto-updates and Revert;
 *  - each device confirms before its own first send, on one canonical form of
 *    the grant (grantCanonical — the string the iPhone has hashed since v1);
 *  - an event for a connector this computer has not confirmed waits without
 *    spending a try, and after 48 h becomes a failed `not_confirmed` entry,
 *    never vanishing (Dev Hub (a)).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../lib/plugin-manifest.js');
const H = require('../lib/plugin-host.js');
const U = require('../lib/plugin-update.js');

const LAMHA = require('../plugins/samples/lamha-shipping.json');
const T0 = Date.parse('2026-12-02T09:14:00.000Z');

test('consent writes grantedAt, once, at the injected clock', () => {
  const e = H.consentedEntry(null, LAMHA, T0);
  assert.equal(e.ext.grantedAt, '2026-12-02T09:14:00.000Z');
  // In `ext`, so an older build's checkEntry still accepts the entry.
  assert.equal(M.checkEntry(e).ok, true);
  assert.deepEqual(e.granted, M.grantFor(LAMHA));
  // Installing over it again is a new consent: a new time.
  const again = H.consentedEntry(e, LAMHA, T0 + 3600e3);
  assert.equal(again.ext.grantedAt, '2026-12-02T10:14:00.000Z');
  // An entry from before v1.1 has none, and nothing invents one.
  const old = Object.assign({}, e); delete old.ext;
  assert.equal(H.updatedEntry(old, LAMHA).ext, undefined);
  // Without a clock it still records the moment (the app's own Date.now()).
  assert.ok(Number.isFinite(Date.parse(H.consentedEntry(null, LAMHA).ext.grantedAt)));
  // Anything else already in ext is kept.
  assert.equal(H.consentedEntry(Object.assign({}, e, { ext: { other: 1 } }), LAMHA, T0).ext.other, 1);
});

test('grantCanonical: version, fields, domains, scopes, routes, refresh — sorted, so order never matters', () => {
  const g = M.grantFor(LAMHA);
  const c = M.grantCanonical(g);
  assert.ok(c.startsWith('2:g25:1.1.1'), c);
  assert.ok(c.includes('12:app.lamha.sa') && c.includes('12:fields.write'), c);
  // Netstring form: no separator inside a value can make two grants alike.
  assert.notEqual(M.grantCanonical({ version: '1', fields: ['a,b'] }), M.grantCanonical({ version: '1', fields: ['a', 'b'] }));
  assert.notEqual(M.grantCanonical({ version: '1', fields: ['a|d=x'] }), M.grantCanonical({ version: '1', fields: ['a'], domains: ['x'] }));
  // A route (a key to a host) or a refresh changes what is confirmed.
  assert.notEqual(M.grantCanonical(Object.assign({}, g, { routes: (g.routes || []).concat(['app.lamha.sa secret:API_KEY']) })), c);
  assert.notEqual(M.grantCanonical(Object.assign({}, g, { refresh: 30 })), c);
  assert.equal(M.grantCanonical(Object.assign({}, g, { refresh: 1.5 })), M.grantCanonical(Object.assign({}, g, { refresh: 0 })));
  const shuffled = Object.assign({}, g, { fields: g.fields.slice().reverse() });
  assert.equal(M.grantCanonical(shuffled), c);
  // A wider grant reads differently: every device asks again.
  const wider = Object.assign({}, g, { domains: g.domains.concat(['api.example.com']) });
  assert.notEqual(M.grantCanonical(wider), c);
  // No grant matches no confirmation.
  assert.equal(M.grantCanonical(null), '');
  assert.equal(M.grantCanonical(undefined), '');
});

test('a held event waits without spending a try, and keeps when it was first held', () => {
  const item = { delivery: 'd1', id: LAMHA.id, event: 'order_shipped', orderId: 'J1', attempt: 1 };
  const first = H.withHeld([], item, T0);
  assert.equal(first.expired, false);
  assert.equal(first.list.length, 1);
  assert.equal(first.list[0].attempt, 1, 'a held event spent a try');
  assert.equal(first.list[0].held.since, '2026-12-02T09:14:00.000Z');
  // Looked at again only when the hold runs out: one write, not one every few minutes.
  assert.equal(first.list[0].nextAttemptAt, new Date(T0 + H.HOLD_MS).toISOString());
  // Due again after the recheck, but not before.
  assert.equal(H.dueQueued(first.list, T0 + 60e3).length, 0);
  assert.equal(H.dueQueued(first.list, T0 + H.HOLD_MS).length, 1);
  // Held again later: the FIRST time is kept, even though the caller's item
  // does not carry it (the Mac's queue struct does not).
  const later = H.withHeld(first.list, item, T0 + 6 * 3600e3);
  assert.equal(later.list[0].held.since, '2026-12-02T09:14:00.000Z');
  assert.equal(later.list.length, 1);
});

test('held for 48 h: failed as not_confirmed, shown, never dropped', () => {
  const item = { delivery: 'd1', id: LAMHA.id, event: 'order_shipped', orderId: 'J1', attempt: 1 };
  const held = H.withHeld([], item, T0).list;
  const expired = H.withHeld(held, item, T0 + H.HOLD_MS);
  assert.equal(expired.expired, true);
  const failed = H.failedQueued(expired.list);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].failed.message, 'not_confirmed');
  assert.equal(failed[0].held, undefined);
  assert.equal(H.dueQueued(expired.list, T0 + H.HOLD_MS * 2).length, 0, 'a failed event is never due on its own');
  // Retry, once confirmed, makes it due again.
  const retried = H.withRetried(expired.list, 'd1', new Date(T0 + H.HOLD_MS).toISOString());
  assert.equal(H.dueQueued(retried, T0 + H.HOLD_MS).length, 1);
});

test('an update the shop agrees to records a new grantedAt; Revert gives back the old one', () => {
  const v1 = H.consentedEntry(null, LAMHA, T0);
  const wider = JSON.parse(JSON.stringify(LAMHA));
  wider.version = '1.2.0';
  wider.domains = wider.domains.concat(['api.example.com']);
  const settings = { plugins: [v1], connectorUpdates: { connectors: { [LAMHA.id]: {
    pending: { version: '1.2.0', manifest: wider, diff: {}, offeredAt: '2026-12-03T00:00:00.000Z' } } } } };
  const agreed = U.agree(settings, LAMHA.id, { nowMs: T0 + 86400e3 });
  assert.equal(agreed.ok, true);
  const now = agreed.settings.plugins.find((p) => p.id === LAMHA.id);
  assert.equal(now.ext.grantedAt, '2026-12-03T09:14:00.000Z');
  const back = U.revert(agreed.settings, LAMHA.id);
  assert.equal(back.ok, true);
  assert.equal(back.settings.plugins.find((p) => p.id === LAMHA.id).ext.grantedAt, '2026-12-02T09:14:00.000Z');
});

test('confirming makes every event held for that connector due now, nothing else', () => {
  const held = { delivery: 'd1', id: 'a', event: 'e', orderId: 'J', attempt: 1, held: { since: '2026-12-02T09:00:00.000Z' }, nextAttemptAt: '2026-12-04T09:00:00.000Z' };
  const other = Object.assign({}, held, { delivery: 'd2', id: 'b' });
  const failed = Object.assign({}, held, { delivery: 'd3', failed: { at: 'x', message: 'not_confirmed' } });
  const plain = { delivery: 'd4', id: 'a', event: 'e', orderId: 'J', attempt: 2, nextAttemptAt: '2026-12-05T00:00:00.000Z' };
  const out = H.withHeldDue([held, other, failed, plain], 'a', '2026-12-02T10:00:00.000Z');
  assert.equal(out[0].nextAttemptAt, '2026-12-02T10:00:00.000Z');
  assert.deepEqual(out[0].held, held.held, 'held.since was lost');
  assert.equal(out[0].attempt, 1, 'a try was spent');
  assert.deepEqual(out.slice(1), [other, failed, plain]);
});

test('grantWithin: a narrower grant keeps a device\'s yes, a wider one asks again', () => {
  const g = { version: '1', fields: ['a', 'b'], domains: ['x.example'], scopes: ['fields.write'], routes: ['x.example a', 'x.example b'], refresh: 30 };
  assert.equal(M.grantWithin(g, g), true);
  assert.equal(M.grantWithin(Object.assign({}, g, { version: '2', fields: ['a'], routes: ['x.example a'] }), g), true, 'a narrower update asked again');
  assert.equal(M.grantWithin(Object.assign({}, g, { refresh: 60 }), g), true, 'refreshing less often is narrower');
  assert.equal(M.grantWithin(Object.assign({}, g, { refresh: undefined }), g), true);
  assert.equal(M.grantWithin(Object.assign({}, g, { refresh: 15 }), g), false, 'refreshing more often is wider');
  assert.equal(M.grantWithin(g, Object.assign({}, g, { refresh: undefined })), false, 'a refresh where there was none is wider');
  assert.equal(M.grantWithin(Object.assign({}, g, { fields: ['a', 'b', 'c'] }), g), false);
  assert.equal(M.grantWithin(Object.assign({}, g, { routes: g.routes.concat(['x.example secret:KEY']) }), g), false, 'a key to a host is wider');
  assert.equal(M.grantWithin(null, g), false);
  assert.equal(M.grantWithin(g, null), false);
});

test('a route-less grant is the widest: it never stays within a grant that has routes', () => {
  const withRoutes = { version: '1', fields: ['a'], domains: ['x.example', 'y.example'], routes: ['x.example a', 'x.example secret:KEY'] };
  const routeless = { version: '1', fields: ['a'], domains: ['x.example', 'y.example'] };
  assert.equal(M.grantWithin(routeless, withRoutes), false, 'a reverted or older grant kept the yes');
  assert.equal(M.grantWithin(withRoutes, routeless), false, 'a named key is not covered by secret:*');
  assert.deepEqual(M.grantRouteList(routeless).sort(), ['x.example a', 'x.example secret:*', 'y.example a', 'y.example secret:*']);
  assert.notEqual(M.grantCanonical(routeless), M.grantCanonical(Object.assign({}, routeless, { routes: [] })));
});

test('connectorShopKey: the cloud shop, else the book, else nothing', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  assert.equal(M.connectorShopKey({ cloud: { url: 'https://Cloud.Example.com:443/x', shopId: 'S' }, bookId: id }), 'cloud:https://cloud.example.com|S');
  assert.equal(M.connectorShopKey({ bookId: id.toUpperCase() }), 'book:' + id);
  assert.equal(M.connectorShopKey({ bookId: 'b' }), '', 'a bookId that is not a UUID is no shop');
  assert.equal(M.connectorShopKey({}), '');
});
