#!/usr/bin/env node
'use strict';
/**
 * CALLS THAT CANNOT WORK, found by reading the pages' scripts with a parser. Two shapes that no unit test sees, since in
 * Node every require() succeeds and a missing name only throws when that line runs:
 *
 *   missingMethods(page)  `KhaytX.method()` where the page's KhaytX exports no such method, by the module's own name, a
 *                         local alias or a `() => KhaytX` helper. `W.shown(m)` in renderer/util.js was one: it passed two
 *                         reviews and every test, and threw in each list that shows a material.
 *   unknownCalls(page)    `someFunction()` that no script of the page defines, unguarded by `typeof`. Guarded too, when a
 *                         script of the page has that function and doesn't hand it out: then the guard only hides it
 *                         ("Who owes me" on Today opened every job, because logs.js kept showJobsByPayment to itself).
 *   missingBridge(page)   `hubAPI.method()` that preload.js doesn't have.
 *
 * What it can't see: modules whose exports are built in ways it can't read are left out, and so are calls through an object
 * passed as a parameter, and main's own files. `page` is a file in renderer/. `read` stands in for the disk in the tests.
 * Run: node scripts/check-calls.js
 */
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');
const walk = require('acorn-walk');
const RENDERER = path.join(__dirname, '..', 'renderer');
const onDisk = (rel) => fs.readFileSync(path.join(RENDERER, rel), 'utf8');

/** The page's scripts in order, parsed: [{ s, text, ast }]. A script that is missing or doesn't parse throws. */
function scriptsOf(page, read = onDisk) {
  const srcs = [...read(page).matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1].split('?')[0]).filter((s) => !/^https?:/.test(s));
  return srcs.map((s) => {
    const text = read(s);
    const opts = { ecmaVersion: 'latest', locations: true, allowReturnOutsideFunction: true };
    let ast;
    try { ast = acorn.parse(text, { ...opts, sourceType: 'script' }); } catch (_) { ast = acorn.parse(text, { ...opts, sourceType: 'module' }); }
    return { s, text, ast };
  });
}

/** `X.method` named without a call just before: the code asks first whether it is there. */
const askedFor = (text, method, at) => new RegExp('\\.' + method.replace(/\$/g, '\\$&') + '\\b(?!\\s*\\()').test(text.slice(Math.max(0, at - 200), at));

