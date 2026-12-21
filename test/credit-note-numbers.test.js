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
  const two = JSON.parse(read('test/fixtures/credit-note-number-vectors.json')).twoDevices;
  assert.deepEqual([two.issued.deviceA, two.issued.deviceB], ['CN-2026-0001', 'CN-2026-0001']);
  assert.equal(two.renumberPrinted.refused, 'out', 'a printed note is never renumbered');
  assert.deepEqual(two.printedAfter, ['CN-2026-0001', 'CN-2026-0002']);
});

test('the printed document says the note\'s own number', () => {
  const order = { id: 'J9', price: 1000, creditNotes: [] };
  const r = R.creditNote(order, { amount: 100, reason: 'r', now: '2026-12-06T09:00:00.000Z', id: 'cn-1', number: 'CN-2026-0005' });
  const { html } = R.creditNoteHtml(order, r.note, {});
  assert.match(html, /CN-2026-0005/);
  assert.doesNotMatch(html, /CN-J9/);
});

test('the journal books each note under the number it PRINTS (an old note: CN-<job id>)', () => {
  const o = { id: 'J1', price: 1000, date: '2026-11-01', status: 'delivered', creditNotes: [
    { id: 'cn-old', amount: 50, reason: 'old', issuedAt: '2026-11-02T00:00:00.000Z' },
    { id: 'cn-a', amount: 100, reason: 'a', issuedAt: '2026-11-03T00:00:00.000Z', number: 'CN-2026-0001' },
    { id: 'cn-b', amount: 100, reason: 'b', issuedAt: '2026-11-04T00:00:00.000Z', number: 'CN-2026-0002' },
  ] };
  const docs = J.journalRowsFor(o, { orders: [o], currency: 'SAR' }).filter((r) => r[2] === 'Credit Note').map((r) => r[1]);
  assert.ok(docs.includes('CN-2026-0001') && docs.includes('CN-2026-0002'));
  assert.ok(docs.includes('CN-J1') && !docs.includes('cn-old'), 'an old note is booked under the number its paper prints, never its internal id');
});

test('the desktop numbers a note only when it can be issued, from the book', () => {
  const inv = read('renderer/invoicing.js');
  // Only when the note can be issued (no gap for a refused one), and from main's one allocator (#3166
  // review); the shared rule on this window's copy only with no main at all.
  // At the job's own places (a KWD top-up of 0.004 is numbered too; test/credit-note-places.test.js).
  assert.match(inv, /const canIssue = R\.creditRoom\(order, places\) >= 1 \/ Math\.pow\(10, places\) - 1e-9;/);
  assert.match(inv, /if \(canIssue && typeof hasMainNumbers === 'function' && hasMainNumbers\(\)\) \{[\s\S]{0,900}?taken = await numbersFromMain\(Object\.assign\(\{ op: 'creditNote'/);
  assert.match(inv, /\} else if \(canIssue\) \{\s*const before = \{ cnNumYear: settings\.cnNumYear, cnNumNext: settings\.cnNumNext \};\s*cnNumber = R\.allocateCreditNoteNumber\(settings, new Date\(\)\.getFullYear\(\), typeof printLog !== 'undefined' \? printLog : \[\]\);/);
  assert.match(inv, /number: cnNumber,/);
  assert.equal(read('mac/KhaytCore/Sources/KhaytCore/JS/invoice-reversal.js'), read('lib/invoice-reversal.js'), 'the Mac runs this very file');
});

test('a credit note CARRIED to a split part takes no number until it is first printed or sent (no gaps)', () => {
  const S = require('../lib/split-order.js');
  const parent = { id: 'P1', status: 'split', price: 1000, paidAmount: 0, splitInto: ['C1', 'C2'], creditNotes: [{ id: 'x', amount: 100, number: 'CN-2026-0004' }] };
  const kids = [{ id: 'C1', price: 600, creditNotes: [] }, { id: 'C2', price: 400, creditNotes: [] }];
  const book = [parent, ...kids];
  S.migrateSplitDeposits(book);
  assert.ok(kids.every((k) => k.creditNotes[0].carried === true && k.creditNotes[0].number === undefined), 'carried, unnumbered');
  const settings = { cnNumYear: 2026, cnNumNext: 1 };
  // First printed: numbered then, after the book's 0004; printed again: the same number.
  assert.equal(R.ensureCreditNoteNumber(kids[0], kids[0].creditNotes[0], settings, book, 2026), 'CN-2026-0005');
  assert.equal(R.ensureCreditNoteNumber(kids[0], kids[0].creditNotes[0], settings, book, 2026), 'CN-2026-0005');
  assert.equal(settings.cnNumNext, 6, 'one number used, once');
  // An old note (not carried, no number) is never numbered by a reprint: its paper said CN-<job id>.
  const old = { id: 'J7', creditNotes: [{ id: 'o', amount: 5 }] };
  assert.equal(R.ensureCreditNoteNumber(old, old.creditNotes[0], settings, book, 2026), 'CN-J7');
  assert.equal(old.creditNotes[0].number, undefined);
  assert.match(read('renderer/order-flows.js'), /reason: `Carried from \$\{jobRef\(order\)\}`, carried: true \}\]/);
  assert.doesNotMatch(read('renderer/order-flows.js'), /allocateCreditNoteNumber/, 'the split allocates nothing');
});

test('every place that shows or exports a credit note number asks creditNoteNumber (grep-pinned)', () => {
  // The only place that builds 'CN-' + a job id is creditNoteNumber itself.
  for (const f of ['lib/journal-rows.js', 'lib/invoice-document.js', 'renderer/invoicing.js', 'renderer/settings.js', 'renderer/job-page.js', 'lib/accounting-export.js', 'renderer/integrations.js']) {
    if (!fs.existsSync(path.join(ROOT, f))) continue;
    assert.doesNotMatch(read(f), /'CN-' \+ (o|order)\.id|`CN-\$\{(o|order)\.id\}`/, f);
  }
  assert.match(read('lib/journal-rows.js'), /Rev\.creditNoteNumber\(o, cn\)/);
  assert.match(read('lib/invoice-reversal.js'), /creditNoteNumber\(o, n\)/);
  assert.match(read('lib/invoice-document.js'), /Rev\.creditNoteNumber\(o, n\)/);
});

test('the duplicate list offers "New number" for a credit note only when it never left the shop; printing stamps it', () => {
  const st = read('renderer/settings.js');
  assert.match(st, /if \(j\.sent\) return html`<span[^`]*t\('dupnum\.cn_out'\)/);
  assert.match(st, /Rev\.renumberCreditNote\(order, btn\.dataset\.note, settings, printLog\)/);
  assert.match(read('renderer/invoicing.js'), /out\.note\.printedAt = new Date\(\)\.toISOString\(\);/);
  for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const L = read(`renderer/locales/${lang}.js`);
    assert.match(L, /"dupnum\.cn": "/, lang);
    assert.match(L, /"dupnum\.cn_out": "/, lang);
  }
});
