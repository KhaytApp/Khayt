'use strict';
/**
 * test/fixtures/store-paid-job-vectors.json: a paid store order is a job, not a quote.
 *   `comes`: KhaytWebstoreOrder.comesInAsJob(payload, order, { settings, clients }) → want
 *   `files`: KhaytStoreOrderJob.fileAsJob(order, at, today) → want.filed, and the order's `want.order` after it
 *            Without a number the order is marked as waiting for one: `pendingNumber`, since `at`, by `computer`
 *   `days`:  KhaytWebstoreOrder.dayPaid(paidAt, filedAt, { today, timeZone }) → want
 *   `button`: KhaytOrderPayment.storePaidDay(order, { today, timeZone }) → want
 *   `pays`:  KhaytOrderPayment.recordPayment(order, { amount, method, paidAt: today }, { settings, clients: [], orders: [],
 *            today, now, computer }) → want.filed, want.status, and the effect types in order
 *   `asks`:  KhaytOrderNew.numberTurn(order, computer, now, sync) → want: 'ask', 'claim' (claimNumber), 'date' or ''
 *   `claims`: claimNumber(order, computer, at, syncedAt) → want, the four fields (`pendingNumberSeen` null: not there)
 *   `elsewhere`: numberHeldElsewhere(order, computer, now): an ask nobody made in person is refused
 *   `stuck`: numbersStuck([order], settings, now, sync): said where sync trouble is said
 *   `meets`: a waiting job, `ours` in this book and `theirs` in the cloud, `merged` as the merge left it by revision:
 *            keepWaits([merged], [ours], [theirs]) → want, the job after it
 *   `holds`: KhaytAccountingPush.waitsForNumber(order, settings) → want.waits; hold(order, at) → want.mark; released → want.released
 *   `owed`:  after filing, KhaytOrderNew.invoiceNumberOwed(order, settings)
 */
const fs = require('node:fs');
const path = require('node:path');
const none = { currency: 'SAR' };
const onTop = { currency: 'SAR', tax: { name: 'VAT', mode: 'exclusive', rates: [{ id: 'v', label: 'VAT', percent: 15 }] } };
const L = (unitPrice, qty = 1) => ({ name: 'Vase', qty, unitPrice });
const pay = (source, state, received, extra) => ({ source, ref: '1', lines: [L(100)],
  ...(state ? { storePayment: { state, ...(received === undefined ? {} : { received }), currency: 'SAR' } } : {}), ...extra });
const C = (why, payload, want, settings = none) => ({ why, payload, settings, want });
const comes = [
  C('paid, and the store says how much', pay('salla', 'paid', 100), true),
  C('paid, received 0: free', pay('shopify', 'paid', 0), true),
  C('paid, no amount: the lines are added up', pay('medusa', 'paid'), true),
  C('the same in a shop that adds tax on top: asked first', pay('medusa', 'paid'), false, onTop),
  C('paid, no amount and no prices', pay('medusa', 'paid', undefined, { lines: [{ name: 'Vase', qty: 1 }] }), false),
  C('paid in another currency', pay('shopify', 'paid', 100, { storePayment: { state: 'paid', received: 100, currency: 'USD' } }), false),
  ...['authorized', 'partly_paid', 'partly_refunded', 'refunded', 'cancelled', 'unpaid', 'on_hold'].map((s) => C(s, pay('shopify', s, 100, { paid: true }), false)),
  C('an older cloud: paid, and the lines say how much', pay('shopify', '', undefined, { paid: true }), true),
  C('a request typed into a form is a quote, whatever it says', { title: 'Vase', paid: true, lines: [L(100)] }, false),
];
const base = { id: 'QUO-2026-0001-ab12cd34', status: 'quote', price: 100, paidAmount: 100, paymentStatus: 'paid', statusHistory: [{ status: 'quote', at: '2026-12-24T08:00:00.000Z' }] };
const at = '2026-12-24T09:00:00.000Z', today = '2026-12-24';
const F = (why, over, filed) => { const order = { ...base, ...over };
  return { why, order, at, today, computer: 'PC-1', want: { filed, owed: filed && !order.invoiceNumber, order: filed
    ? { ...order, status: 'pending', quoteAcceptedAt: today, statusHistory: [...(order.statusHistory || []), { status: 'pending', at }],
      ...(order.invoiceNumber ? {} : { pendingNumber: true, pendingNumberAt: at, pendingNumberBy: 'PC-1' }) } : order } }; };
