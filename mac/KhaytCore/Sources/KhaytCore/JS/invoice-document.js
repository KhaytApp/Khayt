'use strict';

/**
 * The document a customer is handed.
 *
 * Four hundred lines of template string that lived inside the renderer, so the
 * only thing in the world that could produce a Khayt invoice was the Electron
 * window. The native Mac app can take a job, price it and be paid for it, and
 * could not give anybody a receipt.
 *
 * It was already almost pure: one element written to at the end, and everything
 * else computed from the order, the shop's settings and the money figures its
 * caller had already worked out. So the body moved here unchanged and its
 * twenty renderer globals became an argument.
 *
 * RETURNS A STRING, and a flag. The Arabic-numeral pass is the one thing that
 * cannot be done in a string — it rewrites the text of elements after they are
 * laid out — so this says whether it is needed and which elements it applies
 * to, and each app does it on its own DOM.
 *
 * PURE: no globals, no clock beyond what the order carries. `KhaytTax` and
 * `KhaytInvoiceLanguage` are consulted the way every sibling module consults a
 * sibling: through the global they assign themselves to, present in both apps.
 */
(function (global) {

  /**
   * A PART'S MATERIAL, AS IT IS SHOWN (material words). Up to 4.17.2 the calculator saved the text of its spool list
   * as the part's material, and that list marks a low spool with a warning sign: jobs hold "PLA Black ⚠", and
   * invoices printed it (Dev Hub, Dec 24 2026). The saved record is never changed; whatever shows, prints, sends or
   * groups by a material asks here. Only that sign, at the end of a material: a job's own text joins its parts'
   * with commas. Cases: test/fixtures/material-words-vectors.json, shared with the Mac and the iPhone.
   */
  const shownMaterial = (m) => (typeof m === 'string' ? m.replace(/\s*\u26a0\ufe0f?\s*(?=,|$)/g, '') : m);

  /**
   * The date formatter, however this file happens to be loaded. Both hosts
   * assign `KhaytPrintDate` onto the global before this module runs; `require`
   * is the Node path, and there is no `require` under JavaScriptCore.
   */
  const dates = (typeof global.KhaytPrintDate !== 'undefined')
    ? global.KhaytPrintDate
    : (function () {
        try { return require('./print-date.js'); } catch (e) { return null; }
      })();
  const printDate = dates ? dates.printDate : ((d) => String(d || ''));
  const localeTagFor = dates ? dates.localeTagFor : (() => 'en-US');

  /**
   * `lib/order-new.js`, for the rule that says whether a job began as a quote.
   * Looked up when it is asked, not when this file loads: both apps load
   * order-new first, and Node takes the `require` path.
   */
  const orderNew = () => (typeof global.KhaytOrderNew !== 'undefined')
    ? global.KhaytOrderNew
    : (function () {
        try { return require('./order-new.js'); } catch (e) { return null; }
      })();

  /**
   * The number a document prints under "No.". `settings` is read only for
   * `quotePrefix`, and may be absent.
   *
   *   - a quote prints its id, `QUO-…`, and keeps it;
   *   - a job that BEGAN AS A QUOTE (`KhaytOrderNew.beganAsQuote`: accepted,
   *     approved by the customer, or still wearing the quote prefix — not
   *     `hasQuote` alone) prints its invoice number, `invoiceNumber`, else the
   *     older `invoiceNum`, else its id — because its id is still `QUO-…`, and
   *     that is no number for a tax invoice;
   *   - a phone job NUMBERED ON ARRIVAL (`numberedOnArrival`) prints its invoice number the same way;
   *   - anything else prints its id, as it always has — or, for a job made
   *     since ids carry a random tag, its `jobNumber`, which is that id
   *     without the tag.
   *
   * The last is the one that matters most. A plain job's id is built from
   * `settings.invPrefix` (`newOrder`), the "Invoice prefix" the shop sets,
   * while its `invoiceNumber` comes off the counter's own `invNumPrefix`. A
   * shop whose prefix is `ATH` has a job `ATH-2026-0012` carrying
   * `INV-2026-0012`; printing the second would change the number on every
   * reprint of an invoice already in a customer's hands.
   *
   * Exported because every place that names an invoice — the payment QR's
   * reference, a credit note's "reversal of", the ZATCA XML — must name it the
   * same way the paper does.
   */
  function documentNumber(order, settings) {
    if (!order || typeof order !== 'object') return '';
    // A job made since ids became unique across computers carries its
    // readable number apart from its id (`KhaytOrderNew.mintOrderId`): the id
    // is `INV-2026-0042-k7qx`, the number `INV-2026-0042`. The number is what
    // the paper has always printed, so it stands in for the id below. Older
    // jobs have no `jobNumber` and their id IS the number, as before.
    const id = typeof order.jobNumber === 'string' && order.jobNumber
      ? order.jobNumber
      : (order.id == null ? '' : String(order.id));
    if (order.status === 'quote') return id;
    const O = orderNew();
    if (!O || typeof O.beganAsQuote !== 'function') {
      throw new Error('KhaytInvoiceDocument needs KhaytOrderNew to number a document');
    }
    // A PHONE JOB NUMBERED ON ARRIVAL prints the number it was given, as an accepted quote does
    // (`numberedOnArrival`, set by KhaytOrderNew.ensureInvoiceNumber when it numbers a marked job):
    // its id is the phone's, which no counter made. Keyed on the flag, not the id's shape: a phone
    // job can carry a counter number by other routes (moved out of the quote column, the ATH rule
    // below), and its paper already went out under its id.
    if (!O.beganAsQuote(order, settings || {}) && order.numberedOnArrival !== true) return id;
    return String(order.invoiceNumber || order.invoiceNum || id);
  }

  /**
   * Documents in the book that print the same number — the duplicates two
   * computers can still make while both are offline (see
   * `KhaytOrderNew.allocateInvoiceNumber`). No job is lost to it any more;
   * two papers carrying one number is what is left, and this names them.
   *
   * Grouped by what the paper prints (`documentNumber`), its kind (a quote
   * or an invoice — a quote's number and an invoice's never collide) and the
   * year of the job's date, since the counters restart each January. Each
   * group lists its jobs oldest first: the oldest is the one that most likely
   * went out first, so it is the one to keep.
   *
   * Returns `[{ number, kind, year, jobs: [{ id, ref, project, date }] }]`.
   */
  function duplicateNumbers(orders, settings) {
    const groups = new Map();
    for (const o of Array.isArray(orders) ? orders : []) {
      if (!o || typeof o !== 'object' || typeof o.id !== 'string') continue;
      const number = documentNumber(o, settings);
      if (!number) continue;
      const kind = o.status === 'quote' ? 'quote' : 'invoice';
      const year = String(o.date || o.timestamp || '').slice(0, 4);
      const key = kind + '|' + year + '|' + number;
      if (!groups.has(key)) groups.set(key, { number, kind, year, jobs: [] });
      groups.get(key).jobs.push(o);
    }
    // CREDIT NOTES (#3075 review): two offline computers can both issue CN-2026-0001. Grouped by the
    // number each note PRINTS; an entry names the job and the note. A note is never renumbered
    // automatically: "New number" is offered only for a note not yet sent (no sentAt).
    const Rev = global.KhaytInvoiceReversal;
    const cnGroups = new Map();
    for (const o of Array.isArray(orders) ? orders : []) {
      if (!o || typeof o !== 'object' || typeof o.id !== 'string' || !Array.isArray(o.creditNotes)) continue;
      for (const n of o.creditNotes) {
        if (!n || typeof n.number !== 'string' || !n.number) continue;   // only numbered notes share a sequence
        const number = Rev && typeof Rev.creditNoteNumber === 'function' ? Rev.creditNoteNumber(o, n) : n.number;
        const y = /^CN-(\d{4})-/.exec(number);
        const year = y ? y[1] : String(n.issuedAt || n.at || '').slice(0, 4);
        const key = 'credit_note|' + year + '|' + number;
        if (!cnGroups.has(key)) cnGroups.set(key, { number, kind: 'credit_note', year, jobs: [] });
        cnGroups.get(key).jobs.push({ o, n });
      }
    }
    const when = (o) => String(o.timestamp || o.date || '');
    const out = [];
    for (const g of cnGroups.values()) {
      if (g.jobs.length < 2) continue;
      const at = (e) => String(e.n.issuedAt || e.n.at || '');
      g.jobs.sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : (String(a.n.id) < String(b.n.id) ? -1 : 1)));
      g.jobs = g.jobs.map((e) => ({
        id: e.o.id, noteId: String(e.n.id || ''),
        ref: String((typeof e.o.jobNumber === 'string' && e.o.jobNumber) || e.o.id),
        project: String(e.o.project || ''),
        date: at(e).slice(0, 10),
        sent: !!(e.n.sentAt || e.n.printedAt),   // printed or sent: its number may be in a customer's hands
      }));
      out.push(g);
    }
    for (const g of groups.values()) {
      if (g.jobs.length < 2) continue;
      g.jobs.sort((a, b) => (when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : (a.id < b.id ? -1 : 1)));
      g.jobs = g.jobs.map((o) => ({
        id: o.id,
        ref: String((typeof o.jobNumber === 'string' && o.jobNumber) || o.id),
        project: String(o.project || ''),
        date: String(o.date || ''),
      }));
      out.push(g);
    }
    return out.sort((a, b) => (a.number < b.number ? -1 : a.number > b.number ? 1 : 0));
  }

  /** The elements whose digits become Arabic-Indic when a shop asks for it. */
  const NUMERAL_SELECTOR = '.amount, .v, .qty, td.center, td.amount, .biz-meta, .meta';

/**
 * A phone number, an email, a registration — anything Latin inside an Arabic
 * document — kept in the order it was typed.
 *
 * ## The bug this exists for
 *
 * A Saudi shop's phone is `+966 50 000 0000`: Latin digits, spaces and a plus
 * sign, and NOT ONE character of it has a strong direction. Dropped into the
 * `dir="rtl"` invoice, the Unicode bidi algorithm gives those runs the
 * paragraph's direction, and the printed invoice read
 *
 *     0000 000 50 966+
 *
 * — the shop's own phone number, backwards, on a document a customer keeps.
 * The groups are not scrambled at random: they are laid out right to left,
 * which is exactly what the algorithm is specified to do with neutral runs.
 *
 * `<bdi>` is the element for this and it is all that is needed: "isolate this
 * text from the direction around it". Not `dir="ltr"`, which would also
 * left-ALIGN the value inside a right-aligned block.
 */
function isolate(text, escape) {
  return `<bdi>${escape(text)}</bdi>`;
}

/**
 * Phone and email, under the name a job is billed to.
 *
 * Both are optional and a customer with neither gets no line at all — an empty
 * strip under the name reads as a detail that failed to load.
 */
/**
 * The customer's registration numbers, under their name: their CR and their VAT number, when the
 * customer record holds them (renderer/clients.js keeps `cr` and `vat`). A B2B tax invoice must
 * name the buyer's VAT number (feature review, Dec 3). Written as the shop's own are in the header
 * ("CR …", "VAT …"), each isolated so it keeps its direction in Arabic.
 */
function buyerIdLine(party, escape, regWord) {
  const c = party || {};
  const reg = typeof regWord === 'string' && regWord ? regWord : 'VAT';
  const bits = [
    String(c.cr || '').trim() ? `CR ${String(c.cr).trim()}` : '',
    String(c.vat || '').trim() ? `${reg} ${String(c.vat).trim()}` : '',
  ].filter(Boolean).map((bit) => isolate(bit, escape)).join(' \u00b7 ');
  return bits ? `<div class="name-sub">${bits}</div>` : '';
}

