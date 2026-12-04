'use strict';

/**
 * File names that do not destroy the file already there.
 *
 * Two small rules, each of which was missing somewhere a shop's data lives.
 */

/**
 * The shop's calendar day, `YYYY-MM-DD`, in the machine's own time zone.
 *
 * The daily backup was named by `toISOString()` — the UTC day — while the
 * renderer decides whether today's backup has run by comparing that name with
 * the LOCAL day. In Riyadh (UTC+3), from midnight to 03:00 the two disagree:
 * the renderer saw "yesterday's" name, wrote again, and the write landed on
 * yesterday's file, replacing that day's restore point with tonight's state —
 * on every call until 03:00. Naming by the same day the renderer compares
 * against makes one backup per local day, which is what the setting promises.
 */
function localDayName(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * `name` if it is free, otherwise `stem-2.ext`, `stem-3.ext`, … — the first one
 * `taken` says is free. The Mac's ArchiveImport.uniqueName follows the same
 * rule, so the two apps name a second `part.stl` the same way.
 *
 * `taken(name)` answers whether a file of that name already exists; it is
 * injected so this stays pure and testable.
 */
function uniqueName(name, taken) {
  const base = String(name || 'file');
  if (!taken(base)) return base;
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}${ext}`;
    if (!taken(candidate)) return candidate;
  }
}

/** A timestamp safe in a file name on every platform: no `:` and no `.`. */
function fileStamp(d = new Date()) {
  return d.toISOString().replace(/[:.]/g, '-');
}

/**
 * The name a file a customer sent with a request is saved under, in the order-files folder:
 * `<order id>-<time, base 36>-<8 hex>.<ext>`. The random tag is what keeps two files of ONE request
 * apart: a request carries up to five (khayt-cloud #237), taken in a loop, and two with the same
 * extension inside one millisecond had the same name, so the second silently replaced the first.
 * `rand` is 4 random bytes (crypto.randomBytes(4)), injected so this stays pure.
 */
function intakeFileName(orderId, originalName, now, rand) {
  const base = String(originalName || 'model').split(/[\\/]/).pop().slice(0, 200) || 'model';
  const dot = base.lastIndexOf('.');
  const ext = ((dot > 0 ? base.slice(dot + 1) : '').toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin').slice(0, 10);
  const safeId = String(orderId || '').split(/[\\/]/).pop().replace(/[^a-zA-Z0-9_-]/g, '_');
  const tag = Buffer.from(rand || []).toString('hex').padEnd(8, '0').slice(0, 8);
  return `${safeId}-${Number(now || 0).toString(36)}-${tag}.${ext}`;
}

/**
 * Where a backup in the backups folder goes, and whether a good copy already there is kept
 * (#2956 read, Dec 3):
 *   - 'daily' (the automatic one): `YYYY-MM-DD.json`, the local day. The day's first GOOD copy is
 *     KEPT, so the copy taken before the day's edits is never written over with them.
 *   - anything else ('manual', a backup before a restore, an import or an upgrade): ALWAYS a new
 *     file, `YYYY-MM-DDTHHMM.json` at the local minute (`-2`, `-3` within one minute). The shop
 *     asked for a copy of NOW, so it never gets the morning's. These are the pool of time-stamped
 *     copies lib/upgrade-backup.js backupsToDelete prunes (the newest 48), and the
 *     last-backup-date check, which counts only `YYYY-MM-DD.json`, never mistakes one for the
 *     day's automatic backup.
 */
function backupFileFor(kind, d = new Date(), taken = () => false) {
  if (kind === 'daily' || kind == null) return { filename: `${localDayName(d)}.json`, keepIfGood: true };
  const p = (n) => String(n).padStart(2, '0');
  return { filename: uniqueName(`${localDayName(d)}T${p(d.getHours())}${p(d.getMinutes())}.json`, taken), keepIfGood: false };
}

module.exports = { localDayName, uniqueName, fileStamp, intakeFileName, backupFileFor };
