'use strict';
// Markup hardening PR B: the html`` tag escapes by default, and the markup lint only goes down.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const H = require('../lib/html-tag.js');
const L = require('../scripts/lint-markup.js');

test('html`` escapes every value, nests, takes arrays, and drops null/undefined/false', () => {
  const name = '<b>"Ali" & \'Co\'</b>';
  assert.equal(String(H.html`<li title="${name}">${name}</li>`),
    '<li title="&lt;b&gt;&quot;Ali&quot; &amp; &#39;Co&#39;&lt;/b&gt;">&lt;b&gt;&quot;Ali&quot; &amp; &#39;Co&#39;&lt;/b&gt;</li>');
  const inner = H.html`<b>${'x<'}</b>`;
  assert.equal(String(H.html`<p>${inner}</p>`), '<p><b>x&lt;</b></p>', 'a nested html result is markup');
  assert.equal(String(H.html`<ul>${['a<', H.html`<i>b</i>`]}</ul>`), '<ul>a&lt;<i>b</i></ul>');
  assert.equal(String(H.html`${null}${undefined}${false}${0}`), '0');
  assert.equal(String(H.html`${H.rawHtml('<svg/>')}`), '<svg/>', 'rawHtml is the one way to say markup');
  assert.equal(`${H.html`<a>${1}</a>`}`, '<a>1</a>', 'a template literal reads it as its markup');
});

test('the lint judges what it should', () => {
  const tmp = path.join(os.tmpdir(), 'markup-lint-fixture-' + process.pid + '.js');
  fs.writeFileSync(tmp, [
    'el.innerHTML = `<p>${name}</p>`;',
    'el.innerHTML = `<p>${escapeHtml(name)}</p>`;',
    'el.innerHTML = html`<p>${name}</p>`;',
    'el.innerHTML = `<p>${t("k")} ${n.toFixed(2)} ${list.length}</p>`;',
    'el.innerHTML = `${rows.map((r) => html`<li>${r}</li>`).join("")}`;',
    'el.insertAdjacentHTML("beforeend", `<b>${x}</b>`);',
    'el.innerHTML = ok ? `<i>${escapeHtml(a)}</i>` : "";',
  ].join('\n'));
  const found = L.lintFile(tmp);
  fs.unlinkSync(tmp);
  assert.deepEqual(found.map((f) => [f.line, f.sink]), [[1, 'innerHTML'], [6, 'insertAdjacentHTML']]);
});

// THE RATCHET: the open values in the renderer's markup today. It may only go down; lower it as screens
// move to html``. At 0, `npm run lint:markup -- --strict` joins the required checks.
const CEILING = 614;
test(`the renderer has no more open values in markup than it did (${CEILING})`, () => {
  const n = L.run([]).length;
  assert.ok(n <= CEILING, `${n} open values in markup, above the ceiling ${CEILING}: use html\`…\` or escape the new ones (npm run lint:markup lists them)`);
});

test('both windows load the tag before util.js', () => {
  for (const f of ['renderer/index.html', 'renderer/bedready.html']) {
    assert.match(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), /<script src="\.\.\/lib\/html-tag\.js"><\/script>\n<script src="util\.js"><\/script>/, f);
  }
});
