/**
 * The prints' pictures (D7 step 2, C2c): the Mac's `PrintPhotos` (LinkedSort.swift), for the
 * desktop's "Sort linked folders". After Apply, a print's group wears its best picture, a print of
 * one model wears it as the model's own photo, and a model with a picture of its very own name
 * wears that.
 *
 * This file decides, before a byte is read, what one pass fetches; the renderer fetches through
 * main (a checked read from this computer's own linked folders), and writes the book.
 *
 * Every print looked at is remembered — `settings.printLibrary.printPhotos`, a list of print
 * folder paths the Mac shares — and not looked at again, so a picture the shop took off stays off.
 * A print is remembered only once SETTLED: when its picture went on, or it already wears one; NOT
 * when its group has nobody filed in it yet, its pictures are all too big, or its model is not in
 * the book yet (tried again next pass, at no cost).
 *
 * Paths are absolute, as this computer writes them: the Mac's `URL.standardizedFileURL.path` on
 * the Mac and Linux, backslashes on Windows. A loose model in no print is remembered as
 * `<model path>#photo`, as on the Mac.
 *
 * Held to the Mac's own code: test/fixtures/print-photos-vectors.json.
 */
(function (global) {
  'use strict';

  const PS = typeof require === 'function' ? require('./print-sort.js') : global.KhaytPrintSort;
  const RG = typeof require === 'function' ? require('./linked-regroup.js') : global.KhaytLinkedRegroup;
  const { scalarCompare } = PS.text;

  const SETTINGS_KEY = 'printPhotos';
  /** A picture bigger than this is passed over (its size on disk, so nothing is read to find out). */
  const MAX_BYTES = 8 * 1024 * 1024;
  /** Pictures fetched in one pass at most: a drive of 300 prints fills in over a few sorts. */
  const PER_PASS = 40;

  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  /** Swift compares strings canonically: "é" one way is "é" the other. */
  const nfc = (s) => String(s).normalize('NFC');
  const nfcSet = (xs) => new Set([...(xs || [])].map(nfc));

  /** `rel` below the linked folder `root`, as an absolute path this computer writes. */
  function at(root, rel, platform) {
    if (platform === 'win') {
      let r = String(root).replace(/\//g, '\\');
      while (Array.from(r).length > 3 && r.endsWith('\\')) r = r.slice(0, -1);
      return (r.endsWith('\\') ? r : r + '\\') + String(rel).replace(/\//g, '\\');
    }
    const parts = [];
    for (const seg of (String(root) + '/' + String(rel)).split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') { if (parts.length) parts.pop(); continue; }
      parts.push(seg);
    }
    return '/' + parts.join('/');
  }

  /** A linked record's path as `at` writes one, so the two compare. */
  function standard(p, platform) {
    if (typeof p !== 'string' || p === '') return '';
    if (platform === 'win') {
      let w = p.replace(/\//g, '\\');
      while (Array.from(w).length > 3 && w.endsWith('\\')) w = w.slice(0, -1);
      return w;
    }
    return at('/', p, platform);
  }

  /** The prints looked at already. */
  function looked(settings) {
    const lib = isObj(settings) && isObj(settings.printLibrary) ? settings.printLibrary : null;
    const rows = lib && Array.isArray(lib[SETTINGS_KEY]) ? lib[SETTINGS_KEY] : [];
    return new Set(rows.filter((s) => typeof s === 'string'));
  }

  /** PrintPhotos.markLooked: `settings` with `paths` added, in order, once each. Not changed in place. */
  function markLooked(settings, paths) {
    const s = isObj(settings) ? settings : {};
    if (!Array.isArray(paths) || !paths.length) return s;
    const lib = isObj(s.printLibrary) ? Object.assign({}, s.printLibrary) : {};
    const have = Array.isArray(lib[SETTINGS_KEY]) ? lib[SETTINGS_KEY].slice() : [];
    const known = new Set(have.filter((x) => typeof x === 'string'));
    for (const p of paths) if (!known.has(p)) { have.push(p); known.add(p); }
    lib[SETTINGS_KEY] = have;
    return Object.assign({}, s, { printLibrary: lib });
  }

  /** The models of one print, by path below the linked folder, sorted (Plan.models(ofPrint:)). */
  function modelsOf(p, key) {
    return Object.keys(p.placed).filter((k) => p.placed[k].print === key).sort(scalarCompare);
  }

  /**
   * PrintPhotos.jobs: what a pass would look at, in order, at most `limit`.
   *   list  [{ root, platform, plan }] — the sheet's folders, `plan` from KhaytLinkedRegroup
   * → [{ print, group, candidates: [abs], modelPictures: { absModel: absImage }, only }]
   */
  function jobs(list, lookedAt, limit) {
    const max = limit == null ? PER_PASS : limit;
    const seen = nfcSet(lookedAt instanceof Set ? lookedAt : []);
    const out = [];
    for (const w of Array.isArray(list) ? list : []) {
      const p = w && w.plan;
      if (!p) continue;
      const abs = (rel) => at(w.root, rel, w.platform);
      for (const key of RG.prints(p)) {
        const print = abs(key);
        if (seen.has(nfc(print))) continue;
        const pics = RG.picturesOfPrint(p, key);
        const models = modelsOf(p, key);
        let own = {};
        if (p.loose[key]) {
          for (const m of Object.keys(p.looseOwn || {})) if (models.includes(m)) own[m] = p.looseOwn[m];
        } else {
          own = PS.modelPictures(p.tree, key, models);
        }
        // Nothing to put on: not a job, and not looked at — a picture that turns up later is found.
        if (!pics.length && !Object.keys(own).length) continue;
        const group = RG.groupOfPrint(p, key);
        const modelPictures = {};
        for (const m of Object.keys(own)) modelPictures[abs(m)] = abs(own[m]);
        const only = group === null && models.length ? abs(models[0]) : null;
        out.push({ print, group, candidates: pics.map(abs), modelPictures, only });
        if (out.length >= max) return out;
      }
      // A loose model in no print, with a picture certainly its own.
      const singles = p.looseSingles || {};
      for (const model of Object.keys(singles).sort(scalarCompare)) {
        const path = abs(model);
        const print = path + '#photo';
        const pics = Array.isArray(singles[model]) ? singles[model] : [];
        if (seen.has(nfc(print)) || !pics.length) continue;
        out.push({ print, group: null, candidates: pics.map(abs), modelPictures: {}, only: path });
        if (out.length >= max) return out;
      }
    }
    return out;
  }

  /** PrintPhotos.pick: the first candidate small enough to fetch. `size(abs)` → bytes, 0 when unknown. */
  function pick(candidates, size) {
    for (const c of candidates || []) {
      const s = Number(size(c)) || 0;
      if (s > 0 && s <= MAX_BYTES) return c;
    }
    return null;
  }

  /** Shop.isUnder, on group paths. */
  const G = () => (typeof require === 'function' ? require('./group-cover.js') : global.KhaytGroupCover);

  /**
   * PrintPhotos.pass: one print's share of a pass each, at most `limit` pictures over every print.
   *   covered    Set of groups that wear a picture already
   *   live       Set of groups records are filed in now
   *   photoless  Set of linked model paths whose record has no photo (and was not cleared by hand)
   *   indexed    Set of linked model paths the book has a record for
   *   pickOf     (candidates) → abs | null
   * → [{ print, group, groupPick, only, onlyPick, models: { absModel: absImage }, settled }]
   */
  function pass(jobList, covered, live, photoless, indexed, limit, pickOf) {
    const max = limit == null ? PER_PASS : limit;
    const liveList = [...(live || [])];
    const coveredN = nfcSet(covered), photolessN = nfcSet(photoless), indexedN = nfcSet(indexed);
    const isIn = (set, x) => set.has(nfc(x));
    const out = [];
    let fetched = 0;
    const planned = new Set();
    for (const job of jobList || []) {
      if (fetched >= max) break;
      const step = { print: job.print, group: null, groupPick: null, only: null, onlyPick: null, models: {}, settled: true };
      if (job.group !== null && job.group !== undefined && !isIn(coveredN, job.group)) {
        if (!liveList.some((g) => G().isUnder(g, job.group))) {
          step.settled = false;                                   // nobody filed there yet
        } else {
          const p = pickOf(job.candidates);
          if (p) { step.group = job.group; step.groupPick = p; fetched += 1; } else step.settled = false;
        }
      }
      if (job.only) {
        if (isIn(photolessN, job.only)) {
          const p = fetched < max ? pickOf(job.candidates) : null;
          if (p) { step.only = job.only; step.onlyPick = p; planned.add(nfc(job.only)); fetched += 1; } else step.settled = false;
        } else if (!isIn(indexedN, job.only)) {
          step.settled = false;                                   // not in the book yet
        }
      }
      for (const model of Object.keys(job.modelPictures || {}).sort(scalarCompare)) {
        if (!(isIn(photolessN, model) && !planned.has(nfc(model)) && fetched < max)) continue;
        const p = pickOf([job.modelPictures[model]]);
        if (!p) continue;
        step.models[model] = p;
        planned.add(nfc(model));
        fetched += 1;
      }
      if (step.settled || step.groupPick || step.onlyPick || Object.keys(step.models).length) out.push(step);
    }
    return out;
  }

  /** PrintPhotos.settled: the prints to remember, given the groups whose picture did not go on. */
  function settled(steps, notWorn) {
    const nw = nfcSet(notWorn);
    return (steps || []).filter((s) => s.settled && !(s.group !== null && s.group !== undefined && nw.has(nfc(s.group)))).map((s) => s.print);
  }

  const api = { SETTINGS_KEY, MAX_BYTES, PER_PASS, at, standard, looked, markLooked, modelsOf, jobs, pick, pass, settled };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytPrintPhotos = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
