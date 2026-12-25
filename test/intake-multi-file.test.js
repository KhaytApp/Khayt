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
globalThis.shownMaterial = require('../lib/invoice-document.js').shownMaterial;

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
    deleteOrderFile: async (f) => { calls.push(['discard', f]); return true; },
  };
  Object.assign(global, {
    printLog: [], clients: [], saveAll() {}, toast() {}, switchTab() {},
    t: (k, v) => k + (v ? JSON.stringify(v) : ''), uid: (p) => `${p}-${Math.random().toString(36).slice(2, 7)}`, localDateStr: () => '2026-12-03', nextQuoteSeq: () => '0001',
    // The save is confirmed on disk: since #2927 the import deletes the request only then.
    flushSave: async () => true,
  });
  require('../lib/quote-form-intake.js');
  require('../renderer/currency.js');
  require('../lib/print-rates.js'); require('../lib/part-from-print-file.js'); require('../lib/calculator-cost.js'); require('../lib/pricing.js');
  require('../lib/quote-sheet.js'); require('../lib/colour-name.js');
  Object.assign(global, {
    // Real colour data (#2948 read): `color` is the HEX, `colourVariant` the name. An EMPTY spool,
    // dearer than any, must never be the one a job is costed with.
    inventory: [
      { id: 'P-RED', material: 'PETG', colourVariant: 'Red', color: '#C8283C', cost: 120, spoolWeight: 1000, weight: 600 },
      { id: 'P-BLK', material: 'PETG', colourVariant: 'Black', color: '#1A1A1A', cost: 90, spoolWeight: 1000, weight: 800 },
      { id: 'P-EMPTY', material: 'PETG', colourVariant: 'Gold', color: '#D4AF37', cost: 400, spoolWeight: 1000, weight: 0 },
      { id: 'P-GRN', material: 'PETG', color: '#2F6B3A', cost: 70, spoolWeight: 1000, weight: 500 },
      { id: 'PLA', material: 'PLA', colourVariant: 'White', color: '#F4F4F4', cost: 60, spoolWeight: 1000, weight: 900 },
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
  assert.equal(o.price, 0, 'no price from the priced files alone');
  assert.deepEqual(o.parts.map((x) => x.baseCost > 0), o.parts.map((x) => x.printWeight > 0 || x.printTime > 0), 'the unpriced file carries no cost');
});

test('the chosen material without a colour match costs at the dearest per kg of it; Other words go in the notes', async () => {
  stubApp(attach);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  const req = { ...THREE, id: 'IN4', payload: { ...THREE.payload, choice: { material: { id: 'o1', name: 'petg' }, color: 'Glow green', colorOther: true }, files: [THREE.payload.files[0]] } };
  assert.equal(await importIntakeAsQuote(req, CLOUD), true);
  const o = global.printLog[0];
  assert.equal(o.parts[0].filamentId, 'P-RED', 'the dearest PETG WITH FILAMENT LEFT (120/kg; the empty 400/kg spool is skipped)');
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
  assert.deepEqual(calls, [['take', 'f1'], ['take', 'f2'], ['discard', 'f-f1.stl']], 'stops at the failure; the file already saved is removed; no delete');
  assert.equal(global.printLog.length, 0);
});

test('a single-file request is as before: the first file, no id, deleted at level 3', async () => {
  const calls = stubApp(attach);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  const one = { id: 'IN7', payload: { source: 'quote-form', title: 'Bracket', file: { name: 'bracket.stl', sha256: 'aa' } } };
  assert.equal(await importIntakeAsQuote(one, CLOUD), true);
  assert.deepEqual(calls, [['take', ''], ['delete', 3]]);
});

test('#2948 read: the customer\'s colour is matched by NAME (colourOf), on a spool with filament left', async () => {
  stubApp(attach);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  const pick = (color, id) => ({ ...THREE, id, payload: { ...THREE.payload, choice: { material: { id: 'o1', name: 'PETG' }, color }, files: [THREE.payload.files[0]] } });
  assert.equal(await importIntakeAsQuote(pick('Black', 'IN8'), CLOUD), true);
  assert.equal(global.printLog[0].parts[0].filamentId, 'P-BLK', 'Black by its colourVariant, not the dearest');
  assert.equal(await importIntakeAsQuote(pick('Dark green', 'IN9'), CLOUD), true);   // lib/colour-name.js's name for #2F6B3A
  assert.equal(global.printLog[0].parts[0].filamentId, 'P-GRN', 'a spool with no name: named from its hex, as the form offered it');
  assert.equal(await importIntakeAsQuote(pick('Gold', 'IN10'), CLOUD), true);
  assert.equal(global.printLog[0].parts[0].filamentId, 'P-RED', 'Gold is empty: the dearest WITH filament');
});

test('#2948 read: a retried several-file import (the quote already made) deletes at level 4', async () => {
  const calls = stubApp(attach);
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  global.printLog = [{ id: 'QUO-X', intakeId: 'IN11' }];
  assert.equal(await importIntakeAsQuote({ ...THREE, id: 'IN11' }, CLOUD), true);
  assert.deepEqual(calls, [['delete', 4]], 'no download again, and level 4 (it was 3: 409 needs 4, stuck for ever)');
});

test('#2948 read: Dismiss counts EVERY listed file for the level, an expired one included', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'integrations.js'), 'utf8');
  const d = src.slice(src.indexOf("querySelectorAll('[data-intake-dismiss]')"), src.indexOf("querySelectorAll('[data-intake-dismiss]')") + 2000);
  assert.match(d, /const listed = [^\n]*\.filter\(Boolean\)/);
  assert.match(d, /if \(listed\.length > 1\)/);
});

test('a several-file request giving a customer\'s email is filed on a customer of its own, with the "looks like" (#2961)', async () => {
  const calls = stubApp(attach);
  const modals = [];
  Object.assign(global, {
    clients: [{ id: 'CLI-sara', nameEn: 'Sara Example', email: 'sara@example.com', phone: '' }],
    openFormModal: (o) => modals.push(o), localName: (c) => c.nameEn || '', escapeHtml: (v) => String(v), renderLogs() {},
  });
  const { importIntakeAsQuote } = require('../renderer/integrations.js');
  const req = { ...THREE, id: 'IN9', payload: { ...THREE.payload, name: 'A stranger', contact: 'sara@example.com' } };
  assert.equal(await importIntakeAsQuote(req, CLOUD), true);
  assert.deepEqual(calls, [['take', 'f1'], ['take', 'f2'], ['take', 'f3'], ['delete', 4]], 'every file by its id, deleted at level 4');
  const o = global.printLog[0];
  assert.equal(o.attachedFiles.length, 3);
  assert.notEqual(o.clientId, 'CLI-sara', 'not filed on Sara');
  assert.equal(o.contactSuggestion.clientId, 'CLI-sara');
  assert.equal(o.contactSuggestion.madeClientId, o.clientId);
  assert.equal(global.clients.find((c) => c.id === o.clientId).email, 'sara@example.com');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(modals.length, 1, 'Link / Keep separate is asked');
});

test('the LIST announces level 4: this app imports every file of a several-file request (khayt-cloud #237)', async () => {
  await withServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"items":[]}'); }, async (url, seen) => {
    assert.deepEqual(await cc.listIntake(url, 'S', 't'), []);
    assert.equal(seen[0].method, 'GET');
    assert.equal(seen[0].url, '/v1/shops/S/intake');
    assert.equal(seen[0].headers['x-intake-file-capable'], '4');
  });
});
