'use strict';
/**
 * Every desktop path that ADDS an expense asks lib/expense-book.js addRefusal first (Dev Hub,
 * Dec 5): nothing is added into a VAT return already filed. The LAN capture always did; these did
 * not. The shared guard and the Add form run for real in the window's page (jsdom); the other
 * four paths are pinned at the line where they add (the guard comes first, and a refusal writes
 * nothing).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const Q3_FILED = { currency: 'SAR', enableVat: true, vatFilingFrequency: 'quarterly', vatFiledPeriods: [{ period: '2026-Q3', filedAt: '2026-10-12T09:00:00.000Z' }] };

function windowWithExpenses(settings) {
  const dom = setupDom();
  globalThis.KhaytVatPeriods = require('../lib/vat-periods.js');
  globalThis.KhaytExpenseBook = require('../lib/expense-book.js');
  const toasts = [];
  let saved = 0;
  Object.assign(globalThis, {
    settings, expenses: [], printLog: [],
    t: (k, v) => k + (v ? ' ' + JSON.stringify(v) : ''),
    toast: (m) => toasts.push(m),
    saveAll: () => { saved++; },
    uid: (p) => p + '-1',
    localDateStr: () => '2026-12-05',
    localMonthStr: () => '2026-12',
    renderExpenses: () => {}, fmtMoney: (n) => String(n), expCatLabel: (c) => c,
  });
  const p = require.resolve('../renderer/expenses.js');
  delete require.cache[p];
  const E = require(p);
  return { dom, E, toasts, saved: () => saved };
}

function fillForm(doc, { amount, date }) {
  doc.querySelector('#expAmount').value = String(amount);
  doc.querySelector('#expDate').value = date;
}

test('the Add form: an expense dated in a filed VAT return is refused, in words, and nothing is written', () => {
  const w = windowWithExpenses(Q3_FILED);
  fillForm(document, { amount: 115, date: '2026-08-15' });
  w.E.addExpense();
  assert.equal(globalThis.expenses.length, 0, 'not added');
  assert.equal(w.saved(), 0, 'nothing saved');
  assert.ok(w.toasts.some((m) => /^exp\.add_filed \{"period":"2026-Q3"\}/.test(m)), 'says which return');
});

test('the Add form: a date after the filed return is added as before', () => {
  const w = windowWithExpenses(Q3_FILED);
  fillForm(document, { amount: 115, date: '2026-10-05' });
  // The add and the save happen first; drawing the Expenses screen afterwards needs the whole page,
  // which this test does not load, so an error from that redraw is not what is under test.
  try { w.E.addExpense(); } catch (_) { /* the redraw */ }
  assert.equal(w.saved(), 1, 'saved');
  assert.equal(globalThis.expenses.length, 1);
  assert.equal(globalThis.expenses[0].date, '2026-10-05');
});

test('the shared guard says settings lost, and lets a path name its own words for a filed period', () => {
  const w = windowWithExpenses(Object.assign({}, Q3_FILED, { settingsLostAt: '2026-12-01T08:00:00Z' }));
  assert.equal(w.E.expenseAddRefused('2026-10-05'), true);
  assert.ok(w.toasts.some((m) => m === 'exp.settings_lost'));
  const v = windowWithExpenses(Q3_FILED);
  assert.equal(v.E.expenseAddRefused('2026-09-30', 'po.receive_filed'), true);
  assert.ok(v.toasts.some((m) => /^po\.receive_filed \{"period":"2026-Q3"\}/.test(m)));
  assert.equal(v.E.expenseAddRefused('2026-10-01'), false, 'the day after: open');
});

/** The text of a path from where `start` appears to the first write `write` after it. */
function before(src, start, write) {
  const at = src.indexOf(start);
  assert.ok(at > 0, 'found: ' + start);
  const rest = src.slice(at);
  const w = rest.indexOf(write);
  assert.ok(w > 0, 'the write is there: ' + write);
  return rest.slice(0, w);
}

