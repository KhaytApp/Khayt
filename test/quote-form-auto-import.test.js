'use strict';
/**
 * renderer/quote-form-auto-import.js: "Import requests as quotes
 * automatically" (parity gap 9), in jsdom, with the real shared rules
 * (lib/quote-form-intake.js, lib/quote-form-embed.js), the real card and the
 * Import button's real path (renderer/integrations.js `takeIntakeAsQuote`)
 * against a stubbed cloud. Figma 7Iqw0GcrLLRW7CLDEhTa1P, section E (187:495).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { JSDOM } = require('jsdom');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const INTAKE = read('lib/quote-form-intake.js');
const EMBED = read('lib/quote-form-embed.js');
const CARD = read('renderer/quote-form-embed.js');
const AUTO = read('renderer/quote-form-auto-import.js');
const WA = read('lib/whatsapp-message.js');
const WEBSTORE = read('lib/webstore-order.js');
const INTEGRATIONS = read('renderer/integrations.js');
const CURRENCY = read('renderer/currency.js');
const MONEY = read('lib/order-money.js');
const tick = () => new Promise((r) => setTimeout(r, 0));
const opened = [];
test.afterEach(() => {
  for (const w of opened.splice(0)) {
    try { w.__quoteFormAutoImport && w.__quoteFormAutoImport.stop(); } catch { /* already gone */ }
    w.close();
  }
});

const BYTES = Buffer.from('solid x\nendsolid x\n');
const SHA = crypto.createHash('sha256').update(BYTES).digest('hex');
const FILE = { name: 'bracket.stl', bytes: BYTES.length, sha256: SHA };
const req = (id, extra = {}) => ({ id, createdAt: '2026-12-01T09:00:00Z', payload: { source: 'quote-form', title: 'Bracket ' + id, name: 'Sara', file: FILE, ...extra } });
const STATE = { enabled: true, origins: [], links: { page: 'https://cloud.khaytapp.com/q/shop-1' } };

