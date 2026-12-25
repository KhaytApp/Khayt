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
 *            a 'bed-height' with `listed` and `stored`: the printer still has Khayt's old height (printer-catalog listedHeight)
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
  'material-mismatch', 'colour-far', 'head-not-reported', 'bed-unknown', 'head-empty', 'not-checked', 'not-sliced', 'no-start-code'];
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
// codes ("COREONE", "MK4ISMMU3"), Bambu's ("N2S" in a sliced project), or typed
// by the shop ("Bambu Lab A1 - left"). Those match; an A1 and an A1 mini do not.
// Three answers, because "not sure" is neither: 'other' refuses a shop's file,
// so it is said only of two models that are both in MODELS (or two makers).
// Which nozzle is on it is not asked: 'same' is not "same nozzle".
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
  x1c: 'x1carbon', plus4: 'xplus4', ad5m: 'adventurer5m', ad5mpro: 'adventurer5mpro', cc: 'centauricarbon',
  photonm5s: 'photonmonom5s', photonm3: 'photonmonom3',
  blp001: 'x1carbon', blp002: 'x1', c11: 'p1p', c12: 'p1s', c13: 'x1e', n1: 'a1mini', n2s: 'a1', n7: 'p2s', n6: 'x2d', n9: 'a2l',
  o1d: 'h2d', o1e: 'h2dpro', o1s: 'h2s', o1c2: 'h2c',
}));
/**
 * The models this rule knows, by maker: OrcaSlicer's, Bambu Studio's and
 * Snapmaker Orca's lists, and Khayt's catalogue. A model missing here is never
 * called another printer.
 */
const MODELS = new Map(Object.entries({
  bambu: 'x1 x1carbon x1e x2d p1s p1p p2s p3c a1 a1mini a2l h2d h2dpro h2s h2c h3c',
  prusa: 'mk2 mk2s mk25 mk25s mk3 mk3s mk35 mk35s mk39 mk39s mk4 mk4s mini xl coreone coreonel coreoneindx sl1 sl1s',
  creality: 'k1 k1max k1c k1se k2 k2pro k2plus hi ender3 ender3pro ender3max ender3neo ender3v2 ender3v2neo ender3s1 ender3s1pro ender3s1plus '
    + 'ender3v3 ender3v3se ender3v3ke ender3v3plus ender5 ender5s ender5pro ender5plus ender5max ender5s1 ender6 '
    + 'cr10 cr10s cr10max cr10se cr10smart cr10v2 cr10v3 cr6se cr6max crm4 sermoonv1',
  anycubic: 'kobra kobraneo kobramax kobraplus kobra2 kobra2neo kobra2pro kobra2plus kobra2max kobra3 kobra3v2 kobra3max kobras1 kobras1max kobrax '
    + '4maxpro 4maxpro2 chiron vyper i3megas photonmonom3 photonmonom5s',
  elegoo: 'neptune neptune2 neptune2d neptune2s neptune3 neptune3pro neptune3plus neptune3max neptune4 neptune4pro neptune4plus neptune4max neptunex '
    + 'centauri centauricarbon centauricarbon2 orangestormgiga saturn4ultra mars5ultra',
  sovol: 'sv01 sv01pro sv02 sv05 sv06 sv06plus sv06ace sv06plusace sv07 sv07plus sv08 sv08max zero',
  snapmaker: 'u1 j1 j1s artisan a150 a250 a350 a250t a350t 20a150 20a250 20a350',
  qidi: 'q1pro q2 q2c xcfpro xmax xmax3 xmax4 xplus xplus3 xplus4 xsmart3',
  voron: '01 02 18 24 trident switchwire',
  flsun: 'q5 qqspro s1 superracer t1 t1pro v400',
  ultimaker: '2 s3 s5 s7',
  raise3d: 'pro2 pro2plus pro3 pro3plus',
  anker: 'm5 m5c',
  artillery: 'genius geniuspro hornet m1pro sidewinderx1 sidewinderx2 sidewinderx3pro sidewinderx3plus sidewinderx4pro sidewinderx4plus',
  tronxy: 'x1 x5sa x5sa400',
  flashforge: 'ad5x adventurer3 adventurer4 adventurer5m adventurer5mpro guider2s guider3ultra guider4 guider4pro',
  biqu: 'b1 bx hurakan',
  kingroon: 'klp1 kp3s kp3s30 kp3sv1 kp3spros1 kp3sprov2',
  geeetech: 'a10m a10pro a10t a20 a20m a20t a30m a30pro a30t m1 mizar mizarm mizarmax mizarpro mizars thunder',
}).map(([v, l]) => [v, new Set(l.split(' '))]));
/** Models said without their maker ("U1", "A1 mini"), and whose they are. A bare "Mini" is not one: two makers have it. */
const BARE = new Map([['bambu', 'x1 x1carbon x1e x2d p1s p1p p2s a1 a1mini a2l h2d h2dpro h2s h2c'], ['snapmaker', 'u1 j1 artisan'],
  ['creality', 'k1 k1max k1c k1se k2plus ender3 ender3pro ender3v2 ender3s1 ender3s1pro ender3v3 ender3v3se ender3v3ke ender3v3plus'],
  ['sovol', 'sv06 sv06plus sv06ace sv07 sv08'], ['qidi', 'xplus4 xmax3 xplus3'], ['anycubic', 'kobra2 kobra3 kobras1'],
  ['elegoo', 'neptune4 neptune4pro centauricarbon'], ['flashforge', 'adventurer5m adventurer5mpro']]
  .flatMap(([v, l]) => l.split(' ').map((c) => [c, v])));
