'use strict';
// #120: a price cut from another device (a cloud pull, a phone's LAN write) that leaves paid above the
// bill is kept owed back at once and the shop is asked (lib/order-payment.js settleAboveBill).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
for (const f of ['tax', 'currencies', 'business-scope', 'order-money', 'pricing', 'order-new']) require('../lib/' + f + '.js');
const P = require('../lib/order-payment.js');
const { settleChangedJobs } = require('../lib/lan-server.js');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const job = (over) => Object.assign({ id: 'A', status: 'completed', date: '2026-10-01', price: 1000, paidAmount: 1150, paidGross: true,
  paidAt: '2026-10-05', paymentMethod: 'cash', paymentLog: [{ at: '2026-10-05', amount: 1150, method: 'cash' }] }, over || {});

test('the shared vectors are what the rules say (regenerate with scripts/write-synced-above-bill-vectors.js)', { timeout: 60000 }, () => {
  execFileSync(process.execPath, [path.join(root, 'scripts', 'write-synced-above-bill-vectors.js'), '--check'], { stdio: 'pipe', env: Object.assign({}, process.env, { TZ: 'UTC' }) });
});

test('a phone write: only the jobs it changed are settled, and they carry the write', () => {
  const untouched = job({ id: 'B' });            // paid above its bill too, but not in this write
  const cur = { settings: { currency: 'SAR' }, printLog: [job(), untouched], clients: [] };
  const next = { ...cur, printLog: [Object.assign({}, cur.printLog[0], { price: 1000, rev: 5 }), untouched] };
  assert.equal(settleChangedJobs(cur, next), 1);
  assert.equal(next.printLog[0].paidAmount, 1000);
  assert.equal(next.printLog[0].aboveBillAsk.amount, 150);
  assert.equal(next.printLog[0].aboveBillAsk.key, 'synced:1000.00:1150.00');
  assert.equal(untouched.paidAmount, 1150, 'a job the write did not change is left for its own write');
  assert.equal(settleChangedJobs(cur, cur), 0, 'a write that changed nothing settles nothing');
});

test('the LAN server settles every phone write through one wrapper; the cloud pull after the baseline is seeded', () => {
  const lan = read('lib/lan-server.js');
  assert.match(lan, /updateStoreOnDisk: writeBookOnDisk,/);
  assert.match(lan, /const updateStoreOnDisk = \(fn\) => writeBookOnDisk\(\(cur\) => \{/);
  const sync = read('renderer/cloud-sync.js');
  const seed = sync.indexOf('global.KhaytSync.seedIndex(deps.buildSnapshot())');
  const after = sync.indexOf("if (typeof deps.afterMerge === 'function')");
  const save = sync.indexOf('deps.save();', after);
  assert.ok(seed > 0 && after > seed && save > after, 'seed, then settle, then save: the settle is pushed as this device\'s change');
  assert.match(read('renderer/settings.js'), /afterMerge: \(\) => \{[\s\S]{0,300}P\.settleAboveBill\(o, ctx\)/);
});

test('a key already kept is never kept again, and nothing is lowered for it', () => {
  const o = job();
  assert.equal(P.settleAboveBill(o, { settings: { currency: 'SAR' }, orders: [o] }), 150);
  const again = Object.assign(job(), { overpaid: JSON.parse(JSON.stringify(o.overpaid)) });
  assert.equal(P.keepAboveBill(again, { settings: { currency: 'SAR' }, orders: [again] }, 'synced:1000.00:1150.00'), 0);
  assert.equal(again.paidAmount, 1150, 'not lowered: the receipt was already there');
});

test('the job page asks once (Figma 263:151 A2): amber, Refund with the amount, Keep; a recorded refund answers it', () => {
  const src = read('renderer/job-page.js');
  assert.match(src, /const ask = !reversed && o\.aboveBillAsk && \+o\.aboveBillAsk\.amount > 0 && owedBack > 0 \? o\.aboveBillAsk : null;/);
  assert.match(src, /<div class="jp-ask" role="status">/);
  assert.match(src, /data-jp="above-refund">\$\{escapeHtml\(t\('jp\.above_refund', \{ amount: askAmount \}\)\)\}/);
  assert.match(src, /const pav = askHtml \|\| pavCard;/, 'the question stands in for the owed-back card until answered');
  assert.match(src, /openRefundAfterVoid\(openId, \+j\.aboveBillAsk\.amount, \(x\) => \{ delete x\.aboveBillAsk; \}\)/);
  assert.match(src, /if \(typeof afterRecorded === 'function'\) afterRecorded\(o\);\s*if \(typeof global\.saveAll === 'function'\) global\.saveAll\(\);/);
  assert.match(src, /OP\.answerAboveBill\(j, 'keep'/);
  assert.match(read('renderer/css/overpaid.css'), /\.jp-ask \{[^}]*--warning/);
  const en = read('renderer/locales/en.js');
  assert.ok(en.includes(`"jp.above_ask": "{amount} was paid above the bill after a price change on another device ({date}). It's kept as owed back for now."`));
});
