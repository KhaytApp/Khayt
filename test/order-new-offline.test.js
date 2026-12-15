'use strict';
/**
 * `newOrder` with `ctx.offline === true`: a phone writing its own book.
 *
 * The phone never writes `settings` back (no outbox carries them), so a number
 * allocated from its copy would be issued again by the computer that owns the
 * counter: a duplicated TAX invoice number. Offline, nothing is allocated, no
 * counter moves, and the id is the counter-free form the phone's offline New
 * order has always minted (iOS `BookWriter.orderRecord`). Without the flag,
 * every byte is as before.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../lib/pricing.js');
require('../lib/working-week.js');
require('../lib/calculator-cost.js');
const N = require('../lib/order-new.js');
const D = require('../lib/record-duplicate.js');

const NOW = new Date('2026-09-04T09:15:00.000Z');
const tokens = () => ({
  tracking: new Uint8Array(16).fill(0xab),
  quoteApproval: new Uint8Array(16).fill(0xcd),
  id: new Uint8Array([0x0f, 0xa1, 2, 3]),
});
const CART = [{ name: 'a', material: 'PLA', baseCost: 100, printTime: 4, qty: 1 }];
const base = (over) => Object.assign({ parts: CART, project: 'Job', margin: 0 }, over || {});
const SHOP = () => ({
  invNumNext: 42, invNumYear: 2026, quoteNumNext: 7, quoteNumYear: 2026,
  vatRate: 15, enableZatca: true, businessName: 'Shop', currency: 'SAR',
});
const BOOK = [{ id: 'INV-2026-0041-ab12', jobNumber: 'INV-2026-0041', invoiceNumber: 'INV-2026-0041', status: 'pending' }];
const run = (input, settings, extra) =>
  N.newOrder(input, Object.assign({ settings, orders: BOOK, now: NOW, tokens: tokens() }, extra || {}));

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('without the flag, and with offline: false or anything but true, nothing changes', () => {
  const rnd = mulberry32(20261215);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  for (let i = 0; i < 500; i++) {
    const input = base({
      asQuote: rnd() < 0.4,
      margin: Math.round(rnd() * 60),
      depositAmount: rnd() < 0.3 ? Math.round(rnd() * 50) : 0,
      shippingCost: rnd() < 0.3 ? Math.round(rnd() * 40) : 0,
      extraLines: rnd() < 0.3 ? [{ label: 'Design', amount: 20 }, { label: 'Fee', pct: 5 }] : [],
      parts: [{ name: 'p', material: pick(['PLA', 'PETG', '']), baseCost: Math.round(rnd() * 30000) / 100,
                printTime: Math.round(rnd() * 2000) / 100, qty: 1 + Math.floor(rnd() * 4) }],
    });
    const settings = Object.assign(SHOP(), {
      invNumNext: 1 + Math.floor(rnd() * 40), invNumYear: rnd() < 0.2 ? 2025 : 2026,
      invNumFormat: rnd() < 0.2 ? '{prefix}/{year}/{seq4}' : undefined,
      invPrefix: rnd() < 0.2 ? 'ORD' : undefined,
    });
    const want = JSON.parse(JSON.stringify(settings));
    const plain = run(input, want);
    for (const offline of [false, undefined, 'true', 1, null]) {
      const s = JSON.parse(JSON.stringify(settings));
      const got = run(input, s, { offline });
      assert.deepEqual(got, plain, `offline: ${String(offline)} changed the record`);
      assert.deepEqual(s, want, `offline: ${String(offline)} changed the counters`);
    }
  }
});

test('an offline order: the phone\'s own id form, no number, and no counter moved', () => {
  const settings = SHOP();
  const before = JSON.parse(JSON.stringify(settings));
  const order = run(base(), settings, { offline: true });
  assert.equal(order.id, `INV-2026-${NOW.getTime()}-0fa1`);
  assert.equal(order.jobNumber, undefined);
  assert.ok(!('jobNumber' in order));
  assert.equal(order.invoiceNum, null);
  assert.equal(order.invoiceNumber, null);
  assert.equal(order.invoiceTax, undefined, 'unnumbered: no issue stamp (#3255)');
  assert.deepEqual(settings, before, 'the phone never writes settings back, so none may move');
  // Everything but the numbering is the job an online newOrder makes.
  const online = run(base(), SHOP());
  for (const k of ['price', 'status', 'parts', 'trackingToken', 'dueDate', 'materials']) {
    if (k === 'parts') {
      assert.deepEqual(order.parts.map(({ id, ...p }) => p), online.parts.map(({ id, ...p }) => p));
    } else assert.deepEqual(order[k], online[k], k);
  }
  // Its part ids are built from its own id.
  assert.ok(order.parts.every((p) => typeof p.id === 'string' && p.id.length > 0));
});

test('the id is the one iOS BookWriter.orderRecord mints: prefix, year, ms, four hex', () => {
  const settings = Object.assign(SHOP(), { invPrefix: 'ORD', quotePrefix: 'Q' });
  assert.match(run(base(), settings, { offline: true }).id, /^ORD-2026-\d{13}-[0-9a-f]{4}$/);
  assert.match(run(base({ asQuote: true }), settings, { offline: true }).id, /^Q-2026-\d{13}-[0-9a-f]{4}$/);
  // With no bytes it still has a tag.
  const bare = N.newOrder(base(), { settings: SHOP(), orders: [], now: NOW, tokens: {}, offline: true });
  assert.match(bare.id, /^INV-2026-\d{13}-[0-9a-f]{4}$/);
});

test('an offline quote: no quote number, and the quote counter does not move', () => {
  const settings = SHOP();
  const before = JSON.parse(JSON.stringify(settings));
  const quote = run(base({ asQuote: true }), settings, { offline: true });
  assert.equal(quote.id, `QUO-2026-${NOW.getTime()}-0fa1`);
  assert.ok(!('jobNumber' in quote));
  assert.equal(quote.invoiceNumber, null);
  assert.equal(quote.status, 'quote');
  assert.equal(typeof quote.quoteApprovalToken, 'string');
  assert.deepEqual(settings, before);
});

test('an offline copy of a converted quote is a plain order, unnumbered', () => {
  const accepted = {
    id: 'QUO-2026-0003-x1y2', jobNumber: 'QUO-2026-0003', invoiceNumber: 'INV-2026-0040',
    status: 'completed', quoteAcceptedAt: '2026-08-01', project: 'Bracket', parts: CART,
  };
  const input = Object.assign(D.job(accepted), { margin: 0 });
  assert.ok(!input.asQuote, 'a converted quote copies as an order');
  const settings = SHOP();
  const before = JSON.parse(JSON.stringify(settings));
  const copy = run(input, settings, { offline: true });
  assert.match(copy.id, /^INV-2026-\d{13}-0fa1$/);
  assert.equal(copy.invoiceNumber, null);
  assert.ok(!copy.quoteAcceptedAt);
  assert.equal(N.beganAsQuote(copy, settings), false);
  assert.deepEqual(settings, before);
});

test('later, the computer that owns the counter numbers it the existing way', () => {
  const settings = SHOP();
  const order = run(base(), JSON.parse(JSON.stringify(settings)), { offline: true });
  const quote = run(base({ asQuote: true }), JSON.parse(JSON.stringify(settings)), { offline: true });
  const book = BOOK.concat([order, quote]);

  // A plain job's id is its invoice number: owed nothing, as every phone-made job before.
  assert.equal(N.invoiceNumberOwed(order, settings), false);
  const s1 = JSON.parse(JSON.stringify(settings));
  assert.equal(N.ensureInvoiceNumber(order, s1, 2026, book, []), null);
  assert.deepEqual(s1, settings);

  // A quote accepted on the Mac takes the next number from the counter.
  quote.status = 'pending';
  quote.quoteAcceptedAt = '2026-09-05';
  const s2 = JSON.parse(JSON.stringify(settings));
  assert.equal(N.ensureInvoiceNumber(quote, s2, 2026, book, []), 'INV-2026-0042');
  assert.equal(quote.invoiceNumber, 'INV-2026-0042');
  assert.equal(s2.invNumNext, 43);

  // And the 13-digit ids never drag the counter: the next online job is 0043 (past the quote's
  // 0042), not a number in the trillions.
  const s3 = JSON.parse(JSON.stringify(settings));
  const next = N.newOrder(base(), { settings: s3, orders: book, now: NOW, tokens: tokens() });
  assert.equal(next.invoiceNumber, 'INV-2026-0043');
  assert.equal(s3.invNumNext, 44);
});
