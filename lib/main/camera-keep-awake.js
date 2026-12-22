'use strict';
/**
 * Keeping a Snapmaker U1's camera awake while somebody away from the shop watches it
 * (lib/main/cloud-camera-uploader.js), as the Mac's `Camera.lease` does.
 *
 * The U1 only rewrites its still while a client asks it to, over Moonraker's WebSocket
 * (lib/webcam.js keepAwakeFor, "KEEPING A SNAPMAKER CAMERA AWAKE"). While a machine is
 * held, this opens `/websocket` on the printer's own API host, sends the one allowed
 * frame (`keepAwakeRequest`), and renews it every minute. Released, the socket is
 * closed and no stop is sent: the touchscreen or a slicer may be watching too, and the
 * printer lets an unrenewed monitor lapse on its own. Any other camera needs nothing.
 *
 * The socket goes only to the printer's own host, at the LAN address it resolved to
 * (resolvePrinterTarget), never to a host read from the camera URL. No address is logged.
 */

const Webcam = require('../webcam.js');
const { resolvePrinterTarget } = require('./printer-target.js');

/**
 * @param {object} d
 * @param {Function} [d.WebSocket]   the constructor (Node's global by default)
 * @param {Function} [d.resolve]     resolvePrinterTarget, for tests
 * @param {Function} [d.setTimeout] @param {Function} [d.clearTimeout]
 */
function createCameraKeepAwake(d = {}) {
  const WS = d.WebSocket || (typeof WebSocket === 'function' ? WebSocket : null);
  const resolve = typeof d.resolve === 'function' ? d.resolve : resolvePrinterTarget;
  const later = typeof d.setTimeout === 'function' ? d.setTimeout : setTimeout;
  const cancel = typeof d.clearTimeout === 'function' ? d.clearTimeout : clearTimeout;
  /** machine id → { timer, socket, id, gen } */
  const held = new Map();
  let nextId = 1;

  function close(h) {
    if (h.timer) cancel(h.timer);
    h.timer = null;
    const s = h.socket;
    h.socket = null;
    if (s) { try { s.close(); } catch (_) { /* already gone */ } }
  }

  /** One ask: a fresh socket, the one frame, closed when it is answered or its deadline passes. */
  async function ask(machineId, plan) {
    const h = held.get(machineId);
    if (!h) return;
    let url;
    try { url = new URL(plan.wsUrl); } catch (_) { return; }
    const target = await resolve(url.hostname);
    if (!target || !target.ok || held.get(machineId) !== h) return;
    url.hostname = target.urlHost;
    const id = nextId;
    nextId = nextId >= Number.MAX_SAFE_INTEGER ? 1 : nextId + 1;
    const frame = Webcam.keepAwakeRequest(id);
    if (!frame || !Webcam.wsMethodAllowed(plan.method)) return;
    let socket;
    try {
      const headers = plan.headers && Object.keys(plan.headers).length ? { headers: plan.headers } : undefined;
      // outbound: lan (the printer's own API host: resolvePrinterTarget keeps it on the shop's network)
      socket = headers ? new WS(url.toString(), headers) : new WS(url.toString());
    } catch (_) { return; }
    if (h.socket) { try { h.socket.close(); } catch (_) { /* gone */ } }
    h.socket = socket;
    const deadline = later(() => { if (h.socket === socket) { h.socket = null; } try { socket.close(); } catch (_) { /* gone */ } }, plan.deadlineMs);
    socket.onopen = () => { try { socket.send(frame); } catch (_) { /* closed under us */ } };
    socket.onmessage = (m) => {
      if (Webcam.keepAwakeReply(m && m.data, id) === 'other') return;
      cancel(deadline);
      if (h.socket === socket) h.socket = null;
      try { socket.close(); } catch (_) { /* gone */ }
    };
    socket.onerror = () => { /* the deadline closes it; the next renewal tries again */ };
  }

  function renew(machineId, plan) {
    const h = held.get(machineId);
    if (!h) return;
    ask(machineId, plan).catch(() => {});
    h.timer = later(() => renew(machineId, plan), plan.renewMs);
  }

  return {
    /** Keep this machine's camera awake until `release`; nothing for a camera that needs nothing. */
    hold(machine) {
      if (!WS || !machine || held.has(machine.id)) return false;
      const plan = Webcam.keepAwakeFor(machine);
      if (!plan) return false;
      held.set(machine.id, { timer: null, socket: null });
      renew(machine.id, plan);
      return true;
    },
    release(machineId) {
      const h = held.get(machineId);
      if (!h) return;
      held.delete(machineId);
      close(h);
    },
    releaseAll() { for (const id of [...held.keys()]) this.release(id); },
    holding() { return [...held.keys()]; },
  };
}

module.exports = { createCameraKeepAwake };
