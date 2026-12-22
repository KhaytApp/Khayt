'use strict';
/**
 * Whether a full wipe may go ahead, decided in the MAIN process from the book
 * on disk. The window asks for the PIN first (renderer/app-security.js
 * verifyDestructiveGate), but main took its word for it.
 *
 *   - no book on disk: nothing to protect;
 *   - a book that cannot be read: refused, since it may be locked;
 *   - app security on (a recovery code exists): the owner's PIN, or the
 *     recovery code, checked by main within the last two minutes;
 *   - only the operator lock on: the owner is the one signed in;
 *   - neither: allowed, as before.
 *
 * Cases: test/fixtures/wipe-gate-vectors.json.
 */
const Rbac = require('../rbac.js');
const { activeRole, migrateLegacyOwner } = require('./printer-permission.js');

const PROOF_FOR_MS = 2 * 60 * 1000;

/** The check main just passed was the owner's own PIN, or the shop's recovery code. */
function provesOwner(disk, stored, forOperatorId) {
  if (!disk || typeof stored !== 'string' || !stored) return false;
  const st = disk.settings || {};
  if (stored === st.recoveryCodeHash || stored === st.adminPinHash) return true;
  // A book from before access levels: whoever the lock would make the owner.
  const { operators } = migrateLegacyOwner({ ...disk, settings: { ...st, operatorLockEnabled: true } }).store;
  const op = (Array.isArray(operators) ? operators : []).find((o) => o && o.id === forOperatorId);
  return !!op && op.active !== false && op.pinHash === stored
    && (op.roleKey || Rbac.roleFromLegacy(op.role, { hasLock: true })) === 'owner';
}

/**
 * @param {{ existed: boolean, data: object|null }} book  what is on disk
 * @param {number} provenAt  when provesOwner last said yes (0: never, or spent)
 * @param {number} now
 * @returns {{ ok: true } | { ok: false, error: 'unreadable'|'owner_only'|'owner_sign_in' }}
 */
function mayWipe(book, provenAt, now) {
  if (!book || (!book.data && book.existed !== false)) return { ok: false, error: 'unreadable' };
  if (!book.data) return { ok: true };
  const st = book.data.settings || {};
  const age = now - (Number(provenAt) || 0);
  if (provenAt && age >= 0 && age < PROOF_FOR_MS) return { ok: true };
  if (st.securityEnabled && st.recoveryCodeHash) return { ok: false, error: 'owner_only' };
  if (!st.operatorLockEnabled) return { ok: true };
  const { role } = activeRole(book.data);
  return role && Rbac.can(role, 'destructive', 'create', { lockEnabled: true }) ? { ok: true } : { ok: false, error: 'owner_sign_in' };
}

module.exports = { provesOwner, mayWipe, PROOF_FOR_MS };
