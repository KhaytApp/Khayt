/**
 * #128, fifth area: "Printed outside Khayt…" builds its markup with html``.
 * (The machine band's own check is in test/machine-band-view.test.js.)
 *
 * The dialog is drawn in jsdom with a synthetic hostile value in every name it shows: the
 * job, the printer, a print's file name and id, and the printer's error. Each must arrive
 * as text, escaped once, and the lists must still be markup (no stray array, no + join).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const BAD = `<b>&"'x</b>`;
const ONCE = '&lt;b&gt;&amp;"\'x&lt;/b&gt;';   // as the DOM serialises escaped-once text

async function draw(list) {
  const dom = new JSDOM('<body></body>', { runScripts: 'outside-only' });
  const w = dom.window;
  w.eval(fs.readFileSync(path.join(ROOT, 'lib/html-tag.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(ROOT, 'lib/printed-outside.js'), 'utf8'));
  w.eval(`
    var printLog = [{ id: 'O1', status: 'printing', project: ${JSON.stringify(BAD)}, jobNumber: 'J7' }];
    var machines = [{ id: 'm"1', name: ${JSON.stringify(BAD)}, printerApi: { type: 'moonraker' } }];
    function t(k, v) { return k + (v ? ' ' + Object.values(v).join(' ') : ''); }
    function localeTag() { return 'en-GB'; }
    function openFormModal(o) {
      const m = document.createElement('div');
      m.innerHTML = '<div class="modal-body">' + o.bodyHtml + '</div><div class="modal-footer"><button data-act="save"></button></div>';
      document.body.appendChild(m); o.onMount(m);
    }`);
  w.hubAPI = { printedOutsideList: async () => list };
  w.eval(fs.readFileSync(path.join(ROOT, 'renderer/printed-outside-dialog.js'), 'utf8'));
  w.openPrintedOutside('O1');
  await new Promise((r) => setTimeout(r, 5));
  return w;
}

test('printed outside: the job, the printer and the error are text (#128)', async () => {
  const w = await draw({ ok: false, error: BAD });
  const body = w.document.body.innerHTML;
  assert.equal(w.document.querySelector('b'), null, 'no live tag from any value');
  assert.ok(w.document.querySelector('.pout-for').textContent.includes(BAD), 'the job, as text');
  const opt = w.document.querySelector('select[data-pout="machine"] option');
  assert.equal(opt.value, 'm"1', 'the id survives its attribute');
  assert.equal(opt.textContent, BAD, 'the printer name, escaped once');
  assert.ok(w.document.querySelector('.pout-warn').textContent.includes(BAD), 'the error, as text');
  assert.ok(!body.includes('&amp;lt;'), 'nothing escaped twice');
});

test('printed outside: the runs are markup, each name and id text; choosing one draws the lapse box', async () => {
  const now = Math.floor(Date.now() / 1000);
  const w = await draw({ ok: true, prints: [
    { id: 'h"1', filename: BAD, status: 'completed', endedAt: now - 60, seconds: 4000, lapse: { bytes: 34 * 1048576 } },
    { id: 'h2', filename: 'b.gcode', status: 'cancelled', endedAt: now - 90000, seconds: 300 },
  ] });
  const runs = w.document.querySelectorAll('.pout-runs > label.pout-run');
  assert.equal(runs.length, 2, 'two runs, as labels: the list is markup, not text');
  assert.equal(runs[0].dataset.poutRun, 'h"1');
  assert.equal(runs[0].querySelector('.pout-file').textContent, BAD);
  // An unjoined array puts its commas BETWEEN the runs; a run's own date may hold one ("10 Dec 2026, 23:00"
  // once a day-old run is two calendar days back, between 00:00 and 01:00 local time).
  const between = [...w.document.querySelector('.pout-runs').childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('');
  assert.ok(!between.includes(','), 'no comma from an unjoined array');
  assert.match(runs[0].querySelector('.pout-lapse').textContent, /34 MB/);
  const radio = runs[0].querySelector('input[name="poutRun"]');
  radio.checked = true;
  radio.dispatchEvent(new w.Event('change', { bubbles: true }));
  const hint = w.document.querySelector('[data-pout="lapseBox"] .pout-hint');
  assert.ok(hint && hint.textContent.includes(BAD), 'the lapse hint names the printer, as text');
  assert.ok(w.document.body.innerHTML.includes(ONCE));
});

async function online(orders, base) {
  const dom = new JSDOM('<div id="onlineSection"></div><div id="waitingOnlinePanel"></div>', { runScripts: 'outside-only' });
  const w = dom.window;
  w.eval(fs.readFileSync(path.join(ROOT, 'lib/html-tag.js'), 'utf8'));
  w.eval(`
    var settings = { onlineEnabled: true, lanApi: { enabled: true } };
    var printLog = ${JSON.stringify(orders)};
    var KhaytOrderStatus = { isOpen: (o) => o.status === 'printing' };
    function $(s) { return document.querySelector(s); }
    function t(k) { return k.startsWith('online.hub_no') ? ${JSON.stringify(BAD)} : ''; }
    function jobRef(o) { return 'REF-' + o.id; }
    function buildLanQuoteApprovalUrl(b, o) { return b + '/quote/' + o.id + '?x="1"&y=<b>'; }
    function buildLanOrderTrackingUrl(b, o) { return b + '/track/' + o.id; }
    var i18n = { applyToDom() {} };`);
  w.hubAPI = { getLanUrl: async () => ({ ok: true, url: base }) };
  w.eval(fs.readFileSync(path.join(ROOT, 'renderer/online.js'), 'utf8'));
  w.renderOnlineSettings();
  w.renderWaitingOnlinePanel();
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 2));
  return w;
}

test('online hub: the links and the job names are text; the rows are markup (#128)', async () => {
  const BASE = 'http://10.0.0.2:8080/a"b<i>';   // synthetic: a base that is not a plain address
  const w = await online([{ id: 'q"1', status: 'quote', project: BAD, date: '2026-12-01' }, { id: 'p1', status: 'printing', project: BAD }], BASE);
  assert.equal(w.document.querySelector('#onlineHubLinks b, #onlineHubLinks i'), null, 'no live tag from any value');
  const rows = w.document.querySelectorAll('#onlineHubLinks .online-hub-row');
  assert.equal(rows.length, 2, 'a quote row and a tracking row, as elements');
  assert.equal(rows[0].querySelector('span').textContent, BAD, 'the job name, escaped once');
  const url = BASE + '/quote/q"1?x="1"&y=<b>';
  assert.equal(rows[0].querySelector('[data-online-copy]').dataset.onlineCopy, url, 'the link survives its attribute');
  assert.equal(rows[0].querySelector('[data-online-open-order]').dataset.onlineOpenOrder, 'q"1');
  assert.ok(w.document.querySelector('#onlineHubLinks [data-online-intake-url]'), 'the intake block is markup, in one template');
  assert.equal(w.document.querySelector('.online-intake-link').dataset.url, BASE + '/intake');
  assert.equal(w.document.querySelector('.online-intake-link').textContent, BASE + '/intake', 'the intake link, as text');
  assert.ok(!w.document.querySelector('#onlineHubLinks').innerHTML.includes('&amp;lt;'), 'nothing escaped twice');
});

test('online hub: with nothing to list, the empty lines are text', async () => {
  const w = await online([], 'http://10.0.0.2:8080');
  const empty = [...w.document.querySelectorAll('#onlineHubLinks p')].map((p) => p.textContent);
  assert.deepEqual(empty, [BAD, BAD]);
});
