// The phone's Library filter wire, as fixtures both sides read.
//
// `GET /api/library` is answered by lib/lan-library.js `list` (and natively
// by the Mac), and the iPhone filters its own copies of the library by the
// same rule. This writes one small library and the answers `list` gives for a
// set of cases, so the phone's tests can read the SAME files and the two
// cannot drift (the fixture library and cases are the iPhone lane's, Nov 2026;
// they are how the menu-scope fault was found).
//
// Run `node test/fixtures/library-wire/gen.js` after changing the rule.
// test/lan-library.test.js fails while answers.json is stale.
'use strict';
const path = require('path');
const fs = require('fs');
const LanLibrary = require(path.resolve(__dirname, '../../../lib/lan-library.js'));

const files = [
  { id: 'm1', name: 'Red cup', folder: 'Home', sourceFile: { filename: 'cup.3mf' }, colors: [{ hex: '#D93B3B' }] },
  { id: 'm2', name: 'Red-white flag', folder: 'Home', sourceFile: { filename: 'flag.3mf' }, colors: [{ hex: '#D93B3B' }, { hex: '#FFFFFF' }], swapsKnown: false },
  { id: 'm3', name: 'Lantern', folder: 'Home/Lighting', sourceFile: { filename: 'lantern.3mf' }, colors: [{ hex: '#2EA65A' }] },
  { id: 'm4', name: 'Bracket', folder: 'Parts', sourceFile: { filename: 'bracket.stl' } },
  { id: 'm5', name: 'Gear', folder: 'Parts', sourceFile: { filename: 'gear.step' }, colors: [{ hex: '#111111' }] },
  { id: 'm6', name: 'Plate job', folder: 'Parts/Jobs', sourceFile: { filename: 'plate.gcode.3mf' }, colors: [{ hex: '#2F6DB5' }, { hex: '#111111' }], swapCount: 3, swapsKnown: true },
  { id: 'm7', name: 'Web idea', folder: '', colors: [] },
  { id: 'm8', name: 'Grey vase', folder: '', sourceFile: { filename: 'vase.obj' }, colors: [{ hex: '#8C9196' }] },
  { id: 'm9', name: 'Zip member', folder: 'Parts', archiveMember: 'pack.zip/clip.stl' },
  { id: 'm10', name: 'Gold medal', folder: 'Gifts', sourceFile: { filename: 'medal.3mf' }, colors: [{ hex: '#D4AF37' }] },
  { id: 'm11', name: 'Brown box', folder: 'Gifts', sourceFile: { filename: 'box.3mf' }, colors: [{ hex: '#6B4226' }] },
  { id: 'm12', name: 'Pink tag', folder: 'Gifts', sourceFile: { filename: 'tag.ply' }, colors: [{ hex: '#EA7FB3' }] },
];
const cases = [
  { name: 'top-none', folder: '' },
  { name: 'top-red', folder: '', colour: 'red' },
  { name: 'top-green', folder: '', colour: 'green' },
  { name: 'top-multi', folder: '', colour: 'multi' },
  { name: 'top-none-colour', folder: '', colour: 'none' },
  { name: 'top-3mf', folder: '', type: '3mf' },
  { name: 'top-red-3mf', folder: '', colour: 'red,black', type: '3mf,gcode' },
  { name: 'home-green', folder: 'Home', colour: 'green' },
  { name: 'parts-stl', folder: 'Parts', type: 'stl' },
  { name: 'parts-black', folder: 'Parts', colour: 'black' },
  { name: 'search-red', q: 'red', colour: 'red' },
  { name: 'nofile', folder: '', type: 'nofile' },
  { name: 'unknown-keys', folder: '', colour: 'teal', type: 'dwg' },
];

/** The answers, as written to answers.json. */
function answers() {
  const out = {};
  for (const c of cases) out[c.name] = { opts: c, answer: LanLibrary.list(files, Object.assign({ limit: 200 }, c)) };
  return out;
}

