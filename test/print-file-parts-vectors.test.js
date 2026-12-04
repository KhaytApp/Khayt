/**
 * The files one print is made of (lib/print-file-parts.js). The Mac's Swift
 * port (PrintFileParts) is held to test/fixtures/print-file-parts-vectors.json;
 * this keeps the fixture equal to what the lib says today.
 */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../scripts/print-file-parts-vectors.js');

test('the fixture is what lib/print-file-parts.js says today', () => {
  const onDisk = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/print-file-parts-vectors.json'), 'utf8'));
  assert.deepEqual(onDisk, JSON.parse(JSON.stringify(build())),
    'the rule changed: run node scripts/print-file-parts-vectors.js and move the Swift (PrintFileParts.swift) with it');
});
