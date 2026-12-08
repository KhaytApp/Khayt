'use strict';
// lib/webcam.js refuses a camera address that carries credentials in every form a URL parser
// reads as credentials, not only `scheme://user@host` (Fable on #3158). The Mac replays the
// same file (WebcamUserinfoTests).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const W = require('../lib/webcam.js');
const fx = require('./fixtures/webcam-userinfo-vectors.json');

test('every camera address in webcam-userinfo-vectors.json is refused or kept as the file says', () => {
  assert.ok(fx.vectors.length >= 14);
  for (const v of fx.vectors) {
    assert.equal(W.normalizeWebcamUrl(v.input, fx.printerApi), v.normalized, v.input);
    assert.equal(W.normalizeWebcamUrl(v.input, fx.printerApi) === '', v.credentials, v.input);
  }
});

test('sanitizeWebcam drops a credentialled still and stream, as the book would otherwise keep them', () => {
  const out = W.sanitizeWebcam({ enabled: true, snapshotUrl: 'http:///u:p@192.168.68.56/s.jpg',
    streamUrl: 'http:\\\\u:p@192.168.68.56/stream' }, fx.printerApi);
  assert.equal(out.snapshotUrl, '');
  assert.equal(out.streamUrl, '');
});
