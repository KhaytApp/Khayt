'use strict';
/** An approval belongs to the price the customer saw; nothing asks for money before a price is set. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const O = require('../lib/portal-owner.js');
require('../lib/part-from-print-file.js');
require('../lib/currencies.js');
require('../lib/tax.js');
require('../lib/order-money.js');
const R = require('../lib/payment-reminder.js');
const A = require('../lib/ai-reply.js');
const clone = (v) => JSON.parse(JSON.stringify(v));
const { token, cases } = require('./fixtures/portal-response-vectors.json');

for (const c of cases) {
  test('portal answer: ' + c.name, () => {
    const got = clone(O.responseFor([c.item], token, c.order, c.ctx));
    assert.deepEqual(got, c.want);
    assert.deepEqual(clone(O.responseLine(got)), c.line);
  });
}

test('a job whose price is still to be set gets no reminder, whatever it owes', () => {
  const job = { status: 'completed', price: 50, priceToSet: true, parts: [{ name: 'Lid', qty: 1 }] };
  assert.equal(R.isReminderEligible(job, 50), false);
  delete job.priceToSet;
  assert.equal(R.isReminderEligible(job, 50), true);
  const inv = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'invoicing.js'), 'utf8');
  const at = inv.indexOf('async function sendPaymentReminder(');
  const body = inv.slice(at, inv.indexOf('\n}\n', at));
  const guard = body.indexOf('refuseWithoutPrice(order)');
  assert.ok(guard > 0 && guard < body.indexOf('reminderMessage('), 'refused before anything is written');
});

test('an AI reply is told there is no price yet, never an amount', () => {
  const job = { id: 'J', price: 0, paidAmount: 0, priceToSet: true, parts: [{ name: 'Lid', qty: 1 }] };
  const asked = A.buildReplyRequest({ order: job, currency: 'SAR', intent: 'payment_reminder' });
  assert.match(asked, /Price: not set yet/);
  assert.doesNotMatch(asked, /Amount:|Outstanding balance:|SAR/);
  // A typed 0 is a price.
  assert.match(A.buildReplyRequest({ order: { id: 'J', price: 0 }, currency: 'SAR' }), /Amount: 0 SAR/);
});

// ── The automatic look, with the real applyPortalResponse, against a cloud that marks an approval stale. ──
const PR = require('../lib/portal-refresh.js');
const vm = require('node:vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

/** One published quote, approved at `approvedAt` SAR, and a cloud holding the page at `page` SAR. */
async function look(job, { page, publish, times = 1 }) {
  const W = require('../renderer/portal-watch.js');
  const inte = read('renderer/integrations.js');
  const at = inte.indexOf('function applyPortalResponse(');
  const g = globalThis;
  const names = ['window', 'settings', 'printLog', 'operatorCan', 'republishPortalIfPublished', 'applyPortalResponse', 'KhaytPortalRefresh', 'KhaytPortalOwner', 'updateStatus', 'saveAll', 'toast', 't', 'clients', 'localDateStr', 'noteHeldApproval', 'heldApprovalLine', 'heldApprovalsOf', 'renderDashboard', 'shopField'];
  const saved = names.map((n) => [n, Object.getOwnPropertyDescriptor(g, n)]);
  const order = { id: 'J', status: 'quote', price: 100, cloudPublished: true, trackingToken: 'T', ...job };
  const cloud = { price: page };
  let drawn = 0;
  try {
    Object.assign(g, { settings: { cloud: { enabled: true, shopId: 's' } }, printLog: [order], operatorCan: () => true, saveAll() {}, toast() {}, t: (k) => k,
      clients: [], localDateStr: () => '2030-01-01', renderDashboard() { drawn++; },
      shopField: (f) => (f === 'biz' ? 'Najd Prints' : ''),
      KhaytPortalRefresh: PR, KhaytPortalOwner: O, updateStatus: (id, st) => { order.status = st; } });
    g.window = { hubAPI: { cloudPublishedList: async () => ({ ok: true,
      items: [{ token: 'T', action: { type: 'approve', ...(job.priceSeen ? { priceSeen: job.priceSeen } : {}) }, actionStale: cloud.price > job.approvedAt }] }) } };
    g.applyPortalResponse = vm.runInThisContext('(' + inte.slice(at, inte.indexOf('\n}\n', at) + 2) + ')');
    const from = inte.indexOf('const _heldApprovals');
    vm.runInThisContext('(() => {' + inte.slice(from, inte.indexOf('/**\n * Record a deposit', from)) + ';Object.assign(globalThis, { noteHeldApproval, heldApprovalLine, heldApprovalsOf }); })()');
    g.republishPortalIfPublished = async () => {
      const ok = publish(order);
      const fields = ok ? PR.republishSettled() : PR.republishFailed(order, { status: undefined, now: g.lookNow });
      for (const [k, v] of Object.entries(fields)) { if (v === undefined) delete order[k]; else order[k] = v; }
      if (ok) cloud.price = order.price;
      return ok ? 'published' : 'failed';
    };
    const seen = [];
    for (let i = 0; i < times; i++) {
      g.lookNow = Date.parse('2030-01-01T00:00:00Z') + look.n++ * 2 * 60 * 60 * 1000;
      await W.checkPortalNow({ force: true, now: g.lookNow });
      seen.push(order.status);
    }
    return { order, seen, line: g.heldApprovalLine(order), listed: g.heldApprovalsOf([order]).length, drawn };
  } finally {
    delete g.lookNow;
    for (const [n, d] of saved) { if (d) Object.defineProperty(g, n, d); else delete g[n]; }
  }
}
look.n = 0;

