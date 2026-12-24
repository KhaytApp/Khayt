/**
 * Application boot: setup wizard and DOMContentLoaded initialization.
 */

// Uncaught errors and dead promises are handled in error-report.js, which is
// loaded first so that boot itself is covered. See the comment there.

function detectSystemLang() {
  const raw = (navigator.language || 'en').toLowerCase();
  const map = { en: 'en', ar: 'ar', de: 'de', es: 'es', fr: 'fr', zh: 'zh', ja: 'ja' };
  const base = raw.split('-')[0];
  return map[base] || 'en';
}

/* ============================================================
   Setup wizard (Business Mode first-run)
   ============================================================ */
function shouldShowSetupWizard() {
  if (settings.firstRunDone) return false;
  if (settings.firstRun === false) return false;
  return true;
}

/** One-time fix: shops with data but wizard flags never persisted (import / upgrade). */
function normalizeWizardFlagsAfterLoad() {
  if (settings.firstRunDone) {
    if (settings.firstRun) {
      settings.firstRun = false;
      saveAll();
    }
    return;
  }
  // Real user activity = orders, clients, or machines. Inventory is intentionally
  // seeded with a few starter filaments on a fresh install, so it must NOT count
  // here — otherwise a brand-new shop looks "existing" and the onboarding wizard
  // is wrongly skipped for first-time users.
  const hasShopData =
    printLog.length > 0 ||
    clients.length > 0 ||
    machines.length > 0 ||
    operators.length > 0;
  if (hasShopData) {
    settings.firstRun = false;
    settings.firstRunDone = true;
    saveAll();
  }
}

function initWizard() {
  if (!shouldShowSetupWizard()) return;

  // Bed Ready is a solo maker app with sane defaults (enthusiast/commerce-free
  // mode, "Bed Ready" identity, one look). There's nothing to onboard, so skip
  // the wizard entirely — detect the system language for a good first start,
  // mark first-run done, and drop straight into the app.
  const IS_BR = (typeof document !== 'undefined' && document.documentElement.dataset.app === 'bedready');
  if (IS_BR) {
    // This runs only on a genuine first launch (shouldShowSetupWizard gate), so
    // there's no user-chosen language yet — match the OS locale for a good start.
    // (settings.lang defaults to 'en', so we must detect unconditionally here, not
    // fall back with `settings.lang || …`, which would always pick 'en'.)
    const lang = detectSystemLang();
    settings.lang = lang;
    try { i18n.set(lang, { silent: true }); } catch (e) { /* non-fatal */ }
    settings.firstRun = false;
    settings.firstRunDone = true;
    saveAll();
    return;
  }

  const wiz = $('#setup-wizard');
  if (!wiz) return;
  wiz.style.display = 'flex';

  // (Bed Ready returned above — the wizard below only runs for Khayt.)
  let selectedMode = 'simple';
  let selectedBizType = 'solo';
  let selectedDesign = settings.designTheme || 'khayt';
  let pendingPin = null;
  let pendingRecoveryCode = null;
  let securitySkipped = true;

  const langSel = $('#wizLang');
  if (langSel) {
    langSel.value = settings.lang || detectSystemLang();
    i18n.set(langSel.value, { silent: true });
  }
  i18n.applyToDom(wiz);

  function goToStep(n) {
    wiz.querySelectorAll('.wizard-step').forEach(s => s.style.display = 'none');
    const step = $(`#wiz-step-${n}`);
    if (step) step.style.display = '';
    wiz.querySelectorAll('.wizard-dot').forEach(d => {
      d.classList.toggle('active', parseInt(d.dataset.step, 10) <= n);
    });
    if (n === 2) {
      globalThis.KhaytThemePicker?.mountWizardPicker?.(
        $('#wizDesignThemePicker'),
        selectedDesign,
      );
    }
  }

  const wizEscHandler = (e) => {
    if (e.key !== 'Escape' || wiz.style.display === 'none') return;
    if (_escHandlerStack?.length) return;
    e.preventDefault();
    confirmModal(t('wiz.skip_confirm') || 'Skip setup and use defaults? You can finish this later in Settings.', {
      okText: t('wiz.skip_ok') || 'Skip for now',
      cancelText: t('common.cancel'),
    }).then((ok) => { if (ok) finishWizard(); });
  };
  document.addEventListener('keydown', wizEscHandler);

  wiz.addEventListener('click', e => {
    const backBtn = e.target.closest('[data-prev]');
    const nextBtn = e.target.closest('[data-next]');
    const finishBtn = e.target.closest('#wizFinish');

    if (backBtn) {
      goToStep(parseInt(backBtn.dataset.prev, 10));
      return;
    }

    if (nextBtn && nextBtn.id !== 'wizRecoveryContinue') {
      const step = parseInt(nextBtn.dataset.next, 10);
      // Business-type options auto-advance via data-next; capture the chosen mode
      // here because this branch runs before any .wizard-option handling.
      if (nextBtn.classList.contains('wizard-option') && nextBtn.dataset.mode) {
        wiz.querySelectorAll('.wizard-option').forEach(o => o.classList.remove('selected'));
        nextBtn.classList.add('selected');
        selectedMode = nextBtn.dataset.mode;
        selectedBizType = nextBtn.dataset.bizType || selectedMode;
      }
      // Persist the chosen language when leaving the language step — keyed on the
      // source step (not the destination) so it fires whether the next step is 2
      // (Khayt) or 3 (Bed Ready, which skips the design step).
      if (nextBtn.closest('#wiz-step-1')) {
        const lang = $('#wizLang')?.value || 'en';
        settings.lang = lang;
        i18n.set(lang);
        i18n.applyToDom(wiz);
        // The VAT-registered box is NOT ticked for the shop, whatever the language (#2958 read,
        // D1): it means "VAT-registered", and an Arabic hobbyist clicking through would otherwise
        // charge 15% VAT they are not registered for. Only the shop ticks it.
      }
      if (nextBtn.closest('#wiz-step-2')) {
        const picker = $('#wizDesignThemePicker');
        selectedDesign = globalThis.KhaytThemePicker?.getWizardSelection?.(picker) || selectedDesign;
        settings.designTheme = selectedDesign;
        const theme = globalThis.KhaytThemeRegistry?.getTheme(selectedDesign);
        if (theme?.defaultAppearance) {
          settings.theme = theme.defaultAppearance;
          if (typeof applyTheme === 'function') applyTheme(theme.defaultAppearance);
        }
        if (typeof applyDesignSettings === 'function') applyDesignSettings();
      }
      goToStep(step);
      return;
    }

    if (finishBtn) finishWizard();
  });

  $('#wizSecuritySkip')?.addEventListener('click', () => {
    pendingPin = null;
    pendingRecoveryCode = null;
    securitySkipped = true;
    goToStep(IS_BR ? 5 : 4);   // Bed Ready skips the business-type step
  });

  $('#wizSecurityContinue')?.addEventListener('click', () => {
    const errEl = $('#wizPinError');
    const pin = ($('#wizPin')?.value || '').trim();
    const confirm = ($('#wizPinConfirm')?.value || '').trim();
    if (!isValidPin(pin)) {
      if (errEl) errEl.textContent = t('sec.pin_invalid_format');
      return;
    }
    if (isWeakPin(pin)) {
      if (errEl) errEl.textContent = t('sec.pin_weak');
      return;
    }
    if (pin !== confirm) {
      if (errEl) errEl.textContent = t('sec.pin_mismatch');
      return;
    }
    if (errEl) errEl.textContent = '';
    pendingPin = pin;
    pendingRecoveryCode = generateRecoveryCode();
    securitySkipped = false;
    $('#wizSecuritySetup').style.display = 'none';
    $('#wizSecurityRecovery').style.display = '';
    const codeEl = $('#wizRecoveryCode');
    if (codeEl) codeEl.textContent = formatRecoveryCode(pendingRecoveryCode);
    const savedCb = $('#wizRecoverySaved');
    const contBtn = $('#wizRecoveryContinue');
    if (savedCb) savedCb.checked = false;
    if (contBtn) contBtn.disabled = true;
    i18n.applyToDom($('#wizSecurityRecovery'));
  });

  $('#wizRecoverySaved')?.addEventListener('change', e => {
    const contBtn = $('#wizRecoveryContinue');
    if (contBtn) contBtn.disabled = !e.target.checked;
  });

  $('#wizRecoveryContinue')?.addEventListener('click', () => {
    if (!$('#wizRecoverySaved')?.checked) return;
    goToStep(IS_BR ? 5 : 4);   // Bed Ready skips the business-type step
  });

  $('#wizRecoveryCopy')?.addEventListener('click', async () => {
    if (!pendingRecoveryCode) return;
    const res = await copyRecoveryCode(pendingRecoveryCode);
    toast(res.ok ? t('sec.copied') : t('sec.copy_failed'), res.ok ? 'success' : 'error');
  });

  $('#wizRecoveryDownload')?.addEventListener('click', async () => {
    if (!pendingRecoveryCode) return;
    const res = await downloadRecoveryCode(pendingRecoveryCode);
    toast(res.ok ? t('sec.downloaded') : t('sec.download_failed'), res.ok ? 'success' : 'error');
  });

  async function finishWizard() {
    const bizName = $('#wizBizName')?.value.trim();
    const currency = $('#wizCurrency')?.value;

    if (bizName) {
      settings.businessName = bizName;
      // Into the shop's FIRST content language, not English: a shop that set
      // itself up in Arabic had its name written to a field it never sees.
      KhaytContentLanguages.write(settings, 'biz',
        KhaytContentLanguages.contentLangs(settings)[0], bizName);
    }
    settings.currency = currency;
    settings.mode = selectedMode;
    settings.businessType = selectedBizType;
    // First printer (optional) — gives the queue + calculator a machine to use.
    const machName = $('#wizMachine')?.value.trim();
    if (machName && Array.isArray(machines) && machines.length === 0) {
      const palette = (typeof MACHINE_COLORS !== 'undefined' && MACHINE_COLORS.length) ? MACHINE_COLORS : ['#5b9cf0'];
      machines.push({ id: uid('MACH'), name: machName, color: palette[0] });
    }
    settings.designTheme = selectedDesign || settings.designTheme || 'studio';
    const finishTheme = globalThis.KhaytThemeRegistry?.getTheme(settings.designTheme);
    if (finishTheme?.defaultAppearance) settings.theme = finishTheme.defaultAppearance;
    else if (!settings.theme) settings.theme = 'light';
    if (selectedBizType === 'farm') {
      const w = { ...(settings.wipLimits || {}) };
      if (!w.printing) {
        settings.wipLimits = { pending: 30, printing: 6, post: 8, qc: 4, ...w };
      }
      if (locations.length === 1) {
        locations.push({ id: uid('LOC'), name: t('farm.second_site') || 'Site 2', address: '' });
      }
    }
    // Asked, not assumed (Dec 3 review, item 10): only a Saudi shop that says it is VAT-registered
    // gets ZATCA invoices, and it gets VAT with them; every other new shop gets neither.
    const vatRegistered = ($('#wizCurrency')?.value || settings.currency) === 'SAR' && $('#wizEnableZatca')?.checked === true;
    settings.enableZatca = vatRegistered;
    // Saudi Arabia's 15%, the switch and the tax profile together: the bills go by the profile (lib/settings-edit.js saudiVat).
    if (vatRegistered) settings = KhaytSettingsEdit.saudiVat(settings);
    const enableOnline = $('#wizEnableOnline')?.checked === true;
    settings.onlineEnabled = enableOnline;
    if (enableOnline && typeof applyOnlineLanPrefs === 'function') {
      settings.lanApi = applyOnlineLanPrefs(settings.lanApi, true);
    }
    // Enthusiast (hobbyist) mode has no commerce — force business toggles off.
    if (selectedMode === 'enthusiast') {
      settings.enableZatca = false;
      settings.onlineEnabled = false;
      // No commerce, no tax (#2958 read, D2): VAT off and its rate cleared too.
      settings = KhaytSettingsEdit.setVat(settings, false);
    }

    if (!securitySkipped && pendingPin && pendingRecoveryCode) {
      await setupAdminSecurity({ pin: pendingPin, recoveryCodePlain: pendingRecoveryCode });
      const admin = getAdminOperator();
      if (admin && bizName) admin.name = bizName;
    } else {
      settings.securityEnabled = false;
      settings.recoveryCodeHash = '';
      settings.operatorLockEnabled = false;   // the lock only: people in the book stay, here and on the shop's other devices
      settings.activeOperatorId = null;
    }

    settings.firstRun = false;
    settings.firstRunDone = true;
    await flushSave();

    document.removeEventListener('keydown', wizEscHandler);
    wiz.style.display = 'none';
    // The crash-report ask waits until the shop is set up.
    if (typeof renderTelemetryAsk === 'function') renderTelemetryAsk();
    applyTheme(settings.theme);
    if (typeof applyDesignSettings === 'function') applyDesignSettings();
    applyMode();
    loadSettingsIntoForm();
    if (enableOnline && typeof startLanServer === 'function') {
      startLanServer().catch(() => {});
    }
    applyOperatorPermissions();
    initialRender();
    refreshCurrencyLabels();
    toast(t('wiz.welcome_done'), 'success', 4000);
    // Kick off the guided tour for first-time owners.
    if (typeof startTour === 'function') setTimeout(startTour, 800);
  }

  // The VAT question is a Saudi one: shown only while the currency is SAR.
  const syncVatRow = () => {
    const row = $('#wizVatRow');
    if (row) row.style.display = ($('#wizCurrency')?.value === 'SAR') ? 'flex' : 'none';
  };
  $('#wizCurrency')?.addEventListener('change', syncVatRow);
  syncVatRow();

  goToStep(1);
}

