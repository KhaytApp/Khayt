#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for retrying a portal republish that failed (lib/portal-refresh.js republishFailed,
 * republishSettled, republishDue), for the Mac's port. Each step is a failure (with its HTTP status,
 * or none for no answer) or a success, applied to the job in turn; the expected fields after it are
 * what the JavaScript does. Every sequence states the state it is FOR at its end; the generator
 * refuses to write otherwise.
 *
 *   node scripts/write-portal-republish-vectors.js          write test/fixtures/portal-republish-vectors.json
 *   node scripts/write-portal-republish-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
const R = require('../lib/portal-refresh.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'portal-republish-vectors.json');
const T0 = Date.parse('2026-12-05T10:00:00.000Z');
const MIN = 60 * 1000;

const fail = (status, at) => ({ step: 'failed', status: status == null ? null : status, at });
const ok = (at) => ({ step: 'published', at });

const SEQS = [
  { name: 'no answer: retried after 1 min', steps: [fail(null, T0)], for: { owed: true, tries: 1, nextAt: T0 + MIN, gaveUp: false } },
  { name: 'the wait doubles: 1, 2, 4, 8 min', steps: [fail(500, T0), fail(500, T0), fail(500, T0), fail(500, T0)],
    for: { owed: true, tries: 4, nextAt: T0 + 8 * MIN, gaveUp: false } },
  { name: 'the wait caps at 1 h', steps: Array.from({ length: 9 }, () => fail(503, T0)), for: { owed: true, tries: 9, nextAt: T0 + 60 * MIN, gaveUp: false } },
  { name: 'refused (403) four times: still retried', steps: Array.from({ length: 4 }, () => fail(403, T0)), for: { owed: true, tries: 4, nextAt: T0 + 8 * MIN, gaveUp: false } },
  { name: 'refused (4xx) five times running: given up, nothing owed', steps: Array.from({ length: 5 }, () => fail(422, T0)), for: { owed: false, tries: 0, nextAt: null, gaveUp: true } },
  { name: '429 and 408 are not refusals: never given up for them', steps: [fail(429, T0), fail(408, T0), fail(429, T0), fail(408, T0), fail(429, T0), fail(408, T0)],
    for: { owed: true, tries: 6, nextAt: T0 + 32 * MIN, gaveUp: false } },
  { name: 'a non-refusal restarts the refusal count', steps: [fail(403, T0), fail(403, T0), fail(403, T0), fail(403, T0), fail(500, T0), fail(403, T0)],
    for: { owed: true, tries: 6, nextAt: T0 + 32 * MIN, gaveUp: false } },
  { name: 'a success settles everything', steps: [fail(500, T0), fail(403, T0), ok(T0)], for: { owed: false, tries: 0, nextAt: null, gaveUp: false } },
  { name: 'a success after giving up clears the mark', steps: [...Array.from({ length: 5 }, () => fail(400, T0)), ok(T0)], for: { owed: false, tries: 0, nextAt: null, gaveUp: false } },
  { name: 'given up, then refused again: STILL given up, nothing owed (the mark does not flicker)', steps: [...Array.from({ length: 5 }, () => fail(400, T0)), fail(403, T0)],
    for: { owed: false, tries: 0, nextAt: null, gaveUp: true } },
  { name: 'given up, then no answer: retried with the wait, the mark KEPT until a success', steps: [...Array.from({ length: 5 }, () => fail(400, T0)), fail(null, T0)],
    for: { owed: true, tries: 1, nextAt: T0 + MIN, gaveUp: true } },
  { name: 'given up, a 5xx, then a refusal: still given up', steps: [...Array.from({ length: 5 }, () => fail(400, T0)), fail(500, T0), fail(403, T0)],
    for: { owed: false, tries: 0, nextAt: null, gaveUp: true } },
];

const DUE = [
  { name: 'nothing owed: not due', order: {}, now: T0, for: false },
  { name: 'owed, no wait set: due', order: { portalRepublishOwed: true }, now: T0, for: true },
  { name: 'owed, the wait not over: not due', order: { portalRepublishOwed: true, portalRepublishNextAt: T0 + MIN }, now: T0, for: false },
  { name: 'owed, the wait over to the ms: due', order: { portalRepublishOwed: true, portalRepublishNextAt: T0 }, now: T0, for: true },
  { name: 'given up: not due (nothing owed)', order: { portalRepublishGaveUp: true }, now: T0, for: false },
];

// Whose turn it is once a page is due: this computer's own page at once, another's after 15 minutes here.
const TURNS = [
  { name: 'this computer published it last: at once', mine: true, named: true, seenAt: null, now: T0, for: true },
  { name: 'its own page, and no shop name: as it always was', mine: true, named: false, seenAt: null, now: T0, for: true },
  { name: 'another computer\'s page, just seen: not yet', mine: false, named: true, seenAt: T0, now: T0, for: false },
  { name: 'another computer\'s page, still owed after 14:59', mine: false, named: true, seenAt: T0, now: T0 + 15 * MIN - 1, for: false },
  { name: 'another computer\'s page, still owed after 15 min: sent', mine: false, named: true, seenAt: T0, now: T0 + 15 * MIN, for: true },
  { name: 'another computer\'s page and no shop name here: never', mine: false, named: false, seenAt: T0, now: T0 + 600 * MIN, for: false },
  { name: 'another computer\'s page, never seen owed: not yet', mine: false, named: true, seenAt: null, now: T0, for: false },
];

function apply(order, fields) {
  for (const [k, v] of Object.entries(fields)) { if (v === undefined) delete order[k]; else order[k] = v; }
}
const stateOf = (o) => ({ owed: o.portalRepublishOwed === true, tries: o.portalRepublishTries || 0,
  nextAt: o.portalRepublishNextAt == null ? null : o.portalRepublishNextAt, gaveUp: o.portalRepublishGaveUp === true });

function build() {
  const sequences = SEQS.map((s) => {
    const order = {};
    const after = [];
    for (const st of s.steps) {
      apply(order, st.step === 'published' ? R.republishSettled() : R.republishFailed(order, { status: st.status, now: st.at }));
      after.push(stateOf(order));
    }
    const end = after[after.length - 1];
    if (JSON.stringify(end) !== JSON.stringify(s.for)) throw new Error(`${s.name}: ended ${JSON.stringify(end)}, the case is for ${JSON.stringify(s.for)}`);
    return { name: s.name, steps: s.steps, after };
  });
  const due = DUE.map((d) => {
    const got = R.republishDue(d.order, d.now);
    if (got !== d.for) throw new Error(`${d.name}: the rule answered ${got}`);
    return { name: d.name, order: d.order, now: d.now, expect: got };
  });
  const turns = TURNS.map(({ for: want, ...t }) => {
    const got = R.republishTurn(t);
    if (got !== want) throw new Error(`${t.name}: the rule answered ${got}`);
    return { ...t, expect: got };
  });
  return {
    about: 'lib/portal-refresh.js republishFailed / republishSettled / republishDue / republishTurn. Written by scripts/write-portal-republish-vectors.js; do not edit by hand. '
      + 'A failed republish waits 1 min, doubling to a 1 h cap. A refusal is an HTTP 4xx other than 408 and 429; after ' + R.REPUBLISH_GIVE_UP_AFTER
      + ' refusals in a row it stops (gaveUp, owed off); any non-refusal restarts that count. GIVEN UP stays given up until a SUCCESS: a later refusal keeps it (nothing owed), a later non-refusal is retried with the mark kept. A success settles every field. '
      + '`after` is the state after each step: owed, tries, nextAt (ms, null when none), gaveUp. '
      + '`turns`: republishTurn, asked once a page is due: `mine` this computer published it last, `named` it has a shop name, `seenAt` when it first saw the page owed.',
    giveUpAfter: R.REPUBLISH_GIVE_UP_AFTER,
    othersWaitMs: R.REPUBLISH_OTHERS_WAIT_MS,
    sequences,
    due,
    turns,
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('portal-republish-vectors.json is stale: run node scripts/write-portal-republish-vectors.js'); process.exit(1); }
  console.log('portal-republish vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + path.relative(process.cwd(), OUT));
}
