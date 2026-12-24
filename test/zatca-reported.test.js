'use strict';
// Invoices already reported in another currency are listed for the shop, never changed (Dev Hub, Dec 24).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Z = require('../lib/zatca-qr.js');
const A = require('../lib/attention.js');
const V = require('./fixtures/zatca-reported-vectors.json');
for (const v of V.cases) {
  test(v.why, () => {
    const before = JSON.stringify(v.order);
    assert.deepEqual(Z.reportedForeign(v.order, V.settings, V.clients, v.log), v.want);
    assert.equal(JSON.stringify(v.order), before, 'only read');
  });
}
test('checked once, and then not listed again; the submission stays as it was', () => {
  const o = JSON.parse(JSON.stringify(V.cases[0].order));
  const sub = JSON.stringify(o.zatcaSubmission);
  assert.equal(Z.reviewReported(o, '2026-12-24T10:00:00Z').ok, true);
  assert.equal(Z.reportedForeign(o, V.settings, V.clients), null);
  assert.equal(JSON.stringify(o.zatcaSubmission), sub);
  assert.equal(Z.reviewReported(o, 'later').repeat, true);
});
test('it is an attention item, on both renders of the bar and in Today', () => {
  const { items } = A.selectAttention({ machines: [], orders: [], statusCache: {}, now: Date.now(), zatcaForeign: [{ order: { id: 'J', project: 'Vase' }, currency: 'USD' }] });
  assert.deepEqual(items, [{ severity: 'warn', kind: 'zatca_currency', id: 'J', name: 'Vase', currency: 'USD' }]);
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.equal((read('renderer/dashboard.js').match(/zatcaForeign: zatcaForeignOf\(/g) || []).length, 2);
  for (const f of ['renderer/dashboard.js', 'renderer/job-page.js']) assert.match(read(f), /zatcaPhase2 \|\| \{\}\)\.submissions\b/, 'the log the submitter writes (lib/zatca-submit.js)');
  assert.match(read('renderer/themes/workbench/screens.js'), /a\.kind === 'zatca_currency'/);
});
