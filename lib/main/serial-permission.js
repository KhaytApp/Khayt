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
 * HOW A GRANTED PORT IS RECOGNISED (#3272 review, Electron 44's serial_chooser_context PortInfoToValue):
 * the device handler never sees the chooser's portId. It sees `device_instance_id` on Windows, or
 * `vendor_id`, `product_id` and `serial_number` on macOS and Linux, which the chooser's port also carries
 * (deviceInstanceId; vendorId, productId, serialNumber). So the picked port's identity is kept at select
 * time and the handler matches on it. A port with none of these (a CH340 clone with no serial number) is
 * one Electron grants for the session itself (its `token`), without asking this handler; main cannot take
 * that back, so the window's own gate is what refuses it while the switch is off (renderer/marlin-usb.js:
 * it never opens a port then, and forgets the one it had when the switch goes off).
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

/** A number Electron gives as a decimal string ('9025') or an int (9025): the int, or null. */
function idNum(v) {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 ? v : null;
  return typeof v === 'string' && /^\d{1,6}$/.test(v) ? Number(v) : null;
}
const idText = (v) => (typeof v === 'string' && v.length > 0 && v.length <= 256 ? v : null);

/**
 * What identifies a port across Electron's two shapes: the chooser's SerialPort (camelCase) and the
 * device handler's details.device (snake_case). null when it carries nothing that identifies it.
 */
function identityOf(p) {
  const x = p || {};
  const instance = idText(x.deviceInstanceId !== undefined ? x.deviceInstanceId : x.device_instance_id);
  const vid = idNum(x.vendorId !== undefined ? x.vendorId : x.vendor_id);
  const pid = idNum(x.productId !== undefined ? x.productId : x.product_id);
  const serial = idText(x.serialNumber !== undefined ? x.serialNumber : x.serial_number);
  if (instance) return { instance };
  if (vid !== null && pid !== null && serial) return { vid, pid, serial };
  return null;
}
const sameIdentity = (a, b) => !!a && !!b && (a.instance
  ? a.instance === b.instance
  : !b.instance && a.vid === b.vid && a.pid === b.pid && a.serial === b.serial);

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
  const granted = new Map();   // portId → identity, for the ports the shop picked in this process; never stored
  let pending = null;          // { nonce, ids:Map portId → identity, callback, timer }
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
    const raw = (Array.isArray(portList) ? portList : []).slice(0, MAX_PORTS);
    const ids = new Map();
    const ports = [];
    for (const p of raw) {
      const v = portView(p);
      if (!v.portId || ids.has(v.portId)) continue;
      ids.set(v.portId, identityOf(p));
      ports.push(v);
    }
    const nonce = 'sp' + (++seq) + '-' + Math.random().toString(36).slice(2, 10);
    pending = { nonce, ids, callback, timer: setT(() => finish(''), timeoutMs) };
    try { o.ask(ports, nonce); } catch (e) { finish(''); }
  }

  /**
   * The window's answer: its nonce and the picked portId ('' for Cancel), from the app window's TOP frame
   * (`frame`, the IPC event's senderFrame; #3272 review). → whether a port was granted.
   */
  function answer(sender, nonce, portId, frame) {
    const app = appContents();
    if (!pending || !app || sender !== app || nonce !== pending.nonce) return false;
    if (!frame || !app.mainFrame || frame !== app.mainFrame) return false;
    const id = typeof portId === 'string' ? portId : '';
    if (!id || !pending.ids.has(id) || !on()) { finish(''); return false; }
    granted.set(id, pending.ids.get(id));
    finish(id);
    return true;
  }

  /**
   * setDevicePermissionHandler: a serial port the shop picked in this process, for the app's own page,
   * recognised by its identity (identityOf). A port with no identity is never matched here.
   */
  function device(details) {
    const d = details || {};
    if (d.deviceType !== 'serial' || !on()) return false;
    if (!own(d.origin)) return false;
    const who = identityOf(d.device);
    if (!who) return false;
    for (const id of granted.values()) if (sameIdentity(id, who)) return true;
    return false;
  }

  return { check, select, answer, device, get pending() { return pending ? pending.nonce : null; }, get granted() { return [...granted.keys()]; } };
}

module.exports = { createSerialGate, portView, identityOf };
