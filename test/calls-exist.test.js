'use strict';
/* No page calls what isn't there: scripts/check-calls.js says what it reads and what it can't. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const C = require('../scripts/check-calls.js');
const pages = Object.fromEntries(['index.html', 'bedready.html'].map((p) => [p, C.scriptsOf(p)]));

test('every method called on a shared module is one it exports', () => {
  for (const [page, files] of Object.entries(pages)) {
    const { modules, calls } = C.missingMethods(files);
    assert.ok(modules > 250, `${page}: only ${modules} modules could be read`);
    assert.deepEqual(calls, [], page);
  }
});

test('every function called by its name is defined in the page, or asked for with typeof', () => {
  assert.deepEqual([...C.unknownCalls(pages['index.html'])], []);
  // Bed Ready loads files of the main window whose buttons it doesn't have. A new name belongs behind a typeof, not here.
  const known = require('./fixtures/bedready-unknown-calls.json');
  const now = [...C.unknownCalls(pages['bedready.html'])];
  assert.deepEqual(now.filter(([n]) => !known.includes(n)), [], 'new in Bed Ready');
  assert.deepEqual(known.filter((n) => !now.some(([x]) => x === n)), [], 'no longer called: take it off the list');
});

test('every hubAPI method called is in preload.js', () => {
  for (const [page, files] of Object.entries(pages)) {
    const { asked, calls } = C.missingBridge(files);
    assert.ok(asked > 200, `${page}: ${asked}`);
    assert.deepEqual(calls, [], page);
  }
});

test('and it finds them: the one that shipped to review, a function nobody has, a bridge method nobody has', () => {
  // renderer/util.js asked the invoice module for `shown`; it is called shownMaterial.
  const at = (edit) => C.scriptsOf('index.html', (rel) => (rel === 'util.js' ? edit(C.onDisk(rel)) : C.onDisk(rel)));
  const real = C.onDisk('util.js'), call = /\b(\w+)\.shownMaterial\(/;
  assert.match(real, call);
  const wrong = C.missingMethods(at((s) => s.replace(call, '$1.shown('))).calls;
  assert.deepEqual(wrong.map((c) => c.call), ['KhaytInvoiceDocument.shown']);
  const more = at((s) => s + '\nfunction zz1() { nobodyHasThis(1); if (window.hubAPI) window.hubAPI.nobodyHasThat(); if (typeof maybeThere === "function") maybeThere(); }\n');
  assert.deepEqual([...C.unknownCalls(more).keys()], ['nobodyHasThis']);
  // A typeof hides nothing the page has: logs.js without its line in the api is how Today's link did nothing.
  const kept = C.scriptsOf('index.html', (rel) => (rel === 'logs.js' ? C.onDisk(rel).replace('    showJobsByPayment,\n', '') : C.onDisk(rel)));
  assert.deepEqual([...C.unknownCalls(kept).keys()], ['showJobsByPayment']);
  assert.deepEqual(C.missingBridge(more).calls.map((c) => c.call), ['hubAPI.nobodyHasThat']);
});
