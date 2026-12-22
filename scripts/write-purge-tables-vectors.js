'use strict';
// Writes test/fixtures/purge-tables-vectors.json from lib/mf-convert.js fitPurgeTables.
const fs = require('fs');
const path = require('path');
const { fitPurgeTables } = require('../lib/mf-convert');
const P = require('../lib/printer-profiles');

const S = (a) => a.map(String);
const C = (n) => ['#000000', '#FFFFFF', '#FF0000', '#00FF00'].slice(0, n);
const one = [0, 200, 600, 0], left = [0, 200, 600, 0], right = [0, 300, 500, 0];
const seven = Array.from({ length: 49 }, (_, x) => (x % 8 === 0 ? 0 : 100 + x));
const f = (n, m, mult, more) => ({ filament_colour: C(n), ...(m ? { flush_volumes_matrix: S(m) } : {}), ...(mult === undefined ? {} : { flush_multiplier: mult }), ...more });
const CASES = [
  ['one nozzle to one: nothing changes', f(2, one, ['0.3']), 'bambu-p1s'],
  ['two nozzles to two: nothing changes', f(2, [...left, ...right], ['1', '0.8']), 'bambu-h2d'],
  ['one nozzle to an H2D: the table twice, the multiplier twice', f(2, one, ['0.3'], { flush_multiplier_fast: ['1.2'] }), 'bambu-h2d'],
  ['one nozzle to an H2D, the multiplier a single value', f(2, one, '0.3'), 'bambu-h2d'],
  ['one nozzle to an H2D, no multiplier in the file', f(2, one), 'bambu-h2d'],
  ['two nozzles to one: the larger of each pair, the larger multiplier', f(2, [...left, ...right], ['1', '0.8'], { flush_multiplier_fast: ['1.2', '1.4'] }), 'bambu-p1s'],
  ['two nozzles to the U1: one table, one multiplier', f(2, [...left, ...right], ['1', '0.8']), 'snapmaker-u1'],
  ['a U1 file has four nozzles and one table', f(4, S(Array.from({ length: 16 }, (_, x) => (x % 5 ? 150 : 0))), '0.3', { nozzle_diameter: S([0.4, 0.4, 0.4, 0.4]) }), 'bambu-p1s'],
  ['four nozzles, four tables and multipliers', f(2, [...left, ...right, ...left, ...right], S([1, 1, 1, 1])), 'bambu-a1'],
  ['a 4 x 4 table for two filaments is one wide table, read from its top left', f(2, [0, 11, 12, 13, 21, 0, 23, 24, 31, 32, 0, 34, 41, 42, 43, 0], ['1']), 'bambu-h2d'],
  ['an older U1 file: 7 x 7 for four filaments', f(4, seven, '0.3', { flush_volumes_vector: S(new Array(14).fill(140)) }), 'bambu-p1s'],
  ['two tables, no multiplier, two nozzles', f(3, [...Array(18).keys()].map((x) => (x % 9 % 4 ? 100 + x : 0)), undefined, { nozzle_diameter: ['0.4', '0.4'] }), 'bambu-a1-mini'],
  ['a table for fewer filaments: the rest is the default, and said', f(3, one, ['1']), 'bambu-p1s'],
  ['a length no table has: all default, and said', f(2, [0, 1, 2, 3, 4], ['1']), 'bambu-h2d'],
  ['a value that is not a number: the default, and said', { ...f(2, one, ['1']), flush_volumes_matrix: ['0', 'nil', '600', '0'] }, 'bambu-p1s'],
  ['a 0 between two colours: the default, and said', f(2, [0, 0, 600, 0], ['1']), 'bambu-h2d'],
  ['a 0 between two spools of the same colour and material stays', { ...f(2, [0, 0, 0, 0], ['1']), filament_colour: ['#FF0000', '#ff0000'], filament_type: ['PLA', 'PLA'] }, 'bambu-h2d'],
  ['the same colour in two materials: the default, and said', { ...f(2, [0, 0, 0, 0], ['1']), filament_colour: ['#FF0000', '#FF0000'], filament_type: ['PLA', 'PETG'] }, 'bambu-p1s'],
  ['no filaments known: left alone', { flush_volumes_matrix: S(one), flush_multiplier: ['1'] }, 'bambu-h2d'],
  ['no table: the slicer uses its own', f(2, null, ['1']), 'bambu-p1s'],
];
const cases = CASES.map(([name, input, targetId]) => {
  const output = JSON.parse(JSON.stringify(input));
  const r = fitPurgeTables(output, P.getProfile(targetId));
  return { name, targetId, input, output, defaulted: r.defaulted };
});
const out = {
  about: 'lib/mf-convert.js fitPurgeTables: one purge table and one multiplier per nozzle of the target. Written by scripts/write-purge-tables-vectors.js; do not edit by hand.',
  cases,
};
if (require.main === module) fs.writeFileSync(path.join(__dirname, '../test/fixtures/purge-tables-vectors.json'), JSON.stringify(out, null, 1) + '\n');
module.exports = { out };
