'use strict';
// The cloud answered and its data could not be merged (renderer/cloud-sync.js MERGE_FAILED). Settings
// showed "Sync error" with a raw English exception as its hover text. Now the badge says, in the
// shop's language, that the cloud copy isn't being updated.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/settings.js'), 'utf8');
const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];
const words = (l) => { const w = {}; vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', `renderer/locales/${l}.js`), 'utf8'), { window: w, globalThis: w, module: undefined }); const seen = []; const walk = (o) => { if (!o || typeof o !== 'object' || seen.includes(o)) return null; seen.push(o); if (typeof o['cloud.merge_failed'] === 'string') return o; for (const v of Object.values(o)) { const r = walk(v); if (r) return r; } return null; }; return walk(w); };

function page(lang, sync) {
  const W = words(lang);
  const badge = { style: {}, title: '', textContent: '', removeAttribute() { this.title = ''; } };
  const ctx = vm.createContext({ KhaytCloudSync: sync, lastDeletionCode: null, t: (k) => W[k], numbersStuckText: () => '',
    document: { getElementById: (id) => (id === 'cloudSyncStatus' ? badge : null) } });
  ctx.window = ctx;
  const cut = (a) => { const i = src.indexOf(a); return src.slice(i, src.indexOf('\n}\n', i) + 3); };
  vm.runInContext(cut('function cloudSyncStatusLabel(') + cut('function paintCloudSyncStatus('), ctx);
  return { badge, paint: ctx.paintCloudSyncStatus, W };
}
function failingSync() {
  delete require.cache[require.resolve('../renderer/cloud-sync.js')];
  const S = require('../renderer/cloud-sync.js');
  S.configure({ pull: async () => ({ ok: true, rev: 3, store: { printLog: [] } }), push: async () => ({ conflict: true }),
    buildSnapshot: () => { if (S.breaks) throw new TypeError("Cannot read properties of undefined (reading 'id')"); return {}; }, applySnapshot: () => {}, save: () => {}, retryBaseMs: 1e6, retryMaxMs: 1e6 });
  return S;
}

test('a failed merge says the cloud copy is not updated, never the exception, in every language', async () => {
  const S = failingSync();
  const log = console.error; const logged = []; console.error = (...a) => logged.push(a);
  try {
    const push = async () => { S.breaks = true; return { conflict: true }; };
    S.configure({ pull: async () => ({ ok: true, rev: 3, store: { printLog: [] } }), push,
      buildSnapshot: () => { if (S.breaks) throw new TypeError("Cannot read properties of undefined (reading 'id')"); return {}; }, applySnapshot: () => {}, save: () => {}, retryBaseMs: 1e6, retryMaxMs: 1e6 });
    const r = await S.syncNow();
    assert.equal(r.code, 'MERGE_FAILED');
    assert.equal(S.refusalCode(), 'MERGE_FAILED');
    assert.equal(logged.length, 1, 'the reason is in the log');
    for (const l of LANGS) {
      const p = page(l, S);
      for (const said of [{ code: 'MERGE_FAILED', error: r.error }, {}, undefined]) {   // as it happens; the page drawn again
        p.paint('error', said);
        assert.equal(p.badge.textContent, p.W['cloud.merge_failed'], l);
        assert.equal(p.badge.title, p.W['cloud.merge_failed_why'], l);
      }
      p.paint('synced', {});
      assert.equal(p.badge.title, '', 'gone once it works');
      assert.equal(p.badge.textContent, p.W['cloud.status_synced']);
    }
  } finally { console.error = log; S.stop(); }
});
test('another refusal keeps its own words', () => {
  const p = page('en', { refusalCode: () => null, error: () => 'Store exceeds your plan\'s size limit' });
  p.paint('error', {});
  assert.equal(p.badge.title, 'Store exceeds your plan\'s size limit');
  assert.equal(p.badge.textContent, 'Sync error');
});
test('the settings page paints the badge again after it is drawn', () => {
  const i = src.indexOf('function renderCloudSettings()');
  assert.match(src.slice(i, src.indexOf('\n}\n', i)), /if \(connected && window\.KhaytCloudSync\) paintCloudSyncStatus\(window\.KhaytCloudSync\.status\(\)\);/);
});
