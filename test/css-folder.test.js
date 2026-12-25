'use strict';
/**
 * New CSS goes in renderer/css/<feature>.css, not at the end of renderer/styles.css (Dev Hub, Dec 4).
 *
 * Every PR appended its rules to the end of styles.css, so any two PRs in the merge queue collided
 * there and one was dropped as CONFLICTING — most of that day's drops. A .gitattributes union merge
 * would not help: GitHub's mergeability and the merge queue ignore custom merge drivers, and union
 * can silently duplicate or interleave rules. So feature CSS lives in a file of its own, linked from
 * an alphabetical block right after styles.css (the same place in the cascade). See
 * renderer/css/README.md.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const R = path.join(__dirname, '..', 'renderer');
const read = (f) => fs.readFileSync(path.join(R, f), 'utf8');

// The most lines styles.css may have. 6475 on Dec 4, plus +92 from the seven PRs already in the
// queue that append to it (#2809, #2948, #2950, #2951, #2955, #2963, #2980), plus a little room for
// a fix to an existing rule. LOWER this as they land; never raise it for new CSS: give it its own file.
const STYLES_CEILING = 6590;

function featuresBlock(html) {
  const lines = html.split('\n');
  const start = lines.findIndex((l) => l.includes('<!-- features css:'));
  const end = lines.findIndex((l) => l.includes('<!-- /features css -->'));
  const styles = lines.findIndex((l) => /<link rel="stylesheet" href="styles\.css"/.test(l));
  const links = start >= 0 && end > start ? lines.slice(start + 1, end).map((l) => (/href="css\/([^"]+)"/.exec(l) || [])[1]).filter(Boolean) : null;
  return { start, end, styles, links };
}

test('styles.css stops growing: new rules go in renderer/css/<feature>.css', () => {
  const n = read('styles.css').split('\n').length;
  assert.ok(n <= STYLES_CEILING,
    `renderer/styles.css has ${n} lines, over its ceiling of ${STYLES_CEILING}. Put new CSS in its own file, ` +
    'renderer/css/<feature>.css, linked from the "features css" block in renderer/index.html (see renderer/css/README.md).');
});

test('every renderer/css file is linked from index.html, and each block is sorted and right after styles.css', () => {
  const files = fs.readdirSync(path.join(R, 'css')).filter((f) => f.endsWith('.css')).sort();
  for (const page of ['index.html', 'bedready.html']) {
    const b = featuresBlock(read(page));
    assert.ok(b.links, `${page}: the features css block is there`);
    assert.equal(b.start, b.styles + 1, `${page}: the block sits right after styles.css (the same place in the cascade)`);
    assert.deepEqual(b.links, [...b.links].sort(), `${page}: links in alphabetical order, so two PRs rarely touch the same line`);
    for (const l of b.links) assert.ok(files.includes(l), `${page} links css/${l}, which does not exist`);
  }
  const main = featuresBlock(read('index.html')).links;
  const onlyBedReady = ['pipeline-demand.css'];   // its Inventory page kept the demand panel; Khayt's says it in a column
  const beta = featuresBlock(read('bedready.html')).links;
  for (const f of files) assert.ok((onlyBedReady.includes(f) ? beta : main).includes(f), `renderer/css/${f} is not linked from its page`);
  for (const f of files) assert.match(f, /^[a-z0-9]+(-[a-z0-9]+)*\.css$/, `renderer/css/${f}: lower-case, hyphens`);
});

test('the folder is shipped by both builds', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.ok(pkg.build.files.includes('renderer/**/*'));
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron-builder.bedready.js'), 'utf8'), /'renderer\/\*\*\/\*'/);
});
