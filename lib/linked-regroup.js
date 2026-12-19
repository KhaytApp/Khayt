'use strict';
/**
 * One linked folder sorted (`plan`), and what that changes on the book's
 * records (`changes`, `apply`).
 *
 * The desktop's side of the Mac's `PrintSort.plan` (LinkedSort.swift) and
 * `LinkedRegroup` (LinkedOnline.swift), D7 step 2, Dec 2026. Held to the same
 * cases: `test/fixtures/linked-sort-vectors.json`.
 *
 * ── EVERY GROUP THE APP GAVE IS THE APP'S; EVERY OTHER IS THE SHOP'S ───────
 * A record moves only when its group is still one an app gave it: what the
 * first linked rule produced (`v1`), what the alpha.66 rule produced (`v2`),
 * or the `autoGroup` an app last wrote. Anything else the shop chose and it
 * stays. A model the shop took OUT of an app-given group stays out. A name
 * changes only when it is still the file's stem, an old rule's title, or the
 * `autoName` an app last wrote. The collection a model came from is ADDED to
 * its tags, in the spelling the book already uses.
 *
 * `autoGroup` / `autoName` are the marker both apps write and both read the
 * same way, so a group the Mac filed is the app's on the desktop and the
 * reverse (vectors: "marker" cases).
 *
 * The desktop's caller passes only records under THIS computer's confirmed
 * folders; a NAS record another computer made is left to that computer.
 *
 * Pure (`KhaytLinkedRegroup`): no fs, no clock.
 */
