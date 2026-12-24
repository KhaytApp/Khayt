'use strict';
// Writes test/fixtures/product-price-kept-vectors.json: whether a product's typed price is still the whole
// job's (lib/product-price.js stillProducts). For the Mac's port. Run: node scripts/write-product-price-kept-vectors.js
const fs = require('fs');
const path = require('path');
const { stillProducts } = require('../lib/product-price.js');
const A = { id: 'a', qty: 1 }, B = { id: 'b', qty: 2 };
const CASES = [
  ['nothing changed', [A, B], [A, B]],
  ['another order', [A, B], [B, A]],
  ['a part added by hand', [A], [A, { id: 'x', qty: 1 }]],
  ['a part added that has no id', [A], [A, { qty: 1 }]],
  ['one made ten times', [A], [{ id: 'a', qty: 10 }]],
  ['fewer of one', [A, B], [A, { id: 'b', qty: 1 }]],
  ['one taken out', [A, B], [A]],
  ['all taken out', [A], []],
  ['another part in its place', [A], [{ id: 'x', qty: 1 }]],
  ['no quantity is one', [{ id: 'a' }], [A]],
  ['a quantity typed as text', [B], [{ id: 'b', qty: '2' }]],
  ['the product had no parts', [], []],
  ['the same id twice', [A], [A, A]],
];
fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/product-price-kept-vectors.json'), JSON.stringify({
  about: 'lib/product-price.js stillProducts(taken, parts): `taken` is what the products put into the cart, `parts` what is in it now (a part being edited counts as it was). want false: the calculated price takes over and the line says why (calc.price_product_ended). Written by scripts/write-product-price-kept-vectors.js; do not edit by hand.',
  cases: CASES.map(([why, taken, parts]) => ({ why, taken, parts, want: stillProducts(taken, parts) })) }, null, 1) + '\n');
