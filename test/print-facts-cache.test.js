'use strict';
/**
 * Feature review (Dec 2) of #2858: every open of the Edit print file dialog read the 3MF again (up
 * to 200 MB) and built its mesh in the shared worker. Now once per version of the file
 * (lib/main/print-facts-cache.js), wired in main.js hub:printlib-facts.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPrintFactsCache } = require('../lib/main/print-facts-cache');

function counting(answer) {
  const calls = [];
  const c = createPrintFactsCache({ run: async (p) => { calls.push(p); return answer ? answer(p, calls.length) : { ok: true, facts: { plates: 1, p } }; }, max: 3 });
  return { c, calls };
}
const ST = { size: 1000, mtimeMs: 1 };

test('the same file opened again: read once', async () => {
  const { c, calls } = counting();
  const a = await c.get('/lib/a.3mf', ST);
  const b = await c.get('/lib/a.3mf', ST);
  assert.deepEqual(a, b);
  assert.equal(calls.length, 1);
});

test('a file that changed (size or time) is read afresh, and its old answer goes', async () => {
  const { c, calls } = counting();
  await c.get('/lib/a.3mf', ST);
  await c.get('/lib/a.3mf', { size: 1000, mtimeMs: 2 });
  await c.get('/lib/a.3mf', { size: 2000, mtimeMs: 2 });
  assert.equal(calls.length, 3);
  assert.equal(c.size(), 1, 'one version kept per file');
});

test('two opens while the first read runs: one read, both answered', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const calls = [];
  const c = createPrintFactsCache({ run: async (p) => { calls.push(p); await gate; return { ok: true, facts: {} }; } });
  const one = c.get('/lib/a.3mf', ST);
  const two = c.get('/lib/a.3mf', ST);
  release();
  assert.deepEqual(await one, await two);
  assert.equal(calls.length, 1);
});

test('a failed read is not kept; at most `max` files, the least recently used forgotten', async () => {
  const { c, calls } = counting((p, n) => (n === 1 ? { ok: false } : { ok: true, facts: { p } }));
  await c.get('/lib/a.3mf', ST);
  await c.get('/lib/a.3mf', ST);
  assert.equal(calls.length, 2, 'tried again after a failure');
  await c.get('/lib/b.3mf', ST);
  await c.get('/lib/c.3mf', ST);
  await c.get('/lib/a.3mf', ST);           // a is now the most recent
  await c.get('/lib/d.3mf', ST);           // b goes
  assert.equal(c.size(), 3);
  const before = calls.length;
  await c.get('/lib/a.3mf', ST);
  assert.equal(calls.length, before, 'a kept');
  await c.get('/lib/b.3mf', ST);
  assert.equal(calls.length, before + 1, 'b was forgotten');
});

test('main.js: hub:printlib-facts answers through the cache', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const at = src.indexOf("ipcMain.handle('hub:printlib-facts'");
  const body = src.slice(at, src.indexOf('});', at));
  assert.match(body, /printFactsCache\(\)\.get\(safe, stat\)/);
  assert.doesNotMatch(body, /mfRun\('printFacts'/, 'never straight to the worker');
});
