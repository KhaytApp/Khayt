'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPrinterHolds } = require('../lib/main/printer-holds.js');

test('a hold runs from the first send to the end of the last; one much later is its own', () => {
  const h = createPrinterHolds();
  assert.equal(h.of('M1', 5), null);
  h.begin('M1', 1000); h.begin('M1', 2000);
  h.end('M1', 3000);
  assert.deepEqual(h.of('M1', 9000), { from: 1000, to: 9000 }, 'still sending');
  h.end('M1', 200000);
  assert.deepEqual(h.of('M1', 900000), { from: 1000, to: 200000 });
  h.begin('M1', 220000); h.end('M1', 221000);
  assert.deepEqual(h.of('M1', 900000), { from: 1000, to: 221000 }, 'at once after: one hold');
  h.begin('M1', 400000);
  assert.deepEqual(h.of('M1', 400500), { from: 400000, to: 400500 });
  h.end('M2', 1); // never begun
  assert.equal(h.of('M2', 5), null);
});

test('main.js notes every send and command, and hands the hold to every reading it keeps', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const body = src.slice(src.indexOf('async function commanding('), src.indexOf('const yieldingFor ='));
  assert.match(body, /printerHolds\.begin\(id/);
  assert.match(body, /finally \{[\s\S]*printerHolds\.end\(id/);
  const kept = src.split('\n').filter((l) => /(printerStatusCache\[[^\]]+\] = |freshPrinter|return )mergePollSuccess\(/.test(l) && !/fetchPrinterStatus\(m\)/.test(l));
  assert.equal(kept.length, 3);
  for (const l of kept) assert.match(l, /printerHolds\.of\(/, l);
});
