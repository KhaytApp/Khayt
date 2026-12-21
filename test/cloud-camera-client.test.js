/**
 * lib/cloud-client.js, the camera uploader's calls (khayt-cloud docs/api-contract.md,
 * "Remote camera"): the paths, the methods, the bearer token, the ids encoded, and the
 * `/live` reader's lines. Against a stand-in server on 127.0.0.1.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const cc = require('../lib/cloud-client.js');

let server;
let base;
const seen = [];

before(async () => {
  server = http.createServer((req, res) => {
    let s = '';
    req.on('data', (c) => { s += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || '', accept: req.headers.accept || '', body: s ? JSON.parse(s) : null });
      if (req.url.endsWith('/live')) {
        if (req.headers.authorization !== 'Bearer tok') { res.writeHead(401); res.end(); return; }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(': hello\n\nevent: camera\nda');
        setTimeout(() => { res.end('ta: {"machine":"m1","watching":true}\n\n'); }, 20);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, echo: req.method }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('the uploader place: GET, PUT {} to register, DELETE to clear', async () => {
  seen.length = 0;
  assert.equal((await cc.getCameraUploader(base, 'S/1', 'tok')).status, 200);
  await cc.setCameraUploader(base, 'S/1', 'tok', true);
  await cc.setCameraUploader(base, 'S/1', 'tok', false);
  assert.deepEqual(seen.map((r) => `${r.method} ${r.url}`), [
    'GET /v1/shops/S%2F1/camera-uploader', 'PUT /v1/shops/S%2F1/camera-uploader', 'DELETE /v1/shops/S%2F1/camera-uploader']);
  assert.deepEqual(seen[1].body, {});
  assert.ok(seen.every((r) => r.auth === 'Bearer tok'));
  await assert.rejects(() => cc.setCameraUploader(base, 'S1', 'tok', 'yes'));
});

test('what is watched, and one frame to its machine', async () => {
  seen.length = 0;
  await cc.getCameraWatched(base, 'S1', 'tok');
  await cc.putCameraFrame(base, 'S1', 'tok', 'm 1', { ciphertext: { c: 1 }, at: '2026-12-21T10:00:00.000Z' });
  assert.deepEqual(seen.map((r) => `${r.method} ${r.url}`), ['GET /v1/shops/S1/camera', 'PUT /v1/shops/S1/camera/m%201']);
  assert.deepEqual(seen[1].body, { ciphertext: { c: 1 }, at: '2026-12-21T10:00:00.000Z' });
});

test('/live: a line at a time, across chunks, blank lines kept; not 200 throws with the status', async () => {
  const lines = await cc.openLiveLines(base, 'S1', 'tok');
  const got = [];
  for await (const l of lines) got.push(l);
  assert.deepEqual(got, [': hello', '', 'event: camera', 'data: {"machine":"m1","watching":true}', '']);
  const live = seen.find((r) => r.url === '/v1/shops/S1/live');
  assert.equal(live.accept, 'text/event-stream');
  await assert.rejects(() => cc.openLiveLines(base, 'S1', 'wrong'), (e) => e.status === 401);
});
