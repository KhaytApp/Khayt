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
  // The app's own alerts (renderer/notifications.js, bedready-alerts.js, integrations.js).
  if (permission === 'notifications') return true;
  if (permission === 'camera') return true;
  if (permission === 'media') {
    const types = Array.isArray(d.mediaTypes) ? d.mediaTypes : [];
    // The camera alone: an empty list (Electron sends it for some enumerations) is not a yes.
    return types.length > 0 && types.every((t) => t === 'video');
  }
  return false;
}

/**
 * The CHECK answers what Electron answered before this handler existed (yes) for the app's own
 * pages, except the microphone: notifications, the clipboard and the rest keep working as they did
 * (#3078 review: a deny-by-default check silently turned the app's notifications off). A page that
 * is not the app's own is refused everything.
 */
function allowCheck(permission, origin, details) {
  const d = details || {};
  if (!own(d.requestingUrl || origin)) return false;
  if (permission === 'media') return d.mediaType === 'video';
  return true;
}

module.exports = { allowRequest, allowCheck };
