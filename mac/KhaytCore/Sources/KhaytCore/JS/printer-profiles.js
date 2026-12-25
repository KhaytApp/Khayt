'use strict';
// IIFE-wrapped like every other lib/ module the renderer <script>-loads: plain
// script tags share one global scope, so the top-level `const api` below used to
// occupy that name globally. The next module to declare it failed to parse
// entirely with "Identifier 'api' has already been declared", taking its exports
// with it — which is exactly what happened when lib/pricing.js was added.
// Nothing here was renamed; the wrapper is the whole change.
(function () {
/**
 * Target-printer registry for the 3MF converter — the "add more printers" surface.
 * Pure data + lookups, no DOM, so it's shared by the engine (lib/mf-convert.js), the
 * main-process IPC and the renderer UI, and is trivially extended: add an entry here and
 * it appears everywhere.
 *
 * Each profile describes what a converted 3MF needs to target that printer's multicolour
 * system. Values are best-effort defaults the maker can rely on for slot remapping and
 * re-profiling; the converter only rewrites metadata/config members and never touches the
 * mesh, so an imperfect field degrades gracefully (the file still opens; the maker tweaks
 * in their slicer) rather than corrupting geometry.
 *
 *   id           stable key
 *   name         display name
 *   vendor       brand
 *   flavour      the slicer 3MF dialect this printer uses: 'bambu'|'orca'|'prusa'|'generic'
 *   maxColors    physical multicolour slots (AMS / CFS / MMU / toolhead)
 *   bed          build volume {x,y,z} mm, never more than the maker's own preset says (test/printer-beds.test.js)
 *   bedExclude   parts of the bed it can't print on, as the preset's bed_exclude_area; left out when there are none
 *   nozzle       default nozzle diameter mm
 *   printerModel vendor printer_model identifier written into project settings
 *   printerSettingsId  exact slicer preset name (printer_settings_id), when known
 *   printerVariant     PrusaSlicer printer_variant — the nozzle variant the preset name carries
 *   gcodeFlavour target g-code flavour hint
 *   system       name of the multicolour system (for UI copy)
 */
const PROFILES = [
  {
    id: 'snapmaker-u1', name: 'Snapmaker U1', vendor: 'Snapmaker', flavour: 'orca',
    maxColors: 4, bed: { x: 270, y: 270, z: 270 }, nozzle: 0.4,
    // Exact Snapmaker U1 (0.4 nozzle) build volume from Orca's machine profile — a 0.5mm inset origin.
    // Writing this verbatim keeps the plate layout positioned correctly (a 220mm bed misplaced them).
    printableArea: ['0.5x1', '270.5x1', '270.5x271', '0.5x271'], printableHeight: '270.05',
    printerModel: 'Snapmaker U1', printerSettingsId: 'Snapmaker U1 (0.4 nozzle)',
    orcaMachine: 'Snapmaker U1 (0.4 nozzle)', // resolves the native machine+process from the installed slicer
    gcodeFlavour: 'marlin', system: 'U1 4-colour',
    // Mixed-filament ("Full Spectrum") dithering is a Snapmaker U1 hardware feature — keep N physical
    // heads and reproduce extra colours by mixing. Gate the whole feature on this flag, NOT on
    // flavour === 'orca' (single-extruder Orca-family printers like Sovol/QIDI/Creality can't mix).
    supportsMixedFilament: true,
  },
  {
    id: 'bambu-x1c', name: 'Bambu Lab X1 Carbon', vendor: 'Bambu Lab', flavour: 'bambu',
    maxColors: 4, bed: { x: 256, y: 256, z: 250 }, bedExclude: ['0x0', '18x0', '18x28', '0x28'], nozzle: 0.4,
    printerModel: 'Bambu Lab X1 Carbon', printerSettingsId: 'Bambu Lab X1 Carbon 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'AMS',
  },
  {
    id: 'bambu-p1s', name: 'Bambu Lab P1S', vendor: 'Bambu Lab', flavour: 'bambu',
    maxColors: 4, bed: { x: 256, y: 256, z: 250 }, bedExclude: ['0x0', '18x0', '18x28', '0x28'], nozzle: 0.4,
    printerModel: 'Bambu Lab P1S', printerSettingsId: 'Bambu Lab P1S 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'AMS',
  },
  {
    // Bambu's own preset (Bambu Studio 2.09.02.62 / OrcaSlicer 2.5.3 BBL machine/"Bambu Lab P2S 0.4
    // nozzle.json", bed from fdm_bbl_3dp_001_common), as bedready.io's bambu-p2s target.
    id: 'bambu-p2s', name: 'Bambu Lab P2S', vendor: 'Bambu Lab', flavour: 'bambu',
    maxColors: 4, bed: { x: 256, y: 256, z: 256 }, nozzle: 0.4,
    printerModel: 'Bambu Lab P2S', printerSettingsId: 'Bambu Lab P2S 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'AMS',
  },
  {
    id: 'bambu-a1', name: 'Bambu Lab A1', vendor: 'Bambu Lab', flavour: 'bambu',
    maxColors: 4, bed: { x: 256, y: 256, z: 256 }, nozzle: 0.4,
    printerModel: 'Bambu Lab A1', printerSettingsId: 'Bambu Lab A1 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'AMS lite',
  },
  {
    // The A1 printing from its one spool holder, no AMS lite: Bambu's own A1 preset, one filament. As
    // bedready.io's bambu-a1-no-ams target (by-height colours become pauses there).
    id: 'bambu-a1-no-ams', name: 'Bambu Lab A1 (no AMS)', vendor: 'Bambu Lab', flavour: 'bambu',
    maxColors: 1, bed: { x: 256, y: 256, z: 256 }, nozzle: 0.4,
    printerModel: 'Bambu Lab A1', printerSettingsId: 'Bambu Lab A1 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'single',
  },
  // The MMU3 machines and the CORE One INDX: identity from Prusa's own PrusaResearch 2.5.10 profile
  // bundle ([printer_model:MK4ISMMU3|MK4SMMU3|COREONE_INDX8T|COREONE_INDX4T] and the matching
  // [printer:…] presets), copied exactly from bedready.io's src/lib/targets.ts, which read them
  // there. printerSettingsId is the preset name PrusaSlicer matches a project to an installed
  // printer by; printerVariant is the nozzle variant that name carries.
  {
    id: 'prusa-mk4-mmu3', name: 'Prusa MK4 + MMU3', vendor: 'Prusa Research', flavour: 'prusa',
    maxColors: 5, bed: { x: 250, y: 210, z: 220 }, nozzle: 0.4,
    printerModel: 'MK4ISMMU3', printerSettingsId: 'Original Prusa MK4 MMU3 0.4 nozzle', printerVariant: '0.4',
    gcodeFlavour: 'marlin', system: 'MMU3 5-colour',
  },
  {
    id: 'prusa-mk4s-mmu3', name: 'Prusa MK4S + MMU3', vendor: 'Prusa Research', flavour: 'prusa',
    maxColors: 5, bed: { x: 250, y: 210, z: 220 }, nozzle: 0.4,
    printerModel: 'MK4SMMU3', printerSettingsId: 'Original Prusa MK4S MMU3 0.4 nozzle', printerVariant: '0.4',
    gcodeFlavour: 'marlin', system: 'MMU3 5-colour',
  },
  // The CORE One INDX toolchanger in both configurations. `prusaColorMix`, as bedready.io has it:
  // a Bambu/Orca → PrusaSlicer project (lib/prusa-project.js) may print a colour no tool holds as a
  // PrusaSlicer FullSpectrum blend of the loaded tools.
  {
    id: 'prusa-core-one-indx-8t', name: 'Prusa CORE One INDX 8T', vendor: 'Prusa Research', flavour: 'prusa',
    maxColors: 8, bed: { x: 248, y: 205, z: 270 }, nozzle: 0.4,
    printerModel: 'COREONE_INDX8T', printerSettingsId: 'Prusa CORE One INDX 8T HF0.4 nozzle', printerVariant: 'HF0.4',
    prusaColorMix: true, gcodeFlavour: 'marlin', system: 'INDX 8 toolheads',
  },
  {
    id: 'prusa-core-one-indx-4t', name: 'Prusa CORE One INDX 4T', vendor: 'Prusa Research', flavour: 'prusa',
    maxColors: 4, bed: { x: 248, y: 205, z: 270 }, nozzle: 0.4,
    printerModel: 'COREONE_INDX4T', printerSettingsId: 'Prusa CORE One INDX 4T HF0.4 nozzle', printerVariant: 'HF0.4',
    prusaColorMix: true, gcodeFlavour: 'marlin', system: 'INDX 4 toolheads',
  },
  // The Prusa XL toolchanger, Input Shaper (every XL Prusa ships now). Identity from PrusaSlicer 2.9.7's
  // bundled PrusaResearch 2.4.14: [printer:Original Prusa XL - 5T|2T Input Shaper 0.4 nozzle], printer_model
  // XL5IS|XL2IS. With a verified preset name the XL is a PrusaSlicer-project target (prusa-project.js),
  // as on bedready.io (bedready#165); makerrun's engine-parity guard compares these fields.
  {
    id: 'prusa-xl-5t', name: 'Prusa XL (5 toolheads)', vendor: 'Prusa Research', flavour: 'prusa',
    maxColors: 5, bed: { x: 360, y: 360, z: 360 }, nozzle: 0.4,
    printerModel: 'XL5IS', printerSettingsId: 'Original Prusa XL - 5T Input Shaper 0.4 nozzle', printerVariant: '0.4',
    gcodeFlavour: 'marlin', system: '5 toolheads',
  },
  {
    id: 'prusa-xl-2t', name: 'Prusa XL (2 toolheads)', vendor: 'Prusa Research', flavour: 'prusa',
    maxColors: 2, bed: { x: 360, y: 360, z: 360 }, nozzle: 0.4,
    printerModel: 'XL2IS', printerSettingsId: 'Original Prusa XL - 2T Input Shaper 0.4 nozzle', printerVariant: '0.4',
    gcodeFlavour: 'marlin', system: '2 toolheads',
  },
  {
    // OrcaSlicer 2.5.3's own preset (Creality/machine/"Creality Ender-3 V3 0.4 nozzle.json": 220×220×250),
    // one nozzle; as bedready.io's creality-ender-3-v3 target.
    id: 'creality-ender-3-v3', name: 'Creality Ender-3 V3', vendor: 'Creality', flavour: 'orca',
    maxColors: 1, bed: { x: 220, y: 220, z: 250 }, nozzle: 0.4,
    printerModel: 'Creality Ender-3 V3', printerSettingsId: 'Creality Ender-3 V3 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'single',
  },
  {
    id: 'creality-k2', name: 'Creality K2 Plus', vendor: 'Creality', flavour: 'orca',
    maxColors: 4, bed: { x: 350, y: 350, z: 350 }, nozzle: 0.4,
    printerModel: 'Creality K2 Plus', printerSettingsId: 'Creality K2 Plus 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'CFS',
  },
  {
    // OrcaSlicer 2.5.3's own preset (Creality/machine/"Creality Hi 0.4 nozzle.json": 260×260×300), with
    // the CFS for four filaments, as bedready.io's creality-hi target.
    id: 'creality-hi', name: 'Creality Hi', vendor: 'Creality', flavour: 'orca',
    maxColors: 4, bed: { x: 260, y: 260, z: 300 }, nozzle: 0.4,
    printerModel: 'Creality Hi', printerSettingsId: 'Creality Hi 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'CFS',
  },
  {
    id: 'anycubic-kobra-s1', name: 'Anycubic Kobra S1', vendor: 'Anycubic', flavour: 'orca',
    maxColors: 4, bed: { x: 250, y: 250, z: 250 }, nozzle: 0.4,
    // OrcaSlicer 2.5.3's own preset (Anycubic/machine/"Anycubic Kobra S1 0.4 nozzle.json").
    printerModel: 'Anycubic Kobra S1', printerSettingsId: 'Anycubic Kobra S1 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'ACE Pro',
  },
  {
    id: 'anycubic-kobra-3', name: 'Anycubic Kobra 3', vendor: 'Anycubic', flavour: 'orca',
    // Bed and preset from OrcaSlicer 2.5.3's own profile (Anycubic/machine/"Anycubic Kobra 3 0.4 nozzle.json":
    // printable_area 255×255, height 260). Was 250×220, which no Kobra 3 profile says.
    maxColors: 4, bed: { x: 255, y: 255, z: 260 }, bedExclude: ['0x0', '255x0', '255x255', '0x255', '0x0', '2x2', '2x253', '253x253', '253x2', '2x2'], nozzle: 0.4,
    printerModel: 'Anycubic Kobra 3', printerSettingsId: 'Anycubic Kobra 3 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'ACE',
  },
  {
    id: 'bambu-h2d', name: 'Bambu Lab H2D', vendor: 'Bambu Lab', flavour: 'bambu',
    maxColors: 4, bed: { x: 350, y: 320, z: 325 }, nozzle: 0.4,
    // Bambu's own preset (Bambu Studio 2.09.02.62 machine/"Bambu Lab H2D 0.4 nozzle.json"), as bedready.io's
    // bambu-h2d target; Bambu Studio maps each filament to one of the two nozzles itself.
    printerModel: 'Bambu Lab H2D', printerSettingsId: 'Bambu Lab H2D 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'AMS 2 Pro', nozzles: 2,
  },
  {
    id: 'bambu-x1e', name: 'Bambu Lab X1E', vendor: 'Bambu Lab', flavour: 'bambu',
    maxColors: 4, bed: { x: 256, y: 256, z: 250 }, bedExclude: ['0x0', '18x0', '18x28', '0x28'], nozzle: 0.4,
    printerModel: 'Bambu Lab X1E', gcodeFlavour: 'marlin', system: 'AMS',
  },
  {
    id: 'bambu-a1-mini', name: 'Bambu Lab A1 mini', vendor: 'Bambu Lab', flavour: 'bambu',
    maxColors: 4, bed: { x: 180, y: 180, z: 180 }, nozzle: 0.4,
    // Bambu's own preset (Bambu Studio 2.09.02.62 / OrcaSlicer 2.5.3 BBL machine/"Bambu Lab A1 mini 0.4
    // nozzle.json"), as for the A1: Bambu Studio fills the start and tool-change G-code from it.
    printerModel: 'Bambu Lab A1 mini', printerSettingsId: 'Bambu Lab A1 mini 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'AMS lite',
  },
  {
    id: 'prusa-mk4s', name: 'Prusa MK4S', vendor: 'Prusa Research', flavour: 'prusa',
    maxColors: 1, bed: { x: 250, y: 210, z: 220 }, nozzle: 0.4,
    // PrusaSlicer 2.9.7's bundled PrusaResearch preset ("Original Prusa MK4S 0.4 nozzle", printer_model
    // MK4S), as bedready.io's prusa-mk4s target.
    printerModel: 'MK4S', printerSettingsId: 'Original Prusa MK4S 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'single',
  },
  {
    id: 'prusa-core-one', name: 'Prusa Core One', vendor: 'Prusa Research', flavour: 'prusa',
    maxColors: 1, bed: { x: 250, y: 220, z: 270 }, nozzle: 0.4,
    printerModel: 'COREONE', gcodeFlavour: 'marlin', system: 'single',
  },
  {
    id: 'prusa-mk3s-mmu2s', name: 'Prusa MK3S+ & MMU2S', vendor: 'Prusa Research', flavour: 'prusa',
    maxColors: 5, bed: { x: 250, y: 210, z: 210 }, nozzle: 0.4,
    printerModel: 'MK3SMMU2S', gcodeFlavour: 'marlin', system: 'MMU2S 5-colour',
  },
  {
    id: 'creality-k1c', name: 'Creality K1C', vendor: 'Creality', flavour: 'orca',
    maxColors: 1, bed: { x: 220, y: 220, z: 250 }, nozzle: 0.4,
    printerModel: 'Creality K1C', gcodeFlavour: 'marlin', system: 'single',
  },
  {
    id: 'creality-k1-max', name: 'Creality K1 Max', vendor: 'Creality', flavour: 'orca',
    maxColors: 1, bed: { x: 300, y: 300, z: 300 }, nozzle: 0.4,
    printerModel: 'Creality K1 Max', gcodeFlavour: 'marlin', system: 'single',
  },
  {
    id: 'qidi-plus4', name: 'Qidi Plus4', vendor: 'Qidi Tech', flavour: 'orca',
    maxColors: 1, bed: { x: 305, y: 305, z: 280 }, nozzle: 0.4,
    printerModel: 'Qidi Plus4', gcodeFlavour: 'marlin', system: 'single',
  },
  {
    id: 'qidi-xmax3', name: 'Qidi X-Max 3', vendor: 'Qidi Tech', flavour: 'orca',
    maxColors: 1, bed: { x: 325, y: 325, z: 315 }, nozzle: 0.4,
    printerModel: 'Qidi X-Max 3', gcodeFlavour: 'marlin', system: 'single',
  },
  {
    id: 'sovol-sv08', name: 'Sovol SV08', vendor: 'Sovol', flavour: 'orca',
    maxColors: 1, bed: { x: 350, y: 350, z: 345 }, nozzle: 0.4,
    printerModel: 'Sovol SV08', gcodeFlavour: 'marlin', system: 'single',
  },
  {
    id: 'flashforge-ad5m-pro', name: 'FlashForge Adventurer 5M Pro', vendor: 'FlashForge', flavour: 'orca',
    maxColors: 1, bed: { x: 220, y: 220, z: 220 }, nozzle: 0.4,
    printerModel: 'FlashForge Adventurer 5M Pro', gcodeFlavour: 'marlin', system: 'single',
  },
  {
    id: 'elegoo-centauri-carbon', name: 'Elegoo Centauri Carbon', vendor: 'Elegoo', flavour: 'orca',
    maxColors: 1, bed: { x: 256, y: 256, z: 256 }, bedExclude: ['246x0', '256x0', '256x20', '246x20'], nozzle: 0.4,
    printerModel: 'Elegoo Centauri Carbon', gcodeFlavour: 'marlin', system: 'single',
  },
  {
    // The Centauri Carbon with the CANVAS feeder: four filaments. OrcaSlicer 2.5.3's own preset
    // (Elegoo/machine/ECC/"Elegoo Centauri Carbon 0.4 nozzle.json"), as bedready.io's target.
    id: 'elegoo-centauri-carbon-canvas', name: 'Elegoo Centauri Carbon + CANVAS', vendor: 'Elegoo', flavour: 'orca',
    maxColors: 4, bed: { x: 256, y: 256, z: 256 }, bedExclude: ['246x0', '256x0', '256x20', '246x20'], nozzle: 0.4,
    printerModel: 'Elegoo Centauri Carbon', printerSettingsId: 'Elegoo Centauri Carbon 0.4 nozzle', printerVariant: '0.4', gcodeFlavour: 'marlin', system: 'CANVAS',
  },
];

// A synthetic "target" for the format-normalize mode (strip vendor lock → generic 3MF).
const GENERIC = {
  id: 'generic-3mf', name: 'Generic / any slicer', vendor: '', flavour: 'generic',
  maxColors: 16, bed: null, nozzle: 0.4, printerModel: '', gcodeFlavour: 'marlin', system: 'standard 3MF',
};

function listProfiles() {
  return PROFILES.map((p) => ({ ...p }));
}

function getProfile(id) {
  if (id === GENERIC.id) return { ...GENERIC };
  const p = PROFILES.find((x) => x.id === id);
  return p ? { ...p } : null;
}

const FLAVOURS = ['bambu', 'orca', 'prusa', 'generic'];

// The 3MF config family a flavour uses. Bambu Studio and OrcaSlicer share the same
// project_settings.config JSON dialect, so retargeting between them is coherent;
// PrusaSlicer uses a different text .config. A retarget only makes sense within one
// family — the converter can't turn a Bambu project into a working Prusa one by
// rewriting metadata (the slicer settings differ fundamentally).
function configFamily(flavour) {
  if (flavour === 'bambu' || flavour === 'orca') return 'bbl';
  if (flavour === 'prusa') return 'prusa';
  return 'generic';
}

/**
 * Validate + normalize a user-defined printer into a full profile the engine can use.
 * Returns null if there isn't at least a name. Best-effort: every field is clamped to a
 * safe range so a malformed custom printer degrades gracefully (never corrupts geometry).
 * The `id` is supplied by the caller (renderer uid) so it stays stable across sessions.
 */
/** How many nozzles a printer says it has: a count, or a list with one diameter per nozzle. 0: it doesn't say. */
function nozzleCount(p) {
  const n = Math.round(Number(p.nozzles));
  if (n > 0) return n;
  const list = [p.nozzle_diameter, p.nozzle].find((v) => Array.isArray(v) && v.length);
  return list ? list.length : 0;
}

/**
 * Which kind of printer a name says, however the shop wrote it: 'two' (a Bambu with two nozzles:
 * "H2D", "My H2D", "bambulab h2d pro"), 'other' (another model, or another maker), or null (no
 * printer we know). The model named first counts, so a P1S "next to H2D" is a P1S.
 */
const TWO_NOZZLES = /^(?:bambu(?:lab)?)?(?:h2d|h2dpro|h2c|x2d)$/;
const OTHER_MAKER = /^(?:snapmaker|prusa|creality|anycubic|elegoo|sovol|qidi|voron|flashforge|artillery|ratrig|raise3d|ultimaker|anker|flsun)$/;
const OTHER_MODEL = /^(?:bambu(?:lab)?)?(?:p1s|p1p|p2s|x1|x1c|x1e|a1|a2l|h2s|u1|j1s?|k1|k1c|k1max|k1se|k2|k2plus|mk[2-4].*|xl|coreone|ender.*|kobra.*|neptune.*|centauri.*|sv0\d.*)$/;
function bambuKind(name) {
  const words = String(name == null ? '' : name).slice(0, 200).toLowerCase()
    .replace(/([a-z0-9])(?=[^\x00-\x7f])/g, '$1 ').replace(/([^\x00-\x7f])(?=[a-z0-9])/g, '$1 ')
    .split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  if (words.some((w) => OTHER_MAKER.test(w))) return 'other';
  for (let i = 0; i < words.length; i++) {
    // "H2 D" and "H2-D" too; "Core One" is one name.
    for (const w of [words[i] + (words[i + 1] || ''), words[i]]) {
      if (TWO_NOZZLES.test(w)) return 'two';
      if (OTHER_MODEL.test(w)) return 'other';
    }
  }
  return null;
}
/** The same for a target: its preset's name and its recorded model come before what the shop calls it. */
function targetKind(p) {
  for (const name of [p.orcaMachine, p.printerSettingsId, p.printerModel, p.name]) {
    const kind = bambuKind(name);
    if (kind) return kind;
  }
  return null;
}

function customProfile(spec) {
  if (!spec || typeof spec !== 'object') return null;
  const name = String(spec.name || '').trim().slice(0, 48);
  if (!name) return null;
  const numPos = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
  const bedIn = spec.bed || {};
  const bx = numPos(bedIn.x, 0), by = numPos(bedIn.y, 0);
  const bed = (bx && by) ? { x: bx, y: by, z: numPos(bedIn.z, 0) } : null;
  return {
    id: String(spec.id || '').trim() || ('custom-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, 40),
    name,
    vendor: String(spec.vendor || '').trim().slice(0, 32),
    flavour: FLAVOURS.includes(spec.flavour) ? spec.flavour : 'generic',
    maxColors: Math.min(16, Math.max(1, Math.round(numPos(spec.maxColors, 1)))),
    bed,
    nozzle: numPos([].concat(spec.nozzle)[0], 0.4),
    printerModel: String(spec.printerModel || spec.name || '').trim().slice(0, 64),
    gcodeFlavour: 'marlin',
    system: String(spec.system || 'custom').trim().slice(0, 32),
    custom: true,
    // Opt-in mixed-filament (Full Spectrum) support, mirroring the built-in U1 profile — without
    // this a user's custom mixing-capable printer could never get Full Spectrum (planFS gates on it).
    ...(spec.supportsMixedFilament ? { supportsMixedFilament: true } : {}),
    // Orca-catalogue printers carry these so the converter can build a native config for them.
    ...(spec.orcaMachine ? { orcaMachine: String(spec.orcaMachine).slice(0, 96) } : {}),
    ...(spec.process ? { process: String(spec.process).slice(0, 96) } : {}),
    ...(spec.printerSettingsId ? { printerSettingsId: String(spec.printerSettingsId).slice(0, 96) } : {}),
    ...(Array.isArray(spec.printableArea) ? { printableArea: spec.printableArea.slice(0, 8).map((s) => String(s).slice(0, 24)) } : {}),
    ...(Array.isArray(spec.bedExclude) && spec.bedExclude.length ? { bedExclude: spec.bedExclude.slice(0, 64).map((s) => String(s).slice(0, 24)) } : {}),
    ...(spec.printableHeight ? { printableHeight: String(spec.printableHeight).slice(0, 12) } : {}),
    ...(spec.fromOrca ? { fromOrca: true } : {}),
    ...(nozzleCount(spec) > 1 ? { nozzles: Math.min(16, nozzleCount(spec)) } : {}),
  };
}

/**
 * HELD for v3.11.6: a Bambu/Orca file aimed at a Prusa becomes a real PrusaSlicer project only
 * when this is true (lib/prusa-project.js `applies`, renderer/converter.js `isPrusaProject`).
 * The project writes a PARTIAL printer config, and PrusaSlicer 2.9 lays a 3MF's config over its
 * built-in defaults before matching the named preset (Plater.cpp, Preset.cpp
 * load_external_preset) — so the printer would likely open as "(modified)" with default start and
 * tool-change G-code, and an MMU3 not set as single-extruder multi-material. Until a converted
 * file has been opened in PrusaSlicer 2.9 and shown to keep the preset, these targets save the
 * Generic 3MF they did in v3.11.5. Tests switch it on to keep the project path covered.
 */
// ── WHICH TARGETS A FILE MAY BE CONVERTED FOR, AND WITH WHICH COLOUR PLANS ──────────────────
//
// The converter's own gates, moved here from renderer/converter.js so the native Mac asks the
// same questions of the same rules. `p` is a profile (built-in, custom or catalogue); `api` is
// read at call time so a test that switches `prusaProjectReady` on is seen.

/** A Bambu/Orca file aimed at a Prusa whose PrusaSlicer preset is known (lib/prusa-project.js `applies`). */
function isPrusaProjectTarget(sourceFlavour, p) {
  return !!(p && api.prusaProjectReady === true && configFamily(sourceFlavour) === 'bbl'
    && configFamily(p.flavour) === 'prusa' && p.printerSettingsId && p.bed && p.bed.x);
}

/**
 * A retarget only makes sense within one config family. Generic is always valid, and an
 * unknown source may go anywhere (it carries no settings to be incoherent with).
 */
function compatibleWith(sourceFlavour, p) {
  if (!p) return true;
  if (configFamily(p.flavour) === 'generic') return true;
  if (!sourceFlavour || sourceFlavour === 'generic') return true;
  if (isPrusaProjectTarget(sourceFlavour, p)) return true;
  return configFamily(p.flavour) === configFamily(sourceFlavour);
}

/** A printer from another ecosystem: the file is saved as a Generic 3MF to open in that printer's slicer. */
function isCrossEcosystem(sourceFlavour, p) {
  if (!p || configFamily(p.flavour) === 'generic') return false;
  return !compatibleWith(sourceFlavour, p);
}

/**
 * Full Spectrum: a printer that mixes in hardware (Snapmaker U1), with at least two heads to mix
 * between, and a file with MORE colours than it has heads.
 */
function fullSpectrumCapable(sourceFlavour, p, usedColours) {
  return !!(p && p.supportsMixedFilament && p.maxColors >= 2 && usedColours > p.maxColors
    && !isCrossEcosystem(sourceFlavour, p));
}

/**
 * Band-swap: the same situation, on a model `bands` (mf-convert `analyzeColorBands`) found cleanly
 * banded — every colour printed exactly, with M600 swaps instead of mixing. Not when `blocked`, which says why.
 */
function bandSwapEligible(sourceFlavour, p, usedColours, bands) {
  return !!(bands && bands.available && bands.banded && !bands.blocked && fullSpectrumCapable(sourceFlavour, p, usedColours));
}

// ── WHOSE SETTINGS A PRUSASLICER PROJECT CARRIES ──────────────────────────────────────────────
// A project holds its printer's whole profile, start G-code included. Khayt used to put another
// Prusa's name on it and keep the rest, so a CORE One file could still home and level like an MK3S
// (Dec 22). Settings now stay only when they are the chosen printer's own.
//
// For each printer_model: the PRINTER_MODEL_ words of its printer_notes, then the names its start
// G-code may check for (M862.3 P). From Prusa's own profile bundle (PrusaResearch 2.5.10) and real projects.
const PRUSA_OWN = {
  MK2S: 'MK2', MK2SMM: 'MK2', 'MK2.5': 'MK2', 'MK2.5MMU2': 'MK2.5', 'MK2.5S': 'MK2', 'MK2.5SMMU2S': 'MK2.5',
  MK3: 'MK3', MK3S: 'MK3', MK3MMU2: 'MK3', MK3SMMU2S: 'MK3', MK3SMMU3: 'MK3',
  'MK3.5': 'MK3.5|MK3.5', 'MK3.5MMU3': 'MK3.5MMU|MK3.5', 'MK3.9': 'MK4IS', 'MK3.9MMU3': 'MK4IS|MK3.9',
  'MK3.9S': 'MK4S', 'MK3.9SMMU3': 'MK4S MK4SMMU3|MK3.9S',
  MK4: 'MK4', MK4IS: 'MK4IS|MK4', MK4ISMMU3: 'MK4IS MK4MMU3|MK4', MK4S: 'MK4S', MK4SMMU3: 'MK4S MK4SMMU3|MK4S',
  MINI: 'MINI', MINIIS: 'MINIIS|MINI',
  XL: 'XL|XL', XL2: 'XL|XL', XL5: 'XL|XL', XLIS: 'XLIS|XL', XL2IS: 'XLIS|XL', XL5IS: 'XLIS|XL',
  XLP1T: 'XLP|XLP', XLP2T: 'XLP|XLP', XLP5T: 'XLP|XLP',
  COREONE: 'COREONE|COREONE', COREONEMMU3: 'COREONE|COREONE', COREONEOAK: 'COREONE|COREONEOAK',
  COREONEL: 'COREONE|COREONEL', COREONELMMU3: 'COREONE|COREONEL',
  COREONE_INDX4T: 'COREONE_INDX|COREONEINDX', COREONE_INDX8T: 'COREONE_INDX|COREONEINDX',
};
/** Printers told apart only by how many tools they have. */
const PRUSA_TOOLS = { XL: 1, XL2: 2, XL5: 5, XLIS: 1, XL2IS: 2, XL5IS: 5, XLP1T: 1, XLP2T: 2, XLP5T: 5, COREONE_INDX4T: 4, COREONE_INDX8T: 8 };

/**
 * Whose settings are these, for `target`? 'own', 'other' (a different printer, or none named), or
 * 'mixed': they name this printer and show signs of another's, as a file converted before does.
 * `facts` is `analysis.prusa` (lib/mf-convert.js prusaFacts).
 */
function prusaSettingsOf(facts, target) {
  const model = String((target && target.printerModel) || '');
  if (!facts || !model || facts.model !== model || !Object.prototype.hasOwnProperty.call(PRUSA_OWN, model)) return 'other';
  if (!facts.hasParts || !facts.hasStart) return 'mixed';
  const [notes, check] = PRUSA_OWN[model].split('|');
  const said = (facts.notes || []).slice().sort().join(' ');
  if (said && said !== notes.split(' ').sort().join(' ')) return 'mixed';
  // A model name the start G-code checks for: this one's, whether spelled out or as Prusa's id.
  if (facts.check && facts.check !== check && facts.check !== model) return 'mixed';
  // Neither says whose start G-code it is: a copy renamed before could be anybody's.
  if (!said && !facts.check) return 'mixed';
  if (PRUSA_TOOLS[model] && facts.tools && facts.tools !== PRUSA_TOOLS[model]) return 'mixed';
  if (/^Original Prusa |^Prusa /.test(facts.preset || '') && /MMU/.test(facts.preset) !== /MM/.test(model)) return 'mixed';
  return 'own';
}

/** A notice in English, for `report.warnings`; the screens say `conv.<code>` in the maker's language. */
const NOTICE_EN = {
  prusa_reconvert: 'The settings in this file are incomplete or belong to another printer, probably because it was converted before. If you still have the original file, convert that one instead.',
  prusa_pick_first: 'This file\u2019s printer, filament and print settings belong to another printer, so they are left out. In PrusaSlicer, first choose {t} and your filament, then open the file as a project. The shape, painting and tool numbers are kept.',
  prusa_layout: 'Check the layout in PrusaSlicer before slicing: move the purge tower clear of the model, and use Arrange if parts are off the bed. Parts sunk into the bed are lifted onto it. If PrusaSlicer asks about objects at multiple heights, answer No.',
  purge_default: 'Some purge amounts in this file were missing or can\u2019t be right, so they are set to a safe amount, at least 280 mm³. Check the flushing volumes in your slicer before you print.',
  own_gcode: 'This file had its own G-code, written for another printer. It is left out, because it could make this printer do the wrong thing. If you still need it, add it again in your slicer.',
  height_gcode: 'G-code typed in at a layer of this file was written for another printer, so it is left out. Height: {z} mm. The pauses and colour changes are kept.',
  flow_standard: 'The High Flow nozzle setting doesn\u2019t carry over to another printer, so it is set to Standard. If your nozzle is High Flow, choose it in your slicer.',
  closest_setting: 'Bambu Studio doesn\u2019t have every setting this file uses, such as an infill pattern or a seam position, so the closest one is set. Check them before you slice.',
  own_stops_kept: 'This file\u2019s own pauses and colour changes are kept, next to the pauses for changing filament.',
  stop_joined: 'A pause in this file falls on or right next to the layer of a filament change, so the printer stops once for both: change the filament then too. Height: {z} mm.',
  stop_lost: 'A colour change or G-code in this file falls on or right next to the layer of a filament change. A layer can hold only one, so it is left out. Height: {z} mm.',
  stops_left_out: 'This file\u2019s own pauses and colour changes are left out, because its layer heights can\u2019t be read. Add them again in your slicer.',
  swaps_close: 'Some filament changes are so close together that the printer may stop only once for them. Change all of those filaments at that stop. Heights: {z} mm.',
  swap_colour_off: 'Small areas of this model print in the wrong colour, because another filament is on their head at that height. Height: {z} mm.',
  swaps_uneven: 'This file\u2019s layers aren\u2019t all the same height, so a filament change may come one layer early. Check in your slicer\u2019s preview that each one is in the right place.',
  stops_no_plate: 'Some pauses, colour changes or G-code in this file belong to no plate, so they are left out. If you need them, add them again in your slicer.',
  heights_left_out: 'The variable layer heights in this file belong to no object on its plates, so they are left out. If you need them, set them again in your slicer.',
  tower_unclear: 'Khayt couldn\u2019t read where the prime tower stands on this plate. It may stand on the model. Check it in your slicer before you print.',
  layout_kept: 'There is no room for the model and its prime tower in the middle of the new bed, so the model stays where it was. Check its place in your slicer before you print. Plate: {z}.',
  layout_beside: 'The model doesn\u2019t fit on the new bed where it stood and would lie on another plate, so it is laid out beside the plates. Arrange it in your slicer before you print. Plate: {z}.',
  layout_unread: 'Khayt couldn\u2019t measure the model, so it isn\u2019t moved to the middle of the new bed. Check its place in your slicer before you print. Plate: {z}.',
  tower_beside: 'The prime tower may hang over the edge of the new bed. Check its place in your slicer before you print. Plate: {z}.',
  gcode_expected: 'The slicer may ask about \u201cModified G-code\u201d when you open this file. That is expected: Khayt left out the old printer\u2019s filament code. You can continue.',
  filament_again: 'Choose your filament again in the slicer, so its fan and filter settings are right for this printer.',
};

/** What to tell the maker about a PrusaSlicer project aimed at `target`: [{ code, vars, text }], in order; [] = nothing. */
function prusaNotices(facts, target) {
  if (!facts || !target || target.flavour !== 'prusa') return [];
  const of = prusaSettingsOf(facts, target);
  if (of === 'own') return [];
  return [...(of === 'mixed' ? ['prusa_reconvert'] : []), 'prusa_pick_first', 'prusa_layout'].map((code) => ({
    code, vars: code === 'prusa_pick_first' ? { t: target.name } : {}, text: NOTICE_EN[code].replace('{t}', () => target.name),
  }));
}

/**
 * What had to change in the file itself (lib/mf-convert.js): 'purge_default', 'own_gcode', 'flow_standard', 'closest_setting', 'filament_again', 'gcode_expected',
 * 'own_stops_kept', 'swaps_uneven', 'stops_no_plate', 'heights_left_out', or with the heights in mm: 'height_gcode:5, 12.4', 'stop_joined:…', 'stop_lost:…', 'swaps_close:…', 'swap_colour_off:…', or 'layout_kept:2, 3', 'layout_beside:2', 'layout_unread:1' or 'tower_beside:1' with the plates.
 */
function fileNotice(said) {
  const [code, z] = String(said).split(/:(.*)/s);
  return { code, vars: z ? { z } : {}, text: NOTICE_EN[code].replace('{z}', () => z || '') };
}

const api = { PROFILES, prusaSettingsOf, prusaNotices, fileNotice, GENERIC, FLAVOURS, listProfiles, getProfile, customProfile, configFamily,
  isPrusaProjectTarget, compatibleWith, isCrossEcosystem, fullSpectrumCapable, bandSwapEligible,
  prusaProjectReady: false,
  /**
   * HELD (Dec 22 2026): a project converted FOR a Bambu printer with two nozzles. Its preset has one
   * value per nozzle and flow type in some sixty lists; the file kept the old printer's lengths, and Bambu
   * Studio's window dropped every setting ("invalid config, load geometry data only"). On again only
   * when a real window opens such a file with the right printer.
   */
  twoNozzlesReady: false, nozzleCount, bambuKind, targetKind };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof globalThis !== 'undefined') globalThis.KhaytPrinterProfiles = api;

})();
