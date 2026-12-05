#!/usr/bin/env node
/**
 * Writes test/fixtures/connector-outbox-vectors.json: a connector outbox's
 * moves (lib/plugin-host.js withQueued, withoutQueued, withFailed, withRetried,
 * failedQueued, dueQueued, withHeld) and lib/plugin-manifest.js
 * grantCanonical, each as inputs and what the lib returns. The Mac's Swift
 * ConnectorOutbox is held to the same file (ConnectorOutboxVectorTests).
 *
 *   node scripts/connector-outbox-vectors.js       rewrite the fixture
 */
'use strict';
// Before any Date use: a no-offset date-time is local time in JS.
process.env.TZ = 'UTC';

const fs = require('node:fs');
const path = require('node:path');
const H = require('../lib/plugin-host.js');
const M = require('../lib/plugin-manifest.js');

const T0 = Date.parse('2026-12-05T10:00:00.000Z');
const item = (d, extra = {}) => ({ delivery: d, event: 'order_shipped', orderId: 'J-1', ...extra });
const big = Array.from({ length: 201 }, (_, i) => item('d' + i, { nextAttemptAt: '2026-12-05T09:00:00.000Z' }));

const cases = {
  withQueued: [
    { name: 'added at the end', list: [item('a')], item: item('b'), next: '2026-12-05T10:05:00.000Z' },
    { name: 'the same delivery replaces its old copy', list: [item('a', { nextAttemptAt: 'x' }), item('b')], item: item('a'), next: '2026-12-05T11:00:00.000Z' },
    { name: 'non-objects dropped; capped at 200', list: [null, 'x', ...big], item: item('new'), next: '2026-12-05T10:00:00.000Z' },
    { name: 'not a list', list: null, item: item('a'), next: 'n' },
  ].map((c) => ({ ...c, out: H.withQueued(c.list, c.item, c.next) })),
  withoutQueued: [
    { name: 'removes that delivery only', list: [item('a'), item('b'), 7], delivery: 'a' },
  ].map((c) => ({ ...c, out: H.withoutQueued(c.list, c.delivery) })),
  withFailed: [
    { name: 'kept with failed, no next attempt', list: [item('a', { nextAttemptAt: 'n' })], item: item('a', { nextAttemptAt: 'n' }), at: '2026-12-05T10:00:00.000Z', message: 'Declined' },
  ].map((c) => ({ ...c, out: H.withFailed(c.list, c.item, c.at, c.message) })),
  withRetried: [
    { name: 'a failed one is due again; others untouched', list: [item('a', { failed: { at: 't', message: 'm' } }), item('b', { failed: { at: 't', message: 'm' } }), item('c')], delivery: 'a', now: '2026-12-05T10:00:00.000Z' },
    { name: 'not failed: untouched', list: [item('a', { nextAttemptAt: 'n' })], delivery: 'a', now: 'x' },
  ].map((c) => ({ ...c, out: H.withRetried(c.list, c.delivery, c.now) })),
  failedQueued: [
    { name: 'only failed with a string delivery', list: [item('a', { failed: { at: 't', message: 'm' } }), item('b'), { delivery: 5, failed: {} }, 'x'] },
  ].map((c) => ({ ...c, out: H.failedQueued(c.list) })),
  dueQueued: [
    { name: 'due, not yet, unreadable, failed, empty delivery', nowMs: T0, list: [
      item('due', { nextAttemptAt: '2026-12-05T09:59:59.000Z' }), item('later', { nextAttemptAt: '2026-12-05T10:00:01.000Z' }),
      item('unreadable', { nextAttemptAt: 'soon' }), item('nonext'), item('failed', { failed: { at: 't', message: 'm' } }),
      { delivery: '' }, item('exact', { nextAttemptAt: '2026-12-05T10:00:00.000Z' })] },
  ].map((c) => ({ ...c, out: H.dueQueued(c.list, c.nowMs) })),
  withHeld: [
    { name: 'first hold: since now, rechecked in 15 minutes', list: [], item: item('a'), nowMs: T0 },
    { name: 'held again: since kept from the outbox copy, not the item', list: [item('a', { held: { since: '2026-12-04T10:00:00.000Z' } })], item: item('a', { held: { since: 'bogus' } }), nowMs: T0 },
    { name: 'held 48 h: failed not_confirmed', list: [item('a', { held: { since: '2026-12-03T10:00:00.000Z' } })], item: item('a'), nowMs: T0 },
    { name: 'an unreadable since starts over', list: [item('a', { held: { since: 'yesterday' } })], item: item('a'), nowMs: T0 },
  ].map((c) => ({ ...c, out: H.withHeld(c.list, c.item, c.nowMs) })),
  withHeldDue: [
    { name: 'held for this connector: due now, since kept', list: [item('a', { id: 'com.example.a', held: { since: '2026-12-04T10:00:00.000Z' }, nextAttemptAt: '2026-12-06T10:00:00.000Z' })], id: 'com.example.a', nowIso: '2026-12-05T10:00:00.000Z' },
    { name: 'another connector, failed, or not held: untouched', list: [item('a', { id: 'other', held: { since: '2026-12-04T10:00:00.000Z' } }), item('b', { id: 'com.example.a', held: { since: 'x' }, failed: { at: 'x', message: 'not_confirmed' } }), item('c', { id: 'com.example.a' }), 'junk', null], id: 'com.example.a', nowIso: '2026-12-05T10:00:00.000Z' },
    { name: 'not a list', list: null, id: 'com.example.a', nowIso: '2026-12-05T10:00:00.000Z' },
  ].map((c) => ({ ...c, out: H.withHeldDue(c.list, c.id, c.nowIso) })),
  grantWithin: (() => {
    const g = { version: '1', fields: ['a', 'b'], domains: ['x.example'], scopes: ['fields.write'], routes: ['x.example a', 'x.example b'], refresh: 30 };
    return [
      { name: 'the same', next: g, confirmed: g },
      { name: 'narrower, new version', next: { ...g, version: '2', fields: ['a'], routes: ['x.example a'] }, confirmed: g },
      { name: 'empty lists', next: { version: '3' }, confirmed: g },
      { name: 'one more field', next: { ...g, fields: ['a', 'b', 'c'] }, confirmed: g },
      { name: 'one more domain', next: { ...g, domains: ['x.example', 'y.example'] }, confirmed: g },
      { name: 'one more scope', next: { ...g, scopes: ['fields.write', 'jobs.write'] }, confirmed: g },
      { name: 'a key to a host', next: { ...g, routes: [...g.routes, 'x.example secret:KEY'] }, confirmed: g },
      { name: 'the same hosts and keys, one key re-pointed to the other host', next: { ...g, domains: ['x.example', 'y.example'], routes: ['y.example secret:KEY', 'x.example a'] }, confirmed: { ...g, domains: ['x.example', 'y.example'], routes: ['x.example secret:KEY', 'y.example a'] } },
      { name: 'a field re-pointed to the other host', next: { ...g, domains: ['x.example', 'y.example'], routes: ['y.example a'] }, confirmed: { ...g, domains: ['x.example', 'y.example'], routes: ['x.example a'] } },
      { name: 'refresh less often', next: { ...g, refresh: 60 }, confirmed: g },
      { name: 'refresh more often', next: { ...g, refresh: 15 }, confirmed: g },
      { name: 'no refresh now', next: { ...g, refresh: undefined }, confirmed: g },
      { name: 'a refresh where there was none', next: g, confirmed: { ...g, refresh: undefined } },
      { name: 'refresh not whole reads none', next: { ...g, refresh: 7.5 }, confirmed: { ...g, refresh: 0 } },
      { name: 'non-strings ignored', next: { ...g, fields: ['a', 7, null] }, confirmed: g },
      { name: 'lists not lists', next: { version: '1', fields: 'a' }, confirmed: { version: '1' } },
      { name: 'routes gone: read as every field and key to every host — wider', next: { version: '1', fields: ['a'], domains: ['x.example', 'y.example'] }, confirmed: { version: '1', fields: ['a'], domains: ['x.example', 'y.example'], routes: ['x.example a', 'x.example secret:KEY'] } },
      { name: 'routes added where there were none, with a named key: asks again (secret:* does not cover it)', next: { version: '1', fields: ['a'], domains: ['x.example', 'y.example'], routes: ['x.example a', 'x.example secret:KEY'] }, confirmed: { version: '1', fields: ['a'], domains: ['x.example', 'y.example'] } },
      { name: 'both route-less, the same', next: { version: '2', fields: ['a'], domains: ['x.example'] }, confirmed: { version: '1', fields: ['a'], domains: ['x.example'] } },
      { name: 'a named key is not covered by secret:*', next: { version: '1', routes: ['x.example secret:KEY'] }, confirmed: { version: '1', domains: ['x.example'] } },
      { name: 'secret:* covered by an equal secret:*', next: { version: '1', routes: ['x.example secret:*'] }, confirmed: { version: '1', domains: ['x.example'] } },
      { name: 'an explicit empty routes list', next: { version: '1', fields: ['a'], domains: ['x.example'], routes: [] }, confirmed: { version: '1', fields: ['a'], domains: ['x.example'], routes: ['x.example a'] } },
      { name: 'no next', next: null, confirmed: g },
      { name: 'no confirmed', next: g, confirmed: null },
    ].map((c) => ({ ...c, out: M.grantWithin(c.next, c.confirmed) }));
  })(),
  grantCanonical: [
    { name: 'sorted lists', granted: { version: '1.2.0', fields: ['order.number', 'customer.phone'], domains: ['b.example', 'a.example'], scopes: ['fields.write'] } },
    { name: 'non-strings dropped, missing lists empty', granted: { version: 3, fields: ['x', 7, null] } },
    { name: 'no grant', granted: null },
    { name: 'UTF-16 order (upper before lower)', granted: { version: 'v', fields: ['b', 'B', 'a', 'Ä'] } },
    { name: 'routes counted, sorted', granted: { version: '1', fields: ['f'], routes: ['b.example secret:KEY', 'a.example f'] } },
    { name: 'a routes-only change', granted: { version: '1', fields: ['f'], routes: ['a.example f', 'a.example secret:KEY'] } },
    { name: 'refresh counted', granted: { version: '1', fields: ['f'], refresh: 30 } },
    { name: 'refresh not a safe whole number reads 0', granted: { version: '1', fields: ['f'], refresh: 1.5 } },
    { name: 'refresh a string reads 0', granted: { version: '1', fields: ['f'], refresh: '30' } },
    { name: 'a comma inside a value', granted: { version: '1', fields: ['a,b'] } },
    { name: 'a bar inside a value', granted: { version: '1', fields: ['a|d=x'] } },
    { name: 'non-ASCII: lengths in UTF-16 units', granted: { version: '١٫٠', fields: ['طلب.رقم', '😀'] } },
    { name: 'an empty grant', granted: {} },
    { name: 'route-less: every field and key to every domain', granted: { version: '1', fields: ['b', 'a'], domains: ['y.example', 'x.example'] } },
    { name: 'explicit empty routes differ from none', granted: { version: '1', fields: ['b', 'a'], domains: ['y.example', 'x.example'], routes: [] } },
    { name: 'routes not a list', granted: { version: '1', routes: 'a.example f' } },
  ].map((c) => ({ ...c, out: M.grantCanonical(c.granted) })),
};

