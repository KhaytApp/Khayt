'use strict';
/** One customer code per job, the same on every computer of a shop (Dev Hub, Dec 25 2026; lib/customer-code.js, lib/sync.js keepCode). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const C = require('../lib/customer-code.js');
const { merge, send } = require('../scripts/write-customer-code-vectors.js');
const V = require('./fixtures/customer-code-vectors.json');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const plain = (x) => JSON.parse(JSON.stringify(x));

test('the shared cases: key, codes, merges both ways, what is sent', () => {
  for (const k of V.codes) {
    const key = C.customerKey(Buffer.from(k.dataKey, 'hex'));
    assert.equal(key.toString('hex'), k.customerKey);
    for (const c of k.codes) assert.equal(C.codeFor(key, c.id), c.code, c.id);
  }
  for (const m of V.merges) { assert.deepEqual(merge(m), m.then, m.why); assert.deepEqual(merge({ mine: m.cloud, cloud: m.mine }), m.turned, m.why + ', turned'); }
  for (const s of V.sends) assert.equal(send(s), s.send, s.why);
});

test('whichever copy arrives, both computers end with the same code, and the version is never raised', () => {
  for (const m of V.merges) {
    for (const k of ['code', 'codeAt', 'published', 'publisher', 'rev', 'updatedAt']) assert.deepEqual(m.then[k], m.turned[k], m.why + ': ' + k);
    assert.equal(m.then.rev, Math.max(m.mine.rev, m.cloud.rev), m.why);
  }
});

test('the key is worked out by the book: RFC 5869 by hand', () => {
  const dek = Buffer.from(V.codes[0].dataKey, 'hex');
  const mac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
  assert.equal(mac(mac(Buffer.alloc(32), dek), Buffer.concat([Buffer.from('khayt-customer-code-v1'), Buffer.from([1])])).toString('hex'), V.codes[0].customerKey);
  assert.equal(C.codeFor(C.customerKey(dek), 1042), C.codeFor(C.customerKey(dek), '1042'), 'a number that is an id');
  for (const id of ['', null, undefined, NaN, {}]) assert.equal(C.codeFor(C.customerKey(dek), id), '');
  assert.throws(() => C.customerKey(Buffer.alloc(16)));
});

function disk({ seal = (t) => Buffer.from('sealed:' + t).reverse(), broken = false } = {}) {
  const d = { file: null, removed: 0 };
  d.deps = { read: () => d.file, write: (t) => { if (broken) throw new Error('disk full'); d.file = t; }, remove: () => { d.file = null; d.removed += 1; }, seal,
    unseal: (b) => { const t = Buffer.from(b).reverse().toString(); if (!t.startsWith('sealed:')) throw new Error('not ours'); return t.slice(7); } };
  d.start = () => C.createCustomerCodes(d.deps);
  return d;
}
const DEK = Buffer.from(V.codes[0].dataKey, 'hex'), [{ id: ID, code: CODE }] = V.codes[0].codes;

test('kept over a restart before the passphrase is typed, for its own shop only', () => {
  const d = disk(); d.start().open('https://c/', 's1', DEK);
  const later = d.start();
  assert.equal(later.code('https://c', 's1', ID), CODE);
  assert.equal(later.code('https://c', 's2', ID), '');
  assert.equal(later.code('https://other', 's1', ID), '');
  assert.equal(later.code('', '', ID), '');
  for (const secret of [DEK, C.customerKey(DEK)]) for (const as of ['hex', 'base64']) assert.equal(d.file.includes(secret.toString(as)), false, 'neither key is readable in the file');
});
test('signed out: gone from the disk and from memory', () => {
  const d = disk(), c = d.start(); c.open('https://c', 's1', DEK); c.forget();
  assert.deepEqual([d.file, c.code('https://c', 's1', ID), d.start().code('https://c', 's1', ID)], [null, '', '']);
});
test('another shop takes its place', () => {
  const d = disk(), c = d.start(); c.open('https://c', 's1', DEK); c.open('https://c', 's2', Buffer.alloc(32, 7));
  assert.equal(c.code('https://c', 's1', ID), '');
  assert.match(d.start().code('https://c', 's2', ID), /^[0-9a-f]{32}$/);
});
test('nothing to seal with: for this session only, and nothing of the shop before stays', () => {
  const d = disk(); d.start().open('https://c', 's1', DEK);
  d.deps.seal = () => null;
  const c = d.start(); c.open('https://c', 's2', DEK);
  assert.deepEqual([c.code('https://c', 's2', ID), d.file], [CODE, null]);
});
test('a damaged file or a full disk is no key, never an error', () => {
  for (const file of ['', '{', '{"shop":"https://c|s1","key":"AAAA"}', '{"shop":1}', 'null']) { const d = disk(); d.file = file; assert.equal(d.start().code('https://c', 's1', ID), ''); }
  const d = disk({ broken: true }), c = d.start(); c.open('https://c', 's1', DEK);
  assert.equal(c.code('https://c', 's1', ID), CODE);
});

/** The window's util.js with main's answer. */
function win({ cloud = { url: 'https://c', shopId: 's1' }, printLog = [], code = () => CODE } = {}) {
  const box = { console, crypto: globalThis.crypto, Uint8Array, settings: { cloud }, printLog, saves: 0, saveAll() { box.saves += 1; }, asked: [],
    document: { documentElement: { classList: { add() {}, remove() {} } } }, addEventListener() {} };
  box.window = box; box.globalThis = box;
  box.hubAPI = { customerCode: (q) => { box.asked.push(plain(q)); return code(q); } };
  vm.createContext(box); vm.runInContext(read('renderer/util.js'), box);
  return box;
}
test('a job without a code gets the shared one, once; one it has always stands', () => {
  const w = win(), job = { id: ID };
  assert.equal(w.ensureTrackingToken(job), CODE); w.ensureTrackingToken(job);
  assert.deepEqual([w.asked, w.saves, job.trackingCodeAt], [[{ url: 'https://c', shopId: 's1', id: ID }], 1, undefined]);
  assert.equal(w.ensureTrackingToken({ id: ID, trackingToken: 'given' }), 'given');
});
test('a random one: no sync, no key here, an odd answer, an erased customer, or a code another job has', () => {
  const RANDOM = (w, o) => { const c = w.ensureTrackingToken(o); assert.match(c, /^[0-9a-f]{32}$/); assert.notEqual(c, CODE); };
  RANDOM(win({ cloud: {} }), { id: ID });
  for (const code of [() => '', () => null, () => 'short', () => { throw new Error('x'); }]) RANDOM(win({ code }), { id: ID });
  RANDOM(win(), { id: ID, clientErasedAt: '2026-12-25T08:00:00.000Z' });
  RANDOM(win({ printLog: [{ id: 'put back', trackingToken: CODE }] }), { id: ID });
});
test('replaced on purpose: random, and always later than the replacement before', () => {
  const w = win(), job = { id: ID, trackingToken: CODE, trackingCodeAt: '2099-01-01T00:00:00.000Z' };
  assert.notEqual(w.replaceTrackingToken(job), CODE);
  assert.equal(job.trackingCodeAt, '2099-01-01T00:00:00.001Z');
  job.trackingCodeAt = 'soon'; w.replaceTrackingToken(job);
  assert.ok(Math.abs(Date.parse(job.trackingCodeAt) - Date.now()) < 5000);
});

