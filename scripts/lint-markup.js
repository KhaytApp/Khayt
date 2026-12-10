#!/usr/bin/env node
'use strict';
/**
 * MARKUP LINT (markup hardening PR B, Dec 10): every place the renderer writes markup — an assignment
 * to innerHTML / outerHTML, insertAdjacentHTML(…, markup), document.write(markup) — is read as a
 * syntax tree, and each value it interpolates is judged:
 *
 *   SAFE   an html`…` result (lib/html-tag.js), rawHtml(…), escapeHtml(…) and the other escapers,
 *          a translation t(…) (the locale files are checked separately), a number literal, a value
 *          that cannot be text (Number(…), .toFixed(…), .length, a count), a nested template whose
 *          own values are all safe, or a ternary / || / ?? / && whose branches all are;
 *   OPEN   anything else: a variable, a property, a call not on the list. Often it is markup built
 *          elsewhere and escaped there; the lint cannot tell, so the way to say so is html`…`.
 *
 * Warn mode (the default): it prints every open value as file:line and exits 0. The ceiling in
 * test/markup-lint.test.js holds the total at what it is today, so it can only go down; at 0 the test
 * becomes the error. `--json` prints the findings as JSON; `--strict` exits 1 on any.
 *   node scripts/lint-markup.js [--json] [--strict] [files…]
 */
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');
const walk = require('acorn-walk');

const ROOT = path.join(__dirname, '..');
const ESCAPERS = new Set(['escapeHtml', 'esc', 'escapeAttr', 'escAttr', 'attr', 'lanEscapeHtml', 'safeImageSrc', 'safeHttpUrl',
  'safeCssColor', 'rawHtml', 'scriptSafeJson', 'scriptJson', 'encodeURIComponent']);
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
      if (ESCAPERS.has(last) || TRANSLATE.has(n) || NUMERIC.has(n)) return true;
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
    try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module', locations: true }); } catch (e2) { return [{ file, line: 0, sink: 'parse', what: e2.message }]; }
  }
  const out = [];
  const rel = path.relative(ROOT, file);
  const report = (sink, value) => {
    for (const p of openParts(value)) out.push({ file: rel, line: p.loc.start.line, sink, what: src.slice(p.start, Math.min(p.end, p.start + 80)) });
  };
  walk.simple(ast, {
    AssignmentExpression(n) {
      if (n.left.type === 'MemberExpression' && !n.left.computed && (n.left.property.name === 'innerHTML' || n.left.property.name === 'outerHTML')) {
        report(n.left.property.name, n.right);
      }
    },
    CallExpression(n) {
      const name = calleeName(n.callee);
      if (name.endsWith('insertAdjacentHTML')) report('insertAdjacentHTML', n.arguments[1]);
      else if (name === 'document.write' || name === 'document.writeln') report(name, n.arguments[0]);
    },
  });
  return out;
}

function files(args) {
  const named = args.filter((a) => !a.startsWith('--'));
  if (named.length) return named.map((f) => path.resolve(f));
  const dir = path.join(ROOT, 'renderer');
  return fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f)).sort();
}

function run(args) {
  const findings = files(args).flatMap(lintFile);
  return findings;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const findings = run(args);
  if (args.includes('--json')) process.stdout.write(JSON.stringify(findings, null, 1) + '\n');
  else {
    for (const f of findings) console.log(`${f.file}:${f.line}  ${f.sink}  ${f.what.replace(/\s+/g, ' ')}`);
    console.log(`markup lint: ${findings.length} open value(s) in markup (warn: use html\`…\` or escape)`);
  }
  if (args.includes('--strict') && findings.length) process.exit(1);
}

module.exports = { lintFile, run, safe };
