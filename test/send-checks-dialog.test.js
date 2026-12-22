'use strict';
/**
 * Send to printer, checked first (Figma desktop page 129, S1/S1b/S1c):
 * renderer/send-checks-dialog.js says lib/send-checks.js's findings. The
 * frames' own sample data is the fixture, run through the real rule.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SC = require('../lib/send-checks.js');
const en = (() => { const g = {}; new Function('globalThis', 'window', fs.readFileSync(path.join(__dirname, '../renderer/locales/en.js'), 'utf8'))(g, g); return g.KhaytLocales.en; })();
global.t = (k, v) => { let s = en[k] || k; for (const n of Object.keys(v || {})) s = s.split('{' + n + '}').join(String(v[n])); return s; };
const View = require('../renderer/send-checks-dialog.js');
const plain = (html) => String(html || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');

const u1 = { id: 'U1', name: 'Workshop U1', bed: { x: 270, y: 270, z: 270 }, toolheads: 4, printerApi: { type: 'moonraker' } };

test('S1: fits, a material mismatch, a bed nobody cleared, a head not reported', () => {
  const file = {
    name: 'bracket-kit-plate-2.gcode',
    bounds: { x: 182, y: 140, z: 30, source: 'placed-extents' },
    filaments: [{ slot: 2, type: 'PLA', colour: '#000000' }, { slot: 4, type: 'PLA', colour: '#FFFFFF' }],
  };
  const loaded = [{ slot: 1, hex: '#FFFFFF', material: 'PETG' }, { slot: 3, hex: null, material: 'NONE' }];
  const ended = Date.parse('2026-11-22T14:02:00');
  const live = { state: 'complete', lastActivityAt: ended };
  const findings = SC.sendChecks(file, u1, loaded, live, {});
  const rows = View.rows(findings, { printer: u1.name, bed: u1.bed, bounds: file.bounds, time: () => '14:02' });
  // lib/send-checks.js's order: worst first, then by tool (the bed has none).
  // A material mismatch BLOCKS since Nov 29 (Turki: the wrong filament on a
  // head stops the send), so it comes before the bed's warning.
  assert.deepEqual(rows.map((r) => r.code), ['fits', 'material-mismatch', 'bed-not-cleared', 'head-not-reported']);
  assert.deepEqual(rows.map((r) => r.kind), ['ok', 'block', 'warn', 'info']);
  const by = (c) => rows.find((r) => r.code === c);
  assert.equal(plain(by('fits').title), 'Fits the bed: 182 × 140 mm on 270 × 270 mm');
  assert.match(plain(by('material-mismatch').title), /^Tool 2 has PETG\s+loaded; the file asks for PLA/);
  assert.match(by('material-mismatch').title, /class="sc-swatch" style="background:#FFFFFF"/);
  assert.equal(plain(by('bed-not-cleared').title),
    'The bed may not be clear: the last print ended at 14:02 and nobody has said the bed was cleared since');
  assert.equal(plain(by('bed-not-cleared').hint), 'Clear the bed, then press “Bed is clear”, or send anyway if it is clear.');
  assert.equal(plain(by('head-not-reported').title), 'Tool 4: the printer didn’t say what is loaded');
  assert.equal(plain(by('head-not-reported').hint), 'Not checked. Nothing is assumed.');
  assert.equal(SC.blocks(findings), true, 'PLA for tool 2 with PETG loaded holds the send');
});

test('S1b: too big on the placed extents is a stop, and no "Fits" line', () => {
  const bounds = { x: 300, y: 210, z: 20, source: 'placed-extents' };
  const findings = SC.sendChecks({ bounds }, { ...u1, bed: { x: 270, y: 200, z: 270 } }, [], undefined, {});
  const rows = View.rows(findings, { printer: u1.name, bed: { x: 270, y: 200, z: 270 }, bounds });
  assert.equal(SC.blocks(findings), true);
  assert.deepEqual(rows.map((r) => r.kind), ['block']);
  assert.equal(plain(rows[0].title), 'Too big for this bed: 300 × 210 mm on 270 × 200 mm');
  assert.equal(plain(rows[0].hint), 'Slice it again for Workshop U1, or send it to a larger printer.');
});

test('S1c: measured from the moves only warns, and says so', () => {
  const bounds = { x: 285, y: 140, z: 20, source: 'toolpath' };
  const core = { id: 'CO', name: 'Prusa CORE One', bed: { x: 250, y: 220, z: 270 }, printerApi: { type: 'prusalink' } };
  const findings = SC.sendChecks({ bounds }, core, [], undefined, {});
  const rows = View.rows(findings, { printer: core.name, bed: core.bed, bounds });
  assert.equal(SC.blocks(findings), false);
  assert.deepEqual(rows.map((r) => r.kind), ['warn']);
  assert.equal(plain(rows[0].title), 'The printed area may not fit: 285 × 140 mm on 250 × 220 mm');
  assert.match(plain(rows[0].hint), /^Measured from the file’s moves/);
});

test('machine- and file-supplied text is escaped and isolated', () => {
  const rows = View.rows([{ code: 'sliced-for-other', severity: 'warn', model: '<img src=x>' }], { printer: 'A&B <b>' });
  assert.ok(!/<img/.test(rows[0].title) && /<bdi>&lt;img src=x&gt;<\/bdi>/.test(rows[0].title));
  assert.match(rows[0].hint, /<bdi>A&amp;B &lt;b&gt;<\/bdi>/);
});

test('every finding code has words, and an unknown one is left out', () => {
  for (const code of SC.CODES) {
    const r = View.rows([{ code, severity: 'warn', slot: 1, want: { type: 'PLA' }, have: { material: 'PETG' } }], {});
    assert.equal(r.length, 1, code);
    assert.ok(!/sc\./.test(r[0].title + (r[0].hint || '')), `${code} has no missing key`);
  }
  assert.equal(View.rows([{ code: 'something-new', severity: 'warn' }], {}).length, 0);
});

test('the file line: time and weight', () => {
  assert.equal(View.metaLine({ printTimeMins: 72, filamentGrams: 38.2 }), '1 h 12 min · 38 g');
  assert.equal(View.metaLine({ printTimeMins: 40 }), '40 min');
  assert.equal(View.metaLine({}), '');
});

test('every new string is in all nine languages', () => {
  const dir = path.join(__dirname, '../renderer/locales');
  const keys = Object.keys(en).filter((k) => k.startsWith('sc.') || k === 'mach.live_not_known' || k === 'mach.live_paused');
  assert.ok(keys.length >= 39);
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const g = {}; new Function('globalThis', 'window', fs.readFileSync(path.join(dir, f), 'utf8'))(g, g);
    const d = Object.values(g.KhaytLocales)[0];
    for (const k of keys) assert.ok(d[k], `${f} ${k}`);
  }
});

test('review: a model to slice is not refused by its own file type (Slice & send)', () => {
  const machine = { id: 'M', name: 'U1', printerApi: { type: 'moonraker', host: '192.0.2.1' }, bed: { x: 270, y: 270, z: 270 } };
  global.machineStatusCache = {};
  for (const name of ['bracket.stl', 'plate.3mf', 'part.step', 'thing.obj']) {
    const got = View.sendRuleFor(machine, { name: name + '.gcode', read: true, sliced: true }, { route: 'window' }).shown;
    assert.ok(!got.some((f) => f.code === 'type-unsupported'), name + ': ' + JSON.stringify(got));
  }
  // A G-code the printer cannot run is still refused.
  const bad = View.sendRuleFor({ ...machine, printerApi: { type: 'bambu', host: '192.0.2.2' } }, { name: 'x.bgcode', read: false }, { route: 'window' }).shown;
  assert.ok(bad.some((f) => f.code === 'type-unsupported' && f.severity === 'block'));
});

test('in-app run, Nov 29: a SLICED model is judged by its G-code (sentAs), not refused as "has to be sliced first"', () => {
  const machine = { id: 'M', name: 'U1', printerApi: { type: 'moonraker', host: '192.0.2.1' }, bed: { x: 270, y: 270, z: 270 } };
  global.machineStatusCache = {};
  // What hub:slice-for-send hands the dialog: the model's name to show, the G-code's to judge.
  const own = (f) => View.sendRuleFor(machine, { read: true, sliced: true, filaments: [], header: null, ...f }, { route: 'own-slice' }).shown;
  const got = own({ name: 'black-job.3mf', sentAs: 'out.gcode' });
  assert.ok(!got.some((f) => f.code === 'type-unsupported'), JSON.stringify(got));
  // Without sentAs the model's own name was judged, and it blocked every Slice & print.
  const was = own({ name: 'black-job.3mf' });
  assert.ok(was.some((f) => f.code === 'type-unsupported' && f.severity === 'block'), 'the test can tell the bug apart');
  // The G-code it names is still checked: one this printer cannot run is refused.
  const bad = own({ name: 'black-job.3mf', sentAs: 'out.bgcode' });
  assert.ok(bad.some((f) => f.code === 'type-unsupported'), JSON.stringify(bad));
});

/* WHOSE FILE IS IT (Dec 22): the ticks, and what goes with the send. */
const shopU1 = { ...u1, printerModelName: 'Snapmaker U1' };
const gcode = (more) => ({ name: 'plate.gcode', read: true, sliced: true, printerNames: ['Snapmaker U1'], ...more });
const codes = (st) => st.lines.filter((l) => l.code !== 'bed-unknown').map((l) => l.code + ':' + l.kind);

