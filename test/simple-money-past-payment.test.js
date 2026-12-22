/**
 * The Simple Money "Owed" tile counts jobs PAST THEIR PAYMENT DATE, in the Mac's words.
 *
 * Its number is lib/simple-screens.js moneySummary().owed.overdue. It is held here to
 * test/fixtures/overdue-invoices-vectors.json, the file the Mac's KhaytCore.PastPaymentDate is held
 * to, so the two apps cannot count different jobs. The words are the Mac's
 * mac.today_past_payment in every language. The old "overdue" keys are gone, so no stale
 * translation survives.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('../lib/business-scope.js');
require('../lib/content-languages.js');
const money = require('../lib/order-money.js');
require('../lib/order-payment.js');
require('../lib/payment-plan.js');
require('../lib/receivables.js');
const S = require('../lib/simple-screens.js');
const V = require('./fixtures/overdue-invoices-vectors.json');

const ROOT = path.join(__dirname, '..');
const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];

function owedCount(orders, clients, today) {
  const m = S.moneySummary({ orders, clients, expenses: [] },
    { settings: { currency: 'SAR' }, today, now: new Date(today + 'T12:00:00') });
  return m.owed.overdue;
}

test('the Owed tile counts a job exactly when the shared vectors say it is past its payment date', () => {
  let past = 0, judged = 0;
  for (const v of V.vectors) {
    // A vector that hands the rule a smaller `owed` than its job really owes tests the rule's
    // own threshold (the caller's figure). A real book cannot reach it, so the tile is not asked.
    const ctx = { settings: { currency: 'SAR' }, clients: v.client ? [v.client] : [], orders: [v.order] };
    const real = money.orderOwedRaw(v.order, ctx);
    if (real > 0.005 && Math.abs(real - v.owed) > 1e-9) continue;
    judged++;
    const n = owedCount([v.order], v.client ? [v.client] : [], v.today);
    assert.equal(n, v.expect ? 1 : 0, v.name);
    if (v.expect) past++;
  }
  assert.ok(judged >= V.vectors.length - 1, `judged ${judged} of ${V.vectors.length}`);
  assert.ok(past > 0 && past < judged, 'the vectors hold both answers');
});

test('the tile says "{n} past payment date" in all nine languages, the Mac\'s words', () => {
  const want = {
    en: '{n} past payment date',
    ar: '{n} تجاوزت تاريخ الاستحقاق',
  };
  for (const lang of LANGS) {
    const src = fs.readFileSync(path.join(ROOT, 'renderer', 'locales', `${lang}.js`), 'utf8');
    const m = src.match(/"sm\.money_past_payment": "([^"]*)"/);
    assert.ok(m, `${lang} has sm.money_past_payment`);
    assert.ok(m[1].includes('{n}'), `${lang} keeps the count`);
    if (want[lang]) assert.equal(m[1], want[lang], lang);
    assert.doesNotMatch(src, /"sm\.money_(overdue|overdue_one|none_overdue)":/, `${lang}: old key gone`);
  }
  const ui = fs.readFileSync(path.join(ROOT, 'renderer', 'simple-screens-ui.js'), 'utf8');
  assert.match(ui, /t\('sm\.money_past_payment', \{ n: m\.owed\.overdue \}\)/);
  assert.doesNotMatch(ui, /sm\.money_(none_)?overdue/);
});
