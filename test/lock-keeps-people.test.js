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
    hubAPI: { hashPin: async (p) => hashPin(p), verifyPin: async (p, stored) => { const r = await verifyPin(p, stored); return typeof r === 'object' ? r : { ok: !!r }; } } });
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
