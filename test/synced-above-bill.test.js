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
  assert.match(read('renderer/settings.js'), /afterMerge: \(merged\) => \{[\s\S]{0,1400}P\.settleAboveBill\(o, ctx\)/);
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
  // A repeated question is asked even with nothing owed back (#3213 follow-up b), with its own words.
  assert.match(src, /const again = !reversed && !marked && o\.aboveBillAsk && o\.aboveBillAsk\.repeated === true;/);
  assert.match(src, /const ask = !reversed && !marked && o\.aboveBillAsk && \+o\.aboveBillAsk\.amount > 0 && \(owedBack > 0 \|\| again\) \? o\.aboveBillAsk : null;/);
  // The plan's question has no dismiss, and is said only while the job is still above its bill (#3246 review);
  // since item 105 it asks Keep as owed back, with "Not now" folding only the buttons (Figma 274:151 A4-1).
  assert.match(src, /const planHtml = planHeld \? html`<div class="jp-ask" role="status"><span>\$\{t\('jp\.above_plan_held', \{ amount: planAmount, date: day\(o\.aboveBillAsk\.at\) \|\| '' \}\)\}<\/span>/);
  assert.match(src, /data-jp="above-keep">\$\{t\('jp\.above_plan_keep', \{ amount: planAmount \}\)\}/);
  assert.doesNotMatch(src, /data-jp="above-later"[^\n]*delete/, 'Not now never clears the question');
  assert.match(src, /const planHeld = [^;]*&& stillAbove;/);
  assert.match(src, /t\(again \? 'jp\.above_ask_again' : 'jp\.above_ask', \{ amount: askAmount/);
  // Refund on a repeated question keeps what is above the bill first, saved, before the refund sheet opens.
  assert.match(src, /if \(j\.aboveBillAsk\.repeated === true && OP && OP\.keepRepeatedAsk\) \{\s*const r = OP\.keepRepeatedAsk\(j, ctx\);[\s\S]{0,200}global\.saveAll\(\);\s*render\(\);[\s\S]{0,120}if \(r\.refused\) return;[\s\S]{0,400}\}\s*(?:\/\/[^\n]*\n\s*)*openRefundAfterVoid/);
  // A recorded refund answers the question, then that ONE job is settled (a stale question: asked about what is above now).
  assert.match(src, /openRefundAfterVoid\(openId, \+j\.aboveBillAsk\.amount, \(x\) => \{\s*delete x\.aboveBillAsk;\s*if \(OP && OP\.settleAboveBill\) OP\.settleAboveBill\(x, ctx\);\s*\}\);/);
  // A plan holding the money (#3213 review 1): the plan's words, Keep and Not now, no Refund.
  for (const f of fs.readdirSync(path.join(root, 'renderer', 'locales')).filter((x) => x.endsWith('.js'))) {
    const text = read('renderer/locales/' + f);
    const ask = text.match(/"jp\.above_plan_held": "([^"]*)"/), keep = text.match(/"jp\.above_plan_keep": "([^"]*)"/);
    assert.ok(ask && ask[1].includes('{amount}') && ask[1].includes('{date}'), f + ': the plan\'s question with {amount} and {date}');
    assert.ok(keep && keep[1].includes('{amount}'), f + ': Keep {amount} as owed back');
    assert.match(text, /"jp\.above_plan_not_now": "[^"]+"/, f);
    assert.match(text, /"jp\.above_plan_base": "[^"]+"/, f);
  }
  assert.match(src, /<div class="jp-ask" role="status">/);
  assert.match(src, /data-jp="above-refund">\$\{t\('jp\.above_refund', \{ amount: askAmount \}\)\}/);
  assert.match(src, /const pav = askHtml \|\| pavCard;/, 'the question stands in for the owed-back card until answered');
  assert.match(src, /if \(typeof afterRecorded === 'function'\) afterRecorded\(o\);\s*if \(typeof global\.saveAll === 'function'\) global\.saveAll\(\);/);
  assert.match(src, /OP\.answerAboveBill\(j, 'keep', ctx\)/);
  assert.match(read('renderer/css/overpaid.css'), /\.jp-ask \{[^}]*--warning/);
  const en = read('renderer/locales/en.js');
  assert.ok(en.includes(`"jp.above_ask": "{amount} was paid above the bill after a price change on another device ({date}). It's kept as customer credit for now."`));
  // The repeated question's words, in every language.
  for (const f of fs.readdirSync(path.join(root, 'renderer', 'locales')).filter((x) => x.endsWith('.js'))) {
    const text = read('renderer/locales/' + f);
    const m = text.match(/"jp\.above_ask_again": "([^"]*)"/);
    assert.ok(m, f + ' has jp.above_ask_again');
    assert.ok(m[1].includes('{amount}') && m[1].includes('{date}'), f + ': {amount} and {date}');
  }
});

// #3213 review 1, for #3191's path too: a credit note on a job with a payment plan never lowers paid below
// the plan's recorded rows; the job is marked planHeld instead.
test('a credit note on a planned job keeps the plan floor: paid not lowered, the job marked planHeld', () => {
  const R = require('../lib/invoice-reversal.js');
  const settings = { currency: 'SAR', shopName: 'S' };
  const o = { id: 'P', status: 'completed', date: '2026-10-01', price: 1500, paidAmount: 1000, paidGross: true, paidAt: '2026-10-05',
    instalmentBase: 0, instalments: [
      { id: 'r1', amount: 500, dueDate: '2026-10-01', paid: true, recorded: true },
      { id: 'r2', amount: 500, dueDate: '2026-11-01', paid: true, recorded: true },
      { id: 'r3', amount: 500, dueDate: '2026-12-01' }] };
  const out = R.creditNote(o, { amount: 700, reason: 'returned', now: '2026-12-09T10:00:00.000Z', id: 'CN-1', settings, orders: [o], clients: [] });
  assert.equal(out.ok, true);
  assert.equal(o.paidAmount, 1000, 'paid stays at the plan floor');
  assert.equal(P.overpaidIn(o), 0, 'nothing kept owed back while the plan holds it');
  assert.equal(o.aboveBillAsk && o.aboveBillAsk.planHeld, true, 'the shop is told');
  assert.equal(P.answerAboveBill(o, 'refund', { settings, orders: [o] }).refused, 'plan_recorded');
});

test('the cloud pull settles only the jobs the merge applied, plus one first pass per device', () => {
  const src = read('renderer/settings.js');
  assert.match(src, /const ids = new Set\(\(\(merged && merged\.touched\) \|\| \[\]\)\.filter\(\(x\) => x && x\.collection === 'printLog'\)/);
  assert.match(src, /if \(!swept \|\| ids\.has\(String\(o && o\.id\)\)\) P\.settleAboveBill\(o, ctx\);/);
  // The first pass is marked done only when it ran on the shop's own settings, and per shop and host.
  assert.match(src, /const sweptKey = 'khayt\.aboveBillSweep\.v1\.' \+ String\(cs\.url \|\| ''\) \+ '\|' \+ String\(cs\.shopId \|\| ''\);/);
  assert.match(src, /if \(!swept && typeof P\.settingsAreTheShops === 'function' && P\.settingsAreTheShops\(settings\)\) \{ try \{ localStorage\.setItem\(sweptKey, '1'\)/);
  assert.equal(P.settingsAreTheShops({}), false);
  assert.equal(P.settingsAreTheShops({ invNumNext: 3 }), false);
  assert.equal(P.settingsAreTheShops({ currency: 'SAR' }), true);
  const S = require('../lib/sync.js');
  const local = { printLog: [{ id: 'A', rev: 1, price: 1 }, { id: 'B', rev: 1, price: 1 }] };
  const r = S.applyDeltas(local, { deltas: [{ collection: 'printLog', record: { id: 'B', rev: 2, price: 2 } }], tombstones: [] });
  assert.deepEqual(r.touched, [{ collection: 'printLog', id: 'B' }], 'the merge names what it applied');
});

// #3213 follow-up b: a repeated question (the conflict's key kept by an earlier merge, the job above its bill
// again) keeps what is above the bill under a fresh key before it is answered, so no answer leaves the job
// above its bill; the same day on two devices is the same key.
test('a repeated question keeps what is above the bill again under <key>:again:<day>, once', () => {
  const settings = { currency: 'SAR', shopName: 'S' };
  const refunded = () => Object.assign(job(), { overpaid: {
    receipts: [{ key: 'synced:1000.00:1150.00', at: '2026-12-01', amount: 150, method: 'cash' }],
    refunds: [{ at: '2026-12-02', amount: 150, method: 'cash' }] } });
  const o = refunded();
  const ctx = { settings, clients: [], orders: [o], today: '2026-12-11' };
  assert.equal(P.settleAboveBill(o, ctx), 0);
  assert.deepEqual(o.aboveBillAsk, { key: 'synced:1000.00:1150.00', amount: 150, at: '2026-12-11', repeated: true });
  assert.deepEqual(P.keepRepeatedAsk(o, ctx), { kept: 150 });
  assert.equal(o.paidAmount, 1000);
  assert.deepEqual(o.aboveBillAsk, { key: 'synced:1000.00:1150.00:again:2026-12-11', amount: 150, at: '2026-12-11' });
  assert.equal(P.owedBackOf(o, [o], ctx), 150);
  // Not repeated any more: a second call (the refund sheet closed, opened again) keeps nothing.
  assert.deepEqual(P.keepRepeatedAsk(o, ctx), { kept: 0 });
  assert.equal(o.overpaid.receipts.length, 2);
  // Two devices, the same day: identical jobs.
  const a = refunded();
  const b = refunded();
  for (const x of [a, b]) {
    const c = { settings, clients: [], orders: [x], today: '2026-12-11' };
    P.settleAboveBill(x, c);
    assert.deepEqual(P.answerAboveBill(x, 'keep', c), { ok: true, kept: 150 });
  }
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  // A bad answer changes nothing, even on a repeated question.
  const bad = refunded();
  P.settleAboveBill(bad, ctx);
  const before = JSON.stringify(bad);
  assert.deepEqual(P.answerAboveBill(bad, 'maybe', ctx), { ok: false, refused: 'bad_answer' });
  assert.equal(JSON.stringify(bad), before);
  // An ordinary question is untouched by keepRepeatedAsk.
  const plain = job();
  P.settleAboveBill(plain, { settings, clients: [], orders: [plain], today: '2026-12-11' });
  const was = JSON.stringify(plain);
  assert.deepEqual(P.keepRepeatedAsk(plain, ctx), { kept: 0 });
  assert.equal(JSON.stringify(plain), was);
});

// #3246 review: a second repeat the same day takes the next free key; a question is never cleared while the
// job is still above its bill with nothing kept; the plan's mark only when its floor is what blocks.
test('a second repeat the same day keeps under :2; the plan\'s question stays until the money is right', () => {
  const settings = { currency: 'SAR', shopName: 'S' };
  const refunded = () => Object.assign(job(), { overpaid: {
    receipts: [{ key: 'synced:1000.00:1150.00', at: '2026-12-01', amount: 150, method: 'cash' }],
    refunds: [{ at: '2026-12-02', amount: 150, method: 'cash' }] } });
  const o = refunded();
  const ctx = { settings, clients: [], orders: [o], today: '2026-12-11' };
  P.settleAboveBill(o, ctx);
  assert.deepEqual(P.answerAboveBill(o, 'refund', ctx), { ok: true, refunded: 150 });
  o.paidAmount = 1150;                       // the record arrives above its bill again, the same day
  P.settleAboveBill(o, ctx);
  assert.equal(o.aboveBillAsk.repeated, true);
  assert.deepEqual(P.answerAboveBill(o, 'refund', ctx), { ok: true, refunded: 150 });
  assert.equal(o.paidAmount, 1000, 'never left above the bill');
  assert.deepEqual(o.overpaid.receipts.map((x) => x.key), ['synced:1000.00:1150.00',
    'synced:1000.00:1150.00:again:2026-12-11', 'synced:1000.00:1150.00:again:2026-12-11:2']);

  // A plan whose floor (500) is below the bill is not what blocks: not the plan's question.
  const low = Object.assign(refunded(), { instalmentBase: 0, instalments: [
    { id: 'r1', amount: 500, dueDate: '2026-10-05', paid: true, recorded: true }, { id: 'r2', amount: 500, dueDate: '2026-11-05' }] });
  const lc = { settings, clients: [], orders: [low], today: '2026-12-11' };
  P.settleAboveBill(low, lc);
  assert.deepEqual(P.answerAboveBill(low, 'keep', lc), { ok: true, kept: 150 });
  assert.equal(low.aboveBillAsk, undefined);

  // A plan whose recorded rows (1150) hold paid: the plan's question. Refund is refused and the question
  // stays; Keep (item 105) collects the row short and keeps the 150 owed back.
  const heldJob = () => Object.assign(refunded(), { instalmentBase: 0, instalments: [{ id: 'r1', amount: 1150, dueDate: '2026-10-05', paid: true, recorded: true }] });
  const held = heldJob();
  const hc = { settings, clients: [], orders: [held], today: '2026-12-11' };
  P.settleAboveBill(held, hc);
  assert.deepEqual(P.answerAboveBill(held, 'refund', hc), { ok: false, refused: 'plan_recorded' });
  assert.equal(held.aboveBillAsk.planHeld, true, 'the question stays');
  assert.equal(held.paidAmount, 1150);
  assert.deepEqual(P.answerAboveBill(held, 'keep', hc), { ok: true, kept: 150, short: [{ id: 'r1', taken: 1000 }] });
  assert.equal(held.aboveBillAsk, undefined);
  assert.equal(held.paidAmount, 1000);
  assert.equal(held.instalments[0].paid, true, 'the row stays paid');
  // Or the money is put right another way first (paid at the bill): the plan's question clears.
  const fixed = heldJob();
  const fc = { settings, clients: [], orders: [fixed], today: '2026-12-11' };
  P.settleAboveBill(fixed, fc);
  fixed.paidAmount = 1000;
  assert.deepEqual(P.answerAboveBill(fixed, 'keep', fc), { ok: true });
  assert.equal(fixed.aboveBillAsk, undefined);
  assert.equal(fixed.instalments[0].taken, undefined, 'no row touched');
});

// Item 105 (a): Keep on a plan's question never half-does it. Refused, the rows are byte-for-byte as before.
test('a plan\'s Keep that cannot be done changes nothing', () => {
  const settings = { currency: 'SAR', shopName: 'S' };
  const o = Object.assign(job(), { price: 800, paidAmount: 1200, instalmentBase: 900,
    instalments: [{ id: 'r1', amount: 300, dueDate: '2026-11-05', paid: true, paidAt: '2026-11-05', recorded: true }] });
  const ctx = { settings, clients: [], orders: [o], today: '2026-12-11' };
  P.settleAboveBill(o, ctx);
  const before = JSON.stringify(o);
  assert.deepEqual(P.answerAboveBill(o, 'keep', ctx), { ok: false, refused: 'base_above_bill' });
  assert.equal(JSON.stringify(o), before);
});

// #3246 review follow-up: a voided job's question is cleared on answer; a refused Keep is told (toast).
test('a question on a job voided since is cleared; a refused Keep says why', () => {
  const settings = { currency: 'SAR', shopName: 'S' };
  const o = Object.assign(job(), { overpaid: {
    receipts: [{ key: 'synced:1000.00:1150.00', at: '2026-12-01', amount: 150, method: 'cash' }],
    refunds: [{ at: '2026-12-02', amount: 150, method: 'cash' }] } });
  const ctx = { settings, clients: [], orders: [o], today: '2026-12-11' };
  P.settleAboveBill(o, ctx);
  assert.equal(o.aboveBillAsk.repeated, true);
  o.voidedAt = '2026-12-11T09:00:00.000Z';
  assert.deepEqual(P.answerAboveBill(o, 'keep', ctx), { ok: true });
  assert.equal(o.aboveBillAsk, undefined);
  assert.equal(o.paidAmount, 1150, 'nothing kept: paid after void is the reversal\'s to settle');
  const src = read('renderer/job-page.js');
  assert.match(src, /const out = OP && OP\.answerAboveBill \? OP\.answerAboveBill\(j, 'keep', ctx\) : null;(?:\s*\/\/[^\n]*\n)+\s*if \(out && out\.refused === 'changed' && OP && OP\.settleAboveBill\) OP\.settleAboveBill\(j, ctx\);\s*if \(out && out\.refused && typeof global\.toast === 'function'\) \{[\s\S]{0,900}else global\.toast\(t\(out\.refused === 'plan_recorded' \? 'pay\.plan_recorded' : out\.refused === 'base_above_bill' \? 'jp\.above_plan_base' : 'jp\.above_not_kept'\), 'error', 8000\);/);
  // 'changed' (a stale question): that one job settled so the new question is asked, OUTSIDE the toast check
  // (#3285 review LOW: with no toast the settle never ran), then the figure now.
  assert.match(src, /if \(out\.refused === 'changed'\) global\.toast\(t\('pay\.price_below_changed', \{ excess: money\(j, out\.above\) \}\), 'error', 15000\);/);
  const toastBlock = src.slice(src.indexOf("if (out && out.refused && typeof global.toast === 'function') {"));
  assert.doesNotMatch(toastBlock.slice(0, toastBlock.indexOf('global.saveAll')), /settleAboveBill/, 'the settle is not gated on a toast');
  for (const f of fs.readdirSync(path.join(root, 'renderer', 'locales')).filter((x) => x.endsWith('.js'))) {
    assert.match(read('renderer/locales/' + f), /"jp\.above_not_kept": "[^"]+"/, f);
  }
});
