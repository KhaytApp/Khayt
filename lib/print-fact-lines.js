'use strict';
/**
 * "How it prints": lib/print-facts.js's answer as label/value lines, the Mac's PrintFactLines
 * (KhaytCore/PrintFactLines.swift) in JavaScript, so the desktop's Edit print file dialog says
 * exactly what the Mac's inspector and Quick Look say. Figma 190:151.
 *
 * One line per thing the file actually said, in this order: printer, layer height, nozzle (or
 * "mixed nozzles", dimmed), materials (joined " · "), infill (or "varies by part", dimmed),
 * supports (its style, or ✓, or "none" dimmed), and the objects on the plate when more than one
 * (dimmed). A field the file did not say is left out; no field is ever estimated.
 *
 *   lines(facts, word, counting) → [{ key, label, value, dim }]
 *     word(key)            the window's words (the labels reuse the app's own keys)
 *     counting(n, key)     "4 objects" / "1 object" in the window's language
 *   number(v)              0.2, 0.15, 0.4: three decimals at most, trailing zeros dropped
 *
 * Pure; no DOM.
 */
(function (global) {
  /** The keys the lines use: the app's own labels, plus the section's own words. */
  const KEYS = {
    printer: 'conv.src_printer', layer: 'calc.layer_height', nozzle: 'conv.cp_nozzle',
    material: 'plib.material', supports: 'doc.supports', none: 'common.none',
    infill: 'plib.facts_infill', varies: 'plib.facts_varies', mixedNozzles: 'plib.facts_mixed_nozzles',
    onPlate: 'plib.facts_on_plate', objects: 'plib.facts_objects',
  };

  function number(v) {
    let s = Number(v).toFixed(3);
    while (s.includes('.') && s.endsWith('0')) s = s.slice(0, -1);
    if (s.endsWith('.')) s = s.slice(0, -1);
    return s;
  }

  /** Whether the file said anything at all (the Mac's PrintFacts.isEmpty). */
  function isEmpty(f) {
    return !f || (!f.printer && f.layerHeight == null && f.nozzle == null && !(f.materials && f.materials.length)
      && f.infill == null && !f.infillVaries && f.support == null && !(f.objects > 1));
  }

  function lines(facts, word, counting) {
    const f = facts;
    if (isEmpty(f)) return [];
    const w = typeof word === 'function' ? word : (k) => k;
    const out = [];
    const add = (key, label, value, dim) => out.push({ key, label, value: String(value), dim: !!dim });
    if (f.printer) add('printer', w(KEYS.printer), f.printer, false);
    if (f.layerHeight != null) add('layer', w(KEYS.layer), number(f.layerHeight), false);
    if (f.nozzle != null) add('nozzle', w(KEYS.nozzle), f.nozzleVaries ? w(KEYS.mixedNozzles) : number(f.nozzle), f.nozzleVaries);
    if (f.materials && f.materials.length) add('material', w(KEYS.material), f.materials.join(' · '), false);
    if (f.infillVaries) add('infill', w(KEYS.infill), w(KEYS.varies), true);
    else if (f.infill != null) add('infill', w(KEYS.infill), f.infill, false);
    if (f.support != null) add('supports', w(KEYS.supports), f.support ? (f.supportStyle || '✓') : w(KEYS.none), !f.support);
    if (f.objects > 1) add('objects', w(KEYS.onPlate), typeof counting === 'function' ? counting(f.objects, KEYS.objects) : f.objects + ' ' + w(KEYS.objects), true);
    return out;
  }

  const api = { lines, number, isEmpty, KEYS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytPrintFactLines = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