/** A Saudi VAT number: 15 digits, the first and the last a 3 (ZATCA). */
function isValidSaudiVat(v) {
  return /^3\d{13}3$/.test(String(v == null ? '' : v).trim());
}

/**
 * The buyer's numbers as an invoice prints them: { cr, vat }, each '' when there is none. Under
 * ZATCA a VAT number that is not a Saudi one (15 digits, 3…3) is left off: printed, it would name
 * a buyer registration that does not exist (#2930 read). Elsewhere it prints as entered.
 */
function buyerPartyOf(client, settings) {
  const c = client || {};
  const vat = String(c.vat || '').trim();
  return {
    cr: String(c.cr || '').trim(),
    vat: settings && settings.enableZatca && vat && !isValidSaudiVat(vat) ? '' : vat,
  };
}

/**
 * Stamp on the job, WHEN ITS INVOICE IS ISSUED (its number given), what the invoice says about the
 * buyer and its kind, so a reprint after the customer's record changes still prints what was
 * issued (#2930 read). `invoiceBuyer` { cr, vat } (as buyerPartyOf has them) and, under ZATCA,
 * `invoiceType`: 'simplified', the type the ZATCA XML reports today (renderer/invoicing.js;
 * 'standard' comes with Phase 2, and with it the "Tax invoice" title). Stamps once: an invoice
 * already stamped is never changed. Returns the order.
 */
function stampInvoiceParty(order, client, settings, opts) {
  if (!order || typeof order !== 'object') return order;
  if (!order.invoiceBuyer || typeof order.invoiceBuyer !== 'object') order.invoiceBuyer = buyerPartyOf(client, settings);
  if (settings && settings.enableZatca && !order.invoiceType) order.invoiceType = 'simplified';
  stampInvoiceTax(order, settings, opts);
  return order;
}

// ── THE TAX AND THE SELLER, AS ISSUED (Dev Hub, Dec 7; before #3119) ─────
//
// An issued invoice was redrawn from TODAY's settings on every print, so a reprint after the shop
// changed its rate, its tax mode, its VAT number or its name showed different VAT and a different
// seller from the paper the customer holds. `invoiceTax` is stamped ONCE, when the number is given:
// the tax profile (lib/tax.js profileFromSettings), the shop's VAT number, and its name and address
// in every language it had (the content-language keys `bizEn`, `bizAr`, `biz_tr`…, the same for
// `addr`), so a reprint resolves the language exactly as before, from what was issued.
// `issuedSettings` lays it over the live settings for whoever draws the issued invoice (and, with
// #3119, its credit notes). A job issued before this has no stamp and draws live, as it always did.
// test/fixtures/invoice-tax-stamp-vectors.json holds the Mac and the iPhone to the same answers.

const SELLER_KEY = /^(biz|addr)(En|Ar|_[a-z]{2,3}(-[A-Za-z]{2,4})?)?$/;
const TAX_MODES = ['inclusive', 'exclusive'];

function taxApi() {
  if (global.KhaytTax) return global.KhaytTax;
  try { return typeof require === 'function' ? require('./tax.js') : null; } catch (_) { return null; }
}

/**
 * What an invoice issued now would say about its tax and its seller. Null with no tax engine, and
 * null from ABSENT or EMPTY settings (#3120 review): a stamp is permanent, and one taken from a book
 * that had not loaded its settings would print no VAT and no seller on that invoice for good.
 */
// The numbering counters a caller writes into `settings` just BEFORE it stamps (lib/order-new.js
// allocateInvoiceNumber, then stampIssued): settings holding only these were never loaded, and must
// not pass for loaded (the Mac lane's #3120 find: ensureInvoiceNumber on {} stamped 0%, no VAT number
// and no seller, for good).
const COUNTER_KEYS = ['invNumNext', 'invNumYear', 'quoteNumNext', 'quoteNumYear', 'cnNumNext', 'cnNumYear'];
function invoiceTaxOf(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  if (!Object.keys(settings).some((k) => !COUNTER_KEYS.includes(k))) return null;
  // Settings the app saw LOST (renderer/app-state.js writes `settingsLostAt` beside the counters; the
  // shop's own save clears it): not the shop's tax or seller, so no stamp. A stamp from them was
  // permanent: 0%, no VAT number and no seller, and a 1000 job owed 1000 even after 15% on top was
  // restored (Mac lane's port review, Dec 7). The job is held instead (stampInvoiceTax).
  if (settings.settingsLostAt) return null;
  const s = settings;
  const T = taxApi();
  if (!T || typeof T.profileFromSettings !== 'function') return null;
  const p = T.profileFromSettings(s);
  const seller = {};
  for (const k of Object.keys(s)) {
    if (SELLER_KEY.test(k) && typeof s[k] === 'string' && s[k].trim()) seller[k] = s[k].slice(0, 500);
  }
  const stamp = {
    name: String(p.name || 'Tax').slice(0, 60),
    mode: TAX_MODES.includes(p.mode) ? p.mode : 'inclusive',
    registration: String(p.registration || '').slice(0, 60),
    rates: (Array.isArray(p.rates) ? p.rates : []).map((r) => ({
      id: String(r.id || '').slice(0, 40), label: String(r.label || '').slice(0, 60), percent: +r.percent || 0, compound: !!r.compound,
    })),
    vatNumber: String(s.vat || '').trim().slice(0, 40),
    seller,
  };
  // Written only if it will be READ (#3120 re-review N4): the same limits as lib/tax.js issuedProfile
  // (at most ten rates, summing to at most 100%), so no stamp is ever written that every reader then
  // ignores. A shop whose settings exceed them gets no stamp, and its invoices draw live as before.
  if (typeof T.issuedProfile === 'function' && !T.issuedProfile(stamp)) return null;
  return stamp;
}

/**
 * THE SHOP'S OWN TAX WORDS on an invoice (Turki, Dec 15 2026, option 3): the tax line says the
 * rate's label ("USt. (19 %)", "BTW (21%)", "GST (10%)") and the shop's number is prefixed with its
 * registration word ("USt-IdNr. …", "ABN …") — where "VAT" was printed for every shop.
 *
 * Returns `{ label, registration }`, or null for TODAY'S EXACT WORDS, which is every case where
 * a word would change what was already true:
 *   - the label is "VAT" (Saudi Arabia, the Gulf, the UK…): byte-identical to before;
 *   - a STAMPED invoice whose stamp does not say `ownWords`: issued before the words, or under
 *     ZATCA (the marker is only written on a first issue without ZATCA), or stamped after its
 *     issue (a first credit note, a release after lost settings, a renumber). Its stamp alone
 *     decides: today's ZATCA switch and today's settings are never read for it;
 *   - an UNSTAMPED job that is not a quote: issued before stamps, held while settings were lost,
 *     or an old job with no number. It prints as it always did.
 * Only a quote (no stamp, status 'quote') reads today's settings, and today's ZATCA switch.
 * A credit note prints its invoice's words (lib/invoice-reversal.js), by this same rule.
 *
 * The label is the one rate's; with several rates (India's CGST + SGST) the tax's name.
 */
function taxWordsOf(order, settings) {
  const T = taxApi();
  if (!T || typeof T.issuedProfile !== 'function' || typeof T.profileFromSettings !== 'function') return null;
  const s = settings && typeof settings === 'object' ? settings : {};
  const o = order && typeof order === 'object' ? order : {};
  const stamp = o.invoiceTax && typeof o.invoiceTax === 'object' ? o.invoiceTax : null;
  const issued = stamp ? T.issuedProfile(stamp) : null;
  let profile;
  if (issued) {
    if (stamp.ownWords !== true) return null;
    profile = issued;
  } else if (o.status === 'quote' && !(o.invoiceNumber || o.invoiceNum) && !s.enableZatca) {
    profile = T.profileFromSettings(s);
  } else {
    return null;
  }
  const rates = Array.isArray(profile.rates) ? profile.rates : [];
  const label = String((rates.length === 1 ? rates[0].label : profile.name) || '').trim();
  if (!label || label.toUpperCase() === 'VAT') return null;
  return { label, registration: String(profile.registration || '').trim() };
}

/**
 * The tax line with the shop's word in place of "VAT": the language's own "(rate %)" kept, so a
 * German invoice says "USt. (19 %)" and an Arabic one "BTW (21٪)".
 */
function ownTaxLine(words, today, rate) {
  return words.label + ownTaxTail(today, rate);
}
/** The "(rate %)" of a language's tax line, its own brackets kept (Japanese and Chinese use （）). */
function ownTaxTail(today, rate) {
  const tail = String(today || '').match(/\s*[(（][^()（）]*[)）]\s*$/);
  return tail ? tail[0] : ` (${rate}%)`;
}
/** ownTaxLine as HTML: the shop's label isolated (<bdi>), so a Latin label keeps its order in Arabic. */
function ownTaxLineHtml(words, today, rate, escape) {
  return isolate(words.label, escape) + escape(ownTaxTail(today, rate));
}

/**
 * Stamp the job's `invoiceTax`, once: a job already stamped is never changed. Returns the order.
 * With the settings LOST (`settingsLostAt`) nothing is stamped and the job is marked
 * `invoiceTaxHeld: true`: the next time its number is asked for with real settings
 * (lib/order-new.js ensureInvoiceNumber), it is stamped then, and the mark goes. Until then it draws
 * live, as a job from before the stamp does.
 */
function stampInvoiceTax(order, settings, opts) {
  if (!order || typeof order !== 'object') return order;
  if (order.invoiceTax && typeof order.invoiceTax === 'object') {
    if (order.invoiceTaxHeld) delete order.invoiceTaxHeld;
    return order;
  }
  const st = invoiceTaxOf(settings);
  if (st) {
    // THE SHOP'S OWN WORDS (taxWordsOf) only on an invoice issued NOW, and never under ZATCA: a stamp
    // written later for an invoice already issued (its first credit note, a release after lost
    // settings, a renumber) is that invoice's, and it printed today's words (#3396 review).
    if (opts && opts.newlyIssued === true && !(settings && settings.enableZatca)) st.ownWords = true;
    // Issued now, under ZATCA, with no VAT charged: a plain "Invoice" for good (zatcaPaper).
    if (opts && opts.newlyIssued === true && settings && settings.enableZatca && chargesNoTax(settings)) st.untaxed = true;
    order.invoiceTax = st;
    if (order.invoiceTaxHeld) delete order.invoiceTaxHeld;
  } else if (settings && typeof settings === 'object' && settings.settingsLostAt) {
    order.invoiceTaxHeld = true;
  }
  return order;
}

/**
 * The shop's settings are back (its own save cleared `settingsLostAt`): stamp every job HELD while they
 * were lost (stampInvoiceTax), with these settings, so the tax a held job is billed in is fixed from
 * now on, not today's at every later turn (#3135 review: renderer/invoicing.js never asks lib for a
 * number once a job has one, so nothing else would release the hold). Called on the SHOP'S OWN
 * settings save only (#3135 re-check): never when a book is loaded or pulled, where another computer's
 * never-synced settings would freeze this shop's held invoices with that computer's tax and seller.
 * Settings still lost, empty, or carrying no seller and no VAT number (defaults only) stamp nothing,
 * and the jobs stay held. Changes the orders in place; returns the ids stamped.
 */
function releaseHeldStamps(orders, settings) {
  const done = [];
  if (!Array.isArray(orders)) return done;
  const st = invoiceTaxOf(settings);
  // Defaults alone name no seller and no VAT number: not the shop's settings, so nothing is released.
  if (!st || !(st.vatNumber || Object.keys(st.seller).length)) return done;
  for (const o of orders) {
    if (!o || typeof o !== 'object' || !o.invoiceTaxHeld) continue;
    if (o.invoiceTax && typeof o.invoiceTax === 'object') { delete o.invoiceTaxHeld; continue; }
    if (!(o.invoiceNumber || o.invoiceNum)) continue;
    stampInvoiceTax(o, settings);
    if (o.invoiceTax) done.push(o.id);
  }
  return done;
}

