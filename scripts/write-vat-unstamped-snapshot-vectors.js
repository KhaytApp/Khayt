#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for #3124: an UNSTAMPED job (no `invoiceTax`, issued before stamps) that a FILED VAT
 * period holds is corrected from the period's snapshot (`settings.vatFiledPeriods[].orders`), never
 * from today's tax (lib/pnl-report.js vatCorrections / snapshotNow):
 *   - untouched: NO ADJUSTMENT, even after the shop moves from 15% to 20%. The FILED row that holds the
 *     period to what was filed against today's reading stays (the period's own entry is read in today's
 *     tax: 19.17, held back to the filed 15 by −4.17), now said as `revalued`, not `changed`;
 *   - cancelled, voided or deleted: the filed [vat, sales] reversed outright, also in a shop that has
 *     since deregistered (main reversed nothing there);
 *   - price changed: the ADJUSTMENT is the new price re-split at the snapshot's own rate (vat / sales),
 *     in the mode the snapshot implies (own figure = vat + sales: inclusive; = sales: exclusive), not
 *     today's (main carried +23.33 at 20% for a 115 -> 230 job filed at 15%; the right figure is +15).
 * In every story the filed period still sums to what was filed: its entry plus its FILED rows.
 * The Mac and the iPhone run vatCorrections from the bundled JS; these hold any port to the same rows.
 *
 *   node scripts/write-vat-unstamped-snapshot-vectors.js          write test/fixtures/vat-unstamped-snapshot-vectors.json
 *   node scripts/write-vat-unstamped-snapshot-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
