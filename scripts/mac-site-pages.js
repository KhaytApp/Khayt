#!/usr/bin/env node
'use strict';
/**
 * The website's home page in every language names the Mac version that just went out.
 *
 * The release job rebuilt all nine pages and committed two of them, so seven still named the
 * version before (Dec 24, beta.50). Here every page is checked and staged. One that still names
 * another version is set on its own line, so a failed page build (`make-ar.js`) doesn't leave it
 * behind. A page that can't be changed is NAMED in a warning and nothing stops: the Sparkle feed
 * goes out in the same commit, and it matters more than a line of text.
 *
 *   node scripts/mac-site-pages.js <site folder> <version>
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setMacVersion } = require('./mac-site-version.js');

const PAGES = ['index.html', ...['ar', 'de', 'es', 'fr', 'ja', 'pt-br', 'tr', 'zh'].map((l) => `${l}/index.html`)];

/** Bring every page to `version`. → { ready: pages that name it, problems: [{page, why}] } */
function bringPages(site, version) {
  const ready = [], problems = [];
  for (const page of PAGES) {
    const file = path.join(site, page);
    try {
      const before = fs.readFileSync(file, 'utf8');
      const after = setMacVersion(before, version);
      if (after !== before) fs.writeFileSync(file, after);
      ready.push(page);
    } catch (e) {
      problems.push({ page, why: e && e.code === 'ENOENT' ? 'the page is not there' : String((e && e.message) || e) });
    }
  }
  return { ready, problems };
}

module.exports = { PAGES, bringPages };

if (require.main === module) {
  const [site, version] = process.argv.slice(2);
  if (!site || !version) { console.error('usage: mac-site-pages.js <site folder> <version>'); process.exit(2); }
  const { ready, problems } = bringPages(site, version);
  // The site's page build keeps its home page entries in the sitemap in step.
  const files = fs.existsSync(path.join(site, 'sitemap.xml')) ? [...ready, 'sitemap.xml'] : ready;
  if (files.length) execFileSync('git', ['-C', site, 'add', '--', ...files], { stdio: 'inherit' });
  for (const p of problems) {
    console.log(`::warning::khaytapp.com/${p.page} does not name Mac ${version}: ${p.why.replace(/\s+/g, ' ')}. Change it by hand.`);
  }
  console.log(`site: ${ready.length} of ${PAGES.length} home pages name ${version}`);
}
