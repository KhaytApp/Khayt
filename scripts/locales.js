#!/usr/bin/env node
'use strict';
/**
 * THE UI STRINGS, KEPT IN KEY ORDER (renderer/locales/<lang>.js).
 *
 * Every PR that added a string appended it next to its neighbours or at the end, so any two PRs
 * that each added one touched the same lines of all 9 files (and their 9 Mac copies) and one was
 * dropped from the merge queue (Dec 2026: most queue drops). With every file sorted by key, a new
 * key goes to its own place, and two PRs collide only when their keys sort next to each other.
 * test/locales-sorted.test.js keeps it so.
 *
 *   npm run locales:sort                    sort all 9 files (refuses a duplicate key)
 *   npm run locales:add -- <key> <json>     add one key to all 9, in its place. <json> is
 *                                           {"en":"...","ar":"...",...} with EVERY language;
 *                                           --replace to change an existing key
 *   npm run locales:rebase [-- <ref>]       after `git merge origin/main` left the locale files in
 *                                           conflict (or any time): take <ref>'s files (default:
 *                                           MERGE_HEAD, else origin/main), put back THIS branch's
 *                                           own added / changed / removed keys (from its merge base
 *                                           to HEAD), sorted, and `git add` them. Then run
 *                                           `bash mac/sync-js.sh` for the Mac copies.
 *
 * A file is its header (through the `= {` line), one `  "key": value,` line per string, and its
 * tail (from `};`). Values are moved as whole lines, never re-encoded, so a sort changes no value.
 * Strings are read as tokens, so two joined on one line come apart; blank lines are dropped;
 * anything else between the braces (a comment) is refused. A file is in order when it equals its
 * own sorted rendering (test/locales-sorted.test.js).
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'renderer', 'locales');
const OPEN = /^  g\.KhaytLocales(\.[A-Za-z_$][\w$]*|\['[^']+'\]) = \{$/;
// One string: "key": "value", read as TOKENS, so two entries joined on one line (Dec 2026: 8 files
// had `"plib.view3d_nomesh": "…",  "plib.printed": "…",` on one line) are two entries.
const TOKEN = /\s*("(?:[^"\\]|\\.)*")\s*:\s*("(?:[^"\\]|\\.)*")\s*,?/y;

function langs() {
  return fs.readdirSync(DIR).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3)).sort();
}

/**
 * Parse one locale file's text into its header, its strings in file order and its tail. Each
 * string keeps its key and value TOKENS exactly as written (`line` is them on a line of their
 * own), so nothing is re-encoded. Anything between the braces that is not a string (a comment) is
 * reported in `other`.
 */
function parse(text, name) {
  const lines = String(text).split('\n');
  const open = lines.findIndex((l) => OPEN.test(l));
  const close = lines.lastIndexOf('};');
  if (open < 0 || close < open) throw new Error(`${name}: not a locale file (no "g.KhaytLocales… = {" … "};")`);
  const body = lines.slice(open + 1, close).join('\n');
  const entries = [];
  const other = [];
  let pos = 0;
  while (pos < body.length && !/^\s*$/.test(body.slice(pos))) {
    TOKEN.lastIndex = pos;
    const t = TOKEN.exec(body);
    if (!t) {
      const lineNo = open + 2 + (body.slice(0, pos).match(/\n/g) || []).length;
      other.push({ line: lineNo, text: body.slice(pos).replace(/^\s+/, '').split('\n')[0].slice(0, 120) });
      break;
    }
    entries.push({ key: JSON.parse(t[1]), line: `  ${t[1]}: ${t[2]},` });
    pos = TOKEN.lastIndex;
  }
  return { head: lines.slice(0, open + 1), tail: lines.slice(close), entries, other };
}

/** Plain code-unit order (what JS `<` does), the same on every machine and in every language. */
const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

function duplicates(entries) {
  const seen = new Map();
  const dups = [];
  for (const e of entries) {
    if (seen.has(e.key)) dups.push({ key: e.key, first: seen.get(e.key), again: e.line });
    else seen.set(e.key, e.line);
  }
  return dups;
}

function render(parsed, entries) {
  return [...parsed.head, ...entries.map((e) => e.line), ...parsed.tail].join('\n');
}

/** Sorted text for one file. Refuses a duplicate key or a non-entry line: neither has a sure place. */
function sortText(text, name) {
  const p = parse(text, name);
  if (p.other.length) throw new Error(`${name}: something between the braces that is not a string, at line ${p.other[0].line}: ${p.other[0].text}`);
  const dups = duplicates(p.entries);
  if (dups.length) throw new Error(`${name}: duplicate key(s): ${dups.map((d) => d.key).join(', ')}`);
  return render(p, p.entries.slice().sort(byKey));
}

/** key → value line, for comparing two versions of a file. */
function mapOf(text, name) {
  const m = new Map();
  for (const e of parse(text, name).entries) m.set(e.key, e.line);
  return m;
}

