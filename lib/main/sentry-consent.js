'use strict';
/**
 * Whether crash reporting may START, read from the store on disk before the
 * app is ready (main.js), and what Sentry may run once it has.
 *
 * Sentry was initialised on every packaged launch with consent checked only
 * in beforeSend, and its default MainProcessSession integration sends
 * release-health SESSION envelopes that never pass through beforeSend: a
 * desktop that never opted in still told sentry.io its release, environment
 * and session status (and its IP) on every launch, against "Khayt sends
 * nothing by default" and /privacy (Mac outbound audit, Nov 19). Now the SDK
 * is not initialised at all unless the shop opted in to crash reports, and
 * sessions are left out even then. Turning consent ON takes effect at the
 * next launch; turning it OFF is still honoured at once by beforeSend.
 *
 * Fails CLOSED: no store, an unreadable one, a parse error or anything but
 * `settings.telemetry.crashOptIn === true` is "no".
 */

const MAX_BYTES = 50 * 1024 * 1024;   // the store's own read limit (hub:load-store)

function crashConsentAtStartup(fs, file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > MAX_BYTES) return false;
    const raw = fs.readFileSync(file, 'utf8');
    // Most shops never opt in: one string search, no parse, for them. The
    // parse below is the decision; this only skips it when it cannot be yes.
    if (raw.indexOf('"crashOptIn":true') === -1 && raw.indexOf('"crashOptIn": true') === -1) return false;
    const store = JSON.parse(raw);
    const tm = store && store.settings && store.settings.telemetry;
    return !!(tm && tm.crashOptIn === true);
  } catch (_) {
    return false;
  }
}

/**
 * The default integrations without what bypasses beforeSend:
 *  - release-health SESSIONS: their envelopes never pass through it. The two names
 *    @sentry/electron 7 gives them.
 *  - NATIVE CRASHES (website claims audit P7, Dec 2026): the SDK's first default integration,
 *    `SentryMinidump`, turns on the native crash handler and uploads a MINIDUMP, a slice of raw
 *    process memory that beforeSend cannot scrub (it may hold anything the app had in memory: a
 *    customer's details, a key). /privacy promises "error, stack trace and basic device
 *    details" and nothing more. `ElectronMinidump` (not a default; Electron's own crashReporter
 *    sending to Sentry) is left out too, so neither way can come back by a config change.
 *  - what goes beyond "error, stack trace and basic device details" (Dev Hub, Dec 5): node's
 *    LOCAL VARIABLES (the values of locals in each stack frame; `LocalVariablesAsync` on the Node
 *    Electron ships, `LocalVariables` on older) and CONSOLE (everything the app logs, as
 *    breadcrumbs on every event). Not collected at all, rather than collected and then scrubbed.
 * A native crash is then simply not reported; JavaScript errors in every process still are.
 */
const SESSION_INTEGRATIONS = ['MainProcessSession', 'BrowserWindowSession'];
const NATIVE_CRASH_INTEGRATIONS = ['SentryMinidump', 'ElectronMinidump'];
const BEYOND_PRIVACY_INTEGRATIONS = ['LocalVariablesAsync', 'LocalVariables', 'Console'];
const LEFT_OUT = SESSION_INTEGRATIONS.concat(NATIVE_CRASH_INTEGRATIONS, BEYOND_PRIVACY_INTEGRATIONS);
function withoutSessions(defaults) {
  return (Array.isArray(defaults) ? defaults : []).filter((i) => !(i && LEFT_OUT.includes(i.name)));
}

module.exports = { crashConsentAtStartup, withoutSessions, SESSION_INTEGRATIONS, NATIVE_CRASH_INTEGRATIONS, BEYOND_PRIVACY_INTEGRATIONS, MAX_BYTES };
