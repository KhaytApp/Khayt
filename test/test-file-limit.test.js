'use strict';
/** The limit `npm test` puts on each file (scripts/test-file-limit.js): one that hangs is ended and named. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const LIMIT = './scripts/test-file-limit.js';

test('npm test loads the limit into every file', () => {
  assert.match(require('../package.json').scripts.test, /^node --require \.\/scripts\/test-file-limit\.js --test test\/\*\.test\.js$/);
});

test('a file whose test fails and leaves a timer running is ended and named; one that ends is left alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-limit-'));
  try {
    fs.writeFileSync(path.join(dir, 'ends.test.js'), "require('node:test').test('fine', () => {});");
    fs.writeFileSync(path.join(dir, 'hangs.test.js'), "require('node:test').test('boom', () => { setInterval(() => {}, 5); throw new Error('boom'); });");
    const env = { ...process.env, KHAYT_TEST_FILE_LIMIT_MS: '1500' };
    delete env.NODE_TEST_CONTEXT;   // this file is itself run by the test runner
    delete env.NODE_OPTIONS;
    const run = (name) => spawnSync(process.execPath, ['--require', LIMIT, '--test', '--test-reporter=tap', path.join(dir, name)], { cwd: ROOT, env, encoding: 'utf8', timeout: 60000 });
    const good = run('ends.test.js'), bad = run('hangs.test.js');
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.equal(bad.status, 1, `ended by the limit, not by this test's own (${bad.signal})`);
    assert.match(bad.stdout + bad.stderr, /hangs\.test\.js did not end within 2 s/);
    assert.match(bad.stdout, /not ok \d+ - boom/, 'and the failure itself is still told');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
