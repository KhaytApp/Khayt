'use strict';
/** What a customer reads never carries the low-stock sign an older calculator saved with the material. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { shownMaterial } = require('../lib/invoice-document.js');
const V = require('./fixtures/material-words-vectors.json');

test('the shared cases', () => {
  assert.ok(V.shown.length >= 14);
  for (const c of V.shown) assert.equal(shownMaterial(c.material), c.want, c.why);
});

test('every paper and page a customer gets asks for the shown form', () => {
  for (const f of ['invoice-document', 'shop-documents', 'lan-order-page', 'lan-quote-page', 'quote-pay-link', 'product-specs']) {
    const bare = fs.readFileSync(path.join(__dirname, '..', 'lib', f + '.js'), 'utf8').split('\n')
      .filter((l) => /\b(p|part|o|order)\??\.material\b/.test(l) && !/shownMaterial|\/\/|\* /.test(l));
    assert.deepEqual(bare, [], f);
  }
  const specs = require('../lib/product-specs.js').productSpecs({ parts: [{ material: 'PLA Black  \u26a0' }, { material: 'PLA Black' }] });
  assert.equal(specs.material, 'PLA Black');
});