/**
 * All that may be left over beside a known model ("Bambu Lab A1 left", with a
 * nozzle size, a "#2", or a label after a dash). Any other word may be a model
 * this list has not heard of ("A1 Nano"), and then nobody can tell.
 */
const HARMLESS = new Set(['left', 'right', 'black', 'white', 'grey', 'gray', 'silver', 'gold', 'red', 'blue', 'green', 'yellow', 'orange', 'purple', 'pink', 'brown']);
/** Words that make it another printer, or another firmware, even in the shop's own label. */
const VARIANT = new Set(['mini', 'max', 'pro', 'plus', 'ultra', 'neo', 'nano', 'lite', 'duo', 'se', 'ke', 'ace', 'dual', 'idex', 'hybrid', 'carbon',
  'xl', 'hs', 'indx', 'cf', 'evo', 'turbo', 'giga', 'smart', 'air', 'belt', 'bkit', 'qskit', 'ii', 'iii', 'iv', 'klipper', 'marlin', 'rrf']);
/** Whole words as a shop writes them in its own letters: "A1 ميني" is an A1 mini. */
const SPELT = new Map(Object.entries({
  mini: 'ميني مينى ミニ 迷你 мини', pro: 'برو プロ про', max: 'ماكس макс', plus: 'بلس بلص плюс', ultra: 'الترا ألترا', carbon: 'كاربون',
  nano: 'نانو', bambu: 'بامبو', lab: 'لاب', prusa: 'بروسا', creality: 'كرياليتي', snapmaker: 'سنابميكر',
  left: 'يسار اليسار يسرى اليسرى', right: 'يمين اليمين يمنى اليمنى', black: 'أسود الأسود سوداء السوداء', white: 'أبيض الأبيض بيضاء البيضاء',
  red: 'أحمر الأحمر حمراء الحمراء', blue: 'أزرق الأزرق زرقاء الزرقاء', green: 'أخضر الأخضر خضراء الخضراء', grey: 'رمادي الرمادي رمادية الرمادية',
}).flatMap(([word, l]) => l.split(' ').map((w) => [w, word])));

/** Some words of a name, joined and spelt one way. */
function coreOf(vendor, words) {
  let core = words.join('').replace(/\./g, '');
  if (vendor === 'prusa') {
    // PrusaSlicer's codes: MK4ISMMU3, XL5IS, MINIIS; a "+" is the same printer.
    // How many heads an XL or an INDX has is the head checks' question.
    core = core.replace(/\+/g, '').replace(/mmu\d?s?$/, '').replace(/is$/, '').replace(/^i3/, '')
      .replace(/^xl(?:\dt?)?$/, 'xl').replace(/^coreoneindx\d?t?$/, 'coreoneindx');
  } else core = core.replace(/\+/g, 'plus');
  if (vendor === 'voron') core = core.replace(/^v(?=\d)/, '');
  if (vendor === 'flashforge') core = core.replace(/series$/, '');
  return ALIASES.get(core) || core;
}

