'use strict';
/** The shop's details changed: this computer publishes its own pages once more, spread out (portal-watch.js). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../lib/tax.js');
require('../lib/content-languages.js');
const R = require('../lib/portal-refresh.js');
const W = require('../renderer/portal-watch.js');

/** A shop with published pages, and a clock and timers of its own. `answer(id)`: what the cloud says. */
async function shop(t, ids, answer) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-25T10:00:00Z') });
  const g = globalThis, sent = [];
  const old = { bizEn: 'Shop', addrEn: '1 Street', cloud: { enabled: true, shopId: 'S' } };
  Object.assign(g, {
    window: g, KhaytPortalRefresh: R, KhaytPortalOwner: {}, hubAPI: { cloudPublishedList: async () => ({ ok: true, items: [] }) },
    settings: { ...old, addrEn: '2 Street' }, shopField: (f) => g.settings[f + 'En'] || '', adoptSelf: async () => {}, knownComputer: () => 'pc-me', saveAll() {},
    printLog: ids.map((id) => ({ id, status: 'pending', cloudPublished: true, trackingToken: 't' + id, portalPageBy: { id: 'pc-me', at: '2026-12-24T10:00:00.000Z', ...R.shopPrint(old) } })),
    republishPortalIfPublished: async (id) => {
      const o = g.printLog.find((x) => x.id === id);
      sent.push([id, g.settings.addrEn, Date.now()]);
      Object.assign(o, R.publishedBy(o, 'pc-me', Date.now(), R.shopPrint(g.settings)));
      const said = answer ? answer(id) : 'published';
      if (said === 'failed') o.portalRepublishOwed = true;
      return said;
    },
  });
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const pass = async (ms) => { for (let left = ms; left > 0; left -= 1000) { t.mock.timers.tick(Math.min(1000, left)); await settle(); } };
  return { sent, pass, look: async () => { await W.renewOwnPages(); }, ids: () => sent.map((s) => s[0]) };
}
const MIN = 60 * 1000;

test('nothing in the first five minutes, then one page every fifteen seconds, each once', async (t) => {
  const s = await shop(t, ['A', 'B', 'C']);
  await s.look();
  await s.pass(5 * MIN - 1000);
  assert.deepEqual(s.ids(), []);
  await s.pass(1000);
  assert.deepEqual(s.ids(), ['A']);
  await s.look();   // a look in between starts nothing new
  await s.pass(10 * MIN);
  assert.deepEqual(s.ids(), ['A', 'B', 'C']);
  assert.equal(s.sent[2][2] - s.sent[0][2], 30 * 1000);
  await s.look(); await s.pass(10 * MIN);
  assert.equal(s.sent.length, 3, 'and never again');
});

test('changed again meanwhile: another five minutes, and all pages get the last details', async (t) => {
  const s = await shop(t, ['A', 'B']);
  await s.look();
  await s.pass(5 * MIN);
  assert.deepEqual(s.sent.map((x) => x.slice(0, 2)), [['A', '2 Street']]);
  settings.addrEn = '3 Street';
  await s.pass(5 * MIN);
  assert.equal(s.sent.length, 1);
  await s.pass(MIN);
  assert.deepEqual(s.sent.slice(1).map((x) => x.slice(0, 2)), [['A', '3 Street'], ['B', '3 Street']]);
});

test('the cloud fails: the round ends there, and the next look begins again with the rest', async (t) => {
  let down = true;
  const s = await shop(t, ['A', 'B'], () => (down ? 'failed' : 'published'));
  await s.look(); await s.pass(20 * MIN);
  assert.deepEqual(s.ids(), ['A']);
  down = false;
  await s.look(); await s.pass(20 * MIN);
  assert.deepEqual(s.ids(), ['A', 'B'], 'A is owed a retry of its own');
});

test('a page there is nothing to send for doesn\'t hold the others up, and isn\'t asked for ever', async (t) => {
  const s = await shop(t, ['A', 'B'], (id) => { if (id === 'A') printLog[0].portalPageBy.shop = '0123456789abcdef'; return id === 'A' ? 'skipped' : 'published'; });
  await s.look(); await s.pass(10 * MIN);
  assert.deepEqual(s.ids(), ['A', 'B']);
});

test('put back within five minutes: nothing is sent', async (t) => {
  const s = await shop(t, ['A']);
  await s.look();
  settings.addrEn = '1 Street';
  await s.pass(10 * MIN);
  assert.deepEqual(s.ids(), []);
});

test('the look asks for it', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../renderer/portal-watch.js'), 'utf8');
  assert.match(src, /await republishExpiredQuotes\(\);\n    await renewOwnPages\(\);/);
});
