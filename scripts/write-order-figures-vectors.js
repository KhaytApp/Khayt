#!/usr/bin/env node
'use strict';
/**
 * test/fixtures/order-figures-vectors.json: the per-job money figures (#3134), worked out by the
 * shared lib exactly as the Mac's engine worked them out in JavaScript before the port to Swift
 * (KhaytEngine.orderFigures: lib/order-money.js + lib/tax.js + lib/order-payment.js's carry +
 * lib/business-scope.js + lib/currencies.js, every one of them bundled into the Mac engine).
 * The Swift twin (KhaytCore OrderFigures) replays every case; test/order-figures.test.js holds
 * this file to the rule (`--check`).
 *
 *   node scripts/write-order-figures-vectors.js           write
 *   node scripts/write-order-figures-vectors.js --check   exit 1 when the file is stale
 */
const fs = require('fs');
const path = require('path');
const lib = (f) => require(path.join(__dirname, '..', 'lib', f));
lib('currencies.js'); lib('business-scope.js'); lib('tax.js'); lib('order-money.js'); lib('order-payment.js');
const M = globalThis.KhaytOrderMoney, T = globalThis.KhaytTax;

/** The Mac's figures for one book: the composition KhaytEngine.orderFigures ran, line for line. */
function figures(rows, settings, clients, book) {
  const ctx = { settings, clients, orders: book };
  const out = {};
  for (const o of rows) {
    if (!o || !o.id) continue;
    const own = T.profileForOrder(o, ctx.settings || {});
    const split = T.computeTax(+o.price || 0, own);
    const kept = Math.max(0, (+o.price || 0) - M.orderCreditedRaw(o));
    out[o.id] = {
      billed: M.orderGrossRaw(o, ctx), net: split.subtotal, tax: split.taxTotal,
      owed: M.orderOwedRaw(o, ctx), due: M.orderDueRaw(o, ctx),
      earned: T.netOfTax(kept, own),
      cost: M.jobCost(o), costWithoutOverhead: M.jobCost(o, { overhead: false }),
      fx: (+o.fxRate > 0) ? +o.fxRate : 1,
    };
  }
  return out;
}

const SA = { currency: 'SAR', enableVat: true, vatRate: 15 };                              // legacy inclusive 15
const INC = { currency: 'SAR', tax: { mode: 'inclusive', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } };
const EXC = { currency: 'USD', tax: { mode: 'exclusive', rates: [{ id: 'st', label: 'Sales tax', percent: 8.25 }] } };
const EXC10 = { currency: 'SAR', tax: { mode: 'exclusive', rates: [{ id: 'vat', label: 'VAT', percent: 10 }] } };
const IN = { currency: 'INR', tax: { mode: 'exclusive', rates: [{ id: 'cgst', percent: 9 }, { id: 'sgst', percent: 9 }] } };
const COMPOUND = { currency: 'CAD', tax: { mode: 'inclusive', rates: [{ id: 'gst', percent: 5 }, { id: 'pst', percent: 7, compound: true }, { id: 'z', percent: 0 }, { id: 'bad', percent: -3 }, null] } };
const NONE = { currency: 'SAR' };
const stamp = (mode, percent, extra) => Object.assign({ mode, rates: [{ id: 'vat', label: 'VAT', percent }], vatNumber: '300000000000003', seller: { bizEn: 'Shop' }, name: 'VAT', registration: 'VAT No.' }, extra || {});

const cases = [];
/**
 * Expected from what the Mac READS: the case after a JSON round trip (undefined, NaN and -0 change on the way).
 * `{ throws }` when lib throws (the whole call fails), or when a figure is not finite: the engine's bridge
 * could not carry Infinity or NaN back, so that call failed too (#3182 review 4), and so does the port.
 */
