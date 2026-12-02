'use strict';
/**
 * Models linked on ANOTHER computer (Dec 1). Library records sync through Khayt Cloud; linked
 * folders do not. So a Mac's linked models reach a PC carrying an `externalPath` (or an
 * `archiveMember`) that means nothing here. Library Health called them MISSING, and Delete
 * would remove them: the tombstone reaches the Mac, the Mac's next scan finds the file and
 * adds it back under a NEW id, and the jobs, products and quotes that used the old id lose
 * their model. Now they are "elsewhere": never in Missing, and never deleted from here.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../lib/library-health.js');
const T = require('../lib/print-library-tier.js');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const MAC_LINKED = { id: 'L1', name: 'Wing', externalPath: '/Volumes/NAS/Prints/Buzz/wing.stl', sourceFile: { filename: 'wing.stl' } };
const MAC_ARCHIVE = { id: 'L2', name: 'Key chain', archiveMember: 'cup.zip/keychain.stl', sourceFile: { filename: 'keychain.stl' } };
const OWN = { id: 'V1', name: 'Bracket', sourceFile: { filename: 'bracket.stl' } };

test('the rule: a linked path or an archive member is another computer\'s; a vault model is not', () => {
  assert.equal(H.linkedElsewhere(MAC_LINKED), true);
  assert.equal(H.linkedElsewhere(MAC_ARCHIVE), true);
  assert.equal(H.linkedElsewhere(OWN), false);
  assert.equal(H.linkedElsewhere({ externalPath: '   ' }), false, 'a blank path names nothing');
  assert.equal(H.linkedElsewhere(null), false);
});

test('Health: a model linked elsewhere is never Missing, never "no figures", never "no picture"', () => {
  const g = H.groups([
    { id: 'L1', title: 'Wing', presence: 'elsewhere', hasPicture: false },
    { id: 'M1', title: 'Gone', presence: 'missing' },
  ], [], []);
  const of = (kind) => (g.find((x) => x.kind === kind) || { modelIds: [] }).modelIds;
  assert.deepEqual(of('missing'), ['M1']);
  for (const kind of ['missing', 'unreachable', 'noFigures', 'noPicture', 'deletedByPlan']) assert.ok(!of(kind).includes('L1'), kind);
});

test('Health asks nothing of the disk for it: the check comes before the vault is listed', () => {
  const pf = read('renderer/printfiles.js');
  const body = pf.slice(pf.indexOf('async function healthPresence'), pf.indexOf('async function checkHealth'));
  const iRule = body.indexOf("_LH().linkedElsewhere(r)) { out.set(r.id, 'elsewhere'); continue; }");
  assert.ok(iRule > 0 && iRule < body.indexOf('hub.printLibList(r.id)'), 'decided before the file is looked for');
});

/* ── The window: the real deletePrintFile, through a stubbed modal ────────── */

function loadWindow(hub) {
  let modal = null;
  global.window = global.window || {};
  global.window.hubAPI = hub;
  global.window.KhaytPrintLibraryTier = T;
  global.window.KhaytLibraryHealth = H;
  global.t = (k, v) => k + (v ? ' ' + JSON.stringify(v) : '');
  global.escapeHtml = (s) => String(s);
  global.toasts = [];
  global.toast = (m, kind) => global.toasts.push([m, kind]);
  global.saveAll = () => { global.saved = (global.saved || 0) + 1; };
  global.openFormModal = (o) => { modal = o; };
  global.document = global.document || { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }), addEventListener() {} };
  global.$ = global.$ || (() => null);
  delete require.cache[require.resolve('../renderer/printfiles.js')];
  const pf = require('../renderer/printfiles.js');
  return { pf, modal: () => modal };
}

for (const rec of [MAC_LINKED, MAC_ARCHIVE]) {
  test(`Delete on a model linked elsewhere (${rec.externalPath ? 'linked path' : 'archive member'}) deletes nothing, and says why`, async () => {
    const touched = [];
    const hub = {
      printLibDeletePlan: async () => { touched.push('plan'); return { ok: true, configured: false, items: [] }; },
      printLibRemoveLocal: async () => { touched.push('remove'); return { ok: true }; },
      printLibDeleteRemote: async () => { touched.push('remote'); return { ok: true }; },
      printLibList: async () => { touched.push('list'); return []; },
      printLibDelete: async () => { touched.push('delete'); return true; },
    };
    const w = loadWindow(hub);
    global.printFiles = [Object.assign({}, rec), Object.assign({}, OWN)];
    global.saved = 0;
    await w.pf.deletePrintFile(rec.id);
    const m = w.modal();
    assert.ok(m, 'the shop is told');
    assert.equal(m.title, 'plib.elsewhere_title');
    assert.equal(m.noSave, true, 'no button that deletes');
    assert.equal(m.onSave, undefined);
    assert.match(m.bodyHtml, /plib\.elsewhere_one .*"name":"/);
    assert.match(m.bodyHtml, /plib\.elsewhere_why/);
    assert.deepEqual(touched, [], 'the disk and the cloud are not asked');
    assert.deepEqual(global.printFiles.map((r) => r.id), [rec.id, 'V1'], 'the record stays, so no tombstone syncs');
    assert.equal(global.saved, 0, 'nothing saved');
  });
}

test('Delete on a model of this computer still asks the ordinary question', async () => {
  const hub = { printLibDeletePlan: async () => ({ ok: true, configured: false, items: [] }), printLibList: async () => [], printLibDelete: async () => true };
  const w = loadWindow(hub);
  global.printFiles = [Object.assign({}, OWN)];
  await w.pf.deletePrintFile('V1');
  assert.equal(w.modal().title, 'plib.delete_title');
});

test('a bulk delete holding any model linked elsewhere deletes nothing, before any question', () => {
  const pf = read('renderer/printfiles.js');
  const body = pf.slice(pf.indexOf('  function bulkDelete() {'), pf.indexOf('  function bulkDeletePlain(recs) {'));
  const iGuard = body.indexOf('if (away.length) { explainLinkedElsewhere(away, recs.length); return; }');
  assert.ok(iGuard > 0 && iGuard < body.indexOf('askWhereToDelete(recs)'), 'refused before the delete question');
  assert.match(body, /const away = recs\.filter\(isLinkedElsewhere\);/);
});

test('the words, in all nine languages', () => {
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    require(`../renderer/locales/${lang}.js`);
    const L = globalThis.KhaytLocales[lang];
    for (const k of ['plib.elsewhere_title', 'plib.elsewhere_one', 'plib.elsewhere_some', 'plib.elsewhere_why']) assert.ok(L[k] && L[k].trim(), `${lang} ${k}`);
    assert.match(L['plib.elsewhere_one'], /\{name\}/, lang);
    assert.match(L['plib.elsewhere_some'], /\{n\}/, lang);
  }
});