// "Newest first" (`sort=newest`, `deep=1`), in a file of its own: the Mac and
// the iPhone read it once they sort by this rule too. Each model's name says
// what it is there for; `at` holds how each date is read, in milliseconds.
const dated = [
  { id: 'n01', name: 'Number in ms', folder: '', createdAt: 1767323045123 },
  { id: 'n02', name: 'Number in ms with decimals, a hair later', folder: 'Home', createdAt: 1767323045123.75 },
  { id: 'n03', name: 'Text with six decimals, same ms as n01', folder: 'Home', createdAt: '2026-01-02T03:04:05.123456Z', colors: [{ hex: '#D93B3B' }] },
  { id: 'n04', name: 'Newest, three folders deep', folder: 'Home/Lighting/Lamps', createdAt: 1790000000000, colors: [{ hex: '#D93B3B' }] },
  { id: 'n05', name: 'Number in seconds', folder: 'Parts', createdAt: 1780000000 },
  { id: 'n06', name: 'Plain day', folder: 'Parts', createdAt: '2026-01-02' },
  { id: 'n07', name: 'Text with a zone', folder: 'Parts', createdAt: '2026-01-02T03:00:00+03:00' },
  { id: 'n08', name: 'Old favourite', folder: '', createdAt: 1700000000000, favorite: true },
  { id: 'n09', name: 'Archived, newer than all', folder: '', createdAt: 1799999999999, archivedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'n20', name: 'No date', folder: '' },
  { id: 'n10', name: 'Zero', folder: '', createdAt: 0 },
  { id: 'n11', name: 'Negative', folder: 'Home', createdAt: -5 },
  { id: 'n12', name: 'Junk', folder: 'Home', createdAt: 'yesterday' },
  { id: 'n13', name: 'A day that does not exist', folder: 'Parts', createdAt: '2026-02-31' },
  { id: 'n14', name: 'A time without a zone', folder: 'Parts', createdAt: '2026-01-02T03:04:05' },
  { id: 'n15', name: 'No date, but edited lately', folder: 'Parts', updatedAt: '2026-12-20T00:00:00.000Z' },
  { id: 'N16', name: 'No date, capital id sorts before small', folder: 'Parts', createdAt: null },
];
const datedCases = [
  { name: 'newest-all', folder: '', sort: 'newest', deep: '1' },
  { name: 'newest-page-1', folder: '', sort: 'newest', deep: '1', offset: 0, limit: 5 },
  { name: 'newest-page-2', folder: '', sort: 'newest', deep: '1', offset: 5, limit: 5 },
  { name: 'newest-folder', folder: 'Home', sort: 'newest', deep: '1' },
  { name: 'newest-red', folder: '', sort: 'newest', deep: '1', colour: 'red' },
  { name: 'newest-search', q: 'number', sort: 'newest' },
  { name: 'newest-search-deep', q: 'number', sort: 'newest', deep: '1' },
  { name: 'newest-not-deep', folder: '', sort: 'newest' },
  { name: 'name-deep', folder: '', deep: '1' },
  { name: 'unknown-values', folder: '', sort: 'size', deep: 'true' },
  { name: 'neither', folder: '' },
];

/** What newest.json holds. Items are ids only: their shape is answers.json's. */
function newest() {
  const at = {};
  for (const f of dated) at[f.id] = LanLibrary.addedAt(f);
  const out = {};
  for (const c of datedCases) {
    const answer = LanLibrary.list(dated, Object.assign({ limit: 200 }, c));
    out[c.name] = { opts: c, answer: Object.assign({}, answer, { items: answer.items.map((i) => i.id) }) };
  }
  return { printFiles: dated, at, cases: out };
}

if (require.main === module) {
  fs.writeFileSync(path.join(__dirname, 'printFiles.json'), JSON.stringify(files, null, 1) + '\n');
  fs.writeFileSync(path.join(__dirname, 'answers.json'), JSON.stringify(answers(), null, 1) + '\n');
  fs.writeFileSync(path.join(__dirname, 'newest.json'), JSON.stringify(newest(), null, 1) + '\n');
  console.log('cases', cases.length, 'newest', datedCases.length);
}
module.exports = { files, cases, answers, newest };
