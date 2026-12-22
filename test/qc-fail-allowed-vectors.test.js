'use strict';
/**
 * May this job fail QC? test/fixtures/qc-fail-allowed-vectors.json, held to
 * the DESKTOP's own QC-fail entry point: renderer/order-flows.js
 * `qcFailOrder`, run as it is written, in a sandbox. The desktop allows the
 * failure when it opens its QC-fail form, and refuses it again on SAVE when the
 * job changed while the form was open. The rule both ask is lib/qc-failure.js
 * `check`; the Mac and the iPhone's side of the same file is KhaytCore
 * `QcFailureBook.check` (QcFailureBookRecordTests).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const V = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'qc-fail-allowed-vectors.json'), 'utf8'));
const SRC = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'order-flows.js'), 'utf8');
const QcFailure = require('../lib/qc-failure.js');
const OrderStatus = require('../lib/order-status.js');

/** `function <name>(...) { ... }`, cut out of the file by its braces. */
function fnSource(head) {
  const start = SRC.indexOf(head);
  assert.ok(start >= 0, head + ' not found in renderer/order-flows.js');
  let depth = 0;
  for (let k = SRC.indexOf('{', start); k < SRC.length; k++) {
    if (SRC[k] === '{') depth++;
    else if (SRC[k] === '}' && --depth === 0) return SRC.slice(start, k + 1);
  }
  throw new Error('unbalanced');
}

/**
 * The desktop's QC-fail, in a sandbox: `orders` is the book, `qc` the QC
 * settings. → { form (the options it opened, or null), recorded (failures
 * written), toasts, ctx }.
 */
