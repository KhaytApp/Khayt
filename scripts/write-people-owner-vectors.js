'use strict';
/** test/fixtures/people-owner-vectors.json, for all apps: which changes to the shop's people need an owner's PIN (or this
 *  computer's recovery code), also with the PIN lock off there (lib/operators.js ownerOnly). An empty list: nothing to ask.
 *  Run: node scripts/write-people-owner-vectors.js */
const fs = require('fs');
const path = require('path');
const { ownerOnly } = require('../lib/operators.js');
const { roleFromLegacy } = require('../lib/rbac.js');
const levelOf = (o) => o.roleKey || roleFromLegacy(o.role, { hasLock: true });

const own = { id: 'O', name: 'Noor', role: 'Owner', roleKey: 'owner', active: true, hourlyRate: 0, pinHash: 'h-own' };
const sam = { id: 'S', name: 'Sam', role: 'Technician', roleKey: 'operator', active: true, hourlyRate: 20, pinHash: 'h-sam' };
const ali = { id: 'A', name: 'Ali', role: '', roleKey: 'viewer', active: true };
const shop = [own, sam, ali];
const but = (id, o) => shop.map((x) => (x.id === id ? { ...x, ...o } : x));
const CASES = [
  ['nothing changed', shop, shop],
  ['a name, a title and a rate are free', shop, but('S', { name: 'Sami', role: 'Senior', hourlyRate: 25 })],
  ['the owner\'s name too', shop, but('O', { name: 'Noor A.' })],
  ['adding staff is free', shop, [...shop, { id: 'N', name: 'New', role: '', roleKey: 'operator', active: true }]],
  ['the owner\'s PIN changed', shop, but('O', { pinHash: 'other' })],
  ['the owner\'s PIN removed', shop, but('O', { pinHash: '' })],
  ['anyone\'s PIN changed', shop, but('S', { pinHash: 'other' })],
  ['a first PIN', shop, but('A', { pinHash: 'new' })],
  ['an empty PIN is no PIN', shop, but('A', { pinHash: '' })],
  ['someone made an owner', shop, but('S', { roleKey: 'owner' })],
  ['any other level', shop, but('A', { roleKey: 'manager' })],
  ['the owner made staff', shop, but('O', { roleKey: 'operator' })],
  ['a new owner', shop, [...shop, { id: 'N', name: 'New', roleKey: 'owner', active: true }]],
  ['a new owner by title alone', shop, [...shop, { id: 'N', name: 'New', role: 'Admin', active: true }]],
  ['a new person who comes with a PIN', shop, [...shop, { id: 'N', name: 'New', roleKey: 'operator', pinHash: 'x' }]],
  ['a new manager, no PIN', shop, [...shop, { id: 'N', name: 'New', roleKey: 'manager', active: true }]],
  ['staff without a PIN swapped for a manager without one', shop, [own, sam, { id: 'N', name: 'New', roleKey: 'manager', active: true }]],
  ['a new viewer is free', shop, [...shop, { id: 'N', name: 'New', roleKey: 'viewer', active: true }]],
  ['a new person whose PIN an export left out', shop, [...shop, { id: 'N', name: 'New', roleKey: 'manager', pinHash: '__KHAYT_MASKED__' }]],
  ['the only owner\'s PIN was left out: nobody can give it', but('O', { pinHash: '__KHAYT_MASKED__' }), but('O', { pinHash: 'first' })],
  ['a person with a PIN deleted', shop, [own, ali]],
  ['a person without one deleted is free', shop, [own, sam]],
  ['switched off, with a PIN', shop, but('S', { active: false })],
  ['switched off, without', shop, but('A', { active: false })],
  ['switched on again, with a PIN', but('S', { active: false }), shop],
  ['no `active` is on', shop, but('S', { active: undefined })],
  ['everybody gone', shop, []],
  ['no owner has a PIN: nobody to ask', but('O', { pinHash: '' }), but('O', { pinHash: 'first' })],
  ['the only owner with a PIN is switched off: nobody to ask', but('O', { active: false }), but('S', { pinHash: '' })],
  ['an old book: the owner by title', [{ id: 'O', name: 'Noor', role: 'Admin', pinHash: 'h' }, { id: 'S', name: 'Sam', role: 'Technician' }], [{ id: 'O', name: 'Noor', role: 'Admin', pinHash: 'other' }, { id: 'S', name: 'Sam', role: 'Technician' }]],
  ['an old book: the same level written down is no change', [{ id: 'O', name: 'Noor', role: 'Admin', pinHash: 'h' }, { id: 'S', name: 'Sam', role: 'Technician' }], [{ id: 'O', name: 'Noor', role: 'Admin', roleKey: 'owner', pinHash: 'h' }, { id: 'S', name: 'Sam', role: 'Technician', roleKey: 'operator' }]],
  ['an old book: a title that makes an owner', [{ id: 'O', name: 'Noor', role: 'Admin', pinHash: 'h' }, { id: 'S', name: 'Sam', role: 'Technician' }], [{ id: 'O', name: 'Noor', role: 'Admin', pinHash: 'h' }, { id: 'S', name: 'Sam', role: 'Shop admin' }]],
  ['signed in under the lock: one\'s own PIN', shop, but('S', { pinHash: 'mine' }), 'S'],
  ['and not another\'s', shop, but('A', { pinHash: 'x' }), 'S'],
  ['the owner signed in: the PIN is asked all the same', shop, but('O', { pinHash: 'x' }), 'O'],
  ['no people', [], [{ id: 'N', roleKey: 'owner', pinHash: 'x' }]],
  ['no list', null, null],
  ['one id on two rows: nobody can say which counts', shop, [{ ...own, pinHash: 'mine' }, sam, ali, own]],
  ['a new id on two rows', shop, [...shop, { id: 'N', name: 'N', roleKey: 'viewer' }, { id: 'N', name: 'N', roleKey: 'viewer' }]],
  ['two rows that were there before', [...shop, sam], [...shop, sam]],
];
// Whole books (ownerOnlyInBook), what each must answer written by hand.
const at = (operators, settings) => ({ settings: settings || {}, operators });
const CODE = { id: '', what: 'code' };
const books = [
  ['the same people and code', at(shop, { recoveryCodeHash: 'c1' }), at(shop, { recoveryCodeHash: 'c1' }), []],
  ['another recovery code', at(shop, { recoveryCodeHash: 'c1' }), at(shop, { recoveryCodeHash: 'c2' }), [CODE]],
  ['a first recovery code', at(shop), at(shop, { recoveryCodeHash: 'c2' }), [CODE]],
  ['the recovery code gone', at(shop, { recoveryCodeHash: 'c1' }), at(shop, { recoveryCodeHash: '' }), [CODE]],
  ['no code and an empty one are the same', at(shop), at(shop, { recoveryCodeHash: '' }), []],
  ['the old admin PIN beside the people', at(shop), at(shop, { adminPinHash: 'x' }), [CODE]],
  ['an older copy: a level and a PIN from then, and another code', at(shop, { recoveryCodeHash: 'c1' }), at(but('S', { roleKey: 'owner', pinHash: 'old' }), { recoveryCodeHash: 'c0' }), [{ id: 'S', what: 'pin' }, { id: 'S', what: 'level' }, CODE]],
  ['a copy from before a person', at(shop), at([own, ali]), [{ id: 'S', what: 'person' }]],
  ['other names and settings are free', at(shop, { bizEn: 'A' }), at(but('O', { name: 'N' }), { bizEn: 'B' }), []],
  ['no owner with a PIN here: nobody to ask', at(but('O', { pinHash: '' }), { recoveryCodeHash: 'c1' }), at(shop, { recoveryCodeHash: 'c2' }), []],
  ['a computer with no book yet', {}, at(shop, { recoveryCodeHash: 'c1' }), []],
].map(([name, before, after, expect]) => ({ name, before, after, expect }));
const cases = CASES.map(([name, before, after, self]) => ({ name, before, after, ...(self ? { self } : {}), expect: ownerOnly(before, after, { levelOf, self }) }));
const text = JSON.stringify({ about: 'Changes to the people that need an owner\'s PIN or the recovery code, with the PIN lock on or off: lib/operators.js ownerOnly(). `books`: the same of whole books, before a save, a restore or an import; `before` is the book this computer holds: ownerOnlyInBook().', cases, books }, null, 1) + '\n';
const file = path.join(__dirname, '..', 'test', 'fixtures', 'people-owner-vectors.json');
if (require.main === module) { fs.writeFileSync(file, text); console.log(`${cases.length} cases`); }
module.exports = { text, file, levelOf };
