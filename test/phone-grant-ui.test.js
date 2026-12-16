'use strict';
/**
 * Paired phones: the owner's "May cancel jobs" tick under a manager's row (J11 B2; Figma
 * 7Iqw0GcrLLRW7CLDEhTa1P 318:309, approved by Turki Dec 16). The screen only draws main's list and
 * sends the tick to hub:lan-device-grant; main decides who may (test/order-cancel-scope.test.js,
 * test/lan-phone-pairing.test.js).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const EN = (() => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'locales', 'en.js'), 'utf8');
  const out = {};
  for (const k of ['pp.grant_cancel', 'pp.grant_cancel_hint', 'pp.grant_failed']) {
    const m = src.match(new RegExp(`"${k.replace(/\./g, '\\.')}": ("(?:[^"\\\\]|\\\\.)*")`));
    out[k] = m ? JSON.parse(m[1]) : null;
  }
  return out;
})();

function load(api) {
  const ctx = { console, toasts: [], hubAPI: api };
  ctx.window = ctx;
  ctx.t = (k) => EN[k] || k;
  ctx.toast = (m, kind) => ctx.toasts.push([m, kind]);
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'lib', 'html-tag.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer', 'phone-pairing.js'), 'utf8'), ctx);
  return ctx;
}
const phones = [
  { deviceId: 'dev_owner', name: 'Turki’s iPhone', codePaired: false, lastSeenAt: '2026-12-16' },
  { deviceId: 'dev_op', name: 'Reem’s iPhone', codePaired: true, role: 'operator', lastSeenAt: '2026-12-16' },
  { deviceId: 'dev_mgr', name: 'Faisal’s iPhone', codePaired: true, role: 'manager', lastSeenAt: '2026-12-15' },
  { deviceId: 'dev_mgr2', name: 'Sara’s iPhone', codePaired: true, role: 'manager', grants: ['orders:cancel'], lastSeenAt: '2026-12-15' },
];
const ticks = (s) => (s.match(/data-pp-grant="([^"]+)"[^>]*>/g) || []).map((m) => ({ id: m.match(/"([^"]+)"/)[1], on: / checked/.test(m) }));

test('the words exist in all nine languages', () => {
  const dir = path.join(ROOT, 'renderer', 'locales');
  for (const f of fs.readdirSync(dir).filter((x) => /^[a-zA-Z-]+\.js$/.test(x))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const k of ['pp.grant_cancel', 'pp.grant_cancel_hint', 'pp.grant_failed']) assert.ok(src.includes(`"${k}":`), `${f} ${k}`);
  }
  assert.equal(EN['pp.grant_cancel'], 'May cancel jobs');
});

test('the owner sees one tick under each MANAGER row, ticked as main\'s list says; nobody else sees any', () => {
  const P = load({}).KhaytPhonePairing;
  const owner = P.listHtml(phones, { approverRole: 'owner', canSignOut: true });
  assert.deepEqual(ticks(owner), [{ id: 'dev_mgr', on: false }, { id: 'dev_mgr2', on: true }]);
  assert.ok(owner.includes('May cancel jobs') && owner.includes(EN['pp.grant_cancel_hint']));
  // The manager's row hands its line to the tick (the frame).
  assert.match(owner, /class="pp-row has-grant" data-pp-device="dev_mgr"/);
  assert.match(owner, /class="pp-row" data-pp-device="dev_op"/);
  for (const role of ['manager', null]) {
    assert.deepEqual(ticks(P.listHtml(phones, { approverRole: role })), [], `approver ${role}: no tick`);
  }
});

test('a name is escaped in the tick as everywhere', () => {
  const P = load({}).KhaytPhonePairing;
  const out = P.listHtml([{ deviceId: 'dev_"x', name: 'M', codePaired: true, role: 'manager' }], { approverRole: 'owner' });
  assert.ok(out.includes('data-pp-grant="dev_&quot;x"'));
});

function fakeBox() {
  const listeners = [];
  const box = {
    innerHTML: '',
    querySelectorAll(sel) {
      if (sel !== '[data-pp-grant]') return [];
      return ticks(box.innerHTML).map((t) => {
        const el = { checked: !t.on, getAttribute: () => t.id, addEventListener: (ev, fn) => listeners.push({ el, fn }) };
        return el;
      });
    },
  };
  return { box, listeners };
}

test('ticking sends main exactly the phone, the grant and the new state; a refusal says so', async () => {
  const sent = [];
  let answer = { ok: true };
  const ctx = load({
    phonePairState: async () => ({ ok: true, enabled: true, grantable: ['owner', 'manager', 'operator', 'viewer'] }),
    setLanDeviceGrant: async (x) => { sent.push(JSON.parse(JSON.stringify(x))); return answer; },
  });
  let refreshed = 0;
  const { box, listeners } = fakeBox();
  await ctx.KhaytPhonePairing.renderList(box, null, phones, { refresh: () => { refreshed++; } });
  assert.equal(listeners.length, 2);
  await listeners[0].fn();
  assert.deepEqual(sent, [{ deviceId: 'dev_mgr', grant: 'orders:cancel', on: true }]);
  assert.equal(refreshed, 1);
  assert.equal(ctx.toasts.length, 0);
  answer = { ok: false, error: 'not_permitted' };
  await listeners[1].fn();
  assert.deepEqual(sent[1], { deviceId: 'dev_mgr2', grant: 'orders:cancel', on: false });
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.toasts)), [[EN['pp.grant_failed'], 'error']]);
  assert.equal(refreshed, 2, 'redrawn from main either way');
});

test('wiring: the stylesheet is linked, and preload exposes the grant IPC', () => {
  const index = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');
  assert.ok(index.includes('<link rel="stylesheet" href="css/phone-grant.css" />'));
  const preload = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
  assert.match(preload, /setLanDeviceGrant: \(arg\) => ipcRenderer\.invoke\('hub:lan-device-grant', arg\)/);
});
