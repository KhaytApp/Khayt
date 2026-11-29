'use strict';
/*
 * Multi-slicer model (3.1) — a maker often runs more than one slicer (PrusaSlicer for
 * FDM, a vendor slicer for a specific printer, etc.). Settings stores an array
 * `settings.slicers = [{ id, name, path, args }]` plus `settings.defaultSlicerId`.
 *
 * For backward compatibility the legacy single `settings.slicer = { path, args }` is
 * kept mirrored to the default slicer, so existing consumers (kanban print, machine
 * slice-and-print, quote slice) keep working unchanged. This module is the pure,
 * testable source of truth for reading that model. No DOM.
 */
(function (global) {
  // Guess a friendly name from an executable path (PrusaSlicer, OrcaSlicer, …).
  function slicerDisplayName(p) {
    if (!p) return '';
    const base = String(p).replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
    const stem = base.replace(/\.(app|exe|AppImage)$/i, '');
    const known = {
      prusaslicer: 'PrusaSlicer', prusagcodeviewer: 'PrusaSlicer',
      orcaslicer: 'OrcaSlicer', bambustudio: 'Bambu Studio', cura: 'Ultimaker Cura',
      ultimakercura: 'Ultimaker Cura', superslicer: 'SuperSlicer', slic3r: 'Slic3r',
      ideamaker: 'ideaMaker', simplify3d: 'Simplify3D',
      flashprint: 'FlashPrint', lychee: 'Lychee', lycheeslicer: 'Lychee', chitubox: 'CHITUBOX',
      chituboxpro: 'CHITUBOX Pro',
      // Orca/Bambu C++ forks — friendly names for the regex-caught apps.
      snapmakerorca: 'Snapmaker Orca', elegooslicer: 'Elegoo Slicer', elegoocura: 'ELEGOO Cura',
      qidistudio: 'QIDIStudio', crealityprint: 'Creality Print', sovolslicer: 'Sovol Slicer',
      anycubicslicernext: 'Anycubic Slicer Next', ankermakestudio: 'AnkerMake Studio',
      eufymakestudio: 'eufyMake Studio', icesl: 'IceSL', kisslicer: 'KISSlicer',
    };
    return known[stem.toLowerCase().replace(/[\s_.-]/g, '')] || stem;
  }

  /** Normalized list of configured slicers. Falls back to the legacy single slicer. */
  function listSlicers(settings) {
    const s = settings || {};
    if (Array.isArray(s.slicers) && s.slicers.length) {
      return s.slicers
        .filter((x) => x && x.path)
        .map((x, i) => ({
          id: x.id || ('sl' + i),
          name: (x.name && String(x.name).trim()) || slicerDisplayName(x.path) || ('Slicer ' + (i + 1)),
          path: x.path,
          args: x.args || '',
        }));
    }
    if (s.slicer && s.slicer.path) {
      return [{ id: 'default', name: slicerDisplayName(s.slicer.path) || 'Slicer', path: s.slicer.path, args: s.slicer.args || '' }];
    }
    return [];
  }

  /** The default slicer (by defaultSlicerId, else the first), or null if none. */
  function defaultSlicer(settings) {
    const list = listSlicers(settings);
    if (!list.length) return null;
    const id = settings && settings.defaultSlicerId;
    return list.find((x) => x.id === id) || list[0];
  }

  /** A configured slicer by id, or null. */
  function getSlicer(settings, id) {
    return listSlicers(settings).find((x) => x.id === id) || null;
  }

  // A configured slicer path (and its args template) is untrusted: settings.slicers[]
  // can arrive via a restored/synced snapshot, so a poisoned entry must never become
  // arbitrary code execution when the user clicks Slice / Test / Open-in-slicer. spawn
  // runs shell:false, but that only stops metacharacter injection into a shell — it does
  // nothing about the binary itself. A DENYLIST of interpreter names ("bash", "python", …)
  // cannot be complete: find, awk, gawk, xargs, gdb, make, tclsh, lua, busybox, git, expect
  // and dozens of other stock binaries each run an arbitrary command from their own args,
  // and none of them is a shell. GTFOBins is the full catalogue and it does not fit in a Set.
  //
  // So gate on a POSITIVE allowlist instead. The executable's name must look like a slicer,
  // matching the same family tokens used to auto-detect installed slicers (main.js
  // SLICER_APP_RE / lib slicerDisplayName). Every real slicer — PrusaSlicer, OrcaSlicer,
  // BambuStudio, UltiMaker-Cura, SuperSlicer, Slic3r, QIDIStudio, CHITUBOX, and the vendor
  // Orca forks — carries one of these tokens by construction; a living-off-the-land binary
  // does not. An attacker who could plant a file literally named "orca-slicer" on the
  // victim's disk already has code execution by other means, so this grants nothing new.
  const SLICER_NAME_RE = /(slic|orca|snapmaker|bambu|prusa|cura|creality|chitubox|lychee|flashprint|ideamaker|simplify|qidi|elegoo|anycubic|anker|eufymake|photon|satellite|voxeldance|icesl|kisslicer|sovol)/i;

  /**
   * True when `p` is allowed to be launched as a slicer executable.
   * Positive allowlist by name — see the note above. Returns false for anything
   * that does not look like a slicer, which is the safe default for an untrusted path.
   */
  function isAllowedSlicerBinary(p) {
    const base = String(p || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
    // Strip platform launcher extensions so "OrcaSlicer.AppImage" / "PrusaSlicer.exe" match.
    const stem = base.replace(/\.(exe|app|appimage|bat|cmd|com|scr|ps1)$/i, '');
    if (!stem) return false;
    return SLICER_NAME_RE.test(stem);
  }

  /**
   * The argument template, split into an argv the way a shell would — and then
   * the placeholders filled in.
   *
   * ── WHY THE ORDER MATTERS, AND WHY THIS IS HERE ───────────────────────────
   *
   * `settings.slicers[].args` is untrusted: it arrives in a restored backup or
   * a cloud sync, like the path beside it that `isAllowedSlicerBinary` already
   * guards. `spawn` runs with `shell:false`, so metacharacters cannot reach a
   * shell — but the SPLIT still decides what becomes a separate argument.
   *
   * Substitution happens AFTER the split, never before. A model path with a
   * space in it — `~/My Models/dragon.stl`, which is most shops — would
   * otherwise be torn into two arguments by the tokenizer, and a path chosen
   * to contain a quote could close one and open another. Filling a placeholder
   * inside an already-final argument cannot add arguments at all.
   *
   * It lived in `main.js` with no test and no second reader. The Mac app needs
   * the same split to run the same slicer, and a Swift copy of a security
   * decision is the divergence this whole `lib` exists to prevent.
   */
  const DEFAULT_SLICE_ARGS = '--export-gcode -o {output} {model}';

  /*
   * ── THE DEFAULT DEPENDS ON THE SLICER ─────────────────────────────────────
   *
   * `--export-gcode -o` is PrusaSlicer's CLI. The Orca/Bambu C++ forks — OrcaSlicer,
   * Bambu Studio, Snapmaker Orca, QIDIStudio, Elegoo Slicer, Creality Print… — have
   * no such option: they print their usage and "setup params error" and write
   * nothing. Every slicer Settings auto-detects is saved with an EMPTY template, so
   * a shop whose slicer was found for them got PrusaSlicer's arguments and a quote
   * that could never slice (reported on 3.11.4, macOS, from a .3mf).
   *
   * The forks slice a project with `--slice 0` (every plate) into `--outputdir`,
   * writing plate_N.gcode; the caller already picks up any .gcode in {outdir}.
   * A template the shop typed is always used as typed — except the PrusaSlicer
   * default itself, which can only ever fail on a fork.
   */
  // `--allow-newer-file`: a project saved by a newer slicer of the family
  // (BambuStudio 2.8 → Snapmaker Orca's 01.10 CLI) is otherwise refused at
  // the version check, 'File Version 2.8.2.61 not supported' (Turki's U1
  // test, Nov 29). The GUI opens such files; the CLI needs to be told.
  const ORCA_SLICE_ARGS = '--allow-newer-file --slice 0 --outputdir {outdir} {model}';
  // Cura builds carry a vendor token ("ELEGOO Cura") but are not Orca forks.
  const ORCA_FAMILY_RE = /(orca|bambu|snapmaker|qidi|elegoo|creality|anycubic|anker|eufymake|sovol)/i;

  /** 'orca' for an Orca/Bambu fork, 'prusa' for PrusaSlicer and its kin, else 'other'. */
  function slicerFamily(p) {
    const base = String(p || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
    const stem = base.replace(/\.(exe|app|appimage)$/i, '');
    if (/cura/i.test(stem)) return 'other';
    if (ORCA_FAMILY_RE.test(stem)) return 'orca';
    if (/(prusa|superslicer|slic3r)/i.test(stem)) return 'prusa';
    return 'other';
  }

  /** The template to run when the shop gave none, for this slicer. */
  function defaultSliceArgs(slicerPath) {
    return slicerFamily(slicerPath) === 'orca' ? ORCA_SLICE_ARGS : DEFAULT_SLICE_ARGS;
  }

  function tokenizeSliceArgs(template) {
    const out = []; let cur = ''; let q = null; let has = false;
    for (const ch of String(template || '')) {
      if (q) { if (ch === q) q = null; else { cur += ch; has = true; } }
      else if (ch === '"' || ch === "'") { q = ch; has = true; }
      else if (/\s/.test(ch)) { if (has) { out.push(cur); cur = ''; has = false; } }
      else { cur += ch; has = true; }
    }
    if (has) out.push(cur);
    return out;
  }

  /** True when the template that will run is the one Khayt chose, not the shop's own. */
  function usesDefaultArgs(template, slicerPath) {
    const t = String(template || '').trim();
    return !t || (t === DEFAULT_SLICE_ARGS && defaultSliceArgs(slicerPath) !== DEFAULT_SLICE_ARGS);
  }

  /**
   * The finished argv: split first, then fill in. `paths.slicer` (the executable)
   * picks the default template when there is none — see defaultSliceArgs.
   *
   * `paths.presets` ({ settings: [machine.json, process.json], filaments: [filament.json] })
   * is what an Orca fork needs to slice a model that carries no settings of its own
   * (lib/slicer-presets.js). It is added only to the template Khayt chose: a shop that
   * wrote its own arguments already says which presets to load.
   */
  function sliceArgv(template, paths) {
    const p = paths || {};
    const own = !usesDefaultArgs(template, p.slicer);
    const chosen = own ? template : defaultSliceArgs(p.slicer);
    const model = p.model == null ? '' : String(p.model);
    const output = p.output == null ? '' : String(p.output);
    const outdir = p.outdir == null ? '' : String(p.outdir);
    const argv = tokenizeSliceArgs(chosen)
      .map((a) => a.replace(/\{model\}/g, model)
                   .replace(/\{output\}/g, output)
                   .replace(/\{outdir\}/g, outdir));
    const pre = p.presets || {};
    const files = (x) => (Array.isArray(x) ? x.filter((f) => typeof f === 'string' && f && f.indexOf(';') < 0) : []);
    const settings = files(pre.settings);
    const filaments = files(pre.filaments);
    if (own || slicerFamily(p.slicer) !== 'orca' || !settings.length) return argv;
    const head = ['--load-settings', settings.join(';')];
    if (filaments.length) head.push('--load-filaments', filaments.join(';'));
    return head.concat(argv);
  }

  /**
   * The line worth showing when a slice wrote nothing. The tail of stderr was all
   * the shop saw, and for an Orca fork that is the usage text ending in "setup
   * params error", or empty, while the reason sits in stdout as an `[error]` log
   * line. Prefer the last such line; then a line that names the problem; then the
   * raw tail, as before.
   */
  /**
   * The same reason, in a shape a translated screen can say: Khayt's own
   * sentence as a catalogue key and its parameters (`{ key, params }`, the
   * English in `text` too), or the slicer's own line as `{ text }` alone —
   * that is the slicer's language, not ours, and translating it would be a
   * guess. The keys are in every locale (`renderer/locales/*.js`).
   */
  function sliceFailure(result) {
    const r = result || {};
    // Killed by a signal (Node reports code null + signal), or 128+n through a wrapper. Seen
    // for real: Snapmaker Orca's command line segfaults on any U1 slice handed presets, its own
    // bundled ones included. Say so — "exit 139" reads as Khayt's fault.
    if (r.signal || r.code === 134 || r.code === 139) {
      const why = String(r.signal || 'exit ' + r.code);
      return { key: 'slicer.crashed', params: { why },
               text: `The slicer crashed (${why}). Try another slicer, or slice the file in the slicer itself.` };
    }
    return { text: slicerOwnReason(r) };
  }

  function sliceFailureReason(result) {
    return sliceFailure(result).text;
  }

  /** The slicer's own line: the last `[error]`, then a line naming the problem, then the tail. */
  function slicerOwnReason(r) {
    const text = String(r.stderr || '') + '\n' + String(r.stdout || '');
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const clean = (l) => l.replace(/^\[[^\]]*\]\s*(\[[^\]]*\]\s*)*/, '').replace(/^\[error\]\s*/i, '').trim();
    const tagged = lines.filter((l) => /\[error\]/i.test(l) && !/^run found error/i.test(clean(l)));
    if (tagged.length) return clean(tagged[tagged.length - 1]).slice(0, 300);
    const named = lines.filter((l) => /(error|invalid|not supported|cannot|can't|failed)/i.test(l) && !/^run found error/i.test(l));
    if (named.length) return named[named.length - 1].slice(0, 300);
    return String(r.stderr || r.stdout || `exit ${r.code}`).trim().slice(-300) || `exit ${r.code}`;
  }

  const api = { sliceFailureReason, sliceFailure, usesDefaultArgs, listSlicers, defaultSlicer, getSlicer, slicerDisplayName, isAllowedSlicerBinary,
                tokenizeSliceArgs, sliceArgv, DEFAULT_SLICE_ARGS, ORCA_SLICE_ARGS, slicerFamily, defaultSliceArgs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytSlicers = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
