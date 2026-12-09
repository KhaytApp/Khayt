'use strict';
// A credit note keeps whether it was issued with its ZATCA QR (issued.zatcaQr), for the iPhone's reprint (#3170).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const R = require('../lib/invoice-reversal.js');
const V = require('./fixtures/credit-note-zatca-mark-vectors.json');

test('the vectors are what the rule writes', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-credit-note-zatca-mark-vectors.js'), '--check'], { stdio: 'pipe' });
});

for (const v of V.vectors) {
  test(`vectors: ${v.name}`, () => {
    const order = { id: 'J', price: 1150, status: 'completed', date: '2026-12-01' };
    const opts = { amount: 115, now: '2026-12-08T10:00:00.000Z', id: 'CN-x', issued: { clientName: 'Walk-in' } };
    if (v.tax) opts.tax = v.tax;
    if (v.settings) opts.settings = v.settings;
    const n = R.creditNote(order, opts).note;
    assert.equal(n.issued.zatcaQr === undefined ? null : n.issued.zatcaQr, v.zatcaQr);
  });
}

test('a note with no `issued` snapshot gets no mark (nothing to keep it on)', () => {
  const n = R.creditNote({ id: 'J', price: 1150 }, { amount: 115, now: '2026-12-08T10:00:00.000Z', id: 'CN-y',
    tax: { mode: 'inclusive', rates: [{ id: 'v', percent: 15 }] }, settings: { enableZatca: true, bizEn: 'X' } }).note;
  assert.equal(n.issued, undefined);
});

test('the desktop passes its settings when it issues a note', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'invoicing.js'), 'utf8');
  assert.match(src, /tax: taxProfile, digits, settings,/);
});
