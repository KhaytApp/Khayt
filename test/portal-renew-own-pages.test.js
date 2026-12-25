'use strict';
/** The shop's details changed: this computer publishes its own pages once more, spread out (portal-watch.js). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
require('../lib/tax.js');
require('../lib/content-languages.js');
const R = require('../lib/portal-refresh.js');

/** A shop with published pages, and a clock and timers of its own. `answer(id)`: what the cloud says. */
async function shop(t, ids, answer, kept) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-25T10:00:00Z') });
  const g = globalThis, sent = [];
  // A window of its own each time: what it remembers is only what it kept beside the book.
  const start = () => { delete require.cache[require.resolve('../renderer/portal-watch.js')]; return require('../renderer/portal-watch.js'); };
  let W = start();
  const old = { bizEn: 'Shop', addrEn: '1 Street', cloud: { enabled: true, shopId: 'S' } };
  const store = new Map(kept === null ? [] : [['khayt.portalRenewed.v1', JSON.stringify({ S: R.renewPrint(old) })]]);
  Object.assign(g, {
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) }, KhaytCloudSync: undefined,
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
  return { sent, pass, look: async () => { await W.renewOwnPages(); }, ids: () => sent.map((s) => s[0]), restart: () => { W = start(); }, old };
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

test('the first look after the update only remembers: nothing is sent, and the next change is', async (t) => {
  const s = await shop(t, ['A'], null, null);
  await s.look(); await s.pass(10 * MIN);
  assert.deepEqual(s.ids(), []);
  settings.addrEn = '3 Street';
  await s.look(); await s.pass(10 * MIN);
  assert.deepEqual(s.ids(), ['A']);
});

test('two computers with one id and different addresses: the one that changed sends once, the other never', async (t) => {
  const s = await shop(t, ['A', 'B']);
  await s.look(); await s.pass(20 * MIN);
  assert.deepEqual(s.ids(), ['A', 'B']);
  // The other one: the same id, the same book, its own (old) address and its own memory.
  settings = { ...s.old };
  localStorage.setItem('khayt.portalRenewed.v1', JSON.stringify({ S: R.renewPrint(s.old) }));
  s.restart();
  for (let i = 0; i < 4; i++) { await s.look(); await s.pass(20 * MIN); }
  assert.equal(s.sent.length, 2);
  // Back at the first: the pages still carry its own details, and had they not, nothing changed here.
  settings = { ...s.old, addrEn: '2 Street' };
  localStorage.setItem('khayt.portalRenewed.v1', JSON.stringify({ S: R.renewPrint(settings) }));
  printLog[0].portalPageBy.shop = R.shopPrint(s.old).shop;
  s.restart();
  await s.look(); await s.pass(20 * MIN);
  assert.equal(s.sent.length, 2);
});

test('Khayt closed in the middle: the rest goes out after the restart', async (t) => {
  const s = await shop(t, ['A', 'B', 'C']);
  await s.look(); await s.pass(5 * MIN);
  assert.deepEqual(s.ids(), ['A']);
  t.mock.timers.reset(); t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-25T12:00:00Z') });
  s.restart();
  await s.look(); await s.pass(10 * MIN);
  assert.deepEqual(s.ids(), ['A', 'B', 'C']);
});

test('refused: not begun again, until a restart or a change in Settings', async (t) => {
  let no = true;
  const s = await shop(t, ['A', 'B', 'C', 'D'], (id) => { if (no) printLog.find((o) => o.id === id).portalRepublishRefusals = 1; return no ? 'failed' : 'published'; });
  for (let i = 0; i < 4; i++) { await s.look(); await s.pass(20 * MIN); }
  assert.deepEqual(s.ids(), ['A'], 'one page is owed, not one more at every look');
  s.restart();
  for (let i = 0; i < 3; i++) { await s.look(); await s.pass(20 * MIN); }
  assert.deepEqual(s.ids(), ['A', 'B']);
  // A sync writes the cloud's revision and its time there every few minutes: that is no change in Settings.
  settings.cloud = { ...settings.cloud, lastServerRev: 41, lastSyncAt: '2026-12-25T10:00:00.000Z' };
  await s.look(); await s.pass(20 * MIN);
  assert.deepEqual(s.ids(), ['A', 'B'], 'a sync doesn\'t lift the stop');
  no = false;
  settings.cloud = { ...settings.cloud, token: 'a new sign-in' };
  await s.look(); await s.pass(20 * MIN);
  assert.deepEqual(s.ids(), ['A', 'B', 'C', 'D']);
});

test('nothing can be published (the trial is over): asked once, and the change isn\'t forgotten', async (t) => {
  let over = true;
  const s = await shop(t, ['A'], () => { if (over) printLog[0].portalPageBy.shop = R.shopPrint(s.old).shop; return over ? 'skipped' : 'published'; });
  for (let i = 0; i < 3; i++) { await s.look(); await s.pass(20 * MIN); }
  assert.deepEqual(s.ids(), ['A']);
  over = false; s.restart();
  await s.look(); await s.pass(20 * MIN);
  assert.deepEqual(s.ids(), ['A', 'A']);
});

test('one pull before the first page: a job deleted elsewhere is not put back up', async (t) => {
  const s = await shop(t, ['A', 'B', 'C']);
  let pulls = 0;
  globalThis.KhaytCloudSync = { isOn: () => true, pullOnce: async () => { pulls++; printLog = printLog.filter((o) => o.id !== 'A'); printLog[0].cloudPublished = false; } };
  await s.look(); await s.pass(20 * MIN);
  assert.deepEqual([s.ids(), pulls], [['C'], 1]);
});

test('a cloud that doesn\'t answer the pull holds nothing up', async (t) => {
  const s = await shop(t, ['A']);
  globalThis.KhaytCloudSync = { isOn: () => true, pullOnce: () => new Promise(() => {}) };
  await s.look(); await s.pass(6 * MIN);
  assert.deepEqual(s.ids(), ['A']);
});

test('the look asks for it', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../renderer/portal-watch.js'), 'utf8');
  assert.match(src, /await republishExpiredQuotes\(\);\n    await renewOwnPages\(\);/);
});
