'use strict';
// Markup hardening PR B: the html`` tag escapes by default, and the markup lint only goes down, file by file.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('../lib/html-tag.js');
const L = require('../scripts/lint-markup.js');

test('html`` escapes every value, nests, takes arrays, and drops null/undefined/false', () => {
  const name = '<b>"Ali" & \'Co\' `x`</b>';
  assert.equal(String(H.html`<li title="${name}">${name}</li>`),
    '<li title="&lt;b&gt;&quot;Ali&quot; &amp; &#39;Co&#39; &#96;x&#96;&lt;/b&gt;">&lt;b&gt;&quot;Ali&quot; &amp; &#39;Co&#39; &#96;x&#96;&lt;/b&gt;</li>');
  const inner = H.html`<b>${'x<'}</b>`;
  assert.equal(String(H.html`<p>${inner}</p>`), '<p><b>x&lt;</b></p>', 'a nested html result is markup');
  assert.equal(String(H.html`<ul>${['a<', H.html`<i>b</i>`]}</ul>`), '<ul>a&lt;<i>b</i></ul>');
  assert.equal(String(H.html`${null}${undefined}${false}${0}`), '0');
  assert.equal(String(H.html`${H.rawHtml('<svg/>')}`), '<svg/>', 'rawHtml is the one way to say markup');
  assert.equal(`${H.html`<a>${1}</a>`}`, '<a>1</a>', 'a template literal reads it as its markup');
});

test('#3228 review: a result cannot be changed or forged, and the class is not exported', () => {
  const r = H.html`<b>${'x'}</b>`;
  assert.ok(Object.isFrozen(r));
  try { r.__html = '<i>changed</i>'; } catch (e) { /* strict mode throws; either way it holds */ }
  assert.equal(String(r), '<b>x</b>');
  assert.equal(H.SafeHtml, undefined, 'rawHtml is the only way to vouch');
  const forged = JSON.parse('{"__html":"<img src=x>"}');
  assert.equal(String(H.html`${forged}`), '[object Object]', 'a parsed object is a value, escaped, never markup');
  assert.equal(H.isSafeHtml(forged), false);
});

test('the lint judges what it should', () => {
  const tmp = path.join(os.tmpdir(), 'markup-lint-fixture-' + process.pid + '.js');
  fs.writeFileSync(tmp, [
    /* 1 open  */ 'el.innerHTML = `<p>${name}</p>`;',
    /* 2 safe  */ 'el.innerHTML = `<p>${escapeHtml(name)}</p>`;',
    /* 3 safe  */ 'el.innerHTML = html`<p>${name}</p>`;',
    /* 4 safe  */ 'el.innerHTML = `<p>${t("k")} ${n.toFixed(2)} ${list.length}</p>`;',
    /* 5 safe  */ 'el.innerHTML = `${rows.map((r) => html`<li>${r}</li>`).join("")}`;',
    /* 6 open  */ 'el.insertAdjacentHTML("beforeend", `<b>${x}</b>`);',
    /* 7 safe  */ 'el.innerHTML = ok ? `<i>${escapeHtml(a)}</i>` : "";',
    /* 8 open  */ 'el.innerHTML = `<p>${t("k", { n: name })}</p>`;',
    /* 9 open  */ 'el.innerHTML = `<p>${t(key)}</p>`;',
    /* 10 open */ "el['innerHTML'] = name;",
    /* 11 open */ 'el.setHTMLUnsafe(name);',
    /* 12 open */ 'frame.srcdoc = name;',
    /* 13 open */ 'range.createContextualFragment(name);',
    /* 14 open */ 'new DOMParser().parseFromString(name, "text/html");',
    /* 15 open */ 'Object.assign(el, { innerHTML: name });',
    /* 16 raw  */ 'el.innerHTML = html`${rawHtml(svg)}`;',
    /* 17 open */ 'el.innerHTML = `<p>${obj.attr(name)}</p>`;',
  ].join('\n'));
  const found = L.lintFile(tmp);
  fs.unlinkSync(tmp);
  assert.deepEqual(found.map((f) => [f.line, f.sink]), [
    [1, 'innerHTML'], [6, 'insertAdjacentHTML'], [8, 'innerHTML'], [9, 'innerHTML'], [10, 'innerHTML'],
    [11, 'setHTMLUnsafe'], [12, 'srcdoc'], [13, 'createContextualFragment'], [14, 'parseFromString'],
    [15, 'Object.assign innerHTML'], [16, 'rawHtml'], [17, 'innerHTML'],
  ]);
});

