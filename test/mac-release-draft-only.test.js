'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

/* ────────────────────────────────────────────────────────────────────────────
 * mac/release-local.sh --draft-only must STOP at the draft: nothing signed,
 * nothing public, no install told. The one thing that makes a Mac release
 * public is dispatching mac-publish.yml, so these tests RUN the real script,
 * in a throwaway repository, with every outside tool replaced by a stand-in
 * that records what it was asked (gh, xcrun, plutil, ditto, stat, sleep) and
 * a make-app.sh that builds nothing. What gh was asked is the proof.
 * ──────────────────────────────────────────────────────────────────────────── */

const SCRIPT = path.join(__dirname, '..', 'mac', 'release-local.sh');
const skip = process.platform === 'win32' ? 'needs bash' : false;

function sh(file, body) { fs.writeFileSync(file, '#!/bin/bash\n' + body); fs.chmodSync(file, 0o755); }

function rig({ draft, drift, strayCommit, out = 998, feedDown } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-release-test-'));
  const repo = path.join(root, 'repo'), bin = path.join(root, 'bin'), log = path.join(root, 'gh.log');
  fs.mkdirSync(path.join(repo, 'mac'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'mac/KhaytCore/Sources/KhaytCore/JS'), { recursive: true });
  fs.mkdirSync(bin);
  fs.copyFileSync(SCRIPT, path.join(repo, 'mac/release-local.sh'));
  fs.writeFileSync(path.join(repo, 'mac/version.json'), JSON.stringify({ version: '4.0.0-beta.99', build: 999 }));
  fs.writeFileSync(path.join(repo, 'lib/release-gates.json'), '{}\n');
  fs.writeFileSync(path.join(repo, 'mac/KhaytCore/Sources/KhaytCore/JS/release-gates.json'), '{}\n');
  // sync-js.sh copies lib/ into the bundle; `drift` makes one copy differ from what main holds.
  sh(path.join(repo, 'mac/sync-js.sh'), drift
    ? 'cd "$(dirname "$0")/.."; echo changed > mac/KhaytCore/Sources/KhaytCore/JS/some-module.js\n'
    : 'exit 0\n');
  // Builds nothing: a bundle with the right shape, and a mark that it ran.
  sh(path.join(repo, 'mac/make-app.sh'), [
    `echo "make-app $*" >> "${log}"`,
    'mkdir -p mac/dist/Khayt.app/Contents/MacOS mac/dist/Khayt.app/Contents/Frameworks/Sparkle.framework',
    'printf "#!/bin/bash\\nexit 0\\n" > mac/dist/Khayt.app/Contents/MacOS/Khayt; chmod +x mac/dist/Khayt.app/Contents/MacOS/Khayt',
    'touch mac/dist/Khayt.app/Contents/Info.plist', '',
  ].join('\n'));
  fs.writeFileSync(path.join(repo, 'scripts/write-release-gates.js'), 'process.exit(0)\n');
  fs.writeFileSync(path.join(repo, 'scripts/changelog-section.js'), 'console.log("notes")\n');
  fs.writeFileSync(path.join(repo, 'scripts/changelog-fold.js'), 'process.exit(0)\n');
  fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'check-release-branch.js'), path.join(repo, 'scripts/check-release-branch.js'));
  fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'check-mac-build-number.js'), path.join(repo, 'scripts/check-mac-build-number.js'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('init', '-q', '-b', 'main'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'fixture');
  execFileSync('git', ['clone', '-q', '--bare', repo, path.join(root, 'origin.git')]);
  git('remote', 'add', 'origin', path.join(root, 'origin.git')); git('fetch', '-q', 'origin');
  let sha = '';
  if (strayCommit) {
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'not on main');
    sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  }
  // gh: records every call; a draft exists only when asked to; a new publish run appears after a dispatch.
  sh(path.join(bin, 'gh'), [
    `echo "gh $*" >> "${log}"`,
    'case "$*" in',
    `  "release view"*) ${draft ? 'echo true' : 'exit 1'} ;;`,
    '  "run list"*"--status"*) ;;',
    '  "api "*"khayt-mac/releases"*) printf "v4.0.0-beta.98\\t2026-12-24T00:00:00Z\\n" ;;',
    `  "api "*"mac/version.json"*) echo '{"version":"4.0.0-beta.98","build":${out}}' ;;`,
    `  "run list"*) if [ -f "${root}/dispatched" ]; then echo 2; else echo 1; fi ;;`,
    `  "workflow run"*) touch "${root}/dispatched" ;;`,
    'esac', 'exit 0', '',
  ].join('\n'));
  sh(path.join(bin, 'xcrun'), `echo "xcrun $*" >> "${log}"\nexit 0\n`);
  // What is out: beta.98, in the feed and in its release's commit.txt.
  sh(path.join(bin, 'curl'), [
    'case "$*" in',
    `  *appcast.xml*) ${feedDown ? 'exit 22' : `echo '<item><sparkle:version>${out}</sparkle:version><sparkle:shortVersionString>4.0.0-beta.98</sparkle:shortVersionString></item>'`} ;;`,
    `  *commit.txt*) echo ${'a'.repeat(40)} ;;`,
    'esac', '',
  ].join('\n'));
  sh(path.join(bin, 'plutil'), 'case "$*" in *CFBundleVersion*) echo 999 ;; *SUFeedURL*) echo https://example.com/appcast.xml ;; *SUPublicEDKey*) echo KEY ;; esac\n');
  sh(path.join(bin, 'ditto'), 'touch "${@: -1}"\n');
  sh(path.join(bin, 'stat'), 'echo 123\n');
  sh(path.join(bin, 'sleep'), 'exit 0\n');
  const run = (...args) => {
    const r = spawnSync('bash', [path.join(repo, 'mac/release-local.sh'), ...args], {
      cwd: repo, encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, KHAYT_RELEASE_DIR: path.join(root, 'wt'), RELEASE_SHA: sha },
    });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    return { code: r.status, out: r.stdout + r.stderr, calls };
  };
  return { run, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('--draft-only builds, uploads the draft, and dispatches nothing', { skip }, () => {
  const r = rig();
  try {
    const { code, out, calls } = r.run('--draft-only');
    assert.equal(code, 0, out);
    assert.match(calls, /make-app/, 'it did not build');
    assert.match(calls, /gh release create v4\.0\.0-beta\.99 \S+\.zip mac\/dist\/commit\.txt --repo KhaytApp\/khayt-mac --draft/);
    assert.match(calls, /gh release upload v4\.0\.0-beta\.99 lib\/release-gates\.json/);
    assert.doesNotMatch(calls, /workflow run/, 'a draft-only run dispatched the publish');
    assert.doesNotMatch(calls, /run watch/);
    assert.match(out, /stopped at the draft/);
    assert.match(out, /release-local\.sh --publish/, 'it should say how to publish later');
  } finally { r.cleanup(); }
});

test('--publish builds nothing, needs the draft, and is what dispatches', { skip }, () => {
  const none = rig({ draft: false });
  try {
    const { code, out, calls } = none.run('--publish');
    assert.notEqual(code, 0);
    assert.match(out, /no draft of v4\.0\.0-beta\.99 to publish/);
    assert.doesNotMatch(calls, /workflow run|make-app|release create/);
  } finally { none.cleanup(); }
  const r = rig({ draft: true });
  try {
    const { code, out, calls } = r.run('--publish');
    assert.equal(code, 0, out);
    assert.match(calls, /gh workflow run mac-publish\.yml -R KhaytApp\/Khayt --ref main -f tag=v4\.0\.0-beta\.99 -f prerelease=true -f publish_appcast=true -f sha=[0-9a-f]{40}\b/,
      'the publish is told which commit the build is from (review Nov 26, L2)');
    assert.doesNotMatch(calls, /make-app|release create|release upload|notarytool/, 'publishing built or uploaded something');
  } finally { r.cleanup(); }
});

test('with neither, it still does both, as before; the two together are refused; an unknown option is refused', { skip }, () => {
  const r = rig();
  try {
    const { code, out, calls } = r.run();
    assert.equal(code, 0, out);
    assert.match(calls, /release create/);
    assert.match(calls, /workflow run mac-publish\.yml/);
  } finally { r.cleanup(); }
  for (const args of [['--draft-only', '--publish'], ['--draftonly']]) {
    const x = rig();
    try {
      const { code, calls } = x.run(...args);
      assert.notEqual(code, 0, args.join(' '));
      assert.doesNotMatch(calls, /workflow run|release create/, args.join(' '));
    } finally { x.cleanup(); }
  }
});

test('the script dispatches in one place only', () => {
  const s = fs.readFileSync(SCRIPT, 'utf8');
  assert.equal((s.match(/gh workflow run/g) || []).length, 1);
  assert.match(s, /publish\(\) \{[\s\S]*gh workflow run mac-publish\.yml/);
});

test('a bundled module that differs from lib/ after sync-js stops the release before the build (review Nov 26, L1)', { skip }, () => {
  const r = rig({ drift: true });
  try {
    const { code, out, calls } = r.run('--draft-only');
    assert.notEqual(code, 0);
    assert.match(out, /the bundled JS on origin\/main is not lib's/);
    assert.match(out, /some-module\.js/, 'it says which file');
    assert.doesNotMatch(calls, /make-app|release create|workflow run/);
  } finally { r.cleanup(); }
});

test('a commit that is not on main and not an allowed release branch stops before anything is built', { skip }, () => {
  const r = rig({ strayCommit: true });
  try {
    const { code, out, calls } = r.run('--draft-only');
    assert.notEqual(code, 0);
    assert.match(out, /is not on main, and it is not the head of release\/mac-4\.0\.0-beta\.99/);
    assert.doesNotMatch(calls, /make-app|release create|workflow run/);
    assert.notEqual(r.run('--publish').code, 0);
  } finally { r.cleanup(); }
});

test('a build number that is not higher than what is out, or a feed nobody can read, stops both halves', { skip }, () => {
  for (const [opts, why] of [
    [{ out: 999 }, /build 999 \(4\.0\.0-beta\.99\) is not higher than build 999 \(4\.0\.0-beta\.98\)/],
    [{ out: 1000 }, /build 999 \(4\.0\.0-beta\.99\) is not higher than build 1000 \(4\.0\.0-beta\.98\)/],
    [{ feedDown: true }, /cannot read the update feed/],
  ]) for (const args of [['--draft-only'], ['--publish'], []]) {
    const r = rig({ draft: args[0] === '--publish', ...opts });
    try {
      const { code, out, calls } = r.run(...args);
      assert.notEqual(code, 0, out);
      assert.match(out, why);
      assert.doesNotMatch(calls, /make-app|release create|release upload|workflow run/, args.join() || 'both halves');
    } finally { r.cleanup(); }
  }
});

test('mac-publish.yml checks out the commit it is given, and refuses one that is not on main (review Nov 26, L2)', () => {
  const w = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'mac-publish.yml'), 'utf8');
  assert.match(w, /\n      sha:\n/);
  assert.match(w, /ref: \$\{\{ inputs\.sha \|\| github\.sha \}\}/);
  assert.match(w, /merge-base --is-ancestor "\$SHA" origin\/main/);
});
