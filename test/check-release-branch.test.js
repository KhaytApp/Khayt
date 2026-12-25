'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { refusal, compare, next, PRODUCTS, BUILT_FROM } = require('../scripts/check-release-branch.js');

/* Both apps ship from main. One other commit may be released: the tested head of a branch named for its
 * version, cut from the version that is out. These run the check on a real repository, with GitHub's
 * answers made up. Every case named "refused" must be. */

const BASES = ['mac/KhaytCore/Package.resolved', 'mac/make-app.sh', 'electron-builder.bedready.js'];
const TESTS_THERE = ['test/a.test.js', 'mac/KhaytCore/Tests/KhaytAppTests/ATests.swift', 'ios/KhaytCompanionTests/BTests.swift', 'scripts/e2e-smoke.mjs', 'scripts/e2e/lib.mjs'];
const skip = process.platform === 'win32' ? 'needs bash' : false;
const NEXT = { mac: '4.0.0-beta.69', desktop: '4.17.1' };

function rig(product) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-relbranch-'));
  const repo = path.join(root, 'repo');
  const git = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); };
  const r = { repo, git, write, npm: { test: 'node --test' }, more: {} };
  const commit = (version, build, note, sign = true) => {
    write('mac/version.json', JSON.stringify(product === 'mac' ? { version, build } : { version: '4.0.0-beta.68', build: 135 }));
    write('package.json', JSON.stringify({ version: product === 'mac' ? '4.17.0' : version, scripts: r.npm, ...r.more }));
    write('package-lock.json', JSON.stringify({ version, packages: { '': { version }, 'node_modules/x': { version: r.dep || '1.0.0' } } }));
    write('note', note);
    git('add', '-A'); git('commit', '-q', ...(sign ? ['-s'] : []), '-m', note);
    return git('rev-parse', 'HEAD').trim();
  };
  fs.mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  write('.github/workflows/ci.yml', 'full tests');
  for (const p of Object.values(PRODUCTS)) for (const s of p.scripts) write(s, 'as reviewed');
  for (const f of [...BASES, ...TESTS_THERE]) write(f, 'as released');
  const [old, out] = product === 'mac' ? ['4.0.0-beta.67', '4.0.0-beta.68'] : ['4.16.0', '4.17.0'];
  commit(old, 133, 'older'); git('tag', `v${old}`);
  // As beta.48 was, numbered twice on main: build 134 went out to nobody, 135 did.
  const first = product === 'mac' ? commit(out, 134, 'numbered the first time') : null;
  const cut = commit(out, 135, 'cut');
  if (product === 'desktop') git('-c', 'tag.gpgsign=false', 'tag', '-a', '-m', 'out', `v${out}`);
  const after = commit(out, 135, 'work after the cut');
  execFileSync('git', ['clone', '-q', '--bare', repo, path.join(root, 'origin.git')]);
  git('remote', 'add', 'origin', path.join(root, 'origin.git')); git('fetch', '-q', 'origin');

  const rel = (tag_name, more) => ({ tag_name, draft: false, prerelease: product === 'mac', published_at: 'x', ...more });
  // What each release says it was built from.
  const world = { releases: [rel(`v${out}`), rel(`v${old}`)], runs: [], jobs: {}, built: { [`v${out}`]: cut } };
  const io = {
    git,
    asset: (repoName, tag, name) => {
      assert.deepEqual([product, repoName, name], ['mac', 'KhaytApp/khayt-mac', 'commit.txt']);
      if (!world.built[tag]) throw new Error('release asset not found');
      return `${world.built[tag]}\n`;
    },
    gh: (p) => {
      if (world.broken) throw new Error('HTTP 502');
      if (p.includes('/releases')) { assert.ok(p.includes(PRODUCTS[product].releases + '/')); const n = +/&page=(\d+)/.exec(p)[1]; return JSON.stringify(world.releases.slice(n * 100 - 100, n * 100)); }
      const m = /runs\/(\d+)\/jobs/.exec(p);
      return JSON.stringify(m ? { jobs: world.jobs[m[1]] || [] } : { workflow_runs: world.runs });
    },
  };
  /** A branch as it should be; each test spoils one thing. `before` runs on the branch, ahead of its commit. */
  const branch = ({ from = cut, version = NEXT[product], build = 136, name, push = true, run = true, sign = true, before } = {}) => {
    name = name || PRODUCTS[product].prefix + version;
    git('checkout', '-q', '-B', name, from);
    if (before) before();
    const sha = commit(version, build, 'the fix', sign);
    if (push) git('push', '-q', '-f', 'origin', name);
    if (run) {
      world.runs.push({ id: 7, head_sha: sha, head_branch: name, event: 'push', status: 'completed', conclusion: 'success' });
      world.jobs[7] = [...PRODUCTS[product].jobs, 'Changelog entry'].map((n) => ({ name: n, conclusion: n === 'Changelog entry' ? 'skipped' : 'success' }));
    }
    return sha;
  };
  return Object.assign(r, { commit, first, cut, after, world, rel, branch, ask: (sha, notes) => refusal(product, sha, 'origin', io, notes),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }) });
}

