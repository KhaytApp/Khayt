'use strict';
/**
 * "Report a problem or idea…" — the beta thank-you report (Figma 356:278).
 *
 *  1. lib/beta-thanks.js held to test/fixtures/beta-thanks-vectors.json, the
 *     vectors the Mac and the iPhone are held to as well.
 *  2. lib/cloud-client.js betaThanksMe / betaThanksReport against a real local
 *     server: the route, the token, JSON without a picture, multipart with one,
 *     Retry-After carried, and no answer at all as status 0, never a throw.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const B = require('../lib/beta-thanks.js');
const cc = require('../lib/cloud-client.js');
const V = require('./fixtures/beta-thanks-vectors.json');

test('the vectors: at least 40 check, 7 webUrl and 20 outcome cases', () => {
  assert.ok(V.check.length >= 40 && V.webUrl.length >= 7 && V.outcome.length >= 20);
});
for (const c of V.check) {
  test('check: ' + c.name, () => assert.deepEqual(B.check(c.input.form, c.input.ctx), c.expected));
}
for (const c of V.webUrl) {
  test('webUrl: ' + c.name, () => assert.equal(B.webUrl(c.input.app, c.input.version), c.expected));
}
for (const c of V.outcome) {
  test('outcome: ' + c.name, () => assert.deepEqual(B.outcome(c.input.status, c.input.body, c.input.retryAfter), c.expected));
}

test('the address never carries what was typed', () => {
  for (const c of V.webUrl) {
    const u = new URL(c.expected);
    assert.deepEqual([...u.searchParams.keys()].filter((k) => k !== 'app' && k !== 'version'), []);
    assert.equal(u.origin + u.pathname, 'https://khaytapp.com/beta-thanks/');
  }
});

async function withServer(handler, fn) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'] || '', body });
      handler(req, res, body);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}`, seen); }
  finally { await new Promise((r) => srv.close(r)); }
}
const json = (res, status, body, headers) => { res.writeHead(status, Object.assign({ 'content-type': 'application/json' }, headers || {})); res.end(JSON.stringify(body)); };

test('GET /v1/beta-thanks/me: the shop in the query, the bearer token, the status kept', async () => {
  await withServer((req, res) => json(res, 200, { ok: true, handle: null, github: null, githubPending: null, points: 0 }), async (url, seen) => {
    const r = await cc.betaThanksMe(url, 'shop 1', 'tok');
    assert.equal(r.status, 200);
    assert.equal(r.body.handle, null);
    assert.equal(seen[0].method, 'GET');
    assert.equal(seen[0].url, '/v1/beta-thanks/me?shopId=shop%201');
    assert.equal(seen[0].auth, 'Bearer tok');
  });
  await withServer((req, res) => json(res, 404, { error: 'Not found' }), async (url) => {
    assert.equal((await cc.betaThanksMe(url, 's', 't')).status, 404, 'not deployed yet: the status, not a throw');
  });
});

test('a report without a picture goes as JSON', async () => {
  await withServer((req, res) => json(res, 201, { ok: true, id: 'r1', handle: 'Sara', closesAt: null }), async (url, seen) => {
    const fields = { shopId: 'shop_1', app: 'desktop', version: '4.15.0', kind: 'bug', text: 'The sheet closed on Enter.', handle: 'Sara' };
    const r = await cc.betaThanksReport(url, 'tok', fields, null);
    assert.equal(r.status, 201);
    assert.equal(r.body.handle, 'Sara');
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].url, '/v1/beta-thanks/report');
    assert.equal(seen[0].auth, 'Bearer tok');
    assert.match(seen[0].type, /^application\/json/);
    assert.deepEqual(JSON.parse(seen[0].body.toString('utf8')), fields);
  });
});

test('a report with a picture goes as multipart: every field, and the picture as screenshot', async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  await withServer((req, res) => json(res, 201, { ok: true, id: 'r2', handle: 'Sara' }), async (url, seen) => {
    const fields = { shopId: 'shop_1', app: 'desktop', version: '4.15.0', kind: 'idea', text: 'سطر عربي في البلاغ', github: 'sara', showGithub: true };
    const r = await cc.betaThanksReport(url, 'tok', fields, { bytes: new Uint8Array(png), type: 'image/png' });
    assert.equal(r.status, 201);
    const type = seen[0].type;
    assert.match(type, /^multipart\/form-data; boundary=/);
    // Read it back the way a server does.
    const parsed = await new Response(seen[0].body, { headers: { 'content-type': type } }).formData();
    for (const [k, v] of Object.entries(fields)) assert.equal(parsed.get(k), String(v), k);
    const shot = parsed.get('screenshot');
    assert.equal(shot.type, 'image/png');
    assert.equal(shot.name, 'screenshot.png');
    assert.deepEqual(Buffer.from(await shot.arrayBuffer()), png);
  });
});

test('429 carries Retry-After for the sheet; a refusal is a status, not a throw', async () => {
  await withServer((req, res) => json(res, 429, { reason: 'rate_limited' }, { 'retry-after': '120' }), async (url) => {
    const r = await cc.betaThanksReport(url, 'tok', { kind: 'bug', text: '0123456789' }, null);
    assert.equal(r.status, 429);
    assert.equal(r.retryAfter, '120');
    assert.deepEqual(B.outcome(r.status, r.body, r.retryAfter), { do: 'wait', minutes: 2 });
  });
});

test('no answer at all is status 0, which the sheet says as a plain failure', async () => {
  const srv = http.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  await new Promise((r) => srv.close(r));
  const r = await cc.betaThanksReport(url, 'tok', { kind: 'bug', text: '0123456789' }, null);
  assert.equal(r.status, 0);
  assert.deepEqual(B.outcome(r.status, r.body, r.retryAfter), { do: 'error' });
  assert.equal((await cc.betaThanksMe(url, 's', 't')).status, 0);
});

test('an empty field never goes as an empty multipart field: empty GitHub means "unchanged" to Cloud', async () => {
  await withServer((req, res) => json(res, 201, { ok: true }), async (url, seen) => {
    await cc.betaThanksReport(url, 'tok', { kind: 'bug', text: '0123456789', github: '', handle: null }, { bytes: new Uint8Array([1]), type: 'image/png' });
    const parsed = await new Response(seen[0].body, { headers: { 'content-type': seen[0].type } }).formData();
    assert.equal(parsed.has('github'), false);
    assert.equal(parsed.has('handle'), false);
    assert.equal(parsed.get('kind'), 'bug');
  });
});
