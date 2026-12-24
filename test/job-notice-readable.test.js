'use strict';
/**
 * The job page's red notices are readable, and its header has no loose "·".
 * --danger on the late fill reached 3:1; the palette's own late ink is the red for text there.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const css = read('renderer/styles.css');

/** A token as light or dark sets it: every block with that selector, the last one wins. */
function tokens(dark) {
  const out = {};
  for (const [, sel, body] of css.matchAll(/^(:root|(?:html)?\[data-theme="(?:light|dark)"\])\s*\{([^}]*)\}/gm)) {
    if (sel !== ':root' && sel.includes('dark') !== dark) continue;
    for (const [, k, v] of body.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6})\b/gi)) out[k] = v;
  }
  return out;
}
const lum = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
  .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('a notice: red title and plain sentence, each 4.5:1 or better on its fill, light and dark', () => {
  const box = css.match(/\n\.jp-pav \{([^}]*)\}/)[1];
  const title = css.match(/\n\.jp-pav b \{([^}]*)\}/)[1];
  assert.match(box, /background: var\(--st-late-bg/);
  assert.match(box, /color: var\(--text\)/);
  assert.match(title, /color: var\(--st-late-ink/);
  for (const dark of [false, true]) {
    const k = tokens(dark);
    for (const ink of ['--st-late-ink', '--text']) {
      const r = ratio(k[ink], k['--st-late-bg']);
      assert.ok(r >= 4.5, `${ink} ${k[ink]} on ${k['--st-late-bg']}, ${dark ? 'dark' : 'light'}: ${r.toFixed(2)}`);
    }
  }
});

test('no rule writes --danger on the late fill', () => {
  const files = ['renderer/styles.css', ...fs.readdirSync(path.join(ROOT, 'renderer/css')).filter((f) => f.endsWith('.css')).map((f) => `renderer/css/${f}`)];
  const bad = [];
  for (const f of files) for (const [rule] of read(f).matchAll(/[^{}]*\{[^{}]*\}/g)) {
    if (/background: var\(--st-late-bg/.test(rule) && /[;{\s]color: var\(--danger/.test(rule)) bad.push(`${f}: ${rule.trim().slice(0, 60)}`);
  }
  assert.deepEqual(bad, []);
});

test('the header puts "·" only between two things that are there', () => {
  const line = (job, operators) => {
    const w = new JSDOM('<!doctype html><body><main id="mainContent"></main></body>', { runScripts: 'outside-only', url: 'https://khayt.local/' }).window;
    for (const f of ['lib/html-tag.js', 'lib/tax.js', 'lib/currencies.js', 'lib/order-status.js', 'lib/payment-terms.js', 'lib/order-money.js',
      'lib/order-payment.js', 'lib/receivables.js', 'lib/order-edit.js', 'lib/order-next-step.js']) w.eval(read(f));
    w.eval(`var settings = { currency: 'SAR' }, clients = [{ id: 'c1', nameEn: 'Noura' }], machines = [], operators = ${JSON.stringify(operators)},
      printLog = [${JSON.stringify({ id: 'J', status: 'pending', date: '2026-12-24', price: 10, parts: [], statusHistory: [], ...job })}];`);
    Object.assign(w, { t: (k) => k, localeTag: () => 'en', localName: (c) => c.nameEn, jobRef: (o) => o.id, localDateStr: () => '2026-12-24',
      fmtMoneyMinor: String, fmtMoney: String, shownMaterial: require('../lib/invoice-document.js').shownMaterial, escapeHtml: String, toast() {}, saveAll() {}, isoToLocalInput: () => '', operatorCan: () => true });
    w.eval(read('renderer/job-page.js'));
    w.openJobPage('J');
    const el = w.document.querySelector('.jp-head-text > .jp-sub');
    for (const s of el.querySelectorAll('select')) s.remove();
    const said = el.textContent.trim();
    w.close();
    return said;
  };
  const op = [{ id: 'P1', name: 'Sami' }];
  assert.equal(line({ clientId: 'c1' }, []), 'Noura');
  assert.equal(line({ clientId: 'c1' }, op), 'Noura · jp.operator');
  assert.equal(line({}, op), 'jp.operator');
  assert.equal(line({}, []), '');
  assert.equal(line({ clientId: 'c1', material: 'PLA' }, []), 'Noura · PLA');
});
