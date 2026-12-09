#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for scoped API tokens (lib/api-token-scopes.js requiredScope + hasScope), for both
 * servers: the desktop's lib/lan-server.js and the Mac's LanServer.swift, which runs the same file.
 * Each case is a request (path, method) and the scope it needs; then which tokens may make it. Every
 * case states what it is FOR and the generator refuses to write a file where the rule says otherwise.
 *
 *   node scripts/write-api-token-scopes-vectors.js          write test/fixtures/api-token-scopes-vectors.json
 *   node scripts/write-api-token-scopes-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
const S = require('../lib/api-token-scopes.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'api-token-scopes-vectors.json');

/** Tokens to try each request with. */
const TOKENS = {
  readAll: ['orders:read', 'clients:read', 'inventory:read', 'machines:read'],
  writeAll: S.SCOPES.slice(),   // every scope a token CAN be granted
  machinesRead: ['machines:read'],
  ordersWrite: ['orders:write'],
};

// [path, method, the scope it is for]
const CASES = [
  ['/v1/orders', 'GET', 'orders:read'],
  ['/v1/orders', 'POST', 'orders:write'],
  ['/v1/orders/ord-1', 'PATCH', 'orders:write'],
  ['/v1/orders/ord-1', 'DELETE', 'orders:write'],
  ['/v1/queue', 'GET', 'orders:read'],
  ['/v1/clients', 'GET', 'clients:read'],
  ['/v1/clients', 'POST', 'clients:write'],
  ['/v1/waiting-list', 'POST', 'clients:write'],
  ['/v1/inventory/inv-1', 'PUT', 'inventory:write'],
  ['/v1/inventory', 'get', 'inventory:read'],
  ['/v1/machines', 'GET', 'machines:read'],
  ['/v1/machines/live', 'GET', 'machines:read'],
  ['/v1/machines/m-1/history', 'GET', 'machines:read'],
  // THE HOLE: a machine write needs machines:write, which no token can be granted.
  ['/v1/machines/care/m-1/done', 'POST', 'machines:write'],
  ['/v1/machines/care/m-1/defer', 'POST', 'machines:write'],
  ['/v1/machines/m-1', 'PATCH', 'machines:write'],
  ['/v1/machines/m-1', 'DELETE', 'machines:write'],
  // The manager phone's job actions: a signed phone's, role-checked; orders:manage, which no token
  // holds, so an orders:write token never records money or ships (Mac beta.45 review).
  ['/v1/orders/ord-1/payment', 'POST', 'orders:manage'],
  ['/v1/orders/ord-1/shared', 'POST', 'orders:manage'],
  ['/v1/orders/ord-1/ship', 'POST', 'orders:manage'],
  ['/v1/orders/ord-1/shipped', 'POST', 'orders:manage'],
  ['/api/orders/ord-1/payment', 'POST', 'orders:manage'],
  ['/v1/orders/ord-1/payment', 'GET', 'orders:read'],
  // Not a token collection: no scope, so the request goes on to the PIN check (never a bypass).
  ['/v1/expense', 'POST', null],
  ['/v1/status', 'GET', null],
];

function build() {
  const vectors = CASES.map(([p, method, forScope]) => {
    const required = S.requiredScope(p, method);
    if (required !== forScope) throw new Error(`${method} ${p}: the rule asks ${required}, the case is for ${forScope}`);
    const allowed = {};
    for (const [name, scopes] of Object.entries(TOKENS)) allowed[name] = required === null ? null : S.hasScope({ scopes }, required);
    return { path: p, method, required, allowed };
  });
  for (const v of vectors) {
    if (v.required === 'machines:write' && Object.values(v.allowed).some(Boolean)) throw new Error(`${v.method} ${v.path}: some token may write machines`);
    if (v.required === 'orders:manage' && Object.values(v.allowed).some(Boolean)) throw new Error(`${v.method} ${v.path}: some token may act for a manager phone`);
  }
  return {
    about: 'lib/api-token-scopes.js requiredScope(path, method) and hasScope, for the desktop and Mac LAN servers. '
      + 'Written by scripts/write-api-token-scopes-vectors.js; do not edit by hand. `required: null` means no token scope: '
      + 'the request falls through to the PIN check. `allowed[token]` is whether a token with those scopes passes the scope check '
      + '(null where no scope applies). machines:write is not grantable (not in SCOPES), so no token writes machines.',
    grantable: S.SCOPES.slice(),
    tokens: TOKENS,
    vectors,
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('api-token-scopes-vectors.json is stale: run node scripts/write-api-token-scopes-vectors.js'); process.exit(1); }
  console.log('api-token-scopes vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + path.relative(process.cwd(), OUT));
}
