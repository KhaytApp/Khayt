'use strict';
/**
 * A credit note needs an amount (UI review Dec 13). lib/invoice-reversal.js creditNote used to read an empty
 * or 0 amount as the WHOLE invoice (`typed || room`); now it issues nothing (`no_amount`) unless crediting in
 * full is asked for by name (`full: true`). The shared vectors (test/fixtures/credit-note-amount-vectors.json)
 * are replayed here, and by the Mac's CreditNoteAmountTests through its engine (`vectors` only, today); the
 * iPhone has no reader yet. `seenRoom` vectors: what the sheet showed as left must still be left (#3317 review).
 * The desktop's sheet opens EMPTY, says "up to", and has its own Credit in full button (driven in a real DOM).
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
  assert.ok(V.seenRoom.length >= 8 && V.seenRoom.some((v) => v.expect.error === 'changed'));
});

for (const v of [...V.vectors, ...V.seenRoom]) {
  test(`vectors: ${v.name}`, () => {
    const order = { id: 'J', price: v.price, status: 'completed', date: '2026-12-01', creditNotes: v.earlier.map((a, i) => ({ id: 'e' + i, amount: a })) };
    const opts = { now: '2026-12-13T09:00:00.000Z', id: 'CN-x', reason: 'r' };
    if ('amount' in v) opts.amount = v.amount;
    if ('full' in v) opts.full = v.full;
    if ('seenRoom' in v) opts.seenRoom = v.seenRoom;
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
// Main's number allocator (window.hubAPI.numbers, as the app has it): `meanwhile` runs while it is awaited.
// Returns what was asked of it, in order. `answer(req)` stands in for main's refusals.
const TAKEN = { ok: true, number: 'CN-2026-0007', before: { cnNumYear: 2026, cnNumNext: 7 }, after: { cnNumYear: 2026, cnNumNext: 8 } };
const mainNumbers = (s, meanwhile, answer) => {
  const asked = [];
  s.w.hubAPI = { numbers: async (req) => {
    asked.push(JSON.parse(JSON.stringify(req)));
    if (req.op === 'releaseCreditNote') return { ok: true, released: true };
    await new Promise((r) => setTimeout(r, 0));
    if (meanwhile) meanwhile();
    return answer ? answer(req) : Object.assign({}, TAKEN);
  } };
  return asked;
};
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

test('a typed amount within the new room is refused too: any move, as the rule and the phone', async () => {
  const s = sheet(JOB());
  s.type(100);
  creditElsewhere(s.w.printLog[0], 50);
  await s.commit();
  assert.deepEqual(s.calls, []);
  assert.match(s.w.toasts[0] || '', /^cn\.room_changed .*150/);
});

test('a credit that lands while the number is being taken is caught after it (#3317 review MED)', async () => {
  const s = sheet(JOB());
  mainNumbers(s, () => creditElsewhere(s.w.printLog[0], 50));
  s.type(180);
  await s.commit();
  assert.deepEqual(s.calls, [], 'nothing issued for 180 or 150');
  assert.match(s.w.toasts[0] || '', /^cn\.room_changed .*150/);
});

test('in full, the same race: caught after the number', async () => {
  const s = sheet(JOB());
  mainNumbers(s, () => creditElsewhere(s.w.printLog[0], 50));
  s.full();
  await s.commit();
  assert.deepEqual(s.calls, []);
  assert.match(s.w.toasts[0] || '', /^cn\.room_changed .*150/);
});

test('voided while the sheet was open: refused (the phone refuses it too)', async () => {
  const s = sheet(JOB());
  s.full();
  s.w.printLog[0].voidedAt = '2026-12-13T10:00:00.000Z';
  await s.commit();
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.w.toasts, ['inv.already_voided']);
});

test('the book\'s job replaced by a sync while the number is taken: the note goes on the book\'s job', async () => {
  const s = sheet(JOB());
  const seenBy = [];
  const rules = s.w.KhaytInvoiceReversal;
  rules.creditNote = (o) => { seenBy.push(o); return { ok: false, error: 'nothing_to_credit' }; };
  const fresh = JOB();
  mainNumbers(s, () => { s.w.printLog[0] = fresh; });
  s.type(60);
  await s.commit();
  assert.equal(seenBy.length, 1);
  assert.equal(seenBy[0], fresh, 'written to the job in the book, not the object the sheet opened with');
});

test('the job deleted while the number is taken: nothing issued', async () => {
  const s = sheet(JOB());
  mainNumbers(s, () => { s.w.printLog.length = 0; });
  s.type(60);
  await s.commit();
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.w.toasts, ['cn.nothing_left']);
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

// ── Gapless: main judges the job on disk in the write that numbers it, and a refused note gives its number back ──
test('the sheet asks main to judge the job it showed, by id and what was left (#3317 follow-up)', async () => {
  const s = sheet(JOB());
  const asked = mainNumbers(s);
  s.type(60);
  await s.commit();
  // And at what places the sheet showed it (`seenPlaces`): main judges it exactly (Fable on #3513, MED1).
  assert.deepEqual(asked[0], { op: 'creditNote', year: new Date().getFullYear(), orderId: 'J-1', seenRoom: 200, seenPlaces: 2 });
});

test('main refuses on the disk (a phone credited, this window not told yet): its figure said, no number spent', async () => {
  const s = sheet(JOB());
  const asked = mainNumbers(s, null, () => ({ ok: false, error: 'changed', room: 150 }));
  s.type(60);
  await s.commit();
  assert.deepEqual(s.calls, [], 'nothing issued');
  assert.equal(s.w.toasts.length, 1);
  assert.match(s.w.toasts[0], /^cn\.room_changed .*150/);
  assert.deepEqual(asked.map((r) => r.op), ['creditNote'], 'nothing to give back: none was taken');
});

test('main refuses a job voided or gone on the disk, by name', async () => {
  for (const [error, said] of [['voided', 'inv.already_voided'], ['not_found', 'cn.nothing_left'], ['nothing_to_credit', 'cn.nothing_left']]) {
    const s = sheet(JOB());
    mainNumbers(s, null, () => ({ ok: false, error, room: 0 }));
    s.full();
    await s.commit();
    assert.deepEqual(s.calls, [], error);
    assert.deepEqual(s.w.toasts, [said], error);
  }
});

test('main failing to write is still "the number could not be given", not a refusal', async () => {
  const s = sheet(JOB());
  mainNumbers(s, null, () => ({ ok: false, error: 'write_failed' }));
  s.type(60);
  await s.commit();
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.w.toasts, ['num.alloc_failed']);
});

test('a move caught after the number gives that number back (#3317 follow-up)', async () => {
  const s = sheet(JOB());
  const asked = mainNumbers(s, () => creditElsewhere(s.w.printLog[0], 50));
  s.type(60);
  await s.commit();
  assert.deepEqual(s.calls, []);
  assert.deepEqual(asked.map((r) => r.op), ['creditNote', 'releaseCreditNote']);
  assert.deepEqual(asked[1], { op: 'releaseCreditNote', number: TAKEN.number, before: TAKEN.before, after: TAKEN.after });
});

test('a note the rule refuses after the number gives it back too', async () => {
  const s = sheet(JOB());
  const asked = mainNumbers(s);
  s.type(60);
  await s.commit();
  assert.deepEqual(s.calls, [{ amount: 60, full: false }], 'asked the rule, which refused (the harness stub)');
  assert.deepEqual(asked.map((r) => r.op), ['creditNote', 'releaseCreditNote']);
});

test('without main: the window\'s own counter goes back for a refused note, and stays for a later number', async () => {
  const s = sheet(JOB());
  s.w.settings.cnNumYear = new Date().getFullYear(); s.w.settings.cnNumNext = 4;
  s.type(60);
  await s.commit();
  assert.deepEqual(s.calls, [{ amount: 60, full: false }]);
  assert.equal(s.w.settings.cnNumNext, 4, 'the number the refused note took is given back');
  // A number taken after (the counter moved past `after`): a late give-back leaves it alone.
  s.w.KhaytInvoiceReversal.creditNote = () => { s.w.settings.cnNumNext += 1; return { ok: false, error: 'nothing_to_credit' }; };
  await s.w.generateCreditNote(s.w.printLog[0], 60, 'r', { seenRoom: 200 });
  assert.equal(s.w.settings.cnNumNext, 6, 'never back over a number given since');
});

test('without main, a shop\'s first note given back: the window\'s counter is the year\'s start, not unset (#3322 review LOW 1)', async () => {
  const s = sheet(JOB());
  assert.equal(s.w.settings.cnNumNext, undefined);
  s.type(60);
  await s.commit();
  assert.equal(s.w.settings.cnNumYear, new Date().getFullYear());
  assert.equal(s.w.settings.cnNumNext, 1);
});

test('generateCreditNote with no amount says cn.no_amount and asks the rule nothing', async () => {
  const s = sheet(JOB());
  for (const amount of [0, null, '', -5, 'abc']) await s.w.generateCreditNote(s.w.printLog[0], amount, 'r', {});
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.w.toasts, ['cn.no_amount', 'cn.no_amount', 'cn.no_amount', 'cn.no_amount', 'cn.no_amount']);
});
