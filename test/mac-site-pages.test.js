'use strict';
// The release job changes the Mac version on all nine home pages, and a page it can't change
// never keeps the Sparkle feed back.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { PAGES } = require('../scripts/mac-site-pages.js');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'mac-site-pages.js');
const line = (v, word) => `<p class="dl-pc-m" dir="ltr" data-mac-version>${v} · macOS 26+ · ${word}</p>\n`;

function site(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-site-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', dir]);
  for (const p of PAGES) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), line('4.0.0-beta.5', `word ${p}`));
  }
  fs.writeFileSync(path.join(dir, 'sitemap.xml'), '<urlset/>\n');
  return dir;
}
const run = (dir, v) => spawnSync(process.execPath, [SCRIPT, dir, v], { encoding: 'utf8' });
const staged = (dir) => execFileSync('git', ['-C', dir, 'diff', '--cached', '--name-only'], { encoding: 'utf8' }).trim().split('\n').sort();

test('all nine pages name the version, keep their own words, and are staged with the sitemap', (t) => {
  const dir = site(t);
  const r = run(dir, '4.0.0-beta.51');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(PAGES.length, 9);
  for (const p of PAGES) assert.equal(fs.readFileSync(path.join(dir, p), 'utf8'), line('4.0.0-beta.51', `word ${p}`));
  assert.deepEqual(staged(dir), [...PAGES, 'sitemap.xml'].sort());
  assert.doesNotMatch(r.stdout, /::warning::/);
});

test('a page that is missing or has no such line is named, and the others still go', (t) => {
  const dir = site(t);
  fs.rmSync(path.join(dir, 'fr/index.html'));
  fs.writeFileSync(path.join(dir, 'ja/index.html'), '<p>no line</p>\n');
  const r = run(dir, '4.0.0-beta.51');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /::warning::khaytapp\.com\/fr\/index\.html .*not there/);
  assert.match(r.stdout, /::warning::khaytapp\.com\/ja\/index\.html /);
  assert.match(r.stdout, /7 of 9/);
  assert.equal(staged(dir).length, 8);
});

test('both release jobs stage the feed on its own first, then the pages, and a failure there only warns', () => {
  for (const f of ['mac-publish.yml', 'mac-release.yml']) {
    const y = fs.readFileSync(path.join(__dirname, '..', '.github/workflows', f), 'utf8');
    const feed = y.indexOf('\n          git add mac/appcast.xml\n');
    const pages = y.indexOf('node ../scripts/mac-site-pages.js . ');
    const commit = y.indexOf('git commit -m "Khayt for macOS');
    assert.ok(feed > 0 && feed < pages && pages < commit, f);
    assert.match(y.slice(pages, commit), /^[^\n]*\\\n\s+\|\| echo "::warning::/, f);
  }
});