for (const product of ['mac', 'desktop']) {
  const on = (name, f) => test(`${product}: ${name}`, { skip }, () => { const r = rig(product); try { f(r); } finally { r.cleanup(); } });
  const refused = (name, want, f) => on('refused: ' + name, (r) => assert.match(String(r.ask(f(r))), want));
  const job = PRODUCTS[product].jobs;

  on('a commit on main is released as before, with GitHub not asked', (r) => {
    r.world.broken = true;
    assert.equal(r.ask(r.cut), null);
    assert.equal(r.ask(r.after), null);
  });
  on('the tested head of a release branch cut from the version that is out', (r) => {
    const notes = [];
    assert.equal(r.ask(r.branch(), notes), null);
    assert.match(notes[0], /not from main/);
    // Every file that differs from the release, and nothing else.
    assert.deepEqual(notes.slice(1, -1), (product === 'mac' ? ['mac/version.json', 'note', 'package-lock.json'] : ['note', 'package-lock.json', 'package.json']).map((f) => `- changed: ${f}`));
    assert.match(notes[notes.length - 1], /must also be on main/);
  });
  on('files added and deleted are named too, a test only once', (r) => {
    const notes = [];
    r.git('checkout', '-q', 'main');
    assert.equal(r.ask(r.branch({ before: () => { r.write('lib/fix.js', 'new'); r.write('test/fix.test.js', 'new'); } }), notes), null);
    assert.ok(notes.includes('- added: lib/fix.js'));
    assert.equal(notes.filter((n) => n.includes('test/fix.test.js')).length, 1);
    r.world.runs = []; const more = [];
    assert.equal(r.ask(r.branch({ before: () => fs.rmSync(path.join(r.repo, 'note')) }), more), null);
    assert.ok(more.includes('- changed: note'));
  });
  on('a commit on main brings nothing to say', (r) => { const notes = []; r.ask(r.cut, notes); assert.deepEqual(notes, []); });
  on('tests added and changed are allowed, and named', (r) => {
    const notes = [];
    const sha = r.branch({ before: () => { r.write('test/fix.test.js', 'new'); r.write(TESTS_THERE[1], 'changed'); r.write(TESTS_THERE[3], 'changed'); } });
    assert.equal(r.ask(sha, notes), null);
    assert.ok(notes.includes('- test added: test/fix.test.js'));
    assert.ok(notes.includes(`- test changed: ${TESTS_THERE[1]}`));
    assert.ok(notes.includes(`- test changed: ${TESTS_THERE[3]}`));
  });
  on('the next urgent fix may start from an urgent fix that went out', (r) => {
    const v = NEXT[product], sha = r.branch(), after = next(v);
    r.world.releases.push(r.rel(`v${v}`)); r.world.built[`v${v}`] = sha;
    if (product === 'desktop') { r.git('tag', `v${v}`, sha); r.git('push', '-q', 'origin', `v${v}`); }
    r.world.runs = [];
    assert.equal(r.ask(r.branch({ from: sha, version: after, build: 137 })), null);
    r.world.runs = [];
    assert.match(String(r.ask(r.branch({ from: r.cut, version: after, build: 138 }))), /not branched from/);
  });
  on('refused: from an urgent fix whose own branch is gone or has moved on', (r) => {
    const v = NEXT[product], sha = r.branch(), after = next(v), name = PRODUCTS[product].prefix + v;
    r.world.releases.push(r.rel(`v${v}`)); r.world.built[`v${v}`] = sha;
    if (product === 'desktop') { r.git('tag', `v${v}`, sha); r.git('push', '-q', 'origin', `v${v}`); }
    r.world.runs = [];
    const fix = r.branch({ from: sha, version: after, build: 137 });
    assert.equal(r.ask(fix), null);
    r.git('push', '-q', '-f', 'origin', `${r.after}:refs/heads/${name}`);
    assert.match(String(r.ask(fix)), /is neither on main nor the head of release\//);
    r.git('push', '-q', 'origin', `:refs/heads/${name}`);
    assert.match(String(r.ask(fix)), /is neither on main nor the head of release\//);
  });
  on('a branch whose name only ends the same is another branch', (r) => {
    const sha = r.branch(), name = PRODUCTS[product].prefix + NEXT[product];
    r.commit(NEXT[product], 136, 'later'); r.git('push', '-q', 'origin', 'HEAD');
    r.git('push', '-q', 'origin', `${sha}:refs/heads/zzz/refs/heads/${name}`);
    assert.match(String(r.ask(sha)), /not the head of/);
  });
  on('the newest release is found by its number, on any page', (r) => {
    const many = Array.from({ length: 230 }, (_, i) => r.rel(product === 'mac' ? `v4.0.0-alpha.${i}` : `v3.0.${i}`));
    r.world.releases = [...many, ...r.world.releases];
    assert.equal(r.ask(r.branch()), null);
    r.world.releases.push(r.rel(product === 'mac' ? 'v4.0.0-beta.70' : 'v4.18.0'));
    r.world.built['v4.0.0-beta.70'] = r.after;
    if (product === 'desktop') { r.git('tag', 'v4.18.0', r.after); r.git('push', '-q', 'origin', 'v4.18.0'); }
    r.world.runs = [];
    assert.match(String(r.ask(r.branch())), /not branched from/);
  });
  on('main\'s newer workflows and scripts, taken into the branch', (r) => {
    r.git('checkout', '-q', 'main');
    r.write('.github/workflows/ci.yml', 'fuller tests'); r.write('scripts/changelog-fold.js', 'newer'); r.npm = { test: 'node --test --all' };
    const now = r.commit(product === 'mac' ? '4.0.0-beta.68' : '4.17.0', 135, 'main moves'); r.git('push', '-q', 'origin', 'main');
    assert.match(String(r.ask(r.branch())), /not main's: \.github\/workflows\/ci\.yml, scripts\/changelog-fold\.js/);
    assert.equal(r.ask(r.branch({ before: () => r.git('checkout', '-q', now, '--', '.github', 'scripts/changelog-fold.js') })), null);
  });

  refused('a short commit', /40-character/, (r) => r.branch().slice(0, 9));
  refused('a branch of any other name', /not the head of release\//, (r) => r.branch({ name: 'some-fix' }));
  refused('a branch named for another version', /not the head of/, (r) => r.branch({ name: PRODUCTS[product].prefix + '4.99.0' }));
  refused('a branch that is not on GitHub', /not the head of/, (r) => r.branch({ push: false }));
  refused('a commit below the branch\'s head', /not the head of/, (r) => { const sha = r.branch(); r.commit(NEXT[product], 136, 'later'); r.git('push', '-q', 'origin', 'HEAD'); return sha; });
  refused('a branch from later work on main', /not branched from .* was built from/, (r) => r.branch({ from: r.after }));
  refused('a branch from an older release', /not branched from/, (r) => r.branch({ from: `${r.cut}^` }));
  refused('a branch from a version that was never published', /not branched from/, (r) => { r.world.releases[0].draft = true; r.world.built[r.world.releases[1].tag_name] = r.git('rev-parse', product === 'mac' ? `${r.first}^` : `${r.cut}^`).trim(); if (product === 'desktop') r.git('push', '-q', 'origin', '--tags'); return r.branch(); });
  refused('a branch from a version another has replaced', /not branched from/, (r) => { r.world.releases.push(r.rel(product === 'mac' ? 'v4.0.0-beta.70' : 'v4.18.0')); r.world.built['v4.0.0-beta.70'] = r.after; if (product === 'desktop') { r.git('tag', 'v4.18.0', r.after); r.git('push', '-q', 'origin', 'v4.18.0'); } return r.branch(); });
  refused('a release whose commit is not known', /is not known|could not be checked/, (r) => { r.world.releases.push(r.rel(product === 'mac' ? 'v4.0.0-beta.70' : 'v4.18.0')); return r.branch(); });
  refused('a branch with a merge in it', /holds a merge/, (r) => r.branch({ before: () => {
    r.git('checkout', '-q', '-b', 'side'); r.commit(NEXT[product], 136, 'side'); r.git('checkout', '-q', '-');
    r.git('merge', '-q', '--no-ff', '--signoff', '-m', 'merge', 'side');
  } }));
  refused('the version that is already out', /the version after .* is /, (r) => r.branch({ version: product === 'mac' ? '4.0.0-beta.68' : '4.17.0' }));
  refused('a lower version', /the version after .* is /, (r) => r.branch({ version: product === 'mac' ? '4.0.0-beta.9' : '4.9.9' }));
  refused('a version that is not one', /not one that can be released/, (r) => r.branch({ version: '4.0.0-hotfix' }));
  refused('a commit its author did not sign off', /not signed off/, (r) => r.branch({ sign: false }));
  refused('an unsigned commit under a signed one', /not signed off/, (r) => r.branch({ before: () => r.commit(NEXT[product], 136, 'under', false) }));
  refused('a workflow of its own', /not main's: \.github\/workflows\/ci\.yml/, (r) => r.branch({ before: () => r.write('.github/workflows/ci.yml', 'exit 0') }));
  refused('a workflow added', /not main's: \.github\/workflows\/more\.yml/, (r) => r.branch({ before: () => r.write('.github/workflows/more.yml', 'x') }));
  refused('a release script of its own', /not main's/, (r) => r.branch({ before: () => r.write(PRODUCTS[product].scripts[0], 'exit 0') }));
  refused('a release script removed', /not main's/, (r) => r.branch({ before: () => fs.rmSync(path.join(r.repo, 'scripts/changelog-fold.js')) }));
  refused('a test command that does nothing', /package\.json .*: test$/, (r) => { r.npm = { test: 'true' }; return r.branch(); });
  for (const file of BASES) refused(`its own ${file}`, /are not .*'s, apart from the version: /, (r) => r.branch({ before: () => r.write(file, 'mine') }));
  refused('another dependency in the lockfile', /apart from the version: package-lock\.json$/, (r) => { r.dep = '2.0.0'; return r.branch(); });
  refused('package.json publishing elsewhere', /apart from the version: package\.json$/, (r) => { r.more = { build: { publish: { owner: 'someone' } } }; return r.branch(); });
  refused('a new dependency', /apart from the version: package\.json$/, (r) => { r.more = { dependencies: { x: '1' } }; return r.branch(); });
  for (const file of TESTS_THERE) refused(`${file} deleted`, /these tests of .* are deleted: /, (r) => r.branch({ before: () => fs.rmSync(path.join(r.repo, file)) }));
  refused('a test renamed', /are deleted: test\/a\.test\.js$/, (r) => r.branch({ before: () => r.git('mv', 'test/a.test.js', 'test/b.txt') }));
  refused('no test run', /have not passed on exactly this commit/, (r) => r.branch({ run: false }));
  refused('tests still running', /have not passed/, (r) => { const sha = r.branch(); Object.assign(r.world.runs[0], { status: 'in_progress', conclusion: null }); return sha; });
  refused('a run that failed', /have not passed/, (r) => { const sha = r.branch(); r.world.runs[0].conclusion = 'failure'; return sha; });
  for (const name of job) for (const conclusion of ['skipped', 'failure', null]) {
    refused(`"${name}" ended "${conclusion}"`, /has not passed/, (r) => { const sha = r.branch(); r.world.jobs[7].find((j) => j.name === name).conclusion = conclusion; return sha; });
  }
  refused('a needed job missing from the run', /has not passed/, (r) => { const sha = r.branch(); r.world.jobs[7].shift(); return sha; });
  refused('tests of a pull request', /have not passed/, (r) => { const sha = r.branch(); r.world.runs[0].event = 'pull_request'; return sha; });
  refused('tests of another commit', /have not passed/, (r) => { const sha = r.branch(); r.world.runs[0].head_sha = r.cut; return sha; });
  refused('an earlier pass and a later failure', /have not passed/, (r) => { const sha = r.branch(); r.world.runs.unshift({ ...r.world.runs[0], id: 9, conclusion: 'failure' }); return sha; });
  refused('no release to compare with', /no published release/, (r) => { r.world.releases = []; return r.branch(); });
  refused('GitHub not answering', /could not be checked/, (r) => { r.world.broken = true; return r.branch(); });

  if (product === 'mac') {
    refused('a build number already used', /not above 135/, (r) => r.branch({ build: 135 }));
    refused('a branch from the first of two commits with that version, which nobody has', /not branched from/, (r) => r.branch({ from: r.first, build: 135 }));
    for (const version of ['9.0.0', '4.0.0', '4.0.0-beta.70', '4.0.1-beta.1']) refused(`a jump to ${version}`, /the version after 4\.0\.0-beta\.68 is 4\.0\.0-beta\.69/, (r) => r.branch({ version }));
  } else {
    for (const version of ['4.18.0', '4.17.2', '5.0.0']) refused(`a jump to ${version}`, /the version after 4\.17\.0 is 4\.17\.1/, (r) => r.branch({ version }));
    refused('a version already tagged', /already tagged/, (r) => { const sha = r.branch(); r.git('tag', 'v4.17.1', r.cut); r.git('push', '-q', 'origin', 'v4.17.1'); return sha; });
    refused('a beta', /not one that can be released/, (r) => r.branch({ version: '4.17.1-beta.1' }));
    on('a newer beta does not count as the version that is out', (r) => {
      r.world.releases.push(r.rel('v4.18.0-beta.1', { prerelease: true }), r.rel('v4.18.0', { prerelease: true }));
      assert.equal(r.ask(r.branch()), null);
    });
  }
}

test('an app it does not know is refused', () => {
  for (const p of ['', 'ios', 'constructor']) assert.match(refusal(p, 'a'.repeat(40), 'origin', {}), /not mac or desktop/);
});

test('the version that may follow', () => {
  assert.equal(next('4.17.0'), '4.17.1');
  assert.equal(next('4.0.0-beta.49'), '4.0.0-beta.50');
  assert.equal(next('4.0.0'), '4.0.1');
});

test('beta.48 is named by hand: it was made before a release said its commit', () => {
  assert.deepEqual(BUILT_FROM, { '4.0.0-beta.48': '919b991271bf14b43d34bd3ab90e953f089bd2a4' });
});

test('versions are compared as numbers, a final above its betas', () => {
  assert.ok(compare('4.0.0-beta.100', '4.0.0-beta.49') > 0);
  assert.ok(compare('4.0.0', '4.0.0-beta.49') > 0);
  assert.ok(compare('4.0.1-beta.1', '4.0.0') > 0);
  assert.equal(compare('4.0.0-hotfix', '4.0.0'), null);
});

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
test('all three places ask main\'s copy, and CI tests a push of a release branch', () => {
  assert.match(read('.github', 'workflows', 'cut-release.yml'), /git show "origin\/\$DEFAULT_BRANCH:scripts\/check-release-branch\.js" > "\$RUNNER_TEMP[\s\S]*check-release-branch\.js" desktop [\s\S]*\[ "\$\{SAID%%\$'\\n'\*\}" = "may be released" \]/);
  assert.match(read('mac', 'release-local.sh'), /show origin\/main:scripts\/check-release-branch\.js > "\$JUDGE[\s\S]*check-release-branch\.js" mac [\s\S]*\[ "\$\{SAID%%\$'\\n'\*\}" = "may be released" \]/);
  assert.match(read('.github', 'workflows', 'mac-publish.yml'), /git show origin\/main:scripts\/check-release-branch\.js > "\$RUNNER_TEMP[\s\S]*check-release-branch\.js" mac [\s\S]*\[ "\$\{said%%\$'\\n'\*\}" = "may be released" \]/);
  assert.match(read('.github', 'workflows', 'ci.yml'), /branches: \[main, 'release\/\*\*'\]/);
});

test('a Mac release says what it was built from, and only that is published under it', () => {
  const local = read('mac', 'release-local.sh'), pub = read('.github', 'workflows', 'mac-publish.yml'), ci = read('.github', 'workflows', 'mac-release.yml');
  assert.match(local, /git rev-parse HEAD > mac\/dist\/commit\.txt/);
  assert.match(local, /gh release upload "\$TAG" "\$ARCHIVE" mac\/dist\/commit\.txt -R/);
  assert.match(local, /gh release create "\$TAG" "\$ARCHIVE" mac\/dist\/commit\.txt --repo/);
  assert.match(pub, /-p commit\.txt -D dist/);
  assert.match(pub, /\[ "\$FROM" = "\$SHA" \] \|\| \{ echo "::error::/);
  assert.match(ci, /echo "\$GITHUB_SHA" > commit\.txt/);
  assert.match(ci, /lib\/release-gates\.json commit\.txt \\/);
});

test('no Mac publish goes around the check', () => {
  const pub = read('.github', 'workflows', 'mac-publish.yml');
  assert.equal((pub.match(/SHA: \$\{\{ inputs\.sha \|\| github\.sha \}\}/g) || []).length, 2, 'an empty sha is the commit the run was started on');
  assert.doesNotMatch(pub, /-z "\$SHA"/);
  assert.match(read('.github', 'workflows', 'mac-release.yml'), /\n    name: Build, sign, notarise\n    if: github\.ref == 'refs\/heads\/main'/);
  assert.ok(pub.indexOf('[[ "$SV" =~ ^[0-9.]+$ ]]') > 0 && pub.indexOf('[[ "$SV" =~ ^[0-9.]+$ ]]') < pub.indexOf('curl -fsSL -o sparkle'), 'the Sparkle version is checked before it is in an address');
});

test('the words are the first line whatever follows', { skip }, () => {
  const { spawnSync } = require('child_process');
  const ok = (said) => spawnSync('bash', ['-c', `[ "\${1%%$'\\n'*}" = "may be released" ]`, '_', said]).status === 0;
  assert.ok(ok('may be released'));
  assert.ok(ok('may be released\n- test added: x'));
  for (const s of ['', 'warning: x\nmay be released', 'may be released, no', 'abc is not on main\nmay be released']) assert.ok(!ok(s), s);
});

test('every script a release or its tests run is on its list, and every job it needs is one CI has', () => {
  const calls = (text) => [...text.matchAll(/(?<![\w/.-])(?:scripts|mac)\/[\w-]+\.(?:m?js|sh)/g)].map((m) => m[0]);
  const wf = (f) => read('.github', 'workflows', f);
  const used = { mac: wf('ci.yml') + wf('mac-publish.yml') + read('mac', 'release-local.sh'), desktop: wf('ci.yml') + wf('release.yml') + wf('cut-release.yml') };
  const own = ['scripts/check-release-branch.js', 'mac/make-app.sh'];   // main's copy is run; the app's own build
  for (const [product, text] of Object.entries(used)) {
    const missing = [...new Set(calls(text))].filter((s) => fs.existsSync(path.join(__dirname, '..', s)) && !own.includes(s) && !PRODUCTS[product].scripts.includes(s));
    assert.deepEqual(missing, [], product);
    for (const s of PRODUCTS[product].scripts) assert.ok(fs.existsSync(path.join(__dirname, '..', s)), s);
    for (const j of PRODUCTS[product].jobs) assert.ok(wf('ci.yml').includes(`    name: ${j}\n`), j);
  }
});
