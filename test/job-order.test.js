'use strict';
/** The one order of open jobs (lib/job-order.js), held to the cases the Mac and the iPhone are held to. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const J = require('../lib/job-order.js');
const V = require('./fixtures/job-order-vectors.json');

test('there are cases', () => assert.equal(V.cases.length, 45));

for (const c of V.cases) {
  test(c.name, () => {
    const ctx = { now: Date.parse(c.now || V.now), zone: c.zone || V.zone };
    const machines = c.machines || V.machines;
    const rows = J.ordered(c.jobs, ctx);
    const ids = (g) => rows.filter((r) => r.group === g).map((r) => String(r.order.id));
    const next = Object.fromEntries(machines.map((m) => {
      const first = J.waitingFor(m, c.jobs, machines, ctx)[0];
      return [m.id, first ? String(first.id) : null];
    }));
    assert.deepEqual({
      groups: { late: ids('late'), today: ids('today'), next: ids('next'), noDate: ids('noDate') },
      next, saysUrgent: rows.filter((r) => r.saysUrgent).map((r) => String(r.order.id)),
    }, c.want);
  });
}

test('the level is the one the job editor reads', () => {
  const { priorityOf } = require('../lib/order-edit.js');
  for (const o of [{}, { priority: true }, { priorityLevel: 'normal', priority: true }, { priorityLevel: 'high' }, { priorityLevel: 'urgent' }, { priorityLevel: 'asap', priority: true }, { priorityLevel: 'asap' }]) {
    assert.equal(J.levelOf(o), priorityOf(o), JSON.stringify(o));
  }
});

test('without a zone a day is this computer\'s own', () => {
  const now = new Date(2026, 11, 28, 0, 5).getTime();
  assert.equal(J.dayAt(now), '2026-12-28');
  assert.equal(J.placeOf({ id: 'a', dueDate: '2026-12-28' }, { now }).group, 'today');
  assert.equal(J.placeOf({ id: 'a', dueDate: '2026-12-27' }, { now }).group, 'late');
});
