'use strict';
/**
 * lib/main/group-pictures.js on a real disk: a group's chosen picture is read only as a plain name
 * inside group-pictures/ of one of the library's folders, never through a link, never past the size
 * cap, and one not on this computer is simply absent (D7 step 2, C2).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readGroupPictures, writeGroupPicture, encodeWith, MAX_BYTES, MAX_ASKED } = require('../lib/main/group-pictures.js');
const G = require('../lib/group-cover.js');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-gp-')); }
function put(root, rel, bytes) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, bytes);
  return full;
}
const b64 = (s) => 'data:image/jpeg;base64,' + Buffer.from(s).toString('base64');

test('a picture in the current folder is read; the folders it used to be in come after', async () => {
  const now = tmp(), old = tmp();
  put(now, 'group-pictures/A-1.jpg', 'now');
  put(old, 'group-pictures/A-1.jpg', 'old');
  put(old, 'group-pictures/B-2.jpg', 'old-b');
  const got = await readGroupPictures(['group-pictures/A-1.jpg', 'group-pictures/B-2.jpg', 'group-pictures/C-3.jpg'], [now, old]);
  assert.deepEqual(got, { 'group-pictures/A-1.jpg': b64('now'), 'group-pictures/B-2.jpg': b64('old-b') }, 'C-3 is not here: absent, never fetched');
});

test('only a plain name the Mac writes, and only inside group-pictures/', async () => {
  const root = tmp();
  put(root, 'secret.jpg', 'outside');
  put(root, 'group-pictures/ok.jpg', 'ok');
  put(root, 'group-pictures/x.png', 'png');
  put(root, 'group-pictures/a b.jpg', 'space');
  const got = await readGroupPictures(['../secret.jpg', 'secret.jpg', 'group-pictures/../secret.jpg',
    '/etc/passwd', 'group-pictures/x.png', 'group-pictures/a b.jpg', 'group-pictures/.hidden.jpg', 7, null], [root]);
  assert.deepEqual(got, {});
  // A path is read by its own name, inside group-pictures/ (GroupPictures.leaf): never where it points.
  assert.deepEqual(await readGroupPictures(['elsewhere/ok.jpg'], [root]), { 'group-pictures/ok.jpg': b64('ok') });
});

test('never through a link: a linked picture or a linked folder is not read', async () => {
  const root = tmp(), outside = tmp();
  const target = put(outside, 'real.jpg', 'outside');
  fs.mkdirSync(path.join(root, 'group-pictures'), { recursive: true });
  fs.symlinkSync(target, path.join(root, 'group-pictures', 'link.jpg'));
  assert.deepEqual(await readGroupPictures(['group-pictures/link.jpg'], [root]), {});
  const root2 = tmp();
  put(outside, 'pics/real.jpg', 'outside');
  fs.symlinkSync(path.join(outside, 'pics'), path.join(root2, 'group-pictures'));
  assert.deepEqual(await readGroupPictures(['group-pictures/real.jpg'], [root2]), {});
});

test('a file past the size cap, a folder named like a picture, a relative root: not read', async () => {
  const root = tmp();
  put(root, 'group-pictures/big.jpg', Buffer.alloc(MAX_BYTES + 1));
  fs.mkdirSync(path.join(root, 'group-pictures', 'dir.jpg'), { recursive: true });
  assert.deepEqual(await readGroupPictures(['group-pictures/big.jpg', 'group-pictures/dir.jpg'], [root]), {});
  put(root, 'group-pictures/ok.jpg', 'ok');
  assert.deepEqual(await readGroupPictures(['group-pictures/ok.jpg'], ['relative/root', '', null]), {});
});

test('bad arguments answer nothing, and at most MAX_ASKED names are read', async () => {
  assert.deepEqual(await readGroupPictures(null, []), {});
  assert.deepEqual(await readGroupPictures(['group-pictures/a.jpg'], null), {});
  const root = tmp();
  const rels = [];
  for (let i = 0; i < MAX_ASKED + 5; i++) { put(root, `group-pictures/p${i}.jpg`, 'x'); rels.push(`group-pictures/p${i}.jpg`); }
  assert.equal(Object.keys(await readGroupPictures(rels, [root])).length, MAX_ASKED);
});

// ── Writing one (C2b) ───────────────────────────────────────────────────────────────────────────

const JPEG = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag)]);
/** A stand-in for main's encoder: what it was given, re-marked, so the test can tell main's bytes from the window's. */
const reencode = (buf) => JPEG('main:' + buf.slice(4).toString());
const NOW = 1766000000000;
const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);

test('a set picture is main\'s own JPEG, under a new name, in group-pictures/ of the current folder (made if missing)', async () => {
  const root = tmp();
  const r = await writeGroupPicture({ path: 'Rings/small', bytes: new Uint8Array(JPEG('window')), root, encode: reencode, now: () => NOW });
  const name = G.filename('Rings/small', NOW);
  assert.deepEqual(r, { ok: true, rel: 'group-pictures/' + name });
  assert.deepEqual(files(path.join(root, 'group-pictures')), [name], 'no temporary file left behind');
  assert.equal(fs.readFileSync(path.join(root, 'group-pictures', name)).slice(4).toString(), 'main:window', 'the bytes written are the encoder\'s, not the window\'s');
  assert.deepEqual(await readGroupPictures([r.rel], [root]), { [r.rel]: 'data:image/jpeg;base64,' + JPEG('main:window').toString('base64') });
});

