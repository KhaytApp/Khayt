'use strict';
// #3174: the job page lists the credit notes issued on a job with Print again / Send, AS ISSUED; a
// carried note (a split's share) is numbered once, at its first print or send, by main's one allocator.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'order-new', 'invoice-reversal']) require('../lib/' + f + '.js');
const { numbersOp } = require('../lib/main/invoice-numbers.js');

const YEAR = new Date().getFullYear();
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const book = () => ({
  settings: { cnNumNext: 7, cnNumYear: YEAR },
  printLog: [
    { id: 'A', status: 'completed', price: 100, creditNotes: [{ id: 'n1', amount: 20, carried: true }, { id: 'n2', amount: 5, number: `CN-${YEAR}-0003` }] },
    { id: 'B', status: 'completed', price: 50, creditNotes: [{ id: 'old', amount: 10 }] },
  ],
});

test('ensureCreditNote numbers a carried note once, on disk, from the shop\'s one sequence', () => {
  const b = book();
  const first = numbersOp(b, { op: 'ensureCreditNote', orderId: 'A', noteId: 'n1' });
  assert.equal(first.result.ok, true);
  assert.equal(first.result.number, `CN-${YEAR}-0007`);
  assert.equal(first.book.printLog[0].creditNotes[0].number, `CN-${YEAR}-0007`, 'written in main\'s write');
  assert.equal(first.book.settings.cnNumNext, 8);
  const again = numbersOp(first.book, { op: 'ensureCreditNote', orderId: 'A', noteId: 'n1' });
  assert.equal(again.result.number, `CN-${YEAR}-0007`, 'asked twice: the same number');
  assert.equal(again.book, first.book, 'nothing written the second time');
  assert.equal(again.book.settings.cnNumNext, 8);
});

test('ensureCreditNote leaves a numbered note and an old un-carried note as they are', () => {
  const b = book();
  const numbered = numbersOp(b, { op: 'ensureCreditNote', orderId: 'A', noteId: 'n2' });
  assert.equal(numbered.result.number, `CN-${YEAR}-0003`);
  assert.equal(numbered.book, b);
  const old = numbersOp(b, { op: 'ensureCreditNote', orderId: 'B', noteId: 'old' });
  assert.equal(old.result.number, 'CN-B', 'an old note prints CN-<job>, as its paper always said');
  assert.equal(old.book, b);
  assert.equal(numbersOp(b, { op: 'ensureCreditNote', orderId: 'Z', noteId: 'n1' }).result.error, 'not_found');
  assert.equal(numbersOp(b, { op: 'ensureCreditNote', orderId: 'A', noteId: 'zz' }).result.error, 'no_note');
});

