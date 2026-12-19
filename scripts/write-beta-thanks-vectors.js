#!/usr/bin/env node
'use strict';
/**
 * Writes test/fixtures/beta-thanks-vectors.json: the rules of "Report a problem
 * or idea…" (lib/beta-thanks.js), for the desktop, the Mac and the iPhone.
 *
 *   check    what the sheet may send (form + needHandle → first problem, or the fields)
 *   webUrl   the web form for an app and build
 *   outcome  what the sheet does with Cloud's answer (status, body, Retry-After)
 *
 *   node scripts/write-beta-thanks-vectors.js
 */
const fs = require('fs');
const path = require('path');
const B = require('../lib/beta-thanks.js');

const ok = 'The sheet closed when I pressed Enter.';
const big = (n) => 'x'.repeat(n);
const MiB2 = 2 * 1024 * 1024;

const check = [
  ['a problem, signed in before: the text, trimmed', { kind: 'bug', text: '  ' + ok + '  ' }, {}],
  ['an idea', { kind: 'idea', text: ok }, {}],
  ['wording', { kind: 'wording', text: ok }, {}],
  ['no kind', { text: ok }, {}],
  ['an unknown kind', { kind: 'question', text: ok }, {}],
  ['a kind in capitals is unknown', { kind: 'Bug', text: ok }, {}],
  ['text 9 characters after trimming', { kind: 'bug', text: '  123456789  ' }, {}],
  ['text exactly 10', { kind: 'bug', text: '1234567890' }, {}],
  ['text exactly 4000', { kind: 'bug', text: big(4000) }, {}],
  ['text 4001', { kind: 'bug', text: big(4001) }, {}],
  ['text counted in characters, not UTF-16 units: 10 emoji pass', { kind: 'bug', text: '😀'.repeat(10) }, {}],
  ['4000 emoji are 4000 characters, not 8000: they pass', { kind: 'bug', text: '😀'.repeat(4000) }, {}],
  ['Arabic text', { kind: 'wording', text: 'الزر يقول حفظ والمقصود إرسال' }, {}],
  ['text not a string', { kind: 'bug', text: 12345678901 }, {}],
  ['first report: the name is needed', { kind: 'bug', text: ok }, { needHandle: true }],
  ['first report: a name of spaces is none', { kind: 'bug', text: ok, handle: '   ' }, { needHandle: true }],
  ['first report: a name, trimmed and sent', { kind: 'bug', text: ok, handle: ' Sara ' }, { needHandle: true }],
  ['first report: an Arabic name', { kind: 'bug', text: ok, handle: 'سارة' }, { needHandle: true }],
  ['first report: a name with _ - . and a space', { kind: 'bug', text: ok, handle: 'Sara_P-3.D x' }, { needHandle: true }],
  ['first report: one character', { kind: 'bug', text: ok, handle: 'S' }, { needHandle: true }],
  ['first report: 24 characters', { kind: 'bug', text: ok, handle: 'a'.repeat(24) }, { needHandle: true }],
  ['first report: 25 characters', { kind: 'bug', text: ok, handle: 'a'.repeat(25) }, { needHandle: true }],
  ['first report: a name with @', { kind: 'bug', text: ok, handle: 'sara@x' }, { needHandle: true }],
  ['first report: a name with an emoji', { kind: 'bug', text: ok, handle: 'Sara 😀' }, { needHandle: true }],
  ['after the first: the name is not sent', { kind: 'bug', text: ok, handle: 'Sara' }, { needHandle: false }],
  ['after the first: a bad name is not asked', { kind: 'bug', text: ok, handle: '@@' }, {}],
  ['the text is checked before the name', { kind: 'bug', text: 'short' }, { needHandle: true }],
  ['a GitHub login, shown', { kind: 'bug', text: ok, handle: 'Sara', github: 'sara-prints', showGithub: true }, { needHandle: true }],
  ['a GitHub login, not shown by default', { kind: 'bug', text: ok, handle: 'Sara', github: 'sara-prints' }, { needHandle: true }],
  ['a GitHub login with @ in front', { kind: 'bug', text: ok, github: '@sara' }, {}],
  ['a GitHub login with a space', { kind: 'bug', text: ok, github: 'sara prints' }, {}],
  ['a GitHub login of 40', { kind: 'bug', text: ok, github: 'a'.repeat(40) }, {}],
  ['a GitHub login of 39', { kind: 'bug', text: ok, github: 'a'.repeat(39) }, {}],
  ['an empty GitHub field is not sent: empty means unchanged to Cloud', { kind: 'bug', text: ok, github: '', showGithub: true }, {}],
  ['a GitHub field of spaces is not sent', { kind: 'bug', text: ok, handle: 'Sara', github: '   ' }, { needHandle: true }],
  ['a GitHub field of a lone @ is not sent', { kind: 'bug', text: ok, github: '@' }, {}],
  ['showGithub with no login is not sent', { kind: 'bug', text: ok, showGithub: true }, {}],
  ['showGithub only when exactly true', { kind: 'bug', text: ok, github: 'sara', showGithub: 'true' }, {}],
  ['a PNG picture', { kind: 'bug', text: ok, shot: { type: 'image/png', size: 400000 } }, {}],
  ['a JPEG exactly 2 MiB', { kind: 'bug', text: ok, shot: { type: 'image/jpeg', size: MiB2 } }, {}],
  ['a picture past 2 MiB', { kind: 'bug', text: ok, shot: { type: 'image/png', size: MiB2 + 1 } }, {}],
  ['an empty picture', { kind: 'bug', text: ok, shot: { type: 'image/png', size: 0 } }, {}],
  ['a GIF', { kind: 'bug', text: ok, shot: { type: 'image/gif', size: 1000 } }, {}],
  ['the picture is checked after the GitHub login', { kind: 'bug', text: ok, github: 'a b', shot: { type: 'image/gif', size: 1 } }, {}],
  ['no form at all', null, {}],
];

