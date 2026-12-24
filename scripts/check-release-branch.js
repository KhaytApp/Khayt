#!/usr/bin/env node
'use strict';
/**
 * May this commit be released?  node check-release-branch.js <mac|desktop> <sha> [remote]
 *
 * Yes when it is on main: that is the rule, and nothing else is asked.
 *
 * ONE EXCEPTION (Dec 24 2026): an urgent fix for the version that is out, when main already holds work
 * that is not ready to ship. The commit must then be ALL of these, or it is refused:
 *   1. the head on GitHub of the branch named for its own version: release/mac-<version> or release/<version>;
 *   2. branched from the very commit of the newest PUBLISHED release, with no merges since;
 *   3. a higher version than that release (desktop: only the patch number; Mac: a higher build too), not
 *      tagged yet;
 *   4. signed off, every commit of it: "DCO sign-off" looks at pull requests only;
 *   5. tested by main's rules: .github/ and the release scripts are the same as main's, and each command in
 *      package.json is main's or the release's, so a branch cannot weaken its own tests;
 *   6. tested: the newest CI run GitHub started for a PUSH of exactly this commit has finished and passed,
 *      with none of the jobs named below skipped. A pull request's run tests a merge with main, so it
 *      does not count.
 * Anything that cannot be read is a refusal.
 *
 * Asked by mac/release-local.sh, mac-publish.yml and cut-release.yml. All run MAIN's copy of this file,
 * never the branch's own, and go on only when it SAYS "may be released": an exit code of 0 alone is also
 * what a file that did nothing gives. Run it from a file; `node -` does nothing.
 */
const { execFileSync } = require('child_process');

const APP = 'KhaytApp/Khayt';
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;
/** What ci.yml itself runs, on a push or not: they decide what is tested, for either app. */
const TESTING = ['mac/sync-js.sh', 'mac/test-shards.sh', 'scripts/check-changelog.js', 'scripts/check-dco.js',
  'scripts/ci-full-gate.sh', 'scripts/ensure-electron.js'];
const PRODUCTS = {
  mac: {
    releases: 'KhaytApp/khayt-mac', prefix: 'release/mac-', file: 'mac/version.json', version: VERSION,
    counts: (r) => r.draft === false,
    jobs: ['Syntax check', 'Mac app tests'],
    scripts: [...TESTING, 'mac/release-local.sh', 'scripts/changelog-fold.js', 'scripts/changelog-section.js',
      'scripts/mac-appcast.js', 'scripts/mac-appcast-verify.js', 'scripts/mac-site-version.js',
      'scripts/write-release-gates.js'],
  },
  desktop: {
    releases: APP, prefix: 'release/', file: 'package.json', version: /^\d+\.\d+\.\d+$/, tagged: true, patchOnly: true,
    counts: (r) => r.draft === false && r.prerelease === false,
    jobs: ['Syntax check', 'E2E smoke (Electron)', 'Mac app tests'],
    scripts: [...TESTING, 'scripts/build-bedready.mjs', 'scripts/build-store-metadata.mjs', 'scripts/carry-mac-manifest.js',
      'scripts/changelog-fold.js', 'scripts/changelog-section.js', 'scripts/check-release-claims.js',
      'scripts/verify-release.mjs', 'scripts/write-release-gates.js'],
  },
};

const parts = (v) => { const m = VERSION.exec(v); return m && [+m[1], +m[2], +m[3], m[4] === undefined ? Infinity : +m[4]]; };
/** <0, 0, >0. A final release is above its betas. Null when either is not a version. */
function compare(a, b) {
  const [p, q] = [parts(a), parts(b)];
  if (!p || !q) return null;
  for (let i = 0; i < 4; i++) if (p[i] !== q[i]) return p[i] < q[i] ? -1 : 1;
  return 0;
}

/** Every commit's own author has signed it off (scripts/check-dco.js asks the same of a pull request). */
function unsigned(log) {
  return log.split('\x1e').map((c) => c.trim()).filter(Boolean).map((c) => c.split('\x1f')).filter(([, email, body]) =>
    !String(body).split('\n').some((l) => {
      const m = /^\s*Signed-off-by:\s*.+?\s*<([^>]+)>\s*$/i.exec(l);
      return m && m[1].toLowerCase() === email.toLowerCase();
    })).map(([sha]) => sha.slice(0, 9));
}

