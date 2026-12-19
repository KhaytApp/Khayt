#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/member-cameras-vectors.json: lib/member-cameras.js
 * (Team › "Can watch cameras", khayt-cloud #295/#296) answered for every case
 * below, so the Mac and the iPhone can hold their Swift ports to the same
 * answers. The statuses and bodies are the cloud's own (khayt-cloud
 * test/camera.test.js, the owner's switch).
 *
 *   node scripts/write-member-cameras-vectors.js
 */
const fs = require('fs');
const path = require('path');
const M = require('../lib/member-cameras.js');

const viewer = (on) => ({ email: 'store@example.test', role: 'viewer', verified: true, canWatchCameras: on });
const cells = [
  ['a viewer, switch off, the owner looking', viewer(false), 'owner'],
  ['a viewer, switch on, the owner looking', viewer(true), 'owner'],
  ['a viewer, no role given: not editable (a host passes its own default, the desktop c.role || owner)', viewer(true), undefined],
  ['a viewer, a manager looking: shown, not editable', viewer(true), 'manager'],
  ['a viewer, an operator looking', viewer(false), 'operator'],
  ['a viewer, a viewer looking', viewer(false), 'viewer'],
  ['the owner: always', { email: 'o@example.test', role: 'owner', verified: true, canWatchCameras: true }, 'owner'],
  ['a manager: always', { email: 'm@example.test', role: 'manager', verified: true, canWatchCameras: true }, 'owner'],
  ['an operator: always, even if the stored switch is off', { email: 'p@example.test', role: 'operator', verified: true, canWatchCameras: false }, 'owner'],
  ['an older server: no canWatchCameras, nothing shown', { email: 'store@example.test', role: 'viewer', verified: true }, 'owner'],
  ['an older server, the owner row', { email: 'o@example.test', role: 'owner', verified: true }, 'owner'],
  ['canWatchCameras not a boolean', { email: 'store@example.test', role: 'viewer', canWatchCameras: 'true' }, 'owner'],
  ['a role the app does not know', { email: 'x@example.test', role: 'auditor', canWatchCameras: true }, 'owner'],
  ['not a row', null, 'owner'],
];

const bodies = [
  ['true', true], ['false', false], ['the string "true" is not sent', 'true'], ['1 is not sent', 1],
  ['null is not sent', null], ['nothing is not sent', undefined],
];

const sent = 'Store@Example.test';
const answers = [
  ['200 on, a viewer', 200, { ok: true, email: 'store@example.test', role: 'viewer', allowed: true }],
  ['200 off, a viewer', 200, { ok: true, email: 'store@example.test', role: 'viewer', allowed: false }],
  ['200 off for an operator: stored, holds nothing, still always', 200, { ok: true, email: 'p@example.test', role: 'operator', allowed: false }],
  ['200 without an email: the address sent', 200, { ok: true, role: 'viewer', allowed: true }],
  ['200 without ok', 200, { email: 'store@example.test', role: 'viewer', allowed: true }],
  ['200 with allowed not a boolean', 200, { ok: true, email: 'store@example.test', role: 'viewer', allowed: 'true' }],
  ['200 with no body', 200, null],
  ['401 signed out', 401, { error: 'Unauthorized' }],
  ['403 owner-only', 403, { error: 'Only the owner can change this', reason: 'owner-only' }],
  ['403 with any other reason is still owner-only', 403, {}],
  ['400 allowed not a boolean', 400, { error: 'allowed must be true or false' }],
  ['400 the owner\'s own address', 400, { error: 'The owner always may', reason: 'owner' }],
  ['404 no-member: read the list again', 404, { reason: 'no-member' }],
  ['405', 405, {}],
  ['429', 429, { reason: 'rate' }],
  ['500', 500, null],
  ['503', 503, { error: 'busy' }],
  ['no answer (0)', 0, null],
  ['no answer (not a number)', null, null],
];

const list = [
  { email: 'owner@example.test', role: 'owner', verified: true, canWatchCameras: true },
  { email: 'store@example.test', role: 'viewer', verified: true, canWatchCameras: false },
  { email: 'noura@example.test', role: 'viewer', verified: false, canWatchCameras: true },
];
const applies = [
  ['on: the matching row takes it, matched in any case', list, M.answer(200, { ok: true, email: 'STORE@example.test', role: 'viewer', allowed: true }, sent)],
  ['off: the matching row takes it, the others are kept', list, M.answer(200, { ok: true, email: 'noura@example.test', role: 'viewer', allowed: false }, 'noura@example.test')],
  ['a refusal changes nothing', list, M.answer(403, { reason: 'owner-only' }, sent)],
  ['no-member changes nothing (the list is read again)', list, M.answer(404, { reason: 'no-member' }, sent)],
  ['an address not in the list changes nothing', list, M.answer(200, { ok: true, email: 'gone@example.test', role: 'viewer', allowed: true }, 'gone@example.test')],
  ['no list', null, M.answer(200, { ok: true, email: 'store@example.test', role: 'viewer', allowed: true }, sent)],
];

const out = {
  note: 'lib/member-cameras.js, Team › "Can watch cameras" (khayt-cloud PUT /v1/shops/{id}/members/{email}/cameras). cell(member, myRole), body(allowed), answer(status, body, sentEmail), apply(members, answer). status null in an input means no number reached the app. Written by scripts/write-member-cameras-vectors.js.',
  codes: [...M.CODES],
  cell: cells.map(([name, member, myRole]) => ({ name, input: { member, myRole: myRole === undefined ? null : myRole }, expected: M.cell(member, myRole === undefined ? null : myRole) })),
  body: bodies.map(([name, allowed]) => ({ name, input: { allowed: allowed === undefined ? null : allowed, absent: allowed === undefined }, expected: M.body(allowed) })),
  answer: answers.map(([name, status, body]) => ({ name, input: { status, body, sentEmail: sent }, expected: M.answer(status, body, sent) })),
  apply: applies.map(([name, members, a]) => ({ name, input: { members, answer: a }, expected: M.apply(members, a) })),
};
const file = path.join(__dirname, '..', 'test', 'fixtures', 'member-cameras-vectors.json');
fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
console.log(`wrote ${out.cell.length + out.body.length + out.answer.length + out.apply.length} cases to ${path.relative(process.cwd(), file)}`);
