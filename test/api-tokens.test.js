const { test } = require('node:test');
const assert = require('node:assert/strict');
const T = require('../lib/api-tokens.js');

test('generateToken: prefixed plaintext once, only a hash persisted', () => {
  const { token, record } = T.generateToken({ label: 'Zapier', scopes: ['orders:read', 'orders:write'] });
  assert.ok(token.startsWith('khayt_'), 'prefixed');
  assert.ok(token.length > 40, 'high entropy');
  assert.equal(record.hash, T.hashToken(token));
  assert.equal(JSON.stringify(record).includes(token), false, 'plaintext never stored in the record');
  assert.deepEqual(record.scopes, ['orders:read', 'orders:write']);
  assert.equal(record.lastUsedAt, null);
});

test('generateToken: drops unknown scopes and clamps the label', () => {
  const { record } = T.generateToken({ label: 'x'.repeat(200), scopes: ['orders:read', 'bogus:scope'] });
  assert.deepEqual(record.scopes, ['orders:read']);
  assert.equal(record.label.length, 60);
});

test('generateToken: two mints never collide', () => {
  const a = T.generateToken({ scopes: [] });
  const b = T.generateToken({ scopes: [] });
  assert.notEqual(a.token, b.token);
  assert.notEqual(a.record.id, b.record.id);
});

test('verifyToken: matches the right record, rejects unknown and revoked', () => {
  const a = T.generateToken({ label: 'A', scopes: ['orders:read'] });
  const b = T.generateToken({ label: 'B', scopes: ['clients:read'] });
  const store = [a.record, b.record];
  assert.equal(T.verifyToken(a.token, store).label, 'A');
  assert.equal(T.verifyToken(b.token, store).label, 'B');
  // Revocation = removing the record → immediately unusable.
  assert.equal(T.verifyToken(a.token, [b.record]), null, 'revoked token denied');
  assert.equal(T.verifyToken('khayt_totallybogus', store), null);
  assert.equal(T.verifyToken('', store), null);
  assert.equal(T.verifyToken(null, store), null);
  assert.equal(T.verifyToken('no-prefix', store), null, 'unprefixed rejected');
});

test('verifyToken: tolerates malformed records without throwing', () => {
  const a = T.generateToken({ scopes: [] });
  assert.equal(T.verifyToken(a.token, [null, {}, { hash: 123 }, { hash: 'short' }]), null);
  assert.equal(T.verifyToken(a.token, null), null);
});

test('bearerFromHeader parses only well-formed prefixed bearers', () => {
  assert.equal(T.bearerFromHeader('Bearer khayt_abc'), 'khayt_abc');
  assert.equal(T.bearerFromHeader('bearer   khayt_abc'), 'khayt_abc');
  assert.equal(T.bearerFromHeader('Bearer someothertoken'), null, 'foreign token ignored');
  assert.equal(T.bearerFromHeader('Basic khayt_abc'), null);
  assert.equal(T.bearerFromHeader(''), null);
  assert.equal(T.bearerFromHeader(undefined), null);
});

test('hasScope is exact — no implicit widening', () => {
  const rec = { scopes: ['orders:read'] };
  assert.equal(T.hasScope(rec, 'orders:read'), true);
  assert.equal(T.hasScope(rec, 'orders:write'), false, 'read does NOT imply write');
  assert.equal(T.hasScope(rec, 'clients:read'), false);
  assert.equal(T.hasScope(null, 'orders:read'), false);
  assert.equal(T.hasScope({}, 'orders:read'), false);
});

test('requiredScope maps path + method to the needed scope', () => {
  assert.equal(T.requiredScope('/v1/orders', 'GET'), 'orders:read');
  assert.equal(T.requiredScope('/v1/orders', 'POST'), 'orders:write');
  assert.equal(T.requiredScope('/v1/orders/INV-1', 'PATCH'), 'orders:write');
  assert.equal(T.requiredScope('/v1/queue', 'GET'), 'orders:read');
  assert.equal(T.requiredScope('/v1/clients', 'POST'), 'clients:write');
  assert.equal(T.requiredScope('/v1/inventory', 'GET'), 'inventory:read');
  assert.equal(T.requiredScope('/v1/inventory/SP-1', 'DELETE'), 'inventory:write');
  assert.equal(T.requiredScope('/v1/machines', 'GET'), 'machines:read');
  assert.equal(T.requiredScope('/v1/machines', 'POST'), 'machines:write', 'no machine writes over the API: a scope no token can hold');
  assert.equal(T.requiredScope('/v1/status', 'GET'), null, 'public status needs no scope');
});

test('the manager phone\'s job actions are in no token\'s scope (Mac beta.45 review)', () => {
  // A payment, quote shared, ship and shipped are a signed phone's, checked against its role; a token
  // skips the role check, so an orders:write token could have recorded money. They ask for
  // orders:manage, which no token holds.
  assert.equal(T.isValidScope('orders:manage'), false, 'no token can be granted it');
  for (const prefix of ['/v1', '/api']) {
    for (const action of ['payment', 'shared', 'ship', 'shipped']) {
      assert.equal(T.requiredScope(`${prefix}/orders/INV-1/${action}`, 'POST'), 'orders:manage', `${prefix} ${action}`);
      assert.equal(T.requiredScope(`${prefix}/orders/INV-1/${action}/`, 'POST'), 'orders:manage', `${prefix} ${action}/`);
    }
  }
  // Everything else on a job is as it was.
  assert.equal(T.requiredScope('/v1/orders/INV-1', 'PATCH'), 'orders:write');
  assert.equal(T.requiredScope('/v1/orders/INV-1/payment', 'GET'), 'orders:read', 'reading is not acting');
  assert.equal(T.requiredScope('/v1/orders/INV-1/payments-history', 'POST'), 'orders:write', 'only those four names');
  assert.equal(T.requiredScope('/v1/orders', 'POST'), 'orders:write');
});

test('the phone-only routes are in no scope, so a token never stands in for the PIN there', () => {
  // The Mac's printer commands and expense route take a signed, enrolled phone
  // and ask only that the device header is present once the PIN gate has
  // passed. A token passes that gate only on a route with a scope, so these
  // must have none (the job-photo route sits under /orders, has one, and
  // refuses a token by hand in LanServer.swift). Beta.34 security review.
  for (const verb of ['pause', 'resume', 'stop', 'cancel']) {
    assert.equal(T.requiredScope(`/v1/printer/M1/${verb}`, 'POST'), null, verb);
  }
  assert.equal(T.requiredScope('/v1/expense', 'POST'), null);
});

test('redactTokens never exposes the hash', () => {
  const { record } = T.generateToken({ label: 'A', scopes: ['orders:read'] });
  const out = T.redactTokens([record]);
  assert.equal(out[0].label, 'A');
  assert.equal(out[0].hash, undefined);
  assert.equal(JSON.stringify(out).includes(record.hash), false);
  assert.deepEqual(T.redactTokens(null), []);
});
