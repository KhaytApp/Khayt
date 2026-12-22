'use strict';
(function (global) {

/**
 * What to tell a shop before a file goes to a printer (C8, Prusa batch 1;
 * design approved by Dev Hub, Nov 19: ~/Khayt-proposals/prusa-batch1-lib-design.md).
 *
 * `sendChecks(file, machine, loaded)` returns a CLOSED list of findings,
 * worst first. Each app says them in its own words (i18n `send.check.<code>`);
 * the screen decides from `severity`:
 *
 *   block  the send would fail or waste the plate: the file type the printer
 *          cannot take, or a model whose PLACED extents (file.bounds.source
 *          'placed-extents') do not fit the bed even turned a quarter turn
 *          (Mac frame 182:253: a red row, Send off). Bounds from anywhere
 *          else (mesh dimensions, raw toolpath extents) only warn.
 *   warn   worth a look before sending: fits only rotated, sliced for
 *          another printer, a material or colour that is not what is loaded
 *          a printer whose last print ended (finished, stopped, cancelled)
 *          with nobody saying the bed was cleared since ('bed-not-cleared')
 *   info   a head the printer does not report (a U1 head with
 *          filament_exist:false or type NONE): never a mismatch; a bed
 *          nobody has said is clear, on a printer with no activity to go by
 *          ('bed-unknown')
 *
 * `sendRule` decides from them, by who is sending: may the file go, and may it
 * be started. `samePrinter` is the one answer to "is it made for this printer?".
 *
 * Every input is optional; a check whose inputs are missing says nothing (an
 * unmeasured model is not a model that does not fit). Pure; no DOM, no I/O.
 *
 *   file     { name, type?, filaments: gcode-parse.parseFilaments(),
 *              header: gcode-parse.parsePrinterHeader(),
 *              bounds: {x, y, z, source?: 'placed-extents' | 'mesh' | 'toolpath'} }
 *   machine  { model, printerModel?, toolheads?, bed: {x,y,z}, printerApi: {type} }
 *   loaded   [{ slot (0-based head), hex, material }], loaded-colours shape
 *            (normalizeLoaded, or fromPrintTaskConfig for a U1)
 *   live     the printer's poll entry ({ state, lastActivityAt, lastFinishedAt },
 *            printer-poll-cache); `opts.lastFinishedByMachine` as plan() gives
 *            it. Leave `live` out and the bed says nothing. The bed rule is
 *            lib/auto-dispatch.js bedState, the dispatcher's own: a file sent
 *            by hand and one sent by dispatch are judged the same way.
 */

const CODES = ['type-unsupported', 'bed-footprint', 'bed-height', 'bed-rotate', 'bed-not-cleared', 'sliced-for-other',
  'material-mismatch', 'colour-far', 'head-not-reported', 'bed-unknown', 'head-empty'];
const SEVERITIES = ['block', 'warn', 'info'];
const RANK = { block: 0, warn: 1, info: 2 };

function lib(name, file) {
  if (global && global[name]) return global[name];
  if (typeof require === 'function') { try { return require(file); } catch (_) { return null; } }
  return null;
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// ── The same printer? ─────────────────────────────────────────────────────
//
// The Mac's PrinterIdentity, one definition for every app (Dec 22). A file made
// for another printer carries that printer's start G-code and moves, so this
// answer can stop a send. The same printer is written many ways: a preset
// ("Bambu Lab A1 0.4 nozzle"), Khayt's catalogue ("snapmaker-u1"), PrusaSlicer's
// codes ("COREONE", "MK4ISMMU3"), Bambu's ("N2S" in a sliced project). Those
// match; an A1 and an A1 mini do not. Three answers, because "not sure" is
// neither: only two names this rule RECOGNISES can be said to differ.
// test/fixtures/send-rule-vectors.json `samePrinter` holds it.

/** A preset that names no printer ("Generic Klipper Printer", "MyKlipper"). */
const UNNAMED = new Set(['generic', 'custom', 'myklipper', 'mymarlin', 'myrrf', 'mytoolchanger', 'fdm', 'resin']);
/** Words that do not make it another printer. */
const NOISE = new Set(['lab', 'original', '3d', 'printer', 'combo', 'ams', 'cfs', 'canvas', 'hf', 'input', 'shaper']);
const VENDORS = new Map([['bambulab', 'bambu'], ['bbl', 'bambu'], ['sm', 'snapmaker'], ['ankermake', 'anker']]
  .concat(['bambu', 'prusa', 'creality', 'anycubic', 'elegoo', 'sovol', 'snapmaker', 'qidi', 'voron', 'flsun', 'ultimaker', 'raise3d',
    'anker', 'artillery', 'tronxy', 'flashforge', 'biqu', 'kingroon', 'infimech', 'ratrig', 'vivedino', 'twotrees', 'geeetech',
    'sunlu', 'wanhao', 'lulzbot'].map((v) => [v, v])));
/** Other names of one model: short forms, renamed printers, and the ids Bambu writes in a sliced project. */
const ALIASES = new Map(Object.entries({
  x1c: 'x1carbon', plus4: 'xplus4', ad5m: 'adventurer5m', ad5mpro: 'adventurer5mpro',
  blp001: 'x1carbon', blp002: 'x1', c11: 'p1p', c12: 'p1s', c13: 'x1e', n1: 'a1mini', n2s: 'a1', n7: 'p2s', n6: 'x2d', n9: 'a2l',
  o1d: 'h2d', o1e: 'h2dpro', o1s: 'h2s', o1c2: 'h2c',
}));
/** Models said without their maker ("U1", "A1 mini") that are still known. */
const KNOWN = new Set(['x1', 'x1carbon', 'x1e', 'x2d', 'p1s', 'p1p', 'p2s', 'a1', 'a1mini', 'a2l', 'h2d', 'h2dpro', 'h2s', 'h2c',
  'u1', 'j1', 'artisan', 'k1', 'k1max', 'k1c', 'k2plus', 'ender3', 'ender3v3', 'ender3v3se', 'ender3v3ke',
  'sv06', 'sv07', 'sv08', 'xplus4', 'xmax3', 'xplus3', 'kobra2', 'kobra3', 'kobras1', 'neptune4', 'neptune4pro', 'centauricarbon',
  'adventurer5m', 'adventurer5mpro']);

/** A printer's name as {vendor, core, recognised}, or null when it names none. */
function printerModel(raw) {
  // A name is a few words; a longer one is not a name.
  let s = String(raw == null ? '' : raw).slice(0, 200).toLowerCase().replace(/_/g, ' ');
  const amp = s.indexOf('&');   // "Prusa CORE One && CORE One+": the first names the printer
  if (amp >= 0) s = s.slice(0, amp);
  s = s.replace(/\([^)]*\)/g, ' ')
    // The nozzle, and whatever a preset adds after it.
    .replace(/(?:hf\s*|\b)\d+(?:\.\d+)?\s*(?:mm)?\s*nozzle.*$/, ' ')
    // "0.4 HF nozzle", "0.4 High-Speed nozzle".
    .replace(/\b\d+\.\d+\s+[a-z-]+\s+nozzle.*$/, ' ');
  // "Voron2 350", the slicer's id for a Voron 2.4 of 350 mm.
  s = s.replace(/^voron2 (?=\d)/, 'voron 2.4 ').replace(/^voron2 (?=[a-z])/, 'voron ');
  const words = s.split(/[^a-z0-9.+]+/).filter(Boolean);
  if (!words.length || words.some((w) => UNNAMED.has(w))) return null;
  let vendor = null;
  let core = words.filter((w) => {
    if (VENDORS.has(w)) { vendor = vendor || VENDORS.get(w); return false; }
    return w !== '+' && !NOISE.has(w);
  }).join('').replace(/\./g, '');
  if (vendor === 'prusa' || (vendor === null && /^(?:mk\d|mini|xl|coreone)/.test(core))) {
    // PrusaSlicer's codes: MK4ISMMU3, XL5IS, MINIIS; a "+" is the same printer.
    // How many heads an XL or an INDX has is the head checks' question.
    core = core.replace(/\+/g, '').replace(/mmu\d?s?$/, '').replace(/is$/, '').replace(/^i3/, '')
      .replace(/^xl(?:\dt?)?$/, 'xl').replace(/^coreoneindx\d?t?$/, 'coreoneindx');
    vendor = 'prusa';
  } else core = core.replace(/\+/g, 'plus');
  if (vendor === 'voron') core = core.replace(/^v(?=\d)/, '');
  core = ALIASES.get(core) || core;
  if (!core) return null;
  return { vendor, core, recognised: vendor !== null || KNOWN.has(core) };
}

/** Two names: 'same', 'other' or 'unknown'. */
function comparePrinters(a, b) {
  const x = printerModel(a), y = printerModel(b);
  if (!x || !y) return 'unknown';
  if (x.vendor && y.vendor && x.vendor !== y.vendor) return 'other';
  if (x.core === y.core) return 'same';
  // "Voron 2.4" and "Voron 2.4 350": one of them does not say its size.
  const [short, long] = x.core.length < y.core.length ? [x.core, y.core] : [y.core, x.core];
  if (long.startsWith(short) && /^\d{3}$/.test(long.slice(short.length))) return 'unknown';
  return x.recognised && y.recognised ? 'other' : 'unknown';
}

const names = (list) => (Array.isArray(list) ? list : []).filter((v) => typeof v === 'string' && v.trim());

/**
 * Is a file made for THIS printer? 'same', 'other' or 'unknown'.
 * @param {string[]} fileNames     what the file calls its printer (its model, its preset)
 * @param {string[]} machineNames  what the shop recorded as the printer's MODEL
 * @param {string} [shopName]      what the shop calls it. Asked only when no model is recorded, and
 *                                 it can only ever say 'same': "Workshop" is not another printer.
 */
function samePrinter(fileNames, machineNames, shopName) {
  // A machine recorded as "Generic FDM printer" has no model recorded.
  const file = names(fileNames), mine = names(machineNames).filter((m) => printerModel(m));
  if (!mine.length) return file.length && file.every((f) => comparePrinters(f, shopName) === 'same') ? 'same' : 'unknown';
  let same = false, differs = false;
  for (const f of file) {
    const said = mine.map((m) => comparePrinters(f, m));
    if (said.includes('same')) same = true; else if (said.includes('other')) differs = true;
  }
  // The file's model and its preset disagree (Creality ships a K1 preset that
  // names the K1 Max; a preset can be renamed after another printer): not sure.
  if (same && differs) return 'unknown';
  return same ? 'same' : differs ? 'other' : 'unknown';
}

/** What the shop recorded as a machine's model. Its own name for it is not one. */
function machineModels(machine) {
  const m = isObj(machine) ? machine : {};
  return names([m.printerModelName, m.printerModel, m.model]);
}

/** What a read file calls its printer: `printerNames`, else its header's model. */
function filePrinters(file) {
  const f = isObj(file) ? file : {};
  const said = names(f.printerNames);
  return said.length ? said : names([isObj(f.header) ? f.header.printerModel : null]);
}
const verdictOf = (file, machine) => samePrinter(filePrinters(file), machineModels(machine), isObj(machine) ? machine.name : '');

const round1 = (n) => Math.round(n * 10) / 10;

/** The printer does not say what is in this head (absent, or a U1 reporting NONE). */
function unreported(entry) {
  if (!entry || !entry.hex) return true;
  const m = String(entry.material || '').trim().toUpperCase();
  return m === 'NONE' || /^NONE\b/.test(m);
}

function fileChecks(file, machine, out) {
  const PU = lib('KhaytPrinterUpload', './printer-upload.js');
  const type = machine && machine.printerApi && machine.printerApi.type;
  if (PU && type && file.name && typeof PU.check === 'function') {
    const r = PU.check(type, file.name);
    // Only the FILE's refusals (not sliced, or a kind this printer cannot
    // run). A protocol Khayt cannot send to at all ('unsupported') has no
    // send to check.
    if (r && r.ok === false && r.code !== 'unsupported') {
      out.push({ code: 'type-unsupported', severity: 'block', reason: r.code, kind: r.kind || (PU.kindOf ? PU.kindOf(file.name) : null) || null });
    }
  }
}

function bedChecks(file, machine, out) {
  const PF = lib('KhaytPrintFit', './print-fit.js');
  if (!PF || !isObj(file.bounds) || !isObj(machine.bed)) return;
  const r = PF.check(file.bounds, machine.bed);
  if (!r.known || r.ok) return;
  const over = { x: round1(r.over.x), y: round1(r.over.y), z: round1(r.over.z) };
  // BLOCK only on the object's PLACED extents inside the printable area (purge
  // and prime lines excluded), said by the caller as source 'placed-extents'.
  // print-fit turns a model a quarter turn only: mesh dimensions would hold a
  // 300 x 10 rod a 250 bed takes on the diagonal, and raw toolpath extents a
  // print whose purge line starts at y -4 (#2591 review, MED). Any other or
  // no source can at most warn.
  const hard = file.bounds.source === 'placed-extents' ? 'block' : 'warn';
  if (r.footprint && !r.rotated) out.push({ code: 'bed-footprint', severity: hard, over });
  if (r.height) out.push({ code: 'bed-height', severity: hard, over });
  if (r.footprint && r.rotated && !r.height) out.push({ code: 'bed-rotate', severity: 'warn', over });
}

function slicedForChecks(file, machine, out) {
  const h = isObj(file.header) ? file.header : {};
  const PF = lib('KhaytPrintFit', './print-fit.js');
  const slack = PF && PF.SLACK != null ? PF.SLACK : 1;
  const otherModel = verdictOf(file, machine) === 'other';
  const hb = isObj(h.bed) ? h.bed : null, mb = isObj(machine.bed) ? machine.bed : null;
  const biggerBed = !!(hb && mb && +mb.x > 0 && +mb.y > 0
    && ((+hb.x > +mb.x + slack || +hb.y > +mb.y + slack) && (+hb.x > +mb.y + slack || +hb.y > +mb.x + slack)));
  if (otherModel || biggerBed) {
    out.push({ code: 'sliced-for-other', severity: 'warn', model: h.printerModel || filePrinters(file)[0] || null, bed: hb ? { x: hb.x, y: hb.y, z: hb.z } : null });
  }
}

function filamentChecks(file, machine, loaded, out) {
  const LC = lib('KhaytLoadedColours', './loaded-colours.js');
  const KC = lib('KhaytColor', './color-mix.js');
  const used = (Array.isArray(file.filaments) ? file.filaments : []).filter((f) => f && Number.isInteger(f.slot) && f.slot >= 1);
  const raw = Array.isArray(loaded) ? loaded : [];
  // A printer that reports nothing (and nothing set by hand) gives no filament
  // findings at all: a row per slot saying "not reported" would be noise.
  if (!used.length || !raw.length || !LC) return;
  const slots = LC.normalizeLoaded(raw);
  const byHead = new Map();
  for (const s of raw) if (s && Number.isInteger(s.slot)) byHead.set(s.slot, slots.find((x) => x.slot === s.slot) || { slot: s.slot, hex: null, material: s.material });
  const heads = Number.isInteger(machine.toolheads) && machine.toolheads > 0 ? machine.toolheads : null;
  for (const f of used) {
    const head = f.slot - 1;
    const want = { type: f.type || null, colour: f.colour || null };
    if (heads !== null && head >= heads) {
      out.push({ code: 'material-mismatch', severity: 'block', slot: f.slot, want, have: null });
      continue;
    }
    // A head its sensor reports run out (lib/head-map.js fromU1) is EMPTY,
    // whatever colour the printer still remembers for it: the Big U1 job
    // went to such a head and paused at 0.1% (P0, Nov 29).
    if (raw.some((s) => s && s.slot === head && s.runout === true)) {
      out.push({ code: 'head-empty', severity: 'block', slot: f.slot, want });
      continue;
    }
    const have = byHead.get(head);
    if (unreported(have)) { out.push({ code: 'head-not-reported', severity: 'info', slot: f.slot }); continue; }
    const wf = LC.family(f.type), hf = LC.family(have.material);
    if (wf && hf && wf !== hf) {
      // BLOCK, as colour-far (Turki, Nov 29): the wrong material or colour on
      // a head is the same mistake whichever path sends it; the choice sheet
      // is where a substitute is picked on purpose.
      out.push({ code: 'material-mismatch', severity: 'block', slot: f.slot, want, have: { material: have.material, colour: have.hex } });
      continue;
    }
    if (f.colour && KC && typeof KC.deltaE === 'function') {
      const d = KC.deltaE(f.colour, have.hex);
      if (Number.isFinite(d) && d > LC.DEFAULT_TOLERANCE) {
        out.push({ code: 'colour-far', severity: 'block', slot: f.slot, want, have: { material: have.material, colour: have.hex }, deltaE: round1(d) });
      }
    }
  }
}

function bedClearChecks(machine, live, opts, out) {
  if (live === undefined) return;
  const AD = lib('KhaytAutoDispatch', './auto-dispatch.js');
  const PA = lib('KhaytPrinterActivity', './printer-activity.js');
  if (!AD || typeof AD.bedState !== 'function') return;
  const l = isObj(live) ? live : {};
  const why = AD.bedState(machine, l, isObj(opts) ? opts : {});
  if (!why) return;
  const st = PA && l.state ? PA.machineStatus({ printerApi: machine.printerApi || {} }, { state: l.state }) : null;
  const ended = !!(st && st.cls === 'finished');
  // WARN on a print that ended with no "bed is clear" after it, or one the
  // book says finished after the last "clear". INFO when there is nothing to
  // go by: the printer reports no state, or it is idle and nobody ever said.
  if (ended || why === 'ad.bed_not_clear') {
    const at = Number(l.lastActivityAt);
    out.push({ code: 'bed-not-cleared', severity: 'warn', since: Number.isFinite(at) ? at : null, clearedAt: machine.bedClearedAt || null });
  } else {
    out.push({ code: 'bed-unknown', severity: 'info' });
  }
}

/**
 * @returns {Array<{code: string, severity: 'block'|'warn'|'info', slot?: number}>}
 */
function sendChecks(file, machine, loaded, live, opts) {
  const f = isObj(file) ? file : {};
  const m = isObj(machine) ? machine : {};
  const out = [];
  fileChecks(f, m, out);
  bedChecks(f, m, out);
  slicedForChecks(f, m, out);
  filamentChecks(f, m, loaded, out);
  bedClearChecks(m, live, opts, out);
  return out.sort((a, b) => (RANK[a.severity] - RANK[b.severity])
    || ((a.slot || 0) - (b.slot || 0)) || (CODES.indexOf(a.code) - CODES.indexOf(b.code)));
}

/** Whether the screen must hold the send (a `block` finding). */
function blocks(findings) {
  return (Array.isArray(findings) ? findings : []).some((x) => x && x.severity === 'block');
}

// ── May it be sent, and started? ──────────────────────────────────────────

/**
 * What `sendRule` can add to the findings. NOT in CODES yet: a window that draws
 * a finding needs words for it first.
 *   not-checked   the file was read and does not say which printer it is for, or
 *                 not in a way this rule can compare
 *   not-sliced    a project sent as it is, with no G-code in it (or nothing
 *                 shows that there is)
 */
const RULE_CODES = ['not-checked', 'not-sliced'];
/**
 * Who is sending:
 *   phone      a paired phone, on the Wi-Fi or through Khayt Cloud
 *   auto       anything with nobody looking (dispatch, a rule)
 *   own-slice  G-code Khayt has just sliced, whoever asked
 *   window     a file the person picked, in the computer's own window
 * Any other word is judged as 'auto', the strictest.
 */
const ROUTES = ['phone', 'auto', 'own-slice', 'window'];

/**
 * One answer for a file on a printer (Dev Hub, Dec 22): a file made for another
 * printer runs that printer's start G-code. Off the window it is not even left
 * on the printer, where somebody could start it later.
 *
 * `file` is sendChecks' plus:
 *   read          true only when its CONTENTS were read. Left out is false: a
 *                 .bgcode or a .3mf nobody opened is never "no problems found".
 *   printerNames  every name it gives its printer: model, then preset
 *   sliced        a .3mf only: true when there is G-code in it, false when there is none
 *
 * @param {{route: string, start?: boolean, seen?: boolean, file: object, machine: object,
 *          loaded?: object[], live?: object, opts?: object}} q
 *        `seen`: in the window, start was ticked AFTER the warning was shown.
 * @returns {{send: boolean, start: boolean, askStart: boolean, findings: object[]|null, blocked: object[]}}
 *   findings  what to show; null when the contents were not read: leave the key
 *             out of a files row, so nobody reads it as checked
 *   blocked   why `send` is false (a `422 blocked`), worst first
 *   start     whether it may be STARTED, as far as the file goes. The printer
 *             and its bed are startGate's question, asked as well.
 *   askStart  the window: start needs a tick made after the warning is shown
 */
function sendRule(q) {
  const o = isObj(q) ? q : {};
  const route = ROUTES.includes(o.route) ? o.route : 'auto';
  const machine = isObj(o.machine) ? o.machine : {};
  const given = isObj(o.file) ? o.file : {};
  const read = given.read === true;
  // Nothing is said about contents nobody read.
  const file = read ? given : { name: given.name };
  const PU = lib('KhaytPrinterUpload', './printer-upload.js');
  const project = !!(PU && typeof PU.kindOf === 'function' && PU.kindOf(given.name) === '3mf');
  const strict = route !== 'window';
  const verdict = read ? verdictOf(file, machine) : 'unknown';

  let found = sendChecks(file, machine, o.loaded, o.live, o.opts);
  if (strict && verdict !== 'same') {
    // The names match but the file's bed is the larger: a warning everywhere.
    // Slicers give some printers a larger bed than our catalogue does (Kobra 3,
    // Neptune 4 Pro, J1), and that would refuse their own files. What does not
    // fit is bed-footprint's to stop.
    found = found.map((f) => (f.code === 'sliced-for-other' ? Object.assign({}, f, { severity: 'block' }) : f));
  }
  const add = (code, severity) => found.push({ code, severity });
  const typed = found.some((f) => f.code === 'type-unsupported');
  // A project sent as it is: the printer starts whatever is inside, so off the
  // window it must be SHOWN to be sliced, and for this model.
  const proven = !project || (read && given.sliced === true);
  if (project && !typed && !proven && (strict || given.sliced === false || !/\.gcode\.3mf$/i.test(String(given.name)))) add('not-sliced', 'block');
  const unsure = read && proven && verdict === 'unknown' && !found.some((f) => f.code === 'sliced-for-other');
  if (unsure && !typed) add('not-checked', route === 'own-slice' || (project && strict) ? 'block' : 'info');
  // Khayt's own slice is always readable G-code: unread is a failure, not a pass.
  if (route === 'own-slice' && !read) add('not-checked', 'block');

  found.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  const blocked = found.filter((f) => f.severity === 'block');
  const send = !blocked.length;
  const askStart = !strict && send && found.some((f) => f.code === 'sliced-for-other' || f.code === 'not-checked');
  return {
    send,
    start: send && (strict ? verdict === 'same' : !askStart || o.seen === true),
    askStart,
    findings: read ? found : null,
    blocked,
  };
}

/**
 * Before Khayt slices a project: sliced as it stands, another printer's project
 * comes out as that printer's G-code. `{ok: true}`, or `{ok: false, code:
 * 'convert-first', model}`. A model that names no printer (an STL), or a name we
 * cannot compare, goes on: `sendRule` with 'own-slice' judges what comes out.
 */
function beforeSlice(projectNames, machine) {
  const said = names(projectNames);
  if (samePrinter(said, machineModels(machine), isObj(machine) ? machine.name : '') !== 'other') return { ok: true };
  return { ok: false, code: 'convert-first', model: said[0] };
}

const api = { CODES, SEVERITIES, sendChecks, blocks, RULE_CODES, ROUTES, samePrinter, machineModels, sendRule, beforeSlice };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (global) global.KhaytSendChecks = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
