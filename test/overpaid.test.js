'use strict';
/**
 * OVERPAID: money received above the bill on a job that is not voided is owed back to the customer
 * (#2981 rule; ~/Khayt-proposals/overpaid-owed-back.md). Held to test/fixtures/overpaid-vectors.json,
 * which the Mac's Swift port reads too.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/order-money.js');
const Pay = require('../lib/order-payment.js');
const V = require('./fixtures/overpaid-vectors.json');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const clone = (v) => JSON.parse(JSON.stringify(v));

test('the vectors are what the rules say (regenerate with scripts/write-overpaid-vectors.js)', { timeout: 60000 }, () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-overpaid-vectors.js'), '--check'], { stdio: 'pipe', env: Object.assign({}, process.env, { TZ: 'UTC' }) });
});

test('the vectors cover every case the design names', () => {
  const names = V.vectors.map((v) => v.name).join('\n');
  for (const want of ['ANOTHER on a settled job', 'CLAMP EXCESS', 'UNCONFIRMED settled', 'REFUND', 'CARRY', 'UNDO of', 'UNDO after',
    'VOID after overpaid', 'CREDIT NOTE after overpaid', 'ANOTHER CURRENCY', 'ONE RECEIPT PER KEY', 'MANUAL payment above the cap',
    'GIFT CARD', 'PARTIAL CREDIT NOTE', 'MANUAL cap is OWED NOW', 'FILS', 'WITHOUT the desktop', 'key was not consumed',
    'MANUAL re-save after a credit note', 'UNDO restores EXACTLY', 'FILS through a CARRY', 'MISMATCHES under one link', 'MISMATCH WITHOUT the flag',
    'UNDO WITHOUT the flag', 'UNDO rounds its RESULT', 'DISMISS a mismatch', 'then VOIDED stops waiting', 'ONE is recorded', 'UNDO WITHOUT the flag on a Kuwaiti dinar']) {
    assert.ok(names.includes(want), want);
  }
  assert.ok(V.vectors.filter((v) => v.journal).length >= 4, 'journal rows for the ANOTHER, clamp, refund and void cases');
});

test('every journal case: Customer Credit equals what is owed back, and an overpaid receipt books no revenue and no VAT', () => {
  for (const v of V.vectors.filter((x) => x.journal)) {
    assert.equal(v.customerCredit, v.after[v.after.length - 1].owedBack, v.name);
    for (const r of v.journal.filter((x) => x.type === 'Overpaid')) assert.ok(['Cash / Bank', 'Customer Credit'].includes(r.account), v.name);
  }
});

test('overpaid is NEVER in paidAmount: the job\'s status and what it is asked for do not move', () => {
  const o = { id: 'A', price: 1150, paidAmount: 1150, paidGross: true, overpaid: { receipts: [{ key: 'k', amount: 300, at: '2026-11-03' }], refunds: [] } };
  assert.equal(Pay.statusOf(o, { settings: { currency: 'SAR' } }), 'paid');
  assert.equal(Pay.cashDue(o, { settings: { currency: 'SAR' }, orders: [o] }).cash, 1150);
  assert.equal(Pay.owedBackOf(o, [o]), 300);
});

test('one receipt per key: deduped on write (addOverpaid) and on read (overpaidIn)', () => {
  const o = { id: 'A' };
  assert.equal(Pay.addOverpaid(o, { key: 'k1', amount: 50, at: '2026-11-03' }), true);
  assert.equal(Pay.addOverpaid(o, { key: 'k1', amount: 50, at: '2026-11-03' }), false, 'the same key is not written twice');
  assert.equal(o.overpaid.receipts.length, 1);
  o.overpaid.receipts.push({ key: 'k1', amount: 50 });   // written by another device before this one saw it
  assert.equal(Pay.overpaidIn(o), 50, 'read once');
});

test('PROOF that every writer keeps `overpaid` (Dev Hub addition 1): validate, a LAN payment and edit, a sync fold, a save round trip', () => {
  const OP = { receipts: [{ key: 'ref:moyasar:p1', at: '2026-11-03', amount: 50, method: 'other' }], refunds: [{ amount: 20, at: '2026-11-10', method: 'cash' }] };
  const job = { id: 'J1', status: 'printing', price: 1150, paidAmount: 1150, paidGross: true, paymentStatus: 'paid', rev: 3, overpaid: clone(OP) };
  // 1. the store validator (every load and save goes through it)
  const SV = require('../lib/store-validate.js');
  const snap = { printLog: [clone(job)], settings: { currency: 'SAR' } };
  const clean = SV.normalizeStoreSnapshot(clone(snap)).normalized;
  assert.ok(clean && Array.isArray(clean.printLog) && clean.printLog.length === 1, 'the validator returned the book');
  assert.deepEqual(clean.printLog[0].overpaid, OP, 'store-validate normalizeStoreSnapshot');
  assert.deepEqual(SV.normalizeOrder(clone(job)).overpaid, OP, 'store-validate normalizeOrder');
  // 2. a JSON save/load round trip, as the desktop writes the book
  assert.deepEqual(JSON.parse(JSON.stringify({ printLog: [job] })).printLog[0].overpaid, OP, 'save round trip');
  // 3. the shared payment rule and the edit rule leave it alone
  const paid = clone(job);
  Pay.recordPayment(paid, { amount: 1150, method: 'cash', paidAt: '2026-11-04' }, { settings: { currency: 'SAR' }, orders: [paid], today: '2026-11-04' });
  assert.deepEqual(paid.overpaid, OP, 'recordPayment');
  const Edit = require('../lib/order-edit.js');
  const edited = clone(job);
  Edit.applyEdit(edited, { dueDate: '2026-12-20' }, { now: Date.parse('2026-12-05T09:00:00Z'), id: 'e1' });
  assert.deepEqual(edited.overpaid, OP, 'applyEdit');
  // 4. the LAN's REST route (a phone's payment): it deep-copies the job and changes only what it must
  assert.match(read('lib/lan-rest.js'), /const updated = deepCopy\(before\);/, 'the payment route copies the whole job');
  // 5. a sync fold of a newer copy that carries it, and of an older copy that does not touch it
  const S = require('../lib/sync.js');
  S.setScope('overpaid-proof-' + Math.random());
  const local = { printLog: [Object.assign(clone(job), { overpaid: undefined })], tombstones: [] };
  delete local.printLog[0].overpaid;
  S.applyDeltas(local, { deltas: [{ collection: 'printLog', record: Object.assign(clone(job), { rev: 4, note: 'n' }) }], tombstones: [] }, {});
  assert.deepEqual(local.printLog.find((x) => x.id === 'J1').overpaid, OP, 'sync: a newer copy brings it in');
  const keeps = { printLog: [clone(Object.assign(job, { rev: 5 }))], tombstones: [] };
  S.applyDeltas(keeps, { deltas: [{ collection: 'printLog', record: Object.assign(clone(job), { rev: 4, overpaid: undefined }) }], tombstones: [] }, {});
  assert.deepEqual(keeps.printLog.find((x) => x.id === 'J1').overpaid, OP, 'sync: an older copy does not take it away');
});

test('the desktop uses it: the payment sheet refuses above the cap with its words, the portal says what came in above the bill, the undo says why it is refused', () => {
  const flows = read('renderer/order-flows.js');
  assert.match(flows, /\{ today: localDateStr\(\), settings, orders: printLog, refuseOverCap: true \}\);\n\s+if \(out\.refused === 'over_owed'\) \{/);
  assert.match(flows, /toast\(t\('pay\.over_owed', \{ cap \}\), 'error', 12000\);\n\s+return false;/);
  const inte = read('renderer/integrations.js');
  // the desktop keeps overpaid money (the flag); the Mac does not pass it until its Swift readers land
  assert.match(inte, /\{ today: localDateStr\(\), settings, clients, orders: printLog, overpaidWrites: true \}\);/);
  assert.match(inte, /if \(out\.outcome === 'currency_mismatch'\) \{\n(?:\s+\/\/[^\n]*\n)*\s+if \(!out\.repeat\)/);
  assert.match(inte, /if \(out\.overpaid > 0\) toast\(t\('pay\.overpaid'/);
  assert.match(inte, /\} else if \(out\.outcome === 'overpaid'\) \{/);
  assert.match(inte, /if \(back\.refused === 'already_refunded'\) toast\(t\('pay\.undo_refunded'\)/);
  // the job page's owed-back card stays on voided/credited jobs until its own (Figma-first) PR
  assert.match(read('renderer/job-page.js'), /const reversed = !!\(o\.voidedAt \|\| o\.creditedAt\);\n\s+const pav = reversed && \(owedBack > 0 \|\| excess > 0\)/);
  for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const src = read(`renderer/locales/${lang}.js`);
    assert.match(src, /"pay\.over_owed": "[^"]*\{cap\}[^"]*\{cap\}[^"]*"/, lang + ' over_owed names the cap twice');
    assert.match(src, /"pay\.overpaid": "[^"]*\{amount\}[^"]*"/, lang);
    assert.match(src, /"pay\.undo_refunded": "[^"]+"/, lang);
    assert.match(src, /"pay\.currency_mismatch": "[^"]*\{paid\}[^"]*\{job\}[^"]*"/, lang);
  }
});

test('a carry made from overpaid money is STAMPED sourceKind overpaid when made, and read from the stamp', () => {
  const PO = require('../lib/portal-owner.js');
  const A = { id: 'A', status: 'completed', price: 1150, paidAmount: 900, paidGross: true, trackingToken: 'tok' };
  const B = { id: 'B', status: 'completed', price: 200, paidAmount: 0, paidGross: true };
  const book = [A, B];
  const ctx = { settings: { currency: 'SAR' }, clients: [], orders: book, today: '2026-11-03', overpaidWrites: true };
  PO.recordPortalPayment([{ token: 'tok', payment: { status: 'paid', amount: '300', ref: 'moyasar:s', at: Date.parse('2026-11-03T10:00:00Z') } }], 'tok', A, ctx);
  assert.equal(Pay.carryOwedBack(A, B, { id: 'c1', amount: 50, at: '2026-11-11' }, ctx).carried, 50);
  assert.equal(B.carriedFrom.sourceKind, 'overpaid');
  // the stamp, not the source's overpaid figure today, decides: with the receipt gone it still counts
  delete A.overpaid;
  assert.equal(Pay.effectiveCarry(B, book, ctx), 50);
  // a carry with no stamp from a live job is not one (as before)
  const old = Object.assign({}, B, { carriedFrom: Object.assign({}, B.carriedFrom) });
  delete old.carriedFrom.sourceKind;
  assert.equal(Pay.effectiveCarry(old, [A, old], ctx), 0);
});

test('a currency mismatch is NOT silent: the watcher keeps the job, and the attention bar says it until it is recorded', () => {
  const PO = require('../lib/portal-owner.js');
  globalThis.KhaytPortalOwner = PO;
  const W = require('../renderer/portal-watch.js');
  // no deposit asked: only the unresolved mismatch keeps it watched
  const mismatched = { id: 'J', cloudPublished: true, trackingToken: 't', status: 'pending',
    portalPayments: [{ key: 'ref:x', outcome: 'currency_mismatch', amount: 300, paidIn: 'USD', currency: 'SAR' }] };
  assert.deepEqual(W.portalJobsToWatch([mismatched]).map((x) => x.id), ['J'], 'still watched');
  const recordedOnly = Object.assign({}, mismatched, { portalPayments: [{ key: 'ref:y', outcome: 'recorded', amount: 300 }] });
  assert.deepEqual(W.portalJobsToWatch([recordedOnly]), [], 'nothing unresolved, nothing asked: not watched');
  assert.equal(PO.unresolvedMismatches(mismatched).length, 1);
  const resolved = Object.assign({}, mismatched, { portalPayments: mismatched.portalPayments.concat([{ key: 'ref:x', outcome: 'recorded', amount: 300 }]) });
  assert.equal(PO.unresolvedMismatches(resolved).length, 0, 'recorded since: resolved');
  const A = require('../lib/attention.js');
  const att = A.selectAttention({ machines: [], orders: [], now: Date.parse('2026-12-05T10:00:00Z'),
    portalMismatch: [{ order: Object.assign({ project: 'Vase' }, mismatched), paidIn: 'USD', currency: 'SAR' }] });
  assert.deepEqual(att.items.filter((i) => i.kind === 'portal_mismatch'), [{ severity: 'warn', kind: 'portal_mismatch', id: 'J', name: 'Vase', paidIn: 'USD', currency: 'SAR' }]);
  const dash = read('renderer/dashboard.js');
  const builds = (dash.match(/KhaytAttention\.selectAttention\(\{/g) || []).length;
  assert.equal((dash.match(/portalMismatch: portalMismatchesOf\(/g) || []).length, builds, 'every attention bar build passes it');
  assert.match(dash, /if \(a\.kind === 'portal_mismatch'\) return t\('dash\.attn_mismatch'/);
  for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    assert.match(read(`renderer/locales/${lang}.js`), /"dash\.attn_mismatch": "[^"]*\{name\}[^"]*\{paid\}[^"]*\{job\}[^"]*"/, lang);
  }
});

test('the job page shows each waiting mismatch with its Dismiss, wired to dismissMismatch, in every language', () => {
  const jp = read('renderer/job-page.js');
  assert.match(jp, /PO\.unresolvedMismatches\(o\)/);
  assert.match(jp, /data-jp="mm-dismiss" data-i="\$\{i\}"/);
  assert.match(jp, /if \(b\.dataset\.jp === 'mm-dismiss'\) \{ dismissMismatch\(openId, \+b\.dataset\.i\); return; \}/);
  assert.match(jp, /PO\.dismissMismatch\(o, m, \{ now: /);
  for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const L = read(`renderer/locales/${lang}.js`);
    assert.match(L, /"jp\.mismatch_line": "[^"]*\{amount\}[^"]*\{paid\}[^"]*\{job\}[^"]*"/, lang);
    assert.match(L, /"jp\.mismatch_dismiss": "[^"]*Moyasar|"jp\.mismatch_dismiss": "[^"]*ميسر/, lang);
    assert.match(L, /"jp\.mismatch_dismissed": "/, lang);
  }
});

test('a dismissed or voided mismatch is no longer watched', () => {
  const PO = require('../lib/portal-owner.js');
  globalThis.KhaytPortalOwner = PO;
  const W = require('../renderer/portal-watch.js');
  const base = { id: 'J', cloudPublished: true, trackingToken: 't', status: 'pending',
    portalPayments: [{ key: 'ref:x', outcome: 'currency_mismatch', amount: 300, paidIn: 'USD', currency: 'SAR' }] };
  const dismissed = JSON.parse(JSON.stringify(base));
  assert.equal(PO.dismissMismatch(dismissed, { key: 'ref:x', amount: 300, paidIn: 'USD' }, { now: '2026-12-05T10:00:00Z' }).ok, true);
  assert.deepEqual(W.portalJobsToWatch([dismissed]), []);
  assert.deepEqual(W.portalJobsToWatch([Object.assign({}, base, { status: 'cancelled' })]), []);
  assert.deepEqual(W.portalJobsToWatch([Object.assign({}, base, { creditedAt: '2026-12-01T00:00:00Z' })]), []);
});
