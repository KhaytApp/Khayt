'use strict';
/**
 * Saving the shop's settings from a form.
 *
 * The rule was a 240-line object literal inside renderer/settings.js, reading
 * seventy controls off the screen — which is why only the Electron window
 * could change a setting, and why the Mac app could show a shop's tax rate and
 * not let anyone correct it. Lifted here so both apps write the same record by
 * the same rules: the same clamps, the same defaults, the same tax recompute.
 *
 * WHAT THE RULE IS. Start from what is already there (a save must not destroy
 * a setting the form does not show — `cloud` was lost that way once, and with
 * it a shop's sync keyset). Then, for each control the form carries: trim the
 * text, clamp the numbers to the range the rest of the app assumes, fall back
 * to the defaults the app was written against. Then normalise the objects
 * other screens manage in place, so a missing one becomes the empty shape its
 * readers expect rather than `undefined`. And rebuild `tax` from the live
 * profile, so the legacy VAT fields and the tax profile can never drift into
 * two different answers.
 *
 * ONE DELIBERATE CHANGE from the original: A KEY THE FORM DOES NOT CARRY KEEPS
 * ITS VALUE. The renderer's form carries every key, so this changes nothing
 * there. It is what lets a screen that shows five settings save five settings
 * — the Mac's Business tab does not show the WIP limits, and saving the shop's
 * phone number must not zero them.
 *
 * PURE: no DOM, no globals, no clock. The year, the theme's low-stock colour
 * and the expense categories are passed in, because they are the host's.
 *
 * `KhaytTax` is consulted the way every sibling module consults a sibling:
 * through the global it assigns itself to, present in both apps.
 */
