/**
 * "Ends 2:04 PM": the finish clock beside a printer's time left (lib/ends-at.js,
 * renderer/ends-at-view.js). The Mac leads the rule; test/fixtures/ends-at-vectors.json
 * is shared with it and replayed in test/ends-at-vectors.test.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const E = require('../lib/ends-at.js');

const ZONE = 'Asia/Riyadh';
// Friday 11 Dec 2026, 13:00 in Riyadh (UTC+3).
const NOW = Date.UTC(2026, 11, 11, 10, 0);
const EN = { endsAt: 'Ends {when}', endsTomorrow: 'tomorrow {time}' };
const AR = { endsAt: 'تنتهي ⁨{when}⁩', endsTomorrow: 'غدًا ⁨{time}⁩' };
const en = (left, more) => E.endsAt({ nowMs: NOW, timeRemaining: left, timeZone: ZONE, localeTag: 'en-US', hourCycle: 'h12', words: EN, ...more });

test('at = now + the time left; the four days, in the shop\'s zone', () => {
  const r = en(64 * 60);
  assert.equal(r.atMs, NOW + 64 * 60 * 1000);
  assert.equal(r.day, 'today');
  assert.equal(r.text, 'Ends 2:04 PM', 'U+202F before PM, as the Mac writes it');
  assert.equal(en(12 * 3600).text, 'Ends tomorrow 1:00 AM');
  assert.equal(en(3 * 86400).text, 'Ends Mon 1:00 PM', '2–6 days: the abbreviated weekday');
  assert.equal(en(9 * 86400).text, 'Ends Dec 20 1:00 PM', '7+ days: day and abbreviated month');
  assert.equal(en(6 * 86400).day, 'weekday');
  assert.equal(en(7 * 86400).day, 'date');
  // 23:30 the same day in Riyadh is today, though it is 20:30 UTC.
  assert.equal(en(10.5 * 3600).day, 'today');
  assert.equal(en(11 * 3600 + 60).day, 'tomorrow', 'past midnight in Riyadh');
});

test('nothing to show: paused, no figure, not finite, zero or less', () => {
  for (const left of [null, undefined, NaN, Infinity, -1, 0, '', 'x', true]) {
    assert.equal(en(left), null, String(left));
  }
  assert.equal(en(600, { paused: true }), null);
  assert.equal(E.endsAt(null), null);
  assert.ok(en('600'), 'a figure sent as text still counts');
});

test('the SYSTEM cycle, not the language\'s: English on 24-hour, Arabic on 12-hour', () => {
  assert.equal(en(64 * 60, { hourCycle: 'h23' }).text, 'Ends 14:04');
  const ar = (more) => E.endsAt({ nowMs: NOW, timeRemaining: 64 * 60, timeZone: ZONE, localeTag: 'ar-SA-u-ca-gregory-nu-latn', hourCycle: 'h12', words: AR, ...more }).text;
  assert.equal(ar(), 'تنتهي ⁨2:04 م⁩', 'U+00A0 before م, the value isolated');
  assert.equal(ar({ digits: 'arab' }), 'تنتهي ⁨٢:٠٤ م⁩', 'the digits setting');
  assert.equal(ar({ hourCycle: 'h23' }), 'تنتهي ⁨14:04⁩');
});

test('an estimate is prefixed "~", before the day', () => {
  assert.equal(en(12 * 3600, { approx: true }).text, 'Ends ~tomorrow 1:00 AM');
  assert.equal(en(60, { approx: true }).when, '~1:01 PM');
  assert.equal(E.isApprox({ countedDown: true }), true);
  assert.equal(E.isApprox({ ageMs: 20000 }), false, '20 s is still fresh');
  assert.equal(E.isApprox({ ageMs: 20001 }), true);
  assert.equal(E.isApprox({ ageMs: 59000, pollMs: 30000 }), false, 'two 30 s polls');
  assert.equal(E.isApprox({ ageMs: 61000, pollMs: 30000 }), true);
  assert.equal(E.isApprox({}), false);
});

test('the system cycle the main process reads: macOS\'s switch first, else the system locale', () => {
  assert.equal(E.hourCycleFrom({ systemLocale: 'en-US' }), 'h12');
  assert.equal(E.hourCycleFrom({ systemLocale: 'en-GB' }), 'h23');
  assert.equal(E.hourCycleFrom({ systemLocale: 'en-US', force24: true }), 'h23');
  assert.equal(E.hourCycleFrom({ systemLocale: 'de-DE', force12: true }), 'h12');
});

test('the view: from the reading\'s time, "~" past two polls, nothing when paused', () => {
  globalThis.t = (k) => ({ 'mach.ends_at': 'Ends {when}', 'mach.ends_tomorrow': 'tomorrow {time}' })[k] || k;
  globalThis.KhaytFormat = { localeTag: () => 'en-US' };
  const V = require('../renderer/ends-at-view.js');
  V._reset('h12');
  const read = Date.now() - 10000;
  const fresh = V.endsAtFor({ state: 'printing', timeRemaining: 600, lastUpdated: read });
  const at = new Date(read + 600000);
  const want = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hourCycle: 'h12' }).format(at).replace(' ', ' ');
  assert.match(fresh, new RegExp('^Ends (tomorrow )?' + want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'), 'from the reading, not from now');
  const old = V.endsAtFor({ state: 'printing', timeRemaining: 600, lastUpdated: Date.now() - 90000 });
  assert.match(old, /^Ends ~/);
  assert.equal(V.endsAtFor({ state: 'paused', timeRemaining: 600, lastUpdated: read }), '');
  assert.equal(V.endsAtFor({ state: 'printing', timeRemaining: 0, lastUpdated: read }), '');
  assert.equal(V.endsAtFor({ error: 'timeout' }), '');
  V._reset('h23');
  assert.doesNotMatch(V.endsAtFor({ state: 'printing', timeRemaining: 600, lastUpdated: read }), /[AP]M/);
});

test('the words in all nine languages, and the wiring', () => {
  const want = {
    en: ['Ends {when}', 'tomorrow {time}'], ar: ['تنتهي ⁨{when}⁩', 'غدًا ⁨{time}⁩'],
    de: ['Endet {when}', 'morgen {time}'], es: ['Termina {when}', 'mañana {time}'], fr: ['Se termine {when}', 'demain {time}'],
    ja: ['終了 {when}', '明日 {time}'], 'pt-BR': ['Termina {when}', 'amanhã {time}'], tr: ['Bitiş {when}', 'yarın {time}'], zh: ['结束于 {when}', '明天 {time}'],
  };
  for (const [lang, [a, b]] of Object.entries(want)) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', lang + '.js'), 'utf8');
    const get = (k) => JSON.parse('"' + new RegExp('"' + k.replace('.', '\\.') + '": "((?:[^"\\\\]|\\\\.)*)"').exec(src)[1] + '"');
    assert.equal(get('mach.ends_at'), a, lang);
    assert.equal(get('mach.ends_tomorrow'), b, lang);
  }
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const page of ['renderer/index.html', 'renderer/bedready.html']) {
    const html = read(page);
    const lib = html.indexOf('<script src="../lib/ends-at.js">'), view = html.indexOf('<script src="ends-at-view.js">');
    assert.ok(lib > 0 && view > lib && view < html.indexOf('<script src="kanban.js">') && view < html.indexOf('<script src="dashboard.js">'), page);
    assert.ok(html.includes('href="css/ends-at.css"'), page);
  }
  assert.match(read('main.js'), /ipcMain\.handle\('hub:system-hour-cycle'/);
  assert.match(read('preload.js'), /systemHourCycle: \(\) => ipcRenderer\.invoke\('hub:system-hour-cycle'\)/);
});

/** The real queue card and dashboard tile, drawn in jsdom with one printing machine. */
function drawLive(entry, cycle) {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<div class="printer-live-status" data-machine-id="m1"></div><div id="dashLivePrinters"><div class="dash-printer-grid"></div></div>', { runScripts: 'outside-only' });
  const w = dom.window;
  for (const f of ['lib/html-tag.js', 'lib/ends-at.js', 'renderer/ends-at-view.js']) w.eval(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
  // The system's answer, as the main process gives it.
  w.hubAPI = { systemHourCycle: async () => cycle };
  w.eval(`var machines = [{ id: 'm1', name: 'U1', color: '#336699', printerApi: { type: 'moonraker' } }];
    var machineStatusCache = { m1: ${JSON.stringify(entry)} };
    function t(k, v) { return ({ 'mach.ends_at': 'Ends {when}', 'mach.ends_tomorrow': 'tomorrow {time}', 'mach.api_eta': 'ETA', 'board.hours_minutes': (v && v.h + 'h ' + v.m + 'm') })[k] || k; }
    function safeCssColor(c) { return c; }
    function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }`);
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'renderer/kanban.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'renderer/dashboard.js'), 'utf8'));
  w.updateKanbanLiveStatus();
  w.updateDashLivePrinters();
  return w;
}

test('the queue card and the dashboard tile draw "· Ends …" after the time left, and redraw on the system\'s 24-hour answer', async () => {
  const entry = { state: 'printing', progress: 40, timeRemaining: 3840, lastUpdated: Date.now(), tempNozzle: 215, tempBed: 60 };
  const w = drawLive(entry, 'h23');
  const card = w.document.querySelector('.printer-live-status .live-ends');
  const tile = w.document.querySelector('.dash-printer-meta .dash-ends');
  assert.ok(card && tile, 'both places show it');
  assert.match(card.previousElementSibling.textContent, /^ETA: 1h 4m$/, 'right after the time left');
  assert.match(card.textContent, /^· Ends /);
  assert.match(tile.textContent, /^· Ends /);
  assert.match(tile.parentElement.textContent, /ETA 1h 4m · Ends /);
  await new Promise((r) => setTimeout(r, 5));
  const card2 = w.document.querySelector('.printer-live-status .live-ends').textContent;
  assert.match(card2, /^· Ends (tomorrow )?\d{2}:\d{2}$/, 'on the system\'s 24-hour cycle once it answers: ' + card2);
  assert.match(w.document.querySelector('.dash-printer-meta .dash-ends').textContent, /^· Ends (tomorrow )?\d{2}:\d{2}$/);
});

test('a paused printer keeps its time left and shows no finish', () => {
  const w = drawLive({ state: 'paused', progress: 40, timeRemaining: 3840, lastUpdated: Date.now() }, 'h12');
  assert.ok(w.document.querySelector('.printer-live-status .live-eta'));
  assert.equal(w.document.querySelector('.live-ends'), null);
  assert.equal(w.document.querySelector('.dash-ends'), null);
});
