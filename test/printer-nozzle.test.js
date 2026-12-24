'use strict';
/**
 * Which nozzle is in a printer, and who said so (Dev Hub, Dec 24 2026): the printer itself, or a person.
 * Picking the model again keeps what the shop typed, and a slicer's full name is still the catalogue's printer.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { answer } = require('../scripts/write-printer-nozzle-vectors.js');
const V = require('./fixtures/printer-nozzle-vectors.json');
for (const k of Object.keys(answer)) for (const c of V[k]) test(`${k}: ${c.why}`, () => assert.deepEqual(JSON.parse(JSON.stringify(answer[k](c))), c.want));
test('a Bambu Lab\'s status carries the sizes it reports', () => {
  const s = require('../lib/bambu.js').statusWithFault(JSON.stringify({ print: { gcode_state: 'IDLE', nozzle_diameter: '0.6' } }));
  assert.deepEqual(s.nozzleMm, [0.6]);
});
