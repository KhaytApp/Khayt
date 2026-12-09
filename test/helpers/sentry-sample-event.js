'use strict';
/**
 * Run in a CHILD process by test/sentry-consent.test.js (Sentry patches console and process
 * globals). Initialises the real @sentry/node with a transport that only records, logs a line to
 * the console, captures an error thrown from a function with a local holding sample data, and
 * prints the event that would have been sent, as JSON.
 *
 *   node test/helpers/sentry-sample-event.js filtered            caught, our integrations (lib/main/sentry-consent.js)
 *   node test/helpers/sentry-sample-event.js default             caught, Sentry's defaults (the control)
 *   node test/helpers/sentry-sample-event.js uncaught [filtered] an UNCAUGHT error, defaults or ours
 *
 * The data is synthetic. Nothing leaves the process: the transport never sends.
 */
const Sentry = require('@sentry/node');
const { withoutSessions } = require('../../lib/main/sentry-consent.js');

const mode = process.argv[2];
const sent = [];
const transport = () => ({
  send: async (envelope) => {
    for (const item of envelope[1]) if (item[0] && item[0].type === 'event') sent.push(item[1]);
    return { statusCode: 200 };
  },
  flush: async () => true,
});

Sentry.init({
  dsn: 'https://public@example.invalid/1',
  transport,
  includeLocalVariables: true,
  integrations: process.argv[3] === 'filtered' || mode === 'filtered' ? (d) => withoutSessions(d) : (d) => d,
  // Recorded here as well: an UNCAUGHT error ends the process before the transport returns.
  beforeSend: (event) => { report(event); return event; },
});

let reported = false;
function report(event) {
  if (reported) return;
  reported = true;
  const frames = event && event.exception && event.exception.values
    ? event.exception.values.flatMap((v) => (v.stacktrace && v.stacktrace.frames) || []) : [];
  process.stdout.write('\n@@' + JSON.stringify({
    integrations: Sentry.getClient().getOptions().integrations.map((i) => i.name),
    hasEvent: !!event,
    frameVars: frames.some((f) => f && f.vars && Object.keys(f.vars).length),
    consoleBreadcrumbs: ((event && event.breadcrumbs) || []).filter((b) => b && b.category === 'console').length,
  }) + '\n');
}

console.log('SAMPLE-CUSTOMER-LINE Test Customer, 0500000001');

function failing() {
  // eslint-disable-next-line no-unused-vars
  const customerName = 'Test Customer';
  throw new Error('sample failure');
}

if (mode === 'uncaught') {
  // An error nobody catches: what the local-variables integration captures values for.
  setTimeout(failing, 50);
} else {
  (async () => {
    try { failing(); } catch (e) { Sentry.captureException(e); }
    await Sentry.flush(2000);
  })();
}