/** Is it a model on the list? A Voron's is its model and its size: "24350". */
function isModel(vendor, core) {
  const set = MODELS.get(vendor);
  return !!set && (set.has(core) || (vendor === 'voron' && set.has(core.replace(/\d{3}$/, ''))));
}

/**
 * The one known model inside a name with more words ("Bambu Lab A1 - left"), or
 * null: none, two of them, or a word beside it that could make it another.
 * `label`: where the words after a dash begin.
 */
function modelWithin(vendor, words, label) {
  const runs = [];
  for (let i = 0; i < words.length; i++) {
    for (let j = words.length; j > i; j--) {
      const said = words.slice(i, j);
      const v = vendor || BARE.get(coreOf(null, said));
      const core = coreOf(v, said);
      if (v && isModel(v, core)) runs.push({ i, j, vendor: v, core });
    }
  }
  if (!runs.length) return null;
  // The longest wins, so an A1 mini is never read as an A1.
  const best = runs.reduce((a, b) => (b.j - b.i > a.j - a.i ? b : a));
  if (runs.some((r) => (r.i < best.i || r.j > best.j) && r.core !== best.core)) return null;
  // With no maker said, a word in front may be one: "Chuanying X1" is not Bambu's.
  if (!vendor && best.i > 0) return null;
  const harmless = (w, i) => HARMLESS.has(w) || /^[01]?\.\d+(?:mm)?$/.test(w)
    || (i >= label && w.length > 1 && !/[\d+]/.test(w) && !VARIANT.has(w));
  return words.every((w, i) => (i >= best.i && i < best.j) || harmless(w, i)) ? best : null;
}

/** A name's words, in one spelling. Letters of another script are words too: they may name a model. */
function wordsOf(s) {
  return s.replace(/([a-z0-9.+])(?=[^\x00-\x7f])/g, '$1 ').replace(/([^\x00-\x7f])(?=[a-z0-9])/g, '$1 ')
    .split(/[^\p{L}\p{M}\p{N}.+]+/u).filter((w) => /[\p{L}\p{N}]/u.test(w)).map((w) => SPELT.get(w) || w);
}

/**
 * A printer's name as {vendor, core, known, said}, or null when it names none.
 * `known`: a model on the list. `said`: the maker was written, not worked out.
 */