function missingMethods(files) {
  const GLOB = new Set(['global', 'window', 'globalThis', 'self', 'root', 'g', 'w', 'win', 'scope']);
  const exportsOf = new Map(), open = new Set();
  const keysOf = (o) => o.properties.every((p) => p.type === 'Property' && !p.computed) ? o.properties.map((p) => p.key.name || p.key.value) : null;
  for (const { ast } of files) {
    const lits = new Map(), extra = new Map(), spread = new Set();
    walk.simple(ast, {
      VariableDeclarator(n) { if (n.id.type === 'Identifier' && n.init && n.init.type === 'ObjectExpression') { const k = keysOf(n.init); if (k) lits.set(n.id.name, (lits.get(n.id.name) || []).concat({ at: n.start, keys: k })); else spread.add(n.id.name); } },
      AssignmentExpression(n) { const l = n.left; if (l.type === 'MemberExpression' && !l.computed && l.object.type === 'Identifier') { if (!extra.has(l.object.name)) extra.set(l.object.name, []); extra.get(l.object.name).push(l.property.name); } },
      CallExpression(n) { const c = n.callee; if (c.type === 'MemberExpression' && c.object.name === 'Object' && /^(assign|defineProperty|defineProperties)$/.test(c.property.name) && n.arguments[0] && n.arguments[0].type === 'Identifier') spread.add(n.arguments[0].name); },
    });
    // Two parts of a file may each have their own `api`: the one written last before this line.
    const litBefore = (name, at) => { const l = lits.get(name); return (l.filter((x) => x.at < at).pop() || l[0]).keys; };
    walk.simple(ast, { AssignmentExpression(n) {
      const l = n.left;
      if (!(l.type === 'MemberExpression' && !l.computed && l.object.type === 'Identifier' && GLOB.has(l.object.name))) return;
      const name = l.property.name; let r = n.right;
      while (r.type === 'AssignmentExpression') r = r.right;
      let keys = null;
      if (r.type === 'ObjectExpression') keys = keysOf(r);
      else if (r.type === 'Identifier' && lits.has(r.name) && !spread.has(r.name)) keys = litBefore(r.name, n.start).concat(extra.get(r.name) || []);
      if (!keys || exportsOf.has(name)) { open.add(name); return; }
      exportsOf.set(name, new Set(keys.concat(extra.get(name) || [])));
    } });
  }
  for (const n of open) exportsOf.delete(n);
  // later additions from other files: KhaytX.y = ...  /  Object.assign(KhaytX, ...)
  for (const { ast } of files) walk.simple(ast, {
    AssignmentExpression(n) { const l = n.left; if (l.type === 'MemberExpression' && !l.computed) { const o = l.object; const nm = o.type === 'Identifier' ? o.name : (o.type === 'MemberExpression' && !o.computed ? o.property.name : null); if (exportsOf.has(nm)) exportsOf.get(nm).add(l.property.name); } },
    CallExpression(n) { const c = n.callee; if (c.type === 'MemberExpression' && c.object.name === 'Object' && c.property.name === 'assign' && n.arguments[0]) { const a = n.arguments[0]; const nm = a.type === 'Identifier' ? a.name : (a.type === 'MemberExpression' && !a.computed ? a.property.name : null); exportsOf.delete(nm); } },
  });
  const modIn = (e) => { // the one module an expression can stand for, or null
    const found = new Set(); let other = false;
    (function see(x) {
      if (!x) return;
      if (x.type === 'Identifier') { if (exportsOf.has(x.name)) found.add(x.name); else if (x.name !== 'undefined') other = other; return; }
      if (x.type === 'MemberExpression' && !x.computed && x.object.type === 'Identifier' && GLOB.has(x.object.name)) { if (exportsOf.has(x.property.name)) found.add(x.property.name); else other = true; return; }
      if (x.type === 'LogicalExpression') { see(x.left); see(x.right); return; }
      if (x.type === 'ConditionalExpression') { see(x.consequent); see(x.alternate); return; }
      if (x.type === 'ParenthesizedExpression') { see(x.expression); return; }
      if (x.type === 'Literal' && x.value === null) return;
      if (x.type === 'CallExpression' && x.callee.name === 'require') return;
      if (x.type === 'ObjectExpression' && !x.properties.length) return;
      other = true;
    })(e);
    return found.size === 1 && !other ? [...found][0] : null;
  };
  const out = [];
  const BASE = new Set(Object.getOwnPropertyNames(Object.prototype));
  for (const { s, ast, text } of files) {
    const alias = new Map(), aliasFn = new Map(), dup = new Set();
    walk.simple(ast, {
      VariableDeclarator(n) {
        if (n.id.type !== 'Identifier' || !n.init) return;
        const set = (map, m) => { if (map.has(n.id.name) && map.get(n.id.name) !== m) dup.add(n.id.name); map.set(n.id.name, m); };
        if (n.init.type === 'ArrowFunctionExpression' && n.init.expression && !n.init.params.length) { const m = modIn(n.init.body); if (m) set(aliasFn, m); return; }
        const m = modIn(n.init); if (m) set(alias, m); else if (alias.has(n.id.name) || exportsOf.has(n.id.name)) dup.add(n.id.name);
      },
      FunctionDeclaration(n) { if (!n.params.length && n.body.body.length === 1 && n.body.body[0].type === 'ReturnStatement') { const m = modIn(n.body.body[0].argument); if (m) aliasFn.set(n.id.name, m); } },
    });
    // a parameter or local of the same name hides the alias: skip names declared more than once
    const declared = new Map();
    walk.full(ast, (n) => { if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier') declared.set(n.id.name, (declared.get(n.id.name) || 0) + 1); if ((n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') && n.params) n.params.forEach((p) => { if (p.type === 'Identifier') declared.set(p.name, (declared.get(p.name) || 0) + 2); }); });
    walk.simple(ast, { CallExpression(n) {
      const c = n.callee;
      if (c.type !== 'MemberExpression' || c.computed || c.optional || n.optional) return;
      const o = c.object; let mod = null;
      if (o.type === 'Identifier') { if (exportsOf.has(o.name) && !declared.has(o.name)) mod = o.name; else if (alias.has(o.name) && !dup.has(o.name) && declared.get(o.name) === 1) mod = alias.get(o.name); }
      else if (o.type === 'MemberExpression' && !o.computed && o.object.type === 'Identifier' && GLOB.has(o.object.name) && exportsOf.has(o.property.name)) mod = o.property.name;
      else if (o.type === 'CallExpression' && o.callee.type === 'Identifier' && !o.arguments.length && aliasFn.has(o.callee.name) && !dup.has(o.callee.name)) mod = aliasFn.get(o.callee.name);
      if (!mod) return;
      const m = c.property.name;
      if (exportsOf.get(mod).has(m) || BASE.has(m) || askedFor(text, m, n.start)) return;
      out.push({ call: `${mod}.${m}`, at: `${s}:${n.loc.start.line}`, line: text.split('\n')[n.loc.start.line - 1].trim().slice(0, 150) });
    } });
  }
  return { modules: exportsOf.size, calls: out };
}