test('a file the lint cannot read fails, never counts as one finding', () => {
  const tmp = path.join(os.tmpdir(), 'markup-lint-broken-' + process.pid + '.js');
  fs.writeFileSync(tmp, 'el.innerHTML = `<p>${');
  try { assert.throws(() => L.lintFile(tmp), /cannot parse/); } finally { fs.unlinkSync(tmp); }
});

// THE RATCHET, FILE BY FILE (#3228 review): each renderer file (themes and Bed Ready included) may hold
// no more open values and rawHtml uses than test/fixtures/markup-lint-baseline.json says, so fixing one
// place cannot pay for a new one in another. Lower it with `node scripts/lint-markup.js --write-baseline`
// as screens move to html``. At 0 everywhere, `npm run lint:markup -- --strict` joins the required checks.
test('no renderer file has more open values in markup than its baseline', () => {
  const baseline = JSON.parse(fs.readFileSync(L.BASELINE, 'utf8'));
  const now = L.perFile(L.run([]));
  const over = Object.keys(now).filter((f) => now[f] > (baseline[f] || 0)).map((f) => `${f}: ${now[f]} (baseline ${baseline[f] || 0})`);
  assert.deepEqual(over, [], 'use html`…` or escape the new ones (npm run lint:markup lists them)');
});

// ARIA STATES (#3266 review): html`` writes false as nothing, so aria-checked="${on}" reads "" when off.
test('an ARIA state slot in html`` must be a visible string: String(…), a ternary, a literal or a template', () => {
  assert.equal(String(H.html`<b aria-checked="${false}">`), '<b aria-checked="">', 'the trap itself');
  const tmp = path.join(os.tmpdir(), 'markup-lint-aria-' + process.pid + '.js');
  fs.writeFileSync(tmp, [
    /* 1 fail */ 'a = html`<button aria-checked="${on}">`;',
    /* 2 fail */ 'a = html`<div aria-expanded="${!collapsed}" aria-label="${t("k")}">`;',
    /* 3 fail */ "a = html`<i aria-hidden='${hide}'>`;",
    /* 4 fail */ 'a = html`<li aria-selected=${i === cur}>`;',
    /* 5 ok   */ 'a = html`<button aria-checked="${String(!!on)}">`;',
    /* 6 ok   */ 'a = html`<button aria-pressed="${sel ? "true" : "false"}">`;',
    /* 7 ok   */ 'a = html`<a aria-current="${"page"}" aria-label="${name}" data-on="${on}">`;',
    /* 8 ok   */ 'a = `<button aria-checked="${on}">`;   // not html``: prints "false" itself',
    /* 9 fail */ 'a = html`<p>${x}</p><b aria-disabled="${off}"></b>`;',
    /* 10 ok  */ 'a = svg`<g aria-hidden="${hide}">`;   // another tag: not ours to judge',
  ].join('\n'));
  try {
    const got = L.ariaStates(tmp).map((f) => [f.line, f.what]);
    assert.deepEqual(got, [
      [1, 'aria-checked="${on}"'], [2, 'aria-expanded="${!collapsed}"'], [3, 'aria-hidden="${hide}"'],
      [4, 'aria-selected="${i === cur}"'], [9, 'aria-disabled="${off}"'],
    ]);
    // `npm run lint:markup` fails on one, in its default (warn) mode too.
    const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'lint-markup.js'), tmp], { encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /aria-state {2}aria-checked="\$\{on\}"/);
  } finally { fs.unlinkSync(tmp); }
});

test('no renderer file writes an ARIA state from a bare value inside html``', () => {
  const found = L.runAria([]).map((f) => `${f.file}:${f.line} ${f.what}`);
  assert.deepEqual(found, [], 'write String(…) or a ternary (npm run lint:markup lists them)');
});

test('both windows load the tag before util.js', () => {
  for (const f of ['renderer/index.html', 'renderer/bedready.html']) {
    assert.match(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), /<script src="\.\.\/lib\/html-tag\.js"><\/script>\n<script src="util\.js"><\/script>/, f);
  }
});