test('window: this printer\'s own file starts as before; another\'s, or one nobody can tell, has Start off until it is ticked', () => {
  global.machineStatusCache = {};
  const own = View.dialogState({ machine: shopU1, facts: gcode(), route: 'window' });
  assert.deepEqual([own.askStart, own.ask, own.answer], [false, null, { start: true, seen: false, sure: undefined }]);
  for (const facts of [gcode({ printerNames: ['Bambu Lab A1'] }), gcode({ carries: 'Bambu Lab A1' }), gcode({ printerNames: [] }), { name: 'x.gcode', read: false }, { ok: false, name: 'x.gcode' }]) {
    const opts = { machine: shopU1, facts, route: 'window' };
    const off = View.dialogState(opts), on = View.dialogState(opts, { start: true });
    assert.deepEqual([off.stop, off.askStart, off.answer.start, off.answer.seen], [false, true, false, false], JSON.stringify(facts));
    assert.deepEqual([on.answer.start, on.answer.seen], [true, true]);
    assert.match(View.dialogHtml(opts), /data-sc-tick="start"/);
    assert.doesNotMatch(View.dialogHtml(opts), /data-sc-tick="sure"| checked/);
  }
  const unread = View.dialogState({ machine: shopU1, facts: { name: 'x.gcode', read: false }, route: 'window' });
  assert.match(plain(unread.lines.find((l) => l.code === 'not-checked').title), /^Khayt couldn’t check that it is right for Workshop U1/);
  // Khayt's own slice that could not be read: one stop, and no guess that it was never sliced.
  const mine = View.dialogState({ machine: { id: 'p', name: 'Shop P1S', printerModel: 'Bambu Lab P1S', bed: { x: 256, y: 256, z: 256 } }, facts: { name: 'x.gcode.3mf', read: false }, route: 'own-slice' });
  assert.deepEqual(mine.lines.filter((l) => l.kind === 'block').map((l) => l.code), ['not-checked']);
  assert.equal(mine.stop, true);
  assert.equal(mine.lines[0].kind, 'block', 'the stop comes first, above the bed line: ' + JSON.stringify(mine.lines.map((l) => l.code)));
});

