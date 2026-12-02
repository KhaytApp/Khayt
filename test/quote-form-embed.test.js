'use strict';
/**
 * lib/quote-form-embed.js: the quote form's rules, as the desktop runs them.
 *
 * The cases in fixtures/quote-form-embed-cases.json are ALSO run against the
 * Mac's QuoteFormEmbed.swift (KhaytAppTests/QuoteFormEmbedParityTests), so the
 * desktop and the Mac accept, warn about and paste exactly the same things.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Q = require('../lib/quote-form-embed.js');
const cases = require('./fixtures/quote-form-embed-cases.json');

test('the shared cases: origins, tidy, problem, shared platforms, and the three snippets', () => {
  assert.equal(Q.MAX_ORIGINS, cases.maxOrigins);
  for (const [text, ok] of cases.isOrigin) assert.equal(Q.isOrigin(text), ok, JSON.stringify(text));
  for (const [text, out] of cases.tidy) assert.deepEqual(Q.tidy(text), out, JSON.stringify(text));
  for (const [list, want] of cases.problem) assert.deepEqual(Q.problem(list), want, JSON.stringify(list));
  for (const [list, want] of cases.sharedPlatformOrigins) assert.deepEqual(Q.sharedPlatformOrigins(list), want);
  for (const [link, lang, theme, want] of cases.page) assert.equal(Q.page(link, lang, theme), want);
  for (const [link, title, lang, theme, want] of cases.frame) assert.equal(Q.frame(link, title, lang, theme), want);
  for (const [link, shop, lang, theme, want] of cases.script) assert.equal(Q.script(link, shop, lang, theme), want);
});

test('tidy takes a list as well as the text area', () => {
  assert.deepEqual(Q.tidy([' https://a.example ', '', null]), ['https://a.example']);
});

test('the answer is read as the Mac reads it: every refusal has its own code, nothing throws', () => {
  const ok = { enabled: true, origins: ['https://a.example'] };
  assert.deepEqual(Q.answer(200, ok).state, { enabled: true, origins: ['https://a.example'] });
  assert.deepEqual(Q.answer(200, 'not json'), { failure: { code: 'malformed' } });
  assert.deepEqual(Q.answer(404, { reason: 'no-route' }), { failure: { code: 'not-available' } });
  // A 404 without no-route is NOT "not available yet": it is an error worth saying.
  assert.equal(Q.answer(404, {}).failure.code, 'http');
  assert.deepEqual(Q.answer(400, { reason: 'bad-embed', value: 'http://x' }), { failure: { code: 'bad-origin', value: 'http://x' } });
  assert.equal(Q.answer(400, { reason: 'other' }).failure.code, 'http');
  assert.deepEqual(Q.answer(401, {}), { failure: { code: 'unauthorised' } });
  assert.deepEqual(Q.answer(403, {}), { failure: { code: 'not-allowed' } });
  assert.deepEqual(Q.answer(402, { reason: 'plan-required' }), { failure: { code: 'plan-required' } });
  assert.deepEqual(Q.answer(500, { error: 'boom' }), { failure: { code: 'http', status: 500, error: 'boom' } });
  // The footer route: ANY 404 is the feature off, any 402 a plan, any 400 a refused setting.
  assert.deepEqual(Q.answer(404, {}, { footer: true }), { failure: { code: 'not-available' } });
  assert.deepEqual(Q.answer(402, {}, { footer: true }), { failure: { code: 'plan-required' } });
  assert.deepEqual(Q.answer(400, {}, { footer: true }), { failure: { code: 'bad-footer' } });
});

test('a missing field stays missing; only https links are kept; the footer switch only when it can be used', () => {
  const s = Q.readState({
    enabled: true, origins: ['https://a.example', 7], priceAvailable: false,
    files: { count: 3, bytes: 41e6, maxCount: 50, maxBytes: 2e9, maxFileBytes: 32 * 1048576 },
    month: { month: '2026-12', quotes: 12, requests: 4 },
    links: { page: 'https://cloud.khaytapp.com/q/s', frame: 'http://cloud.khaytapp.com/q/s/frame', script: 'javascript:alert(1)' },
    footer: { hide: true },
  });
  assert.deepEqual(s.origins, ['https://a.example']);
  assert.equal(s.priceAvailable, false);
  assert.equal('keepsFiles' in s, false, 'not said is not false');
  assert.equal(s.links.page, 'https://cloud.khaytapp.com/q/s');
  assert.equal(s.links.frame, undefined);
  assert.equal(s.links.script, undefined);
  assert.deepEqual(s.footer, { hide: true, canHide: false, shown: false });
  assert.equal(Q.footerOffered(s), true, 'hidden once: it can always be shown again');
  assert.equal(Q.footerOffered(Q.readState({ enabled: true, origins: [], footer: { hide: false, canHide: false } })), false);
  assert.equal(Q.footerOffered(Q.readState({ enabled: true, origins: [], footer: { canHide: true } })), true);
  assert.equal(Q.footerOffered(Q.readState({ enabled: true, origins: [] })), false, 'a cloud without the footer: no switch');
  assert.equal(Q.readState(null), null);
});

test('the module loads in a window as KhaytQuoteFormEmbed (no require)', () => {
  const vm = require('vm');
  const fs = require('fs');
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib/quote-form-embed.js'), 'utf8'), ctx);
  assert.equal(typeof ctx.KhaytQuoteFormEmbed.page, 'function');
});
