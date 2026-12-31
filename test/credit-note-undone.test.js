'use strict';
/* A credit note taken back stays taken back (lib/order-new.js keepUndone, keepNumbers; Dev Hub, Dec 25). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
require('../lib/order-money.js'); require('../lib/tax.js');
const Pay = require('../lib/order-payment.js');
const CF = require('../lib/cash-flow.js');
const N = require('../lib/order-new.js');
const D = require('../lib/record-delete.js');
const J = require('../lib/journal-rows.js');
const V = require('./fixtures/credit-note-undone-vectors.json');
const root = path.join(__dirname, '..');

test('the shared cases are what the rule says', () => {
  execFileSync(process.execPath, [path.join(root, 'scripts', 'write-credit-note-undone-vectors.js'), '--check']);
  assert.deepEqual([V.undo.length, V.merges.length, V.numbers.length], [6, 33, 2]);
});

test('through Khayt Cloud: an older copy with the note does not bring it back, and the undo reaches the other computer', () => {
  const S = require('../lib/sync.js');
  const Inbox = require('../lib/cloud-inbox.js');
  const c = V.merges[0];
  for (const [mine, theirs] of [[c.held, c.incoming], [c.incoming, c.held]]) {
    S.setScope('undone-' + (mine === c.held));
    const local = { printLog: [{ ...mine, rev: 2 }], tombstones: [] };
    S.seedIndex(local);
    Inbox.merge(local, { printLog: [{ ...theirs, rev: 3 }], tombstones: [] }, {});
    assert.deepEqual(local.printLog[0].creditNotes || [], []);
    assert.deepEqual(local.printLog[0].creditNotesUndone.map((u) => u.id), ['cn-1']);
  }
});

test('the money put back to paid: the books say no cash moved and nothing is owed back', () => {
  const c = V.merges.find((m) => m.name === 'the money the note moved to owed back is paid again');
  const o = { ...c.held, ...c.want, date: '2026-12-01', project: 'Lamp' };
  assert.equal(o.paymentLog.reduce((s, e) => s + e.amount, 0), 100);
  const net = {};
  J.journalRowsFor(o, { orders: [o], currency: 'SAR' })
    .forEach((r) => { net[r[4]] = Math.round(((net[r[4]] || 0) + (+r[5] || 0) - (+r[6] || 0)) * 100) / 100; });
  assert.deepEqual([net['Cash / Bank'], net['Customer Credit'] || 0, net['Accounts Receivable'] || 0], [100, 0, 0]);
});

const CTX = { settings: { currency: 'SAR', businessName: 'Shop' }, clients: [], orders: [] };
const whole = (c) => { const o = { ...c[c.stands], ...c.want, date: '2026-12-01', project: 'Lamp' }; for (const k of ['creditedAt', 'paidAtVoid', 'paidAtVoidAt', 'paidAfterVoid', 'paymentLog', 'giftCardRestored', 'giftCardRestoredAt', 'giftCardRestores', 'overpaid', 'paidAt', 'paymentStatus']) if (!(k in c.want)) delete o[k]; return o; };
const LIVE = V.merges.slice(18, 31);
test('live again after a full credit: the job, the journal and the cash flow say the same', () => {
  assert.equal(LIVE.length, 13);
  for (const c of LIVE) {
    const o = whole(c);
    const back = Pay.owedBackOf(o, [o], CTX), owes = Pay.manualCap(o, CTX).owedNow, card = o.giftCardDiscount || 0;
    const net = {};
    J.journalRowsFor(o, { orders: [o], currency: 'SAR' }).forEach((r) => { net[r[4]] = Math.round(((net[r[4]] || 0) + (+r[5] || 0) - (+r[6] || 0)) * 100) / 100; });
    const at = (k) => net[k] || 0;
    assert.deepEqual([at('Accounts Receivable'), at('Customer Credit'), at('Cash / Bank'), at('Gift Card Liability'), at('Revenue')],
      [owes, -back || 0, o.paidAmount + back, card, -100], c.name);
    assert.equal(o.paidAmount + owes + card, 100, c.name);
    assert.equal(Pay.statusOf(o, CTX) === 'paid', owes === 0, c.name);
    assert.equal(o.paymentStatus, Pay.statusOf(o, CTX), c.name);
    for (const k of ['paidAfterVoid', 'giftCardRestored', 'paidAtVoid']) assert.equal(k in o, false, c.name);
  }
});
test('the refund stays recorded: another one is refused, and paying the invoice again works', () => {
  const o = JSON.parse(JSON.stringify(whole(LIVE[0])));
  assert.equal(o.overpaid.refunds.length, 1);
  assert.ok(Pay.recordRefund(o, { amount: 1, at: '2026-12-26', method: 'cash' }, [o], CTX).refused);
  Pay.recordPayment(o, { amount: 100, method: 'cash', paidAt: '2026-12-26' }, { ...CTX, orders: [o], today: '2026-12-26' });
  assert.deepEqual([Pay.statusOf(o, CTX), o.paidAmount, Pay.owedBackOf(o, [o], CTX)], ['paid', 100, 0]);
});
test('through Khayt Cloud, either copy winning: no payment is reported as lost', () => {
  const S = require('../lib/sync.js'), Inbox = require('../lib/cloud-inbox.js');
  for (const [i, c] of LIVE.slice(0, 9).entries()) for (const [mine, theirs] of [[c.held, c.incoming], [c.incoming, c.held]]) {
    S.setScope(`live-${i}-${mine === c.held}`);
    const local = { printLog: [{ ...JSON.parse(JSON.stringify(mine)), rev: 2, updatedAt: '2026-12-25T09:00:00.000Z' }], tombstones: [] };
    S.seedIndex(local);
    const r = Inbox.merge(local, { printLog: [{ ...JSON.parse(JSON.stringify(theirs)), rev: 3, updatedAt: '2026-12-25T10:00:00.000Z' }], tombstones: [] }, {});
    const got = local.printLog[0];
    assert.deepEqual([got.paidAmount, got.giftCardDiscount || 0], [c.want.paidAmount, c.want.giftCardDiscount || 0], c.name);
    const said = S.stillTaken ? S.stillTaken((r && r.conflicts) || [], local.printLog) : (r && r.conflicts) || [];
    assert.deepEqual(said.filter((x) => x.money && x.money.length).map((x) => x.money), [], c.name);
  }
});

test('a job with an undone note is not deleted: its number was used', () => {
  const o = { id: 'J1', status: 'delivered', creditNotesUndone: V.undo[0].want };
  assert.equal(D.canDeleteOrder(o).ok, false);
  assert.equal(N.wasIssued(o, {}), true);
  assert.equal(N.hasProof(o), true);
});

test('the job page lists it as cancelled, without Print or Send, in all nine languages', () => {
  const src = fs.readFileSync(path.join(root, 'renderer', 'job-page.js'), 'utf8');
  const at = src.indexOf('undone.map((n) => html`');
  assert.ok(at > 0);
  const line = src.slice(at, src.indexOf('</div>`)}', at));
  assert.match(line, /jp\.cn_cancelled/);
  assert.doesNotMatch(line, /data-jp=/);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    require(`../renderer/locales/${l}.js`);
    assert.ok(globalThis.KhaytLocales[l]['jp.cn_cancelled'], l);
  }
});
