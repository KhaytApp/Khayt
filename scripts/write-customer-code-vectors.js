'use strict';
/**
 * Writes test/fixtures/customer-code-vectors.json: the code of a job's customer link, the same in every app.
 *   codes   the customer key from a shop's data key, and the code of a job from that key (lib/customer-code.js)
 *   merges  two copies of one job meet (lib/sync.js applyDeltas, keepCode): `mine` is on this computer, `cloud` arrives
 *   sends   which jobs go up although the cloud has that very version (tiesToSend)
 * The Mac makes and merges as this does; the iPhone reads a code and keeps it. Made-up keys and jobs only.
 */
const fs = require('fs');
const path = require('path');
const C = require('../lib/customer-code.js');
require('../lib/sync.js');
const S = globalThis.KhaytSync;
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

const KEYS = ['000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'ff'.repeat(32)];
const IDS = ['INV-2026-0042-K7Q2', 'QUO-2026-0007', '1042', 'طلب-٤٢', 'e\u0301', '\u00e9', ' INV-1 ', 'J~1x'];
const codes = KEYS.map((dek) => { const key = C.customerKey(Buffer.from(dek, 'hex')); return { dataKey: dek, customerKey: key.toString('hex'), codes: IDS.map((id) => ({ id, code: C.codeFor(key, id) })) }; });

const T = (h) => `2026-12-25T${String(h).padStart(2, '0')}:00:00.000Z`;
const X = 'aa'.repeat(16), Y = 'bb'.repeat(16), Z = 'cc'.repeat(16);
const job = (m) => clone(Object.assign({ id: 'J1', project: 'Vase', price: 100, rev: 3, updatedAt: T(8) }, m));
const m = (why, mine, cloud) => ({ why, mine: job(mine), cloud: job(cloud) });
const by = (id, h) => ({ cloudPublished: true, portalPageBy: { id, at: T(h) } });
const merges = [
  m('nobody has a code', {}, { rev: 4, updatedAt: T(9) }),
  m('only mine has one, the cloud is newer', { trackingToken: X }, { rev: 4, updatedAt: T(9), price: 120 }),
  m('only mine has one, the cloud is newer and nothing else differs', { trackingToken: X }, { rev: 4, updatedAt: T(9) }),
  m('only the cloud has one, mine is newer', { rev: 4, updatedAt: T(9), price: 120 }, { trackingToken: X }),
  m('only mine has one, the same version, the cloud was saved later', { trackingToken: X }, { updatedAt: T(9), price: 120 }),
  m('only the cloud has one, the same version, mine was saved later', { updatedAt: T(9), price: 120 }, { trackingToken: X }),
  m('only mine has one, the same version saved at the same moment: sent as it is, the version never raised', { trackingToken: X }, {}),
  m('an empty code is none', { trackingToken: X }, { trackingToken: '', rev: 4, updatedAt: T(9) }),
  m('an app up to 4.17.2 wins without the code, and its page is up', { trackingToken: X, ...by('PC-1', 7) }, { rev: 4, updatedAt: T(9), price: 120 }),
  m('two codes, no page: the lower one', { trackingToken: Y }, { trackingToken: X, rev: 4, updatedAt: T(9) }),
  m('two codes, no page, the other way round', { trackingToken: X }, { trackingToken: Y, rev: 4, updatedAt: T(9), price: 120 }),
  m('two codes, one page up: that one, though it is the higher', { trackingToken: Y, ...by('PC-1', 7) }, { trackingToken: X, rev: 4, updatedAt: T(9), price: 120 }),
  m('two codes, two pages: the lower one, with its own publisher', { trackingToken: Y, ...by('PC-1', 9) }, { trackingToken: X, ...by('PC-2', 7), rev: 4, updatedAt: T(9) }),
  m('replaced on purpose, the old page still marked as up', { trackingToken: Z, trackingCodeAt: T(8) }, { trackingToken: X, ...by('PC-2', 7), rev: 5, updatedAt: T(9), price: 120 }),
  m('replaced twice: the later one', { trackingToken: Z, trackingCodeAt: T(9) }, { trackingToken: X, trackingCodeAt: T(8), rev: 5, updatedAt: T(10) }),
  m('replaced, a date nobody can read is no date', { trackingToken: Y, trackingCodeAt: 'soon' }, { trackingToken: X, rev: 4, updatedAt: T(9) }),
  m('replaced here, and an old app wins without a code', { trackingToken: Z, trackingCodeAt: T(8) }, { rev: 5, updatedAt: T(9) }),
  m('an erased customer: the old code never comes back', { client: '', clientErasedAt: T(8), trackingToken: Z, trackingCodeAt: T(8) },
    { client: 'Sara', trackingToken: X, ...by('PC-2', 7), rev: 6, updatedAt: T(9), price: 120 }),
  m('an erased customer, the page still coming down: the code stays until it is', { client: '', clientErasedAt: T(8), trackingToken: X, cloudPublished: false, portalTakedownPending: true, rev: 4, updatedAt: T(9) },
    { client: 'Sara', trackingToken: X, ...by('PC-2', 7) }),
  m('a job put back after a delete keeps the code it had, whatever its id gives', { id: 'J2-new', trackingToken: Y }, { id: 'J2-new', rev: 4, updatedAt: T(9), price: 120 }),
  m('a phone\'s edit that waited while a computer made the code', { trackingToken: X, rev: 4, updatedAt: T(9) }, { rev: 4, updatedAt: T(10), notes: 'call first' }),
  m('a phone\'s edit that arrived, its answer lost, sent once more', { trackingToken: X, rev: 5, updatedAt: T(10), notes: 'call first' }, { rev: 4, updatedAt: T(9), notes: 'call first' }),
];

function merge(x) {
  S.setScope('code-' + Math.random());
  const book = { printLog: [clone(x.mine)], tombstones: [] };
  S.seedIndex(book); S.markSynced(book);
  const r = S.applyDeltas(book, { deltas: [{ collection: 'printLog', record: clone(x.cloud) }], tombstones: [] }, { winnerSends: true });
  const o = book.printLog[0];
  const lost = (r.codes || [])[0];
  return clone({
    code: o.trackingToken || null, codeAt: o.trackingCodeAt || null, published: o.cloudPublished === true, publisher: (o.portalPageBy || {}).id || null, price: o.price, rev: o.rev, updatedAt: o.updatedAt,
    // The code that went: the computer that published its page takes it down.
    lostCode: lost ? lost.lost.trackingToken : null, lostPageBy: lost && lost.lost.cloudPublished === true ? (lost.lost.portalPageBy || {}).id || null : null,
    // At the version the cloud has: only "send it as it is" gets it there.
    sendAsItIs: (r.resend || []).some((s) => s.id === x.mine.id),
  });
}

const s = (why, mine, cloud) => ({ why, mine: job(mine), cloud: job(cloud) });
const sends = [
  s('the cloud lacks the code', { trackingToken: X }, {}),
  s('it has it', { trackingToken: X }, { trackingToken: X }),
  s('mine lacks it: a merge brings it, nothing is sent', {}, { trackingToken: X }),
  s('two codes, mine is the one that stands', { trackingToken: X }, { trackingToken: Y }),
  s('two codes, the cloud\'s is', { trackingToken: Y }, { trackingToken: X }),
  s('something else differs too, saved at the same moment: as before', { trackingToken: X, price: 120 }, {}),
  s('another version: sent as every edit is', { trackingToken: X, rev: 4 }, {}),
];
const send = (x) => S.tiesToSend({ printLog: [clone(x.mine)], tombstones: [] }, { printLog: [clone(x.cloud)] }).length === 1;

module.exports = { merge, send };
if (require.main === module) {
  const out = { codes, merges: merges.map((x) => ({ ...x, then: merge(x), turned: merge({ mine: x.cloud, cloud: x.mine }) })), sends: sends.map((x) => ({ ...x, send: send(x) })) };
  fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/customer-code-vectors.json'), JSON.stringify(out, null, 1) + '\n');
  for (const x of out.merges) {
    const f = (r) => `${(r.code || '-').slice(0, 2)} ${r.published ? 'up:' + r.publisher : '-'} rev${r.rev} ${r.price} lost:${(r.lostCode || '-').slice(0, 2)}/${r.lostPageBy || '-'} ${r.sendAsItIs ? 'SEND' : ''}`;
    if (process.env.SHOW) console.log(x.why, '\n   ', f(x.then), ' | ', f(x.turned));
  }
}
