'use strict';
/**
 * The desktop publishes the shop's quote sheet to Khayt Cloud as the Mac does
 * (lib/main/quote-sheet-publish.js; Shop+Printers.swift publishQuoteSheet).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createQuoteSheetPublisher, STALE_AFTER_HOURS } = require('../lib/main/quote-sheet-publish');
const QuoteSheet = require('../lib/quote-sheet');
const { publicEstimatorOpts } = require('../lib/lan-server');

const NOW = new Date('2026-12-01T09:00:00.000Z');
function book({ on = true, cloud = true } = {}) {
  return {
    settings: {
      currency: 'SAR', defaultPackagingCost: 2,
      lanApi: { intakeQuote: { enabled: on, presetId: 'p1', spoolCost: 80, spoolWeight: 1000, marginPct: 30, minPrice: 15, wastePct: 0.05 } },
      ...(cloud ? { cloud: { url: 'https://cloud.example', shopId: 'shop1', token: 'tok' } } : {}),
    },
    printers: [{ id: 'p1', name: 'U1', wearRate: 0.5, powerDraw: 120, elecRate: 0.18, laborRate: 20, failureRate: 0.05, prepTime: 5, postTime: 5 }],
    inventory: [], printLog: [],
  };
}
function world(store) {
  const sent = [];
  let answer = { ok: true };
  const p = createQuoteSheetPublisher({
    getStore: () => store.current, resolveToken: () => 'tok', now: () => NOW, estimatorOpts: publicEstimatorOpts,
    client: { putQuoteSheet: async (url, shopId, token, sheet) => { sent.push({ url, shopId, token, sheet }); return answer; } },
  });
  return { p, sent, answer: (a) => { answer = a; } };
}

test('public pricing on: the sheet lib/quote-sheet.js builds is sent, exactly, with the shop\'s calibrated estimator and a week\'s staleness', async () => {
  const store = { current: book() };
  const w = world(store);
  const st = await w.p.publish();
  assert.equal(st.said, 'published');
  assert.equal(w.sent.length, 1);
  assert.deepEqual(w.sent[0].sheet, QuoteSheet.build(store.current, { now: NOW, staleAfterHours: STALE_AFTER_HOURS, estimatorOpts: publicEstimatorOpts(store.current), intakeFileLevel: QuoteSheet.INTAKE_FILE_LEVEL }));
  // This desktop saves every file of a several-file request (khayt-cloud #237), and says so.
  assert.equal(w.sent[0].sheet.intakeFileLevel, 4);
  assert.equal(w.sent[0].sheet.staleAfterHours, 168);
  assert.deepEqual([w.sent[0].url, w.sent[0].shopId, w.sent[0].token], ['https://cloud.example', 'shop1', 'tok']);
});

test('switched off after publishing: ONE withdrawal (null), then nothing; never on: nothing is ever sent', async () => {
  const store = { current: book() };
  const w = world(store);
  await w.p.publish();
  store.current = book({ on: false });
  assert.equal((await w.p.publish()).said, 'withdrawn');
  assert.equal(w.sent[1].sheet, null);
  const never = world({ current: book({ on: false }) });
  await never.p.publish(); await never.p.publish();
  assert.equal(never.sent.length, 0, 'a shop that never turned it on is not sent a withdrawal every six hours');
});

test('no cloud: nothing sent, nothing said (not a fault)', async () => {
  const w = world({ current: book({ cloud: false }) });
  const st = await w.p.publish();
  assert.equal(w.sent.length, 0);
  assert.equal(st.said, null);
});

test('Khayt Cloud without the endpoint (404) is said quietly; a refusal is a fault with its reason', async () => {
  const w = world({ current: book() });
  w.answer({ ok: false, reason: 'not_offered', status: 404 });
  assert.equal((await w.p.publish()).said, 'not_offered');
  w.answer({ ok: false, reason: 'read_only', status: 403 });
  assert.deepEqual(await w.p.publish(), { said: 'failed', at: NOW.toISOString(), detail: 'read_only', status: 403 });
});

// ── feature review (Dec 2): across a restart, and "Make no internet calls" ──

function remembering(store, mem, answer) {
  const sent = [];
  const p = createQuoteSheetPublisher({
    getStore: () => store.current, resolveToken: () => 'tok', now: () => NOW, estimatorOpts: publicEstimatorOpts,
    client: { putQuoteSheet: async (url, shopId, token, sheet) => { sent.push(sheet); return answer ? answer(sheet) : { ok: true }; } },
    memory: { read: () => mem.value, write: (v) => { mem.value = v; } },
  });
  return { p, sent };
}

test('published, Khayt restarted, then switched off: the withdrawal is still sent (it was kept in memory only)', async () => {
  const mem = { value: null };
  const store = { current: book() };
  await remembering(store, mem).p.publish();
  assert.deepEqual(mem.value, { shopId: 'shop1', live: true }, 'this computer remembers a sheet is out there');
  // A new run of Khayt: a new publisher, the switch now off.
  store.current = book({ on: false });
  const later = remembering(store, mem);
  assert.equal((await later.p.publish()).said, 'withdrawn');
  assert.deepEqual(later.sent, [null], 'one withdrawal');
  assert.deepEqual(mem.value, { shopId: 'shop1', live: false });
  // And after THAT restart, nothing more is sent.
  const third = remembering(store, mem);
  await third.p.publish();
  assert.deepEqual(third.sent, []);
});

test('a shop that never published is still never sent a withdrawal, and another shop\'s memory does not count', async () => {
  const store = { current: book({ on: false }) };
  const none = remembering(store, { value: null });
  await none.p.publish();
  assert.deepEqual(none.sent, []);
  const other = remembering(store, { value: { shopId: 'another-shop', live: true } });
  await other.p.publish();
  assert.deepEqual(other.sent, [], 'signed in to a different shop now');
});

test('"Make no internet calls" on: said as held (not a red failure with the error\'s own English), and nothing remembered', async () => {
  const mem = { value: null };
  const store = { current: book() };
  const w = remembering(store, mem, () => { const e = new Error('outbound blocked: storefront (offline)'); e.code = 'outbound.blocked'; throw e; });
  const st = await w.p.publish();
  assert.equal(st.said, 'held');
  assert.equal(st.detail, undefined);
  assert.equal(mem.value, null);
  const Line = require('../lib/quote-sheet-line');
  const line = Line.lineFor(st, { on: true, cloud: true });
  assert.equal(line.key, 'lan.qs_held');
  assert.equal(line.problem, false, 'muted, not red');
  assert.equal(line.reasonText, undefined);
});
