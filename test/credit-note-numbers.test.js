'use strict';
/**
 * Credit notes have their own numbers (Website lane #16, a VAT compliance bug): every note on a job
 * printed CN-<job id>, the same number. Each note is now numbered from the shop's credit-note sequence
 * when it is issued; notes issued before keep what they printed. The rule is lib/invoice-reversal.js;
 * the shared vectors are for the Mac's port.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const R = require('../lib/invoice-reversal.js');
const J = require('../lib/journal-rows.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('the vectors are what the rule says (regenerate with scripts/write-credit-note-number-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'write-credit-note-number-vectors.js'), '--check'], { stdio: 'pipe' });
  const v = JSON.parse(read('test/fixtures/credit-note-number-vectors.json')).vectors;
  assert.equal(v.length, 5);
  assert.deepEqual(v[0].steps.map((s) => s.printed), ['CN-2026-0001', 'CN-2026-0002'], 'two notes, one job, two numbers');
  assert.equal(v[4].legacy.printed, 'CN-J1', 'an old note keeps its number');
});

test('the printed document says the note\'s own number', () => {
  const order = { id: 'J9', price: 1000, creditNotes: [] };
  const r = R.creditNote(order, { amount: 100, reason: 'r', now: '2026-12-06T09:00:00.000Z', id: 'cn-1', number: 'CN-2026-0005' });
  const { html } = R.creditNoteHtml(order, r.note, {});
  assert.match(html, /CN-2026-0005/);
  assert.doesNotMatch(html, /CN-J9/);
});

test('the journal books each note under its own number; an old note keeps its id', () => {
  const o = { id: 'J1', price: 1000, date: '2026-11-01', status: 'delivered', creditNotes: [
    { id: 'cn-old', amount: 50, reason: 'old', issuedAt: '2026-11-02T00:00:00.000Z' },
    { id: 'cn-a', amount: 100, reason: 'a', issuedAt: '2026-11-03T00:00:00.000Z', number: 'CN-2026-0001' },
    { id: 'cn-b', amount: 100, reason: 'b', issuedAt: '2026-11-04T00:00:00.000Z', number: 'CN-2026-0002' },
  ] };
  const docs = J.journalRowsFor(o, { orders: [o], currency: 'SAR' }).filter((r) => r[2] === 'Credit Note').map((r) => r[1]);
  assert.ok(docs.includes('CN-2026-0001') && docs.includes('CN-2026-0002') && docs.includes('cn-old'));
});

test('the desktop numbers a note only when it can be issued, from the book', () => {
  const inv = read('renderer/invoicing.js');
  assert.match(inv, /number: R\.creditRoom\(order\) >= 0\.01 \? R\.allocateCreditNoteNumber\(settings, new Date\(\)\.getFullYear\(\), typeof printLog !== 'undefined' \? printLog : \[\]\) : undefined,/);
  assert.equal(read('mac/KhaytCore/Sources/KhaytCore/JS/invoice-reversal.js'), read('lib/invoice-reversal.js'), 'the Mac runs this very file');
});