/**
 * A stamp as data (it syncs, so it is read as untrusted). The tax part is lib/tax.js issuedProfile,
 * the one rule every reader of the stamp uses (what is owed, the VAT return, the reprint). Here too:
 * the VAT number a string of at most 40, the seller an object whose known keys are strings (cut to
 * 500; any other key is dropped). Anything else, and the whole stamp is not used: the invoice draws
 * live, as before.
 */
function validTaxStamp(st) {
  const T = taxApi();
  // lib/tax.js issuedProfile decides the WHOLE stamp (its VAT number and seller too), so the reprint
  // and what is owed, reported and submitted always take or refuse the same one.
  const profile = T && typeof T.issuedProfile === 'function' ? T.issuedProfile(st) : null;
  if (!profile) return null;
  const seller = {};
  for (const k of Object.keys(st.seller)) {
    if (SELLER_KEY.test(k)) seller[k] = String(st.seller[k]).slice(0, 500);
  }
  return Object.assign({}, profile, { vatNumber: st.vatNumber.trim(), seller });
}

const DEFAULT_PIH = 'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI4NjJhNGRhNjM3NWQ2OGM5';

/** The moment an invoice was issued, as its ZATCA XML and QR state it (a bare day at local noon). */
function zatcaIssueTimestamp(order) {
  const o = order || {};
  if (o.timestamp) return o.timestamp;
  return o.date && !Number.isNaN(Date.parse(`${o.date}T12:00:00`)) ? new Date(`${o.date}T12:00:00`).toISOString() : '';
}

/**
 * THE ONE BUILDER of a Phase 2 invoice's XML fields (#3120 review), for the invoice that is printed
 * AND the one that is submitted to ZATCA: both built their own, and had drifted (the submission
 * stated the PRICE as the total — on a tax-on-top shop the pre-tax figure — and a 0% rate for a shop
 * configured through `settings.tax`), and both read today's settings. Here the invoice is read AS
 * ISSUED (issuedSettings: its tax, VAT number and seller), so the paper, its QR and what ZATCA
 * receives are one invoice. `opts`: { uuid, invoiceCounter (the caller's: a print previews the next,
 * a submission takes it), lang (the seller's language), now (when the job has no date) }.
 */
function zatcaXmlFields(order, settings, opts) {
  const o = order || {};
  const x = opts || {};
  const S = issuedSettings(o, settings);
  const T = taxApi();
  const CL = global.KhaytContentLanguages;
  const seller = (base) => (CL && typeof CL.read === 'function'
    ? CL.read(S, base, x.lang || 'en', S) : (S[base + 'En'] || S[base + 'Ar'] || ''));
  const profile = T ? T.profileFromSettings(S) : { rates: [] };
  const tax = T ? T.computeTax(+o.price || 0, profile) : { total: +o.price || 0, subtotal: +o.price || 0, taxTotal: 0 };
  const issueDt = (zatcaIssueTimestamp(o) || x.now || new Date().toISOString()).split('T');
  const z2 = (settings && settings.zatcaPhase2) || {};
  return {
    invoiceNumber: documentNumber(o, settings || {}),
    uuid: x.uuid,
    issueDate: issueDt[0],
    issueTime: (issueDt[1] || '00:00:00').split('.')[0],
    sellerName: seller('biz') || '',
    // ZATCA requires the seller's address: `addr`, per language (`settings.address` was never a key).
    sellerStreet: seller('addr') || '',
    sellerCity: z2.city || 'Riyadh',
    vatNumber: S.vat || '',
    buyerName: o.client || '',
    total: tax.total,
    subtotal: tax.subtotal,
    vatAmount: tax.taxTotal,
    vatRate: (profile.rates || []).reduce((sum, r) => sum + r.percent, 0),
    itemName: o.project || String((typeof o.jobNumber === 'string' && o.jobNumber) || o.id || ''),
    invoiceCounter: x.invoiceCounter,
    pih: z2.lastInvoiceHash || DEFAULT_PIH,
  };
}

/**
 * The settings an ISSUED invoice is drawn with: the live settings, with the stamped tax profile
 * (as `tax`, which lib/tax.js profileFromSettings reads first), the stamped VAT number (`vat`) and
 * the stamped seller name and address keys in place of today's (today's keys are taken out, so a
 * language added since does not appear on an old invoice). No usable stamp: the live settings,
 * the very object given.
 */
function issuedSettings(order, settings) {
  const s = settings || {};
  const st = validTaxStamp(order && order.invoiceTax);
  if (!st) return s;
  const out = {};
  for (const k of Object.keys(s)) if (!SELLER_KEY.test(k)) out[k] = s[k];
  Object.assign(out, st.seller);
  out.vat = st.vatNumber;
  out.tax = { name: st.name, mode: st.mode, registration: st.registration, rates: st.rates };
  return out;
}

/**
 * VAT is off: the switch is off and the shop lists no rate. A rate of 0% is not "off", that sale is still taxed, at
 * zero: lib/tax.js profileFromSettings leaves such a rate out, and Settings keeps it as the switch on with no rate
 * listed (lib/settings-edit.js), so both are read here. A rate stored as text ("15") counts, as in lib/tax.js.
 */
function chargesNoTax(settings) {
  const s = settings || {}, rates = s.tax && typeof s.tax === 'object' && Array.isArray(s.tax.rates) ? s.tax.rates : [];
  const listed = (v) => v != null && String(v).trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
  return !s.enableVat && !rates.some((r) => r && typeof r === 'object' && listed(r.percent));
}

/**
 * Is this paper a ZATCA one: "Simplified tax invoice" or "Tax invoice", with its QR (Dev Hub, Dec 24 2026)? The switch
 * is on AND VAT is charged. With no VAT it is a plain "Invoice" without the QR. An ISSUED invoice keeps what its paper
 * said: only one stamped `untaxed` (stampInvoiceTax, invoices issued from this version on) is a plain one; a numbered
 * one without that mark was printed as a tax invoice and still is. Not issued yet: today's settings.
 * Two were given out WITHOUT the code and stay so: one first issued with ZATCA off (`ownWords`), and in a book whose
 * missing switch Khayt filled in (`zatcaAssumed`, sayZatca) a numbered one without a kind.
 */
function zatcaPaper(order, settings) {
  if (!(settings && settings.enableZatca)) return false;
  const o = order || {}, st = o.invoiceTax && typeof o.invoiceTax === 'object' ? o.invoiceTax : null;
  const numbered = !!(o.invoiceNumber || o.invoiceNum);
  if (numbered && settings.zatcaAssumed === true && !o.invoiceType) return false;
  if (st) return st.untaxed !== true && st.ownWords !== true;
  return numbered || !chargesNoTax(settings);
}

/**
 * A book from before the default changed never stored the ZATCA switch: it is On only when the book charges VAT
 * (Dev Hub, Dec 25). Written out once, in place, with `zatcaAssumed` beside it, which stays for good: it is what
 * tells an invoice a Mac gave out without the code. Nothing is written otherwise. Returns whether the switch is on.
 */
function sayZatca(settings) {
  if (!settings || typeof settings !== 'object') return false;
  if (settings.enableZatca !== undefined && settings.enableZatca !== null) return !!settings.enableZatca;
  if (settings.settingsLostAt || chargesNoTax(settings)) return false;
  settings.enableZatca = true;
  settings.zatcaAssumed = true;
  return true;
}

/**
 * What the invoice is called, by the type the ZATCA XML reports for it (#2930 read: the title must
 * never say "Tax invoice" on an invoice reported as simplified). Under ZATCA: 'standard' →
 * doc.tax_invoice, anything else (the stamp, or today's default) → doc.simplified_tax_invoice.
 * Without ZATCA, or when no VAT is charged (zatcaPaper): doc.invoice.
 */
function invoiceTitleKeyOf(order, settings) {
  if (!zatcaPaper(order, settings)) return 'doc.invoice';
  return order && order.invoiceType === 'standard' ? 'doc.tax_invoice' : 'doc.simplified_tax_invoice';
}

function contactLine(client, escape) {
  const bits = [client && client.phone, client && client.email]
    .filter(Boolean)
    .map((bit) => isolate(bit, escape))
    .join(' \u00b7 ');
  if (!bits) return '';
  return `<div class="name-sub">${bits}</div>`;
}

/**
 * The Saudi Riyal mark, drawn.
 *
 * ── WHY A PATH AND NOT THE CHARACTER ──────────────────────────────────────
 *
 * The app itself prints U+20C1 — it can ask CoreText at runtime whether the
 * face it is drawing in has the glyph and fall back to "SAR" when it does not.
 * **A document cannot ask.** An invoice is exported to PDF and opened on a
 * machine this app will never see, in a reader with fonts it cannot inspect,
 * and a price that renders as an empty box on a customer's invoice is worse
 * than one that says SAR. The codepoint arrived with the mark in 2025, so any
 * font older than that has nothing at that position.
 *
 * So the mark is geometry: `Saudi_Riyal_Symbol.svg` from Wikimedia Commons,
 * the same source and the same two paths the storefront uses. Geometry needs
 * no font.
 *
 * `currentColor` so it takes the colour of the text it sits in — the line
 * amounts wrap it in a muted span and the total does not. Sized from the
 * viewBox's own ratio in `invoice.css` so it cannot squash.
 *
 * The `<title>` is what a screen reader says. Note the trade-off taken here:
 * a drawn mark is not text, so a machine reading the PDF back gets the figure
 * without a currency beside it. That is the price of the glyph being certain,
 * and the ZATCA QR — which is the thing software actually parses — carries the
 * total and the tax as numbers regardless.
 */
const RIYAL_SVG =
  '<svg class="riyal" viewBox="0 0 1124.14 1256.39" role="img" aria-label="SAR" ' +
  'xmlns="http://www.w3.org/2000/svg" fill="currentColor" focusable="false">' +
  '<title>SAR</title>' +
  '<path d="M699.62,1113.02h0c-20.06,44.48-33.32,92.75-38.4,143.37l424.51-90.24c20.06-44.47,33.31-92.75,38.4-143.37l-424.51,90.24Z"/>' +
  '<path d="M1085.73,895.8c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.33v-135.2l292.27-62.11c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.27V66.13c-50.67,28.45-95.67,66.32-132.25,110.99v403.35l-132.25,28.11V0c-50.67,28.44-95.67,66.32-132.25,110.99v525.69l-295.91,62.88c-20.06,44.47-33.33,92.75-38.42,143.37l334.33-71.05v170.26l-358.3,76.14c-20.06,44.47-33.32,92.75-38.4,143.37l375.04-79.7c30.53-6.35,56.77-24.4,73.83-49.24l68.78-101.97v-.02c7.14-10.55,11.3-23.27,11.3-36.97v-149.98l132.25-28.11v270.4l424.53-90.28Z"/>' +
  '</svg>';

/**
 * How a currency is SHOWN on the document — the drawn mark for the riyal, the
 * escaped symbol or code for everything else.
 *
 * Display only. Nothing that is stored, totalled, or packed into the ZATCA QR
 * goes through here: `zatca-qr.js` builds its TLV from `String(total)` and the
 * VAT amount, so the mark cannot reach a scanner.
 */
/**
 * The stamp an invoice carries: `{ kind, at?, reason? }` or null.
 * VOID (`voidedAt`, lib/invoice-reversal.js) beats CREDITED (`creditedAt`,
 * set only when credit notes cover the whole price), which beats PAID. A
 * job can hold both reversals; a void is the stronger statement. The
 * reversal's own placeholder reason ("Voided") is not printed.
 */
