'use strict';
/**
 * The QC-fail vectors are what their generator writes, byte for byte (Dev Hub, Dec 21). The fixture
 * was edited by hand when a severity became required (#3488), and the generator, left behind, threw
 * severity_required; run as it was, it would have rewritten 60 cases and dropped 5. Run here with
 * the file write caught, so nothing on disk changes.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('scripts/write-qc-fail-route-vectors.js writes test/fixtures/qc-fail-route-vectors.json exactly', () => {
  const fixture = path.join(__dirname, 'fixtures', 'qc-fail-route-vectors.json');
  const want = fs.readFileSync(fixture, 'utf8');
  const script = require.resolve('../scripts/write-qc-fail-route-vectors.js');
  const realWrite = fs.writeFileSync;
  const realLog = console.log;
  let written = null;
  fs.writeFileSync = (file, data) => {
    if (path.resolve(String(file)) === path.resolve(fixture)) written = String(data);
    else realWrite(file, data);
  };
  console.log = () => {};
  try {
    delete require.cache[script];
    require(script);
  } finally {
    fs.writeFileSync = realWrite;
    console.log = realLog;
    delete require.cache[script];
  }
  assert.ok(written != null, 'the generator wrote the fixture');
  assert.equal(written, want, 'regenerate with: node scripts/write-qc-fail-route-vectors.js');
});
