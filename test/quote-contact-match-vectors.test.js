'use strict';
/**
 * The "Looks like <customer>?" rule (#2961) as shared vectors for the Mac's Swift port (Turki, Dec 4:
 * no new JS on the Mac). The file is generated from the lib; this fails when they drift, and pins
 * the answers that matter by hand so a lib bug cannot bless itself into the file.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const G = require('../scripts/write-quote-contact-match-vectors.js');

test('the vectors file is exactly what the lib generates (regenerate: node scripts/write-quote-contact-match-vectors.js)', () => {
  assert.equal(fs.readFileSync(G.OUT, 'utf8'), JSON.stringify(G.build(), null, 2) + '\n');
});

test('the answers that matter, pinned by hand', () => {
  const V = JSON.parse(fs.readFileSync(G.OUT, 'utf8'));
  const at = (sec, start) => V[sec].find((c) => c.name.startsWith(start)).expect;
  assert.equal(at('phoneKey', 'international with spaces'), at('phoneKey', 'local Saudi mobile'), 'one key for one phone, however written');
  assert.equal(at('phoneKey', 'not a phone'), '');
  assert.deepEqual(at('contactSuggestionOf', 'email AND phone'), { clientId: 'C-A', name: 'Test Customer A', matched: 'both', preselect: true });
  assert.equal(at('contactSuggestionOf', 'phone only matches').preselect, false, 'a shared phone is never preselected');
  assert.equal(at('contactSuggestionOf', 'email names A, phone names B').clientId, 'C-A', 'an address wins over a phone');
  assert.equal(at('contactSuggestionOf', 'a name alone never matches'), null);
  assert.equal(at('contactSuggestionOf', 'a store order is never asked about'), null);
  assert.equal(at('madeCustomerUntouched', 'exactly as made'), true);
  assert.equal(at('madeCustomerUntouched', 'a note added since'), false);
  assert.equal(at('contactSuggestionPending', 'a suggestion naming'), true);
  assert.equal(at('madeForPending', 'the same requester again').clientId, 'M1');
  assert.equal(at('madeForPending', 'the same phone but a different email'), null, 'a household phone is two people');
  assert.deepEqual(at('madeClientRemovable', 'untouched and used by nothing else'), { ok: true, reason: '' });
  assert.equal(at('madeClientRemovable', 'another job is on the made customer').reason, 'used');
  assert.equal(at('madeClientRemovable', 'edited since').reason, 'edited');
});

test('synthetic data only: every email is @example.com and every phone a 0500000xxx test number', () => {
  const text = fs.readFileSync(G.OUT, 'utf8');
  const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]+/g) || [];
  assert.ok(emails.length > 0);
  for (const e of emails) assert.match(e.toLowerCase(), /@example\.com$/, e);
  const phones = text.match(/\+?9665\d{8}|05\d{8}/g) || [];
  for (const p of phones) assert.match(p, /(\+?9665|05)0{5}\d{3}$/, p);
});
