'use strict';
/**
 * lib/launch-guard.js and lib/main/open-guard.js: a file the desktop hands to the system to open is a
 * document, never a launcher, shortcut or program under a document's name, never a macOS Finder alias
 * and never a file bound to its own app (both followed by the system whatever the file is named;
 * #3416 and #3417 reviews). Held to test/fixtures/launch-guard-vectors.json; every place main.js
 * calls shell.openPath on a file checks THAT file first.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const G = require(path.join(ROOT, 'lib/launch-guard.js'));
const SafeFilePath = require(path.join(ROOT, 'lib/safe-file-path.js'));
const { createOpenGuard } = require(path.join(ROOT, 'lib/main/open-guard.js'));
const V = require(path.join(ROOT, 'test/fixtures/launch-guard-vectors.json'));

test('launcherKind: every vector', () => {
  assert.equal(V.headBytes, G.HEAD_BYTES);
  assert.ok(V.launcherKind.length >= 35);
  for (const c of V.launcherKind) assert.equal(G.launcherKind(Buffer.from(c.head, 'hex')), c.kind, c.name);
  assert.ok(V.launcherKind.some((c) => c.kind === null) && V.launcherKind.some((c) => c.kind !== null));
});

test('finderInfoIsAlias: every vector', () => {
  for (const c of V.finderInfoIsAlias) assert.equal(G.finderInfoIsAlias(c.hex), c.alias, c.name);
});

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-launch-')); }
function tmpFile(name, bytes) {
  const dir = tmpDir();
  const p = path.join(dir, name);
  fs.writeFileSync(p, bytes);
  return { p, dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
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

// A stand-in for /usr/bin/xattr: `list` answers `xattr <path>`, `read` answers `xattr -px FinderInfo`.
function macGuard({ list, read }) {
  const calls = [];
  const execFileSync = (cmd, args) => {
    calls.push(args.length === 1 ? 'list' : 'read:' + args[1]);
    assert.equal(cmd, '/usr/bin/xattr');
    const answer = args.length === 1 ? list : read;
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { g: createOpenGuard({ fs, platform: 'darwin', execFileSync }), calls };
}
const ALIAS_HEX = '00 00 00 00 00 00 00 00 80 00 00 00 00 00 00 00\n00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00\n';
const timedOut = () => Object.assign(new Error('spawnSync /usr/bin/xattr ETIMEDOUT'), { code: 'ETIMEDOUT' });

test('macOS: attributes listed once; FinderInfo read only when there; the alias flag and OpenWith refused', () => {
  const f = tmpFile('part.stl', 'solid part\n');
  try {
    const none = macGuard({ list: '' });
    assert.equal(none.g.refusal(f.p), null);
    assert.deepEqual(none.calls, ['list'], 'nothing listed, nothing read');
    const plain = macGuard({ list: 'com.apple.quarantine\ncom.apple.FinderInfo\n', read: '00'.repeat(32) });
    assert.equal(plain.g.refusal(f.p), null);
    assert.deepEqual(plain.calls, ['list', 'read:com.apple.FinderInfo']);
    assert.equal(macGuard({ list: 'com.apple.FinderInfo\n', read: ALIAS_HEX }).g.refusal(f.p), 'mac-alias');
    assert.equal(macGuard({ list: 'com.apple.LaunchServices.OpenWith\n' }).g.refusal(f.p), 'mac-open-with');
    const elsewhere = createOpenGuard({ fs, platform: 'win32', execFileSync: () => { throw new Error('never called'); } });
    assert.equal(elsewhere.refusal(f.p), null);
  } finally { f.done(); }
});

test('macOS FAILS CLOSED: a list or read that errs, times out or answers nonsense refuses the file', () => {
  const f = tmpFile('part.stl', 'solid part\n');
  try {
    assert.equal(macGuard({ list: timedOut() }).g.refusal(f.p), 'unreadable', 'a stalled share is not "no alias"');
    assert.equal(macGuard({ list: Object.assign(new Error('exit 1'), { status: 1 }) }).g.refusal(f.p), 'unreadable');
    assert.equal(macGuard({ list: 'com.apple.FinderInfo\n', read: timedOut() }).g.refusal(f.p), 'unreadable');
    assert.equal(macGuard({ list: 'com.apple.FinderInfo\n', read: 'xattr: something odd' }).g.refusal(f.p), 'unreadable');
  } finally { f.done(); }
});

test('macOS, for real: the alias flag and a per-file OpenWith are refused (nothing is opened)', { skip: process.platform !== 'darwin' }, () => {
  const g = createOpenGuard({ fs, platform: 'darwin' });
  const a = tmpFile('part.stl', 'solid part\n');
  const b = tmpFile('part.stl', 'solid part\n');
  try {
    assert.equal(g.refusal(a.p), null, 'the same file without either opens');
    execFileSync('/usr/bin/xattr', ['-wx', 'com.apple.FinderInfo', '0000000000000000800000000000000000000000000000000000000000000000', a.p]);
    assert.equal(g.refusal(a.p), 'mac-alias');
    // A fixture only: any value under that name is refused, and the file is never opened.
    execFileSync('/usr/bin/xattr', ['-w', 'com.apple.LaunchServices.OpenWith', 'fixture', b.p]);
    assert.equal(g.refusal(b.p), 'mac-open-with');
  } finally { a.done(); b.done(); }
});

test('a library file opened with the system app must be a MODEL where it really is (#3417 review 1)', () => {
  const lib = tmpDir();
  try {
    fs.mkdirSync(path.join(lib, 'x'));
    const within = (p) => SafeFilePath.realFileWithin(p, { dirs: [lib], exts: SafeFilePath.MODEL_EXTS, fs, path });
    fs.writeFileSync(path.join(lib, 'x', 'part.stl'), 'solid part\n');
    assert.equal(within(path.join(lib, 'x', 'part.stl')).ok, true);
    for (const name of ['run.command', 'app.jar', 'a.terminal', 'b.inetloc', 'c.fileloc', 'd.pkg', 'e.dmg', 'f.bat', 'g.cmd', 'h.vbs', 'i.js', 'j.hta', 'k.msi']) {
      fs.writeFileSync(path.join(lib, 'x', name), 'echo hi\n');
      assert.equal(within(path.join(lib, 'x', name)).ok, false, name);
    }
    // part.stl as a symlink to run.command: judged where it really is.
    fs.symlinkSync(path.join(lib, 'x', 'run.command'), path.join(lib, 'x', 'linked.stl'));
    assert.equal(within(path.join(lib, 'x', 'linked.stl')).ok, false, 'a model name over a script');
    fs.mkdirSync(path.join(lib, 'x', 'folder.stl'));
    assert.equal(within(path.join(lib, 'x', 'folder.stl')).ok, false, 'a folder (or .app) named like a model');
  } finally { fs.rmSync(lib, { recursive: true, force: true }); }
});

test('a linked folder picked through a symlink still opens its models by real path (#3417 re-verify 1)', () => {
  const base = tmpDir();
  try {
    const realFolder = path.join(base, 'nas', 'models');
    fs.mkdirSync(realFolder, { recursive: true });
    fs.writeFileSync(path.join(realFolder, 'part.stl'), 'solid part\n');
    fs.writeFileSync(path.join(realFolder, 'run.command'), 'echo hi\n');
    const picked = path.join(base, 'Linked');                     // the folder as the user picked it
    fs.symlinkSync(realFolder, picked);
    const within = (p) => SafeFilePath.realFileWithin(p, { dirs: [picked], exts: SafeFilePath.MODEL_EXTS, fs, path });
    const r = within(path.join(picked, 'part.stl'));
    assert.equal(r.ok, true, 'a model under a symlinked linked folder is refused');
    assert.equal(r.real, fs.realpathSync(path.join(realFolder, 'part.stl')));
    assert.equal(within(path.join(picked, 'run.command')).ok, false);
    const outside = path.join(base, 'elsewhere.stl');
    fs.writeFileSync(outside, 'solid x\n');
    assert.equal(within(outside).ok, false, 'a model outside the linked folder');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

// Folders the app opens as folders, each by the exact expression it opens. Anything else that
// main.js hands to shell.openPath is a FILE, and must be checked by OpenGuard.refusal on that same
// variable earlier in the same function.
const FOLDER_OPENS = new Map([
  ['productsDir()', 'the products folder'],
  ['orderFilesDir()', 'the order files folder'],
  ['orderPhotosDir()', 'the order photos folder'],
  ['backupsDir()', 'the backups folder'],
  ['path.dirname(fp)', 'the folder holding the book'],
  ['dest', 'the BedReady-Library folder in Downloads'],
  ['dir', 'the slicer\'s filament folder'],
]);

test('every shell.openPath on a FILE in main.js is checked by the guard on THAT variable first (#3417 review 6)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const lines = src.split('\n');
  let files = 0;
  const seenFolders = new Map();
  lines.forEach((l, i) => {
    const m = l.match(/shell\.openPath\(((?:[^()]|\([^()]*\))*)\)/);
    if (!m) return;
    const arg = m[1].trim();
    if (FOLDER_OPENS.has(arg)) { seenFolders.set(arg, (seenFolders.get(arg) || 0) + 1); return; }
    files++;
    // The function it is in: back to the nearest handler or function declaration.
    let start = i;
    while (start > 0 && !/^(ipcMain\.handle\(|(async )?function )/.test(lines[start])) start--;
    const body = lines.slice(start, i + 1).join('\n');
    const esc = arg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(body, new RegExp('OpenGuard\\.refusal\\(' + esc + '\\)'), `main.js:${i + 1} opens ${arg} without OpenGuard.refusal(${arg})`);
  });
  assert.ok(files >= 5, 'the file opens: ' + files);
  // Each exempt expression opens exactly once: a second `shell.openPath(dest)` elsewhere is a new open,
  // and may be a file, so it is not exempt by its name alone (#3417 re-verify).
  for (const [expr, what] of FOLDER_OPENS) {
    assert.equal(seenFolders.get(expr) || 0, 1, `shell.openPath(${expr}) (${what}) should occur exactly once in main.js`);
  }
});

test('open-in-slicer\'s system fallback opens the REAL path of a checked model, each checked again before it opens', () => {
  const src = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const i = src.indexOf("ipcMain.handle('hub:printlib-open-in-slicer'");
  const body = src.slice(i, src.indexOf('\n});', i));
  assert.match(body, /const dirs = inLibrary \? printLibRoots\(\)\.roots : linkedFolders\.ownFolders\(\);/);
  assert.match(body, /SafeFilePath\.realFileWithin\(asked, \{ dirs, exts: SafeFilePath\.MODEL_EXTS/);
  assert.match(body, /for \(const real of reals\) \{\n\s+if \(OpenGuard\.refusal\(real\)\) return [^\n]+\n\s+await shell\.openPath\(real\);/);
  assert.doesNotMatch(body, /shell\.openPath\(safe\)/, 'never the path as asked');
  // openable() compares a path lexically with the folders AS PICKED: given the real path, a linked
  // folder reached through a symlink would refuse every part. It is asked of the path as asked, above.
  assert.doesNotMatch(body, /openable\(r\.real\)/, 'the real path is judged against the folders as picked');
  assert.match(body, /linkedFolders\.openable\(safe\)/, 'the asked path is no longer checked as a linked file');
});
