'use strict';
/**
 * lib/main/sentry-consent.js: crash reporting STARTS only for a shop that
 * opted in (read from the store on disk before the app is ready), and never
 * runs release-health sessions, whose envelopes bypass beforeSend (Mac
 * outbound audit, Nov 19). Fails closed. The launch-level proof, counting what
 * reaches a local Sentry, is scripts/e2e-sentry-consent-smoke.mjs.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../lib/main/sentry-consent.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-consent-'));
const write = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };

test('no store, an empty or broken one: no', () => {
  assert.equal(C.crashConsentAtStartup(fs, path.join(dir, 'missing.json')), false);
  assert.equal(C.crashConsentAtStartup(fs, write('empty.json', '')), false);
  assert.equal(C.crashConsentAtStartup(fs, write('broken.json', '{"settings":{"telemetry":{"crashOptIn":true')), false);
  assert.equal(C.crashConsentAtStartup(fs, dir), false, 'a directory');
});

test('the default store (both streams off) and a usage-only opt-in: no', () => {
  assert.equal(C.crashConsentAtStartup(fs, write('off.json', JSON.stringify({ settings: { telemetry: { crashOptIn: false, usageOptIn: false } } }))), false);
  assert.equal(C.crashConsentAtStartup(fs, write('usage.json', JSON.stringify({ settings: { telemetry: { crashOptIn: false, usageOptIn: true } } }))), false);
  assert.equal(C.crashConsentAtStartup(fs, write('none.json', JSON.stringify({ settings: {} }))), false);
});

test('only crashOptIn === true is yes, wherever the text appears', () => {
  assert.equal(C.crashConsentAtStartup(fs, write('on.json', JSON.stringify({ settings: { telemetry: { crashOptIn: true } } }))), true);
  assert.equal(C.crashConsentAtStartup(fs, write('pretty.json', JSON.stringify({ settings: { telemetry: { crashOptIn: true } } }, null, 1))), true);
  // The phrase elsewhere (a note, another object) is not consent.
  assert.equal(C.crashConsentAtStartup(fs, write('elsewhere.json', JSON.stringify({ notes: '"crashOptIn":true', other: { crashOptIn: true }, settings: { telemetry: { crashOptIn: false } } }))), false);
  assert.equal(C.crashConsentAtStartup(fs, write('string.json', JSON.stringify({ settings: { telemetry: { crashOptIn: 'true' } } }))), false);
});

test('a store over the read limit is not parsed: no', () => {
  const big = { size: C.MAX_BYTES + 1, isFile: () => true };
  const fakeFs = { statSync: () => big, readFileSync: () => { throw new Error('must not read'); } };
  assert.equal(C.crashConsentAtStartup(fakeFs, 'x'), false);
});

test('sessions (and native crashes, below) are dropped from the default integrations; the rest stay', () => {
  const defaults = ['SentryMinidump', 'MainProcessSession', 'OnUncaughtException', 'BrowserWindowSession', 'Console'].map((name) => ({ name }));
  assert.deepEqual(C.withoutSessions(defaults).map((i) => i.name), ['OnUncaughtException'], 'Console goes too (local variables and console breadcrumbs, below)');
});

test('the SDK\'s own session integration is named as this module expects', () => {
  let src = '';
  try { src = fs.readFileSync(require.resolve('@sentry/electron/main/integrations/main-process-session.js'), 'utf8'); } catch (_) { return; }
  assert.match(src, /name: 'MainProcessSession'/, '@sentry/electron renamed its session integration: update SESSION_INTEGRATIONS');
});

test('main.js starts Sentry only behind the consent read, after the user-data override, without sessions', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const init = main.indexOf('sentry.init({');
  const gate = main.indexOf('SentryConsent.crashConsentAtStartup(');
  const userData = main.indexOf("app.setPath('userData', process.env.KHAYT_USER_DATA)");
  assert.ok(gate > 0 && gate < init, 'the consent read gates the init');
  assert.ok(userData > 0 && userData < gate, 'the store is read after the user-data path is final');
  assert.match(main.slice(init, init + 2500), /integrations: \(defaults\) => SentryConsent\.withoutSessions\(defaults\)/);
  assert.equal((main.match(/sentry\.init\(/g) || []).length, 1, 'one init');
});

/* ── No minidumps (website claims audit P7): raw process memory, which beforeSend cannot scrub,
 *    is never uploaded; /privacy promises error, stack trace and basic device details only. ── */

test('the native-crash integrations are left out: no minidump is ever uploaded', () => {
  const { withoutSessions, NATIVE_CRASH_INTEGRATIONS } = require('../lib/main/sentry-consent.js');
  assert.deepEqual(NATIVE_CRASH_INTEGRATIONS, ['SentryMinidump', 'ElectronMinidump']);
  const defaults = ['SentryMinidump', 'ElectronBreadcrumbs', 'ElectronMinidump', 'MainProcessSession', 'OnUncaughtException', 'Node', 'NormalizePaths']
    .map((name) => ({ name }));
  assert.deepEqual(withoutSessions(defaults).map((i) => i.name), ['ElectronBreadcrumbs', 'OnUncaughtException', 'Node', 'NormalizePaths'],
    'JavaScript errors still reported; sessions and minidumps never');
});

