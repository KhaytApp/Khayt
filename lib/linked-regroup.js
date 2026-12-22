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

  // ── What an app's assistant already said, read back from the book ─────────

  /** A linked folder's absolute path as the Mac keys it (`standardizedFileURL.path`), joined to `rel`. */
  function absKey(root, rel, platform) {
    const sep = platform === 'win' ? '\\' : '/';
    const base = String(root).replace(/[\\/]+$/, '');
    if (!rel) return base;
    return base + sep + (platform === 'win' ? rel.replace(/\//g, '\\') : rel);
  }
  /** The object at `o[k]`, by canonical key (Swift dictionary lookup), or null. */
  function lookup(o, k) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    if (has(o, k)) return o[k];
    const want = nfc(k);
    for (const key of Object.keys(o)) if (nfc(key) === want) return o[key];
    return null;
  }
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

  /**
   * The answers an app's assistant gave for one linked folder, cached in the book
   * (`settings.printLibrary.folderSort` and `.looseSort`, written by the Mac): the Mac's
   * `SortCache.answers` and `LooseCache.answers`, which `sortedPlan` lays over the heuristic.
   * Read here so the desktop files a folder the way the Mac filed it, and the two never move
   * the same records back and forth. Reading only: nothing is asked and nothing is written.
   *
   * @param {object} settings  the book's settings
   * @param {object} first     `plan(...)` with no answers
   * @param {{ root: string, platform: 'mac'|'win'|'linux' }} where
   * @returns {{ roles: Object<string,string>, names: Object<string,string>, loose: Object<string,string> }}
   */
  function cached(settings, first, where) {
    const out = { roles: {}, names: {}, loose: {} };
    const lib = isObj(settings) && isObj(settings.printLibrary) ? settings.printLibrary : null;
    if (!lib || !first || !where || typeof where.root !== 'string') return out;
    const platform = where.platform || 'mac';
    const t = first.tree;
    const fs = isObj(lib.folderSort) ? lib.folderSort : null;
    if (fs) {
      const top = (t[''] && t[''].children) || [];
      for (const k of top) {
        if (!t[k] || !(t[k].under > 0)) continue;
        // SortCache.units: the folders at or below the top one that hold a model.
        const here = new Map();
        const walk = (key) => {
          const n = t[key];
          if (!n || !(n.under > 0)) return;
          here.set(nfc(key), key);
          for (const c of n.children) walk(c);
        };
        walk(k);
        const entry = lookup(fs, absKey(where.root, k, platform));
        if (!isObj(entry)) continue;
        if (isObj(entry.roles)) {
          for (const [p, role] of Object.entries(entry.roles)) {
            const key = here.get(nfc(p));
            if (key !== undefined && typeof role === 'string' && PS.ROLES.includes(role)) out.roles[key] = role;
          }
        }
        if (isObj(entry.names)) {
          for (const [p, name] of Object.entries(entry.names)) {
            const key = here.get(nfc(p));
            if (key !== undefined && typeof name === 'string' && name !== '') out.names[key] = name;
          }
        }
      }
    }
    const ls = isObj(lib.looseSort) ? lookup(lib.looseSort, absKey(where.root, '', platform)) : null;
    if (isObj(ls) && isObj(ls.prints)) {
      // LooseCache.present: the files at the top of the linked folder.
      const present = new Map();
      for (const r of first.models.concat(first.images)) if (!r.includes('/')) present.set(nfc(r), r);
      for (const [raw, list] of Object.entries(ls.prints)) {
        const name = PS.assistantName(raw);
        if (name === null || name === undefined || !Array.isArray(list)) continue;
        for (const r of list) {
          const rel = typeof r === 'string' ? present.get(nfc(r)) : undefined;
          if (rel !== undefined && !has(out.loose, rel)) out.loose[rel] = name;
        }
      }
    }
    return out;
  }

  /** `plan` with the book's cached answers laid over, as the Mac's `sortedPlan`. */
  function sortedPlan(o, settings, where) {
    const first = plan(o);
    const a = cached(settings, first, where);
    if (!Object.keys(a.roles).length && !Object.keys(a.names).length && !Object.keys(a.loose).length) return first;
    return plan(Object.assign({}, o, { answers: a }));
  }

  // ── What the sheet says ───────────────────────────────────────────────────

  /** `rel` of a record's file below the folder, in the walk's spelling, or null. */
  function relIn(p, path, root, platform) {
    const r = LF.relativeIn(path, root, platform);
    if (r === null) return null;
    const fold = (x) => nfc(platform === 'win' ? x.toLowerCase() : x);
    const want = fold(r);
    if (has(p.placed, r)) return r;
    for (const k of Object.keys(p.placed)) if (fold(k) === want) return k;
    return null;
  }

  /**
   * What applying some sorted linked folders would change: the Mac's `sortCounts`.
   * @param {object[]} rows  the book's `printFiles`
   * @param {Array<{ plan: object, root: string, platform: string }>} list
   * @returns {{ moved: number, renamed: number, tagged: number, kept: number, collections: number }}
   */
  function counts(rows, list) {
    const recs = (Array.isArray(rows) ? rows : []).filter((o) => o && typeof o === 'object' && !Array.isArray(o));
    const current = new Map();
    for (const o of recs) if (typeof o.id === 'string') current.set(o.id, groupName(str(o.folder), str(o.group)) || '');
    let moved = 0, renamed = 0, tagged = 0, kept = 0;
    const collections = new Set();
    for (const w of list || []) {
      const ch = changes(recs, w.plan, { root: w.root, platform: w.platform });
      for (const c of ch) {
        if (!same(c.group, current.get(c.id))) moved += 1;
        if (c.name != null) renamed += 1;
        if (c.tag != null) tagged += 1;
      }
      const movable = new Set(ch.map((c) => c.id));
      for (const o of recs) {
        if (typeof o.id !== 'string' || movable.has(o.id) || typeof o.externalPath !== 'string') continue;
        if (!LF.under(o.externalPath, w.root, w.platform)) continue;
        const rel = relIn(w.plan, o.externalPath, w.root, w.platform);
        if (rel === null) continue;
        if (!same(current.get(o.id), normalise(w.plan.placed[rel].group))) kept += 1;
      }
      for (const k of Object.keys(w.plan.placed)) {
        const x = w.plan.placed[k];
        if (x.print !== null && x.collection !== null) collections.add(nfc(x.collection));
      }
    }
    return { moved, renamed, tagged, kept, collections: collections.size };
  }

  /**
   * The sheet's list: one row per print, by the group its models go to (or, for a print of
   * one model, its title), with how many models and the collection it came from. Merged
   * across linked folders by name; sorted as Finder sorts. `picture` is the first of the
   * print's pictures, a path below its linked folder (the caller shows it only if it is here).
   */
  function rows(list) {
    const out = new Map();
    for (const w of list || []) {
      const p = w.plan;
      const per = new Map();
      for (const rel of Object.keys(p.placed)) {
        const x = p.placed[rel];
        if (x.print === null) continue;
        const g = groupOfPrint(p, x.print);
        const id = g !== null ? g : (x.title !== null ? x.title : rel);
        const r = per.get(id) || { models: 0, from: null, picture: null };
        r.models += 1;
        if (x.collection !== null) r.from = x.collection;
        if (r.picture === null) {
          const pics = picturesOfPrint(p, x.print);
          if (pics.length) r.picture = { root: w.root, rel: pics[0] };
        }
        per.set(id, r);
      }
      for (const [id, r] of per) {
        const had = out.get(nfc(id));
        out.set(nfc(id), had
          ? { id: had.id, name: had.name, models: had.models + r.models, from: had.from !== null ? had.from : r.from, picture: had.picture || r.picture }
          : { id, name: id, models: r.models, from: r.from, picture: r.picture });
      }
    }
    return [...out.values()].sort((a, b) => PS.text.finderCompare(a.name, b.name));
  }

  /**
   * The desktop's records from before it wrote the marker (v4.15, D7 step 2 part 1): a model
   * it indexed in one of THIS computer's linked folders, still in no group, with no
   * `autoGroup`, gets `autoGroup: ""`, which is what the desktop gave it. Without it the
   * refile reads "no group" as the shop's choice and Sort moves nothing. A record under
   * another computer's folder is never touched: only the folders passed in.
   *
   * @param {object[]} rows   the book's `printFiles`
   * @param {string[]} roots  this computer's own confirmed linked folders
   * @param {'mac'|'win'|'linux'} platform
   * @returns {{ rows: object[], repaired: string[] }}  a new array; the ids marked
   */
  function repair(rows, roots, platform) {
    const list = Array.isArray(rows) ? rows : [];
    const own = (Array.isArray(roots) ? roots : []).filter((r) => typeof r === 'string' && r);
    const repaired = [];
    const out = list.map((o) => {
      if (!o || typeof o !== 'object' || Array.isArray(o)) return o;
      if (typeof o.id !== 'string' || typeof o.externalPath !== 'string' || !o.externalPath) return o;
      if (typeof o.archiveMember === 'string' && o.archiveMember !== '') return o;
      if (typeof o.autoGroup === 'string') return o;
      if (groupName(str(o.folder), str(o.group)) !== null) return o;
      if (!own.some((r) => LF.under(o.externalPath, r, platform))) return o;
      repaired.push(o.id);
      return Object.assign({}, o, { autoGroup: '' });
    });
    return { rows: out, repaired };
  }

  const api = { plan, prints, nameOfPrint, picturesOfPrint, groupOfPrint, changes, apply, looseKey,
    folderSuggestions, sharedGroup, normalise, groupName, stem, cached, sortedPlan, counts, rows, repair };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytLinkedRegroup = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
