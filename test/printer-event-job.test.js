'use strict';
/** Which job a printer's "started", "finished" or "stopped" is about (lib/lan-rest.js printerEventJob), and what Today says when nobody can tell. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../lib/lan-rest.js');
const V = require('./fixtures/printer-event-vectors.json');
const { run } = require('../scripts/write-printer-event-vectors.js');

const ctx = { nowMs: Date.parse('2026-12-24T10:00:00Z') };
const book = () => ({ settings: {}, machines: [{ id: 'm1', name: 'U1', rev: 3 }], printLog: [{ id: 'A', project: 'Lid', status: 'pending', machineId: 'm1' }, { id: 'B', project: 'Body', status: 'pending', machineId: 'm1' }] });

test('the shared cases', () => {
  for (const c of V.cases) assert.deepEqual(run.cases(c), c.want, c.why);
  for (const c of V.today) assert.equal(run.today(c), c.shown, c.why);
});

test('two jobs wait: none moves, the machine keeps it once, and the window reads the machine again', () => {
  const b = book(), before = JSON.stringify(b);
  const out = R.printerEvent(b, 'm1', { state: 'printing', filename: 'Cube.gcode' }, ctx);
  assert.deepEqual(out.body, { ok: true, event: 'print_started', advanced: null, unsure: true });
  assert.deepEqual(out.store.machines, [{ id: 'm1', name: 'U1', rev: 3, printUnsure: { event: 'print_started', at: '2026-12-24T10:00:00.000Z', jobs: ['A', 'B'], file: 'cube.gcode' } }]);
  assert.equal(out.store.printLog, b.printLog);
  assert.deepEqual(out.emit, { channel: 'lan-book-updated', payload: { collections: ['machines'] } });
  assert.equal(JSON.stringify(b), before, 'the book it was handed is unchanged');
  // The same again, seconds later: nothing to write.
  const again = R.printerEvent(out.store, 'm1', { state: 'printing', filename: 'Cube.gcode' }, { nowMs: ctx.nowMs + 5000 });
  assert.deepEqual([again.store, again.body.unsure], [undefined, true]);
  // A printer the book doesn't have: nothing at all.
  assert.deepEqual(R.printerEvent(b, 'm9', { state: 'printing' }, ctx), { status: 200, body: { ok: true, event: 'print_started', advanced: null } });
});

test('a printer that says "printing" every few seconds starts one job, not one more each time', () => {
  let b = book(); b.printLog[1].machineId = 'm2';
  b = R.printerEvent(b, 'm1', { state: 'printing' }, ctx).store;
  b.printLog[1].machineId = 'm1';
  for (let i = 0; i < 3; i++) assert.equal(R.printerEvent(b, 'm1', { state: 'printing' }, ctx).store, undefined);
  assert.deepEqual(b.printLog.map((o) => o.status), ['printing', 'pending']);
});

test('Today says it in every language, with the board\'s own word for the stage', () => {
  const dash = fs.readFileSync(path.join(__dirname, '../renderer/dashboard.js'), 'utf8');
  assert.match(dash, /if \(a\.kind === 'print_unsure'\) return t\(/);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const s = fs.readFileSync(path.join(__dirname, `../renderer/locales/${lang}.js`), 'utf8');
    for (const [k, words] of [['started', ['{name}', '{n}', '{stage}']], ['done', ['{name}', '{n}']], ['stopped', ['{name}', '{n}', '{stage}']]]) {
      const line = new RegExp(`"dash\\.attn_print_${k}": "([^"]*)"`).exec(s);
      for (const w of words) assert.ok(line && line[1].includes(w), `${lang} ${k} ${w}`);
    }
    assert.match(s, /"queue\.printing": "[^"]+"[\s\S]*"queue\.on_hold": "|"queue\.on_hold": "[^"]+"[\s\S]*"queue\.printing": "/, lang);
  }
});
