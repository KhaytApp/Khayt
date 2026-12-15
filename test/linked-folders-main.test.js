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
const { hashFile } = require('../lib/main/stream-hash.js');

function world() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-linked-')));
  const userData = path.join(base, 'userData'); fs.mkdirSync(userData);
  const vault = path.join(base, 'Khayt Library'); fs.mkdirSync(vault);
  const nas = path.join(base, 'NAS', 'prints'); fs.mkdirSync(nas, { recursive: true });
  const book = { linked: [] };
  const lf = createLinkedFolders({
    fs, path, crypto, userDataDir: () => userData, settings: () => book,
    libraryRoots: () => [vault], hashFile, platform: 'linux', hostname: () => 'Workshop PC.local',
  });
  const put = (rel, body = 'solid x\nendsolid x\n') => { const p = path.join(base, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };
  const link = (p) => book.linked.push({ path: p, computer: lf.computerId(), label: lf.computerLabel() });
  return { base, userData, vault, nas, book, lf, put, link, done: () => fs.rmSync(base, { recursive: true, force: true }) };
}

test('this computer\'s id is made once, kept outside the book, and a bad one is replaced', () => {
  const w = world();
  try {
    const id = w.lf.computerId();
    assert.match(id, /^pc-[0-9a-f]{16}$/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.userData, 'linked-computer.json'), 'utf8')), { id });
    assert.equal(JSON.stringify(w.book).includes(id), false, 'never written into the book by itself');
    const again = createLinkedFolders({ fs, path, crypto, userDataDir: () => w.userData, settings: () => w.book, libraryRoots: () => [w.vault], hashFile, platform: 'linux' });
    assert.equal(again.computerId(), id, 'the same id next launch');
    fs.writeFileSync(path.join(w.userData, 'linked-computer.json'), '{"id":"mac-0000"}');
    const fresh = createLinkedFolders({ fs, path, crypto, userDataDir: () => w.userData, settings: () => w.book, libraryRoots: () => [w.vault], hashFile, platform: 'linux' });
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
    assert.deepEqual(w.lf.checkPick(w.base), { ok: false, reason: 'around' });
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
    assert.deepEqual(w.lf.ownFolders(), [mine]);
    const onMac = createLinkedFolders({ fs, path, crypto, userDataDir: () => w.userData, settings: () => w.book, libraryRoots: () => [w.vault], hashFile, platform: 'darwin' });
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
    const r = await w.lf.scan({ known: [known] });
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
    const lf = createLinkedFolders({ fs, path, crypto, userDataDir: () => w.userData, settings: () => w.book, libraryRoots: () => [w.vault, nested], hashFile, platform: 'linux' });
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
    assert.deepEqual(now, { stopped: true, folders: [w.nas], found: [] });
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
    assert.deepEqual((await w.lf.scan({ only: [path.join(w.base, 'Downloads')] })).found, []);
  } finally { w.done(); }
});
