'use strict';
/** "Bed is clear" is said of a printer, not of a record (lib/machine-edit.js, lib/main/printer-memory.js). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ME = require('../lib/machine-edit.js');
const POLL = require('../lib/printer-poll-cache.js');
const PPS = require('../lib/phone-printer-send.js');
const { createPrinterMemory } = require('../lib/main/printer-memory.js');
const { cases } = require('./fixtures/machine-identity-vectors.json');

test('the vectors: the same printer keeps its stamp, another one loses it', () => {
  assert.ok(cases.length >= 26);
  for (const c of cases) {
    const next = structuredClone(c.next);
    assert.equal(ME.sameMachine(ME.machineIdentity(c.was), ME.machineIdentity(c.next)), c.same, c.name);
    assert.equal(ME.keepBedClear(c.was, next), !c.same, c.name);
    assert.equal(next.bedClearedAt, c.same ? c.was.bedClearedAt : undefined, c.name);
  }
  assert.equal(ME.keepBedClear(null, { bedClearedAt: 'x' }), false, 'a new machine');
});

const T0 = Date.parse('2026-12-23T09:00:00.000Z');
const rec = (host, more) => ({ id: 'M1', printerApi: { type: 'octoprint', host }, ...more });
const idle = { state: 'Operational', progress: 0, filename: '' };
const gate = (machine, entry) => PPS.startGate(machine, { ...entry, lastActivityAt: POLL.bedTouchedAt(entry) }, {});
/** One poll, as main.js makes it. */
function world() {
  const cache = {};
  const memory = createPrinterMemory(() => cache);
  return { cache, memory, hear(m, status, at) { cache[m.id] = POLL.mergePollSuccess(memory.before(m), status, at); return cache[m.id]; } };
}

test('idle A, said clear, becomes idle B: no phone start until someone looks at B', () => {
  const w = world();
  w.hear(rec('192.0.2.10'), idle, T0);
  const cleared = rec('192.0.2.10', { bedClearedAt: new Date(T0 + 5000).toISOString() });
  assert.equal(gate(cleared, w.hear(cleared, idle, T0 + 10000)), null, 'A itself may start');
  // The record is B now, and an older app kept the stamp: the memory alone must refuse.
  const b = { ...cleared, printerApi: { type: 'octoprint', host: '192.0.2.20' } };
  assert.equal(gate(b, w.hear(b, idle, T0 + 20000)), 'bed-not-clear');
  assert.equal(gate(b, w.hear(b, idle, T0 + 30000)), 'bed-not-clear', 'and stays refused');
  const looked = { ...b, bedClearedAt: new Date(T0 + 35000).toISOString() };
  assert.equal(gate(looked, w.hear(looked, idle, T0 + 40000)), null);
  // An edit made here takes the stamp itself.
  const edited = { ...b };
  ME.keepBedClear(cleared, edited);
  assert.equal(gate(edited, w.cache.M1), 'bed-unknown');
});

test('the finished prints stay, and A ending is not B finishing', () => {
  const w = world();
  const a = rec('192.0.2.10'), b = rec('192.0.2.20');
  w.hear(a, { state: 'Printing', progress: 40, filename: 'a.gcode' }, T0);
  const done = { at: 'x', actuals: { grams: 1 } };
  w.cache.M1.completions = [done]; w.cache.M1.lastCompleted = done;
  const heard = w.hear(b, idle, T0 + 10000);
  assert.deepEqual(heard.completions, [done]);
  assert.equal(heard.lastCompleted, done, 'no print of A frozen as finished by B');
});

test('a serial once heard holds a later record without it; a late answer of A is forgotten again', () => {
  const w = world();
  const with1 = rec('192.0.2.10'); with1.printerApi.serial = 'ONE';
  const with2 = rec('192.0.2.10'); with2.printerApi.serial = 'TWO';
  w.hear(with1, idle, T0);
  w.hear(rec('192.0.2.10'), idle, T0 + 1000);
  assert.equal(w.cache.M1.lastActivityAt, T0, 'the same printer');
  w.hear(with2, idle, T0 + 2000);
  assert.equal(w.cache.M1.lastActivityAt, T0 + 2000);
  w.hear(with1, idle, T0 + 3000);   // was in flight
  w.hear(with2, idle, T0 + 4000);
  assert.equal(w.cache.M1.lastActivityAt, T0 + 4000);
});

test('Test connection reads and changes nothing', () => {
  const w = world();
  const a = rec('192.0.2.10');
  w.hear(a, idle, T0);
  assert.equal(w.memory.peek(rec('192.0.2.20')), undefined);
  assert.equal(w.memory.peek(a), w.cache.M1);
  w.hear(a, idle, T0 + 1000);
  assert.equal(w.cache.M1.lastActivityAt, T0);
});

test('wired: every poll merges through the memory, and the form compares with the stored printer', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const main = read('main.js');
  assert.doesNotMatch(main, /mergePoll(Success|Failure)\(\s*printerStatusCache/);
  assert.doesNotMatch(main, /const before = printerStatusCache\[/);
  assert.equal(main.match(/printerMemory\.before\(machine\)/g).length, 4);
  const form = read('renderer/machines.js');
  const kept = form.indexOf('MachineEdit.keepBedClear(machines[idx], draft)');
  assert.ok(kept > 0 && kept < form.indexOf('machines[idx] = draft'));
  assert.match(form, /printerApi: \{ \.\.\.existing\.printerApi \}/, 'typing must not reach the stored record');
  assert.match(form, /serial: +document\.getElementById\('machApiSerial'\)/);
});
