'use strict';
/**
 * Removing a milestone (#3096 Milestones.removal; the Mac's #3129, the phone's the same): a part whose
 * proforma went out warns and names the day, with Cancel the default; any other asks the usual question.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const R = require('../lib/payment-reminder.js');

test('the shared removal vectors (test/fixtures/milestone-vectors.json `removal`)', () => {
  const v = JSON.parse(read('test/fixtures/milestone-vectors.json')).removal;
  assert.ok(v.length >= 4);
  for (const c of v) assert.deepEqual(R.milestoneRemoval(c.milestone), c.expect, c.name);
  assert.equal(R.milestoneRemoval(null), 'allowed');
});

test('the desktop asks before removing, warns with the day, and makes Cancel the default', () => {
  const s = read('renderer/app-exports.js');
  const at = s.indexOf("wrap.querySelectorAll('[data-mi-del]')");
  const block = s.slice(at, at + 1800);
  assert.match(block, /const verdict = KhaytPaymentReminder\.milestoneRemoval\(m\);/);
  assert.match(block, /await confirmModal\(verdict\.warn \? t\('ms\.remove_warn', \{ day \}\) : '', \{\s*title: t\('ms\.remove_q', \{ name \}\), okText: t\('ms\.remove_confirm'\), danger: true, focusCancel: !!verdict\.warn,/);
  assert.ok(block.indexOf('if (!ok) return;') > 0 && block.indexOf('if (!ok) return;') < block.indexOf('order.milestoneInvoices.splice'), 'removed only after a yes');
  const shell = read('renderer/shell.js');
  assert.match(shell, /function confirmModal\(message, \{ okText, cancelText, danger = false, title, focusCancel = false, dismissValue = false \} = \{\}\)/);
  assert.match(shell, /if \(focusCancel\) \{ try \{ overlay\.querySelector\('\[data-act="cancel"\]'\)\.focus\(\); \}/);
});

test('the phone\'s words, in all nine languages', () => {
  for (const l of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const g = {}; new Function('globalThis', 'window', read(`renderer/locales/${l}.js`))(g, g);
    const L = g.KhaytLocales[l];
    assert.ok(L['ms.remove_q'] && L['ms.remove_q'].includes('{name}'), `${l} q`);
    assert.ok(L['ms.remove_warn'] && L['ms.remove_warn'].includes('{day}'), `${l} warn`);
    assert.ok(L['ms.remove_confirm'], `${l} confirm`);
  }
});
