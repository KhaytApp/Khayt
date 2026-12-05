/**
 * A connector's outbox and grant fingerprint (lib/plugin-host.js,
 * lib/plugin-manifest.js grantCanonical). The Mac's Swift ConnectorOutbox is
 * held to test/fixtures/connector-outbox-vectors.json; this keeps the fixture
 * equal to what the lib says today.
 */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../scripts/connector-outbox-vectors.js');

test('the fixture is what the lib says today', () => {
  const onDisk = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/connector-outbox-vectors.json'), 'utf8'));
  assert.deepEqual(onDisk, JSON.parse(JSON.stringify(build())),
    'the outbox rule changed: run node scripts/connector-outbox-vectors.js and move the Swift (ConnectorOutbox.swift) with it');
});