test('Khayt\'s own slice: another printer\'s is stopped with no tick; one nobody can tell waits for the tick, which goes with its text', () => {
  const st = (facts, sure, ticks) => View.dialogState({ machine: shopU1, facts: gcode(facts), route: 'own-slice', sure }, ticks);
  for (const facts of [{ printerNames: ['Bambu Lab A1'] }, { carries: 'Bambu Lab A1' }]) {
    const r = st(facts, ['Snapmaker U1'], { sure: true });
    assert.deepEqual([r.stop, r.ask, codes(r)], [true, null, ['sliced-for-other:block']]);
    assert.match(plain(r.lines[0].title), /^The sliced file came out for another printer: Bambu Lab A1\. Nothing was sent\./);
  }
  const open = st({ printerNames: ['Acme 300'] });
  assert.deepEqual([open.stop, open.ask, codes(open)], [true, ['Acme 300'], ['not-checked:warn']]);
  assert.match(plain(open.lines[0].hint), /^This file says: Acme 300/);
  const ticked = st({ printerNames: ['Acme 300'] }, undefined, { sure: true });
  assert.deepEqual([ticked.stop, ticked.ask, ticked.answer], [false, ['Acme 300'], { start: true, seen: false, sure: ['Acme 300'] }]);
  const before = st({ printerNames: ['Acme 300'] }, ['Acme 300']);
  assert.deepEqual([before.stop, before.ask, before.answer.sure], [false, null, ['Acme 300']], 'ticked before the slice: not asked twice');
  assert.equal(st({ printerNames: ['Acme 400'] }, ['Acme 300']).stop, true, 'a tick is about the names it was shown with');
  const clash = st({ printerNames: ['Snapmaker U1', 'Bambu Lab A1 0.4 nozzle'] }, undefined, { sure: true });
  assert.deepEqual([clash.stop, clash.ask], [true, null], 'names that disagree: no tick answers');
  assert.equal(st({ read: false }, [], { sure: true }).stop, true);
});