// Filed by a device that doesn't know which computer it is: the mark names nobody.
const unnamed = (row) => { const w = { ...row, want: { ...row.want, order: { ...row.want.order } } }; delete w.computer; delete w.want.order.pendingNumberBy; return w; };
const files = [
  F('a paid quote', {}, true),
  F('no history yet', { statusHistory: undefined }, true),
  F('free', { price: 0, paidAmount: 0, paymentStatus: 'unpaid' }, true),
  F('its price is still to be set', { price: 0, paidAmount: 0, paymentStatus: 'unpaid', priceToSet: true }, false),
  F('its amount is not known', { paidAmount: 0, paymentStatus: 'unpaid', storePaidUnknown: true }, false),
  F('reserved on the card', { paidAmount: 0, paymentStatus: 'unpaid', storePaidUnknown: true, storePaidReserved: true }, false),
  F('refunded at the store', { paidAmount: 0, paymentStatus: 'unpaid', storePaymentState: 'refunded' }, false),
  F('all from the shelf, completed already', { status: 'completed' }, false),
  F('a job already', { status: 'printing' }, false),
  F('voided', { voidedAt: at }, false),
  F('numbered already: the number stays', { invoiceNumber: 'INV-2026-0007' }, true),
  unnamed(F('no computer is known: marked, naming nobody', {}, true)),
];
const Dz = 'Asia/Riyadh';
const Y = (why, paidAt, filedAt, want, timeZone = Dz) => ({ why, paidAt, filedAt, today, timeZone, want });
const days = [
  Y('the store says when', '2026-12-20T10:00:00Z', '2026-12-23T08:00:00.000Z', '2026-12-20'),
  Y('it does not: the day the order reached the cloud', undefined, '2026-12-23T08:00:00.000Z', '2026-12-23'),
  Y('21:30 UTC is the next day in Riyadh', '2026-12-20T21:30:00Z', undefined, '2026-12-21'),
  Y('and still the same day in New York', '2026-12-20T21:30:00Z', undefined, '2026-12-20', 'America/New_York'),
  Y('another year: the tax falls in it', '2025-12-31T20:59:59Z', undefined, '2025-12-31'),
  Y('one second later in Riyadh', '2025-12-31T21:00:00Z', undefined, '2026-01-01'),
  Y('an offset', '2026-12-20T23:30:00+03:00', undefined, '2026-12-20'),
  Y('a future time: not used', '2026-12-29T10:00:00Z', '2026-12-23T08:00:00.000Z', '2026-12-23'),
  Y('text without a zone: not used', '2026-12-20T10:00:00', '2026-12-23T08:00:00.000Z', '2026-12-23'),
  Y('a day alone: not used', '2026-12-20', '2026-12-23T08:00:00.000Z', '2026-12-23'),
  Y('before 2000: not used', '1999-12-31T10:00:00Z', '2026-12-23T08:00:00.000Z', '2026-12-23'),
  Y('a number: not used', 1766224800, '2026-12-23T08:00:00.000Z', '2026-12-23'),
  Y('a cloud clock ahead of this computer: today', undefined, '2026-12-25T08:00:00.000Z', today),
  Y('nothing to go by: today', undefined, undefined, today),
];
const wait = { ...base, paidAmount: 0, paymentStatus: 'unpaid', storePaidUnknown: true, intakeAt: '2026-12-23T08:00:00.000Z' };
const B = (why, over, want) => ({ why, order: { ...wait, ...over }, today, timeZone: Dz, want });
const button = [
  B('paid at the store, and when', { storePaidAt: '2026-12-20T10:00:00Z' }, '2026-12-20'),
  B('paid at the store: the day the order came in', {}, '2026-12-23'),
  B('reserved: collected now, not then', { storePaidReserved: true }, today),
  B('partly paid: the rest comes in now', { storePaidUnknown: undefined, storePaymentState: 'partly_paid' }, today),
  B('an ordinary job', { storePaidUnknown: undefined }, today),
];
const out = ['webhook', 'order_webhook', 'email', 'accounting', 'republish_portal'];
const G = (why, over, amount, status, filed = status === 'pending', settings = none) => ({ why, order: { ...wait, ...over }, amount, today, now: Date.parse(at), computer: 'PC-1', settings,
  want: { filed, status, ...(filed ? { numberBefore: out } : {}), ...(filed && !(over && over.invoiceNumber) ? { mark: { pendingNumber: true, pendingNumberAt: at, pendingNumberBy: 'PC-1' } } : {}) } });
