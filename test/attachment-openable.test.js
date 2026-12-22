'use strict';
/**
 * What the desktop hands to the system to open, held to the list agreed with the native Mac app:
 * test/fixtures/attachment-openable-vectors.json. Only a kind on `allow` is opened; an attachment of
 * any other kind is shown in its folder instead (reveal-only), and every list the desktop opens with
 * stays off `neverOpenable`.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const S = require(path.join(ROOT, 'lib/safe-file-path.js'));
const V = require(path.join(ROOT, 'test/fixtures/attachment-openable-vectors.json'));

test('the attachment allow-list IS the shared `allow`, in its order', () => {
  assert.deepEqual([...S.ATTACHMENT_EXTS], V.allow);
});

test('every shared case', () => {
  assert.ok(V.cases.length >= 170, 'cases: ' + V.cases.length);
  for (const c of V.cases) assert.equal(S.openableName(c.file, V.allow), c.openable, `${c.name}: ${JSON.stringify(c.file)}`);
  for (const e of V.allow) assert.ok(V.cases.some((c) => c.openable && S.extOf(c.file) === e), 'no case opens .' + e);
});

test('revealOnly and neverOpenable stay off every list the desktop opens with', () => {
  const lists = { ATTACHMENT_EXTS: S.ATTACHMENT_EXTS, OPENABLE_EXTS: S.OPENABLE_EXTS, VAULT_EXTS: S.VAULT_EXTS, RECEIPT_EXTS: S.RECEIPT_EXTS, MODEL_EXTS: S.MODEL_EXTS };
  for (const [name, list] of Object.entries(lists)) {
    for (const e of [...V.revealOnly, ...V.neverOpenable]) {
      assert.ok(!list.includes(e), `${name} opens .${e}`);
    }
  }
  // A page the app wrote opens only from its own folders, by its own list: never a shared kind.
  for (const e of S.APP_PAGE_EXTS) assert.ok(!V.allow.includes(e) && !S.OPENABLE_EXTS.includes(e), '.' + e);
});

test('the system-opening lists are each inside the shared `allow` (pages the app wrote aside)', () => {
  for (const [name, list] of Object.entries({ OPENABLE_EXTS: S.OPENABLE_EXTS, RECEIPT_EXTS: S.RECEIPT_EXTS, MODEL_EXTS: S.MODEL_EXTS })) {
    for (const e of list) assert.ok(V.allow.includes(e), `${name} opens .${e}, which is not on the shared list`);
  }
});

test('extOf: the shared rule on its own edges', () => {
  assert.equal(S.extOf('go.bat '), 'bat ');
  assert.equal(S.extOf('part.stl:evil.exe'), 'exe');
  assert.equal(S.extOf('.stl'), '');
  assert.equal(S.extOf('x.bat.'), '');
  assert.equal(S.extOf('folder.stl/'), '');
  assert.equal(S.extOf('C:\\a.b\\README'), '');
});

test('reveal-only: a real file of another kind in the folder is found for revealing, not for opening', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-reveal-'));
  try {
    fs.writeFileSync(path.join(dir, 'go.terminal'), '<?xml version="1.0"?>');
    fs.writeFileSync(path.join(dir, 'old.doc'), 'x');
    for (const f of ['go.terminal', 'old.doc']) {
      assert.equal(S.realFileWithin(path.join(dir, f), { dirs: [dir], exts: S.ATTACHMENT_EXTS, fs, path }).ok, false, f + ' opens');
      const any = S.realFileWithin(path.join(dir, f), { dirs: [dir], anyKind: true, fs, path });
      assert.equal(any.ok, true, f + ' cannot even be revealed');
    }
    // anyKind keeps every other check: outside the folder, or a folder, is still refused.
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-reveal-out-'));
    fs.writeFileSync(path.join(other, 'x.terminal'), 'x');
    assert.equal(S.realFileWithin(path.join(other, 'x.terminal'), { dirs: [dir], anyKind: true, fs, path }).ok, false);
    fs.rmSync(other, { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'Thing.app'));
    assert.equal(S.realFileWithin(path.join(dir, 'Thing.app'), { dirs: [dir], anyKind: true, fs, path }).ok, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('openAttachmentIn opens an allowed, guard-clean file and only REVEALS anything else', () => {
  const src = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const at = src.indexOf('async function openAttachmentIn(');
  const body = src.slice(at, src.indexOf('\n}\n', at));
  assert.match(body, /exts: SafeFilePath\.ATTACHMENT_EXTS/);
  assert.match(body, /if \(r\.ok && !OpenGuard\.refusal\(r\.real\)\) \{\n\s+await shell\.openPath\(r\.real\);/);
  assert.match(body, /anyKind: true/);
  assert.match(body, /shell\.showItemInFolder\(any\.real\)/);
  assert.equal((body.match(/shell\.openPath\(/g) || []).length, 1, 'a second open in the reveal path');
});
