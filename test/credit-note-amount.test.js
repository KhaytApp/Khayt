'use strict';
/**
 * A credit note needs an amount (UI review Dec 13). lib/invoice-reversal.js creditNote used to read an empty
 * or 0 amount as the WHOLE invoice (`typed || room`); now it issues nothing (`no_amount`) unless crediting in
 * full is asked for by name (`full: true`). The shared vectors (test/fixtures/credit-note-amount-vectors.json)
 * are replayed here; the Mac and the iPhone run this same lib file through the engine. The desktop's sheet
 * opens EMPTY, says "up to", and has its own Credit in full button (driven in a real DOM).
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { JSDOM } = require('jsdom');
const R = require('../lib/invoice-reversal.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'credit-note-amount-vectors.json'), 'utf8'));

test('the vectors are what the rule writes', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-credit-note-amount-vectors.js'), '--check'], { stdio: 'pipe' });
  assert.ok(V.vectors.length >= 15);
});

for (const v of V.vectors) {
  test(`vectors: ${v.name}`, () => {
    const order = { id: 'J', price: v.price, status: 'completed', date: '2026-12-01', creditNotes: v.earlier.map((a, i) => ({ id: 'e' + i, amount: a })) };
    const opts = { now: '2026-12-13T09:00:00.000Z', id: 'CN-x', reason: 'r' };
    if ('amount' in v) opts.amount = v.amount;
    if ('full' in v) opts.full = v.full;
    const before = order.creditNotes.length;
    const out = R.creditNote(order, opts);
    assert.deepEqual(out.ok ? { ok: true, amount: out.note.amount } : out, v.expect);
    assert.equal(order.creditNotes.length, before + (out.ok ? 1 : 0), 'a refused note writes nothing');
  });
}

test('the Mac runs this very file', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.equal(read('mac/KhaytCore/Sources/KhaytCore/JS/invoice-reversal.js'), read('lib/invoice-reversal.js'));
});

// ── The desktop's sheet ──────────────────────────────────────────────────────────────────────────────
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const FILES = ['lib/currencies.js', 'lib/tax.js', 'lib/order-money.js', 'lib/invoice-reversal.js', 'lib/order-new.js', 'lib/invoice-document.js',
  'renderer/format.js', 'renderer/currency.js', 'renderer/shell.js', 'renderer/invoicing.js'].map(read);
const opened = [];
after(() => { for (const w of opened) w.close(); });

function sheet(order) {
  const dom = new JSDOM('<!doctype html><div id="modalMount"></div>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  w.settings = { currency: 'SAR' };
  w.printLog = [order]; w.clients = [];
  w.localeTag = () => 'en-US';
  w.t = (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k);
  w.escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  w.jobRef = (o) => o.id;
  w.CSS = { escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c) };
  w.eval('var $ = (sel) => document.querySelector(sel); var $$ = (sel) => Array.from(document.querySelectorAll(sel));');
  for (const src of FILES) w.eval(src);
  w.toasts = []; w.toast = (m) => w.toasts.push(m);
  w.i18n = { current: 'en' }; w.invoiceDocNumber = () => 'INV-1'; w.localName = (c) => c.name;
  // What the desktop asks the rule for, through the real generateCreditNote: recorded, then refused, so nothing
  // is written or printed here.
  const calls = [];
  const rules = w.KhaytInvoiceReversal;
  rules.creditNote = (o, opts) => { calls.push({ amount: opts.amount, full: opts.full }); return { ok: false, error: 'nothing_to_credit' }; };
  w.openCreditNoteModal(order.id);
  const doc = w.document;
  const box = () => doc.getElementById('cnAmtInput');
  return {
    w, doc, calls, box,
    type: (v) => { box().value = String(v); box().dispatchEvent(new w.Event('input')); },
    full: () => doc.getElementById('cnFullBtn').click(),
    upTo: () => doc.getElementById('cnUpTo'),
    save: () => doc.querySelector('#modalMount [data-act="save"]'),
    commit: async () => { doc.querySelector('#modalMount [data-act="save"]').click(); for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); },
  };
}
const JOB = () => ({ id: 'J-1', price: 200, currency: 'SAR', status: 'completed', date: '2026-12-01' });

test('the sheet opens EMPTY with Save off, and says how much is left', () => {
  const s = sheet(JOB());
  assert.equal(s.box().value, '');
  assert.equal(s.save().disabled, true);
  assert.match(s.upTo().textContent, /cn\.up_to \{"amount":"[^"]*200\.00[^"]*"\}/);
  s.type(0);
  assert.equal(s.save().disabled, true, '0: off');
  s.type(-3);
  assert.equal(s.save().disabled, true, 'below 0: off');
});

test('a typed amount is issued as typed, never in full', async () => {
  const s = sheet(JOB());
  s.type(60);
  assert.equal(s.save().disabled, false);
  await s.commit();
  assert.deepEqual(s.calls, [{ amount: 60, full: false }]);
});

test('above what is left: said in red, and Save is off', () => {
  const s = sheet(Object.assign(JOB(), { creditNotes: [{ id: 'a', amount: 150 }] }));
  s.type(60);
  assert.equal(s.save().disabled, true);
  assert.match(s.upTo().textContent, /cn\.over_room \{"amount":"[^"]*50\.00/);
  s.type(50);
  assert.equal(s.save().disabled, false, 'exactly what is left is fine');
});

test('Credit in full is its own button: it fills what is left and asks for the rest by name', async () => {
  const s = sheet(JOB());
  s.full();
  assert.equal(s.box().value, '200.00');
  assert.equal(s.save().disabled, false);
  await s.commit();
  assert.deepEqual(s.calls, [{ amount: null, full: true }]);
});

test('typing after Credit in full makes it a typed amount again', async () => {
  const s = sheet(JOB());
  s.full();
  s.type(30);
  await s.commit();
  assert.deepEqual(s.calls, [{ amount: 30, full: false }]);
});

test('an empty save is refused even if Save is pressed anyway', async () => {
  const s = sheet(JOB());
  s.save().disabled = false;
  await s.commit();
  assert.deepEqual(s.calls, [], 'nothing issued');
  assert.ok(s.doc.getElementById('cnAmtInput'), 'the sheet stays open to be filled in');
  assert.deepEqual(s.w.toasts, [], 'refused by the sheet itself, not after it closed');
});

test('generateCreditNote refuses a missing amount before taking a number', () => {
  const src = read('renderer/invoicing.js');
  const body = src.slice(src.indexOf('async function generateCreditNote('));
  const guard = body.indexOf("toast(t('cn.no_amount'), 'warning'); return; }");
  const alloc = body.indexOf('allocateCreditNoteNumber');
  assert.ok(guard > 0 && alloc > guard, 'the guard comes before any number is allocated');
  assert.match(body, /amount: creditAmount, full: full === true,/);
});

// ── What is left moved while the sheet was open (#3292 follow-up; the phone's `seenRoom`) ────────────────────
const creditElsewhere = (order, amount) => { order.creditNotes = (order.creditNotes || []).concat({ id: 'other', amount }); };

test('Credit in full after the room moved: refused with what is left now, nothing issued', async () => {
  const s = sheet(JOB());
  s.full();
  creditElsewhere(s.w.printLog[0], 50);          // a phone credits 50 while the sheet is open: 150 left, not 200
  await s.commit();
  assert.deepEqual(s.calls, [], 'no note for a figure the sheet never showed');
  assert.equal(s.w.toasts.length, 1);
  assert.match(s.w.toasts[0], /^cn\.room_changed /);
  assert.match(s.w.toasts[0], /150/, 'the toast names what is left now');
});

test('a typed amount now above what is left is refused, not silently held to the room', async () => {
  const s = sheet(JOB());
  s.type(180);
  creditElsewhere(s.w.printLog[0], 50);
  await s.commit();
  assert.deepEqual(s.calls, []);
  assert.match(s.w.toasts[0] || '', /^cn\.room_changed .*150/);
});

test('a typed amount still within what is left is issued as typed, even though the room moved', async () => {
  const s = sheet(JOB());
  s.type(100);
  creditElsewhere(s.w.printLog[0], 50);
  await s.commit();
  assert.deepEqual(s.calls, [{ amount: 100, full: false }]);
  // (The harness's rule refuses every note after recording it, so its own "nothing left" follows.)
  assert.ok(!s.w.toasts.some((m) => /room_changed/.test(m)), 'not refused as moved');
});

test('Credit in full when everything was credited meanwhile: "nothing left", nothing issued', async () => {
  const s = sheet(JOB());
  s.full();
  creditElsewhere(s.w.printLog[0], 200);
  await s.commit();
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.w.toasts, ['cn.nothing_left']);
});

test('Credit in full with nothing moved is asked for by name, as before', async () => {
  const s = sheet(JOB());
  s.full();
  await s.commit();
  assert.deepEqual(s.calls, [{ amount: null, full: true }]);
  assert.ok(!s.w.toasts.some((m) => /room_changed/.test(m)), 'not refused as moved');
});

test('generateCreditNote with no amount says cn.no_amount and asks the rule nothing', async () => {
  const s = sheet(JOB());
  for (const amount of [0, null, '', -5, 'abc']) await s.w.generateCreditNote(s.w.printLog[0], amount, 'r', {});
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.w.toasts, ['cn.no_amount', 'cn.no_amount', 'cn.no_amount', 'cn.no_amount', 'cn.no_amount']);
});