/* The page under the code that went, and an erased customer's (renderer/clients.js). */
const cJs = read('renderer/clients.js');
function takedowns({ orders, answer = async () => ({ ok: true, removed: true }) }) {
  const w = win({ printLog: orders }), asked = [], answers = [];
  w.settings.cloud = { enabled: true, url: 'https://c', shopId: 's1', token: 'tk' };
  const keep = {};
  Object.assign(w, { clients: [], t: (k) => k, toast() {}, knownComputer: () => 'PC-1', KhaytPortalRefresh: require('../lib/portal-refresh.js'), KhaytPortalOwner: require('../lib/portal-owner.js'),
    KhaytCloudSync: { hasPulled: () => true }, applyPortalResponse: (job, items) => answers.push([job.id, plain(items)]),
    localStorage: { getItem: (k) => keep[k] || null, setItem: (k, v) => { keep[k] = v; } } });
  w.hubAPI.cloudUnpublish = async (o) => { asked.push(o.pubToken); return answer(o); };
  vm.runInContext(cJs.slice(cJs.indexOf('let _portalTakedownsRunning'), cJs.indexOf('/**\n * A price-list or address row worth keeping')), w);
  return { w, asked, answers };
}
const tick = () => new Promise((r) => setTimeout(r, 5));
const up = (over) => ({ id: 'J1', project: 'Vase', trackingToken: 'bb', cloudPublished: true, portalPageBy: { id: 'PC-1', at: '2026-12-25T07:00:00.000Z' }, ...over });
test('the losing page comes down on the computer that published it, and what the customer paid there is the job\'s', async () => {
  const held = { payment: { status: 'paid', amount: 20 } };
  const s = takedowns({ orders: [{ id: 'J1', trackingToken: 'aa', cloudPublished: true }], answer: async () => ({ ok: true, removed: true, held }) });
  s.w.takeDownLostCodes([{ id: 'J1', kept: 'aa', lost: up() }]); await tick();
  assert.deepEqual(s.asked, ['bb']);
  assert.deepEqual(s.answers, [['J1', [{ payment: { status: 'paid', amount: 20 }, token: 'bb' }]]]);
});
test('not another computer\'s page, one never up, or one a job shows its customer', async () => {
  const s = takedowns({ orders: [{ id: 'J2', trackingToken: 'cc', cloudPublished: true }] });
  s.w.takeDownLostCodes([{ lost: up({ portalPageBy: { id: 'PC-2', at: '2026-12-25T07:00:00.000Z' } }) }, { lost: up({ cloudPublished: false }) }, { lost: up({ trackingToken: 'cc' }) }]); s.w.takeDownLostCodes(undefined); await tick();
  assert.deepEqual(s.asked, []);
});
test('an erased customer\'s job gets another code once its page is down, and not before', async () => {
  let ok = false;
  const job = up({ clientErasedAt: '2026-12-25T08:00:00.000Z', cloudPublished: false, portalTakedownPending: true }), other = up({ id: 'J2', trackingToken: 'dd', cloudPublished: false, portalTakedownPending: true });
  const s = takedowns({ orders: [job, other], answer: async () => ({ ok, removed: ok }) });
  await s.w.runPortalTakedowns();
  assert.equal(job.trackingToken, 'bb');
  ok = true; await s.w.runPortalTakedowns();
  assert.match(job.trackingToken, /^[0-9a-f]{32}$/); assert.ok(job.trackingCodeAt);
  assert.equal(other.trackingToken, 'dd', 'a job whose customer is still there keeps its link');
});

