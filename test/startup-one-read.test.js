'use strict';
/**
 * Dec 3 review, item 9: "Startup reads the book synchronously twice (main.js:46,272)". The two
 * questions asked of the book before the window opens (crash reports opted in? offline?) now share
 * ONE read of the file, and the offline answer is worked out once and reused by the outbound gate.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

test('one read: both startup questions go through the caching fs, and the text is let go after', () => {
  assert.match(main, /offlineAtStartup\(startupFs, STARTUP_BOOK,/);
  assert.match(main, /SentryConsent\.crashConsentAtStartup\(startupFs, STARTUP_BOOK\)/);
  assert.match(main, /startupOffline: STARTUP_OFFLINE,/);
  assert.equal((main.match(/offlineAtStartup\(/g) || []).length, 1, 'asked once');
  const release = main.indexOf('_startupBookText = null;\n\nconst crypto');
  assert.ok(release > main.indexOf('&& !STARTUP_OFFLINE)'), 'released after both questions');
});

test('the caching fs reads the book once, and passes every other file through', () => {
  // The wrapper as main.js writes it, run on a counting fs.
  const start = main.indexOf('let _startupBookText = null;');
  const src = main.slice(start, main.indexOf('const STARTUP_OFFLINE', start));
  let reads = 0;
  const fakeFs = { readFileSync: (p) => { reads++; return 'text of ' + p; }, statSync: () => ({}) };
  const make = new Function('fs', 'STARTUP_BOOK', src + '\nreturn startupFs;');
  const sfs = make(fakeFs, '/u/khayt-store.json');
  assert.equal(sfs.readFileSync('/u/khayt-store.json', 'utf8'), 'text of /u/khayt-store.json');
  sfs.readFileSync('/u/khayt-store.json', 'utf8');
  sfs.readFileSync('/u/khayt-store.json', 'utf8');
  assert.equal(reads, 1, 'the book once');
  sfs.readFileSync('/u/network-local.json', 'utf8');
  sfs.readFileSync('/u/network-local.json', 'utf8');
  assert.equal(reads, 3, 'other files every time');
  assert.equal(typeof sfs.statSync, 'function', 'the rest of fs is still there');
});
