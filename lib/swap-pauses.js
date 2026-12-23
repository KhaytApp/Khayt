'use strict';
/*
 * M600 swap-pause planning — a Node port of the bedready.io web reference (src/lib/swap-pauses.ts).
 *
 * When a file has more colours than physical toolheads, several source slots must share one head. Instead
 * of MERGING colours (losing them), we keep them all and insert M600 pause commands into the project's
 * `custom_gcode_per_layer.xml` so the user swaps the physical spool at the right height. Pauses are keyed
 * to absolute `top_z` (mm), which survives re-slicing in Snapmaker Orca.
 *
 * Algorithm mirrors the approach proven by thadius83/bambu-to-snapmaker-u1:
 *   1. ext→phys map (source slot 1-based → physical head 0-based).
 *   2. Walk colour-change layers in Z order, tracking the slot loaded on each head; a requested slot ≠
 *      loaded slot is a swap event.
 *   3. Greedily batch swaps that don't overlap in Z into one pause.
 *   4. Insert a pause layer one layer-height before each batch's first needed colour.
 */
(function (global) {
  const N_PHYSICAL = 4;

  /** Parse `<layer .../>` self-closing tags (attributes only) in document order. */
  function parseLayers(xml) {
    const out = [];
    for (const m of xml.matchAll(/<layer\b([^>]*?)\/?>/g)) {
      const attrs = {};
      for (const a of m[1].matchAll(/(\w+)\s*=\s*"([^"]*)"/g)) attrs[a[1]] = a[2];
      out.push({ attrs, raw: m[0] });
    }
    return out;
  }

  function layerXml(attrs) {
    const order = ['top_z', 'type', 'extruder', 'color', 'extra', 'gcode'];
    const keys = order.filter((k) => k in attrs).concat(Object.keys(attrs).filter((k) => order.indexOf(k) < 0));
    return `<layer ${keys.map((k) => `${k}="${attrs[k]}"`).join(' ')}/>`;
  }

  /** To a millionth: 7.999999999999999 is 8. */
  const mm6 = (z) => Math.round(z * 1e6) / 1e6;

  /** physical head → [source slots] for heads that hold more than one source slot. */
  function detectConflicts(remap) {
    const groups = new Map();
    for (const [src, phys] of remap) {
      if (phys < 0) continue;
      const arr = groups.get(phys) || [];
      arr.push(src);
      groups.set(phys, arr);
    }
    const conflicts = new Map();
    for (const [p, srcs] of groups) if (srcs.length > 1) conflicts.set(p, srcs.sort((a, b) => a - b));
    return conflicts;
  }

  /**
   * Insert batched M600 pauses into a custom_gcode_per_layer.xml string.
   * @param {string} xml source custom_gcode_per_layer.xml
   * @param {Map<number,number>} remap source slot (1-based) → physical head (0-based)
   * @param {string[]} colours source slot colours (0-based; colour of slot s is colours[s-1])
   * @param {string} pauseGcode the pause command to emit (e.g. "M600")
   * @param {number[]} [startSlots] source slots on their heads when the print starts; a head without one
   *   starts with the first slot it prints, so nobody is asked at layer 1 to load what is already there.
   *
   * A pause stands at the height of the change it serves, before it: the slicers stop at the start of a
   * layer, ahead of its tool changes (Snapmaker Orca 2.4.3 and OrcaSlicer 2.5.4, sliced Dec 23 2026). One
   * layer below, as it was, that layer printed in the new colour whenever the head was in use up to its swap.
   *
   * Bed Ready holds the same rule to the same test/fixtures/swap-plan-vectors.json: a change goes to both.
   * @returns {{ xml:string, instructions:object[] }}
   */
  function insertSwapPauses(xml, remap, colours, pauseGcode, startSlots, nHeads) {
    if (detectConflicts(remap).size === 0) return { xml, instructions: [] };
    const H = nHeads && nHeads > 0 ? nHeads : N_PHYSICAL; // 1 = single-extruder (swap at every change)

    const extToPhys = new Map();
    for (const [src, phys] of remap) if (phys >= 0) extToPhys.set(src, phys % H);

    // The slicers go by height, whatever the order in the file.
    const layers = parseLayers(xml).sort((a, b) => parseFloat(a.attrs.top_z) - parseFloat(b.attrs.top_z) || 0);
    if (layers.length === 0) return { xml, instructions: [] };

    // Of several changes at one height only the last one's colour prints: no spool is asked for the others.
    const lastAt = new Map(layers.filter((l) => l.attrs.type === '2').map((l) => [parseFloat(l.attrs.top_z), l]));
    const prints = (l) => l.attrs.type === '2' && lastAt.get(parseFloat(l.attrs.top_z)) === l;
    const loadedInit = new Map();
    for (const src of [...(startSlots || []), ...layers.filter(prints).map((l) => parseInt(l.attrs.extruder || '0', 10))]) {
      const h = extToPhys.get(src);
      if (h !== undefined && !loadedInit.has(h)) loadedInit.set(h, src);
    }

    const details = [];
    const loaded = new Map(loadedInit);
    const headLast = new Map();

    layers.forEach((layer, i) => {
      if (!prints(layer)) return;
      const ext = parseInt(layer.attrs.extruder != null ? layer.attrs.extruder : '0', 10);
      const phys = extToPhys.get(ext);
      if (phys === undefined) return;
      const cur = loaded.get(phys);
      if (cur !== ext) {
        details.push({
          firstNeeded: i,
          lastUse: headLast.get(phys) != null ? headLast.get(phys) : -1,
          phys,
          fromSlot: cur != null ? cur : ext,
          toSlot: ext,
          fromColour: cur && cur <= colours.length ? colours[cur - 1] : '',
          toColour: layer.attrs.color != null ? layer.attrs.color : '',
        });
        loaded.set(phys, ext);
      }
      headLast.set(phys, i);
    });

    if (details.length === 0) return { xml, instructions: [] };

    // Greedy batch: merge while max(lastUse) < min(firstNeeded) across the batch.
    const batches = [];
    let cur = [];
    for (const d of details) {
      if (cur.length === 0) { cur = [d]; continue; }
      const mx = Math.max(...cur.concat(d).map((s) => s.lastUse));
      const mn = Math.min(...cur.concat(d).map((s) => s.firstNeeded));
      if (mx < mn) cur.push(d);
      else { batches.push(cur); cur = [d]; }
    }
    batches.push(cur);

    const instructions = [];
    const inserts = [];
    for (const batch of batches) {
      const minFirst = Math.min(...batch.map((s) => s.firstNeeded));
      const pauseZ = `${mm6(parseFloat(layers[minFirst].attrs.top_z) || 0)}`;
      inserts.push({
        afterRaw: layers[minFirst].raw,
        pause: layerXml({ top_z: pauseZ, type: '1', extruder: '1', color: '', extra: '', gcode: pauseGcode }),
      });
      for (const s of batch) {
        instructions.push({
          z: parseFloat(pauseZ),
          toolhead: s.phys + 1,
          fromSlot: s.fromSlot,
          toSlot: s.toSlot,
          fromColour: s.fromColour,
          toColour: s.toColour,
          label: `T${s.phys + 1}: ${s.fromColour || '?'} → ${s.toColour || '?'} @ ${Math.round(parseFloat(pauseZ) * 100) / 100}mm`,
        });
      }
    }

    // Insert each pause immediately BEFORE its target layer tag in the XML.
    let outXml = xml;
    for (const ins of inserts) outXml = outXml.replace(ins.afterRaw, () => ins.pause + ins.afterRaw);
    return { xml: outXml, instructions };
  }

  /**
   * Plan manual filament swaps for a vertically colour-BANDED painted model (from detectColorBands).
   * A painted file has no `type="2"` colour-change layers, so we synthesise one per band boundary and
   * reuse insertSwapPauses' proven head-tracking + batching. Each distinct band colour is assigned a
   * physical head in order of first appearance (Z); the 5th+ colour reuses a head, which insertSwapPauses
   * turns into a manual swap at the right height.
   *
   * Each pause stands on the top of the first layer whose middle is in the new band: the slicers cut there.
   * @param {number} [layerHeight] mm
   * @param {number} [baseState] the unpainted filament
   * @param {number} [nHeads] 4 = the U1's; 1 = one extruder, a pause at every change
   * @param {{firstLayer?:number, span?:[number,number]|null, strays?:{state:number,z0:number,z1:number}[]}} [more]
   *   firstLayer mm; span: the lowest and highest layer when they are uneven, and then the pause stands half the
   *   lowest above the band's bottom, below any top it can have: never late, a layer early at most; strays: colour outside its bands
   * @returns {{ instructions:object[], headOf:Map<number,number>, customGcodeXml:string, wrong:string[] }}
   *   wrong: heights (mm) where stray colour needs a spool that is off its head
   */
  function buildBandSwapPlan(bands, colours, pauseGcode, layerHeight, baseState, nHeads, more) {
    const H = nHeads && nHeads > 0 ? nHeads : N_PHYSICAL;
    const { firstLayer, span, strays } = more || {};
    // Distinct colours in order of first appearance up the Z axis. The unpainted colour first, so that head 1
    // starts with it: but only if something prints in it. Else it would take a head from a colour that does
    // print, and the file would name its spool where the plan counts on another.
    const order = [];
    if (baseState != null && (!bands.length || bands.concat(strays || []).some((b) => b.state === baseState))) order.push(baseState);
    for (const b of bands) if (order.indexOf(b.state) < 0) order.push(b.state);
    if (baseState != null && order.indexOf(baseState) < 0) order.push(baseState);
    // First H colours get their own head; the (H+1)th+ reuses a head (round-robin) → a manual swap. With
    // H=1 (single extruder) EVERY colour change is a swap. Not globally optimal when a reused head's colour
    // returns higher up, but correct, and fine in the small-swap-count sweet spot this feature targets.
    const remap = new Map();
    order.forEach((s, i) => remap.set(s, i % H));

    const each = layerHeight && layerHeight > 0 ? layerHeight : 0.2, first = firstLayer && firstLayer > 0 ? firstLayer : each;
    const low = Math.min(each, span ? span[0] : each), high = Math.max(each, span ? span[1] : each);
    const topOf = (z) => (high - low > 1e-6
      ? z + low / 2
      : z <= first / 2 + 1e-4 ? first : first + Math.max(1, Math.ceil((z - first + each / 2) / each - 1e-4)) * each);
    const tags = bands
      .map((b) => `<layer top_z="${mm6(topOf(b.z0))}" type="2" extruder="${b.state}" color="${colours[b.state - 1] != null ? colours[b.state - 1] : ''}"/>`)
      .join('');
    const xml = `<custom_gcodes_per_layer><plate>${tags}</plate></custom_gcodes_per_layer>`;
    // The spools the converted file names; one extruder's file names none, so it starts with what prints first.
    const { instructions } = insertSwapPauses(xml, remap, colours, pauseGcode, H === 1 ? [] : order, H);

    // A painted band model already maps each colour to its head via the paint remap, so the only thing the
    // output needs from the custom-gcode file is a PAUSE at each manual-swap height (one per distinct Z,
    // even if two heads swap at once). Emit a standalone Orca custom_gcode_per_layer.xml with just those.
    const pauseZs = [...new Set(instructions.map((s) => s.z))].sort((a, b) => a - b);
    const pauseTags = pauseZs
      .map((z) => layerXml({ top_z: `${z}`, type: '1', extruder: '1', color: '', extra: '', gcode: pauseGcode }))
      .join('\n    ');
    const customGcodeXml =
      `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n  <plate>\n    <plate_info id="1"/>\n    ${pauseTags}\n  </plate>\n</custom_gcodes_per_layer>\n`;

    // Stray colour prints right as long as its spool is on the head then.
    const wrong = new Set();
    for (const { state, z0, z1 } of strays || []) {
      const head = remap.has(state) ? remap.get(state) : 0; // one without a band goes to the first head
      const mine = instructions.filter((s) => s.toolhead === head + 1);
      const on = [{ slot: mine.length ? mine[0].fromSlot : order.find((s) => remap.get(s) === head), z: 0 }]
        .concat(mine.map((s) => ({ slot: s.toSlot, z: s.z - each / 2 })));
      on.forEach((o, i) => {
        const from = Math.max(z0, o.z), to = Math.min(z1, on[i + 1] ? on[i + 1].z : Infinity);
        if (o.slot !== state && from <= to) wrong.add(Math.round(from * 100) / 100);
      });
    }
    return { instructions, headOf: remap, customGcodeXml, wrong: [...wrong].sort((a, b) => a - b).map(String) };
  }

  /** What a <layer> is, in the slicer's own numbers (CustomGCode::Type); older files say it in `gcode` alone. */
  function stopType(a) {
    if (a.type != null) return Number(a.type);
    return a.gcode === 'M600' ? 0 : a.gcode === 'M601' ? 1 : a.gcode === 'tool_change' ? 2 : 4;
  }

  /**
   * The file's own custom_gcode_per_layer.xml with the swap plan's pauses added, plate by plate, in
   * height order. The slicers put a stop on the layer whose top is nearest to its height; exactly halfway
   * (every swap, on a first layer half a layer taller) their rounding decides, so a stop there counts as
   * sharing either layer. They keep one stop per layer: Snapmaker Orca and OrcaSlicer the last in the file,
   * Bambu Studio 2.9.2 the first (sliced Dec 23 2026; ToolOrdering::assign_custom_gcodes). So on a layer
   * that gets a swap pause:
   *  - the maker's own pause and the swap are one stop, with the maker's message;
   *  - a colour change or typed G-code can't stay: the swap has to happen there.
   * A filament change at a height (type 2) is not a stop and never takes a layer's place.
   *
   * Bed Ready holds the same rule to the same test/fixtures/own-stops-vectors.json: a change goes to both.
   *
   * @param {string} planXml buildBandSwapPlan's file; its first plate's pauses go on every plate
   * @param {string|null} ownXml the project's own file, its filament numbers already the target's
   * @param {number[]} plates the plates the plan is for ([] = one plate)
   * @param {number} [layerHeight] mm
   * @param {number|null} [maxLayerHeight] mm, only when a stop of the file's own need not sit on a layer top
   *   (layerReach). Where the tops are is then the slicer's to work out, so a stop within one such layer of a
   *   swap, either side, counts as sharing its layer: that can name a stop that would have fitted, but never
   *   loses a swap unseen.
   *   Infinity: the heights can't be read; `close` is then left out, the host says so itself.
   * @returns {{ xml:string, kept:number, joined:string[], lost:string[], close?:string[], unplaced?:true }} heights
   *   in mm; `close`: swaps so near each other that the printer may stop once for them; `unplaced`: the file has
   *   stops in a block that names no plate, which no slicer reads, and they are left out
   */
  function mergeOwnStops(planXml, ownXml, plates, layerHeight, maxLayerHeight) {
    let unplaced = false;
    const blocksOf = (xml) => {
      const found = [...xml.matchAll(/<plate>([\s\S]*?)<\/plate>/g)].map((m) => m[1]);
      const out = new Map();
      // Without <plate> blocks it is all plate 1's; the slicer skips a block that names no plate.
      for (const b of found.length ? found : [xml]) {
        const id = found.length ? Number((/<plate_info\b[^>]*\bid=["'](\d+)["']/.exec(b) || [])[1]) : 1;
        if (!id) { unplaced = unplaced || /<layer\b/.test(b); continue; }
        const was = out.get(id) || { stops: [], mode: '' };
        for (const [tag] of b.matchAll(/<layer\b(?:"[^"]*"|'[^']*'|[^"'>])*>/g)) {
          const a = {};
          for (const m of tag.matchAll(/(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[m[1]] = m[2] != null ? m[2] : m[3].replace(/"/g, '&quot;');
          was.stops.push({ tag: tag.replace(/\s*\/?>$/, '/>'), z: Number(a.top_z), type: stopType(a),
            message: (a.type == null ? a.color : a.extra) || '' }); // the older files keep it in `color`
        }
        was.mode = (/<mode\b[^>]*>/.exec(b) || [was.mode])[0].replace(/\s*\/?>$/, '/>');
        out.set(id, was);
      }
      return out;
    };
    const own = ownXml ? blocksOf(ownXml) : new Map();
    const pauses = ([...blocksOf(planXml).values()][0] || { stops: [] }).stops;
    const ids = plates.length ? plates : [1];
    const half = (layerHeight > 0 ? layerHeight : 0.2) / 2 + 1e-4;
    const reach = maxLayerHeight > 0 ? maxLayerHeight + 1e-6 : 0;
    const mm = (z) => String(Math.round(z * 100) / 100);
    const heights = pauses.map((p) => p.z).sort((a, b) => a - b);
    const close = !Number.isFinite(reach) ? [] : [...new Set(heights.filter((z, i) => z - heights[i - 1] <= reach || heights[i + 1] - z <= reach).map(mm))];
    const near = { ...(reach && close.length ? { close } : {}), ...(unplaced ? { unplaced } : {}) };
    if (![...own.values()].some((b) => b.stops.length) && ids.length === 1 && ids[0] === 1) return { xml: planXml, kept: 0, joined: [], lost: [], ...near };
    const joined = new Set(), lost = new Set();
    let kept = 0;
    const text = [...new Set([...ids, ...own.keys()])].sort((a, b) => a - b).map((id) => {
      const mine = own.get(id) || { stops: [], mode: '' };
      const swaps = ids.includes(id) ? pauses.map((p) => ({ ...p, says: [] })) : [];
      // The swap whose layer a stop is on: the nearest one, the lower of two.
      const shares = (z) => {
        const far = (p) => Math.abs(p.z - z);
        return swaps.filter((p) => far(p) <= (reach || half)).sort((a, b) => (Math.abs(far(a) - far(b)) < 1e-6 ? a.z - b.z : far(a) - far(b)))[0];
      };
      const stay = [...mine.stops].sort((a, b) => a.z - b.z).filter((s) => {
        const swap = s.type === 2 ? null : shares(s.z);
        if (!swap) { kept++; return true; }
        if (s.type !== 1) { lost.add(mm(s.z)); return false; }
        joined.add(mm(s.z));
        // Another swap that may be on that swap's layer says it too: only one of them is left there.
        for (const p of swaps) {
          if (!s.message || (p !== swap && Math.abs(p.z - swap.z) > reach) || p.says.includes(s.message)) continue;
          p.says.push(s.message);
          p.tag = p.tag.replace(/\bextra="[^"]*"/, () => `extra="${p.says.join(' / ')}"`);
        }
        return false;
      });
      const lines = stay.concat(swaps).sort((a, b) => a.z - b.z).map((s) => s.tag);
      return `  <plate>\n    ${[`<plate_info id="${id}"/>`, ...lines, ...(mine.mode ? [mine.mode] : [])].join('\n    ')}\n  </plate>`;
    });
    const up = (set) => [...set].sort((a, b) => a - b);
    return {
      xml: `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n${text.join('\n')}\n</custom_gcodes_per_layer>\n`,
      kept, joined: up(joined), lost: up(lost), ...near,
    };
  }

  /**
   * The lowest and highest layer height (mm) a project gives apart from the print's own: in a layer height
   * profile, height ranges or an object's settings. undefined: none. null: it has some and they can't be read.
   * @param {Array<{name:string, text:string|null}>} files the project's members; text null = not held here
   */
  function ownLayerHeights(files) {
    const found = [];
    for (const { name, text } of files) {
      const base = String(name).split('/').pop().toLowerCase();
      const kind = base === 'model_settings.config' ? 1 : /layer_config_ranges\.xml$/.test(base) ? 2 : /layer_heights_profile\.txt$/.test(base) ? 3 : 0;
      if (!kind) continue;
      if (text == null) return null;
      if (kind === 1) {
        for (const [tag] of text.matchAll(/<metadata\b[^>]*\bkey=["']layer_height["'][^>]*>/g)) found.push(Number((/\bvalue=["']([^"']+)["']/.exec(tag) || [])[1] || NaN));
      } else if (kind === 2) {
        for (const m of text.matchAll(/<option\b[^>]*\bopt_key=["']layer_height["'][^>]*>([^<]*)/g)) found.push(m[1].trim() ? Number(m[1]) : NaN);
      } else {
        for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
          if (!line.trim() || /^layer_heights_profile_format_version=/.test(line)) continue;
          // height above the bed ; layer height there ; …
          const v = ((/^object_id=\d+\|(.*)$/.exec(line) || [])[1] || '').replace(/;\s*$/, '').split(';').map((x) => (x.trim() ? Number(x) : NaN));
          if (v.length % 2 || v.some(Number.isNaN)) return null;
          for (let i = 1; i < v.length; i += 2) found.push(v[i]);
        }
      }
    }
    if (!found.every((h) => h > 0 && Number.isFinite(h))) return null;
    return found.length ? [found.reduce((a, b) => Math.min(a, b)), found.reduce((a, b) => Math.max(a, b))] : undefined;
  }

  /**
   * mergeOwnStops' maxLayerHeight: the tallest layer that prints (mm, the first one too), or null when the
   * layers are all alike and the ones the file was made with, so that its stops sit on their tops.
   * @param {{layerHeight?:number, firstLayer?:number}} made @param {{layerHeight?:number, firstLayer?:number}} printed
   * @param {[number, number]|null|undefined} span ownLayerHeights
   */
  function layerReach(made, printed, span) {
    const differs = (a, b) => a !== b && !(a && b && Math.abs(a - b) < 1e-6);
    const each = printed.layerHeight != null ? printed.layerHeight : 0.2;
    if (!differs(made.layerHeight, printed.layerHeight) && !differs(made.firstLayer, printed.firstLayer) && !(span || []).some((h) => differs(h, each))) return null;
    return Math.max(each, printed.firstLayer || 0, span ? span[1] : 0);
  }

  const api = { detectConflicts, insertSwapPauses, buildBandSwapPlan, mergeOwnStops, ownLayerHeights, layerReach, N_PHYSICAL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof globalThis !== 'undefined') global.KhaytSwapPauses = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
