/**
 * Which loaded head each filament of a slice prints from (P0, Nov 29 2026).
 *
 * Turki's U1 was sent a G-code for ONE filament on T0 while head 1 was empty
 * and heads 2 and 3 held black and brown PLA: it paused at 0.1% on "e0
 * filament runout". The slice put its filament on the first tool because
 * nothing asked what the printer had loaded.
 *
 * Here:
 *   fromU1(printTaskConfig, sensors)  the U1's loaded heads, run-out ones marked
 *   projectFilaments(config)          a 3MF project's filaments: type, colour, preset
 *   usedFilaments(modelSettingsXml)   which of them the plate prints with
 *   mapToHeads(filaments, loaded)     filament → head, or why not
 *   remapExtruders(xml, assign)       the project's objects moved onto those heads
 *   slots(assign, count)              per head, which filament it carries
 *   verdict(map, ctx) / say(...)      whether the send may go, and why not in words
 *   check(filaments, loaded, opts)    the three above as ONE question (both apps)
 *   forSlice(input)                   what a slice Khayt writes the settings for needs
 *
 * Heads and filament indexes are numbered from 0 (T0 is head 0, which the
 * U1's screen calls head 1). A 3MF numbers extruders from 1.
 *
 * Pure; shared by the desktop (main.js) and the Mac (KhaytEngine).
 * The search is the Electron lane's draft (Nov 29), kept as written.
 */
