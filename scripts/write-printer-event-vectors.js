'use strict';
/**
 * test/fixtures/printer-event-vectors.json, for both apps: which job a printer's message is about
 * (lib/lan-rest.js printerEventJob, Dev Hub, Dec 24 2026).
 *   log, machines, body   the book and what the printer sent; the message is always to machine "m1"
 *   want                  { moves: id or null, unsure: the ids it could be }
 *   today                 what the machine keeps then, whether Today shows it (`shown`), and why not
 * Run: node scripts/write-printer-event-vectors.js
 */
const fs = require('fs');
const path = require('path');
const R = require('../lib/lan-rest.js');
const A = require('../lib/attention.js');

const M = [{ id: 'm1', name: 'U1' }, { id: 'm2', name: 'X1C' }], TWINS = [{ id: 'm1', name: 'U1' }, { id: 'm2', name: 'U1' }];
const job = (id, status, more) => Object.assign({ id, status, machineId: 'm1' }, more);
const file = (f) => ({ parts: [{ fileRef: f }] });
const sent = (sentAs, machineId = 'm1') => ({ printRuns: [{ machineId, file: 'model.stl', sentAs }] });
const START = { event: 'PrintStarted' }, DONE = { event: 'PrintDone' }, STOP = { event: 'PrintCancelled' };
const cases = [
  ['the only waiting job', [job('A', 'pending')], START, 'A'],
  ['two wait and nothing says which: none', [job('A', 'pending'), job('B', 'pending')], START, null, ['A', 'B']],
  ['the one that names the file, not the first', [job('A', 'pending', file('lid.gcode')), job('B', 'pending', file('Body.gcode'))], { event: 'PrintStarted', filename: 'sub/body.gcode' }, 'B'],
  ['the name Khayt gave it on this printer', [job('A', 'pending', file('body.stl')), job('B', 'pending', sent('khayt-17.gcode'))], { state: 'printing', print_stats: { filename: 'khayt-17.gcode' } }, 'B'],
  ['a name Khayt gave it on another printer doesn\'t count', [job('A', 'pending'), job('B', 'pending', sent('khayt-17.gcode', 'm2'))], { state: 'printing', filename: 'khayt-17.gcode' }, null, ['A', 'B']],
  ['OctoPrint\'s own shape', [job('A', 'pending'), job('B', 'pending', file('body.gcode'))], { topic: 'Print Started', extra: { name: 'body.gcode', path: 'jobs/body.gcode' } }, 'B'],
  ['OctoPrint\'s job', [job('A', 'pending'), job('B', 'pending', file('body.gcode'))], { topic: 'Print Started', job: { file: { name: 'body.gcode' } } }, 'B'],
  ['the model\'s name with another ending', [job('A', 'pending', file('lid.stl')), job('B', 'pending', file('body.stl'))], { event: 'PrintStarted', file: 'body.gcode.3mf' }, 'B'],
  ['the exact name before another ending', [job('A', 'pending', file('body.stl')), job('B', 'pending', file('body.gcode'))], { event: 'PrintStarted', file: 'body.gcode' }, 'B'],
  ['two jobs name the same file: only those two are in question', [job('A', 'pending', file('body.gcode')), job('B', 'pending', file('body.gcode')), job('C', 'pending')], { event: 'PrintStarted', file: 'body.gcode' }, null, ['A', 'B']],
  ['a file no job names, and two wait', [job('A', 'pending', file('lid.gcode')), job('B', 'pending', file('body.gcode'))], { event: 'PrintStarted', file: 'cube.gcode' }, null, ['A', 'B']],
  ['a file no job names, and one waits, for another file: a test print is no customer\'s job', [job('A', 'pending', file('lid.gcode'))], { event: 'PrintStarted', file: 'cube.gcode' }, null, ['A']],
  ['the one that waits has no file: nothing to compare', [job('A', 'pending')], { event: 'PrintStarted', file: 'cube.gcode' }, 'A'],
  ['the message names no file', [job('A', 'pending', file('lid.gcode'))], START, 'A'],
  ['the slicer added to the model\'s name', [job('A', 'pending', file('body.stl'))], { event: 'PrintStarted', file: 'Body_0.2mm_PLA.gcode' }, 'A'],
  ['and the other way round', [job('A', 'pending', file('body_v2.stl'))], { event: 'PrintStarted', file: 'body.gcode' }, 'A'],
  ['fewer than 4 letters alike say nothing', [job('A', 'pending', file('lid.stl'))], { event: 'PrintStarted', file: 'lid_0.2mm.gcode' }, null, ['A']],
  ['one of the job\'s files fits', [job('A', 'pending', { parts: [{ fileRef: 'lid.stl' }, { fileRef: 'body.stl' }] })], { event: 'PrintStarted', file: 'body_PLA.gcode' }, 'A'],
  ['two wait, one name fits only by its beginning: asked', [job('A', 'pending', file('lid.stl')), job('B', 'pending', file('body.stl'))], { event: 'PrintStarted', file: 'body_PLA.gcode' }, null, ['A', 'B']],
  ['a dot in the name is no ending', [job('A', 'pending', file('bracket.v2')), job('B', 'pending', file('bracket.stl'))], { event: 'PrintStarted', file: 'bracket.gcode' }, 'B'],
  ['stopped, its job is on hold, started again: the other job isn\'t it', [job('A', 'on_hold', file('vase.gcode')), job('B', 'pending', file('lid.gcode'))], { event: 'PrintStarted', file: 'vase.gcode' }, null, ['B']],
  ['two jobs with one file, one of them prints: a repeat, not the other one', [job('A', 'printing', file('vase.3mf')), job('B', 'pending', file('vase.3mf'))], { event: 'PrintStarted', file: 'vase.gcode' }, null],
  ['the one that prints names it exactly, the waiting one with another ending', [job('A', 'printing', file('vase.gcode')), job('B', 'pending', file('vase.3mf'))], { event: 'PrintStarted', file: 'vase.gcode' }, null],
  ['the waiting one names it exactly: that one', [job('A', 'printing', file('vase.3mf')), job('B', 'pending', file('vase.gcode'))], { event: 'PrintStarted', file: 'vase.gcode' }, 'B'],
  ['a name of 200 letters', [job('A', 'pending', file('x.stl')), job('B', 'pending', file('n'.repeat(200) + '.gcode'))], { event: 'PrintStarted', file: 'n'.repeat(200) + '.gcode' }, 'B'],
  ['a repeated start: nothing', [job('A', 'printing'), job('B', 'pending')], { state: 'printing' }, null],
  ['a repeated start of the file that prints: nothing', [job('A', 'printing', file('body.gcode')), job('B', 'pending')], { state: 'printing', filename: 'body.gcode' }, null],
  ['one is still marked printing, and a waiting one names the file', [job('A', 'printing', file('lid.gcode')), job('B', 'pending', file('body.gcode'))], { state: 'printing', filename: 'body.gcode' }, 'B'],
  ['a queued job waits too', [job('A', 'queued')], START, 'A'],
  ['a job without a status waits', [{ id: 'A', machineId: 'm1' }], START, 'A'],
  ['on hold and quality check never start', [job('A', 'on_hold'), job('B', 'qc'), job('C', 'pending')], START, 'C'],
  ['another printer\'s job is not in question', [job('A', 'pending', { machineId: 'm2' }), job('B', 'pending')], START, 'B'],
  ['another printer\'s job, though it carries this one\'s name', [job('A', 'pending', { machineId: 'm2', machine: 'U1' })], START, null],
  ['a job with only the printer\'s name', [{ id: 'A', status: 'pending', machine: 'U1' }], START, 'A'],
  ['two printers share the name: a job with only the name is neither\'s', [{ id: 'A', status: 'pending', machine: 'U1' }], START, null, [], TWINS],
  ['nothing waits', [job('A', 'completed')], START, null],
  ['finished: the only one printing, whatever its file is called', [job('A', 'printing', file('body.stl')), job('B', 'pending')], { event: 'PrintDone', filename: 'body_0.2mm_PLA.gcode' }, 'A'],
  ['finished, one printing, for another file: asked', [job('A', 'printing', file('lid.gcode'))], { event: 'PrintDone', filename: 'cube.gcode' }, null, ['A']],
  ['finished, two printing: the one that names the file', [job('A', 'printing', file('lid.gcode')), job('B', 'printing', file('body.gcode'))], { event: 'PrintDone', filename: 'body.gcode' }, 'B'],
  ['finished, two printing, no name: none', [job('A', 'printing'), job('B', 'printing')], DONE, null, ['A', 'B']],
  ['stopped, two printing, no name: none', [job('A', 'printing'), job('B', 'printing')], STOP, null, ['A', 'B']],
  ['a printer that idles has finished nothing', [job('A', 'printing')], { state: 'standby' }, null],
  ['a file name that is no text', [job('A', 'pending'), job('B', 'pending', { parts: [{ fileRef: 5 }], printRuns: 'x' })], { event: 'PrintStarted', filename: 5, job: 'x' }, null, ['A', 'B']],
].map(([why, log, body, moves, unsure, machines]) => ({ why, log, machines: machines || M, body, want: { moves, unsure: unsure || [] } }));

