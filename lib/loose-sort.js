'use strict';
/**
 * Models lying LOOSE at the top of a linked folder, sorted into prints by
 * their names and the order they arrived in.
 *
 * The desktop's side of the Mac's `LooseSort.swift` (D7 step 2, Dec 2026),
 * held to the same cases: `test/fixtures/linked-sort-vectors.json`.
 *
 * A copy job drops one kit's files one after the other, so the order the
 * files were CREATED in keeps a kit's parts together and decides how far a
 * shared name reaches: `v4-AA - …` and `v4-AAA - …` share only `v4`, which
 * names no print, so they stay two prints. A name made only of part, colour,
 * size and format words names no print by itself. A print of one model is
 * that model, not a group of one.
 *
 * Pictures go on by themselves only when CERTAIN; anything weaker is a
 * suggestion for the shop to tick.
 *
 * Pure: names, an order and a few counts in, clusters out (`KhaytLooseSort`).
 */
(function (global) {

  const PS = typeof require === 'function' ? require('./print-sort.js') : global.KhaytPrintSort;
  const { chars, isLetter, isNumberChar, isUpper, isLower, trimWs, trimSet, nfc,
    finderCompare, scalarCompare, lastComponent, dropExtension } = PS.text;

  const setOf = (a) => new Set(a);

  const partWords = setOf([
    'plate', 'plates', 'part', 'parts', 'piece', 'pieces', 'left', 'right', 'base', 'bases', 'top',
    'bottom', 'middle', 'mid', 'middel', 'center', 'centre', 'front', 'back', 'side', 'sides', 'body',
    'bodies', 'head', 'heads', 'arm', 'arms', 'leg', 'legs', 'hand', 'hands', 'foot', 'feet', 'ear',
    'ears', 'eye', 'eyes', 'nose', 'tail', 'peg', 'pegs', 'pin', 'pins', 'insert', 'inserts', 'cover',
    'covers', 'lid', 'lids', 'key', 'keys', 'cap', 'caps', 'ring', 'rings', 'link', 'links', 'corner',
    'corners', 'panel', 'panels', 'shelf', 'wall', 'walls', 'door', 'frame', 'handle', 'hook',
    'hooks', 'bin', 'bins', 'wing', 'wings', 'stand', 'clip', 'clips', 'connector', 'connectors',
    'spacer', 'spacers', 'adapter', 'bolt', 'bolts', 'nut', 'nuts', 'screw', 'screws', 'washer',
    'hinge', 'hinges', 'spring', 'gear', 'gears', 'wheel', 'wheels', 'track', 'rail', 'plug', 'knob',
    'button', 'mount', 'bracket', 'support', 'supports', 'block', 'blocks', 'torso', 'pelvis',
    'helmet', 'neck', 'knee', 'knees', 'belly', 'chest', 'shoulder', 'hip', 'hips', 'waist', 'visor',
    'gun', 'muzzle', 'armor', 'armour', 'cape', 'staff', 'horn', 'horns', 'hair', 'hat', 'boot',
    'boots', 'shoe', 'shoes', 'glove', 'collar', 'jaw', 'tooth', 'teeth', 'tongue', 'nail', 'nails',
    'claw', 'claws', 'finger', 'fingers', 'thumb', 'elbow', 'wrist', 'ankle', 'toe', 'toes', 'spike',
    'chain', 'pommel', 'grip', 'sheath', 'hilt', 'blade', 'blades', 'stem', 'leaf', 'leaves',
    'petal', 'petals', 'lower', 'upper', 'inner', 'outer', 'letter', 'letters', 'text', 'bg',
    'background', 'number', 'numbers', 'poster', 'posters', 'card', 'cards', 'concert', 'drawer',
    'drawers', 'latch', 'latches', 'led', 'castor', 'cradle', 'divider', 'dividers', 'nameplate',
    'slot', 'slots', 'box', 'boxes', 'tray', 'trays', 'build', 'grid', 'tall', 'short', 'wide',
    'narrow', 'deep', 'shallow', 'low', 'high', 'locking', 'tube', 'sheet', 'strip', 'bar', 'rod',
    'axle', 'shaft', 'bearing', 'seal', 'lever', 'guard', 'shell', 'dome', 'disc', 'disk',
  ]);

  const noiseWords = setOf([
    'stl', 'stls', '3mf', '3mfs', 'obj', 'step', 'stp', 'gcode', 'bgcode', 'amf', 'ply', 'f3d',
    'scad', 'bambu', 'bambulab', 'bambustudio', 'prusa', 'prusaslicer', 'orca', 'orcaslicer',
    'cura', 'creality', 'snapmaker', 'elegoo', 'anycubic', 'ams', 'noams', 'mmu', 'u1', 'a1',
    'a1m', 'a1mini', 'p1', 'p1s', 'p1p', 'x1', 'x1c', 'h2', 'h2d', 'mk3', 'mk3s', 'mk4',
    'makerworld', 'printables', 'thingiverse', 'ready', 'profile', 'project', 'studio',
    'printers', 'printer', 'pla', 'petg', 'tpu', 'abs', 'asa', 'hd', 'highres', 'lowres',
    'render', 'preview', 'sliced', 'slice', 'supported', 'presupported', 'unsupported',
    'multicolor', 'multicolour', 'multicolored', 'color', 'colour', 'colors', 'colours',
    'colored', 'coloured', 'uncolored', 'uncoloured', 'mono', 'solid', 'hollow', 'plated',
    'assembly', 'object', 'objects', 'mesh', 'model', 'models', 'print', 'prints', 'file', 'files',
    'test', 'sample', 'half', 'full', 'whole', 'small', 'large', 'medium', 'big', 'mini', 'tiny',
    'single', 'double', 'triple', 'multi', 'multipart', 'main', 'optional', 'alt', 'new', 'final',
    'fixed', 'clean', 'damaged', 'updated', 'copy', 'version', 'ver', 'rev', 'option', 'style', 'set', 'kit',
    'combined', 'together', 'separate', 'separated', 'cut', 'cuts', 'split', 'with', 'without',
    'no', 'and', 'or', 'for', 'the', 'of', 'by', 'to', 'in', 'on', 'x', 'qty', 'pcs', 'p', 'mm',
    'cm', 'inch', 'inches', 'ft', 'size', 'sizes', 'scale', 'scaled', 'mirror', 'mirrored',
    'xs', 's', 'm', 'l', 'xl', 'xxl', 'one', 'two', 'three', 'four', 'five',
  ]);

  const colours = setOf([
    'white', 'black', 'grey', 'gray', 'red', 'blue', 'green', 'yellow', 'orange', 'purple', 'pink',
    'brown', 'beige', 'silver', 'gold', 'bronze', 'copper', 'cyan', 'magenta', 'violet', 'indigo',
    'teal', 'turquoise', 'navy', 'maroon', 'burgundy', 'wine', 'cream', 'ivory', 'tan', 'khaki',
    'olive', 'lime', 'mint', 'peach', 'coral', 'salmon', 'lavender', 'lilac', 'plum', 'charcoal',
    'ash', 'fossil', 'earth', 'cotton', 'army', 'pastel', 'muted', 'silk', 'matte', 'glossy', 'dark',
    'light', 'bright', 'deep', 'pale', 'sky', 'sapphire', 'forest', 'lava', 'seafoam', 'grass',
    'emerald', 'electric', 'sunrise', 'banana', 'terracotta', 'periwinkle', 'ice', 'skin', 'peanut',
    'bone', 'cobalt', 'jade', 'sakura', 'scarlet', 'crimson', 'lemon', 'mandarin', 'latte',
    'caramel', 'chocolate', 'nardo', 'candy', 'champagne', 'transparent', 'clear', 'translucent',
    'glow', 'neon', 'metallic',
  ]);

  const generic = new Set([...partWords, ...noiseWords, ...colours]);

  const leadingNoise = setOf([
    '3mf', 'stl', 'obj', 'step', 'u1', 'colored', 'coloured', 'uncolored', 'uncoloured', 'multicolor',
    'snapmaker', 'bambu',
  ]);

  // `Character.isHexDigit`: 0-9, a-f, A-F and their fullwidth forms.
  const isHex = (c) => /^[0-9a-fA-F０-９Ａ-Ｆａ-ｆ]$/u.test(c);

  const isNumber = (t) => { const c = chars(t); return c.length > 0 && c.every(isNumberChar); };
  const isVersion = (t) => /^v\p{Nd}+[a-z]?$/u.test(t);
  const isMeasure = (t) => /^(\p{Nd}+(mm|cm|in|ft|x|qty|h|m|s|l|p|pcs|deg)?|x\p{Nd}+|\p{Nd}+h\p{Nd}+m)$/u.test(t);

  function isNoise(t) {
    const c = chars(t);
    if (c.length < 8) return false;
    const digits = c.filter(isNumberChar).length;
    if (digits === c.length) return c.length >= 8;
    if (c.every(isHex) && digits >= 2) return true;
    if (digits < 2 || c.length - digits < 2) return false;
    let flips = 0, last = null;
    for (const ch of c) { const d = isNumberChar(ch); if (last !== null && last !== d) flips += 1; last = d; }
    return flips >= 3;
  }

  const isGeneric = (t) => generic.has(t) || isNumber(t) || isVersion(t) || isMeasure(t) || isNoise(t);
  const isStrong = (t) => !isGeneric(t) && chars(t).filter(isLetter).length >= 3;

  function isDistinctive(tokens) {
    if (tokens.some(isStrong)) return true;
    return tokens.length >= 2 && tokens.some((x) => !isGeneric(x))
      && !tokens.some((x) => partWords.has(x) || colours.has(x));
  }

  // ── Reading a name ────────────────────────────────────────────────────────

  function stripped(fileName) {
    let s = dropExtension(fileName);
    s = s.replace(/\.u1(?:[-_ ][A-Za-z0-9]+)?$/i, '');
    s = s.replace(/\.(stl|step|stp|obj|3mf)(?=$|[^A-Za-z0-9])/gi, '');
    s = s.replace(/\.u1(?=$|[^A-Za-z0-9])/gi, '');
    s = s.replace(/\s*[(][0-9]+[)]/gu, '');
    s = s.replace(/^obj_\p{Nd}+_/iu, '');
    s = s.replace(/^fig_/i, '');
    s = s.replace(/(?<=[a-z])20(?=[A-Z])/g, ' ');
    s = s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ' ');
    return trimSet(s, ' -_.');
  }

  /** The Characters of `s` with their UTF-16 offsets. */
  function charsAt(s) {
    const out = [];
    let at = 0;
    for (const c of chars(s)) { out.push({ c, at, end: at + c.length }); at += c.length; }
    return out;
  }

  const lower = (s) => nfc(s.toLowerCase());

  /** `TopPanel`, `LowerArm`: run-together part words are those words. */
  function camel(s, cs, a, b) {
    const pieces = [];
    let start = a;
    for (let i = a; i < b; i++) {
      if (i + 1 < b && isLower(cs[i].c) && isUpper(cs[i + 1].c)) { pieces.push([start, i + 1]); start = i + 1; }
    }
    pieces.push([start, b]);
    const span = (p) => [cs[p[0]].at, cs[p[1] - 1].end];
    const wordsOf = pieces.map((p) => { const [x, y] = span(p); return lower(s.slice(x, y)); });
    if (pieces.length >= 2 && wordsOf.every(isGeneric)) return pieces.map((p, i) => [wordsOf[i], span(p)]);
    const whole = [cs[a].at, cs[b - 1].end];
    return [[lower(s.slice(whole[0], whole[1])), whole]];
  }

  function splitWord(s, cs, a, b) {
    const cuts = new Set();
    let letters = 0;
    for (let n = 0; n < b - a; n++) {
      const c = cs[a + n].c;
      if (isLetter(c)) letters += 1;
      else if (isNumberChar(c) && n > 0 && isLetter(cs[a + n - 1].c)) {
        if (n >= 2 && isUpper(cs[a + n - 1].c) && isLower(cs[a + n - 2].c) && letters >= 4) cuts.add(a + n - 1);
        else if (letters >= 3) cuts.add(a + n);
        letters = 0;
      } else letters = 0;
    }
    let k = b - a;
    while (k > 0 && isUpper(cs[a + k - 1].c)) k -= 1;
    const caps = (b - a) - k;
    if (caps >= 1 && caps <= 3 && k > 0 && isLower(cs[a + k - 1].c)) cuts.add(a + k);
    const sorted = [...cuts].sort((x, y) => x - y);
    const out = [];
    let start = a;
    for (const c of sorted) {
      if (c > start) { out.push(...camel(s, cs, start, c)); start = c; }
    }
    out.push(...camel(s, cs, start, b));
    return out;
  }

  /** Words with where they sit (UTF-16 [start, end) in `s`). */
  function tokenize(s) {
    const cs = charsAt(s);
    const out = [];
    let i = 0;
    while (i < cs.length) {
      if (!(isLetter(cs[i].c) || isNumberChar(cs[i].c))) { i += 1; continue; }
      let j = i;
      while (j < cs.length && (isLetter(cs[j].c) || isNumberChar(cs[j].c))) j += 1;
      out.push(...splitWord(s, cs, i, j));
      i = j;
    }
    return out;
  }

  const tokensOf = (s) => tokenize(s).map((x) => x[0]);

  function core(tokens) {
    const t = tokens.slice();
    while (t.length && isGeneric(t[t.length - 1]) && !isNumber(t[t.length - 1])) t.pop();
    return t;
  }

  function trimmed(tokens) {
    const t = tokens.slice();
    while (t.length) {
      const last = t[t.length - 1];
      if (noiseWords.has(last) || colours.has(last) || isVersion(last) || isNoise(last)
        || (isMeasure(last) && !isNumber(last))) t.pop(); else break;
    }
    return t;
  }

  /** What a loose model's name says, or null when it names no print. */
  function read(fileName) {
    const s = stripped(fileName);
    const all = tokenize(s);
    if (!all.length) return null;
    const first = all[0][0];
    if (colours.has(first) || first === 'ams') return null;
    let text = s;
    if (s.includes(' - ')) {
      const pieces = s.split(' - ');
      text = pieces.find((p) => isDistinctive(core(tokensOf(p)))) ?? pieces[0];
    }
    if (text.includes(' ') && text.includes('_')) {
      const pieces = text.split('_').filter((p) => trimWs(p) !== '');
      text = pieces.find((p) => isDistinctive(core(tokensOf(p)))) ?? pieces[0] ?? text;
    }
    let ws = tokenize(text);
    while (ws.length && (leadingNoise.has(ws[0][0]) || isNoise(ws[0][0]))) ws.shift();
    ws = ws.filter((w) => !isNoise(w[0]));
    if (!isDistinctive(core(ws.map((w) => w[0])))) return null;
    return { tokens: ws.map((w) => w[0]), text, spans: ws.map((w) => w[1]) };
  }

  /** The print's name: the first `count` words as the file spells them. */
  function name(r, count) {
    const n = Math.min(count, r.spans.length);
    if (n <= 0) return '';
    let s = r.text.slice(r.spans[0][0], r.spans[n - 1][1]);
    if (!s.includes(' ')) {
      if (s.includes('_')) s = s.split('_').join(' ');
      if ((s.match(/-/g) || []).length >= 2) s = s.split('-').join(' ');
    }
    return trimSet(s.replace(/\s+/gu, ' '), ' -_.');
  }

  const canon = (tokens) => tokens.join(' ');
  const shown = (raw) => PS.fit(PS.cleanName(raw));

  function identity(n) {
    const c = [...PS.core(n)].sort(scalarCompare).join(' ');
    return c ? c : lower(n);
  }

  const REACH = 8;

  const isAnonymousPicture = (fileName) =>
    /^((img|dsc|dscn|pxl|photo|image|screenshot)[ _-]?)?[\p{Nd} _-]+$/iu.test(dropExtension(fileName));

  /** Paths in copy order: by birth, then by name. */
  function order(rels, births) {
    const b = births || {};
    const has = (r) => typeof b[r] === 'number' && Number.isFinite(b[r]);
    return rels.slice().sort((x, y) => {
      const hx = has(x), hy = has(y);
      if (hx && hy && b[x] !== b[y]) return b[x] - b[y];
      if (hx && !hy) return -1;
      if (!hx && hy) return 1;
      return finderCompare(x, y);
    });
  }

  function commonPrefix(a, b) {
    let n = 0;
    while (n < Math.min(a.length, b.length) && a[n] === b[n]) n += 1;
    return a.slice(0, n);
  }

  const startsWith = (a, b) => b.length <= a.length && b.every((x, i) => a[i] === x);
  const sameList = (a, b) => a.length === b.length && startsWith(a, b);

  function namedRun(run, prefix) {
    if (run.length === 1) {
      const r = run[0].read;
      const w = trimmed(r.tokens);
      return [{ canon: canon(w), name: name(r, w.length), members: [run[0].rel] }];
    }
    const shared = core(prefix);
    if (shared.length === 1 && prefix.length === 1) {
      const next = run.map((x) => (x.read.tokens.length > 1 ? x.read.tokens[1] : ''));
      const counts = new Map();
      for (const n of next) counts.set(n, (counts.get(n) || 0) + 1);
      const paired = next.filter((n) => (counts.get(n) || 0) >= 2).length;
      if (next.every(isStrong) && counts.size >= 2 && paired * 2 >= run.length) {
        const groups = new Map();
        const seen = [];
        next.forEach((n, i) => {
          if (!groups.has(n)) { groups.set(n, []); seen.push(n); }
          groups.get(n).push(run[i]);
        });
        return seen.map((n) => {
          const members = groups.get(n);
          let p = members[0].read.tokens;
          for (const m of members.slice(1)) p = commonPrefix(p, m.read.tokens);
          const w = members.length === 1 ? p.slice(0, 2) : trimmed(p);
          return { canon: canon(w), name: name(members[0].read, w.length), members: members.map((m) => m.rel) };
        });
      }
    }
    const w = trimmed(prefix);
    return [{ canon: canon(w), name: name(run[0].read, w.length), members: run.map((x) => x.rel) }];
  }

  function prints(models, births, assistant) {
    const ordered = order(models, births);
    let out = [];
    const taken = new Set();

    const byName = new Map();
    const assistantOrder = [];
    for (const rel of ordered) {
      const raw = assistant[rel];
      const n = raw == null ? null : PS.assistantName(raw);
      if (n === null) continue;
      const key = lower(n);
      if (!byName.has(key)) { byName.set(key, { name: n, members: [] }); assistantOrder.push(key); }
      byName.get(key).members.push(rel);
    }
    for (const key of assistantOrder) {
      const c = byName.get(key);
      if (c.members.length < 2) continue;
      out.push({ name: c.name, members: c.members, pictures: [], byAssistant: true });
      for (const m of c.members) taken.add(m);
    }

    const rest = ordered.filter((r) => !taken.has(r));
    const reads = [];
    rest.forEach((rel, at) => { const r = read(lastComponent(rel)); if (r) reads.push({ rel, at, read: r }); });
    const named = [];
    let start = 0;
    while (start < reads.length) {
      let end = start + 1;
      let prefix = reads[start].read.tokens;
      while (end < reads.length && reads[end].at - reads[end - 1].at <= REACH) {
        const shared = commonPrefix(prefix, reads[end].read.tokens);
        if (!isDistinctive(core(shared))) break;
        if (shared.length === 1 && end - start >= 2 && prefix.length >= 2 && isStrong(prefix[1])) break;
        prefix = shared;
        end += 1;
      }
      named.push(...namedRun(reads.slice(start, end).map((x) => ({ rel: x.rel, read: x.read })), prefix));
      start = end;
    }

    out = out.map((c) => ({ name: shown(c.name), members: c.members, pictures: [], byAssistant: true }));
    const merged = new Map();
    const mergedOrder = [];
    for (const n of named) {
      const nm = shown(n.name);
      const key = identity(nm);
      if (!merged.has(key)) { merged.set(key, { name: nm, members: [] }); mergedOrder.push(key); }
      merged.get(key).members.push(...n.members);
    }
    for (const key of mergedOrder) {
      const c = merged.get(key);
      const i = out.findIndex((x) => identity(x.name) === key);
      if (i >= 0) {
        out[i] = { name: out[i].name, members: out[i].members.concat(c.members), pictures: [], byAssistant: true };
        continue;
      }
      if (c.members.length < 2) continue;
      out.push({ name: c.name, members: c.members, pictures: [], byAssistant: false });
    }
    return out;
  }

  /** What a file's name says, for matching a picture to a model. */
  function stem(fileName) {
    const r = read(fileName);
    if (r) return r.tokens;
    return tokensOf(stripped(fileName)).filter((x) => !isNoise(x));
  }

  const related = (a, b) => !sameList(a, b) && (startsWith(a, b) || startsWith(b, a));

  function attach(result, models, images, births, assistant) {
    if (!images.length) return;
    const clusters = result.clusters;
    const names = clusters.map((c) => trimmed(tokensOf(c.name)).filter((x) => !isNoise(x)));
    const clusterOf = new Map();
    clusters.forEach((c, i) => { for (const m of c.members) clusterOf.set(m, i); });
    const stems = new Map();
    for (const m of models) stems.set(m, stem(lastComponent(m)));
    const named = new Set(models.filter((m) => read(lastComponent(m)) !== null));
    const all = order(models.concat(images), births);
    const isModel = new Set(models);
    const position = new Map();
    all.forEach((r, i) => position.set(r, i));

    const isPart = (m, w) => {
      const s = stems.get(m);
      if (!s || !startsWith(s, w)) return false;
      return s.slice(w.length).every((x) => partWords.has(x) || isNumber(x) || isMeasure(x) || isVersion(x));
    };
    const competing = (w, target) => {
      for (const m of models) {
        if (target.has(m) && isPart(m, w)) continue;
        const s = stems.get(m);
        if (!s || !related(s, w)) continue;
        return true;
      }
      for (let i = 0; i < names.length; i++) {
        if (!related(names[i], w)) continue;
        if ([...target].some((m) => clusterOf.get(m) === i)) continue;
        return true;
      }
      return false;
    };
    const inRun = (image, target) => {
      const at = position.get(image);
      if (at === undefined) return false;
      const spots = [...target].map((m) => position.get(m)).filter((x) => x !== undefined);
      if (!spots.length) return false;
      let nearest = spots[0];
      for (const s of spots) if (Math.abs(s - at) < Math.abs(nearest - at)) nearest = s;
      const [lo, hi] = nearest < at ? [nearest + 1, at] : [at + 1, nearest];
      for (let i = lo; i < hi; i++) {
        const r = all[i];
        if (isModel.has(r) && named.has(r) && !target.has(r)) return false;
      }
      return true;
    };
    const suggest = (image, target, reason, ticked) => result.suggestions.push({ image, target, reason, ticked });

    const placed = new Set();
    for (const image of order(images, births)) {
      const file = lastComponent(image);
      if (isAnonymousPicture(file)) {
        const at = position.get(image);
        if (at === undefined) continue;
        let before = null, after = null;
        for (let i = at - 1; i >= 0; i--) if (isModel.has(all[i])) { before = all[i]; break; }
        for (let i = at + 1; i < all.length; i++) if (isModel.has(all[i])) { after = all[i]; break; }
        const b = before === null ? undefined : clusterOf.get(before);
        const a = after === null ? undefined : clusterOf.get(after);
        let tied;
        if (b !== undefined && a !== undefined) tied = a === b ? b : undefined;
        else if (b !== undefined && after === null) tied = b;
        else if (a !== undefined && before === null) tied = a;
        if (tied !== undefined) {
          suggest(image, { print: clusters[tied].name }, 'numbered', false);
          placed.add(image);
        }
        continue;
      }
      const w = stem(file);
      if (!w.length) continue;
      const exactPrints = names.map((n, i) => (sameList(n, w) ? i : -1)).filter((i) => i >= 0);
      const exactModels = models.filter((m) => sameList(stems.get(m) || [], w));
      let target = null;
      if (exactPrints.length === 1) {
        const c = exactPrints[0];
        target = { kind: { print: clusters[c].name }, members: new Set(clusters[c].members) };
      } else if (!exactPrints.length && exactModels.length) {
        const owners = new Set(exactModels.map((m) => (clusterOf.has(m) ? clusterOf.get(m) : null)));
        const uniq = [...new Set(exactModels)];
        if (owners.size === 1 && [...owners][0] !== null) {
          const c = [...owners][0];
          target = uniq.length === clusters[c].members.length
            ? { kind: { print: clusters[c].name }, members: new Set(clusters[c].members) }
            : { kind: { model: uniq.slice().sort(scalarCompare)[0] }, members: new Set(uniq) };
        } else if (owners.size === 1 && [...owners][0] === null && uniq.length === 1) {
          target = { kind: { model: uniq[0] }, members: new Set(uniq) };
        }
      }
      if (target) {
        const sure = !competing(w, target.members) && inRun(image, target.members);
        if (sure) {
          if (target.kind.print !== undefined) {
            const c = clusters.findIndex((x) => x.name === target.kind.print);
            if (c >= 0) result.clusters[c].pictures.push(image);
          } else {
            const m = target.kind.model;
            if (clusterOf.has(m)) {
              for (const each of target.members) if (result.own[each] === undefined) result.own[each] = image;
            } else {
              (result.singles[m] = result.singles[m] || []).push(image);
            }
          }
        } else {
          suggest(image, target.kind, 'unsure', false);
        }
        placed.add(image);
        continue;
      }
      const offers = [];
      names.forEach((n, c) => {
        if (!n.length) return;
        if (startsWith(w, n) && isDistinctive(core(n))) offers.push([{ print: clusters[c].name }, 'named']);
        else if (w.some((x) => isStrong(x) && n.includes(x))) offers.push([{ print: clusters[c].name }, 'subject']);
      });
      if (!offers.length) {
        const lone = models.filter((m) => !clusterOf.has(m) && named.has(m)
          && (stems.get(m) || []).some((x) => isStrong(x) && w.includes(x)));
        if (lone.length === 1) offers.push([{ model: lone[0] }, 'subject']);
        else for (const m of lone.slice(0, 3)) offers.push([{ model: m }, 'subject']);
      }
      const one = offers.length === 1 && offers[0][1] === 'named';
      for (const [t, r] of offers.slice(0, 3)) suggest(image, t, r, one);
      if (offers.length) placed.add(image);
    }
    for (const image of order(images, births)) {
      if (placed.has(image)) continue;
      const raw = assistant[image];
      const said = raw == null ? null : PS.assistantName(raw);
      if (said === null) continue;
      const key = identity(shown(said));
      const c = clusters.findIndex((x) => identity(x.name) === key);
      if (c >= 0) { suggest(image, { print: clusters[c].name }, 'assistant', false); placed.add(image); }
    }
    result.unattached = images.filter((i) => !placed.has(i));
  }

  /**
   * The loose models AND pictures of one linked folder: the prints, then the pictures.
   * Returns { clusters, singles, own, suggestions, unattached }. A suggestion's target is
   * { print: name } or { model: path }; its reason one of unsure, named, subject, numbered, assistant.
   */
  function sort(models, images, births, assistant) {
    const ms = Array.isArray(models) ? models : [];
    const is = Array.isArray(images) ? images : [];
    const said = assistant || {};
    const modelSet = new Set(ms);
    const forModels = {}, forImages = {};
    for (const k of Object.keys(said)) (modelSet.has(k) ? forModels : forImages)[k] = said[k];
    const result = { clusters: prints(ms, births, forModels), singles: {}, own: {}, suggestions: [], unattached: [] };
    attach(result, ms, is, births, forImages);
    return result;
  }

  const clusters = (models, images, births, assistant) => sort(models, images, births, assistant).clusters;

  const api = {
    REACH, partWords, noiseWords, colours, isNumber, isVersion, isMeasure, isNoise, isGeneric,
    isStrong, isDistinctive, stripped, tokenize, read, core, trimmed, name, identity, shown,
    isAnonymousPicture, order, commonPrefix, stem, related, sort, clusters,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytLooseSort = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
