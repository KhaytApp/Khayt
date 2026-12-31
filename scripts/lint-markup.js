#!/usr/bin/env node
'use strict';
/**
 * MARKUP LINT (markup hardening PR B, Dec 10): every place the renderer (renderer/**, themes and Bed
 * Ready included) writes markup is read as a syntax tree, and each value it puts there is judged.
 *
 * THE SINKS: an assignment to innerHTML / outerHTML / srcdoc (also el['innerHTML']), Object.assign(el,
 * { innerHTML: … }), insertAdjacentHTML(…, markup), setHTMLUnsafe(markup),
 * createContextualFragment(markup), parseFromString(markup, …), document.write(ln)(markup).
 *
 *   SAFE   an html`…` result (lib/html-tag.js), escapeHtml(…) and the other escapers, a translation
 *          t('key') WITH NO VARIABLES (i18n substitutes variables unescaped, so t('k', { … }) is open),
 *          a number literal, a value that cannot be text (Number(…), .toFixed(…), .length), a nested
 *          template whose own values are all safe, or a ternary / || / ?? / && whose branches all are;
 *   OPEN   anything else: a variable, a property, a call not on the list. Often it is markup built
 *          elsewhere and escaped there; the lint cannot tell, so the way to say so is html`…`.
 *   RAW    every rawHtml(…) call, wherever it is: the one way to vouch for markup, so each is counted.
 *
 * Warn mode (the default): it prints every finding as file:line and exits 0. The per-file baseline in
 * test/fixtures/markup-lint-baseline.json (test/markup-lint.test.js) holds each file at what it is
 * today, so fixing one place cannot pay for a new one elsewhere; a file that does not parse fails the
 * test. `--json` prints the findings as JSON; `--strict` exits 1 on any; `--write-baseline` rewrites
 * the baseline (only ever to lower it: the test refuses a rise).
 *   node scripts/lint-markup.js [--json] [--strict] [--write-baseline] [files…]
 */
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');
const walk = require('acorn-walk');

const ROOT = path.join(__dirname, '..');
const ESCAPERS = new Set(['escapeHtml', 'esc', 'escapeAttr', 'escAttr', 'attr', 'lanEscapeHtml', 'safeImageSrc', 'safeHttpUrl',
  'safeCssColor', 'countPhraseHtml', 'approxHtml', 'reportNotesHtml', 'scriptSafeJson', 'scriptJson', 'encodeURIComponent']);
const TRANSLATE = new Set(['t', 'tr', 'tt', '_t']);
const NUMERIC = new Set(['Number', 'parseInt', 'parseFloat', 'Math.round', 'Math.floor', 'Math.ceil', 'Math.max', 'Math.min', 'Math.abs']);
const NUMERIC_METHODS = new Set(['toFixed', 'toPrecision']);

const calleeName = (c) => (c.type === 'Identifier' ? c.name
  : c.type === 'MemberExpression' && !c.computed ? (calleeName(c.object) ? calleeName(c.object) + '.' : '') + c.property.name : '');

