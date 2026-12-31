'use strict';
/**
 * test/fixtures/send-rule-vectors.json through lib/send-checks.js: a file made
 * for another printer is not sent from a phone or by Khayt itself, and is not
 * started from the computer's window before the warning was seen (Dec 22 2026).
 * The Mac's Swift reads the same file.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
for (const f of ['color-mix', 'loaded-colours', 'print-fit', 'printer-upload', 'gcode-parse', 'printer-activity', 'auto-dispatch', 'send-checks']) require('../lib/' + f + '.js');
const S = globalThis.KhaytSendChecks, G = globalThis.KhaytGcodeParse;
const C = require('../lib/printer-catalog.js');
const V = require('./fixtures/send-rule-vectors.json');

for (const v of V.samePrinter) {
  test(`samePrinter: ${v.file.join(' / ') || 'no name'} on ${v.machine.join(' / ') || 'no model'}${v.name ? ` (“${v.name}”)` : ''}: ${v.verdict}`, () => {
    assert.equal(S.samePrinter(v.file, v.machine), v.verdict);
  });
}
for (const v of V.beforeSlice) test(`beforeSlice: ${v.why}`, () => assert.deepEqual(S.beforeSlice(v.names, v.machine, v), v.want));
for (const v of V.carries) test(`sendRule, another printer's code inside: ${v.why}`, () => assert.deepEqual(S.sendRule(v), v.want));
for (const v of V.recordedModel) test(`recordedModel: ${JSON.stringify(v.machine)}`, () => assert.equal(S.recordedModel(v.machine), v.want));
for (const v of V.rule) test(`sendRule: ${v.why}`, () => assert.deepEqual(S.sendRule(v), v.want));

test('the vectors reach every route, every added code and every verdict', () => {
  assert.deepEqual([...new Set(V.rule.map((v) => v.route))].filter((r) => S.ROUTES.includes(r)).sort(), S.ROUTES.slice().sort());
  const said = new Set(V.rule.flatMap((v) => (v.want.findings || []).concat(v.want.blocked)).map((f) => f.code));
  for (const v of require('./fixtures/file-start-vectors.json').rule) for (const f of S.sendRule(v).blocked) said.add(f.code);
  for (const c of S.RULE_CODES) assert.ok(said.has(c), c);
  assert.deepEqual([...new Set(V.samePrinter.map((v) => v.verdict))].sort(), ['other', 'same', 'unknown']);
});

test('no two printers in the catalogue are the same one, and each is itself', () => {
  const all = C.PRINTERS.filter((p) => p.vendor !== 'Generic');
  for (const p of all) {
    const mine = [C.displayName(p), p.id];
    assert.equal(S.samePrinter([C.displayName(p)], mine), 'same', p.id);
    for (const q of all) if (q !== p) assert.equal(S.samePrinter([C.displayName(q)], mine), 'other', `${q.id} on ${p.id}`);
  }
});

test('nothing but a proven match may start off the window, and blocked never sends', () => {
  for (const v of V.rule) {
    const r = S.sendRule(v);
    assert.equal(r.send, r.blocked.length === 0, v.why);
    if (r.start) assert.equal(r.send, true, v.why);
    if (v.route !== 'window' && r.start && !v.sure) assert.equal(S.samePrinter(v.file.printerNames, S.machineModels(v.machine)), 'same', v.why);
  }
});

test('a word that could make it another model is never read past', () => {
  for (const w of ['Max', 'Pro', 'Nano', 'II', 'Duo', 'SE', '2', 'V2', 'S1', 'Klipper', 'L', 'Whatever', '(Max)', '- Max']) {
    assert.notEqual(S.samePrinter(['Bambu Lab H2S'], [`Bambu Lab H2S ${w}`]), 'same', w);
  }
});

test('junk in: nothing thrown, nothing allowed to start', () => {
  for (const q of [undefined, null, 7, 'x', {}, { route: 'phone' }, { route: 'phone', file: 3, machine: 'm' },
    { route: 'phone', file: { name: {}, read: 'yes', printerNames: [null, {}, 4] }, machine: { model: {} } }]) {
    const r = S.sendRule(q);
    assert.equal(r.start, false); assert.equal(r.findings, null);
  }
  assert.equal(S.samePrinter('Snapmaker U1', { 0: 'x' }), 'unknown');
  const t = Date.now();
  S.samePrinter(['0.4 '.repeat(100000), '('.repeat(100000), 'a-'.repeat(100000) + ' nozzle'], ['Snapmaker U1']);
  assert.ok(Date.now() - t < 200, 'a hostile name is bounded');
});

test('parsePrinterNames: model and preset, Cura, once each, and nothing', () => {
  assert.deepEqual(G.parsePrinterNames('G1\n; printer_model = Bambu Lab A1\n; printer_settings_id = "Bambu Lab A1 0.4 nozzle"\n'), ['Bambu Lab A1', 'Bambu Lab A1 0.4 nozzle']);
  assert.deepEqual(G.parsePrinterNames(';FLAVOR:Marlin\n;TARGET_MACHINE.NAME:Creality Ender-3\n'), ['Creality Ender-3']);
  assert.deepEqual(G.parsePrinterNames('; printer_model = MK4S\n; printer_settings_id = MK4S\n'), ['MK4S']);
  assert.deepEqual(G.parsePrinterNames('G28\n'), []);
});
