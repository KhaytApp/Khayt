/**
 * In-app update UI: changelog review before download/install.
 */
(function (global) {
  // The html`` tag escapes every value (lib/html-tag.js loads first in both windows).
  const { html, rawHtml } = global.KhaytHtml;
  let updateOverlay = null;
  let activeUpdateInfo = null;
  let promptedVersion = null;
  let openingModal = false; // synchronous latch: an open is in-flight across its await
  /* Has the shop accepted the changes in the update currently on offer?
   *
   * Module state rather than a DOM read, because the checkbox does not survive
   * a state change — and every state that can reach a download has to be able
   * to ask. Reset whenever a different version is offered. */
  let consentGiven = false;

  // Product name for update copy — Bed Ready runs the same renderer via its own
  // flavor marker on <html>, so never hard-code "Khayt" in user-facing strings.
  const PRODUCT = (typeof document !== 'undefined' && document.documentElement.dataset.app === 'bedready')
    ? 'Bed Ready' : 'Khayt';

  function tr(key, fallback, vars) {
    if (typeof t === 'function') {
      const v = t(key, vars);
      if (v && v !== key) return v;
    }
    if (vars && fallback) {
      let s = fallback;
      for (const k of Object.keys(vars)) s = s.replaceAll(`{${k}}`, String(vars[k]));
      return s;
    }
    return fallback;
  }

  function closeUpdateModal() {
    if (updateOverlay) {
      updateOverlay.remove();
      updateOverlay = null;
    }
  }

  async function formatNotes(info) {
    try {
      const formatted = await window.hubAPI?.formatReleaseNotes?.(info.releaseNotes || '', {
        version: info.version,
        releaseDate: info.releaseDate,
      });
      // Release notes are markup by design. main formats them and strips anything active
      // (lib/release-notes.js sanitizeReleaseNotesHtml: scripts, frames, handlers, javascript:
      // URLs), so this is the one place the dialog vouches for markup it did not write.
      if (formatted?.html) return rawHtml(formatted.html);
    } catch (e) {
      console.warn('[update-ui] formatReleaseNotes failed', e);
    }
    return html`<p class="update-notes-paragraph">${tr('upd.no_notes', 'Release notes were not included with this update.')}</p>`;
  }

  function withTimeout(promise, ms, label) {
    return Promise.race([
      promise,
      new Promise((resolve) => setTimeout(() => {
        console.warn(`[update] ${label} timed out after ${ms}ms — continuing`);
        resolve(null);
      }, ms)),
    ]);
  }

  async function prepareAndInstall(version) {
    if (typeof flushSave === 'function') {
      await withTimeout(flushSave(), 20_000, 'flushSave');
    }
    // The installer closes the window before Khayt quits, so the quit's last try for copies the disk refused is made here.
    if (typeof KhaytCloudSync !== 'undefined' && KhaytCloudSync.writeOwed) await withTimeout(KhaytCloudSync.writeOwed(), 10_000, 'writeOwed');
    await withTimeout(
      window.hubAPI?.writeUpdateBackup?.('__COPY_STORE__', version),
      12_000,
      'writeUpdateBackup',
    );
    localStorage.setItem('khayt_pending_update_to', String(version));
    setTimeout(() => {
      if (localStorage.getItem('khayt_pending_update_to') === String(version)) {
        localStorage.removeItem('khayt_pending_update_to');
        toast(tr('upd.install_failed', 'Update installation failed — please restart the app manually.'), 'error', 8000);
      }
    }, 30_000);
    await window.hubAPI?.installUpdate?.(null);
  }

  function setModalBody(markup) {
    const body = updateOverlay?.querySelector('#updateModalBody');
    if (body) body.innerHTML = html`${markup}`;
  }

  function setModalFooter(markup) {
    const footer = updateOverlay?.querySelector('#updateModalFooter');
    if (footer) footer.innerHTML = html`${markup}`;
  }

  function wireFooterActions() {
    updateOverlay?.querySelector('[data-upd="later"]')?.addEventListener('click', closeUpdateModal);
    updateOverlay?.querySelector('[data-upd="download"]')?.addEventListener('click', () => {
      // Read and accepted here: the first launch of that version does not ask
      // again about the items shown here, in these words (lib/main/launch-gate.js
      // `acceptedFor` + `acceptedItems`; anything else is asked again).
      const major = activeUpdateInfo && activeUpdateInfo.majorChanges;
      if (consentGiven && major && major.needsConsent && activeUpdateInfo.version) {
        window.hubAPI?.launchGateAcceptedInUpdate?.(activeUpdateInfo.version, Array.isArray(major.items) ? major.items : [])?.catch?.(() => {});
      }
      startUpdateDownload();
    });
    updateOverlay?.querySelector('[data-upd="install"]')?.addEventListener('click', async () => {
      const btn = updateOverlay?.querySelector('[data-upd="install"]');
      if (btn) btn.disabled = true;
      try {
        setModalFooter(
          html`<button class="btn primary" disabled>${tr('upd.installing', 'Installing…')}</button>`,
        );
        await prepareAndInstall(activeUpdateInfo.version);
      } catch (err) {
        console.error('[update] install prep failed:', err);
        toast(tr('upd.install_retry', 'Could not prepare update — trying install anyway.'), 'warning', 6000);
        try { await window.hubAPI?.installUpdate?.(null); } catch (_) {}
      }
    });
    updateOverlay?.querySelector('[data-upd="close"]')?.addEventListener('click', closeUpdateModal);
  }

  /**
   * The changes this release says you have to agree to, or nothing.
   *
   * Deliberately loud and ABOVE the notes: an update that moves the controls
   * somebody uses fifty times a day is not a detail to be found by scrolling.
   * Deliberately a list of sentences rather than a version number and a link —
   * "3.8.0" tells a shop nothing about what its morning is going to be like.
   */
  function consentPanelHtml(items) {
    return html`
      <div class="update-consent" role="group" aria-labelledby="updConsentHead">
        <h4 class="update-consent-head" id="updConsentHead">${tr('upd.consent_head', 'This update changes how you work')}</h4>
        <ul class="update-consent-list">
          ${items.map((x) => html`<li>${x}</li>`)}
        </ul>
        <label class="update-consent-accept">
          <input type="checkbox" id="updAccept">
          <span>${tr('upd.consent_accept', 'I have read these changes and want to update')}</span>
        </label>
      </div>`;
  }

  async function localisedMajor(info) {
    const major = info && info.majorChanges;
    const lang = (typeof i18n !== 'undefined' && i18n && i18n.current) || 'en';
    if (!major || !Array.isArray(major.items) || !major.items.length || lang === 'en' || !global.hubAPI?.updateGateText) return major || null;
    let r = null;
    try {
      r = await Promise.race([
        global.hubAPI.updateGateText({ version: info.version, items: major.items, lang }),
        new Promise((res) => setTimeout(() => res(null), 5500)),
      ]);
    } catch (_) { r = null; }
    const t = r && Array.isArray(r.items) && r.items.length === major.items.length ? r.items : null;
    return t ? Object.assign({}, major, { items: t, itemsEn: major.items }) : major;
  }

  function renderReviewState(notesHtml) {
    const version = activeUpdateInfo.version;
    const current = activeUpdateInfo.currentVersion || '';
    const major = activeUpdateInfo.majorChanges;
    const gated = !!(major && major.needsConsent && Array.isArray(major.items) && major.items.length);

    setModalBody(html`
      ${gated ? consentPanelHtml(major.items) : ''}
      <p class="update-notes-intro">${gated
        ? tr('upd.intro_consent', 'Everything else in this update:')
        : tr('upd.intro', 'Review what is new before installing.')}</p>
      ${current ? html`<p class="update-notes-meta">${tr('upd.from_version', 'Current version')}: <strong>${current}</strong> → <strong>${version}</strong></p>` : ''}
      <div class="update-notes-panel">${notesHtml}</div>
    `);
    setModalFooter(html`
      <button class="btn ghost" data-upd="later">${tr('upd.later', 'Later')}</button>
      <button class="btn primary" data-upd="download"${gated ? ' disabled' : ''}>${tr('upd.download', 'Download update')}</button>
    `);
    wireFooterActions();

    /* THE GATE IS ON THE DOWNLOAD, NOT THE INSTALL, and that is not a detail:
     * `autoInstallOnAppQuit` is true in lib/updater.js, so a downloaded update
     * installs on the next quit whether or not anybody presses anything. Gating
     * the install button would be no gate at all. The download is the last
     * moment at which "no" still means no. */
    if (gated) {
      const accept = updateOverlay?.querySelector('#updAccept');
      const download = updateOverlay?.querySelector('[data-upd="download"]');
      accept?.addEventListener('change', () => {
        consentGiven = !!accept.checked;
        if (download) download.disabled = !accept.checked;
      });
    }
  }

  /** Bytes → "12.4 MB". Update payloads are always MB-to-GB, never smaller. */
  function formatBytes(n) {
    const mb = (+n || 0) / 1048576;
    return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
  }

  /** Seconds → "about 3 min" / "about 45 sec". Deliberately coarse: a precise
   *  ETA that jitters every tick reads as less trustworthy, not more. */
  function formatEta(seconds) {
    const s = Math.max(0, Math.round(+seconds || 0));
    if (!s || !isFinite(s)) return '';
    if (s < 60) return tr('upd.eta_sec', 'about {n} sec', { n: String(s) });
    return tr('upd.eta_min', 'about {n} min', { n: String(Math.max(1, Math.round(s / 60))) });
  }

  /**
   * The download is 150 MB+. A bar and a bare percentage that creeps a point
   * every few seconds is indistinguishable from a frozen one — reported from
   * the field as "started the download but nothing is downloading" when the
   * download was in fact running fine and finished on its own.
   *
   * So show the numbers that prove liveness: bytes transferred, current speed,
   * and a coarse ETA. main already sends all three; this used to discard them
   * and keep only `percent`.
   *
   * Updates in place after the first render. Re-running setModalBody on every
   * tick replaced the aria-live region wholesale, which makes a screen reader
   * re-announce the whole block several times a second.
   */
  function renderDownloadingState(progress) {
    const p = (typeof progress === 'number') ? { percent: progress } : (progress || {});
    const percent = Math.max(0, Math.min(100, Math.round(+p.percent || 0)));
    const detail = (p.total > 0)
      ? `${formatBytes(p.transferred)} / ${formatBytes(p.total)}`
      : '';
    const speed = (p.bytesPerSecond > 0) ? `${formatBytes(p.bytesPerSecond)}/s` : '';
    const eta = (p.bytesPerSecond > 0 && p.total > 0)
      ? formatEta((p.total - p.transferred) / p.bytesPerSecond)
      : '';
    const meta = [detail, speed, eta].filter(Boolean).join(' · ');

    const fill = updateOverlay?.querySelector('.update-progress-fill');
    if (fill) {
      fill.style.width = `${percent}%`;
      // The bar carries the accessible value; updating only the visual fill
      // leaves a screen reader announcing 0% for the whole download.
      updateOverlay.querySelector('.update-progress-bar')?.setAttribute('aria-valuenow', String(percent));
      const label = updateOverlay.querySelector('.update-progress-label');
      if (label) label.textContent = `${percent}%`;
      const metaEl = updateOverlay.querySelector('.update-progress-meta');
      if (metaEl) metaEl.textContent = meta;
      return;
    }

    setModalBody(html`
      <p class="update-notes-intro">${tr('upd.downloading', 'Downloading update…')}</p>
      <div class="update-progress-wrap">
        <div class="update-progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}">
          <div class="update-progress-fill" style="width:${percent}%"></div>
        </div>
        <div class="update-progress-label">${percent}%</div>
        <div class="update-progress-meta">${meta}</div>
      </div>
    `);
    setModalFooter(html`
      <button class="btn ghost" data-upd="later">${tr('upd.continue_bg', 'Continue in background')}</button>
    `);
    wireFooterActions();
  }

  /**
   * A download that emits no progress for this long is not merely slow. Say so
   * and offer the direct link, rather than leaving a bar that will never move.
   * The download is NOT cancelled — it may still recover, and if it does the
   * next progress event clears this notice.
   */
  const STALL_AFTER_MS = 45_000;
  let stallTimer = null;

  function noteDownloadProgress() {
    if (stallTimer) clearTimeout(stallTimer);
    const stalled = updateOverlay?.querySelector('.update-progress-stalled');
    if (stalled) stalled.remove();
    stallTimer = setTimeout(() => {
      const wrap = updateOverlay?.querySelector('.update-progress-wrap');
      if (!wrap || wrap.querySelector('.update-progress-stalled')) return;
      const note = document.createElement('p');
      note.className = 'update-notes-meta update-progress-stalled';
      note.textContent = tr('upd.stalled', 'The download has not progressed for a while. It may still recover — or you can download it manually.');
      wrap.appendChild(note);
    }, STALL_AFTER_MS);
  }

  function stopStallWatch() {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = null;
  }

  function renderReadyState() {
    const version = activeUpdateInfo.version;
    setModalBody(html`
      <p class="update-notes-intro">${tr('upd.ready', 'Update downloaded and ready to install.')}</p>
      <p class="update-notes-meta">${tr('upd.ready_version', PRODUCT + ' {version} will install after restart.', { version })}</p>
      <p class="update-notes-hint">${tr('upd.backup_hint', 'A pre-update backup is saved automatically before restart.')}</p>
    `);
    setModalFooter(html`
      <button class="btn ghost" data-upd="later">${tr('upd.later', 'Later')}</button>
      <button class="btn primary" data-upd="install">${tr('upd.restart_install', 'Restart & install')}</button>
    `);
    wireFooterActions();
  }

  /** Does the update on offer still need consent that has not been given? */
  function stillGated() {
    const major = activeUpdateInfo && activeUpdateInfo.majorChanges;
    if (!(major && major.needsConsent && Array.isArray(major.items) && major.items.length)) return false;
    return !consentGiven;
  }

  function renderErrorState(message) {
    setModalBody(html`
      <p class="update-notes-intro">${tr('upd.error_title', 'Update failed')}</p>
      <p class="update-notes-error">${message || tr('upd.error_generic', 'Unknown update error')}</p>
    `);
    /* RETRY IS A DOWNLOAD, SO IT IS GATED TOO.
     *
     * This rebuilt the footer with an ENABLED download and no consent panel, so
     * any update-error arriving while the gated review modal was open replaced
     * the gate with a live button. `gated` was computed once, in
     * renderReviewState, and every other state discarded it — the gate was one
     * error away from gone. Derived here instead. */
    const gated = stillGated();
    setModalFooter(html`
      <button class="btn ghost" data-upd="close">${tr('common.close', 'Close')}</button>
      <button class="btn primary" data-upd="download"${gated ? ' disabled' : ''}>${tr('upd.retry_download', 'Retry download')}</button>
    `);
    wireFooterActions();
  }

  function startUpdateDownload() {
    if (!activeUpdateInfo) return;
    // The last word. Every button that reaches here is meant to be disabled
    // while consent is outstanding; this is so that being wrong about one of
    // them costs nothing.
    if (stillGated()) return;
    renderDownloadingState(0);
    // Arm the watch here, not on first progress: a download that never emits a
    // single event is exactly the case this needs to catch.
    noteDownloadProgress();
    window.hubAPI?.startUpdateDownload?.();
  }

  async function showUpdateChangesModal(info, { currentVersion, initialState = 'review' } = {}) {
    if (!info?.version || !window.hubAPI) return;
    // Already showing (or mid-open, across the async formatNotes gap) for this version →
    // ignore the duplicate. A manual check fires BOTH the update-available event and the
    // IPC result for the same version; without this latch they race into two stacked modals.
    if (promptedVersion === info.version && (updateOverlay || openingModal)) return;
    openingModal = true;

    // A different version is a different set of changes to accept.
    if (promptedVersion !== info.version) consentGiven = false;
    promptedVersion = info.version;
    activeUpdateInfo = {
      version: info.version,
      releaseDate: info.releaseDate || null,
      releaseNotes: info.releaseNotes || '',
      currentVersion: currentVersion || info.currentVersion || '',
      /* Parsed in main and carried here, so the gate arrives WITH the offer.
         A renderer that had to go and ask would have to render the download
         button before it knew whether to disable it. */
      majorChanges: info.majorChanges || null,
    };

    closeUpdateModal();

    // The items in the shop's language, from the new release's own
    // release-gates.json (lib/update-gate-text.js). Waited for at most 5 s;
    // anything else leaves them in English. The gate itself is unchanged.
    activeUpdateInfo.majorChanges = await localisedMajor(activeUpdateInfo);

    const notesHtml = await formatNotes(activeUpdateInfo);
    const version = activeUpdateInfo.version;

    updateOverlay = appendStackedModal(html`
      <div class="modal modal-form modal-lg update-modal" role="dialog" aria-modal="true" aria-labelledby="updateModalTitle">
        <div class="modal-header">
          <h3 id="updateModalTitle">${tr('upd.title', 'Update available')} — ${PRODUCT} ${version}</h3>
          <button class="btn ghost small" data-upd="later" aria-label="${tr('common.close', 'Close')}" title="${tr('common.close', 'Close')}">×</button>
        </div>
        <div class="modal-body" id="updateModalBody"></div>
        <div class="modal-footer" id="updateModalFooter"></div>
      </div>
    `, { zIndex: 10060 });
    openingModal = false;

    updateOverlay.querySelector('.modal-header [data-upd="later"]')?.addEventListener('click', closeUpdateModal);
    updateOverlay.addEventListener('click', (e) => {
      if (e.target === updateOverlay) closeUpdateModal();
    });

    if (initialState === 'ready') renderReadyState();
    else renderReviewState(notesHtml);
  }

  function wireUpdateUI({ getCurrentVersion } = {}) {
    window.hubAPI?.onUpdateAvailable?.((info) => {
      const currentVersion = typeof getCurrentVersion === 'function' ? getCurrentVersion() : '';
      showUpdateChangesModal(info, { currentVersion });
    });

    window.hubAPI?.onUpdateDownloadProgress?.((progress) => {
      if (!updateOverlay || !activeUpdateInfo) return;
      renderDownloadingState(progress || {});
      noteDownloadProgress();
    });

    window.hubAPI?.onUpdateDownloaded?.((info) => {
      stopStallWatch();
      if (info?.version) {
        activeUpdateInfo = { ...(activeUpdateInfo || {}), version: info.version };
      }
      if (!updateOverlay) {
        showUpdateChangesModal(activeUpdateInfo || info, { initialState: 'ready' });
        return;
      }
      renderReadyState();
    });

    window.hubAPI?.onUpdateError?.((err) => {
      stopStallWatch();
      if (!updateOverlay) return;
      renderErrorState(err?.message || '');
    });
  }

  async function handleManualUpdateCheckResult(res, { currentVersion, statusEl } = {}) {
    if (res?.status === 'available') {
      if (statusEl) statusEl.textContent = '';
      await showUpdateChangesModal(res, { currentVersion });
      return;
    }
    if (res?.status === 'dev') {
      if (statusEl) {
        const ver = res.currentVersion || currentVersion || '';
        if (PRODUCT !== 'Khayt') {
          // Bed Ready: no Khayt-repo workflow — show the flavor's own dev message.
          statusEl.textContent = res.message || `Source build${ver ? ` (${ver})` : ''}.`;
        } else {
          statusEl.innerHTML = html`Source build${ver ? ` (${ver})` : ''}. New features ship on <strong>main</strong> first — in your repo folder run <code>git pull origin main</code> then <code>npm start</code>. Installed DMG/auto-update only moves when a new GitHub Release is published (see <a href="https://github.com/khaytapp/Khayt/blob/main/docs/RELEASE-HOLD.md" target="_blank" rel="noopener">release hold</a>).`;
        }
      }
      return;
    }
    // Refused by "Make no internet calls" (D2: no one-time override): the
    // reason in the shop's language, never "update check failed".
    if (res?.status === 'blocked') {
      // Bed Ready has no Internet use page: the same words from the locale, never a blank line.
      if (statusEl) statusEl.textContent = window.KhaytInternetUse?.refusalText?.(res.blocked)
        || (typeof t === 'function' ? t('outbound.blocked.offline', { purpose: t('iu.in.updates') }) : 'Khayt is set to make no internet calls.');
      return;
    }
    if (res?.status === 'error') {
      if (statusEl) {
        statusEl.textContent = `⚠ Update check failed: ${res.message || 'unknown error'}`;
        // The library's own wording, kept but not shouted. `message` is now an
        // explanation for recognised failures, and the raw text is what somebody
        // quotes when reporting one — throwing it away would trade an unreadable
        // message for an undiagnosable one.
        if (res.detail) statusEl.title = res.detail;
        else statusEl.removeAttribute('title');
      }
      return;
    }
    if (res?.status === 'not-available') {
      const ver = res.currentVersion || currentVersion || '';
      if (statusEl) statusEl.textContent = ver ? `✓ You're up to date (${ver})` : '✓ You\'re up to date';
      return;
    }
    if (statusEl) statusEl.textContent = '⚠ Update check returned no result';
  }

  /**
   * The first start of a new version, for installs the update dialog never
   * saw (the Microsoft Store, an installer run by hand): the same "Before you
   * update" items, held until read (lib/main/launch-gate.js). There is no
   * "Later": the update has already happened, so this is the last moment the
   * shop can be told before it works on the new version.
   */
  async function showLaunchGateIfNeeded() {
    let gate = null;
    // The items in the shop's language (release-gates.json i18n), else English.
    const lang = (typeof i18n !== 'undefined' && i18n && i18n.current) || 'en';
    try { gate = await global.hubAPI?.launchGate?.(lang); } catch (_) { gate = null; }
    if (!gate || !Array.isArray(gate.items) || !gate.items.length) return false;
    const overlay = document.createElement('div');
    overlay.id = 'launchGateOverlay';
    overlay.className = 'modal-backdrop confirm-modal-overlay update-modal';
    overlay.style.zIndex = '10060';
    overlay.innerHTML = html`
      <div class="modal modal-form" role="dialog" aria-modal="true" aria-labelledby="launchGateTitle" style="max-width:560px;">
        <div class="modal-header"><h3 id="launchGateTitle">${tr('upd.launch_title', '{product} was updated to {version}', { product: PRODUCT, version: String(gate.version || '') })}</h3></div>
        <div class="modal-body">
          <div class="update-consent" role="group" aria-labelledby="launchGateHead">
            <h4 class="update-consent-head" id="launchGateHead">${tr('upd.consent_head', 'This update changes how you work')}</h4>
            <ul class="update-consent-list">${gate.items.map((x) => html`<li>${x}</li>`)}</ul>
            <label class="update-consent-accept">
              <input type="checkbox" id="launchGateAccept">
              <span>${tr('upd.launch_accept', 'I have read these changes')}</span>
            </label>
          </div>
        </div>
        <div class="modal-footer"><button class="btn primary" id="launchGateContinue" disabled>${tr('upd.launch_continue', 'Continue')}</button></div>
      </div>`;
    (document.getElementById('modalMount') || document.body).appendChild(overlay);
    // Everything else is inert while the gate is open: blocking Escape alone
    // left Tab and a screen reader free to reach the app behind it (security
    // review of #2610). Every sibling on the way from the overlay up to <body>
    // is made inert, and given back exactly as it was on Continue.
    const madeInert = [];
    const holdBack = (el) => {
      if (!el || el.nodeType !== 1 || el.inert || el === overlay || el.contains(overlay) || overlay.contains(el)) return;
      if (el.parentElement && el.parentElement.closest('[inert]')) return;   // already behind the gate
      el.inert = true;
      madeInert.push(el);
    };
    for (let node = overlay; node && node !== document.body && node.parentElement; node = node.parentElement) {
      for (const sib of node.parentElement.children) if (sib !== node) holdBack(sib);
    }
    // And whatever opens AFTER it (the update dialog, the PIN pad at start):
    // it would sit over the gate and work, so the update dialog could be
    // accepted for a newer version before these items were read (re-review
    // of #2610). Held back the same way until Continue.
    const later = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) holdBack(n);
    });
    later.observe(document.body, { childList: true, subtree: true });
    const accept = overlay.querySelector('#launchGateAccept');
    const go = overlay.querySelector('#launchGateContinue');
    accept.addEventListener('change', () => { go.disabled = !accept.checked; });
    // No backdrop click and no Escape: read, ticked and continued, or not at all.
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); } }, true);
    go.addEventListener('click', async () => {
      if (!accept.checked) return;
      go.disabled = true;
      try { await global.hubAPI?.launchGateAccept?.(); } catch (e) { console.error('launch gate accept failed:', e); }
      later.disconnect();
      for (const el of madeInert) el.inert = false;
      overlay.remove();
    });
    accept.focus();
    return true;
  }

  const api = {
    wireUpdateUI,
    showUpdateChangesModal,
    handleManualUpdateCheckResult,
    showLaunchGateIfNeeded,
  };

  Object.assign(global, api);
  global.KhaytUpdateUI = api;
})(window);