const pays = [
  G('paid at the store, now recorded in full', {}, 100, 'pending'),
  G('reserved, now collected', { storePaidReserved: true }, 100, 'pending'),
  G('partly paid at the store, now all of it', { storePaidUnknown: undefined, storePaymentState: 'partly_paid' }, 100, 'pending'),
  G('only a part: still a quote', {}, 40, 'quote'),
  G('with tax on top, the price alone is a part', {}, 100, 'quote', false, onTop),
  G('with tax on top, all of it', {}, 115, 'pending', true, onTop),
  ...['refunded', 'partly_refunded', 'cancelled', 'unknown'].map((s) => G(`${s} at the store: money typed says nothing about the order`, { storePaidUnknown: undefined, storePaymentState: s }, 100, 'quote')),
  G('an ordinary quote paid in full: a payment is not a yes', { storePaidUnknown: undefined }, 100, 'quote'),
  G('a job already', { status: 'printing' }, 100, 'printing', false),
  G('numbered already', { invoiceNumber: 'INV-2026-0007' }, 100, 'pending'),
  (() => { const g = G('no computer is known: marked, naming nobody', {}, 100, 'pending'); delete g.computer; delete g.want.mark.pendingNumberBy; return g; })(),
];
const pend = { id: 'QUO-2026-0001', status: 'pending', pendingNumber: true, pendingNumberAt: at, pendingNumberBy: 'PC-1' };
const H1 = 3600000, atMs = Date.parse(at);
const iso = (h) => new Date(atMs + h * H1).toISOString();
// `synced`: hours after the mark at which this computer's last completed sync started; null: never; 'off': no sync.
const K = (why, over, computer, hours, synced, want) => ({ why, order: { ...pend, ...over }, computer, now: atMs + hours * H1,
  sync: synced === 'off' ? { on: false, syncedAt: null } : { on: true, syncedAt: synced === null ? null : iso(synced) }, want });
const nobody = { pendingNumberBy: undefined };
const claim = { pendingNumberBy: 'PC-2', pendingNumberClaim: `|${iso(-1)}` };
const asks = [
  K('the computer that marked it', {}, 'PC-1', 0, null, 'ask'),
  K('another one: not yet', {}, 'PC-2', 1, 0.5, ''),
  K('another one, just under a day', {}, 'PC-2', 23.99, 23, ''),
  K('another one, a day later: its name first', {}, 'PC-2', 24, 23, 'claim'),
  K('another one, no sync: not before a day either', {}, 'PC-2', 1, 'off', ''),
  K('another one, no sync, a day later', {}, 'PC-2', 24, 'off', 'ask'),
  K('the one that marked it, back after a week: another may have it by now', {}, 'PC-1', 168, 0.1, 'claim'),
  K('the same without sync', {}, 'PC-1', 168, 'off', 'ask'),
  K('a computer that does not know its id: not yet', {}, null, 1, 0.5, ''),
  K('nor after a day: it has no name to write', {}, null, 25, 24, ''),
  K('names nobody: its name first', nobody, 'PC-2', 0, 0, 'claim'),
  K('names nobody, no sync: at once', nobody, 'PC-2', 0, 'off', 'ask'),
  K('names nobody and no time, as older versions left it', { ...nobody, pendingNumberAt: undefined }, 'PC-2', 0, 0, 'claim'),
  K('claimed, not synced yet', claim, 'PC-2', 0.01, null, ''),
  K('claimed, the last sync started before it', claim, 'PC-2', 0.01, -0.01, ''),
  K('claimed and synced', claim, 'PC-2', 0.02, 0.01, 'ask'),
  K('claimed, then sync switched off', claim, 'PC-2', 0.01, 'off', 'ask'),
  K('claimed by another', claim, 'PC-1', 1, 0.5, ''),
  K('claimed by another a day ago', claim, 'PC-1', 24, 23, 'claim'),
  K('claimed a day ago and never answered: again', claim, 'PC-2', 24, 23, 'claim'),
  K('dated tomorrow by another clock: dated now', {}, 'PC-2', -24, -25, 'date'),
  K('the one that marked it, its clock set back since', {}, 'PC-1', -24, -25, 'ask'),
  K('claimed, the clock set back since: claimed again', claim, 'PC-2', -24, -25, 'claim'),
  K('claimed, the last sync noted by a clock ahead of now', claim, 'PC-2', 0.01, 48, ''),
  K('claimed: the only sync since is the one it had seen then, noted by a clock that ran ahead', { ...claim, pendingNumberSeen: iso(2) }, 'PC-2', 3, 2, ''),
  K('the same, synced since', { ...claim, pendingNumberSeen: iso(2) }, 'PC-2', 3, 2.5, 'ask'),
  K('numbered meanwhile', { invoiceNumber: 'INV-2026-0007' }, 'PC-1', 0, 0, ''),
  K('not marked', { pendingNumber: undefined }, 'PC-1', 0, 0, ''),
];
// `synced`: this computer's last completed sync, kept with the claim (only another one confirms it).
const J = (why, over, want, synced) => ({ why, order: { ...pend, ...over }, computer: 'PC-2', at: iso(30), syncedAt: synced || null,
  want: { pendingNumberBy: 'PC-2', pendingNumberAt: iso(30), pendingNumberClaim: want, pendingNumberSeen: null, ...(synced ? { pendingNumberSeen: synced } : {}) } });
