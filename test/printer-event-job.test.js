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
  for (const c of V.names) assert.equal(run.names(c), c.fits, `${c.job} / ${c.printer}`);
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
  // Ten minutes later it is a new question, on any day: Today shows it again.
  const later = R.printerEvent(out.store, 'm1', { state: 'printing', filename: 'Cube.gcode' }, { nowMs: ctx.nowMs + 600000 });
  assert.equal(later.store.machines[0].printUnsure.at, '2026-12-24T10:10:00.000Z');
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

test('its job is on hold: said on the machine and on Today, and never moved', () => {
  const b = book(); Object.assign(b.printLog[0], { status: 'on_hold', parts: [{ fileRef: 'lid.stl' }] });
  const out = R.printerEvent(b, 'm1', { state: 'printing', filename: 'Lid_PLA.gcode' }, ctx);
  assert.deepEqual(out.body, { ok: true, event: 'print_started', advanced: null, unsure: true });
  assert.equal(out.store.printLog, b.printLog);
  assert.deepEqual(out.store.machines[0].printUnsure, { event: 'print_started', at: '2026-12-24T10:00:00.000Z', jobs: ['A'], file: 'lid_pla.gcode', held: true });
  const [item] = require('../lib/attention.js').selectAttention({ machines: out.store.machines, orders: b.printLog, now: ctx.nowMs }).items.filter((i) => i.kind === 'print_unsure');
  assert.deepEqual([item.job, item.held], ['Lid', true]);
  assert.match(fs.readFileSync(path.join(__dirname, '../renderer/dashboard.js'), 'utf8'), /a\.held \? '_held' : a\.jobs === 1 \? '_one'/);
});

test('the printer\'s own text stays text wherever it is shown', () => {
  const bad = '<img src=x onerror=alert(1)>.gcode', b = book(); b.printLog = [Object.assign(b.printLog[0], { project: '<b>Lid</b>', parts: [{ fileRef: 'lid.gcode' }] })];
  const kept = R.printerEvent(b, 'm1', { state: 'printing', filename: bad }, ctx).store;
  const [item] = require('../lib/attention.js').selectAttention({ machines: kept.machines, orders: kept.printLog, now: ctx.nowMs }).items.filter((i) => i.kind === 'print_unsure');
  assert.deepEqual([item.jobs, item.job, item.file], [1, '<b>Lid</b>', bad]);
  // The one place that words it, and every place that shows those words.
  const files = fs.readdirSync(path.join(__dirname, '../renderer')).filter((f) => f.endsWith('.js')).filter((f) => /printUnsure|print_unsure/.test(fs.readFileSync(path.join(__dirname, '../renderer', f), 'utf8')));
  assert.deepEqual(files, ['dashboard.js']);
  const dash = fs.readFileSync(path.join(__dirname, '../renderer/dashboard.js'), 'utf8');
  const at = dash.indexOf('const reason = (a) => {'), bar = dash.slice(at, dash.indexOf('\nfunction ', at));
  assert.ok(/html`[^`]*\$\{/.test(bar) && !/\braw\(|innerHTML|safe\(/.test(bar), 'only through html``, which escapes');
});

test('a sent name is kept whole up to 255 characters, so it can match', () => {
  const name = 'n'.repeat(240) + '.gcode';
  assert.equal(require('../lib/print-runs.js').fields({ id: 'A' }, { machineId: 'm1', at: '2026-12-24T10:00:00.000Z', started: true, file: 'x.stl', sentAs: name }).printRuns.at(-1).sentAs, name);
});

test('Today says it in every language, with the board\'s own word for the stage', () => {
  const dash = fs.readFileSync(path.join(__dirname, '../renderer/dashboard.js'), 'utf8');
  assert.match(dash, /if \(a\.kind === 'print_unsure'\) return t\(/);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const s = fs.readFileSync(path.join(__dirname, `../renderer/locales/${lang}.js`), 'utf8');
    for (const [k, words] of [['started', ['{name}', '{n}', '{stage}']], ['done', ['{name}', '{n}']], ['stopped', ['{name}', '{n}', '{stage}']],
      ['started_one', ['{name}', '{file}', '{job}', '{stage}']], ['done_one', ['{name}', '{file}', '{job}']], ['stopped_one', ['{name}', '{file}', '{job}', '{stage}']], ['started_held', ['{name}', '{file}', '{job}', '{stage}']]]) {
      const line = new RegExp(`"dash\\.attn_print_${k}": "([^"]*)"`).exec(s);
      for (const w of words) assert.ok(line && line[1].includes(w), `${lang} ${k} ${w}`);
    }
    assert.match(s, /"queue\.printing": "[^"]+"[\s\S]*"queue\.on_hold": "|"queue\.on_hold": "[^"]+"[\s\S]*"queue\.printing": "/, lang);
  }
});

test('a name of a million characters is answered at once', () => {
  for (const [mine, theirs] of [['vase.stl', 'vase'.repeat(200000)], ['a.stl', 'a'.repeat(900000)], ['ab '.repeat(200000), 'ab'.repeat(200000)], ['x.stl', '.g'.repeat(300000)], ['x.stl', '%41'.repeat(300000)], ['x.stl', '1~'.repeat(300000) + '.gco'], ['a'.repeat(900000), 'a'.repeat(899999)]]) {
    const b = book(); b.printLog = [Object.assign(b.printLog[0], { status: 'pending', parts: [{ fileRef: mine }] }), Object.assign({}, b.printLog[0], { id: 'H', status: 'on_hold' })];
    const t0 = process.hrtime.bigint();
    R.printerEvent(b, 'm1', { state: 'printing', filename: theirs }, ctx);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(ms < 1000, `${theirs.slice(0, 6)}: ${ms} ms`);
  }
});
