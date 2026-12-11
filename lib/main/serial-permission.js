'use strict';
/**
 * WHO MAY USE A SERIAL PORT, AND WHICH ONE (main process; item 103, Dev Hub Dec 11; desktop audit item 7
 * is lib/main/media-permission.js, whose camera rule this follows).
 *
 * Web Serial is how the window reads a USB Marlin printer (renderer/marlin-usb.js, read-only, #3229).
 * It is allowed ONLY to the app's own window, its top-level page, on the app's own scheme: every other
 * webContents (a webview, a popup, another window) and every subframe (a plugin's or an editor's frame)
 * is refused, both the CHECK (whether a page may even see serial exists) and the CHOOSER.
 *
 * THE SHOP PICKS THE PORT: Electron has no port chooser of its own. On select-serial-port the list goes
 * to the window, which shows Khayt's sheet (Figma 270:151 A2); its answer comes back with the request's
 * nonce, and only a port that was IN that list is granted. Cancel, a stale or forged answer, a second
 * request while one is open, or no answer within timeoutMs: an empty callback, nothing granted.
 *
 * GRANTS ARE THE PORTS JUST PICKED, AND LIVE ONLY IN MEMORY: setDevicePermissionHandler says yes to a
 * serial port only if this process granted it through the sheet. Nothing is written anywhere, so after a
 * relaunch no port is granted and the shop picks again. Other device types (HID, USB) are refused.
 *
 * OFF UNLESS THE SHOP TURNED IT ON: opts.enabled() is read on every call (settings.usbPrinters, the
 * preview switch). While it is false the check refuses, the chooser answers empty without asking, an
 * answer grants nothing and no port passes the device check, even one granted while it was on. No
 * enabled given means off.
 *
 * Pure of Electron: the caller passes the app window's webContents getter and a way to ask the window.
 */
const OWN = /^(file:|app:|khayt:)/i;
const own = (url) => typeof url === 'string' && OWN.test(url);
const MAX_PORTS = 64;
const MAX_NAME = 120;
const urlOf = (wc) => { try { return wc && typeof wc.getURL === 'function' ? wc.getURL() : ''; } catch (e) { return ''; } };

/** A port as the window may see it: an id and a name, both plain text. */
function portView(p) {
  const s = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, MAX_NAME);
  return { portId: s(p && p.portId), name: s((p && (p.displayName || p.portName)) || '') };
}

function createSerialGate(opts) {
  const o = opts || {};
  const appContents = typeof o.appContents === 'function' ? o.appContents : () => null;
  const on = () => { try { return typeof o.enabled === 'function' && o.enabled() === true; } catch (e) { return false; } };
  const timeoutMs = Number.isFinite(o.timeoutMs) && o.timeoutMs > 0 ? o.timeoutMs : 120000;
  const setT = o.setTimeout || setTimeout;
  const clearT = o.clearTimeout || clearTimeout;
  const granted = new Set();   // portIds the shop picked in this process; never stored
  let pending = null;          // { nonce, ids:Set, callback, timer }
  let seq = 0;

  /** The app's own window, its top frame, on the app's own scheme. */
  function isApp(wc, url, isMainFrame) {
    const app = appContents();
    return !!app && wc === app && isMainFrame !== false && own(url);
  }

  /** setPermissionCheckHandler, for 'serial' only: null for anything else (the caller's own rule answers). */
  function check(wc, permission, origin, details) {
    if (permission !== 'serial') return null;
    if (!on()) return false;
    const d = details || {};
    return isApp(wc, d.requestingUrl || origin, d.isMainFrame);
  }

  function finish(portId) {
    const p = pending;
    if (!p) return;
    pending = null;
    clearT(p.timer);
    p.callback(portId);
  }

  /** The session's select-serial-port. Always handled here (preventDefault): the default would pick a port. */
  function select(event, portList, wc, callback) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (!on() || !isApp(wc, urlOf(wc), true) || typeof o.ask !== 'function') { callback(''); return; }
    if (pending) { callback(''); return; }   // one chooser at a time
    const ports = (Array.isArray(portList) ? portList : []).slice(0, MAX_PORTS).map(portView).filter((p) => p.portId);
    const nonce = 'sp' + (++seq) + '-' + Math.random().toString(36).slice(2, 10);
    pending = { nonce, ids: new Set(ports.map((p) => p.portId)), callback, timer: setT(() => finish(''), timeoutMs) };
    try { o.ask(ports, nonce); } catch (e) { finish(''); }
  }

  /** The window's answer: its nonce and the picked portId ('' for Cancel). → whether a port was granted. */
  function answer(sender, nonce, portId) {
    const app = appContents();
    if (!pending || !app || sender !== app || nonce !== pending.nonce) return false;
    const id = typeof portId === 'string' ? portId : '';
    if (!id || !pending.ids.has(id) || !on()) { finish(''); return false; }
    granted.add(id);
    finish(id);
    return true;
  }

  /** setDevicePermissionHandler: a serial port the shop picked in this process, for the app's own page. */
  function device(details) {
    const d = details || {};
    if (d.deviceType !== 'serial' || !on()) return false;
    if (!own(d.origin)) return false;
    return !!(d.device && typeof d.device.portId === 'string' && granted.has(d.device.portId));
  }

  return { check, select, answer, device, get pending() { return pending ? pending.nonce : null; }, get granted() { return [...granted]; } };
}

module.exports = { createSerialGate, portView };
