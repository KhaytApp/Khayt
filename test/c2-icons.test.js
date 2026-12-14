'use strict';
/**
 * C2, icons and chart colours (Figma 7Iqw0GcrLLRW7CLDEhTa1P, page 298:151, panels C, D and E).
 *
 * 1. Every icon a Khayt screen asks for is in renderer/icons.js. A missing name does not fail:
 *    it falls back to the emoji, which is how about 50 calls (alert, clock, tag, camera…) kept
 *    drawing emoji long after the set existed.
 * 2. The emoji left standing in for icons only go down. Each file has a ceiling; lower it when
 *    you replace some (PR 2b goes screen by screen). A new emoji in markup fails here.
 * 3. The monthly chart takes its colours from the theme, and builds its month labels locally.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { PATHS } = require('../renderer/icons');
const { rawEmojiCounts, khaytRendererFiles } = require('./helpers/emoji-count');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

// Ceilings after PR 2 (top bar, Jobs board, Inventory, Reports). Only ever lower these.
const CEILING = {
  'renderer/analytics.js': 1,
  'renderer/app-boot.js': 15,
  'renderer/app-exports.js': 3,
  'renderer/app-helpers.js': 2,
  'renderer/app-state.js': 2,
  'renderer/build.js': 15,
  'renderer/calibration.js': 3,
  'renderer/clients.js': 27,
  'renderer/color-planner.js': 2,
  'renderer/colorstudio.js': 3,
  'renderer/converter-spools.js': 2,
  'renderer/converter.js': 19,
  'renderer/dashboard.js': 29,
  'renderer/expenses.js': 10,
  'renderer/icons.js': 5,
  'renderer/index.html': 38,
  'renderer/integrations.js': 48,
  'renderer/internet-use.js': 6,
  'renderer/inventory.js': 4,
  'renderer/invoicing.js': 3,
  'renderer/job-page-cards.js': 3,
  'renderer/job-page.js': 1,
  'renderer/job-sheet.js': 1,
  'renderer/kanban.js': 10,
  'renderer/logs.js': 62,
  'renderer/machines.js': 9,
  'renderer/model-viewer.js': 1,
  'renderer/notifications.js': 14,
  'renderer/online.js': 6,
  'renderer/operations-extras.js': 1,
  'renderer/ops-locations.js': 1,
  'renderer/order-flows.js': 39,
  'renderer/plugins.js': 1,
  'renderer/printfiles.js': 15,
  'renderer/quote-form-auto-import.js': 4,
  'renderer/quote-form-embed.js': 4,
  'renderer/send-checks-dialog.js': 2,
  'renderer/settings.js': 125,
  'renderer/shell.js': 8,
  'renderer/slice-choice-sheet.js': 4,
  'renderer/themes/command/screens.js': 3,
  'renderer/themes/command/shell.js': 4,
  'renderer/themes/workbench/shell.js': 1,
  'renderer/update-ui.js': 4,
  'renderer/views.js': 5,
  'renderer/waiting-list.js': 9,
  'renderer/wire-events.js': 6,
};

const NAME_CALLS = [
  /(?:_\w*Ico\w*|\b_bi|\b_emoI)\(\s*'([\w-]+)'/g, // _bi (printfiles), _emoI (converter), _kIcoL('alert', …), _iIco('box', …), _anIco('star', …)
  /data-khayt-icon="([\w-]+)"/g, // hydrated by KhaytIcons.hydrateIcons
  /KhaytIcons\??\.icon(?:Html)?\(\s*'([\w-]+)'/g, // direct calls
];

test('every icon a Khayt screen asks for is drawn by renderer/icons.js, so none falls back to an emoji', () => {
  const missing = [];
  for (const file of khaytRendererFiles(ROOT)) {
    const src = fs.readFileSync(file, 'utf8');
    for (const re of NAME_CALLS) {
      for (const m of src.matchAll(re)) {
        if (!Object.hasOwn(PATHS, m[1])) missing.push(`${path.relative(ROOT, file)}: ${m[1]}`);
      }
    }
  }
  assert.deepEqual([...new Set(missing)], [], 'add the glyph to renderer/icons.js (draw it on the C2 Figma page first)');
});

test('the C2 glyphs are in the set, on the same 24 grid', () => {
  for (const name of ['alert', 'clock', 'thermo', 'tag', 'trend', 'flask', 'wrench', 'sun', 'flag', 'factory', 'droplet',
    'clip', 'camera', 'box', 'bell', 'user', 'split', 'chevron', 'chart', 'globe', 'star']) {
    assert.ok(PATHS[name], `missing glyph: ${name}`);
    for (const n of PATHS[name].match(/-?\d+(\.\d+)?/g)) assert.ok(Math.abs(+n) <= 24, `${name}: ${n} is off the 24 grid`);
  }
});

test('emoji standing in for icons only go down: no file is over its ceiling', () => {
  const counts = rawEmojiCounts(ROOT);
  const over = Object.entries(counts).filter(([f, n]) => n > (CEILING[f] || 0)).map(([f, n]) => `${f}: ${n} > ${CEILING[f] || 0}`);
  assert.deepEqual(over, [], 'use a line icon from renderer/icons.js instead (C2, Figma 298:151)');
});

test('the ceilings are tight: a file that dropped emoji has its ceiling lowered with it', () => {
  const counts = rawEmojiCounts(ROOT);
  const slack = Object.entries(CEILING).filter(([f, n]) => (counts[f] || 0) < n).map(([f, n]) => `${f}: ${counts[f] || 0} < ${n}`);
  assert.deepEqual(slack, [], 'lower these ceilings in test/c2-icons.test.js');
});

test('the top bar, the sidebar collapse and the toolbars in this step draw line icons, not emoji', () => {
  const html = read('renderer/index.html');
  for (const id of ['btnGlobalSearch', 'btnNotifBell', 'btnNavSwitchOp', 'btnSidebarCollapse', 'btnExecSummary', 'btnReportBuilder',
    'btnAnPnlCsv', 'btnAnOrdersCsv', 'btnAnExpensesCsv', 'btnExportInventoryCsv', 'btnSpoolLabels', 'btnBrowseCatalog', 'btnScanLabel']) {
    const m = html.match(new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</button>`));
    assert.ok(m, id);
    assert.doesNotMatch(m[1], /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}‹›]/u, `${id} still has an emoji or typed glyph`);
    assert.match(m[1], /data-khayt-icon="[\w-]+"/, `${id} has no line icon`);
  }
});

test('the translated strings those buttons show carry no emoji, in all nine languages', () => {
  for (const lang of ['en', 'ar', 'es', 'de', 'pt-BR', 'tr', 'fr', 'ja', 'zh']) {
    const src = read(`renderer/locales/${lang}.js`);
    for (const key of ['inv.browse_catalog', 'inv.scan_label', 'scan.mode_camera', 'scan.mode_nfc']) {
      const m = src.match(new RegExp(`"${key.replace(/\./g, '\\.')}": "([^"]*)"`));
      assert.ok(m, `${lang} ${key}`);
      assert.doesNotMatch(m[1], EMOJI, `${lang} ${key}: ${m[1]}`);
    }
  }
});

test('the monthly chart: revenue in the accent, expenses in neutral ink, values on hover, months built locally', () => {
  const src = read('renderer/analytics.js');
  const start = src.indexOf('const bars = months.map(');
  const chart = src.slice(start, src.indexOf('/** A line icon from renderer/icons.js', start));
  assert.ok(start > 0 && chart.length > 200);
  assert.doesNotMatch(chart, /#22c55e|#ef4444/, 'no hard-coded green/red pair');
  assert.match(chart, /an-bar-rev"[^>]*fill="var\(--accent\)"/);
  assert.match(chart, /an-bar-exp"[^>]*fill="var\(--text-muted\)"/);
  assert.equal((chart.match(/<title>\$\{(rev|exp)Tip\}<\/title>/g) || []).length, 2, 'each bar says its value on hover');
  assert.doesNotMatch(src, /new Date\(\w+ \+ '-01'\)/, "'YYYY-MM-01' parses as UTC: west of UTC that is the month before");
});

test('the sidebar chevron turns with aria-expanded and mirrors in Arabic; Bed Ready keeps its typed one', () => {
  const css = read('renderer/css/design-scale.css');
  assert.match(css, /#btnSidebarCollapse\[aria-expanded="false"\] \.sb-chev,\s*\[dir="rtl"\] #btnSidebarCollapse \.sb-chev \{ transform: scaleX\(-1\); \}/);
  assert.match(css, /\[dir="rtl"\] #btnSidebarCollapse\[aria-expanded="false"\] \.sb-chev \{ transform: none; \}/);
  assert.match(read('renderer/shell.js'), /querySelector\('\[aria-hidden="true"\]:not\(\.sb-chev\)'\)/);
  assert.match(read('renderer/bedready.html'), /<span aria-hidden="true">‹<\/span> <span class="collapse-label"/);
});
