'use strict';
/**
 * Help ▸ "Report a problem or idea…": renderer/beta-thanks-sheet.js run for real
 * in jsdom, through each frame of Figma 356:278. The modal is a small stand-in
 * for shell.js openFormModal (body, a Send button that awaits onSave, close on
 * anything but false); the window's hubAPI is a fake that records each call.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const LIB = fs.readFileSync(path.join(ROOT, 'lib/beta-thanks.js'), 'utf8');
const SHEET = fs.readFileSync(path.join(ROOT, 'renderer/beta-thanks-sheet.js'), 'utf8');

function boot({ cloud, me, report, capture, can }) {
  const dom = new JSDOM('<!doctype html><body><div id="modalMount"></div></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const calls = { open: [], copied: [], report: [], me: [], toast: [], modals: [], verify: [] };
  w.settings = { cloud, language: 'en' };
  w.t = (k) => k;   // no bundle: every string falls back to its English
  w.escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  w.toast = (m, k) => calls.toast.push([m, k]);
  w.open = (u) => { calls.open.push(u); return null; };
  Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (s) => { calls.copied.push(s); } } });
  w.URL.createObjectURL = () => 'blob:x';
  w.URL.revokeObjectURL = () => {};
  w.showVerifyEmailModal = (...a) => calls.verify.push(['modal', ...a]);
  w.hubAPI = {
    platform: 'win32',
    appVersion: async () => '4.15.0',
    betaThanksMe: async (o) => { calls.me.push(o); return me; },
    betaThanksReport: async (o) => { calls.report.push(o); return typeof report === 'function' ? report(o) : report; },
    betaThanksCapture: async () => { calls.hiddenAtCapture = w.document.getElementById('modalMount').style.visibility; return capture || { ok: true, bytes: new Uint8Array([1, 2, 3]), type: 'image/png', width: 10, height: 10 }; },
    cloudRequestVerify: async (o) => { calls.verify.push(['request', o]); return { ok: true, emailConfigured: true, sender: 'no-reply@example.test' }; },
  };
  // shell.js openFormModal, as far as the sheet uses it.
  w.openFormModal = (o) => {
    const mount = w.document.getElementById('modalMount');
    mount.innerHTML = `<div class="modal"><h3>${o.title}</h3><div class="modal-body">${o.bodyHtml}</div>${o.noSave ? '' : '<button data-act="save">send</button>'}</div>`;
    const modal = mount.querySelector('.modal');
    const rec = { title: o.title, modal, closed: false, save: async () => { const r = await o.onSave(modal); if (r !== false) { rec.closed = true; mount.innerHTML = ''; if (o.onClose) o.onClose(); } return r; } };
    calls.modals.push(rec);
    if (o.onMount) o.onMount(modal);
  };
  if (can) w.operatorCan = (area, action) => { calls.can = (calls.can || []).concat([`${area}/${action}`]); return can(area, action); };
  w.requestAnimationFrame = (f) => setTimeout(f, 0);
  w.eval(LIB);
  w.eval(SHEET);
  return { w, calls, modal: () => calls.modals[calls.modals.length - 1] };
}
const tick = () => new Promise((r) => setTimeout(r, 5));
const signedInCloud = { enabled: true, url: 'https://cloud.example.test', shopId: 'shop_1', token: 'tok', email: 'owner@example.test' };
const TEXT = 'The Fail QC sheet closed when I pressed Enter.';
function type(m, sel, v) { const el = m.modal.querySelector(sel); el.value = v; el.dispatchEvent(new m.modal.ownerDocument.defaultView.Event('input')); }

test('not signed in: the web form opens with app and version, and no sheet', async () => {
  const b = boot({ cloud: {} });
  await b.w.KhaytReportSheet.open();
  assert.deepEqual(b.calls.open, ['https://khaytapp.com/beta-thanks/?app=desktop&version=4.15.0']);
  assert.equal(b.calls.modals.length, 0);
  assert.equal(b.calls.me.length, 0, 'Cloud is not asked');
});

test('signed in, but /me answers 404 (not deployed yet) or 401: the web form, no sheet', async () => {
  for (const status of [404, 401, 503]) {
    const b = boot({ cloud: signedInCloud, me: { status, body: null } });
    await b.w.KhaytReportSheet.open();
    assert.equal(b.calls.open.length, 1, String(status));
    assert.equal(b.calls.modals.length, 0, String(status));
  }
});

test('B: the first report asks for the name; Send stays off until the text is long enough; then it sends', async () => {
  const b = boot({ cloud: signedInCloud, me: { status: 200, body: { ok: true, handle: null } }, report: { status: 201, body: { ok: true, handle: 'Sara', githubPending: 'sara-prints', githubCode: 'ABCD2345' } } });
  await b.w.KhaytReportSheet.open();
  const m = b.modal();
  assert.ok(m.modal.querySelector('#rpHandle'), 'the name field is there');
  const save = m.modal.querySelector('[data-act="save"]');
  assert.equal(save.disabled, true);
  type(m, '#rpText', 'short');
  assert.equal(save.disabled, true);
  type(m, '#rpText', TEXT);
  assert.equal(save.disabled, false);
  // No name yet: refused on the field, nothing sent.
  assert.equal(await m.save(), false);
  assert.equal(b.calls.report.length, 0);
  assert.equal(m.modal.querySelector('[data-rp-err="handle"]').hidden, false);
  // Kind, name, GitHub.
  m.modal.querySelector('[data-rp-kind="idea"]').click();
  assert.equal(m.modal.querySelector('#rpTextLabel').textContent, 'What would help?');
  m.modal.querySelector('#rpHandle').value = ' Sara ';
  m.modal.querySelector('#rpGithub').value = 'sara-prints';
  m.modal.querySelector('#rpShowGithub').checked = true;
  assert.notEqual(await m.save(), false);
  assert.equal(b.calls.report.length, 1);
  const sent = b.calls.report[0];
  assert.equal(sent.needHandle, true);
  assert.deepEqual(JSON.parse(JSON.stringify(sent.form)), { kind: 'idea', text: TEXT, handle: ' Sara ', github: 'sara-prints', showGithub: true });
  assert.equal(sent.shot, null, 'no picture unless asked for');
  assert.equal(sent.shopId, 'shop_1');
  // C: the thank-you, with the proof code to post.
  await tick();
  const c = b.modal();
  assert.notEqual(c, m);
  assert.match(c.modal.textContent, /Report received/);
  assert.match(c.modal.textContent, /khayt-helper: ABCD2345/);
});

test('B2: already on the list: no name asked, the line from /me, open until the beta ends', async () => {
  const b = boot({ cloud: signedInCloud, me: { status: 200, body: { ok: true, handle: 'Sara', github: 'sara-prints', points: 12, rank: 4, closesAt: null } }, report: { status: 201, body: { ok: true } } });
  await b.w.KhaytReportSheet.open();
  const m = b.modal();
  assert.equal(m.modal.querySelector('#rpHelpers #rpHandle'), null);
  assert.equal(m.modal.querySelector('#rpHelpersFirst').hidden, true, 'the name is not asked');
  const line = m.modal.querySelector('#rpHelpers').textContent;
  assert.match(line, /On the helpers list as Sara/);
  assert.match(line, /12 points · #4/);
  assert.match(line, /Open until Khayt Cloud leaves beta/);
  assert.match(line, /GitHub @sara-prints, linked/);
  type(m, '#rpText', TEXT);
  await m.save();
  assert.equal(b.calls.report[0].needHandle, false);
});

test('G: GitHub waiting to be linked shows the proof code from /me', async () => {
  const b = boot({ cloud: signedInCloud, me: { status: 200, body: { ok: true, handle: 'Sara', github: null, githubPending: 'sara-prints', githubCode: 'XY23ZW45' } } });
  await b.w.KhaytReportSheet.open();
  const t = b.modal().modal.querySelector('#rpHelpers').textContent;
  assert.match(t, /To link GitHub @sara-prints/);
  assert.match(t, /khayt-helper: XY23ZW45/);
  assert.doesNotMatch(t, /linked\./);
});

test('E: 404 or 503 on send copies the text, opens the web form, and keeps the sheet open', async () => {
  for (const status of [404, 503, 401]) {
    const b = boot({ cloud: signedInCloud, me: { status: 200, body: { ok: true, handle: 'Sara' } }, report: { status, body: null } });
    await b.w.KhaytReportSheet.open();
    const m = b.modal();
    type(m, '#rpText', TEXT);
    assert.equal(await m.save(), false, String(status));
    assert.deepEqual(b.calls.copied, [TEXT]);
    assert.deepEqual(b.calls.open, ['https://khaytapp.com/beta-thanks/?app=desktop&version=4.15.0']);
    const banner = m.modal.querySelector('#rpBanner');
    assert.equal(banner.hidden, false);
    assert.match(banner.className, /rp-warn/);
  }
});

test('F: 403 unverified offers verifying the email (request-verify, then the code box) and the web form', async () => {
  const b = boot({ cloud: signedInCloud, me: { status: 200, body: { ok: true, handle: 'Sara' } }, report: { status: 403, body: { reason: 'unverified' } } });
  await b.w.KhaytReportSheet.open();
  const m = b.modal();
  type(m, '#rpText', TEXT);
  assert.equal(await m.save(), false);
  const buttons = [...m.modal.querySelectorAll('#rpBanner button')];
  assert.deepEqual(buttons.map((x) => x.textContent), ['Verify my email', 'Send it on the web']);
  buttons[0].click();
  await tick();
  assert.deepEqual(b.calls.verify.map((v) => v[0]), ['request', 'modal']);
  assert.equal(b.calls.verify[0][1].email, 'owner@example.test');
  buttons[1].click();
  await tick();
  assert.deepEqual(b.calls.copied, [TEXT]);
  assert.equal(b.calls.open.length, 1);
});

test('D: 409 handle-taken is said on the name field; 429 says how long to wait', async () => {
  let answer = { status: 409, body: { reason: 'handle-taken', field: 'handle' } };
  const b = boot({ cloud: signedInCloud, me: { status: 200, body: { ok: true, handle: null } }, report: () => answer });
  await b.w.KhaytReportSheet.open();
  const m = b.modal();
  type(m, '#rpText', TEXT);
  m.modal.querySelector('#rpHandle').value = 'Sara';
  assert.equal(await m.save(), false);
  const err = m.modal.querySelector('[data-rp-err="handle"]');
  assert.equal(err.hidden, false);
  assert.match(err.textContent, /already uses “Sara”/);
  answer = { status: 429, body: { reason: 'rate_limited' }, retryAfter: '300' };
  assert.equal(await m.save(), false);
  assert.match(m.modal.querySelector('#rpBanner').textContent, /Try again in 5 min/);
  assert.equal(m.modal.querySelector('#rpText').value, TEXT, 'nothing typed is lost');
});

test('handle-required on a later report: the name is asked for after all', async () => {
  const b = boot({ cloud: signedInCloud, me: { status: 200, body: { ok: true, handle: 'Sara' } }, report: { status: 400, body: { reason: 'handle-required', field: 'handle' } } });
  await b.w.KhaytReportSheet.open();
  const m = b.modal();
  assert.equal(m.modal.querySelector('#rpHelpersFirst').hidden, true);
  type(m, '#rpText', TEXT);
  assert.equal(await m.save(), false);
  assert.equal(m.modal.querySelector('#rpHelpers'), null, 'the old line is gone');
  assert.equal(m.modal.querySelector('#rpHelpersFirst').hidden, false);
  m.modal.querySelector('#rpHandle').value = 'Sara';
  await m.save();
  assert.equal(b.calls.report[1].needHandle, true);
  assert.equal(b.calls.report[1].form.handle, 'Sara');
});

test('/me does not answer (429, 500, offline): the sheet opens with no helpers line and asks no name until Cloud does', async () => {
  for (const status of [429, 500, 0]) {
    let answer = { status: 400, body: { reason: 'handle-required', field: 'handle' } };
    const b = boot({ cloud: signedInCloud, me: { status, body: null }, report: () => answer });
    await b.w.KhaytReportSheet.open();
    const m = b.modal();
    assert.ok(m, String(status));
    assert.equal(m.modal.querySelector('#rpHelpers').textContent.trim(), '', String(status));
    assert.doesNotMatch(m.modal.textContent, /undefined/);
    assert.equal(m.modal.querySelector('#rpHelpersFirst').hidden, true);
    type(m, '#rpText', TEXT);
    assert.equal(await m.save(), false);
    assert.equal(b.calls.report[0].needHandle, false);
    assert.equal(m.modal.querySelector('#rpHelpersFirst').hidden, false, 'Cloud asked: the name field appears');
    m.modal.querySelector('#rpHandle').value = 'Sara';
    answer = { status: 201, body: { ok: true } };
    assert.notEqual(await m.save(), false);
    assert.equal(b.calls.report[1].form.handle, 'Sara');
  }
});

test('the picture: off by default; on, it is taken with the sheet out of the way and sent', async () => {
  const b = boot({ cloud: signedInCloud, me: { status: 200, body: { ok: true, handle: 'Sara' } }, report: { status: 201, body: { ok: true } } });
  await b.w.KhaytReportSheet.open();
  const m = b.modal();
  const on = m.modal.querySelector('#rpShotOn');
  assert.equal(on.checked, false);
  assert.equal(m.modal.querySelector('#rpShot').hidden, true);
  on.checked = true;
  on.dispatchEvent(new b.w.Event('change'));
  await tick(); await tick();
  assert.equal(b.calls.hiddenAtCapture, 'hidden', 'the sheet steps aside for the picture');
  assert.equal(b.w.document.getElementById('modalMount').style.visibility, '', 'the sheet is back');
  assert.equal(m.modal.querySelector('#rpShot').hidden, false);
  assert.match(m.modal.querySelector('#rpShot').textContent, /no private customer details/);
  type(m, '#rpText', TEXT);
  await m.save();
  assert.equal(b.calls.report[0].shot.type, 'image/png');
  assert.deepEqual([...b.calls.report[0].shot.bytes], [1, 2, 3]);
});

test('a picture that cannot be taken turns the box back off and says so', async () => {
  const b = boot({ cloud: signedInCloud, me: { status: 200, body: { ok: true, handle: 'Sara' } }, capture: { ok: false, code: 'shot_too_large' } });
  await b.w.KhaytReportSheet.open();
  const m = b.modal();
  const on = m.modal.querySelector('#rpShotOn');
  on.checked = true;
  on.dispatchEvent(new b.w.Event('change'));
  await tick(); await tick();
  assert.equal(on.checked, false);
  assert.match(m.modal.querySelector('[data-rp-err="screenshot"]').textContent, /Up to 2 MB/);
});

test('staff lock: without cloud/edit the report goes by the web form, as if signed out; Cloud is not asked', async () => {
  const b = boot({ cloud: signedInCloud, me: { status: 200, body: { ok: true, handle: 'Sara' } }, can: () => false });
  await b.w.KhaytReportSheet.open();
  assert.deepEqual(b.calls.open, ['https://khaytapp.com/beta-thanks/?app=desktop&version=4.15.0']);
  assert.equal(b.calls.modals.length, 0);
  assert.equal(b.calls.me.length, 0, 'the shop\'s Cloud account is not used');
  assert.ok(b.calls.can.includes('cloud/edit'));
});

test('staff lock: the owner (cloud/edit) gets the sheet', async () => {
  const b = boot({ cloud: signedInCloud, me: { status: 200, body: { ok: true, handle: 'Sara' } }, can: (a, x) => a === 'cloud' && x === 'edit' });
  await b.w.KhaytReportSheet.open();
  assert.equal(b.calls.modals.length, 1);
  assert.equal(b.calls.me.length, 1);
});

test('staff lock: Verify my email refuses once cloud/edit is gone (someone else signed in while the sheet was open)', async () => {
  let owner = true;
  const b = boot({ cloud: signedInCloud, me: { status: 200, body: { ok: true, handle: 'Sara' } }, report: { status: 403, body: { reason: 'unverified' } }, can: () => owner });
  await b.w.KhaytReportSheet.open();
  const m = b.modal();
  type(m, '#rpText', TEXT);
  assert.equal(await m.save(), false);
  owner = false;
  m.modal.querySelector('#rpBanner button').click();
  await tick();
  assert.deepEqual(b.calls.verify, [], 'no code is asked for the owner\'s address');
  assert.deepEqual(b.calls.toast.at(-1), ['Only the owner can verify the shop’s Khayt Cloud email.', 'error']);
});
