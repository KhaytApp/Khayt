'use strict';
/**
 * renderer/quote-form-embed.js: the card's states and its saves, in jsdom with
 * the real shared rule (lib/quote-form-embed.js) and a stubbed cloud.
 * Figma 7Iqw0GcrLLRW7CLDEhTa1P, frames A (160:154) and C (162:496).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const LIB = fs.readFileSync(path.join(__dirname, '../lib/quote-form-embed.js'), 'utf8');
const CARD = fs.readFileSync(path.join(__dirname, '../renderer/quote-form-embed.js'), 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 0));

const STATE = {
  enabled: false, origins: ['https://shop.example'], priceAvailable: false,
  files: { count: 3, maxCount: 50, bytes: 41 * 1048576, maxBytes: 2 * 1073741824, maxFileBytes: 32 * 1048576 },
  month: { quotes: 12, requests: 4 },
  links: { page: 'https://cloud.khaytapp.com/q/shop-1', frame: 'https://cloud.khaytapp.com/q/shop-1/frame', script: 'https://cloud.khaytapp.com/embed.js' },
  footer: { hide: false, canHide: true },
};

function card({ cloud = { url: 'https://cloud.example', shopId: 'shop-1', token: 'tok', role: 'owner' }, answer, can = true } = {}) {
  const dom = new JSDOM('<!doctype html><div id="quoteFormEmbedSection"></div>', { runScripts: 'outside-only' });
  const w = dom.window;
  const calls = [];
  w.settings = { cloud };
  w.t = (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k);
  w.escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  w.operatorCan = () => can;
  w.toast = () => {};
  w.copied = [];
  w.KhaytUtil = { copyText: (s) => { w.copied.push(s); return Promise.resolve(true); } };
  w.openOrderRequestsModal = () => { w.opened = (w.opened || 0) + 1; };
  w.hubAPI = {
    cloudEmbed: (opts) => { calls.push(opts); return Promise.resolve(answer(opts)); },
    openExternal: (u) => { w.external = u; },
  };
  w.eval(LIB); w.eval(CARD);
  return { w, calls, el: () => w.document.getElementById('quoteFormEmbedSection') };
}

test('not connected: says so, asks nothing', async () => {
  const c = card({ cloud: {}, answer: () => ({ ok: true, state: STATE }) });
  c.w.renderQuoteFormEmbedSettings(); await tick();
  assert.equal(c.calls.length, 0);
  assert.match(c.el().textContent, /qfe\.needs_cloud/);
});

test('the cloud has it off (no-route): the calm line, no switch', async () => {
  const c = card({ answer: () => ({ ok: false, failure: { code: 'not-available' } }) });
  c.w.renderQuoteFormEmbedSettings(); await tick(); await tick();
  assert.match(c.el().textContent, /qfe\.not_available/);
  assert.equal(c.el().querySelector('#qfe_enable'), null);
});

test('could not read: the reason and Try again, which asks again', async () => {
  let n = 0;
  const c = card({ answer: () => (++n === 1 ? { ok: false, failure: { code: 'http', status: 502 } } : { ok: true, state: STATE }) });
  c.w.renderQuoteFormEmbedSettings(); await tick(); await tick();
  assert.match(c.el().textContent, /qfe\.err_http \{"code":"502"\}/);
  c.el().querySelector('[data-qfe="retry"]').click(); await tick(); await tick();
  assert.ok(c.el().querySelector('#qfe_enable'));
});

test('shown: switch, warnings, figures, the list, and the three snippets link first', async () => {
  const c = card({ answer: () => ({ ok: true, state: STATE }) });
  c.w.renderQuoteFormEmbedSettings(); await tick(); await tick();
  const el = c.el();
  assert.equal(el.querySelector('#qfe_enable').getAttribute('aria-checked'), 'false');
  assert.match(el.textContent, /qfe\.no_price/);
  assert.match(el.textContent, /qfe\.files_count_of \{"n":3,"max":50\}/);
  assert.match(el.textContent, /41 MB \/ 2 GB/);
  assert.match(el.textContent, /qfe\.month_line \{"quotes":12,"requests":4\}/);
  assert.equal(el.querySelector('#qfe_origins').value, 'https://shop.example');
  const snips = [...el.querySelectorAll('.qfe-code')].map((p) => p.textContent);
  assert.equal(snips.length, 3);
  assert.equal(snips[0], 'https://cloud.khaytapp.com/q/shop-1?lang=en&theme=light', 'the link, first');
  assert.match(snips[2], /data-shop="shop-1"/);
  el.querySelector('[data-qfe="copy"]').click(); await tick();
  assert.deepEqual(c.w.copied, [snips[0]]);
  el.querySelector('[data-qfe="open-requests"]').click();
  assert.equal(c.w.opened, 1);
});

test('the switch saves itself; a refused save puts it back where the cloud has it', async () => {
  const c = card({ answer: (o) => (o.op === 'save' ? { ok: false, failure: { code: 'not-allowed' } } : { ok: true, state: STATE }) });
  c.w.renderQuoteFormEmbedSettings(); await tick(); await tick();
  c.el().querySelector('#qfe_enable').click(); await tick(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(c.calls[1])), { url: 'https://cloud.example', shopId: 'shop-1', token: 'tok', op: 'save', enabled: true, origins: ['https://shop.example'] });
  assert.equal(c.el().querySelector('#qfe_enable').getAttribute('aria-checked'), 'false', 'flipped and refused: back off');
  assert.match(c.el().textContent, /qfe\.managers_only/);
});

test('a bad address is refused here, before any request, with the cloud\'s sentence', async () => {
  const c = card({ answer: () => ({ ok: true, state: STATE }) });
  c.w.renderQuoteFormEmbedSettings(); await tick(); await tick();
  const ta = c.el().querySelector('#qfe_origins');
  ta.value = 'https://shop.example/\nhttps://salla.sa';
  ta.dispatchEvent(new c.w.Event('input', { bubbles: true }));
  assert.match(c.el().querySelector('#qfe_shared').textContent, /qfe\.origins_shared \{"origin":"https:\/\/salla\.sa"\}/, 'the shared-platform warning as it is typed');
  c.el().querySelector('[data-qfe="save"]').click(); await tick();
  assert.equal(c.calls.length, 1, 'no PUT');
  assert.match(c.el().textContent, /qfe\.err_origin \{"value":"https:\/\/shop\.example\/"\}/);
});

test('hide "Quotes by Khayt": 402 puts the switch back with the reason; 404 removes the switch quietly', async () => {
  let footer = { ok: false, failure: { code: 'plan-required' } };
  const c = card({ answer: (o) => (o.op === 'footer' ? footer : { ok: true, state: STATE }) });
  c.w.renderQuoteFormEmbedSettings(); await tick(); await tick();
  c.el().querySelector('#qfe_footer').click(); await tick(); await tick();
  assert.deepEqual(c.calls[1].hideFooter, true);
  assert.equal(c.el().querySelector('#qfe_footer').getAttribute('aria-checked'), 'false');
  assert.match(c.el().textContent, /qfe\.err_plan_required/);
  footer = { ok: false, failure: { code: 'not-available' } };
  c.el().querySelector('#qfe_footer').click(); await tick(); await tick();
  assert.equal(c.el().querySelector('#qfe_footer'), null);
});

test('a member who is not owner or manager reads, and cannot change', async () => {
  const c = card({ cloud: { url: 'https://cloud.example', shopId: 'shop-1', token: 'tok', role: 'member' }, answer: () => ({ ok: true, state: STATE }) });
  c.w.renderQuoteFormEmbedSettings(); await tick(); await tick();
  assert.equal(c.el().querySelector('#qfe_enable').disabled, true);
  assert.equal(c.el().querySelector('#qfe_origins'), null, 'no editor');
  assert.equal(c.el().querySelector('[data-qfe="save"]'), null);
  assert.match(c.el().textContent, /qfe\.managers_only/);
  c.el().querySelector('#qfe_enable').click(); await tick();
  assert.equal(c.calls.length, 1);
});

test('the operator lock counts too: an owner\'s cloud role on a locked-down operator cannot change it', async () => {
  const c = card({ can: false, answer: () => ({ ok: true, state: STATE }) });
  c.w.renderQuoteFormEmbedSettings(); await tick(); await tick();
  assert.equal(c.el().querySelector('#qfe_enable').disabled, true);
});
