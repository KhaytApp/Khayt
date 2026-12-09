/**
 * Which of the shop's keys a connector sends, and where (lib/plugin-manifest.js
 * routesOf, its `secret:` half). The Mac's Swift port (ConnectorKeyRoutes) is
 * held to test/fixtures/connector-key-routes-vectors.json; this keeps that
 * fixture equal to what the lib says today.
 */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../scripts/connector-key-routes-vectors.js');

test('the fixture is what routesOf says today', () => {
  const onDisk = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/connector-key-routes-vectors.json'), 'utf8'));
  assert.deepEqual(onDisk, JSON.parse(JSON.stringify(build())),
    'lib/plugin-manifest.js changed which keys go where: run node scripts/connector-key-routes-vectors.js and move the Swift with it');
});

test('the vectors cover every way a key leaves: auth, URL, body, refresh', () => {
  const routes = build().cases.flatMap((c) => c.routes.map((r) => r.key));
  for (const k of ['apiKey', 'token', 'password', 'tenant', 'statusKey']) assert.ok(routes.includes(k), k);
  // A plain-http URL has no host, so it carries no route at all.
  assert.deepEqual(build().cases.find((c) => c.name.startsWith('not https')).routes, []);
});
