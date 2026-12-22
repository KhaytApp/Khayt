'use strict';
/**
 * "Phone can't connect?" (Dec 3 review; Figma 217:151, signed off by Dev Hub): the Windows notice
 * before the shop connection first opens (A), the pairing dialog's note after 60 s with nothing
 * asking (B), and the steps for the firewall, a different Wi-Fi and a VPN (C).
 */
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const LANGS = ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];

let dom, H, saved;
function load(platform) {
  dom = new JSDOM('<!doctype html><html><body><div id="modalMount"></div></body></html>', { url: 'http://localhost/' });
  saved = { window: global.window, document: global.document, localStorage: global.localStorage, hubAPI: global.hubAPI, t: global.t, toast: global.toast };
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;
  global.hubAPI = { platform, getLanUrl: async () => ({ ok: true, url: 'http://192.168.1.20:3219' }), openFirewallSettings: async () => ({ ok: true }) };
  global.t = (k, p) => k + (p ? JSON.stringify(p) : '');
  delete require.cache[require.resolve('../renderer/connect-help.js')];
  // The module reads `window` first: give it this one.
  dom.window.hubAPI = global.hubAPI; dom.window.t = global.t;
  H = require('../renderer/connect-help.js');
  return dom.window;
}
afterEach(() => {
  for (const [k, v] of Object.entries(saved || {})) { if (v === undefined) delete global[k]; else global[k] = v; }
  if (dom) dom.window.close();
});

test('A: the notice is due on Windows only, once, and never for the start at launch', () => {
  const w = load('darwin');
  assert.equal(w.KhaytConnectHelp.noticeDue({}), false, 'not Windows');
  const w2 = load('win32');
  const C = w2.KhaytConnectHelp;
  assert.equal(C.noticeDue({ boot: true }), false, 'the start at launch: that server has opened before');
  assert.equal(w2.localStorage.getItem(C.SEEN_KEY), '1', 'and it records the notice as seen');
  w2.localStorage.removeItem(C.SEEN_KEY);
  assert.equal(C.noticeDue({}), true, 'Windows, first time, from the shop’s own action');
  w2.localStorage.setItem(C.SEEN_KEY, '1');
  assert.equal(C.noticeDue({}), false, 'once');
});

test('A: beforeOpening shows the notice and waits for Continue; the Cancel note names the real Settings path', async () => {
  const w = load('win32');
  const C = w.KhaytConnectHelp;
  let resolved = false;
  const p = C.beforeOpening({}).then(() => { resolved = true; });
  await new Promise((r) => setTimeout(r, 0));
  const ov = w.document.getElementById('firewallNoticeOverlay');
  assert.ok(ov, 'shown');
  assert.equal(resolved, false, 'the server waits');
  assert.equal(ov.querySelectorAll('.cc-steps li').length, 3);
  assert.match(ov.textContent, /fwn\.cancel_note\{"path":"nav\.settings › lan\.phones_title › cc\.link"\}/);
  ov.querySelector('[data-cc-act="continue"]').click();
  await p;
  assert.equal(resolved, true);
  assert.equal(w.document.getElementById('firewallNoticeOverlay'), null);
  // Second time: nothing shown, nothing waited for.
  await C.beforeOpening({});
  assert.equal(w.document.getElementById('firewallNoticeOverlay'), null);
});

test('B: the note appears after 60 s with nothing asking, and never once something has', () => {
  const w = load('win32');
  const C = w.KhaytConnectHelp;
  const t0 = 1_000_000;
  assert.equal(C.noneYetHtml(t0, false, 'phone', t0 + 59_999), '');
  const html = String(C.noneYetHtml(t0, false, 'phone', t0 + 60_000));
  assert.match(html, /pp\.none_yet/);
  assert.match(html, /data-connect-help="phone"/);
  assert.match(String(C.noneYetHtml(t0, false, 'slicer', t0 + 90_000)), /ca\.pair_none_yet[\s\S]*data-connect-help="slicer"/);
  assert.equal(C.noneYetHtml(t0, true, 'phone', t0 + 600_000), '', 'a phone asked: no note');
  assert.equal(C.noneYetHtml(0, false, 'phone', t0), '', 'not opened yet');
});

test('C: the firewall step fits the computer: Windows gets the button, a Mac its own steps, others a plain line', () => {
  const w = load('win32');
  const C = w.KhaytConnectHelp;
  const win = String(C.helpHtml('phone', '192.168.1.20:3219', 'win32'));
  assert.match(win, /cc\.fw_win/);
  assert.match(win, /data-cc-act="firewall"/);
  assert.match(win, /cc\.wifi_head[\s\S]*cc\.wifi_body[\s\S]*cc\.vpn_head[\s\S]*cc\.vpn_body/);
  assert.match(win, /⁦192\.168\.1\.20:3219⁩/, 'the address isolated left to right');
  const mac = String(C.helpHtml('phone', '', 'darwin'));
  assert.match(mac, /cc\.fw_mac/);
  assert.doesNotMatch(mac, /data-cc-act="firewall"/);
  assert.match(mac, /cc\.intro_plain/, 'no address known: the plain intro');
  assert.match(String(C.helpHtml('phone', '', 'linux')), /cc\.fw_other/);
  const sl = String(C.helpHtml('slicer', '10.0.0.5:3219', 'win32'));
  assert.match(sl, /cc\.title_slicer[\s\S]*cc\.intro_slicer[\s\S]*cc\.wifi_head_slicer[\s\S]*cc\.vpn_body_slicer/);
  assert.doesNotMatch(String(C.helpHtml('phone', '<img src=x>', 'win32')), /<img/, 'escaped');
});