test('where Khayt can\'t tell, the lasting way out is said: the printer\'s model', () => {
  const hint = (machine) => plain(View.dialogState({ machine, facts: gcode({ printerNames: [] }), route: 'own-slice' }).lines[0].hint);
  assert.match(hint(u1), /doesn’t name a printerWorkshop U1 has no printer model in Khayt/);
  assert.match(hint({ ...u1, model: 'the big one' }), /To stop being asked, set the exact printer model of Workshop U1/);
  assert.equal(hint(shopU1), 'This file doesn’t name a printer');
});

test('before the slice: another printer\'s project offers Convert and no tick; an unclear one a tick with Continue off', () => {
  const html = (before) => View.beforeHtml(shopU1, { before, name: 'a.3mf', source: '/x/a.3mf' });
  const other = html({ code: 'convert-first', model: 'Bambu Lab A1' });
  assert.match(plain(other), /This project is for another printer: Bambu Lab A1\. Convert it for Workshop U1 first\./);
  assert.match(other, /data-act="convert"/); assert.doesNotMatch(other, /data-sc-tick|data-act="go"/);
  const ask = html({ code: 'not-checked', ask: true, says: ['<b>Acme'] });
  assert.match(ask, /data-sc-tick="sure"/); assert.match(ask, /data-act="go" disabled/); assert.match(ask, /&lt;b&gt;Acme/);
  const none = html({ code: 'not-checked', ask: false, says: ['A', 'B'] });
  // A red cross only where there is no way on from here; the tick's line is amber.
  assert.match(ask, /sc-row is-warn/); assert.doesNotMatch(ask, /is-block/);
  assert.match(none, /sc-row is-block/); assert.match(other, /sc-row is-block/);
  assert.doesNotMatch(none, /data-sc-tick|data-act="(?:go|convert)"/);
});

test('what is said after a send', () => {
  const say = (sent) => View.sentText(shopU1, sent);
  assert.match(say({ started: true }), /printing started/);
  assert.equal(say({ started: false }), 'Sent to Workshop U1. Start it from the printer when ready.');
  assert.match(say({ started: false, notStarted: true }), /^The file was sent to Workshop U1, but not started\. Khayt couldn’t check/);
});