function printerModel(raw) {
  // A name is a few words; a longer one is not a name.
  let s = String(raw == null ? '' : raw).slice(0, 200).toLowerCase().replace(/_/g, ' ');
  const amp = s.indexOf('&');   // "Prusa CORE One && CORE One+": the first names the printer
  if (amp >= 0) s = s.slice(0, amp);
  // In brackets, only a word that makes it another printer counts: "A1 (mini)".
  const aside = [];
  s = s.replace(/\(([^)]*)\)/g, (_, t) => { aside.push(...wordsOf(t).filter((w) => VARIANT.has(w) || BARE.has(w))); return ' '; })
    // The nozzle, and whatever a preset adds after it.
    .replace(/(?:hf\s*|\b)\d+(?:\.\d+)?\s*(?:mm)?\s*nozzle.*$/, ' ')
    // "0.4 HF nozzle", "0.4 High-Speed nozzle", "HS Nozzle".
    .replace(/\b\d+\.\d+\s+[a-z-]+\s+nozzle.*$/, ' ').replace(/\bhs nozzle.*$/, ' ')
    // The shop's own count: "A1 #2".
    .replace(/#\s*\d+/g, ' ');
  // "Voron2 350", the slicer's id for a Voron 2.4 of 350 mm; "2.4r2", its revision.
  s = s.replace(/^voron2 (?=\d)/, 'voron 2.4 ').replace(/^voron2 (?=[a-z])/, 'voron ').replace(/\b(\d\.\d)r\d\b/g, '$1');
  const dash = s.search(/\s[-–—]\s/);
  const head = wordsOf(dash < 0 ? s : s.slice(0, dash)), tail = (dash < 0 ? [] : wordsOf(s.slice(dash))).concat(aside);
  const all = head.concat(tail);
  if (!all.length || all.some((w) => UNNAMED.has(w))) return null;
  const makers = new Set(all.filter((w) => VENDORS.has(w)).map((w) => VENDORS.get(w)));
  const plain = (w) => !VENDORS.has(w) && !NOISE.has(w) && w !== '+';
  const words = all.filter(plain), label = head.filter(plain).length;
  if (!words.length) return null;
  // Two makers in one name: nobody can tell whose it is.
  if (makers.size > 1) return { vendor: null, core: words.join(''), known: false, said: false };
  const said = makers.size === 1;
  let vendor = said ? [...makers][0] : null;
  if (!said) {
    const bare = coreOf(null, words);
    if (/^(?:mk\d|mini(?:is|mmu)|xl|coreone)/.test(bare)) vendor = 'prusa';
    else if (BARE.has(bare)) vendor = BARE.get(bare);
    else if (bare !== 'mini') {
      // Another model with one maker only ("KP3S"): enough to match, not to differ.
      const whose = [...MODELS.keys()].filter((v) => isModel(v, coreOf(v, words)));
      if (whose.length === 1) return { vendor: whose[0], core: coreOf(whose[0], words), known: false, said };
    }
  }
  const core = coreOf(vendor, words);
  if (vendor && isModel(vendor, core)) return { vendor, core, known: true, said };
  const within = modelWithin(vendor, words, label);
  if (within) return { vendor: within.vendor, core: within.core, known: true, said };
  return core ? { vendor, core, known: false, said } : null;
}

/** Two names: 'same', 'other' or 'unknown'. */
function comparePrinters(a, b) {
  const x = printerModel(a), y = printerModel(b);
  if (!x || !y) return 'unknown';
  if (x.vendor !== y.vendor) {
    if (x.said && y.said) return 'other';
    // "X1" is Bambu's by custom, not by what was written: it may be a Tronxy X1.
    return x.core !== y.core && x.known && y.known ? 'other' : 'unknown';
  }
  if (x.core === y.core) return 'same';
  // "Voron 2.4" and "Voron 2.4 350": one of them does not say its size.
  const [short, long] = x.core.length < y.core.length ? [x.core, y.core] : [y.core, x.core];
  if (long.startsWith(short) && /^\d{3}$/.test(long.slice(short.length))) return 'unknown';
  return x.known && y.known ? 'other' : 'unknown';
}

const names = (list) => (Array.isArray(list) ? list : []).filter((v) => typeof v === 'string' && v.trim());

/**
 * Is a file made for THIS printer? 'same', 'other' or 'unknown'.
 * @param {string[]} fileNames     what the file calls its printer (its model, its preset)
 * @param {string[]} machineNames  what the shop recorded as the printer's MODEL
 *
 * What the shop CALLS the printer is not asked: a machine named "A1" with no
 * model recorded may be an A1 mini.
 */