test('quick add (simple screens): asks before it adds', () => {
  const seg = before(read('renderer/simple-screens-ui.js'), 'const made = KhaytExpenseBook.newExpense({', 'expenses.unshift(made.expense)');
  assert.match(seg, /if \(expenseAddRefused\(made\.expense\.date\)\) return false;/);
});

test('maintenance (machines): goes through newExpense, asks before it adds, and a refusal writes NOTHING (not the log either)', () => {
  const seg = before(read('renderer/machines.js'), "if (!note) { toast(t('maint.need_note'), 'error'); return; }", 'machMaintLog.unshift(');
  assert.match(seg, /KhaytExpenseBook\.newExpense\(\{ amount: cost, date, category: 'maintenance'/);
  assert.match(seg, /if \(expenseGuardRefused\(made\.expense\.date, 'maint\.add_filed'\)\) return;/, 'refused before the log entry is written');
});

test('purchase-order receive: today in a filed return refuses the WHOLE receipt before anything is applied', () => {
  const seg = before(read('renderer/wire-events.js'), 'const done = KhaytPurchaseOrders.receive({', 'Object.assign(po, done.po);');
  assert.match(seg, /if \(done\.expense && expenseGuardRefused\(done\.expense\.date, 'po\.receive_filed'\)\) return false;/);
});

test('the recurring strip\'s Add (a copy dated today): asks first; Skip adds nothing and is not asked', () => {
  const seg = before(read('renderer/expenses.js'), 'const answer = (add) => {', 'ExpenseBook.comeRound(');
  assert.match(seg, /if \(add && expenseAddRefused\(todayStr\)\) return;/);
});

test('EVERY renderer file is scanned: each change to the expense list is a known one (an add is guarded; the rest add nothing)', () => {
  // Any push, unshift or splice on `expenses`, any reassignment of it (plain or destructured), any
  // write to one of its slots or its length. A new one fails here until it is looked at: an add must
  // go through expenseAddRefused / expenseGuardRefused first (Fable review of #3041, Dec 5).
  const KNOWN = [
    // ADDS — each guarded (pinned by the path tests above)
    'renderer/expenses.js|expenses.unshift(made.expense)',
    'renderer/simple-screens-ui.js|expenses.unshift(made.expense)',
    'renderer/machines.js|expenses.unshift(maintExpense)',
    'renderer/wire-events.js|expenses.push(done.expense)',
    // the recurring strip: comeRound's list, after `if (add && expenseAddRefused(todayStr)) return;`
    'renderer/expenses.js|expenses.splice(0, expenses.length, ...next)',
    // a phone's capture, written by main after its own addRefusal (lib/lan-server.js), patched in
    'renderer/app-boot.js|expenses.unshift(entry)',
    // NOT ADDS
    'renderer/expenses.js|expenses[at] = out.expense',                       // the editor's edit, after editExpense
    'renderer/expenses.js|expenses = expenses.filter(e => e.id !== id)',     // delete, after deleteRefusal
    'renderer/app-state.js|expenses = []',                                    // a fresh book
    'renderer/app-state.js|expenses       = store.expenses.filter(isObj)',    // the book as loaded
    'renderer/settings.js|expenses = []',                                     // reset all data
    // deleting a job (and its undo) keeps every expense, its link cleared (lib/record-delete.js)
    'renderer/invoicing.js|({ printLog, inventory, expenses, wasteLog, timeEntries, loyaltyLedger } = out.book)',
    'renderer/invoicing.js|({ printLog, inventory, expenses, wasteLog, timeEntries, loyaltyLedger } = back)',
    'renderer/order-flows.js|({ printLog, inventory, expenses, wasteLog, timeEntries, loyaltyLedger } = out.book)',
    'renderer/order-flows.js|({ printLog, inventory, expenses, wasteLog, timeEntries, loyaltyLedger } = back)',
  ];
  // Every .js under renderer/, its subfolders (themes, …) included.
  const dir = path.join(__dirname, '..', 'renderer');
  const files = [];
  (function walk(d) {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.name.endsWith('.js')) files.push(path.relative(dir, full).split(path.sep).join('/'));
    }
  })(dir);
  assert.ok(files.length > 50, 'the whole renderer is read');
  assert.ok(files.some((f) => f.includes('/')), 'subfolders too');
  const found = [];
  const pattern = new RegExp([
    String.raw`\bexpenses\s*\.\s*(?:push|unshift|splice)\s*\([^\n;]*?\)(?=\s*[;})])`,       // push/unshift/splice(...)
    String.raw`\(\{[^}\n]*\bexpenses\b[^}\n]*\}\s*=\s*[^;\n)]+\)`,                         // ({ ..., expenses, ... } = x)
    String.raw`(?<![.\w])expenses\s*=(?!=)[^;\n]*`,                                       // expenses = ...
    String.raw`\bexpenses\s*\[[^\]\n]*\]\s*=(?!=)[^;\n]*`,                                 // expenses[i] = ...
    String.raw`\bexpenses\.length\s*=(?!=)[^;\n]*`,                                       // expenses.length = ...
  ].join('|'), 'g');
  for (const f of files) {
    // Comments are not code; and a statement split over several lines is read as one (a push whose
    // argument is on the next line is still a push): line breaks and the indent after them collapse.
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
      .split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n')
      .replace(/\s*\n\s*/g, ' ');
    for (const m of src.matchAll(pattern)) {
      const before = src.slice(Math.max(0, m.index - 12), m.index);
      if (/\b(const|let|var)\s+$/.test(before)) {
        // a DECLARATION of a local named expenses is not the book's list, except the book's own
        // declaration in app-state.js, which is its load
        if (!(f === 'app-state.js' && /\blet\s+$/.test(before))) continue;
      }
      found.push(`renderer/${f}|${m[0].trim()}`);
    }
  }
  const book = 'renderer/app-state.js|expenses   = loadJSON(K.EXPENSES, [])';   // `let expenses = …`: the load
  const unknown = found.filter((x) => !KNOWN.includes(x) && x !== book);
  assert.deepEqual(unknown, [], 'a change to the expense list nobody has looked at');
  const missing = KNOWN.filter((x) => !found.includes(x));
  assert.deepEqual(missing, [], 'the scan still sees every known one (it would go blind otherwise)');
  assert.match(read('lib/lan-server.js'), /held = EB\.addRefusal\(entry\.date, \{ settings: cur && cur\.settings \}\);/);
});