const webUrl = [
  ['the desktop, a stable build', 'desktop', '4.15.0'],
  ['the Mac, a beta build', 'mac', '4.0.0-beta.46 (132)'],
  ['the iPhone', 'iphone', '1.2.0'],
  ['an unknown app is sent as the desktop', 'bedready', '1.1.0'],
  ['no version: none in the address', 'desktop', ''],
  ['a version past 32 characters is cut to 32', 'desktop', '1'.repeat(33)],
  ['a non-ASCII character is dropped from the version', 'desktop', '4.15.0-é'],
  ['a version of nothing but non-ASCII: none in the address', 'desktop', 'é'],
];

const outcome = [
  ['201: sent, with the name and the closing date', 201, { ok: true, id: 'r1', handle: 'Sara', closesAt: '2027-01-31T00:00:00Z' }, null],
  ['201 with no closing date', 201, { ok: true, id: 'r1', handle: 'Sara', closesAt: null }, null],
  ['400 handle-required', 400, { reason: 'handle-required', field: 'handle' }, null],
  ['400 invalid on the text', 400, { reason: 'invalid', field: 'text' }, null],
  ['400 invalid on the GitHub login', 400, { reason: 'invalid', field: 'github' }, null],
  ['400 invalid on a field the sheet does not have: the text', 400, { reason: 'invalid', field: 'version' }, null],
  ['401 signed-out: the web form', 401, { reason: 'signed-out' }, null],
  ['403 unverified', 403, { reason: 'unverified' }, null],
  ['403 no-account (a paired device): the web form', 403, { reason: 'no-account' }, null],
  ['403 with no reason: the web form', 403, null, null],
  ['404 (not there yet): the web form', 404, null, null],
  ['503 closed: the web form', 503, { reason: 'closed' }, null],
  ['409 handle-taken', 409, { reason: 'handle-taken', field: 'handle' }, null],
  ['409 github-taken', 409, { reason: 'github-taken', field: 'github' }, null],
  ['409 handle-required (PATCH /me before the first report)', 409, { reason: 'handle-required', field: 'handle' }, null],
  ['409 anything else', 409, { reason: 'other' }, null],
  ['413 the picture is too large', 413, { reason: 'screenshot_too_large' }, null],
  ['422 the picture is not a JPEG or PNG', 422, { reason: 'screenshot_type' }, null],
  ['429 with Retry-After 90 s: 2 minutes', 429, { reason: 'rate_limited' }, '90'],
  ['429 with Retry-After 60 s: 1 minute', 429, null, '60'],
  ['429 with no Retry-After: an hour', 429, null, null],
  ['429 with a date for Retry-After: an hour', 429, null, 'Wed, 21 Oct 2026 07:28:00 GMT'],
  ['500: a plain failure', 500, null, null],
  ['no answer at all (offline)', 0, null, null],
];

const out = {
  note: 'lib/beta-thanks.js, the rules of "Report a problem or idea…" (POST /v1/beta-thanks/report). Written by scripts/write-beta-thanks-vectors.js.',
  check: check.map(([name, form, ctx]) => ({ name, input: { form, ctx }, expected: B.check(form, ctx) })),
  webUrl: webUrl.map(([name, app, version]) => ({ name, input: { app, version }, expected: B.webUrl(app, version) })),
  outcome: outcome.map(([name, status, body, retryAfter]) => ({ name, input: { status, body, retryAfter }, expected: B.outcome(status, body, retryAfter) })),
};
const file = path.join(__dirname, '..', 'test', 'fixtures', 'beta-thanks-vectors.json');
fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
console.log(`wrote ${out.check.length} + ${out.webUrl.length} + ${out.outcome.length} cases to ${path.relative(process.cwd(), file)}`);
