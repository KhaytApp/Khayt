'use strict';
/**
 * Taking an invoice back: voiding it, or crediting some or all of it.
 *
 * ── WHY THIS IS A MODULE ──────────────────────────────────────────────────
 *
 * Both lived in `renderer/invoicing.js` (`voidInvoice`, `generateCreditNote`),
 * so the Mac app read `voidedAt` and `creditNotes[]` — every money figure in
 * lib/ honours them — and had no way to write either. The records are written
 * here now and both apps write them.
 *
 * ── THE RECORDS ───────────────────────────────────────────────────────────
 *
 * A VOID stamps the job: `voidedAt`, `voidedReason`, `paymentStatus: 'voided'`
 * and a `voided` entry in `statusHistory`. The status itself is kept — a void
 * is about the invoice, not about where the work is. Optionally the material
 * the job used is booked as waste (`wasteRow`).
 *
 * A CREDIT NOTE is `{ id, amount, reason, issuedAt }` pushed onto
 * `creditNotes[]`. It reduces what is DUE; `paidAmount` is never touched, so
 * the credit is counted once (lib/order-money.js and lib/order-payment.js
 * subtract it). Credited in full, the job is stamped `creditedAt` and reads
 * as voided for reporting.
 *
 * ── WHAT IS NOT DECIDED HERE ──────────────────────────────────────────────
 *
 * A CREDIT NOTE HAS ITS OWN NUMBER (Website lane #16, Dev Hub, Dec 6: a VAT
 * compliance bug). It used to print `CN-` + the job's id, so every credit note
 * on one job carried the same number. Now each note is numbered when it is
 * issued, from the shop's own sequence (allocateCreditNoteNumber:
 * `CN-{year}-{seq4}`, a counter that moves past every number already in the
 * book and starts again in January), and keeps it on the note (`number`).
 * Notes issued before keep printing what they printed (`CN-` + the job's id).
 * A note TAKEN BACK leaves `creditNotes` for `creditNotesUndone` (lib/order-new.js keepUndone); its number
 * stays used.
 *
 * PURE: no clock (`now` is passed), no randomness (ids are passed). Changes
 * the order it is handed IN PLACE, as the desktop's flows always have, and
 * returns it.
 */
