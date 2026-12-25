'use strict';
/**
 * "PLA Black ⚠": up to 4.17.2 the calculator saved its spool list's low-stock sign with a part's material, and invoices
 * printed it. Nothing shows, prints or sends it any more, and new parts are saved without it. The record itself stays.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { shownMaterial } = require('../lib/invoice-document.js');
const V = require('./fixtures/material-words-vectors.json');
const { run } = require('../scripts/write-material-words-vectors.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the shared cases', () => {
  assert.ok(V.shown.length >= 14);
  for (const c of V.shown) assert.equal(shownMaterial(c.material), c.want, c.why);
});

test('the REST list, an app connected to the shop and the CSV don\'t carry the sign', () => {
  assert.deepEqual(run.list(V.job), 'PLA Black, PETG');
  assert.deepEqual(run.connected(V.job), 'PLA Black, PETG');
  assert.ok(!JSON.stringify(run.csv(V.job)).includes('\u26a0'));
  assert.ok(JSON.stringify(V.job).includes('\u26a0'), 'the record keeps what it has');
});

test('the calculator saves the spool\'s own name, not the text of its list', () => {
  const b = read('renderer/build.js');
  assert.match(b, /material: +opt\?\.dataset\?\.material \?\?/);
  assert.match(b, /data-material="\$\{escapeHtml\(item\.material \|\| ''\)\}"/);
});

test('every document and page asks for the shown form', () => {
  for (const f of ['lib/invoice-document.js', 'lib/shop-documents.js', 'lib/lan-order-page.js', 'lib/lan-quote-page.js', 'lib/quote-pay-link.js', 'lib/report-records.js', 'renderer/labels.js', 'renderer/job-sheet.js']) {
    const bare = read(f).split('\n').filter((l) => /\b(p|part|o|order|log)\??\.material\b/.test(l) && !/shownMaterial|\/\/|\* /.test(l));
    assert.deepEqual(bare, [], f);
  }
});

test('the window\'s own shortcut (renderer/util.js) asks the same rule, as the page and as Node load it', () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '../renderer/util.js'), 'utf8');
  const page = vm.createContext({ console });
  page.window = page;
  page.KhaytInvoiceDocument = require('../lib/invoice-document.js');
  vm.runInContext(src, page);
  for (const shown of [page.shownMaterial, require('../renderer/util.js').shownMaterial]) {
    assert.equal(shown('PLA Black \u26a0'), 'PLA Black');
    assert.equal(shown('PETG'), 'PETG');
    assert.equal(shown(undefined), undefined);
  }
});
