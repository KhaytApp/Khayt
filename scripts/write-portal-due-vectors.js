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
  { name: 'a quote with part of the deposit typed in: still the deposit (the link asks it whole)', settings: SAR,
    order: quote({ paidAmount: 100 }), for: { kind: 'deposit', minor: 30000, code: 'SAR' } },
  { name: 'a quote whose deposit is paid: none', settings: SAR, order: quote({ paidAmount: 300 }), for: null },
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
];

const MINOR = [
  ['SAR', 0.29], ['SAR', 1.005], ['SAR', 100], ['SAR', 0.004], ['SAR', 0.0049999999999999994], ['SAR', 0.005], ['SAR', -12.5], ['SAR', -0.025], ['JPY', -2.5],
  ['KWD', 12.345], ['KWD', 0.0005], ['BHD', 1.1], ['OMR', 3], ['JOD', 0.001], ['TND', 2.5], ['IQD', 1000],
  ['JPY', 1500], ['JPY', 1499.5], ['KRW', 12000.4], ['EUR', 19.99], ['usd', 1.1], ['', 2], ['SAR', 'x'], ['SAR', null], ['SAR', ''], ['SAR', '12.50'], ['SAR', 1e300],
];

const clone = (v) => JSON.parse(JSON.stringify(v));

function build() {
  const vectors = CASES.map((c) => {
    const ctx = { settings: c.settings, clients: CLIENTS, orders: [] };
    const got = R.dueFor(clone(c.order), ctx);
    if (JSON.stringify(got) !== JSON.stringify(c.for)) {
      throw new Error(`${c.name}: the rule answered ${JSON.stringify(got)}, the case is for ${JSON.stringify(c.for)}`);
    }
    return { name: c.name, settings: c.settings, clients: CLIENTS, order: c.order, expect: got };
  });
  const minor = MINOR.map(([code, amount]) => ({ code, amount, digits: C.minorDigits(code), expect: C.toMinor(amount, code) }));
  return {
    about: 'lib/portal-refresh.js dueFor and lib/currencies.js toMinor (payments design rev 3, `due`). '
      + 'Written by scripts/write-portal-due-vectors.js from the JavaScript; do not edit by hand. '
      + '`expect` is the `due` published top-level beside customerEmail (never inside payload), or null for none. '
      + 'minor = sign(x) * floor(|x| * 10^digits + 0.5) on the IEEE double (Swift: (abs(x) * scale).rounded()); 1.005 SAR is 100 because the double is 1.00499...; null for no number.',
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