(function (global) {

  const tax = () => (typeof global.KhaytTax !== 'undefined')
    ? global.KhaytTax
    : (function () { try { return require('./tax.js'); } catch (e) { return null; } })();

  const invoicePaper = () => (typeof global.KhaytInvoiceDocument !== 'undefined')
    ? global.KhaytInvoiceDocument
    : (function () { try { return require('./invoice-document.js'); } catch (e) { return null; } })();

  const stlEstimate = () => (typeof global.KhaytStl !== 'undefined')
    ? global.KhaytStl
    : (function () { try { return require('./stl-estimate.js'); } catch (e) { return null; } })();

  const aiProviders = () => (typeof global.KhaytAiProviders !== 'undefined')
    ? global.KhaytAiProviders
    : (function () { try { return require('./ai-providers.js'); } catch (e) { return null; } })();

  const workingWeek = () => (typeof global.KhaytWorkingWeek !== 'undefined')
    ? global.KhaytWorkingWeek
    : (function () { try { return require('./working-week.js'); } catch (e) { return null; } })();

  const aiPrivacy = () => (typeof global.KhaytAiPrivacy !== 'undefined')
    ? global.KhaytAiPrivacy
    : (function () { try { return require('./ai-privacy.js'); } catch (e) { return null; } })();

  /** The provider and trigger vocabularies, so this file holds neither. */
  const mailRules = () => (typeof global.KhaytOrderEmail !== 'undefined')
    ? global.KhaytOrderEmail
    : (function () { try { return require('./order-email.js'); } catch (e) { return null; } })();

  const overheadRate = () => (typeof global.KhaytOverheadRate !== 'undefined')
    ? global.KhaytOverheadRate
    : (function () { try { return require('./overhead-rate.js'); } catch (e) { return null; } })();

  /** An address only if a key may travel to it; otherwise keep what was stored. */
  function safeBaseUrl(raw, stored) {
    const v = String(raw == null ? '' : raw).trim();
    if (!v) return '';                       // the vendor's own address
    const rules = (typeof global.KhaytBaseUrl !== 'undefined')
      ? global.KhaytBaseUrl
      : (function () { try { return require('./base-url.js'); } catch (e) { return null; } })();
    if (!rules) return stored;
    try { rules.validateBaseUrl(v, { what: 'address', secret: 'API key' }); return v; }
    catch (e) { return stored; }
  }

  // Same shape, same reason: `print-risk.js` owns which values are allowed and
  // what an unrecognised one means, so this does not keep a second list.
  // The shared tariff bound (`KhaytPrintRates.MAX_ELEC_RATE`). A host that
  // loads this file without print-rates (the Electron renderer's pages) gets
  // the same figure from `ELEC_RATE_BOUND` below, which
  // test/shop-elec-rate.test.js pins equal to the shared one.
  const printRates = () => (typeof global.KhaytPrintRates !== 'undefined')
    ? global.KhaytPrintRates
    : (function () { try { return require('./print-rates.js'); } catch (e) { return null; } })();
  const ELEC_RATE_BOUND = 10000;
  const maxElecRate = () => {
    const R = printRates();
    return R && typeof R.MAX_ELEC_RATE === 'number' ? R.MAX_ELEC_RATE : ELEC_RATE_BOUND;
  };

  const webhookBus = () => (typeof global.KhaytWebhookBus !== 'undefined')
    ? global.KhaytWebhookBus
    : (function () { try { return require('./webhook-bus.js'); } catch (e) { return null; } })();

  const printRisk = () => (typeof global.KhaytPrintRisk !== 'undefined')
    ? global.KhaytPrintRisk
    : (function () { try { return require('./print-risk.js'); } catch (e) { return null; } })();

  const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const WIP_COLUMNS = ['pending', 'printing', 'post', 'qc'];
  const DEFAULT_EXPENSE_CATEGORIES = ['filament', 'electricity', 'maintenance', 'tools', 'equipment', 'shipping', 'other'];

  /** The renderer's `num`: parseFloat with a fallback for anything that is not a number. */
  function num(v, fallback) {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
  }
  const clamp = (lo, hi, v) => Math.max(lo, Math.min(hi, v));
  const has = (form, key) => Object.prototype.hasOwnProperty.call(form, key) && form[key] !== undefined;

  /**
   * @param {object} settings  the shop's settings as stored
   * @param {object} form      the values the form holds — see the field list
   *                           in `apply`; a key that is absent is not changed
   * @param {object} ctx       `{ year, themeLowStockColor, expenseCategories }`
   * @returns {object}         the settings to store; `settings` is not mutated
   */
  function apply(settings, form, ctx) {
    const s = settings || {};
    const f = form || {};
    const c = ctx || {};
    const year = c.year != null ? c.year : new Date().getFullYear();
    const categories = Array.isArray(c.expenseCategories) ? c.expenseCategories : DEFAULT_EXPENSE_CATEGORIES;

    // Text: trimmed, and kept when the form has no field for it.
    const text = (key) => has(f, key) ? String(f[key] == null ? '' : f[key]).trim() : (s[key] == null ? '' : s[key]);
    // A checkbox: absent keeps the stored value, present is a boolean.
    const flag = (key, stored = key) => has(f, key) ? !!f[key] : !!s[stored];
    // A number with a floor, a ceiling and the default the app was written against.
    const number = (key, lo, hi, fallback, stored = key) =>
      has(f, key) ? clamp(lo, hi, num(f[key], fallback)) : (s[stored] != null ? s[stored] : fallback);

    const out = {
      ...s,
      // The shop's own text, per language. Only the languages on screen; a
      // language the shop has stopped using keeps whatever it had.
      ...(f.content || {}),
    };

    if (has(f, 'vat'))   out.vat   = text('vat');
    if (has(f, 'cr'))    out.cr    = text('cr');
    if (has(f, 'phone')) out.phone = text('phone');
    if (has(f, 'email')) out.email = text('email');
    if (has(f, 'lang'))  out.lang  = f.lang;
    if (has(f, 'theme')) out.theme = f.theme;
    if (has(f, 'designTheme')) out.designTheme = f.designTheme || s.designTheme || 'studio';
    if (has(f, 'accent'))      out.accent      = f.accent || s.accent || 'cyan';
    if (has(f, 'invPrefix'))   out.invPrefix   = text('invPrefix') || 'INV';
    if (has(f, 'autoDeduct'))  out.autoDeduct  = !!f.autoDeduct;
    if (has(f, 'lowStock'))    out.lowStockThreshold = Math.max(0, num(f.lowStock, 200));
    if (has(f, 'bankName'))      out.bankName      = text('bankName');
    if (has(f, 'accountHolder')) out.accountHolder = text('accountHolder');
    // An IBAN is entered in groups of four and stored without the spaces.
    if (has(f, 'iban'))          out.iban          = text('iban').replace(/\s+/g, '');
    if (has(f, 'acceptedPayments')) out.acceptedPayments = Array.isArray(f.acceptedPayments) ? f.acceptedPayments.slice() : [];
    if (has(f, 'useHijri'))          out.useHijri          = !!f.useHijri;
    if (has(f, 'useArabicNumerals')) out.useArabicNumerals = !!f.useArabicNumerals;
    if (has(f, 'autoBackup'))        out.autoBackup        = !!f.autoBackup;
    // Written by the folder pickers and the log's batch bar, not by any field
    // on the page — rebuilding from the form must not drop them.
    out.printLibrary = s.printLibrary || {};
    out.kits = s.kits || [];
    out.coachTips = has(f, 'coachTips') ? !!f.coachTips : (s.coachTips !== false);
    if (has(f, 'enableVat')) out.enableVat = !!f.enableVat;
    if (has(f, 'vatRate'))   out.vatRate   = Math.max(0, num(f.vatRate, 15));
    out.bizLogo = s.bizLogo || '';
    if (has(f, 'invAccent'))        out.invAccentColor   = f.invAccent || '#5E2E14';
    if (has(f, 'invTemplate'))      out.invTemplate      = f.invTemplate || 'classic';
    if (has(f, 'invoiceBilingual')) out.invoiceBilingual = f.invoiceBilingual || 'auto';
    // Falls back to the stored value, not to a literal: the picker is hidden
    // while a document is single-language or ZATCA-pinned, and a hidden control
    // must not quietly reset a choice the owner made earlier.
    if (has(f, 'invoiceSecondLang')) out.invoiceSecondLang = f.invoiceSecondLang || s.invoiceSecondLang || 'ar';
    // Reset writes '' while the picker still shows the theme's colour, so an
    // untouched picker must not silently re-pin that default as an override.
    if (has(f, 'lowStockColor')) {
      out.lowStockColor = (s.lowStockColor === '' && f.lowStockColor === c.themeLowStockColor)
        ? '' : (f.lowStockColor || '');
    }
    if (has(f, 'quotePrefix'))   out.quotePrefix   = text('quotePrefix') || 'QUO';
    if (has(f, 'useIcloud'))     out.useIcloud     = !!f.useIcloud;
    if (has(f, 'monthlyGoal'))   out.monthlyGoal   = Math.max(0, num(f.monthlyGoal, 0));
    if (has(f, 'supplierPhone')) out.supplierPhone = text('supplierPhone');
    if (has(f, 'currency'))      out.currency      = f.currency || 'SAR';
    if (has(f, 'enableZatca'))   out.enableZatca   = !!f.enableZatca;
    // How often the shop files its VAT return (lib/vat-periods.js): ZATCA
    // puts annual taxable turnover over SAR 40M on monthly, everyone else on
    // quarterly. Anything but 'monthly' is quarterly. The filed marks
    // (`vatFiledPeriods`) are written by their own toggle, not this form, and
    // ride through on `...s` above.
    if (has(f, 'vatFilingFrequency')) out.vatFilingFrequency = f.vatFilingFrequency === 'monthly' ? 'monthly' : 'quarterly';

    // Written from the live profile so the legacy VAT fields and the tax
    // profile can never drift apart into two different answers. Only when the
    // form touched any of the four things it is built from.
    if (has(f, 'taxMode') || has(f, 'taxCountry') || has(f, 'vatRate') || has(f, 'enableVat')) {
      out.tax = taxProfile(s, {
        enabled: has(f, 'enableVat') ? !!f.enableVat : !!s.enableVat,
        rate: has(f, 'vatRate') ? +f.vatRate : +s.vatRate, mode: f.taxMode, country: f.taxCountry,
      });
    }

    out.firstRunDone = true;
    if (has(f, 'minMarginPct')) out.minMarginPct = clamp(0, 100, num(f.minMarginPct, 0));
    if (has(f, 'budgets')) {
      out.expBudgets = Object.fromEntries(categories.map((cat) =>
        [cat, Math.max(0, num((f.budgets || {})[cat], 0))]));
    }
    out.postChecklist = s.postChecklist || [];
    // Invoice numbering is managed by its own section; preserved as-is.
    out.invNumPrefix = s.invNumPrefix || 'INV';
    out.invNumYear   = s.invNumYear   || year;
    out.invNumNext   = s.invNumNext   || 1;
    out.invNumFormat = s.invNumFormat || '{prefix}-{year}-{seq4}';
    if (has(f, 'workingHours')) {
      out.workingHours = Object.fromEntries(DAYS.map((d) =>
        [d, clamp(0, 24, num((f.workingHours || {})[d], 0))]));
    }
    // The desktop edits `settings.holidays` in place and never sends it, so
    // it is kept. A form that DOES send it (the Mac's Operations pane) has it
    // cleaned by the shared reader: real days, once each, in date order.
    if (has(f, 'holidays')) {
      const ww = workingWeek();
      out.holidays = ww ? ww.holidays({ holidays: f.holidays }) : (Array.isArray(f.holidays) ? f.holidays : []);
    } else {
      out.holidays = s.holidays || [];
    }
    out.mode = s.mode || 'professional';
    out.firstRun = false;
    out.customFields = s.customFields || [];
    // Managed by their own sections; a missing one becomes the empty shape its
    // readers expect.
    out.emailConfig = s.emailConfig || { provider: 'none', apiKey: '', fromEmail: '', fromName: '', domain: '', triggers: [] };
    out.smsConfig = s.smsConfig || { provider: 'none', channel: 'whatsapp' };
    out.accountingSync = s.accountingSync || { enabled: false, format: 'generic', webhookUrl: '', secret: '', pushOnPaid: true };
    out.paymentProviders = s.paymentProviders || {};
    if (has(f, 'operatorLock')) out.operatorLockEnabled = !!f.operatorLock;
    out.activeOperatorId = s.activeOperatorId || null;
    if (has(f, 'loyaltyEnabled')) out.loyaltyEnabled = !!f.loyaltyEnabled;
    out.loyaltyTiers = s.loyaltyTiers || [];
    // The Mac's Payments pane edits both; with no handler here they never
    // reached the book. Readers treat 0 as "use the default" (`|| 1`,
    // `|| 0.01`), so a zero, a negative or a word keeps what was stored rather
    // than being written as a figure that is silently read as another.
    // Ceilings: 1000 points per unit, and one unit of credit per point.
    if (has(f, 'loyaltyPointsPerUnit')) {
      const n = num(f.loyaltyPointsPerUnit, 0);
      out.loyaltyPointsPerUnit = n > 0 ? Math.min(1000, n) : (s.loyaltyPointsPerUnit != null ? s.loyaltyPointsPerUnit : 1);
    }
    if (has(f, 'loyaltyRedeemRate')) {
      const n = num(f.loyaltyRedeemRate, 0);
      out.loyaltyRedeemRate = n > 0 ? Math.min(1, n) : (s.loyaltyRedeemRate != null ? s.loyaltyRedeemRate : 0.01);
    }
    out.telegram = s.telegram || { botToken: '', chatId: '', notifyOnComplete: false, notifyOnHold: false, notifyOnLowStock: false, notifyPrinterError: true, notifyPrinterOffline: true, notifyPrinterStall: false };
    out.webhooks = s.webhooks || { enabled: false, secret: '', events: {} };
    out.fixedCosts = s.fixedCosts || [];
    out.savedFilters = s.savedFilters || [];
    if (has(f, 'paymentInstructions')) out.paymentInstructions = f.paymentInstructions ?? s.paymentInstructions ?? '';
    // Pickup details for the customer's order page (`portal-refresh.js`
    // payload.pickup, Cloud #199): opening hours as the shop writes them, and a
    // map link — https only, or nothing, since the page turns it into a button.
    if (has(f, 'pickupHours')) out.pickupHours = String(f.pickupHours ?? '').trim().slice(0, 120);
    if (has(f, 'pickupMapUrl')) {
      const u = String(f.pickupMapUrl ?? '').trim();
      out.pickupMapUrl = /^https:\/\/[^\s]+$/i.test(u) && u.length <= 500 ? u : '';
    }
    out.betaAcknowledged = true;
    if (has(f, 'betaUpdates')) out.betaUpdates = !!f.betaUpdates;
    if (has(f, 'quoteValidityDays')) out.quoteValidityDays = Math.max(1, num(f.quoteValidityDays, 7));
    // Delivery estimates, clamped to the ranges the cloud endpoint enforces so
    // a value that would be refused on publish is refused here, where somebody
    // can see why. `staleAfterHours` is not on any form and is carried through.
    if (has(f, 'leadTime')) {
      const lt = f.leadTime || {};
      out.leadTime = {
        ...(s.leadTime || {}),
        dailyHours:         clamp(1, 24, num(lt.dailyHours, 8)),
        workingDaysPerWeek: clamp(1, 7, num(lt.workingDaysPerWeek, 5)),
        finishingDays:      clamp(0, 90, num(lt.finishingDays, 1)),
        dispatchDays:       clamp(0, 90, num(lt.dispatchDays, 1)),
        safetyDays:         clamp(0, 90, num(lt.safetyDays, 1)),
        publishToCloud:     !!lt.publishToCloud,
      };
    }
    if (has(f, 'quoteFollowUp')) {
      const q = f.quoteFollowUp || {};
      out.quoteFollowUp = {
        ...(s.quoteFollowUp || { graceDays: 1, cooldownDays: 2, maxCount: 2 }),
        enabled: !!q.enabled,
        windowDays: clamp(0, 60, num(q.windowDays, 2)),
      };
    }
    if (has(f, 'paymentReminder')) {
      const r = f.paymentReminder || {};
      out.paymentReminder = {
        ...(s.paymentReminder || { cooldownDays: 3, maxCount: 3 }),
        enabled: !!r.enabled,
        graceDays: clamp(0, 90, num(r.graceDays, 3)),
      };
      // How a reminder goes out (`lib/payment-reminder.js reminderChannel`):
      // only when the form has the control, so a page without it keeps what
      // is stored; anything unknown is Automatic.
      if (has(r, 'channel')) {
        out.paymentReminder.channel = ['auto', 'whatsapp', 'email'].includes(r.channel) ? r.channel : 'auto';
      }
    }
    // Opt-in: draft purchase orders for what is low, without being asked.
    //
    // The other app has written this straight onto `settings` since it was
    // added, so this rule never needed to know it. The Mac saves its settings
    // ONLY through here — a pane sends a form and this decides what lands — so
    // a key it does not know is a switch that silently does nothing.
    if (has(f, 'autoDraftPo'))          out.autoDraftPo          = !!f.autoDraftPo;
    // Minutes one spool change takes, for the colour-grouped queue
    // (lib/swap-queue.js). An ESTIMATE the shop owns; 0-60, like the rule's.
    if (has(f, 'swapMinutes'))          out.swapMinutes          = clamp(0, 60, num(f.swapMinutes, 3));
    if (has(f, 'minOrderAmount'))       out.minOrderAmount       = Math.max(0, num(f.minOrderAmount, 0));
    if (has(f, 'rushFeeEnabled'))       out.rushFeeEnabled       = !!f.rushFeeEnabled;
    if (has(f, 'rushFeePct'))           out.rushFeePct           = clamp(0, 500, num(f.rushFeePct, 25));
    if (has(f, 'defaultPackagingCost')) out.defaultPackagingCost = Math.max(0, num(f.defaultPackagingCost, 0));
    // The shop's own electricity tariff, per kWh (lib/print-rates.js). Every
    // costing reads it between Khayt's 0.18 and a preset. BLANK DELETES THE
    // KEY rather than storing 0: 0 is a real answer (a shop on solar), and
    // "not said" must go back to the default. Anything that is not a number
    // keeps what was stored. The ceiling is the SHARED one every reader
    // clamps to (MAX_ELEC_RATE, 10,000): per kWh in the shop's own currency,
    // so a KRW or NGN shop's real ~250 is stored as typed, not as 100.
    if (has(f, 'elecRate')) {
      const raw = f.elecRate;
      if (raw === null || String(raw).trim() === '') delete out.elecRate;
      else {
        const n = num(raw, NaN);
        if (Number.isFinite(n)) out.elecRate = clamp(0, maxElecRate(), n);
      }
    }
    if (has(f, 'wip')) {
      const wip = { ...(s.wipLimits || {}) };
      WIP_COLUMNS.forEach((col) => {
        const v = num((f.wip || {})[col], 0);
        if (v > 0) wip[col] = v;
        else delete wip[col];
      });
      out.wipLimits = wip;
    }
    if (has(f, 'wipEnforceHardLimit')) out.wipEnforceHardLimit = !!f.wipEnforceHardLimit;
    if (has(f, 'qc')) {
      const q = f.qc || {};
      out.qc = {
        enabled:            !!q.enabled,
        requireInspector:   !!q.requireInspector,
        requirePhotoOnFail: !!q.requirePhotoOnFail,
        warrantyDays:       Math.max(0, num(q.warrantyDays, 30)),
      };
    }
    if (has(f, 'paymentProviders')) {
      /* The Integrations directory: which payment systems a shop has switched
       * on, and the pay link it wants put on an invoice.
       *
       * MERGED, NOT REPLACED. The directory shows ONE MARKET at a time, and a
       * shop that sells into two of them has providers configured outside the
       * list currently on screen. A form submission carrying the visible market
       * only, written straight over the map, silently switches the others off —
       * and the shop finds out when an invoice stops offering a way to pay.
       *
       * Unknown ids are kept for the same reason: this file has no business
       * deciding a provider is obsolete, and the registry is a curated list
       * that changes between releases. What is NOT kept is the shape — an
       * entry is a flag and a string, and anything else on it is dropped
       * rather than carried into the invoice by whatever wrote it.
       */
      const held = (s.paymentProviders && typeof s.paymentProviders === 'object')
        ? s.paymentProviders : {};
      const sent = (f.paymentProviders && typeof f.paymentProviders === 'object')
        ? f.paymentProviders : {};
      const merged = {};
      for (const [id, cfg] of Object.entries({ ...held, ...sent })) {
        if (!id || !cfg || typeof cfg !== 'object') continue;
        merged[id] = { enabled: !!cfg.enabled, payLink: String(cfg.payLink || '').trim() };
      }
      out.paymentProviders = merged;
    }
    if (has(f, 'estimator')) {
      const e = f.estimator || {};
      const held = s.estimator || {};
      const stl = stlEstimate();
      // Validated THROUGH the reader that reads it back: `fromSettings` clamps
      // each field to the range the estimator assumes and falls back to its own
      // default for anything outside it. Keeping a second set of ranges here is
      // how a screen comes to save a value its own reader silently replaces.
      const merged = { ...held };
      for (const key of ['densityGPerCm3', 'infillPct', 'shellFactor',
                         'wallThicknessMm', 'throughputMm3PerS', 'wastePct']) {
        if (has(e, key)) merged[key] = e[key];
      }
      out.estimator = stl ? stl.fromSettings({ estimator: merged }) : merged;
    }
    if (has(f, 'ai')) {
      const a = f.ai || {};
      const held = s.ai || {};
      const rules = aiProviders();
      const privacy = aiPrivacy();
      // The provider through the registry, so a value the reader would reject
      // cannot be saved — `providerOf` falls back rather than throwing.
      //
      // ONLY WHEN THE FORM CARRIES ONE. `providerOf` falls back to Anthropic
      // for an absent value, so recomputing it unconditionally turned a shop
      // on OpenAI into a shop on Anthropic the moment it saved anything else
      // about the assistant — the same silent-revert shape as the consent
      // boxes the provider chooser used to discard.
      const provider = has(a, 'provider')
        ? (rules ? rules.providerOf({ ai: a }).id : String(a.provider || ''))
        : (held.provider || '');
      // Consent for KNOWN features only. A key nobody has a switch for is a
      // permission nobody granted, and it would sit in the book looking granted.
      const features = {};
      if (privacy) {
        for (const id of Object.keys(privacy.AI_FEATURES)) {
          // A feature only some apps perform (`hosts`, e.g. the Mac's
          // linked-folder sorting) has no switch on the others' screens, so
          // a form without it says nothing about it: the held answer stands.
          // Otherwise saving the desktop's assistant settings would turn off
          // what the shop turned on in the Mac app.
          const hostOnly = Array.isArray(privacy.AI_FEATURES[id].hosts);
          const said = has(a, 'features') && (!hostOnly || has(a.features || {}, id));
          features[id] = said ? !!(a.features || {})[id] : !!((held.features || {})[id]);
        }
      }
      out.ai = {
        ...held,
        enabled: has(a, 'enabled') ? !!a.enabled : !!held.enabled,
        provider,
        // A blank address means the vendor's own. A given one is CHECKED, and a
        // bad one leaves the stored value alone rather than saving something a
        // key would then travel to.
        baseUrl: has(a, 'baseUrl') ? safeBaseUrl(a.baseUrl, held.baseUrl || '') : (held.baseUrl || ''),
        model: has(a, 'model') ? String(a.model == null ? '' : a.model).trim() : (held.model || ''),
        // The key is OPAQUE here — sealed by the host before it arrives, and
        // never inspected or re-encoded.
        //
        // ── ABSENT KEEPS, EMPTY CLEARS, AND THOSE ARE NOT THE SAME ────────
        //
        // Absent means "the field showed dots and nobody typed in it". An
        // EMPTY STRING means somebody asked for the stored key to be
        // forgotten, which is a switch on the Mac's settings screen and the
        // only way to take a key back out of a book.
        //
        // This used to read `has(a, 'apiKey') && String(a.apiKey || '')`,
        // which treats both the same — so the switch was drawn, could be
        // turned on, saved, and left the key exactly where it was. A control
        // that cannot do the one thing it names is worse than no control: a
        // shop that meant to revoke a key believes it has.
        apiKey: has(a, 'apiKey') ? String(a.apiKey || '') : (held.apiKey || ''),
        features,
      };
    }
    // ── WHAT THE SHOP PAYS EVERY MONTH, WHEN A FORM CARRIES IT ────────────
    //
    // `out.fixedCosts` above keeps whatever is stored, so the Mac — which
    // saves everything through this function — could not write them. Its
    // break-even screen meanwhile told a shop to "add rent, subscriptions and
    // anything else that is paid every month in Settings", and its Settings
    // had nowhere to do it. The screen pointed at a door the app did not have.
    //
    // Sent WHOLE, not merged: this is a list a person edits, and a row removed
    // on screen has to be a row removed in the book. `has` is what separates
    // "the form does not carry these" from "the form carries none".
    if (has(f, 'fixedCosts')) {
      const rows = Array.isArray(f.fixedCosts) ? f.fixedCosts : [];
      out.fixedCosts = rows
        .map((c) => ({
          // The id is kept when one came in, so editing a row is not deleting
          // and re-adding it — the other app keys its list on this.
          id: String((c && c.id) || '') || ('fc_' + Math.random().toString(36).slice(2, 10)),
          name: String((c && c.name) == null ? '' : c.name).trim(),
          amount: Math.max(0, num(c && c.amount, 0)),
        }))
        // A row with neither a name nor a figure is a row somebody started and
        // left; `break-even.js` already drops those, and keeping them here
        // would have the screen and the total disagree about how many there
        // are.
        .filter((c) => c.name || c.amount > 0);
    }

    // ── OVERHEAD PER PRINT HOUR, WHEN A FORM CARRIES IT ───────────────────
    //
    // Whether a quote carries the fixed costs above by the print hour, and the
    // shop's own figure for its monthly hours (0: work it out from the
    // machines). Cleaned by the rule that reads it (`lib/overhead-rate.js`),
    // so the two cannot disagree about what a stored value means.
    if (has(f, 'overheadPerHour')) {
      const OH = overheadRate();
      const o = f.overheadPerHour || {};
      out.overheadPerHour = OH ? OH.clean(o)
        : { enabled: o.enabled === true, monthlyHours: Math.max(0, num(o.monthlyHours, 0)) };
    }

    // ── TELEGRAM, WHEN A FORM CARRIES IT ──────────────────────────────────
    //
    // Same reason as `emailConfig` below: `out.telegram` a hundred lines up
    // keeps whatever is stored, because the only screen that ever wrote it was
    // `renderer/settings.js`, which writes `settings.telegram` straight into
    // the book. The Mac saves everything through this function, so without a
    // branch here its Telegram screen would appear to save and change nothing.
    //
    // The bot token is OPAQUE — sealed by the host before it arrives — and
    // absent keeps what is stored, which is what a masked field means. An
    // empty string clears it, because forgetting a token has to be possible.
    if (has(f, 'telegram')) {
      const g = f.telegram || {};
      const held = s.telegram || {};
      const flag = (k, fallback) => (has(g, k) ? !!g[k] : (held[k] === undefined ? fallback : !!held[k]));
      out.telegram = {
        ...held,
        botToken: has(g, 'botToken') ? String(g.botToken || '') : (held.botToken || ''),
        chatId: has(g, 'chatId') ? String(g.chatId == null ? '' : g.chatId).trim() : (held.chatId || ''),
        notifyOnComplete: flag('notifyOnComplete', false),
        notifyOnHold: flag('notifyOnHold', false),
        notifyOnLowStock: flag('notifyOnLowStock', false),
        // The three printer alerts default ON, which is what
        // `lib/printer-alerts.js` assumes when the key is absent — writing
        // `false` for an unset key would switch off alerts nobody turned off.
        notifyPrinterError: flag('notifyPrinterError', true),
        notifyPrinterOffline: flag('notifyPrinterOffline', true),
        notifyPrinterStall: flag('notifyPrinterStall', false),
      };
      // A print's own news (`lib/alert-routes.js` NOTICE_TYPES) and whether
      // it may name the job and the file: opt-in, so written only when a form
      // names them — an absent key stays absent, which reads as off.
      for (const k of ['notifyPrintFinished', 'notifyPrintFailed', 'notifyPrintPaused', 'printNoticeNames']) {
        if (has(g, k)) out.telegram[k] = !!g[k];
      }
    }

    // ── PAY-LATER LINKS (TABBY, TAMARA), WHEN A FORM CARRIES THEM ─────────
    //
    // `out.bnpl` further down keeps whatever is stored, because the only screen
    // that wrote it was `renderer/settings.js` (straight into the book). The Mac
    // saves through this function, so without a branch here its Tabby / Tamara
    // settings would appear to save and change nothing.
    //
    // Per provider, merged over what is stored, in the fields the desktop's
    // form writes: `enabled`, and the text fields trimmed. The keys are OPAQUE
    // — sealed by the host before they arrive — and follow Telegram's rule:
    // absent keeps what is stored, an empty string clears it. A provider the
    // form does not name (Stripe, on the Mac) is left exactly as stored.
    if (has(f, 'bnpl') && f.bnpl && typeof f.bnpl === 'object') {
      const FIELDS = {
        tabby: { text: ['merchantCode', 'currency'], secret: ['apiKey'] },
        tamara: { text: ['currency', 'country'], secret: ['apiKey', 'notificationToken'] },
      };
      const held = s.bnpl || {};
      const bnpl = { ...held };
      for (const id of Object.keys(FIELDS)) {
        const g = f.bnpl[id];
        if (!g || typeof g !== 'object') continue;
        const row = { ...(held[id] || {}) };
        if (has(g, 'enabled')) row.enabled = !!g.enabled;
        for (const k of FIELDS[id].text) if (has(g, k)) row[k] = String(g[k] == null ? '' : g[k]).trim();
        for (const k of FIELDS[id].secret) if (has(g, k)) row[k] = String(g[k] || '');
        bnpl[id] = row;
      }
      out.bnpl = bnpl;
    }

    // ── NTFY, WHEN A FORM CARRIES IT ──────────────────────────────────────
    //
    // A push channel for printer alerts (`lib/alert-routes.js`). Merged over
    // what is stored; the access token is OPAQUE — sealed by the host — and
    // follows Telegram's rule: absent keeps it, an empty string clears it.
    if (has(f, 'ntfy') && f.ntfy && typeof f.ntfy === 'object') {
      const g = f.ntfy;
      const held = s.ntfy || {};
      const ev = { ...(held.events || {}) };
      for (const k of ['error', 'offline', 'stall', 'runout', 'finished', 'failed', 'paused']) {
        if (g.events && has(g.events, k)) ev[k] = !!g.events[k];
      }
      out.ntfy = {
        ...held,
        enabled: has(g, 'enabled') ? !!g.enabled : !!held.enabled,
        server: has(g, 'server') ? String(g.server == null ? '' : g.server).trim() : (held.server || ''),
        topic: has(g, 'topic') ? String(g.topic == null ? '' : g.topic).trim() : (held.topic || ''),
        token: has(g, 'token') ? String(g.token || '') : (held.token || ''),
        events: ev,
      };
      if (has(g, 'printNoticeNames')) out.ntfy.printNoticeNames = !!g.printNoticeNames;
    }

    // ── CARRIERS, WHEN A FORM CARRIES THEM ────────────────────────────────
    //
    // `settings.shipping` is `{ smsa: { enabled, apiKey, accountNumber,
    // webhookSecret }, … }`. The only screen that wrote it was the Electron
    // Shipping section, straight into the book; the Mac saves through here, so
    // without this branch its carrier settings would save and change nothing.
    //
    // Merged PER CARRIER over what is stored, so a form naming one carrier
    // leaves the others alone. The two secrets are OPAQUE — sealed by the host
    // before they arrive — and follow Telegram's rule: absent keeps what is
    // stored, an empty string clears it.
    if (has(f, 'shipping') && f.shipping && typeof f.shipping === 'object') {
      const held = s.shipping || {};
      const next = { ...held };
      for (const [id, g] of Object.entries(f.shipping)) {
        if (!g || typeof g !== 'object') continue;
        const was = held[id] || {};
        const opaque = (k) => (has(g, k) ? String(g[k] || '') : (was[k] || ''));
        next[id] = {
          ...was,
          enabled: has(g, 'enabled') ? !!g.enabled : !!was.enabled,
          accountNumber: has(g, 'accountNumber') ? String(g.accountNumber == null ? '' : g.accountNumber).trim()
            : (was.accountNumber || ''),
          apiKey: opaque('apiKey'),
          webhookSecret: opaque('webhookSecret'),
        };
      }
      out.shipping = next;
    }

    // ── EMAIL, WHEN A FORM CARRIES IT ─────────────────────────────────────
    //
    // `out.emailConfig` a hundred lines up keeps whatever is stored, because
    // for years the only screen that wrote it was `renderer/settings.js`,
    // which writes `settings.emailConfig` straight into the book and saves the
    // whole thing. The Mac has no such path — everything it saves goes through
    // this function — so without this branch its email settings screen would
    // appear to save and change nothing.
    //
    // Shaped like the `ai` branch above and for the same reasons: an absent
    // field keeps what is stored (that is what a masked secret field means),
    // and the secrets are OPAQUE — sealed by the host before they arrive, and
    // never inspected or re-encoded here.
    if (has(f, 'emailConfig')) {
      const e = f.emailConfig || {};
      const mail = mailRules();
      const held = s.emailConfig || {};
      const keep = (k, fallback) => (has(e, k) ? e[k] : (held[k] === undefined ? fallback : held[k]));
      const text = (k) => String(keep(k, '') == null ? '' : keep(k, '')).trim();
      // A provider this app has never heard of would sit in the book looking
      // configured and send nothing, so an unknown one leaves the stored value
      // alone rather than being written.
      const known = mail && Array.isArray(mail.PROVIDERS) ? mail.PROVIDERS : [];
      const asked = has(e, 'provider') ? String(e.provider || '') : '';
      const provider = asked && (!known.length || known.indexOf(asked) !== -1)
        ? asked : (held.provider || 'none');
      // A port is a port. 0 is the field left empty, and anything outside the
      // range is a typo; both become the default rather than being stored for
      // a connection to fail on later.
      const port = Math.trunc(num(keep('smtpPort', 587), 587));
      out.emailConfig = {
        ...held,
        provider,
        // Absent keeps, empty clears — see the note on `ai.apiKey` above.
        apiKey: has(e, 'apiKey') ? String(e.apiKey || '') : (held.apiKey || ''),
        domain: text('domain'),
        smtpHost: text('smtpHost').toLowerCase(),
        smtpPort: port >= 1 && port <= 65535 ? port : 587,
        smtpUser: text('smtpUser'),
        smtpPassword: has(e, 'smtpPassword')
          ? String(e.smtpPassword || '') : (held.smtpPassword || ''),
        smtpSecure: !!keep('smtpSecure', false),
        fromEmail: text('fromEmail'),
        fromName: text('fromName'),
        // KNOWN triggers only. A status nobody has a switch for is a trigger
        // nobody asked for, and it would sit in the book looking switched on.
        triggers: (Array.isArray(keep('triggers', [])) ? keep('triggers', []) : [])
          .map((t) => String(t || ''))
          .filter((t, i, all) => all.indexOf(t) === i)
          .filter((t) => (mail && mail.isTrigger ? mail.isTrigger(t) : true)),
      };
    }
    // ── WHATSAPP BUSINESS, WHEN A FORM CARRIES IT ─────────────────────────
    //
    // `settings.smsConfig` is the account both apps read — the other app's
    // SMS screen writes it straight into the book, the Mac saves through here
    // — and `settings.whatsappTemplates` which approved template each
    // milestone sends (`lib/whatsapp-message.js`). The token follows every
    // other secret's rule: OPAQUE, sealed by the host before it arrives;
    // absent keeps it, an empty string clears it. The fields the Mac does not
    // show (Twilio's, Unifonic's) are kept as stored.
    if (has(f, 'smsConfig') && f.smsConfig && typeof f.smsConfig === 'object') {
      const g = f.smsConfig;
      const held = s.smsConfig || {};
      const known = ['none', 'twilio', 'whatsapp_cloud', 'unifonic', 'webhook'];
      const asked = has(g, 'provider') ? String(g.provider || '') : '';
      out.smsConfig = {
        ...held,
        provider: known.indexOf(asked) !== -1 ? asked : (held.provider || 'none'),
        // Digits only: WhatsApp Manager shows the id with no spaces, and a
        // space pasted with it is a path that 404s.
        phoneNumberId: has(g, 'phoneNumberId')
          ? String(g.phoneNumberId == null ? '' : g.phoneNumberId).replace(/\s+/g, '')
          : (held.phoneNumberId || ''),
        token: has(g, 'token') ? String(g.token || '') : (held.token || ''),
      };
      // The text providers' fields (Twilio, Unifonic, a webhook), the ones the
      // desktop's SMS screen writes — only when a form names them, so the
      // WhatsApp Business pane, which names none, keeps them as stored. Text
      // is trimmed; the secrets are OPAQUE (sealed by the host) and follow the
      // token's rule: absent keeps, an empty string clears.
      if (has(g, 'channel')) out.smsConfig.channel = g.channel === 'sms' ? 'sms' : 'whatsapp';
      for (const k of ['accountSid', 'from', 'senderId', 'url']) {
        if (has(g, k)) out.smsConfig[k] = String(g[k] == null ? '' : g[k]).trim();
      }
      for (const k of ['authToken', 'appSid', 'secret']) {
        if (has(g, k)) out.smsConfig[k] = String(g[k] || '');
      }
    }
    if (has(f, 'whatsappTemplates')) {
      const g = f.whatsappTemplates && typeof f.whatsappTemplates === 'object' ? f.whatsappTemplates : {};
      const map = {};
      // The milestones `whatsapp-message.js` sends, and no others: a key
      // nobody reads would sit in the book looking switched on.
      for (const m of ['received', 'ready', 'shipped', 'delivered']) {
        const t = g[m];
        const name = String((t && t.name) || '').trim();
        if (!name) continue;
        const langs = (Array.isArray(t.langs) ? t.langs : [])
          .map((x) => String(x || '').trim())
          .filter((x, i, all) => x && all.indexOf(x) === i);
        // Merged over what is held, so a field another app keeps per template
        // survives a save from one that does not show it.
        const held = (s.whatsappTemplates && s.whatsappTemplates[m]) || {};
        map[m] = { ...held, name, langs };
      }
      out.whatsappTemplates = map;
    }
    if (has(f, 'printRisk')) {
      const pr = f.printRisk || {};
      // Validated THROUGH the reader that will read it back, not with a
      // second list of allowed values here. A settings screen that could save
      // a value its own reader rejects is a screen with a dead option in it.
      const rules = printRisk();
      out.printRisk = {
        ...(s.printRisk || {}),
        // No fallback list if the module is missing: `when` is then left as it
        // was rather than replaced with a guess, because a wrong value here
        // decides whether every import walks its mesh.
        when: rules ? rules.riskWhen({ printRisk: pr }) : ((s.printRisk || {}).when ?? 'demand'),
      };
    }
    // ── OUTBOUND WEBHOOKS, WHEN A FORM CARRIES THEM ───────────────────────
    //
    // `settings.webhooks`: the switch, the shop's one signing secret (OPAQUE,
    // sealed by the host; absent keeps, empty clears) and the subscriptions —
    // each through `KhaytWebhookBus.editSubscription`, and the block through
    // `withSubscriptions`, which keeps the legacy per-event map the desktop's
    // screen shows in step and drops retries for a subscription taken away.
    // The delivery log is kept as stored: it is written by deliveries, not by
    // a settings form.
    if (has(f, 'webhooks') && f.webhooks && typeof f.webhooks === 'object') {
      const g = f.webhooks;
      const held = s.webhooks || {};
      const B = webhookBus();
      let wh = { ...held };
      if (has(g, 'enabled')) wh.enabled = !!g.enabled;
      if (has(g, 'secret')) wh.secret = String(g.secret || '');
      if (B && Array.isArray(g.subscriptions)) {
        const stored = Array.isArray(held.subscriptions) && held.subscriptions.length
          ? held.subscriptions : B.migrateLegacyWebhooks(held);
        const subs = [];
        for (const one of g.subscriptions) {
          if (!one || typeof one !== 'object' || !B.isSubscriptionUrl(one.url)) continue;
          const prev = one.id ? stored.find((x) => x && x.id === one.id) : null;
          if (one.id && !prev && !one.isNew) continue;
          subs.push(B.editSubscription(prev, one, one.id, c.nowIso || ''));
        }
        wh = B.withSubscriptions(wh, subs);
      }
      out.webhooks = wh;
    }
    // `settings.eventWebhooks`: one https endpoint, its secret (OPAQUE, the
    // same rule) and a switch per event that defaults ON — the desktop
    // writes `false` for one turned off, and nothing else.
    if (has(f, 'eventWebhooks') && f.eventWebhooks && typeof f.eventWebhooks === 'object') {
      const g = f.eventWebhooks;
      const held = s.eventWebhooks || {};
      const ev = { ...(held.events || {}) };
      for (const k of ['created', 'status', 'paid']) {
        if (g.events && has(g.events, k)) ev[k] = !!g.events[k];
      }
      out.eventWebhooks = {
        ...held,
        enabled: has(g, 'enabled') ? !!g.enabled : !!held.enabled,
        url: has(g, 'url') ? String(g.url == null ? '' : g.url).trim() : (held.url || ''),
        secret: has(g, 'secret') ? String(g.secret || '') : (held.secret || ''),
        events: ev,
      };
    }
    // `settings.accountingSync`: the desktop's fields, merged over what is
    // held (its export dialogue keeps the sales account and tax code here
    // too). The secret is OPAQUE, by the same rule. `pushOnPaid` defaults ON,
    // as the desktop reads it.
    if (has(f, 'accountingSync') && f.accountingSync && typeof f.accountingSync === 'object') {
      const g = f.accountingSync;
      const held = s.accountingSync || { enabled: false, format: 'generic', webhookUrl: '', secret: '', pushOnPaid: true };
      const FORMATS = ['generic', 'quickbooks', 'xero', 'zoho', 'wafeq', 'daftra'];
      const next = { ...held };
      if (has(g, 'enabled')) next.enabled = !!g.enabled;
      if (has(g, 'pushOnPaid')) next.pushOnPaid = !!g.pushOnPaid;
      if (has(g, 'format')) next.format = FORMATS.indexOf(g.format) !== -1 ? g.format : 'generic';
      for (const k of ['webhookUrl', 'salesAccount', 'taxCode']) {
        if (has(g, k)) next[k] = String(g[k] == null ? '' : g[k]).trim().slice(0, k === 'webhookUrl' ? 2048 : 40);
      }
      if (has(g, 'secret')) next.secret = String(g.secret || '');
      out.accountingSync = next;
    }
    // ZATCA Phase 2, through this rule like every other setting (Dec 3 review, item 10: the
    // Phase 2 pane saved by writing the book directly, so its fields were lost to the Invoices
    // pane's Save and vice versa). A form changes only what a person edits; the credentials,
    // counter, hash and submissions are main's and are always kept.
    const z2held = s.zatcaPhase2 || {};
    if (has(f, 'zatcaPhase2') && f.zatcaPhase2 && typeof f.zatcaPhase2 === 'object') {
      const g = f.zatcaPhase2;
      const next = { ...z2held };
      if (has(g, 'enabled')) next.enabled = !!g.enabled;
      if (has(g, 'environment')) next.environment = ['sandbox', 'production'].indexOf(g.environment) !== -1 ? g.environment : (z2held.environment || 'sandbox');
      for (const k of ['cn', 'org', 'city', 'industry']) {
        if (has(g, k)) next[k] = String(g[k] == null ? '' : g[k]).trim().slice(0, 200);
      }
      if (has(g, 'autoSubmit')) next.autoSubmit = !!g.autoSubmit;
      if (has(g, 'emailAfterSubmit')) next.emailAfterSubmit = !!g.emailAfterSubmit;
      out.zatcaPhase2 = next;
    } else {
      out.zatcaPhase2 = z2held;
    }
    // Phase 2 submits only while ZATCA invoices are on (lib/zatca-submit.js): a form that turns
    // ZATCA invoices off turns Phase 2 off with them, so the two never disagree silently — and
    // REMEMBERS it was on (`wasEnabled`, #2958 read D3), so turning ZATCA invoices back on turns
    // reporting back on: a production shop must not go on issuing invoices nobody reports.
    // Only when the form carries those fields, so an unrelated save never rewrites a book.
    const z2out = out.zatcaPhase2 && typeof out.zatcaPhase2 === 'object' ? out.zatcaPhase2 : null;
    if (z2out && (has(f, 'enableZatca') || has(f, 'zatcaPhase2'))) {
      if (out.enableZatca === false && z2out.enabled) {
        out.zatcaPhase2 = { ...z2out, enabled: false, wasEnabled: true };
      } else if (out.enableZatca === true && z2out.wasEnabled) {
        // The shop's own tick in this same save wins; untouched, reporting comes back on.
        const ticked = has(f, 'zatcaPhase2') && f.zatcaPhase2 && has(f.zatcaPhase2, 'enabled')
          && !!f.zatcaPhase2.enabled !== !!z2held.enabled;
        const next = { ...z2out, enabled: ticked ? !!f.zatcaPhase2.enabled : true };
        delete next.wasEnabled;
        out.zatcaPhase2 = next;
      }
    }
    // `settings.emailDigest`, the desktop's fields, when a form carries them:
    // the hour clamped to the day, the weekday to the week, the day of the
    // month to 1–28 (the desktop offers no later day, so a short month never
    // skips it). `lastSentDate` is the sender's, never a form's.
    if (has(f, 'emailDigest') && f.emailDigest && typeof f.emailDigest === 'object') {
      const g = f.emailDigest;
      const held = s.emailDigest || {};
      const int = (v, lo, hi, d) => { const n = Math.floor(num(v, d)); return clamp(lo, hi, n); };
      out.emailDigest = {
        ...held,
        enabled: has(g, 'enabled') ? !!g.enabled : !!held.enabled,
        frequency: has(g, 'frequency')
          ? (['daily', 'weekly', 'monthly'].indexOf(g.frequency) !== -1 ? g.frequency : 'daily')
          : (held.frequency || 'daily'),
        hour: has(g, 'hour') ? int(g.hour, 0, 23, 8) : (held.hour ?? 8),
        weekday: has(g, 'weekday') ? int(g.weekday, 0, 6, 1) : (held.weekday ?? 1),
        monthday: has(g, 'monthday') ? int(g.monthday, 1, 28, 1) : (held.monthday ?? 1),
        recipientEmail: has(g, 'recipientEmail') ? String(g.recipientEmail || '').trim() : (held.recipientEmail || ''),
        lastSentDate: held.lastSentDate || '',
      };
    } else {
      out.emailDigest = s.emailDigest || {};
    }
    if (!has(f, 'bnpl') || !f.bnpl || typeof f.bnpl !== 'object') out.bnpl = s.bnpl || {};
    out.exchangeRates = s.exchangeRates || {};
    out.exchangeRatesUpdatedAt = s.exchangeRatesUpdatedAt ?? null;
    out.staleHours = s.staleHours || {};
    out.productionPaused = s.productionPaused || false;
    out.pauseReason = s.pauseReason || '';
    out.pausedAt = s.pausedAt ?? null;
    out.filamentColours = s.filamentColours || {};
    out.jobTemplates = s.jobTemplates || [];
    out.postProcessPresets = s.postProcessPresets || [];
    out.resinProfiles = s.resinProfiles || [];
    out.dismissedNotifs = s.dismissedNotifs || {};
    out.kanbanCollapsed = s.kanbanCollapsed || [];
    out.donationUrl = s.donationUrl || '';
    out.printerApi = s.printerApi || {};
    out.locations = s.locations || [];
    // The host migrates the legacy webhook secrets into this BEFORE calling.
    //
    // The LAN block is merged the way the Electron page's own
    // `saveLanApiSettingsFromForm` merges it: the fields the pane shows over
    // whatever was stored, so a webhook token the pane never displays survives
    // the save. A blank PIN keeps the stored one — "leave blank to keep
    // current" is that page's rule for every secret field — and a port that is
    // not a port falls back to 3219, as its `parseInt(...) || 3219` does.
    const storedLan = s.lanApi || { enabled: false, port: 3219, pin: '' };
    if (has(f, 'lanApi') && f.lanApi && typeof f.lanApi === 'object') {
      const l = f.lanApi;
      const port = Math.floor(num(l.port, 0));
      const typedPin = l.pin == null ? '' : String(l.pin).trim();
      out.lanApi = {
        ...storedLan,
        enabled: has(l, 'enabled') ? !!l.enabled : !!storedLan.enabled,
        port: has(l, 'port') ? (port >= 1 && port <= 65535 ? port : 3219) : (storedLan.port || 3219),
        bindLan: has(l, 'bindLan') ? !!l.bindLan : !!storedLan.bindLan,
        pin: typedPin || storedLan.pin || '',
      };
      // The storefront webhook secrets, by the same rule as the PIN: blank
      // keeps what is stored. Only ever WRITTEN when typed, so a book that has
      // never had one does not gain an empty key by being saved.
      for (const key of ['sallaWebhookSecret', 'zidWebhookSecret']) {
        const typed = l[key] == null ? '' : String(l[key]).trim();
        if (typed) out.lanApi[key] = typed;
      }
      // Public model pricing, kept WHOLE — the shape the Electron page keeps
      // it in, so an older book without the key simply arrives as "off". It is
      // merged over what was stored rather than replacing it, because a pane
      // that shows eight of its fields must not drop a ninth a newer build
      // wrote. Absent from the form means the pane is not editing it at all.
      if (has(l, 'intakeQuote') && l.intakeQuote && typeof l.intakeQuote === 'object') {
        out.lanApi.intakeQuote = { ...(storedLan.intakeQuote || {}), ...l.intakeQuote };
      }
    } else {
      out.lanApi = storedLan;
    }
    out.onlineEnabled = !!s.onlineEnabled;
    out.securityEnabled = !!s.securityEnabled;
    out.recoveryCodeHash = s.recoveryCodeHash || '';
    out.recoveryCodeCreatedAt = s.recoveryCodeCreatedAt || '';
    out.quoteNumYear = s.quoteNumYear ?? year;
    out.quoteNumNext = s.quoteNumNext ?? 1;
    return out;
  }

  /**
   * Choosing a country for tax rules.
   *
   * A country choice rewrites the tax's name, rate, pricing convention and the
   * label of its registration number together — picking them apart is exactly
   * the fiddly bit a preset exists to remove. The legacy `enableVat`/`vatRate`
   * fields are kept in step so anything still reading them agrees.
   *
   * This was the change handler on the renderer's country picker, which wrote
   * straight into the live settings; here it returns a new object so a form
   * that is not saved until later can apply it at save time. An empty code
   * ("Custom") changes nothing: a shop that picks Custom keeps what it has and
   * edits it by hand.
   */
  function chooseCountry(settings, code) {
    const s = settings || {};
    const country = String(code || '').toUpperCase();
    if (!country) return { ...s };
    const preset = tax().presetFor(country);
    const first = preset.rates[0];
    const out = {
      ...s,
      tax: { country, name: preset.name, mode: preset.mode, registration: preset.registration, rates: preset.rates },
      enableVat: !!first,
    };
    if (first) out.vatRate = first.percent;
    return out;
  }

  /** The tax profile (`tax`, what every bill goes by) for VAT on or off at a rate. */
  function taxProfile(s, want) {
    const prof = tax().profileFromSettings(s);
    // A shop with two rates (CGST + SGST) keeps them while tax is ON — the
    // form has one rate field and cannot describe them. Switched OFF, it is
    // off: keeping the rates taxed every job at 9% + 9% after "no tax".
    const rates = (want.enabled && s.tax && s.tax.rates && s.tax.rates.length > 1)
      ? s.tax.rates
      : (want.enabled && want.rate > 0 ? [{ id: 'vat', label: (prof.rates[0] && prof.rates[0].label) || 'VAT', percent: want.rate }] : []);
    return {
      country: want.country || (s.tax && s.tax.country) || '',
      name: prof.name, registration: prof.registration, mode: want.mode || prof.mode, rates,
    };
  }

  /**
   * VAT on or off, outside the Settings form (setup, "now a Saudi shop?"): the switch and the profile together, so
   * the bills do what the shop was told. On: the rate the bills carry already, else the stored one, else 15.
   * Returns the settings to store.
   */
  function setVat(settings, on) {
    const s = settings || {};
    const now = tax().profileFromSettings(s).rates[0];
    const rate = (now && now.percent) || (+s.vatRate > 0 ? +s.vatRate : 15);
    return { ...s, enableVat: !!on, vatRate: on ? rate : 0, tax: taxProfile(s, { enabled: !!on, rate }) };
  }

  /**
   * "Is your shop registered for VAT?" answered YES by a shop in SAR (setup, or the currency changed to SAR): Saudi
   * Arabia's tax with its 15%, in the price, and ZATCA invoices (Dev Hub, Dec 25). Never the rate the shop had for
   * another country: UK's 20% on top, or India's 9 + 9. A shop set to Saudi Arabia already, with 15% on its
   * bills, keeps its profile (tax on top, its own name for it). Returns the settings to store.
   */
  function saudiVat(settings) {
    const s = settings || {};
    const rates = tax().profileFromSettings(s).rates;
    const own = String((s.tax && s.tax.country) || '').toUpperCase() === 'SA' && rates.length === 1 && rates[0].percent === 15;
    return { ...(own ? setVat(s, true) : chooseCountry(s, 'SA')), enableZatca: true };
  }

  /**
   * What Settings shows for VAT: what the BILLS do (the tax profile), never the switch alone (Dev Hub, Dec 25).
   * `line` when the two disagree: 'carry' (switch off, the bills carry `percent`) or 'none' (switch on at `percent`,
   * the bills carry nothing). Nothing is repaired here: the shop decides, and its next save writes both.
   * @returns {{ on: boolean, rate: number, line: null|'carry'|'none', percent?: number }}
   */
  function vatShown(settings) {
    const s = settings || {};
    const rates = tax().profileFromSettings(s).rates;
    const stored = s.vatRate == null || !(+s.vatRate >= 0) ? 15 : +s.vatRate;
    if (rates.length) {
      const percent = Math.round(rates.reduce((sum, r) => sum + r.percent, 0) * 1000) / 1000;
      return s.enableVat ? { on: true, rate: rates[0].percent, line: null } : { on: true, rate: rates[0].percent, line: 'carry', percent };
    }
    // A listed rate of 0% is a taxed sale at zero, not "off" (chargesNoTax).
    if (!invoicePaper().chargesNoTax({ tax: s.tax })) return s.enableVat ? { on: true, rate: 0, line: null } : { on: true, rate: 0, line: 'carry', percent: 0 };
    if (!s.enableVat) return { on: false, rate: stored, line: null };
    return stored > 0 ? { on: false, rate: stored, line: 'none', percent: stored } : { on: true, rate: 0, line: null };
  }

  /** The two invoice-number formats the numbering section offers. */
  const INV_NUM_FORMATS = ['{prefix}-{year}-{seq4}', '{prefix}-{seq4}'];

  /**
   * The invoice counter, as its own section sets it — `apply` deliberately
   * leaves these four alone. Returns the settings to store.
   *
   * `form`: `{ prefix, next, format }`, any of them absent to keep what is
   * stored; `reset: true` with `ctx.year` starts the year's count again at 1.
   * The prefix is trimmed and at most ten characters (the desktop's field
   * limit), `INV` when empty; the next number is a whole number of at least 1;
   * a format neither app offers keeps the stored one.
   */
  function invoiceNumbering(settings, form, ctx) {
    const s = settings || {};
    const f = form || {};
    const c = ctx || {};
    const out = { ...s };
    if (f.reset) {
      out.invNumYear = c.year != null ? c.year : new Date().getFullYear();
      out.invNumNext = 1;
      return out;
    }
    if (has(f, 'prefix')) out.invNumPrefix = String(f.prefix == null ? '' : f.prefix).trim().slice(0, 10) || 'INV';
    if (has(f, 'next')) out.invNumNext = Math.max(1, Math.floor(num(f.next, 1)) || 1);
    if (has(f, 'format') && INV_NUM_FORMATS.includes(f.format)) out.invNumFormat = f.format;
    return out;
  }

  /**
   * The numbers missing from the book's invoice sequence: the trailing digits
   * of each job's invoice number (else its id), sorted, and every whole
   * number between two neighbours that nothing carries. What "Detect gaps"
   * lists; an auditor asks about exactly these.
   */
  function invoiceNumberGaps(orders) {
    const nums = (Array.isArray(orders) ? orders : [])
      .map((o) => o && (o.invoiceNumber || o.invoiceNum || o.id))
      .map((id) => { const m = /(\d+)$/.exec(String(id || '')); return m ? parseInt(m[1], 10) : null; })
      .filter((n) => n !== null)
      .sort((a, b) => a - b);
    const gaps = [];
    for (let i = 1; i < nums.length; i++) {
      // A run of thousands is two unrelated series, not a gap worth listing.
      if (nums[i] - nums[i - 1] > 1000) continue;
      for (let g = nums[i - 1] + 1; g < nums[i]; g++) gaps.push(g);
    }
    return gaps;
  }

  /**
   * The shop's exchange rates, edited: `edits` is `{ CODE: rate }`, base
   * units per one foreign unit. A positive rate is kept; anything else takes
   * the code off the table. `ctx.base` is never given a rate of its own.
   * `ctx.fetchedAt` marks the table as refreshed from a live feed, and with
   * it each rate is rounded to four places, as the desktop's Fetch has always
   * stored them. Returns the settings to store.
   */
  function exchangeRates(settings, edits, ctx) {
    const s = settings || {};
    const c = ctx || {};
    const base = String(c.base || s.currency || 'SAR');
    const rates = { ...(s.exchangeRates || {}) };
    for (const [code, raw] of Object.entries(edits || {})) {
      if (!/^[A-Z]{3}$/.test(code) || code === base) continue;
      const n = parseFloat(raw);
      if (Number.isFinite(n) && n > 0) rates[code] = c.fetchedAt ? +n.toFixed(4) : n;
      else delete rates[code];
    }
    const out = { ...s, exchangeRates: rates };
    if (c.fetchedAt) out.exchangeRatesUpdatedAt = c.fetchedAt;
    return out;
  }

  /**
   * A live feed's answer, as this shop stores rates. open.er-api.com says
   * "1 BASE = rates[X] X"; the book keeps base units per ONE foreign unit,
   * so each is inverted. `known` (the shop's currency table) limits it to
   * currencies Khayt can price in. Returns `{ rates, updatedAt }`, or
   * `{ error }` for an answer that is not a success.
   */
  function ratesFromFeed(body, base, known) {
    const b = body || {};
    if (b.result !== 'success' || !b.rates || typeof b.rates !== 'object') {
      return { error: b['error-type'] || 'bad_response' };
    }
    const rates = {};
    for (const [cur, r] of Object.entries(b.rates)) {
      const n = +r;
      if (cur === base || !Number.isFinite(n) || n <= 0) continue;
      if (known && !Object.prototype.hasOwnProperty.call(known, cur)) continue;
      rates[cur] = 1 / n;
    }
    return { rates, updatedAt: b.time_last_update_utc || null };
  }

  const api = { apply, chooseCountry, setVat, saudiVat, vatShown, DAYS, WIP_COLUMNS, DEFAULT_EXPENSE_CATEGORIES, ELEC_RATE_BOUND,
    INV_NUM_FORMATS, invoiceNumbering, invoiceNumberGaps, exchangeRates, ratesFromFeed };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytSettingsEdit = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
