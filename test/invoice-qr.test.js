'use strict';
/**
 * The tax QR of an invoice, as issued. A job without a currency of its own, for a customer billed in
 * dinars, put 10 dinars into the QR as 10 riyals, and the electronic invoice was reported the same way.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('../lib/tax.js'); require('../lib/business-scope.js'); require('../lib/order-money.js');
const Q = require('../lib/zatca-qr.js');
const N = require('../lib/order-new.js');
const R = require('../lib/invoice-reversal.js');
const V = require('./fixtures/invoice-qr-vectors.json');
const copy = (v) => JSON.parse(JSON.stringify(v));
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function tags(b64) {
  const b = Buffer.from(b64, 'base64'); const out = {};
  for (let i = 0; i < b.length;) { out[b[i]] = b.subarray(i + 2, i + 2 + b[i + 1]).toString('utf8'); i += 2 + b[i + 1]; }
  return out;
}

for (const v of V.cases) {
  test('invoice QR: ' + v.name, () => {
    const o = copy(v.job);
    const settings = Object.assign(copy(V.settings), 'vat' in v ? { vat: v.vat } : {});
    const ctx = { settings, clients: copy(V.clients), sellerName: V.sellerName, timestamp: V.timestamp, total: v.total, vatAmount: v.vatAmount };
    const r = Q.invoiceQr(o, ctx);
    assert.deepEqual(o, copy(v.job), 'the host writes it, never the rule');
    if (v.want.refused) { assert.equal(r.ok, false); assert.deepEqual(r.missing, v.want.refused); assert.equal(r.text, ''); }
    else {
      assert.equal(r.ok, true); assert.deepEqual(r.missing, []);
      if (v.want.text) assert.equal(r.text, v.want.text);
      else assert.deepEqual([tags(r.text)[1], tags(r.text)[2], tags(r.text)[4], tags(r.text)[5]], [V.sellerName, settings.vat, v.want.total, v.want.vatAmount]);
    }
    if (!v.want.keep) { assert.equal(r.keep, null); return; }
    const { text, refused, ...made } = r.keep;
    assert.deepEqual(made, v.want.keep);
    assert.deepEqual(v.want.refused ? refused : text, v.want.refused || r.text);
    // Written on the job, a QR's reprint is the same paper, whatever the rate or the customer is by then.
    // A refusal says the same while nothing changed (with a rate it is judged again: its own vector).
    o.invoiceQr = copy(r.keep); if (r.ok) o.fxRate = 99;
    const again = Q.invoiceQr(o, Object.assign({}, ctx, { sellerName: 'Another name' }));
    assert.deepEqual([again.ok, again.text, again.missing, again.keep], [r.ok, r.text, r.missing, null]);
  });
}

for (const v of V.phase2) {
  test('a signed invoice: ' + v.name, () => assert.equal(Q.phase2Currency(copy(v.job), V.settings, V.clients).ok, v.ok));
}
for (const v of V.issue) {
  test('issued in: ' + v.name, () => {
    const o = N.stampIssued(copy(v.job), copy(V.settings), copy(V.clients), { newlyIssued: true });
    assert.equal(o.invoiceTax.currency || null, v.currency);
    assert.equal(o.currency, v.job.currency, 'the job\'s own currency is not written');
    const old = N.stampIssued(copy(v.job), copy(V.settings), copy(V.clients));
    assert.equal(old.invoiceTax.currency, undefined, 'an invoice already issued gets no mark');
  });
}
for (const v of V.creditNotes) {
  test('credit note QR: ' + v.name, () => {
    const r = R.creditNoteQr(copy(v.job), copy(v.note), { settings: V.settings, sellerName: V.sellerName, vatNumber: V.settings.vat, figures: { total: v.total, vat: v.vat } });
    if (v.want.refused) assert.deepEqual([r.ok, r.missing], [false, v.want.refused]);
    else assert.deepEqual([r.ok, r.fields.total, r.fields.vatAmount], [true, v.want.total, v.want.vatAmount]);
  });
}
test('the QR has the form of ZATCA\'s own example: 1000.00 and 150.00, no separators', () => {
  // Detailed Technical Guideline, 6.5 (page 68), its sample "Bobs Records".
  const sample = 'AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA==';
  const r = Q.invoiceQr({ id: 'J', invoiceNumber: 'I1' }, { settings: { currency: 'SAR', vat: '310122393500003' }, clients: [], sellerName: 'Bobs Records', timestamp: '2022-04-25T15:30:00Z', total: 1000, vatAmount: 150 });
  assert.equal(r.text, sample);
});

test('the desktop draws and reports by the shared rule', () => {
  const src = read('renderer/invoicing.js');
  assert.match(src, /ZatcaQr\(\)\.invoiceQr\(order, \{ settings: S, clients: book,/);
  assert.match(src, /tlvB64 = ready\.text;/);
  assert.doesNotMatch(src, /total: fmtMoney\(qrMoney/, 'a grouped figure ("1,150.00") is no number to a scanner');
  const at = src.indexOf('async function submitOrderToZatca');
  const body = src.slice(at, src.indexOf('\n}\n', at));
  assert.ok(body.indexOf('phase2Currency(order, settings,') > 0 && body.indexOf('phase2Currency') < body.indexOf('prepareZatcaPhase2Payload'), 'checked before anything is signed or sent');
  const cn = src.slice(src.indexOf('async function renderCreditNotePaper'));
  assert.match(cn.slice(0, 2600), /settings: S, clients: typeof clients/);
});
