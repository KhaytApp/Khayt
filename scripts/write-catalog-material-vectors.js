'use strict';
/**
 * test/fixtures/catalog-material-vectors.json: a spool's name and what the slicer is asked for, with a small
 * catalogue in the shape of assets/filament-catalog.json. Shared by the desktop and the Mac (Dec 24 2026).
 *   node scripts/write-catalog-material-vectors.js
 */
const fs = require('fs');
const path = require('path');
const { withMaterial } = require('../lib/filament-catalog.js');
const catalog = { filaments: [
  { b: 'Acme', n: 'Easy', m: 'PLA' }, { b: 'Acme', n: 'Easy Tough', m: 'PETG' }, { b: 'Acme', n: 'Night PLA', m: 'PLA' },
  { b: 'Bolt', n: 'Twin', m: 'PLA' }, { b: 'Bolt', n: 'Twin', m: 'ABS' }, { b: 'Bolt', n: 'Odd', m: 'PEEK' },
  { b: 'Bolt', n: 'PolySupport', m: 'PLA' }, { b: 'Bolt', n: 'Flex', m: 'TPU-95A' },
] };
const cases = [
  ['the catalogue\'s name, with its colour: its material behind it', 'Acme Easy – Black', 'Acme Easy – Black (PLA)'],
  ['without a colour, in other letters', 'acme easy', 'acme easy (PLA)'],
  ['the longest name counts', 'Acme Easy Tough – Red', 'Acme Easy Tough – Red (PETG)'],
  ['a name that only begins the same', 'Acme Easyflow – Red', 'Acme Easyflow – Red'],
  ['a name that says its material stays', 'Acme Night PLA – Blue', 'Acme Night PLA – Blue'],
  ['a shop that wrote its own material keeps it', 'Acme Easy PETG', 'Acme Easy PETG'],
  ['two filaments of one name and two materials: nobody knows', 'Bolt Twin – White', 'Bolt Twin – White'],
  ['a material Khayt doesn\'t slice for', 'Bolt Odd – Natural', 'Bolt Odd – Natural'],
  ['a support filament stays what it is', 'Bolt PolySupport – White', 'Bolt PolySupport – White'],
  ['a material written with its hardness', 'Bolt Flex – Clear', 'Bolt Flex – Clear (TPU-95A)'],
  ['a name the catalogue doesn\'t have', 'Moonstuff', 'Moonstuff'],
  ['nothing', '', ''],
].map(([why, name, want]) => ({ why, name, want }));
if (require.main === module) {
  for (const c of cases) if (withMaterial(catalog, c.name) !== c.want) throw new Error(c.why + ': ' + withMaterial(catalog, c.name));
  fs.writeFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'catalog-material-vectors.json'), JSON.stringify({ catalog, cases }, null, 1) + '\n');
}