// Date.parse, as the outbox reads nextAttemptAt and held.since (#3020 review
// 7; the set from the Electron lane). A form with no offset is LOCAL time in
// JS, so the file is generated under TZ=UTC (set at the top) and pinned so.
const DATES = [
  '2026-12-02', '2026-12', '2026', '2026-12-02T10:00', '2026-12-02T10:00:00', '2026-12-02T10:00:00z',
  '2026-12-02T10:00:00Z', 'Wed, 02 Dec 2026 10:00:00 GMT', '02 Dec 2026 10:00:00 GMT',
  '2026-12-02T10:00:00.123Z', '2026-12-02T10:00:00.1Z', '2026-12-02T10:00:00.123456Z',
  '2026-12-02T13:00:00+03:00', '2026-12-02T10:00:00+0300', '2026-12-02T05:00:00-05:00',
  '2024-02-29T00:00:00Z', '2026-12-31T23:59:59.999Z', '1969-12-31T23:59:59Z',
  '٢٠٢٦-١٢-٠٢T10:00:00Z', '1764669600000', '', ' 2026-12-02T10:00:00Z ', 'yesterday', 'bogus',
  '2026-13-02T10:00:00Z', '2026-12-32T10:00:00Z', '2026-12-02T25:00:00Z', '2026-12-02T10:60:00Z',
];
cases.dateParse = DATES.map((s) => { const n = Date.parse(s); return { s, out: Number.isFinite(n) ? n : null }; });

