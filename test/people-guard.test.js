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
  const pulled = P.notePulled({ rights: new Set(), gone: new Set() }, theirs);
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
  assert.equal(main.split('peopleProvenAt = ').length, 3, 'set in one place, beside the wipe\'s proof');
  // A backup or a restore is a whole book: no `people`, as before.
  assert.equal(main.split('people: {').length, 2);
});
