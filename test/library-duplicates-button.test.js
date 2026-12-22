'use strict';
// Mac file page 44, frame F: "Duplicates · n" beside Library Health, and a card's "Compare →".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../lib/library-health.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('n is what Health\'s Same file and Looks the same sections count, on any library', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let run = 0; run < 200; run++) {
    const models = Array.from({ length: 2 + Math.floor(rnd() * 25) }, (_, i) => ({
      id: 'm' + i, presence: 'here', title: 'M' + i,
      contentHash: rnd() < 0.6 ? 'h' + Math.floor(rnd() * 6) : null,
      geometryKey: rnd() < 0.6 ? 'mesh:' + Math.floor(rnd() * 5) + ':v1' : null,
      archived: rnd() < 0.1,
      notDuplicateOf: rnd() < 0.15 ? ['m' + Math.floor(rnd() * 5)] : [],
    }));
    const live = models.filter((m) => !m.archived);
    const d = H.duplicates(live);
    const n = d.sameFile.flat().length + d.looksSame.flat().length;
    const health = H.groups(models, [], []).filter((g) => g.kind === 'sameFile' || g.kind === 'looksSame').reduce((s, g) => s + g.count, 0);
    assert.equal(n, health, `run ${run}`);
  }
});

test('the button, the card link and Health opening on duplicates are wired (source)', () => {
  const pf = read('renderer/printfiles.js');
  assert.match(pf, /\$\{isGallery \|\| !_LH\(\) \? '' : `<button [^\n]*data-act=\"pf-health\"[^\n]*<\/button>\$\{duplicatesButton\(\)\}`\}/, 'beside Library Health, never in the gallery');
  assert.match(pf, /if \(!n\) return '';/, 'hidden while there are no duplicates');
  assert.match(pf, /case 'pf-dups': openDuplicates\(null\); break;/);
  assert.match(pf, /case 'pf-dup-compare': e\.stopPropagation\(\); openDuplicates\(id\); break;/);
  assert.match(pf, /data-act="pf-dup-compare" data-id="\$\{escapeHtml\(rec\.id\)\}"/);
  assert.match(pf, /if \(_healthOpen\) \{ renderList\(\); scrollToDuplicates\(\); \}/, 'scrolls once the check has drawn');
  // Health and the button read the same marks, so a pair marked "not duplicates" on the Mac drops from both.
  assert.match(pf, /notDuplicateOf: Array\.isArray\(r\.notDuplicateOf\) \? r\.notDuplicateOf : \[\],/);
  for (const f of ['renderer/index.html', 'renderer/bedready.html']) assert.match(read(f), /css\/library-duplicates\.css/, f);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const src = read(`renderer/locales/${lang}.js`);
    for (const k of ['plib.dups', 'plib.dups_hint', 'plib.dups_compare']) assert.match(src, new RegExp(`"${k.replace('.', '\\.')}": "[^"]+"`), `${lang} ${k}`);
  }
});

test('the button shows its amber: its rule outranks each theme for .btn, and the count is not white on amber', () => {
  // .pf-dups-btn alone lost to .btn.ghost, and a longer class selector to the Workbench theme's .btn:not(…) (the
  // E2E drew it white), so frame F's button was never drawn. Only the tab's id beats every theme.
  const css = read('renderer/css/library-duplicates.css');
  assert.match(css, /#printfiles-tab button\.pf-dups-btn \{[^}]*border-color:[^}]*background:/);
  assert.match(css, /\.pf-dups-n \{[^}]*color: var\(--bg/);
  assert.match(css, /\.pf-dup-compare \{[^}]*color: inherit/);
});
