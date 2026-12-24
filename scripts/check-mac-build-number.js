#!/usr/bin/env node
'use strict';
/**
 * May this Mac build number go out?  node check-mac-build-number.js <version> <build>
 *
 * Sparkle offers an update by its BUILD number alone. One that isn't higher than what is already
 * out reaches nobody, and nothing says so. It nearly happened on Dec 23 2026: beta.48 was cut twice.
 *
 * Compared with the highest of:
 *   - the feed every Mac reads;
 *   - the newest published release in KhaytApp/khayt-mac, by date and by version, pre-releases too:
 *     the feed names one build, and a release can be out without it. Its build is the one in
 *     mac/version.json at the commit its commit.txt names.
 * An equal build goes on for the same version only: a publish that stopped half way.
 * Anything that can't be read is a refusal.
 *
 * Asked by mac/release-local.sh, mac-publish.yml and mac-release.yml. They go on only when the FIRST
 * LINE is "the build number may go out"; an exit code of 0 is also what a file that did nothing gives.
 */
const { execFileSync } = require('child_process');

const YES = 'the build number may go out';
const FEED = 'https://khaytapp.com/mac/appcast.xml';
const MAC = 'KhaytApp/khayt-mac';
const APP = 'KhaytApp/Khayt';

/** {version, build} of every item in a feed. Throws when it names none. */
function feedBuilds(xml) {
  const out = String(xml).split(/<item[\s>]/).slice(1).map((item) => {
    const build = (/<sparkle:version>\s*(\d+)\s*<\/sparkle:version>/.exec(item) || [])[1];
    const version = (/<sparkle:shortVersionString>\s*([^<\s]+)\s*<\/sparkle:shortVersionString>/.exec(item) || [])[1];
    if (!build || !version) throw new Error('an item in the feed has no build number or version');
    return { version, build: Number(build), from: 'the feed' };
  });
  if (!out.length) throw new Error('the feed names no build');
  return out;
}

/** 4.0.0 > 4.0.0-beta.10 > 4.0.0-beta.9 > 4.0.0-alpha.67; null for a tag that is no version. */
function order(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta)\.(\d+))?$/.exec(version);
  return m && [+m[1], +m[2], +m[3], m[4] ? ['alpha', 'beta'].indexOf(m[4]) : 2, +(m[5] || 0)];
}
function higher(a, b) {
  const x = order(a), y = order(b);
  for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The versions to look at: the newest published by date, and the highest. Usually one. */
function newest(releases) {
  const out = releases.filter((r) => order(r.version) && r.at);
  if (!out.length) throw new Error(`${MAC} lists no published release`);
  const last = out.reduce((a, b) => (b.at > a.at ? b : a)).version;
  const top = out.reduce((a, b) => (higher(b.version, a.version) ? b : a)).version;
  return [...new Set([last, top])];
}

/** Null when it may go out, else why not. `published`: [{version, build, from}]. */
function refusal(version, build, published) {
  const top = published.reduce((a, b) => (b.build > a.build ? b : a));
  if (build > top.build) return null;
  if (build === top.build && published.every((p) => p.build !== build || p.version === version)) return null;
  const rival = build === top.build ? published.find((p) => p.build === build && p.version !== version) : top;
  return `build ${build} (${version}) is not higher than build ${rival.build} (${rival.version}), which is already out (${rival.from}). `
    + 'No Mac would be offered it. Cut the Mac version again with a higher build number.';
}

/** `run(command, args)` gives its output as text, and throws when it fails. */
function check(version, build, run) {
  if (!order(version || '')) throw new Error(`"${version}" is not a Mac version`);
  if (!/^[1-9]\d*$/.test(String(build))) throw new Error(`"${build}" is not a build number`);
  const read = (what, f) => { try { return f(); } catch (e) { throw new Error(`cannot read ${what}: ${String(e.message || e).split('\n')[0]}`); } };
  const published = read(`the update feed (${FEED})`, () => feedBuilds(
    run('curl', ['-fsSL', '--max-time', '30', '--retry', '2', '-H', 'Cache-Control: no-cache', FEED])));
  const releases = read(`the releases of ${MAC}`, () => run('gh', ['api', '--paginate', `repos/${MAC}/releases?per_page=100`,
    '--jq', '.[] | select(.draft | not) | [.tag_name, .published_at] | @tsv'])
    .split('\n').filter(Boolean).map((l) => { const [tag, at] = l.split('\t'); return { version: tag.replace(/^v/, ''), at }; }));
  for (const v of read(`the releases of ${MAC}`, () => newest(releases))) {
    published.push(read(`the build number of ${v}`, () => {
      const sha = run('curl', ['-fsSL', '--max-time', '30', '--retry', '2', `https://github.com/${MAC}/releases/download/v${v}/commit.txt`]).trim();
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('its commit.txt names no commit');
      const at = JSON.parse(run('gh', ['api', '-H', 'Accept: application/vnd.github.raw', `repos/${APP}/contents/mac/version.json?ref=${sha}`]));
      if (at.version !== v || !Number.isInteger(at.build)) throw new Error(`the commit it names is ${at.version} (build ${at.build})`);
      return { version: v, build: at.build, from: 'the published release' };
    }));
  }
  const why = refusal(version, Number(build), published);
  if (why) throw new Error(why);
  return published;
}

if (require.main === module) {
  const [version, build] = process.argv.slice(2);
  try {
    const out = check(version, build, (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 }));
    console.log(YES);
    console.log(`build ${build} (${version}); already out: ${out.map((p) => `${p.build} (${p.version}, ${p.from})`).join(', ')}`);
  } catch (e) {
    console.log(e.message);
    process.exit(1);
  }
}

module.exports = { YES, feedBuilds, newest, refusal, check };