function expectOf(rows, settings, clients, book) {
  try {
    const out = figures(rows, settings, clients, book);
    for (const f of Object.values(out)) for (const v of Object.values(f)) if (!Number.isFinite(v)) return { throws: 'NonFinite' };
    return out;
  } catch (e) { return { throws: e.constructor.name }; }
}
const add = (name, settings, clients, book, rows, risk) => {
  const c = JSON.parse(JSON.stringify({ settings, clients, orders: book, rows: rows || null }));
  cases.push(Object.assign({ name }, risk ? { risk } : {}, c, { expect: expectOf(c.rows || c.orders, c.settings, c.clients, c.orders) }));
};

add('legacy inclusive 15%: billed is the price, net and tax split out of it, half paid', SA, [], [
  { id: 'A', price: 115, paidAmount: 50, status: 'completed' },
  { id: 'B', price: 99.99, paidAmount: 0, status: 'pending' },
  { id: 'C', price: 1.005, status: 'pending' },
  { id: 'D', price: '230', paidAmount: '100.5', status: 'pending' },
]);
add('exclusive 8.25%: billed and owed carry the tax on top', EXC, [], [
  { id: 'A', price: 100, paidAmount: 0, status: 'pending' },
  { id: 'B', price: 100, paidAmount: 108.25, paidGross: true, paymentStatus: 'paid', status: 'completed' },
  { id: 'C', price: 100, paidAmount: 100, paymentStatus: 'paid', status: 'completed' },   // settled before tax on top
  { id: 'D', price: 100, paidAmount: 100, paymentStatus: 'partial', status: 'completed' },
  { id: 'E', price: 100, paidAmount: 60, giftCardDiscount: 40, paymentStatus: 'paid', status: 'completed' },
]);
add('several rates, compound, zero and broken rates', IN, [], [
  { id: 'A', price: 1000, status: 'pending' }, { id: 'B', price: 333.33, paidAmount: 10, status: 'pending' },
]);
add('compound inclusive, with a zero, a negative and a null rate dropped', COMPOUND, [], [
  { id: 'A', price: 117.6, status: 'pending' }, { id: 'B', price: 0.07, status: 'pending' },
]);
add('no tax at all', NONE, [], [{ id: 'A', price: 50, paidAmount: 20, status: 'pending' }, { id: 'B', price: -5, status: 'pending' }]);
add('a stamped job reads its invoice\'s tax, not today\'s; a malformed stamp falls back', EXC10, [], [
  { id: 'A', price: 1150, invoiceTax: stamp('inclusive', 15), paidAmount: 0, status: 'completed' },
  { id: 'B', price: 1000, invoiceTax: stamp('exclusive', 15), paidAmount: 1000, status: 'completed' },
  { id: 'C', price: 1000, invoiceTax: stamp('sideways', 15), status: 'completed' },
  { id: 'D', price: 1000, invoiceTax: stamp('inclusive', 150), status: 'completed' },
  { id: 'E', price: 1000, invoiceTax: Object.assign(stamp('inclusive', 15), { seller: 'x' }), status: 'completed' },
  { id: 'F', price: 1000, invoiceTax: stamp('inclusive', 0), status: 'completed' },
]);
add('credited jobs: an older note scaled up, a stamped note exact, credited in full, a credit above the price', EXC10, [], [
  { id: 'A', price: 100, creditNotes: [{ amount: 50 }], status: 'completed' },
  { id: 'B', price: 1742.37, creditNotes: [{ amount: 17.83, vat: { net: 17.83, vat: 2.68, total: 20.51, percent: 15, mode: 'exclusive' } }], status: 'completed' },
  { id: 'C', price: 100, creditNotes: [{ amount: 100, vat: { net: 100, vat: 10, total: 110, percent: 10, mode: 'exclusive' } }], status: 'completed' },
  { id: 'D', price: 100, creditNotes: [{ amount: 60 }, { amount: '50' }], status: 'completed' },
  { id: 'E', price: 100, creditNotes: [{ amount: 40, vat: { net: 40, vat: 5, total: 46, percent: 10, mode: 'exclusive' } }], status: 'completed' },
  { id: 'F', price: 100, creditNotes: [{ amount: 30 }], creditedAt: '2026-12-01T00:00:00.000Z', status: 'completed' },
  { id: 'G', price: 100, creditNotes: null, status: 'completed' },
]);
add('in a customer\'s currency: the frozen rate, a missing rate, a client\'s currency, a yen sub-unit, a dinar sub-unit', { currency: 'SAR', enableVat: true, vatRate: 15, exchangeRates: { USD: 3.75 } },
  [{ id: 'C1', currency: 'USD' }, { id: 'C2', currency: 'JPY' }, { id: 'C3', currency: 'KWD' }], [
  { id: 'A', price: 100, currency: 'USD', fxRate: 3.75, paidAmount: 0, status: 'pending' },
  { id: 'B', price: 100, clientId: 'C1', paidAmount: 50, status: 'pending' },
  { id: 'C', price: 1000.4, clientId: 'C2', paidAmount: 1000, status: 'pending' },
  { id: 'D', price: 1000.6, clientId: 'C2', paidAmount: 1000, status: 'pending' },
  { id: 'E', price: 10.0046, clientId: 'C3', paidAmount: 10, status: 'pending' },
  { id: 'F', price: 10.0044, clientId: 'C3', paidAmount: 10, status: 'pending' },
  { id: 'G', price: 100, currency: 'EUR', fxRate: 'x', status: 'pending' },
  { id: 'H', price: 100, currency: 'EUR', fxRate: -4, status: 'pending' },
  { id: 'I', price: 0.004, status: 'pending' },
]);
add('nothing owed: a quote, cancelled, voided, a split parent, not business', SA, [], [
  { id: 'Q', price: 100, status: 'quote' }, { id: 'X', price: 100, status: 'cancelled' },
  { id: 'V', price: 100, voidedAt: '2026-12-01T00:00:00.000Z', paidAmount: 20, status: 'completed' },
  { id: 'S', price: 100, status: 'split', splitInto: ['S1', 'S2'] }, { id: 'S1', price: 50, status: 'pending', parentId: 'S' },
  { id: 'S0', price: 100, status: 'split', splitInto: [] },
  { id: 'N', price: 100, nonBusiness: true, status: 'pending' },
  { id: 'P', price: 100, paidAmount: 250, status: 'completed' },
]);
{
  const old = { id: 'OLD', price: 100, paidAmount: 100, voidedAt: '2026-12-01T00:00:00.000Z', currency: 'SAR', status: 'completed' };
  const keep = { id: 'KEPT', price: 50, paidAmount: 50, overpaid: { receipts: [{ key: 'k', amount: 20 }] }, currency: 'SAR', status: 'completed' };
  add('money carried from a voided invoice: counts, capped, wrong currency, its source missing or not voided, from overpaid', SA, [], [
    old, keep,
    { id: 'NEW', price: 115, currency: 'SAR', carriedFrom: { jobId: 'OLD', amount: 40, currency: 'SAR', at: '2026-12-02', id: 'c1' }, status: 'pending' },
    { id: 'CAP', price: 30, paidAmount: 10, currency: 'SAR', carriedFrom: { jobId: 'OLD', amount: 40, currency: 'SAR', at: '2026-12-03', id: 'c2' }, status: 'pending' },
    { id: 'CUR', price: 100, currency: 'USD', fxRate: 3.75, carriedFrom: { jobId: 'OLD', amount: 40, currency: 'SAR', id: 'c3' }, status: 'pending' },
    { id: 'MISS', price: 100, currency: 'SAR', carriedFrom: { jobId: 'GONE', amount: 40, currency: 'SAR', id: 'c4' }, status: 'pending' },
    { id: 'LIVE', price: 100, currency: 'SAR', carriedFrom: { jobId: 'KEPT', amount: 10, currency: 'SAR', id: 'c5' }, status: 'pending' },
    { id: 'OVER', price: 100, currency: 'SAR', carriedFrom: { jobId: 'KEPT', amount: 10, currency: 'SAR', id: 'c6', sourceKind: 'overpaid' }, status: 'pending' },
    { id: 'QQ', price: 100, currency: 'SAR', carriedFrom: { jobId: 'OLD', amount: 40, currency: 'SAR', id: 'c7' }, status: 'quote' },
    { id: 'NOCUR', price: 100, carriedFrom: { jobId: 'OLD', amount: 40, id: 'c8' }, status: 'pending' },
    { id: 'EXC', price: 100, currency: 'SAR', carriedFrom: { jobId: 'OLD', amount: 40, currency: 'SAR', id: 'c9' }, paidAmount: 100, paymentStatus: 'paid', status: 'completed' },
  ]);
}
add('the same carries read without the book (the Mac\'s default empty book): none counts', SA, [], [],
  [{ id: 'NEW', price: 115, currency: 'SAR', carriedFrom: { jobId: 'OLD', amount: 40, currency: 'SAR', id: 'c1' }, status: 'pending' }]);