function desktop(orders, id, { qc = { enabled: true }, wip = null } = {}) {
  const seen = { form: null, recorded: [], toasts: [], gateReports: [], effects: [] };
  const book = orders.map((o) => JSON.parse(JSON.stringify(o)));
  const ctx = {
    printLog: book,
    settings: { qc, ...(wip ? { wipLimits: wip.limits, wipEnforceHardLimit: wip.hard } : {}) },
    inventory: [],
    openFormModal: (opts) => { seen.form = opts; },
    t: (k) => k, escapeHtml: (s) => String(s), measuredWasteFor: () => null,
    qcInspectorFieldHtml: () => '', focusUnlessMoved: () => {}, num: (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d),
    KhaytQcFailure: QcFailure,
    toast: (text) => { seen.toasts.push(text); },
    recordQcFailure: (order, failure) => { seen.recorded.push({ id: order.id, failure }); order.qcStatus = 'fail'; },
    fireQcWebhook: () => {},
    StatusRules: () => OrderStatus,
    reportStatusGate: (d) => { seen.gateReports.push(d); },
    showStatusNotices: () => {},
    runStatusEffects: (order, effects, opts) => { seen.effects.push({ id: order.id, effects: effects.map((e) => e.type), opts }); },
    _consumables: () => [],
    ReprintRules: () => require('../lib/reprint.js'),
    saveAll: () => {}, renderKanban: () => {}, renderLogs: () => {}, renderAnalytics: () => {},
    promptScrapOrReprint: () => {}, setTimeout: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(fnSource('function qcFailRefusalKey(refusal) {') + '\n'
    + fnSource('function qcSeverityPicked(value) {') + '\n'
    + fnSource('function qcFailOrder(orderId) {') + '\nqcFailOrder(' + JSON.stringify(id) + ');', ctx);
  return { ...seen, book };
}

/** A filled-in form, for onSave. */
function modal(severity = 'major') {
  const fields = { '#qcFailType': { value: 'warping' }, '#qcFailSeverity': { value: severity, focused: false, focus() { this.focused = true; } }, '#qcFailReason': { value: 'lifted' }, '#qcFailWeight': { value: '12' }, '#qcInspector': null };
  return { querySelector: (sel) => fields[sel] };
}

test('the vectors: in QC yes; scrapped, every other stage and no status, no', () => {
  assert.ok(V.cases.length >= 12);
  for (const c of V.cases.filter((x) => x.allowed)) assert.equal(c.order.status, 'qc', c.name);
  for (const c of V.cases.filter((x) => !x.allowed)) assert.ok(['scrapped', 'not_in_qc', 'already_failed'].includes(c.refusal), c.name);
  for (const r of ['already_failed', 'scrapped', 'not_in_qc']) assert.ok(V.cases.some((c) => c.refusal === r), r);
  assert.ok(V.cases.some((c) => c.allowed && c.order.qcStatus === 'fail' && Array.isArray(c.order.statusHistory)),
    'a failure from an earlier round, back in QC, is pinned as allowed');
  assert.ok(V.cases.some((c) => c.allowed && c.order.qcStatus === 'fail' && !c.order.statusHistory),
    'a failed job with no history entry for entering QC is pinned (allowed)');
});

for (const c of V.cases) {
  test(`lib/qc-failure.js check: ${c.name}`, () => {
    const got = QcFailure.check(c.order);
    assert.equal(got.allowed, c.allowed);
    if (!c.allowed) assert.equal(got.refusal, c.refusal);
  });
  test(`desktop: ${c.name}`, () => {
    const out = desktop([c.order], c.order.id);
    assert.equal(out.form !== null, c.allowed);
    const said = c.refusal === 'already_failed' ? 'qc.fail_already_failed' : 'qc.fail_not_allowed';
    if (!c.allowed) assert.deepEqual(out.toasts, [said], 'refused without its own words');
  });
}

test('save: a job that left QC while the form was open is refused, and nothing is written', () => {
  for (const change of [(o) => { o.status = 'printing'; }, (o) => { o.scrapped = true; }]) {
    const out = desktop([{ id: 'J-1', status: 'qc' }], 'J-1');
    assert.ok(out.form, 'the form opened for a job in QC');
    change(out.book[0]);
    out.toasts.length = 0;
    assert.equal(out.form.onSave(modal()), true, 'the form closes');
    assert.deepEqual(out.recorded, [], 'a failure was recorded anyway');
    assert.deepEqual(out.toasts, ['qc.fail_not_allowed']);
  }
});

test('save: a job failed at this inspection while the form was open (another device) is told so, and nothing is written', () => {
  const out = desktop([{ id: 'J-1', status: 'qc', statusHistory: [{ status: 'qc', at: '2026-12-15T09:00:00.000Z' }] }], 'J-1');
  assert.ok(out.form, 'the form opened for a job in QC');
  Object.assign(out.book[0], { qcStatus: 'fail', qcFailedAt: '2026-12-15T10:00:00.000Z' });
  out.toasts.length = 0;
  assert.equal(out.form.onSave(modal()), true, 'the form closes');
  assert.deepEqual(out.recorded, [], 'a second failure was recorded: a second waste row');
  assert.deepEqual(out.toasts, ['qc.fail_already_failed']);
});

test('save: a job that is gone from the book is refused', () => {
  const out = desktop([{ id: 'J-1', status: 'qc' }], 'J-1');
  out.book.length = 0;
  assert.equal(out.form.onSave(modal()), true);
  assert.deepEqual(out.recorded, []);
});

test('save: the book\'s CURRENT copy is the one failed (a reload replaced the object)', () => {
  const out = desktop([{ id: 'J-1', status: 'qc' }], 'J-1', { qc: { enabled: true } });
  const fresh = JSON.parse(JSON.stringify(out.book[0]));
  out.book[0] = fresh;
  assert.equal(out.form.onSave(modal()), true);
  assert.equal(out.recorded.length, 1);
  assert.equal(fresh.scrapped, true, 'the copy in the book was not the one scrapped');
});

test('QC off: the failed job goes back to Pending by the normal status move', () => {
  const out = desktop([{ id: 'J-1', status: 'qc', statusHistory: [] }], 'J-1', { qc: { enabled: false } });
  assert.equal(out.form.onSave(modal()), true);
  const job = out.book[0];
  assert.equal(out.recorded.length, 1);
  assert.equal(job.status, 'pending');
  const last = job.statusHistory[job.statusHistory.length - 1];
  assert.equal(last.status, 'pending');
  assert.equal(last.note, 'QC failed');
  assert.equal(out.effects.length, 1, 'the move\'s effects did not run');
  assert.ok(out.effects[0].effects.includes('save'), 'the move did not save');
  assert.ok(out.effects[0].effects.includes('activity_log'), 'the move wrote no activity');
  assert.equal(out.effects[0].opts.undo, undefined, 'an Undo of the move alone would leave the failure behind');
  assert.equal(out.effects[0].opts.toastText, 'ord.qc_failed_requeue');
});

test('QC off: a move the status rules refuse (a hard WIP limit) records nothing and keeps the form', () => {
  const others = [1, 2].map((n) => ({ id: 'P-' + n, status: 'pending' }));
  const out = desktop([{ id: 'J-1', status: 'qc' }, ...others], 'J-1', { qc: { enabled: false }, wip: { limits: { pending: 2 }, hard: true } });
  assert.equal(out.form.onSave(modal()), false, 'the form closed on a refused move');
  assert.deepEqual(out.recorded, [], 'the failure was written before the move was refused');
  assert.equal(out.book[0].status, 'qc');
  assert.equal(out.gateReports.length, 1);
  assert.equal(out.gateReports[0].block.code, 'wip_blocked');
});

test('the QC-off path no longer writes the status by hand', () => {
  const body = fnSource('function qcFailOrder(orderId) {');
  assert.doesNotMatch(body, /order\.status\s*=\s*'pending'/);
  assert.match(body, /StatusRules\(\)\.gate\(order, 'pending'/);
  assert.match(body, /StatusRules\(\)\.apply\(order, 'pending'/);
});

/* SEVERITY STARTS UNPICKED, the same on every app (Fable on #3433): the form
 * opened on "major", so a failure nobody graded was filed as major. */
test('severity: the form opens on an empty choice, and offers the rule\'s severities after it', () => {
  const out = desktop([{ id: 'J-1', status: 'qc' }], 'J-1');
  const html = out.form.bodyHtml;
  const select = html.slice(html.indexOf('<select id="qcFailSeverity"'), html.indexOf('</select>', html.indexOf('<select id="qcFailSeverity"')));
  const options = [...select.matchAll(/<option value="([^"]*)"( selected)?>/g)].map((m) => ({ value: m[1], selected: !!m[2] }));
  assert.deepEqual(options.map((o) => o.value), ['', ...QcFailure.SEVERITIES]);
  assert.deepEqual(options.filter((o) => o.selected).map((o) => o.value), [''], 'something other than the empty choice starts selected');
  assert.ok(select.includes('qc.sev_choose'), 'the empty choice has no words');
});

test('severity: Fail QC is disabled until one is picked, and again if it is cleared', () => {
  const out = desktop([{ id: 'J-1', status: 'qc' }], 'J-1');
  const listeners = {};
  const sev = { value: '', addEventListener: (ev, fn) => { listeners[ev] = fn; } };
  const save = { disabled: false };
  out.form.onMount({ querySelector: (sel) => ({ '#qcFailSeverity': sev, '.modal-save': save, '#qcFailType': {} })[sel] });
  assert.equal(save.disabled, true, 'Fail QC was enabled with no severity');
  for (const [value, disabled] of [['minor', false], ['', true], ['major', false], ['catastrophic', true]]) {
    sev.value = value;
    listeners.change();
    assert.equal(save.disabled, disabled, `after picking "${value}"`);
  }
});

test('severity: a save with none picked (Enter in a field) records nothing and keeps the form', () => {
  const out = desktop([{ id: 'J-1', status: 'qc' }], 'J-1');
  const form = modal('');
  assert.equal(out.form.onSave(form), false, 'the form closed');
  assert.deepEqual(out.recorded, [], 'a failure was recorded with no severity');
  assert.equal(form.querySelector('#qcFailSeverity').focused, true, 'the severity was not brought forward');
});

test('severity: the one picked is the one recorded', () => {
  const out = desktop([{ id: 'J-1', status: 'qc' }], 'J-1');
  assert.equal(out.form.onSave(modal('minor')), true);
  assert.equal(out.recorded.length, 1);
  assert.equal(out.recorded[0].failure.severity, 'minor');
  assert.ok(!fnSource('function qcFailOrder(orderId) {').includes("|| 'major'"), 'the form still falls back to major');
});
