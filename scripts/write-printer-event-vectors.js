'use strict';
/**
 * test/fixtures/printer-event-vectors.json, for both apps: which job a printer's message is about
 * (lib/lan-rest.js printerEventJob, Dev Hub, Dec 24 2026).
 *   log, machines, body   the book and what the printer sent; the message is always to machine "m1"
 *   want                  { moves: id or null, unsure: the ids it could be, held: the job on hold whose file it is }
 *   names                 one waiting job's file, the printer's: does that job move? If not, Khayt asks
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
  ['one of the job\'s files fits', [job('A', 'pending', { parts: [{ fileRef: 'lid.stl' }, { fileRef: 'body.stl' }] })], { event: 'PrintStarted', file: 'body_PLA.gcode' }, 'A'],
  ['two wait, one name fits only by its beginning: asked', [job('A', 'pending', file('lid.stl')), job('B', 'pending', file('body.stl'))], { event: 'PrintStarted', file: 'body_PLA.gcode' }, null, ['A', 'B']],
  ['a dot in the name is no ending', [job('A', 'pending', file('bracket.v2')), job('B', 'pending', file('bracket.stl'))], { event: 'PrintStarted', file: 'bracket.gcode' }, 'B'],
  ['stopped, its job is on hold, started again: the other job isn\'t it', [job('A', 'on_hold', file('vase.gcode')), job('B', 'pending', file('lid.gcode'))], { event: 'PrintStarted', file: 'vase.gcode' }, null, [], undefined, 'A'],
  ['the same, and nothing else waits', [job('A', 'on_hold', file('vase.stl'))], { event: 'PrintStarted', file: 'vase_PLA_1h.gcode' }, null, [], undefined, 'A'],
  ['the one on hold names it, the one that waits says no file: the one on hold', [job('A', 'on_hold', file('vase.gcode')), job('B', 'pending')], { event: 'PrintStarted', file: 'vase.gcode' }, null, [], undefined, 'A'],
  ['on hold and waiting with one file: the one that waits', [job('A', 'on_hold', file('vase.gcode')), job('B', 'pending', file('vase.gcode'))], { event: 'PrintStarted', file: 'vase.gcode' }, 'B'],
  ['the same, and the slicer added to the name: still the one that waits', [job('A', 'on_hold', file('vase.stl')), job('B', 'pending', file('vase.stl'))], { event: 'PrintStarted', file: 'vase_PLA_1h.gcode' }, 'B'],
  ['the same, with OctoPrint\'s underscores', [job('A', 'on_hold', file('my vase.stl')), job('B', 'pending', file('my vase.stl'))], { event: 'PrintStarted', file: 'my_vase.gcode' }, 'B'],
  ['on hold with that file, and two that wait have it too: asked about those two', [job('A', 'on_hold', file('vase.stl')), job('B', 'pending', file('vase.stl')), job('C', 'pending', file('vase.stl'))], { event: 'PrintStarted', file: 'vase_PLA.gcode' }, null, ['B', 'C']],
  ['on hold, its file names no model, and nothing waits: that one', [job('A', 'on_hold', file('plate_1.gcode.3mf'))], { event: 'PrintStarted', file: 'plate_1.gcode' }, null, [], undefined, 'A'],
  ['on hold, and another one prints: nothing', [job('A', 'on_hold', file('vase.gcode')), job('B', 'printing')], { event: 'PrintStarted', file: 'vase.gcode' }, null],
  ['on hold for another printer', [job('A', 'on_hold', Object.assign({ machineId: 'm2' }, file('vase.gcode'))), job('B', 'pending')], { event: 'PrintStarted', file: 'vase.gcode' }, 'B'],
  ['on hold, and the file names no model: the one that waits', [job('A', 'on_hold', file('plate_1.gcode.3mf')), job('B', 'pending', file('lid.stl'))], { event: 'PrintStarted', file: 'plate_1.gcode' }, 'B'],
  ['on hold, and the print of its file finished: nothing', [job('A', 'on_hold', file('vase.gcode'))], { event: 'PrintDone', file: 'vase.gcode' }, null],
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
].map(([why, log, body, moves, unsure, machines, held]) => ({ why, log, machines: machines || M, body, want: Object.assign({ moves, unsure: unsure || [] }, held ? { held } : {}) }));

const names = [
  ['vase.stl', 'vase.gcode', true], ['vase.stl', 'vase.gcode.3mf', true], ['vase.stl', 'vase.bgcode', true], ['vase.stl', 'VASE.GCO', true], ['vase.stl', 'vase.g', true],
  ['cup.stl', 'cup_PLA_32m.gcode', true, 'Orca\'s own name, and a short one'], ['vase.stl', 'vase_PLA_1h23m.gcode', true], ['vase.stl', 'vase_0.2mm_PLA_MK4_1h2m.gcode', true, 'PrusaSlicer'],
  ['cup.step', 'cup.gcode', true], ['cup.stp', 'cup_PLA.gcode', true], ['bracket.obj', 'bracket_PETG_2h.gcode', true], ['bracket.amf', 'bracket.gcode', true],
  ['vase.3mf', 'vase_plate_1.gcode', true], ['vase.stl', 'CE3PRO_vase.gcode', true, 'Cura puts the printer first'], ['vase.stl', 'vase.stl.gcode', true],
  ['my vase.stl', 'my_vase.gcode', true, 'OctoPrint\'s underscores'], ['my vase.stl', 'my%20vase.gcode', true], ['my  vase-2.stl', 'my_vase_2_PLA.gcode', true], ['100%zz.stl', '100%zz_PLA.gcode', true, 'a code that is none stays as it is'],
  ['vase (2).stl', 'vase.gcode', true], ['vase.stl', 'vase (2).gcode', true], ['vase (2).stl', 'vase_PLA_1h.gcode', true], ['vase.stl', 'vase_(3).gcode', true],
  ['pi\u00e8ce.stl', 'pie\u0300ce_PLA.gcode', true, 'one letter, written in two ways'],
  ['جسم.stl', 'جسم_PLA_1h.gcode', true], ['حامل.stl', 'حامل_PLA.gcode', true], ['جسم.stl', 'جسمان.gcode', false],
  ['a-very-long-bracket-name-v2.stl', 'a_very_long_brack.gcode', true, 'the printer cut it off'], ['abcdefghijkl-lid.stl', 'abcdefghijkl.gcode', true, '12 characters'], ['abcdefghijk-lid.stl', 'abcdefghijk.gcode', false, '11'],
  ['testimonial-stand.stl', 'test.gcode', false], ['partition-clip.stl', 'part.gcode', false], ['cube-organizer.stl', 'cube.gcode', false], ['benchy-holder-for-customer.stl', 'benchy.gcode', false],
  ['test.stl', 'testimonial-stand.gcode', false], ['cup.stl', 'cupcake_PLA.gcode', false], ['cup.stl', 'teacup.gcode', false], ['cup.stl', 'cup2_PLA.gcode', false], ['cup.stl', 'cupcake_cup.gcode', true], ['body_v2.stl', 'body.gcode', false],
  ['vase.stl', 'plate_1.gcode', true, 'a name that says nothing is no name'], ['vase.stl', 'Plate 1.gcode', true], ['vase.stl', 'CUSTOM~1.GCO', true], ['vase.stl', 'benchy~2.gcode', false, 'only an old printer\'s short name says nothing'], ['vase.stl', 'benchy-big~2.gco', false], ['vase.stl.3mf', 'vase.gcode', true, 'two endings'], ['vase.stl', 'vase\u{1f600}pla.gcode', true], ['vase.stl', '\u{1d44e}vase.gcode', false, 'a letter outside the first plane'], ['vase.stl', 'n'.repeat(260) + ' vase.gcode', false, 'only the first 255 characters are read'], ['vase.stl', '20261224.gcode', true], ['plate_1.gcode.3mf', 'cube.gcode', true],
  ['vase.stl', 'plate_lid.gcode', false],
].map(([job, printer, fits, why]) => Object.assign({ job, printer, fits }, why ? { why } : {}));

const AT = '2026-12-24T10:00:00.000Z', keeps = (event, ...jobs) => ({ event, at: AT, jobs });
const two = [job('A', 'pending'), job('B', 'pending')];
const today = [
  ['both still wait', keeps('print_started', 'A', 'B'), two, '2026-12-24T12:00:00.000Z', true],
  ['somebody moved one of them', keeps('print_started', 'A', 'B'), [two[0], job('B', 'printing')], '2026-12-24T12:00:00.000Z', false],
  ['one of them went to another printer', keeps('print_started', 'A', 'B'), [two[0], job('B', 'pending', { machineId: 'm2' })], '2026-12-24T12:00:00.000Z', false],
  ['one of them was deleted', keeps('print_started', 'A', 'B'), [two[0]], '2026-12-24T12:00:00.000Z', false],
  ['a day later', keeps('print_started', 'A', 'B'), two, '2026-12-25T10:00:00.000Z', false],
  ['finished, and both still say printing', keeps('print_done', 'A', 'B'), [job('A', 'printing'), job('B', 'printing')], '2026-12-24T12:00:00.000Z', true],
  ['the one on hold whose file it is', Object.assign(keeps('print_started', 'A'), { held: true }), [job('A', 'on_hold'), two[1]], '2026-12-24T12:00:00.000Z', true],
  ['somebody moved it back', Object.assign(keeps('print_started', 'A'), { held: true }), [job('A', 'printing'), two[1]], '2026-12-24T12:00:00.000Z', false],
  ['no date that can be read', { event: 'print_started', at: 'x', jobs: ['A', 'B'] }, two, '2026-12-24T12:00:00.000Z', false],
].map(([why, printUnsure, log, now, shown]) => ({ why, printUnsure, log, now, shown }));

const run = {
  cases: (c) => { const e = R.normalizePrinterEvent(c.body); if (!/^print_(started|done|cancelled)$/.test(e || '')) return { moves: null, unsure: [] };
    const r = R.printerEventJob(c.log, c.machines, 'm1', e, c.body); return Object.assign({ moves: r.job ? r.job.id : null, unsure: r.unsure }, r.held ? { held: r.held } : {}); },
  names: (c) => { const r = R.printerEventJob([job('A', 'pending', file(c.job))], M, 'm1', 'print_started', { file: c.printer }); return !!r.job; },
  today: (c) => A.selectAttention({ machines: [{ id: 'm1', name: 'U1', printUnsure: c.printUnsure }], orders: c.log, now: Date.parse(c.now) }).items.some((i) => i.kind === 'print_unsure'),
};
module.exports = { run };
if (require.main === module) {
  for (const c of cases) if (JSON.stringify(run.cases(c)) !== JSON.stringify(c.want)) throw new Error(`${c.why}: ${JSON.stringify(run.cases(c))}`);
  for (const c of names) if (run.names(c) !== c.fits) throw new Error(`names: ${c.job} / ${c.printer}`);
  for (const c of today) if (run.today(c) !== c.shown) throw new Error(`today: ${c.why}`);
  fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/printer-event-vectors.json'), JSON.stringify({ cases, names, today }, null, 1) + '\n');
}
