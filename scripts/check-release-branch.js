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
 *   2. branched from the very commit the newest PUBLISHED release was built from, with no merges since and
 *      none of main's later work. The desktop's is its tag; the Mac's is the commit.txt in its release.
 *      One that isn't on main must still be the head of its own release branch;
 *   3. the next version and no other: the next patch number, or for the Mac the next beta of the same
 *      version with a higher build. Not tagged yet;
 *   4. signed off, every commit of it: "DCO sign-off" looks at pull requests only;
 *   5. tested by main's rules: .github/ and the release scripts are main's, and each command in package.json
 *      is main's or the release's;
 *   6. built from what the release was built from: package.json apart from its version and commands, the
 *      lockfiles and the app's build files are the release's, and no test of it is deleted. Every file that
 *      differs from the release is named in the answer, for whoever releases to look at;
 *   7. tested: the newest CI run GitHub started for a PUSH of exactly this commit has finished and passed,
 *      with none of the jobs named below skipped. A pull request's run tests a merge with main, so it
 *      does not count.
 * Anything that cannot be read is a refusal. It guards against mistakes, not against somebody who may push
 * to this repository: they can also push a tag.
 *
 * Asked by mac/release-local.sh, mac-publish.yml and cut-release.yml. All run MAIN's copy of this file,
 * never the branch's own, and go on only when its FIRST LINE is "may be released": an exit code of 0 alone is also
 * what a file that did nothing gives. Run it from a file; `node -` does nothing.
 */
const { execFileSync } = require('child_process');

const APP = 'KhaytApp/Khayt';
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;
/** What ci.yml itself runs, on a push or not: they decide what is tested, for either app. */
const TESTING = ['mac/sync-js.sh', 'mac/test-shards.sh', 'scripts/check-changelog.js', 'scripts/check-dco.js',
  'scripts/ci-full-gate.sh', 'scripts/ensure-electron.js'];
