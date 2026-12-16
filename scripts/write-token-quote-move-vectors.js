#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/token-quote-move-vectors.json: what lib/lan-rest.js orderPatch does with a
 * status move when an API token authorised the request (ctx.viaToken) and when it did not (a phone,
 * already role-checked, or the owner PIN). The Mac replays them through engine.lanRest("orderPatch").
 *   node scripts/write-token-quote-move-vectors.js
 */
const fs = require('fs');
const path = require('path');
const LR = require('../lib/lan-rest.js');

const book = (status, extra) => ({ settings: { currency: 'SAR', invoicePrefix: 'INV-' },
  printLog: [Object.assign({ id: 'J1', project: 'Lamp', status, price: 500, paidAmount: 0, date: '2026-12-01' }, extra || {})], clients: [] });
const CASES = [
  { name: 'a token moves a quote to pending: refused, no invoice number', from: 'quote', to: 'pending', viaToken: true },
  { name: 'a token sends a job back to quote: 400, quote is not a status this route takes (so no token reaches it)', from: 'pending', to: 'quote', viaToken: true },
  // Since J11 B2 the route takes 'cancelled'; a token declining a quote is refused as any token's quote move is.
  { name: 'a token declines a quote: refused, quotes:write', from: 'quote', to: 'cancelled', viaToken: true },
  { name: 'a token cancels a job: refused, orders:cancel is no token\'s scope', from: 'pending', to: 'cancelled', viaToken: true },
  { name: 'a token moves an order along (pending to printing): allowed', from: 'pending', to: 'printing', viaToken: true },
  { name: 'not a token (a role-checked phone or the PIN) moves a quote to pending: allowed, numbered', from: 'quote', to: 'pending', viaToken: false },
  { name: 'a token moves a HELD quote (On hold, quote attached, no yes) to pending: refused, it is still a quote (#3166 review)', from: 'on_hold', extra: { hasQuote: true }, to: 'pending', viaToken: true },
  { name: 'a token moves a held quote to completed: refused', from: 'on_hold', extra: { hasQuote: true }, to: 'completed', viaToken: true },
  { name: 'a token moves a held job whose quote was accepted: allowed, an order', from: 'on_hold', extra: { hasQuote: true, quoteAcceptedAt: '2026-12-01' }, to: 'pending', viaToken: true },
];
const vectors = CASES.map((c) => {
  const cur = book(c.from, c.extra);
  const out = LR.orderPatch(cur, 'J1', { status: c.to }, { nowMs: Date.UTC(2026, 11, 8, 12), viaToken: c.viaToken });
  return { name: c.name, from: c.from, extra: c.extra || {}, to: c.to, viaToken: c.viaToken, status: out.status,
    required: out.body && out.body.required ? out.body.required : null };
});
const file = path.join(__dirname, '..', 'test', 'fixtures', 'token-quote-move-vectors.json');
fs.writeFileSync(file, JSON.stringify({ about: 'lib/lan-rest.js orderPatch: an API token cannot move a job into or out of quote (#3154 review). Written by scripts/write-token-quote-move-vectors.js.', vectors }, null, 2) + '\n');
console.log(vectors.map((v) => `${v.status} ${v.required || ''} — ${v.name}`).join('\n'));
