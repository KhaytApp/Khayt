#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for #3123: the dashboard's KPI revenue (lib/kpi-rows.js kpiRows) and the top lists
 * (lib/top-lists.js topClients) take the tax out of each job with THAT JOB's tax: the tax its invoice
 * was issued with (`invoiceTax`, lib/tax.js profileForOrder), and today's settings only for a job
 * with no stamp. A rate change never re-nets the jobs before it. The Mac replays these through its
 * bundled modules (mac/KhaytCore/Tests/KhaytCoreTests/IssuedTaxRevenueVectorTests.swift); there is no
 * iPhone replay yet.
 *
 *   node scripts/write-issued-tax-revenue-vectors.js          write test/fixtures/issued-tax-revenue-vectors.json
 *   node scripts/write-issued-tax-revenue-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/order-money.js');
require('../lib/business-scope.js');
require('../lib/content-languages.js');
const Doc = require('../lib/invoice-document.js');
const K = require('../lib/kpi-rows.js');
const L = require('../lib/top-lists.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'issued-tax-revenue-vectors.json');
// The shop's tax as its settings hold it (settings.tax, lib/tax.js profileFromSettings); null is no tax at all.
const shop = (percent, mode) => Object.assign({ currency: 'SAR', vat: '300000000000003', bizEn: 'Synthetic Print Shop', addrEn: 'Riyadh' },
  percent == null ? { enableVat: false, tax: { name: 'VAT', mode: 'inclusive', registration: 'VAT No.', rates: [] } }
    : { enableVat: true, vatRate: percent, tax: { name: 'VAT', mode: mode || 'inclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent }] } });

// `issuedAt`: the shop's tax when the invoice was issued (null: never issued, no stamp). `now`: the shop's tax today.
const CASES = [
  { name: 'issued tax-inclusive at 15% (115 is 100 net), the shop now at 20%: still 100, not 95.83',
    price: 115, issuedAt: shop(15, 'inclusive'), now: shop(20, 'inclusive'), revenue: 100 },
  { name: 'never issued (no stamp), the shop at 20% inclusive: 120 is 100 net by today\'s tax',
    price: 120, issuedAt: null, now: shop(20, 'inclusive'), revenue: 100 },
  { name: 'issued tax-exclusive at 15% (the price IS the net), the shop now at 20% exclusive: 100',
    price: 100, issuedAt: shop(15, 'exclusive'), now: shop(20, 'exclusive'), revenue: 100 },
  { name: 'issued tax-inclusive at 15%, the shop has since switched tax off: still 100 net (the 15 was tax)',
    price: 115, issuedAt: shop(15, 'inclusive'), now: shop(null), revenue: 100 },
  { name: 'issued with no tax, the shop now at 15% inclusive: the whole 115 is revenue',
    price: 115, issuedAt: shop(null), now: shop(15, 'inclusive'), revenue: 115 },
];

function jobFor(c) {
  const job = { id: 'J1', price: c.price, paidAmount: c.price, paidGross: true, status: 'completed', date: '2026-11-10', clientId: 'C1', project: 'Synthetic part' };
  if (c.issuedAt) {
    const stamp = Doc.stampInvoiceTax(job, c.issuedAt);
    if (stamp && !job.invoiceTax) job.invoiceTax = stamp;
    if (!job.invoiceTax) throw new Error(`${c.name}: no stamp was made`);
  }
  return job;
}

function run(c) {
  const job = jobFor(c);
  const r2 = (n) => Math.round(n * 100) / 100;
  const rows = K.kpiRows({ orders: [job], settings: c.now, money: (o) => ({ revenue: +o.price, cost: 0, outstanding: 0 }) });
  const kpi = r2(rows[0].revenue);
  const top = L.topClients([job], { settings: c.now, clients: [{ id: 'C1', name: 'Synthetic customer' }] });
  const topRevenue = r2(top[0].revenue);
  if (kpi !== c.revenue) throw new Error(`${c.name}: KPI revenue ${kpi}, the case is for ${c.revenue}`);
  if (topRevenue !== c.revenue) throw new Error(`${c.name}: top-list revenue ${topRevenue}, the case is for ${c.revenue}`);
  return { job, kpiRevenue: kpi, topRevenue };
}

function build() {
  return {
    about: 'lib/kpi-rows.js kpiRows (each row\'s `revenue`, the host\'s money(o).revenue being the job\'s price) and lib/top-lists.js topClients (the client\'s `revenue`), #3123: net of each job\'s OWN tax, its invoice stamp `invoiceTax` (lib/tax.js profileForOrder) when it has one, else `now` (the shop\'s settings today). `job` is the job as stored, its stamp made by lib/invoice-document.js stampInvoiceTax with the settings it was issued under. Written by scripts/write-issued-tax-revenue-vectors.js.',
    vectors: CASES.map((c) => Object.assign({ name: c.name, now: c.now }, run(c))),
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/issued-tax-revenue-vectors.json is not what the rule says: run node scripts/write-issued-tax-revenue-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote', path.relative(path.join(__dirname, '..'), OUT));
}