const claims = [
  J('from the computer that left it', {}, `PC-1|${at}`),
  J('from nobody', nobody, `|${at}`),
  J('no name, no time', { ...nobody, pendingNumberAt: undefined }, '|'),
  J('its own, a day old', { ...claim }, `PC-2|${at}`),
  J('with a sync seen', {}, `PC-1|${at}`, iso(29)),
  J('never synced: an earlier claim\'s sync goes', { ...claim, pendingNumberSeen: iso(1) }, `PC-2|${at}`),
];
// numberHeldElsewhere(order, computer, now): main refuses an ask nobody made in person.
const E = (why, over, computer, hours, want) => ({ why, order: { ...pend, ...over }, computer, now: atMs + hours * H1, want });
const elsewhere = [
  E('named another computer', {}, 'PC-2', 1, true),
  E('claimed by another computer', claim, 'PC-1', 1, true),
  E('just under a day', {}, 'PC-2', 23.99, true),
  E('a day later', {}, 'PC-2', 24, false),
  E('dated ahead', {}, 'PC-2', -24, true),
  E('its own', {}, 'PC-1', 1, false),
  E('names nobody', nobody, 'PC-2', 1, false),
  E('this computer doesn\'t know its id', {}, null, 1, true),
  E('numbered meanwhile', { invoiceNumber: 'INV-2026-0007' }, 'PC-2', 1, false),
  E('not marked', { pendingNumber: undefined }, 'PC-2', 1, false),
];
// numbersStuck([order], settings, now, sync): said where sync trouble is said.
const X = (why, over, hours, synced, want) => ({ why, order: { ...pend, ...over }, settings: { currency: 'SAR' }, now: atMs + hours * H1,
  sync: synced === 'off' ? { on: false, syncedAt: null } : { on: true, syncedAt: synced === null ? null : iso(synced) }, want });
const stuck = [
  X('waiting over an hour, never synced', {}, 1, null, true),
  X('under an hour', {}, 0.99, null, false),
  X('synced within the hour: another computer has it', {}, 5, 4.5, false),
  X('the last sync over an hour ago', {}, 5, 4, true),
  X('claimed a moment ago, waiting since long before', claim, 0.1, -2, true),
  X('no time on it', { pendingNumberAt: undefined }, 0, null, true),
  X('sync off: asked for at once', {}, 5, 'off', false),
  X('numbered meanwhile', { invoiceNumber: 'INV-2026-0007' }, 5, null, false),
  X('cancelled: owed none', { status: 'cancelled' }, 5, null, false),
];
const by = (who, h, from) => ({ pendingNumberBy: who, pendingNumberAt: iso(h), ...(from === undefined ? {} : { pendingNumberClaim: from }) });
const M = (why, ours, theirs, wantMark, over) => { const o = { ...pend, project: 'ours', ...ours }, t = { ...pend, project: 'theirs', ...theirs };
  // Whichever copy the revisions chose, the mark is the same.
  return ['ours', 'theirs'].map((side) => { const merged = side === 'ours' ? o : t; const w = { ...merged };
    for (const k of ['pendingNumberBy', 'pendingNumberAt', 'pendingNumberClaim']) { delete w[k]; if (wantMark && wantMark[k] !== undefined) w[k] = wantMark[k]; }
    if (over) { delete w.pendingNumber; Object.assign(w, over); }
    return { why: `${why} (${side} stood)`, ours: o, theirs: t, merged, want: w }; }); };