function unknownCalls(files) {
  const BUILT = new Set(Object.getOwnPropertyNames(globalThis).concat(['window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'location', 'history', 'fetch', 'alert', 'confirm', 'prompt', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'getComputedStyle', 'matchMedia', 'Image', 'FileReader', 'Blob', 'File', 'URL', 'URLSearchParams', 'FormData', 'Worker', 'CustomEvent', 'Event', 'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'DOMParser', 'XMLSerializer', 'Notification', 'Audio', 'crypto', 'performance', 'indexedDB', 'caches', 'self', 'top', 'parent', 'open', 'close', 'print', 'focus', 'blur', 'scrollTo', 'scrollBy', 'atob', 'btoa', 'AbortController', 'TextEncoder', 'TextDecoder', 'HTMLElement', 'Element', 'Node', 'NodeFilter', 'CSS', 'screen', 'innerWidth', 'innerHeight', 'devicePixelRatio', 'addEventListener', 'removeEventListener', 'dispatchEvent', 'createImageBitmap', 'OffscreenCanvas', 'Path2D', 'ImageData', 'DOMRect', 'DOMMatrix', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'DragEvent', 'ClipboardItem', 'structuredClone', 'queueMicrotask', 'reportError', 'module', 'require', 'exports', 'arguments', 'undefined', 'HTMLInputElement', 'HTMLCanvasElement', 'HTMLImageElement', 'HTMLSelectElement', 'HTMLTextAreaElement', 'SVGElement', 'Option', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'BroadcastChannel', 'speechSynthesis', 'SpeechSynthesisUtterance', 'ShadowRoot', 'customElements', 'visualViewport', 'origin', 'name', 'status', 'event', 'length', 'frames', 'scrollX', 'scrollY', 'pageXOffset', 'pageYOffset', 'outerWidth', 'outerHeight', 'isSecureContext', 'TextMetrics', 'Range', 'Selection', 'getSelection', 'DataTransfer', 'MediaRecorder', 'AudioContext', 'webkitAudioContext', 'ImageBitmap', 'CompressionStream', 'DecompressionStream', 'ReadableStream', 'WritableStream', 'Response', 'Request', 'Headers', 'PerformanceObserver', 'IDBKeyRange', 'DOMException', 'HTMLVideoElement', 'HTMLAnchorElement', 'HTMLButtonElement', 'HTMLFormElement', 'Document', 'Window', 'Text', 'Comment', 'DocumentFragment', 'InputEvent', 'FocusEvent', 'WheelEvent', 'TouchEvent', 'ErrorEvent', 'PromiseRejectionEvent', 'StorageEvent', 'HashChangeEvent', 'PopStateEvent', 'BeforeUnloadEvent', 'AnimationEvent', 'TransitionEvent', 'CSSStyleSheet', 'FontFace', 'Intl', 'WebAssembly', 'SharedArrayBuffer', 'Atomics', 'process', 'Buffer', 'global', '__dirname', '__filename']));
  const GLOB = new Set(['global', 'window', 'globalThis', 'self', 'root', 'g', 'w', 'win', 'scope', 'ctx']);
  const pageGlobals = new Set();
  function pat(n, out) { if (!n) return; if (n.type === 'Identifier') out.add(n.name); else if (n.type === 'ObjectPattern') n.properties.forEach((p) => pat(p.value || p.argument, out)); else if (n.type === 'ArrayPattern') n.elements.forEach((e) => pat(e, out)); else if (n.type === 'AssignmentPattern') pat(n.left, out); else if (n.type === 'RestElement') pat(n.argument, out); }
  for (const { ast } of files) {
    for (const n of ast.body) {
      if (n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') pageGlobals.add(n.id.name);
      if (n.type === 'VariableDeclaration') n.declarations.forEach((d) => pat(d.id, pageGlobals));
    }
    // object literals by name, for Object.assign(global, api)
    const lits = new Map();
    walk.simple(ast, { VariableDeclarator(n) { if (n.id.type === 'Identifier' && n.init && n.init.type === 'ObjectExpression') lits.set(n.id.name, n.init); } });
    const keys = (o) => o.properties.forEach((p) => { if (p.key) pageGlobals.add(p.key.name || p.key.value); });
    walk.simple(ast, {
      AssignmentExpression(n) {
        const l = n.left;
        if (l.type === 'MemberExpression' && l.object.type === 'Identifier' && GLOB.has(l.object.name)) pageGlobals.add(l.computed ? (l.property.value || '') : l.property.name);
        if (l.type === 'Identifier') pageGlobals.add(l.name);   // an implicit or outer assignment: counted as defined
      },
      CallExpression(n) {
        const c = n.callee;
        if (c.type === 'MemberExpression' && c.object.name === 'Object' && c.property.name === 'assign' && n.arguments[0] && n.arguments[0].type === 'Identifier' && GLOB.has(n.arguments[0].name)) {
          for (const a of n.arguments.slice(1)) { if (a.type === 'ObjectExpression') keys(a); else if (a.type === 'Identifier' && lits.has(a.name)) keys(lits.get(a.name)); }
        }
      },
    });
  }
  // The functions a script keeps to itself: those standing directly in the function it is wrapped in.
  const kept = new Set();
  for (const { ast } of files) for (const n of ast.body) {
    const call = n.type === 'ExpressionStatement' && (n.expression.type === 'UnaryExpression' ? n.expression.argument : n.expression);
    const c = call && call.type === 'CallExpression' && call.callee;
    const body = c && (c.type === 'MemberExpression' ? c.object : c).body;
    if (body && body.type === 'BlockStatement') for (const x of body.body) if (x.type === 'FunctionDeclaration') kept.add(x.id.name);
  }
  const isFn = (n) => n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';
  const out = new Map();
  for (const { s, ast, text } of files) {
    const guarded = new Set([...text.matchAll(/typeof\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
    const scopeOf = new Map();
    const decls = (fn) => {
      if (scopeOf.has(fn)) return scopeOf.get(fn);
      const set = new Set();
      if (fn.params) fn.params.forEach((p) => pat(p, set));
      if (fn.id) set.add(fn.id.name);
      walk.full(fn.type === "Program" ? fn : (fn.body || fn), (n) => {
        if (n.type === 'VariableDeclarator') pat(n.id, set);
        if ((n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration' || n.type === 'FunctionExpression' || n.type === 'ClassExpression') && n.id) set.add(n.id.name);
        if (n.type === 'CatchClause' && n.param) pat(n.param, set);
        if (isFn(n) && n !== fn && n.params) n.params.forEach((p) => pat(p, set));   // coarse: inner params count too
      });
      scopeOf.set(fn, set); return set;
    };
    const top = decls(ast);
    walk.ancestor(ast, {
      CallExpression(n, anc) {
        if (n.callee.type !== 'Identifier') return;
        const name = n.callee.name;
        if (BUILT.has(name) || pageGlobals.has(name) || (guarded.has(name) && !kept.has(name)) || top.has(name)) return;
        for (const a of anc) if (isFn(a) && decls(a).has(name)) return;
        const k = name; if (!out.has(k)) out.set(k, []); out.get(k).push(s + ':' + n.loc.start.line);
      },
    });
  }
  return out;
}

/** Every method the page asks of the bridge, against the names preload.js gives it. */
function missingBridge(files, preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8')) {
  const has = new Set();
  walk.simple(acorn.parse(preload, { ecmaVersion: 'latest', sourceType: 'script' }), { Property(n) { if (!n.computed) has.add(n.key.name || n.key.value); } });
  const asked = new Set(), out = [];
  for (const { s, text, ast } of files) walk.simple(ast, { CallExpression(n) {
    const c = n.callee.type === 'ChainExpression' ? n.callee.expression : n.callee;
    if (c.type !== 'MemberExpression' || c.computed) return;
    const o = c.object;
    const name = o.type === 'Identifier' ? o.name : (o.type === 'MemberExpression' && !o.computed ? o.property.name : '');
    if (name !== 'hubAPI') return;
    asked.add(c.property.name);
    // `hubAPI.x?.()` says itself that x may be missing.
    if (!has.has(c.property.name) && !n.optional && !askedFor(text, c.property.name, n.start)) out.push({ call: 'hubAPI.' + c.property.name, at: `${s}:${n.loc.start.line}` });
  } });
  return { asked: asked.size, calls: out };
}

module.exports = { scriptsOf, missingMethods, unknownCalls, missingBridge, onDisk };

if (require.main === module) {
  for (const page of ['index.html', 'bedready.html']) {
    const files = scriptsOf(page), m = missingMethods(files), u = unknownCalls(files), b = missingBridge(files);
    for (const c of m.calls) console.log(`${c.call}  ${c.at}  ${c.line}`);
    for (const [k, v] of [...u].sort()) console.log(`${k}()  ${v.slice(0, 4).join(' ')}${v.length > 4 ? ' +' + (v.length - 4) : ''}`);
    for (const c of b.calls) console.log(`${c.call}  ${c.at}`);
    console.log(`-- ${page}: ${files.length} scripts, ${m.modules} modules read, ${b.asked} bridge methods; ${m.calls.length} + ${u.size} + ${b.calls.length} found`);
  }
}
