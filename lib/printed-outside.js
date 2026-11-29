/**
 * PRINTED OUTSIDE KHAYT (Figma page 29, frame 6; the Mac's Shop+PrintedOutside.swift, #2751).
 *
 * A job printed from the printer's own screen, or sent by a slicer, never went
 * through Khayt: no printer on the job, no finish photo, no time-lapse. The
 * printer remembers it all the same. Two reads on a Klipper printer
 * (Moonraker), its history and its camera folder, let the shop say which
 * print was this job, and keep that print's time-lapse with it as a link to
 * the printer, exactly as a print Khayt sent keeps one (lib/webcam.js
 * timelapseRecord): file NAMES, never a URL.
 *
 * NOTHING IS SENT TO THE PRINTER. A finish photo cannot be taken now: the
 * plate has moved on.
 *
 * These are the shared rules. Who reads the printer (the desktop's main
 * process, the Mac, and for a phone the LAN server) does the two GETs and
 * hands their bodies here; nothing here touches the network or the disk.
 */
(function () {
  'use strict';

  const Webcam = (typeof globalThis !== 'undefined' && globalThis.KhaytWebcam)
    || (typeof require === 'function' ? require('./webcam.js') : null);

  /** How many of the printer's jobs to ask for: a day or two of a busy printer. */
  const HISTORY_LIMIT = 10;
  const HISTORY_PATH = `/server/history/list?limit=${HISTORY_LIMIT}`;
  const CAMERA_PATH = '/server/files/list?root=camera';
  /** Moonraker's words for a print that ENDED. One still running is printing, not "printed outside". */
  const ENDED = Object.freeze(['completed', 'cancelled', 'error']);
  /** A job in these states is not offered it. */
  const NOT_FOR = Object.freeze(['quote', 'cancelled', 'shipped', 'delivered']);

  const str = (v) => (typeof v === 'string' ? v : (typeof v === 'number' && Number.isFinite(v) ? String(v) : ''));
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : null));
  const isMoonraker = (m) => !!(m && m.printerApi && String(m.printerApi.type || '').toLowerCase() === 'moonraker');

  /** Printers whose own history can be read, in service (lib/machine-status.js inService when loaded). */
  function historyPrinters(machines) {
    const MS = (typeof globalThis !== 'undefined' && globalThis.KhaytMachineStatus)
      || (typeof require === 'function' ? (() => { try { return require('./machine-status.js'); } catch (_) { return null; } })() : null);
    return (Array.isArray(machines) ? machines : [])
      .filter((m) => m && m.id != null && isMoonraker(m) && (MS ? MS.inService(m) : true));
  }

  /** May "Printed outside Khayt…" be offered for this job? */
  function mayOffer(job, machines) {
    if (!job || typeof job !== 'object') return false;
    if (NOT_FOR.indexOf(String(job.status || '')) >= 0) return false;
    return historyPrinters(machines).length > 0;
  }

  /**
   * The prints a history lists, newest first as the printer lists them, each
   * with its time-lapse match when the camera folder has one (completed
   * prints only: a cancelled one's video is not this job's finish).
   *   → [{ id, filename, status, endedAt (s), seconds, lapse: {video, cover, bytes} | null }]
   * `lapse` holds camera file NAMES; a caller that answers a phone sends only its size.
   */
  function prints(historyBody, filesBody) {
    const jobs = historyBody && historyBody.result && Array.isArray(historyBody.result.jobs) ? historyBody.result.jobs : [];
    const out = [];
    for (const row of jobs) {
      if (!row || typeof row !== 'object') continue;
      const filename = str(row.filename);
      const status = str(row.status);
      if (!filename || ENDED.indexOf(status) < 0) continue;
      const end = num(row.end_time);
      const dur = num(row.print_duration);
      let lapse = null;
      if (status === 'completed' && filesBody && Webcam) {
        try { lapse = Webcam.matchTimelapse(row, filesBody) || null; } catch (_) { lapse = null; }
      }
      out.push({
        id: str(row.job_id) || filename,
        filename,
        status,
        endedAt: end != null && end > 0 ? end : null,
        seconds: dur != null && dur >= 0 ? dur : null,
        lapse,
      });
    }
    return out;
  }

  /** One print by the printer's own id, or null. */
  function printById(list, id) {
    const want = str(id);
    return want ? (Array.isArray(list) ? list : []).find((p) => p && p.id === want) || null : null;
  }

  /**
   * The job as "Keep with this job" leaves it: the printer it was printed on,
   * and the time-lapse when one is kept and the job has none yet. The status
   * is NOT touched: finishing is the ordinary move, after. Returns a new
   * object; the job given is not changed.
   */
  function kept(job, machineId, record) {
    const out = Object.assign({}, job);
    out.machineId = String(machineId);
    if (record && typeof record === 'object' && !out.printerTimelapse) out.printerTimelapse = record;
    return out;
  }

  /** The stored record for a match (lib/webcam.js timelapseRecord), or null. */
  function record(machineId, match, at) {
    return match && Webcam ? Webcam.timelapseRecord(machineId, match, at) : null;
  }

  const api = { HISTORY_LIMIT, HISTORY_PATH, CAMERA_PATH, ENDED, NOT_FOR, historyPrinters, mayOffer, prints, printById, kept, record };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof globalThis !== 'undefined') globalThis.KhaytPrintedOutside = api;
})();