function app({ items = [], take = () => ({ ok: true, gone: false, attached: { filename: 'Q.stl', originalName: 'bracket.stl', size: BYTES.length } }), del = () => ({ ok: true }), save = () => true, can = true, on = false } = {}) {
  const dom = new JSDOM('<!doctype html><div id="quoteFormEmbedSection"></div>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  const calls = [];
  w.settings = { cloud: { url: 'https://cloud.example', shopId: 'shop-1', token: 'tok', role: 'owner' } };
  w.printLog = []; w.clients = []; w.products = []; w.inventory = [];
  w.localeTag = () => 'en-US';
  w.t = (k, v) => (v ? `${k} ${JSON.stringify(v)}` : k);
  w.escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  w.operatorCan = (area, action) => (area === 'orders' && action === 'create' ? can : true);
  w.toasts = []; w.toast = (m) => w.toasts.push(m);
  w.saveAll = () => {}; w.flushSave = async () => { calls.push(['save']); return save(); };
  w.localDateStr = () => '2026-12-01'; w.nextQuoteSeq = () => '0001'; w.uid = (p) => p + '-1';
  w.switchTab = () => { calls.push(['switchTab']); };
  w.hubAPI = {
    cloudEmbed: () => Promise.resolve({ ok: true, state: STATE }),
    cloudIntakeList: async () => { calls.push(['list']); return { ok: true, items: typeof items === 'function' ? items() : items }; },
    cloudIntakeTakeFile: async (o) => { calls.push(['take', o.id]); return take(o); },
    cloudIntakeDelete: async (o) => { calls.push(['delete', o.id]); return del(o); },
  };
  if (on) w.localStorage.setItem('khayt.quoteForm.autoImport', '1');
  w.eval(MONEY); w.eval(CURRENCY); w.eval(INTAKE); w.eval(EMBED); w.eval(WA); w.eval(WEBSTORE); w.eval(INTEGRATIONS); w.eval(CARD); w.eval(AUTO);
  return { w, calls, el: () => w.document.getElementById('quoteFormEmbedSection'), sw: () => w.document.getElementById('qfe_auto') };
}

async function shown(c) { c.w.renderQuoteFormEmbedSettings(); await tick(); await tick(); }

test('off by default: the switch is drawn off, under "Requests arrive", and a pass does nothing', async () => {
  const c = app({ items: [req('r1')] });
  await shown(c);
  const sw = c.sw();
  assert.ok(sw, 'drawn in the card');
  assert.equal(sw.getAttribute('aria-checked'), 'false');
  assert.ok(sw.title, 'hover title');
  const rows = [...c.el().querySelectorAll('.qfe-switch-row button')].map((b) => b.id);
  assert.deepEqual(rows.slice(0, 2), ['qfe_enable', 'qfe_auto'], 'right after the form’s own switch, as on the Mac');
  assert.match(c.el().textContent, /qfe\.auto_import_hint/);
  assert.equal(await c.w.quoteFormAutoImportPass(), 0);
  assert.deepEqual(c.calls, []);
});

test('switched on: stored for this computer only, and the pass is scheduled', async () => {
  const c = app();
  await shown(c);
  c.sw().click();
  assert.equal(c.w.localStorage.getItem('khayt.quoteForm.autoImport'), '1');
  assert.equal(c.sw().getAttribute('aria-checked'), 'true');
  assert.ok(c.w.__quoteFormAutoImport.state.timer, 'a pass is on its way');
  assert.match(c.el().textContent, /qfe\.auto_every/);
  c.sw().click();
  assert.equal(c.w.localStorage.getItem('khayt.quoteForm.autoImport'), null);
  assert.equal(c.w.__quoteFormAutoImport.state.timer, null, 'and stopped when switched off');
  assert.equal(c.settingsTouched, undefined);
  assert.equal(c.w.settings.quoteFormAutoImport, undefined, 'not in the book: another computer’s choice is its own');
});

test('someone who cannot create orders sees it, cannot change it, and is told why', async () => {
  const c = app({ can: false });
  await shown(c);
  assert.equal(c.sw().disabled, true);
  assert.match(c.el().textContent, /qfe\.auto_no_permission/);
  c.sw().disabled = false; c.sw().click();
  assert.equal(c.w.localStorage.getItem('khayt.quoteForm.autoImport'), null, 'the click is refused as well as the button');
});

test('switched on, then someone who cannot create orders signs in: the pass waits, says so, and goes on when they leave', async () => {
  const c = app({ on: true, items: [req('r1')] });
  await shown(c);
  c.w.operatorCan = (area, action) => !(area === 'orders' && action === 'create');
  assert.equal(await c.w.quoteFormAutoImportPass(), 0);
  assert.deepEqual(c.calls, [], 'not even the queue is read');
  assert.equal(c.w.printLog.length, 0);
  assert.match(c.el().textContent, /qfe\.auto_paused_role/);
  c.w.operatorCan = () => true;
  assert.equal(await c.w.quoteFormAutoImportPass(), 1);
  assert.doesNotMatch(c.el().textContent, /qfe\.auto_paused_role/);
});

test('a pass: quote-form requests only, file → save → delete, each stamped and labelled', async () => {
  const store = { id: 's1', payload: { source: 'salla', ref: 'S-1', title: 'A store order' } };
  const c = app({ on: true, items: [req('r1'), store, req('r2')] });
  await shown(c);
  assert.equal(await c.w.quoteFormAutoImportPass(), 2);
  assert.deepEqual(c.calls, [['list'], ['take', 'r1'], ['save'], ['delete', 'r1'], ['take', 'r2'], ['save'], ['delete', 'r2']], 'a store order is never imported by itself');
  assert.equal(c.w.printLog.length, 2);
  for (const o of c.w.printLog) {
    assert.equal(o.status, 'quote');
    assert.equal(o.quoteSentAt, null, 'nothing sent to the customer');
    assert.match(o.internalNotes, /qfe\.auto_imported/);
    assert.equal(o.attachedFiles[0].fromVisitor, true);
  }
  assert.deepEqual(c.w.printLog.map((o) => o.intakeId).sort(), ['r1', 'r2']);
  assert.ok(!c.calls.some((x) => x[0] === 'switchTab'), 'the pass never moves the shop to another tab');
  assert.equal(c.w.toasts.length, 1, 'one toast per pass');
  assert.match(c.w.toasts[0], /qfe\.auto_toast \{"n":2\}/);
  assert.match(c.el().textContent, /qfe\.auto_last \{"n":2/);
});

test('a request that fails stays, with its file, and is not tried again this session; the reason shows', async () => {
  let n = 0;
  const c = app({ on: true, items: [req('bad'), req('good')], take: (o) => (o.id === 'bad' ? { ok: false, error: 'The model file does not match what the customer sent' } : { ok: true, gone: false, attached: { filename: 'Q.stl', originalName: 'bracket.stl' } }) });
  await shown(c);
  assert.equal(await c.w.quoteFormAutoImportPass(), 1);
  assert.ok(!c.calls.some((x) => x[0] === 'delete' && x[1] === 'bad'), 'never deleted');
  const text = c.el().textContent;
  assert.match(text, /qfe\.auto_kept/);
  assert.match(text, /Bracket bad/);
  assert.match(text, /does not match/);
  c.calls.length = 0; n = await c.w.quoteFormAutoImportPass();
  assert.equal(n, 0);
  assert.ok(!c.calls.some((x) => x[0] === 'take' && x[1] === 'bad'), 'given up on until restart, as the Mac does');
});

test('a save that fails deletes nothing and keeps the request', async () => {
  const c = app({ on: true, items: [req('r1')], save: () => false });
  await shown(c);
  assert.equal(await c.w.quoteFormAutoImportPass(), 0);
  assert.ok(!c.calls.some((x) => x[0] === 'delete'));
  assert.match(c.el().textContent, /intake\.kept_not_saved/);
});

test('a delete that fails is tried again next pass — without a second quote or a second download', async () => {
  let fail = true;
  const c = app({ on: true, items: [req('r1')], del: () => (fail ? { ok: false, error: 'HTTP 503' } : { ok: true }) });
  await shown(c);
  assert.equal(await c.w.quoteFormAutoImportPass(), 1);
  assert.match(c.el().textContent, /qfe\.auto_not_deleted/);
  fail = false; c.calls.length = 0;
  assert.equal(await c.w.quoteFormAutoImportPass(), 0, 'nothing new made');
  assert.deepEqual(c.calls, [['list'], ['save'], ['delete', 'r1']]);
  assert.equal(c.w.printLog.length, 1);
  assert.doesNotMatch(c.el().textContent, /qfe\.auto_not_deleted/);
});

test('a file lost before its own expiry is left for a person', async () => {
  const later = new Date(Date.now() + 9 * 86400000).toISOString();
  const c = app({ on: true, items: [req('r1', { file: { ...FILE, expiresAt: later } })], take: () => ({ ok: true, gone: true }) });
  await shown(c);
  assert.equal(await c.w.quoteFormAutoImportPass(), 0);
  assert.equal(c.w.printLog.length, 0);
  assert.ok(!c.calls.some((x) => x[0] === 'delete'));
  assert.match(c.el().textContent, /intake\.file_missing_early/);
});

test('a request the button is importing right now is left to the button', async () => {
  const c = app({ on: true, items: [req('r1')] });
  await shown(c);
  c.w.intakeInFlight.add('r1');
  assert.equal(await c.w.quoteFormAutoImportPass(), 0);
  assert.deepEqual(c.calls, [['list']]);
});

test('Import clicked on a later request while the pass downloads an earlier one: the pass leaves it, and leaves the button its mark', async () => {
  const c = app({ on: true, items: [req('r1'), req('r2')] });
  await shown(c);
  const orig = c.w.hubAPI.cloudIntakeTakeFile;
  // The shop clicks Import on r2 while the pass is busy with r1.
  c.w.hubAPI.cloudIntakeTakeFile = async (o) => { if (o.id === 'r1') c.w.intakeInFlight.add('r2'); return orig(o); };
  assert.equal(await c.w.quoteFormAutoImportPass(), 1);
  assert.ok(!c.calls.some((x) => x[1] === 'r2'), 'r2 is not downloaded, saved or deleted by the pass');
  assert.equal(c.w.printLog.length, 1);
  assert.ok(c.w.intakeInFlight.has('r2'), "the button's in-flight mark is not cleared by the pass");
  assert.ok(!c.w.intakeInFlight.has('r1'), 'the pass clears only what it marked');
});

test('a problem that is no longer waiting stops being shown', async () => {
  let items = [req('bad')];
  const c = app({ on: true, items: () => items, take: () => ({ ok: false, error: 'nope' }) });
  await shown(c);
  await c.w.quoteFormAutoImportPass();
  assert.match(c.el().textContent, /qfe\.auto_kept/);
  items = [];
  await c.w.quoteFormAutoImportPass();
  assert.doesNotMatch(c.el().textContent, /qfe\.auto_kept/);
});

test('switched off mid-pass: stops at the next request', async () => {
  const c = app({ on: true, items: [req('r1'), req('r2')] });
  await shown(c);
  const orig = c.w.hubAPI.cloudIntakeDelete;
  c.w.hubAPI.cloudIntakeDelete = async (o) => { c.w.localStorage.removeItem('khayt.quoteForm.autoImport'); return orig(o); };
  assert.equal(await c.w.quoteFormAutoImportPass(), 1);
  assert.ok(!c.calls.some((x) => x[1] === 'r2'));
});

// ── Two computers: Khayt Cloud's claim says which one imports a request ──
function withClaims(c, answer) {
  c.w.hubAPI.cloudIntakeClaim = async (o) => { c.calls.push(['claim', o.id, o.device]); return answer(o); };
  c.w.hubAPI.cloudIntakeRelease = async (o) => { c.calls.push(['release', o.id, o.device]); return { ok: true }; };
}

test('claimed first, then file → save → delete; a done import does not let go (the delete ends the hold)', async () => {
  const c = app({ on: true, items: [req('r1')] });
  await shown(c);
  withClaims(c, () => ({ ok: true }));
  assert.equal(await c.w.quoteFormAutoImportPass(), 1);
  assert.deepEqual(c.calls.map((x) => x.slice(0, 2)), [['list'], ['claim', 'r1'], ['take', 'r1'], ['save'], ['delete', 'r1']]);
  const device = c.calls.find((x) => x[0] === 'claim')[2];
  assert.match(device, /^pc-[0-9a-f]{24}$/, 'a random id for this computer');
  assert.equal(c.w.localStorage.getItem('khayt.intake.device'), device, 'kept, so this computer asking again extends its own hold');
});

test('another computer holds it: left alone, not given up on, nothing reported — and taken on a later pass once free', async () => {
  let held = true;
  const c = app({ on: true, items: [req('r1')] });
  await shown(c);
  withClaims(c, () => (held ? { ok: false, reason: 'claimed' } : { ok: true }));
  assert.equal(await c.w.quoteFormAutoImportPass(), 0);
  assert.ok(!c.calls.some((x) => x[0] === 'take'), 'no download');
  assert.equal(c.w.printLog.length, 0);
  assert.doesNotMatch(c.el().textContent, /qfe\.auto_kept/);
  held = false;
  assert.equal(await c.w.quoteFormAutoImportPass(), 1);
});

test('gone (imported elsewhere) is skipped quietly', async () => {
  const c = app({ on: true, items: [req('r1')] });
  await shown(c);
  withClaims(c, () => ({ ok: false, reason: 'gone' }));
  assert.equal(await c.w.quoteFormAutoImportPass(), 0);
  assert.equal(c.w.printLog.length, 0);
  assert.doesNotMatch(c.el().textContent, /qfe\.auto_kept/);
});

test('the file could not be taken: no quote, so the hold is let go at once', async () => {
  const c = app({ on: true, items: [req('r1')], take: () => ({ ok: false, error: 'nope' }) });
  await shown(c);
  withClaims(c, () => ({ ok: true }));
  await c.w.quoteFormAutoImportPass();
  assert.ok(c.calls.some((x) => x[0] === 'release' && x[1] === 'r1'));
});

test('a quote made but its delete failed: the hold is KEPT, so another computer cannot make it twice', async () => {
  const c = app({ on: true, items: [req('r1')], del: () => ({ ok: false, error: 'offline' }) });
  await shown(c);
  withClaims(c, () => ({ ok: true }));
  await c.w.quoteFormAutoImportPass();
  assert.equal(c.w.printLog.length, 1);
  assert.ok(!c.calls.some((x) => x[0] === 'release'));
});

test('an older Khayt Cloud without claims: imported as before', async () => {
  const c = app({ on: true, items: [req('r1')] });
  await shown(c);
  withClaims(c, () => ({ ok: false, reason: 'no-route' }));
  assert.equal(await c.w.quoteFormAutoImportPass(), 1);
});

test('the Import button, while another computer holds the request: refused, and told why', async () => {
  const c = app({ on: false, items: [] });
  await shown(c);
  withClaims(c, () => ({ ok: false, reason: 'claimed' }));
  assert.equal(await c.w.importIntakeAsQuote(req('r9'), c.w.settings.cloud), false);
  assert.ok(!c.calls.some((x) => x[0] === 'take'));
  assert.ok(c.w.toasts.some((m) => /intake\.claimed_elsewhere/.test(m)));
});

test('a quote the shop deleted, from a request whose delete had failed, is never made again', async () => {
  let delOk = false;
  const c = app({ on: true, items: [req('r1')], del: () => (delOk ? { ok: true } : { ok: false, error: 'offline' }) });
  await shown(c);
  assert.equal(await c.w.quoteFormAutoImportPass(), 1);
  assert.equal(c.w.printLog.length, 1);
  // The shop deletes the quote (spam); the request is still on Khayt Cloud.
  c.w.printLog.length = 0;
  delOk = true;
  c.calls.length = 0;
  assert.equal(await c.w.quoteFormAutoImportPass(), 0);
  assert.equal(c.w.printLog.length, 0, 'not made again');
  assert.deepEqual(c.calls.filter((x) => x[0] !== 'save'), [['list'], ['delete', 'r1']], 'no second download: only the delete it was owed');
});

test('"not deleted" goes as soon as the request is deleted by anyone here, not at the next pass', async () => {
  let delOk = false;
  const c = app({ on: true, items: [req('r1')], del: () => (delOk ? { ok: true } : { ok: false, error: 'offline' }) });
  await shown(c);
  await c.w.quoteFormAutoImportPass();
  assert.match(c.el().textContent, /qfe\.auto_not_deleted/);
  // The shop presses Import on it in Order requests: the quote is found, the delete goes through.
  delOk = true;
  assert.equal(await c.w.importIntakeAsQuote(req('r1'), c.w.settings.cloud), true);
  await tick();
  assert.doesNotMatch(c.el().textContent, /qfe\.auto_not_deleted/);
});

test('cannot reach the cloud: quiet, nothing written', async () => {
  const c = app({ on: true });
  await shown(c);
  c.w.hubAPI.cloudIntakeList = async () => { throw new Error('offline'); };
  assert.equal(await c.w.quoteFormAutoImportPass(), 0);
  assert.equal(c.w.toasts.length, 0);
});

test('a Khayt whose save cannot confirm (undefined): the quote is made, the request kept, and the card says why', async () => {
  const c = app({ on: true, items: [req('r1')], save: () => undefined });
  await shown(c);
  assert.equal(await c.w.quoteFormAutoImportPass(), 0, 'not counted as in: the request is still waiting');
  assert.ok(!c.calls.some((x) => x[0] === 'delete'), 'the customer’s request and file stay on the cloud');
  assert.equal(c.w.printLog.length, 1, 'the quote is in the book');
  const text = c.el().textContent;
  assert.match(text, /intake\.save_unconfirmed/);
  assert.match(text, /Bracket r1/);
  assert.equal(c.w.toasts.length, 0, 'no “came in” toast for a request still waiting');
});

// ── A claim the cloud did not answer is not a free pass ──
test('the claim errored (5xx, 401, timeout, gate): nothing downloaded, not given up on, imported once it answers', async () => {
  let answer = { ok: false, reason: 'error', error: 'HTTP 500' };
  const c = app({ on: true, items: [req('r1')] });
  await shown(c);
  withClaims(c, () => answer);
  assert.equal(await c.w.quoteFormAutoImportPass(), 0);
  assert.ok(!c.calls.some((x) => x[0] === 'take'), 'no download while nobody can say who holds it');
  assert.equal(c.w.printLog.length, 0);
  assert.doesNotMatch(c.el().textContent, /qfe\.auto_kept/, 'quiet, as for claimed');
  answer = { ok: true };
  assert.equal(await c.w.quoteFormAutoImportPass(), 1, 'not given up on');
});

test('a claim call that throws is an error too, and the Import button says the cloud could not answer', async () => {
  const c = app({ on: false, items: [] });
  await shown(c);
  c.w.hubAPI.cloudIntakeClaim = async () => { throw new Error('timeout'); };
  assert.equal(await c.w.importIntakeAsQuote(req('r9'), c.w.settings.cloud), false);
  assert.ok(!c.calls.some((x) => x[0] === 'take'));
  assert.ok(c.w.toasts.some((m) => /intake\.claim_unanswered/.test(m)));
});

test('a claim endpoint broken for an hour on one request gives way, and says so in the log', async () => {
  const c = app({ on: true, items: [req('r1')] });
  await shown(c);
  withClaims(c, () => ({ ok: false, reason: 'error', error: 'HTTP 500' }));
  let now = Date.parse('2026-12-03T09:00:00Z');
  c.w.Date.now = () => now;
  const warned = [];
  c.w.console.warn = (...a) => warned.push(a.join(' '));
  assert.equal(await c.w.quoteFormAutoImportPass(), 0);
  now += 59 * 60 * 1000;
  assert.equal(await c.w.quoteFormAutoImportPass(), 0, 'still waiting at 59 minutes');
  now += 2 * 60 * 1000;
  assert.equal(await c.w.quoteFormAutoImportPass(), 1, 'imported unheld past an hour');
  assert.ok(warned.some((m) => /an hour/.test(m) && /r1/.test(m)));
});

// ── Two computers against one Khayt Cloud that holds claims as the server does ──
function fakeCloud() {
  const holds = new Map();
  const gone = new Set();
  const cloud = { now: Date.parse('2026-12-03T09:00:00Z'), holds, gone };
  cloud.claim = (o) => {
    if (gone.has(o.id)) return { ok: false, reason: 'gone' };
    const h = holds.get(o.id);
    if (h && h.until > cloud.now && h.device !== o.device) return { ok: false, reason: 'claimed' };
    holds.set(o.id, { device: o.device, until: cloud.now + 10 * 60 * 1000 });
    return { ok: true };
  };
  return cloud;
}
function computer(cloud, device, opts) {
  const c = app(opts);
  c.w.localStorage.setItem('khayt.intake.device', device);
  c.w.hubAPI.cloudIntakeClaim = async (o) => { c.calls.push(['claim', o.id, o.device]); await tick(); return cloud.claim(o); };
  c.w.hubAPI.cloudIntakeRelease = async (o) => { c.calls.push(['release', o.id]); const h = cloud.holds.get(o.id); if (h && h.device === o.device) cloud.holds.delete(o.id); return { ok: true }; };
  return c;
}

test('two computers, one request, at the same moment: exactly one quote', async () => {
  const cloud = fakeCloud();
  const items = () => (cloud.gone.has('r1') ? [] : [req('r1')]);
  const del = (o) => { cloud.gone.add(o.id); return { ok: true }; };
  const a = computer(cloud, 'pc-aaaaaaaaaaaaaaaaaaaaaaaa', { on: true, items, del });
  const b = computer(cloud, 'pc-bbbbbbbbbbbbbbbbbbbbbbbb', { on: true, items, del });
  const [ma, mb] = await Promise.all([a.w.quoteFormAutoImportPass(), b.w.quoteFormAutoImportPass()]);
  assert.equal(ma + mb, 1);
  assert.equal(a.w.printLog.length + b.w.printLog.length, 1);
  const loser = ma ? b : a;
  assert.ok(!loser.calls.some((x) => x[0] === 'take'), 'the other never downloaded it');
});

test('a quote made here whose save failed: the hold is renewed, so after ten minutes another computer still leaves it', async () => {
  const cloud = fakeCloud();
  let saveOk = false;
  const items = () => (cloud.gone.has('r1') ? [] : [req('r1')]);
  const del = (o) => { cloud.gone.add(o.id); return { ok: true }; };
  const a = computer(cloud, 'pc-aaaaaaaaaaaaaaaaaaaaaaaa', { on: true, items, del, save: () => saveOk });
  const b = computer(cloud, 'pc-bbbbbbbbbbbbbbbbbbbbbbbb', { on: true, items, del });
  assert.equal(await a.w.quoteFormAutoImportPass(), 0);
  assert.equal(a.w.printLog.length, 1, 'the quote is made here, its save failed');
  // Every four minutes while Khayt is open, A asks again: its own hold extends.
  for (let i = 0; i < 4; i++) { cloud.now += 4 * 60 * 1000; await a.w.renewIntakeHolds(); }
  assert.equal(await b.w.quoteFormAutoImportPass(), 0, 'sixteen minutes on, B is still told it is claimed');
  assert.equal(b.w.printLog.length, 0);
  // A's save lands and the shop presses Import: the quote is found and the request deleted; renewing stops.
  saveOk = true;
  assert.equal(await a.w.importIntakeAsQuote(req('r1'), a.w.settings.cloud), true);
  assert.equal(a.w.printLog.length, 1, 'not made twice here either');
  const before = a.calls.filter((x) => x[0] === 'claim').length;
  await a.w.renewIntakeHolds();
  assert.equal(a.calls.filter((x) => x[0] === 'claim').length, before, 'nothing left to hold');
});

test('without renewal the hold runs out: what renewal prevents (the claim alone lasts ten minutes)', async () => {
  const cloud = fakeCloud();
  const items = () => [req('r1')];
  const a = computer(cloud, 'pc-aaaaaaaaaaaaaaaaaaaaaaaa', { on: true, items, save: () => false });
  const b = computer(cloud, 'pc-bbbbbbbbbbbbbbbbbbbbbbbb', { on: true, items });
  await a.w.quoteFormAutoImportPass();
  cloud.now += 11 * 60 * 1000;
  assert.equal(await b.w.quoteFormAutoImportPass(), 1, 'B makes it: the duplicate the renewal exists for');
  // A's next renewal learns another computer took it, and stops asking.
  await a.w.renewIntakeHolds();
  const n = a.calls.filter((x) => x[0] === 'claim').length;
  await a.w.renewIntakeHolds();
  assert.equal(a.calls.filter((x) => x[0] === 'claim').length, n);
});

// ── Re-claimed while a long download runs (khayt-cloud #228) ──
test('a long download re-claims every 3 minutes; a re-claim answered "claimed" stops the import: no quote, files dropped, the hold not released', async () => {
  let claimAnswer = { ok: true };
  const timers = [];
  let tookFile = false;
  const c = app({
    on: true, items: [req('r1')],
    take: () => {
      tookFile = true;
      // Three minutes pass while the file downloads: the re-claim runs, and another computer has it now.
      claimAnswer = { ok: false, reason: 'claimed' };
      for (const t of timers) if (t.ms === 3 * 60 * 1000) t.fn();
      return { ok: true, gone: false, attached: { filename: 'Q.stl', originalName: 'bracket.stl', size: BYTES.length } };
    },
  });
  c.w.setInterval = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  c.w.clearInterval = (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; };
  const deleted = [];
  c.w.hubAPI.deleteOrderFile = async (f) => { deleted.push(f); };
  await shown(c);
  withClaims(c, () => claimAnswer);
  await c.w.quoteFormAutoImportPass();
  await tick(); await tick();
  assert.ok(tookFile);
  assert.ok(timers.some((t) => t.ms === 3 * 60 * 1000), 'a 3-minute re-claim was armed while the import ran');
  assert.ok(timers.filter((t) => t.ms === 3 * 60 * 1000).every((t) => t.cleared), 'and stopped when the import ended');
  assert.equal(c.calls.filter((x) => x[0] === 'claim' && x[1] === 'r1').length, 2, 'the first claim, then the re-claim');
  assert.equal(c.w.printLog.length, 0, 'no quote made');
  assert.ok(!c.calls.some((x) => x[0] === 'save' || x[0] === 'delete'), 'nothing saved, the request not deleted');
  assert.deepEqual(deleted, ['Q.stl'], 'the file taken is dropped');
  assert.ok(!c.calls.some((x) => x[0] === 'release'), 'the hold is another computer\'s now: not released');
});

test('a re-claim that errors does not stop the import; a re-claim that holds lets it finish', async () => {
  let n = 0;
  const timers = [];
  const c = app({
    on: true, items: [req('r1')],
    take: () => { for (const t of timers) if (t.ms === 3 * 60 * 1000) t.fn(); return { ok: true, gone: false, attached: { filename: 'Q.stl', originalName: 'bracket.stl', size: BYTES.length } }; },
  });
  c.w.setInterval = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  c.w.clearInterval = () => {};
  await shown(c);
  withClaims(c, () => { n++; if (n === 1) return { ok: true }; throw new Error('timeout'); });
  assert.equal(await c.w.quoteFormAutoImportPass(), 1, 'imported');
  assert.equal(c.w.printLog.length, 1);
});
