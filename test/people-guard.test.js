'use strict';
/* The PIN lock off on disk: what the window saves about the people is checked in main too (lib/main/printer-permission.js
 * guardPeople). The list travels to every device of the shop, the locked ones as well. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const P = require('../lib/main/printer-permission.js');
const clone = (o) => JSON.parse(JSON.stringify(o));
const own = { id: 'O', name: 'Noor', role: 'Owner', roleKey: 'owner', active: true, hourlyRate: 0, pinHash: 'h-own' };
const sam = { id: 'S', name: 'Sam', role: 'Technician', roleKey: 'operator', active: true, hourlyRate: 20, pinHash: 'h-sam' };
const ali = { id: 'A', name: 'Ali', role: '', roleKey: 'viewer', active: true };
const book = (operators = [own, sam, ali], more) => clone({ settings: { cloud: { shopId: 'S1' } }, printLog: [{ id: 'J' }], tombstones: [], operators, ...more });
const save = (fn, people = { proven: false }, disk = book()) => { const s = clone(disk); fn(s); return { disk, sent: s, ...P.guardSave(s, disk, { people }) }; };
const who = (g, id) => g.store.operators.find((o) => o.id === id);

test('every shared case: put back on disk\'s side, or let through', () => {
  const { cases } = require('./fixtures/people-owner-vectors.json');
  let back = 0, through = 0;
  for (const c of cases.filter((x) => !x.self && Array.isArray(x.before))) {
    const disk = book(c.before), sent = book(c.after);
    const g = P.guardSave(sent, disk, { people: { proven: false } });
    const ids = [...new Set(c.expect.map((x) => x.id))];
    assert.deepEqual([...g.refused].sort(), ids.map((id) => 'operators.' + id).sort(), c.name);
    if (!ids.length) { through++; assert.equal(g.store, sent, c.name); continue; }
    back++;
    // Afterwards nothing is left that only an owner may do.
    assert.deepEqual(P.guardSave(clone(g.store), disk, { people: { proven: false } }).refused, [], c.name + ': nothing left');
    assert.equal(P.guardSave(sent, disk, { people: { proven: true } }).store, sent, c.name + ': with an owner\'s PIN');
  }
  assert.ok(back >= 14 && through >= 10, `${back} ${through}`);
});

test('only what is the owner\'s goes back: the name, the rate and the rest of the save stay', () => {
  const g = save((s) => { Object.assign(s.operators[1], { name: 'Sami', hourlyRate: 25, roleKey: 'owner', pinHash: 'mine' }); s.printLog.push({ id: 'J2' }); });
  assert.deepEqual(who(g, 'S'), { ...sam, name: 'Sami', hourlyRate: 25 });
  assert.equal(g.store.printLog.length, 2);
  const added = save((s) => s.operators.push({ id: 'N', name: 'N', roleKey: 'owner', pinHash: 'x' }));
  assert.deepEqual(added.store.operators.map((o) => o.id), ['O', 'S', 'A']);
  const gone = save((s) => { s.operators = [s.operators[2]]; s.tombstones = [{ collection: 'operators', id: 'O' }, { collection: 'operators', id: 'S' }, { collection: 'clients', id: 'O' }]; });
  assert.deepEqual(gone.store.operators.map((o) => o.id).sort(), ['A', 'O', 'S']);
  assert.deepEqual(gone.store.tombstones, [{ collection: 'clients', id: 'O' }], 'and no deletion goes out');
});

test('what another device changed and a pull brought is not asked for; the same change made here is', () => {
  const theirs = book([{ ...own, pinHash: 'new-pin' }, ali, { id: 'N', name: 'Lina', roleKey: 'owner', active: true, pinHash: 'h-lina' }], { tombstones: [{ collection: 'operators', id: 'S' }] });
  const pulled = P.notePulled({ rights: new Map(), gone: new Set() }, theirs);
  const change = (s) => { s.operators = clone(theirs.operators); s.tombstones = clone(theirs.tombstones); };
  assert.deepEqual(save(change, { proven: false, pulled }).refused, []);
  assert.deepEqual(save(change).refused.sort(), ['operators.N', 'operators.O', 'operators.S']);
  // One of ours beside theirs: only ours goes back.
  const g = save((s) => { change(s); s.operators[1].roleKey = 'owner'; }, { proven: false, pulled });
  assert.deepEqual(g.refused, ['operators.A']);
  assert.equal(who(g, 'O').pinHash, 'new-pin');
});

test('a reset leaves an empty book of no shop; an emptied list in a shop\'s book is not one', () => {
  assert.deepEqual(save((s) => { s.operators = []; s.printLog = []; s.settings = { firstRun: true }; }).refused, []);
  assert.deepEqual(save((s) => { s.operators = []; s.printLog = []; }).refused.length, 2, 'still linked');
  assert.deepEqual(save((s) => { s.operators = []; s.settings = {}; }).refused.length, 2, 'still its jobs');
});

test('an old book: the owner by title, in any language', () => {
  const old = book([{ id: 'O', name: 'Noor', role: 'مدير', pinHash: 'h' }, { id: 'S', name: 'Sam', role: 'Technician' }]);
  assert.deepEqual(save((s) => { s.operators[0].pinHash = 'x'; }, undefined, old).refused, ['operators.O']);
  assert.deepEqual(save((s) => { s.operators[0].name = 'N'; }, undefined, old).refused, []);
});

test('main asks it of the window\'s saves, with its own proof, and notes every pull', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(main, /guardSave\(merged, guardDisk, \{ verified: operatorVerified, consume: consumeVerified, people: \{ proven: ownerProvenLately\(\), pulled: pulledPeople \} \}\)/);
  assert.match(main, /cloudBackend\.pull\(\)\);\s*if \(got && got\.store\) PrinterPermission\.notePulled\(pulledPeople, got\.store\);/);
  assert.equal(main.split('peopleProvenAt = ').length, 4, 'set in one place, beside the wipe\'s proof, and spent by a restore');
  // A backup is a whole book: no `people`. A restore has its own (restorePeople).
  assert.equal(main.split('people: {').length, 2);
});

test('the recovery code stands for the PIN: the same question, put back without it', () => {
  const disk = book(undefined, { settings: { cloud: { shopId: 'S1' }, recoveryCodeHash: 'c1' } });
  const g = save((s) => { s.settings.recoveryCodeHash = 'mine'; s.settings.adminPinHash = 'mine'; s.settings.bizEn = 'New'; }, undefined, disk);
  assert.deepEqual(g.refused, ['settings.recoveryCodeHash']);
  assert.deepEqual(g.store.settings, { cloud: { shopId: 'S1' }, recoveryCodeHash: 'c1', bizEn: 'New' });
  assert.deepEqual(save((s) => { s.settings.recoveryCodeHash = 'mine'; }, { proven: true }, disk).refused, []);
  assert.deepEqual(save((s) => { s.settings.recoveryCodeHash = 'mine'; }, undefined, book([sam, ali])).refused, [], 'nobody to ask');
});

test('one id on two rows goes back as on disk, also when one of them is what a pull brought', () => {
  const pulled = P.notePulled({ rights: new Map(), gone: new Set() }, book());
  for (const rows of [[{ ...own, pinHash: 'mine' }, sam, ali, own], [own, sam, ali, { ...own, pinHash: 'mine' }]]) {
    const g = save((s) => { s.operators = clone(rows); }, { proven: false, pulled });
    assert.deepEqual(g.refused, ['operators.O']);
    assert.deepEqual(g.store.operators.filter((o) => o.id === 'O'), [own]);
    assert.equal(g.store.operators.length, 3);
  }
  // A person with no id is nobody's to add.
  const g = save((s) => { s.operators.push({ name: 'X', roleKey: 'owner', pinHash: 'mine' }); });
  assert.deepEqual(g.store.operators.map((o) => o.id), ['O', 'S', 'A']);
});

test('only what the LAST pull brought is taken: an earlier version of a person is asked for again', () => {
  const pulled = { rights: new Map(), gone: new Set() };
  P.notePulled(pulled, book([{ ...own, pinHash: 'older' }, sam, ali]));
  P.notePulled(pulled, book([own], { tombstones: [{ collection: 'operators', id: 'S' }] }));
  P.notePulled(pulled, book([own, { ...sam, pinHash: 'back' }, ali]));
  assert.deepEqual(save((s) => { s.operators[0].pinHash = 'older'; }, { proven: false, pulled }).refused, ['operators.O']);
  assert.deepEqual(save((s) => { s.operators[1].pinHash = 'back'; }, { proven: false, pulled }).refused, []);
  assert.deepEqual(save((s) => { s.operators.splice(1, 1); }, { proven: false, pulled }).refused, ['operators.S'], 'there again, so not gone');
});

test('switching the lock on signs nobody in whose PIN was not given', () => {
  const on = (id, people) => save((s) => { s.settings.operatorLockEnabled = true; s.settings.activeOperatorId = id; }, people);
  const g = on('O'); assert.deepEqual([g.refused, g.store.settings.activeOperatorId, g.store.settings.operatorLockEnabled], [['activeOperatorId'], null, true]);
  assert.equal(on('S').store.settings.activeOperatorId, null);
  assert.equal(on('O', { proven: true }).store.settings.activeOperatorId, 'O');
  assert.equal(on('A').store.settings.activeOperatorId, 'A', 'nobody asks for a PIN they do not have');
});

test('an old book that says its owner was read before still has that owner', () => {
  const old = book([{ id: 'O', name: 'Noor', role: 'مدير', pinHash: 'h' }], { settings: { cloud: { shopId: 'S1' }, ownerMigratedAt: '2026-11-20' } });
  assert.deepEqual(save((s) => { s.operators[0].pinHash = 'x'; }, undefined, old).refused, ['operators.O']);
});

test('a restore: the people and the code of the book here stay without an owner\'s PIN, all the rest is the copy\'s', () => {
  const disk = book(undefined, { settings: { recoveryCodeHash: 'c1' }, tombstones: [{ collection: 'operators', id: 'Z' }] });
  const copy = book([{ ...own, pinHash: 'old' }, { ...sam, name: 'Then', roleKey: 'owner' }], { settings: { recoveryCodeHash: 'c0', bizEn: 'Then', operatorLockEnabled: true, activeOperatorId: 'O' },
    printLog: [{ id: 'J9' }], tombstones: [{ collection: 'operators', id: 'A' }, { collection: 'clients', id: 'C' }] });
  const kept = P.restorePeople(clone(copy), disk, { proven: false });
  assert.deepEqual([kept.kept, kept.asks], [true, true]);
  assert.deepEqual(kept.store.operators, disk.operators);
  assert.deepEqual(kept.store.settings, { recoveryCodeHash: 'c1', bizEn: 'Then', operatorLockEnabled: true, activeOperatorId: null });
  assert.deepEqual(kept.store.tombstones, [{ collection: 'clients', id: 'C' }, { collection: 'operators', id: 'Z' }]);
  assert.deepEqual(kept.store.printLog, [{ id: 'J9' }]);
  const given = P.restorePeople(clone(copy), disk, { proven: true });
  assert.deepEqual([given.kept, given.store], [false, copy]);
  // The same people: nothing to ask, and the copy's own names. But its lock signs nobody in.
  const same = P.restorePeople(book([own, { ...sam, name: 'Then' }, ali], { settings: { operatorLockEnabled: true, activeOperatorId: 'O' } }), book(), {});
  assert.deepEqual([same.asks, same.kept, same.store.operators[1].name, same.store.settings.activeOperatorId], [false, false, 'Then', null]);
  // No book here yet, or no owner with a PIN: the copy as it is.
  for (const d of [null, {}, { settings: {} }, book([ali])]) assert.deepEqual(P.restorePeople(copy, d, {}).store, copy);
});

test('a copy with the PINs left out takes them from the book here, and asks nothing for that', () => {
  const M = '__KHAYT_MASKED__';
  const copy = book([{ ...own, pinHash: M }, { ...sam, pinHash: M }, ali], { settings: { recoveryCodeHash: M } });
  const r = P.restorePeople(copy, book(undefined, { settings: { recoveryCodeHash: 'c1' } }), {});
  assert.deepEqual([r.asks, r.store.operators.map((o) => o.pinHash), r.store.settings.recoveryCodeHash], [false, ['h-own', 'h-sam', undefined], 'c1']);
  const far = P.restorePeople(copy, { settings: {} }, {});
  assert.ok(!JSON.stringify(far.store).includes(M), 'and never the mask itself');
});

test('every road back asks: main for all of them in one place, the window before each', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const main = read('main.js'), set = read('renderer/settings.js');
  const fn = main.slice(main.indexOf('async function restoreSnapshotForWindow('), main.indexOf('function copySummary('));
  const order = ['PrinterPermission.guardSave(parsed, disk', 'PrinterPermission.restorePeople(parsed, disk, { proven: ownerProvenLately() })', 'restoreSnapshotToDisk(parsed', 'peopleProvenAt = 0;'].map((x) => fn.indexOf(x));
  assert.ok(order.every((x, i) => x > 0 && (!i || x > order[i - 1])), String(order));
  assert.equal(main.split('restoreSnapshotToDisk(').length, 2, 'no other way to write a restored book');
  const calls = set.match(/await askReplace\(.*\)/g);
  assert.equal(calls.length, 6);
  for (const c of calls) assert.match(c, /asksOwner\)|bookAsksOwner\(r\.store\)\)/, c);
});
