/**
 * App security — PIN/recovery helpers and destructive-action gates (renderer).
 */
(function (global) {
  const WEAK_PINS = new Set(['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777', '8888', '9999', '1234', '4321', '1212', '0123']);
  const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  async function hashSecret(value) {
    if (typeof hashPin === 'function') return hashPin(value);
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function randomBlock(size = 4) {
    let out = '';
    const bytes = new Uint8Array(size);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < size; i++) {
      out += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
    }
    return out;
  }

  function timingSafeEqualHex(a, b) {
    const sa = String(a || '');
    const sb = String(b || '');
    if (sa.length !== sb.length) return false;
    let diff = 0;
    for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
    return diff === 0;
  }

  function generateRecoveryCode() {
    return `KHAYT-${randomBlock()}-${randomBlock()}-${randomBlock()}`;
  }

  function normalizeRecoveryCode(code) {
    return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^KHAYT/, '');
  }

  function formatRecoveryCode(code) {
    const raw = normalizeRecoveryCode(code);
    if (raw.length !== 12) return String(code || '').trim().toUpperCase();
    return `KHAYT-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
  }

  function isValidRecoveryCode(code) {
    return normalizeRecoveryCode(code).length === 12;
  }

  // Verify a plaintext against a stored hash. Salted PBKDF2 can't be checked by
  // re-hashing (random salt), so delegate to the main process which uses the
  // embedded salt; fall back to legacy 64-hex SHA-256 only if the bridge is gone.
  /**
   * @param {function(string):void} [onUpgraded] Called with a replacement hash
   *   when the stored one was the old unsalted SHA-256 and the plaintext was
   *   correct. The caller supplies it because only the caller knows which
   *   record the hash came from — and without one, a shop keeps a hash that a
   *   four-digit PIN can be read straight out of, for ever.
   */
  async function verifyHash(plain, hash, onUpgraded, forOperatorId) {
    return (await verifySecret(plain, hash, onUpgraded, forOperatorId)).ok;
  }

  /**
   * As verifyHash, with the PIN pad's cooldown: `{ ok, until }`, where `until`
   * (epoch ms) is set while main refuses every check because there were too
   * many wrong ones in a row (lib/main/pin-lockout.js, the Mac's limit).
   */
  async function verifySecret(plain, hash, onUpgraded, forOperatorId) {
    if (Array.isArray(hash) ? !hash.length : (typeof hash !== 'string' || !hash)) return { ok: false };
    if (window.hubAPI?.verifyPin) {
      try {
        const answer = await window.hubAPI.verifyPin(String(plain), hash, forOperatorId || undefined);
        if (answer && answer.error === 'cooling_down') return { ok: false, until: Number(answer.until) || 0 };
        // `{ ok, upgraded }` since the handler learned to re-hash. A plain
        // boolean is still accepted: this file also runs against an older main
        // process during a partial update, and refusing a correct PIN because
        // the reply changed shape is the worst possible way to be strict.
        if (typeof answer === 'boolean') return { ok: answer };
        if (answer && typeof answer.ok === 'boolean') {
          if (answer.ok && answer.upgraded && typeof onUpgraded === 'function') {
            // Never fail the unlock over the upgrade. The PIN was right; if the
            // book cannot be written this moment, the next correct PIN tries
            // again.
            try { onUpgraded(answer.upgraded, answer.by); } catch (e) { console.warn('pin upgrade:', e); }
          }
          return answer.by ? { ok: answer.ok, by: answer.by } : { ok: answer.ok };
        }
      } catch (_) { /* fall through to legacy */ }
    }
    if (/^[0-9a-f]{64}$/i.test(hash) && typeof sha256Hex === 'function') {
      const entered = await sha256Hex(String(plain));
      return { ok: timingSafeEqualHex(entered, hash) };
    }
    return { ok: false };
  }

  async function verifyRecoveryCode(code, hash, onUpgraded) {
    return (await verifyRecoveryCodeDetailed(code, hash, onUpgraded)).ok;
  }

  /**
   * The recovery code, with the cooldown (`{ ok, until }`). A code that is not
   * even the right shape is still asked of main, so it counts as a wrong try,
   * as the Mac counts it (OperatorLock.signInWithRecovery): otherwise a guess
   * of the wrong length would be free.
   */
  async function verifyRecoveryCodeDetailed(code, hash, onUpgraded) {
    if (!hash) return { ok: false };
    const plain = isValidRecoveryCode(code) ? normalizeRecoveryCode(code) : '';
    return verifySecret(plain, hash, onUpgraded);
  }

  /** "4:32": the time left until `until` (epoch ms), for the cooldown line. */
  function cooldownLeft(until) {
    const s = Math.max(0, Math.ceil((Number(until) - Date.now()) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  function isValidPin(pin) {
    return /^\d{4,8}$/.test(String(pin || ''));
  }

  function isWeakPin(pin) {
    const p = String(pin || '');
    if (!isValidPin(p)) return true;
    if (WEAK_PINS.has(p)) return true;
    if (/^(\d)\1+$/.test(p)) return true;
    return false;
  }

  function securityIsEnabled() {
    return !!(settings?.securityEnabled && settings?.recoveryCodeHash);
  }

  /** lib/main/printer-permission.js ADMIN_TITLES, lower case (a test keeps them equal). */
  const ADMIN_TITLES = ['admin', 'مدير', 'administrator', 'administrador', 'administrateur', 'yönetici', '管理者', '管理员'];

  function getAdminOperator() {
    // The owner by access level: the title is free text, in any language, and a
    // staff title holding "admin" is not the owner. An owner without a PIN is
    // still the one whose PIN is changed; the check then takes the recovery code.
    const ops = (operators || []).filter(o => o && o.active !== false);
    const owners = ops.filter(o => o.roleKey === 'owner');
    if (owners.length) return owners.find(o => o.pinHash) || owners[0];
    // Someone from before access levels goes by title, as lib/rbac.js roleFromLegacy
    // reads it. If nobody here has a level yet, the title the lock gave comes first,
    // in any language, and the only person there is counts.
    const title = o => String(o.role || '').trim().toLowerCase();
    const old = ops.filter(o => !o.roleKey);
    const admin = old.find(o => title(o).includes('admin')) || null;
    if (old.length < ops.length) return admin;
    return old.find(o => ADMIN_TITLES.includes(title(o))) || admin || (old.length === 1 ? old[0] : null);
  }

  function buildRecoveryCodeFile(code) {
    const formatted = formatRecoveryCode(code);
    const date = localDateStr();
    const brand = (typeof document !== 'undefined' && document.documentElement.dataset.app === 'bedready') ? 'Bed Ready' : 'Khayt';
    // The recovery file is what a locked-out shop reads to prove whose it is,
    // and `bizEn` is empty for a shop writing Turkish or German — so it named
    // the business "Khayt". shopField() resolves the shop's own languages.
    const biz = settings?.businessName
      || (typeof shopField === 'function' ? shopField('biz') : '')
      || brand;
    return [
      brand + ' Recovery Code',
      `Business: ${biz}`,
      `Created: ${date}`,
      '',
      `Recovery code: ${formatted}`,
      '',
      t('sec.recovery_file_warn'),
    ].join('\n');
  }

  async function copyRecoveryCode(code) {
    // This is where the IPC-first order was first worked out, for exactly the
    // reason KhaytUtil.copyText now encodes for the whole app. Deferring to the
    // shared helper keeps one copy of that knowledge.
    return await copyText(formatRecoveryCode(code))
      ? { ok: true }
      : { ok: false, error: 'clipboard_unavailable' };
  }

  async function downloadRecoveryCode(code) {
    const content = buildRecoveryCodeFile(code);
    const brandSlug = (typeof document !== 'undefined' && document.documentElement.dataset.app === 'bedready') ? 'bedready' : 'khayt';
    const defaultName = `${brandSlug}-recovery-${localDateStr()}.txt`;
    if (window.hubAPI?.saveTextFile) {
      return window.hubAPI.saveTextFile({ content, defaultName });
    }
    return { ok: false, error: 'save_unavailable' };
  }

  async function verifyAdminPin(pin) {
    return (await verifyAdminPinDetailed(pin)).ok;
  }

  /** Everyone whose PIN is an owner's: each active owner who has one, or the one an old book has (getAdminOperator). */
  function ownersWithPin() {
    const usable = o => !!(o && o.active !== false && o.pinHash && !KhaytOperators.pinLeftOut(o) && !isLegacyPin?.(o.pinHash)); // very-old base64 → re-prompt
    const owners = (operators || []).filter(o => usable(o) && o.roleKey === 'owner');
    if (owners.length) return owners;
    const admin = getAdminOperator();
    return usable(admin) ? [admin] : [];
  }

  /** Any owner's PIN: `{ ok, until?, by }`, `by` the id of whose it was. One question to main, so one wrong try. */
  async function verifyAdminPinDetailed(pin) {
    const owners = ownersWithPin();
    if (!owners.length) return { ok: false };
    if (owners.length === 1) {
      const id = owners[0].id;
      const r = await verifySecret(String(pin || ''), owners[0].pinHash, (upgraded) => takeUpgraded(id, upgraded), id);
      return r.ok ? { ...r, by: id } : r;
    }
    return verifySecret(String(pin || ''), owners.map(o => ({ id: o.id, hash: o.pinHash })), (upgraded, id) => takeUpgraded(id, upgraded));
  }

  /** The hash main re-made of a right PIN, onto the record as it is now. */
  function takeUpgraded(id, upgraded) {
    const o = (operators || []).find(x => x && x.id === id);
    if (!o) return;
    o.pinHash = upgraded;
    if (typeof saveAll === 'function') saveAll();
  }

  /**
   * May the people become `after`? What only an owner may change (lib/operators.js ownerOnly) asks for an owner's PIN or
   * the recovery code first, with the lock off too: the list goes to every device of the shop. True: go on.
   */
  async function ownerAgrees(after) {
    const self = settings.operatorLockEnabled ? settings.activeOperatorId : '';
    if (!KhaytOperators.ownerOnly(operators, after, { levelOf: ownerLevels(), self }).length) return true;
    return !!(await pinOrRecoveryModal({ title: t('sec.verify_title'), message: t('sec.people_owner') }));
  }

  /** Would this book, put in place of the one here, change what only an owner may (lib/operators.js ownerOnlyInBook)? */
  function bookAsksOwner(book) {
    if (typeof KhaytOperators === 'undefined') return false;   // main asks the same again
    const here = { operators, settings }, deps = { levelOf: ownerLevels() };
    return KhaytOperators.ownerOnlyInBook(here, book, deps).length > 0 || KhaytOperators.copyUnlocks(here, book, deps);
  }

  /** Before that book replaces this one: true or false, the PIN given or the people left as they are; null, nothing is restored. */
  function ownerBeforeRestore() {
    return pinOrRecoveryModal({ title: t('sec.verify_title'), skip: t('sec.restore_skip'),
      message: [t('sec.restore_people'), settings.recoveryCodeHash ? t('sec.restore_forgot') : ''].filter(Boolean).join('\n\n') }).then((r) => (r === null ? null : !!r));
  }

  function ownerLevels() {
    const admin = getAdminOperator();
    // The old book's owner by title is the owner here too, as getAdminOperator reads it.
    return o => (admin && o.id === admin.id && !o.roleKey && o.role === admin.role) ? 'owner'
      : (o.roleKey || KhaytRbac.roleFromLegacy(o.role, { hasLock: true }));
  }

  function promptTypeConfirmModal(message, confirmPhrase, { title, danger = true, extraHtml = '' } = {}) {
    return new Promise(resolve => {
      const phrase = String(confirmPhrase || '');
      const overlay = (typeof appendStackedModal === 'function' ? appendStackedModal : null)?.(`
          <div class="modal" role="dialog" aria-modal="true">
            <h3>${escapeHtml(title || t('common.confirm'))}</h3>
            <p style="white-space:pre-line;">${escapeHtml(message)}</p>
            ${extraHtml}
            <label style="display:block;margin-top:12px;font-size:13px;">${escapeHtml(t('sec.type_to_confirm', { phrase }))}</label>
            <input type="text" id="typeConfirmInput" class="form-control" autocomplete="off" spellcheck="false" style="margin-top:6px;">
            <div class="btn-row" style="margin-top:14px;">
              <button class="btn ghost" data-act="cancel">${escapeHtml(t('common.cancel'))}</button>
              <button class="btn ${danger ? 'danger' : 'primary'}" data-act="ok" disabled>${escapeHtml(t('common.confirm'))}</button>
            </div>
          </div>`);
      if (!overlay) return resolve(false);
      const input = overlay.querySelector('#typeConfirmInput');
      const okBtn = overlay.querySelector('[data-act="ok"]');
      const sync = () => { okBtn.disabled = input.value.trim() !== phrase; };
      input.addEventListener('input', sync);
      focusUnlessMoved(input.closest('.modal-backdrop, [role="dialog"]') || document.body, input, 40);
      const cleanup = (val) => { overlay.remove(); resolve(val); };
      okBtn.addEventListener('click', () => { if (!okBtn.disabled) cleanup(true); });
      overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => cleanup(false));
      overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(false); });
    });
  }

  /** An owner's PIN, or this computer's recovery code when it has one. → the id of the owner whose PIN it was, true for the code, or false.
   *  `skip`: a third way on, without either (→ false); leaving the question is then null. */
  function pinOrRecoveryModal({ title, message, skip } = {}) {
    return new Promise(resolve => {
      let mode = 'pin';
      const overlay = (typeof appendStackedModal === 'function' ? appendStackedModal : null)?.('');
      if (!overlay) return resolve(false);
      const render = () => {
        overlay.innerHTML = `
            <div class="modal" role="dialog" aria-modal="true" style="max-width:380px;">
              <h3>${escapeHtml(title || t('sec.verify_title'))}</h3>
              <p style="font-size:13px;color:var(--text-muted);white-space:pre-line;">${escapeHtml(message || t('sec.verify_body'))}</p>
              <div class="seg" style="margin-bottom:12px;${settings.recoveryCodeHash ? '' : 'display:none;'}">
                <button type="button" class="${mode === 'pin' ? 'on' : ''}" data-mode="pin">${escapeHtml(t('sec.use_pin'))}</button>
                <button type="button" class="${mode === 'recovery' ? 'on' : ''}" data-mode="recovery">${escapeHtml(t('sec.use_recovery'))}</button>
              </div>
              <input type="${mode === 'pin' ? 'password' : 'text'}" id="secVerifyInput" class="form-control"
                placeholder="${escapeHtml(mode === 'pin' ? t('sec.pin_ph') : t('sec.recovery_ph'))}"
                autocomplete="off" inputmode="${mode === 'pin' ? 'numeric' : 'text'}">
              <div id="secVerifyError" style="color:var(--danger);font-size:12px;min-height:18px;margin-top:6px;"></div>
              <div class="btn-row" style="margin-top:10px;flex-wrap:wrap;">
                <button class="btn ghost" data-act="cancel">${escapeHtml(t('common.cancel'))}</button>
                ${skip ? `<button class="btn" data-act="skip">${escapeHtml(skip)}</button>` : ''}
                <button class="btn primary" data-act="ok">${escapeHtml(t('common.confirm'))}</button>
              </div>
            </div>`;
        overlay.querySelectorAll('[data-mode]').forEach(btn => {
          btn.addEventListener('click', () => { mode = btn.dataset.mode; render(); });
        });
        const input = overlay.querySelector('#secVerifyInput');
        focusUnlessMoved(input && (input.closest('.modal-backdrop, [role="dialog"]') || document.body), input, 30);
        const leave = (v) => { overlay.remove(); resolve(v); };
        overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => leave(skip ? null : false));
        overlay.querySelector('[data-act="skip"]')?.addEventListener('click', () => leave(false));
        overlay.addEventListener('click', (e) => { if (e.target === overlay) leave(skip ? null : false); });
        overlay.querySelector('[data-act="ok"]').addEventListener('click', async () => {
          const val = input.value.trim();
          const err = overlay.querySelector('#secVerifyError');
          let r;
          if (mode === 'pin') r = await verifyAdminPinDetailed(val);
          else r = await verifyRecoveryCodeDetailed(val, settings.recoveryCodeHash, (upgraded) => {
            settings.recoveryCodeHash = upgraded;
            if (typeof saveAll === 'function') saveAll();
          });
          if (r.ok) { overlay.remove(); resolve(r.by || true); return; }
          if (err) err.textContent = r.until ? t('pin.cooldown', { time: cooldownLeft(r.until) })
            : (mode === 'pin' ? t('sec.pin_invalid') : t('sec.recovery_invalid'));
        });
      };
      render();
    });
  }

  async function verifyDestructiveGate({ phrase, title, message, requireSecurity = true } = {}) {
    const typed = await promptTypeConfirmModal(
      message || t('sec.destructive_warn'),
      phrase,
      { title: title || t('common.confirm'), danger: true },
    );
    if (!typed) return false;
    if (requireSecurity && securityIsEnabled()) {
      return pinOrRecoveryModal({ title: t('sec.verify_title'), message: t('sec.verify_body') });
    }
    return true;
  }

  /** The person whose PIN switching the lock on asks for: the owner already in the book, with a PIN. Or null: a new PIN is chosen. */
  function ownerWithPin() {
    const o = getAdminOperator();
    return o && o.pinHash ? o : null;
  }

  /**
   * The lock on, on this computer. NOBODY IS REMOVED: the people travel to every device of the shop, and replacing the
   * list with one new owner deleted the others there too. An owner who has a PIN keeps it and has to give it (→ false when
   * it is wrong): a new one would be theirs on every other device. Forgotten, the way out is the lock screen's: `usedCode`,
   * the recovery code of this computer's last lock (disableSecurity keeps its hash), and then `pin` is their new PIN.
   * An owner without a PIN gets `pin`; no owner, a new one.
   */
  async function setupAdminSecurity({ pin, recoveryCodePlain, usedCode }) {
    let owner = getAdminOperator();
    const has = !!(owner && owner.pinHash), recovers = has && usedCode !== undefined;
    if (recovers) { if (!(await verifyRecoveryCodeDetailed(usedCode, settings.recoveryCodeHash)).ok) return false; }
    else if (has) {
      const r = await verifyAdminPinDetailed(pin);
      if (!r.ok) return false;
      owner = (operators || []).find(o => o && o.id === r.by) || owner;   // of two owners, the one whose PIN it is
    }
    const pinHash = has && !recovers ? owner.pinHash : await hashSecret(pin);
    const recoveryHash = await hashSecret(normalizeRecoveryCode(recoveryCodePlain));
    // Read again: a pull may have replaced the list while the PIN was hashed.
    const now = owner && (operators || []).find(o => o && o.id === owner.id);
    if (now) {
      if (!now.pinHash || recovers) now.pinHash = pinHash;
      if (!now.roleKey) now.roleKey = 'owner';
      owner = now;
    } else {
      owner = {
        id: uid('OP'),
        name: t('sec.default_admin_name'),
        role: t('op.role_admin'),
        // The access level itself, not read off the title: lib/rbac.js
        // roleFromLegacy knows "Admin"/"Administrator" but not the Arabic,
        // Japanese, Turkish or Chinese title this was given, and read the
        // shop's own owner as an operator the moment the lock went on.
        roleKey: 'owner',
        active: true,
        hourlyRate: 0,
        pinHash,
      };
      operators = [...(operators || []), owner];
    }
    settings.activeOperatorId = owner.id;
    settings.operatorLockEnabled = true;
    settings.securityEnabled = true;
    settings.recoveryCodeHash = recoveryHash;
    settings.recoveryCodeCreatedAt = localDateStr();
    return true;
  }

  const api = {
    hashSecret,
    generateRecoveryCode,
    normalizeRecoveryCode,
    formatRecoveryCode,
    isValidRecoveryCode,
    verifyRecoveryCode,
    verifyRecoveryCodeDetailed,
    cooldownLeft,
    isValidPin,
    isWeakPin,
    securityIsEnabled,
    getAdminOperator,
    buildRecoveryCodeFile,
    copyRecoveryCode,
    downloadRecoveryCode,
    verifyAdminPin,
    ownersWithPin,
    ownerAgrees, bookAsksOwner, ownerBeforeRestore,
    promptTypeConfirmModal,
    pinOrRecoveryModal,
    verifyDestructiveGate,
    setupAdminSecurity,
    ownerWithPin,
  };

  Object.assign(global, api);
  global.KhaytAppSecurity = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