const AT = '2026-12-24T10:00:00.000Z', keeps = (event, ...jobs) => ({ event, at: AT, jobs });
const two = [job('A', 'pending'), job('B', 'pending')];
const today = [
  ['both still wait', keeps('print_started', 'A', 'B'), two, '2026-12-24T12:00:00.000Z', true],
  ['somebody moved one of them', keeps('print_started', 'A', 'B'), [two[0], job('B', 'printing')], '2026-12-24T12:00:00.000Z', false],
  ['one of them went to another printer', keeps('print_started', 'A', 'B'), [two[0], job('B', 'pending', { machineId: 'm2' })], '2026-12-24T12:00:00.000Z', false],
  ['one of them was deleted', keeps('print_started', 'A', 'B'), [two[0]], '2026-12-24T12:00:00.000Z', false],
  ['a day later', keeps('print_started', 'A', 'B'), two, '2026-12-25T10:00:00.000Z', false],
  ['finished, and both still say printing', keeps('print_done', 'A', 'B'), [job('A', 'printing'), job('B', 'printing')], '2026-12-24T12:00:00.000Z', true],
  ['no date that can be read', { event: 'print_started', at: 'x', jobs: ['A', 'B'] }, two, '2026-12-24T12:00:00.000Z', false],
].map(([why, printUnsure, log, now, shown]) => ({ why, printUnsure, log, now, shown }));

const run = {
  cases: (c) => { const e = R.normalizePrinterEvent(c.body); if (!/^print_(started|done|cancelled)$/.test(e || '')) return { moves: null, unsure: [] };
    const r = R.printerEventJob(c.log, c.machines, 'm1', e, c.body); return { moves: r.job ? r.job.id : null, unsure: r.unsure }; },
  today: (c) => A.selectAttention({ machines: [{ id: 'm1', name: 'U1', printUnsure: c.printUnsure }], orders: c.log, now: Date.parse(c.now) }).items.some((i) => i.kind === 'print_unsure'),
};
module.exports = { run };
if (require.main === module) {
  for (const c of cases) if (JSON.stringify(run.cases(c)) !== JSON.stringify(c.want)) throw new Error(`${c.why}: ${JSON.stringify(run.cases(c))}`);
  for (const c of today) if (run.today(c) !== c.shown) throw new Error(`today: ${c.why}`);
  fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/printer-event-vectors.json'), JSON.stringify({ cases, today }, null, 1) + '\n');
}