/** Null when `sha` may be released, else why not. `io`: git(...args) and gh(path) → text, throwing on failure. */
function refusal(product, sha, remote, io) {
  const P = Object.prototype.hasOwnProperty.call(PRODUCTS, product) ? PRODUCTS[product] : null;
  if (!P) return `"${product}" is not mac or desktop`;
  if (!/^[0-9a-f]{40}$/.test(sha)) return `${sha} is not a full 40-character commit`;
  const main = `refs/remotes/${remote}/main`;
  try { io.git('merge-base', '--is-ancestor', sha, main); return null; } catch { /* not on main */ }

  const no = (why) => `${sha.slice(0, 9)} is not on main, and ${why}`;
  const json = (c, file) => JSON.parse(io.git('show', `${c}:${file}`));
  const remoteRef = (ref) => (io.git('ls-remote', remote, ref, `${ref}^{}`).trim().split('\n').pop() || '').split(/\s+/)[0];
  try {
    const mine = json(sha, P.file);
    if (!P.version.test(mine.version) || (product === 'mac' && !Number.isInteger(mine.build))) return no(`its ${P.file} is not one that can be released`);
    const branch = P.prefix + mine.version;
    if (remoteRef(`refs/heads/${branch}`) !== sha) return no(`it is not the head of ${branch} on GitHub`);

    const out = JSON.parse(io.gh(`repos/${P.releases}/releases?per_page=100`))
      .filter((r) => r && P.counts(r) && r.published_at && /^v/.test(r.tag_name) && P.version.test(r.tag_name.slice(1)))
      .map((r) => r.tag_name.slice(1)).sort(compare).pop();
    if (!out) return no('no published release could be read');
    const base = io.git('merge-base', sha, main).trim();
    const from = json(base, P.file);
    const elsewhere = `it was not branched from the commit of ${out}, the newest published release`;
    if (from.version !== out) return no(elsewhere);
    // The desktop's tag is in this repository; the Mac's is not, so there it is the commit that set the version.
    const isCut = P.tagged ? remoteRef(`refs/tags/v${out}`) === base : json(`${base}^`, P.file).version !== out;
    if (!isCut) return no(elsewhere);
    if (io.git('rev-list', '--merges', `${base}..${sha}`).trim()) return no('its branch holds a merge');

    const [a, b] = [parts(mine.version), parts(out)];
    if (!(compare(mine.version, out) > 0) || (product === 'mac' && !(mine.build > from.build))) {
      return no(`${mine.version}${mine.build ? ` (build ${mine.build})` : ''} is not above ${out}${from.build ? ` (build ${from.build})` : ''}`);
    }
    if (P.patchOnly && (a[0] !== b[0] || a[1] !== b[1])) return no(`${mine.version} changes more than the patch number of ${out}`);
    if (P.tagged && remoteRef(`refs/tags/v${mine.version}`)) return no(`v${mine.version} is already tagged`);

    const bad = unsigned(io.git('log', '--format=%H%x1f%ae%x1f%B%x1e', `${base}..${sha}`));
    if (bad.length) return no(`not signed off by its author: ${bad.join(', ')}`);

    const changed = io.git('diff', '--name-only', '--no-renames', main, sha, '--', '.github', ...P.scripts).trim();
    if (changed) return no(`these are not main's: ${changed.split('\n').join(', ')}`);
    const [own, theirs, released] = [sha, main, base].map((c) => json(c, 'package.json').scripts || {});
    const odd = [...new Set([...Object.keys(own), ...Object.keys(released)])].filter((k) => own[k] !== theirs[k] && own[k] !== released[k]);
    if (odd.length) return no(`these commands in package.json are neither main's nor ${out}'s: ${odd.join(', ')}`);

    const run = JSON.parse(io.gh(`repos/${APP}/actions/workflows/ci.yml/runs?event=push&head_sha=${sha}&per_page=100`)).workflow_runs
      .filter((r) => r.head_sha === sha && r.event === 'push' && r.head_branch === branch)
      .sort((x, y) => x.id - y.id).pop();
    if (!run || run.status !== 'completed' || run.conclusion !== 'success') return no('its full tests have not passed on exactly this commit');
    const jobs = JSON.parse(io.gh(`repos/${APP}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`)).jobs;
    for (const name of P.jobs) {
      const found = jobs.filter((j) => j.name === name);
      if (found.length !== 1 || found[0].conclusion !== 'success') return no(`"${name}" has not passed on exactly this commit`);
    }
    return null;
  } catch (e) {
    return no(`it could not be checked: ${String((e && e.message) || e).split('\n')[0]}`);
  }
}

module.exports = { refusal, compare, PRODUCTS };

if (require.main === module) {
  const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] });
  const [product, sha, remote] = process.argv.slice(2);
  const why = refusal(String(product || ''), String(sha || ''), remote || 'origin', { git: (...a) => run('git', a), gh: (p) => run('gh', ['api', p]) });
  if (why) { console.error(why); process.exit(1); }
  console.log('may be released');
}
