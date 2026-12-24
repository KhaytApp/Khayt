'use strict';
/**
 * test/fixtures/typed-price-vectors.json: a price that reaches the book from outside the desk, and the
 * job it makes. The expected figures are written here by hand; test/typed-price.test.js holds
 * lib/order-new.js typedPrice and lib/lan-rest.js orderCreate / orderImport to them, and the Mac and the
 * phone hold their own code to the same file.
 * Run: node scripts/write-typed-price-vectors.js
 */
const fs = require('fs');
const path = require('path');
const settings = { currency: 'SAR', exchangeRates: { USD: 3.75, KWD: 12.2 } };
const noRates = { currency: 'SAR', exchangeRates: {} };
const clients = [
  { id: 'US', nameEn: 'Ann', currency: 'USD' }, { id: 'KW', nameEn: 'Ali', currency: 'KWD' }, { id: 'SA', nameEn: 'Nora' }];
// create: POST /api/orders { price, currency, clientId }. `currency` = the currency it was TYPED in.
const create = [
  { why: 'no currency sent: typed in the shop\'s, for a customer in dollars', send: { price: 100, clientId: 'US' }, want: { price: 26.67, currency: 'USD', fxRate: 3.75 } },
  { why: 'typed in riyals, said so', send: { price: 100, currency: 'SAR', clientId: 'US' }, want: { price: 26.67, currency: 'USD', fxRate: 3.75 } },
  { why: 'typed in the customer\'s own currency: not converted', send: { price: 100, currency: 'USD', clientId: 'US' }, want: { price: 100, currency: 'USD', fxRate: 3.75 } },
  { why: 'typed in a third currency: through the shop\'s', send: { price: 10, currency: 'KWD', clientId: 'US' }, want: { price: 32.53, currency: 'USD', fxRate: 3.75 } },
  { why: 'typed in dollars for a customer in riyals', send: { price: 100, currency: 'USD', clientId: 'SA' }, want: { price: 375, currency: null, fxRate: null } },
  { why: 'typed in dollars, no customer', send: { price: 100, currency: 'USD' }, want: { price: 375, currency: null, fxRate: null } },
  { why: 'an ordinary job: unchanged', send: { price: 100, clientId: 'SA' }, want: { price: 100, currency: null, fxRate: null } },
  { why: 'no rate for the customer\'s dollars: the price stays, in the shop\'s currency', settings: noRates, send: { price: 100, clientId: 'US' }, want: { price: 100, currency: 'SAR', fxRate: null } },
  { why: 'typed in dollars with no rate: stays in dollars, never 100 of anything else', settings: noRates, send: { price: 100, currency: 'USD', clientId: 'SA' }, want: { price: 100, currency: 'USD', fxRate: null } },
  { why: 'typed in dollars for a customer in dollars, no rate', settings: noRates, send: { price: 100, currency: 'USD', clientId: 'US' }, want: { price: 100, currency: 'USD', fxRate: null } },
  { why: 'no price', send: { clientId: 'US' }, want: { price: 0, currency: 'USD', fxRate: 3.75 } },
  { why: 'lower case is read', send: { price: 100, currency: 'usd', clientId: 'US' }, want: { price: 100, currency: 'USD', fxRate: 3.75 } },
  { why: 'not a currency: read as the shop\'s, never refused', send: { price: 100, currency: '$', clientId: 'US' }, want: { price: 26.67, currency: 'USD', fxRate: 3.75 } },
];
// import: a phone's whole job (lib/lan-rest.js orderImport), already in its `currency` at its `fxRate`.
const imported = [
  { why: 'the phone had no rate and kept riyals: they stay riyals', send: { price: 100, currency: 'SAR', clientId: 'US' }, want: { price: 100, currency: 'SAR', fxRate: null, shippingCost: 0 } },
  { why: 'in dollars at the phone\'s own rate, none here', settings: noRates, send: { price: 26.67, currency: 'USD', fxRate: 3.75, clientId: 'US' }, want: { price: 26.67, currency: 'USD', fxRate: 3.75, shippingCost: 0 } },
  { why: 'in dollars at the phone\'s rate, another rate here: the job keeps its own', send: { price: 26.67, currency: 'USD', fxRate: 3.7, clientId: 'US', shippingCost: 10 }, want: { price: 26.67, currency: 'USD', fxRate: 3.7, shippingCost: 10 } },
  { why: 'its customer isn\'t in this book: still dollars', send: { price: 26.67, currency: 'USD', fxRate: 3.75 }, want: { price: 26.67, currency: 'USD', fxRate: 3.75, shippingCost: 0 } },
  { why: 'in dollars without a rate, none here either', settings: noRates, send: { price: 26.67, currency: 'USD', clientId: 'US' }, want: { price: 26.67, currency: 'USD', fxRate: null, shippingCost: 0 } },
  { why: 'says no currency: the shop\'s, converted for the customer', send: { price: 100, clientId: 'US' }, want: { price: 26.67, currency: 'USD', fxRate: 3.75, shippingCost: 0 } },
  { why: 'an ordinary job: unchanged', send: { price: 100, clientId: 'SA', shippingCost: 10 }, want: { price: 100, currency: null, fxRate: null, shippingCost: 10 } },
  { why: 'not a currency: read as the shop\'s, never refused', send: { price: 100, currency: 'riyal' }, want: { price: 100, currency: null, fxRate: null, shippingCost: 0 } },
];
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'typed-price-vectors.json'),
  JSON.stringify({ note: 'Written by scripts/write-typed-price-vectors.js. Do not edit by hand.', settings, clients, create, import: imported }, null, 1) + '\n');
