'use strict';

/**
 * Fetching a still frame from a printer's camera, on the main process's behalf.
 *
 * Lifted out of main.js unchanged. It exists in the main process at all because
 * the renderer cannot reach a camera on the LAN under the app's CSP, and because
 * a camera's address is a shop secret that should not be handed to a page.
 *
 * Three dependencies: `ipcMain`, `path`, and `lanServerStore` for the machine
 * records that hold each camera's address.
 */

const { resolvePrinterTarget } = require('./printer-target.js');
const { sanitizePrinterHost } = require('../printer-host.js');

/**
 * A camera request, resolved and pinned like every printer request
 * (printer-target.js): the URL is rewritten to the LAN address its host
 * resolved to, so nothing is looked up twice. The printer's own credential
 * goes ONLY to the printer's own host — a camera on another LAN address
 * (assertWebcamHostAllowed lets one through) is a different device and gets
 * no key.
 */
async function cameraRequest(Webcam, url, printerApi, opts) {
  let u;
  try { u = new URL(String(url)); } catch (_) { return { ok: false, error: 'invalid_url' }; }
  const camHost = String(u.hostname || '').toLowerCase();
  const target = await resolvePrinterTarget(camHost, opts);
  if (!target.ok) return { ok: false, error: target.error };
  const sameHost = camHost === sanitizePrinterHost(printerApi && printerApi.host).toLowerCase();
  u.hostname = target.urlHost;
  return { ok: true, url: u.toString(), headers: sameHost ? Webcam.authHeadersFor(printerApi) : {} };
}

