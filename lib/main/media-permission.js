'use strict';
/**
 * Which browser permissions the app's own window may have (main process; desktop audit item 7).
 *
 * The window scans QR codes and spools with the CAMERA and writes to the clipboard. It never records
 * sound, so the MICROPHONE is refused: 'media' used to be granted whatever it asked for, so a
 * request for audio got it. And only the app's own pages ask (file:// and the app's own scheme): a
 * page anything else loaded is refused everything.
 *
 * `allowRequest(permission, details)` answers Electron's setPermissionRequestHandler (details:
 * mediaTypes, requestingUrl); `allowCheck(permission, origin, details)` answers
 * setPermissionCheckHandler (details: mediaType, requestingUrl), which Electron asks before a page may
 * even see that a device exists.
 */
const OWN = /^(file:|app:|khayt:)/i;

function own(url) {
  return typeof url === 'string' && OWN.test(url);
}

function allowRequest(permission, details) {
  const d = details || {};
  if (!own(d.requestingUrl)) return false;
  if (permission === 'clipboard-sanitized-write') return true;
  if (permission === 'camera') return true;
  if (permission === 'media') {
    const types = Array.isArray(d.mediaTypes) ? d.mediaTypes : [];
    // The camera alone: an empty list (Electron sends it for some enumerations) is not a yes.
    return types.length > 0 && types.every((t) => t === 'video');
  }
  return false;
}

function allowCheck(permission, origin, details) {
  const d = details || {};
  if (!own(d.requestingUrl || origin)) return false;
  if (permission === 'clipboard-sanitized-write') return true;
  if (permission === 'camera') return true;
  if (permission === 'media') return d.mediaType === 'video';
  return false;
}

module.exports = { allowRequest, allowCheck };
