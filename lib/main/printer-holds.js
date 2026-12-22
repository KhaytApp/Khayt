'use strict';
/**
 * When this computer was itself sending to or commanding each printer. The polls step aside then
 * (lib/poll-yield.js), so the time is not the printer's silence (lib/printer-poll-cache.js
 * `held`): a Bambu upload of three minutes must not refuse its own start.
 *
 * Sends and commands to one printer overlap or follow at once; those within JOIN_MS are one hold.
 * One that starts after longer is its own, so a silence between the two is still seen.
 */
const JOIN_MS = 30 * 1000;

function createPrinterHolds() {
  const by = new Map();   // id → { n, from, to }
  return {
    begin(id, now) {
      const h = by.get(String(id));
      if (h && (h.n > 0 || now - h.to <= JOIN_MS)) { h.n += 1; return; }
      by.set(String(id), { n: 1, from: now, to: now });
    },
    end(id, now) {
      const h = by.get(String(id));
      if (!h || h.n === 0) return;
      h.n -= 1;
      h.to = now;
    },
    /** `{from, to}` of the last hold (to is now while it goes on), or null. */
    of(id, now) {
      const h = by.get(String(id));
      return h ? { from: h.from, to: h.n > 0 ? now : h.to } : null;
    },
  };
}

module.exports = { createPrinterHolds, JOIN_MS };
