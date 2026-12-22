'use strict';
/**
 * lib/model-licence.js held to test/fixtures/licence-proof-vectors.json: which models one
 * bought licence may also cover (sameDesigner), why a proof cannot be saved
 * (licenceProofProblem), and what a saved proof writes (applyLicenceProof).
 * The Mac's Shop+Library.swift is held to the same file; its known divergences are listed there.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const L = require(path.join(__dirname, '..', 'lib', 'model-licence.js'));
const V = require(path.join(__dirname, 'fixtures', 'licence-proof-vectors.json'));

const fresh = () => JSON.parse(JSON.stringify(V.library));

test('the file has every part, and a reason for each case', () => {
  assert.ok(V.sameDesigner.length >= 8 && V.proofProblem.length >= 20 && V.applyProof.length >= 4);
  for (const c of [...V.sameDesigner, ...V.proofProblem, ...V.applyProof]) assert.ok(c.name, JSON.stringify(c));
  const names = [...V.sameDesigner, ...V.proofProblem, ...V.applyProof].map((c) => c.name);
  assert.equal(new Set(names).size, names.length, 'case names are unique');
});

for (const c of V.sameDesigner) {
  test('sameDesigner: ' + c.name, () => {
    const lib = fresh();
    const rec = lib.find((r) => r.id === c.of);
    assert.ok(rec, c.of);
    assert.deepEqual(L.sameDesigner(rec, lib).map((r) => r.id), c.expect);
  });
}

for (const c of V.proofProblem) {
  test('licenceProofProblem: ' + c.name, () => {
    assert.equal(L.licenceProofProblem(c.input), c.expect);
  });
}

for (const c of V.applyProof) {
  test('applyLicenceProof: ' + c.name, () => {
    const r = JSON.parse(JSON.stringify(c.record));
    const out = L.applyLicenceProof(r, c.proof, c.now);
    assert.equal(out, r, 'the record itself, not a copy');
    assert.deepEqual(r, c.expect);
    for (const k of ['licenceCode', 'licenceUrl', 'licenceExpires']) assert.ok(k in r, k + ' removed: a sync could bring an old value back');
  });
}

test('the desktop form saves through these rules, not a copy of them', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'renderer', 'app-helpers.js'), 'utf8');
  assert.match(src, /ML\.sameDesigner\(rec, records\)/);
  assert.match(src, /ML\.licenceProofProblem\(\{ code, url, expires: until, widen: widen\.length \}\)/);
  assert.match(src, /ML\.applyLicenceProof\(r, \{ code, url, expires: until \}, now\)/);
});
