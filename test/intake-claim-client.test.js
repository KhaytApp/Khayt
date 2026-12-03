/**
 * lib/cloud-client.js claimIntake / releaseIntakeClaim: what each answer from
 * Khayt Cloud's POST/DELETE /intake/{id}/claim means to the import.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const cc = require('../lib/cloud-client.js');

async function withServer(handler, fn) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { seen.push({ method: req.method, url: req.url, body: raw ? JSON.parse(raw) : null, auth: req.headers.authorization }); handler(req, res); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}`, seen); }
  finally { await new Promise((r) => srv.close(r)); }
}
const json = (status, body) => (req, res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

test('held: 200 → ok, sent as this computer with the shop\'s token', async () => {
  await withServer(json(200, { ok: true, until: '2026-12-02T10:10:00Z' }), async (url, seen) => {
    assert.deepEqual(await cc.claimIntake(url, 'S', 'tok', '42', 'pc-aaaaaaaa'), { ok: true });
    assert.deepEqual([seen[0].method, seen[0].url, seen[0].body, seen[0].auth], ['POST', '/v1/shops/S/intake/42/claim', { device: 'pc-aaaaaaaa' }, 'Bearer tok']);
  });
});

test('another computer has it, it is gone, or the cloud predates claims', async () => {
  await withServer(json(409, { reason: 'claimed', until: 'x' }), async (url) => {
    assert.deepEqual(await cc.claimIntake(url, 'S', 't', '1', 'pc-aaaaaaaa'), { ok: false, reason: 'claimed' });
  });
  await withServer(json(404, { error: 'This request is no longer waiting', reason: 'gone' }), async (url) => {
    assert.deepEqual(await cc.claimIntake(url, 'S', 't', '1', 'pc-aaaaaaaa'), { ok: false, reason: 'gone' });
  });
  await withServer(json(404, { error: 'Not found' }), async (url) => {
    assert.deepEqual(await cc.claimIntake(url, 'S', 't', '1', 'pc-aaaaaaaa'), { ok: false, reason: 'no-route' });
  });
});

test('anything else is an error, not a hold', async () => {
  await withServer(json(500, { error: 'boom' }), async (url) => {
    await assert.rejects(cc.claimIntake(url, 'S', 't', '1', 'pc-aaaaaaaa'), /boom/);
  });
  await withServer(json(401, { error: 'Invalid token or unknown shop' }), async (url) => {
    await assert.rejects(cc.claimIntake(url, 'S', 't', '1', 'pc-aaaaaaaa'), /Invalid token/);
  });
});

test('letting go names this computer', async () => {
  await withServer(json(200, { ok: true }), async (url, seen) => {
    assert.deepEqual(await cc.releaseIntakeClaim(url, 'S', 't', '1', 'pc-aaaaaaaa'), { ok: true });
    assert.deepEqual([seen[0].method, seen[0].url], ['DELETE', '/v1/shops/S/intake/1/claim?device=pc-aaaaaaaa']);
  });
});
