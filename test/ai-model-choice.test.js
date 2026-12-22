/**
 * A shop's AI model is the shop's. Moving the default (Dec 2026, to
 * claude-opus-5-6) must not move a shop that has a model saved, and a key whose
 * account keeps no data, which Opus 5.6 refuses, must be told why in plain words
 * and keep working on the model it had.
 *
 * The REAL main.js handler runs here, against a stand-in for the service that
 * refuses Opus 5.6 the way Anthropic documents it.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const aiTools = require('../lib/ai-tools.js');
const aiProviders = require('../lib/ai-providers.js');

const ROOT = path.join(__dirname, '..');
const VECTORS = require('./fixtures/ai-http-error-vectors.json');
const RETENTION = VECTORS.cases[0];

/** The handler out of main.js, with the Electron and network edges handed in. */
function handler({ ai, fetch }) {
  const src = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const start = src.indexOf("ipcMain.handle('hub:ai-extract'");
  const end = src.indexOf('\n});', start) + 4;
  assert.ok(start > 0 && end > start, 'the handler is in main.js');
  let fn = null;
  const deps = {
    ipcMain: { handle: (_name, f) => { fn = f; } },
    resolveStoreSecret: (v) => v,
    readStoreDecryptedFromDisk: () => ({ settings: { ai } }),
    aiPrivacy: { isFeatureEnabled: () => true },
    outboundRefusal: async () => null,
    aiTools, aiProviders, fetch,
    setTimeout: (f) => { f(); return 0; },
  };
  new Function(...Object.keys(deps), src.slice(start, end))(...Object.values(deps));
  return fn;
}

/** An account with zero data retention: Opus 5.6 is refused, other models answer. */
function zeroRetentionService() {
  const asked = [];
  const fetch = async (_url, init) => {
    const { model } = JSON.parse(init.body);
    asked.push(model);
    if (model === 'claude-opus-5-6') {
      return { ok: false, status: 400, headers: { get: () => null }, json: async () => RETENTION.body };
    }
    return {
      ok: true, status: 200, headers: { get: () => null },
      json: async () => ({ model, stop_reason: 'tool_use', usage: {}, content: [{ type: 'tool_use', name: 'x', input: { grams: 12 } }] }),
    };
  };
  return { asked, fetch };
}

const call = (ai, model) => ({ apiKey: 'test-key', model, task: 'quote', request: 'a cube', schema: { type: 'object' } });

test('a zero-retention key on Opus 5.6 is told why and what to do, once, without the raw error', async () => {
  const service = zeroRetentionService();
  const run = handler({ ai: { provider: 'anthropic' }, fetch: service.fetch });
  const r = await run(null, call({}, ''));
  assert.deepEqual(service.asked, ['claude-opus-5-6'], 'no model saved: the default, asked once');
  assert.equal(r.ok, false);
  assert.equal(r.error, RETENTION.message);
  assert.doesNotMatch(r.error, /organization or workspace|HTTP|400|invalid/);
});

test('the same key still works with the model the shop had before', async () => {
  for (const had of ['claude-opus-5', 'claude-opus-5-5', 'claude-sonnet-5']) {
    const service = zeroRetentionService();
    const ai = { provider: 'anthropic', model: had };
    const r = await handler({ ai, fetch: service.fetch })(null, call(ai, had));
    assert.deepEqual(service.asked, [had], 'the saved model is asked for, and nothing else');
    assert.equal(r.ok, true);
    assert.deepEqual(r.draft, { grams: 12 });
    assert.equal(ai.model, had, 'and the saved choice is untouched');
  }
});

test('a saved model wins over the default when the caller names none', async () => {
  const service = zeroRetentionService();
  const ai = { provider: 'anthropic', model: 'claude-opus-5' };
  await handler({ ai, fetch: service.fetch })(null, call(ai, undefined));
  assert.deepEqual(service.asked, ['claude-opus-5']);
});

test('loading a book keeps its saved model: the defaults go under it, never over', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'app-state.js'), 'utf8');
  assert.match(src, /settings = Object\.assign\(\{\}, defaultSettings\(\), saved\)/);
  // Every caller that names a fallback names it AFTER the saved model.
  for (const f of ['build.js', 'integrations.js']) {
    const js = fs.readFileSync(path.join(ROOT, 'renderer', f), 'utf8');
    for (const line of js.split('\n').filter((l) => l.includes("'claude-opus-5-6'"))) {
      assert.match(line, /ai\.model\) \|\| 'claude-opus-5-6'|ai\.model \|\| 'claude-opus-5-6'|Object\.assign\(\{ model: 'claude-opus-5-6' \}, settings\.ai,/, `${f}: ${line.trim()}`);
    }
  }
});

test('refused requests read as the shared vectors say', () => {
  for (const c of VECTORS.cases) {
    assert.equal(aiTools.describeHttpError(c.status, c.body), c.message, c.name);
    assert.equal(aiTools.shouldRetry(c.status), c.retry, c.name);
  }
});