/** The Mac releases made before commit.txt: what each was built from. beta.48 was numbered twice (builds 134, 135). */
const BUILT_FROM = { '4.0.0-beta.48': '919b991271bf14b43d34bd3ab90e953f089bd2a4' };
/** The release's own on such a branch, byte for byte. */
const SAME = ['mac/KhaytCore/Package.resolved', 'mac/make-app.sh', 'electron-builder.bedready.js'];
/** Where the tests are. */
const TESTS = ['test', 'mac/KhaytCore/Tests', 'ios/KhaytCompanionTests', 'scripts/e2e', ':(glob)scripts/e2e-*', ':(glob)scripts/test-*'];
const PRODUCTS = {
  mac: {
    releases: 'KhaytApp/khayt-mac', prefix: 'release/mac-', file: 'mac/version.json', version: VERSION,
    counts: (r) => r.draft === false,
    jobs: ['Syntax check', 'Mac app tests'],
    scripts: [...TESTING, 'mac/release-local.sh', 'scripts/changelog-fold.js', 'scripts/changelog-section.js',
      'scripts/check-mac-build-number.js', 'scripts/mac-appcast.js', 'scripts/mac-appcast-verify.js', 'scripts/mac-site-pages.js',
      'scripts/mac-site-version.js',
      'scripts/write-release-gates.js'],
  },
  desktop: {
    releases: APP, prefix: 'release/', file: 'package.json', version: /^\d+\.\d+\.\d+$/, tagged: true,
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

/** The one version that may follow `v` on such a branch. */
function next(v) {
  const [a, b, c, beta] = parts(v);
  return beta === Infinity ? `${a}.${b}.${c + 1}` : `${a}.${b}.${c}-beta.${beta + 1}`;
}

/** package.json or package-lock.json without the version a cut changes, and without the commands (judged apart). */
function apartFromVersion(json) {
  const { version, scripts, ...rest } = json;
  if (rest.packages && rest.packages['']) {
    const { version: own, ...root } = rest.packages[''];
    rest.packages = { ...rest.packages, '': root };
  }
  return JSON.stringify(rest);
}

/**
 * Null when `sha` may be released, else why not. `io`: git(...args), gh(path) and asset(repo, tag, name) → text,
 * throwing on failure. `notes` gets what whoever releases a branch must be told; nothing for a commit on main.
 */
function refusal(product, sha, remote, io, notes = []) {
  const P = Object.prototype.hasOwnProperty.call(PRODUCTS, product) ? PRODUCTS[product] : null;
  if (!P) return `"${product}" is not mac or desktop`;
  if (!/^[0-9a-f]{40}$/.test(sha)) return `${sha} is not a full 40-character commit`;
  const main = `refs/remotes/${remote}/main`;
  try { io.git('merge-base', '--is-ancestor', sha, main); return null; } catch { /* not on main */ }

  const no = (why) => `${sha.slice(0, 9)} is not on main, and ${why}`;
  const json = (c, file) => JSON.parse(io.git('show', `${c}:${file}`));
  // ls-remote matches the END of a name, so only a line with exactly this one counts; an annotated tag's commit is under ^{}.
  const remoteRef = (ref) => {
    const at = new Map(io.git('ls-remote', remote, ref, `${ref}^{}`).trim().split('\n').map((l) => l.split(/\s+/).reverse()));
    return at.get(`${ref}^{}`) || at.get(ref) || '';
  };
  const published = () => {
    const all = [];
    for (let page = 1; page <= 50; page++) {
      const some = JSON.parse(io.gh(`repos/${P.releases}/releases?per_page=100&page=${page}`));
      all.push(...some);
      if (!some.length) return all;
    }
    throw new Error('the list of releases has no end');
  };
  try {
    const mine = json(sha, P.file);
    if (!P.version.test(mine.version) || (product === 'mac' && !Number.isInteger(mine.build))) return no(`its ${P.file} is not one that can be released`);
    const branch = P.prefix + mine.version;
    if (remoteRef(`refs/heads/${branch}`) !== sha) return no(`it is not the head of ${branch} on GitHub`);

    const out = published()
      .filter((r) => r && P.counts(r) && r.published_at && /^v/.test(r.tag_name) && P.version.test(r.tag_name.slice(1)))
      .map((r) => r.tag_name.slice(1)).sort(compare).pop();
    if (!out) return no('no published release could be read');
    let base;
    if (P.tagged) base = remoteRef(`refs/tags/v${out}`);
    else if (Object.prototype.hasOwnProperty.call(BUILT_FROM, out)) base = BUILT_FROM[out];
    else base = io.asset(P.releases, `v${out}`, 'commit.txt').trim();
    if (!/^[0-9a-f]{40}$/.test(base)) return no(`the commit ${out} was built from is not known`);
    let baseOnMain = true;
    try { io.git('merge-base', '--is-ancestor', base, main); } catch { baseOnMain = false; }
    if (!baseOnMain && remoteRef(`refs/heads/${P.prefix}${out}`) !== base) {
      return no(`${base.slice(0, 9)}, the commit ${out} was built from, is neither on main nor the head of ${P.prefix}${out} on GitHub`);
    }
    const meets = (a, b) => io.git('merge-base', a, b).trim();
    // On it, and leaving main where it does: main's later work is not in a fix.
    if (meets(base, sha) !== base || meets(sha, main) !== meets(base, main)) {
      return no(`it was not branched from ${base.slice(0, 9)}, the commit ${out} (the newest published release) was built from`);
    }
    const from = json(base, P.file);
    if (from.version !== out) return no(`${base.slice(0, 9)} says ${from.version}, not ${out}`);
    if (io.git('rev-list', '--merges', `${base}..${sha}`).trim()) return no('its branch holds a merge');

    if (mine.version !== next(out)) return no(`the version after ${out} is ${next(out)}, not ${mine.version}`);
    if (product === 'mac' && !(mine.build > from.build)) return no(`its build ${mine.build} is not above ${from.build}, the build that is out`);
    if (P.tagged && remoteRef(`refs/tags/v${mine.version}`)) return no(`v${mine.version} is already tagged`);

    const bad = unsigned(io.git('log', '--format=%H%x1f%ae%x1f%B%x1e', `${base}..${sha}`));
    if (bad.length) return no(`not signed off by its author: ${bad.join(', ')}`);

    const changed = io.git('diff', '--name-only', '--no-renames', main, sha, '--', '.github', ...P.scripts).trim();
    if (changed) return no(`these are not main's: ${changed.split('\n').join(', ')}`);
    const [own, theirs, released] = [sha, main, base].map((c) => json(c, 'package.json').scripts || {});
    const odd = [...new Set([...Object.keys(own), ...Object.keys(released)])].filter((k) => own[k] !== theirs[k] && own[k] !== released[k]);
    if (odd.length) return no(`these commands in package.json are neither main's nor ${out}'s: ${odd.join(', ')}`);

    const others = io.git('diff', '--name-only', '--no-renames', base, sha, '--', ...SAME).trim().split('\n').filter(Boolean);
    for (const f of ['package.json', 'package-lock.json']) if (apartFromVersion(json(sha, f)) !== apartFromVersion(json(base, f))) others.push(f);
    if (others.length) return no(`these are not ${out}'s, apart from the version: ${others.join(', ')}`);
    const tests = io.git('diff', '--name-status', '--no-renames', base, sha, '--', ...TESTS).trim().split('\n').filter(Boolean).map((l) => l.split('\t'));
    const isTest = new Set(tests.map(([, f]) => f));
    const rest = io.git('diff', '--name-status', '--no-renames', base, sha).trim().split('\n').filter(Boolean).map((l) => l.split('\t'))
      .filter(([, f]) => !isTest.has(f));
    const gone = tests.filter(([s]) => s === 'D').map(([, f]) => f);
    if (gone.length) return no(`these tests of ${out} are deleted: ${gone.join(', ')}`);

    const run = JSON.parse(io.gh(`repos/${APP}/actions/workflows/ci.yml/runs?event=push&head_sha=${sha}&per_page=100`)).workflow_runs
      .filter((r) => r.head_sha === sha && r.event === 'push' && r.head_branch === branch)
      .sort((x, y) => x.id - y.id).pop();
    if (!run || run.status !== 'completed' || run.conclusion !== 'success') return no('its full tests have not passed on exactly this commit');
    const jobs = JSON.parse(io.gh(`repos/${APP}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`)).jobs;
    for (const name of P.jobs) {
      const found = jobs.filter((j) => j.name === name);
      if (found.length !== 1 || found[0].conclusion !== 'success') return no(`"${name}" has not passed on exactly this commit`);
    }
    notes.push(`- ${branch}, from ${base.slice(0, 9)} (${out}), not from main.`,
      ...tests.map(([s, f]) => `- test ${s === 'A' ? 'added' : 'changed'}: ${f}`),
      ...rest.map(([s, f]) => `- ${{ A: 'added', D: 'deleted' }[s] || 'changed'}: ${f}`),
      '- The same fix must also be on main before the next release from main, or that release takes it away.');
    return null;
  } catch (e) {
    return no(`it could not be checked: ${String((e && e.message) || e).split('\n')[0]}`);
  }
}

module.exports = { refusal, compare, next, PRODUCTS, BUILT_FROM };

if (require.main === module) {
  const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] });
  const [product, sha, remote] = process.argv.slice(2);
  const notes = [];
  const why = refusal(String(product || ''), String(sha || ''), remote || 'origin', {
    git: (...a) => run('git', a),
    gh: (p) => run('gh', ['api', p]),
    asset: (repo, tag, name) => run('gh', ['release', 'download', tag, '-R', repo, '-p', name, '-O', '-']),
  }, notes);
  if (why) { console.error(why); process.exit(1); }
  console.log(['may be released', ...notes].join('\n'));
}
