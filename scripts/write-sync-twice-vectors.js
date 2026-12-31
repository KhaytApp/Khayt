'use strict';
/**
 * test/fixtures/sync-twice-vectors.json, shared with the Mac (Dec 24 2026): ONE MERGE WORKED OUT TWICE. The merge
 * learns what the cloud holds as it runs, so a second run on the same book found nothing replaced and a person's
 * edit went without a word. When a merged book isn't written, the host calls KhaytCloudInbox.takeBack(), and the
 * second run names the same edits again.
 *   `synced`  the book as this computer and the cloud last agreed   `book`  the same with this computer's edits
 *   `server`  what the cloud answers                                `want`  what is named, both times
 *   `forgets` true: without takeBack the second run would name fewer (what this file is for)
 * Run: node scripts/write-sync-twice-vectors.js
 */
const fs = require('fs');
const path = require('path');
const S = require('../lib/sync.js') && globalThis.KhaytSync;
require('../lib/cloud-inbox.js');
const Inbox = globalThis.KhaytCloudInbox;
const clone = (o) => JSON.parse(JSON.stringify(o));
const at = (h) => `2026-12-24T${h}:00:00.000Z`;
const job = (rev, h, more) => Object.assign({ id: 'O1', project: 'Vase', price: 100, status: 'pending', rev, updatedAt: at(h) }, more);
const pay = (id, amount) => ({ paymentLog: [{ id, amount, date: at('10') }], paidAmount: amount });
const base = { printLog: [job(3, '08')], clients: [{ id: 'C1', name: 'Ali', rev: 2, updatedAt: at('08') }], tombstones: [] };
const cases = [
  ['a newer copy from the cloud replaces an edit made here', { printLog: [job(4, '10', { notes: 'blue' })] }, { printLog: [job(5, '11', { price: 120 })] }],
  ['the edit was a payment', { printLog: [job(4, '10', pay('p1', 40))] }, { printLog: [job(5, '11')] }],
  ['two edits at one version, the other one saved later', { clients: [{ id: 'C1', name: 'Ali B', rev: 3, updatedAt: at('10') }] }, { clients: [{ id: 'C1', name: 'Ali C', rev: 3, updatedAt: at('11') }] }],
  ['an edit here to a job deleted elsewhere', { printLog: [job(4, '10', { notes: 'blue' })] }, { printLog: [], tombstones: [{ collection: 'printLog', id: 'O1', rev: 3, deletedAt: at('11'), updatedAt: at('11') }] }],
  ['this computer\'s newer copy replaces an edit from another one', { printLog: [job(6, '12', { notes: 'blue' })] }, { printLog: [job(4, '11', pay('p2', 25))] }],
  ['nothing of this computer\'s is replaced: nothing to name', {}, { printLog: [job(4, '11', { price: 120 })] }],
].map(([why, ours, theirs]) => ({ why, synced: clone(base), book: Object.assign(clone(base), ours), server: Object.assign(clone(base), theirs) }));

let n = 0;
/** The case worked out twice: what each run names. `keep`: the first run's memory stays (no takeBack). */
function twice(c, keep) {
  S.setScope('twice-' + (n += 1));
  S.seedIndex(clone(c.synced)); S.markSynced(clone(c.synced)); S.seedIndex(clone(c.book));
  const run = () => Inbox.merge(clone(c.book), clone(c.server), { winnerSends: true }).conflicts
    .map((x) => ({ collection: x.collection, id: x.id, kind: x.kind || 'tie' }));
  const first = run();
  if (!keep) Inbox.takeBack();
  return [first, run()];
}
module.exports = { twice };
if (require.main === module) {
  const out = cases.map((c) => {
    const [a, b] = twice(c);
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${c.why}: ${JSON.stringify([a, b])}`);
    const [, without] = twice(c, true);
    return Object.assign(c, { want: a, forgets: JSON.stringify(without) !== JSON.stringify(a) });
  });
  for (const c of out) console.log(c.why, '|', JSON.stringify(c.want), '| forgets:', c.forgets);
  fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/sync-twice-vectors.json'), JSON.stringify({ cases: out }, null, 1) + '\n');
}
