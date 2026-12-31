'use strict';
/** The store's "In stock" box: a count that can't be read is refused, never quietly left out (lib/storefront-catalog.js stockCount). */
const { test } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { stockCount } = require('../lib/storefront-catalog.js');
const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/stock-count-vectors.json'), 'utf8')).cases;

test('every shared case', () => {
  assert.ok(cases.length >= 14);
  for (const c of cases) assert.deepEqual(stockCount(c.text, c.bad), c.expect, c.name);
});

test('the dialog asks before it saves, and says which piece', () => {
  const src = fs.readFileSync(path.join(__dirname, '../renderer/settings.js'), 'utf8');
  const at = src.indexOf("querySelector('#storePublish')?.addEventListener('click'"), body = src.slice(at, src.indexOf('SC.review(', at));
  assert.ok(at > 0);
  assert.ok(body.indexOf('.refused') > 0 && body.indexOf('.refused') < body.indexOf('captureConfig();'), 'looked at before anything is saved');
  assert.match(body, /store\.stock_whole[\s\S]*?return;/);
});
