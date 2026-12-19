'use strict';
/**
 * Team › "Can watch cameras": the owner's per-member switch in Khayt Cloud
 * (khayt-cloud #295 + #296, docs/api-contract.md "Remote camera" and
 * "GET /members"), in one place for every app that shows the Team list.
 *
 * The switch holds VIEWERS only, and is off until the owner turns it on: a
 * viewer key is also what a storefront server holds. Owner, manager and
 * operator always may, whatever it says, so their rows say "always" and carry
 * no switch. Only the owner (their own sign-in, or the shop key) may change
 * it; anyone else sees where it stands and cannot move it.
 *
 *   PUT /v1/shops/{shopId}/members/{email}/cameras  { "allowed": true | false }
 *   200 { ok, email, role, allowed }   401   403 owner-only
 *   400 (not a boolean) | 400 reason:"owner"   404 no-member   405
 *
 * The desktop uses this module; the Mac and the iPhone port it in Swift, held
 * to test/fixtures/member-cameras-vectors.json (scripts/write-member-cameras-vectors.js).
 *
 * Pure: no I/O, no DOM, no clock.
 */
(function (global) {
  /** Roles the switch never holds: they may always watch. */
  const ALWAYS = Object.freeze(['owner', 'manager', 'operator']);

  /** Every refusal `answer` can give, and the i18n key of its words (spelled out, so a reader can find them). */
  const SAY = Object.freeze({
    signed_out: 'mcam.err_signed_out',
    owner_only: 'mcam.err_owner_only',
    bad_value: 'mcam.err_bad_value',
    is_owner: 'mcam.err_is_owner',
    no_member: 'mcam.err_no_member',
    offline: 'mcam.err_offline',
    server: 'mcam.err_server',
    unexpected: 'mcam.err_unexpected',
  });
  const CODES = Object.freeze(Object.keys(SAY));

  const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const lower = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

  /**
   * What a member's row shows, for the person looking at the list.
   * `member`: a row of GET /members. `myRole`: the signed-in role on this computer.
   *   { kind: 'switch', on, editable }  a viewer
   *   { kind: 'always' }                owner, manager, operator
   *   { kind: 'none' }                  a server that does not send `canWatchCameras`, or a role it does not know
   */
  function cell(member, myRole) {
    if (!isObject(member) || typeof member.canWatchCameras !== 'boolean') return { kind: 'none' };
    if (member.role === 'viewer') return { kind: 'switch', on: member.canWatchCameras, editable: myRole === 'owner' };
    if (ALWAYS.indexOf(member.role) !== -1) return { kind: 'always' };
    return { kind: 'none' };
  }

  /** The PUT body: a JSON boolean, never a string or a number. null when `allowed` is not one. */
  function body(allowed) {
    return typeof allowed === 'boolean' ? { allowed } : null;
  }

  /**
   * The server's answer to the PUT, as the row reads it. `status` 0 (or not a
   * number) means no answer reached us.
   *   { ok: true, email, role, canWatchCameras }   the row takes these, never its own guess
   *   { ok: false, code, say, reread }             `say` is the i18n key; `reread`: read GET /members again
   */
  function answer(status, resBody, sentEmail) {
    const b = isObject(resBody) ? resBody : {};
    const no = (code) => ({ ok: false, code, say: SAY[code], reread: code === 'no_member' });
    if (typeof status !== 'number' || !Number.isFinite(status) || status <= 0) return no('offline');
    if (status === 200) {
      if (b.ok !== true || typeof b.allowed !== 'boolean') return no('unexpected');
      const role = typeof b.role === 'string' ? b.role : null;
      const email = typeof b.email === 'string' && b.email ? b.email : (typeof sentEmail === 'string' ? sentEmail : '');
      // Stored for any member, but it holds viewers only: anyone else may always watch.
      const canWatchCameras = role === 'viewer' ? b.allowed : (ALWAYS.indexOf(role) !== -1 ? true : b.allowed);
      return { ok: true, email, role, canWatchCameras };
    }
    if (status === 401) return no('signed_out');
    if (status === 403) return no('owner_only');
    if (status === 400) return no(b.reason === 'owner' ? 'is_owner' : 'bad_value');
    if (status === 404) return no('no_member');
    if (status >= 500) return no('server');
    return no('unexpected');
  }

  /**
   * The list after an answer: an `ok` answer sets that member's
   * `canWatchCameras` (the address matched in any case, as the server does);
   * a refusal changes nothing (a `no_member` is followed by a fresh read).
   * Returns a new array; the rows handed in are not touched.
   */
  function apply(members, a) {
    const list = Array.isArray(members) ? members : [];
    if (!isObject(a) || a.ok !== true) return list.slice();
    const key = lower(a.email);
    return list.map((m) => (isObject(m) && key && lower(m.email) === key
      ? Object.assign({}, m, { canWatchCameras: a.canWatchCameras }) : m));
  }

  const api = { ALWAYS, CODES, SAY, cell, body, answer, apply };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytMemberCameras = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
