'use strict';
// The reference delta server the cloud tests run against (moved out of test/cloud-delta-push.test.js
// so test/sync-tie-stamp.test.js drives the same one). `tieStamp: true` adds the shop's answer the
// cloud gives when every device in it settles ties by stamping (lib/sync.js applyDeltas stampTies).

/**
 * A delta-capable server: one base blob per shop plus an ordered chain of
 * opaque deltas. It never decrypts anything.
 */
function makeDeltaServer({ takesDeltas = true, gatedShops = null, gateStatus = 404, chainCap = Infinity, tieStamp = false } = {}) {
  const base = new Map();     // shopId -> { rev, ciphertext }
  const chain = new Map();    // shopId -> [{ rev, ciphertext }]
  const bytes = { blob: 0, delta: 0, pull: 0 };
  return {
    bytes,
    async handle({ method, path: rawPath, body }) {
      const [p, query] = String(rawPath).split('?');
      const d = String(p).match(/^\/v1\/shops\/([^/]+)\/deltas$/);
      if (d) {
        if (!takesDeltas) return { status: 404 };       // a Phase 1 server
        if (method !== 'POST') return { status: 405 };
        const shopId = d[1];
        // The per-shop gate of §4: this server takes deltas, just not for a shop
        // that still has a blob-only device attached. `gateStatus` is what the
        // desktop turns out to be sensitive to — see the last two tests here.
        if (gatedShops && gatedShops.has(shopId)) return { status: gateStatus };
        const head = headRev(shopId);
        if ((body.baseRev | 0) !== head) return { status: 409, body: { rev: head } };
        // Chain full. The real servers have three triggers and one of them — the
        // plan's size — is invisible to the desktop, so a bare count stands in
        // for "the server decided" here (docs/api-contract.md, POST /deltas).
        if ((chain.get(shopId) || []).length >= chainCap) return { status: 409, body: { rev: head, compact: true } };
        const rev = head + 1;
        const arr = chain.get(shopId) || [];
        arr.push({ rev, ciphertext: body.ciphertext });
        chain.set(shopId, arr);
        bytes.delta += JSON.stringify(body).length;
        return { status: 200, body: { rev, deltaCount: arr.length } };
      }
      const m = String(p).match(/^\/v1\/shops\/([^/]+)\/store$/);
      if (!m) return { status: 404 };
      const shopId = m[1];
      if (method === 'GET') {
        const b = base.get(shopId);
        if (!b) return { status: 204 };
        // `?since={rev}`: only entries newer than that rev, and the base only
        // when the caller is actually behind it. Mirrors index.php — including
        // the part that is easy to get wrong, that `rev` is the head of the
        // WHOLE chain and never of the filtered slice. A caller that is already
        // current gets no deltas back and must still be told the rev it is
        // current WITH, or its next push guards on a stale head and 409s.
        const sinceRaw = new URLSearchParams(query || '').get('since');
        const since = (sinceRaw === null || sinceRaw === '') ? null : (sinceRaw | 0);
        const deltas = (chain.get(shopId) || []).filter((x) => x.rev > (since === null ? 0 : since));
        const out = { rev: headRev(shopId), deltas };
        if (tieStamp) out.tieStamp = true;
        if (since === null || since < b.rev) out.ciphertext = b.ciphertext;
        bytes.pull += JSON.stringify(out).length;
        return { status: 200, body: out };
      }
      if (method === 'PUT') {
        const head = headRev(shopId);
        if ((body.baseRev | 0) !== head) return { status: 409, body: { rev: head } };
        const rev = head + 1;
        base.set(shopId, { rev, ciphertext: body.ciphertext });
        chain.set(shopId, []);                           // a full push compacts
        bytes.blob += JSON.stringify(body).length;
        return { status: 200, body: { rev } };
      }
      return { status: 405 };
    },
    /** Head = base rev, advanced by every delta appended after it. */
    chainLength(shopId) { return (chain.get(shopId) || []).length; },
    /** The shop has no store here any more — a reset, or a move to a new host. */
    wipe(shopId) { base.delete(shopId); chain.delete(shopId); },
  };

  function headRev(shopId) {
    const arr = chain.get(shopId) || [];
    if (arr.length) return arr[arr.length - 1].rev;
    return base.has(shopId) ? base.get(shopId).rev : 0;
  }
}

module.exports = { makeDeltaServer };
