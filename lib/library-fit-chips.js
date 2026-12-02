'use strict';
/**
 * The printer chips on a library tile — which of the shop's machines a model
 * goes on, and where it can start now — with the Mac's rules, so a desktop tile
 * and a Mac tile never say two things about one printer:
 *
 *   · `state` is the Mac's ModelReadiness (mac/KhaytCore/Sources/KhaytCore/
 *     ModelReadiness.swift): the bed (lib/print-fit.js) and the spools together.
 *     A print that does not go on the bed is not ready, whatever is loaded; a
 *     model with no measured size, or a machine with no bed, is NOT a refusal —
 *     unknown is not no.
 *   · `row` / `leading` / `short` are the Mac's LibraryFitChips
 *     (…/LibraryFitChips.swift): ready first, then "fits, change a spool", then
 *     fits, each in the machines' own order; a machine it is too big for is
 *     left off; too big for every machine that said anything is one chip; a
 *     machine that knows nothing is not there at all.
 *   · "Fits <machine>" in the filter bar is the same question: a model is in it
 *     exactly when that machine's chip is on its tile (`shows`).
 *
 * Pure: no DOM, no store. Used by renderer/printfiles.js.
 */
(function (global) {

const PF = (typeof module !== 'undefined' && module.exports) ? require('./print-fit.js') : global.KhaytPrintFit;

/** ready | readyTurned | needsSwap | fits | fitsTurned | tooBig, or null when nothing is known. */
function state(bounds, bed, spoolsReady) {
  const fit = PF.check(bounds, bed);
  // Turned only helps when the height fits too (PrintFit.bestFit).
  const turned = fit.known && !fit.ok && fit.rotated && !fit.height;
  if (fit.known && !fit.ok && !turned) return 'tooBig';
  if (spoolsReady === true) return turned ? 'readyTurned' : 'ready';
  if (spoolsReady === false) return 'needsSwap';
  return fit.known ? (turned ? 'fitsTurned' : 'fits') : null;
}

/** Can it start now: loaded AND on the bed. */
function canStart(s) { return s === 'ready' || s === 'readyTurned'; }

/** Does this machine's chip go on the tile? Every known state but a refusal. */
function shows(s) { return s != null && s !== 'tooBig'; }

function tone(s) {
  if (s === 'ready' || s === 'readyTurned') return 'ready';
  if (s === 'needsSwap') return 'swap';
  if (s === 'fits' || s === 'fitsTurned') return 'fits';
  return null;
}

/** The longest name a chip spells out whole. */
const SHORT_LENGTH = 10;

/**
 * What a chip calls a machine: a short name as it is; a long one loses its
 * leading words (the maker) until it is short ("Snapmaker U1" → "U1"), else it
 * is cut with an ellipsis. The whole name goes on the hover. Counted in code
 * points, as Swift counts characters for these names.
 */
function short(name) {
  const trimmed = String(name || '').trim();
  if ([...trimmed].length <= SHORT_LENGTH) return trimmed;
  const words = trimmed.split(/\s+/);
  let rest = words.slice();
  while (rest.length > 1) {
    rest = rest.slice(1);
    const joined = rest.join(' ');
    if ([...joined].length <= SHORT_LENGTH) return joined;
  }
  return [...trimmed].slice(0, SHORT_LENGTH - 1).join('').trim() + '…';
}

/**
 * A tile's chips from each machine's answer, in the machines' order.
 * `fits` = [{ id, name, state }] with `state` from `state()` (null entries —
 * machines that know nothing — are simply not there).
 * Returns { chips: [{ machineId, name, label, tone, turned }], tooBigEverywhere }.
 */
function row(fits) {
  const list = (Array.isArray(fits) ? fits : []).filter((f) => f && f.state != null);
  if (!list.length) return { chips: [], tooBigEverywhere: false };
  if (list.every((f) => f.state === 'tooBig')) return { chips: [], tooBigEverywhere: true };
  const rank = { ready: 0, swap: 1, fits: 2 };
  const chips = list.map((f, i) => ({ i, f, t: tone(f.state) }))
    .filter((x) => x.t)
    .sort((a, b) => (rank[a.t] - rank[b.t]) || (a.i - b.i))
    .map(({ f, t }) => ({ machineId: f.id, name: f.name, label: short(f.name), tone: t,
                          turned: f.state === 'readyTurned' || f.state === 'fitsTurned' }));
  return { chips, tooBigEverywhere: false };
}

/** The row with one machine's chip moved to the front — the machine a Fits filter names. */
function leading(r, machineId) {
  if (!r || !machineId) return r;
  const i = r.chips.findIndex((c) => c.machineId === machineId);
  if (i <= 0) return r;
  const chips = r.chips.slice();
  chips.unshift(chips.splice(i, 1)[0]);
  return { ...r, chips };
}

/** At most `max` chips are drawn; the rest become "+N". */
function visible(r, max) {
  const n = Math.max(0, max | 0);
  const chips = (r && r.chips) || [];
  return { shown: chips.slice(0, n), more: Math.max(0, chips.length - n) };
}

const api = { state, canStart, shows, tone, short, row, leading, visible, SHORT_LENGTH };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytLibraryFitChips = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
