'use strict';
// #3124: an UNSTAMPED job a filed VAT period holds is corrected from the filed snapshot, not today's tax.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
require('../lib/tax.js'); require('../lib/order-money.js'); require('../lib/business-scope.js');
const P = require('../lib/pnl-report.js');
const V = require('./fixtures/vat-unstamped-snapshot-vectors.json');

test('the vectors are what the rule writes', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-vat-unstamped-snapshot-vectors.js'), '--check'], { stdio: 'pipe' });
});

for (const s of V.stories) {
  test(`vectors: ${s.name}`, () => {
    assert.deepEqual(P.vatCorrections(s.orders, { settings: s.settings, now: new Date(s.now) }), s.rows);
  });
}

test('the issue\'s case: a filed, untouched 115 job after 15% -> 20% carries NO adjustment; its hold row is said revalued', () => {
  const s = V.stories[0];
  assert.equal(s.rows.filter((r) => r.kind === 'adjustment').length, 0);
  assert.deepEqual(s.rows.map((r) => r.reason), ['revalued']);
});

test('a STAMPED job keeps reading its stamp: snapshot path is only for unstamped jobs', () => {
  const D = require('../lib/invoice-document.js');
  const job = { id: 'INV-1', price: 115, status: 'completed', date: '2026-08-10' };
  D.stampInvoiceTax(job, { enableVat: true, vatRate: 15, vat: '300000000000003', bizEn: 'X', currency: 'SAR' });
  const settings = { currency: 'SAR', vatFilingFrequency: 'quarterly', tax: { name: 'VAT', mode: 'inclusive', rates: [{ id: 'v', percent: 20 }] },
    vatFiledPeriods: [{ period: '2026-Q3', orders: { 'INV-1': [15, 100, 115, 'SAR', 0] }, filedAt: '2026-10-03T10:00:00Z' }] };
  assert.deepEqual(P.vatCorrections([job], { settings, now: new Date('2026-12-08T10:00:00Z') }), []);
});
