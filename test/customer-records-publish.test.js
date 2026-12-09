'use strict';
/**
 * Customer records on the desktop: what each answer means
 * (lib/customer-records-send.js), the wire (lib/cloud-client.js against a
 * real local server), the quote form's wire beside it, and the sender itself
 * (renderer/customer-records.js), run in a VM with the shared rule
 * (lib/customer-records.js) deciding as it does on the Mac.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { webcrypto } = require('crypto');
const SEND = require('../lib/customer-records-send.js');
const CR = require('../lib/customer-records.js');
const cloudClient = require('../lib/cloud-client.js');

test('every answer as the Mac reads it', () => {
  assert.deepEqual(SEND.answer('PUT', 200, {}), { ok: true });
  assert.deepEqual(SEND.answer('DELETE', 204, null), { ok: true });
  assert.equal(SEND.answer('PUT', 401).code, 'unauthorised');
  assert.equal(SEND.answer('PUT', 403).code, 'read-only');
  assert.equal(SEND.answer('PUT', 404).code, 'not-offered');
  assert.equal(SEND.answer('PUT', 405).code, 'not-offered');
  assert.equal(SEND.answer('PUT', 413).code, 'too-large');
  assert.equal(SEND.answer('PUT', 409, { error: 'disabled' }).code, 'off-elsewhere');
  // Only the cloud's own "disabled", and only on a PUT, switches a shop off.
  assert.equal(SEND.answer('PUT', 409, { error: 'conflict' }).code, 'http');
  assert.equal(SEND.answer('PUT', 409, null).code, 'http');
  assert.equal(SEND.answer('DELETE', 409, { error: 'disabled' }).code, 'http');
  assert.deepEqual(SEND.answer('PUT', 429, null, '120'), { ok: false, code: 'limited', retryAfter: 120 });
  assert.deepEqual(SEND.answer('PUT', 502), { ok: false, code: 'http', status: 502 });
});

test('Retry-After is held to a second … a day; "inf" and junk are no answer', () => {
  assert.equal(SEND.retryAfter('0'), 1);
  assert.equal(SEND.retryAfter(' 30 '), 30);
  assert.equal(SEND.retryAfter('1e9'), 86400);
  assert.equal(SEND.retryAfter('inf'), null);
  assert.equal(SEND.retryAfter('Infinity'), null);
  assert.equal(SEND.retryAfter('Wed, 21 Oct 2026 07:28:00 GMT'), null);
  assert.equal(SEND.retryAfter(null), null);
});

test('only a person\'s press carries enable:true or ?scope=shop', () => {
  assert.deepEqual(SEND.request({ customers: [] }, false), { method: 'PUT', tail: '/customers', body: { customers: [] } });
  assert.deepEqual(SEND.request({ customers: [] }, true).body, { customers: [], enable: true });
  assert.deepEqual(SEND.request(null, false), { method: 'DELETE', tail: '/customers', body: null });
  assert.equal(SEND.request(null, true).tail, '/customers?scope=shop');
});

test('the fingerprint text ignores key order; merging keeps a person\'s intent', () => {
  assert.equal(SEND.canonical({ b: 1, a: [{ d: 2, c: 'x' }] }), SEND.canonical({ a: [{ c: 'x', d: 2 }], b: 1 }));
  assert.equal(SEND.canonical({ a: undefined, b: 1 }), '{"b":1}');
  const loop = { delete: false, byPerson: false, urgent: false };
  const off = { delete: true, byPerson: true, urgent: false };
  assert.deepEqual(SEND.merge(null, loop), loop);
  assert.deepEqual(SEND.merge(off, loop), { delete: true, byPerson: true, urgent: false }, 'the loop never undoes a person\'s off');
  assert.deepEqual(SEND.merge(loop, off), { delete: true, byPerson: true, urgent: false });
  assert.deepEqual(SEND.merge(off, { delete: false, byPerson: true, urgent: true }), { delete: false, byPerson: true, urgent: true }, 'the later press wins');
});

// ── The wire, against a real local server ─────────────────────────────────
async function withServer(reply, fn) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const r = { method: req.method, url: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null };
      seen.push(r);
      const [status, body, headers] = reply(r);
      res.writeHead(status, { 'content-type': 'application/json', ...(headers || {}) });
      res.end(body === undefined ? '' : JSON.stringify(body));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  try { await fn(`http://127.0.0.1:${server.address().port}`, seen); } finally { server.close(); }
}

test('customers: PUT with the body (and enable only when pressed), DELETE with ?scope=shop only when pressed, Retry-After carried', async () => {
  await withServer((r) => (r.method === 'PUT' && r.body.enable ? [429, { error: 'slow' }, { 'retry-after': '90' }] : [204]), async (base, seen) => {
    assert.deepEqual(await cloudClient.sendCustomers(base, 'shop/1', 'tok', { customers: [{ email: 'a@example.com' }] }, false), { ok: true });
    assert.deepEqual(await cloudClient.sendCustomers(base, 'shop/1', 'tok', { customers: [] }, true), { ok: false, code: 'limited', retryAfter: 90 });
    assert.deepEqual(await cloudClient.sendCustomers(base, 'shop/1', 'tok', null, true), { ok: true });
    assert.deepEqual(await cloudClient.sendCustomers(base, 'shop/1', 'tok', null, false), { ok: true });
    assert.deepEqual(seen.map((s) => `${s.method} ${s.url}`), [
      'PUT /v1/shops/shop%2F1/customers', 'PUT /v1/shops/shop%2F1/customers',
      'DELETE /v1/shops/shop%2F1/customers?scope=shop', 'DELETE /v1/shops/shop%2F1/customers']);
    assert.equal(seen[0].auth, 'Bearer tok');
    assert.deepEqual(seen[0].body, { customers: [{ email: 'a@example.com' }] });
    assert.equal(seen[1].body.enable, true);
    assert.equal(seen[2].body, null);
  });
});

test('quote form: GET/PUT /embed and PUT /embed/footer, with the Mac\'s request shapes', async () => {
  const state = { enabled: true, origins: ['https://a.example'], footer: { hide: false, canHide: true } };
  await withServer((r) => {
    if (r.url.endsWith('/embed/footer')) return r.body.hideFooter ? [402, { error: 'plan', reason: 'plan-required' }] : [200, state];
    if (r.method === 'PUT' && r.body.origins.includes('https://bad.example')) return [400, { reason: 'bad-embed', value: 'https://bad.example' }];
    return [200, state];
  }, async (base, seen) => {
    assert.deepEqual((await cloudClient.getEmbed(base, 's1', 't')).state.origins, ['https://a.example']);
    assert.equal((await cloudClient.putEmbed(base, 's1', 't', true, ['https://a.example'])).state.enabled, true);
    assert.deepEqual((await cloudClient.putEmbed(base, 's1', 't', true, ['https://bad.example'])).failure, { code: 'bad-origin', value: 'https://bad.example' });
    assert.deepEqual((await cloudClient.putEmbedFooter(base, 's1', 't', true)).failure, { code: 'plan-required' });
    assert.equal((await cloudClient.putEmbedFooter(base, 's1', 't', false)).state.footer.canHide, true);
    assert.deepEqual(seen.map((s) => `${s.method} ${s.url}`), ['GET /v1/shops/s1/embed', 'PUT /v1/shops/s1/embed', 'PUT /v1/shops/s1/embed', 'PUT /v1/shops/s1/embed/footer', 'PUT /v1/shops/s1/embed/footer']);
    assert.deepEqual(seen[1].body, { enabled: true, origins: ['https://a.example'] });
    assert.deepEqual(seen[3].body, { hideFooter: true });
  });
});

test('main checks the origins with the shared rule before any request', () => {
  const src = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const h = src.slice(src.indexOf("ipcMain.handle('hub:cloud-embed'"), src.indexOf("ipcMain.handle('hub:cloud-customers'"));
  assert.ok(h.indexOf('quoteFormEmbed.problem(') !== -1 && h.indexOf('quoteFormEmbed.problem(') < h.indexOf('cloudClient.putEmbed('), 'origins checked before the PUT');
});

// ── The sender, as the window runs it ─────────────────────────────────────
function sender({ answers, cloud = { url: 'https://cloud.example', shopId: 'shop-1', token: 'tok' }, can = true } = {}) {
  const calls = [];
  const store = new Map();
  const ctx = {
    settings: { cloud, currency: 'SAR' },
    clients: [{ id: 'c1', name: 'Sara Example', email: 'Sara@Example.com', phone: '+966500000000' }, { id: 'c2', name: 'No Email' }],
    printLog: [{ id: 'J1', clientId: 'c1', date: '2026-11-30', project: 'Desk organiser', price: 100, status: 'done' }],
    saves: 0,
    t: (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k),
    escapeHtml: (s) => String(s),
    operatorCan: () => can,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    crypto: webcrypto, TextEncoder, setTimeout, Promise,
    document: { readyState: 'loading', addEventListener() {}, getElementById: () => null },
    hubAPI: {
      cloudCustomers: (opts) => { calls.push(opts); const a = answers.shift(); return typeof a === 'function' ? a() : Promise.resolve(a || { ok: true }); },
    },
    KhaytCustomerRecords: CR,
    KhaytCustomerRecordsSend: SEND,
  };
  ctx.saveAll = () => { ctx.saves++; };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../renderer/customer-records.js'), 'utf8'), ctx);
  return { ctx, calls, store, st: ctx.__customerRecordsState };
}

test('off, with nothing sent from here: no request at all', async () => {
  const s = sender({ answers: [] });
  await s.ctx.publishCustomerRecords();
  assert.equal(s.calls.length, 0);
});

test('turned on by hand: sent now with enable:true; the same set is not sent again; a change is', async () => {
  const s = sender({ answers: [{ ok: true }, { ok: true }] });
  await s.ctx.setCustomerRecords(true);
  assert.equal(s.ctx.settings.customerRecords.enabled, true);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].byPerson, true);
  assert.deepEqual(s.calls[0].body.customers.map((c) => c.email), ['sara@example.com'], 'only customers with an email');
  assert.equal(s.calls[0].body.customers[0].orders[0].orderId, 'J1');
  const mem = JSON.parse(s.store.get('khayt.customerRecords.sent.shop-1'));
  assert.match(mem.fingerprint, /^[0-9a-f]{64}$/);
  assert.match(s.st.said, /^cr\.published/);
  await s.ctx.publishCustomerRecords();
  assert.equal(s.calls.length, 1, 'unchanged: nothing sent');
  s.ctx.clients[0].phone = '+966511111111';
  await s.ctx.publishCustomerRecords();
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].byPerson, false, 'the loop never carries enable');
});

test('turned off by hand: DELETE with ?scope=shop at once, and the memory goes', async () => {
  const s = sender({ answers: [{ ok: true }, { ok: true }] });
  await s.ctx.setCustomerRecords(true);
  await s.ctx.setCustomerRecords(false);
  assert.equal(s.calls[1].body, null);
  assert.equal(s.calls[1].byPerson, true);
  assert.equal(s.store.has('khayt.customerRecords.sent.shop-1'), false);
  assert.equal(s.st.said, 'cr.deleted');
});

test('409 disabled: off here too, written to the book, nothing more sent', async () => {
  const s = sender({ answers: [{ ok: true }, { ok: false, code: 'off-elsewhere' }] });
  await s.ctx.setCustomerRecords(true);
  s.ctx.clients[0].phone = 'changed';
  await s.ctx.publishCustomerRecords();
  assert.equal(s.ctx.settings.customerRecords.enabled, false);
  assert.equal(s.ctx.settings.customerRecords.offElsewhere, true);
  assert.equal(s.st.said, 'cr.off_elsewhere');
  assert.equal(s.st.problem, false);
  assert.equal(s.store.has('khayt.customerRecords.sent.shop-1'), false);
  await s.ctx.publishCustomerRecords();
  assert.equal(s.calls.length, 2, 'off with no memory: quiet');
});

test('429: the loop waits as asked; an erase sends anyway', async () => {
  const s = sender({ answers: [{ ok: true }, { ok: false, code: 'limited', retryAfter: 600 }, { ok: true }] });
  await s.ctx.setCustomerRecords(true);
  s.ctx.clients[0].phone = 'changed';
  await s.ctx.publishCustomerRecords();
  assert.ok(s.st.notBefore > Date.now() + 590000);
  s.ctx.clients.splice(0, 1);   // the customer is erased
  await s.ctx.publishCustomerRecords();
  assert.equal(s.calls.length, 2, 'the loop holds off');
  await s.ctx.customersChangedOnCloud();
  assert.equal(s.calls.length, 3, 'an erase does not wait');
  assert.deepEqual(s.calls[2].body.customers, []);
});

test('one send at a time: an off pressed while a PUT is on its way is sent after it, and wins', async () => {
  let release;
  const s = sender({ answers: [() => new Promise((ok) => { release = () => ok({ ok: true }); }), { ok: true }] });
  s.ctx.settings.customerRecords = { enabled: true };
  const first = s.ctx.publishCustomerRecords();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.calls.length, 1);
  const off = s.ctx.setCustomerRecords(false);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.calls.length, 1, 'queued behind the PUT');
  release();
  await first; await off;
  // The PUT landed after the switch went off, so its copy is deleted too — and the person's off is sent.
  assert.ok(s.calls.length >= 2);
  assert.equal(s.calls[s.calls.length - 1].body, null);
  assert.equal(s.store.has('khayt.customerRecords.sent.shop-1'), false);
});

test('the operator lock: a role that may not edit settings cannot flip it', async () => {
  const s = sender({ answers: [], can: false });
  await s.ctx.setCustomerRecords(true);
  assert.equal(s.ctx.settings.customerRecords, undefined);
  assert.equal(s.calls.length, 0);
  assert.equal(s.st.said, 'cr.not_allowed');
});

test('not connected to the cloud: nothing sent, nothing said', async () => {
  const s = sender({ answers: [], cloud: {} });
  s.ctx.settings.customerRecords = { enabled: true };
  await s.ctx.publishCustomerRecords();
  assert.equal(s.calls.length, 0);
  assert.equal(s.st.said, '');
});

test('switched off (by any path) while a PUT is on its way: the copy just sent is deleted too', async () => {
  let release;
  const s = sender({ answers: [() => new Promise((ok) => { release = () => ok({ ok: true }); }), { ok: true }] });
  s.ctx.settings.customerRecords = { enabled: true };
  const p = s.ctx.publishCustomerRecords();
  await new Promise((r) => setTimeout(r, 20));
  s.ctx.settings.customerRecords = { enabled: false };   // e.g. a synced book from another computer: no press, nothing queued
  release();
  await p;
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].body, null, 'the follow-up DELETE');
  assert.equal(s.calls[1].byPerson, false, 'not a person\'s: it does not turn the shop off everywhere');
  assert.equal(s.store.has('khayt.customerRecords.sent.shop-1'), false);
  assert.equal(s.st.said, 'cr.deleted');
});

test('pressing on again with nothing changed still sends, with enable: that press lifts an off made elsewhere', async () => {
  const s = sender({ answers: [{ ok: true }, { ok: true }] });
  await s.ctx.setCustomerRecords(true);
  await s.ctx.setCustomerRecords(true);
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].byPerson, true);
  assert.notEqual(s.calls[1].body, null);
});
