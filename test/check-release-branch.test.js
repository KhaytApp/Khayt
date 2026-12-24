'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { refusal, compare, PRODUCTS } = require('../scripts/check-release-branch.js');

/* Both apps ship from main. One other commit may be released: the tested head of a branch named for its
 * version, cut from the version that is out. These run the check on a real repository, with GitHub's
 * answers made up. Every case named "refused" must be. */

const skip = process.platform === 'win32' ? 'needs bash' : false;
const NEXT = { mac: '4.0.0-beta.49', desktop: '4.17.1' };

function rig(product) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-relbranch-'));
  const repo = path.join(root, 'repo');
  const git = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: repo, encoding: 'utf8', stdio: 'pipe' });
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); };
  const r = { repo, git, write, npm: { test: 'node --test' } };
  const commit = (version, build, note, sign = true) => {
    write('mac/version.json', JSON.stringify(product === 'mac' ? { version, build } : { version: '4.0.0-beta.48', build: 135 }));
    write('package.json', JSON.stringify({ version: product === 'mac' ? '4.17.0' : version, scripts: r.npm }));
    write('note', note);
    git('add', '-A'); git('commit', '-q', ...(sign ? ['-s'] : []), '-m', note);
    return git('rev-parse', 'HEAD').trim();
  };
  fs.mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  write('.github/workflows/ci.yml', 'full tests');
  for (const p of Object.values(PRODUCTS)) for (const s of p.scripts) write(s, 'as reviewed');
  const [old, out] = product === 'mac' ? ['4.0.0-beta.47', '4.0.0-beta.48'] : ['4.16.0', '4.17.0'];
  commit(old, 133, 'older'); git('tag', `v${old}`);
  const cut = commit(out, 135, 'cut');
  if (product === 'desktop') git('-c', 'tag.gpgsign=false', 'tag', '-a', '-m', 'out', `v${out}`);
  const after = commit(out, 135, 'work after the cut');
  execFileSync('git', ['clone', '-q', '--bare', repo, path.join(root, 'origin.git')]);
  git('remote', 'add', 'origin', path.join(root, 'origin.git')); git('fetch', '-q', 'origin');

  const rel = (tag_name, more) => ({ tag_name, draft: false, prerelease: product === 'mac', published_at: 'x', ...more });
  const world = { releases: [rel(`v${out}`), rel(`v${old}`)], runs: [], jobs: {} };
  const io = {
    git,
    gh: (p) => {
      if (world.broken) throw new Error('HTTP 502');
      if (p.includes('/releases')) { assert.ok(p.includes(PRODUCTS[product].releases + '/')); return JSON.stringify(world.releases); }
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
  return Object.assign(r, { commit, cut, after, world, rel, branch, ask: (sha) => refusal(product, sha, 'origin', io),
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
  on('the tested head of a release branch cut from the version that is out', (r) => assert.equal(r.ask(r.branch()), null));
  on('main\'s newer workflows and scripts, taken into the branch', (r) => {
    r.git('checkout', '-q', 'main');
    r.write('.github/workflows/ci.yml', 'fuller tests'); r.write('scripts/changelog-fold.js', 'newer'); r.npm = { test: 'node --test --all' };
    const now = r.commit(product === 'mac' ? '4.0.0-beta.48' : '4.17.0', 135, 'main moves'); r.git('push', '-q', 'origin', 'main');
    assert.match(String(r.ask(r.branch())), /not main's: \.github\/workflows\/ci\.yml, scripts\/changelog-fold\.js/);
    assert.equal(r.ask(r.branch({ before: () => r.git('checkout', '-q', now, '--', '.github', 'scripts/changelog-fold.js') })), null);
  });

  refused('a short commit', /40-character/, (r) => r.branch().slice(0, 9));
  refused('a branch of any other name', /not the head of release\//, (r) => r.branch({ name: 'some-fix' }));
  refused('a branch named for another version', /not the head of/, (r) => r.branch({ name: PRODUCTS[product].prefix + '4.99.0' }));
  refused('a branch that is not on GitHub', /not the head of/, (r) => r.branch({ push: false }));
  refused('a commit below the branch\'s head', /not the head of/, (r) => { const sha = r.branch(); r.commit(NEXT[product], 136, 'later'); r.git('push', '-q', 'origin', 'HEAD'); return sha; });
  refused('a branch from later work on main', /not branched from the commit of/, (r) => r.branch({ from: r.after }));
  refused('a branch from an older release', /not branched from/, (r) => r.branch({ from: `${r.cut}^` }));
  refused('a branch from a version that was never published', /not branched from/, (r) => { r.world.releases[0].draft = true; return r.branch(); });
  refused('a branch from a version another has replaced', /not branched from/, (r) => { r.world.releases.push(r.rel(product === 'mac' ? 'v4.0.0-beta.50' : 'v4.18.0')); return r.branch(); });
  refused('a branch with a merge in it', /holds a merge/, (r) => r.branch({ before: () => {
    r.git('checkout', '-q', '-b', 'side'); r.commit(NEXT[product], 136, 'side'); r.git('checkout', '-q', '-');
    r.git('merge', '-q', '--no-ff', '--signoff', '-m', 'merge', 'side');
  } }));
  refused('the version that is already out', /not above/, (r) => r.branch({ version: product === 'mac' ? '4.0.0-beta.48' : '4.17.0' }));
  refused('a lower version', /not above/, (r) => r.branch({ version: product === 'mac' ? '4.0.0-beta.9' : '4.9.9' }));
  refused('a version that is not one', /not one that can be released/, (r) => r.branch({ version: '4.0.0-hotfix' }));
  refused('a commit its author did not sign off', /not signed off/, (r) => r.branch({ sign: false }));
  refused('an unsigned commit under a signed one', /not signed off/, (r) => r.branch({ before: () => r.commit(NEXT[product], 136, 'under', false) }));
  refused('a workflow of its own', /not main's: \.github\/workflows\/ci\.yml/, (r) => r.branch({ before: () => r.write('.github/workflows/ci.yml', 'exit 0') }));
  refused('a workflow added', /not main's: \.github\/workflows\/more\.yml/, (r) => r.branch({ before: () => r.write('.github/workflows/more.yml', 'x') }));
  refused('a release script of its own', /not main's/, (r) => r.branch({ before: () => r.write(PRODUCTS[product].scripts[0], 'exit 0') }));
  refused('a release script removed', /not main's/, (r) => r.branch({ before: () => fs.rmSync(path.join(r.repo, 'scripts/changelog-fold.js')) }));
  refused('a test command that does nothing', /package\.json .*: test$/, (r) => { r.npm = { test: 'true' }; return r.branch(); });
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

  if (product === 'mac') refused('a build number already used', /not above/, (r) => r.branch({ build: 135 }));
  else {
    refused('more than the patch number', /more than the patch number/, (r) => r.branch({ version: '4.18.0' }));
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

test('versions are compared as numbers, a final above its betas', () => {
  assert.ok(compare('4.0.0-beta.100', '4.0.0-beta.49') > 0);
  assert.ok(compare('4.0.0', '4.0.0-beta.49') > 0);
  assert.ok(compare('4.0.1-beta.1', '4.0.0') > 0);
  assert.equal(compare('4.0.0-hotfix', '4.0.0'), null);
});

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
test('all three places ask main\'s copy, and CI tests a push of a release branch', () => {
  assert.match(read('.github', 'workflows', 'cut-release.yml'), /git show "origin\/\$DEFAULT_BRANCH:scripts\/check-release-branch\.js" > "\$RUNNER_TEMP[\s\S]*check-release-branch\.js" desktop [\s\S]*\[ "\$SAID" = "may be released" \]/);
  assert.match(read('mac', 'release-local.sh'), /show origin\/main:scripts\/check-release-branch\.js > "\$JUDGE[\s\S]*check-release-branch\.js" mac [\s\S]*\[ "\$SAID" = "may be released" \]/);
  assert.match(read('.github', 'workflows', 'mac-publish.yml'), /git show origin\/main:scripts\/check-release-branch\.js > "\$RUNNER_TEMP[\s\S]*check-release-branch\.js" mac [\s\S]*\[ "\$said" = "may be released" \]/);
  assert.match(read('.github', 'workflows', 'ci.yml'), /branches: \[main, 'release\/\*\*'\]/);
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