test('never over a picture that is there: the next moment\'s name', async () => {
  const root = tmp();
  const taken = G.filename('Rings', NOW);
  put(root, 'group-pictures/' + taken, 'theirs');
  const r = await writeGroupPicture({ path: 'Rings', bytes: new Uint8Array(JPEG('w')), root, encode: reencode, now: () => NOW });
  assert.equal(r.rel, 'group-pictures/' + G.filename('Rings', NOW + 1));
  assert.equal(fs.readFileSync(path.join(root, 'group-pictures', taken), 'utf8'), 'theirs', 'the file there is untouched');
});

test('on a disk without hard links: a checked rename, still never over a file', async () => {
  const root = tmp();
  const link = fs.promises.link;
  fs.promises.link = async () => { const e = new Error('no links here'); e.code = 'EPERM'; throw e; };
  try {
    put(root, 'group-pictures/' + G.filename('Rings', NOW), 'theirs');
    const r = await writeGroupPicture({ path: 'Rings', bytes: new Uint8Array(JPEG('w')), root, encode: reencode, now: () => NOW });
    assert.equal(r.rel, 'group-pictures/' + G.filename('Rings', NOW + 1));
    assert.equal(fs.readFileSync(path.join(root, 'group-pictures', G.filename('Rings', NOW)), 'utf8'), 'theirs');
    assert.equal(files(path.join(root, 'group-pictures')).length, 2, 'no temporary file left behind');
  } finally { fs.promises.link = link; }
});

test('never through a link: a linked group-pictures/ or one that is a file is refused, nothing written', async () => {
  const root = tmp(), outside = tmp();
  fs.symlinkSync(outside, path.join(root, 'group-pictures'));
  assert.deepEqual(await writeGroupPicture({ path: 'Rings', bytes: new Uint8Array(JPEG('w')), root, encode: reencode }), { ok: false, reason: 'no-library' });
  assert.deepEqual(files(outside), []);
  const root2 = tmp();
  put(root2, 'group-pictures', 'a file');
  assert.equal((await writeGroupPicture({ path: 'Rings', bytes: new Uint8Array(JPEG('w')), root: root2, encode: reencode })).reason, 'no-library');
});

test('refused before anything is written: no library folder, a relative one, a bad path, not a JPEG, too big, an encoder that fails', async () => {
  const root = tmp();
  const ok = new Uint8Array(JPEG('w'));
  const cases = [
    [{ path: 'Rings', bytes: ok, root: path.join(root, 'missing'), encode: reencode }, 'no-library'],
    [{ path: 'Rings', bytes: ok, root: 'relative', encode: reencode }, 'no-library'],
    [{ path: '', bytes: ok, root, encode: reencode }, 'bad-request'],
    [{ path: '   ', bytes: ok, root, encode: reencode }, 'bad-request'],
    [{ path: 'x'.repeat(601), bytes: ok, root, encode: reencode }, 'bad-request'],
    [{ path: 7, bytes: ok, root, encode: reencode }, 'bad-request'],
    [{ path: 'Rings', bytes: new Uint8Array(Buffer.from('PNG...')), root, encode: reencode }, 'not-an-image'],
    [{ path: 'Rings', bytes: 'data:image/jpeg;base64,AAAA', root, encode: reencode }, 'not-an-image'],
    [{ path: 'Rings', bytes: new Uint8Array(MAX_BYTES + 1).fill(0xff), root, encode: reencode }, 'not-an-image'],
    [{ path: 'Rings', bytes: ok, root, encode: () => null }, 'not-an-image'],
    [{ path: 'Rings', bytes: ok, root, encode: () => Buffer.from('not a jpeg') }, 'not-an-image'],
    [{ path: 'Rings', bytes: ok, root, encode: () => { throw new Error('decoder'); } }, 'not-an-image'],
    [{ path: 'Rings', bytes: ok, root }, 'not-an-image'],
  ];
  for (const [req, reason] of cases) assert.deepEqual(await writeGroupPicture(req), { ok: false, reason }, JSON.stringify(Object.assign({}, req, { bytes: '…', encode: '…' })));
  assert.equal(fs.existsSync(path.join(root, 'group-pictures')), false, 'not even the folder');
  assert.equal(fs.existsSync(path.join(root, 'missing')), false, 'a missing library folder is never made');
});

test('main\'s encoder: the Mac\'s limits, 600 px on the longest side at quality 85, and nothing that is not a picture', () => {
  const made = [];
  const img = (w, h, empty) => ({
    isEmpty: () => !!empty, getSize: () => ({ width: w, height: h }),
    resize: (o) => { made.push(['resize', o]); return img(o.width || Math.round(w * o.height / h), o.height || Math.round(h * o.width / w)); },
    toJPEG: (q) => { made.push(['jpeg', q, w, h]); return JPEG(`${w}x${h}`); },
  });
  const enc = (w, h, empty) => encodeWith({ createFromBuffer: () => img(w, h, empty) })(JPEG('x'));
  assert.equal(enc(1200, 800).slice(4).toString(), '600x400');
  assert.deepEqual(made.splice(0), [['resize', { width: 600, quality: 'best' }], ['jpeg', 85, 600, 400]]);
  enc(800, 1600);
  assert.deepEqual(made.splice(0)[0], ['resize', { height: 600, quality: 'best' }]);
  enc(500, 300);
  assert.deepEqual(made.splice(0), [['jpeg', 85, 500, 300]], 'never made bigger');
  assert.equal(enc(10, 10, true), null);
  assert.equal(enc(10000, 7000), null, 'past 60 megapixels: refused before any decode of pixels');
  assert.equal(enc(0, 10), null);
});
