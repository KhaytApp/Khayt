'use strict';
/**
 * A PART'S MATERIAL, AS IT IS SHOWN. Up to 4.17.2 the calculator saved the text of its spool list as the part's
 * material, and that list marks a low spool with a warning sign: jobs hold "PLA Black ⚠", and invoices printed it
 * (Dev Hub, Dec 24 2026). The saved record is never changed; whatever shows, prints, sends or groups by a
 * material asks here. Only that sign, at the end of a material: a job's own text joins its parts' with commas.
 * Cases: test/fixtures/material-words-vectors.json, shared with the Mac and the iPhone. Pure.
 */
(function (global) {
  const shown = (text) => (typeof text === 'string' ? text.replace(/\s*\u26a0\ufe0f?\s*(?=,|$)/g, '') : text);

  const api = { shown };
  global.KhaytMaterialWords = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