/* ============================================================
   Boot
   ============================================================ */
if (typeof document !== 'undefined') {
/**
 * The main process changed ONE job on disk (a printer's move, a customer's survey): take that
 * job from the book and copy it into the object the window already holds. A whole-book reload
 * swapped every record for a new object, so an open editor saved into a copy nothing used.
 * A save still waiting out saveAll's 300 ms debounce is written FIRST — otherwise the read-back
 * would replace an edit made a moment ago to that very job.
 */
async function mergeOrderFromDisk(id, opts) {
  if ((!opts || opts.flush !== false) && typeof flushSave === 'function') await flushSave();
  const store = await window.hubAPI.loadStore();
  const fresh = store && !store.__corrupt && (store.printLog || []).find((o) => o && o.id === id);
  if (!fresh) return;
  const mine = printLog.find((o) => o && o.id === id);
  if (mine) {
    for (const k of Object.keys(mine)) if (!(k in fresh)) delete mine[k];
    Object.assign(mine, fresh);
  } else {
    printLog.unshift(fresh);
  }
}

/**
 * Main wrote these collections from a phone (POST /api/store/deltas, the REST routes): read them back
 * from the book and MERGE them INTO the objects the window holds, as mergeOrderFromDisk does for one
 * job, so an editor open on any record keeps saving into the record the book holds (#3415 review).
 *
 * 1. Every pending edit is written FIRST (flushSave), and again if one arrived while the book was
 *    being read, so an edit made a moment ago is saved, never replaced by the read-back. With nothing
 *    pending NOTHING is written: a save already on its way is waited for, and that is all. A whole-book
 *    save here would send the window's older copies of what the phone just wrote, which main's save
 *    guard reads as a window behind and tells again: three writes and two renders for one push.
 * 2. Each record on disk is copied into the window's object of the same id (or added); a record
 *    that left the book leaves the window when the book holds its tombstone. One the window holds
 *    that the book has neither seen nor deleted stays (it is this window's, still being saved).
 * 3. The read-back records are KNOWN to the change index (KhaytSync.markKnown): the next save must
 *    not re-stamp what the phone wrote, or the phone's next edit from that rev is refused as stale.
 *    A job missing its date, status or project is completed as every screen reads it ('' : the Mac's
 *    decode, KhaytStoreValidate.normalizeOrder) BEFORE it is merged and told to the index: left to
 *    applyStoreFromSnapshot it came back as a COPY (an open editor detached) and with content the
 *    index had not been told (re-stamped by the next save).
 * → true when something was taken.
 */
/**
 * The waste row a LAN write sent with a job (`payload.waste`, lib/lan-rest.js orderQcFail), taken
 * into this window's copy: the row added once, and its draw (`waste.drawn`) taken off this
 * window's own spools, with the usage line the book wrote (from `payload.spools`).
 * → whether anything was taken.
 */
function takeLanWasteAndSpools(payload) {
  // The phone's draw is applied to THIS window's spools as a change (waste.drawn: which
  // spool, how many grams), not by taking the disk's spool whole: a desk deduction still
  // waiting for its save is kept, and a desk and a phone failure both come off the shelf.
  // Once per waste row: a row this window already holds has had its draw applied.
  const w = payload && payload.waste;
  if (!w || typeof w !== 'object' || !w.id || typeof wasteLog === 'undefined') return false;
  if (wasteLog.some((x) => x && x.id === w.id)) return false;
  wasteLog.unshift(w);
  const sent = payload && Array.isArray(payload.spools) ? payload.spools : [];
  if (Array.isArray(w.drawn) && typeof inventory !== 'undefined') {
    for (const d of w.drawn) {
      const grams = Math.max(0, +((d && d.grams)) || 0);
      if (!d || d.spoolId == null || grams <= 0) continue;
      const mine = inventory.find((x) => x && x.id === d.spoolId);
      if (!mine) continue;   // deleted here since: the filament went with it
      mine.weight = Math.max(0, (+mine.weight || 0) - grams);
      // The usage line the book wrote for this failure (tagged with its waste id), for the lot recall.
      const theirs = sent.find((s) => s && s.id === d.spoolId);
      const line = theirs && Array.isArray(theirs.usageHistory)
        ? theirs.usageHistory.find((h) => h && typeof h === 'object' && String(h.wasteId) === String(w.id))
        : null;
      if (line) {
        if (!Array.isArray(mine.usageHistory)) mine.usageHistory = [];
        const copy = {};
        for (const [k, v] of Object.entries(line)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          copy[k] = v;
        }
        mine.usageHistory.unshift(copy);
        if (mine.usageHistory.length > 200) mine.usageHistory.length = 200;   // lib/order-deduction.js USAGE_CAP
      }
    }
  }
  if (typeof renderWasteLog === 'function') renderWasteLog();
  if (typeof renderInventory === 'function' && document.querySelector('#inventory-tab.active')) renderInventory();
  return true;
}

async function mergeCollectionsFromDisk(names) {
  const list = (Array.isArray(names) ? names : []).filter((n) => typeof n === 'string' && n);
  if (!list.length) return false;
  // What each named record held when it was last saved: an edit made while the book was being read
  // is told apart from it, after the last try.
  const savedAs = new Map();
  const noteSaved = () => {
    savedAs.clear();
    const h = typeof collectStoreCollections === 'function' ? collectStoreCollections() : {};
    for (const n of list) for (const r of Array.isArray(h[n]) ? h[n] : []) if (r && typeof r === 'object' && r.id != null) savedAs.set(n + ':' + r.id, JSON.stringify(r));
  };
  let fresh = null;
  for (let tries = 0; tries < 3; tries++) {
    const pending = typeof _saveAllTimer !== 'undefined' && !!_saveAllTimer;
    if (pending && typeof flushSave === 'function') { const saving = flushSave(); noteSaved(); await saving; }
    else { noteSaved(); if (typeof _saveChain !== 'undefined' && _saveChain) await _saveChain; }
    fresh = await window.hubAPI.loadStore();
    if (!(typeof _saveAllTimer !== 'undefined' && _saveAllTimer)) break;   // nothing new since the flush
  }
  if (!fresh || fresh.__corrupt) return false;
  const held = typeof collectStoreCollections === 'function' ? collectStoreCollections() : {};
  // A record changed since it was last saved is LEFT as the window has it, never overwritten, and not
  // told to the index as the phone's. ALWAYS compared, not only while the save timer is set: the 300 ms
  // timer can fire (and its save start) while the book is being read, so the timer is clear, the read
  // is older than the edit, and overwriting the edit with it let markKnown wave the old copy through on
  // the next save (Fable, #3425). Its own save follows, and main's save guard settles it against the
  // phone's copy, keeping whichever loses (lib/main/phone-folded.js).
  const editedHere = (n, r) => savedAs.get(n + ':' + r.id) !== JSON.stringify(r);
  const deleted = new Set((Array.isArray(fresh.tombstones) ? fresh.tombstones : [])
    .filter((t) => t && typeof t === 'object').map((t) => t.collection + ':' + t.id));
  const part = {};
  const known = [];
  for (const n of list) {
    if (!Array.isArray(fresh[n])) continue;
    const mine = Array.isArray(held[n]) ? held[n] : [];
    // Tombstones and the activity log are not edited in place: taken as the book has them.
    if (n === 'tombstones' || n === 'auditLog') { part[n] = fresh[n]; continue; }
    const byId = new Map();
    for (const r of mine) if (r && typeof r === 'object' && r.id != null && !byId.has(r.id)) byId.set(r.id, r);
    const onDisk = new Set();
    const rows = [];
    const took = [];
    for (const raw of fresh[n]) {
      if (!raw || typeof raw !== 'object') continue;
      const f = n === 'printLog' && typeof KhaytStoreValidate !== 'undefined' ? KhaytStoreValidate.normalizeOrder(raw) : raw;
      const r = f.id != null ? byId.get(f.id) : null;
      if (f.id != null) onDisk.add(f.id);
      if (r && editedHere(n, r)) {
        rows.push(r);   // being edited: not overwritten, and not told to the index as the phone's
      } else if (r) {
        for (const k of Object.keys(r)) if (!(k in f)) delete r[k];
        Object.assign(r, f);
        rows.push(r);
        took.push(r);
      } else {
        rows.push(f);
        took.push(f);
      }
    }
    const gone = [];
    for (const r of mine) {
      if (!r || typeof r !== 'object' || r.id == null || onDisk.has(r.id)) continue;
      if (deleted.has(n + ':' + r.id)) { gone.push(r.id); continue; }
      rows.push(r);   // this window's own, not yet on disk and not deleted there
    }
    part[n] = rows;
    known.push([n, took, gone]);
  }
  if (!Object.keys(part).length) return false;
  applyStoreFromSnapshot(part);
  try {
    if (window.KhaytSync && typeof KhaytSync.markKnown === 'function') {
      for (const [n, took, gone] of known) KhaytSync.markKnown(n, took, undefined, gone);
    }
  } catch (e) { console.error('lan-book-updated: markKnown failed:', e); }
  return true;
}

/**
 * WHAT A PHONE'S CHANGE REDRAWS. Not initialRender, which re-runs the boot checks (recurring orders,
 * subscription billing, due-date notices) and redraws every screen, settings included, for each push.
 *
 * THE OPEN SCREEN, exactly as opening it draws it: switchTab(the open tab) is a re-render that keeps the
 * place (renderer/shell.js), and it draws every list and figure on that screen, so a screen is never
 * left showing an old balance because one of the collections it reads was not on a list here (Fable,
 * #3425: Customers open, a phone records a payment, the balance stayed old until a tab change). The
 * screens not open are drawn when opened. BOOK_TABS are the screens that show the book; the others
 * (settings, the calculator, the converters, the print library) hold their own unsaved inputs and are
 * never redrawn under someone (test/lan-book-readback.test.js checks every tab is one or the other).
 *
 * BOOK_UPDATE_RENDERS: what is drawn OUTSIDE the open screen, from these collections: the Jobs count
 * on its tab button, the waiting-list count, the machine list in Settings.
 */
const BOOK_TABS = Object.freeze(['dashboard-tab', 'queue-tab', 'logs-tab', 'clients-tab', 'expenses-tab', 'waste-tab',
  'inventory-tab', 'analytics-tab', 'catalog-tab', 'portfolio-tab', 'gift-cards-tab']);
const BOOK_UPDATE_RENDERS = Object.freeze({
  printLog: ['updateTabBadges'],
  waitingList: ['updateWaitingBadge'],
  waitingListHistory: ['updateWaitingBadge'],
  machMaintTasks: ['renderMachines'],
  machMaintLog: ['renderMachines'],
});
/** Collections no screen shows: a push of only these redraws nothing. */
const BOOK_UPDATE_UNSHOWN = Object.freeze(['tombstones', 'auditLog']);

/**
 * Redraw after a phone's change, keeping the person at the keyboard where they were: a field being
 * typed in that a redraw replaced gets its focus, text and caret back on its successor (same id),
 * so a search box or a filter is not emptied under someone mid-word while a phone syncs.
 */
function renderAfterBookUpdate(names) {
  const fns = [];
  for (const n of names) for (const f of (BOOK_UPDATE_RENDERS[n] || [])) if (!fns.includes(f)) fns.push(f);
  const shown = names.some((n) => !BOOK_UPDATE_UNSHOWN.includes(n));
  const open = typeof document.querySelector === 'function' ? document.querySelector('.tab-content.active') : null;
  const tab = shown && open && BOOK_TABS.includes(open.id) && typeof globalThis.switchTab === 'function' ? open.id : null;
  if (!fns.length && !tab) return;
  const active = document.activeElement;
  const typing = active && active.id && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) ? {
    id: active.id, value: active.value,
    start: typeof active.selectionStart === 'number' ? active.selectionStart : null,
    end: typeof active.selectionEnd === 'number' ? active.selectionEnd : null,
  } : null;
  if (tab) { try { globalThis.switchTab(tab); } catch (e) { console.error('lan-book-updated: switchTab:', e); } }
  for (const f of fns) {
    const fn = typeof globalThis[f] === 'function' ? globalThis[f] : null;
    if (!fn) continue;   // the Bed Ready flavour ships without some screens
    try { fn(); } catch (e) { console.error('lan-book-updated: ' + f + ':', e); }
  }
  try { if (typeof i18n !== 'undefined') i18n.applyToDom(); } catch (_) { /* labels only */ }
  try { if (typeof refreshCurrencyLabels === 'function') refreshCurrencyLabels(); } catch (_) { /* labels only */ }
  if (typing && document.activeElement !== active) {
    const now = document.getElementById(typing.id);
    if (now && now !== active && /^(INPUT|TEXTAREA|SELECT)$/.test(now.tagName)) {
      if (now.value !== typing.value) now.value = typing.value;
      try { now.focus({ preventScroll: true }); } catch (_) { now.focus(); }
      if (typing.start !== null && typeof now.setSelectionRange === 'function') {
        try { now.setSelectionRange(typing.start, typing.end); } catch (_) { /* not a text field */ }
      }
    }
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  await loadAll();
  pruneExpiredNotifs();

  restoreActiveLocationFromSession?.();
  normalizeWizardFlagsAfterLoad();
  if (!settings.firstRunDone && (printLog.length > 0 || clients.length > 0)) {
    settings.mode = settings.mode || 'professional';
  }

  applyTheme(settings.theme || 'light');
  if (typeof KhaytCustomThemes?.loadCustomThemes === 'function') {
    await KhaytCustomThemes.loadCustomThemes();
  }
  if (typeof applyDesignSettings === 'function') applyDesignSettings();
  applyMode();
  i18n.init();
  if (settings.lang) i18n.set(settings.lang, { silent: true });
  const langSel = $('#langSelect');
  if (langSel) langSel.value = i18n.current;

  wireEvents();
  loadSettingsIntoForm();
  // The calculator opens on the shop's own electricity price, not Khayt's 0.18.
  if (typeof seedCalcElecRate === 'function') seedCalcElecRate(0.18);
  refreshCurrencyLabels();
  initialRender();
  if (typeof wireFormLabels === 'function') wireFormLabels(); // a11y: associate static form labels
  if (typeof followNewJobPreset === 'function') followNewJobPreset();   // the preset marked "Use for new jobs"
  updateNotifBadge();
  applyProductionPause();
  // Feature 7 (new 8-pack): Apply operator permissions at startup
  applyOperatorPermissions();
  // Show/hide the nav operator switch button
  const navOpBtn = $('#btnNavSwitchOp');
  if (navOpBtn) navOpBtn.style.display = settings.operatorLockEnabled ? 'inline-flex' : 'none';

  initAppShell();
  if (typeof maybeShowZatcaOffNotice === 'function') maybeShowZatcaOffNotice().catch((e) => console.error('ZATCA notice:', e));
  // Tracking pages a full customer erase is still taking down: at launch, then
  // every ten minutes, until the cloud has said yes to each (clients.js).
  if (typeof runPortalTakedowns === 'function') {
    setTimeout(() => runPortalTakedowns(), 20 * 1000);
    setInterval(() => runPortalTakedowns(), 10 * 60 * 1000);
  }

  // Feature 2 (new batch): Start live printer polling for connected machines
  const apiMachines = activeMachines().filter(m => m.printerApi?.type && m.printerApi.type !== 'none');
  if (typeof notePrinterPolling === 'function') notePrinterPolling();
  if (apiMachines.length > 0 && window.hubAPI?.startPrinterPolling) {
    window.hubAPI.startPrinterPolling(apiMachines).then(cache => {
      machineStatusCache = cache || {};
      updateKanbanLiveStatus();
      if (typeof updateDashLivePrinters === 'function') updateDashLivePrinters();
      // The machines page reads the same poll. It had no live state at all, so a
      // printer mid-job showed only its (order-derived) job count — which is zero
      // for anything sent to the printer outside Khayt.
      if (typeof updateMachinesLiveStatus === 'function') updateMachinesLiveStatus();
      // Seed the alert baseline from the first poll; don't alert on initial state.
      if (typeof dispatchPrinterAlerts === 'function') dispatchPrinterAlerts(machineStatusCache);
    }).catch(() => {});
  }
  // A plug the main process switched off after a cooled print (lib/main/smart-plug.js).
  window.hubAPI?.onSmartPlugAutoOff?.((d) => {
    toast(t('splug.auto_off_done', { name: (d && d.name) || '' }), 'info', 8000);
    if (d && d.machineId && typeof refreshPlug === 'function') refreshPlug(d.machineId);
  });
  if (window.hubAPI?.onPrinterStatusUpdate) {
    window.hubAPI.onPrinterStatusUpdate(data => {
      machineStatusCache = data || {};
      updateKanbanLiveStatus();
      if (typeof updateDashLivePrinters === 'function') updateDashLivePrinters();
      if (typeof updateMachinesLiveStatus === 'function') updateMachinesLiveStatus();
      if (typeof dispatchPrinterAlerts === 'function') dispatchPrinterAlerts(machineStatusCache);
    });
  }

  let currentVersion = '2.0.16';
  if (window.hubAPI?.appVersion) {
    try { currentVersion = await window.hubAPI.appVersion(); }
    catch (_) {}
  }
  if ($('#appVersion')) $('#appVersion').textContent = currentVersion || '2.0.16 (dev)';
  const betaBadge = $('#appVersionBeta');
  if (betaBadge) betaBadge.hidden = !/-beta/i.test(String(currentVersion || ''));

  // ── Post-update "data survived" toast ────────────────────────────────────────
  // If the previous session stored a pending-update version and we're now running
  // that version (or any newer one), show a brief confirmation.
  (function checkPostUpdateNotice() {
    const pendingVer = localStorage.getItem('khayt_pending_update_to');
    if (!pendingVer) return;
    // Strip only the pre-release suffix ('2.1.0-beta.1' → '2.1.0') before comparing.
    // Don't use a regex that removes hyphens mid-string — that collapses '2.0.4-beta.1'
    // to '2.0.41' and confuses the comparator.
    const norm = v => (v || '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
    const gte = (a, b) => {
      const [aa, ba] = [norm(a), norm(b)];
      const len = Math.max(aa.length, ba.length);
      for (let i = 0; i < len; i++) {
        if ((aa[i] || 0) > (ba[i] || 0)) return true;
        if ((aa[i] || 0) < (ba[i] || 0)) return false;
      }
      return true; // equal
    };
    // Extra guard: if currentVersion still carries a pre-release tag (e.g. '-beta.1')
    // the stable release hasn't landed yet — suppress the toast.
    const isStable = !String(currentVersion).includes('-');
    if (isStable && gte(currentVersion, pendingVer)) {
      localStorage.removeItem('khayt_pending_update_to');
      setTimeout(() => {
        const brand = (typeof document !== 'undefined' && document.documentElement.dataset.app === 'bedready') ? 'Bed Ready' : 'Khayt';
        toast(
          `✅ Updated to ${brand} ${currentVersion} — your data is intact. ` +
          'A pre-update backup was saved to Settings → Backup.',
          'success', 7000
        );
      }, 2500); // slight delay so the UI is fully painted first
    }
  })();

  // ── Auto-updater UI (changelog review before download/install) ─────
  // Push the saved beta-channel preference to main before the startup check,
  // so opted-in testers are offered beta builds on the launch auto-check.
  if (typeof settings !== 'undefined') {
    window.hubAPI?.setUpdateOptions?.({ allowBeta: !!settings.betaUpdates });
  }
  wireUpdateUI({ getCurrentVersion: () => currentVersion });

  // ── The menu bar's commands (main.js sendMenuCommand) ────────────────────
  // Each does exactly what the window's own control does, so a menu item can
  // never drift from the button it stands in for.
  window.hubAPI?.onMenuCommand?.((cmd) => {
    const open = (typeof openSettingsSection === 'function') ? openSettingsSection : window.KhaytShell?.openSettingsSection;
    if (cmd === 'open-settings') {
      if (open) open(document.querySelector('.settings-nav-item.active')?.dataset.settingsSection || 'general');
    } else if (cmd === 'check-updates') {
      const btn = document.getElementById('btnCheckForUpdates');
      if (!btn) return;
      // Updates sits in General since the 14 panes; Bed Ready keeps Data.
      if (open) open(document.getElementById('settings-panel-general') ? 'general' : 'data');
      btn.scrollIntoView({ block: 'center' });
      if (!btn.disabled) btn.click();
    } else if (cmd === 'report-problem') {
      // Help ▸ "Report a problem or idea…" (renderer/beta-thanks-sheet.js).
      window.KhaytReportSheet?.open?.();
    }
  });

  // ── Manual "Check for updates" button in Settings ────────────────────────
  (function wireCheckForUpdatesBtn() {
    const btn = document.getElementById('btnCheckForUpdates');
    const msg = document.getElementById('updateStatusMsg');
    if (!btn || !window.hubAPI?.checkForUpdates) return;

    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Checking…';
      if (msg) msg.textContent = '';
      try {
        // outbound-exempt: ipc — main's hub:check-for-updates asks the gate (lib/updater.js)
        const res = await window.hubAPI.checkForUpdates();
        await handleManualUpdateCheckResult(res, { currentVersion, statusEl: msg });
      } catch (e) {
        if (msg) msg.textContent = '⚠ Check failed';
      } finally {
        btn.disabled = false;
        btn.textContent = t('set.check_updates') || 'Check for updates';
      }
    });
  })();

  // Email digest scheduler — checks every 5 minutes
  setInterval(checkAndSendDigest, 5 * 60 * 1000);
  setTimeout(checkAndSendDigest, 10_000); // also run ~10s after boot in case we're already in the send window

  // Daily auto-backup (silent) + populate last-backup label
  maybeAutoBackup();
  updateLastBackupDisplay();

  // Opt-in: auto-draft purchase orders for items at their reorder point.
  if (typeof maybeAutoDraftPurchaseOrders === 'function') { try { maybeAutoDraftPurchaseOrders(); } catch (e) { console.warn('auto-draft PO:', e); } }

  // Inject contextual coach tips on tagged inputs (respects settings.coachTips).
  if (typeof applyCoachTips === 'function') { try { applyCoachTips(document); } catch (e) { /* non-fatal */ } }

  // When connectivity returns, immediately flush any changes stranded offline
  // (resets the sync backoff). No-op when cloud sync is off.
  window.addEventListener('online', () => {
    try { if (window.KhaytCloudSync?.isOn()) KhaytCloudSync.flush(); } catch (e) { /* non-fatal */ }
  });

  // iOS companion: react to spools/orders changed via LAN API from phone
  // Quit handshake: persist the debounced save before the app exits. Without this, any
  // edit made within saveAll()'s ~300ms debounce of Cmd+Q or a window close was lost.
  // A restore main kept only in part (the role guard put some of it back).
  window.hubAPI?.onRestoreRefused?.((refused) => { if (typeof _restoreRefused === 'function') _restoreRefused(refused); });

  if (window.hubAPI?.onFlushSaveRequest) {
    window.hubAPI.onFlushSaveRequest(() => {
      Promise.resolve()
        .then(() => flushSave())
        .catch((e) => console.error('flushSave on quit failed:', e))
        // A copy the disk refused earlier: one more try, as it is in memory only.
        .then(() => (typeof KhaytCloudSync !== 'undefined' && KhaytCloudSync.writeOwed ? KhaytCloudSync.writeOwed() : null))
        .catch((e) => console.error('writing the kept copies on quit failed:', e))
        .finally(() => { try { window.hubAPI.flushSaveDone(); } catch (_) { /* quitting anyway */ } });
    });
  }
  // Backstop for paths that bypass before-quit (e.g. a reload or an OS-level close).
  window.addEventListener('pagehide', () => {
    try { flushSave(); } catch (_) { /* best effort */ }
    try { if (typeof KhaytCloudSync !== 'undefined') KhaytCloudSync.sendOwed(); } catch (_) { /* best effort */ }
  });
  window.addEventListener('pageshow', () => { if (typeof KhaytCloudSync !== 'undefined') KhaytCloudSync.shownAgain(); });

  if (window.hubAPI?.onLanSpoolAdded) {
    window.hubAPI.onLanSpoolAdded(spool => {
      // Phone added a spool — patch in-memory state and persist so next saveAll() doesn't clobber it
      if (spool && spool.id && !inventory.find(s => s.id === spool.id)) {
        inventory.push(spool);
        saveAll(); // keep in-memory and on-disk in sync before any UI save can overwrite
        renderInventory();
        toast('📱 ' + t('inv.spool_added_phone', { name: ((spool.brand || '') + ' ' + (spool.material || '')).trim() || spool.id }), 'success', 4000);
      }
    });
  }
  // THE LAN WRITES THE WINDOW NEVER HEARD. The server writes the book on disk
  // and tells the window; a window that does not take the change saves its own
  // whole copy over it at the next saveAll() — a job raised from the phone or
  // the API, a spool reweighed or deleted at the shelf, a waiting-list entry
  // answered, each undone by the next edit at the desk. Each is taken into the
  // window's state here and saved, as onLanSpoolAdded always did.
  if (window.hubAPI?.onLanOrderCreated) {
    window.hubAPI.onLanOrderCreated((payload) => {
      const order = payload && payload.order;
      if (!order || !order.id || printLog.some((o) => o && o.id === order.id)) return;
      // The invoice and quote counters it advanced (lib/order-new.js), so this
      // window's next save does not put them back.
      const moved = (payload.settingsChanged && typeof payload.settingsChanged === 'object') ? payload.settingsChanged : {};
      for (const [k, v] of Object.entries(moved)) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        settings[k] = v;
      }
      printLog.unshift(order);
      saveAll();
      renderLogs();
      renderKanban();
      if (typeof renderDashboard === 'function') renderDashboard();
    });
  }
  if (window.hubAPI?.onLanSpoolUpdated) {
    window.hubAPI.onLanSpoolUpdated((spool) => {
      if (!spool || !spool.id) return;
      const i = inventory.findIndex((s) => s && s.id === spool.id);
      if (i === -1) return;
      inventory[i] = spool;
      saveAll();
      renderInventory();
    });
  }
  if (window.hubAPI?.onLanSpoolDeleted) {
    window.hubAPI.onLanSpoolDeleted((payload) => {
      const id = payload && payload.id;
      if (!id) return;
      const i = inventory.findIndex((s) => s && s.id === id);
      if (i === -1) return;
      inventory.splice(i, 1);
      saveAll();
      renderInventory();
    });
  }
  if (window.hubAPI?.onLanWaitingUpdated) {
    window.hubAPI.onLanWaitingUpdated((payload) => {
      const entry = payload && payload.entry;
      if (!payload || !payload.id || !entry || entry.id !== payload.id) return;
      const i = waitingList.findIndex((w) => w && w.id === payload.id);
      if (payload.declined) {
        if (i !== -1) waitingList.splice(i, 1);
        if (!waitingListHistory.some((w) => w && w.id === entry.id && w.declinedAt === entry.declinedAt)) waitingListHistory.push(entry);
      } else if (i !== -1) {
        waitingList[i] = entry;
      } else {
        return;
      }
      saveAll();
      if (typeof renderWaitingList === 'function') renderWaitingList();
    });
  }
  if (window.hubAPI?.onLanExpenseAdded) {
    window.hubAPI.onLanExpenseAdded((payload) => {
      // Phone photographed a receipt. The server has written both the image and
      // the store; patch in-memory state and re-save so an open desktop cannot
      // clobber it, exactly as onLanSpoolAdded does.
      const entry = payload && payload.entry;
      if (!entry || !entry.id) return;
      if (typeof expenses === 'undefined' || expenses.find((x) => x && x.id === entry.id)) return;
      expenses.unshift(entry);
      saveAll();
      if (typeof renderExpenses === 'function') renderExpenses();
      if (typeof toast === 'function') {
        toast('📱 ' + (t('exp.added_phone', { amount: fmtMoney(entry.amount) })
          || `Expense added from your phone: ${fmtMoney(entry.amount)}`), 'success');
      }
    });
  }
  if (window.hubAPI?.onLanMachineBedCleared) {
    window.hubAPI.onLanMachineBedCleared((payload) => {
      // A paired phone said a plate is empty. The server wrote it to disk;
      // take the stamp into the window's copy, or its next saveAll() would
      // write the machine back without it. Never an older stamp over a newer.
      const id = payload && payload.id, at = payload && payload.bedClearedAt;
      if (!id || typeof at !== 'string' || typeof machines === 'undefined') return;
      const m = machines.find((x) => x && x.id === id);
      if (!m || (Date.parse(m.bedClearedAt || '') || 0) >= (Date.parse(at) || 0)) return;
      m.bedClearedAt = at;
      saveAll();
      if (typeof renderMachineQueues === 'function') renderMachineQueues();   // draws Next up too
    });
  }
  if (window.hubAPI?.onLanWasteLogged) {
    window.hubAPI.onLanWasteLogged((payload) => {
      // Phone logged a failed print. The server has already written it to disk;
      // patch in-memory state and re-save so the next saveAll() from an open
      // desktop cannot clobber it — the same reason onLanSpoolAdded does.
      const entry = payload && payload.entry;
      if (!entry || !entry.id) return;
      if (typeof wasteLog === 'undefined' || wasteLog.find((w) => w && w.id === entry.id)) return;
      wasteLog.unshift(entry);
      // The server may also have deducted the grams from a spool; mirror that
      // here or the two views disagree until the next reload.
      const d = payload.deducted;
      if (d && d.id && typeof inventory !== 'undefined') {
        const spool = inventory.find((s) => s && s.id === d.id);
        if (spool) spool.weight = d.weight;
      }
      saveAll();
      if (typeof renderWasteLog === 'function') renderWasteLog();
      if (typeof renderInventory === 'function' && document.querySelector('#inventory-tab.active')) renderInventory();
      if (typeof toast === 'function') {
        toast('📱 ' + (t('waste.logged_phone', { material: entry.material }) || `Waste logged from your phone: ${entry.material}`), 'success');
      }
    });
  }
  // A paired phone added a photo to a job (POST /api/orders/:id/photos). The
  // file and the record are already on disk; this copy of the book takes the
  // photo too, ADDED to whatever the job holds here, or the next save would
  // write the job back without it. Same object, so an open card keeps it.
  if (window.hubAPI?.onLanOrderPhotoAdded) {
    window.hubAPI.onLanOrderPhotoAdded((payload) => {
      const photo = payload && payload.photo;
      if (!photo || typeof photo.filename !== 'string' || typeof photo.thumb !== 'string') return;
      const order = printLog.find((o) => o && o.id === payload.id);
      if (!order) return;
      const photos = Array.isArray(order.printPhotos) ? order.printPhotos : [];
      if (photos.some((p) => p && p.filename === photo.filename)) return;
      order.printPhotos = [...photos, { thumb: photo.thumb, filename: photo.filename, source: 'phone' }];
      saveAll();
      renderLogs();
      toast('📱 ' + t('phonephoto.added', { job: order.project || order.jobNumber || order.id }), 'success', 4000);
    });
  }
  // Main noted how much filament each head used on a job after a U1 print,
  // with each head's colour and material (lib/main/head-actuals.js). The
  // record is already on disk; this copy of the book takes the three fields
  // too, or the next save would write the job back without them. Once per
  // print: a job that already holds a split keeps it. Nothing on screen.
  if (window.hubAPI?.onPrinterHeadActuals) {
    window.hubAPI.onPrinterHeadActuals((payload) => {
      const f = payload && payload.fields;
      if (!f || typeof f !== 'object' || !Array.isArray(f.actualHeads) || !f.actualHeadsJobId) return;
      const order = printLog.find((o) => o && o.id === payload.id);
      if (!order || order.actualHeadsJobId != null) return;
      order.actualHeads = f.actualHeads;
      order.actualHeadsJobId = f.actualHeadsJobId;
      order.actualHeadsBasis = f.actualHeadsBasis;
      saveAll();
    });
  }
  // A finished U1 print's time-lapse, found and named on the job by main
  // (lib/main/timelapse-keep.js): this copy of the book takes it too.
  if (window.hubAPI?.onPrinterTimelapse) {
    window.hubAPI.onPrinterTimelapse((payload) => {
      const rec = payload && payload.record;
      if (!rec || typeof rec !== 'object' || !rec.video) return;
      const order = printLog.find((o) => o && o.id === payload.id);
      if (!order || order.printerTimelapse) return;
      order.printerTimelapse = rec;
      saveAll();
    });
  }
  if (window.hubAPI?.onLanOrderUpdated) {
    window.hubAPI.onLanOrderUpdated((payload) => {
      const { id, status } = payload;
      const idx = printLog.findIndex(o => o.id === id);
      if (idx !== -1 && payload.changed && typeof payload.changed === 'object' && Array.isArray(payload.effects)) {
        // PATCH /api/orders/:id ran the shared status rule (lib/lan-rest.js
        // orderPatch): take the fields the move changed — status, history,
        // completedAt, the machine — and nothing else, then run what the rule
        // asked for (deduct the filament, the webhooks, the customer's
        // message) here, the one place that can. Same object, so an open
        // modal keeps it.
        const order = printLog[idx];
        const prevTier = typeof getClientTier === 'function' ? getClientTier(order.clientId) : null;
        // The invoice counter, when the move gave a quote its number.
        for (const [k, v] of Object.entries((payload.settingsChanged && typeof payload.settingsChanged === 'object') ? payload.settingsChanged : {})) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          settings[k] = v;
        }
        for (const k of (Array.isArray(payload.removed) ? payload.removed : [])) delete order[k];
        for (const [k, v] of Object.entries(payload.changed)) {
          if (k === 'id' || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          order[k] = v;
        }
        // A phone's Fail QC (lib/lan-rest.js orderQcFail) wrote a waste row and took grams off spools
        // in the same write: this copy takes them too, before its save below, or the save would write
        // the shelf back as it was and the row would be lost.
        takeLanWasteAndSpools(payload);
        // What the move OWES (the customer's message, webhooks, deduction) was
        // written with it (lib/lan-owed.js) and is drained, not run here: the
        // same drain runs at launch for a move made with this window closed.
        // Here only what is the window's own (redraws, toasts, the tier).
        const owedHere = !!payload.owed && typeof KhaytLanOwed !== 'undefined';
        const local = owedHere ? payload.effects.filter((e) => e && !KhaytLanOwed.isOwed(e.type) && e.type !== 'save') : payload.effects;
        if (typeof runStatusEffects === 'function' && local.length) {
          runStatusEffects(order, local, { prevTier });
        }
        saveAll();
        // Drained from main's outbox; if a write lost the entry, run from this payload instead
        // (lan-owed-drain.js settleOwedFromEvent; release review Dec 2, desktop MED-1).
        if (owedHere && typeof settleOwedFromEvent === 'function') {
          const owedEffects = payload.effects.filter((e) => e && KhaytLanOwed.isOwed(e.type) && e.type !== 'save');
          settleOwedFromEvent(payload.owed, order, owedEffects, (o, effs) => {
            if (typeof runStatusEffects === 'function') runStatusEffects(o, effs, { prevTier });
            saveAll();
          });
        } else if (owedHere && typeof drainLanOwed === 'function') drainLanOwed();
        renderLogs();
        renderKanban();
        renderDashboard();
        // A phone's Fail QC (it carries its waste row): say what happened, not "status → qc" for a
        // job that stayed in QC as a scrapped record; and redraw Analytics, whose scrap rate and
        // waste it just changed (Fable on #3432, L5).
        const qcFailed = !!(payload.waste && payload.changed && payload.changed.qcStatus === 'fail');
        if (qcFailed && typeof renderAnalytics === 'function') renderAnalytics();
        if (qcFailed) {
          toast(t(order.scrapped ? 'ord.qc_failed_phone_scrap' : 'ord.qc_failed_phone_requeue', { id }), 'info', 4000);
        } else if (!payload.quiet) {
          // `quiet`: a change that is not a move (a phone's Keep as proof adds a file): no status toast.
          toast('📱 ' + t('ord.status_updated_phone', { id, status: order.status }), 'info', 3000);
        }
      } else if (idx !== -1) {
        // Every sender of this shape (the portal's quote approval, the carrier
        // webhooks, the storefront) has ALREADY WRITTEN the record to disk.
        // Take the written record rather than patching the status in by hand:
        // this branch used to copy `status` alone, push a history line of its
        // own and save the whole book — so a carrier's tracking update was
        // written over with the window's stale copy and lost for good.
        // No flush first: a pending save would write that stale copy back.
        const statusBefore = printLog[idx].status;
        // The invoice counter, when the approval numbered the quote in its own
        // write (lib/lan-rest.js orderApprove): this window's copy must move
        // with it, or its next number repeats the one just given.
        for (const [k, v] of Object.entries((payload.settingsChanged && typeof payload.settingsChanged === 'object') ? payload.settingsChanged : {})) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          settings[k] = v;
        }
        (async () => {
          try { await mergeOrderFromDisk(id, { flush: false }); } catch (e) {
            console.warn('[lan] could not re-read the order:', e && e.message);
          }
          const order = printLog.find((o) => o && o.id === id);
          if (!order) return;
          // The approval's invoice number and webhook are owed with it
          // (lib/lan-owed.js): drained, as at launch. A main that predates
          // the outbox sends no `owed`, and the window does it as before.
          if (payload.quoteApproved && payload.owed && typeof drainLanOwed === 'function') {
            drainLanOwed();
          } else if (payload.quoteApproved) {
            // NEVER numbered on this window's copy (#3166 review): main numbers the job on the book on
            // disk, once. A re-read that failed above left this copy without the number main already
            // gave; asking again returns THAT number, never a second, different one.
            if (!(order.invoiceNum || order.invoiceNumber) && typeof ensureNumberOnDisk === 'function') await ensureNumberOnDisk(id);
            fireWebhook('quote_approved', { orderId: id, project: order.project, client: order.client });
          }
          renderLogs();
          renderKanban();
          renderDashboard();
          if (payload.quoteApproved) {
            toast('✅ ' + t('ord.client_quote_approved', { id }), 'success', 4000);
          } else if (order.status !== statusBefore) {
            toast('📱 ' + t('ord.status_updated_phone', { id, status: order.status }), 'info', 3000);
          }
        })();
      } else if (id && payload.project && isValidOrder(payload)) {
        // New order from Salla/Zid (or other source): add to printLog, with any
        // missing date/status read as "" like every other job.
        printLog.unshift({ ...KhaytStoreValidate.normalizeOrder(payload) });
        saveAll();
        renderLogs();
        renderKanban();
        const src = payload.source === 'zid' ? t('zidOrderReceived') : t('sallaOrderReceived');
        toast('🛒 ' + (src || 'New order received'), 'success', 4000);
      }
    });
  }
  if (window.hubAPI?.onLanSurveySubmitted) {
    window.hubAPI.onLanSurveySubmitted(async ({ orderId, rating }) => {
      // Only the rated job, copied into the object the window holds — as for a printer's
      // move below: a whole-book reload left any open editor saving into a detached copy.
      try { await mergeOrderFromDisk(orderId); } catch (e) {
        console.error('reload job after survey:', e);
      }
      const o = printLog.find(x => x.id === orderId);
      if (o) {
        toast(`⭐ Survey received for "${o.project || orderId}": ${rating}/5`, 'success', 5000);
      }
    });
  }
  if (window.hubAPI?.onLanStartFailed) {
    window.hubAPI.onLanStartFailed(() => {
      settings.lanApi = { ...settings.lanApi, enabled: false };
      reconcileLanServerStatus?.();
      toast(t('lan.start_failed') || 'LAN server failed to start — port may be in use', 'warning', 6000);
    });
  }
  // The main process has ALREADY written the move, through the status rule:
  // the start time, the timer, the history entry. So read the book back, as the
  // survey handler above does. This used to set the status on the window's own
  // copy — which had none of those — push a second history entry, and save,
  // which wrote the stale copy over the main process's write: a job a printer
  // started lost its start time again the moment the window heard about it.
  //
  // Only THAT job is taken from the book, and it is copied INTO the object the
  // window already holds. Replacing the whole store swapped every record for a
  // new object, so an editor open on any job (notes, a discount) saved into an
  // object nothing pointed at any more — "Saved", and the edit was gone. The
  // printer's move writes this one job and nothing else (lib/lan-server.js).
  window.hubAPI?.onLanKanbanAdvanced?.(async ({ id, from, to, project }) => {
    try { await mergeOrderFromDisk(id); } catch (e) {
      console.error('reload job after printer move:', e);
    }
    renderKanban();
    renderLogs();
    toast(`${project || id}: ${from} → ${to}`, 'success');
  });
  window.hubAPI?.onTunnelStatusChanged?.(({ active, url, error }) => {
    const tRow = document.getElementById('tunnelStatusRow');
    if (!active) {
      if (tRow) { tRow.textContent = error || 'Tunnel inactive'; tRow.dataset.state = error ? 'err' : 'off'; }
    } else if (url && tRow) {
      tRow.dataset.state = 'on';
      tRow.innerHTML = `Active at <a href="#" class="lan-url-link" data-url="${escapeHtml(url)}" style="color:var(--primary)">${escapeHtml(url)}</a>`;
      tRow.querySelectorAll('.lan-url-link').forEach(a => { a.addEventListener('click', e => { e.preventDefault(); window.hubAPI?.openExternal?.(a.dataset.url); }); });
      updateWebhookUrlDisplay(url);
    }
  });

  // LAN intake form submission → add to waiting list and refresh
  // Resume any webhook retries left pending by a previous run (durable retry queue).
  try { if (typeof resumePendingWebhooks === 'function') resumePendingWebhooks(); } catch (e) { console.error('resumePendingWebhooks:', e); }
  // What LAN moves still owe from while this window was closed, or from
  // before a quit (lib/lan-owed.js): every launch drains it.
  try { if (typeof drainLanOwed === 'function') drainLanOwed(); } catch (e) { console.error('drainLanOwed:', e); }
  // A job owed an invoice number that a failed ask left without one is numbered by main now (#3178 review 6).
  try { if (typeof sweepUnnumbered === 'function') sweepUnnumbered().catch((e) => console.error('sweepUnnumbered:', e)); } catch (e) { console.error('sweepUnnumbered:', e); }
  setInterval(() => {
    if (typeof sweepUnnumbered === 'function') sweepUnnumbered().catch((e) => console.error('sweepUnnumbered:', e));
    if (typeof pushReleasedAccounting === 'function') pushReleasedAccounting();
  }, 5 * 60 * 1000);
  try { if (typeof resumePluginOutbox === 'function') resumePluginOutbox(); } catch (e) { console.error('resumePluginOutbox:', e); }
  try { if (typeof watchPluginInstallLinks === 'function') watchPluginInstallLinks(); } catch (e) { console.error('watchPluginInstallLinks:', e); }
  try { if (typeof retryFailedAccountingPushes === 'function') retryFailedAccountingPushes(); } catch (e) { console.error('retryFailedAccountingPushes:', e); }

  // A phone changed parts of the book through the REST routes (lib/lan-rest.js emits lan-book-updated:
  // maintenance tasks and their log, suppliers). Main has written them; those parts are read back
  // from disk, or this window's next save would put them back as they were (#3078 review: nothing
  // listened to this event).
  window.hubAPI?.onLanBookUpdated?.(async (payload) => {
    const names = Array.isArray(payload && payload.collections) ? payload.collections.filter((n) => typeof n === 'string') : [];
    if (!names.length) return;
    try {
      const pages = typeof publishedPages === 'function' && names.some((n) => n === 'printLog' || n === 'clients') ? publishedPages() : null;
      if (await mergeCollectionsFromDisk(names)) renderAfterBookUpdate(names);
      // The customer's pages the phone's change moved are published again (renderer/integrations.js).
      if (pages) republishMovedPages(pages).catch((e) => console.error('republishMovedPages:', e));
      // Jobs main numbered (or kept the number of) in a phone's fold, at the phone's rev: stamped as
      // changed here so this save gives them a new rev and the cloud hears of the number (#3446).
      const numbered = Array.isArray(payload && payload.numbered) ? payload.numbered.filter((x) => typeof x === 'string') : [];
      if (numbered.length && window.KhaytSync && typeof KhaytSync.markChanged === 'function'
        && KhaytSync.markChanged('printLog', numbered) > 0 && typeof saveAll === 'function') saveAll();
      // ONE JOB, TWO NUMBERS settled in a phone's write: the same notice as a cloud merge's (Fable L11).
      const settled = Array.isArray(payload && payload.settled) ? payload.settled.filter((x) => typeof x === 'string') : [];
      if (settled.length) {
        const twice = typeof numberedTwiceText === 'function' ? numberedTwiceText(new Set(settled)) : '';
        if (twice) toast(twice, 'warning', 12000);
        if (typeof renderVoidedBlock === 'function') renderVoidedBlock();
      }
      // A payment on a phone's older copy, which the book's newer one replaced (lib/lan-store-deltas.js):
      // main kept the phone's copy; said here, once, like a cloud merge's.
      if (typeof reportReplacedOverWifi === 'function') reportReplacedOverWifi(payload && payload.replaced);
    } catch (e) { console.error('lan-book-updated:', e); }
  });

  window.hubAPI?.onLanIntakeSubmitted?.((entry) => {
    if (!entry?.id) return;
    if (waitingList.some(w => w.id === entry.id)) {
      renderWaitingList();
      updateWaitingBadge();
      toast(t('intakeFormSubmitted'), 'success');
      return;
    }
    const draft = {
      id: entry.id,
      project: entry.project || (entry.description ? entry.description.slice(0, 80) : null) || t('waiting.untitled'),
      clientName: entry.clientName || entry.name || '',
      notes: entry.notes || entry.description || '',
      email: entry.email,
      phone: entry.phone,
      material: entry.material,
      budget: entry.budget,
      referenceLink: entry.referenceLink,
      priority: entry.priority || 'normal',
      status: entry.status || 'active',
      source: entry.source || 'intake_form',
      estValue: entry.estValue || 0,
      reminderDate: entry.reminderDate || entry.deadline || entry.dueDate || null,
      createdAt: entry.submittedAt || entry.createdAt || new Date().toISOString(),
      // PDPL: carry the customer's recorded consent through verbatim — it is the
      // auditable proof of lawful basis for this submission and must not be rebuilt.
      consent: entry.consent || null,
      // The price we showed this customer, and — the part that matters — whether
      // it came off their slicer or off a guess about the shape of their model.
      // This draft is rebuilt field by field, so anything not named here is
      // dropped: without this line the shop inherits estValue with no way to
      // tell a measurement from an estimate.
      modelQuote: entry.modelQuote || undefined,
    };
    Object.keys(draft).forEach(k => draft[k] === undefined && delete draft[k]);
    waitingList.unshift(draft);
    saveAll();
    renderWaitingList();
    updateWaitingBadge();
    toast(t('intakeFormSubmitted'), 'success');
  });

  window.hubAPI?.encryptionAvailable?.().then((enc) => {
    if (enc && enc.ok === true && enc.available === false) {
      toast(t('security.no_keychain') || 'OS secure storage is unavailable — secrets may be stored unencrypted on disk.', 'warning', 10000);
    }
  }).catch(() => {});

  // Round 12: Start LAN API server if enabled
  if (settings.lanApi?.enabled) {
    startLanServer({ boot: true }).then(async () => {
      await reconcileLanServerStatus?.();
      if (settings.lanApi?.tunnelEnabled) {
        await startTunnelFromSettings?.({ confirm: false });
      }
    }).catch(e => {
      console.error('LAN server failed to start:', e);
      settings.lanApi = { ...settings.lanApi, enabled: false };
      toast(t('lan.start_failed') || 'LAN server failed to start — port may be in use', 'warning', 6000);
    });
  }

  // Business Mode setup wizard (new first-run experience)
  initWizard();

  // A major change reached this computer without the update dialog (the
  // Microsoft Store, an installer run by hand): its items, held until read.
  if (typeof showLaunchGateIfNeeded === 'function') showLaunchGateIfNeeded().catch((e) => console.error('launch gate:', e));

  // The staff lock is on and nobody is signed in: the window is a viewer until
  // someone is (P5, #2592), so ask who it is now rather than leave the shop to
  // find "Switch operator" (pre-cut review MED2). Not over the first-run
  // wizard, which sets the lock up itself.
  if (settings.operatorLockEnabled && typeof openPinPadModal === 'function'
      && !(typeof shouldShowSetupWizard === 'function' && shouldShowSetupWizard())) {
    const signedIn = settings.activeOperatorId
      && (operators || []).some((o) => o && o.id === settings.activeOperatorId && o.active !== false);
    if (!signedIn) setTimeout(() => { try { openPinPadModal(); } catch (e) { console.error('PIN pad at start:', e); } }, 0);
  }

  // "Make no internet calls": the General entry's line and, after 30 days
  // without an update check while updates are blocked, the banner (D2).
  window.KhaytInternetUse?.refresh?.().catch?.(() => {});

  // The search shortcut is drawn as Ctrl K, the key on Windows and Linux; a
  // macOS build shows its own symbol (preload tags <html> platform-darwin).
  if (document.documentElement.classList.contains('platform-darwin')) {
    document.querySelectorAll('.kh-shortcut[data-mac]').forEach((el) => { el.textContent = el.dataset.mac; });
  }

  // Draw every [data-khayt-icon] in the page. Only the queue tab was ever
  // hydrated (kanban.js), so the Clients toolbar's "More" button (intake
  // form, CSV, campaign, subscriptions, activity) was a blank square and
  // "Add Client" had no icon. hydrateIcons skips anything already drawn.
  window.KhaytIcons?.hydrateIcons?.(document);

  // Global search keyboard shortcut ⌘K / Ctrl+K, plus tab-nav shortcuts
  //
  // This map IS the handler — it used to be a switch statement, which meant the
  // shortcuts existed in two places (the switch, and the help modal that listed
  // them) and could drift apart silently. paintShortcutHints() reads the same
  // object, so a key can never be advertised on a screen that does not honour it.
  document.addEventListener('keydown', (e) => {
    // isGlobalSearchOpen() rather than the bare identifier: globalSearchOpen lives inside
    // shell.js's IIFE and is not visible here, so this handler threw on every keystroke.
    const searchOpen = (typeof KhaytShell !== 'undefined' && KhaytShell.isGlobalSearchOpen)
      ? KhaytShell.isGlobalSearchOpen() : false;
    if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
      e.preventDefault();
      searchOpen ? closeGlobalSearch() : openGlobalSearch();
      return;
    }
    if (searchOpen && typeof handleGlobalSearchKeydown === 'function' && handleGlobalSearchKeydown(e)) {
      return;
    }
    if (e.key === 'Escape' && searchOpen) {
      closeGlobalSearch();
      return;
    }
    // Single-key navigation shortcuts — only when no input/modal is focused
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.shiftKey && e.key !== '?') return;
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (document.querySelector('.modal-backdrop')) return; // modal open
    if (e.key === '?') { openHelpModal(); return; }
    const shortcutTab = TAB_SHORTCUTS[e.key.toLowerCase()];
    if (shortcutTab) switchTab(shortcutTab);
  });

  paintShortcutHints();

  const gsOverlay = $('#globalSearchOverlay');
  if (gsOverlay) {
    gsOverlay.addEventListener('click', (e) => {
      if (e.target === gsOverlay) closeGlobalSearch();
    });
    const gsInput = $('#globalSearchInput');
    if (gsInput) gsInput.addEventListener('input', (e) => renderGlobalResults(e.target.value));
  }

  // More LAN events arrived before this window listened than preload holds (200 a channel): the
  // ones past that were not handed over, so the whole book is read from disk now, before this
  // window saves anything over it (#3078 review).
  if (window.hubAPI?.lanEventsOverflowed?.()) {
    try {
      const fresh = await window.hubAPI.loadStore();
      if (fresh && !fresh.__corrupt && replaceStoreFromSnapshot(fresh)) initialRender();
    } catch (e) { console.error('reload after held LAN events overflowed:', e); }
  }
});

