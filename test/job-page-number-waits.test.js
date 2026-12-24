'use strict';
/** The job's own page says it has no invoice number yet while syncing is down, in every look. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const cut = (src, head, end) => { const i = src.indexOf(head); assert.ok(i >= 0, head); return src.slice(i, src.indexOf(end, i) + end.length); };
const page = read('renderer/job-page.js');
const settingsJs = read('renderer/settings.js');

function run({ syncedHoursAgo, job, self, linked }) {
  const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  const o = { id: 'QUO-1', project: '<b>Desk</b> sign', status: 'pending', quoteAcceptedAt: '2026-12-24', pendingNumber: true, pendingNumberAt: ago(5), ...job };
  const box = {
    printLog: [o], settings: {}, KhaytOrderNew: require('../lib/order-new.js'), KhaytSync: require('../lib/sync.js'),
    numberSync: () => ({ on: true, syncedAt: ago(syncedHoursAgo) }),
    knownComputer: () => self, adoptLinked: () => linked || [],
    t: (k, p) => `${k}|${(p && (p.job || p.n)) || ''}${p && p.computer ? '|' + p.computer : ''}`,
    html: require('../lib/html-tag.js').html,
    openId: 'QUO-1', byId: () => o, el: { outerHTML: '' }, String, Date, Array,
  };
  box.window = box;
  box.document = { getElementById: () => box.el };
  vm.runInNewContext(`${cut(settingsJs, 'function numbersStuckText(', '\n}\n')}
    ${cut(page, '  function numberWaitsHtml(o) {', '\n  }\n')}${cut(page, '  function paintJobNumberWaits() {', '\n  }\n')}
    this.line = String(numberWaitsHtml(byId())); paintJobNumberWaits();`, box);
  assert.equal(String(box.el.outerHTML), String(box.line), 'the line drawn again is the same line');
  return box.line;
}

test('syncing down for hours: the short line, with the whole sentence behind it, escaped', () => {
  const s = run({ syncedHoursAgo: 6 });
  assert.match(s, />workbench\.status\.no_number\|&lt;b&gt;Desk/);
  assert.match(s, /title="cloud\.numbers_wait\|/);
  assert.doesNotMatch(s, / hidden/);
});

test('syncing works, or the job waits for nothing: no line', () => {
  for (const s of [run({ syncedHoursAgo: 0.1 }), run({ syncedHoursAgo: 6, job: { pendingNumber: undefined } })]) {
    assert.match(s, / hidden/);
    assert.doesNotMatch(s, /no_number|numbers_wait/);
  }
});

test('the line stands with the job\'s number and is drawn again when syncing changes', () => {
  assert.match(page, /jp\.eyebrow', \{ ref \}\)\}<\/div>\s*\$\{numberWaitsHtml\(o\)\}/);
  assert.match(page, /Object\.assign\(global, \{[^}]*paintJobNumberWaits/);
  assert.match(settingsJs, /KhaytCloudSync\.onStatus\(paintCloudSyncStatus\);/);
  assert.match(cut(settingsJs, 'function paintCloudSyncStatus(s, said) {', 'if (!badge) return;'), /paintJobNumberWaits\(\)/);
});

test('syncing works, and the computer that is to number it has not for over an hour: named, or "another computer"', () => {
  const linked = [{ path: '/x', computer: 'pcB', label: 'Front desk' }], theirs = { pendingNumberBy: 'pcB' };
  assert.match(run({ syncedHoursAgo: 0.1, self: 'pcA', linked, job: theirs }), /title="cloud\.numbers_elsewhere\|.*\|Front desk"/);
  assert.match(run({ syncedHoursAgo: 0.1, self: 'pcA', job: theirs }), /title="cloud\.numbers_elsewhere_unnamed\|/);
  assert.match(run({ syncedHoursAgo: 0.1, self: 'pcB', linked, job: theirs }), / hidden/, 'it is this computer that asks');
  assert.match(run({ syncedHoursAgo: 0.1, linked, job: theirs }), / hidden/, 'which computer this is, not known yet');
  const now = new Date(Date.now() - 10 * 60e3).toISOString();
  assert.match(run({ syncedHoursAgo: 0.1, self: 'pcA', linked, job: { ...theirs, pendingNumberAt: now } }), / hidden/, 'ten minutes is not an hour');
});