function safe(node) {
  if (!node) return true;
  switch (node.type) {
    case 'Literal': return true;   // a literal in the source is the author's own markup
    case 'TemplateLiteral': return node.expressions.every(safe);
    case 'TaggedTemplateExpression': return node.tag.type === 'Identifier' && node.tag.name === 'html';
    case 'ConditionalExpression': return safe(node.consequent) && safe(node.alternate);
    case 'LogicalExpression': return safe(node.left) && safe(node.right);
    case 'BinaryExpression': return node.operator === '+' ? safe(node.left) && safe(node.right) : true;   // arithmetic is a number
    case 'UnaryExpression': return true;
    case 'MemberExpression': return !node.computed && node.property.name === 'length';
    case 'CallExpression': {
      const n = calleeName(node.callee);
      const last = n.split('.').pop();
      // An escaper called by its own name (or as Khayt*.name): a method that merely shares the name on
      // some other object (obj.attr(x)) is not one.
      const own = node.callee.type === 'Identifier' || (node.callee.type === 'MemberExpression' && /^Khayt/.test(calleeName(node.callee.object)));
      if ((own && ESCAPERS.has(last)) || NUMERIC.has(n)) return true;
      // A translation is safe only for a key written in the source and no variables: i18n substitutes
      // variables unescaped and gives the key back on a miss (#3228 review).
      if (TRANSLATE.has(n)) return node.arguments.length === 1 && node.arguments[0].type === 'Literal' && typeof node.arguments[0].value === 'string';
      // rawHtml is the author vouching; it is counted on its own (RAW), not judged here.
      if (last === 'rawHtml') return true;
      if (NUMERIC_METHODS.has(last)) return true;
      if (last === 'join' && node.callee.type === 'MemberExpression') return safeArray(node.callee.object);
      return false;
    }
    default: return false;
  }
}
/** rows.map((r) => html`…`).join('') and the like: safe when the mapper returns something safe. */
function safeArray(node) {
  if (node && node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.property.name === 'map') {
    const fn = node.arguments[0];
    if (fn && (fn.type === 'ArrowFunctionExpression' || fn.type === 'FunctionExpression')) {
      if (fn.body.type !== 'BlockStatement') return safe(fn.body);
      const rets = [];
      walk.simple(fn.body, { ReturnStatement(r) { rets.push(r.argument); } });
      return rets.length > 0 && rets.every(safe);
    }
  }
  return false;
}

function openParts(value) {
  if (!value) return [];
  if (value.type === 'TemplateLiteral') return value.expressions.filter((e) => !safe(e));
  if (safe(value)) return [];
  return [value];
}

function lintFile(file) {
  const src = fs.readFileSync(file, 'utf8');
  let ast;
  try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', locations: true, allowHashBang: true }); } catch (e) {
    try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true }); } catch (e2) {
      // Not a finding to count: a file the lint cannot read is a file it cannot vouch for (#3228 review).
      const err = new Error('markup lint cannot parse ' + path.relative(ROOT, file) + ': ' + e2.message);
      err.parse = true;
      throw err;
    }
  }
  const out = [];
  const rel = path.relative(ROOT, file);
  const report = (sink, value) => {
    for (const p of openParts(value)) out.push({ file: rel, line: p.loc.start.line, sink, what: src.slice(p.start, Math.min(p.end, p.start + 80)) });
  };
  const SINK_PROPS = new Set(['innerHTML', 'outerHTML', 'srcdoc']);
  const propName = (m) => (m.type !== 'MemberExpression' ? null
    : !m.computed ? m.property.name
      : m.property.type === 'Literal' && typeof m.property.value === 'string' ? m.property.value : null);
  walk.simple(ast, {
    AssignmentExpression(n) {
      const prop = propName(n.left);
      if (prop && SINK_PROPS.has(prop)) report(prop, n.right);
    },
    CallExpression(n) {
      const name = calleeName(n.callee);
      const last = n.callee.type === 'MemberExpression' ? propName(n.callee) : name;
      if (last === 'insertAdjacentHTML') report('insertAdjacentHTML', n.arguments[1]);
      else if (last === 'setHTMLUnsafe' || last === 'createContextualFragment' || last === 'parseFromString') report(last, n.arguments[0]);
      else if (name === 'document.write' || name === 'document.writeln') report(name, n.arguments[0]);
      else if (name === 'Object.assign') {
        for (const a of n.arguments.slice(1)) {
          if (a && a.type === 'ObjectExpression') {
            for (const pr of a.properties) {
              const key = pr.type === 'Property' ? (pr.key.type === 'Identifier' ? pr.key.name : pr.key.value) : null;
              if (key && SINK_PROPS.has(key)) report('Object.assign ' + key, pr.value);
            }
          }
        }
      }
      // Every rawHtml(…) is counted: vouching for markup is allowed, but never silently.
      if (last === 'rawHtml' || name === 'rawHtml') out.push({ file: rel, line: n.loc.start.line, sink: 'rawHtml', what: src.slice(n.start, Math.min(n.end, n.start + 80)) });
    },
  });
  return out;
}

