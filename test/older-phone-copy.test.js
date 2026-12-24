'use strict';
/**
 * AN OLDER PHONE'S COPY OF A JOB TAKES NOTHING AWAY that only a computer writes (Dev Hub, Dec 24): the claim on
 * its invoice number, where the invoice was sent, and the credit notes, which are joined. Over Wi-Fi
 * (lib/lan-store-deltas.js fold) and through the cloud (lib/cloud-inbox.js merge), with a higher revision.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/sync.js');
const N = require('../lib/order-new.js');
const Inbox = require('../lib/cloud-inbox.js');
const Wifi = require('../lib/lan-store-deltas.js');

const clone = (x) => JSON.parse(JSON.stringify(x));
const at = (h) => `2026-12-24T0${h}:00:00.000Z`;
const note = (id, h, amount) => ({ id, amount, issuedAt: at(h) });
const sent = { id: 'J1', status: 'completed', price: 100, rev: 8, updatedAt: at(6), timestamp: '2026-12-01T08:00:00.000Z',
  invoiceNumber: 'INV-2026-0042', invoiceNum: 'INV-2026-0042', accountingPushedAt: at(3),
  zatcaSubmission: { status: 'accepted', invoiceNumber: 'INV-2026-0042', at: at(4) }, zatcaUuid: 'u', creditNotes: [note('C1', 5, 10)] };
const waits = { id: 'J2', status: 'completed', price: 50, rev: 8, updatedAt: at(6), timestamp: '2026-12-02T08:00:00.000Z', quoteAcceptedAt: at(1),
  pendingNumber: true, pendingNumberAt: at(2), pendingNumberBy: 'pcB', pendingNumberClaim: `pcA|${at(1)}`, pendingNumberSeen: at(3) };
const CLAIM = ['pendingNumber', 'pendingNumberAt', 'pendingNumberBy', 'pendingNumberClaim', 'pendingNumberSeen'];
const PROOF = ['accountingPushedAt', 'zatcaSubmission', 'zatcaUuid', 'creditNotes'];
const older = (o, more) => { const r = clone(o); for (const k of [...CLAIM, ...PROOF]) delete r[k]; return Object.assign(r, { rev: 10, updatedAt: at(7), notes: 'phone' }, more); };

const roads = {
  'over Wi-Fi': (held, copies) => {
    const book = { settings: {}, printLog: clone(held), clients: [], tombstones: [] };
    const out = Wifi.fold(book, { deltas: copies.map((record) => ({ collection: 'printLog', record: clone(record) })), tombstones: [] }, { computer: 'pcC', now: at(8), uid: () => 'AL1' });
    assert.ok(!out.status);
    return { log: out.store.printLog, sendsOn: out.numbered };
  },
  'through the cloud': (held, copies) => {
    const book = { settings: {}, printLog: clone(held), tombstones: [] };
    S._resetIndex(); S.seedIndex(book);
    const r = Inbox.merge(book, { settings: {}, printLog: clone(copies), tombstones: [] }, {});
    return { log: book.printLog, sendsOn: r.keptNumbers };
  },
};
for (const [road, take] of Object.entries(roads)) {
  test(`${road}: the claim, the accounts, ZATCA and the credit note stay, and the phone's edit is taken`, () => {
    const { log, sendsOn } = take([sent, waits], [older(sent), older(waits)]);
    const j = (id) => log.find((o) => o.id === id);
    for (const k of PROOF) assert.deepEqual(j('J1')[k], sent[k], k);
    for (const k of CLAIM) assert.deepEqual(j('J2')[k], waits[k], k);
    assert.equal(j('J1').notes, 'phone'); assert.equal(j('J2').notes, 'phone');
    assert.deepEqual([...sendsOn].sort(), ['J1', 'J2'], 'both go back up, or the cloud and the phone keep the copy without them');
  });
  test(`${road}: a credit note the phone issued is joined with the book's, in the order issued`, () => {
    const { log } = take([sent], [older(sent, { creditNotes: [note('C2', 4, 5)] })]);
    assert.deepEqual(log[0].creditNotes, [note('C2', 4, 5), note('C1', 5, 10)]);
  });
  test(`${road}: the phone's copy loses on revision and carried a credit note: joined all the same`, () => {
    const { log } = take([sent], [older(sent, { rev: 7, updatedAt: at(5), creditNotes: [note('C2', 4, 5)] })]);
    assert.deepEqual(log[0].creditNotes.map((n) => n.id), ['C2', 'C1']);
    assert.equal(log[0].notes, undefined);
  });
  test(`${road}: an old job invoiced under its id keeps where it was sent`, () => {
    const old = clone(sent); delete old.invoiceNumber; delete old.invoiceNum;
    const { log } = take([old], [older(old)]);
    for (const k of PROOF) assert.deepEqual(log[0][k], old[k], k);
    assert.equal(log[0].accountingPushedFor, undefined);
  });
  test(`${road}: nothing to put back: the phone's copy as it came, sent on to nobody`, () => {
    const copy = Object.assign(clone(sent), { rev: 10, updatedAt: at(7), notes: 'phone' });
    const { log, sendsOn } = take([sent], [copy]);
    assert.deepEqual(sendsOn, []);
    for (const k of PROOF) assert.deepEqual(log[0][k], sent[k], k);
  });
}
test('a copy without the claim, of a job owed no number any more, takes the claim away', () => {
  const log = [older(waits, { status: 'cancelled' })];
  assert.deepEqual(N.keepWaits(log, [clone(waits)], [older(waits, { status: 'cancelled' })]), { numbered: [], marks: [] });
  assert.equal(log[0].pendingNumber, undefined);
});