const k0 = `PC-1|${at}`, A = by('PC-2', 24, k0), Bc = by('PC-3', 24.01, k0), noName = { pendingNumberBy: undefined };
const meets = [
  ...M('both claimed in the same minute: the cloud had theirs first', Bc, A, A),
  ...M('ours replaces the mark the cloud still has', A, {}, A),
  ...M('theirs replaced the mark we have', {}, A, A),
  ...M('ours replaces a claim left for a day', by('PC-3', 60, `PC-2|${iso(24)}`), A, by('PC-3', 60, `PC-2|${iso(24)}`)),
  ...M('an older version sent it back without a name', A, noName, A),
  ...M('an older version sent back the mark before the claim', A, { project: 'edited there' }, A),
  ...M('named there, nobody here', noName, {}, by('PC-1', 0)),
  ...M('the cloud\'s copy has the number', A, { pendingNumber: undefined, pendingNumberAt: undefined, pendingNumberBy: undefined, invoiceNumber: 'INV-2026-0007', invoiceNum: 'INV-2026-0007' }, null, { invoiceNumber: 'INV-2026-0007', invoiceNum: 'INV-2026-0007' }),
];
const books = { currency: 'SAR', accountingSync: { enabled: true, webhookUrl: 'https://books.test/x' } };
const held = { accountingPushFailedAt: '2026-12-23T09:00:00.000Z', accountingPushError: 'no invoice number yet' };
const mark = { accountingPushFailedAt: at, accountingPushError: 'no invoice number yet' };
const H = (why, over, waits, mk, released) => ({ why, order: { ...base, ...over }, settings: books, at, want: { waits, mark: mk, released } });
const holds = [
  H('paid, the quote not accepted', {}, 'quote', mark, false),
  H('the same, marked already: not marked again', held, 'quote', null, false),
  H('on hold before it was accepted', { status: 'on_hold', hasQuote: true, statusHistory: [] }, 'quote', mark, false),
  H('accepted, no number yet', { status: 'pending', quoteAcceptedAt: today }, 'number', mark, false),
  H('accepted and numbered: it goes', { status: 'pending', quoteAcceptedAt: today, invoiceNumber: 'INV-2026-0007', ...held }, '', null, true),
  H('a phone job another computer numbers', { id: 'MOB-1', status: 'pending', statusHistory: [], numberOwed: 'PC-2' }, 'number', mark, false),
  H('a job that never was a quote', { id: 'INV-2026-0003', status: 'pending', statusHistory: [] }, '', mark, false),
  H('failed for another reason: the launch retries it, not this', { status: 'pending', quoteAcceptedAt: today, invoiceNumber: 'INV-2026-0007', accountingPushFailedAt: at, accountingPushError: 'HTTP 500' }, '', mark, false),
  H('cancelled before it was accepted: neither held nor sent', { status: 'cancelled', ...held }, '', null, false),
  H('accepted, then cancelled before it had a number', { status: 'cancelled', quoteAcceptedAt: today, ...held }, '', null, false),
  H('cancelled with its number: it goes, a credit note takes it back', { status: 'cancelled', quoteAcceptedAt: today, invoiceNumber: 'INV-2026-0007', ...held }, '', null, true),
  H('cancelled, never a quote: its id is its number', { id: 'INV-2026-0003', status: 'cancelled', statusHistory: [], ...held }, '', null, true),
  H('a phone job cancelled before it had a number', { id: 'MOB-1', status: 'cancelled', statusHistory: [], numberOwed: 'PC-2', ...held }, '', null, false),
  H('cancelled, not a quote, its id no invoice number', { id: 'ORD-77', status: 'cancelled', statusHistory: [], ...held }, '', null, false),
  H('voided', { status: 'pending', invoiceNumber: 'INV-2026-0007', paymentStatus: 'voided', voidedAt: at, ...held }, '', null, false),
  H('split into parts before it had a number', { status: 'split', splitInto: ['a', 'b'], ...held }, '', null, false),
  H('sent under the quote\'s number by an older version: left as it is', { accountingPushedAt: at, status: 'pending', quoteAcceptedAt: today, invoiceNumber: 'INV-2026-0007' }, '', mark, false),
];
fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'store-paid-job-vectors.json'), JSON.stringify({ comes, files, days, button, pays, asks, claims, elsewhere, stuck, meets, holds }, null, 1) + '\n');
console.log(`${comes.length} payloads, ${files.length} jobs, ${days.length} days, ${button.length} buttons, ${pays.length} payments, ${asks.length} asks, ${claims.length} claims, ${meets.length} merges, ${holds.length} held`);