// The same reader in a time zone that is NOT UTC (#3020 re-review): a form with no offset is
// LOCAL time in JS, so a parseMs that reads it as UTC is 3 h off in Riyadh. Pinned under
// Asia/Riyadh (+03:00, no daylight saving), then back to UTC for anything after. Node re-reads
// TZ when process.env.TZ changes. `tz` names the zone the outputs were taken in.
const LOCAL_DATES = DATES.concat([
  '2026-12-02 10:00:00', '2026/12/02', 'Dec 2 2026', '+002026-12-02T10:00:00Z', '2026-12-02T10:00:00.5',
]);
process.env.TZ = 'Asia/Riyadh';
cases.dateParseRiyadh = { tz: 'Asia/Riyadh', cases: LOCAL_DATES.map((s) => { const n = Date.parse(s); return { s, out: Number.isFinite(n) ? n : null }; }) };
process.env.TZ = 'UTC';

// Which shop a device's yes belongs to (#3020 re-review).
cases.connectorShopKey = [
  { name: 'cloud: origin lowercased, default port gone', settings: { cloud: { url: 'HTTPS://Cloud.KhaytApp.com:443/v1/x?y=1', shopId: 'S-1' }, bookId: '11111111-2222-4333-8444-555555555555' } },
  { name: 'cloud: another port kept', settings: { cloud: { url: 'http://192.168.1.5:8080', shopId: 'S-1' } } },
  { name: 'cloud: http default port gone', settings: { cloud: { url: 'http://example.com:80/', shopId: 'S-1' } } },
  { name: 'cloud: credentials are not the origin', settings: { cloud: { url: 'https://user:pass@cloud.example.com/', shopId: 'S-1' } } },
  { name: 'cloud with no shopId: the book', settings: { cloud: { url: 'https://cloud.example.com', shopId: '' }, bookId: '11111111-2222-4333-8444-555555555555' } },
  { name: 'cloud url not http(s): the book', settings: { cloud: { url: 'ftp://cloud.example.com', shopId: 'S-1' }, bookId: '11111111-2222-4333-8444-555555555555' } },
  { name: 'cloud url with a space: the book', settings: { cloud: { url: 'https://cloud.example.com/a b', shopId: 'S-1' }, bookId: '11111111-2222-4333-8444-555555555555' } },
  { name: 'cloud url not ASCII: the book', settings: { cloud: { url: 'https://خيط.example', shopId: 'S-1' }, bookId: '11111111-2222-4333-8444-555555555555' } },
  { name: 'cloud url an IPv6 literal: the book', settings: { cloud: { url: 'https://[::1]:8443', shopId: 'S-1' }, bookId: '11111111-2222-4333-8444-555555555555' } },
  { name: 'cloud url not a URL: the book', settings: { cloud: { url: 'https://', shopId: 'S-1' }, bookId: '11111111-2222-4333-8444-555555555555' } },
  { name: 'shopId not a string: the book', settings: { cloud: { url: 'https://cloud.example.com', shopId: 7 }, bookId: '11111111-2222-4333-8444-555555555555' } },
  { name: 'book only', settings: { bookId: '0e7c1c5e-3a0b-4f0e-9a5e-0c9f3b1d2a10' } },
  { name: 'bookId not a string', settings: { bookId: 12 } },
  { name: 'bookId upper case: read lowercase', settings: { bookId: '0E7C1C5E-3A0B-4F0E-9A5E-0C9F3B1D2A10' } },
  { name: 'bookId not a UUID: no shop', settings: { bookId: 'x' } },
  { name: 'bookId a UUID with junk around it: no shop', settings: { bookId: ' 0e7c1c5e-3a0b-4f0e-9a5e-0c9f3b1d2a10' } },
  { name: 'nothing yet', settings: {} },
  { name: 'no settings', settings: null },
].map((c) => ({ ...c, out: M.connectorShopKey(c.settings) }));

function build() {
  return { note: 'Generated by scripts/connector-outbox-vectors.js from lib/plugin-host.js and lib/plugin-manifest.js.', cases };
}
if (require.main === module) {
  const file = path.join(__dirname, '..', 'test/fixtures/connector-outbox-vectors.json');
  fs.writeFileSync(file, JSON.stringify(build(), null, 1) + '\n');
  console.log('wrote', path.relative(process.cwd(), file));
}
module.exports = { build };
