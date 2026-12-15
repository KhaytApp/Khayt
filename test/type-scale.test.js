'use strict';
/**
 * C2, the type scale (Figma 7Iqw0GcrLLRW7CLDEhTa1P, page 298:151, panel A): six sizes, one job each.
 *
 * 1. The roles are defined once, in css/design-scale.css, which only the desktop loads.
 * 2. The shared pieces everything inherits read a role: a button and a table row are body (14),
 *    a small button is meta (12), a table head is the eyebrow (11), a section heading is the
 *    16 px heading in the case it is written in. Each keeps its old size as the var() fallback,
 *    so Bed Ready, which never loads the roles, draws as before.
 * 3. A ratchet like the emoji ceilings (test/c2-icons.test.js): off-scale CSS sizes and inline
 *    font sizes per file only go down. Lower the ceiling in the PR that moves a screen.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { counts, offScaleCss, inlineSizes } = require('./helpers/type-scale-count');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Bare `font-size: Npx` not on the scale. Only ever lower these.
const CSS_CEILING = {
  'renderer/hueforge.css': 12,
  'renderer/invoice.css': 26,
  'renderer/styles.css': 26,
  'renderer/themes/command/screens.css': 1,
  'renderer/themes/command/shell.css': 1,
  'renderer/themes/foreman/shell.css': 3,
  'renderer/themes/khayt/shell.css': 1,
  'renderer/themes/meridian/shell.css': 1,
  'renderer/themes/vivid/shell.css': 3,
  'renderer/themes/workbench/screens.css': 1,
};

// Inline font sizes in markup and JS (settings first, one screen per PR). Only ever lower these.
const INLINE_CEILING = {
  'renderer/analytics.js': 4,
  'renderer/app-exports.js': 17,
  'renderer/app-helpers.js': 10,
  'renderer/app-security.js': 3,
  'renderer/build.js': 38,
  'renderer/calibration.js': 6,
  'renderer/clients.js': 77,
  'renderer/cloud-shop-data.js': 6,
  'renderer/colorstudio.js': 2,
  'renderer/converter.js': 1,
  'renderer/customer-updates.js': 3,
  'renderer/dashboard.js': 45,
  'renderer/expenses.js': 28,
  'renderer/index.html': 149,
  'renderer/integrations.js': 72,
  'renderer/inventory.js': 153,
  'renderer/invoicing.js': 8,
  'renderer/kanban.js': 33,
  'renderer/logs.js': 16,
  'renderer/machines.js': 100,
  'renderer/marlin-usb-ui.js': 3,
  'renderer/notifications.js': 12,
  'renderer/online.js': 19,
  'renderer/operations-extras.js': 20,
  'renderer/ops-locations.js': 22,
  'renderer/order-flows.js': 86,
  'renderer/plugins.js': 30,
  'renderer/printfiles.js': 22,
  'renderer/settings.js': 333,
  'renderer/shell.js': 5,
  'renderer/themes/vivid/screens.js': 2,
  'renderer/tour.js': 3,
  'renderer/views.js': 14,
  'renderer/waiting-list.js': 15,
  'renderer/waste.js': 12,
};

test('the six roles are defined once, in the stylesheet only the desktop loads', () => {
  const scale = read('renderer/css/design-scale.css');
  for (const [role, px] of [['title', 28], ['figure', 20], ['head', 16], ['body', 14], ['meta', 12], ['eyebrow', 11]]) {
    assert.match(scale, new RegExp(`--fs-${role}:\\s*${px}px`), role);
  }
  assert.match(read('renderer/index.html'), /href="css\/design-scale\.css"/);
  assert.doesNotMatch(read('renderer/bedready.html'), /design-scale\.css/, 'Bed Ready keeps its own sizes');
  // Arabic has no capitals: the eyebrow role is 12 there.
  assert.match(scale, /:root:lang\(ar\)\s*\{\s*--fs-eyebrow:\s*12px;?\s*\}/);
});

test('the shared pieces read a role, with the old size kept for Bed Ready', () => {
  const css = read('renderer/styles.css');
  const rule = (sel) => {
    const m = css.match(new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`));
    assert.ok(m, sel);
    return m[1];
  };
  assert.match(rule('.btn'), /font-size:\s*var\(--fs-body, 13\.5px\)/);
  assert.match(rule('.btn.small'), /font-size:\s*var\(--fs-meta, 12px\)/);
  assert.match(rule('table'), /font-size:\s*var\(--fs-body, 13\.5px\)/);
  assert.match(rule('th'), /font-size:\s*var\(--fs-eyebrow, 11\.5px\)/);
  assert.match(rule('.card-head'), /font-size:\s*var\(--fs-head, 13px\)/);
  // The heading drops the small caps on the desktop, over every theme's own heading rule.
  const scale = read('renderer/css/design-scale.css');
  const head = scale.match(/\.card-head,\s*html body\[class\] \.khayt-scroll\.content \.card-head\s*\{([^}]*)\}/);
  assert.ok(head, 'card-head rule in design-scale.css');
  assert.match(head[1], /text-transform:\s*none/);
  assert.match(head[1], /font-weight:\s*600/);
  for (const f of ['renderer/themes/vivid/screens.css', 'renderer/themes/workbench/screens.css', 'renderer/themes/command/shell.css']) {
    assert.match(read(f), /\.card-head\s*\{\s*font-size:\s*var\(--fs-head,/, f);
  }
});

test('the counters tell an off-scale size from a role', () => {
  assert.equal(offScaleCss('a{font-size:13px} b{font-size: 14px} c{font-size: var(--fs-body, 13px)}'), 1);
  assert.equal(offScaleCss('a{font-size:12.5px;font-size:11px;font-size:10px}'), 2);
  assert.equal(inlineSizes('`<b style="font-size:12px">` + "font-size: 13.5px" + {fontSize:1}'), 2);
  // An SVG attribute counts; a chart that reads the role does not.
  assert.equal(inlineSizes('<text font-size="10">a</text><text font-size="${_anFs(\'eyebrow\', 10)}">b</text>'), 1);
});

test('off-scale CSS sizes only go down, file by file', () => {
  const { css } = counts();
  for (const [file, n] of Object.entries(css)) {
    const cap = CSS_CEILING[file];
    assert.ok(cap !== undefined, `${file}: ${n} off-scale font size(s) in a file that had none. Use a role from css/design-scale.css.`);
    assert.ok(n <= cap, `${file}: ${n} off-scale font sizes, ceiling ${cap}. Use a role from css/design-scale.css.`);
  }
  for (const [file, cap] of Object.entries(CSS_CEILING)) {
    const n = css[file] || 0;
    assert.ok(n === cap, `${file}: down to ${n} from ${cap}. Lower its ceiling in test/type-scale.test.js.`);
  }
});

test('inline font sizes only go down, file by file', () => {
  const { inline } = counts();
  for (const [file, n] of Object.entries(inline)) {
    const cap = INLINE_CEILING[file];
    assert.ok(cap !== undefined, `${file}: ${n} inline font size(s) in a file that had none. Use a class that reads a role.`);
    assert.ok(n <= cap, `${file}: ${n} inline font sizes, ceiling ${cap}. Use a class that reads a role.`);
  }
  for (const [file, cap] of Object.entries(INLINE_CEILING)) {
    const n = inline[file] || 0;
    assert.ok(n === cap, `${file}: down to ${n} from ${cap}. Lower its ceiling in test/type-scale.test.js.`);
  }
});
