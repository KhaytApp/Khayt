'use strict';
// What runs short and how much to order (lib/reorder.js runningShort), held by the shared cases of
// test/fixtures/running-short-vectors.json, which the Mac and iPhone can run too.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const V = require('./fixtures/running-short-vectors.json');
const { run } = require('../scripts/write-running-short-vectors.js');

assert.ok(V.cases.length >= 16, 'the cases are there');
for (const c of V.cases) test(`running short: ${c.name}`, () => assert.deepEqual(run(c), c.expect));
