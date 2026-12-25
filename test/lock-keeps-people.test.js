'use strict';
/* Switching the PIN lock off or on is THIS COMPUTER'S. The people are the shop's and travel: an emptied or replaced list goes
 * out as deletions, and a deletion wins on every device (renderer/app-security.js, renderer/settings.js disableSecurity). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const { hashPin, verifyPin } = require('../lib/pin-hash.js');
const clone = (o) => JSON.parse(JSON.stringify(o));

function page(operators, settings = {}) {
  let n = 0;
  const w = vm.createContext({ console, setTimeout, operators, settings, t: (k) => k, uid: (p) => p + '-NEW' + (++n), localDateStr: () => '2026-12-25', saveAll() {}, escapeHtml: String, isLegacyPin: () => false,
    hashPin: async (p) => hashPin(p), renderSecuritySettings() {}, renderOperatorsList() {}, renderOperatorLockSettings() {}, applyOperatorPermissions() {}, toast() {}, pinOrRecoveryModal: async () => true,
    KhaytOperators: require('../lib/operators.js'), KhaytRbac: require('../lib/rbac.js'), printLog: [], timeEntries: [],
    // As main answers (hub:verify-pin): one owner's hash, or `[{ id, hash }]` for several.
    hubAPI: { hashPin: async (p) => hashPin(p), verifyPin: async (p, stored) => { w.tries = (w.tries || 0) + 1; const hit = (Array.isArray(stored) ? stored : [{ hash: stored }]).find((o) => verifyPin(p, o.hash)); return { ok: !!hit, by: hit && hit.id }; } } });
  w.window = w;
  vm.runInContext(read('renderer/app-security.js'), w);
  const s = read('renderer/settings.js'), i = s.indexOf('async function disableSecurity() {');
  vm.runInContext(s.slice(i, s.indexOf('\n}\n', i) + 3), w);
  Object.assign(w, w.KhaytAppSecurity);
  w.pinOrRecoveryModal = async () => true;
  return w;
}
const shop = async () => [
  { id: 'O1', name: 'Noor', role: 'Owner', roleKey: 'owner', active: true, pinHash: await hashPin('4826') },
  { id: 'O2', name: 'Sam', role: 'Operator', roleKey: 'operator', active: true, pinHash: await hashPin('7391') },
];

test('off: the people, their PINs and levels stay; only the lock goes, and the recovery code is kept', async () => {
  const people = await shop(), before = clone(people);
  const w = page(people, { securityEnabled: true, operatorLockEnabled: true, recoveryCodeHash: 'h', activeOperatorId: 'O1' });
  await w.disableSecurity();
  assert.deepEqual(clone(w.operators), before);
  assert.deepEqual(clone(w.settings), { securityEnabled: false, operatorLockEnabled: false, recoveryCodeHash: 'h', activeOperatorId: null });
  assert.equal(w.securityIsEnabled(), false);
});

test('on: with the owner\'s own PIN, nobody is removed and nobody changed', async () => {
  const people = await shop(), before = clone(people);
  const w = page(people);
  assert.equal(w.ownerWithPin().id, 'O1');
  assert.equal(await w.setupAdminSecurity({ pin: '5555', recoveryCodePlain: 'ABCD-EFGH' }), false, 'another PIN is not taken');
  assert.deepEqual([clone(w.operators), w.settings.operatorLockEnabled], [before, undefined]);
  assert.equal(await w.setupAdminSecurity({ pin: '4826', recoveryCodePlain: 'ABCD-EFGH' }), true);
  assert.deepEqual(clone(w.operators), before);
  assert.deepEqual([w.settings.activeOperatorId, w.settings.operatorLockEnabled, w.settings.securityEnabled], ['O1', true, true]);
});

test('on, the PIN forgotten: the recovery code of the last lock, then a new PIN for the owner alone', async () => {
  const people = await shop(), sam = clone(people[1]);
  const w = page(people);
  await w.setupAdminSecurity({ pin: '4826', recoveryCodePlain: 'ABCD-EFGH-JKLM' });
  await w.disableSecurity();
  assert.equal(await w.setupAdminSecurity({ pin: '9173', recoveryCodePlain: 'NEWC-ODEX', usedCode: 'WRON-GCOD-EXXX' }), false);
  assert.equal(await w.verifyAdminPin('4826'), true, 'a wrong code changes nothing');
  assert.equal(await w.setupAdminSecurity({ pin: '9173', recoveryCodePlain: 'NEWC-ODEX', usedCode: 'ABCD-EFGH-JKLM' }), true);
  assert.deepEqual([await w.verifyAdminPin('9173'), await w.verifyAdminPin('4826')], [true, false]);
  assert.deepEqual(clone(w.operators[1]), sam);
  assert.equal(await page(await shop()).setupAdminSecurity({ pin: '9173', recoveryCodePlain: 'X', usedCode: 'ABCD-EFGH-JKLM' }), false, 'no code on this computer: no way in with one');
});

test('on: an owner without a PIN gets one, a shop without an owner gets one beside its people', async () => {
  const [, sam] = await shop();
  const a = page([{ id: 'O1', name: 'Noor', roleKey: 'owner', active: true, pinHash: '' }, sam]);
  assert.equal(await a.setupAdminSecurity({ pin: '9173', recoveryCodePlain: 'X' }), true);
  assert.deepEqual(clone(a.operators).map((o) => o.id), ['O1', 'O2']);
  assert.equal(await a.verifyAdminPin('9173'), true);
  const b = page([sam]);
  await b.setupAdminSecurity({ pin: '9173', recoveryCodePlain: 'X' });
  assert.deepEqual(clone(b.operators).map((o) => [o.id, o.roleKey]), [['O2', 'operator'], ['OP-NEW1', 'owner']]);
  const c = page([]);
  await c.setupAdminSecurity({ pin: '9173', recoveryCodePlain: 'X' });
  assert.equal(c.operators.length, 1);
});

test('the setup wizard never empties the people, and does not run on a book that has some', () => {
  const boot = read('renderer/app-boot.js');
  assert.doesNotMatch(boot, /operators = \[\]/);
  const i = boot.indexOf('function normalizeWizardFlagsAfterLoad() {');
  const w = vm.createContext({ settings: { firstRun: true }, printLog: [], clients: [], machines: [], operators: [{ id: 'O' }], saveAll() {} });
  vm.runInContext(boot.slice(i, boot.indexOf('\n}\n', i) + 3) + 'normalizeWizardFlagsAfterLoad();', w);
  assert.equal(w.settings.firstRunDone, true);
});

test('the shared cases, and the file is the one the script writes', () => {
  const W = require('../scripts/write-people-owner-vectors.js'), O = require('../lib/operators.js');
  assert.equal(fs.readFileSync(W.file, 'utf8'), W.text, 'run node scripts/write-people-owner-vectors.js');
  const { cases, books } = JSON.parse(W.text);
  assert.ok(cases.length >= 32);
  for (const c of cases) assert.deepEqual(O.ownerOnly(c.before, c.after, { levelOf: W.levelOf, self: c.self }), c.expect, c.name);
  assert.ok(books.length >= 11);
  for (const c of books) assert.deepEqual(O.ownerOnlyInBook(c.before, c.after, { levelOf: W.levelOf }), c.expect, c.name);
  assert.deepEqual(new Set(cases.flatMap((c) => c.expect.map((x) => x.what))), new Set(['pin', 'level', 'owner', 'person']));
  assert.ok(cases.filter((c) => !c.expect.length).length >= 12, 'and what stays free');
});

test('lock off: an owner\'s PIN is asked before a PIN, a level or a person changes, and not for a name', async () => {
  const people = await shop(), w = page(people);
  const asked = [];
  let answer = false;
  w.pinOrRecoveryModal = async (o) => { asked.push(o.message); return answer; };
  // The module's own call goes to its own function: take the rule with the modal of this page.
  const src = read('renderer/app-security.js'), i = src.indexOf('  async function ownerAgrees('), rule = src.slice(i, src.indexOf('\n  }\n', src.indexOf('  function ownerLevels(')) + 5);
  vm.runInContext(rule, w);
  const but = (o) => people.map((x) => (x.id === 'O2' ? { ...x, ...o } : x));
  assert.equal(await w.ownerAgrees(but({ name: 'Sami', hourlyRate: 9 })), true);
  assert.deepEqual(asked, []);
  for (const after of [but({ pinHash: 'x' }), but({ roleKey: 'owner' }), [people[0]], [...people, { id: 'N', name: 'N', roleKey: 'owner' }]]) assert.equal(await w.ownerAgrees(after), false);
  assert.deepEqual(asked, Array(4).fill('sec.people_owner'));
  answer = 'O1';
  assert.equal(await w.ownerAgrees(but({ pinHash: 'x' })), true);
  // An old book: the owner the lock would find by title.
  const old = page([{ id: 'A', name: 'A', role: 'مدير', pinHash: await hashPin('4826') }, { id: 'B', name: 'B', role: 'Technician' }]);
  old.pinOrRecoveryModal = async () => { asked.push('old'); return false; };
  vm.runInContext(rule, old);
  assert.equal(await old.ownerAgrees([]), false);
  assert.equal(asked.at(-1), 'old');
  // A whole book before it replaces this one: the same rule, and three ways on.
  assert.equal(w.bookAsksOwner({ settings: { ...w.settings }, operators: but({ name: 'Then' }) }), false);
  assert.equal(w.bookAsksOwner({ settings: { ...w.settings, recoveryCodeHash: 'other' }, operators: people }), true);
  assert.equal(w.bookAsksOwner({ settings: { ...w.settings }, operators: but({ pinHash: 'then' }) }), true);
  const was = w.settings.operatorLockEnabled;
  w.settings.operatorLockEnabled = true;
  for (const off of [false, undefined]) assert.equal(w.bookAsksOwner({ settings: { ...w.settings, operatorLockEnabled: off }, operators: people }), true, 'the lock would come off');
  assert.equal(w.bookAsksOwner({ settings: { ...w.settings }, operators: people }), false);
  w.settings.operatorLockEnabled = was;
  for (const [said, want] of [['O1', true], [true, true], [false, false], [null, null]]) {
    let q; w.pinOrRecoveryModal = async (o) => { q = o; return said; };
    w.settings.recoveryCodeHash = said ? 'c' : '';
    assert.equal(await w.ownerBeforeRestore(), want);
    assert.equal(q.message, 'sec.restore_people' + (said ? '\n\nsec.restore_forgot' : ''), 'where the recovery code goes, when there is one');
    assert.equal(q.skip, 'sec.restore_skip');
  }
});

test('two owners: either one\'s PIN, one try each, and it says whose', async () => {
  const people = [...(await shop()), { id: 'O3', name: 'Lina', roleKey: 'owner', active: true, pinHash: await hashPin('6158') }];
  const w = page(people);
  assert.deepEqual(clone(w.ownersWithPin().map((o) => o.id)), ['O1', 'O3']);
  assert.equal(await w.verifyAdminPin('6158'), true);
  assert.equal(await w.verifyAdminPin('4826'), true);
  assert.equal(await w.verifyAdminPin('7391'), false, 'staff are not owners');
  assert.equal(w.tries, 3);
  assert.equal(await w.setupAdminSecurity({ pin: '6158', recoveryCodePlain: 'ABCD-EFGH' }), true);
  assert.equal(w.settings.activeOperatorId, 'O3', 'signed in: the one whose PIN it is');
  assert.deepEqual(clone(w.operators), people);
  const main = read('main.js'), body = main.slice(main.indexOf("ipcMain.handle('hub:verify-pin'"), main.indexOf("ipcMain.handle('hub:write-status-page'"));
  assert.equal(body.split('pinLockout().wrong()').length, 2, 'several owners are one wrong try');
});

test('every screen that changes the people asks first and writes onto the list as it is then', () => {
  assert.match(read('renderer/wire-events.js'), /if \(!ok \|\| !\(await ownerAgrees\(without\(\)\)\)\) return;\s*operators = without\(\);/);
  assert.match(read('renderer/ops-locations.js'), /await ownerAgrees\([\s\S]{0,140}\[\.\.\.operators, draft\]\)\)\) return false;\s*const idx = operators\.findIndex/);
  assert.match(read('renderer/settings.js'), /if \(!\(await ownerAgrees\([\s\S]{0,120}\)\)\) \{ renderOperatorLockSettings\(\); return; \}\s*const op = operators\.find/);
});
