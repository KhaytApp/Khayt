'use strict';
/**
 * A job in QC is failed (Scrap or Reprint, or back to Pending when QC is off), never set straight
 * to cancelled. One rule in lib/order-status.js gate (`qc_fail_not_cancel`), held here to
 * test/fixtures/qc-no-cancel-vectors.json, which the Mac's KhaytEngine.moveJob is held to as well
 * (QcNoCancelTests). Also: the LAN PATCH cannot do it, the desktop's refused-delete flow points a QC
 * job at Fail QC instead of offering Cancel, and the Scrap ending still never asks for this move.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const S = require('../lib/order-status.js');
const R = require('../lib/lan-rest.js');
const Reprint = require('../lib/reprint.js');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'qc-no-cancel-vectors.json'), 'utf8'));

function jobOf(c) {
  const o = { id: 'J-1', project: 'Bracket', status: c.from, price: 100, parts: [] };
  if (c.scrapped) o.scrapped = true;
  if (c.invoiced) { o.invoiceNum = 'INV-0007'; o.payments = [{ amount: 100, at: '2026-12-01' }]; }
  return o;
}

test('the vectors refuse QC → cancelled and nothing else', () => {
  assert.ok(V.cases.some((c) => !c.ok) && V.cases.some((c) => c.ok));
  for (const c of V.cases) assert.equal(c.ok, !(c.from === 'qc' && c.to === 'cancelled'), c.name);
});

for (const c of V.cases) {
  test(`gate: ${c.name}`, () => {
    const o = jobOf(c);
    const g = S.gate(o, c.to, { orders: [o], settings: {} });
    assert.equal(g.ok, c.ok);
    if (!c.ok) assert.deepEqual(g.block, { code: c.code, params: {} });
    else assert.notEqual(g.block && g.block.code, 'qc_fail_not_cancel');
  });
}

test('refused whatever the shop\'s settings: QC on or off, production paused, WIP limits', () => {
  const o = jobOf({ from: 'qc' });
  for (const settings of [{}, { qcEnabled: false }, { qcEnabled: true }, { productionPaused: true },
    { wipLimits: { cancelled: 0 }, wipEnforceHardLimit: true }]) {
    const g = S.gate(o, 'cancelled', { orders: [o], settings });
    assert.equal(g.ok, false);
    assert.equal(g.block.code, 'qc_fail_not_cancel');
  }
});

test('the Scrap ending keeps the job in QC and never asks for cancelled', () => {
  const o = jobOf({ from: 'qc' });
  Reprint.markScrapped(o, '2026-12-16T10:00:00.000Z');
  assert.equal(o.status, 'qc');
  assert.equal(o.scrapped, true);
  assert.ok(!o.statusHistory.some((h) => h.status === 'cancelled'));
});

test('a LAN PATCH cannot cancel a job in QC, and the book is untouched', () => {
  const book = { printLog: [jobOf({ from: 'qc' }), jobOf({ from: 'pending' })], settings: {} };
  book.printLog[1].id = 'J-2';
  const before = JSON.stringify(book);
  const out = R.orderPatch(book, 'J-1', { status: 'cancelled' });
  assert.ok(out.status >= 400 && out.status < 500, `refused, got ${out.status}`);
  assert.ok(!out.store && !out.write, 'nothing to write');
  assert.equal(JSON.stringify(book), before);
});

const flows = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'order-flows.js'), 'utf8');

test('desktop: a QC job whose delete is refused is pointed at Fail QC, not offered Cancel', () => {
  const start = flows.indexOf('async function deleteLog(id)');
  const body = flows.slice(start, flows.indexOf('\n}\n', start));
  const qc = body.indexOf("order.status === 'qc'");
  const cancel = body.indexOf("updateStatus(id, 'cancelled')");
  assert.ok(qc > 0 && cancel > 0 && qc < cancel, 'the QC check comes before the Cancel offer');
  assert.match(body.slice(qc, cancel), /t\('oe\.qc_no_cancel', \{ id \}\)[\s\S]*?return;/);
});

test('desktop: the gate\'s refusal is worded, with the job\'s id', () => {
  assert.match(flows, /b\.code === 'qc_fail_not_cancel'\) \{\n\s*toast\(t\('oe\.qc_no_cancel'/);
  assert.match(flows, /reportStatusGate\(decision, order\);/);
});

test('the words exist in all nine languages and name each language\'s Fail QC button', () => {
  const dir = path.join(__dirname, '..', 'renderer', 'locales');
  for (const f of fs.readdirSync(dir).filter((x) => /^[a-zA-Z-]+\.js$/.test(x))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const said = src.match(/"oe\.qc_no_cancel": ("(?:[^"\\]|\\.)*")/);
    const button = src.match(/"ord\.qc_fail": ("(?:[^"\\]|\\.)*")/);
    assert.ok(said && button, f);
    const text = JSON.parse(said[1]);
    assert.ok(text.includes('{id}'), f);
    assert.ok(text.includes(JSON.parse(button[1])), `${f} names its own Fail QC button`);
  }
});
