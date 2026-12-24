'use strict';
/** Nothing leaves the app for ZATCA, live or test, and what the book holds from before stays readable. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Z = require('../lib/zatca-submit.js');
const V = require('./fixtures/zatca-in-use-vectors.json');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('registering, a live certificate and sending all refuse before any request, in both environments', async () => {
  const { registerZatcaCrypto } = require('../lib/zatca-crypto');
  const handlers = {};
  registerZatcaCrypto({ app: { getPath: () => os.tmpdir() }, fs, crypto, ipcMain: { handle: (n, f) => { handlers[n] = f; } }, encryptStoreField: (s) => s, decryptStoreField: (s) => s });
  const real = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = async () => { asked++; return { ok: true, status: 200, json: async () => ({}) }; };
  try {
    for (const environment of ['sandbox', 'production']) {
      for (const [name, body] of [['hub:zatca-compliance', { csrBase64: 'x', otp: '1' }], ['hub:zatca-production-csid', { csid: 'a:b' }], ['hub:zatca-submit', { xmlBase64: 'x', pcsid: 'a:b' }]]) {
        assert.deepEqual(await handlers[name](null, { ...body, environment }), { ok: false, error: 'zatca_sending_off' }, name + ' ' + environment);
      }
    }
  } finally { globalThis.fetch = real; }
  assert.equal(asked, 0);
});

test('every request in lib/zatca-crypto.js stands behind the switch, and the window may not reach ZATCA itself', () => {
  const src = read('lib/zatca-crypto.js');
  const parts = src.split('ipcMain.handle(').slice(1).filter((p) => p.includes('fetch('));
  assert.equal(parts.length, 3);
  for (const p of parts) assert.match(p, /=> \{\n {4}if \(!ZATCA_SENDING\) return OFF;/);
  for (const f of ['main.js', 'renderer/index.html', 'renderer/bedready.html']) assert.doesNotMatch(read(f), /zatca\.gov\.sa|gazt\.gov\.sa/, f);
});

for (const c of V.cases) test('in use: ' + c.name, () => assert.equal(Z.zatcaPhase2InUse(c.settings, c.sending), c.inUse));
test('in use, as this build answers', () => {
  assert.equal(Z.ZATCA_SENDING, V.sendingNow);
  for (const c of V.cases) assert.equal(Z.zatcaPhase2InUse(c.settings), false, c.name);
});

test('the notice: once, only for a shop that had sending on', () => {
  const due = (z2) => Z.zatcaOffNoticeDue({ zatcaPhase2: z2 });
  assert.equal(due({ enabled: true }), true);
  assert.equal(due({ enabled: false, wasEnabled: true }), true);
  assert.equal(due({ enabled: true, offNoticeAt: '2026-12-28T08:00:00Z' }), false);
  assert.equal(due({ enabled: false }), false);
  assert.equal(Z.zatcaOffNoticeDue(null), false);
});

test('the demo book, which the E2E runs and the screenshots open, does not get the notice', async () => {
  const { buildScreenshotDemoStore } = await import('../scripts/screenshot-demo-store.mjs');
  assert.equal(Z.zatcaOffNoticeDue(buildScreenshotDemoStore().settings), false);
});

test('the recorded results stay, newest first', () => {
  const rows = Z.zatcaResults([
    { id: 'A', zatcaSubmission: { status: 'rejected', at: '2026-10-01T00:00:00Z', invoiceNumber: 'INV-1' } }, { id: 'B' }, null,
    { id: 'C', invoiceNumber: 'INV-3', zatcaSubmission: { status: 'error', at: '2026-11-01T00:00:00Z' } }]);
  assert.deepEqual(rows.map((r) => [r.id, r.status, r.invoiceNumber]), [['C', 'error', ''], ['A', 'rejected', 'INV-1']]);
});

test('no screen offers sending, and a new invoice gets the Phase 1 QR', () => {
  assert.match(read('renderer/settings.js'), /if \(!zatcaRules\(\)\.ZATCA_SENDING\) \{ renderZatcaOff\(el\); return; \}/);
  assert.match(read('renderer/logs.js'), /!KhaytZatcaSubmit\.ZATCA_SENDING \|\| !zatcaPhase2Ready\(\)\) return '';/);
  const inv = read('renderer/invoicing.js');
  assert.match(inv, /const z2on = ZatcaSubmit\(\)\.zatcaPhase2InUse\(S\);/);
  assert.match(inv, /if \(z2on\) \{\n\s*\/\/ Phase 2: generate UBL XML/);
  assert.match(inv, /if \(!ZatcaSubmit\(\)\.ZATCA_SENDING \|\| !zatcaPhase2Ready\(\) \|\| z2\.autoSubmit === false\) return;/);
});
