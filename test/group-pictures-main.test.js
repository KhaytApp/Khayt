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
const { readGroupPictures, MAX_BYTES, MAX_ASKED } = require('../lib/main/group-pictures.js');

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
