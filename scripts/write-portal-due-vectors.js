#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for the portal's `due` (lib/portal-refresh.js dueFor; payments design rev 3, B2):
 * what the customer is asked to pay now, `{ kind, minor, code }`, published TOP-LEVEL beside
 * customerEmail and never inside the public payload. Also the minor-unit rule it counts with
 * (lib/currencies.js toMinor). For the Mac's Swift port.
 *
 * Every case states the answer it is FOR; the generator refuses to write a file where the rule
 * answers otherwise, so a vector cannot quietly certify a wrong answer.
 *
 *   node scripts/write-portal-due-vectors.js          write test/fixtures/portal-due-vectors.json
 *   node scripts/write-portal-due-vectors.js --check  exit 1 if the file is not what the rule says
 */
process.env.TZ = 'UTC';
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/order-money.js');
require('../lib/order-payment.js');
const C = require('../lib/currencies.js');
const R = require('../lib/portal-refresh.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'portal-due-vectors.json');
const SAR = { currency: 'SAR', enableVat: true, vatRate: 15 };
const EXCLUSIVE = { currency: 'SAR', tax: { name: 'VAT', mode: 'exclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } };
const CLIENTS = [{ id: 'C-JPY', name: 'Tanaka', currency: 'JPY' }, { id: 'C-SAR', name: 'Noura' }];

const job = (over) => Object.assign({ id: 'ORD-1', status: 'printing', price: 1000, paidAmount: 0, trackingToken: 'tok1' }, over || {});
const quote = (over) => job(Object.assign({ status: 'quote', cloudDeposit: 300 }, over || {}));

const CASES = [
  // quotes
  { name: 'a quote with a deposit: the deposit', settings: SAR, order: quote(), for: { kind: 'deposit', minor: 30000, code: 'SAR' } },
  // What is LEFT of the deposit after what was paid toward it (#3049 review): paid 0 / 100 / 300
  { name: 'a quote with 100 of its 300 deposit paid: the 200 left', settings: SAR,
    order: quote({ paidAmount: 100 }), for: { kind: 'deposit', minor: 20000, code: 'SAR' } },
  { name: 'a quote whose deposit is paid: none', settings: SAR, order: quote({ paidAmount: 300 }), for: null },
  { name: 'a quote paid MORE than its deposit: none', settings: SAR, order: quote({ paidAmount: 450 }), for: null },
  { name: 'a VOIDED quote with no price yet: no deposit asked', settings: SAR, order: quote({ price: 0, voidedAt: '2026-11-04T09:00:00.000Z' }), for: null },
  { name: 'a quote with no price yet: its deposit is asked as set', settings: SAR, order: quote({ price: 0 }), for: { kind: 'deposit', minor: 30000, code: 'SAR' } },
  { name: 'a quote without a deposit (awaiting a decision): none', settings: SAR, order: quote({ cloudDeposit: 0 }), for: null },
  // accepted quotes and orders
  { name: 'an accepted quote, nothing paid, an exclusive shop: total, price + tax', settings: EXCLUSIVE,
    order: job({ status: 'pending', quoteAcceptedAt: '2026-11-04' }), for: { kind: 'total', minor: 115000, code: 'SAR' } },
  { name: 'an accepted quote with the deposit paid: balance', settings: EXCLUSIVE,
    order: job({ status: 'pending', quoteAcceptedAt: '2026-11-04', paidAmount: 300 }), for: { kind: 'balance', minor: 85000, code: 'SAR' } },
  { name: 'an order printing, part paid: balance', settings: SAR, order: job({ paidAmount: 400 }), for: { kind: 'balance', minor: 60000, code: 'SAR' } },
  { name: 'an order on hold, owing: balance', settings: SAR, order: job({ status: 'on_hold', paidAmount: 250.5 }), for: { kind: 'balance', minor: 74950, code: 'SAR' } },
  { name: 'pay on delivery: completed and still owing: balance (new: the page itself shows no balance)', settings: SAR,
    order: job({ status: 'completed' }), for: { kind: 'balance', minor: 100000, code: 'SAR' } },
  { name: 'pay on delivery: delivered and still owing: balance', settings: SAR,
    order: job({ status: 'delivered', paidAmount: 999.99 }), for: { kind: 'balance', minor: 1, code: 'SAR' } },
  { name: 'completed and paid: none', settings: SAR, order: job({ status: 'completed', paidAmount: 1000 }), for: null },
  { name: 'less than half a halala owing: none', settings: SAR, order: job({ paidAmount: 999.996 }), for: null },
  { name: 'cancelled, still owing: none', settings: SAR, order: job({ status: 'cancelled' }), for: null },
  { name: 'a voided invoice, still owing: none', settings: SAR, order: job({ voidedAt: '2026-11-04T09:00:00.000Z' }), for: null },
  { name: 'a credited invoice, still owing: none', settings: SAR,
    order: job({ creditedAt: '2026-11-04T09:00:00.000Z', creditNotes: [{ id: 'CN-1', amount: 1000 }] }), for: null },
  // currency and exponent
  { name: 'a job in Kuwaiti dinars: three digits (fils)', settings: SAR,
    order: job({ currency: 'KWD', price: 12.345 }), for: { kind: 'balance', minor: 12345, code: 'KWD' } },
  { name: 'a client in yen: no minor digits', settings: SAR,
    order: job({ clientId: 'C-JPY', price: 1500 }), for: { kind: 'balance', minor: 1500, code: 'JPY' } },
  { name: 'a euro job in a riyal shop: the JOB\'s currency, not the shop\'s', settings: SAR,
    order: job({ currency: 'EUR', fxRate: 4.1, price: 80 }), for: { kind: 'balance', minor: 8000, code: 'EUR' } },
  { name: 'a currency code the app does not know: the client\'s, then the shop\'s', settings: SAR,
    order: job({ currency: 'XYZ', clientId: 'C-SAR' }), for: { kind: 'balance', minor: 100000, code: 'SAR' } },
  { name: '0.29 is 29 halalas, not 28', settings: SAR, order: job({ price: 0.29 }), for: { kind: 'balance', minor: 29, code: 'SAR' } },
  // CASH still owed (the #3044 money review): gift cards, credit notes and carried credits settle a job too
  { name: 'a gift card covering the whole job: none (the job reads paid)', settings: SAR,
    order: job({ giftCardDiscount: 1000 }), for: null },
  { name: 'a gift card covering part, part paid: the cash left', settings: SAR,
    order: job({ giftCardDiscount: 200, paidAmount: 300 }), for: { kind: 'balance', minor: 50000, code: 'SAR' } },
  { name: 'a 300 credit note and 700 paid: none (the job reads paid)', settings: SAR,
    order: job({ creditNotes: [{ id: 'CN-1', amount: 300 }], paidAmount: 700 }), for: null },
  { name: 'a 300 credit note, nothing paid: 700', settings: SAR,
    order: job({ creditNotes: [{ id: 'CN-1', amount: 300 }] }), for: { kind: 'balance', minor: 70000, code: 'SAR' } },
  { name: 'a 400 credit carried in from a voided invoice: 600', settings: SAR,
    order: job({ id: 'J', carriedFrom: { jobId: 'V', amount: 400, currency: 'SAR', id: 'c1', at: '2026-11-02' } }),
    orders: [{ id: 'V', status: 'completed', price: 400, paidAmount: 400, paidAt: '2026-10-20', voidedAt: '2026-11-01T09:00:00.000Z' }],
    for: { kind: 'balance', minor: 60000, code: 'SAR' } },
  { name: 'a carried credit covering the whole job: none', settings: SAR,
    order: job({ id: 'J', price: 400, carriedFrom: { jobId: 'V', amount: 400, currency: 'SAR', id: 'c1', at: '2026-11-02' } }),
    orders: [{ id: 'V', status: 'completed', price: 400, paidAmount: 400, paidAt: '2026-10-20', voidedAt: '2026-11-01T09:00:00.000Z' }],
    for: null },
  { name: 'Kuwaiti dinars with a credit note: counted unrounded, in fils', settings: SAR,
    order: job({ currency: 'KWD', price: 10.005, creditNotes: [{ id: 'CN-1', amount: 3.333 }] }), for: { kind: 'balance', minor: 6672, code: 'KWD' } },
  { name: 'a negative paid figure is read as nothing paid', settings: SAR, order: job({ paidAmount: -50 }), for: { kind: 'balance', minor: 100000, code: 'SAR' } },
  { name: 'a lower-case code on the job (kwd) is not a code the app knows: the shop\'s', settings: SAR,
    order: job({ currency: 'kwd', price: 12.345 }), for: { kind: 'balance', minor: 1235, code: 'SAR' } },
  // quotes: expiry and acceptance (review nits)
  { name: 'a quote past its last day: none (and its page asks no deposit)', settings: SAR, today: '2026-11-05', order: quote({ quoteExpiresAt: '2026-11-04' }), for: null },
  { name: 'a quote past its last day with part paid: none', settings: SAR, today: '2026-11-05', order: quote({ quoteExpiresAt: '2026-11-04', paidAmount: 100 }), for: null },
  { name: 'a quote on its last day: the deposit', settings: SAR, today: '2026-11-04', order: quote({ quoteExpiresAt: '2026-11-04' }),
    for: { kind: 'deposit', minor: 30000, code: 'SAR' } },
  { name: 'a quote with a last day but no today given: the deposit (expiry cannot be told)', settings: SAR,
    order: quote({ quoteExpiresAt: '2026-11-04' }), for: { kind: 'deposit', minor: 30000, code: 'SAR' } },
  { name: 'an accepted quote whose deposit is not yet paid: the TOTAL (the page of an order charges its balance; a deposit button is on a quote only)', settings: SAR,
    order: job({ status: 'pending', quoteAcceptedAt: '2026-11-04', cloudDeposit: 300 }), for: { kind: 'total', minor: 100000, code: 'SAR' } },
  { name: 'an accepted quote with part of its deposit paid: the balance', settings: SAR,
    order: job({ status: 'pending', quoteAcceptedAt: '2026-11-04', cloudDeposit: 300, paidAmount: 100 }), for: { kind: 'balance', minor: 90000, code: 'SAR' } },
  { name: 'a leftover cloudDeposit on an order that was never a quote: the balance (never the deposit)', settings: SAR,
    order: job({ cloudDeposit: 300 }), for: { kind: 'balance', minor: 100000, code: 'SAR' } },
  { name: 'an accepted quote whose deposit is paid: the balance', settings: SAR,
    order: job({ status: 'pending', quoteAcceptedAt: '2026-11-04', cloudDeposit: 300, paidAmount: 300 }), for: { kind: 'balance', minor: 70000, code: 'SAR' } },
  { name: 'a deposit larger than what is owed in cash: only what is owed', settings: SAR,
    order: quote({ giftCardDiscount: 900 }), for: { kind: 'deposit', minor: 10000, code: 'SAR' } },
];

const MINOR = [
  ['SAR', 0.29], ['SAR', 1.005], ['SAR', 100], ['SAR', 0.004], ['SAR', 0.0049999999999999994], ['SAR', 0.005], ['SAR', -12.5], ['SAR', -0.025], ['JPY', -2.5],
  ['KWD', 12.345], ['KWD', 0.0005], ['BHD', 1.1], ['OMR', 3], ['JOD', 0.001], ['TND', 2.5], ['IQD', 1000],
  ['JPY', 1500], ['JPY', 1499.5], ['KRW', 12000.4], ['EUR', 19.99], ['usd', 1.1], ['', 2], ['SAR', 'x'], ['SAR', null], ['SAR', ''], ['SAR', '12.50'], ['SAR', 1e300],
  ['SAR', 1.115], ['kwd', 1.2345], ['SAR', '0x1F'], ['SAR', '1e3'], ['SAR', ' 5 '], ['SAR', '5.'], ['SAR', '.5'], ['SAR', '-3.25'], ['SAR', true],
];

const clone = (v) => JSON.parse(JSON.stringify(v));

function build() {
  const vectors = CASES.map((c) => {
    const ctx = { settings: c.settings, clients: CLIENTS, orders: [] };
    if (c.today) ctx.today = c.today;
    const order = clone(c.order);
    // A carried credit is read against the book it came from: the job and its voided source.
    if (c.orders) ctx.orders = clone(c.orders).concat([order]);
    const got = R.dueFor(order, ctx);
    if (JSON.stringify(got) !== JSON.stringify(c.for)) {
      throw new Error(`${c.name}: the rule answered ${JSON.stringify(got)}, the case is for ${JSON.stringify(c.for)}`);
    }
    // And what the PAGE asks (its pay buttons charge these): the same figures, at the currency's own decimals.
    const page = R.payloadFor(clone(order), ctx).payload;
    const v = { name: c.name, settings: c.settings, clients: CLIENTS, order: c.order, expect: got,
      page: { depositAmount: page.depositAmount == null ? null : page.depositAmount, balanceDue: page.balanceDue == null ? null : page.balanceDue } };
    if (c.today) v.today = c.today;
    if (c.orders) v.otherOrders = c.orders;
    return v;
  });
  const minor = MINOR.map(([code, amount]) => ({ code, amount, digits: C.minorDigits(code), expect: C.toMinor(amount, code) }));
  return {
    about: 'lib/portal-refresh.js dueFor and lib/currencies.js toMinor (payments design rev 3, `due`). '
      + 'Written by scripts/write-portal-due-vectors.js from the JavaScript; do not edit by hand. '
      + '`expect` is the `due` published top-level beside customerEmail (never inside payload), or null for none. '
      + '`page` is what the public page asks (depositAmount on a quote, balanceDue on an order, null when absent), printed from the same minor units at the currency\'s decimals. '
      + 'A quote asks what is LEFT of its deposit after what was paid (capped at the cash owed), and nothing past its last day (`today`). '
      + 'The amount is the CASH still owed: what is due, less credit notes, gift cards and credits carried in (otherOrders: the rest of the book, which a carry is read against), less what is paid; none when the job reads paid. '
      + '`today` (when given) is the shop\'s local day, against a quote\'s quoteExpiresAt. '
      + 'minor = sign(x) * round-half-away(|x| * 10^digits) on the IEEE double (Swift: (abs(x) * scale).rounded()); 1.005 SAR is 100 because the double is 1.00499...; '
      + 'null for anything but a number or plain decimal text.',
    minorDigits: C.MINOR_DIGITS,
    vectors,
    minor,
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('portal-due-vectors.json is stale: run node scripts/write-portal-due-vectors.js'); process.exit(1); }
  console.log('portal-due vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + path.relative(process.cwd(), OUT));
}