test('sendToPrinterChecked: the names that were ticked go to the slicer and to the send; Convert or Cancel slices nothing', async () => {
  const calls = [];
  const made = [];
  // A stand-in dialog: `press` ticks everything and presses `act`.
  let act = 'go';
  const el = (over) => ({ on: {}, addEventListener(k, f) { this.on[k] = f; }, focus() {}, setAttribute() {}, checked: false, disabled: false, dataset: {}, ...over });
  global.document = { addEventListener() {}, removeEventListener() {} };
  global.appendStackedModal = (html) => {
    made.push(plain(html));
    const parts = {};
    const get = (sel) => { const m = /data-(?:act|sc-tick)="(\w+)"/.exec(sel); if (!m) return el({}); if (!html.includes(m[0])) return null; return (parts[m[1]] ||= el({ dataset: { scTick: m[1] }, disabled: new RegExp(m[0] + ' disabled').test(html) })); };
    setImmediate(() => {
      for (const id of ['sure', 'start']) { const t = get(`[data-sc-tick="${id}"]`); if (t && act !== 'cancel') { t.checked = true; t.on.change(); } }
      const b = get(`[data-act="${act}"]`) || get('[data-act="send"]') || get('[data-act="cancel"]');
      b.on.click();
    });
    return { classList: { add() {} }, querySelector: get, querySelectorAll: (q) => (q !== '[data-sc-tick]' ? [] : ['sure', 'start'].map((i) => get(`[data-sc-tick="${i}"]`)).filter(Boolean)), addEventListener() {}, remove() {} };
  };
  let opened = null;
  global.openConverter = (x) => { opened = x; };
  const held = (sure) => (sure ? null : { ok: false, before: { ok: false, code: 'not-checked', ask: true, says: ['Acme 300'] }, source: '/x/a.3mf', name: 'a.3mf' });
  global.window = { hubAPI: {
    sliceForSend: async (q) => { calls.push(['slice', q.sure]); return held(q.sure) || { ok: true, token: 't', facts: gcode({ printerNames: ['Acme 300'] }) }; },
    printerSendSliced: async (q) => { calls.push(['send', q.sure, q.startPrint]); return { ok: true, started: true }; },
    sliceDiscard: async () => ({ ok: true }),
    printerSendFacts: async () => gcode({ printerNames: ['Bambu Lab A1'], mark: 'm1' }),
    printerSendGcode: async (q) => { calls.push(['gcode', q.startPrint, q.seen, q.checked]); return { ok: true, started: q.startPrint }; },
  } };
  try {
    const model = () => View.sendToPrinterChecked({ machine: shopU1, model: true, path: '/x/a.3mf', slicer: {} });
    assert.equal((await model()).ok, true);
    assert.deepEqual(calls, [['slice', undefined], ['slice', ['Acme 300']], ['send', ['Acme 300'], true]]);
    act = 'cancel'; calls.length = 0;
    assert.deepEqual(await model(), { ok: false, cancelled: true });
    assert.deepEqual(calls, [['slice', undefined]]);
    act = 'convert'; calls.length = 0;
    global.window.hubAPI.sliceForSend = async () => ({ ok: false, before: { ok: false, code: 'convert-first', model: 'Bambu Lab A1' }, source: '/x/a.3mf', name: 'a.3mf' });
    assert.deepEqual(await model(), { ok: false, cancelled: true });
    assert.deepEqual(opened, { path: '/x/a.3mf', name: 'a.3mf' });
    act = 'send';
    await View.sendToPrinterChecked({ machine: shopU1, model: false, path: '/x/p.gcode' });
    assert.deepEqual(calls, [['gcode', true, true, 'm1']]);
    // The printer says a print ended while the checks are open: they are shown again, ticks off, before anything goes.
    calls.length = 0; made.length = 0;
    global.window.hubAPI.printerSendFacts = async () => { return gcode({ mark: 'm2' }); };
    const open = global.appendStackedModal;
    global.appendStackedModal = (html) => { if (made.length === 0) global.machineStatusCache = { U1: { state: 'complete', lastActivityAt: 1 } }; return open(html); };
    await View.sendToPrinterChecked({ machine: shopU1, model: false, path: '/x/p.gcode' });
    assert.equal(made.length, 2);
    assert.match(made[1], /bed may not be clear/);
    assert.deepEqual(calls, [['gcode', true, false, 'm2']]);
  } finally { global.machineStatusCache = {}; delete global.window; delete global.document; delete global.appendStackedModal; delete global.openConverter; }
});

test('every word the dialog says is in the nine languages, with the same places to fill', () => {
  const src = fs.readFileSync(path.join(__dirname, '../renderer/send-checks-dialog.js'), 'utf8');
  const keys = [...new Set([...src.matchAll(/'((?:sc|fwn)\.[a-z_]+)'/g)].map((m) => m[1]))];
  assert.ok(keys.length > 40);
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {}; new Function('globalThis', 'window', fs.readFileSync(path.join(__dirname, `../renderer/locales/${l}.js`), 'utf8'))(g, g);
    const w = g.KhaytLocales[l];
    for (const k of keys) {
      assert.ok(w[k], `${l} ${k}`);
      assert.deepEqual((w[k].match(/\{\w+\}/g) || []).filter((v, i, a) => a.indexOf(v) === i).sort(), (en[k].match(/\{\w+\}/g) || []).filter((v, i, a) => a.indexOf(v) === i).sort(), `${l} ${k}`);
    }
  }
});