test('the scan is not blind: the mutations the review named are each caught', () => {
  const probe = (code) => {
    const pattern = /\bexpenses\s*\.\s*(?:push|unshift|splice)\s*\(|(?<![.\w])expenses\s*=(?!=)|\(\{[^}\n]*\bexpenses\b[^}\n]*\}\s*=|\bexpenses\s*\[[^\]\n]*\]\s*=(?!=)|\bexpenses\.length\s*=(?!=)/;
    return pattern.test(code);
  };
  for (const code of ['expenses.unshift(x);', 'expenses = [x, ...expenses];', 'expenses.splice(0, 0, x);',
    'expenses\n      .push(\n        x,\n      );'.replace(/\s*\n\s*/g, ' '),
    '({ expenses } = book);', 'expenses[expenses.length] = x;', 'expenses.length = 0;']) {
    assert.ok(probe(code), code);
  }
  assert.equal(probe('expenses.filter((e) => e.id);'), false, 'a read is not a change');
  assert.equal(probe('if (expenses === x) {}'), false);
});

test('ONLY bedready-shim.js marks a page as Bed Ready (nothing else may switch the guard off)', () => {
  const dir = path.join(__dirname, '..');
  const setters = [];
  for (const sub of ['renderer', 'lib']) {
    (function walk(d) {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) { if (ent.name !== 'node_modules') walk(full); continue; }
        if (!/\.(js|html)$/.test(ent.name)) continue;
        if (/KHAYT_BEDREADY_PAGE\s*=(?!=)/.test(fs.readFileSync(full, 'utf8'))) setters.push(path.relative(dir, full).split(path.sep).join('/'));
      }
    })(path.join(dir, sub));
  }
  assert.deepEqual(setters, ['renderer/bedready-shim.js']);
});