add('cost: parts, components, overhead, labour and packaging, negatives ignored, text read as numbers', NONE, [], [
  { id: 'A', price: 100, parts: [{ baseCost: 10 }, { baseCost: '5.5' }, { baseCost: -3 }, null, {}], componentsCost: 4, overheadCost: 6, labourCost: 7, packagingCost: 1, status: 'pending' },
  { id: 'B', price: 100, parts: 'x', componentsCost: -4, overheadCost: '2', status: 'pending' },
  { id: 'C', price: 100, status: 'pending' },
]);
add('rows the figures skip or overwrite: no id, null, a duplicate id (the later wins), a number id', SA, [], [
  null, { price: 5 }, { id: '', price: 5 }, { id: 0, price: 5 },
  { id: 'A', price: 10, status: 'pending' }, { id: 'A', price: 20, status: 'pending' }, { id: 7, price: 30, status: 'pending' },
]);


// ── The #3182 review's cases (Fable, Dec 9): 18 more, written from lib the same way. ────────────
const addR = (name, risk, settings, clients, book, rows) => add(name, settings, clients, book, rows, risk);
const INC15 = { currency: 'SAR', tax: { mode: 'inclusive', rates: [{ id: 'vat', percent: 15 }] } };
const rstamp = (mode, rates, extra) => Object.assign({ mode, rates, vatNumber: '300000000000003', seller: { bizEn: 'Shop' }, name: 'VAT', registration: 'VAT No.' }, extra || {});
const P = (id, extra) => Object.assign({ id, price: 100, status: 'pending' }, extra);
addR('numbers written as text or as other things in price and paid', 'JSSemantics.number vs Number(): 0b/0o literals and a BOM read as numbers in JavaScript', INC15, [], [
  P('sp', { price: ' 12.50 ', paidAmount: '\t2\n' }), P('exp', { price: '1e2', paidAmount: '5E1' }), P('hex', { price: '0x10' }), P('bin', { price: '0b101' }), P('oct', { price: '0o17' }),
  P('bom', { price: '﻿12' }), P('nbsp', { price: ' 12' }), P('junk', { price: '12abc', paidAmount: 'abc' }), P('comma', { price: '1,5' }), P('dot', { price: '.5', paidAmount: '5.' }),
  P('plus', { price: '+7', paidAmount: '-0' }), P('bool', { price: true, paidAmount: false }), P('arr1', { price: [7], paidAmount: [] }), P('arr2', { price: [1, 2] }), P('obj', { price: {} }),
  P('null', { price: null, paidAmount: null }), P('missing', { price: undefined }), P('neg', { price: -50, paidAmount: -10 }), P('negpaid', { price: 50, paidAmount: -10, giftCardDiscount: '-5' }),
  P('tiny', { price: 1e-7 }), P('big', { price: 1e15 + 0.3 }), P('half', { price: 1.005 }), P('half2', { price: 2.675 }), P('half3', { price: 1.115 }),
]);
addR('rates: text percents, compound chains, a drift put on the largest line, a mode that is not one', 'computeTax drift and compound order; Number(percent)', { currency: 'CAD', tax: { mode: 'exclusive', rates: [{ percent: '5' }, { percent: '9.975', compound: 1 }, { percent: ' 0.5 ', compound: 'yes' }, { percent: null }, { percent: true }, { percent: 'x' }, 'str', [5], { percent: [3] }] } }, [], [
  P('A', { price: 33.33 }), P('B', { price: 0.01 }), P('C', { price: 99999.995 }), P('D', { price: 10, paidAmount: 11.6 }),
]);
addR('three inclusive rates where the parts round a cent away from the whole', 'the drift goes on the FIRST largest tax line', { currency: 'SAR', tax: { mode: 'inclusive', rates: [{ percent: 3.33 }, { percent: 3.33 }, { percent: 3.34 }] } }, [], [
  P('A', { price: 0.05 }), P('B', { price: 0.1 }), P('C', { price: 1 }), P('D', { price: 7.77 }), P('E', { price: 123.45 }),
]);
addR('settings shapes: tax without a list falls to the legacy switches; switches as text', 'profileFromSettings', { currency: 'SAR', tax: { mode: 'exclusive', rates: 'none' }, enableVat: 'yes', vatRate: ' 15 ' }, [], [P('A'), P('B', { price: 230, paidAmount: 30 })]);
addR('settings shapes: tax is a list; vatRate not a number; mode in capitals', 'profileFromSettings', { currency: 'SAR', tax: [{ percent: 5 }], enableVat: true, vatRate: '15%' }, [], [P('A')]);
addR('settings shapes: mode EXCLUSIVE in capitals is inclusive', 'mode is matched exactly', { currency: 'SAR', tax: { mode: 'EXCLUSIVE', rates: [{ percent: 10 }] } }, [], [P('A')]);
addR('stamps: compound stamp, two-rate stamp, a stamp whose rates are text, stamp beside different live tax, stamp of no tax', 'stamped vs live', EXC10, [], [
  P('cmp', { invoiceTax: rstamp('inclusive', [{ id: 'a', label: 'A', percent: 5 }, { id: 'b', label: 'B', percent: 9.975, compound: true }]) }),
  P('two', { invoiceTax: rstamp('exclusive', [{ id: 'a', label: 'A', percent: 9 }, { id: 'b', label: 'B', percent: 9 }]), paidAmount: 18 }),
  P('txt', { invoiceTax: rstamp('exclusive', [{ id: 'a', label: 'A', percent: '15' }]) }),
  P('none', { invoiceTax: rstamp('inclusive', []) }), P('arr', { invoiceTax: [] }), P('str', { invoiceTax: 'x' }),
  P('eleven', { invoiceTax: rstamp('inclusive', Array.from({ length: 11 }, (_, i) => ({ id: 'r' + i, label: 'R', percent: 1 }))) }),
  P('sum100', { invoiceTax: rstamp('exclusive', [{ id: 'a', label: 'A', percent: 60 }, { id: 'b', label: 'B', percent: 40 }]) }),
  P('novat', { invoiceTax: { mode: 'inclusive', rates: [{ id: 'a', label: 'A', percent: 15 }], seller: {} } }),
]);
const vat = (net, v, total, percent, mode) => ({ net, vat: v, total, percent, mode });
addR('credit notes on a tax-on-top job: stamps that are and are not usable, mixed with older notes', 'stampedCreditTotal; older notes scaled once and rounded once', EXC10, [], [
  P('mix', { creditNotes: [{ amount: 10 }, { amount: 20, vat: vat(20, 2, 22, 10, 'exclusive') }, { amount: 5.555 }] }),
  P('vatOverTotal', { creditNotes: [{ amount: 20, vat: vat(20, 30, 22, 10, 'exclusive') }] }),
  P('noSum', { creditNotes: [{ amount: 20, vat: vat(20, 2, 22.001, 10, 'exclusive') }] }),
  P('sumEdge', { creditNotes: [{ amount: 20, vat: vat(20, 2, 22.0005, 10, 'exclusive') }] }),
  P('farAmount', { creditNotes: [{ amount: 20.06, vat: vat(20, 2, 22, 10, 'exclusive') }] }),
  P('nearAmount', { creditNotes: [{ amount: 20.05, vat: vat(20, 2, 22, 10, 'exclusive') }] }),
  P('inclStamp', { creditNotes: [{ amount: 22, vat: vat(20, 2, 22, 10, 'inclusive') }] }),
  P('noPercent', { creditNotes: [{ amount: 20, vat: { net: 20, vat: 2, total: 22, mode: 'exclusive' } }] }),
  P('textStamp', { creditNotes: [{ amount: 20, vat: { net: '20', vat: '2', total: '22', percent: '10', mode: 'exclusive' } }] }),
  P('nullStamp', { creditNotes: [{ amount: 20, vat: { net: null, vat: null, total: null, percent: null, mode: 'exclusive' } }] }),
  P('arrStamp', { creditNotes: [{ amount: 20, vat: [] }] }),
  P('fullStamped', { creditNotes: [{ amount: 60 }, { amount: 40, vat: vat(40, 4, 44, 10, 'exclusive') }] }),
  P('fullOlder', { creditNotes: [{ amount: 60 }, { amount: 40 }] }),
  P('almostFull', { creditNotes: [{ amount: 99.9999995, vat: vat(99.9999995, 10, 109.9999995, 10, 'exclusive') }] }),
  P('junkNotes', { creditNotes: [null, 5, 'x', [], { amount: 'abc' }, { amount: -5 }, { amount: '7.5' }, true] }),
  P('negNote', { creditNotes: [{ amount: -30 }] }), P('emptyList', { creditNotes: [] }), P('zero', { creditNotes: 0 }), P('emptyText', { creditNotes: '' }),
  P('paidAndCredited', { paidAmount: 55, paidGross: true, creditNotes: [{ amount: 50 }] }),
]);
addR('a creditNotes that is an object: lib throws, so the whole call fails', 'NotAList', EXC10, [], [P('A'), P('B', { creditNotes: {} })]);
addR('a creditNotes that is text: lib throws', 'NotAList', EXC10, [], [P('B', { creditNotes: 'x' })]);
addR('a creditNotes that is a number: lib throws', 'NotAList', EXC10, [], [P('B', { creditNotes: 5 })]);
addR('settled before tax on top: at, just under and just over the half-cent line; with a gift card and a credit', 'tendered + 0.005 >= price in doubles', EXC10, [], [
  P('at', { paidAmount: 99.995, paymentStatus: 'paid' }), P('under', { paidAmount: 99.99, paymentStatus: 'paid' }), P('under2', { paidAmount: 99.9949, paymentStatus: 'paid' }),
  P('gift', { paidAmount: 50, giftCardDiscount: 49.995, paymentStatus: 'paid' }), P('credit', { paidAmount: 50, creditNotes: [{ amount: 50 }], paymentStatus: 'paid' }),
  P('grossTrue', { paidAmount: 100, paidGross: true, paymentStatus: 'paid' }), P('grossText', { paidAmount: 100, paidGross: 'true', paymentStatus: 'paid' }), P('zeroPrice', { price: 0, paymentStatus: 'paid' }),
]);
addR('half a unit of the job\'s currency: yen, dinar, riyal, an unknown code, a code in small letters, a code that is a number', 'underHalfUnit grid and minorDigits', { currency: 'SAR' },
  [{ id: 'cj', currency: 'jpy' }, { id: 7, currency: 'KWD' }, { id: '7', currency: 'JPY' }], [
  P('jpyHalf', { price: 1000.5, paidAmount: 1000, currency: 'JPY' }), P('jpyUnder', { price: 1000.4999, paidAmount: 1000, currency: 'JPY' }), P('jpySmall', { price: 1000.5, paidAmount: 1000, clientId: 'cj' }),
  P('kwdHalf', { price: 10.0005, paidAmount: 10, currency: 'KWD' }), P('kwdUnder', { price: 10.00049, paidAmount: 10, currency: 'KWD' }), P('kwdSmall', { price: 10.0005, paidAmount: 10, currency: 'kwd' }),
  P('sarHalf', { price: 10.005, paidAmount: 10 }), P('sarUnder', { price: 10.0049, paidAmount: 10 }), P('unknown', { price: 10.004, paidAmount: 10, currency: 'XXX' }), P('numCode', { price: 10.004, paidAmount: 10, currency: 5 }),
  P('idNumber', { price: 10.004, paidAmount: 10, clientId: 7 }), P('idText', { price: 1000.4, paidAmount: 1000, clientId: '7' }), P('idMissing', { price: 10.004, paidAmount: 10, clientId: 'nobody' }),
]);
addR('the same letters spelt two ways (é as one code unit, and as e + accent): JavaScript says they differ', 'Swift String == is canonical equivalence; === is by UTF-16 unit', { currency: 'SAR' },
  [{ id: 'café', currency: 'KWD' }], [
  P('sameSpelling', { price: 10.004, paidAmount: 10, clientId: 'café' }), P('otherSpelling', { price: 10.004, paidAmount: 10, clientId: 'café' }),
  { id: 'OLDé', price: 100, paidAmount: 100, voidedAt: '2026-12-01T00:00:00.000Z', currency: 'SAR', status: 'completed' },
  P('carryOther', { price: 115, currency: 'SAR', carriedFrom: { jobId: 'OLDé', amount: 40, currency: 'SAR', id: 'c1' } }),
  P('carrySame', { price: 115, currency: 'SAR', carriedFrom: { jobId: 'OLDé', amount: 40, currency: 'SAR', id: 'c2' } }),
]);
{ const old = { id: 'OLD', price: 100, paidAmount: 100, voidedAt: '2026-12-01T00:00:00.000Z', currency: 'SAR', status: 'completed' };
  const cred = { id: 'CRED', price: 100, paidAmount: 100, creditedAt: '2026-12-01T00:00:00.000Z', creditNotes: [{ amount: 100 }], status: 'completed' };
  const C = (id, carry, extra) => P(id, Object.assign({ currency: 'SAR', carriedFrom: Object.assign({ jobId: 'OLD', currency: 'SAR', id: 'c-' + id }, carry) }, extra));
  addR('carries: text and fils amounts, the cap\'s half-fils line, a credited source, onto a tax-on-top job with a credit note, odd fields', 'effectiveCarry cap (counts + 0.0005 < amount) and milli', EXC10, [], [
    old, cred, { price: 5, status: 'pending' },
    C('text', { amount: '40.0004' }), C('fils', { amount: 40.0006 }), C('capAt', { amount: 60.0005 }, { paidAmount: 50 }), C('capOver', { amount: 60.001 }, { paidAmount: 50 }), C('capUnder', { amount: 60.0004 }, { paidAmount: 50 }),
    C('fromCredited', { jobId: 'CRED', amount: 30 }), C('withNote', { amount: 20 }, { creditNotes: [{ amount: 50 }] }), C('withGift', { amount: 20 }, { giftCardDiscount: 95 }),
    C('zero', { amount: 0 }), C('neg', { amount: -5 }), C('junk', { amount: 'x' }), C('curNumber', { amount: 10, currency: 5 }), C('curLower', { amount: 10, currency: 'sar' }),
    C('noJobId', { jobId: undefined, amount: 10 }), C('nullJobId', { jobId: null, amount: 10 }), C('cancelled', { amount: 10 }, { status: 'cancelled' }), C('credited', { amount: 10 }, { creditedAt: 'x' }),
    P('arrCarry', { currency: 'SAR', carriedFrom: [] }), P('textCarry', { currency: 'SAR', carriedFrom: 'OLD' }),
    C('overpaidKind', { jobId: 'text', amount: 5, sourceKind: 'overpaid' }), C('paidInFull', { amount: 40 }, { paidAmount: 110, paidGross: true }),
  ]); }