/**
 * ARIA STATES IN html`` (#3266 review): the tag writes a bare `false` as nothing, so
 * html`<button aria-checked="${on}">` reads aria-checked="" when it is off, and a screen reader
 * hears neither state. Inside an html`` template, a slot that IS the value of an ARIA state
 * attribute must be a string the author can see: String(…), a ternary, a string literal or a
 * template. Not part of the baseline: any one of these fails (test/markup-lint.test.js).
 */
const ARIA_STATES = ['checked', 'pressed', 'expanded', 'selected', 'hidden', 'disabled', 'current', 'busy',
  'invalid', 'modal', 'multiselectable', 'readonly', 'required', 'grabbed', 'atomic', 'multiline'];
const ARIA_SLOT = new RegExp(`\\saria-(?:${ARIA_STATES.join('|')})=["']?$`);
function stringValued(node) {
  if (node.type === 'Literal') return typeof node.value === 'string';
  if (node.type === 'TemplateLiteral' || node.type === 'ConditionalExpression') return true;
  if (node.type === 'TaggedTemplateExpression') return true;
  return node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'String';
}
function ariaStates(file) {
  const src = fs.readFileSync(file, 'utf8');
  let ast;
  try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', locations: true, allowHashBang: true }); } catch (e) {
    ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
  }
  const rel = path.relative(ROOT, file);
  const out = [];
  walk.simple(ast, {
    TaggedTemplateExpression(n) {
      if (n.tag.type !== 'Identifier' || n.tag.name !== 'html') return;
      n.quasi.expressions.forEach((e, i) => {
        const before = n.quasi.quasis[i].value.raw;
        if (ARIA_SLOT.test(before) && !stringValued(e)) {
          out.push({ file: rel, line: e.loc.start.line, sink: 'aria-state', what: before.match(/aria-[\w-]+/g).pop() + '="${' + src.slice(e.start, Math.min(e.end, e.start + 60)) + '}"' });
        }
      });
    },
  });
  return out;
}

/** Every .js under renderer/ (themes, Bed Ready), but not the locale data files. */
function rendererFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'locales' && e.name !== 'node_modules') out.push(...rendererFiles(p)); }
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}
function files(args) {
  const named = args.filter((a) => !a.startsWith('--'));
  if (named.length) return named.map((f) => path.resolve(f));
  return rendererFiles(path.join(ROOT, 'renderer')).sort();
}

function run(args) {
  return files(args || []).flatMap(lintFile);
}
function runAria(args) {
  return files(args || []).flatMap(ariaStates);
}

/** Findings counted per file (the baseline's shape). */
function perFile(findings) {
  const c = {};
  for (const f of findings) c[f.file] = (c[f.file] || 0) + 1;
  return Object.fromEntries(Object.keys(c).sort().map((k) => [k, c[k]]));
}

const BASELINE = path.join(ROOT, 'test', 'fixtures', 'markup-lint-baseline.json');

if (require.main === module) {
  const args = process.argv.slice(2);
  const findings = run(args);
  if (args.includes('--write-baseline')) {
    fs.writeFileSync(BASELINE, JSON.stringify(perFile(findings), null, 1) + '\n');
    console.log('wrote ' + path.relative(ROOT, BASELINE));
  } else if (args.includes('--json')) process.stdout.write(JSON.stringify(findings, null, 1) + '\n');
  else {
    for (const f of findings) console.log(`${f.file}:${f.line}  ${f.sink}  ${f.what.replace(/\s+/g, ' ')}`);
    const raw = findings.filter((f) => f.sink === 'rawHtml').length;
    console.log(`markup lint: ${findings.length - raw} open value(s) in markup, ${raw} rawHtml use(s) (warn: use html\`…\` or escape)`);
  }
  // ARIA states in html`` fail in every mode: there is no baseline to hold them at.
  const aria = runAria(args);
  for (const f of aria) console.log(`${f.file}:${f.line}  aria-state  ${f.what.replace(/\s+/g, ' ')}  (write String(…) or a ternary: html\`\` writes false as nothing)`);
  if (aria.length) process.exitCode = 1;
  if (args.includes('--strict') && findings.length) process.exit(1);
}

module.exports = { lintFile, run, safe, perFile, BASELINE, ariaStates, runAria, ARIA_STATES };
