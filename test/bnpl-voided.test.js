'use strict';
/**
 * No pay-later link for a voided or fully credited invoice (Dev Hub, Dec 4: parity with the Mac,
 * Shop+Bnpl.swift, which hides the button and refuses the link). The desktop's board card offered
 * the button on any job; the link itself was already refused for owing nothing, but as
 * "nothing owed", and only after the dialog opened.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('../lib/order-money.js');
const B = require('../lib/bnpl-requests.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const job = (over) => Object.assign({ id: 'J1', status: 'completed', price: 300, currency: 'SAR', paidAmount: 0 }, over || {});

test('checkoutArgs refuses a voided or fully credited invoice as voided, for both providers', () => {
  const ctx = { settings: { currency: 'SAR' }, clients: [], orders: [] };
  for (const provider of ['tabby', 'tamara']) {
    assert.equal(B.checkoutArgs(job({ voidedAt: '2026-12-01' }), provider, ctx).refused, 'voided');
    assert.equal(B.checkoutArgs(job({ creditedAt: '2026-12-01' }), provider, ctx).refused, 'voided');
    const ok = B.checkoutArgs(job(), provider, ctx);
    assert.equal(ok.refused, undefined, 'an open job still gets its link');
  }
});

test('the board hides the button on a voided or credited job; the dialog refuses before any provider (Stripe too)', () => {
  assert.match(read('renderer/kanban.js'), /const bnplBtn = \(biz && !log\.voidedAt && !log\.creditedAt && /);
  const ig = read('renderer/integrations.js');
  const fn = ig.slice(ig.indexOf('async function openBnplModal'), ig.indexOf('async function openBnplModal') + 2500);
  assert.match(fn, /if \(order\.voidedAt \|\| order\.creditedAt\) \{ toast\(t\('inv\.already_voided'\), 'warning'\); return; \}/);
  assert.ok(fn.indexOf('order.voidedAt || order.creditedAt') < fn.indexOf('checkoutArgs'), 'before any link is built');
});
