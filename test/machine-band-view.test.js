'use strict';
/**
 * The machine band on the desktop's Queue screen (renderer/machine-band-view.js; Figma 170:151):
 * the Mac's readings rule, its hours, every state the page draws, the words and the wiring.
 * The band's arithmetic is lib/machine-band.js's own tests'.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('../lib/scheduling');
require('../lib/order-deduction');
require('../lib/machine-status');
require('../lib/printer-poll-cache');
const B = require('../lib/machine-band');
const V = require('../renderer/machine-band-view');

const NOW = new Date(2026, 11, 1, 14, 5, 0).getTime();   // 14:05 local
const t = (k, v) => k + (v ? ' ' + JSON.stringify(v) : '');
const dec = (h) => String(h).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

test('liveReadings: the Mac\'s rule (Shop+Library liveReadings)', () => {
  const machines = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }, { id: 'f', lifecycle: 'service', status: 'service' }, { id: 'g' }];
  const cache = {
    a: { state: 'printing', progress: 40, timeRemaining: 18480 },                 // printing: its reading
    b: { state: 'idle', progress: 0 },                                             // idle: nothing (free)
    c: { error: 'timeout', consecutiveFailures: 1 },                               // never heard from: not answering
    d: { state: 'printing', progress: 10, error: 'timeout', consecutiveFailures: 1 }, // heard, one miss: its last good reading
    e: { error: 'timeout', state: 'idle', consecutiveFailures: 5 },                // heard, past the grace: not answering
    g: { error: 'not set up', errorCode: 'not-set-up' },                           // not set up: planned by hand
  };
  const live = V.liveReadings(machines, cache, { serviceWord: 'Maintenance' });
  assert.deepEqual(live.a, { progress: 40, timeRemaining: 18480 });
  assert.equal(live.b, undefined);
  assert.deepEqual(live.c, { error: 'timeout' });
  // The Mac's PrinterWatch.heard returns `lastGood` for a few misses: a printing machine keeps its
  // reading through one missed poll (this said "nothing" until the review of Dec 2 found it).
  assert.deepEqual(live.d, { progress: 10 }, 'a printer that has answered keeps its last good reading through its grace');
  assert.deepEqual(live.e, { error: 'timeout' });
  assert.equal(live.g, undefined);
  const MS = require('../lib/machine-status');
  if (MS.isUnderService(machines[5])) assert.deepEqual(live.f, { error: 'Maintenance' }, 'under service: down, in those words');
});

test('hours the Mac\'s way: 42:00, 5:08', () => {
  assert.equal(V.fmtH(42 * 60), '42:00');
  assert.equal(V.fmtH(308), '5:08');
  assert.equal(V.fmtH(-3), '0:00');
});

function band(machines, orders, live) {
  return B.band({ machines, orders, inventory: [], live, now: NOW, hours: 48 });
}

test('the normal band: ticks on the clock, the running print known, the queue projected, an offline machine out of the total', () => {
  const b = band(
    [{ id: 'u1', name: 'Workshop U1' }, { id: 'co', name: 'Bench CORE One' }, { id: 'old', name: 'Old Ender' }],
    [{ id: 'J1', status: 'printing', machineId: 'u1', printTime: 7, project: 'Lamp shade' },
     { id: 'J2', status: 'pending', machineId: 'u1', printTime: 4.5, project: 'Bracket kit' }],
    { u1: { progress: 30, timeRemaining: 308 * 60 }, old: { error: 'timeout' } });
  const html = dec(V.bandHtml(b, { t }));
  assert.ok(!/mb-compact/.test(html), 'three machines: not compact');
  const ticks = [...html.matchAll(/class="mb-tick"[^>]*>([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(ticks.slice(0, 4), ['18:00', '00:00', '06:00', '12:00'], 'on the clock, every six hours');
  assert.match(html, /mb-block mb-printing" title="Lamp shade[^"]*"[^>]*inset-inline-start:0\.000%/, 'the running print starts at now');
  assert.match(html, /mb-block mb-queued mb-projected"[^>]*><span class="mb-block-name">Bracket kit/, 'the queued job is projected');
  assert.match(html, /data-machine-band="old"[\s\S]*?queue\.band_offline_note/, 'the offline machine says so');
  assert.match(html, /queue\.band_free_across \{"hours":"[0-9]+:[0-9]{2}","machines":"queue\.band_machines_two/, 'free hours across the TWO machines it can time');
  assert.match(html, /queue\.band_over \{"counted":2,"silent":1\}/);
  assert.ok(!/inset-inline-start:-|\bleft:/.test(html), 'placed from the reading-start edge only, so Arabic mirrors');
});

test('compact above four machines; a print longer than the window runs off it and says how far', () => {
  const ms = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: id.toUpperCase() }));
  const b = band(ms, [{ id: 'L', status: 'printing', machineId: 'a', printTime: 60, project: 'Museum replica' }], { a: { progress: 5, timeRemaining: 55 * 3600 } });
  const html = dec(V.bandHtml(b, { t }));
  assert.match(html, /mb-rows mb-compact/);
  assert.match(html, /mb-block mb-printing mb-runs-on"/);
  assert.match(html, /queue\.band_past \{"hours":"7:00"\}/, '55 h left in a 48 h window: 7:00 past its end');
});

test('nothing can be timed: the empty states, not empty lanes', () => {
  const offline = String(V.bandHtml(band([{ id: 'x', name: 'X' }], [], { x: { error: 'timeout' } }), { t }));
  assert.match(offline, /queue\.band_none_answering/);
  const unknown = String(V.bandHtml(band([{ id: 'x', name: 'X' }], [{ id: 'J', status: 'printing', machineId: 'x', printTime: 0 }], {}), { t }));
  assert.match(unknown, /queue\.band_none</);
  assert.equal(V.bandHtml({ rows: [] }, { t }), '');
});

test('the words in all nine languages, and the wiring', () => {
  const view = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'machine-band-view.js'), 'utf8');
  const keys = [...new Set([...view.matchAll(/'(queue\.band_[a-z_]+)'/g)].map((m) => m[1]))];
  assert.ok(keys.length >= 25, keys.length);
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    require(`../renderer/locales/${lang}.js`);
    const L = globalThis.KhaytLocales[lang];
    for (const k of keys) assert.ok(typeof L[k] === 'string' && L[k].trim(), `${lang} ${k}`);
  }
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.match(html, /<div id="machineBand" class="card machine-band" hidden><\/div>\s*<details id="machineQueuesWrap"/, 'top of the Queue screen, above Machines');
  const at = (src) => html.indexOf(`<script src="${src}"></script>`);
  assert.ok(at('../lib/order-deduction.js') > 0 && at('../lib/order-deduction.js') < at('../lib/machine-band.js') && at('../lib/machine-band.js') < at('machine-band-view.js'), 'the lib after what it reads, the view after the lib');
  const k = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'kanban.js'), 'utf8');
  assert.match(k, /function renderMachineQueues\(\) \{\s*renderNextUp\(\);\s*if \(typeof renderMachineBand === 'function'\) renderMachineBand\(\);/);
  assert.match(k, /function updateKanbanLiveStatus\(\) \{[\s\S]{0,400}renderMachineBand\(\);/, 'every poll');
});

test('reads the window\'s own `let` globals (printLog, machineStatusCache…): bare names, not globalThis', () => {
  // Found driving the app: read off globalThis, the band saw no jobs and no readings at all,
  // because the window's classic scripts declare these with `let`.
  const vm = require('node:vm');
  const box = { hidden: true, innerHTML: '' };
  const ctx = { console, Date, document: { getElementById: (id) => (id === 'machineBand' ? box : null) } };
  vm.createContext(ctx);
  for (const f of ['lib/html-tag.js', 'lib/scheduling.js', 'lib/order-deduction.js', 'lib/machine-status.js', 'lib/printer-poll-cache.js', 'lib/machine-band.js', 'renderer/machine-band-view.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx);
  }
  vm.runInContext(`
    let machines = [{ id: 'M1', name: 'U1' }];
    let printLog = [{ id: 'J1', status: 'printing', machineId: 'M1', printTime: 5, project: 'Lamp' }];
    let inventory = [];
    let machineStatusCache = { M1: { state: 'printing', progress: 50, timeRemaining: 9000 } };
    renderMachineBand();`, ctx);
  assert.equal(box.hidden, false);
  assert.match(String(box.innerHTML), /mb-block mb-printing/, 'the running job, from the bare printLog and machineStatusCache');
});

test('names are text: a hostile machine or job name is escaped, not markup (#128)', () => {
  const BAD = `<b>&"'x</b>`;
  const b = band([{ id: 'u"1', name: BAD }], [{ id: 'J1', status: 'printing', machineId: 'u"1', printTime: 7, project: BAD }],
    { 'u"1': { progress: 30, timeRemaining: 308 * 60 } });
  const html = String(V.bandHtml(b, { t }));
  assert.ok(!html.includes('<b>'), 'no live tag from a name');
  assert.match(html, /<span class="mb-machine">&lt;b&gt;&amp;&quot;&#39;x&lt;\/b&gt;<\/span>/, 'the machine name, escaped once');
  assert.match(html, /title="&lt;b&gt;&amp;&quot;&#39;x&lt;\/b&gt; · /, 'the tip, escaped once inside its attribute');
  assert.match(html, /data-machine-band="u&quot;1"/);
  assert.match(html, /<div class="mb-track"><span class="mb-grid"/, 'the lanes are markup, not text: no + join, no stray array');
});