(function (global) {

  /** A material as it is shown: without the low-stock sign older versions saved with it (lib/invoice-document.js shownMaterial). */
  const shownMaterial = (m) => { const D = global.KhaytInvoiceDocument || (typeof require === 'function' ? require('./invoice-document.js') : null); return D ? D.shownMaterial(m) : m; };
  const HISTORY_CAP = 200;
  const arrayOf = (v) => (Array.isArray(v) ? v : []);
  const num = (v) => { const n = +v; return Number.isFinite(n) ? n : 0; };

  /** What the job's parts weighed and what they were made of, for its waste row. */
  function materialOf(order) {
    const o = order || {};
    const weight = arrayOf(o.parts).reduce((s, p) => s + (num(p && p.weightG) || num(p && p.printWeight)), 0);
    const material = o.material || (arrayOf(o.parts).find((p) => p && p.material) || {}).material || '';
    return { weight, material: shownMaterial(material), loggable: weight > 0 && !!material };
  }

  /**
   * Void the job's invoice. `opts` is `{ reason, now, logWaste, wasteId,
   * today, wasteNote, defaultReason }`. Returns `{ ok, order, waste }` —
   * `waste` the row to put at the TOP of `wasteLog` when `logWaste` asked for
   * one and the job has the weight and material to book — or
   * `{ ok: false, error: 'already_voided' }`.
   */
  function voidInvoice(order, opts) {
    const o = opts || {};
    if (!order) return { ok: false, error: 'gone' };
    if (order.voidedAt) return { ok: false, error: 'already_voided' };
    const at = o.now;
    keepPaidAtVoid(order);
    order.voidedAt = at;
    order.voidedReason = String(o.reason == null ? '' : o.reason).trim() || o.defaultReason || 'Voided';
    order.paymentStatus = 'voided';
    if (!Array.isArray(order.statusHistory)) order.statusHistory = [];
    order.statusHistory.push({ status: 'voided', at });
    if (order.statusHistory.length > HISTORY_CAP) order.statusHistory = order.statusHistory.slice(-HISTORY_CAP);
    let waste = null;
    const m = materialOf(order);
    if (o.logWaste && m.loggable) {
      waste = {
        id: o.wasteId,
        date: o.today,
        orderId: order.id,
        machineId: order.machineId || null,
        material: m.material,
        weight: m.weight,
        failureType: 'operator_error',
        notes: o.wasteNote || '',
        cost: 0,
      };
    }
    // A voided invoice is no longer asked for: the customer's page and its `due` must say so.
    return { ok: true, order, waste, effects: [{ type: 'republish_portal' }] };
  }

  /**
   * What the customer had paid when the invoice was voided (or credited in full) is OWED BACK to
   * them (Turki, Dec 4: lib/order-payment.js owedBackOf). Kept on the job as `paidAtVoid`, so a
   * later "clear payment" cannot erase it, and set ONCE: money received afterwards is a receipt
   * after the void (paidAfterVoid), never counted here as well.
   */
  function keepPaidAtVoid(order) {
    if (order.voidedAt || order.creditedAt || order.paidAtVoid != null) return;
    // To the fils (three places hold every currency; a 2-place one is unchanged): a Kuwaiti dinar's
    // 0.345 is owed back whole, not as 0.35 (#3069 review).
    const paid = Math.round(num(order.paidAmount) * 1000) / 1000;
    if (!(paid > 0)) return;
    order.paidAtVoid = paid;
    // And the day it came in: a receipt after the void moves paidAt, and cash flow needs this one.
    if (order.paidAt) order.paidAtVoidAt = order.paidAt;
  }

  /** What has been credited on the job so far. */
  function credited(order) {
    return arrayOf(order && order.creditNotes).reduce((s, cn) => s + num(cn && cn.amount), 0);
  }

  /**
   * The places a credit note's AMOUNT is kept at: the job's own currency's (KWD 3, JPY 0, else 2), as
   * what it owes is (lib/order-payment.js minorDigitsOf: the job's currency, its customer's, the shop's).
   * `ctx` is `{ settings, clients }`, or a number of places given outright (0 to 3). Without either, the
   * job's own currency. A KWD job priced 1.234 credited "in full" to the cent was left owing 0.004, open,
   * with nothing left to credit. The VAT on the note stays at its invoice's places (invoiceSplit).
   */
  function amountPlaces(order, ctx) {
    if (Number.isInteger(ctx)) return ctx >= 0 && ctx <= 3 ? ctx : 2;
    const load = (g, f) => global[g] || (typeof require === 'function' ? (() => { try { return require(f); } catch (e) { return null; } })() : null);
    const M = load('KhaytOrderMoney', './order-money.js'), Cur = load('KhaytCurrencies', './currencies.js');
    const code = M && typeof M.orderCurrency === 'function' ? M.orderCurrency(order, ctx && typeof ctx === 'object' ? ctx : {}) : (order && order.currency);
    const d = Cur && typeof Cur.minorDigits === 'function' && code ? Cur.minorDigits(code) : 2;
    return Number.isInteger(d) && d >= 0 && d <= 3 ? d : 2;
  }

  /** `n` at `d` places (Math.round, as the cent rounding here always was). */
  function atPlaces(n, d) {
    const u = Math.pow(10, d);
    return Math.round(n * u) / u;
  }

  /**
   * The most a new credit note can be for: the job's price, less what is
   * already credited. The desktop capped each note at the price alone, so two
   * notes could credit a job twice over; the remainder is the honest ceiling.
   * At the job's own places (`amountPlaces`): two for a two-place currency, as before.
   */
  function creditRoom(order, ctx) {
    const d = amountPlaces(order, ctx);
    const raw = num(order && order.price) - credited(order);
    // Off the two-place grid it is rounded DOWN (Fable on #3513, LOW3): a JPY price of 1500.5 has room for
    // 1500, never 1501, which would credit more than was billed. Two places round as they always did.
    if (d !== 2) { const u = Math.pow(10, d); return Math.max(0, Math.floor(raw * u + 1e-6) / u); }
    return Math.max(0, atPlaces(raw, d));
  }

  /**
   * Has what is left moved since the sheet showed `seenRoom`? At `d` places: any move of one unit
   * refuses. `exact` is a sheet that showed the job's own places (the desktop's, main's judge: they pass
   * `seenPlaces`). Without it, the sheet is one from before places (a phone or Mac showing 1.23 of a KWD
   * 1.234): it rounded to the cent, so it is read at the cent and not refused for its own rounding.
   * Only such a sheet gets that cent: a desktop that saw 5.000 while a phone credited 0.004 is refused
   * (Fable on #3513, MED1), never issued 4.996 for a typed 5.000.
   */
  function seenRoomMoved(room, seenRoom, d, exact) {
    const seen = num(seenRoom);
    if (Math.abs(room - atPlaces(seen, d)) < 0.5 / Math.pow(10, d)) return false;
    if (exact === true) return true;
    return !(d > 2 && Math.abs(atPlaces(room, 2) - atPlaces(seen, 2)) < 0.005 && Math.abs(seen - atPlaces(seen, 2)) < 1e-9);
  }

  /**
   * Issue a credit note. `opts` is `{ amount, reason, now, id }`, or `{ full: true, … }` to credit what is
   * left; an amount is held to `creditRoom`. Returns `{ ok, order, note }`, or `{ ok: false, error:
   * 'nothing_to_credit' }` when the job is credited in full already (or was never priced), or `{ ok: false,
   * error: 'no_amount', room }` when no amount of at least 0.01 was given and `full` was not asked for, or
   * `{ ok: false, error: 'changed', room }` when `seenRoom` was passed and what is left is no longer it.
   */
  /** What a credit note keeps of how it was issued (see creditNote). */
  const CN_TITLES = ['doc.credit_note', 'doc.tax_credit_note', 'doc.simplified_tax_credit_note'];
  // #2977 read: + shopName, the original invoice's date, and the second-language DECISION
  // ('none' or a language code), so a reprint is the paper issued even when the settings changed.
  // The logo stays live: it is a data URL, far over the 300-character cap; the name is kept.
  const ISSUED_KEYS = ['clientName', 'clientSub', 'invoiceNumber', 'jobRef', 'currencySymbol', 'titleKey', 'project',
    'shopName', 'invoiceDate', 'secondLang',
    // #3119: the seller as the invoice it reverses names them (lib/invoice-document.js issuedSettings).
    'vatNumber', 'shopAddress',
    // Dec 2026: the currency's CODE ("KWD"), which its tax QR is worked out from (creditNoteQr), and how
    // many decimals its amounts were printed with ("3", as text like the rest).
    'currency', 'digits'];
  /** The money words a carried note printed on a phone or a Mac may already hold (freezeCarriedNote). */
  const MONEY_KEYS = ['currencySymbol', 'currency', 'digits'];
  const LANG_RE = /^(none|[a-z]{2,3}(-[A-Za-z]{2,4})?)$/;
  // lib/invoice-document.js invoiceTaxOf's rule for "the shop's settings": not absent, not the numbering
  // counters alone, and not seen LOST (`settingsLostAt`).
  const COUNTER_KEYS = ['invNumNext', 'invNumYear', 'quoteNumNext', 'quoteNumYear', 'cnNumNext', 'cnNumYear'];
  function settingsAreTheShops(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
    if (s.settingsLostAt) return false;
    return Object.keys(s).some((k) => !COUNTER_KEYS.includes(k));
  }

  // Seller fields kept even when EMPTY (#3197 review 3): a note issued with no VAT number reprints with
  // none, not with today's. The others are kept only when they say something, as before.
  const KEEP_EMPTY = ['vatNumber', 'shopAddress'];

  /**
   * What a note keeps of how it was issued, stamped on `note` (MUTATES it): one rule for a new note
   * (creditNote) and a carried one at its first print (freezeCarriedNote), so both reprint identically.
   * `prior` is the notes before it as they were booked; `booked`, when given, is the figures this note
   * has already been counted at by notes after it (see freezeCarriedNote).
   */
  function stampAsIssued(order, note, prior, o, booked) {
    // AS ISSUED (Dev Hub, Dec 3): what the paper said about whom and what, so "Print again" reprints
    // this note and not one re-derived from the job and the customer as they are later
    // (creditNoteHtml prefers it). Strings only; anything else is left out.
    if (o.issued && typeof o.issued === 'object') {
      const kept = {};
      for (const k of ISSUED_KEYS) {
        const v = o.issued[k];
        if (typeof v === 'string' && (v || KEEP_EMPTY.includes(k))) kept[k] = v.trim().slice(0, 300);
      }
      if (kept.secondLang && !LANG_RE.test(kept.secondLang)) delete kept.secondLang;
      if (kept.digits && !/^[0-4]$/.test(kept.digits)) delete kept.digits;
      if (Object.keys(kept).length) note.issued = kept;
    }
    // WHAT IT REVERSES (#3119), stamped at issue so a reprint prints the paper given: `{ net, vat,
    // total, percent, mode }`, in the tax the INVOICE was issued with (the caller passes it:
    // lib/invoice-document.js issuedSettings → lib/tax.js profileFromSettings). Worked out against
    // the notes before it AS THEY WERE BOOKED (nextNoteFigures), so a stamped note after an unstamped
    // one still closes the invoice exactly. Without `tax` the note is kept as before.
    if (o.tax && typeof o.tax === 'object') {
      const mine = booked || nextNoteFigures(order, prior, note.amount, o.tax);
      note.vat = { net: mine.net, vat: mine.vat, total: mine.total, percent: ratePercent(o.tax),
        mode: o.tax.mode === 'exclusive' ? 'exclusive' : 'inclusive' };
    }
    // WITH ITS ZATCA QR OR NOT, kept on the snapshot (`issued.zatcaQr`, "1" or "0"), so a reprint follows
    // the paper given and not today's switch (the iPhone's #3170 reads it). Only from the shop's own
    // settings (`opts.settings`, loaded: more than the numbering counters, and not seen LOST): with lost
    // settings the switch is unknown, and the mark is left unset, as the phone does. "1" when ZATCA is on
    // and the note carries a tax PROFILE, a 0% one included: a zero-rated note of a registered shop is
    // still a tax document and carries the QR with VAT 0.00 (the phone's rule, `tax != nil`).
    if (note.issued && settingsAreTheShops(o.settings)) {
      const taxed = !!(o.tax && typeof o.tax === 'object') && !untaxedPaper(order, o.settings);
      note.issued.zatcaQr = o.settings.enableZatca === true && taxed ? '1' : '0';
    }
    return note;
  }

  /**
   * A CARRIED note (a split's share, lib/split-order.js) is frozen at its first print or send (#3197
   * review 2), in the same write that numbers it: `issuedAt`, the `issued` snapshot, its `vat` figures
   * and the QR mark, as creditNote stamps a new note. So the first paper and every reprint are one paper.
   * `opts`: { issued, tax, settings, now }. A note already frozen (it has `issuedAt`), or not carried,
   * is left alone. Its figures: against the notes before it, unless notes AFTER it exist, which counted
   * it at its share of the bill when they were stamped; it keeps that share, so the notes still add up
   * to the invoice. → true when it froze the note.
   */
  function freezeCarriedNote(order, note, opts) {
    const o = Object.assign({}, opts || {});
    if (!order || !note || note.carried !== true || note.issuedAt) return false;
    const notes = arrayOf(order.creditNotes);
    const at = notes.indexOf(note);
    if (at < 0) return false;
    note.issuedAt = typeof o.now === 'string' && o.now ? o.now : new Date().toISOString();
    // ITS OWN MONEY WORDS WIN: a phone or a Mac that printed it first wrote its symbol, code and decimals
    // and nothing else; today's over them would make the second paper differ from the first. A missing
    // code is taken from today only when today's symbol is the kept one; missing decimals stay missing
    // (what the first paper had isn't known), so each app prints them as it did.
    const had = note.issued && typeof note.issued === 'object' ? note.issued : {};
    const own = {};
    for (const k of MONEY_KEYS) if (typeof had[k] === 'string' && had[k].trim()) own[k] = had[k].trim();
    if (Object.keys(own).length) {
      const passed = Object.assign({}, o.issued && typeof o.issued === 'object' ? o.issued : {});
      if (!own.currency && passed.currency && own.currencySymbol
        && String(passed.currencySymbol || '').trim() === own.currencySymbol) own.currency = passed.currency;
      for (const k of MONEY_KEYS) delete passed[k];
      o.issued = Object.assign(passed, own);
    }
    const later = notes.slice(at + 1).some((n) => n && num(n.amount) > 0);
    const booked = later && o.tax && typeof o.tax === 'object' ? proRataFigures(order, note, o.tax) : null;
    stampAsIssued(order, note, notes.slice(0, at), o, booked);
    return true;
  }

  /**
   * What a credit note's paper says of its seller and whether it carries the QR (#3197 review 1 and
   * 3), one rule for the desktop, the Mac and the phone. `host` is today's: { vatNumber, shopAddress }.
   * A field the snapshot holds is printed as held, EMPTY INCLUDED (a note issued untaxed reprints with
   * no VAT number); a field it does not hold (a note from before it was kept) is today's.
   * `qr`: 'on' (issued with it), 'off' (issued without), 'live' (no mark: today's switch decides).
   */
  function creditNotePaperFacts(note, host) {
    const h = host || {};
    const was = note && note.issued && typeof note.issued === 'object' ? note.issued : {};
    const field = (k) => (typeof was[k] === 'string' ? was[k].trim() : String(h[k] || '').trim());
    const mark = was.zatcaQr;
    return { vatNumber: field('vatNumber'), shopAddress: field('shopAddress'),
      qr: mark === '1' ? 'on' : mark === '0' ? 'off' : 'live' };
  }

  /** Issued before 21 Dec 2026 (#3513), or on no day it says: every version until then kept and printed two decimals, and
   *  didn't look at the customer. From that day until the decimals were kept, a customer's own currency counted. */
  function noteFromBeforePlaces(note) {
    const day = String((note && note.issuedAt) || '').slice(0, 10);
    return !/^\d{4}-\d\d-\d\d$/.test(day) || day < '2026-12-21';
  }

  /** The decimals a note's own amount prints with: as issued (`issued.digits`), else the host's own rule for a
   *  note from before they were kept (`today`). Until 21 Dec 2026 (#3513) every version kept and printed two: such a
   *  note stays at two, unless its amount needs the third. */
  function notePlaces(note, today) {
    const d = note && note.issued && note.issued.digits;
    if (typeof d === 'string' && /^[0-4]$/.test(d)) return +d;
    const a = num(note && note.amount);
    if (today > 2 && note && note.issuedAt && noteFromBeforePlaces(note) && Math.abs(roundAt(a, 2) - a) < 1e-9) return 2;
    return today;
  }

  function creditNote(order, opts) {
    const o = opts || {};
    if (!order) return { ok: false, error: 'gone' };
    // At the job's own places (a KWD job's fils), from the shop's settings and the customers.
    const d = amountPlaces(order, { settings: o.settings, clients: o.clients });
    const unit = 1 / Math.pow(10, d);
    const room = creditRoom(order, d);
    if (room < unit - 1e-9) return { ok: false, error: 'nothing_to_credit' };
    // WHAT THE SHEET SAW (#3317 review; the phone's `seenRoom`, InvoiceReversal.swift): a caller that showed
    // "up to X" passes X as `seenRoom`. If what is left is no longer X, to the cent (a phone or the Mac credited
    // the job, or its price moved), nothing is issued: `changed`, with the room now, so the sheet can say it.
    // Any move refuses, a typed amount within the new room too, as the phone does. Left out, nothing changes.
    if (o.seenRoom != null && o.seenRoom !== '') {
      if (seenRoomMoved(room, o.seenRoom, d, Number.isInteger(o.seenPlaces))) return { ok: false, error: 'changed', room };
    }
    // AN AMOUNT IS REQUIRED (UI review Dec 13): an empty or 0 amount used to credit the WHOLE invoice
    // (`typed || room`), and a negative one a cent. Crediting in full is asked for by name (`full: true`);
    // otherwise the amount, to the cent, must be at least 0.01, or nothing is issued (`no_amount`, with the
    // room so the sheet can say "up to"). Above the room it is held to the room, as before.
    let amount;
    if (o.full === true) amount = room;
    else {
      const typed = atPlaces(num(o.amount), d);
      if (!(typed >= unit - 1e-9)) return { ok: false, error: 'no_amount', room };
      amount = Math.min(typed, room);
    }
    // A caller that asked for a number and got none (allocateCreditNoteNumber → null) issues nothing: the
    // note would print as CN-<job id>.
    if (o.number === null) return { ok: false, error: 'counter' };
    if (!Array.isArray(order.creditNotes)) order.creditNotes = [];
    const note = { id: o.id, amount, reason: String(o.reason == null ? '' : o.reason).trim(), issuedAt: o.now };
    // Its own number, given by the caller from allocateCreditNoteNumber (this stays pure: no counter here).
    if (typeof o.number === 'string' && o.number.trim()) note.number = o.number.trim().slice(0, 40);
    stampAsIssued(order, note, order.creditNotes, o, null);
    order.creditNotes.push(note);
    // Credited in full reads as voided for reporting (order-payment statusOf). Compared in thousandths,
    // never as a float sum: two notes for 1038.81 + 351.84 add to 1390.6499999999999 (money fuzz r2).
    // Or nothing left to credit at the job's places (Fable on #3513, LOW4): JPY 1500.4 credited 1500, SAR
    // 100.004 credited 100.00, KWD 114.3885 credited 114.388 are all of it, and would otherwise stay open.
    const fullyCredited = Math.round(credited(order) * 1000) >= Math.round(num(order.price) * 1000)
      || creditRoom(order, d) === 0;
    if (fullyCredited) { keepPaidAtVoid(order); order.creditedAt = o.now; }
    // A NOTE THAT TAKES THE BILL BELOW WHAT WAS PAID (money fuzz r2): the difference was the customer's,
    // and was owed back nowhere (owed back 0, Record refund refused, the job's A/R left in credit). It
    // becomes an owed-back receipt on the note's day, beside the payment's lowering, as a price cut
    // answered "keep" does (lib/order-payment.js keepAboveBill): refundable, nothing lost, no cash moved.
    // Only with the shop's own settings: without them a tax-on-top bill reads as the bare price, and its
    // tax would be taken for money paid above it. With the whole book (`orders`, `clients`, #3191 review
    // 2): a carry-in is tendered, never cash, and a customer's currency sets the places.
    if (!fullyCredited && settingsAreTheShops(o.settings)) {
      const Pay = global.KhaytOrderPayment || (typeof require === 'function' ? (() => { try { return require('./order-payment.js'); } catch (e) { return null; } })() : null);
      if (Pay && typeof Pay.keepAboveBill === 'function') Pay.keepAboveBill(order, { settings: o.settings || {}, now: o.now, orders: o.orders, clients: o.clients }, 'credit:' + note.id, 'credit_note');
    }
    // A credit note lowers what is owed: the customer's page and its `due` must say so.
    return { ok: true, order, note, effects: [{ type: 'republish_portal' }] };
  }

  // ── THE VAT A CREDIT NOTE REVERSES (#3119) ───────────────────────────────
  //
  // A note's `amount` is in PRICE terms (creditRoom): the gross on a tax-inclusive shop, the net on a
  // tax-on-top one. What it reverses is split by REMAINDER: the invoice's own split of the price as it
  // stood before the note, less the split of the price after it. So a full credit, in one note or
  // several, gives back exactly the invoice's VAT; a partial one is proportional; and the figure is the
  // one a VAT return computes on what is left of the price. To the cent, half away from zero, as the
  // invoice is (a third digit comes with computeTax's, #3122). Pure: the tax profile ({ mode, rates }) and the digits are given, so the Mac and the
  // iPhone run the same arithmetic through KhaytCore (test/fixtures/credit-note-vat-vectors.json).

  /**
   * Half away from zero at `digits`, in lib/tax.js round2's own arithmetic ((|n| + ε) × 10^d), so at
   * two digits it is the invoice's rounding to the bit: a credit note's pennies must agree with the
   * invoice it reverses, and the invoice is what the customer holds.
   */
  function roundAt(x, digits) {
    const n = num(x);
    const m = Math.pow(10, digits);
    const a = Math.round((Math.abs(n) + Number.EPSILON) * m) / m;
    return n < 0 ? -a : a;
  }

  /** The rates a profile charges: as lib/tax.js normalizeRates keeps them (a 0% rate charges nothing). */
  function chargedRates(profile) {
    return arrayOf(profile && profile.rates)
      .map((r) => ({ percent: num(r && r.percent), compound: !!(r && r.compound) }))
      .filter((r) => Number.isFinite(r.percent) && r.percent > 0);
  }

  /** lib/tax.js grossFactor: what the rates multiply a base of 1 to. */
  function grossFactorOf(rates) {
    let f = 1;
    for (const r of rates) f += (r.compound ? f : 1) * (r.percent / 100);
    return f;
  }

  /**
   * An invoice's split of `price`: lib/tax.js computeTax step for step (the same float operations in
   * the same order, the cent drift pushed onto the tax), only at the given digits. At two digits it
   * is computeTax's answer exactly (test/credit-note-vat.test.js sweeps it), so a credit note reverses
   * the very figures the invoice printed. VAT is total − net, so the three always add up.
   */
  function invoiceSplit(price, profile, digits) {
    // Capped at two (#3132 review): computeTax, the invoice, what is owed, the VAT return and the
    // journal's invoice row are all to the cent today; a note split at three would disagree with its
    // own invoice (BHD 10.000 incl 10%: the invoice's VAT 0.91, a note's 0.909). #3122 moves them all.
    const d = Math.min(2, Number.isInteger(digits) && digits >= 0 ? digits : 2);
    const p = num(price);
    const rates = chargedRates(profile);
    if (!rates.length) { const v = roundAt(p, d); return { net: v, vat: 0, total: v }; }
    const exclusive = profile && profile.mode === 'exclusive';
    const subRaw = exclusive ? p : p / grossFactorOf(rates);
    let running = subRaw;
    let taxSum = 0;
    for (const r of rates) {
      const t = (r.compound ? running : subRaw) * (r.percent / 100);
      running += t;
      taxSum += t;
    }
    const net = roundAt(subRaw, d);
    const total = roundAt(exclusive ? subRaw + taxSum : p, d);
    return { net, vat: roundAt(total - net, d), total };
  }

  /**
   * What an UNSTAMPED note books: its share of the bill, as lib/journal-rows.js has always booked it
   * (the gross = its amount × bill/price on a tax-on-top shop, its VAT = gross × VAT/bill), to the cent.
   * With no tax at all that is its amount, net, no VAT: what such a note printed and booked before.
   */
  function proRataFigures(order, note, profile) {
    const inv = invoiceSplit(num(order && order.price), profile, 2);
    return shareOfBill(note && note.amount, order && order.price, inv.total, inv.vat, 2);
  }

  /**
   * THE pro-rata rule (#3132 re-check B): how lib/journal-rows.js has always booked an UNSTAMPED note,
   * in its own arithmetic to the bit (#3132 re-check: a note already issued keeps the figures it had),
   * and the one the next note's remainder closes against. A note of `amount` (price terms) on a job
   * priced `price` whose bill is `bill` with `vat` in it: the amount, then its gross (× bill/price when
   * the bill is more than the price, tax on top), then its VAT (gross × vat/bill), each rounded in turn
   * with Math.round at `digits` (the journal's currency's; two by default).
   */
  function shareOfBill(amount, price, bill, vat, digits) {
    const d = Number.isInteger(digits) && digits >= 0 && digits <= 4 ? digits : 2;
    const m = Math.pow(10, d);
    const rd = (x) => Math.round(num(x) * m) / m;
    const p = num(price), b = num(bill), v = num(vat);
    const amt = rd(amount);
    const gross = p > 0 && b > p ? b / p : 1;
    const g = rd(amt * gross);
    const gv = b > 0 ? rd(g * v / b) : 0;
    return { net: rd(g - gv), vat: gv, total: g };
  }

  /**
   * A stamped `note.vat` as data (it syncs): finite numbers that add up (net + VAT = total), a total
   * that is not negative, and one that is THIS note's (#3132 review 8): its total on a tax-inclusive
   * stamp, its net on a tax-on-top one, within a few cents of the note's amount. Else null, and the
   * note is read as unstamped.
   */
  function stampedFigures(v, amount) {
    if (!v || typeof v !== 'object') return null;
    const f = { net: +v.net, vat: +v.vat, total: +v.total, percent: +v.percent };
    if (![f.net, f.vat, f.total, f.percent].every((x) => Number.isFinite(x))) return null;
    // Each figure a credit, none a debit (#3132 re-check C): {net −885, vat 1000, total 115} adds up and
    // is still not a credit note.
    if (f.net < 0 || f.vat < 0 || f.vat > f.total || f.percent < 0) return null;
    if (Math.abs(f.net + f.vat - f.total) > 0.0005) return null;
    const mode = v.mode === 'exclusive' ? 'exclusive' : 'inclusive';
    if (amount != null && Number.isFinite(+amount)) {
      const own = mode === 'exclusive' ? f.net : f.total;
      if (Math.abs(own - +amount) > 0.05) return null;
    }
    return Object.assign(f, { mode });
  }

  /** What a note BOOKS: its stamp when it has a usable one, else its share of the bill. */
  function bookedFigures(order, note, profile) {
    return stampedFigures(note && note.vat, note && note.amount) || proRataFigures(order, note, profile);
  }

  /**
   * The figures for a NEW note of `amount` after `prior` notes (#3132 review 2): what the invoice gives
   * back for everything credited by the end of this note — the invoice's split of the price, less the
   * split of what is left (its whole split when nothing is) — less what the prior notes BOOKED. So
   * every note, stamped or not, adds up with the ones before it to the invoice's figures, and a run of
   * stamped notes alone is exactly the remainder: the VAT return's figure on what is left.
   */
  function nextNoteFigures(order, prior, amount, profile) {
    const price = num(order && order.price);
    const notes = arrayOf(prior);
    const before = notes.reduce((s, n) => s + Math.max(0, num(n && n.amount)), 0);
    const after = Math.min(price, before + Math.max(0, num(amount)));
    const inv = invoiceSplit(price, profile, 2);
    const left = after >= price ? { net: 0, vat: 0, total: 0 } : invoiceSplit(roundAt(price - after, 2), profile, 2);
    const booked = notes.reduce((s, n) => {
      const f = bookedFigures(order, n, profile);
      return { net: s.net + f.net, vat: s.vat + f.vat, total: s.total + f.total };
    }, { net: 0, vat: 0, total: 0 });
    const total = Math.max(0, roundAt(inv.total - left.total - booked.total, 2));
    // Held between nothing and the note's total (#3132 re-check A): after an unstamped note booked a
    // cent of VAT too many, the remainder can come out at −0.01, and a credit note never charges VAT.
    // The cent stays with the next note, or with what the unstamped note booked.
    const vat = Math.min(total, Math.max(0, roundAt(inv.vat - left.vat - booked.vat, 2)));
    return { net: roundAt(total - vat, 2), vat, total };
  }

  /**
   * What each of the job's credit notes reverses, in issue order: `[{ id, net, vat, total }]`, as
   * each is booked (bookedFigures). `notes` defaults to the job's own.
   */
  function creditNoteSplits(order, profile, digits, notes) {
    return arrayOf(notes || (order && order.creditNotes)).map((n) => {
      const f = bookedFigures(order, n, profile);
      return { id: n && n.id, net: f.net, vat: f.vat, total: f.total };
    });
  }

  /** The total percent a profile charges (15 for Saudi VAT), as the document prints it. */
  function ratePercent(profile) {
    return roundAt(chargedRates(profile).reduce((s, r) => s + r.percent, 0), 4);
  }

  /**
   * What a note reverses, for its paper: its stamp when it has a usable one; else, with the invoice's
   * tax given (`profile`), its share of the bill as the journal books it; and with NO tax given, its
   * own amount, net, as it always printed (#3132 review 4: a reprint never changes a paper already
   * given — a legacy over-credit of 80 reprints 80, not what is left of the price).
   * `{ net, vat, total, percent, mode }`.
   */
  function creditNoteFigures(order, note, profile, digits) {
    const kept = stampedFigures(note && note.vat, note && note.amount);
    if (kept) return kept;
    if (!profile || typeof profile !== 'object') {
      const amt = roundAt(Math.max(0, num(note && note.amount)), 2);
      return { net: amt, vat: 0, total: amt, percent: 0, mode: 'inclusive' };
    }
    const f = proRataFigures(order, note, profile);
    return { net: f.net, vat: f.vat, total: f.total, percent: ratePercent(profile),
      mode: profile.mode === 'exclusive' ? 'exclusive' : 'inclusive' };
  }

  /** The symbol Khayt writes for a currency (lib/currencies.js); a sign it doesn't write proves nothing. */
  function symbolFor(code) {
    const C = global.KhaytCurrencies || (typeof require === 'function' ? (() => { try { return require('./currencies.js'); } catch (_) { return null; } })() : null);
    const c = String(code || '').toUpperCase();
    return (C && C.CURRENCIES && C.CURRENCIES[c] && C.CURRENCIES[c].symbol) || c;
  }

  /**
   * The ZATCA QR a credit note carries, as the invoice's (renderer/invoicing.js renderInvoiceForOrder):
   * Phase 1, five tags. `ctx`: { settings (the invoice's issued settings), sellerName, vatNumber,
   * figures }. Tags 4 and 5 are the note's total and VAT as POSITIVE riyals: in ZATCA's XML a credit
   * note is told by its type code (381; subtype 02 simplified) and its amounts stay positive; the QR
   * carries the same figures (inferred from that rule; no published text addresses QR tags on a note).
   * Converted at the job's stored rate by lib/zatca-qr.js qrAmounts. Returns `{ show: false }` when
   * the shop is not on ZATCA, `{ show, ok: false, missing }` when a tag cannot be filled honestly
   * (missing seller or VAT number, no rate for a foreign currency), else `{ show, ok: true, fields }`
   * for lib/zatca-qr.js buildTLV. Phase 2 credit notes are not signed here (#3121).
   */
  function creditNoteQr(order, note, ctx) {
    const c = ctx || {};
    // As issued (#3197 review 1): a note issued without its QR reprints without; one issued with it,
    // with it, whatever today's switch says; a note from before the mark follows today's.
    const mark = creditNotePaperFacts(note).qr;
    if (mark === 'off') return { show: false };
    const s = mark === 'on' ? Object.assign({}, c.settings || {}, { enableZatca: true }) : (c.settings || {});
    if (!s.enableZatca || (mark === 'live' && untaxedPaper(order, s))) return { show: false };
    const Q = global.KhaytZatcaQr || (typeof require === 'function' ? (() => { try { return require('./zatca-qr.js'); } catch (_) { return null; } })() : null);
    if (!Q) return { show: true, ok: false, missing: ['inv.qr_failed'] };
    const sellerName = String(c.sellerName || '').trim();
    const vatNumber = String(c.vatNumber || '').trim();
    const ready = Q.readiness(Object.assign({}, s, { vat: vatNumber }), sellerName);
    const f = c.figures || { total: 0, vat: 0 };
    // In the currency it was ISSUED in: a job with none of its own, for a customer in dollars, wrote its
    // dollars as riyals. A note without the code was issued before Dec 2026: drawn as it was then.
    // One that kept its decimals (`digits`) but no code is of that day or later: its kept SYMBOL
    // says the currency, riyals only when it is the one Khayt writes for SAR, the job's own only when it
    // is that one's. Otherwise the currency can't be told, and it is never read as riyals (Dev Hub, Dec 24).
    const said = (note && note.issued) || {};
    let code = typeof said.currency === 'string' && /^[A-Z]{3}$/.test(said.currency) ? said.currency : '';
    let unknown = false;
    if (!code && said.digits != null && said.digits !== '') {
      const sym = String(said.currencySymbol || '').trim();
      const own = String((order && order.currency) || '').trim().toUpperCase();
      if (sym && sym === symbolFor('SAR')) code = 'SAR';
      else if (sym && own && sym === symbolFor(own)) code = own;
      else unknown = true;
    }
    const money = unknown ? { ok: false, missing: ['inv.qr_currency_unknown'] }
      : Q.qrAmounts(code ? Object.assign({}, order, { currency: code }) : order, s, { total: f.total, vatAmount: f.vat });
    const missing = ready.missing.concat(money.ok ? [] : money.missing);
    if (missing.length) return { show: true, ok: false, missing };
    return { show: true, ok: true, fields: {
      sellerName, vatNumber, timestamp: (note && note.issuedAt) || '',
      total: (Math.round(Math.abs(money.total) * 100) / 100).toFixed(2),
      vatAmount: (Math.round(Math.abs(money.vatAmount) * 100) / 100).toFixed(2),
    } };
  }

  /**
   * The number a credit note prints under "No.": its own (`note.number`), or, for a note issued
   * before notes were numbered, `CN-` + the job's id, as it was printed then.
   */
  function creditNoteNumber(order, note) {
    if (note && typeof note.number === 'string' && note.number) return note.number;
    return 'CN-' + String((order && order.id) || '');
  }

  /**
   * The number a note's PAPER may say, or null: then nothing is printed. A carried note (a split's share)
   * without a number of its own has none yet; it never prints as CN-<job id>, the word of a note from before
   * notes were numbered. So a host tries to number it, reads the note AGAIN from the book (another computer
   * may have numbered it meanwhile), and asks here.
   */
  function paperNumber(order, note) {
    if (!note || typeof note !== 'object') return null;
    const own = typeof note.number === 'string' && note.number ? note.number : null;
    return own || (note.carried === true ? null : creditNoteNumber(order, note));
  }

  /**
   * "New number" for ONE credit note whose number another note in the book also prints (two
   * computers issued it offline; lib/invoice-document.js duplicateNumbers finds them). The owner
   * chooses it; nothing renumbers a note by itself. Refused for a note that has left the shop
   * (printed or sent: `printedAt` / `sentAt`), whose number a customer may already hold. The new
   * number is from the note's OWN year: another year's counter is a scratch copy, so this year's is
   * not moved. → { ok: true, old, number } | { ok: false, refused: 'gone' | 'out' | 'counter' }
   * ('counter': allocateCreditNoteNumber had none to give; nothing is changed).
   */
  function renumberCreditNote(order, noteId, settings, orders) {
    const n = arrayOf(order && order.creditNotes).find((x) => x && String(x.id) === String(noteId));
    if (!n) return { ok: false, refused: 'gone' };
    if (n.printedAt || n.sentAt) return { ok: false, refused: 'out' };
    const old = creditNoteNumber(order, n);
    const m = /^CN-(\d{4})-/.exec(old);
    const y = m ? parseInt(m[1], 10) : new Date().getFullYear();
    const live = settings || {};
    const s = live.cnNumYear === y ? live : { cnNumYear: y, cnNumNext: 1 };
    const number = allocateCreditNoteNumber(s, y, orders);
    if (number === null) return { ok: false, refused: 'counter' };
    n.number = number;
    return { ok: true, old, number };
  }

  /**
   * Give a CARRIED credit note (a split's share, `carried: true`) its number the first time it is
   * printed or sent: the tax sequence is used only by papers actually issued. Every print or send
   * path calls this before it prints. A note that already has a number, or one issued before notes
   * were numbered (not carried: it prints CN-<job id> as its paper always said), is left as it is.
   * → the number it prints, or null when none could be given (the note stays as it was).
   */
  function ensureCreditNoteNumber(order, note, settings, orders, year) {
    if (note && note.carried === true && !(typeof note.number === 'string' && note.number)) {
      const number = allocateCreditNoteNumber(settings, year || new Date().getFullYear(), orders);
      if (number === null) return null;
      note.number = number;
    }
    return creditNoteNumber(order, note);
  }

  /** The sequence part of `CN-{year}-{seq}` numbers for `year` across the book, undone notes' too (0 when none). */
  function highestCreditNoteSeq(orders, year) {
    const re = new RegExp('^CN-' + String(year) + '-(\\d+)$');
    let hi = 0;
    for (const o of Array.isArray(orders) ? orders : []) {
      for (const n of arrayOf(o && o.creditNotes).concat(arrayOf(o && o.creditNotesUndone))) {
        const m = n && typeof n.number === 'string' ? re.exec(n.number) : null;
        if (m) hi = Math.max(hi, parseInt(m[1], 10));
      }
    }
    return hi;
  }

  /**
   * The next credit note number, `CN-{year}-{seq4}`, advancing the shop's counter in `settings`
   * (`cnNumNext`, `cnNumYear`; it MUTATES them, as allocateInvoiceNumber does). The counter starts
   * again in January (the year in the number keeps the years apart) and first moves past every
   * number already in the book (`orders`), so a number another computer issued is never issued
   * twice: settings, where the counter lives, do not sync. Every caller should pass the book.
   * → null, with the settings untouched, when the counter or a number in the book is past what can be
   * counted on from (2^53 - 1): the next one would be no new number ("CN-2026-1e+300").
   */
  function allocateCreditNoteNumber(settings, year, orders) {
    const s = settings || {};
    const y = Math.floor(num(year)) || new Date().getFullYear();
    const stored = s.cnNumYear === y ? Math.floor(num(s.cnNumNext)) : 1, highest = highestCreditNoteSeq(orders, y);
    if (stored >= Number.MAX_SAFE_INTEGER || highest >= Number.MAX_SAFE_INTEGER) return null;
    s.cnNumYear = y;
    const next = Math.max(stored || 1, highest + 1);
    s.cnNumNext = next + 1;
    return 'CN-' + y + '-' + String(next).padStart(4, '0');
  }

  /**
   * The credit note a customer is handed — the desktop's document, moved here
   * so both apps print the same one. `ctx` carries the host's ways of saying
   * things, as `lib/invoice-document.js` does: `{ t, i18n, escapeHtml,
   * fmtMoney, formatPrintDate, settings, shopName, logo, BRAND_MARK_SVG,
   * currencySymbol, jobRef, invoiceNumber, clientName, clientSub, today }`.
   * Returns `{ html, arabicNumerals, selector }`, the shape the invoice has.
   */
  /** Its invoice was given out as a plain "Invoice", without the code (lib/invoice-document.js zatcaPaper, the issued ones). */
  function untaxedPaper(order, settings) {
    const o = order || {}, st = o.invoiceTax && typeof o.invoiceTax === 'object' ? o.invoiceTax : {};
    return st.untaxed === true || st.ownWords === true
      || !!(settings && settings.zatcaAssumed === true && (o.invoiceNumber || o.invoiceNum) && !o.invoiceType);
  }

  /**
   * The credit note's title: under ZATCA the tax kind of the invoice it reverses (#2930 read; today
   * every ZATCA invoice is simplified), elsewhere a Credit Note. Shared so both apps freeze the same
   * title into a note's `issued` snapshot.
   */
  function creditNoteTitleKey(order, settings) {
    const s = settings || {};
    if (!s.enableZatca || untaxedPaper(order, s)) return 'doc.credit_note';
    return (order && order.invoiceType === 'standard') ? 'doc.tax_credit_note' : 'doc.simplified_tax_credit_note';
  }

  /**
   * The credit note's second language as decided now: a language code, or 'none' when it is printed
   * in one language (lib/invoice-language.js resolveDocumentLanguage: under ZATCA always Arabic).
   * Kept in the snapshot (`secondLang`) so a reprint does not follow later settings.
   */
  function creditNoteSecondLanguage(settings, lang) {
    const s = settings || {};
    const Lg = global.KhaytInvoiceLanguage;
    if (!Lg || typeof Lg.resolveDocumentLanguage !== 'function') return 'none';
    const dl = Lg.resolveDocumentLanguage({ mode: s.invoiceBilingual, lang: lang || 'en',
      secondary: s.invoiceSecondLang, enableZatca: s.enableZatca });
    return dl && dl.bilingual && dl.secondary ? String(dl.secondary) : 'none';
  }

  function creditNoteHtml(order, note, ctx) {
    const c = ctx || {};
    const t = c.t || ((k) => k);
    const esc = c.escapeHtml || ((s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;'));
    // Paper money is grouped (UI review Dec 13, item A), as on the invoice it reverses: the same rule as
    // lib/invoice-document.js groupDigits, idempotent. The QR's amounts (above) do not come through here.
    const plainMoney = c.fmtMoney || ((n) => num(n).toFixed(2));
    const money = (n) => String(plainMoney(n)).replace(/\d+/, (d) => d.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
    const date = c.formatPrintDate || ((d) => String(d || ''));
    const settings = c.settings || {};
    const i18n = c.i18n || { current: 'en' };
    const lang = i18n.current || 'en';
    const isAr = lang === 'ar';
    const L = global.KhaytInvoiceLanguage;
    const dl = L && typeof L.resolveDocumentLanguage === 'function'
      ? L.resolveDocumentLanguage({ mode: settings.invoiceBilingual, lang,
          secondary: settings.invoiceSecondLang, enableZatca: settings.enableZatca })
      : { bilingual: false, secondary: null };
    // Under ZATCA a credit note is the tax kind of the invoice it reverses (#2930 read): today every
    // ZATCA invoice is simplified, so it is a simplified tax credit note; elsewhere a Credit Note.
    const cnTitleKey = creditNoteTitleKey(order, settings);
    const o = order || {};
    const n = note || {};
    // A note issued with its snapshot (creditNote `issued`) prints what it said then; an older one
    // falls back to the host's values (the job and customer as they are now).
    const was = n.issued && typeof n.issued === 'object' ? n.issued : {};
    // Only a credit note's own titles: the snapshot is data (it syncs), never a free key.
    const titleKey = CN_TITLES.includes(was.titleKey) ? was.titleKey : cnTitleKey;
    // The second language decided AT ISSUE when the note kept it; the live settings otherwise.
    const keptLang = typeof was.secondLang === 'string' && LANG_RE.test(was.secondLang) ? was.secondLang : null;
    const secondLang = keptLang != null ? (keptLang === 'none' ? null : keptLang) : (dl.bilingual ? dl.secondary : null);
    const second = secondLang && typeof i18n.tIn === 'function' ? i18n.tIn(secondLang, titleKey) : '';
    const ref = was.jobRef || c.jobRef || o.jobNumber || o.id || '';
    // The host passes its symbol escaped; the snapshot's is plain data, escaped here.
    const sym = was.currencySymbol ? esc(was.currencySymbol) : (c.currencySymbol || '');
    // The one image rule the window and the other documents use (lib/shop-documents.js isDataImageUrl),
    // asked when printing.
    const ImageSrc = (typeof globalThis !== 'undefined' && globalThis.KhaytShopDocuments)
      || (typeof require === 'function' ? (() => { try { return require('./shop-documents.js'); } catch (e) { return null; } })() : null);
    const logo = ImageSrc && ImageSrc.isDataImageUrl(c.logo) ? c.logo : '';
    const project = was.project || o.project;
    const clientName = was.clientName || c.clientName || String(project || '').trim() || t('inv.walk_in');
    const clientSub = was.clientName ? (was.clientSub || '') : (c.clientSub || '');
    const invoiceNumber = was.invoiceNumber || c.invoiceNumber;
    // THE SELLER AND THE VAT (#3119), as the invoice it reverses: the VAT number and the address kept
    // at issue, else the host's (from the invoice's issued settings). The figures are the note's stamp,
    // else worked out from the invoice's tax (`taxProfile`, `digits`); a host that passes neither prints
    // the amount as its total and no VAT, as before. A VAT block when the invoice charged a rate or
    // the shop had a VAT number (zero-rated: VAT 0.00); a shop with neither prints the total alone.
    // A field the note kept, empty included, else the host's (#3197 review 3: creditNotePaperFacts).
    const { vatNumber, shopAddress } = creditNotePaperFacts(n, c);
    // ITS INVOICE'S TAX WORDS (lib/invoice-document.js taxWordsOf, #3396 review): the invoice's
    // stamp decides, so a note never says "VAT" under a "USt." invoice, nor "USt." under a "VAT" one.
    const Doc = (typeof globalThis !== 'undefined' && globalThis.KhaytInvoiceDocument)
      || (typeof require === 'function' ? (() => { try { return require('./invoice-document.js'); } catch (e) { return null; } })() : null);
    const words = Doc && typeof Doc.taxWordsOf === 'function' ? Doc.taxWordsOf(o, settings) : null;
    const regWord = words ? (words.registration || 'VAT') : 'VAT';
    const fig = creditNoteFigures(o, n, c.taxProfile, c.digits);
    const showVat = fig.percent > 0 || !!vatNumber;
    // Nothing is never a credit (Fable on #3513, MED2): a zero prints 0.00, not −0.00.
    const neg = (x, fmt) => { const s = (fmt || money)(x); return /[1-9]/.test(s) ? `<bdi>−${esc(s)}</bdi>` : `<bdi>${esc(s)}</bdi>`; };
    // On a tax-on-top shop the line is the net, as its invoice's lines are; tax-inclusive, the total.
    let lineAmount = showVat && fig.mode === 'exclusive' ? fig.net : fig.total;
    let totalAmount = fig.total;
    // THE NOTE'S OWN AMOUNT AT THE JOB'S PLACES (Fable on #3513, MED2): the VAT split is at its invoice's
    // two, so a KWD top-up of 0.004 split to 0.00 and printed a credit of nothing. With more than two
    // places, the line (and, tax inside the price, the Total) is the note's amount at the job's places;
    // the net and VAT lines stay at the invoice's. Two places, and whole units (a yen is exact at two,
    // as its invoice prints it), print as they always did.
    const ap = notePlaces(n, amountPlaces(o, { settings, clients: noteFromBeforePlaces(n) ? undefined : c.clients }));
    const amountMoney = (x) => String(roundAt(num(x), ap).toFixed(ap)).replace(/\d+/, (d) => d.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
    let lineMoney = money, totalMoney = money;
    if (ap > 2 && Number.isFinite(num(n.amount))) {
      lineAmount = num(n.amount); lineMoney = amountMoney;
      if (!(showVat && fig.mode === 'exclusive')) { totalAmount = num(n.amount); totalMoney = amountMoney; }
    }
    const qr = c.qr && c.qr.show ? c.qr : null;
    const html = `
    <div class="inv-wrap">
    <div class="inv-top-bar" style="background:#b91c1c;"></div>
    <div class="inv" dir="${isAr ? 'rtl' : 'ltr'}" lang="${esc(lang)}" style="--brand:#7f1d1d; --accent:#dc2626; --highlight:#fee2e2;">
      <div class="inv-header">
        <div class="biz">
          <div class="mark">${logo ? `<img src="${esc(logo)}" style="max-height:60px; max-width:120px; object-fit:contain;" alt="logo">` : (c.BRAND_MARK_SVG || '')}</div>
          <div class="biz-name">
            <h1>${esc(was.shopName || c.shopName || 'Khayt')}</h1>
            ${shopAddress || vatNumber ? `<div class="biz-meta">
              ${shopAddress ? `<p>${esc(shopAddress)}</p>` : ''}
              ${vatNumber ? `<p><bdi>${esc(regWord)} ${esc(vatNumber)}</bdi></p>` : ''}
            </div>` : ''}
          </div>
        </div>
        <div class="doc">
          <div class="title" style="color:#dc2626;">${esc(t(titleKey))}</div>
          ${second ? `<div class="title-ar ${isAr ? 'ltr' : 'ar'}">${esc(second)}</div>` : ''}
          <div class="meta">
            <div class="meta-row"><span class="k">${esc(t('doc.no'))}</span><span class="v">${esc(creditNoteNumber(o, n))}</span></div>
            <div class="meta-row"><span class="k">${esc(t('doc.date'))}</span><span class="v">${esc(date(n.issuedAt || c.today))}</span></div>
            <div class="meta-row"><span class="k">${esc(t('doc.ref'))}</span><span class="v">${esc(ref)}</span></div>
          </div>
        </div>
      </div>

      <div class="cn-ref-line">
        ${esc(t('cn.reversal_of'))}: <strong>#${esc(invoiceNumber || ref)}</strong>
        ${(was.invoiceDate || o.date) ? ` &mdash; ${esc(t('cn.original_date'))}: ${esc(date(was.invoiceDate || o.date))}` : ''}
      </div>
      ${c.reprint === true && !n.issued ? `<div class="cn-reprint-note" style="font-size:11px;color:#6b7280;margin-top:4px;">${esc(t('cn.reprinted_current'))}</div>` : ''}

      <div class="bill-to">
        <div class="label"><span>${esc(t('doc.issued_to'))}</span></div>
        <div>
          <div class="name"><bdi>${esc(clientName)}</bdi></div>
          ${clientSub ? `<div class="name-sub">${String(clientSub).split(' · ').map((bit) => `<bdi>${esc(bit)}</bdi>`).join(' · ')}</div>` : ''}
        </div>
      </div>

      <table class="lines">
        <thead>
          <tr>
            <th>${esc(t('doc.description'))}</th>
            <th style="text-align:center; width:60px;">${esc(t('doc.qty'))}</th>
            <th class="th-amount" style="width:150px;">${esc(t('doc.amount'))}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <div class="desc-en">${esc(t('doc.credit_note'))} — ${esc(project || ref)}</div>
              ${n.reason ? `<div class="meta">${esc(n.reason)}</div>` : ''}
            </td>
            <td class="center">1</td>
            <td class="amount" style="color:#dc2626;">${neg(lineAmount, lineMoney)} <span style="color:#666; font-weight:500;">${sym}</span></td>
          </tr>
        </tbody>
      </table>

      <div class="totals">
        ${qr ? `
        <div class="qr-box">
          <div class="qr-svg">${c.qrSvg || `<div style="font-size:11px;color:#b91c1c;padding:18px 8px;line-height:1.5;">
            <strong>${esc(t('inv.qr_not_compliant'))}</strong><br>${esc(c.qrProblem || t('inv.qr_failed'))}</div>`}</div>
          <div class="qr-label"><span>${esc(t('doc.qr_label'))}</span></div>
        </div>` : ''}
        <div class="summary">
          ${showVat ? `
          <div class="row">
            <span class="label-en">${esc(t('cn.net_amount'))}</span>
            <span class="v">${neg(fig.net)}<span class="unit">${sym}</span></span>
          </div>
          <div class="row">
            <span class="label-en">${words ? Doc.ownTaxLineHtml(words, t('doc.vat', { rate: String(fig.percent) }), fig.percent, esc) : esc(t('doc.vat', { rate: String(fig.percent) }))}</span>
            <span class="v">${neg(fig.vat)}<span class="unit">${sym}</span></span>
          </div>` : ''}
          <div class="row grand">
            <span class="label-en" style="color:#dc2626;">${esc(t('doc.credit_total'))}</span>
            <span class="v" style="color:#dc2626;">${neg(totalAmount, totalMoney)}<span class="unit">${sym}</span></span>
          </div>
        </div>
      </div>

      <div class="footer">
        <div class="legal">${esc(t('doc.generated_by'))}</div>
      </div>
    </div>
    </div>`;
    return { html, arabicNumerals: !!(isAr && settings.useArabicNumerals), selector: '.v, .amount, .meta-row' };
  }

  const api = { notePlaces, roundAt, invoiceSplit, creditNoteSplits, nextNoteFigures, bookedFigures, shareOfBill, ratePercent, creditNoteFigures, creditNoteQr, creditNotePaperFacts, freezeCarriedNote, stampedFigures, creditNoteTitleKey, creditNoteSecondLanguage, HISTORY_CAP, materialOf, voidInvoice, credited, creditRoom, amountPlaces, seenRoomMoved, creditNote, creditNoteNumber, paperNumber, allocateCreditNoteNumber, renumberCreditNote, ensureCreditNoteNumber, creditNoteHtml };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytInvoiceReversal = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
