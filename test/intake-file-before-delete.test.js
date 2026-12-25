/**
 * A quote-form request carries the customer's model file, and deleting the
 * request on Khayt Cloud deletes that file. The desktop must therefore hold the
 * file — downloaded, size and sha256 checked — before it deletes the request,
 * and must leave the request alone when it could not.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const cc = require('../lib/cloud-client.js');

const BYTES = Buffer.from('solid\nfacet normal 0 0 1\nendsolid\n');
const SHA = crypto.createHash('sha256').update(BYTES).digest('hex');

async function withServer(handler, fn) {
  const seen = [];
  const srv = http.createServer((req, res) => { seen.push({ method: req.method, url: req.url, headers: req.headers }); handler(req, res); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}`, seen); }
  finally { await new Promise((r) => srv.close(r)); }
}
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

test('the kept file comes back as bytes once its size and sha256 match', async () => {
  await withServer((req, res) => { res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-content-sha256': SHA }); res.end(BYTES); },
    async (url, seen) => {
      const r = await cc.downloadIntakeFile(url, 'SHOP', 'tok', 'IN1', { bytes: BYTES.length, sha256: SHA });
      assert.equal(r.gone, false);
      assert.ok(r.bytes.equals(BYTES));
      assert.equal(seen[0].url, '/v1/shops/SHOP/intake/IN1/file');
      assert.equal(seen[0].headers.authorization, 'Bearer tok');
    });
});

test('a file that is not what the customer sent is refused', async () => {
  await withServer((req, res) => { res.writeHead(200); res.end(Buffer.from('something else')); }, async (url) => {
    await assert.rejects(cc.downloadIntakeFile(url, 'S', 't', 'I', { sha256: SHA }), /does not match/);
  });
  await withServer((req, res) => { res.writeHead(200); res.end(BYTES.subarray(0, 5)); }, async (url) => {
    await assert.rejects(cc.downloadIntakeFile(url, 'S', 't', 'I', { bytes: BYTES.length, sha256: SHA }), /incomplete/);
  });
});

test('only a 404 that says the file is gone counts as gone', async () => {
  await withServer((req, res) => json(res, 404, { error: 'This request has no kept file', reason: 'no-file' }), async (url) => {
    assert.deepEqual(await cc.downloadIntakeFile(url, 'S', 't', 'I', { sha256: SHA }), { gone: true });
  });
  // A server where the route is switched off is not evidence the file is gone.
  await withServer((req, res) => json(res, 404, { error: 'Not found', reason: 'no-route' }), async (url) => {
    await assert.rejects(cc.downloadIntakeFile(url, 'S', 't', 'I', { sha256: SHA }), /Not found/);
  });
});

test('deleting a request says this client keeps any file type first (level 3, STEP too)', async () => {
  await withServer((req, res) => json(res, 200, { ok: true }), async (url, seen) => {
    await cc.deleteIntake(url, 'S', 't', 'I');
    assert.equal(seen[0].method, 'DELETE');
    assert.equal(seen[0].headers['x-intake-file-capable'], '3');
  });
});

// --- the renderer's Import, with the app's globals stubbed -------------------

function stubApp(takeFile) {
  const calls = [];
  global.window = global.window || {};
  global.window.hubAPI = {
    cloudIntakeTakeFile: async (o) => { calls.push(['take', o.id]); return takeFile(o); },
    cloudIntakeDelete: async (o) => { calls.push(['delete', o.id]); return { ok: true }; },
  };
  Object.assign(global, {
    printLog: [], clients: [], settings: {}, saveAll() {}, toast() {}, switchTab() {},
    t: (k) => k, uid: (p) => `${p}-1`, localDateStr: () => '2026-10-29', nextQuoteSeq: () => '0001',
    flushSave: async () => true,   // a save that landed (renderer/app-state.js since #2895)
  });
  require('../lib/quote-form-intake.js'); // as index.html loads it
  require('../renderer/currency.js'); // stampJobCurrency, as index.html loads it
  return calls;
}
const REQ = { id: 'IN1', payload: { title: 'Bracket', name: 'Sara', contact: 'sara@example.com', file: { name: 'bracket.stl', bytes: BYTES.length, sha256: SHA } } };
const CLOUD = { url: 'http://x', shopId: 'S', token: 't' };

test('Import saves the file with the quote, then deletes the request', async () => {
  const calls = stubApp(() => ({ ok: true, gone: false, attached: { filename: 'QUO-2026-0001-a.stl', originalName: 'bracket.stl', size: BYTES.length } }));
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote(REQ, CLOUD), true);
  assert.deepEqual(calls, [['take', 'IN1'], ['delete', 'IN1']]);
  assert.equal(global.printLog.length, 1);
  assert.deepEqual(global.printLog[0].attachedFiles.map((f) => f.originalName), ['bracket.stl']);
});

test('a failed download creates nothing and deletes nothing', async () => {
  const calls = stubApp(() => ({ ok: false, error: 'The model file does not match what the customer sent' }));
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote(REQ, CLOUD), false);
  assert.deepEqual(calls, [['take', 'IN1']]);
  assert.equal(global.printLog.length, 0);
  assert.equal(global.clients.length, 0, 'no customer record is made for a request that stays in the list');
});

test('a file the server no longer holds is noted on the quote', async () => {
  const calls = stubApp(() => ({ ok: true, gone: true }));
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote(REQ, CLOUD), true);
  assert.deepEqual(calls, [['take', 'IN1'], ['delete', 'IN1']]);
  assert.deepEqual(global.printLog[0].attachedFiles, []);
  assert.match(global.printLog[0].notes, /intake\.file_gone_note/);
});

test('the verified instant price the customer saw is noted on the quote, not set as its price', async () => {
  stubApp(() => ({ ok: true, gone: false, attached: { filename: 'f.stl', originalName: 'bracket.stl', size: BYTES.length } }));
  global.t = (k, v) => k + (v ? JSON.stringify(v) : '');
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  const quote = { price: 65.875, currency: 'SAR', qty: 1, grams: 41.6, hours: 3.14, exact: true, reliable: false, fileType: 'stl', verified: true };
  assert.equal(await importIntakeAsQuote({ ...REQ, payload: { ...REQ.payload, quote } }, CLOUD), true);
  const notes = global.printLog[0].notes;
  assert.match(notes, /intake\.instant_quote_note\{"price":"65\.88","currency":"SAR","details":" · 42 g · 3\.1 h"\}intake\.instant_quote_rough/);
  assert.notEqual(global.printLog[0].price, 65.88, 'the customer\'s figure is a note, never the price');
  assert.notEqual(global.printLog[0].price, 65.875);
});

test('an unverified quote is not noted', async () => {
  stubApp(() => ({ ok: true, gone: false, attached: { filename: 'f.stl', originalName: 'bracket.stl', size: BYTES.length } }));
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote({ ...REQ, payload: { ...REQ.payload, quote: { price: 1, currency: 'SAR' } } }, CLOUD), true);
  assert.doesNotMatch(global.printLog[0].notes, /instant_quote/);
});

test('a verified quote opens costed at the shop\'s rates from the per-piece grams and hours, priced at cost + default margin', async () => {
  stubApp(() => ({ ok: true, gone: false, attached: { filename: 'f.stl', originalName: 'bracket.stl', size: BYTES.length } }));
  require('../lib/print-rates.js'); require('../lib/part-from-print-file.js'); require('../lib/calculator-cost.js'); require('../lib/pricing.js');
  Object.assign(global, {
    inventory: [{ id: 'SP1', material: 'PETG', cost: 100, spoolWeight: 1000 }],
    printers: [{ id: 'PR1', wearRate: 1, powerDraw: 0, elecRate: 0, prepTime: 0, postTime: 0, laborRate: 0, failureRate: 0 }],
    settings: { lanApi: { intakeQuote: { filamentId: 'SP1', presetId: 'PR1' } } },
  });
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  const quote = { price: 65.88, currency: 'SAR', qty: 3, grams: 20, hours: 1.5, verified: true };
  assert.equal(await importIntakeAsQuote({ ...REQ, payload: { ...REQ.payload, qty: '3', quote } }, CLOUD), true);
  const o = global.printLog[0];
  assert.equal(o.parts.length, 1);
  const part = o.parts[0];
  assert.equal(part.qty, 3);
  assert.equal(part.printWeight, 20);
  assert.equal(part.printTime, 1.5);
  assert.equal(part.filamentId, 'SP1');
  // per piece: 20 g of a 100/1000 g spool = 2, plus 1.5 h at 1/h wear = 1.5 → 3.5; three pieces → 10.5
  assert.ok(Math.abs(part.baseCost - 10.5) < 1e-9, String(part.baseCost));
  assert.equal(o.material, 'PETG');
  assert.equal(o.printTime, 1.5);
  // Cost + the default 30 % margin, as the Mac prices a quote-form line
  // (PriceRule() with defaultMargin): 10.5 → 13.65. Not the 65.88 shown.
  assert.equal(o.price, 13.65);
  assert.equal(o.quoteSentAt, null);
  assert.equal(o.quoteExpiresAt, null);
});

test('the shop\'s own default margin prices it, and a quote with no part opens at 0', async () => {
  stubApp(() => ({ ok: true, gone: false, attached: { filename: 'f.stl', originalName: 'bracket.stl', size: BYTES.length } }));
  global.settings = { lanApi: { intakeQuote: { filamentId: 'SP1', presetId: 'PR1' } }, defaultMargin: 50 };
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  const quote = { price: 65.88, currency: 'SAR', qty: 3, grams: 20, hours: 1.5, verified: true };
  assert.equal(await importIntakeAsQuote({ ...REQ, payload: { ...REQ.payload, qty: '3', quote } }, CLOUD), true);
  assert.equal(global.printLog[0].price, 15.75);
  // A second request (its own id): the same id would be the quote already made.
  assert.equal(await importIntakeAsQuote({ ...REQ, id: 'IN2', payload: { ...REQ.payload, quote: { price: 9, grams: 20, hours: 1.5 } } }, CLOUD), true);
  assert.equal(global.printLog[0].price, 0, 'nothing measured, nothing to price');
});

test('an unverified or unmeasured quote adds no part', async () => {
  for (const quote of [{ price: 9, grams: 20, hours: 1.5 }, { price: 9, grams: 0, hours: 1.5, verified: true }, { price: 9, grams: 20, verified: true }]) {
    stubApp(() => ({ ok: true, gone: false, attached: { filename: 'f.stl', originalName: 'bracket.stl', size: BYTES.length } }));
    const { importIntakeAsQuote } = require('../renderer/integrations.js');
    assert.equal(await importIntakeAsQuote({ ...REQ, payload: { ...REQ.payload, quote } }, CLOUD), true);
    assert.deepEqual(global.printLog[0].parts, []);
    assert.equal(global.printLog[0].printTime, 0);
  }
});

test('a verified quote becomes a job part on the new rule (labourPerLine), and re-costs to what it was opened at (#2586)', async () => {
  stubApp(() => ({ ok: true, gone: false, attached: { filename: 'f.stl', originalName: 'bracket.stl', size: BYTES.length } }));
  require('../lib/order-money.js'); require('../lib/print-rates.js'); require('../lib/part-from-print-file.js'); require('../lib/calculator-cost.js'); require('../lib/pricing.js');
  Object.assign(global, {
    inventory: [{ id: 'SP1', material: 'PETG', cost: 100, spoolWeight: 1000 }],
    printers: [{ id: 'PR1', wearRate: 0, powerDraw: 0, elecRate: 0, prepTime: 0.25, postTime: 0.5, laborRate: 90, failureRate: 0 }],
    settings: { lanApi: { intakeQuote: { filamentId: 'SP1', presetId: 'PR1' } } },
  });
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  const quote = { price: 1, currency: 'SAR', qty: 3, grams: 20, hours: 1.5, verified: true };
  assert.equal(await importIntakeAsQuote({ ...REQ, payload: { ...REQ.payload, qty: '3', quote } }, CLOUD), true);
  const part = global.printLog[0].parts[0];
  assert.equal(part.labourPerLine, true, 'stored marked, as the quote was costed');
  // 3 × 2.00 material + (0.25 + 0.5 × 3) × 90 = 6 + 157.50 = 163.50 (prep once; the old sum was 6 + 202.50)
  assert.ok(Math.abs(part.baseCost - 163.5) < 1e-9, String(part.baseCost));
  const CC = global.KhaytCalculatorCost;
  assert.ok(Math.abs(CC.partTotalCost(part, { inventory: global.inventory, settings: global.settings }) - part.baseCost) < 1e-9, 'a later re-cost agrees');
});


// --- the order, the stamp, a second pass (parity gap 9) -----------------------

test('a file the request only vouches for in the header is refused: the request’s own hash is required', async () => {
  await withServer((req, res) => { res.writeHead(200, { 'x-content-sha256': SHA }); res.end(BYTES); }, async (url) => {
    await assert.rejects(cc.downloadIntakeFile(url, 'S', 't', 'I', { bytes: BYTES.length }), /does not say/);
  });
  await withServer((req, res) => { res.writeHead(200, { 'x-content-sha256': 'f'.repeat(64) }); res.end(BYTES); }, async (url) => {
    await assert.rejects(cc.downloadIntakeFile(url, 'S', 't', 'I', { bytes: BYTES.length, sha256: SHA }), /does not match/, 'a header that disagrees');
  });
  await withServer((req, res) => { res.writeHead(200); res.end(BYTES); }, async (url) => {
    const r = await cc.downloadIntakeFile(url, 'S', 't', 'I', { sha256: SHA });
    assert.ok(r.bytes.equals(BYTES), 'no header, no size: the request’s hash decides');
  });
});

const TAKEN = () => ({ ok: true, gone: false, attached: { filename: 'QUO-1.stl', originalName: 'bracket.stl', size: BYTES.length } });

test('the quote is ON DISK before the request (and the customer’s file) is deleted', async () => {
  const calls = stubApp(TAKEN);
  global.flushSave = async () => { calls.push(['save', global.printLog.length]); return true; };
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote(REQ, CLOUD), true);
  assert.deepEqual(calls, [['take', 'IN1'], ['save', 1], ['delete', 'IN1']]);
});

test('a save that fails deletes nothing: the request stays, with its file', async () => {
  const calls = stubApp(TAKEN);
  global.flushSave = async () => { calls.push(['save']); return false; };
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote(REQ, CLOUD), false);
  assert.deepEqual(calls, [['take', 'IN1'], ['save']]);
});

test('the quote carries the request it came from, and the file is marked as a visitor’s', async () => {
  stubApp(TAKEN);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote({ ...REQ, createdAt: '2026-12-01T09:00:00Z' }, CLOUD), true);
  const o = global.printLog[0];
  assert.equal(o.intakeId, 'IN1');
  assert.equal(o.intakeAt, '2026-12-01T09:00:00.000Z');
  assert.equal(o.attachedFiles[0].fromVisitor, true);
  assert.equal(o.internalNotes, '↳ intake.requests', 'the button’s quote is not called automatic');
});

test('a second import of the same request makes no second quote: it only deletes the request', async () => {
  const calls = stubApp(TAKEN);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote(REQ, CLOUD), true);
  assert.equal(await importIntakeAsQuote(REQ, CLOUD), true);
  assert.equal(global.printLog.length, 1);
  assert.deepEqual(calls, [['take', 'IN1'], ['delete', 'IN1'], ['delete', 'IN1']], 'no second download either');
});

test('a file with no name is still taken before the delete', async () => {
  const seen = [];
  const calls = stubApp((o) => { seen.push(o.file); return TAKEN(); });
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  const req = { ...REQ, payload: { ...REQ.payload, file: { bytes: BYTES.length, sha256: SHA } } };
  assert.equal(await importIntakeAsQuote(req, CLOUD), true);
  assert.deepEqual(calls, [['take', 'IN1'], ['delete', 'IN1']]);
  assert.equal(seen[0].name, 'model');
  assert.equal(seen[0].sha256, SHA);
});

test('the automatic pass leaves a file lost before its expiry for a person; the button takes it with a note', async () => {
  const early = { ...REQ, payload: { ...REQ.payload, file: { ...REQ.payload.file, expiresAt: new Date(Date.now() + 9 * 86400000).toISOString() } } };
  let calls = stubApp(() => ({ ok: true, gone: true }));
  const { takeIntakeAsQuote, importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.deepEqual(await takeIntakeAsQuote(early, CLOUD, true), { ok: false, code: 'missing-early' });
  assert.deepEqual(calls, [['take', 'IN1']]);
  assert.equal(global.printLog.length, 0);
  calls = stubApp(() => ({ ok: true, gone: true }));
  assert.equal(await importIntakeAsQuote(early, CLOUD), true);
  assert.match(global.printLog[0].notes, /intake\.file_gone_note/);
});

test('the automatic pass labels its quote and reports a delete that did not go through', async () => {
  stubApp(TAKEN);
  global.flushSave = async () => true;
  global.window.hubAPI.cloudIntakeDelete = async () => ({ ok: false, error: 'HTTP 503' });
  const { takeIntakeAsQuote } = require('../renderer/integrations.js');
  const r = await takeIntakeAsQuote(REQ, CLOUD, true);
  assert.equal(r.ok, true);
  assert.equal(r.drained, false);
  assert.equal(global.printLog[0].internalNotes, '↳ intake.requests · qfe.auto_imported');
});

test('a save that cannot say (undefined: no hubAPI.saveStore) keeps the request, by the pass AND the button', async () => {
  const calls = stubApp(TAKEN);
  global.flushSave = async () => { calls.push(['save']); return undefined; };
  const { takeIntakeAsQuote, importIntakeAsQuote } = require('../renderer/integrations.js');
  const r = await takeIntakeAsQuote(REQ, CLOUD, true);
  assert.deepEqual([r.ok, r.code], [false, 'unconfirmed']);
  assert.deepEqual(calls, [['take', 'IN1'], ['save']], 'never deleted');
  assert.equal(global.printLog.length, 1, 'the quote is made');
  assert.equal(r.jobId, global.printLog[0].id);
  // The button finds the quote and still does not delete: undefined is not "saved".
  calls.length = 0;
  assert.equal(await importIntakeAsQuote(REQ, CLOUD), false);
  assert.deepEqual(calls, [['save']]);
  // A brand-new request by the button on that Khayt: made, and kept on the cloud.
  calls.length = 0;
  assert.equal(await importIntakeAsQuote({ ...REQ, id: 'IN9' }, CLOUD), false);
  assert.deepEqual(calls, [['take', 'IN9'], ['save']]);
  // Once a save lands, Import finds both quotes and only deletes.
  global.flushSave = async () => { calls.push(['save']); return true; };
  calls.length = 0;
  assert.equal(await importIntakeAsQuote(REQ, CLOUD), true);
  assert.deepEqual(calls, [['save'], ['delete', 'IN1']]);
  assert.equal(global.printLog.length, 2, 'no second quote for either');
});
