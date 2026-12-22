#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for the cash flow in a CUSTOMER's currency (money fuzz r5, Dec 9; the Mac's #3188
 * CashFlowCustomerCurrencyTests). A job with no `currency` of its own is in its customer's, which only
 * the client record says, so lib/cash-flow.js is handed `clients` and converts with them. Each case: a
 * book, settings and clients, the steps applied (void, credit note in full), then the cash flow's months
 * and totals in the shop's currency, and the journal's cash for the same book (they agree).
 *
 *   node scripts/write-cash-flow-customer-currency-vectors.js          write test/fixtures/cash-flow-customer-currency-vectors.json
 *   node scripts/write-cash-flow-customer-currency-vectors.js --check  exit 1 if the file is not what the rules say
 */
process.env.TZ = 'UTC';
const fs = require('fs');
const path = require('path');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const M = global.KhaytOrderMoney;
const Tax = global.KhaytTax;
require('../lib/order-payment.js');
const Rev = require('../lib/invoice-reversal.js');
const J = require('../lib/journal-rows.js');
const { cashFlow } = require('../lib/cash-flow.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'cash-flow-customer-currency-vectors.json');
const SETTINGS = { currency: 'SAR', exchangeRates: { KWD: 12.2 } };
const CLIENTS = [{ id: 'c1', name: 'Kuwait customer', currency: 'KWD' }];
const job = (over) => Object.assign({ id: 'K', clientId: 'c1', status: 'completed', date: '2026-10-01', price: 500, paidAmount: 500, paidGross: true, paidAt: '2026-10-03' }, over || {});

const CASES = [
  { name: 'voided_in_the_customers_currency', about: 'the Mac\'s story: 500 KWD paid, then voided: the cash flow collects 6,100 SAR in October, not 500',
    book: [job()], steps: [{ step: 'void', at: '2026-10-20' }], expect: { total: 6100, october: 6100 } },
  { name: 'shop_currency_unchanged', about: 'a job priced in the shop\'s own currency is unchanged (500 SAR)',
    book: [job({ id: 'S', clientId: undefined })], steps: [{ step: 'void', at: '2026-10-20' }], expect: { total: 500, october: 500 } },
  { name: 'live_job_in_the_customers_currency', about: 'not voided: 200 KWD of 500 paid reads 2,440 SAR in October',
    book: [job({ paidAmount: 200 })], steps: [], expect: { total: 2440, october: 2440 } },
  { name: 'credited_in_full_in_the_customers_currency', about: 'credited in full: the 500 KWD paid before reads 6,100 SAR',
    book: [job()], steps: [{ step: 'creditAll', at: '2026-10-20' }], expect: { total: 6100, october: 6100 } },
  { name: 'own_currency_beats_the_customers', about: 'a job with its own currency (USD, no rate set: read 1:1) is not converted at the customer\'s',
    book: [job({ currency: 'USD' })], steps: [], expect: { total: 500 } },
];

function run(c) {
  const book = JSON.parse(JSON.stringify(c.book));
  const a = book[0];
  for (const st of c.steps) {
    if (st.step === 'void') Rev.voidInvoice(a, { reason: 'x', now: st.at + 'T09:00:00.000Z', today: st.at });
    else if (st.step === 'creditAll') Rev.creditNote(a, { amount: Rev.creditRoom(a), now: st.at + 'T09:00:00.000Z', id: 'CN1', settings: Object.assign({ shopName: 'S' }, SETTINGS), orders: book, clients: CLIENTS });
    else throw new Error('step ' + st.step);
  }
  const flow = cashFlow({ orders: book, expenses: [], endMonth: '2026-12', months: 6, settings: SETTINGS, clients: CLIENTS },
    { revenueOf: (x) => M.orderNetRevenueBase(x, { settings: SETTINGS, clients: CLIENTS, orders: book }), countsForBusiness: () => true });
  const r = (n) => Math.round(n * 1000) / 1000;
  const profile = Tax.profileFromSettings(SETTINGS);
  const rows = J.journalRowsFor(a, { orders: book, settings: SETTINGS, clients: CLIENTS, currency: M.orderCurrency(a, { settings: SETTINGS, clients: CLIENTS }),
    net: (p) => { const t = Tax.computeTax(p, profile); return { subtotal: t.subtotal, taxTotal: t.taxTotal }; } });
  const cashInJobCurrency = r(rows.filter((x) => x[4] === 'Cash / Bank').reduce((s, x) => s + (+x[5] || 0) - (+x[6] || 0), 0));
  return {
    months: flow.rows.filter((m) => m.collected || m.paidOut).map((m) => ({ month: m.month, collected: r(m.collected), paidOut: r(m.paidOut) })),
    total: r(flow.totals.collected + (flow.totals.undated || 0) - flow.totals.paidOut - (flow.totals.undatedOut || 0)),
    journalCashInJobCurrency: cashInJobCurrency,
    journalCashInShopCurrency: r(M.orderToBase(cashInJobCurrency, a, { settings: SETTINGS, clients: CLIENTS })),
  };
}

function build() {
  const vectors = CASES.map((c) => {
    const out = run(c);
    if (out.total !== c.expect.total) throw new Error(`${c.name}: total ${out.total}, the rule says ${c.expect.total}`);
    if (c.expect.october !== undefined) {
      const oct = (out.months.find((m) => m.month === '2026-10') || { collected: 0 }).collected;
      if (oct !== c.expect.october) throw new Error(`${c.name}: October ${oct}, the rule says ${c.expect.october}`);
    }
    if (Math.abs(out.total - out.journalCashInShopCurrency) > 0.005) throw new Error(`${c.name}: cash flow ${out.total} ≠ journal ${out.journalCashInShopCurrency}`);
    return { name: c.name, about: c.about, book: c.book, steps: c.steps, out };
  });
  return {
    about: 'The cash flow in a CUSTOMER\'s currency (money fuzz r5; the Mac\'s #3188 CashFlowCustomerCurrencyTests). Written by '
      + 'scripts/write-cash-flow-customer-currency-vectors.js from lib/cash-flow.js (handed `clients`), lib/invoice-reversal.js and lib/journal-rows.js; '
      + 'do not edit by hand. Settings ' + JSON.stringify(SETTINGS) + ', clients ' + JSON.stringify(CLIENTS) + '. Steps: void (voidInvoice at <at>T09:00Z), '
      + 'creditAll (a credit note for the whole room). `out`: the cash flow\'s months and total in the shop\'s currency (endMonth 2026-12, 6 months), '
      + 'and the journal\'s cash for the job in its own currency and converted; the total always equals the converted journal cash.',
    settings: SETTINGS, clients: CLIENTS, vectors,
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('cash-flow-customer-currency-vectors.json is stale: run node scripts/write-cash-flow-customer-currency-vectors.js'); process.exit(1); }
  console.log('cash-flow-customer-currency vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + path.relative(process.cwd(), OUT));
}
