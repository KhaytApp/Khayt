'use strict';
/**
 * Settings ▸ Khayt Cloud: "Your shop's data". Download export, Delete this shop in 14 days, the banner
 * while a deletion waits, the read-only line after a refused write, and the line after the shop is
 * deleted (Figma 7Iqw0GcrLLRW7CLDEhTa1P page 260:151, signed off Dec 9; khayt-cloud #267/#268).
 *
 * The rules are lib/cloud-shop-deletion.js (KhaytCloudShopDeletion), whose vectors the Mac and the
 * phone run too; the book sync's side is renderer/cloud-sync.js (shopDeletion, shopDeletionStatus).
 * What this device knows of the deletion (its date, read-only) is kept HERE, in localStorage per cloud
 * and shop, never in the book: it describes this device's account, and a value in the book would sync.
 * A 401 never clears anything local.
 */
(function (global) {
  const D = () => global.KhaytCloudShopDeletion || null;
  const S = () => global.KhaytCloudSync || null;
  let lastStatus = null;   // the last GET /v1/account/delete-shop body seen this session, per key
  let lastKey = '';

  function keyFor(c) { return 'khayt.cloud.shopDeletion.' + String((c && c.url) || '') + '|' + String((c && c.shopId) || ''); }
  /** The device-local memo store the book sync is handed (cloudSyncDeps().deletion). */
  function memoStore(getCloud) {
    return {
      get() { try { return JSON.parse(localStorage.getItem(keyFor(getCloud())) || 'null'); } catch (e) { return null; } },
      set(m) { try { localStorage.setItem(keyFor(getCloud()), JSON.stringify(m || null)); } catch (e) { /* private mode */ } },
    };
  }

  function esc(s) { return typeof escapeHtml === 'function' ? escapeHtml(s) : String(s == null ? '' : s); }
  function tr(k, vars) { return typeof t === 'function' ? t(k, vars) : k; }
  /** The date in the shop's language; Arabic keeps Latin digits (localeTag's -u-nu-latn). */
  function day(iso) {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '';
    const tag = typeof localeTag === 'function' ? localeTag() : 'en-US';
    try { return d.toLocaleDateString(tag, { year: 'numeric', month: 'long', day: 'numeric' }); } catch (e) { return iso.slice(0, 10); }
  }
  const isOwner = (c) => ((c && c.role) || 'owner') === 'owner';

  /** What to show: 'deleted' | 'pending' | 'readonly' | 'normal', with the date to show. */
  function stateOf(c) {
    const sync = S();
    const st = sync && sync.shopDeletion ? sync.shopDeletion() : { deleted: false, readOnly: false, deleteAfter: null };
    const memo = memoStore(() => c).get() || {};
    if (st.deleted || (lastStatus && lastStatus.deleted)) return { kind: 'deleted' };
    if (lastStatus && lastStatus.key === keyFor(c) && lastStatus.body && lastStatus.body.pending === true) {
      return { kind: 'pending', date: lastStatus.body.deleteAfter, canCancel: lastStatus.body.canCancel === true };
    }
    if (st.readOnly || (D() && D().pushesPaused(memo, Date.now()))) return { kind: 'readonly', date: memo.deleteAfter || st.deleteAfter };
    return { kind: 'normal' };
  }

  function html(c) {
    const s = stateOf(c);
    const helper = (k) => `<p style="font-size:11.5px;color:var(--text-muted);margin:6px 0 0;">${esc(tr(k))}</p>`;
    const line = (txt, tone) => `<p role="status" style="font-size:12.5px;margin:0 0 8px;padding:7px 10px;border-radius:6px;${tone === 'danger'
      ? 'background:color-mix(in srgb, var(--danger,#dc2626) 10%, transparent);border:1px solid color-mix(in srgb, var(--danger,#dc2626) 45%, transparent);'
      : 'background:color-mix(in srgb, var(--warning,#d97706) 12%, transparent);border:1px solid color-mix(in srgb, var(--warning,#d97706) 55%, transparent);'}">${esc(txt)}</p>`;
    const exportBtn = `<button type="button" id="btnCloudExport" class="btn small">${esc(tr('cloud.export.btn'))}</button>`;
    let body = '';
    if (s.kind === 'deleted') {
      // "Seems": the check GET used the same token, so a token that died on its own looks the same as a
      // deleted shop. Signing in again comes first (Website's words, #3193 re-check).
      body = line(tr('cloud.del.deleted'), 'danger')
        + `<div style="display:flex;gap:8px;flex-wrap:wrap;"><button type="button" id="btnCloudDeletedSignIn" class="btn primary small">${esc(tr('cloud.signin_again'))}</button>`
        + `<button type="button" id="btnCloudDeletedDisconnect" class="btn small">${esc(tr('cloud.del.disconnect'))}</button></div>`;
    } else if (s.kind === 'pending') {
      body = line(tr('cloud.del.pending', { date: day(s.date) }))
        + `<div style="display:flex;gap:8px;flex-wrap:wrap;">${s.canCancel && isOwner(c) ? `<button type="button" id="btnCloudDeleteCancel" class="btn small">${esc(tr('cloud.del.cancel_btn'))}</button>` : ''}${exportBtn}</div>`
        // Someone who cannot cancel is told who can (Website, landing-words part 5).
        + (s.canCancel && isOwner(c) ? '' : helper('cloud.del.owner_cancels'))
        + helper('cloud.del.pending_help');
    } else if (s.kind === 'readonly') {
      body = line(tr('cloud.del.readonly'))
        + `<div style="display:flex;gap:8px;flex-wrap:wrap;"><button type="button" id="btnCloudDeleteCheck" class="btn small">${esc(tr('cloud.del.check_again'))}</button></div>`
        + helper('cloud.del.readonly_help');
    } else {
      body = `<div style="display:flex;gap:8px;flex-wrap:wrap;">${exportBtn}${isOwner(c) ? `<button type="button" id="btnCloudDeleteShop" class="btn danger small">${esc(tr('cloud.del.btn'))}</button>` : ''}</div>`
        // A member's export is their own account, nothing of the shop (scope "account"): said as that.
        + helper(isOwner(c) ? 'cloud.export.helper' : 'cloud.export.member_note');
    }
    return `<div id="cloudShopData" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border);">${body}<span id="cloudShopDataResult" role="status" style="font-size:12px;"></span></div>`;
  }

  function args(c) { return { url: c.url, shopId: c.shopId, token: c.token }; }

  /** GET the deletion's status, keep it, hand it to the book sync, and redraw when it changed. */
  async function refreshStatus(c, rerender) {
    if (!global.hubAPI || !global.hubAPI.cloudDeleteShopStatus) return;
    const r = await global.hubAPI.cloudDeleteShopStatus(args(c));
    if (!r || !r.ok) return;
    const key = keyFor(c);
    let changed = false;
    if (r.status === 200 && r.body && typeof r.body === 'object') {
      const before = JSON.stringify(lastStatus && lastStatus.key === key ? lastStatus.body : null);
      lastStatus = { key, body: r.body };
      changed = before !== JSON.stringify(r.body);
      const store = memoStore(() => c);
      if (S() && S().shopDeletionStatus && S().isOn && S().isOn()) S().shopDeletionStatus(r.body);
      else if (D()) store.set(D().fromStatus(store.get(), r.body));
    } else if (r.status === 401 && D()) {
      // This GET IS the check: refused too, and past the remembered date, means deleted (afterCheck).
      const k = D().afterCheck(memoStore(() => c).get(), { status: 401, body: r.body }, { now: Date.now() });
      if (k.kind === 'deleted') { changed = !(lastStatus && lastStatus.deleted); lastStatus = { key, deleted: true }; }
    }
    if (changed && typeof rerender === 'function') rerender();
  }

  function say(el, msg, tone) {
    const p = el.querySelector('#cloudShopDataResult');
    if (!p) return;
    p.textContent = msg || '';
    p.style.color = tone === 'error' ? 'var(--danger)' : 'var(--text-muted)';
  }

  function openDeleteDialog(c, rerender) {
    openFormModal({
      title: tr('cloud.del.btn'),
      saveLabel: tr('cloud.del.btn'),
      sizeLg: false,
      bodyHtml: `
        <p class="muted" style="font-size:12.5px;margin:0 0 12px;">${esc(tr('cloud.del.intro'))}</p>
        <label for="delShopName">${esc(tr('cloud.del.name'))}</label>
        <input type="text" id="delShopName" autocomplete="off" spellcheck="false">
        <label for="delShopName2" style="margin-top:8px;">${esc(tr('cloud.del.name_again'))}</label>
        <input type="text" id="delShopName2" autocomplete="off" spellcheck="false" placeholder="${esc(tr('cloud.del.name_again_ph'))}">
        <label for="delShopPass" style="margin-top:8px;">${esc(tr('cloud.del.password'))}</label>
        <input type="password" id="delShopPass" autocomplete="current-password">
        <p id="delShopError" role="alert" style="color:var(--danger);font-size:12.5px;margin:10px 0 0;padding:8px 10px;border-radius:6px;background:color-mix(in srgb, var(--danger,#dc2626) 8%, transparent);" hidden></p>
        <p style="font-size:11.5px;color:var(--text-muted);margin:10px 0 0;">${esc(tr('cloud.del.book_stays'))}</p>`,
      onMount(modal) {
        // The danger style, and off until both names are typed alike and a password is given (sign-off).
        const save = modal.querySelector('[data-act="save"]');
        if (!save) return;
        save.classList.remove('primary'); save.classList.add('danger');
        const val = (id) => modal.querySelector(id).value;
        const ready = () => { const a = val('#delShopName').trim(); return !!a && a === val('#delShopName2').trim() && !!val('#delShopPass'); };
        const gate = () => { if (save.getAttribute('aria-busy') !== 'true') save.disabled = !ready(); };
        for (const id of ['#delShopName', '#delShopName2', '#delShopPass']) modal.querySelector(id).addEventListener('input', gate);
        // A refused save gives the button back: gate it again then.
        new MutationObserver(gate).observe(save, { attributes: true, attributeFilter: ['aria-busy'] });
        gate();
      },
      async onSave(modal) {
        const err = modal.querySelector('#delShopError');
        const fail = (msg) => { err.textContent = msg; err.hidden = false; return false; };
        const shopName = modal.querySelector('#delShopName').value.trim();
        const confirmShopName = modal.querySelector('#delShopName2').value.trim();
        const password = modal.querySelector('#delShopPass').value;
        if (!shopName || shopName !== confirmShopName || !password) return fail(tr('cloud.del.err.name'));
        const r = await global.hubAPI.cloudDeleteShop(Object.assign(args(c), { password, shopName, confirmShopName }));
        if (!r || !r.ok) return fail(tr('cloud.del.err.unreachable'));
        if (r.status !== 200 || !r.body || !r.body.ok) {
          const key = D() ? D().refusalKey({ status: r.status, body: r.body }) : 'failed';
          // A 401 here is the wrong password, never "sign in again" (checked before any 401 handler).
          return fail(tr('cloud.del.err.' + key));
        }
        lastStatus = { key: keyFor(c), body: { pending: true, deleteAfter: r.body.deleteAfter, canCancel: true } };
        if (S() && S().shopDeletionStatus) S().shopDeletionStatus(lastStatus.body);
        if (typeof toast === 'function') toast(tr('cloud.del.requested', { date: day(r.body.deleteAfter) }), 'info', 12000);
        if (typeof rerender === 'function') rerender();
        return true;
      },
    });
  }

  /** Wire the block `html` drew inside `el`, and ask the cloud for the deletion's status once. */
  function wire(el, c, rerender, opts) {
    const o = opts || {};
    if (!el || !c || !c.shopId) return;
    el.querySelector('#btnCloudExport')?.addEventListener('click', async (ev) => {
      const b = ev.currentTarget; b.disabled = true;
      try {
        const r = await global.hubAPI.cloudExport(Object.assign(args(c), { title: tr('cloud.export.btn'), message: tr(isOwner(c) ? 'cloud.export.note' : 'cloud.export.member_note') }));
        if (!r || !r.ok) say(el, tr('cloud.del.err.unreachable'), 'error');
        else if (r.saved) say(el, tr('cloud.export.saved'));
        else if (!r.cancelled) say(el, tr('cloud.del.err.failed'), 'error');
      } finally { b.disabled = false; }
    });
    el.querySelector('#btnCloudDeleteShop')?.addEventListener('click', () => openDeleteDialog(c, rerender));
    el.querySelector('#btnCloudDeleteCancel')?.addEventListener('click', async (ev) => {
      const b = ev.currentTarget; b.disabled = true;
      try {
        const r = await global.hubAPI.cloudDeleteShopCancel(args(c));
        if (r && r.ok && r.status === 200) {
          lastStatus = { key: keyFor(c), body: { pending: false } };
          if (S() && S().shopDeletionStatus) S().shopDeletionStatus({ pending: false });
          else if (D()) memoStore(() => c).set(D().blank());
          if (typeof toast === 'function') toast(tr('cloud.del.cancelled'), 'success');
          if (typeof rerender === 'function') rerender();
          return;
        }
        const key = !r || !r.ok ? 'unreachable' : (D() ? D().refusalKey({ status: r.status, body: r.body }) : 'failed');
        // 404 not-pending: nothing is waiting (cancelled elsewhere, maybe from the emailed link): said, and
        // the status asked again below so the banner goes.
        say(el, tr(r && r.ok && r.status === 404 ? 'cloud.del.err.not_pending' : 'cloud.del.err.' + key), 'error');
        await refreshStatus(c, rerender);
      } finally { b.disabled = false; }
    });
    el.querySelector('#btnCloudDeleteCheck')?.addEventListener('click', () => refreshStatus(c, rerender));
    el.querySelector('#btnCloudDeletedSignIn')?.addEventListener('click', () => { if (typeof o.signIn === 'function') o.signIn(); });
    el.querySelector('#btnCloudDeletedDisconnect')?.addEventListener('click', async () => {
      // Its own action, no confirm: the panel's Sign out asks "the cloud copy is kept", untrue here.
      // Nothing on this computer is removed (#3193 review 3).
      if (typeof o.signOut === 'function') await o.signOut();
    });
    // Once per shop per session, so a redraw does not ask again.
    if (lastKey !== keyFor(c)) { lastKey = keyFor(c); refreshStatus(c, rerender); }
  }

  /** Signed in again: forget the deletion on this device (the shop answered, so it is there). */
  function forget(c) {
    memoStore(() => c).set(null);
    if (lastStatus && lastStatus.key === keyFor(c)) lastStatus = null;
  }

  const api = { html, wire, memoStore, stateOf, refreshStatus, forget };
  global.KhaytCloudShopData = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
