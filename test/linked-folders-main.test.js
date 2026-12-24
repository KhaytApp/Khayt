'use strict';
/**
 * lib/main/linked-folders.js: this computer's id, which folders it may link and READ, and the
 * walk that finds and fingerprints models in place. Driven with a temp folder and a fake book;
 * synthetic files only.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createLinkedFolders } = require('../lib/main/linked-folders.js');
// The system list and the refusal order are the shared rule now (the Mac holds them too).
const { systemFolders } = require('../lib/linked-folders.js');
const { hashFile } = require('../lib/main/stream-hash.js');

function world() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-linked-')));
  const userData = path.join(base, 'userData'); fs.mkdirSync(userData);
  const vault = path.join(base, 'Khayt Library'); fs.mkdirSync(vault);
  const nas = path.join(base, 'NAS', 'prints'); fs.mkdirSync(nas, { recursive: true });
  const book = { linked: [] };
  const store = { printFiles: [] };
  // The temp folder is under /var (macOS: /private/var), itself a system folder: the real list
  // is tested on its own below, and each world names the ones it guards.
  const deps = {
    fs, path, crypto, userDataDir: () => userData, settings: () => book, book: () => store,
    libraryRoots: () => [vault], hashFile, platform: 'linux', hostname: () => 'Workshop PC.local',
    systemFolders: { exact: ['/'], tree: [] },
  };
  const make = (over) => createLinkedFolders(Object.assign({}, deps, over));
  const lf = make();
  const put = (rel, body = 'solid x\nendsolid x\n') => { const p = path.join(base, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };
  // Linked as the app does it: picked in this computer's dialog (confirmed), then written to the book.
  const link = (p) => { assert.equal(lf.confirm(p), true, `confirm ${p}`); book.linked.push({ path: p, computer: lf.computerId(), label: lf.computerLabel() }); };
  return { base, userData, vault, nas, book, store, lf, make, put, link, done: () => fs.rmSync(base, { recursive: true, force: true }) };
}

test('this computer\'s id is made once, kept outside the book, and a bad one is replaced', () => {
  const w = world();
  try {
    const id = w.lf.computerId();
    assert.match(id, /^pc-[0-9a-f]{16}$/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.userData, 'linked-computer.json'), 'utf8')), { id });
    assert.equal(JSON.stringify(w.book).includes(id), false, 'never written into the book by itself');
    const again = w.make({ hostname: undefined });
    assert.equal(again.computerId(), id, 'the same id next launch');
    fs.writeFileSync(path.join(w.userData, 'linked-computer.json'), '{"id":"mac-0000"}');
    const fresh = w.make({ hostname: undefined });
    assert.notEqual(fresh.computerId(), 'mac-0000');
    assert.match(fresh.computerId(), /^pc-[0-9a-f]{16}$/);
    assert.equal(w.lf.computerLabel(), 'Workshop PC');
  } finally { w.done(); }
});

test('a folder inside the library or around it is refused, each with its own reason', () => {
  const w = world();
  try {
    assert.deepEqual(w.lf.checkPick(path.join(w.vault, 'Models')), { ok: false, reason: 'inside' });
    assert.deepEqual(w.lf.checkPick(w.vault), { ok: false, reason: 'inside' });
    const shelf = path.join(w.base, 'Shelf'); fs.mkdirSync(path.join(shelf, 'Lib'), { recursive: true });
    assert.deepEqual(w.make({ libraryRoots: () => [path.join(shelf, 'Lib')] }).checkPick(shelf), { ok: false, reason: 'around' });
    assert.deepEqual(w.lf.checkPick(w.base), { ok: false, reason: 'system' }, 'around the library AND userData: the stronger reason');
    assert.deepEqual(w.lf.checkPick('relative/prints'), { ok: false, reason: 'not-absolute' });
    assert.deepEqual(w.lf.checkPick(path.join(w.base, 'nope')), { ok: false, reason: 'unreadable' });
    const ok = w.lf.checkPick(w.nas);
    assert.deepEqual(ok, { ok: true, path: w.nas, computer: w.lf.computerId(), label: 'Workshop PC' });
    w.link(w.nas);
    assert.deepEqual(w.lf.checkPick(w.nas + '/'), { ok: false, reason: 'already' });
  } finally { w.done(); }
});

test('only THIS computer\'s entries are its folders: not another\'s, not the Mac app\'s plain strings, not a refused one', () => {
  const w = world();
  try {
    const mine = path.join(w.base, 'Mine'); fs.mkdirSync(mine);
    w.book.linked.push(w.nas);                                                        // the Mac app's
    w.book.linked.push({ path: path.join(w.base, 'Theirs'), computer: 'pc-ffffffffffffffff', label: 'Office PC' });
    w.book.linked.push({ path: w.base, computer: w.lf.computerId(), label: 'x' });    // around the library
    w.book.linked.push({ path: mine, computer: w.lf.computerId(), label: 'x' });
    assert.deepEqual(w.lf.ownFolders(), [], 'in the book with this computer\'s id, but never picked here');
    w.lf.confirm(mine);
    assert.deepEqual(w.lf.ownFolders(), [mine]);
    const onMac = w.make({ platform: 'darwin' });
    assert.deepEqual(onMac.ownFolders(), [mine], 'the desktop on a Mac does not take the Mac app\'s plain strings');
  } finally { w.done(); }
});

test('READ: a file in one of this computer\'s folders, and nothing else', () => {
  const w = world();
  try {
    const inside = w.put('NAS/prints/a/b.3mf');
    const outside = w.put('Downloads/x.stl');
    const theirs = w.put('Theirs/y.stl');
    w.book.linked.push({ path: path.join(w.base, 'Theirs'), computer: 'pc-ffffffffffffffff', label: 'Office PC' });
    assert.equal(w.lf.readable(inside), false, 'not linked yet');
    w.link(w.nas);
    assert.equal(w.lf.readable(inside), true);
    assert.equal(w.lf.readable(path.join(w.nas, 'a', '..', '..', '..', 'Downloads', 'x.stl')), false, '.. out of the folder');
    assert.equal(w.lf.readable(outside), false);
    assert.equal(w.lf.readable(theirs), false, 'another computer\'s folder');
    assert.equal(w.lf.readable('relative.stl'), false);
    assert.equal(w.lf.readable(''), false);
    assert.equal(w.lf.readable(null), false);
    const escape = path.join(w.nas, 'escape.stl');
    fs.symlinkSync(outside, escape);
    assert.equal(w.lf.readable(escape), false, 'a symlink out of the folder is not inside it');
    const linkedDir = path.join(w.nas, 'out');
    fs.symlinkSync(path.join(w.base, 'Downloads'), linkedDir);
    assert.equal(w.lf.readable(path.join(linkedDir, 'x.stl')), false, 'nor a file through a linked directory');
    const into = path.join(w.base, 'Downloads', 'into.3mf');
    fs.symlinkSync(inside, into);
    assert.equal(w.lf.readable(into), false, 'a path outside the folder is refused even when it leads into it');
  } finally { w.done(); }
});

test('READ: an entry the book holds but this computer would refuse grants nothing', () => {
  const w = world();
  try {
    const f = w.put('elsewhere/z.stl');
    w.book.linked.push({ path: w.base, computer: w.lf.computerId(), label: 'x' }); // around the library
    assert.equal(w.lf.readable(f), false);
    assert.equal(w.lf.readable(w.put('Khayt Library/m.stl')), false, 'the library is read by its own rule, not this one');
  } finally { w.done(); }
});

test('the walk: models only, hidden and the library skipped, symlinks not followed, known left alone, each fingerprinted', async () => {
  const w = world();
  try {
    const a = w.put('NAS/prints/bins/a.3mf', 'one');
    const b = w.put('NAS/prints/b.STL', 'two');
    w.put('NAS/prints/readme.txt');
    w.put('NAS/prints/.hidden/c.stl');
    w.put('NAS/prints/.d.stl');
    const known = w.put('NAS/prints/known.stl', 'three');
    fs.symlinkSync(w.put('Downloads/x.stl'), path.join(w.nas, 'link.stl'));
    w.link(w.nas);
    w.store.printFiles.push({ id: 'r1', externalPath: known });   // already this computer's record
    const hashed = [];
    const r = await w.lf.scan({ progress: (p) => { if (p.phase === 'hash') hashed.push(p.name); } });
    assert.deepEqual(hashed.sort(), ['a.3mf', 'b.STL'], 'a symlink is never found, so never fingerprinted');
    assert.equal(r.stopped, false);
    assert.deepEqual(r.folders, [w.nas]);
    const byPath = Object.fromEntries(r.found.map((f) => [f.path, f]));
    assert.deepEqual(Object.keys(byPath).sort(), [a, b].sort());
    assert.equal(byPath[a].rel, 'bins/a.3mf');
    assert.equal(byPath[a].contentHash, crypto.createHash('sha256').update('one').digest('hex'));
    assert.equal(byPath[b].size, 3);
  } finally { w.done(); }
});

test('a linked folder that comes to hold the library stops counting: nothing in it is walked or readable', async () => {
  const w = world();
  try {
    const nested = path.join(w.nas, 'Khayt Library 2');
    const v = w.put('NAS/prints/Khayt Library 2/v.stl');
    const m = w.put('NAS/prints/m.stl');
    w.link(w.nas);
    assert.equal(w.lf.readable(m), true);
    const lf = w.make({ libraryRoots: () => [w.vault, nested] });
    assert.deepEqual(lf.ownFolders(), []);
    assert.deepEqual((await lf.scan({})).found, []);
    assert.equal(lf.readable(m), false);
    assert.equal(lf.readable(v), false);
  } finally { w.done(); }
});

test('Stop: nothing found before the fingerprints is kept; a stop part-way keeps the fingerprinted ones', async () => {
  const w = world();
  try {
    for (let i = 0; i < 6; i++) w.put(`NAS/prints/m${i}.stl`, `m${i}`);
    w.link(w.nas);
    const now = await w.lf.scan({ stop: () => true });
    assert.deepEqual(now, { stopped: true, folders: [w.nas], found: [], same: 0 });
    let hashed = 0;
    const r = await w.lf.scan({ stop: () => hashed >= 2, progress: (p) => { if (p.phase === 'hash') hashed = p.done; } });
    assert.equal(r.stopped, true);
    assert.equal(r.found.length, 2);
    assert.ok(r.found.every((f) => /^[0-9a-f]{64}$/.test(f.contentHash)));
  } finally { w.done(); }
});

test('only: one folder of this computer\'s, never one it does not own', async () => {
  const w = world();
  try {
    w.put('NAS/prints/a.stl'); w.put('Other/b.stl'); w.put('Downloads/c.stl');
    const other = path.join(w.base, 'Other');
    w.link(w.nas); w.link(other);
    assert.deepEqual((await w.lf.scan({ only: [other] })).found.map((f) => path.basename(f.path)), ['b.stl']);
    const notMine = await w.lf.scan({ only: [path.join(w.base, 'Downloads')] });
    assert.deepEqual(notMine.found, []);
    assert.deepEqual(notMine.folders, [], 'a folder this computer did not link is not walked at all');
  } finally { w.done(); }
});

test('a system folder, the user\'s private folders, or the app\'s userData — or a folder around one — is refused', () => {
  const w = world();
  try {
    const sys = path.join(w.base, 'System'); fs.mkdirSync(path.join(sys, 'Fonts'), { recursive: true });
    const lf = w.make({ systemFolders: { exact: ['/'], tree: [sys] } });
    assert.deepEqual(lf.checkPick('/'), { ok: false, reason: 'system' });
    assert.deepEqual(lf.checkPick(sys), { ok: false, reason: 'system' });
    assert.deepEqual(lf.checkPick(path.join(sys, 'Fonts')), { ok: false, reason: 'system' });
    assert.deepEqual(lf.checkPick(w.userData), { ok: false, reason: 'system' }, 'the app\'s own settings');
    fs.mkdirSync(path.join(w.userData, 'sub'));
    assert.deepEqual(lf.checkPick(path.join(w.userData, 'sub')), { ok: false, reason: 'system' });
    const holder = path.join(w.base, 'Home'); fs.mkdirSync(path.join(holder, 'Data'), { recursive: true });
    const around = w.make({ userDataDir: () => path.join(holder, 'Data') });
    assert.deepEqual(around.checkPick(holder), { ok: false, reason: 'system' }, 'a folder around userData exposes it');
    assert.equal(lf.checkPick(w.nas).ok, true);
  } finally { w.done(); }
});

test('refusals are asked of the REAL path: a link that leads into the library, the system or userData is refused', () => {
  const w = world();
  try {
    const sys = path.join(w.base, 'System'); fs.mkdirSync(sys);
    const lf = w.make({ systemFolders: { exact: ['/'], tree: [sys] } });
    const toLib = path.join(w.base, 'nice-name'); fs.symlinkSync(w.vault, toLib);
    const toSys = path.join(w.base, 'models'); fs.symlinkSync(sys, toSys);
    const toData = path.join(w.base, 'prints2'); fs.symlinkSync(w.userData, toData);
    const toRoot = path.join(w.base, 'all'); fs.symlinkSync('/', toRoot);
    assert.deepEqual(lf.checkPick(toLib), { ok: false, reason: 'inside' });
    assert.deepEqual(lf.checkPick(toSys), { ok: false, reason: 'system' });
    assert.deepEqual(lf.checkPick(toData), { ok: false, reason: 'system' });
    assert.deepEqual(lf.checkPick(toRoot), { ok: false, reason: 'system' });
    // Written into the book anyway (by hand, or by an older build): it grants nothing.
    w.book.linked.push({ path: toData, computer: lf.computerId(), label: 'x' });
    fs.writeFileSync(path.join(w.userData, 'secret.stl'), 'k');
    assert.deepEqual(lf.ownFolders(), []);
    assert.equal(lf.readable(path.join(toData, 'secret.stl')), false);
  } finally { w.done(); }
});

test('READ is asked again at open time: a file swapped for a symlink after it was found is refused', async () => {
  const w = world();
  try {
    const f = w.put('NAS/prints/a.stl', 'one');
    const outside = w.put('Downloads/secret.stl', 'two');
    w.link(w.nas);
    assert.equal(w.lf.readable(f), true);
    fs.rmSync(f); fs.symlinkSync(outside, f);
    assert.equal(w.lf.readable(f), false);
  } finally { w.done(); }
});

test('the real system list: Windows, macOS and Linux each guard their own', () => {
  const win = systemFolders('win', 'C:\\Users\\ana', { SystemDrive: 'D:', windir: 'D:\\Windows' });
  assert.deepEqual(win.exact, ['D:\\']);
  assert.ok(win.tree.includes('D:\\Windows') && win.tree.includes('C:\\Users\\ana\\AppData'));
  assert.ok(win.tree.includes('D:\\Program Files'));
  assert.deepEqual(systemFolders('win', '', {}).exact, ['C:\\'], 'C: when the system says nothing');
  const mac = systemFolders('mac', '/Users/ana', {});
  assert.deepEqual(mac.exact, ['/']);
  for (const p of ['/System', '/Library', '/private', '/Users/ana/Library']) assert.ok(mac.tree.includes(p), p);
  const lin = systemFolders('linux', '/home/ana', {});
  for (const p of ['/etc', '/proc', '/home/ana/.config', '/home/ana/.ssh']) assert.ok(lin.tree.includes(p), p);
  assert.ok(!lin.tree.includes('/mnt') && !lin.tree.includes('/media') && !mac.tree.includes('/Volumes'), 'where a NAS is mounted stays linkable');
});

test('one set of models: a file the Mac already indexed is remembered here, in userData, and not added again', async () => {
  const w = world();
  try {
    const body = 'same bytes';
    const hash = crypto.createHash('sha256').update(body).digest('hex');
    const here = w.put('NAS/prints/Bins/Hook.3mf', body);
    const fresh = w.put('NAS/prints/new.stl', 'new');
    w.book.linked.push('/Volumes/prints');                                         // the Mac app's
    w.store.printFiles.push({ id: 'mac1', externalPath: '/Volumes/prints/bins/hook.3mf', contentHash: hash });
    w.store.printFiles.push({ id: 'mac2', externalPath: '/Volumes/prints/other.stl', contentHash: hash });
    w.link(w.nas);
    const r = await w.lf.scan({});
    assert.deepEqual(r.found.map((f) => f.path), [fresh]);
    assert.equal(r.same, 1);
    assert.deepEqual(w.lf.located(), { mac1: here });
    const file = JSON.parse(fs.readFileSync(path.join(w.userData, 'linked-located.json'), 'utf8'));
    assert.deepEqual(file, { version: 1, located: { mac1: here } });
    assert.equal(JSON.stringify(w.store).includes(here), false, 'nothing about this computer goes into the book');
    // Looked through again: neither is new, nothing changes.
    w.store.printFiles.push({ id: 'pc1', externalPath: fresh, contentHash: 'x' });
    const again = await w.lf.scan({});
    assert.deepEqual(again.found, []);
    assert.equal(again.same, 0);
    // The Mac's record deleted: forgotten here at the next look.
    w.store.printFiles = w.store.printFiles.filter((x) => x.id !== 'mac1');
    await w.lf.scan({});
    assert.deepEqual(w.lf.located(), {});
  } finally { w.done(); }
});

test('one set: a different file at the same place, or the same bytes elsewhere, is a model of its own', async () => {
  const w = world();
  try {
    const a = w.put('NAS/prints/a.stl', 'changed');
    const b = w.put('NAS/prints/moved/b.stl', 'b');
    const hb = crypto.createHash('sha256').update('b').digest('hex');
    w.book.linked.push('/Volumes/prints');
    w.store.printFiles.push({ id: 'm1', externalPath: '/Volumes/prints/a.stl', contentHash: crypto.createHash('sha256').update('old').digest('hex') });
    w.store.printFiles.push({ id: 'm2', externalPath: '/Volumes/prints/b.stl', contentHash: hb });
    w.store.printFiles.push({ id: 'm3', externalPath: '/Elsewhere/moved/b.stl', contentHash: hb }); // under no link
    w.link(w.nas);
    const r = await w.lf.scan({});
    assert.deepEqual(r.found.map((f) => f.path).sort(), [a, b].sort());
    assert.deepEqual(w.lf.located(), {});
  } finally { w.done(); }
});

test('the located map is main\'s: a broken file reads as empty, and only string paths come back', () => {
  const w = world();
  try {
    fs.writeFileSync(path.join(w.userData, 'linked-located.json'), '{oops');
    assert.deepEqual(w.lf.located(), {});
    fs.writeFileSync(path.join(w.userData, 'linked-located.json'), JSON.stringify({ version: 1, located: { a: '/x/y.stl', b: 3, c: '' } }));
    assert.deepEqual(w.lf.located(), { a: '/x/y.stl' });
  } finally { w.done(); }
});

test('a whole system drive is refused, another drive is not (Windows)', () => {
  const w = world();
  try {
    const lf = w.make({ platform: 'win32', systemFolders: { exact: ['D:\\'], tree: [] },
      userDataDir: () => w.userData, libraryRoots: () => ['C:\\Khayt Library'] });
    assert.equal(lf.refusal('D:\\'), 'system');
    assert.equal(lf.refusal('d:\\'), 'system');
    assert.equal(lf.refusal('D:\\Prints'), null);
    assert.equal(lf.refusal('E:\\'), null, 'a NAS as a whole drive is fine');
    assert.equal(lf.refusal('C:\\Khayt Library\\x'), 'inside');
  } finally { w.done(); }
});

test('a file swapped for a symlink between the walk and its fingerprint is not read', async () => {
  const w = world();
  try {
    const a = w.put('NAS/prints/a.stl', 'a');
    const b = w.put('NAS/prints/b.stl', 'b');
    const outside = w.put('Downloads/secret.stl', 'secret');
    w.link(w.nas);
    const read = [];
    let victim = null;
    // Whichever is fingerprinted first, the OTHER is swapped for a link out of the folder.
    const lf = w.make({ hashFile: (p) => {
      if (!victim) { victim = p === a ? b : a; fs.rmSync(victim); fs.symlinkSync(outside, victim); }
      read.push(p); return hashFile(p);
    } });
    const r = await lf.scan({});
    assert.ok(victim && !read.includes(victim), 'never opened');
    assert.equal(read.length, 1);
    assert.ok(!r.found.some((f) => f.path === victim));
  } finally { w.done(); }
});

test('review 1: a planted .command, .exe, .lnk or .app is never readable, and only a model is openable', () => {
  const w = world();
  try {
    w.link(w.nas);
    const model = w.put('NAS/prints/benchy.3mf', 'm');
    const pic = w.put('NAS/prints/benchy.png', 'p');
    for (const bad of ['run.command', 'setup.exe', 'benchy.lnk', 'x.sh', 'notes.txt']) {
      const f = w.put('NAS/prints/' + bad, 'x');
      assert.equal(w.lf.readable(f), false, bad);
      assert.equal(w.lf.openable(f), false, bad);
    }
    const app = path.join(w.nas, 'Benchy.app'); fs.mkdirSync(path.join(app, 'Contents'), { recursive: true });
    assert.equal(w.lf.readable(app), false, 'a bundle');
    const appStl = path.join(w.nas, 'Trap.stl'); fs.mkdirSync(appStl);
    assert.equal(w.lf.readable(appStl), false, 'a folder named like a model');
    // A symlink named like a model, to a script in the same folder.
    const script = w.put('NAS/prints/payload.command', '#!/bin/sh');
    const disguised = path.join(w.nas, 'disguised.stl'); fs.symlinkSync(script, disguised);
    assert.equal(w.lf.readable(disguised), false);
    assert.equal(w.lf.openable(disguised), false);
    assert.equal(w.lf.readable(model), true);
    assert.equal(w.lf.openable(model), true);
    assert.equal(w.lf.readable(pic), true, 'a model\'s picture may be shown');
    assert.equal(w.lf.openable(pic), false, 'but is never handed to the system to open');
  } finally { w.done(); }
});

test('review 2: an entry in the book with this computer\'s id grants nothing until it is picked here', () => {
  const w = world();
  try {
    const secrets = path.join(w.base, 'dot-aws'); fs.mkdirSync(secrets);
    const cred = w.put('dot-aws/credentials.stl', 'k');               // even named like a model
    w.book.linked.push({ path: secrets, computer: w.lf.computerId(), label: 'crafted' });
    assert.deepEqual(w.lf.ownFolders(), []);
    assert.equal(w.lf.readable(cred), false);
    // The user picks it in this computer's own dialog: now it counts.
    assert.equal(w.lf.confirm(secrets), true);
    assert.equal(w.lf.readable(cred), true);
    const file = path.join(w.userData, 'linked-confirmed.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, folders: [secrets] });
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(w.lf.confirm(secrets + '/'), true);
    assert.equal(w.lf.confirmed().length, 1, 'confirmed once');
    // Unlinked: forgotten, and the entry coming back in the book does not bring it back.
    assert.equal(w.lf.forget(secrets), true);
    assert.equal(w.lf.readable(cred), false);
    assert.deepEqual(w.lf.confirmed(), []);
    // Another computer's records a scan found in a folder aren't "here" once it is unlinked; a folder inside it keeps its own.
    const inner = path.join(secrets, 'x');
    fs.mkdirSync(inner, { recursive: true });
    w.lf.confirm(secrets); w.lf.confirm(inner);
    fs.writeFileSync(path.join(w.userData, 'linked-located.json'), JSON.stringify({ version: 1, located: { A: path.join(secrets, 'a.stl'), B: path.join(inner, 'b.stl'), C: '/elsewhere/c.stl' } }));
    w.lf.forget(secrets);
    assert.deepEqual(Object.keys(w.lf.located()), ['B', 'C']);
    w.lf.forget(inner);
    assert.deepEqual(Object.keys(w.lf.located()), ['C']);
    // A refused folder is never confirmed.
    assert.equal(w.lf.confirm(w.vault), false);
    assert.equal(w.lf.confirm('relative'), false);
    fs.writeFileSync(file, '{broken');
    assert.deepEqual(w.lf.confirmed(), []);
  } finally { w.done(); }
});

test('review 2c: the user\'s private folders are refused; Documents and Desktop are linkable but not a folder around them', () => {
  const home = '/Users/ana';
  const mac = systemFolders('mac', home, {});
  for (const d of ['.aws', '.gnupg', '.kube', '.config', '.ssh', 'Library']) assert.ok(mac.tree.includes(home + '/' + d), d);
  assert.deepEqual(mac.around, [home + '/Documents', home + '/Desktop']);
  const win = systemFolders('win', 'C:\\Users\\ana', {});
  for (const d of ['.ssh', '.aws', 'AppData']) assert.ok(win.tree.includes('C:\\Users\\ana\\' + d), d);
  const w = world();
  try {
    const docs = path.join(w.base, 'Home', 'Documents'); fs.mkdirSync(path.join(docs, 'Prints'), { recursive: true });
    const lf = w.make({ systemFolders: { exact: ['/'], tree: [], around: [docs] } });
    assert.equal(lf.checkPick(docs).ok, true, 'Documents itself');
    assert.equal(lf.checkPick(path.join(docs, 'Prints')).ok, true, 'a folder in it');
    assert.deepEqual(lf.checkPick(path.join(w.base, 'Home')), { ok: false, reason: 'system' }, 'the home around it');
  } finally { w.done(); }
});

test('review 3: on Windows, this computer\'s own disk by another name is refused; a NAS share is not', () => {
  const w = world();
  try {
    const lf = w.make({ platform: 'win32', hostname: () => 'WORKSHOP-PC', userDataDir: () => 'C:\\Users\\a\\AppData\\Roaming\\Khayt',
      libraryRoots: () => ['C:\\Khayt Library'], systemFolders: { exact: ['C:\\'], tree: [], around: [] } });
    for (const p of ['\\\\localhost\\C$\\Users', '\\\\127.0.0.1\\share\\x', '\\\\127.5.5.5\\s', '\\\\?\\UNC\\localhost\\C$\\x',
      '\\\\?\\C:\\Windows', '\\\\.\\C:\\x', '//localhost/c$/x', '\\\\workshop-pc\\prints', '\\\\WORKSHOP-PC.corp.lan\\p',
      '\\\\[::1]\\p', '\\\\0--1.ipv6-literal.net\\p', '\\\\nas\\C$', '\\\\nas\\admin$\\x', '\\\\nas\\IPC$']) {
      assert.equal(lf.refusal(p), 'system', p);
    }
    for (const p of ['\\\\nas\\prints', '\\\\192.168.1.20\\models', 'E:\\', 'D:\\Prints']) assert.equal(lf.refusal(p), null, p);
  } finally { w.done(); }
});

test('review 4: readFile reads from the descriptor it checked, and refuses what readable() refuses', async () => {
  const w = world();
  try {
    w.link(w.nas);
    const model = w.put('NAS/prints/a.stl', 'solid');
    assert.deepEqual(await w.lf.readFile(model), { ok: true, buf: Buffer.from('solid') });
    assert.deepEqual(await w.lf.readFile(model, { maxBytes: 2 }), { ok: false, reason: 'too-large' });
    assert.deepEqual(await w.lf.readFile(w.put('NAS/prints/run.command', 'x')), { ok: false, reason: 'unavailable' });
    assert.deepEqual(await w.lf.readFile(w.put('Downloads/b.stl', 'x')), { ok: false, reason: 'unavailable' });
    const inner = path.join(w.nas, 'link-to-a.stl'); fs.symlinkSync(model, inner);
    assert.deepEqual(await w.lf.readFile(inner), { ok: false, reason: 'unavailable' }, 'not through a symlink, even to a file inside');
    assert.deepEqual(await w.lf.readFile(path.join(w.nas, 'gone.stl')), { ok: false, reason: 'unavailable' });
  } finally { w.done(); }
});

test('review 4: a file that is not the one checked (another inode at the real path) is not read', async () => {
  const w = world();
  try {
    w.link(w.nas);
    const model = w.put('NAS/prints/a.stl', 'first');
    // The real path is asked AFTER the open: stand in a different file there by making realpath
    // answer another file, as a swap between open and check would.
    const other = w.put('NAS/prints/b.stl', 'second');
    const realFs = Object.assign({}, fs, { realpathSync: Object.assign((p) => fs.realpathSync(p), { native: (p) => (p === model ? other : fs.realpathSync.native(p)) }) });
    const lf = w.make({ fs: realFs });
    assert.deepEqual(await lf.readFile(model), { ok: false, reason: 'unavailable' });
  } finally { w.done(); }
});

test('READ: a path outside the folder is refused even when a linked directory leads it to a file inside', () => {
  const w = world();
  try {
    const inside = w.put('NAS/prints/a/b.3mf', 'm');
    w.link(w.nas);
    const door = path.join(w.base, 'Downloads'); fs.mkdirSync(door);
    fs.symlinkSync(path.join(w.nas, 'a'), path.join(door, 'way-in'));
    assert.equal(w.lf.readable(inside), true);
    assert.equal(w.lf.readable(path.join(door, 'way-in', 'b.3mf')), false);
  } finally { w.done(); }
});

test('sort listing: the Mac\'s kinds, relative paths, births at the top only; hidden, the library, symlinks and other folders skipped', async () => {
  const w = world();
  try {
    w.link(w.nas);
    w.put('NAS/prints/loose.stl');
    w.put('NAS/prints/Dragon/body.step');                      // CAD: the Mac lists it, so the sort does
    w.put('NAS/prints/Dragon/head.3mf');
    w.put('NAS/prints/Dragon/Images/hero.heic');
    w.put('NAS/prints/Dragon/notes.txt');                      // neither a model nor a picture
    w.put('NAS/prints/.hidden/x.stl');
    w.put('NAS/prints/._junk.stl');
    w.put('Elsewhere/outside.stl');
    fs.symlinkSync(path.join(w.base, 'Elsewhere', 'outside.stl'), path.join(w.nas, 'link.stl'));
    fs.symlinkSync(path.join(w.base, 'Elsewhere'), path.join(w.nas, 'Linked Dir'));
    const r = await w.lf.sortWalk();
    assert.equal(r.stopped, false);
    assert.equal(r.folders.length, 1);
    const f = r.folders[0];
    assert.equal(f.root, w.nas);
    assert.deepEqual(f.models.slice().sort(), ['Dragon/body.step', 'Dragon/head.3mf', 'loose.stl']);
    assert.deepEqual(f.images, ['Dragon/Images/hero.heic']);
    assert.deepEqual(f.sizes, { 'Dragon/Images/hero.heic': fs.statSync(path.join(w.nas, 'Dragon/Images/hero.heic')).size }, 'each picture\'s size on disk; no model\'s');
    assert.deepEqual(Object.keys(f.births), ['loose.stl'], 'births for the files at the top only');
    assert.ok(f.births['loose.stl'] > 1e9 && f.births['loose.stl'] < 1e11, 'in seconds');
  } finally { w.done(); }
});

test('sort listing: a linked folder inside another is the inner one\'s; an unconfirmed or another computer\'s folder is never listed', async () => {
  const w = world();
  try {
    const inner = path.join(w.nas, 'Inner'); fs.mkdirSync(inner);
    w.link(w.nas); w.link(inner);
    w.put('NAS/prints/a.stl'); w.put('NAS/prints/Inner/b.stl');
    const theirs = path.join(w.base, 'Theirs'); fs.mkdirSync(theirs); w.put('Theirs/c.stl');
    w.book.linked.push({ path: theirs, computer: 'pc-ffffffffffffffff', label: 'Office PC' });
    const unconfirmed = path.join(w.base, 'Unconfirmed'); fs.mkdirSync(unconfirmed); w.put('Unconfirmed/d.stl');
    w.book.linked.push({ path: unconfirmed, computer: w.lf.computerId(), label: 'x' });
    const r = await w.lf.sortWalk();
    const by = Object.fromEntries(r.folders.map((f) => [f.root, f.models]));
    assert.deepEqual(Object.keys(by).sort(), [w.nas, inner].sort());
    assert.deepEqual(by[w.nas], ['a.stl'], 'the inner folder\'s model is not the outer one\'s');
    assert.deepEqual(by[inner], ['b.stl']);
  } finally { w.done(); }
});

test('sort listing: Stop ends it and says so', async () => {
  const w = world();
  try {
    w.link(w.nas);
    for (let i = 0; i < 600; i++) w.put(`NAS/prints/m${i}.stl`, 'x');
    const r = await w.lf.sortWalk({ stop: () => true });
    assert.equal(r.stopped, true);
    assert.deepEqual(r.folders, []);
  } finally { w.done(); }
});