test('the page catches up, and an approval at the current price moves the job on by itself', async () => {
  // Approved at 150, and the job is at 150; only the page's last update had not gone through.
  let fails = 2;
  const { order, seen } = await look({ price: 150, approvedAt: 150, portalRepublishOwed: true, portalRepublishNextAt: 1 },
    { page: 150, publish: () => fails-- <= 0, times: 3 });
  assert.deepEqual(seen, ['quote', 'quote', 'pending'], 'the first look after it went through, without a restart');
  assert.ok(!('portalRepublishOwed' in order));
});

test('the page catches up at a higher price than was approved: the job stays a quote', async () => {
  const { seen } = await look({ price: 150, approvedAt: 100, portalRepublishOwed: true, portalRepublishNextAt: 1 },
    { page: 100, publish: () => true, times: 2 });
  assert.deepEqual(seen, ['quote', 'quote']);
});

test('a shop that was offline and changed nothing: the approval counts at the first look', async () => {
  const { seen } = await look({ approvedAt: 100 }, { page: 100, publish: () => assert.fail('nothing to publish') });
  assert.deepEqual(seen, ['pending']);
});

test('a held approval is said on the job and in Today, and gone once it moves on', async () => {
  const seenAt = { amount: '100.00', currency: 'SAR', code: 'SAR' };
  // The new price is on its way to the page: no mark on the job yet.
  const held = await look({ price: 150, currency: 'SAR', approvedAt: 100, priceSeen: seenAt }, { page: 100, publish: () => assert.fail('nothing owed'), times: 2 });
  assert.deepEqual(held.seen, ['quote', 'quote']);
  assert.equal(held.line, 'cloud.portal_approved_behind');
  assert.equal(held.listed, 1);
  assert.equal(held.drawn, 1, 'redrawn when it changes, not on every look');
  const moved = await look({ price: 100, currency: 'SAR', approvedAt: 100, priceSeen: seenAt }, { page: 100, publish: () => false });
  assert.deepEqual([moved.seen, moved.line, moved.listed], [['pending'], '', 0]);
  const { selectAttention } = require('../lib/attention.js');
  const [it] = selectAttention({ heldApprovals: [{ order: { id: 'J', project: 'Sign' }, line: 'waits' }] }).items;
  assert.deepEqual([it.kind, it.id, it.name, it.line], ['approval_held', 'J', 'Sign', 'waits']);
  assert.equal((read('renderer/dashboard.js').match(/heldApprovals: /g) || []).length, 2);
  assert.match(read('renderer/dashboard.js'), /a\.kind === 'approval_held'/);
  assert.match(read('renderer/themes/workbench/screens.js'), /a\.kind === 'approval_held'/);
  assert.match(read('renderer/job-page.js'), /heldApprovalLine\(o\)/);
});

test('a page the cloud refused for good holds the approval, and is said on the dashboard, in Today and on the job', async () => {
  const { order, seen } = await look({ price: 150, approvedAt: 100, portalRepublishGaveUp: true }, { page: 100, publish: () => false, times: 2 });
  assert.deepEqual(seen, ['quote', 'quote']);
  assert.deepEqual(clone(PR.pagesNotUpdated([order])).map((o) => o.id), ['J']);
  assert.equal((read('renderer/dashboard.js').match(/KhaytPortalRefresh\.pagesNotUpdated\(/g) || []).length, 2);
  assert.match(read('renderer/themes/workbench/screens.js'), /KhaytPortalRefresh\.pagesNotUpdated\(log\)/);
  assert.match(read('renderer/job-page.js'), /o\.portalRepublishGaveUp === true \? html`[^`]*jp\.portal_not_updated/);
  // Published by hand, it moves on by itself again.
  for (const [k, v] of Object.entries(PR.republishSettled())) if (v === undefined) delete order[k];
  assert.equal(O.responseFor([{ token: 'T', action: { type: 'approve' } }], 'T', order).advance, true);
});

test('the currency code is an addition: every other byte of the page is as before', () => {
  const settings = { currency: 'SAR', cloud: { enabled: true, shopId: 's' } };
  const ctx = { settings, clients: [], shopName: 'S', now: Date.parse('2026-12-24T12:00:00Z') };
  for (const [currency, symbol, amount] of [['SAR', null, '1234.50'], ['USD', '$', '1234.50'], ['KWD', null, '1234.500']]) {
    const p = PR.requestFor({ id: 'J', status: 'quote', price: 1234.5, currency, cloudPublished: true, trackingToken: 'T', parts: [] }, ctx).payload;
    const table = globalThis.KhaytCurrencies.CURRENCIES;
    assert.equal(p.currency, symbol || table[currency].symbol, 'the symbol, untouched');
    assert.equal(p.currencyCode, currency);
    assert.equal(p.amount, amount);
  }
});
