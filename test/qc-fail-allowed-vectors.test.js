'use strict';
/**
 * May this job fail QC? test/fixtures/qc-fail-allowed-vectors.json, held to
 * the DESKTOP's own QC-fail entry point: renderer/order-flows.js
 * `qcFailOrder`, run as it is written, in a sandbox. The desktop allows the
 * failure when it opens its QC-fail form. The Mac and the iPhone's side of the
 * same file is KhaytCore `QcFailureBook.check` (QcFailureBookRecordTests).
 *
 * TODAY THE DESKTOP DOES NOT REFUSE a job that is not in QC: `qcFailOrder`
 * opens the form for any job, and only its buttons keep it to QC jobs. Those
 * cases are marked `todo` (they run, and say so, but do not fail the suite)
 * until the Electron fix lands; then the `todo` comes off.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'qc-fail-allowed-vectors.json'), 'utf8'));
const SRC = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'order-flows.js'), 'utf8');

/** `function qcFailOrder(orderId) { ... }`, cut out of the file by its braces. */
function qcFailOrderSource() {
  const start = SRC.indexOf('function qcFailOrder(orderId) {');
  assert.ok(start >= 0, 'qcFailOrder not found in renderer/order-flows.js');
  let depth = 0;
  for (let k = SRC.indexOf('{', start); k < SRC.length; k++) {
    if (SRC[k] === '{') depth++;
    else if (SRC[k] === '}' && --depth === 0) return SRC.slice(start, k + 1);
  }
  throw new Error('unbalanced');
}

/** Did the desktop offer to fail this job? (It opened its QC-fail form.) */
function desktopOffers(order) {
  let opened = 0;
  const ctx = {
    printLog: [JSON.parse(JSON.stringify(order))],
    settings: { qc: { enabled: true } },
    openFormModal: () => { opened++; },
    t: (k) => k, escapeHtml: (s) => String(s), measuredWasteFor: () => null,
    qcInspectorFieldHtml: () => '', focusUnlessMoved: () => {}, num: Number,
    KhaytQcFailure: require('../lib/qc-failure.js'), toast: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(qcFailOrderSource() + '\nqcFailOrder(' + JSON.stringify(order.id) + ');', ctx);
  return opened > 0;
}

test('the vectors: in QC yes; scrapped, every other stage and no status, no', () => {
  assert.ok(V.cases.length >= 12);
  assert.deepEqual(V.cases.filter((c) => c.allowed).map((c) => c.order.status), ['qc', 'qc']);
  for (const c of V.cases.filter((x) => !x.allowed)) assert.ok(['scrapped', 'not_in_qc'].includes(c.refusal), c.name);
});

for (const c of V.cases) {
  const opts = c.allowed ? {} : { todo: 'Electron fix: qcFailOrder does not refuse a job that is not in QC (Dev Hub, Dec 16)' };
  test(`desktop: ${c.name}`, opts, () => {
    assert.equal(desktopOffers(c.order), c.allowed);
  });
}
