/** A full wipe is decided in the main process, not on the window's word (Dec 22). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mayWipe, provesOwner } = require('../lib/main/wipe-gate.js');
const V = require('./fixtures/wipe-gate-vectors.json');
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

for (const c of V.wipe) test(`wipe: ${c.name}`, () => assert.deepEqual(mayWipe(c.book, c.provenAt, V.now), c.expect));
for (const c of V.proof) test(`proof: ${c.name}`, () => assert.equal(provesOwner(c.book.data, c.stored, c.forOperatorId), c.expect));

/** The handler's own source, run with stand-ins: no Electron, no files. */
function handler({ book, proven, answer = 1 }) {
  const at = main.indexOf('let ownerProvenAt = 0;');
  const src = main.slice(at, main.indexOf("ipcMain.handle('hub:generate-qr'", at)).replace('let ownerProvenAt = 0;', 'let ownerProvenAt = start;');
  const did = { asked: 0, copied: 0, scheduled: 0 };
  let fn;
  const env = {
    start: proven, ipcMain: { handle: (_n, f) => { fn = f; } }, BrowserWindow: { fromWebContents: () => null },
    dialog: { showMessageBox: async (_w, o) => { if (o.buttons.length > 1) did.asked++; return { response: answer }; } },
    recoverStoreRaw: () => { if (book instanceof Error) throw book; return book; }, MAX_STORE_BYTES: 1, FLAVOR_NAME: 'Khayt', PENDING_WIPE_FLAG: 'flag',
    writePreWipeBackup: () => { did.copied++; return 'copy'; }, app: { getPath: () => '/x', relaunch() {}, exit() {} },
    fs: { writeFileSync: () => { did.scheduled++; } }, path, console: { error() {}, warn() {} },
    require: () => require('../lib/main/wipe-gate.js'),
  };
  new Function(...Object.keys(env), src)(...Object.values(env));
  return { did, ask: () => fn({ sender: null }) };
}
const locked = V.wipe.find((c) => c.name === 'security on, nothing checked').book;

test('without the owner: refused before anything is asked, copied or scheduled', async () => {
  const h = handler({ book: locked, proven: 0 });
  assert.deepEqual(await h.ask(), { ok: false, error: 'owner_only' });
  assert.deepEqual(h.did, { asked: 0, copied: 0, scheduled: 0 });
});

test('one check is good for one request, a cancelled one included', async () => {
  const h = handler({ book: locked, proven: Date.now(), answer: 0 });
  assert.deepEqual(await h.ask(), { ok: false, canceled: true });
  assert.deepEqual(await h.ask(), { ok: false, error: 'owner_only' });
  assert.equal(h.did.scheduled, 0);
});

test('the owner checked: the safety copy, then the wipe', async () => {
  const h = handler({ book: locked, proven: Date.now() });
  assert.equal((await h.ask()).ok, true);
  assert.deepEqual(h.did, { asked: 1, copied: 1, scheduled: 1 });
});

test('a book that cannot be read is not wiped', async () => {
  for (const book of [{ existed: true, data: null }, new Error('disk')]) {
    const h = handler({ book, proven: Date.now() });
    assert.equal((await h.ask()).error, 'safety-backup-failed');
    assert.equal(h.did.scheduled, 0);
  }
});

test('main notes the proof only after the check passed, from the book on disk', () => {
  const at = main.indexOf("ipcMain.handle('hub:verify-pin'");
  const body = main.slice(at, main.indexOf('ipcMain.handle(', at + 20));
  assert.match(body, /if \(ok && stored\) \{\s*try \{\s*const disk = readStoreDecryptedFromDisk\(\) \|\| \{\};\s*if \(require\('\.\/lib\/main\/wipe-gate\.js'\)\.provesOwner\(disk, stored, forOperatorId\)\) ownerProvenAt = Date\.now\(\);/);
  assert.equal(main.split('ownerProvenAt = Date.now()').length, 2, 'noted in one place');
});

test('the PIN the window asks for is the owner\'s, not that of a staff title holding "admin"', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'app-security.js'), 'utf8');
  const at = src.indexOf('  function getAdminOperator()');
  const get = (operators) => new Function('operators', `${src.slice(at, src.indexOf('\n  }\n', at) + 5)}; return getAdminOperator();`)(operators);
  const owner = { id: 'o', role: 'مسؤول', roleKey: 'owner', pinHash: 'H' };
  const helper = { id: 'm', role: 'Admin assistant', roleKey: 'manager', pinHash: 'M' };
  assert.equal(get([helper, owner]).id, 'o');
  assert.equal(get([helper, { ...owner, active: false }]).id, 'm', 'as before without an owner');
});

test('no language says a wipe is the way back in after losing the PIN and the code', () => {
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'renderer', 'locales'))) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', f), 'utf8');
    const say = (k) => JSON.parse((src.match(new RegExp(`"${k.replace(/\./g, '\\.')}": (".*?[^\\\\]"),?\\n`)) || [])[1] || '""');
    assert.ok(say('set.full_wipe_owner_only'), `${f} has the refusal`);
    assert.doesNotMatch(say('sec.recovery_file_warn'), /wipe|مسح|Löschen|borrado|effacement|消去|apagar|silin|清除/i, f);
  }
});
