'use strict';
/** What a Tabby/Tamara link leaves for the shop to do (lib/bnpl-confirm.js linkNotices, Dev Hub Dec 24). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
for (const f of ['tax', 'currencies', 'order-money', 'order-payment', 'bnpl-confirm', 'bnpl-requests', 'attention']) require('../lib/' + f + '.js');
const BC = globalThis.KhaytBnplConfirm;
const V = require('./fixtures/payment-link-notice-vectors.json');
const clone = (v) => JSON.parse(JSON.stringify(v));
const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'renderer', f), 'utf8');
const ctx = { settings: V.settings, clients: [], orders: [], now: V.now };

test('the shared vectors', () => {
  for (const c of V.cases) {
    const j = clone(c.job);
    assert.deepEqual(BC.linkNotices(j, ctx).map(({ link, ...n }) => ({ id: link.id, ...n })), c.want, c.why);
    assert.deepEqual(j, c.job, c.why + ': only read');
  }
  for (const c of V.checks) {
    const l = clone(c.link);
    assert.equal(BC.noteCheck(l, c.answer, V.now), c.changed, c.why);
    assert.deepEqual(l, c.want, c.why);
  }
});

test('taken care of: once, that kind only, no money moves', () => {
  const j = clone(V.cases[0].job);
  assert.equal(BC.takenCare(j, 'L1', 'by_hand').ok, true);
  assert.equal(BC.takenCare(j, 'L1', 'by_hand').repeat, true);
  assert.equal(BC.takenCare(j, 'nope', 'by_hand').repeat, true);
  assert.deepEqual([BC.linkNotices(j, ctx).length, j.paidAmount], [0, 0]);
});

test('from a check to the notice: captured by hand, then closed with that part', async () => {
  const j = { id: 'J', project: 'Lamp', status: 'pending', price: 375, paidAmount: 0, currency: 'SAR', bnplLinks: [{ provider: 'tabby', id: 'pay-12345678', amount: 375, currency: 'SAR', createdAt: new Date().toISOString(), state: 'open' }] };
  const answers = [], toasts = []; let saves = 0;
  const box = { console: { warn() {} }, KhaytBnplConfirm: BC, printLog: [j], settings: { currency: 'SAR', bnpl: { tabby: { enabled: true } } }, clients: [],
    window: { hubAPI: { bnplCheck: async () => answers.shift() } }, toast: (m) => toasts.push(m), t: (k, v) => k + JSON.stringify(v || {}), saveAll: () => { saves++; },
    fmtMoneyMinor: (v, c) => `${v} ${c}`, fmtOrderPrice: String, jobRef: () => 'J', localDateStr: () => '2026-12-24', runPaymentEffects: () => { saves++; }, setTimeout() {}, setInterval() {} };
  vm.runInNewContext(read('bnpl-watch.js') + '\nthis.check = checkBnplLinks; this.say = bnplNoticeText;', box);
  const plan = (data) => globalThis.KhaytBnplRequests.plan('check', { provider: 'tabby', id: 'pay-12345678', currency: 'SAR' }, [{ ok: true, status: 200, data }]).result;
  const now = () => BC.linkNotices(j, { settings: box.settings, clients: [], orders: [j] }).map((n) => n.kind);
  answers.push({ ok: false, error: 'offline' }, { ok: false, error: 'offline' });
  await box.check(); await box.check();
  assert.equal(saves, 1, 'a second failure writes nothing');
  answers.push(plan({ status: 'AUTHORIZED', amount: '375.00', currency: 'SAR', captures: [{ amount: '100.00' }] }));
  await box.check();
  assert.deepEqual(now(), ['by_hand']);
  assert.equal(j.bnplLinks[0].checkFailedAt, undefined);
  answers.push(plan({ status: 'CLOSED', amount: '375.00', currency: 'SAR', captures: [{ amount: '100.00' }], refunds: [] }));
  await box.check();
  assert.equal(j.paidAmount, 100);
  assert.deepEqual(now(), ['part']);
  const [n] = BC.linkNotices(j, { settings: box.settings, clients: [], orders: [j] });
  assert.equal(box.say({ ...n, provider: n.link.provider }, 'Lamp'), 'bnpl.note_part{"service":"Tabby","project":"Lamp","amount":"100 SAR","asked":"375 SAR"}');
});

test('the job and both dashboards show it, and the button puts it away', () => {
  const page = read('job-page.js');
  assert.match(page, /BC\.linkNotices\(o, bcCtx\)/);
  assert.match(page, /mismatch, bnplOld, bnplNotes, bnplHeld/);
  assert.match(page, /'bnpl-noted'[\s\S]{0,220}takenCare\(o, b\.dataset\.link, b\.dataset\.kind\)/);
  const job = V.cases[0].job;
  const { items } = globalThis.KhaytAttention.selectAttention({ machines: [], orders: [], statusCache: {}, now: Date.now(),
    bnplUnapplied: [{ order: job, provider: 'tabby', amount: 100, asked: 375, currency: 'SAR', note: 'by_hand' }] });
  assert.deepEqual([items[0].note, items[0].asked], ['by_hand', 375]);
  assert.match(read('dashboard.js'), /if \(a\.note\) return bnplNoticeText\(/);
  assert.match(read('themes/workbench/screens.js'), /note: m\.note, asked: m\.asked/);
});
