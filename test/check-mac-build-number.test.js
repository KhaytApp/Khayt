'use strict';
/** scripts/check-mac-build-number.js: a Mac build no install would be offered never goes out. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { feedBuilds, newest, refusal, check, YES } = require('../scripts/check-mac-build-number.js');

const item = (v, b) => `<item>\n<title>x</title>\n<sparkle:version>${b}</sparkle:version>\n<sparkle:shortVersionString>${v}</sparkle:shortVersionString>\n</item>`;
const SHA = 'c'.repeat(40);
/** What is out: `feed` [[version, build]], `releases` [[version, date, build]]. `gone` names what can't be read. */
function world({ feed = [['4.0.0-beta.49', 136]], releases = [['4.0.0-beta.49', '2026-12-24T15:51:01Z', 136]], gone = '', says } = {}) {
  let asked = '';
  return (cmd, args) => {
    const a = args.join(' ');
    if (gone && a.includes(gone)) throw new Error('curl: (22) 404');
    if (a.includes('appcast.xml')) return `<rss><channel>${feed.map((x) => item(...x)).join('')}</channel></rss>`;
    if (a.includes('khayt-mac/releases?')) return releases.map(([v, at]) => `v${v}\t${at}\n`).join('');
    if (a.includes('commit.txt')) { asked = /download\/v([^/]+)\//.exec(a)[1]; return SHA + '\n'; }
    if (a.includes(`version.json?ref=${SHA}`)) return says || JSON.stringify({ version: asked, build: releases.find((r) => r[0] === asked)[2] });
    throw new Error('asked for ' + a);
  };
}
const why = (version, build, w) => { try { check(version, build, world(w)); return null; } catch (e) { return e.message; } };

test('higher goes out, lower and equal do not, and both numbers are said', () => {
  assert.equal(why('4.0.0-beta.50', '137'), null);
  assert.equal(why('4.0.0-beta.50', '140'), null);
  assert.match(why('4.0.0-beta.50', '136'), /build 136 \(4\.0\.0-beta\.50\) is not higher than build 136 \(4\.0\.0-beta\.49\)/);
  assert.match(why('4.0.0-beta.50', '99'), /build 99 \(4\.0\.0-beta\.50\) is not higher than build 136/);
  assert.match(why('4.0.0-beta.49', '135'), /is not higher/, 'an older build of the version that is out');
});

test('an equal build goes on for the same version only: a publish that stopped half way', () => {
  assert.equal(why('4.0.0-beta.49', '136'), null);
  // Out as a release, and the feed never followed.
  assert.equal(why('4.0.0-beta.49', '136', { feed: [['4.0.0-beta.48', 135]] }), null);
  assert.match(refusal('4.0.0-beta.49', 136, [{ version: '4.0.0-beta.49', build: 136 }, { version: '4.0.0-beta.47', build: 136 }]), /4\.0\.0-beta\.47/);
});

test('a release that is out without the feed counts, a pre-release too; so does a higher one published earlier', () => {
  const releases = [['4.0.0-beta.49', '2026-12-24T00:00:00Z', 136], ['4.0.0-beta.50', '2026-12-28T00:00:00Z', 137]];
  assert.match(why('4.0.0-beta.51', '137', { releases }), /build 137 \(4\.0\.0-beta\.50\).*published release/);
  const crossed = [['4.0.0-beta.51', '2026-12-28T00:00:00Z', 140], ['4.0.0-beta.50', '2026-12-29T00:00:00Z', 138]];
  assert.match(why('4.0.0-beta.52', '139', { releases: crossed }), /build 140/);
  assert.deepEqual(newest(crossed.map(([version, at]) => ({ version, at }))), ['4.0.0-beta.50', '4.0.0-beta.51']);
  assert.deepEqual(newest([['4.0.0-beta.9', '1'], ['4.0.0-beta.10', '2'], ['4.0.0-alpha.67', '0']].map(([version, at]) => ({ version, at }))), ['4.0.0-beta.10']);
  assert.deepEqual(newest([['4.0.0', '1'], ['4.0.0-beta.99', '0']].map(([version, at]) => ({ version, at }))), ['4.0.0']);
});

test('the feed counts when it is ahead of the releases', () => {
  assert.match(why('4.0.0-beta.50', '137', { feed: [['4.0.0-beta.49', 200]] }), /build 200/);
});

test('anything that cannot be read is a refusal', () => {
  assert.match(why('4.0.0-beta.50', '137', { gone: 'appcast.xml' }), /cannot read the update feed/);
  assert.match(why('4.0.0-beta.50', '137', { gone: 'releases?' }), /cannot read the releases/);
  assert.match(why('4.0.0-beta.50', '137', { gone: 'commit.txt' }), /cannot read the build number of 4\.0\.0-beta\.49/);
  assert.match(why('4.0.0-beta.50', '137', { gone: 'version.json' }), /cannot read the build number/);
  assert.match(why('4.0.0-beta.50', '137', { releases: [] }), /lists no published release/);
  assert.match(why('4.0.0-beta.50', '137', { feed: [] }), /names no build/);
  assert.match(why('4.0.0-beta.50', '137', { says: '{"version":"4.0.0-beta.48","build":136}' }), /the commit it names is 4\.0\.0-beta\.48/);
  assert.match(why('4.0.0-beta.50', '137', { says: '<html>' }), /cannot read the build number/);
  assert.throws(() => feedBuilds('<item><sparkle:version>1</sparkle:version></item>'), /no build number or version/);
  for (const [v, b] of [['', '137'], ['4.0.0-beta.50', ''], ['4.0.0-beta.50', '137x'], ['4.0.0-beta.50', '0'], ['4.17.1-rc', '5']]) assert.ok(why(v, b), `${v} ${b}`);
});

test('every road asks before anything is signed or public, and goes by the first line', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const local = read('mac/release-local.sh'), pub = read('.github/workflows/mac-publish.yml'), ci = read('.github/workflows/mac-release.yml');
  for (const s of [local, pub, ci]) assert.ok(s.includes(`= "${YES}" ]`));
  const before = (s, a, b) => { assert.ok(s.includes(a), a); assert.ok(s.indexOf(a) < s.indexOf(b), `${a} before ${b}`); };
  before(local, 'origin/main:scripts/check-mac-build-number.js', '\npublish() {');
  before(local, 'origin/main:scripts/check-mac-build-number.js', './mac/make-app.sh');
  before(pub, 'origin/main:scripts/check-mac-build-number.js', '- name: Sign the archive');
  before(ci, 'node scripts/check-mac-build-number.js', '- name: Build the app');
  assert.equal(ci.split('node scripts/check-mac-build-number.js').length, 3, 'again before the release is made public');
  before(ci.slice(ci.indexOf('\n  publish:')), 'node scripts/check-mac-build-number.js', 'gh release create');
});