document.addEventListener('languagechange', () => {
  initialRender();
  refreshCurrencyLabels();
  if (typeof renderTelemetryAsk === 'function') renderTelemetryAsk();
  if (typeof applySettingsReadOnly === 'function') applySettingsReadOnly();
});
}

/**
 * Single-key tab shortcuts. Key → tab id.
 *
 * Also the source the sidebar hints are painted from, so the two cannot drift.
 */
const TAB_SHORTCUTS = {
  n: 'calculator-tab',
  o: 'logs-tab',
  q: 'queue-tab',
  i: 'inventory-tab',
  a: 'analytics-tab',
  c: 'clients-tab',
};

/**
 * Show each shortcut on the sidebar item it belongs to.
 *
 * Shortcut adoption is a display problem, not a user problem: with the key only
 * documented elsewhere, roughly a third of users ever reach for it, and putting
 * it on the command itself takes that to nearly all of them (Malacria et al.,
 * CHI 2013). Khayt listed these in the help modal only — which is precisely the
 * condition that measured worst. Showing the letter where the user already
 * clicks lets them rehearse the expert action while still working the slow way.
 *
 * Hidden from assistive tech: a screen reader gets the shortcut from the
 * button's aria-keyshortcuts, and a loose letter read after every nav label is
 * noise.
 */
function paintShortcutHints() {
  const byTab = {};
  for (const [key, tab] of Object.entries(TAB_SHORTCUTS)) byTab[tab] = key;
  document.querySelectorAll('.tab-btn[data-tab]').forEach((btn) => {
    const key = byTab[btn.dataset.tab];
    if (!key || btn.querySelector('.kbd-hint')) return;
    btn.setAttribute('aria-keyshortcuts', key.toUpperCase());
    const kbd = document.createElement('span');
    kbd.className = 'kbd-hint';
    kbd.setAttribute('aria-hidden', 'true');
    kbd.textContent = key.toUpperCase();
    btn.appendChild(kbd);
  });
}

(function (global) {
  global.TAB_SHORTCUTS = TAB_SHORTCUTS;
  global.paintShortcutHints = paintShortcutHints;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ...(module.exports || {}), TAB_SHORTCUTS };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);

(function (global) {
  global.initWizard = initWizard;
  // settings.js asks it before putting up the crash-report card.
  global.shouldShowSetupWizard = shouldShowSetupWizard;
  global.KhaytAppBoot = { initWizard };
  if (typeof module !== 'undefined' && module.exports) module.exports = { initWizard };
})(typeof globalThis !== 'undefined' ? globalThis : window);