test('the Khayt page loads the guard, and only Bed Ready\'s page is marked to go without it', () => {
  const index = read('renderer/index.html');
  assert.match(index, /<script src="expenses\.js"><\/script>/);
  assert.match(index, /<script src="util\.js"><\/script>/);
  assert.doesNotMatch(index, /bedready-shim\.js/);
  const br = read('renderer/bedready.html');
  assert.match(br, /<script src="bedready-shim\.js"><\/script>/);
  assert.match(read('renderer/bedready-shim.js'), /g\.KHAYT_BEDREADY_PAGE = true;/);
});

test('a missing guard FAILS CLOSED outside Bed Ready (and is said), and stands aside on Bed Ready\'s page', () => {
  const U = require('../renderer/util.js');
  const g = globalThis;
  const saved = { a: g.expenseAddRefused, b: g.KHAYT_BEDREADY_PAGE, t: g.t, toast: g.toast, err: console.error };
  const toasts = [];
  try {
    delete g.expenseAddRefused; delete g.KHAYT_BEDREADY_PAGE;
    g.t = (k) => k; g.toast = (m) => toasts.push(m); console.error = () => {};
    assert.equal(U.expenseGuardRefused('2026-08-15'), true, 'no guard on a Khayt page: refused');
    assert.deepEqual(toasts, ['exp.no_settings']);
    g.KHAYT_BEDREADY_PAGE = true;
    assert.equal(U.expenseGuardRefused('2026-08-15'), false, 'Bed Ready keeps no VAT returns');
    g.expenseAddRefused = (day, words) => day + '|' + words;
    assert.equal(U.expenseGuardRefused('2026-08-15', 'maint.add_filed'), '2026-08-15|maint.add_filed', 'the guard, when loaded, decides');
  } finally {
    if (saved.a === undefined) delete g.expenseAddRefused; else g.expenseAddRefused = saved.a;
    if (saved.b === undefined) delete g.KHAYT_BEDREADY_PAGE; else g.KHAYT_BEDREADY_PAGE = saved.b;
    g.t = saved.t; g.toast = saved.toast; console.error = saved.err;
  }
});

test('maintenance and PO receive call the fail-closed guard with their own words; bad_date has its own', () => {
  assert.match(read('renderer/machines.js'), /if \(expenseGuardRefused\(made\.expense\.date, 'maint\.add_filed'\)\) return;/);
  assert.match(read('renderer/wire-events.js'), /if \(done\.expense && expenseGuardRefused\(done\.expense\.date, 'po\.receive_filed'\)\) return false;/);
  assert.match(read('renderer/expenses.js'), /: held\.refused === 'bad_date' \? t\('exp\.bad_date'\)/);
});

test('the words exist in every language', () => {
  for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const src = read(`renderer/locales/${lang}.js`);
    assert.match(src, /"exp\.add_filed": "[^"]*\{period\}[^"]*"/, lang + ' exp.add_filed');
    assert.match(src, /"po\.receive_filed": "[^"]*\{period\}[^"]*"/, lang + ' po.receive_filed');
    assert.match(src, /"maint\.add_filed": "[^"]*\{period\}[^"]*"/, lang + ' maint.add_filed');
    // it names the checkbox by its real label, in the same language
    const label = (src.match(/"maint\.expense_q": "([^"]*)"/) || [])[1];
    assert.ok(label && (src.match(/"maint\.add_filed": "([^"]*)"/) || [])[1].includes(label), lang + ': quotes "' + label + '"');
  }
});
