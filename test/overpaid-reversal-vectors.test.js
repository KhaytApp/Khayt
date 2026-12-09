'use strict';
// #3108 phase 1: corrections of the sheet's kept money are dated reversals; the vectors the Mac replays.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
require('../lib/currencies.js'); require('../lib/order-money.js');
const P = require('../lib/order-payment.js');
const V = require('./fixtures/overpaid-reversal-vectors.json');

test('the vectors are what the rule writes (and every story keeps November as it was exported)', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-overpaid-reversal-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('a reversed receipt is read as before by every reader of what is kept: amount is what is still kept', () => {
  for (const s of V.stories) {
    const job = { id: 'J', price: 1000, overpaid: s.overpaid };
    const kept = P.overpaidReceipts(job).reduce((t, r) => t + r.amount, 0);
    assert.equal(kept, s.owedBack, s.name);
    // The released Mac and iPhone skip a receipt at 0 and sum `amount`: the same figure.
    const asOldReaders = (s.overpaid.receipts || []).filter((r) => r.amount > 0).reduce((t, r) => t + r.amount, 0);
    assert.equal(asOldReaders, s.owedBack, s.name + ' (an older reader)');
    for (const r of s.overpaid.receipts) assert.equal(r.gross, 150, 'gross is what it first received');
  }
});

test('clearPayment and the sheet date the reversal on the correction day they are given', () => {
  const job = { id: 'J', price: 1000, status: 'completed', date: '2026-11-05', paidGross: true, paidAmount: 1000, paidAt: '2026-11-05',
    overpaid: { receipts: [{ key: 'manual:x', at: '2026-11-05', amount: 150, method: 'cash' }], refunds: [] } };
  const out = P.clearPayment(job, { today: '2026-12-20', settings: { currency: 'SAR' }, clients: [], orders: [job] });
  assert.ok(!out.refused);
  assert.deepEqual(P.overpaidReversals(job).map((r) => [r.why, r.at, r.amount, r.of]), [['cleared', '2026-12-20', 150, 'manual:x']]);
  assert.equal(job.overpaid.receipts[0].at, '2026-11-05', 'the receipt keeps its own day');
});