function invoiceStampOf(order, isPaid) {
  const o = order || {};
  const stampText = (v) => {
    if (typeof v === 'number' && v > 0) return new Date(v).toISOString();
    const s = v == null ? '' : String(v).trim();
    return s || null;
  };
  const voided = stampText(o.voidedAt);
  if (voided) {
    const r = String(o.voidedReason == null ? '' : o.voidedReason).trim();
    return { kind: 'void', at: voided, reason: r && r !== 'Voided' ? r : null };
  }
  const credited = stampText(o.creditedAt);
  if (credited) return { kind: 'credited', at: credited, reason: null };
  return isPaid ? { kind: 'paid', at: null, reason: null } : null;
}

function currencyMarkHtml(code, symbol, escapeHtml) {
  return String(code).toUpperCase() === 'SAR'
    ? RIYAL_SVG
    : escapeHtml(String(symbol == null ? '' : symbol));
}

/**
 * Print time as an invoice should say it.
 *
 * A slicer reports 8.745 hours and the line beside this one has always run
 * `Math.round` over the grams — so an invoice went to a customer reading
 * "PETG-CF · 8.745 hrs · 559 g". The weight was rounded and the hours next to
 * it were not, which is the whole bug: one figure was treated as something a
 * person reads and its neighbour was left as the machine's own number.
 *
 * One decimal. Three is a measurement nobody made — nothing in the shop knows
 * a print time to three and a half seconds, so printing it claims a precision
 * the figure does not have. A whole number would round 8.745 down to a flat 9
 * and lose the only part a customer might check against a quote.
 *
 * A trailing `.0` goes: "6 hrs" is what a person writes, "6.0 hrs" is what a
 * spreadsheet writes.
 */
/*
 * An attribute value, escaped HERE rather than through the host's
 * `escapeHtml`: that one is injected and defaults to the identity, and the
 * logo is a settings string — `safeBizLogo` checks only that it STARTS with
 * `data:image/`, so `data:image/png" onerror="…` passed it and closed the
 * attribute. A real data URL has none of these characters, so a good logo
 * comes out byte for byte.
 */