addR('ids: numbers, a fraction, a very large number, true, lists, an object, the same key as text and number, __proto__', 'String(id) as the key; later row wins; JavaScript drops an id of __proto__', INC15, [], [
  P(1.5, { price: 1 }), P(1e21, { price: 2 }), P(-0, { price: 3 }), P(true, { price: 4 }), P(['a', 'b'], { price: 5 }), P([], { price: 6 }), P({}, { price: 7 }), P(7, { price: 8 }), P('7', { price: 9 }),
  P('__proto__', { price: 10 }), P('constructor', { price: 11 }), P(' ', { price: 12 }), P(NaN, { price: 13 }),
]);
addR('costs and fx: junk in every field', 'jobCost and fx', { currency: 'SAR' }, [], [
  P('A', { parts: [{ baseCost: '0x10' }, { baseCost: [2] }, { baseCost: true }, 5, 'x', [], { baseCost: null }, { baseCost: 0.1 }, { baseCost: 0.2 }], componentsCost: '1e1', overheadCost: true, labourCost: [3], packagingCost: ' 2 ', fxRate: '3.75' }),
  P('B', { parts: {}, fxRate: 0 }), P('C', { parts: null, fxRate: true }), P('D', { fxRate: [4] }), P('E', { fxRate: '0x2' }), P('F', { fxRate: null, overheadCost: -1, labourCost: 'x' }),
]);
addR('status and flags: text and other values where a flag is expected', 'truthiness of voidedAt, nonBusiness === true, status split', EXC10, [], [
  P('void0', { voidedAt: 0 }), P('voidText', { voidedAt: 'x' }), P('nbText', { nonBusiness: 'true' }), P('nb1', { nonBusiness: 1 }), P('nbTrue', { nonBusiness: true }),
  P('splitText', { status: 'split', splitInto: 'S1' }), P('splitOne', { status: 'split', splitInto: [null] }), P('statusNum', { status: 5 }), P('cred0', { creditedAt: '' }), P('credObj', { creditedAt: {} }),
]);

