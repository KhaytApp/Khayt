'use strict';
/**
 * Team › "Can watch cameras" (khayt-cloud #295/#296; Figma 370:151):
 * lib/member-cameras.js held to test/fixtures/member-cameras-vectors.json
 * (scripts/write-member-cameras-vectors.js), the words for every refusal in
 * every language, the wire (lib/cloud-client.js setMemberCameras against a
 * local server), and renderer/settings.js openTeamModal run for real in jsdom
 * through frames A–D.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const M = require('../lib/member-cameras.js');
const cc = require('../lib/cloud-client.js');

const ROOT = path.join(__dirname, '..');
const V = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/member-cameras-vectors.json'), 'utf8'));

// ── the vectors ─────────────────────────────────────────────────────────────

test('the vectors cover every kind of cell and every refusal code', () => {
  assert.deepEqual(V.codes, [...M.CODES]);
  assert.deepEqual(new Set(V.cell.map((c) => c.expected.kind)), new Set(['switch', 'always', 'none']));
  const said = new Set(V.answer.filter((c) => !c.expected.ok).map((c) => c.expected.code));
  for (const code of M.CODES) assert.ok(said.has(code), code);
  assert.ok(V.cell.some((c) => c.expected.kind === 'switch' && c.expected.editable));
  assert.ok(V.cell.some((c) => c.expected.kind === 'switch' && !c.expected.editable));
});
for (const c of V.cell) test(`cell: ${c.name}`, () => assert.deepEqual(M.cell(c.input.member, c.input.myRole), c.expected));
for (const c of V.body) test(`body: ${c.name}`, () => assert.deepEqual(M.body(c.input.absent ? undefined : c.input.allowed), c.expected));
for (const c of V.answer) test(`answer: ${c.name}`, () => assert.deepEqual(M.answer(c.input.status, c.input.body, c.input.sentEmail), c.expected));
for (const c of V.apply) {
  test(`apply: ${c.name}`, () => {
    const before = JSON.stringify(c.input.members);
    assert.deepEqual(M.apply(c.input.members, c.input.answer), c.expected);
    assert.equal(JSON.stringify(c.input.members), before, 'the rows handed in are not touched');
  });
}

test('only no_member asks for a fresh read', () => {
  for (const c of V.answer) if (!c.expected.ok) assert.equal(c.expected.reread, c.expected.code === 'no_member', c.name);
});

// ── words ───────────────────────────────────────────────────────────────────

const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];
function locale(lang) {
  const ctx = { window: {}, module: { exports: {} } };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/locales', lang + '.js'), 'utf8'), ctx);
  const found = ctx.KhaytLocales && ctx.KhaytLocales[lang];
  return found || {};
}
test('every refusal and every label has words in all nine languages', () => {
  const keys = ['mcam.can', 'mcam.always', 'mcam.hint_owner', 'mcam.hint_not_owner', ...M.CODES.map((c) => 'mcam.err_' + c)];
  for (const lang of LANGS) {
    const L = locale(lang);
    for (const k of keys) assert.ok(typeof L[k] === 'string' && L[k].trim(), `${lang} ${k}`);
    if (lang !== 'en') assert.notEqual(L['mcam.err_no_member'], locale('en')['mcam.err_no_member'], `${lang} is translated`);
  }
});

// ── the wire ────────────────────────────────────────────────────────────────

function server(handler) {
  return http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const out = handler(req, raw);
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.body));
    });
  });
}

test('setMemberCameras: PUT …/members/{email}/cameras with a JSON boolean, the answer handed back whole', async () => {
  const seen = [];
  const srv = server((req, raw) => {
    seen.push([req.method, req.url, raw, req.headers.authorization]);
    if (req.url.includes('gone%40')) return { status: 404, body: { reason: 'no-member' } };
    return { status: 200, body: { ok: true, email: 'store@example.test', role: 'viewer', allowed: JSON.parse(raw).allowed } };
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const on = await cc.setMemberCameras(base, 'S1', 'tok', 'store+a@example.test', true);
    assert.deepEqual(on, { status: 200, body: { ok: true, email: 'store@example.test', role: 'viewer', allowed: true } });
    assert.deepEqual(seen[0], ['PUT', '/v1/shops/S1/members/store%2Ba%40example.test/cameras', '{"allowed":true}', 'Bearer tok']);
    const gone = await cc.setMemberCameras(base, 'S1', 'tok', 'gone@example.test', false);
    assert.deepEqual(gone, { status: 404, body: { reason: 'no-member' } }, 'a refusal is an answer, not a throw');
    assert.equal(seen[1][2], '{"allowed":false}');
    await assert.rejects(() => cc.setMemberCameras(base, 'S1', 'tok', 'x@example.test', 'true'), /true or false/);
    assert.equal(seen.length, 2, 'a value that is not a boolean is never sent');
  } finally { srv.close(); }
});

test('the bridge: main.js hub:cloud-member-cameras, preload, and the internet-use person-started list', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const i = main.indexOf("ipcMain.handle('hub:cloud-member-cameras'");
  assert.ok(i > 0);
  const body = main.slice(i, main.indexOf('\n});', i));
  assert.match(body, /typeof allowed !== 'boolean'/);
  assert.match(body, /cloudClient\.setMemberCameras\(url, shopId, token, email, allowed\)/);
  assert.match(body, /blocked: \{ purpose: e\.purpose, reason: e\.reason \}/);
  assert.match(fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8'), /cloudMemberCameras: \(opts\) => ipcRenderer\.invoke\('hub:cloud-member-cameras', opts\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'renderer/internet-use.js'), 'utf8'), /'cloudMemberCameras'/);
  const index = fs.readFileSync(path.join(ROOT, 'renderer/index.html'), 'utf8');
  assert.ok(index.indexOf('../lib/member-cameras.js') > 0 && index.indexOf('../lib/member-cameras.js') < index.indexOf('src="settings.js"'), 'the rule loads before settings.js');
  assert.match(index, /href="css\/member-cameras\.css"/);
});

// ── the Team modal, run for real ────────────────────────────────────────────

function fnSource(src, header) {
  const i = src.indexOf(header);
  assert.ok(i >= 0, header + ' not found');
  const open = src.indexOf('{', i + header.length - 1);
  let depth = 0;
  for (let k = open; k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}' && --depth === 0) return src.slice(i, k + 1);
  }
  throw new Error('unbalanced');
}
const SETTINGS = fs.readFileSync(path.join(ROOT, 'renderer/settings.js'), 'utf8');
const TEAM = fnSource(SETTINGS, 'async function openTeamModal() {');

const LIST = [
  { email: 'owner@example.test', role: 'owner', verified: true, canWatchCameras: true },
  { email: 'sara@example.test', role: 'manager', verified: true, canWatchCameras: true },
  { email: 'store@example.test', role: 'viewer', verified: true, canWatchCameras: false },
  { email: 'noura@example.test', role: 'viewer', verified: true, canWatchCameras: true },
];

async function teamModal({ role = 'owner', members = LIST, put, list }) {
  const dom = new JSDOM('<!doctype html><body><div id="mount"></div></body>', { runScripts: 'outside-only' });
  const w = dom.window;
  const calls = { put: [], list: 0, toast: [] };
  w.settings = { cloud: { url: 'https://cloud.example.test', shopId: 'S1', token: 'tok', role } };
  w.t = (k, p) => k + (p ? JSON.stringify(p) : '');
  w.toast = (m, k) => calls.toast.push([m, k]);
  w.confirmModal = async () => false;
  if (!w.CSS) w.CSS = {};
  w.CSS.escape = (s) => String(s).replace(/["\\]/g, '\\$&');
  w.hubAPI = {
    cloudMembersList: async () => { calls.list++; return { ok: true, members: typeof list === 'function' ? list(calls.list) : members }; },
    cloudMemberCameras: async (o) => { calls.put.push(o); return put(o); },
  };
  let mounted = null;
  w.openFormModal = (o) => { const m = w.document.getElementById('mount'); m.innerHTML = String(o.bodyHtml); o.onMount(m); mounted = m; };
  w.eval(fs.readFileSync(path.join(ROOT, 'lib/html-tag.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(ROOT, 'lib/member-cameras.js'), 'utf8'));
  w.eval(TEAM);
  await w.openTeamModal();
  const sw = (email) => mounted.querySelector(`[data-cam="${email}"]`);
  const row = (email) => mounted.querySelector(`[data-mem="${email}"]`);
  const note = (email) => mounted.querySelector(`[data-cam-note="${email}"]`);
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { w, m: mounted, calls, sw, row, note, settle };
}

test('A · the owner: a switch on viewer rows only, as the server says; "always" on the others', async () => {
  const x = await teamModal({ put: () => ({ ok: true, status: 200, body: {} }) });
  assert.equal(x.sw('owner@example.test'), null);
  assert.equal(x.sw('sara@example.test'), null);
  assert.match(x.row('owner@example.test').textContent, /mcam\.always/);
  assert.match(x.row('sara@example.test').textContent, /mcam\.always/);
  assert.equal(x.sw('store@example.test').getAttribute('aria-checked'), 'false');
  assert.equal(x.sw('noura@example.test').getAttribute('aria-checked'), 'true');
  assert.ok(x.sw('noura@example.test').classList.contains('on'));
  assert.equal(x.sw('store@example.test').disabled, false);
  assert.match(x.m.querySelector('.mcam-hint').textContent, /mcam\.hint_owner/);
});

test('A · flipping sends the boolean and the switch takes the answer, never its own guess', async () => {
  let answerWith = true;
  const x = await teamModal({ put: (o) => ({ ok: true, status: 200, body: { ok: true, email: o.email, role: 'viewer', allowed: answerWith } }) });
  x.sw('store@example.test').click();
  assert.equal(x.sw('store@example.test').getAttribute('aria-busy'), 'true', 'busy while it waits');
  x.sw('store@example.test').click();   // a second press while waiting is ignored
  await x.settle();
  assert.equal(x.calls.put.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(x.calls.put[0])), { url: 'https://cloud.example.test', shopId: 'S1', token: 'tok', email: 'store@example.test', allowed: true });
  assert.equal(x.sw('store@example.test').getAttribute('aria-checked'), 'true');
  // The server is the word: asked to turn it off, it says on — the switch stays on.
  answerWith = true;
  x.sw('noura@example.test').click();
  await x.settle();
  assert.equal(x.calls.put[1].allowed, false);
  assert.equal(x.sw('noura@example.test').getAttribute('aria-checked'), 'true');
  // And the next press asks from what the server last said.
  answerWith = false;
  x.sw('store@example.test').click();
  await x.settle();
  assert.equal(x.calls.put[2].allowed, false);
  assert.equal(x.sw('store@example.test').getAttribute('aria-checked'), 'false');
});

test('B · a manager sees where it stands, greyed, and why; nothing is sent', async () => {
  const x = await teamModal({ role: 'manager', put: () => { throw new Error('must not send'); } });
  assert.equal(x.sw('store@example.test').disabled, true);
  assert.equal(x.sw('noura@example.test').getAttribute('aria-checked'), 'true');
  x.sw('store@example.test').click();
  await x.settle();
  assert.equal(x.calls.put.length, 0);
  assert.match(x.m.querySelector('.mcam-hint').textContent, /mcam\.hint_not_owner/);
});

test('C · each refusal is said under its row and the switch stays where the server left it', async () => {
  for (const [status, body, key] of [
    [403, { reason: 'owner-only' }, 'mcam.err_owner_only'],
    [400, { error: 'allowed must be true or false' }, 'mcam.err_bad_value'],
    [401, {}, 'mcam.err_signed_out'],
    [503, {}, 'mcam.err_server'],
  ]) {
    const x = await teamModal({ put: () => ({ ok: true, status, body }) });
    x.sw('store@example.test').click();
    await x.settle();
    assert.equal(x.note('store@example.test').hidden, false, key);
    assert.equal(x.note('store@example.test').textContent, key);
    assert.equal(x.sw('store@example.test').getAttribute('aria-checked'), 'false', key);
  }
  const off = await teamModal({ put: () => ({ ok: false, error: 'ECONNREFUSED' }) });
  off.sw('store@example.test').click();
  await off.settle();
  assert.equal(off.note('store@example.test').textContent, 'mcam.err_offline');
});

test('C · no-member: said, the list read again, the row gone', async () => {
  const x = await teamModal({
    put: () => ({ ok: true, status: 404, body: { reason: 'no-member' } }),
    list: (n) => (n === 1 ? LIST : LIST.filter((m) => m.email !== 'store@example.test')),
  });
  x.sw('store@example.test').click();
  await x.settle(); await x.settle();
  assert.equal(x.calls.list, 2, 'the list was read again');
  assert.deepEqual(x.calls.toast, [['mcam.err_no_member', 'warning']]);
  assert.equal(x.row('store@example.test'), null);
  assert.ok(x.row('noura@example.test'));
});

test('C · refused by the internet-use switch: no words of its own (that switch says why), nothing moves', async () => {
  const x = await teamModal({ put: () => ({ ok: false, error: 'outbound.blocked', blocked: { purpose: 'cloud', reason: 'shop' } }) });
  x.sw('store@example.test').click();
  await x.settle();
  assert.equal(x.note('store@example.test').hidden, true);
  assert.equal(x.calls.toast.length, 0);
  assert.equal(x.sw('store@example.test').getAttribute('aria-checked'), 'false');
});

test('D · a server that does not send canWatchCameras: today\'s modal, no switch, no "always", no hint', async () => {
  const old = LIST.map(({ canWatchCameras, ...m }) => m);
  const x = await teamModal({ members: old, put: () => { throw new Error('must not send'); } });
  assert.equal(x.m.querySelectorAll('[data-cam]').length, 0);
  assert.doesNotMatch(x.m.textContent, /mcam\./);
  assert.equal(x.m.querySelector('.mcam-hint'), null);
  assert.ok(x.m.querySelector('[data-rm="store@example.test"]'), 'Remove is still there');
});

test('an address is text in the row, never markup', async () => {
  const x = await teamModal({ members: [{ email: '<img src=x onerror=alert(1)>@example.test', role: 'viewer', verified: true, canWatchCameras: false }], put: () => ({ ok: true, status: 200, body: {} }) });
  assert.equal(x.m.querySelectorAll('img').length, 0);
});
