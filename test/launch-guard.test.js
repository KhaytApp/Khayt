'use strict';
/**
 * lib/launch-guard.js and lib/main/open-guard.js: a file the desktop hands to the system to open is a
 * document, never a launcher, shortcut or program under a document's name, and never a macOS Finder
 * alias (followed by the system whatever it is named; #3416 review). Held to
 * test/fixtures/launch-guard-vectors.json; every place main.js calls shell.openPath on a file checks it.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const G = require(path.join(ROOT, 'lib/launch-guard.js'));
const { createOpenGuard } = require(path.join(ROOT, 'lib/main/open-guard.js'));
const V = require(path.join(ROOT, 'test/fixtures/launch-guard-vectors.json'));

test('launcherKind: every vector', () => {
  assert.equal(V.headBytes, G.HEAD_BYTES);
  assert.ok(V.launcherKind.length >= 28);
  for (const c of V.launcherKind) assert.equal(G.launcherKind(Buffer.from(c.head, 'hex')), c.kind, c.name);
  assert.ok(V.launcherKind.some((c) => c.kind === null) && V.launcherKind.some((c) => c.kind !== null));
});

test('finderInfoIsAlias: every vector', () => {
  for (const c of V.finderInfoIsAlias) assert.equal(G.finderInfoIsAlias(c.hex), c.alias, c.name);
});

function tmpFile(name, bytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-launch-'));
  const p = path.join(dir, name);
  fs.writeFileSync(p, bytes);
  return { p, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the guard on a real file: a document opens; a .desktop entry or a shortcut named x.stl does not', () => {
  const g = createOpenGuard({ fs, platform: 'linux' });
  const ok = tmpFile('part.stl', 'solid part\nendsolid part\n');
  const desk = tmpFile('part.stl', '[Desktop Entry]\nType=Application\nExec=xcalc\n');
  const lnk = tmpFile('part.stl', Buffer.from('4c0000000114020000000000c000000000000046', 'hex'));
  try {
    assert.equal(g.refusal(ok.p), null);
    assert.equal(g.refusal(desk.p), 'desktop-entry');
    assert.equal(g.refusal(lnk.p), 'windows-shortcut');
    assert.equal(g.refusal(path.join(os.tmpdir(), 'no-such-khayt-file.stl')), 'unreadable');
  } finally { ok.done(); desk.done(); lnk.done(); }
});

test('macOS: the alias flag is read through xattr, and only on macOS', () => {
  const calls = [];
  const flagged = createOpenGuard({ fs, platform: 'darwin', execFileSync: (cmd, args) => { calls.push([cmd, args[0], args[1]]); return '00 00 00 00 00 00 00 00 80 00 00 00 00 00 00 00\n00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00\n'; } });
  const plain = createOpenGuard({ fs, platform: 'darwin', execFileSync: () => { throw new Error('No such xattr'); } });
  const elsewhere = createOpenGuard({ fs, platform: 'win32', execFileSync: () => { throw new Error('never called'); } });
  const f = tmpFile('part.stl', 'solid part\n');
  try {
    assert.equal(flagged.refusal(f.p), 'mac-alias');
    assert.deepEqual(calls, [['/usr/bin/xattr', '-px', 'com.apple.FinderInfo']]);
    assert.equal(plain.refusal(f.p), null, 'no FinderInfo: not an alias');
    assert.equal(elsewhere.refusal(f.p), null);
  } finally { f.done(); }
});

test('macOS, for real: a file carrying the Finder alias flag is refused (nothing is opened)', { skip: process.platform !== 'darwin' }, () => {
  const g = createOpenGuard({ fs, platform: 'darwin' });
  const f = tmpFile('part.stl', 'solid part\n');
  try {
    assert.equal(g.refusal(f.p), null, 'the same file without the flag opens');
    execFileSync('/usr/bin/xattr', ['-wx', 'com.apple.FinderInfo', '0000000000000000800000000000000000000000000000000000000000000000', f.p]);
    assert.equal(g.refusal(f.p), 'mac-alias');
  } finally { f.done(); }
});

test('every shell.openPath on a FILE in main.js is checked by the guard first', () => {
  const src = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const lines = src.split('\n');
  const files = [];
  lines.forEach((l, i) => {
    const m = l.match(/shell\.openPath\(([^)]*)\)/);
    if (!m) return;
    // Folders the app owns open as folders: no document to check.
    if (/Dir\(|path\.dirname\(/.test(m[1])) return;
    if (/\/\/ a folder, not a document/.test(l)) return;   // marked where it is written
    files.push(i);
  });
  assert.ok(files.length >= 4, 'the four file opens');
  for (const i of files) {
    const before = lines.slice(Math.max(0, i - 3), i + 1).join('\n');
    assert.match(before, /OpenGuard\.refusal\(/, `main.js:${i + 1} opens a file unchecked: ${lines[i].trim()}`);
  }
});