test('against the INSTALLED SDK: its first default integration is the minidump one, and these are its real names', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = path.join(__dirname, '..', 'node_modules', '@sentry', 'electron');   // its exports hide package.json from require.resolve
  const sdk = fs.readFileSync(path.join(dir, 'main', 'sdk.js'), 'utf8');
  const start = sdk.indexOf('function getDefaultIntegrations');
  const list = sdk.slice(start, sdk.indexOf('];', start));
  assert.match(list, /sentryMinidumpIntegration\(\)/, 'the native crash handler is a DEFAULT integration: it has to be taken out');
  const named = (file) => fs.readFileSync(path.join(dir, 'main', 'integrations', file), 'utf8');
  assert.match(named('sentry-minidump/index.js'), /name: 'SentryMinidump'/, 'the name withoutSessions filters is the one the SDK gives it');
  assert.match(named('electron-minidump.js'), /name: 'ElectronMinidump'/);
  // And main.js hands Sentry exactly this filter.
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /integrations: \(defaults\) => SentryConsent\.withoutSessions\(defaults\)/);
});

/* ── Beyond "error, stack trace and basic device details" (Dev Hub, Dec 5): node's local variables
 *    and console breadcrumbs are not collected at all. ── */

test('local variables and console breadcrumbs are left out, by the names the installed SDK gives them', () => {
  const { withoutSessions, BEYOND_PRIVACY_INTEGRATIONS } = require('../lib/main/sentry-consent.js');
  assert.deepEqual(BEYOND_PRIVACY_INTEGRATIONS, ['LocalVariablesAsync', 'LocalVariables', 'Console']);
  const kept = withoutSessions(['LocalVariablesAsync', 'LocalVariables', 'Console', 'ContextLines', 'LinkedErrors'].map((name) => ({ name })));
  assert.deepEqual(kept.map((i) => i.name), ['ContextLines', 'LinkedErrors']);
  const fs = require('node:fs');
  const path = require('node:path');
  const nm = path.join(__dirname, '..', 'node_modules', '@sentry');
  const read = (p) => fs.readFileSync(path.join(nm, p), 'utf8');
  // The Node in Electron 44 is >= 19: node-core picks the ASYNC integration there.
  assert.match(read('node-core/build/cjs/integrations/local-variables/index.js'), /major < 19 \? localVariablesSync\.localVariablesSyncIntegration\(options\) : localVariablesAsync\.localVariablesAsyncIntegration\(options\)/);
  assert.match(read('node-core/build/cjs/integrations/local-variables/local-variables-async.js'), /name: "LocalVariablesAsync"/);
  assert.match(read('node-core/build/cjs/integrations/local-variables/local-variables-sync.js'), /INTEGRATION_NAME = "LocalVariables"/);
  assert.match(read('core/build/cjs/integrations/console.js'), /INTEGRATION_NAME = "Console"/);
  // And @sentry/electron's own default list carries both.
  const sdk = read('electron/main/sdk.js');
  const start = sdk.indexOf('function getDefaultIntegrations');
  const list = sdk.slice(start, sdk.indexOf('];', start));
  assert.match(list, /node\.localVariablesIntegration\(\)/);
  assert.match(list, /node\.consoleIntegration\(\)/);
  // ALL FOUR names pinned in one place, against the installed SDK.
  for (const n of ['SentryMinidump', 'ElectronMinidump', 'LocalVariablesAsync', 'Console']) {
    assert.ok(withoutSessions([{ name: n }]).length === 0, n + ' is left out');
  }
});

/** A sample event from the real @sentry/node in a child process (it patches console and process). */
function sampleEvent(...args) {
  const { spawnSync } = require('node:child_process');
  const path = require('node:path');
  // spawnSync, not execFileSync: an UNCAUGHT error ends the child with a non-zero status, on purpose.
  const out = spawnSync(process.execPath, [path.join(__dirname, 'helpers', 'sentry-sample-event.js'), ...args], { encoding: 'utf8', timeout: 30000 }).stdout || '';
  const line = out.split('\n').find((l) => l.startsWith('@@'));
  assert.ok(line, 'the child reported an event');
  return JSON.parse(line.slice(2));
}

test('a sample event with our integrations carries no frame vars and no console breadcrumbs; the defaults do carry the console line (the control)', () => {
  const ours = sampleEvent('filtered');
  assert.equal(ours.hasEvent, true, 'errors are still reported');
  assert.equal(ours.consoleBreadcrumbs, 0, 'no console breadcrumb');
  assert.equal(ours.frameVars, false, 'no local variable values');
  for (const n of ['Console', 'LocalVariablesAsync', 'LocalVariables']) assert.ok(!ours.integrations.includes(n), n + ' did not run');
  const theirs = sampleEvent('default');
  assert.equal(theirs.consoleBreadcrumbs, 1, 'the control: Sentry\'s defaults put the logged line on the event');
  assert.ok(theirs.integrations.includes('LocalVariablesAsync') && theirs.integrations.includes('Console'));
  // An UNCAUGHT error, the case the local-variables integration is for. (Its values are attached
  // asynchronously and do not show in this short-lived child even with the defaults, so the
  // integration NOT RUNNING, asserted above, is the guard for frame vars.)
  const uncaught = sampleEvent('uncaught', 'filtered');
  assert.equal(uncaught.consoleBreadcrumbs, 0);
  assert.equal(uncaught.frameVars, false);
});
