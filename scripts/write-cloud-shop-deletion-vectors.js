#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for a Khayt Cloud shop waiting to be deleted, or deleted (lib/cloud-shop-deletion.js,
 * khayt-cloud #267/#268). For the Mac's and the iPhone's ports: each case is a story of cloud answers
 * on one device's memo; after each, the kind it means, the memo, and whether pushes are paused (and
 * for how long) at the case's `now`.
 *
 *   node scripts/write-cloud-shop-deletion-vectors.js          write test/fixtures/cloud-shop-deletion-vectors.json
 *   node scripts/write-cloud-shop-deletion-vectors.js --check  exit 1 if the file is not what the rules say
 */
const fs = require('fs');
const path = require('path');
const D = require('../lib/cloud-shop-deletion.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'cloud-shop-deletion-vectors.json');
const AFTER = '2026-12-23T09:00:00.000Z';
const LATER = '2026-12-30T09:00:00.000Z';
const BEFORE = '2026-12-10T09:00:00.000Z';
const PAST = '2026-12-24T09:00:00.000Z';

const r423 = (deleteAfter) => ({ answer: { status: 423, body: { error: 'This shop is waiting to be deleted', reason: 'shop-deleting', deleteAfter } } });
const r401 = (reason) => ({ answer: { status: 401, body: Object.assign({ error: 'Invalid token or unknown shop' }, reason ? { reason } : {}) } });
const get = (body) => ({ status: body });
const check = (status, body) => ({ check: { status, body: body || null } });
const ok = { accepted: true };

const CASES = [
  { name: 'push_423_then_paused', about: 'a push answered 423: read-only until the date; pushes paused, resuming at the date',
    now: BEFORE, steps: [r423(AFTER)], expect: { kind: 'deleting', readOnly: true, paused: true } },
  { name: 'paused_ends_at_the_date', about: 'refused BEFORE its date, read after it: the pause has ended; one push is tried and its answer says what happened',
    now: PAST, steps: [Object.assign(r423(AFTER), { at: BEFORE })], expect: { kind: 'deleting', paused: false } },
  { name: '423_after_its_date_holds', about: 'a 423 that comes at or after its own date (#276 holds the shop): pushes are held RECHECK_MS, not tried on every edit; the caller asks GET for the held date',
    now: PAST, steps: [r423(AFTER)], expect: { kind: 'deleting', readOnly: true, paused: true } },
  { name: 'deleted_401_after_the_date', about: 'a 401 at or after the remembered date asks GET (check); GET refused too: deleted, never "sign in again"',
    now: PAST, steps: [r423(AFTER), r401(), check(401, { error: 'Invalid token or unknown shop' })], expect: { kind: 'deleted' } },
  { name: 'deleted_401_exactly_at_the_date', about: 'the date itself counts as after',
    now: AFTER, steps: [r423(AFTER), r401(), check(401)], expect: { kind: 'deleted' } },
  { name: 'a_401_past_the_date_is_only_a_check', about: 'a 401 past the date alone decides nothing: it asks GET first',
    now: PAST, steps: [r423(AFTER), r401()], expect: { kind: 'check' } },
  { name: 'cancel_by_link_then_401', about: 'the deletion was cancelled by the emailed link, then the token expired: GET answers pending:false, so sign in again, and the memo is forgotten',
    now: PAST, steps: [get({ pending: true, deleteAfter: AFTER, canCancel: true }), r401(), check(200, { pending: false })], expect: { kind: 'sign-in', deleteAfter: null, readOnly: false } },
  { name: 'still_waiting_then_401', about: 'a 401 past an OLD date while GET says still waiting with a later date: sign in again, the later date kept',
    now: PAST, steps: [r423(AFTER), r401(), check(200, { pending: true, deleteAfter: LATER, canCancel: true })], expect: { kind: 'sign-in', deleteAfter: LATER } },
  { name: 'check_unanswered', about: 'the GET got no answer (offline, a 5xx): not proof of a deletion; sign in again',
    now: PAST, steps: [r423(AFTER), r401(), check(0)], expect: { kind: 'sign-in' } },
  { name: 'accepted_write_clears', about: 'a write the cloud accepts (2xx) after a date was learned: the memo is forgotten, a later 401 is a sign-in',
    now: PAST, steps: [get({ pending: true, deleteAfter: AFTER, canCancel: true }), ok, r401()], expect: { kind: 'sign-in', deleteAfter: null, readOnly: false } },
  { name: 'sign_in_401_before_the_date', about: 'a 401 before the date is a sign-in that ended (a password reset), as before',
    now: BEFORE, steps: [r423(AFTER), r401()], expect: { kind: 'sign-in' } },
  { name: 'sign_in_401_with_no_date', about: 'a 401 on a device never told of a deletion: sign in again',
    now: PAST, steps: [r401()], expect: { kind: 'sign-in' } },
  { name: 'status_pending_sets_the_date', about: 'GET pending:true remembers its date without pausing anything (nothing was refused); a 401 past it asks GET, refused too: deleted',
    now: PAST, steps: [get({ pending: true, shopName: 'Najd Prints', requestedAt: '2026-12-09T09:00:00.000Z', deleteAfter: AFTER, canCancel: true }), r401(), check(401)],
    expect: { kind: 'deleted', readOnly: false } },
  { name: 'status_date_later_than_423', about: 'the GET date is later than the 423\'s (#276): the later one is kept; a 401 between the two is a sign-in',
    now: PAST, steps: [r423(AFTER), get({ pending: true, deleteAfter: LATER, canCancel: false }), r401()], expect: { kind: 'sign-in', deleteAfter: LATER, paused: true } },
  { name: 'cancelled_clears', about: 'GET pending:false (cancelled): the memo is cleared, pushes resume, a later 401 is a sign-in',
    now: PAST, steps: [r423(AFTER), get({ pending: false }), r401()], expect: { kind: 'sign-in', deleteAfter: null, readOnly: false, paused: false } },
  { name: 'wrong_password_on_delete', about: 'the delete POST\'s 401 reason "password" is the wrong password, even after a remembered date',
    now: PAST, steps: [r423(AFTER), Object.assign(r401('password'), { route: 'delete-shop' })], expect: { kind: 'wrong-password' } },
  { name: 'password_reason_elsewhere', about: 'a 401 "password" on any other route is not the delete dialog\'s: sign in again',
    now: BEFORE, steps: [r401('password')], expect: { kind: 'sign-in' } },
  { name: 'other_423_is_not_ours', about: 'a 423 for another reason changes nothing',
    now: BEFORE, steps: [{ answer: { status: 423, body: { error: 'Locked', reason: 'other' } } }], expect: { kind: null, readOnly: false, paused: false } },
  { name: '423_without_a_date', about: 'a 423 with no readable date: read-only, held RECHECK_MS (not tried on every edit)',
    now: BEFORE, steps: [r423('soon')], expect: { kind: 'deleting', readOnly: true, deleteAfter: null, paused: true } },
  { name: 'dead_token_past_the_date', about: 'the shop still exists but this device\'s token died past a remembered date: the check GET is refused with the same token, so it READS as deleted, and the screen offers signing in again first',
    now: PAST, steps: [get({ pending: true, deleteAfter: AFTER, canCancel: true }), r401(), check(401, { error: 'Invalid token or unknown shop' })], expect: { kind: 'deleted', offerSignIn: true } },
];

const REFUSALS = [
  [400, { error: 'Type the shop name', reason: 'shop-name' }, 'name'],
  [400, { error: 'Confirm', reason: 'confirm-name' }, 'name'],
  [401, { error: 'Wrong password', reason: 'password' }, 'password'],
  [403, { error: 'Only the owner can do that', reason: 'owner-only' }, 'owner'],
  [409, { error: 'x', reason: 'account-required' }, 'account-required'],
  [409, { error: 'x', reason: 'already-pending', deleteAfter: AFTER }, 'already-pending'],
  [409, { error: 'x', reason: 'payment-open' }, 'payment-open'],
  [409, { error: 'x', reason: 'deleting-now' }, 'deleting-now'],
  [409, { error: 'x', reason: 'something-new' }, 'failed'],
  [429, { error: 'Too many', reason: 'shop-delete-rate' }, 'rate'],
  [500, { error: 'boom' }, 'failed'],
];

function run(c) {
  let memo = D.blank();
  const after = [];
  for (const st of c.steps) {
    let kind = null;
    if (st.status) memo = D.fromStatus(memo, st.status);
    else if (st.accepted) memo = D.accepted(memo);
    let offer = false;
    if (st.check) { const r = D.afterCheck(memo, st.check, { now: st.at || c.now }); kind = r.kind; memo = r.memo; offer = r.offerSignIn === true; }
    else if (st.answer) { const r = D.classify(memo, st.answer, { now: st.at || c.now, route: st.route }); kind = r.kind; memo = r.memo; }
    after.push(Object.assign({ kind, memo, paused: D.pushesPaused(memo, c.now), resumeInMs: D.resumeInMs(memo, c.now) }, offer ? { offerSignIn: true } : {}));
  }
  return after;
}

function build() {
  const vectors = CASES.map((c) => {
    const after = run(c);
    const end = after[after.length - 1];
    const got = { kind: end.kind, readOnly: end.memo.readOnly, deleteAfter: end.memo.deleteAfter, paused: end.paused, offerSignIn: end.offerSignIn === true };
    for (const [k, want] of Object.entries(c.expect)) {
      if (got[k] !== want) throw new Error(`${c.name}: ${k} is ${JSON.stringify(got[k])}, the rule says ${JSON.stringify(want)}`);
    }
    return { name: c.name, about: c.about, now: c.now, steps: c.steps, after };
  });
  const refusals = REFUSALS.map(([status, body, want]) => {
    const key = D.refusalKey({ status, body });
    if (key !== want) throw new Error(`refusal ${status} ${body.reason}: ${key}, the rule says ${want}`);
    return { status, body, key };
  });
  return {
    about: 'A Khayt Cloud shop WAITING TO BE DELETED, or deleted (khayt-cloud #267/#268). Written by scripts/write-cloud-shop-deletion-vectors.js from '
      + 'lib/cloud-shop-deletion.js; do not edit by hand. Each case is a story on one device\'s memo { deleteAfter, readOnly }, starting blank: a step is a cloud '
      + '`answer` { status, body } read by classify (with `route` "delete-shop" for the POST that asks), or a GET /v1/account/delete-shop `status` body read by '
      + 'fromStatus, or `accepted` (a 2xx the cloud took: accepted() forgets the memo), or `check` { status, body }: the GET asked after a "check", read by '
      + 'afterCheck (a "deleted" there carries offerSignIn: the same dead token looks like a deleted shop). A step may carry `at`: the moment it '
      + 'was answered, when not the case\'s `now`. A 423 at or after its own date sets memo.heldUntil (now + 30 min): paused until the later of the two. '
      + '`after` is the kind each step means (deleting, check, deleted, wrong-password, sign-in or null; null for a status or accepted step), the memo, and at the '
      + 'case\'s `now` whether pushes are paused and for how many ms. `refusals`: the word key (cloud.del.err.<key>) for each refused delete POST.',
    vectors,
    refusals,
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('cloud-shop-deletion-vectors.json is stale: run node scripts/write-cloud-shop-deletion-vectors.js'); process.exit(1); }
  console.log('cloud-shop-deletion vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + path.relative(process.cwd(), OUT));
}
