'use strict';
/**
 * How tall a Bambu Lab printer prints, as Bambu's own profile says (printable_height, Bambu Studio
 * 2.9.2, profiles BBL 02.09.00.89, "… 0.4 nozzle"). Khayt said 256 mm for the X1, X1E, P1S and P1P;
 * the profile says 250 (Dec 24 2026).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PROFILES, getProfile } = require('../lib/printer-profiles.js');
const Catalog = require('../lib/printer-catalog.js');

const HEIGHT = { 'bambu-x1c': 250, 'bambu-x1e': 250, 'bambu-p1s': 250, 'bambu-p1p': 250, 'bambu-p2s': 256, 'bambu-a1': 256, 'bambu-a1-no-ams': 256, 'bambu-a1-mini': 180, 'bambu-h2d': 325 };

test('every Bambu Lab printer the converter offers is as tall as Bambu says', () => {
  const ours = PROFILES.filter((p) => p.vendor === 'Bambu Lab');
  assert.ok(ours.length >= 8);
  for (const p of ours) assert.equal(p.bed.z, HEIGHT[p.id], p.id);
});

test('and so are the ones in the list of printers', () => {
  const all = Catalog.PRINTERS || Catalog.CATALOG || Object.values(Catalog).find((v) => Array.isArray(v) && v[0] && v[0].model);
  for (const id of ['bambu-x1c', 'bambu-x1e', 'bambu-p1s', 'bambu-p1p']) assert.deepEqual(all.find((p) => p.id === id).bed, { x: 256, y: 256, z: 250 }, id);
  for (const p of all) if (HEIGHT[p.id]) assert.equal(p.bed.z, HEIGHT[p.id], p.id);
  // The same printer is the same size in both lists.
  for (const p of all) { const q = PROFILES.find((x) => x.id === p.id); if (q && p.vendor === 'Bambu Lab') assert.deepEqual(q.bed, p.bed, p.id); }
  assert.equal(getProfile('bambu-p1s').bed.z, 250);
});
