/**
 * Where a model came from, and what its licence lets a shop do.
 *
 * A print shop's library holds work it made and models it downloaded, and they
 * look identical in a grid. The difference decides whether a print may be SOLD
 * — most of what is on the model sites is Creative Commons and a large share of
 * that is NonCommercial, which is the licence that makes selling a print of it
 * a breach rather than a favour.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../lib/model-licence.js');

// ── the question a shop is actually asking ────────────────────────────────

test('a NonCommercial licence may not be sold, whatever else it allows', () => {
  for (const id of ['cc-by-nc', 'cc-by-nc-sa', 'cc-by-nc-nd']) {
    assert.equal(L.sellable(id), false, `${id} was reported as sellable`);
  }
});

test('the permissive ones may be', () => {
  for (const id of ['own', 'cc0', 'cc-by', 'cc-by-sa', 'cc-by-nd', 'commercial']) {
    assert.equal(L.sellable(id), true, `${id} was reported as not sellable`);
  }
});

// THE DESIGN DECISION, and the easy one to get wrong. A shop that has not
// filled this in must not be told it may not sell its own work — and must not
// be told it may, either. `null` is a different sentence on screen.
test('unrecorded is null, which is not no', () => {
  for (const missing of ['', null, undefined, '   ', 'whatever the site said']) {
    assert.equal(L.sellable(missing), null, `${JSON.stringify(missing)} was decided rather than left open`);
  }
  // And the shape says so too, so a caller cannot mistake one for the other.
  assert.equal(L.standing({}).known, false);
  assert.equal(L.standing({ licence: 'cc-by-nc' }).known, true);
});

test('a licence is recognised however it was typed', () => {
  assert.equal(L.sellable('CC-BY-NC'), false);
  assert.equal(L.sellable('  cc0  '), true);
});

// ── the other two questions ───────────────────────────────────────────────

test('attribution is required by every CC licence and by none of the others', () => {
  for (const id of ['cc-by', 'cc-by-sa', 'cc-by-nd', 'cc-by-nc']) {
    assert.equal(L.needsAttribution(id), true, `${id} should require credit`);
  }
  for (const id of ['own', 'cc0', 'commercial']) {
    assert.equal(L.needsAttribution(id), false, `${id} should not`);
  }
  // Not knowing is not a duty to credit somebody unnamed.
  assert.equal(L.needsAttribution(''), false);
});

test('no-derivatives is kept apart from non-commercial', () => {
  // An ND model may be sold as printed and may not be altered. Folding the two
  // together would refuse a sale the licence allows.
  assert.equal(L.sellable('cc-by-nd'), true);
  assert.equal(L.allowsDerivatives('cc-by-nd'), false);
  assert.equal(L.allowsDerivatives('cc-by'), true);
  assert.equal(L.allowsDerivatives(''), null, 'unrecorded is not a refusal here either');
});

// ── the list a shop picks from ────────────────────────────────────────────

test('every licence in the list can be looked up by its own id', () => {
  const all = L.list();
  assert.ok(all.length >= 9);
  for (const entry of all) {
    // `custom` resolves (standing.known) to null: its terms are the shop's note.
    if (entry.id === 'custom') { assert.equal(L.standing({ licence: entry.id }).known, true); continue; }
    assert.equal(typeof L.sellable(entry.id), 'boolean',
      `${entry.id} is offered in the menu and cannot be resolved`);
  }
  // The list is a copy: a caller that edits it cannot change what the rule says.
  all[0].commercial = false;
  assert.equal(L.sellable('own'), true, 'the table was mutable from outside');
});

// ── the library-wide answer ───────────────────────────────────────────────

test('notForSale names only what is recorded as non-commercial', () => {
  const library = [
    { id: 'a', licence: 'cc-by-nc' },
    { id: 'b', licence: 'cc-by' },
    { id: 'c' },                       // nobody has said
    { id: 'd', licence: 'own' },
    { id: 'e', licence: 'cc-by-nc-nd' },
  ];
  assert.deepEqual(L.notForSale(library).map((r) => r.id), ['a', 'e']);
});

// A warning about every model is a warning nobody reads — and a library where
// nothing has been filled in is the normal state of one that just imported.
test('a library with no licences recorded raises nothing at all', () => {
  assert.deepEqual(L.notForSale([{}, {}, {}]), []);
  assert.deepEqual(L.notForSale(null), []);
  assert.deepEqual(L.notForSale('nonsense'), []);
});

test('standing carries the source through, trimmed', () => {
  const s = L.standing({ licence: 'cc-by', source: '  https://example.com/thing  ' });
  assert.equal(s.source, 'https://example.com/thing');
  assert.equal(s.sellable, true);
  assert.equal(s.attribution, true);
});

test('a bought licence covers sales through its last day, and not after', () => {
  const r = { licence: 'commercial', licenceExpires: '2026-09-30' };
  assert.equal(L.expired(r, '2026-09-30'), false);
  assert.equal(L.expired(r, '2026-10-01'), true);
  assert.equal(L.sellableOn(r, '2026-10-01'), false);
  assert.equal(L.sellableOn({ licence: 'commercial' }, '2099-01-01'), true, 'no date is taken at its word');
  assert.equal(L.expired({ licence: 'cc-by', licenceExpires: '2000-01-01' }, '2026-01-01'), false,
    'a Creative Commons licence does not expire');
  assert.equal(L.sellableOn({}, '2026-10-01'), null, 'unknown stays unknown');
});

test('the models behind a sale that may not be sold, and only those', () => {
  const lib = [
    { id: 'A', name: 'Koi', licence: 'cc-by-nc' },
    { id: 'B', originalName: 'dragon.3mf', licence: 'commercial', licenceExpires: '2026-09-01' },
    { id: 'C', name: 'Mine', licence: 'own' },
    { id: 'D', name: 'Unfilled' },
  ];
  const out = L.saleProblems(['A', 'B', 'C', 'D', 'A', 'missing'], lib, '2026-09-23');
  assert.deepEqual(out.map((p) => [p.id, p.reason]), [['A', 'not-commercial'], ['B', 'expired']]);
  assert.equal(out[1].name, 'dragon.3mf');
  assert.equal(out[1].until, '2026-09-01');
});

// ── crediting the designer (CC BY) ────────────────────────────────────────
// The line a listing carries, in step with the Mac's ModelLicence.credits.

test('a CC BY model behind a sale is credited: title, designer, licence, page', () => {
  const lib = [
    { id: 'A', name: 'dragon.3mf', title: 'Dragon', licence: 'cc-by-sa', source: 'Ana', sourceUrl: 'https://printables.com/model/1' },
    { id: 'B', name: 'Vase', licence: 'cc-by', source: 'https://makerworld.com/models/2' },
    { id: 'C', name: 'Mine', licence: 'own' },
    { id: 'D', name: 'Nobody said' },
    { id: 'E', name: 'Owl', licence: 'cc-by-nc', source: 'Ben' },
  ];
  const out = L.credits(['A', 'B', 'C', 'D', 'E', 'A', 'missing'], lib);
  assert.deepEqual(out.map((c) => c.line), [
    '“Dragon” — Ana (CC BY-SA), https://printables.com/model/1',
    '“Vase” (CC BY), https://makerworld.com/models/2',
    '“Owl” — Ben (CC BY-NC)',
  ]);
  assert.equal(out[1].designer, '', 'a source that is an address is the page, not the designer');
});

test('no ids, no library, no credit', () => {
  assert.deepEqual(L.credits(null, null), []);
  assert.deepEqual(L.credits(['A'], []), []);
});

test('a remix of a library model that may not be sold is not for sale either', () => {
  const lib = [
    { id: 'P', name: 'Sleeping fox', licence: 'cc-by-nc', sourceUrl: 'https://example.com/fox/' },
    { id: 'R', name: 'Sleeping fox, hollow', remixOf: 'HTTPS://example.com/fox' },
    { id: 'RB', name: 'Fox, bought', licence: 'commercial', remixOf: 'https://example.com/fox' },
    { id: 'RN', name: 'Fox, NC itself', licence: 'cc-by-nc', remixOf: 'https://example.com/fox' },
    { id: 'Q', name: 'Owl', licence: 'cc-by', sourceUrl: 'https://example.com/owl' },
    { id: 'RQ', name: 'Owl remix', remixOf: 'https://example.com/owl' },
    { id: 'RX', name: 'Elsewhere remix', remixOf: 'https://example.com/not-here' },
  ];
  assert.deepEqual(L.remixProblems(['R', 'R', 'RB', 'RN', 'RQ', 'RX', 'missing'], lib), [
    { id: 'R', name: 'Sleeping fox, hollow', licence: 'cc-by-nc', reason: 'remix', until: 'Sleeping fox' },
  ]);
  assert.deepEqual(L.remixProblems([], lib), []);
  assert.deepEqual(L.remixProblems(['R'], null), []);
});

test('personal is not for sale, warned like NonCommercial', () => {
  assert.equal(L.sellable('personal'), false);
  assert.equal(L.sellable('Personal '), false);
  const out = L.saleProblems(['P'], [{ id: 'P', name: 'Vase', licence: 'personal' }], '2026-11-09');
  assert.deepEqual(out, [{ id: 'P', name: 'Vase', licence: 'personal', reason: 'not-commercial' }]);
  assert.equal(L.needsAttribution('personal'), false);
});

test('custom is recorded but never answers "may be sold", and never "may not"', () => {
  assert.equal(L.sellable('custom'), null);
  assert.equal(L.allowsDerivatives('custom'), null);
  const s = L.standing({ licence: 'CUSTOM' });
  assert.deepEqual([s.known, s.licence, s.sellable, s.derivatives], [true, 'custom', null, null]);
  const lib = [{ id: 'C', name: 'Bust', licence: 'custom', licenceNote: 'Sell up to 50 a year' }];
  assert.deepEqual(L.saleProblems(['C'], lib, '2026-11-09'), []);
  assert.deepEqual(L.notForSale(lib), []);
  assert.equal(L.sellableOn(lib[0], '2026-11-09'), null);
  // No licence in the list may ever say an unreadable licence is for sale.
  for (const l of L.list()) if (l.id === 'custom') assert.notEqual(l.commercial, true);
});

test('customTerms: the shop\'s own note for each custom model, trimmed and capped, in order', () => {
  const lib = [
    { id: 'C', name: 'Bust', licence: 'custom', licenceNote: '  Sell up to 50 prints a year.  ' },
    { id: 'N', originalName: 'bare.stl', licence: 'Custom' },
    { id: 'L', name: 'Long', licence: 'custom', licenceNote: 'x'.repeat(900) },
    { id: 'P', name: 'Vase', licence: 'personal', licenceNote: 'not custom' },
  ];
  const out = L.customTerms(['N', 'C', 'P', 'C', 'L', 'missing'], lib);
  assert.deepEqual(out.map((c) => c.id), ['N', 'C', 'L']);
  assert.deepEqual(out[0], { id: 'N', name: 'bare.stl', note: '' });
  assert.equal(out[1].note, 'Sell up to 50 prints a year.');
  assert.equal(out[2].note.length, L.NOTE_MAX);
  assert.deepEqual(L.customTerms(null, null), []);
});

test('capNote: trimmed, cut in UTF-16 units, never half an emoji', () => {
  assert.equal(L.capNote('  hi  '), 'hi');
  assert.equal(L.capNote(null), '');
  const emoji = '😀'.repeat(400);              // 800 UTF-16 units
  assert.equal(L.capNote(emoji).length, 500);  // 250 whole emoji
  const odd = 'a' + '😀'.repeat(300);           // the cut at 500 lands mid-pair
  const cut = L.capNote(odd);
  assert.equal(cut.length, 499);
  assert.ok(!/[\uD800-\uDBFF]$/.test(cut), 'a lone high surrogate was kept');
});

// ── a designer's whole catalogue (Mac parity, Dec 2026) ───────────────────
// The same rules as the Mac's Shop.sameDesigner / setLicenceProof.

test('sameDesigner: same Source, accent- and case-insensitive, never the shop\'s own, never itself', () => {
  const lib = [
    { id: 'a', name: 'Dragon Egg Box', source: 'Studio Fernández', licence: 'cc-by-nc' },
    { id: 'b', name: 'Wyvern Lamp', source: 'studio fernandez', licence: 'cc-by-nc' },
    { id: 'c', name: 'Castle Planter', source: ' Studio Fernandez ', licence: 'personal' },
    { id: 'd', name: 'Our Bracket', source: 'Studio Fernandez', licence: 'own' },
    { id: 'e', name: 'Someone else', source: 'Other Studio', licence: 'cc-by' },
  ];
  assert.deepEqual(L.sameDesigner(lib[0], lib).map((r) => r.id), ['b', 'c']);
  assert.deepEqual(L.sameDesigner({ id: 'x', source: 'https://printables.com/@sf' }, lib), [], 'an address is not a designer');
  assert.deepEqual(L.sameDesigner({ id: 'x', source: '' }, lib), []);
  assert.deepEqual(L.sameDesigner(null, lib), []);
});

test('licenceProofProblem: widening needs a code or a page; links http(s); dates real', () => {
  assert.equal(L.licenceProofProblem({ code: '', url: '', expires: '2027-01-31', widen: 0 }), null, 'one model may be recorded with no proof at all');
  assert.equal(L.licenceProofProblem({ code: '', url: '', expires: '2027-01-31', widen: 3 }), 'whole_needs_proof', 'an end date alone proves nothing');
  assert.equal(L.licenceProofProblem({ code: 'SF-1', widen: 3 }), null);
  assert.equal(L.licenceProofProblem({ url: 'https://patreon.com/sf', widen: 3 }), null);
  assert.equal(L.licenceProofProblem({ url: 'ftp://x', widen: 0 }), 'bad_link');
  assert.equal(L.licenceProofProblem({ url: 'javascript:alert(1)', widen: 0 }), 'bad_link');
  assert.equal(L.licenceProofProblem({ expires: '2027-02-30', widen: 0 }), 'bad_date');
  assert.equal(L.licenceProofProblem({ expires: '31/01/2027', widen: 0 }), 'bad_date');
});

test('applyLicenceProof: commercial, proof trimmed, empty as "" so a sync cannot resurrect an old value', () => {
  const r = { id: 'a', licence: 'cc-by-nc', licenceCode: 'OLD' };
  L.applyLicenceProof(r, { code: ' SF-1 ', url: '', expires: '2027-01-31' }, 123);
  assert.deepEqual(r, { id: 'a', licence: 'commercial', licenceCode: 'SF-1', licenceUrl: '', licenceExpires: '2027-01-31', updatedAt: 123 });
  assert.equal(L.sellableOn(r, '2027-01-31'), true);
  assert.equal(L.sellableOn(r, '2027-02-01'), false, 'and it lapses like any bought licence');
});