function registerWebcamProxy({ ipcMain, path, lanServerStore }) {
  // ── Webcam snapshot proxy ───────────────────────────────────────────────────
  // A webcam lives on the LAN, so unlike outbound webhooks we CANNOT blanket-block private
  // addresses here. The safety property instead is that the URL is pinned: a snapshot may
  // only be fetched from the same host already configured as that machine's printer API, so
  // this cannot be used as an SSRF pivot to arbitrary internal services.
  /**
   * Ask a printer what camera it has, instead of making the owner type two URLs.
   *
   * lib/webcam.js has been able to read both Moonraker's and OctoPrint's answers
   * since the webcam feature landed, and nothing ever asked them — the parsers
   * were exported and unit-tested with no caller anywhere in the product.
   *
   * Reads only. Same host pinning as the snapshot proxy below: the URL is derived
   * from the machine's OWN printerApi and never taken from the renderer, so this
   * cannot be pointed at an arbitrary address.
   */
  ipcMain.handle('hub:webcam-detect', async (_e, { machineId } = {}) => {
    try {
      const Webcam = require('../webcam.js');
      const machines = (lanServerStore && lanServerStore.machines) || [];
      const m = machines.find(x => x && x.id === machineId);
      if (!m) return { ok: false, error: 'unknown_machine' };
      const url = Webcam.detectUrlFor(m.printerApi);
      // Duet, PrusaLink and Bambu publish no equivalent list; say so rather than
      // guessing a path and reporting the 404 as "no camera".
      if (!url) return { ok: false, error: 'unsupported_printer' };
      const reqd = await cameraRequest(Webcam, url, m.printerApi);
      if (!reqd.ok) return { ok: false, error: reqd.error };
      // outbound: lan (a camera: resolvePrinterTarget keeps it on the shop's network)
      const res = await fetch(reqd.url, {
        redirect: 'manual',
        headers: reqd.headers,
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) return { ok: false, error: `http_${res.status}` };
      const body = await res.json().catch(() => null);
      if (!body) return { ok: false, error: 'bad_response' };
      const found = Webcam.parseDetected(body, m.printerApi);
      // A Snapmaker U1 on STOCK firmware lands here: the endpoint exists and
      // answers with an empty list. That is a real answer — "this printer has no
      // camera registered" — not a failure, and the caller says so.
      if (!found) return { ok: false, error: 'no_camera_registered' };
      const guard = Webcam.assertWebcamHostAllowed(found.snapshotUrl || found.streamUrl, m.printerApi);
      if (!guard.ok) return { ok: false, error: guard.reason };
      return { ok: true, webcam: found };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  /**
   * Try the addresses a camera might be on, and report which one actually answers.
   *
   * Filling a GUESS and ticking "enabled" produces a machine card with a camera
   * tile that says "Camera offline" forever. Observed on the bench: a Snapmaker U1
   * had `webcam.enabled = true` pointing at `:8080/?action=snapshot`, an address
   * where nothing on that printer has ever listened.
   *
   * The toast said "check the preview", which is not a substitute — by then the box
   * is already ticked, and an owner who does not look has saved a camera that
   * cannot work. A probe is a second of waiting and turns the guess into an answer.
   *
   * SAFETY: candidates are derived from the machine's OWN stored printerApi and
   * every one is put through the same assertWebcamHostAllowed guard the snapshot
   * proxy uses. Nothing from the renderer reaches fetch(), so this is not an SSRF
   * pivot for the same reason that one is not.
   */
  ipcMain.handle('hub:webcam-probe', async (_e, { machineId } = {}) => {
    try {
      const Webcam = require('../webcam.js');
      const machines = (lanServerStore && lanServerStore.machines) || [];
      const m = machines.find(x => x && x.id === machineId);
      if (!m) return { ok: false, error: 'unknown_machine' };
      const candidates = Webcam.webcamCandidates(m.printerApi);
      if (!candidates.length) return { ok: true, found: null, tried: [] };
      const tried = [];
      for (const cand of candidates) {
        const url = cand.snapshotUrl;
        if (!url) continue;
        const guard = Webcam.assertWebcamHostAllowed(url, m.printerApi);
        if (!guard.ok) { tried.push({ url, error: guard.reason }); continue; }
        try {
          // Shorter than the snapshot proxy's timeout on purpose: this runs up to
          // twice with an owner waiting on it, and a candidate that has to be
          // waited four seconds for is not the one to configure.
          const reqd = await cameraRequest(Webcam, url, m.printerApi);
          if (!reqd.ok) { tried.push({ url, error: reqd.error }); continue; }
          // outbound: lan (a camera: resolvePrinterTarget keeps it on the shop's network)
          const res = await fetch(reqd.url, {
            redirect: 'manual',
            headers: reqd.headers,
            signal: AbortSignal.timeout(3000),
          });
          const pre = Webcam.checkSnapshotHeaders(res.status, res.headers.get('content-type'), res.headers.get('content-length'));
          if (!pre.ok) { tried.push({ url, error: pre.reason, status: res.status }); continue; }
          // Headers can promise an image the body does not deliver. Read it, since
          // the whole value of a probe is that it is not another guess.
          const buf = Buffer.from(await res.arrayBuffer());
          if (!buf.length || buf.length > Webcam.MAX_SNAPSHOT_BYTES) { tried.push({ url, error: 'bad_size' }); continue; }
          return { ok: true, found: cand, tried };
        } catch (e) {
          tried.push({ url, error: String((e && e.message) || e) });
        }
      }
      return { ok: true, found: null, tried };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  /**
   * "A camera answers on this printer" (the machine card, Mac #3161, Figma 258:151): run the shared
   * discovery (lib/webcam.js discoverySteps: the printer's own camera list, a Snapmaker U1's camera
   * folder, then the usual guesses) and say which still ANSWERS, with what it would be to the saved
   * camera (suggestionFor: new / enable / replace / same).
   *
   * READ-ONLY and pinned exactly as the two handlers above: every URL is derived from the machine's
   * OWN stored printerApi and webcam, never taken from the renderer; each one, list or still, passes
   * assertWebcamHostAllowed and cameraRequest (the printer's own host, at the LAN address it resolved
   * to); redirects are refused; each address is asked once, with a short timeout; a list body is read
   * only up to LIST_CAP bytes and a still only up to MAX_SNAPSHOT_BYTES. Nothing is saved here: Turn on
   * is the shop's, through the machine save.
   */
  const LIST_CAP = 256 * 1024;
  async function readCapped(res, cap) {
    const len = Number(res.headers.get('content-length'));
    if (Number.isFinite(len) && len > cap) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > cap ? null : buf;
  }
  ipcMain.handle('hub:webcam-discover', async (_e, { machineId } = {}) => {
    try {
      const Webcam = require('../webcam.js');
      const machines = (lanServerStore && lanServerStore.machines) || [];
      const m = machines.find(x => x && x.id === machineId);
      if (!m) return { ok: false, error: 'unknown_machine' };
      const api = m.printerApi || {};
      const tried = [];
      const hostOf = (u) => { try { return new URL(String(u)).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch (_) { return ''; } };
      const ownHost = String(sanitizePrinterHost(api.host) || '').replace(/^\[|\]$/g, '').toLowerCase();
      // A still answers when the headers promise an image AND the body is one (as the probe above).
      const stillAnswers = async (url) => {
        const guard = Webcam.assertWebcamHostAllowed(url, api);
        if (!guard.ok) { tried.push({ url, error: guard.reason }); return false; }
        const reqd = await cameraRequest(Webcam, url, api);
        if (!reqd.ok) { tried.push({ url, error: reqd.error }); return false; }
        // outbound: lan (a camera: resolvePrinterTarget keeps it on the shop's network)
        const res = await fetch(reqd.url, { redirect: 'manual', headers: reqd.headers, signal: AbortSignal.timeout(3000) });
        const pre = Webcam.checkSnapshotHeaders(res.status, res.headers.get('content-type'), res.headers.get('content-length'));
        if (!pre.ok) { tried.push({ url, error: pre.reason, status: res.status }); return false; }
        const buf = await readCapped(res, Webcam.MAX_SNAPSHOT_BYTES);
        if (!buf || !buf.length) { tried.push({ url, error: 'bad_size' }); return false; }
        return true;
      };
      // A list (the printer's camera list, or the U1's camera folder) read as JSON, capped.
      const readList = async (url) => {
        const guard = Webcam.assertWebcamHostAllowed(url, api);
        if (!guard.ok) { tried.push({ url, error: guard.reason }); return null; }
        const reqd = await cameraRequest(Webcam, url, api);
        if (!reqd.ok) { tried.push({ url, error: reqd.error }); return null; }
        // outbound: lan (the printer's own API: resolvePrinterTarget keeps it on the shop's network)
        const res = await fetch(reqd.url, { redirect: 'manual', headers: reqd.headers, signal: AbortSignal.timeout(3000) });
        if (!res.ok) { tried.push({ url, error: `http_${res.status}` }); return null; }
        const buf = await readCapped(res, LIST_CAP);
        if (!buf) { tried.push({ url, error: 'too_large' }); return null; }
        try { return JSON.parse(buf.toString('utf8')); } catch (_) { tried.push({ url, error: 'bad_response' }); return null; }
      };
      for (const step of Webcam.discoverySteps(api, m.webcam)) {
        try {
          let found = null;
          if (step.listUrl) {
            const body = await readList(step.listUrl);
            if (!body) continue;
            found = step.source === 'camera_files' ? Webcam.parseCameraFiles(body, api) : Webcam.parseDetected(body, api);
            if (!found || !found.snapshotUrl) continue;
          } else if (step.snapshotUrl) {
            found = { snapshotUrl: step.snapshotUrl, streamUrl: '' };
          }
          if (!found) continue;
          // OWN HOST ONLY (the Mac's ownHostOnly): this look runs unattended, so a camera list naming
          // another LAN address is not asked, and never offered for Turn on. The editor's Detect, which
          // the shop starts, still shows such a camera.
          if (hostOf(found.snapshotUrl) !== ownHost) { tried.push({ url: found.snapshotUrl, error: 'other_host' }); continue; }
          if (!(await stillAnswers(found.snapshotUrl))) continue;
          return { ok: true, found, source: step.source, kind: Webcam.suggestionFor(m.webcam, found), tried };
        } catch (e) {
          tried.push({ url: step.snapshotUrl || step.listUrl, error: String((e && e.message) || e) });
        }
      }
      return { ok: true, found: null, tried };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // `since`: the tag of the frame the caller is already showing. The same frame
  // again comes back as { ok, unchanged, tag } with no picture, so a camera that
  // rewrites its still every 2 s is not re-encoded and redrawn between rewrites
  // (lib/webcam.js frameTag / frameIsNew).
  ipcMain.handle('hub:webcam-snapshot', async (_e, { machineId, since } = {}) => {
    const got = await fetchStill(lanServerStore, machineId);
    if (!got.ok) return got;
    const Webcam = require('../webcam.js');
    const { buf, type, tag } = got;
    if (!Webcam.frameIsNew(since, tag)) return { ok: true, unchanged: true, tag };
    return { ok: true, dataUrl: `data:${type};base64,${buf.toString('base64')}`, tag };
  });
}

/**
 * One still from a machine's camera, for the window's tile (`hub:webcam-snapshot`) and
 * for Khayt Cloud's camera uploader (lib/main/cloud-camera-uploader.js) alike, so both
 * keep the same rules. `{ ok, buf, type, tag }` or `{ ok: false, error }`; never throws.
 * The camera's address is never part of an answer or a log.
 */
async function fetchStill(lanServerStore, machineId) {
  try {
    const Webcam = require('../webcam.js');
    const machines = (lanServerStore && lanServerStore.machines) || [];
    const m = machines.find(x => x && x.id === machineId);
    if (!m) return { ok: false, error: 'unknown_machine' };
    if (!Webcam.hasCamera(m)) return { ok: false, error: 'camera_off' };
    // Snapshot ONLY — never fall back to streamUrl. An MJPEG stream has no end, so
    // buffering one here would just accumulate memory until the timeout fires.
    const url = Webcam.snapshotUrlFor(m);
    if (!url) return { ok: false, error: 'no_snapshot_url' };
    const guard = Webcam.assertWebcamHostAllowed(url, m.printerApi);
    if (!guard.ok) return { ok: false, error: guard.reason };
    // Cameras behind an authenticated API need the machine's own credential — PrusaLink
    // returns 401 for /api/v1/cameras/snap without one, so an unauthenticated proxy
    // derives a perfectly correct URL that can never load. Only ever sent to the
    // printer's own host, at the LAN address it resolved to (cameraRequest).
    const reqd = await cameraRequest(Webcam, url, m.printerApi);
    if (!reqd.ok) return { ok: false, error: reqd.error };
    // outbound: lan (a camera: resolvePrinterTarget keeps it on the shop's network)
    const res = await fetch(reqd.url, {
      redirect: 'manual',
      headers: reqd.headers,
      signal: AbortSignal.timeout(6000),
    });
    // Decide from headers BEFORE reading the body, so an oversized or non-image response
    // is refused without being buffered into memory first.
    const pre = Webcam.checkSnapshotHeaders(res.status, res.headers.get('content-type'), res.headers.get('content-length'));
    if (!pre.ok) return { ok: false, error: pre.reason };
    const buf = Buffer.from(await res.arrayBuffer());
    // Backstop for a response that declared no content-length.
    if (buf.length > Webcam.MAX_SNAPSHOT_BYTES) return { ok: false, error: 'too_large' };
    // Re-derive from the validated value rather than re-reading the header:
    // whatever reaches the renderer must be something checkSnapshotHeaders
    // actually approved, not the printer's original string.
    const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!Webcam.SNAPSHOT_TYPE.test(type)) return { ok: false, error: 'not_an_image' };
    const tag = Webcam.frameTag(require('crypto').createHash('sha256').update(buf).digest('hex'));
    return { ok: true, buf, type, tag };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

module.exports = { registerWebcamProxy, cameraRequest, fetchStill };