(function (global) {

  const req = typeof require === 'function';
  const PS = req ? require('./print-sort.js') : global.KhaytPrintSort;
  const LS = req ? require('./loose-sort.js') : global.KhaytLooseSort;
  const LF = req ? require('./linked-folders.js') : global.KhaytLinkedFolders;
  const TG = req ? require('./tags.js') : global.KhaytTags;
  const { scalarCompare, lastComponent } = PS.text;

  const has = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
  const str = (v) => (typeof v === 'string' ? v : null);

  /** `LibraryFile.normalise`: `String(raw).replace(/\s+/g, ' ').trim().slice(0, 60).trim()`. */
  const normalise = (raw) => (raw == null ? '' : String(raw).replace(/\s+/g, ' ').trim().slice(0, 60).trim());
  /** `LibraryFile.groupName`: the folder field when it is a string, else the group. */
  function groupName(folder, group) {
    const n = normalise(folder != null ? folder : group);
    return n ? n : null;
  }
  /**
   * Swift compares strings by canonical equivalence (`==`, dictionary keys,
   * `contains`): "Café" typed as one code point and as e + accent are one
   * string there. Every comparison below does the same, or the desktop adds a
   * tag the Mac sees as present, or renames a record to the name it has.
   */
  const nfc = (v) => String(v).normalize('NFC');
  const same = (a, b) => a === b || (typeof a === 'string' && typeof b === 'string' && nfc(a) === nfc(b));
  const tagKey = (v) => nfc(String(v == null ? '' : v).trim().toLowerCase());

  /** The key a print found among the loose models goes by: never a folder's. */
  const looseKey = (name) => '#loose/' + LS.identity(name);

  /** Folder prints' pictures to check: a pack media folder's near or shared names. */
  function folderSuggestions(t, roles, names) {
    const out = [];
    for (const key of Object.keys(roles)) {
      if (roles[key] !== 'print') continue;
      const name = has(names, key) ? names[key] : PS.cleanName((t[key] && t[key].name) || key);
      if (PS.pictures(t, key, roles, name).length) continue;
      for (const o of PS.mediaPictures(t, key, roles, name).offered) {
        out.push({ image: o.rel, target: { print: key }, reason: 'named', ticked: o.ticked });
      }
    }
    return out.sort((a, b) => scalarCompare(a.image, b.image));
  }

  /**
   * Sort one linked folder: the heuristic, with what the assistant said laid over it.
   *
   * @param {{ models: string[], images?: string[], births?: Object<string, number>,
   *   answers?: { roles?: Object<string,string>, names?: Object<string,string>, loose?: Object<string,string> } }} o
   *   paths RELATIVE to the linked folder, `/`-separated; births in seconds, top-level files.
   */
  function plan(o) {
    const models = (o && Array.isArray(o.models) ? o.models : []).filter((r) => typeof r === 'string' && r);
    const images = (o && Array.isArray(o.images) ? o.images : []).filter((r) => typeof r === 'string' && r);
    const births = (o && o.births) || {};
    const answers = (o && o.answers) || {};
    const t = PS.tree(models, images);
    const roles = PS.classify(t, answers.roles || {});
    const sorted = LS.sort(models.filter((r) => !r.includes('/')), images.filter((r) => !r.includes('/')),
      births, answers.loose || {});
    const loose = {};
    const printOf = {};
    const names = Object.assign({}, answers.names || {});
    for (const c of sorted.clusters) {
      const key = looseKey(c.name);
      if (loose[key]) {
        const had = loose[key];
        loose[key] = { name: had.name, members: had.members.concat(c.members),
          pictures: had.pictures.concat(c.pictures), byAssistant: had.byAssistant || c.byAssistant };
      } else {
        loose[key] = c;
      }
      names[key] = loose[key].name;
      for (const m of c.members) printOf[m] = key;
    }
    const placed = PS.placements(t, roles, models, names, printOf);
    const suggestions = sorted.suggestions.map((s) => (s.target.print !== undefined
      ? { image: s.image, target: { print: looseKey(s.target.print) }, reason: s.reason, ticked: s.ticked } : s))
      .concat(folderSuggestions(t, roles, answers.names || {}));
    return { models, images, births, tree: t, roles, names: answers.names || {}, placed, loose,
      looseSingles: sorted.singles, looseOwn: sorted.own, looseUnattached: sorted.unattached, suggestions };
  }

  /** The print keys that hold models (folder keys and `#loose/…`), sorted. */
  function prints(p) {
    const s = new Set();
    for (const k of Object.keys(p.placed)) if (p.placed[k].print !== null) s.add(p.placed[k].print);
    return [...s].sort(scalarCompare);
  }

  /** A print's name: the loose print's, the assistant's, or its folder's. */
  function nameOfPrint(p, key) {
    if (p.loose[key]) return p.loose[key].name;
    if (has(p.names, key)) return p.names[key];
    return PS.cleanName((p.tree[key] && p.tree[key].name) || key);
  }

  /** A print's pictures, best first, by path below the linked folder. */
  function picturesOfPrint(p, key) {
    if (p.loose[key]) return p.loose[key].pictures;
    return PS.pictures(p.tree, key, p.roles, nameOfPrint(p, key));
  }

  /** The group a print's models are filed under at its top level, or null for a print of one model. */
  function groupOfPrint(p, key) {
    for (const k of Object.keys(p.placed)) {
      const x = p.placed[k];
      if (x.print !== key) continue;
      return x.group === null ? null : x.group.split(PS.SEPARATOR)[0];
    }
    return null;
  }

  /** The name a file gets when its folder does not name it. */
  const stem = (rel) => lastComponent(rel).replace(/\.[^.]+$/u, '');

  /**
   * The changes one linked folder needs.
   *
   * @param {object[]} rows   the book's `printFiles`
   * @param {object} p        `plan(...)`
   * @param {{ root: string, platform: 'mac'|'win'|'linux' }} where  the linked folder, as this computer reads it
   * @returns {Array<{id, group, name: string|null, tag: string|null}>}
   */
  function changes(rows, p, where) {
    const list = Array.isArray(rows) ? rows : [];
    const root = where && where.root;
    const platform = (where && where.platform) || 'mac';
    if (typeof root !== 'string' || !p) return [];
    const fold = (r) => nfc(platform === 'win' ? r.toLowerCase() : r);
    const byRel = new Map(p.models.map((r) => [fold(r), r]));
    const rootName = lastComponent(String(root).replace(/[\\/]+$/, '').replace(/\\/g, '/'));
    const old = PS.oldPlacements(p.models, rootName);
    const spelled = new Map();
    for (const o of list) {
      if (!o || typeof o !== 'object') continue;
      for (const tg of TG.normaliseTags(o.tags)) if (!spelled.has(tagKey(tg))) spelled.set(tagKey(tg), tg);
    }
    const out = [];
    for (const o of list) {
      if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
      const id = str(o.id), path = str(o.externalPath);
      if (id === null || !path) continue;
      if (typeof o.archiveMember === 'string' && o.archiveMember !== '') continue;
      const relHere = LF.relativeIn(path, root, platform);
      if (relHere === null) continue;
      const rel = byRel.get(fold(relHere));
      if (rel === undefined) continue;
      const now = p.placed[rel];
      if (!now) continue;
      const current = groupName(str(o.folder), str(o.group)) || '';
      const older = [old.v1[rel] && old.v1[rel].group, old.v2[rel] && old.v2[rel].group].map(normalise);
      const fromOldRule = older.some((g) => same(g, current));
      const auto = str(o.autoGroup);
      const fromThisApp = auto !== null && same(normalise(auto), current);
      if (!fromOldRule && !fromThisApp) continue;                        // the shop's own
      if (current === '' && auto !== null && normalise(auto) !== '') continue; // ungrouped by hand
      const group = normalise(now.group);
      const s = stem(rel);
      const oldNames = [(old.v1[rel] && old.v1[rel].title) || s, (old.v2[rel] && old.v2[rel].title) || s, s];
      const newName = now.title != null ? now.title : s;
      const had = str(o.name);
      let name = null;
      if (had !== null && !same(had, newName) && (oldNames.some((n) => same(n, had)) || same(str(o.autoName), had))) {
        name = newName;
      }
      let tag = null;
      if (now.collection) {
        const tags = TG.normaliseTags(o.tags);
        if (!tags.some((x) => tagKey(x) === tagKey(now.collection))) {
          tag = spelled.get(tagKey(now.collection)) || now.collection;
        }
      }
      if (same(group, current) && name === null && tag === null) continue;
      out.push({ id, group, name, tag });
    }
    return out;
  }

  // ── The group entries the refile empties (`settings.libraryGroups`) ───────

  const isUnder = (g, folder) => typeof g === 'string'
    && (same(g, folder) || nfc(g).startsWith(nfc(folder) + PS.SEPARATOR));

  /** The deepest group every one of `paths` is at or under, or null. */
  function sharedGroup(paths) {
    const list = [...paths];
    if (!list.length || list.includes('')) return null;
    let common = list[0].split(PS.SEPARATOR);
    for (const p of list.slice(1)) {
      const parts = p.split(PS.SEPARATOR);
      let n = 0;
      while (n < Math.min(common.length, parts.length) && same(common[n], parts[n])) n += 1;
      common = common.slice(0, n);
      if (!common.length) return null;
    }
    const s = common.join(PS.SEPARATOR);
    return s ? s : null;
  }

  /** `GroupCover(json) != nil`: a vault picture's safe .jpg name, or a model id. */
  function validCover(c) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return false;
    if (typeof c.image === 'string') {
      const leaf = lastComponent(c.image);
      const dot = leaf.lastIndexOf('.');
      const base = dot > 0 ? leaf.slice(0, dot) : leaf;
      const ext = dot > 0 && dot < leaf.length - 1 ? leaf.slice(dot + 1) : '';
      if (leaf && leaf !== '.' && leaf !== '..' && !leaf.startsWith('.') && ext.toLowerCase() === 'jpg'
        && /^[\p{L}\p{M}\p{N}_-]*$/u.test(base)) return true;
    }
    return typeof c.model === 'string' && c.model !== '';
  }

  /** An existing entry, with the joiner's picture added when it has none. */
  function joining(existing, joiner) {
    if (!joiner || typeof joiner !== 'object' || !has(joiner, 'cover') || !validCover(joiner.cover)) return existing;
    let entry = {};
    if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
      if (validCover(existing.cover)) return existing;
      entry = Object.assign({}, existing);
    }
    entry.cover = joiner.cover;
    return entry;
  }

  function carryEntries(went, rows, book) {
    const settings = book.settings;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return;
    const original = settings.libraryGroups;
    if (!original || typeof original !== 'object' || Array.isArray(original)) return;
    const inUse = new Set();
    for (const o of rows) {
      if (!o || typeof o !== 'object') continue;
      const g = groupName(str(o.folder), str(o.group));
      if (g !== null) inUse.add(g);
    }
    const map = Object.assign({}, original);
    const arrived = new Set();
    const originalKeys = new Set(Object.keys(original).map(nfc));
    const keys = Object.keys(original).sort((a, b) => {
      const x = a.split('/').length, y = b.split('/').length;
      return x !== y ? y - x : scalarCompare(a, b);
    });
    let changed = false;
    for (const from of keys) {
      const entry = original[from];
      if ([...inUse].some((g) => isUnder(g, from))) continue;
      const destinations = new Set();
      for (const [was, to] of went) if (isUnder(was, from)) for (const x of to) destinations.add(x);
      const to = sharedGroup(destinations);
      if (to === null || same(to, from)) continue;
      if (arrived.has(nfc(to))) map[to] = joining(map[to], entry);
      else if (originalKeys.has(nfc(to))) continue;                       // the shop's own
      else { map[to] = entry; arrived.add(nfc(to)); }
      delete map[from];
      changed = true;
    }
    if (changed) settings.libraryGroups = map;
  }

  /**
   * The changes written onto the book (in place): both group fields and
   * `autoGroup`; a new name with `autoName`; the collection ADDED to the tags;
   * and the group entries the refile emptied carried to where their records went.
   */
  function apply(list, book) {
    if (!book || !Array.isArray(book.printFiles) || !Array.isArray(list) || !list.length) return book;
    const byId = new Map();
    for (const c of list) if (c && typeof c.id === 'string' && !byId.has(c.id)) byId.set(c.id, c);
    const went = new Map();
    for (const o of book.printFiles) {
      if (!o || typeof o !== 'object') continue;
      const c = typeof o.id === 'string' ? byId.get(o.id) : undefined;
      if (!c) continue;
      const from = groupName(str(o.folder), str(o.group));
      if (from !== null) {
        if (!went.has(from)) went.set(from, new Set());
        went.get(from).add(normalise(c.group));
      }
    }
    book.printFiles = book.printFiles.map((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
      const c = typeof row.id === 'string' ? byId.get(row.id) : undefined;
      if (!c) return row;
      const o = Object.assign({}, row);
      o.group = c.group;
      o.folder = c.group;
      o.autoGroup = c.group;
      if (c.name != null) { o.name = c.name; o.autoName = c.name; }
      if (c.tag != null) {
        const tags = Array.isArray(o.tags) ? o.tags.slice() : TG.normaliseTags(o.tags);
        if (!tags.some((x) => tagKey(x) === tagKey(c.tag))) tags.push(c.tag);
        o.tags = tags;
      }
      return o;
    });
    carryEntries(went, book.printFiles, book);
    return book;
  }

  const api = { plan, prints, nameOfPrint, picturesOfPrint, groupOfPrint, changes, apply, looseKey,
    folderSuggestions, sharedGroup, normalise, groupName, stem };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytLinkedRegroup = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