(function (global) {
  'use strict';

  const LC = () => (typeof require === 'function' ? require('./loaded-colours') : global.KhaytLoadedColours);
  const KC = () => (typeof require === 'function' ? require('./color-mix') : global.KhaytColor);

  function round1(n) { return Math.round(n * 10) / 10; }

  /**
   * A U1's loaded heads from two Moonraker status objects: `print_task_config`
   * (what each head holds) and the motion sensors (`filament_motion_sensor
   * e0_filament` …, `filament_detected`). A head the sensor says is empty is
   * marked `runout` and is never used, whatever the config remembers: the
   * config keeps the last spool's colour after it runs out.
   *
   * @param {object} printTaskConfig
   * @param {Object<string, {filament_detected?: boolean}>} [sensors] status objects by name
   * @returns {Array<{slot:number, hex:string, material:string, runout?:boolean}>}
   */
  function fromU1(printTaskConfig, sensors) {
    const loaded = LC().fromPrintTaskConfig(printTaskConfig);
    const out = {};
    for (const [name, s] of Object.entries(sensors && typeof sensors === 'object' ? sensors : {})) {
      // Only the two Klipper sensor kinds (lib/filament-sensors.js: not
      // Snapmaker's entangle detector, not the RFID reader), and only one
      // switched ON: a disabled sensor still publishes a meaningless reading.
      if (!/^filament_(motion|switch)_sensor\s/.test(name)) continue;
      const m = /\be(\d+)/.exec(name);
      if (m && s && typeof s === 'object' && s.enabled !== false && s.filament_detected === false) out[Number(m[1])] = true;
    }
    return loaded.map((h) => (out[h.slot] ? Object.assign({}, h, { runout: true }) : h));
  }

  /** A project's filaments, from its parsed `Metadata/project_settings.config`. */
  function projectFilaments(config) {
    const c = config && typeof config === 'object' ? config : {};
    const list = (k) => (Array.isArray(c[k]) ? c[k] : (c[k] == null ? [] : [c[k]]));
    const types = list('filament_type'), colours = list('filament_colour'), names = list('filament_settings_id');
    const n = Math.max(types.length, colours.length, names.length);
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push({ index: i, type: String(types[i] || ''), colour: String(colours[i] || ''), preset: String(names[i] || '') });
    }
    return out;
  }

  /**
   * Which filaments (0-based) the plate prints with: every object's and part's
   * `extruder` in `Metadata/model_settings.config`; filament 0 when none says.
   */
  function usedFilaments(modelSettingsXml) {
    const used = new Set();
    const re = /key="extruder"\s+value="(\d+)"/g;
    let m;
    while ((m = re.exec(String(modelSettingsXml || ''))) !== null) {
      const n = Number(m[1]);
      if (n >= 1) used.add(n - 1);
    }
    if (!used.size) used.add(0);
    return Array.from(used).sort((a, b) => a - b);
  }

  /**
   * Every filament of the slice gets its OWN loaded head:
   *   - never an empty head, nor one whose sensor reports a run-out;
   *   - never a head of another material family (PLA is not PETG) when both
   *     are known; PLA and "PLA SnapSpeed" are one family;
   *   - the assignment that places the MOST filaments wins, then the smallest
   *     total colour distance (CIEDE2000), then the fewest filaments moved off
   *     their own head number.
   * 'no-head' (every head of its family taken) and 'no-type' (none of its
   * family loaded) stop the send; 'colour-far' is placed and flagged.
   *
   * @param {Array<{index:number, type?:string, colour?:string}>} filaments
   * @param {Array<{slot:number, hex?:string, material?:string, runout?:boolean}>} loaded
   * @param {{ tolerance?: number }} [opts]
   * @returns {{ ok: boolean,
   *             assign: Array<{index:number, head:number, deltaE:number|null}>,
   *             problems: Array<{index:number, code:'no-head'|'no-type'|'colour-far', head?:number, deltaE?:number}> }}
   */
  function mapToHeads(filaments, loaded, opts) {
    const L = LC();
    const tolerance = (opts && isFinite(opts.tolerance)) ? Number(opts.tolerance) : L.DEFAULT_TOLERANCE;
    const matOf = (m) => L.kind(m) || String(m || '').trim().toUpperCase();
    const hexOf = (v) => { const h = L.normalizeLoaded([{ hex: v }])[0]; return h ? h.hex : null; };
    const fils = (Array.isArray(filaments) ? filaments : [])
      .filter((f) => f && Number.isInteger(f.index) && f.index >= 0)
      .map((f) => ({ index: f.index, fam: matOf(f.type), hex: hexOf(f.colour) }));
    const live = (Array.isArray(loaded) ? loaded : []).filter((h) => h && h.runout !== true);
    const heads = L.normalizeLoaded(live).map((h) => ({ head: h.slot, fam: matOf(h.material), hex: h.hex }));
    // Nothing stated on one side is no reason to refuse; two different names are.
    const cost = (f, h) => {
      if (f.fam && h.fam && f.fam !== h.fam) return null;
      if (f.hex && h.hex) return KC().deltaE(f.hex, h.hex);
      return 0;
    };
    const n = fils.length;
    let best = null;
    const consider = (picks) => {
      let placed = 0, dist = 0, moved = 0;
      picks.forEach((h, i) => {
        if (h === null) return;
        placed += 1; dist += cost(fils[i], heads[h]); if (heads[h].head !== fils[i].index) moved += 1;
      });
      const score = [placed, -dist, -moved];
      if (!best || score[0] > best.score[0] || (score[0] === best.score[0] && (score[1] > best.score[1] + 1e-9
          || (Math.abs(score[1] - best.score[1]) <= 1e-9 && score[2] > best.score[2])))) {
        best = { score, picks: picks.slice() };
      }
    };
    // Exhaustive: a printer has a handful of heads (a U1 four, an H2D two).
    // Past eight filaments, greedy.
    if (n <= 8 && heads.length <= 16) {
      const picks = new Array(n).fill(null);
      const used = new Array(heads.length).fill(false);
      const walk = (i) => {
        if (i === n) { consider(picks); return; }
        for (let h = 0; h < heads.length; h++) {
          if (used[h] || cost(fils[i], heads[h]) === null) continue;
          used[h] = true; picks[i] = h; walk(i + 1); used[h] = false;
        }
        picks[i] = null; walk(i + 1);
      };
      walk(0);
    } else {
      const used = new Set();
      consider(fils.map((f) => {
        let pick = null, d = Infinity;
        heads.forEach((h, j) => { const c = cost(f, h); if (!used.has(j) && c !== null && c < d) { d = c; pick = j; } });
        if (pick !== null) used.add(pick);
        return pick;
      }));
    }
    const assign = [], problems = [];
    fils.forEach((f, i) => {
      const j = best ? best.picks[i] : null;
      if (j === null || j === undefined) {
        problems.push({ index: f.index, code: heads.some((h) => cost(f, h) !== null) ? 'no-head' : 'no-type' });
        return;
      }
      const d = f.hex && heads[j].hex ? round1(KC().deltaE(f.hex, heads[j].hex)) : null;
      assign.push({ index: f.index, head: heads[j].head, deltaE: d });
      if (d !== null && d > tolerance) problems.push({ index: f.index, code: 'colour-far', head: heads[j].head, deltaE: d });
    });
    return { ok: !problems.some((p) => p.code === 'no-head' || p.code === 'no-type'), assign, problems };
  }

  /**
   * The project's objects and parts moved onto their heads: each `extruder`
   * value in `Metadata/model_settings.config` (1-based) rewritten by `assign`.
   * A painted model keeps its filament numbers inside its triangles, which
   * this does not rewrite, so a painted model is refused unless nothing moves.
   *
   * @returns {{ ok:true, xml:string } | { ok:false, code:'painted' }}
   */
  function remapExtruders(modelSettingsXml, assign, opts) {
    const to = {};
    for (const a of Array.isArray(assign) ? assign : []) to[a.index] = a.head;
    const moves = Object.keys(to).some((i) => Number(i) !== to[i]);
    if (moves && opts && opts.painted) return { ok: false, code: 'painted' };
    const xml = String(modelSettingsXml || '').replace(/(key="extruder"\s+value=")(\d+)(")/g, (all, a, n, b) => {
      const head = to[Number(n) - 1];
      return head === undefined ? all : a + String(head + 1) + b;
    });
    return { ok: true, xml };
  }

  /**
   * Per head, which project filament it carries (or null): the filament list a
   * project for this printer is written with. `count` is the printer's head
   * count; never fewer than the highest head used.
   */
  function slots(assign, count) {
    const list = Array.isArray(assign) ? assign : [];
    const n = Math.max(Number.isInteger(count) ? count : 0, ...list.map((a) => a.head + 1), 1);
    const out = new Array(n).fill(null);
    for (const a of list) out[a.head] = a.index;
    return out;
  }

  /**
   * Whether the send may go, and if not, what to say (P0; Turki, Nov 29: a
   * colour that is far from what is loaded STOPS the send — no warn-and-send;
   * the choice sheet will let him pick a substitute on purpose).
   *
   * Every problem stops it: no-type, no-head and colour-far alike, and a
   * printer that reported no heads at all (`loaded` empty), since a send then
   * goes to T0 blind, which is the bug this module exists for.
   *
   * @param {object} map        mapToHeads' answer (or null when not asked)
   * @param {object} ctx        { filaments, loaded, painted? } — what was mapped
   * @returns {{ ok:true } | { ok:false, key:string, wanted:object[], heads:object[] }}
   *   `wanted`: [{colour, material}] the job needs and cannot have;
   *   `heads`:  [{colour, material, head}] what the printer holds (head from 1).
   */
  function verdict(map, ctx) {
    const c = ctx || {};
    const live = (Array.isArray(c.loaded) ? c.loaded : []).filter((h) => h && h.runout !== true && h.hex);
    const heads = live.map((h) => ({ colour: h.hex, material: h.material || '', head: h.slot + 1 }));
    if (!live.length) return { ok: false, key: 'slicer.head_unknown', wanted: [], heads };
    if (c.painted) return { ok: false, key: 'slicer.head_painted', wanted: [], heads };
    const problems = map && Array.isArray(map.problems) ? map.problems : [];
    if (!problems.length && map && map.ok) return { ok: true };
    const byIndex = {};
    for (const f of Array.isArray(c.filaments) ? c.filaments : []) byIndex[f.index] = f;
    const wanted = problems.map((p) => byIndex[p.index]).filter(Boolean)
      .map((f) => Object.assign({ colour: f.colour || '', material: LC().kind(f.type) || f.type || '' }, f.assumed ? { n: f.index + 1 } : {}));
    const code = problems.some((p) => p.code === 'no-type') ? 'no-type'
      : problems.some((p) => p.code === 'no-head') ? 'no-head' : 'colour-far';
    return { ok: false, key: 'slicer.head_' + code.replace('-', '_'), wanted, heads };
  }

  /**
   * The verdict as one sentence, through the app's own translator
   * `t(key, params)`: both apps word it the same way. Colours are named
   * (`lib/colour-name.js`), never a hex.
   */
  function say(v, t, lang, printer) {
    if (!v || v.ok) return '';
    const CN = typeof require === 'function' ? require('./colour-name') : global.KhaytColourName;
    const sep = lang === 'ar' ? '، ' : (lang === 'zh' || lang === 'ja') ? '、' : ', ';
    const spool = (s) => {
      const colour = (CN && s.colour && CN.colourName(s.colour, lang)) || '';
      // Nobody named its material: called by its number, never by a guess.
      return colour ? t('slicer.head_spool', { colour, material: s.material || '' }).trim() : (s.material || (s.n ? t('scs.filament_n', { n: s.n }) : ''));
    };
    const wanted = v.wanted.map(spool).filter(Boolean).join(sep);
    const heads = v.heads.map((h) => t('slicer.head_in', { spool: spool(h), n: h.head })).join(sep);
    return t(v.key, { printer: printer || '', wanted, heads });
  }

  /**
   * The whole question before a slice for a printer with heads, as both apps
   * ask it (it was inline in the Mac's KhaytEngine.headCheck): which head each
   * filament goes to, whether the send may go, and the verdict to word.
   *
   *   - No live head (every one empty, run out, or none reported): not mapped,
   *     and the verdict is 'slicer.head_unknown'.
   *   - A painted model is refused only when it would have to MOVE: one whose
   *     filaments all stay on their own heads prints as painted.
   *
   * @param {Array} filaments  projectFilaments' entries the plate uses
   * @param {Array} loaded     the printer's heads (fromU1 / status.loaded)
   * @param {{ painted?: boolean, tolerance?: number }} [opts]
   * @returns {{ ok:boolean, verdict:object, map:object|null }}
   */
  function check(filaments, loaded, opts) {
    const o = opts || {};
    const l = Array.isArray(loaded) ? loaded : [];
    const live = l.filter((h) => h && h.runout !== true);
    const map = live.length ? mapToHeads(filaments, l, o.tolerance !== undefined ? { tolerance: o.tolerance } : undefined) : null;
    const moves = !!(map && map.assign.some((a) => a.index !== a.head));
    const v = verdict(map, { filaments, loaded: l, painted: !!o.painted && moves });
    return { ok: !!v.ok, verdict: v, map };
  }

  /**
   * What a slice needs when KHAYT writes its settings ('add-config',
   * 'replace-config' or 'stl'; lib/slicer-project.js plan) for a printer with
   * heads: the Mac's SlicerRun.sliceInput, as one rule.
   *
   * The filaments: a foreign project's own (only those the plate uses); else
   * one per used extruder, of the job's material (nameless when none: never a guess), no colour.
   *
   * @param {{ plan:string, projectConfig?:object, settingsXml?:string|null,
   *           baseSettings:string, painted?:boolean,
   *           loaded:Array, count?:number, material?:string }} input
   *   `settingsXml` the 3MF's own model_settings.config (null when none);
   *   `baseSettings` the one to move: that, or one built for its objects.
   * @returns {null                                   not a slice this applies to
   *         | { ok:false, verdict }                   nothing is sliced
   *         | { ok:true, want:{filaments}, colours:string[], modelSettings:string, map }}
   */
  /**
   * What a printer that reports no heads is sliced with: another printer's project says it itself, else
   * the job does. [{ type, preset }] for choosePresets, or null when nobody says: Slice & print then asks,
   * and a quote goes by the slicer's own last choice and names it. A project with several materials cannot be one preset: its type names them all,
   * which no preset answers to.
   */
  function needWithoutHeads(input) {
    const i = input || {};
    if (i.plan === 'replace-config' && i.projectConfig) {
      const all = projectFilaments(i.projectConfig);
      const used = usedFilaments(i.settingsXml || '');
      const fils = i.painted ? all : all.filter((f) => used.indexOf(f.index) >= 0);
      const types = Array.from(new Set(fils.map((f) => f.type.trim()).filter(Boolean)));
      if (types.length) return [Object.assign({ type: types.join(' + '), preset: types.length === 1 ? fils[0].preset : '' }, hand(i.byHand, 0))];
    }
    const own = typeof i.material === 'string' ? i.material.trim() : '';
    return own ? [Object.assign({ type: own, preset: '' }, hand(i.byHand, 0))] : null;
  }
  /** The preset a person chose for this slot after a refusal ({ slot: name }, lib/slicer-presets.js handLists). */
  function hand(byHand, slot) {
    const name = byHand && typeof byHand === 'object' ? byHand[slot] : '';
    return name && typeof name === 'string' ? { byHand: name } : {};
  }
  /**
   * The filaments a slice prints with, as forSlice reads them: a foreign
   * project's own (only those the plate uses), else one per used extruder of
   * the job's material (nameless when none: never a guess), no colour. Then the job's saved
   * substitutes (`order.filamentSubstitutes`, "Use for this job too") stand
   * in as the filaments' own, so the next send maps them by themselves.
   */
  function filamentsFor(input) {
    const i = input || {};
    let filaments = [];
    if (i.plan === 'replace-config' && i.projectConfig) {
      const all = projectFilaments(i.projectConfig);
      const used = usedFilaments(i.settingsXml || '');
      filaments = all.filter((f) => used.indexOf(f.index) >= 0);
    }
    if (!filaments.length) {
      const used = i.settingsXml == null ? [0] : usedFilaments(i.settingsXml);
      filaments = used.map((n) => Object.assign({ index: n, type: i.material || '', colour: '', preset: '' }, i.material ? {} : { assumed: true }));
    }
    return applySubstitutes(filaments, i.substitutes);
  }

  /**
   * The heads nobody knows the material of: the job names none and the printer doesn't report it. A PLA
   * profile there would be a guess, and PETG or ABS prints badly with it, so nothing is sliced until a person
   * says it (Dev Hub, Dec 24 2026). A material named on the job, or reported for the head, is an answer.
   */
  function unsaid(filaments, assign, loaded) {
    return (Array.isArray(assign) ? assign : []).filter((a) => {
      const f = filaments.find((x) => x.index === a.index), h = (Array.isArray(loaded) ? loaded : []).find((x) => x && x.slot === a.head);
      return f && f.assumed && !f.substituted && !String((h && h.material) || '').trim();
    }).map((a) => a.head).sort((a, b) => a - b);
  }

  /**
   * `filaments` with the job's saved substitutes as their own. Each is
   * { index, from: { type, colour }, type, colour }: what it REPLACED, and
   * what stands in. It applies only while the filament at that index is still
   * the one it replaced: a re-exported project can reorder or drop filaments,
   * and an index alone would then put the old swap on a different filament,
   * silently. A stale one is ignored (the choice sheet, which opens on every
   * send, asks again).
   */
  function applySubstitutes(filaments, substitutes) {
    const subs = Array.isArray(substitutes) ? substitutes : [];
    const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
    return (Array.isArray(filaments) ? filaments : []).map((f) => {
      const s = subs.find((x) => x && x.index === f.index && x.from && typeof x.from === 'object'
        && same(x.from.type, f.type) && same(x.from.colour, f.colour));
      if (!s) return f;
      return Object.assign({}, f, { type: typeof s.type === 'string' && s.type ? s.type : f.type,
        colour: typeof s.colour === 'string' && s.colour ? s.colour : f.colour, preset: '', substituted: true,
        // What the FILE has, so a line that names the swap says both sides.
        original: { type: f.type, colour: f.colour } });
    });
  }

  /**
   * The CHOICE SHEET's starting point (Figma 143:151): the filaments, the
   * live heads, the head each is proposed for and, when the send would stop,
   * the verdict to say. Nothing is sliced.
   */
  function proposal(input) {
    const i = input || {};
    const filaments = filamentsFor(i);
    const loaded = Array.isArray(i.loaded) ? i.loaded : [];
    const c = check(filaments, loaded, { painted: !!i.painted });
    const live = loaded.filter((h) => h && h.runout !== true && h.hex);
    return { filaments, heads: live, assign: c.map ? c.map.assign : [], problems: c.map ? c.map.problems : [], ok: c.ok, verdict: c.verdict,
      unsaid: unsaid(filaments, c.map ? c.map.assign : [], loaded) };
  }

  /**
   * What a slice needs when KHAYT writes its settings ('add-config',
   * 'replace-config' or 'stl'; lib/slicer-project.js plan) for a printer with
   * heads: the Mac's SlicerRun.sliceInput, as one rule.
   *
   * `chosen` ({ filamentIndex: head }, optional): the shop's own choices on
   * the choice sheet for THIS send. A chosen head is taken whatever its
   * material or colour (Turki, Nov 30: a substitute may be any loaded head),
   * so a problem the shop answered does not stop the send; one it did not
   * still does. A chosen head must be live, and no head carries two
   * filaments. A substituted slot is sliced as the HEAD holds it: its
   * material's preset and its colour (PLA chosen onto a PETG head prints as
   * PETG). `substituted` lists them, for the send checks.
   *
   * @returns {null | { ok:false, verdict } | { ok:false, ask:'material', heads:number[] }
   *         | { ok:true, want, colours, modelSettings, map, substituted }}
   */
  function forSlice(input) {
    const i = input || {};
    if (['add-config', 'replace-config', 'stl'].indexOf(i.plan) < 0) return null;
    const filaments = filamentsFor(i);
    const loaded = Array.isArray(i.loaded) ? i.loaded : [];
    const painted = !!i.painted;
    const c = check(filaments, loaded, { painted });
    const chosen = i.chosen && typeof i.chosen === 'object' ? i.chosen : null;
    let assign;
    const substituted = [];
    if (!chosen) {
      if (!c.ok) return { ok: false, verdict: c.verdict };
      assign = c.map.assign;
    } else {
      const live = loaded.filter((h) => h && h.runout !== true && h.hex);
      const headOf = {};
      for (const a of (c.map ? c.map.assign : [])) headOf[a.index] = a.head;
      const answered = {};
      for (const k of Object.keys(chosen)) {
        const head = Number(chosen[k]);
        if (Number.isInteger(head)) { headOf[Number(k)] = head; answered[Number(k)] = true; }
      }
      // A problem the shop did not answer still stops the send, as it would have.
      const unanswered = (c.map ? c.map.problems : []).filter((p) => !answered[p.index]);
      if ((!c.map && !Object.keys(answered).length) || unanswered.length) return { ok: false, verdict: c.verdict };
      const taken = {};
      assign = [];
      for (const f of filaments) {
        const head = headOf[f.index];
        const h = live.find((x) => x.slot === head);
        if (!Number.isInteger(head) || !h || taken[head]) return { ok: false, verdict: c.verdict && !c.verdict.ok ? c.verdict : verdict(null, { filaments, loaded }) };
        taken[head] = true;
        assign.push({ index: f.index, head, deltaE: null });
        // A filament nobody named has nothing to be a substitute for.
        if (answered[f.index] && !f.assumed) substituted.push({ index: f.index, head, from: f.original || { type: f.type, colour: f.colour }, to: { material: h.material || '', colour: h.hex } });
      }
      const moves = assign.some((a) => a.index !== a.head);
      if (painted && moves) return { ok: false, verdict: verdict(c.map, { filaments, loaded, painted: true }) };
    }
    const nobody = unsaid(filaments, assign, loaded);
    if (nobody.length) return { ok: false, ask: 'material', heads: nobody };
    const per = slots(assign, Number.isInteger(i.count) ? i.count : 0);
    const byIndex = {};
    for (const f of filaments) byIndex[f.index] = f;
    const subAt = {};
    for (const s of substituted) subAt[s.head] = s;
    const want = { filaments: per.map((n, head) => {
      if (n === null || !byIndex[n]) return null;
      // A substitute is sliced as the head holds it: the loaded material's preset.
      if (subAt[head]) return Object.assign({ type: subAt[head].to.material || byIndex[n].type, preset: '' }, hand(i.byHand, head));
      // Nobody named it: it prints as what its head holds (unsaid, above, asked when the head doesn't say).
      const h = byIndex[n].type ? null : loaded.find((x) => x && x.slot === head);
      return Object.assign({ type: byIndex[n].type || (h && h.material) || '', preset: byIndex[n].preset }, hand(i.byHand, head));
    }) };
    // What each head is said to hold: the filament's own colour (a substitute:
    // the head's), or, for a model that names none, the colour loaded there.
    const colours = per.map((n, head) => {
      if (subAt[head]) return subAt[head].to.colour;
      const own = n !== null && byIndex[n] ? byIndex[n].colour : '';
      if (own) return own;
      const h = loaded.find((x) => x && x.slot === head);
      return (h && h.hex) || '#FFFFFF';
    });
    const moved = remapExtruders(i.baseSettings, assign, { painted });
    if (!moved.ok) return { ok: false, verdict: verdict(c.map, { filaments, loaded, painted: true }) };
    return { ok: true, want, colours, modelSettings: moved.xml, map: { ok: true, assign, problems: [] }, substituted };
  }

  /**
   * Whether a printer's slice must land on a loaded head: one with more than
   * one head, or one that says what it holds. A one-head printer that reports
   * nothing is sliced as before (the Mac's Shop.headTarget).
   * @returns {{ loaded:Array, count:number } | null}
   */
  function target(status) {
    const s = status && typeof status === 'object' ? status : {};
    const live = Array.isArray(s.loaded) ? s.loaded.filter((h) => h && Number.isInteger(h.slot)) : [];
    const count = Math.max(Number.isInteger(s.heads) ? s.heads : 0, ...live.map((h) => h.slot + 1), 0);
    if (!(count > 1 || live.length)) return null;
    return { loaded: live, count };
  }

  /**
   * What the printer says its heads hold, with a person's answer for the heads that say nothing
   * (`said`: { slot: material }). The printer's own word stands; a head it doesn't list is not made up.
   */
  function withSaid(loaded, said) {
    const s = said && typeof said === 'object' ? said : {};
    return (Array.isArray(loaded) ? loaded : []).map((h) => {
      const m = h && Object.prototype.hasOwnProperty.call(s, h.slot) ? s[h.slot] : '';
      return typeof m === 'string' && m.trim() && !String(h.material || '').trim() ? Object.assign({}, h, { material: m.trim() }) : h;
    });
  }

  /**
   * A person's answer for heads that say nothing, as it comes from the window, kept to its shape: { slot: material },
   * at most 32 heads numbered 0 to 63 (written in plain digits: "1e1" or " 2" is no head). `known(material)`: the material's name with its type (lib/filament-catalog.js
   * withMaterial), undefined for none. undefined when it is no answer at all.
   */
  function cleanSaid(said, known) {
    if (!said || typeof said !== 'object' || Array.isArray(said)) return undefined;
    const out = {};
    for (const k of Object.keys(said).slice(0, 32)) {
      const slot = /^\d+$/.test(k) ? Number(k) : 64, m = known(said[k]);
      if (slot < 64 && m) out[slot] = m;
    }
    return out;
  }

  const api = { fromU1, projectFilaments, usedFilaments, mapToHeads, remapExtruders, slots, verdict, say, check, forSlice, target, withSaid, cleanSaid, filamentsFor, unsaid, needWithoutHeads, applySubstitutes, proposal };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytHeadMap = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