add('a job that froze three money digits (moneyDigits: 3, #3136): read as today until that lands', SA, [], [
  { id: 'M3', price: 10.0045, paidAmount: 10, moneyDigits: 3, status: 'pending' },
  { id: 'M3x', price: 100.125, moneyDigits: 3, invoiceTax: stamp('inclusive', 15), status: 'pending' },
]);
add('a price that is not finite ("Infinity"): the old bridge could not carry it, so the call fails', SA, [], [
  { id: 'A', price: 10, status: 'pending' }, { id: 'INF', price: 'Infinity', status: 'pending' },
]);
add('the same id spelt two ways is two jobs in JavaScript, and a carry must name its source exactly', { currency: 'SAR' }, [{ id: 'caf\u00e9', currency: 'KWD' }], [
  { id: 'A', price: 10.004, paidAmount: 10, clientId: 'cafe\u0301', status: 'pending' },
  { id: 'B', price: 10.004, paidAmount: 10, clientId: 'caf\u00e9', status: 'pending' },
]);
const out = { note: 'Written by scripts/write-order-figures-vectors.js from lib. Do not edit by hand.', cases };
const file = path.join(__dirname, '..', 'test', 'fixtures', 'order-figures-vectors.json');
const text = JSON.stringify(out, null, 1) + '\n';
if (process.argv.includes('--check')) {
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) { console.error('order-figures vectors: stale; run node scripts/write-order-figures-vectors.js'); process.exit(1); }
  console.log('order-figures vectors: up to date');
} else {
  fs.writeFileSync(file, text);
  console.log('wrote ' + cases.length + ' cases, ' + cases.reduce((s, c) => s + Object.keys(c.expect).length, 0) + ' jobs');
}
module.exports = { figures };