function lineFor(key, value) {
  return `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`;
}

/** Add (or with replace, change) one key in one file's text, in its sorted place. */
function addToText(text, name, key, value, replace) {
  const p = parse(text, name);
  const at = p.entries.findIndex((e) => e.key === key);
  if (at >= 0 && !replace) throw new Error(`${name}: "${key}" is already there (use --replace)`);
  const entries = p.entries.filter((e) => e.key !== key).concat([{ key, line: lineFor(key, value) }]).sort(byKey);
  return render(p, entries);
}

/**
 * Rebase one file: `theirs` (the target's text) plus what `base` → `ours` changed (keys added,
 * changed or removed on this branch), sorted. A key both sides changed differently keeps OURS and
 * is reported.
 */
function rebaseText(baseText, oursText, theirsText, name) {
  const base = baseText == null ? new Map() : mapOf(baseText, name);
  const ours = mapOf(oursText, name);
  const p = parse(theirsText, name);
  const theirs = new Map(p.entries.map((e) => [e.key, e.line]));
  const clashes = [];
  for (const [k, line] of ours) {
    if (base.get(k) === line) continue;                       // not changed on this branch
    if (theirs.has(k) && theirs.get(k) !== line && base.has(k) && theirs.get(k) !== base.get(k)) clashes.push(k);
    theirs.set(k, line);
  }
  for (const k of base.keys()) if (!ours.has(k)) theirs.delete(k);   // removed on this branch
  const entries = [...theirs].map(([key, line]) => ({ key, line })).sort(byKey);
  return { text: render(p, entries), clashes };
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────────────

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
function gitShow(ref, rel) {
  try { return git(['show', `${ref}:${rel}`]); } catch (_) { return null; }
}
function resolveRef(ref) {
  try { return git(['rev-parse', '--verify', ref]).trim(); } catch (_) { return null; }
}

function cmdSort() {
  for (const lang of langs()) {
    const f = path.join(DIR, lang + '.js');
    const before = fs.readFileSync(f, 'utf8');
    const after = sortText(before, lang);
    const a = mapOf(before, lang), b = mapOf(after, lang);
    if (a.size !== b.size || [...a].some(([k, v]) => b.get(k) !== v)) throw new Error(`${lang}: sorting changed a value (it must not)`);
    if (after !== before) { fs.writeFileSync(f, after); console.log('sorted', lang, b.size, 'keys'); }
  }
}

function cmdAdd(argv) {
  const replace = argv.includes('--replace');
  const args = argv.filter((a) => a !== '--replace');
  const [key, json] = args;
  if (!key || !json) throw new Error('usage: npm run locales:add -- <key> \'{"en":"…","ar":"…",…}\' [--replace]');
  const values = JSON.parse(json);
  const all = langs();
  const missing = all.filter((l) => typeof values[l] !== 'string' || !values[l].trim());
  if (missing.length) throw new Error(`every language is needed; missing: ${missing.join(', ')}`);
  for (const lang of all) {
    const f = path.join(DIR, lang + '.js');
    fs.writeFileSync(f, addToText(fs.readFileSync(f, 'utf8'), lang, key, values[lang], replace));
  }
  console.log((replace ? 'replaced' : 'added'), key, 'in', all.length, 'languages');
}

function cmdRebase(argv) {
  const target = argv[0] || (resolveRef('MERGE_HEAD') ? 'MERGE_HEAD' : 'origin/main');
  if (!resolveRef(target)) throw new Error(`no such ref: ${target}`);
  const mergeBase = git(['merge-base', 'HEAD', target]).trim();
  let clashed = 0;
  for (const lang of langs()) {
    const rel = `renderer/locales/${lang}.js`;
    const theirs = gitShow(target, rel);
    const ours = gitShow('HEAD', rel);
    if (theirs == null || ours == null) continue;
    const r = rebaseText(gitShow(mergeBase, rel), ours, theirs, lang);
    fs.writeFileSync(path.join(DIR, lang + '.js'), r.text);
    git(['add', rel]);
    if (r.clashes.length) { clashed += r.clashes.length; console.warn(`${lang}: kept THIS branch's value for ${r.clashes.join(', ')} (changed on both sides)`); }
  }
  console.log(`locales rebased onto ${target}${clashed ? ` (${clashed} key(s) changed on both sides: check them)` : ''}. Now: bash mac/sync-js.sh`);
}

if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'sort') cmdSort();
    else if (cmd === 'add') cmdAdd(rest);
    else if (cmd === 'rebase') cmdRebase(rest);
    else { console.error('usage: node scripts/locales.js sort | add <key> <json> [--replace] | rebase [<ref>]'); process.exit(2); }
  } catch (e) { console.error(String(e.message || e)); process.exit(1); }
}

module.exports = { parse, sortText, addToText, rebaseText, mapOf, duplicates, byKey, langs, DIR };
