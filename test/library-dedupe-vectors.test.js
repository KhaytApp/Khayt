'use strict';
// #2952: the duplicates merge the Mac now runs natively is held to these vectors, and the vectors to lib.
const { test } = require('node:test');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('the library-dedupe vectors are what lib writes today', () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-library-dedupe-vectors.js'), '--check'], { stdio: 'pipe' });
});
