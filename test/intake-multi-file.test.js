/**
 * khayt-cloud #237: a quote-form request can carry several files (up to five), the customer's
 * material and colour, and a price per file. The desktop downloads EVERY file by its id (each
 * checked), attaches them all, makes one part per file costed in the chosen material, and only then
 * deletes the request — at X-Intake-File-Capable 4, which only that import sends.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const cc = require('../lib/cloud-client.js');
const Q = require('../lib/quote-form-intake.js');

async function withServer(handler, fn) {
  const seen = [];
  const srv = http.createServer((req, res) => { seen.push({ method: req.method, url: req.url, headers: req.headers }); handler(req, res); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}`, seen); } finally { await new Promise((r) => srv.close(r)); }
}

test('the client asks for one file by its id, and deletes at level 4 only when told', async () => {
  const crypto = require('node:crypto');
  const B = Buffer.from('solid x\nendsolid\n');
  const sha = crypto.createHash('sha256').update(B).digest('hex');
  await withServer((req, res) => { res.writeHead(200); res.end(B); }, async (url, seen) => {
    await cc.downloadIntakeFile(url, 'S', 't', 'IN1', { sha256: sha, id: 'f/2 x' });
    assert.equal(seen[0].url, '/v1/shops/S/intake/IN1/file?id=f%2F2%20x');
    await cc.downloadIntakeFile(url, 'S', 't', 'IN1', { sha256: sha });
    assert.equal(seen[1].url, '/v1/shops/S/intake/IN1/file', 'no id: the first, as before');
  });
  await withServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }, async (url, seen) => {
    await cc.deleteIntake(url, 'S', 't', 'I', 4);
    await cc.deleteIntake(url, 'S', 't', 'I');
    await cc.deleteIntake(url, 'S', 't', 'I', '4');
    assert.deepEqual(seen.map((s) => s.headers['x-intake-file-capable']), ['4', '3', '3'], 'only the number 4 is 4');
  });
});

test('fileMetas: every file with its id, in order; a request from before is its one file; choiceOf reads the choice', () => {
  const p = { files: [{ id: 'a', name: 'one.stl', bytes: 10, sha256: 'AB' }, { id: 'b', name: 'two.3mf', bytes: 20, sha256: 'cd' }], file: { name: 'one.stl' } };
  assert.deepEqual(Q.fileMetas(p).map((m) => [m.id, m.name, m.bytes, m.sha256]), [['a', 'one.stl', 10, 'ab'], ['b', 'two.3mf', 20, 'cd']]);
  assert.deepEqual(Q.fileMetas({ file: { name: 'old.stl', sha256: 'ee' } }).map((m) => [m.id, m.name]), [['', 'old.stl']]);
  assert.deepEqual(Q.fileMetas({}), []);
  assert.deepEqual(Q.choiceOf({ choice: { material: { id: 'o1', name: 'PETG' }, color: 'Red' } }), { material: 'PETG', other: false, otherMaterial: '', color: 'Red', colorOther: false });
  assert.deepEqual(Q.choiceOf({}), { material: '', other: false, otherMaterial: '', color: '', colorOther: false });
});

// --- the renderer's Import, with the app's globals stubbed (as intake-file-before-delete) ---
function stubApp(takeFile) {
  const calls = [];
  global.window = global.window || {};
  global.window.hubAPI = {
    cloudIntakeTakeFile: async (o) => { calls.push(['take', o.file.id || '']); return takeFile(o); },
    cloudIntakeDelete: async (o) => { calls.push(['delete', o.fileLevel || 3]); return { ok: true }; },
  };
  Object.assign(global, {
    printLog: [], clients: [], saveAll() {}, toast() {}, switchTab() {},
    t: (k, v) => k + (v ? JSON.stringify(v) : ''), uid: (p) => `${p}-${Math.random().toString(36).slice(2, 7)}`, localDateStr: () => '2026-12-03', nextQuoteSeq: () => '0001',
    flushSave: undefined,
  });
  require('../lib/quote-form-intake.js');
  require('../renderer/currency.js');
  require('../lib/print-rates.js'); require('../lib/calculator-cost.js'); require('../lib/pricing.js');
  Object.assign(global, {
    inventory: [
      { id: 'P-RED', material: 'PETG', color: 'Red', cost: 120, spoolWeight: 1000 },
      { id: 'P-BLK', material: 'PETG', color: 'Black', cost: 90, spoolWeight: 1000 },
      { id: 'PLA', material: 'PLA', color: 'White', cost: 60, spoolWeight: 1000 },
    ],
    printers: [{ id: 'PR1', wearRate: 1, powerDraw: 0, elecRate: 0, prepTime: 0, postTime: 0, laborRate: 0, failureRate: 0 }],
    settings: { lanApi: { intakeQuote: { filamentId: 'PLA', presetId: 'PR1' } } },
  });
  return calls;
}
const CLOUD = { url: 'http://x', shopId: 'S', token: 't' };
const attach = (o) => ({ ok: true, gone: false, attached: { filename: `f-${o.file.id}.stl`, originalName: o.file.name, size: 1 } });
const THREE = {
  id: 'IN3',
  payload: {
    source: 'quote-form', title: 'Desk set', qty: '2', material: 'PETG · Red',
    file: { name: 'base.stl', sha256: 'aa' },
    files: [{ id: 'f1', name: 'base.stl', sha256: 'aa' }, { id: 'f2', name: 'lid.stl', sha256: 'bb' }, { id: 'f3', name: 'clip.step', sha256: 'cc' }],
    choice: { material: { id: 'o1', name: 'PETG' }, color: 'Red' },
    quote: { verified: true, grams: 30, hours: 3, files: [{ name: 'base.stl', grams: 20, hours: 2 }, { name: 'lid.stl', grams: 10, hours: 1 }, { name: 'clip.step' }] },
  },
};

test('three files: each downloaded by its id, all attached, one part per file in the chosen material and colour, then deleted at level 4', async () => {
  const calls = stubApp(attach);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote(THREE, CLOUD), true);
  assert.deepEqual(calls, [['take', 'f1'], ['take', 'f2'], ['take', 'f3'], ['delete', 4]]);
  const o = global.printLog[0];
  assert.deepEqual(o.attachedFiles.map((f) => f.originalName), ['base.stl', 'lid.stl', 'clip.step']);
  assert.deepEqual(o.parts.map((p) => [p.name, p.printWeight, p.printTime, p.qty, p.filamentId]),
    [['base.stl', 20, 2, 2, 'P-RED'], ['lid.stl', 10, 1, 2, 'P-RED'], ['clip.step', 0, 0, 2, 'P-RED']],
    'its own grams and hours; an unpriced file is still a part; PETG in the customer\'s Red');
  assert.equal(o.printTime, 3, 'per piece, summed over the parts');
  assert.ok(o.price > 0);
});

test('the chosen material without a colour match costs at the dearest per kg of it; Other words go in the notes', async () => {
  stubApp(attach);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  const req = { ...THREE, id: 'IN4', payload: { ...THREE.payload, choice: { material: { id: 'o1', name: 'petg' }, color: 'Glow green', colorOther: true }, files: [THREE.payload.files[0]] } };
  assert.equal(await importIntakeAsQuote(req, CLOUD), true);
  const o = global.printLog[0];
  assert.equal(o.parts[0].filamentId, 'P-RED', 'the dearest PETG (120/kg over 90/kg)');
  assert.match(o.notes, /intake\.other_colour\{"text":"Glow green"\}/);
  const other = { ...THREE, id: 'IN5', payload: { ...THREE.payload, choice: { material: null, other: true, otherMaterial: 'Wood fill' }, files: [THREE.payload.files[0]] } };
  assert.equal(await importIntakeAsQuote(other, CLOUD), true);
  assert.equal(global.printLog[0].parts[0].filamentId, 'PLA', 'Other: the quote sheet\'s own filament');
  assert.match(global.printLog[0].notes, /intake\.other_material\{"text":"Wood fill"\}/);
});

test('one of three files fails its check: nothing is created and nothing is deleted', async () => {
  const calls = stubApp((o) => (o.file.id === 'f2' ? { ok: false, error: 'The model file does not match what the customer sent' } : attach(o)));
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  assert.equal(await importIntakeAsQuote({ ...THREE, id: 'IN6' }, CLOUD), false);
  assert.deepEqual(calls, [['take', 'f1'], ['take', 'f2']], 'stops at the failure; no delete');
  assert.equal(global.printLog.length, 0);
});

test('a single-file request is as before: the first file, no id, deleted at level 3', async () => {
  const calls = stubApp(attach);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  const one = { id: 'IN7', payload: { source: 'quote-form', title: 'Bracket', file: { name: 'bracket.stl', sha256: 'aa' } } };
  assert.equal(await importIntakeAsQuote(one, CLOUD), true);
  assert.deepEqual(calls, [['take', ''], ['delete', 3]]);
});