function attr(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function hoursForPrint(hours) {
  const n = Number(hours);
  if (!isFinite(n)) return String(hours);
  return String(Math.round(n * 10) / 10);
}

/**
 * The money lines under an invoice's table, as one rule both apps print.
 *
 * `order.price` already bundles rush, shipping and the extras
 * (`finalPrice = goods + rush + shipping + extras`), and the summary prints
 * Rush and Shipping as rows of their own under "Subtotal". So the Subtotal row
 * is the ITEMS — the price less rush and shipping, shown before the discount
 * when there is one — or the rows do not add up to the total under them. The
 * Mac printed the whole price there: a 280 job of 225 goods, 25 rush and 30
 * shipping read Subtotal 280, Rush 25, Shipping 30, Total 280.
 *
 *   itemsSubtotal − discount + rush + shipping = price
 *
 * in the price's own terms — tax-inclusive for an inclusive shop, pre-tax for
 * an exclusive one, whose `total` is the price plus `taxTotal` on a line of
 * its own (`addsTax`).
 *
 * @param {object} order
 * @param {object} profile from `KhaytTax.profileFromSettings`
 */
/**
 * Thousands separators in the first run of digits of a money text: "1150.00 SAR" -> "1,150.00 SAR",
 * "-12345" -> "-12,345", "0.5" unchanged. Idempotent ("1,150.00" stays), and anything that is not a
 * string or number comes back as it was (an empty figure stays empty). The printed documents use it
 * (invoiceHtml, lib/shop-documents.js statements); lib/currencies.js formatMoney stays plain, as do the
 * ZATCA QR, the CSV and number boxes. Held by test/fixtures/invoice-paid-rows-vectors.json (grouping).
 */
function groupDigits(text) {
  if (typeof text !== 'string' && typeof text !== 'number') return text;
  return String(text).replace(/\d+/, (d) => d.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
}

/**
 * WHAT IS PAID AND WHAT IS STILL DUE, under the invoice's Total (UI review Dec 13, item A). The printed
 * invoice ended on "Total due" even when the job was paid, beside a PAID stamp, so a paid invoice read as a
 * bill. It now ends Total, (Credit notes), Paid, Balance due, and Balance due is 0.00 once it is paid.
 *
 * `profile`: the tax the invoice is drawn in (`KhaytTax.profileFromSettings` of its issued settings).
 * `ctx`: `{ settings, clients, orders }`, the book, so a payment carried in from a voided invoice counts.
 * Returns null where the rows do not belong: a quote, and an invoice VOIDED or CREDITED in full (its stamp
 * and banner say what happened; it no longer asks for money).
 *
 *   total     the invoice total, as printed (`invoiceSummary`)
 *   credited  credit notes against it, at what is due (lib/order-money.js orderCreditedDueRaw)
 *   due       what is still owed (lib/order-money.js orderOwedRaw): the app's one rule for it
 *   paid      total - credited - due, so the printed rows always add up: money received (paid, gift
 *             cards, carried in) on every exact job, never more than the bill
 *
 * All to the cent, as the Total above them (lib/tax.js works in cents). No rows either for a cancelled job, a
 * job the owed rule does not count (non-business, a split parent), or where Paid would read more than half a
 * unit above the money received (paid + gift card + carried in). test/fixtures/invoice-paid-rows-vectors.json holds the Mac to it.
 */
function invoicePaidRows(order, profile, ctx) {
  const o = order;
  if (!o || typeof o !== 'object' || o.status === 'quote' || o.status === 'cancelled' || o.voidedAt || o.creditedAt) return null;
  const M = (typeof globalThis !== 'undefined') ? globalThis.KhaytOrderMoney : undefined;
  if (!M || typeof M.orderOwedRaw !== 'function') return null;
  // A job the owed rule does not count (a non-business job, a split parent: lib/order-money.js earns)
  // has nothing "due" by that rule, so a derived Paid would read the whole bill as paid (#3301 re-check).
  // It keeps "Total due", as on main.
  if (typeof M.owesAtAll === 'function' && !M.owesAtAll(o)) return null;
  const c = ctx || {};
  const book = { settings: c.settings || {}, clients: Array.isArray(c.clients) ? c.clients : [], orders: Array.isArray(c.orders) ? c.orders : [] };
  // Every row to the cent, the precision the invoice's Total already has (lib/tax.js computeTax works
  // in cents for every currency, KWD included), so the rows add up against the Total they sit under.
  const rd = (n) => Math.round(((+n || 0) + Number.EPSILON) * 100) / 100;
  const total = rd(invoiceSummary(o, profile).total);
  const credited = rd(typeof M.orderCreditedDueRaw === 'function' ? M.orderCreditedDueRaw(o, book) : 0);
  const due = rd(M.orderOwedRaw(o, book));
  // Paid is what makes the ROUNDED rows add up (#3301 review): Total - Credit notes - Balance due. It is
  // paid + gift card + carried in on every exact job; a payment above the bill shows the bill, and a
  // remainder under half a unit (which the app does not ask for) shows as paid.
  const paid = rd(Math.max(0, total - credited - due));
  // Belt and braces (#3301 re-check): Paid is never printed more than half a unit above the money the job
  // actually received (paid + gift card + carried in). Where it would be, no rows: "Total due", as on main.
  const P = (typeof globalThis !== 'undefined') ? globalThis.KhaytOrderPayment : undefined;
  const carried = P && typeof P.carriedInOf === 'function' ? (+P.carriedInOf(o, book) || 0) : 0;
  const received = (+o.paidAmount || 0) + (+o.giftCardDiscount || 0) + carried;
  const Cur = (typeof globalThis !== 'undefined') ? globalThis.KhaytCurrencies : undefined;
  const code = (typeof M.orderCurrency === 'function' ? M.orderCurrency(o, book) : o.currency)
    || (book.settings && book.settings.currency) || '';
  let digits = Cur && typeof Cur.minorDigits === 'function' && code ? Cur.minorDigits(code) : 2;
  if (!Number.isInteger(digits) || digits < 0) digits = 2;
  // The slack: half a unit (what the owed rule forgives: JPY 999.6 received prints Paid 1000) plus the half
  // cent each of Total, Credit notes and Balance due is rounded by (KWD 5.123 received prints Paid 5.13).
  if (paid > received + 0.5 / Math.pow(10, digits) + 0.015 + 1e-9) return null;
  return { total, credited, paid, due };
}

/**
 * WHAT THE PAYMENT QR ASKS FOR (Dev Hub for Turki, Dec 21): the text of the amount a bank app is handed,
 * or null for no QR. It asked for the job's PRICE, so on a shop that adds tax on top a customer was asked
 * for less than the bill (100 + 15% asked 100.00), and for the whole price on an invoice already part
 * paid. Now:
 *   - an invoice: what is still owed (lib/order-money.js orderOwedRaw, the app's one rule for it: paid,
 *     gift cards, carried-in money and credit notes taken off);
 *   - a proforma: its total, never more than is owed; a milestone: its part (in the invoice's stamped
 *     tax once issued), never more than is owed;
 *   - a quote: its total less what it has taken (a deposit, a gift card);
 *   - a job the owed rule does not count (a non-business job, a split parent): the document's total.
 * Nothing owed, or cancelled, voided or credited, on any paper: null (no QR is printed).
 * Written to the places of the job's own currency (KWD 1.234, JPY 1500), never more.
 * `opts`: { settings, clients, orders, profile (the paper's tax profile), proforma, milestone }.
 */
function payQrAmount(order, opts) {
  const src = order && typeof order === 'object' ? order : null;
  if (!src) return null;
  // Nothing is asked of a job that is off (Fable on #3510, HIGH 1 and 2): cancelled, voided or credited,
  // on any paper, a proforma and a milestone's too.
  if (src.status === 'cancelled' || src.voidedAt || src.creditedAt) return null;
  // A negative paidAmount is no money owed to the shop on top of the bill (LOW).
  const o = (Number(src.paidAmount) < 0) ? Object.assign({}, src, { paidAmount: 0 }) : src;
  const x = opts || {};
  const book = { settings: x.settings || {}, clients: Array.isArray(x.clients) ? x.clients : [], orders: Array.isArray(x.orders) ? x.orders : [] };
  const T = taxApi();
  const M = (typeof globalThis !== 'undefined') ? globalThis.KhaytOrderMoney : undefined;
  const Cur = (typeof globalThis !== 'undefined') ? globalThis.KhaytCurrencies : undefined;
  const code = M && typeof M.orderCurrency === 'function' ? M.orderCurrency(o, book) : (o.currency || book.settings.currency || '');
  let d = Cur && typeof Cur.minorDigits === 'function' && code ? Cur.minorDigits(code) : 2;
  if (!Number.isInteger(d) || d < 0 || d > 3) d = 2;
  // An issued job's milestone is worked in the tax its invoice was issued in (MED): the stamp, never today's.
  const stamped = T && typeof T.issuedProfile === 'function' ? T.issuedProfile(o.invoiceTax) : null;
  const profile = (x.milestone && stamped) || x.profile
    || (T && typeof T.profileFromSettings === 'function' ? T.profileFromSettings(book.settings) : { rates: [] });
  // Tax on top only when there is some to add (MED): no rates, or tax inside the price, is the amount
  // itself, never rounded to the cent (KWD 10.345 stays 10.345). Tax on top at three places comes with tax-places.
  const adds = profile && profile.mode !== 'inclusive' && Array.isArray(profile.rates) && profile.rates.some((r) => r && +r.percent > 0);
  const totalOf = (amount) => (adds && T && typeof T.computeTax === 'function' ? T.computeTax(+amount || 0, profile).total : (+amount || 0));
  const owedRule = M && typeof M.owesAtAll === 'function' && typeof M.orderOwedRaw === 'function';
  // What is still owed, by the app's one rule; null where that rule does not count the job.
  const owed = owedRule && M.owesAtAll(o) ? M.orderOwedRaw(o, book) : null;
  let amount;
  if (x.milestone) {
    // Its part, never more than is left (HIGH 2).
    amount = totalOf(x.milestone.amount);
    if (owed != null) amount = Math.min(amount, owed);
  } else if (o.status === 'quote') {
    // A quote (LOW, our call): its total less what it has already taken (a deposit, a gift card), so a
    // customer who paid a deposit is asked for the rest, and one who paid it all for nothing.
    const total = totalOf(o.price);
    amount = total - Math.max(0, Number(o.paidAmount) || 0) - Math.max(0, Number(o.giftCardDiscount) || 0);
  } else if (owed != null) {
    // An invoice asks what is owed; a proforma its total, never more than is owed (HIGH 1).
    amount = x.proforma ? Math.min(totalOf(o.price), owed) : owed;
  } else {
    // The owed rule does not count it (a non-business job, a split parent): the document's total.
    amount = totalOf(o.price);
  }
  amount = Number(amount);
  if (!Number.isFinite(amount) || amount >= 1e15) return null;
  const unit = Math.pow(10, d);
  const rounded = Math.round((amount + Number.EPSILON) * unit) / unit;
  return rounded > 0 ? rounded.toFixed(d) : null;
}

function invoiceSummary(order, profile) {
  const o = order || {};
  const r2 = (n) => Math.round(((+n || 0) + Number.EPSILON) * 100) / 100;
  const price = +o.price || 0;
  const T = (typeof globalThis !== 'undefined') ? globalThis.KhaytTax : undefined;
  const p = profile || {};
  const tax = (T && typeof T.computeTax === 'function')
    ? T.computeTax(price, p)
    : { subtotal: r2(price), taxTotal: 0, total: r2(price) };
  const shipping = +o.shippingCost || 0;
  const rush = +o.rushFeeAmount || 0;
  const discount = (+o.discountPct || 0) > 0
    ? Math.max(0, (+o.priceBeforeDiscount || 0) * (+o.discountPct || 0) / 100)
    : 0;
  const rates = Array.isArray(p.rates) ? p.rates.filter((r) => r && +r.percent > 0) : [];
  return {
    itemsSubtotal: r2(price - shipping - rush + discount),
    discount: r2(discount),
    rush: r2(rush),
    shipping: r2(shipping),
    subtotal: tax.subtotal,
    taxTotal: tax.taxTotal,
    total: tax.total,
    addsTax: p.mode === 'exclusive' && rates.length > 0,
  };
}

function invoiceHtml(order, ctx) {
  const {
    qrSvg, qrProblem = null, payQrSvg = '', total: totalText, vatAmount: vatAmountText, subtotal,
    subtotalShown: subtotalShownText, vatRate, shipping = 0,
    // The shop, and the ways it says things. Every one of these was a renderer
    // global; naming them is what lets a second app produce the same document.
    settings = {}, clients = [], CURRENCIES = {}, i18n = { current: 'en' },
    t = (k) => k,
    escapeHtml = (s) => String(s == null ? '' : s),
    fmtMoney: fmtMoneyPlain = (n) => String(n),
    // Defaulted to the shared formatter, for the same reason as the contact
    // line below: a host that forgets it prints an ISO timestamp on a document
    // a customer reads.
    formatPrintDate = (d) => printDate(d, localeTagFor(i18n && i18n.current)),
    shopField = () => '', safeBizLogo = () => '', safeCssColor = (v, f) => f,
    // Defaulted to the real thing, not to nothing. A host that forgets to pass
    // it gets an invoice with the customer's contact line missing and no sign
    // that anything is absent — which is how the Mac app printed six invoices
    // with a blank under the bill-to name.
    // THE CUSTOMER'S LOYALTY TIER, AS A RECORD.
    //
    // This was the one ingredient in this file that was never named. Every
    // other former renderer global is in this list; `getClientTier` was left
    // as a free variable, so it resolved to the renderer's global in Electron
    // and threw `ReferenceError: Can't find variable: getClientTier` in
    // JavaScriptCore — which meant the native Mac app could not build an
    // invoice AT ALL for any job with a customer, once loyalty was switched
    // on. The sheet said "This job's invoice could not be built" and no test
    // caught it, because no invoice test has ever enabled loyalty.
    //
    // Null is the honest default: the tier is the HOST's to look up, it needs
    // the whole print log to work out, and a document that quietly invented
    // one would be worse than one that prints no badge.
    clientTier = null,
    renderClientSub = (c) => contactLine(c, escapeHtml), BRAND_MARK_SVG = `<svg viewBox="300 110 424 760" xmlns="http://www.w3.org/2000/svg" fill="currentColor" aria-hidden="true"><rect x="497" y="130" width="30" height="60" rx="12"/><rect x="420" y="176" width="184" height="118" rx="26"/><rect x="452" y="294" width="120" height="22" rx="8"/><path d="M466 316H558L528 362H496Z"/><circle cx="512" cy="396" r="30"/><path d="M368 512C350 480 380 452 424 458C520 472 612 464 688 460C560 488 362 566 354 694C346 816 470 860 690 810" fill="none" stroke="currentColor" stroke-width="64" stroke-linecap="round"/></svg>`,
    // The book (`printLog` on the desktop), for the Paid / Balance due rows: a payment carried in from a
    // voided invoice counts as paid (invoicePaidRows). Without it those rows leave carries out.
    orders = [],
    orderCurrency = null, clientCurrency = () => '',
    payStatus = (o) => o.paymentStatus || 'unpaid',
    hijriDate = () => '', toArabicNumerals = (s) => String(s),
    // A PROFORMA: the job's paper as a request for payment, before the work is
    // invoiced. It is not a tax invoice, so it carries no ZATCA QR and no
    // invoice number — printing one must never use up a number or mark the
    // tax point (VAT is due on issued invoices). It prints the job's id,
    // the proforma title, and a watermark saying so.
    proforma = false,
    // ONE PART OF A JOB, asked for on its own: `{ label, percentage, amount,
    // total }`. Only meaningful with `proforma` — a milestone is a request for
    // part of the money, never a tax invoice, so the job's single real invoice
    // is untouched. With it the table is ONE line (the label and "N% of
    // total") priced at `amount`, shipping/rush/extras/discount are left off,
    // and the tax breakdown is worked out on `amount` by the same engine as
    // the whole job. Without it the document is byte for byte what it was.
    milestone = null,
  } = ctx || {};
  // PAPER MONEY IS GROUPED (UI review Dec 13, item A): 1,150.00, not 1150.00, on every figure the invoice
  // prints, from whichever host draws it (the desktop and the Mac engine pass a plain formatter). Grouping
  // is idempotent, so a host that already groups is unchanged. The ZATCA QR, the CSV and number boxes do
  // not come through here and stay plain.
  const fmtMoney = (n) => groupDigits(fmtMoneyPlain(n));
  const total = groupDigits(totalText);
  const vatAmount = groupDigits(vatAmountText);
  const subtotalShown = groupDigits(subtotalShownText);
  const ms = (proforma && milestone && typeof milestone === 'object') ? milestone : null;
  // THE DAY THE INVOICE WAS ISSUED (`KhaytPaymentTerms.invoiceDate`), the one
  // day the VAT summary, the accountant's CSV and the due date below all use.
  // An accepted quote is invoiced on its acceptance; its `date` is still the
  // quote's, and printing that put a 2 Oct invoice on paper as 28 Sep. When
  // the day is the job's own, `date` is printed exactly as before.
  const PTerms = (typeof global.KhaytPaymentTerms !== 'undefined')
    ? global.KhaytPaymentTerms
    : (function () { try { return require('./payment-terms.js'); } catch (e) { return null; } })();
  // The PRINTED day (paperDate): a phone job numbered late prints the day it was numbered (issueDate);
  // its tax period is not moved by it (lib/payment-terms.js).
  const issuedDay = (PTerms && typeof PTerms.paperDate === 'function') ? PTerms.paperDate(order)
    : ((PTerms && typeof PTerms.invoiceDate === 'function') ? PTerms.invoiceDate(order) : '');
  const lateNumber = !!issuedDay && typeof order.issueDate === 'string' && issuedDay === order.issueDate.slice(0, 10)
    && typeof order.issuedAt === 'string' && !isNaN(new Date(order.issuedAt).getTime());
  const issuedMoved = !!issuedDay && issuedDay !== String(order.date || '').slice(0, 10);
  const issuedOn = issuedMoved ? issuedDay : order.date;
  const issuedDate = formatPrintDate(issuedOn);
  // The time beside it is the same moment's: the acceptance's own time when it
  // was stamped as an instant on that day, none when it was a bare day — the
  // quote's creation time under the acceptance's date would be a moment that
  // never happened.
  const acceptedStamp = String(order.quoteAcceptedAt || order.clientApprovedAt || '');
  const acceptedAt = /^\d{4}-\d{2}-\d{2}T/.test(acceptedStamp) ? new Date(acceptedStamp) : null;
  const issuedTime = lateNumber && issuedMoved ? new Date(order.issuedAt).toTimeString().slice(0, 5) : !issuedMoved
    ? (order.timestamp ? new Date(order.timestamp).toTimeString().slice(0, 5) : '')
    : (acceptedStamp
      ? ((acceptedAt && !isNaN(acceptedAt.getTime())) ? acceptedAt.toTimeString().slice(0, 5) : '')
      : (order.timestamp ? new Date(order.timestamp).toTimeString().slice(0, 5) : ''));
  // Feature 1: use the order's currency (per-order override, else client, else base)
  const invCurrencyCode = (typeof orderCurrency === 'function') ? orderCurrency(order) : clientCurrency(order.clientId);
  const invCurObj = CURRENCIES[invCurrencyCode] || CURRENCIES[settings.currency] || CURRENCIES.SAR;
  // The drawn mark for SAR; the plain symbol for everything else. Named
  // `…Html` because it is markup now and must never be escaped again at a call
  // site, nor used anywhere a plain string is wanted.
  const invCurrSym = currencyMarkHtml(invCurrencyCode || settings.currency || 'SAR',
                                      invCurObj.symbol, escapeHtml);
  /**
   * One written amount: the figure, a space, the currency, each keeping its own direction, so an Arabic
   * invoice doesn't read "$ 35.00" on a line and "35.00$" on its total. The riyal's drawn sign keeps the
   * markup it had (`open` and `close` are what stood around it); invoice.css spaces it. `sym` is markup already (currencyMarkHtml).
   */
  const amountIn = (code, sym, figure, open = ' ', close = '') => (String(code).toUpperCase() === 'SAR'
    ? `${isAr && String(figure).startsWith('−') ? `<bdi dir="ltr">${figure}</bdi>` : figure}${open}${sym}${close}`
    : `<bdi dir="ltr">${figure}</bdi>\u00a0<bdi class="cur">${sym}</bdi>`);
  const amount = (figure, open, close) => amountIn(invCurrencyCode || settings.currency || 'SAR', invCurrSym, figure, open, close);

  // Direction follows the current app language, and the primary label (larger,
  // bolder) matches it.
  //
  // Whether there is a SECOND label under it is a decision, not a constant. It
  // used to be unconditional, which meant the hardcoded Arabic half printed on
  // documents in all nine languages — a shop in the US sent customers quotes
  // captioned عرض سعر. lib/invoice-language.js owns the rule, including the part
  // that cannot be overridden: ZATCA Phase 1 requires Arabic on a Saudi tax
  // invoice, so bilingual stays forced there whatever the setting says.
  const isAr = i18n.current === 'ar';
  const docLang = KhaytInvoiceLanguage.resolveDocumentLanguage({
    mode: settings.invoiceBilingual,
    lang: i18n.current,
    secondary: settings.invoiceSecondLang,
    enableZatca: settings.enableZatca,
  });
  // `bi` gates every second-language element below: the hardcoded label halves
  // AND the shop's own secondary name/address/terms. Both answer the same
  // question — "is this a two-language document?" — and gating only the labels
  // would leave an English quote carrying an Arabic address.
  const bi = docLang.bilingual;
  // The shop's OWN second-language content — its name, address, tagline, terms
  // and footer — exists only as an English/Arabic pair in settings. There is no
  // bizFr. So a document whose second language is French can carry French
  // LABELS, which come from the locale files, but has no French shop name to
  // put beside them; printing the Arabic one there would pair French headings
  // with an Arabic address, which is how this looked before the gate existed.
  // Show that block only when the second language is the one those fields hold.
  const biContent = bi
    && docLang.secondary === KhaytInvoiceLanguage.defaultSecondaryFor(i18n.current);
  const dir = isAr ? 'rtl' : 'ltr';
  // Numeral formatting helper — only converts when in Arabic mode with the toggle on
  const num = (v) => (isAr && settings.useArabicNumerals) ? toArabicNumerals(v) : String(v);
  const isPaid = (payStatus(order) === 'paid');

  // Label pairs — (primary, secondary). Primary = working language.
  const isQuoteDoc = order.status === 'quote';
  // The number under "No." — see `documentNumber`. A proforma names the job,
  // never the invoice number a job may already have been given.
  const docNumber = proforma ? String(order.id == null ? '' : order.id) : documentNumber(order, settings);
  // Every printed label, as [primary, secondary].
  //
  // These used to be hardcoded English/Arabic literal pairs, which is why the
  // second language could only ever BE Arabic. They now come out of the locale
  // files like the rest of the app: the primary through t(), the secondary
  // through tIn() against whichever language the shop picked. That is the whole
  // reason for the doc.* vocabulary — a label the second language cannot be
  // looked up in is a label that language cannot print.
  const L2 = (key, vars) => [t(key, vars), bi ? i18n.tIn(docLang.secondary, key, vars) : ""];
  // What the invoice is called: by the type its ZATCA XML reports (invoiceTitleKeyOf).
  const invoiceTitleKey = invoiceTitleKeyOf(order, settings);
  const rate = vatRate || 15;
  // A shop that adds tax on top prints it as a line ADDED to the subtotal, not
  // "(incl.)": the total is price + tax there (`invoiceSummary().addsTax`), and
  // "included" told the customer the opposite of the arithmetic beside it.
  const Tx = global.KhaytTax;
  const taxAdded = !!(Tx && typeof Tx.profileFromSettings === 'function'
    && invoiceSummary(order, Tx.profileFromSettings(settings || {})).addsTax);
  const L = {
    invoice:    L2(proforma ? "inv.proforma_title" : isQuoteDoc ? "doc.quotation" : invoiceTitleKey),
    no:         L2("doc.no"),
    date:       L2("doc.date"),
    time:       L2("doc.time"),
    billTo:     L2("doc.bill_to"),
    description:L2("doc.description"),
    qty:        L2("doc.qty"),
    amount:     L2("doc.amount"),
    subtotal:   L2("doc.subtotal"),
    vat:        L2("doc.vat", { rate }),     // the shop's own word below (taxWordsOf)
    totalDue:   L2("doc.total_due"),
    total:      L2("doc.total"),
    paid:       L2("doc.paid"),
    balanceDue: L2("doc.balance_due"),
    creditNotes:L2("doc.credit_notes"),
    qrLabel:    L2("doc.qr_label"),
    // A sentence, not a label — it is set once in the working language and has
    // no second-language twin on the page.
    legal:      zatcaPaper(order, settings)
                  ? (isAr ? "فاتورة متوافقة مع المرحلة الأولى من هيئة الزكاة والضريبة والجمارك"
                           : "ZATCA Phase 1 compliant invoice with TLV-encoded QR code.")
                  : (isAr ? `صادرة بواسطة Khayt · ${t("inv.generated_by") || "Professional Invoice"}`
                           : `Generated by Khayt · ${t("inv.generated_by") || "Professional Invoice"}`),
  };

  const taxWords = taxWordsOf(order, settings);
  // The tax row's label as HTML: today's words escaped, or the shop's label isolated (ownTaxLineHtml).
  const vatLabelHtml = taxWords ? ownTaxLineHtml(taxWords, L.vat[0], rate, escapeHtml) : escapeHtml(L.vat[0]);
  const regWord = taxWords ? (taxWords.registration || 'VAT') : 'VAT';

  // Pretty label: primary on top, smaller secondary underneath — or just the
  // primary on a single-language document.
  const pair = (k) => {
    const [p, s] = L[k];
    if (!bi) return escapeHtml(p);
    return `${escapeHtml(p)} <span class="sub${isAr ? ' ltr' : ' rtl'}">${escapeHtml(s)}</span>`;
  };
  /**
   * The secondary half of a label strip — empty on a single-language document.
   * Takes a locale KEY, not a literal: the second language is the shop's choice,
   * so the text has to be looked up rather than written inline.
   */
  const sub = (key) => (bi
    ? `<span class="sub ${isAr ? 'ltr' : 'ar'}">${escapeHtml(i18n.tIn(docLang.secondary, key))}</span>`
    : '');

  /* Bill-to: the CUSTOMER, and this used to be the job.
   *
   * The comment here said "real client name" and the code read `order.project`,
   * which is the free-text field the order editor labels "Description" and the
   * print log labels "Project / Client". So a job linked to a customer printed
   * BILLED TO: Turbine bracket, with that customer's phone and email underneath
   * — their contact details under somebody else's name, on a tax document.
   *
   * The fallback chain keeps every invoice that was already right, right:
   *
   *   1. the linked client's name, read through the content-language rule, so a
   *      shop writing Arabic bills in Arabic rather than in the stale English
   *      left over from setup. Same rule as `localName` in the renderer.
   *   2. `order.project`, which is what a shop that types its customer's name
   *      into that dual-purpose field has always relied on, and is unchanged
   *      for every order with no `clientId` at all.
   *   3. the walk-in label.
   *
   * Nine of the ten invoice fixtures did not move by a single byte.
   */
  const linkedClient = order.clientId ? clients.find(c => c.id === order.clientId) : null;
  const clientName = (linkedClient && typeof KhaytContentLanguages !== 'undefined')
    ? (KhaytContentLanguages.read(linkedClient, 'name', i18n.current, settings) || '').trim()
    : ((linkedClient && linkedClient.name) || '').trim();
  // PAYMENT TERMS (lib/payment-terms.js): a customer on net-30 is handed an
  // invoice that says so, and the day it falls due — counted from the date
  // printed above it, so the two can never disagree on the paper. Nothing is
  // printed for due-on-receipt (the default), nor on a quote, which is not
  // yet an invoice; every existing document stays byte for byte as it was.
  const PT = (typeof global.KhaytPaymentTerms !== 'undefined')
    ? global.KhaytPaymentTerms
    : (function () { try { return require('./payment-terms.js'); } catch (e) { return null; } })();
  const termsDays = (PT && !isQuoteDoc) ? PT.termsDays(linkedClient) : 0;
  const dueOn = termsDays > 0 ? PT.dueDate(order, linkedClient) : '';
  const project = (order.project || '').trim();
  const billToName = clientName || project || t('inv.walk_in');
  const billToSub  = billToName === t('inv.walk_in')
    ? `<div class="name-sub">${t("doc.no_specific_client")}</div>`
    // The buyer's numbers as stamped when the invoice was issued; an invoice issued before the
    // stamp existed reads the customer's record as it always did.
    : (linkedClient ? renderClientSub(linkedClient)
        + buyerIdLine(order.invoiceBuyer && typeof order.invoiceBuyer === 'object' ? order.invoiceBuyer : buyerPartyOf(linkedClient, settings), escapeHtml, regWord) : '');
  // The job's own name, when the bill-to is now the customer rather than it.
  // Dropping it would take the one line saying WHAT was made off a document
  // whose line items are individual parts.
  const projectRef = (clientName && project && project !== clientName) ? project : '';

  // Lines
  const orderExtraLines = ms ? [] : (order.extraLines || []);
  const orderExtraTotal = orderExtraLines.reduce((s, l) => s + (+l.amount || 0), 0);
  const lines = (order.parts && order.parts.length > 0)
    ? order.parts
    : [{ name: t('inv.services_default'), material: shownMaterial(order.material), printTime: order.printTime, baseCost: order.price }];
  // Pool for parts = total price minus shipping minus extra lines (fixed fees)
  // PLUS the discount: the rows are at LIST price, as the Subtotal under them
  // is (`invoiceSummary`), and the Discount row then takes it off. Shared out
  // after the discount, the rows summed to less than the Subtotal printed
  // beneath them on every discounted job. The total, the tax and the QR are
  // all read from the price and do not move.
  const listDiscount = (+order.discountPct || 0) > 0
    ? Math.max(0, (+order.priceBeforeDiscount || 0) * (+order.discountPct || 0) / 100)
    : 0;
  const partsPool = +order.price - (+order.shippingCost || 0) - orderExtraTotal - (+order.rushFeeAmount || 0)
    + listDiscount;
  // A part the customer agreed a price for is billed at THAT figure — it is
  // the one line on the document they can check against what they were told.
  // The rest of the pool is shared among the other parts by cost, as it
  // always was; with no agreed part these two sums are the old ones exactly.
  const isAgreed = (p) => p.agreedPrice !== undefined && p.agreedPrice !== null && p.agreedPrice !== ''
    && Number.isFinite(+p.agreedPrice) && +p.agreedPrice >= 0;
  const agreedLine = (p) => +p.agreedPrice * Math.max(1, +p.qty || 1);
  const costedLines = lines.filter(p => !isAgreed(p));
  const totalBase = costedLines.reduce((s, p) => s + (+p.baseCost || 0), 0);
  const costedPool = partsPool - lines.reduce((s, p) => s + (isAgreed(p) ? agreedLine(p) : 0), 0);
  const msAmount = ms ? (+ms.amount || 0) : 0;
  const msTax = (() => {
    // The same engine, the same profile, applied to the milestone's amount —
    // which is in the job's tax mode, inclusive or exclusive, like its price.
    const T = global.KhaytTax;
    if (T && typeof T.computeTax === 'function' && typeof T.profileFromSettings === 'function') {
      return T.computeTax(msAmount, T.profileFromSettings(settings || {}));
    }
    return { subtotal: msAmount, taxTotal: 0, total: msAmount };
  })();
  const msMeta = ms ? num(t("doc.milestone_of", {
    pct: String(+ms.percentage || 0),
    total: `${fmtMoney(+ms.total || 0)} ${invCurrencyCode || settings.currency || ''}`.trim(),
  })) : '';
  const linesHtml = ms ? `
      <tr>
        <td>
          <div class="desc-en">${escapeHtml(ms.label || '')}</div>
          <div class="meta">${escapeHtml(msMeta)}</div>
        </td>
        <td class="center">${num('1')}</td>
        <td class="amount">${amount(fmtMoney(msAmount), ' <span style="color:var(--ink-mute); font-weight:500;">', '</span>')}</td>
      </tr>` : lines.map(p => {
    const share = isAgreed(p) ? agreedLine(p)
      : totalBase > 0 ? (p.baseCost / totalBase) * costedPool : costedPool / costedLines.length;
    const meta = [
      shownMaterial(p.material),
      p.printTime ? `${hoursForPrint(p.printTime)} hrs` : '',
      p.printWeight ? `${Math.round(p.printWeight)} g` : '',
      p.layerHeight ? `${p.layerHeight}mm` : '',
      p.infill ? `${p.infill}% infill` : '',
      p.profile || ''
    ].filter(Boolean).map((bit) => isolate(bit, escapeHtml)).join(' · ');   // already escaped, part by part
    return `
      <tr>
        <td>
          <div class="desc-en">${escapeHtml(p.name)}</div>
          ${meta ? `<div class="meta">${meta}</div>` : ''}
        </td>
        <td class="center">${num(String(p.qty || 1))}</td>
        <td class="amount">${amount(fmtMoney(share), ' <span style="color:var(--ink-mute); font-weight:500;">', '</span>')}</td>
      </tr>`;
  }).join('');
  // Extra charge lines
  const extraLinesHtml = orderExtraLines.map(l => `
      <tr>
        <td><div class="desc-en">${escapeHtml(l.label || t('calc.extra_label_ph'))}${
          // A percentage fee says so on the invoice. The money is the frozen
          // `amount` written when the order was logged — an invoice reports what
          // was charged, it does not recompute a percentage months later.
          (+l.pct > 0) ? ` <span style="color:var(--ink-mute);">(${escapeHtml(String(l.pct))}%)</span>` : ''
        }</div></td>
        <td class="center">1</td>
        <td class="amount">${amount(fmtMoney(+l.amount || 0), ' <span style="color:var(--ink-mute); font-weight:500;">', '</span>')}</td>
      </tr>`).join('');

  // Compact contact line in the header. Each datum isolated — see `isolate`:
  // every one of these is Latin text with no direction of its own, and in the
  // Arabic document they came out back to front.
  const contactBits = [
    settings.phone, settings.email,
    settings.cr ? `CR ${settings.cr}` : '',
    settings.vat ? `${regWord} ${settings.vat}` : ''
  ].filter(Boolean).map((bit) => isolate(bit, escapeHtml)).join(' · ');

  /* The shop's own text, in the document's languages.
   *
   * This picked between an Arabic field and an English one and nothing else, so
   * a shop writing Turkish printed an invoice with a BLANK business name — the
   * labels were translated by resolveDocumentLanguage and the shop's own name
   * was not. The document already knows which two languages it is in; these now
   * ask for those.
   */
  const _p = docLang.lang;
  const _s = docLang.secondary;
  /* The second-language line, or nothing when it says what the first does.
   *
   * `shopField` falls back across languages: a shop that filled in only its
   * Arabic name gets that name as the English "primary" too. The secondary
   * line read the Arabic field directly, so the same name printed twice, one
   * under the other — and the same for the tagline, the address, the terms
   * and the footer. A line that repeats the one above it is not a translation. */
  const secondaryOf = (base, primary) => {
    if (!bi) return '';
    const text = settings[KhaytContentLanguages.fieldKey(base, _s)] || '';
    return String(text).trim() && String(text).trim() === String(primary || '').trim() ? '' : text;
  };
  const bizPrimary    = shopField('biz', _p);
  const bizSecondary  = secondaryOf('biz', bizPrimary);
  const addrPrimary   = shopField('addr', _p);
  const addrSecondary = secondaryOf('addr', addrPrimary);

  const taglinePrimary   = shopField('tagline', _p);
  const taglineSecondary = secondaryOf('tagline', taglinePrimary);

  // Brand color: amber for quotes, user-chosen (or default) for invoices
  const invBrand     = isQuoteDoc ? '#92400e' : (safeCssColor(settings.invAccentColor, '#5E2E14'));
  const invAccent    = isQuoteDoc ? '#d97706' : (safeCssColor(settings.invAccentColor, '#B8723D'));
  const invHighlight = isQuoteDoc ? '#fef3c7' : '#fcefdc';

  // Terms / conditions section
  const termsPrimary   = shopField('invTerms', _p);
  const termsSecondary = secondaryOf('invTerms', termsPrimary);
  const footerPrimary   = shopField('footer', _p);
  const footerSecondary = secondaryOf('footer', footerPrimary);
  const termsSectionHtml = termsPrimary.trim() ? `
    <div class="inv-terms">
      <div class="label-strip">
        <span>${escapeHtml(t("doc.terms"))}</span>
        ${sub("doc.terms")}
      </div>
      <p class="inv-terms-body">${escapeHtml(termsPrimary)}</p>
      ${biContent && termsSecondary ? `<p class="inv-terms-body sec">${escapeHtml(termsSecondary)}</p>` : ''}
    </div>` : '';

  // Hijri date — a second rendering of the issue date for an Arabic-reading
  // audience, which is the same job every other secondary element does, so it
  // follows the same gate. (The original note here already called it "always
  // bilingual when toggle is on"; `bi` is now what "bilingual" means.)
  //
  // This is why the toggle alone was not enough: `useHijri` shipped defaulting
  // to true for every shop in the world, so an English quote for a US customer
  // carried a Hijri date nobody had asked for and few would recognise. The
  // default is fixed for new setups, but existing stores already have `true`
  // written into them — gating the row is what actually reaches those shops.
  const hijri = (bi && settings.useHijri) ? hijriDate(issuedOn, 'short') : '';

  // Bank / payment info section — only render if at least one bank field is set
  const hasBank = (settings.bankName || settings.iban || settings.accountHolder);
  const bankSectionHtml = hasBank ? `
    <div class="bank-section">
      <div class="label-strip">
        <span>${escapeHtml(t("doc.payment_info"))}</span>
        ${sub("doc.payment_info")}
      </div>
      <div class="bank-grid">
        ${settings.bankName ? `<span class="k">${escapeHtml(t('inv.bank'))}</span><span class="v">${escapeHtml(settings.bankName)}</span>` : ''}
        ${settings.accountHolder ? `<span class="k">${escapeHtml(t('inv.account'))}</span><span class="v">${escapeHtml(settings.accountHolder)}</span>` : ''}
        ${settings.iban ? `<span class="k">${escapeHtml(t('inv.iban'))}</span><span class="v" style="letter-spacing:0.05em;">${escapeHtml(settings.iban.replace(/(.{4})/g, '$1 ').trim())}</span>` : ''}
      </div>
      ${(settings.acceptedPayments && settings.acceptedPayments.length > 0) ? `
        <div class="accepted-strip">
          <span class="label">${escapeHtml(t('inv.accepted'))}</span>
          <span class="methods">
            ${settings.acceptedPayments.map(m => `<span class="pm-pill ${m}">${escapeHtml(t('pay.method.' + m))}</span>`).join('')}
          </span>
        </div>` : ''}
      ${payQrSvg ? `
        <div class="pay-qr-row">
          <div class="pay-qr-code">${payQrSvg}</div>
          <div class="pay-qr-label">
            <span>${escapeHtml(t("doc.scan_to_pay"))}</span>
            ${sub("doc.scan_to_pay")}
          </div>
        </div>` : ''}
    </div>` : '';

  // The one stamp the paper carries, by precedence VOID > CREDITED > PAID
  // (`invoiceStampOf`). A voided or fully credited invoice is no longer a
  // request for payment, and printing it like any other told the customer it
  // still was. It also gets a line at the head of the page saying what
  // happened and when, and the word across the page. The look is in
  // invoice.css (`.inv-stamp`, `.inv-reversal`), the same in all three copies.
  const stamp = proforma ? (isPaid ? { kind: 'paid' } : null) : invoiceStampOf(order, isPaid);
  const stampWord = stamp ? t(`doc.${stamp.kind}_stamp`) : '';
  const stampDay = stamp && stamp.at ? num(formatPrintDate(stamp.at)) : '';
  // PAID is the small corner stamp. A reversal is the word across the page
  // instead: a corner stamp as well sat on the invoice number of an Arabic
  // invoice, and said nothing the watermark did not.
  const paidStampHtml = !stamp ? ''
    : stamp.kind === 'paid'
      ? `<div class="inv-stamp paid" data-stamp="paid">${escapeHtml(stampWord)}</div>`
      : `<div class="inv-reversal-mark ${stamp.kind}" data-stamp="${stamp.kind}" aria-hidden="true"><span>${escapeHtml(stampWord)}</span></div>`;
  const reversalBanner = stamp && stamp.kind !== 'paid'
    ? `<div class="inv-reversal ${stamp.kind}" role="note"><strong>${escapeHtml(stampWord)}</strong> ${escapeHtml(t(`doc.${stamp.kind}_line`, { date: stampDay }))}${
        stamp.reason ? `<div class="inv-reversal-reason">${escapeHtml(t('doc.void_reason', { reason: stamp.reason }))}</div>` : ''}</div>`
    : '';

  // TOTAL, PAID, BALANCE DUE (UI review Dec 13, item A): on an invoice, not on a quote, a proforma or one
  // milestone's invoice (each of those still ends on "Total due"), and not once it is voided or credited.
  const paidRows = (!proforma && !ms)
    ? invoicePaidRows(order, Tx && typeof Tx.profileFromSettings === 'function' ? Tx.profileFromSettings(settings || {}) : {}, { settings, clients, orders })
    : null;
  // One money row, its label in both languages when the paper is bilingual (as the grand row always was).
  const moneyRow = (pairL, value, cls) => `<div class="${cls}">
            <span>
              <span class="label-en">${escapeHtml(pairL[0])}</span>
              ${bi ? `<span class="label-ar ${isAr ? 'ltr' : 'ar'}">${escapeHtml(pairL[1])}</span>` : ''}
            </span>
            <span class="v">${amount(value, '<span class="unit">', '</span>')}</span>
          </div>`;

  const invTmpl = ['classic', 'modern', 'minimal'].includes(settings.invTemplate) ? settings.invTemplate : 'classic';
  const html = `
    <div class="inv-wrap inv-tmpl-${invTmpl}">
    <div class="inv-top-bar" style="background:${invBrand};"></div>
    <div class="inv" dir="${dir}" lang="${i18n.current}" style="--brand:${invBrand}; --accent:${invAccent}; --highlight:${invHighlight};${proforma ? ' position:relative;' : ''}">${proforma ? `<div class="proforma-watermark" aria-hidden="true" style="position:absolute; inset:0; display:flex; align-items:center; justify-content:center; pointer-events:none; z-index:0; overflow:hidden;"><span style="transform:rotate(-30deg); font-size:64px; font-weight:800; letter-spacing:4px; color:rgba(0,0,0,0.07); white-space:nowrap;">${escapeHtml(L.invoice[0])}</span></div>` : ''}
      ${reversalBanner}${stamp && stamp.kind !== 'paid' ? paidStampHtml : ''}

      <div class="inv-header">
        <div class="biz">
          <div class="mark">${safeBizLogo() ? `<img src="${attr(safeBizLogo())}" style="max-height:80px; max-width:150px; object-fit:contain;" alt="logo">` : BRAND_MARK_SVG}</div>
          <div class="biz-name">
            <h1>${escapeHtml(bizPrimary || 'Khayt')}</h1>
            ${taglinePrimary ? `<div class="biz-tagline">${escapeHtml(taglinePrimary)}</div>` : ''}
            ${biContent && taglineSecondary ? `<div class="biz-tagline sec ${isAr ? 'ltr' : 'ar'}">${escapeHtml(taglineSecondary)}</div>` : ''}
            ${biContent && bizSecondary ? `<div class="biz-ar ${isAr ? 'ltr' : 'ar'}">${escapeHtml(bizSecondary)}</div>` : ''}
            <div class="biz-meta">
              ${addrPrimary ? `<p>${escapeHtml(addrPrimary)}</p>` : ''}
              ${biContent && addrSecondary ? `<p class="${isAr ? 'ltr' : 'ar-line ar'}">${escapeHtml(addrSecondary)}</p>` : ''}
              ${contactBits ? `<p>${contactBits}</p>` : ''}
            </div>
          </div>
        </div>

        <div class="doc">
          <div class="title">${escapeHtml(L.invoice[0])}</div>
          ${bi ? `<div class="title-ar ${isAr ? 'ltr' : 'ar'}">${escapeHtml(L.invoice[1])}</div>` : ''}
          <div class="meta">
            <div class="meta-row">
              <span class="k">${escapeHtml(L.no[0])}</span>
              <span class="v">${escapeHtml(num(docNumber))}</span>
            </div>
            <div class="meta-row">
              <span class="k">${escapeHtml(L.date[0])}</span>
              <span class="v">${escapeHtml(num(issuedDate))}</span>
            </div>${dueOn ? `
            <div class="meta-row">
              <span class="k">${escapeHtml(t("doc.payment_terms"))}</span>
              <span class="v">${escapeHtml(num(t("doc.net_days", { n: termsDays })))}</span>
            </div>
            <div class="meta-row">
              <span class="k">${escapeHtml(t("doc.due_date"))}</span>
              <span class="v">${escapeHtml(num(formatPrintDate(dueOn)))}</span>
            </div>` : ''}
            ${hijri ? `
            <div class="meta-row">
              <span class="k">${escapeHtml(t("doc.hijri"))}</span>
              <span class="v">${escapeHtml(num(hijri))}</span>
            </div>` : ''}
            ${issuedTime ? `
            <div class="meta-row">
              <span class="k">${escapeHtml(L.time[0])}</span>
              <span class="v">${escapeHtml(num(issuedTime))}</span>
            </div>` : ''}${projectRef ? `
            <div class="meta-row">
              <span class="k">${escapeHtml(t("doc.project"))}</span>
              <span class="v">${escapeHtml(projectRef)}</span>
            </div>` : ''}
            ${order.clientRef ? `
            <div class="meta-row">
              <span class="k">${escapeHtml(t("doc.client_ref"))}</span>
              <span class="v">${escapeHtml(order.clientRef)}</span>
            </div>` : ''}
          </div>${stamp && stamp.kind === 'paid' ? `
          ${paidStampHtml}` : ''}
        </div>
      </div>

      <div class="bill-to">
        <div class="label">
          <span>${escapeHtml(L.billTo[0])}</span>
          ${sub(L.billTo[1])}
        </div>
        <div>
          <div class="name">${escapeHtml(billToName)}${(() => {
            if (!order.clientId || !settings.loyaltyEnabled) return '';
            const tierObj = clientTier;
            if (!tierObj || !tierObj.name) return '';
            return ` <span style="display:inline-block;background:#D88A3D;color:#fff;font-size:9px;font-weight:700;padding:1px 5px;border-radius:3px;vertical-align:middle;margin-inline-start:4px;">${escapeHtml(tierObj.name)}</span>`;
          })()}</div>
          ${billToSub}
        </div>
      </div>

      <table class="lines">
        <thead>
          <tr>
            <th>${pair('description')}</th>
            <th style="text-align:center; width: 60px;">${pair('qty')}</th>
            <th class="th-amount" style="width: 150px;">${pair('amount')}</th>
          </tr>
        </thead>
        <tbody>${linesHtml}${extraLinesHtml}</tbody>
      </table>

      <div class="totals">
        ${zatcaPaper(order, settings) && !proforma ? `
        <div class="qr-box">
          <div class="qr-svg">${qrSvg || `<div style="font-size:11px;color:#b91c1c;padding:18px 8px;line-height:1.5;">
            <strong>${escapeHtml(t('inv.qr_not_compliant'))}</strong><br>${escapeHtml(qrProblem || t('inv.qr_failed'))}</div>`}</div>
          <div class="qr-label">
            <span>${escapeHtml(L.qrLabel[0])}</span>
            ${sub(L.qrLabel[1])}
          </div>
        </div>` : ''}
        <div class="summary">
          <div class="row">
            <span class="label-en">${escapeHtml(L.subtotal[0])}</span>
            <span class="v">${amount(ms ? fmtMoney(msAmount) : subtotalShown)}</span>
          </div>
          ${!ms && order.discountPct > 0 ? `
          <div class="row" style="color:#22c55e;">
            <span class="label-en">${escapeHtml(isAr ? `خصم (${order.discountPct}%)` : `Discount (${order.discountPct}%)`)}</span>
            <span class="v">${amount(`−${fmtMoney(Math.max(0, (+order.priceBeforeDiscount || 0) * (+order.discountPct || 0) / 100))}`)}</span>
          </div>` : ''}
          ${!ms && (+order.rushFeeAmount || 0) > 0 ? `
          <div class="row">
            <span class="label-en">${escapeHtml(t("doc.rush_fee"))}</span>
            <span class="v">${amount(fmtMoney(+order.rushFeeAmount))}</span>
          </div>` : ''}
          ${!ms && (+order.shippingCost || 0) > 0 ? `
          <div class="row">
            <span class="label-en">${escapeHtml(t("doc.shipping"))}</span>
            <span class="v">${amount(fmtMoney(+order.shippingCost))}</span>
          </div>` : ''}
          ${vatRate > 0 ? `
          <div class="row">
            <span class="label-en">${vatLabelHtml}${taxAdded ? '' : ` ${t("doc.incl")}`}</span>
            <span class="v">${amount(ms ? fmtMoney(msTax.taxTotal) : vatAmount)}</span>
          </div>` : ''}
          ${paidRows ? `
          ${moneyRow(L.total, total, 'row total')}
          ${paidRows.credited > 0 ? moneyRow(L.creditNotes, `−${fmtMoney(paidRows.credited)}`, 'row credited') : ''}
          ${moneyRow(L.paid, fmtMoney(paidRows.paid), 'row paid')}
          ${moneyRow(L.balanceDue, fmtMoney(paidRows.due), 'row grand balance-due')}` : `<div class="row grand">
            <span>
              <span class="label-en">${escapeHtml(L.totalDue[0])}</span>
              ${bi ? `<span class="label-ar ${isAr ? 'ltr' : 'ar'}">${escapeHtml(L.totalDue[1])}</span>` : ''}
            </span>
            <span class="v">${amount(ms ? fmtMoney(msTax.total) : total, '<span class="unit">', '</span>')}</span>
          </div>`}
          ${(() => {
            const orderCur = invCurrencyCode;
            const baseCur = settings.currency || 'SAR';
            // The rate the job was SAVED at (lib/order-new.js `fxRate`), not
            // today's from Settings: a reprint must state the same amount the
            // customer was first invoiced. A job with no stored rate has no
            // honest figure in the shop's currency, so the line is left out.
            const xrate = +order.fxRate || 0;
            if (orderCur && orderCur !== baseCur && xrate && xrate > 0) {
              const convertedAmt = fmtMoney((ms ? msAmount : (+order.price || 0)) * xrate);
              const baseSym = currencyMarkHtml(baseCur,
                                (CURRENCIES[baseCur] || CURRENCIES.SAR).symbol, escapeHtml);
              return `<div class="row" style="font-size:11px;border-top:1px dashed rgba(0,0,0,0.1);padding-top:4px;margin-top:4px;">
                <span class="label-en">${escapeHtml(t(taxAdded ? 'doc.total_in_before_tax' : 'doc.total_in', { cur: baseCur }))}</span>
                <span class="v">${amountIn(baseCur, baseSym, convertedAmt, '<span class="unit">', '</span>')}</span>
              </div>`;
            }
            return '';
          })()}
        </div>
      </div>

      ${bankSectionHtml}

      ${(!ms && order.instalments && order.instalments.length > 0) ? `
      <div class="inv-notes-section" style="margin-top:12px;">
        <div class="label-strip">
          <span>${escapeHtml(t("doc.payment_schedule"))}</span>
          ${sub("doc.payment_schedule")}
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:11.5px;margin-top:4px;">
          <thead><tr style="color:var(--ink-mute);text-align:left;">
            <th style="padding:3px 6px;">#</th>
            <th style="padding:3px 6px;">${escapeHtml(t("doc.due_date"))}</th>
            <th style="padding:3px 6px;text-align:right;">${escapeHtml(t("doc.amount"))}</th>
            <th style="padding:3px 6px;text-align:center;">${escapeHtml(t("doc.status"))}</th>
          </tr></thead>
          <tbody>
            ${(() => {
              // Paid or not is lib/payment-plan.js allocate, the plan's one rule: a row
              // covered by money already received reads paid, and a covered row whose
              // money was corrected away (stored paid, reopened) reads pending.
              const PP = typeof globalThis !== 'undefined' ? globalThis.KhaytPaymentPlan : undefined;
              const al = PP && PP.allocate ? PP.allocate(order, { settings, clients }).rows : null;   // the job's places (#3227 re-check)
              return order.instalments.filter(Boolean).map((ins, i) => ({ ins, i, paid: al ? al[i].state !== 'open' : !!ins.paid }));
            })().map(({ ins, i, paid }) => `
            <tr style="border-top:1px solid rgba(0,0,0,.06);">
              <td style="padding:3px 6px;">${i + 1}</td>
              <td style="padding:3px 6px;">${escapeHtml(ins.dueDate ? formatPrintDate(ins.dueDate) : '—')}</td>
              <td style="padding:3px 6px;text-align:right;">${amount(fmtMoney(+ins.amount || 0))}</td>
              <td style="padding:3px 6px;text-align:center;color:${paid ? 'var(--ink-success,#15803d)' : 'var(--ink-mute)'}">${paid ? (t("doc.paid_check")) : (t("doc.pending"))}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>` : ''}

      ${(order.invoiceNotes || '').trim() ? `
      <div class="inv-notes-section">
        <div class="label-strip">
          <span>${escapeHtml(t("doc.notes"))}</span>
          ${sub("doc.notes")}
        </div>
        <p class="inv-notes-body">${escapeHtml(order.invoiceNotes)}</p>
      </div>` : ''}

      ${termsSectionHtml}

      <div class="footer">
        <div class="thanks">${escapeHtml(footerPrimary || t('inv.thank_you'))}</div>
        ${biContent && footerSecondary ? `<div class="thanks-ar ${isAr ? 'ltr' : 'ar'}">${escapeHtml(footerSecondary)}</div>` : ''}
        <div class="legal">${escapeHtml(L.legal)}</div>
      </div>

    </div>
    </div>`;

  // The Arabic-numeral pass is the ONE thing a string cannot do: it rewrites
  // the text of elements after they are laid out. This says whether it is
  // needed and which elements it touches, and each app does it on its own DOM.
  return { html, arabicNumerals: !!(isAr && settings.useArabicNumerals),
           selector: NUMERAL_SELECTOR };
}
const api = { invoiceTaxOf, stampInvoiceTax, taxWordsOf, ownTaxLine, ownTaxLineHtml, releaseHeldStamps, issuedSettings, zatcaXmlFields, zatcaIssueTimestamp, invoiceHtml, invoiceSummary, invoicePaidRows, payQrAmount, groupDigits, contactLine, isolate, documentNumber, duplicateNumbers, invoiceStampOf, NUMERAL_SELECTOR,
  isValidSaudiVat, buyerPartyOf, stampInvoiceParty, invoiceTitleKeyOf, zatcaPaper, shownMaterial, sayZatca, chargesNoTax };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytInvoiceDocument = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
