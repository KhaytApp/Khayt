'use strict';
/**
 * Counts for the C2 type-scale ratchet (test/type-scale.test.js).
 *
 * - CSS: a `font-size: Npx` written as a bare number that is not one of the six roles
 *   (28 20 16 14 12 11, css/design-scale.css). `var(--fs-body, 13px)` does not count: the 13 is
 *   Bed Ready's fallback, and the desktop reads the role.
 * - Markup and JS: every `font-size: Npx` (or `font-size:N`), and every SVG `font-size="N"`, on the scale or not.
 *   Inline sizes are what keeps a screen off the scale, so each one is a step still to take.
 *
 * Bed Ready has its own design (renderer/bedready*, renderer/bedready/), so it is not counted.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const ON_SCALE = new Set(['28', '20', '16', '14', '12', '11']);

const isBedReady = (rel) => /^renderer\/bedready([-./]|$)/.test(rel);

function walk(dir, out) {
  for (const ent of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${ent.name}`;
    if (ent.isDirectory()) {
      if (ent.name === 'node_modules' || ent.name === 'locales' || ent.name === 'vendor') continue;
      walk(rel, out);
    } else out.push(rel);
  }
  return out;
}

function offScaleCss(src) {
  let n = 0;
  // A bare size: not the fallback inside var(--fs-…, Npx).
  for (const m of src.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
    if (!ON_SCALE.has(m[1])) n++;
  }
  return n;
}

function inlineSizes(src) {
  // A CSS declaration (`font-size: 12px`) or an SVG attribute (`font-size="10"`); a chart reads the role
  // with getComputedStyle instead (renderer/analytics.js _anFs), which this does not count.
  return (src.match(/font-size(?::\s*['"]?|=['"])\d+(?:\.\d+)?(?:px)?\b/g) || []).length;
}

function counts() {
  const files = walk('renderer', []).filter((f) => !isBedReady(f));
  const css = {};
  const inline = {};
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    if (rel.endsWith('.css')) {
      const n = offScaleCss(src);
      if (n) css[rel] = n;
    } else if (rel.endsWith('.js') || rel.endsWith('.html')) {
      const n = inlineSizes(src);
      if (n) inline[rel] = n;
    }
  }
  return { css, inline };
}

module.exports = { counts, offScaleCss, inlineSizes, ON_SCALE };