test('jobs are born with their code, the same one where two computers can make the same job', () => {
  const Rest = require('../lib/lan-rest.js'), Shop = require('../lib/storefront-webhook.js');
  const cur = { settings: {}, clients: [], printLog: [], inventory: [] };
  const made = (ctx) => Rest.orderImport(cur, { id: 'PH-1', project: 'Vase' }, { nowMs: 1766650000000, ...ctx }).store.printLog[0].trackingToken;
  assert.equal(made({ trackingToken: CODE }), CODE);
  assert.equal(made({}), undefined); assert.equal(made({ trackingToken: 'x' }), undefined);
  const parsed = { data: { id: 7, reference_id: 7, amounts: { total: { amount: 10, currency: 'SAR' } } } };
  assert.equal(Shop.newOrder('salla', parsed, { id: 'S1', day: '2026-12-25', trackingToken: CODE }, {}).trackingToken, CODE);
  assert.equal('trackingToken' in Shop.newOrder('salla', parsed, { id: 'S1', day: '2026-12-25' }, {}), false);
});

test('main: opened with the session, forgotten at sign-out, and the key never leaves', () => {
  const m = read('main.js');
  assert.match(m, /cloudDek = dek;\n  cloudSessionInfo = [^\n]+\n  try \{ customerCodes\.open\(url, shopId, dek\)/);
  assert.match(m, /ipcMain\.handle\('hub:cloud-lock', [^\n]*customerCodes\.forget\(\)/);
  assert.deepEqual([...m.matchAll(/customerCodes\.(\w+)/g)].map((x) => x[1]).sort(), ['code', 'forget', 'open']);
});

test('one id, two jobs, one worked-out code: the second customer never gets the first one\'s page', () => {
  const S = globalThis.KhaytSync; S.setScope('two-ids');
  const at = (n) => new Date(1766000000000 + n).toISOString();
  const book = { printLog: [{ id: 'QUO-2026-0007', project: 'A', timestamp: at(0), trackingToken: CODE, rev: 1, updatedAt: at(5) }], tombstones: [] };
  S.seedIndex(book);
  S.applyDeltas(book, { deltas: [{ collection: 'printLog', record: { id: 'QUO-2026-0007', project: 'B', timestamp: at(99999), trackingToken: CODE, rev: 1, updatedAt: at(6) } }], tombstones: [] });
  assert.deepEqual(book.printLog.map((o) => [o.project, o.trackingToken]), [['A', CODE], ['B', undefined]]);
});
