'use strict';
/**
 * A time limit for each test file, loaded into every one by `npm test` (node --require … --test).
 *
 * A test that fails halfway can leave a timer or a socket behind, and then its file never ends: the CI
 * job sits until its own 25-minute limit and never says which file it was (Dec 25 2026). Node's
 * --test-timeout doesn't help: it bounds a test, not the file's process, and by then every test is over
 * (tried on Node 24 and 26). This timer doesn't keep a finished file alive; it only ends one that hangs.
 *
 * KHAYT_TEST_FILE_LIMIT_MS sets another limit, for a slow machine.
 */
const LIMIT_MS = Number(process.env.KHAYT_TEST_FILE_LIMIT_MS) || 5 * 60 * 1000;

// Only a process the test runner started for a file; the runner itself lasts as long as the suite.
if (process.env.NODE_TEST_CONTEXT) {
  setTimeout(() => {
    const left = process.getActiveResourcesInfo().join(', ') || 'nothing it can name';
    require('node:fs').writeSync(2, `\n${process.argv[1]} did not end within ${Math.round(LIMIT_MS / 1000)} s, so it was stopped. Still open: ${left}.\n`);
    process.exit(1);
  }, LIMIT_MS).unref();
}
