#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for #3108 phase 1: a correction of the Record payment sheet's kept money (`manual:`
 * overpaid receipts) is a DATED REVERSAL, never a removal (lib/order-payment.js reverseReceipt):
 *   cleared     Clear payment ("never received")
 *   taken_back  the sheet lowered to what is owed or below
 *   shrunk      the kept money shrinks after a price raise (it now pays the raised price)
 * The receipt stays (its `amount` lowered to what is still kept, `gross` what it first received) and
 * `order.overpaid.reversals` gains `{ key, at, amount, of, why }` on the correction day. The journal
 * (lib/journal-rows.js) and cash flow (lib/cash-flow.js) book the receipt at `gross` on its own day and
 * the reversal on its day, so an exported period is never restated.
 *
 * Every story starts from the same job: SAR, price 1000, no tax, finished 2026-11-05, and the sheet saves
 * 1150 on 2026-11-05 with "keep the rest" (paid 1000, 150 kept as owed back). The generator asserts, for
 * every story: the journal balances; the rows dated in November are exactly the rows before the
 * correction (nothing restated); and what is owed back is what the story says. `doubleShrink`: two equal
 * cuts of one receipt on one day are two reversals (the key holds the amount before each cut).
 * `keyReusedAfterClear`: a key a reversed receipt holds keeps nothing again; the save is refused whole.
 *
 *   node scripts/write-overpaid-reversal-vectors.js          write test/fixtures/overpaid-reversal-vectors.json
 *   node scripts/write-overpaid-reversal-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/business-scope.js');
