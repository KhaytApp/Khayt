/**
 * The Mac app's JavaScript can only go DOWN.
 *
 * Turki, Dec 4 2026: "any Apple tool is allowed. No JavaScript." The Mac's
 * rules move out of the bundled lib/ (KhaytEngine and StudioEngine, both on
 * JavaScriptCore) into Swift, one rule at a time, each proven against shared
 * JSON vectors. The plan is ~/Khayt-proposals/mac-native-port-plan.md
 * (Dev Hub); money and VAT go last.
 *
 * This guard holds what is left to three ceilings. A PR that adds JavaScript
 * to the Mac fails here. A port PR lowers the numbers below to what it leaves,
 * so the next PR cannot quietly spend what the port saved.
 *
 *   modules     .js files bundled in mac/KhaytCore/Sources/KhaytCore/JS/ (locales too)
 *   crossings   `runtime.call…(` sites in KhaytCore: every place Swift hands
 *               work to JavaScript (KhaytEngine's wrappers and StudioEngine's)
 *   callSites   `engine.…(` / `engine?.…(` calls from the app into KhaytEngine
 *
 * It is a node test so it runs on every PR, including the ones whose Mac job
 * is skipped by scripts/ci-full-gate.sh.
 */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Lower these in the PR that removes JavaScript. Raise one only for an
// exception Dev Hub agreed (a money rule that stays on the engine until its
// turn), and say so in that PR's body.
// 4.0.0-beta.50's branch only: callSites 1070, main keeps 1069. The one extra call is `engine.markSynced` before
// every merge pass, the repair that stops a replaced change from being lost unsaid. An exception agreed by
// Dev Hub on Dec 24 2026; the next version removes it.
const CEILING = { modules: 292, crossings: 823, callSites: 1070 };   // Invoice numbers on arrival (PR B, Mac): invoiceNumberOwed native (InvoiceNumberOwed), its two app calls with it; the number itself stays the one seam, ensureInvoiceNumber. Duplicate (#3373 Mac) before it

const SOURCES = path.join(__dirname, '..', 'mac/KhaytCore/Sources');

function swiftFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'JS') out.push(...swiftFiles(p)); }
    else if (e.name.endsWith('.swift')) out.push(p);
  }
  return out;
}
function count(files, re) {
  let n = 0;
  for (const f of files) n += (fs.readFileSync(f, 'utf8').match(re) || []).length;
  return n;
}

function measure() {
  const jsDir = path.join(SOURCES, 'KhaytCore/JS');
  return {
    modules: fs.readdirSync(jsDir).filter((f) => f.endsWith('.js')).length,
    crossings: count(swiftFiles(path.join(SOURCES, 'KhaytCore')), /\bruntime\.call[A-Za-z0-9]*\(/g),
    callSites: count(swiftFiles(SOURCES), /\bengine\??\.[A-Za-z_][A-Za-z0-9_]*\(/g),
  };
}

test('the Mac carries no more JavaScript than it did', () => {
  const now = measure();
  for (const k of Object.keys(CEILING)) {
    assert.ok(now[k] <= CEILING[k],
      `${k}: ${now[k]} is above the ceiling ${CEILING[k]}. New Mac logic is Swift, held to shared ` +
      'vectors (test/fixtures/<rule>-vectors.json); see the header of this file.');
  }
});

test('the counter sees what it is meant to (a counter that reads 0 guards nothing)', () => {
  const now = measure();
  assert.ok(now.modules > 0 && now.crossings > 0 && now.callSites > 0, JSON.stringify(now));
  // Both shapes of call are counted, and a bare word `engine.` in prose is not.
  const re = /\bengine\??\.[A-Za-z_][A-Za-z0-9_]*\(/g;
  assert.equal('try await engine.plan(x); engine?.kpis(y) // the engine. is'.match(re).length, 2);
});

if (require.main === module) console.log(measure());