test('C: any link opens the steps; the firewall button asks main, and says so when it cannot', async () => {
  const w = load('win32');
  const toasts = [];
  w.toast = (m) => toasts.push(m);
  global.toast = w.toast;
  let asked = 0;
  w.hubAPI.openFirewallSettings = async () => { asked++; return { ok: false, error: 'spawn_failed' }; };
  const host = w.document.createElement('div');
  host.innerHTML = w.KhaytConnectHelp.linkHtml('phone');
  w.document.body.appendChild(host);
  host.querySelector('[data-connect-help]').click();
  await new Promise((r) => setTimeout(r, 10));
  const ov = w.document.getElementById('connectHelpOverlay');
  assert.ok(ov, 'opened');
  assert.equal(ov.querySelectorAll('.cc-cause').length, 3);
  ov.querySelector('[data-cc-act="firewall"]').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(asked, 1);
  assert.deepEqual(toasts, ['cc.fw_open_failed']);
  ov.querySelector('[data-cc-act="close"]').click();
  assert.equal(w.document.getElementById('connectHelpOverlay'), null);
});

test('main: the firewall panel opens on Windows only, with a fixed command nothing from the window reaches', () => {
  const src = read('main.js');
  const at = src.indexOf("ipcMain.handle('hub:open-firewall-settings'");
  assert.ok(at > 0);
  const body = src.slice(at, src.indexOf('\n});', at));
  assert.match(body, /ipcMain\.handle\('hub:open-firewall-settings', async \(\) => \{/, 'takes no arguments from the window');
  assert.match(body, /if \(process\.platform !== 'win32'\) return \{ ok: false, error: 'not_windows' \};/);
  assert.match(body, /spawn\('control\.exe', \[\.\.\.FIREWALL_PANEL\], \{ detached: true, stdio: 'ignore', shell: false \}\)/);
  assert.match(src, /const FIREWALL_PANEL = Object\.freeze\(\['\/name', 'Microsoft\.WindowsFirewall', '\/page', 'pageConfigureApps'\]\);/);
  assert.doesNotMatch(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''), /netsh/, 'never changes a firewall rule');
  assert.match(read('preload.js'), /openFirewallSettings: \(\) => ipcRenderer\.invoke\('hub:open-firewall-settings'\),/);
});

test('wiring: the notice before the server opens, the launch start marked, the note in the dialog, the links, the script', () => {
  assert.match(read('renderer/integrations.js'), /async function startLanServer\(opts\) \{[\s\S]{0,600}window\.KhaytConnectHelp\.beforeOpening\(opts\)/);
  assert.match(read('renderer/app-boot.js'), /startLanServer\(\{ boot: true \}\)\.then/);
  const pp = read('renderer/phone-pairing.js');
  assert.match(pp, /KhaytConnectHelp\.noneYetHtml\(memo\.openedAt, memo\.everAsked, slicer \? 'slicer' : 'phone'\)/);
  assert.match(pp, /memo\.openedAt = Date\.now\(\);/);
  assert.match(read('renderer/settings.js'), /KhaytConnectHelp\.linkHtml\('phone'\)/);
  assert.match(read('renderer/connected-apps.js'), /KhaytConnectHelp\.linkHtml\('slicer'\)/);
  const html = read('renderer/index.html');
  assert.ok(html.indexOf('<script src="connect-help.js"></script>') > 0 && html.indexOf('<script src="connect-help.js"></script>') < html.indexOf('<script src="phone-pairing.js"></script>'));
});

test('locales: every string in all nine, and the Cancel note takes the path', () => {
  const keys = ['cc.link', 'cc.link_slicer', 'cc.title', 'cc.title_slicer', 'cc.intro', 'cc.intro_slicer', 'cc.intro_plain', 'cc.fw_head', 'cc.fw_win', 'cc.fw_btn', 'cc.fw_mac', 'cc.fw_other', 'cc.fw_open_failed', 'cc.wifi_head', 'cc.wifi_head_slicer', 'cc.wifi_body', 'cc.wifi_body_slicer', 'cc.vpn_head', 'cc.vpn_body', 'cc.vpn_body_slicer', 'cc.footer', 'fwn.title', 'fwn.body', 'fwn.step1', 'fwn.step2', 'fwn.step3', 'fwn.cancel_note', 'fwn.continue', 'pp.none_yet', 'pp.none_yet_sub', 'ca.pair_none_yet', 'ca.pair_none_yet_sub', 'common.close', 'nav.settings', 'lan.phones_title'];
  for (const l of LANGS) {
    const s = read(`renderer/locales/${l}.js`);
    for (const k of keys) assert.ok(s.includes(`"${k}"`), `${l} ${k}`);
    assert.match(s, /"fwn\.cancel_note": "[^"]*\{path\}"/, l);
    assert.match(s, /"cc\.intro": "[^"]*\{address\}[^"]*"/, l);
  }
});