function samePrinter(fileNames, machineNames) {
  // A machine recorded as "Generic FDM printer" has no model recorded.
  const file = names(fileNames), mine = names(machineNames).filter((m) => printerModel(m));
  // Two different models on one machine (a printer replaced, one field left
  // behind): nobody can tell which it is.
  if (mine.some((m, i) => mine.slice(i + 1).some((n) => comparePrinters(m, n) === 'other'))) return 'unknown';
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

/**
 * Whether files can be checked against what the shop recorded as this machine's model: 'none'
 * (nothing recorded), 'unclear' (only names nobody knows) or 'known'. The Mac's PrinterIdentity.recorded.
 */
function recordedModel(machine) {
  const all = machineModels(machine);
  if (!all.length) return 'none';
  return all.some((m) => { const p = printerModel(m); return !!p && p.known; }) ? 'known' : 'unclear';
}

/** What a read file calls its printer: `printerNames`, else its header's model. */
function filePrinters(file) {
  const f = isObj(file) ? file : {};
  const said = names(f.printerNames);
  return said.length ? said : names([isObj(f.header) ? f.header.printerModel : null]);
}
const verdictOf = (file, machine) => samePrinter(filePrinters(file), machineModels(machine));

/**
 * Does the shop's tick "this file is for <printer>" answer for these names?
 * `shown`: what was shown beside the tick ("This file says: ..."), the project's
 * own names. It answers for a file that names no printer, or only names that were
 * shown, letter for letter; never for names that disagree with one another, or a
 * model this rule knows to be another.
 */
function tickCovers(shown, said, machine) {
  if (!Array.isArray(shown)) return false;
  const seen = names(shown).map((n) => n.trim());
  if (!said.every((n) => seen.includes(n.trim()))) return false;
  if (said.some((a, i) => said.slice(i + 1).some((b) => comparePrinters(a, b) === 'other'))) return false;
  const mine = machineModels(machine).filter((m) => printerModel(m));
  return !said.some((n) => mine.length && mine.every((m) => comparePrinters(n, m) === 'other'));
}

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
  // A Bambu Lab still saved with Khayt's old 256 mm is judged by the 250 its maker lists (Dev Hub, Dec 24).
  const PC = lib('KhaytPrinterCatalog', './printer-catalog.js');
  const old = PC && PC.listedHeight ? PC.listedHeight(machine) : null;
  const r = PF.check(file.bounds, old ? PC.bedOf(machine) : machine.bed);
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
  // A sliced file's own top is where the head goes, also without an outline of the parts: on every printer, whether
  // its height is Khayt's old one or the shop's own (Dev Hub, Dec 24). A mesh may still be laid down.
  if (r.height) out.push(Object.assign({ code: 'bed-height', severity: file.bounds.source === 'toolpath' ? 'block' : hard, over }, old ? { stored: old.stored, listed: old.listed } : {}));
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

/**
 * What head `head` (0 = first) holds, when these checks would stop a file sliced as `type` there for its material;
 * else null. For the lists a person chooses filament settings from: nothing is offered that is stopped here.
 */
function headHoldsOther(type, loaded, head) {
  const out = [];
  filamentChecks({ filaments: [{ slot: head + 1, type }] }, {}, loaded, out);
  const x = out.find((f) => f.code === 'material-mismatch');
  return x && x.have ? x.have.material : null;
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
 * What `sendRule` can add to the findings (`sendChecks` never says them).
 *   not-checked   the file was read and does not say which printer it is for, or
 *                 not in a way this rule can compare
 *   not-sliced    a project sent as it is, with no G-code in it (or nothing
 *                 shows that there is)
 *   no-start-code nothing heats or homes the printer before the file prints (`start: 'none'`), or a
 *                 Bambu Lab would get a slicer's basic start code instead of its own ('bare', 'generic').
 *                 A stop on every route: no tick answers it
 */
const RULE_CODES = ['not-checked', 'not-sliced', 'no-start-code'];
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
 * `sendRule`'s `file`, from what lib/main/send-facts.js read. Judged by the file that GOES
 * (`sentAs`, a sliced model's G-code), not by the name shown.
 */
function fileOf(facts) {
  const f = isObj(facts) ? facts : {};
  const file = { name: f.sentAs || f.name || '', read: f.read === true };
  if (!file.read) return file;
  file.sliced = f.sliced === true;
  for (const k of ['printerNames', 'carries', 'startCode', 'filaments', 'header', 'bounds']) if (f[k]) file[k] = f[k];
  return file;
}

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
 *   carries       whose machine code is in it, when that is certainly not the printer it names
 *                 (lib/slicer-project.js codeOwner): converted and sliced by an older Khayt, its
 *                 header names the right printer. It counts as sliced for that other one.
 *   startCode     how it starts, when that is not right (lib/slicer-project.js fileStart): 'none', 'bare', 'generic'
 *
 * @param {{route: string, start?: boolean, seen?: boolean, sure?: string[], file: object, machine: object,
 *          loaded?: object[], live?: object, opts?: object}} q
 *        `seen`: in the window, start was ticked AFTER the warning was shown.
 *        `sure`: own-slice only: the shop ticked "this file is for <printer>" about
 *        THIS file and THIS printer before the slice, and this is the text it was
 *        shown (`beforeSlice` says). It answers for a result that names no printer,
 *        or exactly the ones shown; never for one that could not be read.
 * @returns {{send: boolean, start: boolean, askStart: boolean, findings: object[]|null, blocked: object[]}}
 *   findings  what to show; null when the contents were not read: leave the key
 *             out of a files row, so nobody reads it as checked
 *   blocked   why `send` is false (a `422 blocked`), worst first
 *   start     whether it may be STARTED, as far as the file goes. The printer
 *             and its bed are startGate's question, asked as well.
 *   askStart  the window: start needs a tick made after the warning is shown,
 *             or, for a file nobody read, after being told so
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
  const carries = read && typeof given.carries === 'string' ? given.carries.trim() : '';
  const told = carries ? 'other' : read ? verdictOf(file, machine) : 'unknown';
  const verdict = told === 'unknown' && read && route === 'own-slice' && tickCovers(o.sure, filePrinters(file), machine) ? 'same' : told;

  let found = sendChecks(file, machine, o.loaded, o.live, o.opts);
  if (carries) found = found.filter((f) => f.code !== 'sliced-for-other').concat({ code: 'sliced-for-other', severity: 'warn', model: carries, bed: null });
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
  // Its start code, whoever made the file (Dev Hub, Dec 24). The basic ones are wrong for a Bambu Lab alone:
  // a bare one is also what PrusaSlicer writes for a shop's own simple printer.
  const startsAs = read ? String(given.startCode || '') : '';
  const bambu = (isObj(machine.printerApi) && machine.printerApi.type === 'bambu') || machineModels(machine).some((m) => /^bambu ?lab\b/i.test(String(m)));
  if (startsAs === 'none' || (bambu && (startsAs === 'generic' || startsAs === 'bare'))) {
    found.push({ code: 'no-start-code', severity: 'block', start: startsAs });
  }
  // Khayt's own slice is always readable G-code: unread is a failure, not a pass.
  if (route === 'own-slice' && !read) add('not-checked', 'block');

  found.sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  const blocked = found.filter((f) => f.severity === 'block');
  const send = !blocked.length;
  const askStart = !strict && send && (!read || found.some((f) => f.code === 'sliced-for-other' || f.code === 'not-checked'));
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
 * comes out as that printer's G-code.
 *
 * @param {string[]|null} projectNames  what the project calls its printer; an empty
 *        list when it does not say or could not be read; null for a model with no
 *        slicer settings at all (an STL, a plain .3mf), sliced with this printer's own
 * @param {{route?: string, sure?: string[]}} [q]  route 'window' when somebody is at the
 *        computer's own window, anything else has nobody to ask. `sure`: there, they
 *        ticked "this file is for <printer>" with `says` shown beside it, and this is
 *        that `says`. Keep it for that file and that printer only, and hand it to
 *        `sendRule` for the slice that comes out.
 * @returns {{ok: true} | {ok: false, code: 'convert-first', model: string}
 *           | {ok: false, code: 'not-checked', ask: boolean, says: string[]}}
 *        `ask`: show the tick, with `says` beside it ("This file says: ..."; empty: it
 *        names no printer). False: nobody is there, or no tick could answer, because
 *        the names disagree. No tick answers 'convert-first'.
 */
function beforeSlice(projectNames, machine, q) {
  if (projectNames === null) return { ok: true };
  const o = isObj(q) ? q : {};
  const said = names(projectNames);
  const verdict = samePrinter(said, machineModels(machine));
  if (verdict === 'other') return { ok: false, code: 'convert-first', model: said[0] };
  const ask = o.route === 'window' && tickCovers(said, said, machine);
  if (verdict === 'same') return { ok: true };
  // All of what it says was shown: a project changed since is asked about again.
  if (ask && Array.isArray(o.sure) && names(o.sure).length === said.length && tickCovers(o.sure, said, machine)) return { ok: true };
  return { ok: false, code: 'not-checked', ask, says: said };
}

const api = { CODES, SEVERITIES, sendChecks, headHoldsOther, blocks, RULE_CODES, ROUTES, samePrinter, machineModels, recordedModel, fileOf, sendRule, beforeSlice };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (global) global.KhaytSendChecks = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
