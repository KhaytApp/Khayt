'use strict';
/**
 * Named losses: what a cloud merge took from this book, kept on disk (main process only).
 *
 * lib/sync.js lossesFromConflicts names them ({ kind, collection, recordId, record, replacedBy });
 * this keeps them in `sync-conflicts/` beside the book, one file per merge, as the Mac's
 * SyncLosses does (mac/KhaytCore/Sources/KhaytApp/SyncSafety.swift): `sync-<UTC time>.json`
 * holding { at, losses }, never synced, kept 60 days and at most 200 files. The desktop writes the
 * file sealed (encryptForDisk), as it keeps its restore points: these are whole customer records.
 */

const KEEP_DAYS = 60;
const KEEP_FILES = 200;
const MAX_LOSSES = 500;
const KINDS = new Set(['replaced', 'removed']);

/** The losses worth keeping out of what the renderer sent, or null when it is not a list. */
function cleanLosses(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const l of list.slice(0, MAX_LOSSES)) {
    if (!l || typeof l !== 'object' || !KINDS.has(l.kind)) continue;
    if (typeof l.collection !== 'string' || !/^_?[A-Za-z][A-Za-z0-9_]{0,63}$/.test(l.collection)) continue;
    if (typeof l.recordId !== 'string' || !l.recordId || l.recordId.length > 200) continue;
    if (!l.record || typeof l.record !== 'object' || Array.isArray(l.record)) continue;
    out.push({ kind: l.kind, collection: l.collection, recordId: l.recordId, record: l.record,
      replacedBy: l.replacedBy && typeof l.replacedBy === 'object' && !Array.isArray(l.replacedBy) ? l.replacedBy : null });
  }
  return out;
}

/** `sync-2026-12-06T09-30-00-000Z.json`, the Mac's name for one merge's file. */
function fileName(now) {
  return 'sync-' + new Date(now).toISOString().replace(/:/g, '-').replace('.', '-') + '.json';
}

/** The file names to drop: older than KEEP_DAYS, then the oldest beyond KEEP_FILES; `keep` never. */
function toPrune(names, now, keep) {
  const oldest = new Date(now).getTime() - KEEP_DAYS * 86400000;
  const at = (n) => {
    const m = /^sync-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.json$/.exec(n);
    return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : NaN;
  };
  const files = names.filter((n) => Number.isFinite(at(n))).sort().reverse();   // newest first
  const drop = [];
  let kept = 0;
  for (const n of files) {
    if (n === keep) { kept++; continue; }
    if (at(n) < oldest || kept >= KEEP_FILES) drop.push(n); else kept++;
  }
  return drop;
}

module.exports = { cleanLosses, fileName, toPrune, KEEP_DAYS, KEEP_FILES, MAX_LOSSES };