require('../lib/order-money.js');
require('../lib/business-scope.js');
const P = require('../lib/pnl-report.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'vat-unstamped-snapshot-vectors.json');
// 09:00 UTC is the same calendar day from UTC-8 to UTC+14 (CI runs the suite in Pacific/Kiritimati,
// Asia/Riyadh and America/Los_Angeles): every day in these vectors is the shop's local day, so an
// instant near midnight UTC would move a row's day by the runner's zone, never its figures.
const NOW = '2026-12-08T09:00:00.000Z';
const FILED_AT = '2026-10-03T09:00:00Z';
const AT20 = { tax: { name: 'VAT', mode: 'inclusive', rates: [{ id: 'v', label: 'VAT', percent: 20 }] } };
const AT15 = { tax: { name: 'VAT', mode: 'inclusive', rates: [{ id: 'v', label: 'VAT', percent: 15 }] } };
const NONE = { enableVat: false };
const JOB = { id: 'INV-1', price: 115, status: 'completed', date: '2026-08-10' };

const settingsFor = (shopTax, snap) => Object.assign({ currency: 'SAR', vatFilingFrequency: 'quarterly',
  vatFiledPeriods: [{ period: '2026-Q3', orders: { 'INV-1': snap }, filedAt: FILED_AT }] }, shopTax);

const STORIES = [
  { name: '115 tax-inclusive filed at 15% [15, 100], untouched; the shop now charges 20%: the period held, said revalued; NO adjustment',
    shopTax: AT20, snap: [15, 100], orders: [JOB], expect: [['filed', -4.17, 4.17, 'revalued']] },
  { name: 'the same with a full snapshot [15, 100, 115, SAR, 0]: held, revalued, no adjustment',
    shopTax: AT20, snap: [15, 100, 115, 'SAR', 0], orders: [JOB], expect: [['filed', -4.17, 4.17, 'revalued']] },
  { name: 'cancelled after the shop moved to 20%: the filed 15 / 100 reversed outright',
    shopTax: AT20, snap: [15, 100, 115, 'SAR', 0], orders: [Object.assign({}, JOB, { status: 'cancelled', cancelledAt: '2026-11-01' })],
    expect: [['filed', 15, 100, 'cancelled'], ['adjustment', -15, -100, 'cancelled']] },
  { name: 'deleted from the book after the shop moved to 20%: the filed 15 / 100 reversed outright',
    shopTax: AT20, snap: [15, 100, 115, 'SAR', 0], orders: [], expect: [['filed', 15, 100, 'removed'], ['adjustment', -15, -100, 'removed']] },
  { name: 'price 115 -> 230 after the shop moved to 20%: the adjustment re-split at the filed 15% inclusive (230 = 200 + 30: +15 / +100; main +23.33 / +91.67)',
    shopTax: AT20, snap: [15, 100, 115, 'SAR', 0], orders: [Object.assign({}, JOB, { price: 230, updatedAt: '2026-11-02T09:00:00.000Z' })],
    expect: [['filed', -23.33, -91.67, 'changed'], ['adjustment', 15, 100, 'changed']] },
  { name: 'filed tax-exclusive (own 100 = sales), price 100 -> 200, shop now 20% inclusive: the adjustment is 200 + 15% (+15 / +100)',
    shopTax: AT20, snap: [15, 100, 100, 'SAR', 0], orders: [Object.assign({}, JOB, { price: 200, updatedAt: '2026-11-02T09:00:00.000Z' })],
    expect: [['filed', -18.33, -66.67, 'changed'], ['adjustment', 15, 100, 'changed']] },
  { name: 'deregistered shop, job untouched: the period held at what was filed (its entry is 0 today), revalued; no adjustment',
    shopTax: NONE, snap: [15, 100, 115, 'SAR', 0], orders: [JOB], expect: [['filed', 15, 100, 'revalued']] },
  { name: 'deregistered shop, job cancelled: the filed 15 / 100 reversed (main: nothing)',
    shopTax: NONE, snap: [15, 100, 115, 'SAR', 0], orders: [Object.assign({}, JOB, { status: 'cancelled', cancelledAt: '2026-11-01' })],
    expect: [['filed', 15, 100, 'cancelled'], ['adjustment', -15, -100, 'cancelled']] },
  { name: 'deregistered shop, job deleted: the filed 15 / 100 reversed (main: nothing)',
    shopTax: NONE, snap: [15, 100, 115, 'SAR', 0], orders: [], expect: [['filed', 15, 100, 'removed'], ['adjustment', -15, -100, 'removed']] },
  { name: 'no rate change, price 115 -> 230 at 15%: as before (+15 / +100)',
    shopTax: AT15, snap: [15, 100, 115, 'SAR', 0], orders: [Object.assign({}, JOB, { price: 230, updatedAt: '2026-11-02T09:00:00.000Z' })],
    expect: [['filed', -15, -100, 'changed'], ['adjustment', 15, 100, 'changed']] },
];

function build() {
  const stories = STORIES.map((s) => {
    const settings = settingsFor(s.shopTax, s.snap);
    const rows = P.vatCorrections(s.orders, { settings, now: new Date(NOW) });
    const got = rows.map((r) => [r.kind, r.vat, r.sales, r.reason]);
    if (JSON.stringify(got) !== JSON.stringify(s.expect)) throw new Error(s.name + ': ' + JSON.stringify(rows));
    // The filed period still sums to what was filed: its entry today plus its FILED rows.
    const T = global.KhaytTax;
    const o = s.orders[0];
    const entry = o && !(o.status === 'cancelled') && T.profileFromSettings(settings).rates.length
      ? { vat: T.computeTax(o.price, T.profileFromSettings(settings)).taxTotal, sales: T.netOfTax(o.price, T.profileFromSettings(settings)) } : { vat: 0, sales: 0 };
    const held = rows.filter((r) => r.kind === 'filed').reduce((a, r) => ({ vat: a.vat + r.vat, sales: a.sales + r.sales }), entry);
    if (Math.abs(held.vat - s.snap[0]) > 0.011 || Math.abs(held.sales - s.snap[1]) > 0.011) throw new Error(s.name + ': the period is not held at what was filed: ' + JSON.stringify(held));
    return { name: s.name, settings, orders: s.orders, now: NOW, rows };
  });
  return {
    about: 'lib/pnl-report.js vatCorrections(orders, { settings, now }) for an UNSTAMPED job held by a filed VAT period (#3124): corrected from the filed snapshot, never from today\'s tax. Each story gives the book (settings with vatFiledPeriods[].orders snapshot, orders) and the rows it must return in order. Written by scripts/write-vat-unstamped-snapshot-vectors.js.',
    stories,
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/vat-unstamped-snapshot-vectors.json is not what the rule says: run node scripts/write-vat-unstamped-snapshot-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/vat-unstamped-snapshot-vectors.json');
}
