'use strict';
/**
 * ONE PHONE JOB, THREE COMPUTERS, ANY ORDER OF SYNC (Fable's gossip check on #3520, made permanent).
 *
 * Three copies of one job, each numbered on arrival by its own computer, gossip in random pairs
 * through the merge the desktop runs (last writer wins by rev, then lib/order-new.js keepNumbers with
 * the copy the write brought). Every run must CONVERGE (all three end alike) and LOSE NO NUMBER
 * UNRECORDED: every number given is the one that stands, or is written down as voided, or is the one
 * the renumber tool replaced (`renumberedFrom`, or a voided row's `replaced`). Seeded, so a failure replays.
 *
 * Three mixes: plain; with `renumberedFrom` naming a number none of the copies holds (Fable's); and a
 * REAL renumber, a copy renumbered from another copy's number keeping its issue moment and computer,
 * as lib/order-new.js renumber does. Some copies are on paper (ZATCA accepted, or a credit note).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const L = (f) => require(path.join(__dirname, '..', 'lib', f));
global.KhaytCurrencies = L('currencies.js');
global.KhaytTax = L('tax.js');
global.KhaytBusinessScope = L('business-scope.js');
global.KhaytPaymentTerms = L('payment-terms.js');
const N = L('order-new.js');
global.KhaytOrderNew = N;

const clone = (v) => JSON.parse(JSON.stringify(v));
const RUNS = Number(process.env.GOSSIP_RUNS) || 300;   // GOSSIP_RUNS=4000 for Fable's size

function lcg(seed) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
}

function recv(cur, inc) {
  const take = inc.rev > cur.rev || (inc.rev === cur.rev && JSON.stringify(inc) !== JSON.stringify(cur) && String(inc.updatedAt) > String(cur.updatedAt));
  const log = [take ? clone(inc) : clone(cur)];
  const kept = N.keepNumbers(log, [clone(cur)], { incoming: [clone(inc)] });
  const out = log[0];
  if (kept.length && JSON.stringify(out) !== JSON.stringify(take ? inc : cur)) out.rev = Math.max(cur.rev, inc.rev) + 1;
  return out;
}

const key = (o) => JSON.stringify([o.invoiceNumber, o.renumberedFrom || null, (o.voidedNumbers || []).map((v) => v.number + (v.used ? 'u' : '') + (v.accounts ? 'a' : '') + (v.zatca ? 'z' : '')),
  o.accountingPushedAt || null, o.accountingPushedFor || null, (o.zatcaSubmission || {}).status || null, o.zatcaSubmittedFor || null]);

function trial(rnd, mix, flag = true) {
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const ats = ['2026-12-20T08:00:00.000Z', '2026-12-21T08:00:00.000Z', '2026-12-22T08:00:00.000Z', null, '2026-12-20T08:00:00.000Z'];
  const mk = (i) => {
    const n = 'INV-2026-00' + (10 + i);
    const o = { id: 'X', invoiceNumber: n, invoiceNum: n, ...(flag ? { numberedOnArrival: true } : {}), rev: 1 + Math.floor(rnd() * 3), updatedAt: 'u' + i };
    const at = pick(ats);
    if (at !== null) { o.issuedAt = at; o.issueDate = at.slice(0, 10); o.numberedBy = 'comp' + i; }
    const used = pick([null, null, null, 'z', 'cn', 'qr', 'acc']);
    if (used === 'z') o.zatcaSubmission = { status: 'accepted' };
    if (used === 'qr') o.invoiceQr = { text: 'q' + i };
    if (used === 'acc') o.accountingPushedAt = `2026-12-22T1${i}:00:00.000Z`;
    if (used === 'cn') o.creditNotes = [{ id: 'n' + i, issuedAt: '2026-12-22' }];
    if (mix === 'foreign' && rnd() < 0.3) o.renumberedFrom = 'INV-2026-0099';
    return o;
  };
  const reps = [0, 1, 2].map(mk);
  if (mix === 'real' && rnd() < 0.7) {
    // Copy 2 is copy 0 renumbered on its own computer: a new number, the old one in renumberedFrom,
    // the issue moment and computer kept, a higher rev; its paper status is copy 0's.
    const src = reps[0];
    const r = clone(src);
    r.invoiceNumber = r.invoiceNum = 'INV-2026-0050';
    r.renumberedFrom = src.invoiceNumber;
    r.rev = src.rev + 1;
    r.updatedAt = 'u9';
    reps[2] = r;
  }
  const start = clone(reps);
  let steps = 0, quiet = 0;
  while (quiet < 60 && steps < 3000) {
    const a = Math.floor(rnd() * 3), b = (a + 1 + Math.floor(rnd() * 2)) % 3;
    const before = JSON.stringify(reps[b]);
    reps[b] = recv(reps[b], reps[a]);
    quiet = JSON.stringify(reps[b]) === before ? quiet + 1 : 0;
    steps++;
  }
  const fin = reps[0];
  const accounted = new Set([fin.invoiceNumber, fin.renumberedFrom].concat(...(fin.voidedNumbers || []).map((v) => [v.number, v.replaced])));
  const lost = [...new Set(start.map((o) => o.invoiceNumber))].filter((n) => !accounted.has(n));
  // What says the job was sent is never lost, whichever copy had it (Fable F1).
  const unsent = (start.some((o) => o.accountingPushedAt) && !fin.accountingPushedAt) || (start.some((o) => o.zatcaSubmission) && !fin.zatcaSubmission);
  return { unsent, converged: new Set(reps.map(key)).size === 1 && steps < 3000, lost, start, fin };
}

// Any job since Dec 24, not only a phone's (`flag` false).
for (const [mix, seed, flag] of [['plain', 1, true], ['foreign', 2, true], ['real', 3, true], ['plain', 4, false], ['foreign', 5, false], ['real', 6, false]]) {
  test(`gossip (${flag ? 'phone' : 'other'} jobs, ${mix} renumberedFrom mix): ${RUNS} seeded runs converge and lose no number unrecorded`, () => {
    const rnd = lcg(seed);
    for (let t = 0; t < RUNS; t++) {
      const r = trial(rnd, mix, flag);
      const at = () => `run ${t}: ${JSON.stringify(r.start.map((o) => [o.invoiceNumber, o.rev, o.issuedAt || null, o.renumberedFrom || null]))} -> ${key(r.fin)}`;
      assert.ok(r.converged, 'did not converge, ' + at());
      assert.ok(!r.unsent, 'a send forgotten, ' + at());
      assert.deepEqual(r.lost, [], 'a number lost unrecorded, ' + at());
    }
  });
}

test('Fable\'s re-check example: B adopts 0042 and renumbers it to 0050; A returns with 0009; 0050 stands, 0009 voided, either way', () => {
  const b = { id: 'X', invoiceNumber: 'INV-2026-0050', invoiceNum: 'INV-2026-0050', numberedOnArrival: true, renumberedFrom: 'INV-2026-0042',
    issuedAt: '2026-12-20T08:00:00.000Z', issueDate: '2026-12-20', numberedBy: 'compB', rev: 5 };
  const a = { id: 'X', invoiceNumber: 'INV-2026-0009', invoiceNum: 'INV-2026-0009', numberedOnArrival: true,
    issuedAt: '2026-12-21T10:00:00.000Z', issueDate: '2026-12-21', numberedBy: 'compA', rev: 3 };
  for (const [cur, inc] of [[a, b], [b, a]]) {
    const out = recv(clone(cur), clone(inc));
    assert.equal(out.invoiceNumber, 'INV-2026-0050');
    assert.equal(out.renumberedFrom, 'INV-2026-0042');
    assert.deepEqual(out.voidedNumbers.map((v) => v.number), ['INV-2026-0009']);
  }
});

test('a voided number never comes back on any path: without the flag, or renumbered to it (Fable L10)', () => {
  const held = { id: 'X', invoiceNumber: 'INV-2026-0042', invoiceNum: 'INV-2026-0042', numberedOnArrival: true, issuedAt: '2026-12-20T08:00:00.000Z',
    numberedBy: 'compB', voidedNumbers: [{ number: 'INV-2026-0009', reason: 'duplicate', by: 'compA' }] };
  for (const extra of [{}, { renumberedFrom: 'INV-2026-0042' }, { numberedOnArrival: undefined }]) {
    const inc = Object.assign({ id: 'X', invoiceNumber: 'INV-2026-0009', invoiceNum: 'INV-2026-0009', numberedOnArrival: true }, extra);
    const log = [clone(inc)];
    N.keepNumbers(log, [clone(held)]);
    assert.equal(log[0].invoiceNumber, 'INV-2026-0042', JSON.stringify(extra));
    assert.deepEqual(log[0].voidedNumbers.map((v) => v.number), ['INV-2026-0009'], 'the void row stays');
    // and the book's copy standing on rev, with the voided copy brought: nothing changes
    const log2 = [clone(held)];
    N.keepNumbers(log2, [clone(held)], { incoming: [clone(inc)] });
    assert.equal(log2[0].invoiceNumber, 'INV-2026-0042');
    assert.deepEqual(log2[0].voidedNumbers.map((v) => v.number), ['INV-2026-0009']);
  }
});