test('the job page lists the notes with Print again / Send, wired to the paper as issued (source)', () => {
  const jp = read('renderer/job-page.js');
  assert.match(jp, /data-jp="cn-print" data-note=/);
  assert.match(jp, /data-jp="cn-send" data-note=/);
  assert.match(jp, /b\.dataset\.jp === 'cn-print'\) \{ reprintCreditNote\(openId, b\.dataset\.note\)/);
  assert.match(jp, /b\.dataset\.jp === 'cn-send'\) \{ sendCreditNote\(openId, b\.dataset\.note\)/);
  const inv = read('renderer/invoicing.js');
  // Numbered AND frozen in main's write (#3197 review 2): what the paper says today, its tax, the date.
  assert.match(inv, /numbersFromMain\(\{ op: 'ensureCreditNote', orderId: order\.id, noteId: note\.id, issued, tax: taxProfile \}\)/);
  assert.match(inv, /const issued = creditNoteIssuedNow\(order, S, R, linkedClient\);/);
  assert.match(inv, /R, S, taxProfile, digits: creditNoteDigits\(order\), issued, reprint: true,/);
  // Sent only once the share opened (#3197 review).
  assert.match(inv, /if \(!opened\) \{ toast\(t\('cn\.share_failed'\), 'error', 6000\); return; \}\s*\/\/[^\n]*\n\s*if \(!note\.sentAt\)/);
  // The first print and a reprint draw the same paper.
  assert.equal((inv.match(/await renderCreditNotePaper\(/g) || []).length, 2);
  assert.match(read('renderer/index.html'), /css\/credit-notes\.css/);
});

// #3197 review: a reprint is the paper as issued, not one re-derived from today.
const R = require('../lib/invoice-reversal.js');
const V = JSON.parse(read('test/fixtures/credit-note-reprint-vectors.json'));

test('reprint vectors: seller facts, the QR mark, and freezing a carried note (shared with the Mac and the phone)', () => {
  for (const c of V.facts) assert.deepEqual(R.creditNotePaperFacts(c.note, c.host), c.out, c.name);
  for (const c of V.qr) {
    const note = { id: 'n', amount: 115, issuedAt: '2026-12-09T10:00:00.000Z', issued: c.mark ? { zatcaQr: c.mark } : { clientName: 'Walk-in' },
      vat: { net: 100, vat: 15, total: 115, percent: 15, mode: 'inclusive' } };
    const q = R.creditNoteQr({ id: 'J', price: 1150, status: 'completed', date: '2026-12-01' }, note,
      { settings: c.settings, sellerName: 'Al-Athar', vatNumber: '300000000000003', figures: { total: 115, vat: 15 } });
    assert.equal(!!q.show, c.show, c.name);
  }
  for (const c of V.freeze) {
    const order = JSON.parse(JSON.stringify(c.order));
    const note = order.creditNotes[0];
    assert.equal(R.freezeCarriedNote(order, note, c.input), c.frozen, c.name);
    assert.deepEqual(JSON.parse(JSON.stringify(note)), c.note, c.name);
  }
  assert.doesNotThrow(() => require('node:child_process').execFileSync(process.execPath,
    [path.join(__dirname, '..', 'scripts', 'write-credit-note-reprint-vectors.js'), '--check']));
});

test('ensureCreditNote freezes a carried note in the SAME write as its number; a reprint a month later prints that paper', () => {
  const b = book();
  b.settings = Object.assign(b.settings, { currency: 'SAR', bizEn: 'Al-Athar', vat: '300000000000003', enableZatca: true });
  const tax = { mode: 'inclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] };
  const issued = { clientName: 'Walk-in', invoiceNumber: 'INV-1', shopName: 'Al-Athar', vatNumber: '', shopAddress: '' };
  const t0 = Date.now();
  // A window's clock is not trusted for the date (#3197 re-check): main's is.
  const first = numbersOp(b, { op: 'ensureCreditNote', orderId: 'A', noteId: 'n1', issued, tax, now: '1999-01-01T00:00:00.000Z' });
  const saved = first.book.printLog[0].creditNotes[0];
  assert.equal(saved.number, `CN-${YEAR}-0007`);
  assert.ok(Date.parse(saved.issuedAt) >= t0 - 1000 && Date.parse(saved.issuedAt) <= Date.now() + 1000, 'dated at its first print, by main');
  assert.equal(saved.issued.vatNumber, '', 'issued untaxed: kept as none');
  assert.equal(saved.issued.zatcaQr, '1');
  assert.ok(saved.vat && saved.vat.percent === 15, 'its VAT stamped');
  assert.deepEqual(first.result.note, saved, 'the window is handed the note as saved');
  // Asked again later with other values: nothing moves, nothing is written.
  const again = numbersOp(first.book, { op: 'ensureCreditNote', orderId: 'A', noteId: 'n1',
    issued: Object.assign({}, issued, { vatNumber: '311111111111113' }), tax, now: '2027-01-09T10:00:00.000Z' });
  assert.equal(again.book, first.book);
  // The paper: its own date, no VAT number, whatever today's host says.
  const order = first.book.printLog[0];
  const html = R.creditNoteHtml(order, saved, { t: (k) => k, i18n: { current: 'en' }, escapeHtml: (x) => String(x),
    formatPrintDate: (d) => String(d).slice(0, 10), settings: b.settings, fmtMoney: (n) => Number(n).toFixed(2),
    vatNumber: '399999999999993', shopAddress: 'Today St', today: '2027-01-09', taxProfile: tax, digits: 2 }).html;
  assert.match(html, new RegExp(saved.issuedAt.slice(0, 10)));
  assert.doesNotMatch(html, /2027-01-09/);
  assert.doesNotMatch(html, /399999999999993|Today St/);
});

test('a carried note without main is numbered and frozen on this copy; Send stamps sentAt only once the share opened', () => {
  const inv = read('renderer/invoicing.js');
  assert.match(inv, /R\.ensureCreditNoteNumber\(order, note, settings, printLog, new Date\(\)\.getFullYear\(\)\)\) \{[\s\S]{0,120}?return null;\s*\}\s*R\.freezeCarriedNote\(order, note, \{ issued, tax: taxProfile, settings, now \}\);/);
  assert.match(inv, /opened = \(await window\.hubAPI\.shareWhatsApp\(/);
  // The VAT number on the paper comes from the note's own facts.
  assert.match(inv, /const \{ vatNumber \} = R\.creditNotePaperFacts\(note, issued\);/);
});

// #3197 re-check: a frozen note is never unfrozen by a copy from before the freeze.
const Sync = require('../lib/sync.js');
const os = require('node:os');
const crypto = require('node:crypto');
const { createStoreIo } = require('../lib/store-io');
const { safeJsonParse } = require('../lib/safe-json');
function world(book) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-cn-freeze-'));
  let held = null;
  const io = createStoreIo({ app: { getPath: () => dir }, fs, crypto, safeJsonParse,
    safeStorage: { isEncryptionAvailable: () => false },
    getStore: () => held, onStoreUpdated: (s) => { held = s; } });
  fs.writeFileSync(io.dataFilePath(), JSON.stringify(book));
  return { io, disk: () => JSON.parse(fs.readFileSync(io.dataFilePath(), 'utf8')), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
function frozenJob(rev) {
  return { id: 'A', rev, status: 'completed', price: 100, creditNotes: [{ id: 'n1', amount: 20, carried: true, number: 'CN-2026-0007',
    issuedAt: '2026-12-09T10:00:00.000Z', issued: { clientName: 'Walk-in', vatNumber: '', zatcaQr: '1' },
    vat: { net: 17.39, vat: 2.61, total: 20, percent: 15, mode: 'inclusive' } }] };
}
function unfrozenJob(rev, extra) {
  return Object.assign({ id: 'A', rev, status: 'completed', price: 100,
    creditNotes: [{ id: 'n1', amount: 20, carried: true, at: '2026-12-02T08:00:00.000Z' }] }, extra || {});
}
const FROZEN = (n) => ({ number: n.number, issuedAt: n.issuedAt, issued: n.issued, vat: n.vat });

test('a stale window save keeps the frozen set main wrote, not only the number (the real write chain)', async () => {
  const w = world({ settings: { cnNumNext: 8, cnNumYear: YEAR }, printLog: [unfrozenJob(4)] });
  try {
    const windowBook = JSON.parse(JSON.stringify(w.disk()));   // read before the first print
    await w.io.updateStoreOnDisk((cur) => ({ ...cur, printLog: [frozenJob(4)] }));   // main freezes it
    windowBook.printLog[0].notes = 'edited in the window';
    const merged = w.io.mergeStoreSecretsFromDisk(windowBook);
    await w.io.atomicWriteStoreWith(() => { w.io.reconcileMainOwned(merged); return JSON.stringify(merged); });
    const saved = w.disk().printLog[0];
    assert.deepEqual(FROZEN(saved.creditNotes[0]), FROZEN(frozenJob(4).creditNotes[0]), 'date, snapshot, VAT and number all kept');
    assert.equal(saved.notes, 'edited in the window', 'the window\'s own edit stays');
  } finally { w.done(); }
});

test('sync: a stamped note beats an unstamped one whatever the revs, both ways round', () => {
  // A HIGHER-rev copy from before the freeze arrives: it wins the record, the note stays frozen.
  const local = { printLog: [frozenJob(4)] };
  Sync.applyDeltas(local, { deltas: [{ collection: 'printLog', record: unfrozenJob(6, { notes: 'phone edit' }) }], tombstones: [] });
  assert.equal(local.printLog[0].notes, 'phone edit', 'the higher rev still wins the record');
  assert.deepEqual(FROZEN(local.printLog[0].creditNotes[0]), FROZEN(frozenJob(4).creditNotes[0]));
  // A LOWER-rev frozen copy arrives at an unfrozen book: the record stays, the note takes the freeze.
  const mine = { printLog: [unfrozenJob(6)] };
  Sync.applyDeltas(mine, { deltas: [{ collection: 'printLog', record: frozenJob(4) }], tombstones: [] });
  assert.equal(mine.printLog[0].rev, 7, 'the freeze it took is a change: stamped above both, so it is sent');
  assert.deepEqual(FROZEN(mine.printLog[0].creditNotes[0]), FROZEN(frozenJob(4).creditNotes[0]));
  // Two frozen copies: the winner keeps its own.
  const a = { printLog: [frozenJob(4)] };
  const b2 = frozenJob(6); b2.creditNotes[0].issuedAt = '2026-12-11T00:00:00.000Z';
  Sync.applyDeltas(a, { deltas: [{ collection: 'printLog', record: b2 }], tombstones: [] });
  assert.equal(a.printLog[0].creditNotes[0].issuedAt, '2026-12-11T00:00:00.000Z');
});

test('two devices: a freeze carried onto the winning copy is stamped above it and pushed, so the server and the other device take it', () => {
  const Outbox = require('../lib/cloud-outbox.js');
  // B froze the note at rev 6. A edited the job unfrozen at rev 7 and pushed first: the server holds A's.
  const server = { printLog: [unfrozenJob(7, { notes: 'A edit' })] };
  const B = { printLog: [frozenJob(6)] };
  const r = Sync.applyDeltas(B, { deltas: [{ collection: 'printLog', record: JSON.parse(JSON.stringify(server.printLog[0])) }], tombstones: [] }, { scope: 'B' });
  const b = B.printLog[0];
  assert.equal(b.notes, 'A edit', 'A\'s edit lands');
  assert.equal(b.rev, 8, 'stamped above both revs');
  assert.deepEqual(FROZEN(b.creditNotes[0]), FROZEN(frozenJob(6).creditNotes[0]), 'the freeze stays');
  assert.ok(r.stamped.some((x) => x.id === 'A' && x.rev === 8 && x.kept === 'frozen_credit_note'));
  // B's next push carries it (rev 8 > the server's 7) …
  const out = Outbox.changesToSend(B, server);
  const sent = out.deltas.find((d) => d.collection === 'printLog' && d.record.id === 'A');
  assert.ok(sent, 'B sends the frozen copy');
  server.printLog = [JSON.parse(JSON.stringify(sent.record))];
  // … and A, still unfrozen at rev 7, takes it: one paper, B's date and number.
  const A = { printLog: [unfrozenJob(7, { notes: 'A edit' })] };
  const ra = Sync.applyDeltas(A, { deltas: [{ collection: 'printLog', record: JSON.parse(JSON.stringify(server.printLog[0])) }], tombstones: [] }, { scope: 'A' });
  assert.equal(A.printLog[0].rev, 8);
  assert.deepEqual(FROZEN(A.printLog[0].creditNotes[0]), FROZEN(frozenJob(6).creditNotes[0]));
  assert.equal((ra.stamped || []).length, 0, 'nothing stamped on A: it simply took the higher rev');
  // No loop: the same copy coming back to B is a skip.
  const again = Sync.applyDeltas(B, { deltas: [{ collection: 'printLog', record: JSON.parse(JSON.stringify(server.printLog[0])) }], tombstones: [] }, { scope: 'B' });
  assert.equal((again.stamped || []).length, 0);
  assert.equal(B.printLog[0].rev, 8);
});