require('../lib/order-money.js');
const P = require('../lib/order-payment.js');
const { journalRowsFor } = require('../lib/journal-rows.js');
const { cashFlow } = require('../lib/cash-flow.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'overpaid-reversal-vectors.json');
const settings = { currency: 'SAR' };

function start() {
  const job = { id: 'J', price: 1000, status: 'completed', date: '2026-11-05', paidGross: true, paidAmount: 0, paymentStatus: 'unpaid' };
  const book = [job];
  const r = P.recordPayment(job, { amount: 1150, method: 'cash', paidAt: '2026-11-05', key: 'manual:s1:1150' },
    { today: '2026-11-05', settings, clients: [], orders: book, refuseOverCap: true, overpaidWrites: true, keepExcessAsOwedBack: true });
  if (r.refused || job.paidAmount !== 1000 || P.owedBackOf(job, book, { settings }) !== 150) throw new Error('start: ' + JSON.stringify(r));
  return { job, book };
}

const ctxAt = (book, today) => ({ today, settings, clients: [], orders: book, refuseOverCap: true, overpaidWrites: true });
const journal = (job, book) => journalRowsFor(job, { orders: book, settings, clients: [], currency: 'SAR', today: '2026-12-31' })
  .map((r) => ({ date: r[0], kind: r[2], account: r[4], debit: +r[5] || 0, credit: +r[6] || 0 }))
  .filter((r) => r.kind === 'Overpaid' || r.kind === 'Refund');
const flow = (job) => cashFlow({ orders: [job], expenses: [], endMonth: '2026-12', months: 2, settings },
  { revenueOf: (o) => +o.price, countsForBusiness: () => true }).rows.map((m) => ({ month: m.month, collected: m.collected, paidOut: m.paidOut }));

const STORIES = [
  { name: 'taken_back: the sheet lowered to 1000 on 2026-12-08; the 150 is reversed in December, November keeps its receipt',
    act: (job, book) => P.recordPayment(job, { amount: 1000, method: 'cash', paidAt: '2026-11-05', key: 'manual:s2:1000' }, ctxAt(book, '2026-12-08')),
    owedBack: 0, why: 'taken_back' },
  { name: 'cleared: Clear payment on 2026-12-08; the 150 is reversed in December (the payment itself is phase 2)',
    act: (job, book) => P.clearPayment(job, { today: '2026-12-08', settings, clients: [], orders: book }),
    owedBack: 0, why: 'cleared' },
  { name: 'shrunk: price raised to 1100, the sheet saves 1150 on 2026-12-08; 100 of the 150 now pays the raise, 50 stays owed back',
    act: (job, book) => { job.price = 1100; return P.recordPayment(job, { amount: 1150, method: 'cash', paidAt: '2026-12-08', key: 'manual:s3:1150' }, ctxAt(book, '2026-12-08')); },
    owedBack: 50, why: 'shrunk' },
  { name: 'the same reversal written twice (two devices, one correction) counts once',
    act: (job, book) => {
      const r = P.recordPayment(job, { amount: 1000, method: 'cash', paidAt: '2026-11-05', key: 'manual:s2:1000' }, ctxAt(book, '2026-12-08'));
      job.overpaid.reversals = job.overpaid.reversals.concat(job.overpaid.reversals.map((x) => Object.assign({}, x)));
      return r;
    },
    owedBack: 0, why: 'taken_back' },
];

function run(s) {
  const { job, book } = start();
  const beforeRows = journal(job, book);
  const beforeNov = JSON.stringify(beforeRows.filter((r) => r.date <= '2026-11-30'));
  if (!beforeRows.some((r) => r.kind === 'Overpaid' && r.date === '2026-11-05')) throw new Error(s.name + ': the November receipt is not in the journal');
  const res = s.act(job, book) || {};
  if (res.refused) throw new Error(s.name + ': refused ' + res.refused);
  const rows = journal(job, book);
  const nov = JSON.stringify(rows.filter((r) => r.date <= '2026-11-30'));
  if (nov !== beforeNov) throw new Error(s.name + ': November was restated: ' + nov + ' vs ' + beforeNov);
  const all = journalRowsFor(job, { orders: book, settings, clients: [], currency: 'SAR', today: '2026-12-31' });
  const dr = all.reduce((t, r) => t + (+r[5] || 0), 0);
  const cr = all.reduce((t, r) => t + (+r[6] || 0), 0);
  if (!(dr > 0)) throw new Error(s.name + ': no journal rows read');
  if (Math.abs(dr - cr) > 0.005) throw new Error(s.name + ': journal does not balance ' + dr + ' / ' + cr);
  const owedBack = P.owedBackOf(job, book, { settings });
  if (owedBack !== s.owedBack) throw new Error(s.name + ': owed back ' + owedBack);
  const revs = P.overpaidReversals(job);
  if (revs.length !== 1 || revs[0].why !== s.why || revs[0].at !== '2026-12-08') throw new Error(s.name + ': reversals ' + JSON.stringify(revs));
  // The job's payment log and paid day travel with the story (#3181: cash flow reads the log), so
  // another app rebuilds exactly the job these months were read from.
  return { name: s.name, paidAfter: job.paidAmount, paidAt: job.paidAt === undefined ? null : job.paidAt,
    paymentLog: job.paymentLog === undefined ? null : job.paymentLog,
    overpaid: job.overpaid, owedBack, reversals: revs, journalOverpaidRows: rows, cashFlow: flow(job) };
}

// #3171 review 1: two EQUAL corrections of one receipt on one day are two reversals (the key holds the
// receipt's amount before each cut), and the journal agrees with what is kept.
function doubleShrink() {
  const { job, book } = start();
  for (const price of [1020, 1040]) {
    job.price = price;
    const r = P.recordPayment(job, { amount: 1150, method: 'cash', paidAt: '2026-12-08', key: 'manual:s' + price + ':1150' }, ctxAt(book, '2026-12-08'));
    if (r.refused) throw new Error('doubleShrink: ' + r.refused);
  }
  const revs = P.overpaidReversals(job);
  const all = journalRowsFor(job, { orders: book, settings, clients: [], currency: 'SAR', today: '2026-12-31' });
  const bal = (acct) => Math.round(all.filter((x) => x[4] === acct).reduce((s, x) => s + (+x[5] || 0) - (+x[6] || 0), 0) * 100) / 100;
  const owedBack = P.owedBackOf(job, book, { settings });
  if (revs.length !== 2 || owedBack !== 110 || -bal('Customer Credit') !== owedBack || bal('Cash / Bank') !== 1150) {
    throw new Error('doubleShrink: ' + JSON.stringify({ revs, owedBack, cc: bal('Customer Credit'), cash: bal('Cash / Bank') }));
  }
  return { name: 'price raised +20 twice on 2026-12-08, the sheet re-saved at 1150 each time: two reversals of 20; Customer Credit 110 = owed back; Cash 1150',
    paidAfter: job.paidAmount, owedBack, reversals: revs, customerCredit: -bal('Customer Credit'), cash: bal('Cash / Bank') };
}

// #3171 review 2: a sheet key whose receipt was fully reversed (Clear payment) cannot keep money again:
// the whole save is refused, nothing written (never paid without the money it means to keep).
function keyReusedAfterClear() {
  const { job, book } = start();
  P.clearPayment(job, { today: '2026-12-08', settings, clients: [], orders: book });
  const before = JSON.stringify(job);
  const r = P.recordPayment(job, { amount: 1150, method: 'cash', paidAt: '2026-12-09', key: 'manual:s1:1150' },
    Object.assign(ctxAt(book, '2026-12-09'), { keepExcessAsOwedBack: true }));
  if (r.refused !== 'key_reused' || JSON.stringify(job) !== before) throw new Error('keyReusedAfterClear: ' + JSON.stringify(r));
  return { name: 'cleared on 2026-12-08, then the SAME sheet key saved again at 1150 with keep-the-rest: refused key_reused, nothing written',
    refused: r.refused, unchanged: true, paidAfter: job.paidAmount, owedBack: P.owedBackOf(job, book, { settings }) };
}

function legacy() {
  // An older book: the take-back removed the receipt (spliced), with no gross and no reversal. It stays
  // as it is: nothing to book, and the reading is the one main gave.
  const job = { id: 'L', price: 1000, status: 'completed', date: '2026-11-05', paidGross: true, paidAmount: 1000, paidAt: '2026-11-05', paymentStatus: 'paid' };
  return { name: 'an older book whose receipt was removed before this stays as it is', overpaid: null, owedBack: P.owedBackOf(job, [job], { settings }),
    journalOverpaidRows: journal(job, [job]), cashFlow: flow(job) };
}

function build() {
  return {
    about: 'lib/order-payment.js corrections of the sheet\'s kept money as dated reversals (#3108 phase 1): `why` cleared | taken_back | shrunk; each story starts from SAR price 1000 saved at 1150 with keep-the-rest on 2026-11-05 (paid 1000, 150 owed back), corrects on 2026-12-08, and gives the job\'s `overpaid` after, owedBack, the reversals that count (one per key), the journal\'s Overpaid/Refund rows (lib/journal-rows.js) and cash flow for 2026-11..12 (lib/cash-flow.js). The receipt keeps its day and its `gross`; `amount` is what is still kept. November is never restated. Journal: cleared/taken_back Dr Customer Credit / Cr Cash; shrunk the same rows, because the job\'s payment row already books the raised price as cash on Accounts Receivable (net: Customer Credit to AR, no cash). Cash flow: cleared/taken_back are paidOut in December; shrunk comes off December\'s collected. Written by scripts/write-overpaid-reversal-vectors.js.',
    stories: STORIES.map(run),
    doubleShrink: doubleShrink(),
    keyReusedAfterClear: keyReusedAfterClear(),
    legacy: legacy(),
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('test/fixtures/overpaid-reversal-vectors.json is not what the rule says: run node scripts/write-overpaid-reversal-vectors.js'); process.exit(1); }
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote test/fixtures/overpaid-reversal-vectors.json');
}
