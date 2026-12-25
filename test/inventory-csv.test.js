'use strict';
/** The Inventory page's "Export CSV" (renderer/inventory.js): what is left on a spool is `weight`, and never NaN. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'inventory.js'), 'utf8');
const from = src.indexOf('function exportInventoryCsv()');
const body = src.slice(from, src.indexOf('\n}\n', from) + 2);

test('"Remaining (g)" is the weight left: a normal spool, one corrected on a phone and an empty one', () => {
  let text = '';
  const run = new Function('inventory', 'currencySymbol', 'csvEsc', 'isLowStock', 'downloadBlob', 'Blob', 'localDateStr', body + '; exportInventoryCsv();');
  run([
    { id: 'normal', weight: 640 },
    { id: 'phone', weight: 300, remaining: 500, weightRemaining: 500 },   // corrected to 500 on the phone, printed since
    { id: 'empty', weight: 0, remaining: 250 },
    { id: 'bare' },
  ], () => 'SAR', String, () => false, (b) => { text = b.parts.join(''); }, function (parts) { this.parts = parts; }, () => '2026-12-25');
  const rows = text.replace(/^\uFEFF/, '').split('\r\n').map((l) => l.split(','));
  const at = rows[0].indexOf('Remaining (g)');
  assert.ok(at > 0);
  assert.deepEqual(rows.slice(1).map((r) => [r[0], r[at]]), [['normal', '640'], ['phone', '300'], ['empty', '0'], ['bare', '0']]);
  assert.doesNotMatch(text, /NaN|undefined/);
});
