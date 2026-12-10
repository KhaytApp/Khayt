'use strict';
// Markup hardening PR A (renderer sweep, Dec 9): values in inline scripts, the logo, exported documents,
// release notes, and record ids from outside this computer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('1. a value inside an inline script cannot close the script element', () => {
  const Q = require('../lib/lan-quote-page.js');
  const html = Q.renderLanQuoteApprovalPage({ order: { id: 'Q1', price: 10, status: 'quote' }, shopName: 'S',
    approvePath: '/q/Q1', approvalToken: '</script><b>x', currencyLabel: 'SAR' });
  assert.ok(!html.includes('</script><b>x'), 'the token is not written raw');
  assert.ok(html.includes('\\u003c/script\\u003e\\u003cb\\u003ex'), 'it is written as escaped JSON');
  const src = read('renderer/integrations.js');
  assert.match(src, /"token":\$\{scriptJson\(token\)\},"orderId":\$\{scriptJson\(orderId\)\}/);
  assert.match(src, /fetch\(\$\{scriptJson\(surveyUrl\)\}/);
});

test('2. the logo is a whole base64 raster data URL or nothing, in the window and in the shared documents', () => {
  // util.js safeImageSrc already judges the whole string (test/a-thumbnail-is-not-markup.test.js);
  // the logo takes its answer and keeps a data URL only.
  assert.match(read('renderer/app-helpers.js'), /const v = safeImageSrc\(settings\.bizLogo\);\s*return v\.startsWith\('data:image\/'\) \? v : '';/);
  assert.match(read('renderer/wire-events.js'), /if \(!String\(safeImageSrc\(result\)\)\.startsWith\('data:image\/'\)\) \{/);
  const docs = read('lib/shop-documents.js');
  assert.equal((docs.match(/const logo = logoOf\(ctx\);/g) || []).length, 3);
  assert.doesNotMatch(docs, /const logo = ctx\.safeBizLogo;/);
});

test('5. every exported document carries its own CSP, and the scrubber reads encoded schemes and drops active elements', () => {
  const S = require('../lib/status-html.js');
  const out = S.withExportCsp('<html><head><title>t</title><meta http-equiv="refresh" content="0;url=x"></head><body></body></html>');
  assert.match(out, /<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:;/);
  assert.doesNotMatch(out, /refresh/);
  assert.match(S.withExportCsp('<p>x</p>'), /^<head><meta http-equiv="Content-Security-Policy"/);
  const interactive = S.prepareInteractiveHtmlForFile('<html><head></head><body><script>ok()</script></body></html>');
  assert.match(interactive, /script-src 'unsafe-inline'; connect-src http: https:/);
  assert.match(interactive, /<script>ok\(\)<\/script>/, 'the survey keeps its own script');
  const clean = S.sanitizeHtmlForFile('<a href="&#106;avascript:x">a</a><a href=" java\tscript:y">b</a><a href="https://ok">c</a>'
    + '<form action="/p"><input></form><object data="x"></object><embed src="y"><base href="/">');
  assert.equal((clean.match(/href="blocked:"/g) || []).length, 2);
  assert.match(clean, /href="https:\/\/ok"/);
  assert.doesNotMatch(clean, /<form|<object|<embed|<base/);
  const main = read('main.js');
  assert.match(main, /\? prepareInteractiveHtmlForFile\(html\)\s*: withExportCsp\(sanitizeHtmlForFile\(html\)\);/);
});

test('6. the intake form escapes its title; release notes lose frames, styles and encoded schemes', () => {
  assert.match(read('renderer/clients.js'), /<title>\$\{escapeHtml\(shopName\)\} — \$\{escapeHtml\(t\('cl\.intake_title'\)\)\}<\/title>/);
  const R = require('../lib/release-notes.js');
  const html = R.sanitizeReleaseNotesHtml('<h2>New</h2><p>ok <a href="https://x">l</a></p><iframe src=a></iframe><a href="&#106;avascript:x">y</a><style>p{}</style><form><input></form>');
  assert.equal(html, '<h2>New</h2><p>ok <a href="https://x">l</a></p><a href="blocked:">y</a><input>');
});

test('3/4. an id from outside this computer must be safe to carry; the rule keeps every id the apps make', () => {
  const V = require('../lib/store-validate.js');
  for (const ok of ['a1', 'J-12', 'sweep|moonraker|10.0.0.5', 'm:abc', 'waste|w1', 'Prusa CORE One|_octoprint._tcp', 'tok_x', '00000000-0000-4000-8000-000000000001', 'x'.repeat(200)]) {
    assert.equal(V.isSafeRecordId(ok), true, ok);
  }
  for (const bad of ['', 'a"b', "a'b", 'a<b', 'a>b', 'a`b', 'a&b', 'a\\b', 'a\nb', 'x'.repeat(201), 7, null]) {
    assert.equal(V.isSafeRecordId(bad), false, String(bad));
  }
  // On load nothing is dropped; on a restore the unsafe id is left out and counted.
  const book = { printLog: [{ id: 'ok', status: 'done', date: '', project: '' }, { id: 'b"ad', status: 'done', date: '', project: '' }] };
  assert.equal(V.normalizeStoreSnapshot(book).normalized.printLog.length, 2);
  const r = V.normalizeStoreSnapshot(book, { safeIds: true });
  assert.deepEqual(r.normalized.printLog.map((o) => o.id), ['ok']);
  assert.ok(r.warnings.some((w) => /cannot be used safely/.test(w)));
  assert.match(read('lib/store-io.js'), /normalizeStoreSnapshot\(decrypted, \{ safeIds: true \}\)/);
});

test('3. the cloud inbox leaves out a record or tombstone with an unsafe id and names it', () => {
  require('../lib/sync.js');
  const Inbox = require('../lib/cloud-inbox.js');
  const local = { clients: [{ id: 'c1', rev: 1, name: 'A' }] };
  const server = { clients: [{ id: 'c1', rev: 2, name: 'B' }, { id: 'c"2', rev: 1, name: 'X' }] };
  const out = Inbox.merge(local, server);
  assert.deepEqual(local.clients.map((c) => c.id), ['c1']);
  assert.equal(local.clients[0].name, 'B', 'the rest of the pull merged');
  assert.deepEqual(out.idRefused, [{ collection: 'clients', id: 'c"2', reason: 'unsafe_id' }]);
});

test('4. a phone import skips an entry whose id is unsafe', () => {
  const src = read('lib/import-once.js');
  assert.match(src, /if \(!d \|\| typeof d\.collection !== 'string' \|\| !d\.record \|\| !safeId\(d\.record\.id\)\) continue;/);
  assert.match(src, /if \(!t \|\| typeof t\.collection !== 'string' \|\| !safeId\(t\.id\)\) continue;/);
});

test('#3220 follow-up: a covered id is at most COVER_ID_MAX, so a checkpoint\'s size is bounded', () => {
  const SL = require('../lib/stock-ledger.js');
  const V = require('../lib/store-validate.js');
  assert.equal(SL.COVER_ID_MAX, V.SAFE_ID_MAX);
  assert.match(read('mac/KhaytCore/Sources/KhaytCore/StockLedger.swift'), /public static let coverIdMax = 200/);
});

test('the safe-id rule\'s shared vectors are what the rule says (regenerate with scripts/write-safe-record-id-vectors.js)', () => {
  require('child_process').execFileSync(process.execPath, [path.join(root, 'scripts', 'write-safe-record-id-vectors.js'), '--check'], { stdio: 'pipe' });
});
