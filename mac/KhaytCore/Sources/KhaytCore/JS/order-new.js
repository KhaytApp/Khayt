'use strict';

/**
 * What a new job IS.
 *
 * Forty-five fields, an identifier allocated from a counter the shop owns, an
 * invoice number, a due date estimated from how much work is already queued,
 * and a deposit that decides the payment status. All of it was written inline
 * in `logPrint`, reading twenty form controls, which meant only the Electron
 * window could create a job at all — and the native Mac app cannot be a
 * replacement for a shop that still has to open Electron to take an order.
 *
 * So the RECORD moved here and takes its inputs as an argument. The form still
 * belongs to whoever is asking; what a job looks like once it exists does not.
 *
 * PURE, with two deliberate exceptions the caller has to know about:
 *
 *   `ctx.settings` IS MUTATED, on purpose. Allocating an invoice number and a
 *   quote sequence advances counters the shop owns, and an allocation that is
 *   not written down hands the same number to the next job. The caller must
 *   save settings with the order, in the same write.
 *
 *   `ctx.tokens` supplies the random bytes for the tracking and quote-approval
 *   tokens, because a random source is exactly what a pure module has not got.
 *
 * `KhaytPricing` and `KhaytCalculatorCost` are consulted through globals the way
 * every sibling module is: they are present in both apps, and a build without
 * them should fail loudly here rather than quietly price a job at zero.
 */
(function (global) {

  const ctxOf = (ctx) => (ctx && typeof ctx === 'object' ? ctx : {});
  const arrayOf = (v) => (Array.isArray(v) ? v : []);
  const num = (v, d) => {
    const n = +v;
    return Number.isFinite(n) ? n : d;
  };
  const positive = (v) => Math.max(0, num(v, 0));

  const pricing = () => (typeof globalThis !== 'undefined' ? globalThis.KhaytPricing : undefined);
  const calculatorCost = () => (typeof globalThis !== 'undefined' ? globalThis.KhaytCalculatorCost : undefined);
  const workingWeek = () => (typeof globalThis !== 'undefined' ? globalThis.KhaytWorkingWeek : undefined);
  /**
   * The money rules a deposit is judged by, however this file was loaded: as
   * globals in both apps, and by `require` under Node when nothing else
   * loaded them — so a test of this module alone reaches the same rule.
   */
  function sibling(name, file) {
    const g = typeof globalThis !== 'undefined' ? globalThis[name] : undefined;
    if (g) return g;
    if (typeof require !== 'function') return undefined;
    try { require(file); } catch (e) { return undefined; }
    return typeof globalThis !== 'undefined' ? globalThis[name] : undefined;
  }

  /**
   * What a deposit taken with a NEW order writes onto it.
   *
   * The deposit was written as `paidAmount` with a status from `deposit >=
   * price` — the PRE-TAX price. On a shop that adds tax on top, a 100 job at
   * 10% with a 100 deposit read `paid`, and because nothing said the payment
   * was judged against the gross, `settledBeforeTaxOnTop` grandfathered it as
   * settled: the 10 of tax was never billed. Now the deposit is clamped to
   * what the order is BILLED (price + tax there), stamped `paidGross: true`
   * the way `recordPayment` stamps every payment, and its status is
   * `KhaytOrderPayment.statusOf`'s — the one rule — with the shop's settings.
   */
  function depositFields(deposit, finalPrice, settings) {
    if (!(deposit > 0)) return { paymentStatus: 'unpaid', paidAmount: deposit };
    sibling('KhaytTax', './tax.js');
    const M = sibling('KhaytOrderMoney', './order-money.js');
    const P = sibling('KhaytOrderPayment', './order-payment.js');
    const ctx = { settings: settings || {} };
    const probe = { price: finalPrice, paidGross: true };
    const gross = (M && typeof M.orderGrossRaw === 'function') ? num(M.orderGrossRaw(probe, ctx), finalPrice) : finalPrice;
    const paid = +Math.min(deposit, Math.max(0, gross)).toFixed(2);
    probe.paidAmount = paid;
    const status = (P && typeof P.statusOf === 'function')
      ? P.statusOf(probe, ctx)
      : (paid >= gross ? 'paid' : 'partial');
    return { paymentStatus: status, paidAmount: paid, paidGross: true };
  }

  /** `YYYY-MM-DD` in the shop's own timezone — a due date is a local day. */
  function localDateStr(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function escapeRe(text) { return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  /**
   * The highest sequence this book already shows for a series, or 0.
   *
   * WHY THE BOOK AND NOT ONLY THE COUNTER. The counters (`invNumNext`,
   * `quoteNumNext`) live in `settings`, and settings never travel through
   * cloud sync (lib/cloud-inbox.js says why). Two computers on one book
   * therefore each kept their own counter, and both handed out
   * INV-2026-0042. Reading the numbers already in the book means a number
   * the other computer issued — once its job has synced here — is never
   * issued again on this one. Two computers that are offline at the same
   * moment can still both reach for the same next number; the id no longer
   * depends on that number being unique (`mintOrderId`), so that costs a
   * duplicated label at worst, never a job.
   *
   * `patterns` are anchored regexes whose first group is the sequence.
   * Only 1–6 digits count, so a phone- or LAN-minted id
   * (`INV-2026-<13-digit ms>-<hex>`) never drags a counter into the
   * trillions. Every job in the book is scanned: a pattern with the year in
   * it only matches that year's numbers, and a format with no {year} is one
   * series across all years (`allocateInvoice`).
   */
  function highestSeq(orders, patterns, fields) {
    let max = 0;
    for (const o of arrayOf(orders)) {
      if (!o || typeof o !== 'object') continue;
      for (const f of fields) {
        const v = o[f];
        if (typeof v !== 'string' || !v) continue;
        for (const re of patterns) {
          const m = re.exec(v);
          if (m) { const n = parseInt(m[1], 10); if (n > max) max = n; }
        }
      }
    }
    return max;
  }

  /** Every number voided on a job (`voidedNumbers`, and what each replaced), as `{ invoiceNumber }` records for the scan. */
  function spentNumbers(orders) {
    const out = [];
    for (const o of arrayOf(orders)) {
      if (!o || typeof o !== 'object' || !Array.isArray(o.voidedNumbers)) continue;
      for (const v of o.voidedNumbers) {
        if (v && typeof v.number === 'string' && v.number) out.push({ invoiceNumber: v.number });
        if (v && typeof v.replaced === 'string' && v.replaced) out.push({ invoiceNumber: v.replaced });
      }
    }
    return out;
  }

  /** `{prefix}-{year}-{seq4}` as a regex capturing the sequence, or null. */
  function formatPattern(fmt, prefix, year) {
    const pieces = String(fmt).split(/(\{prefix\}|\{year\}|\{seq4\})/);
    if (pieces.indexOf('{seq4}') === -1) return null;
    let re = '^';
    for (const piece of pieces) {
      if (piece === '{prefix}') re += escapeRe(prefix);
      else if (piece === '{year}') re += escapeRe(year);
      else if (piece === '{seq4}') re += '(\\d{1,6})';
      else re += escapeRe(piece);
    }
    return new RegExp(re + '$');
  }

  /** An id or job number in a `${prefix}-${year}-${seq}` series, tagged or not. */
  function seriesPattern(prefix, year) {
    return new RegExp('^' + escapeRe(prefix) + '-' + escapeRe(year) + '-(\\d{1,6})(?:-[0-9a-z]{4})?$');
  }

  /**
   * The counter, moved past every number the book already holds this year.
   * Never moves it backwards: a shop that set its counter ahead keeps that.
   */
  function catchUpInvoiceCounter(settings, year, orders) {
    if (!orders) return;
    const prefix = settings.invNumPrefix || 'INV';
    const fmt = settings.invNumFormat || '{prefix}-{year}-{seq4}';
    const numbered = formatPattern(fmt, prefix, year);
    // A format with {year} in it only matches this year's numbers, so the scan
    // is this year's by construction. A format WITHOUT one (`{prefix}-{seq4}`)
    // is one series that never restarts (`allocateInvoice`), so every year's
    // numbers count: limiting it to this year handed 2027 INV-0001 when 2026
    // had already printed INV-0001 … INV-0057.
    // A number VOIDED as a duplicate, or REPLACED by the renumber tool, was given once: it is never
    // given again (Fable H1 on #3520: a voided INV-2027-0001 was handed to the next job).
    let seen = numbered ? highestSeq(arrayOf(orders).concat(spentNumbers(orders)), [numbered], ['invoiceNumber', 'invoiceNum', 'renumberedFrom']) : 0;
    // A plain job's id and job number carry the same sequence under the
    // shop's own prefix (`invPrefix`), which differs from `invNumPrefix` the
    // moment a shop changes one of them.
    seen = Math.max(seen, highestSeq(orders, [seriesPattern(settings.invPrefix || 'INV', year)], ['jobNumber', 'id']));
    if (seen >= (settings.invNumNext || 1)) settings.invNumNext = seen + 1;
  }

  /**
   * The next formal invoice number, advancing the counter — and its bare
   * four-digit sequence, which a new job's number is built from.
   */
  function allocateInvoice(settings, year, orders) {
    const fmt = settings.invNumFormat || '{prefix}-{year}-{seq4}';
    // The January reset is what "{year}-0001" promises, and ONLY that: the
    // year in the number keeps INV-2026-0001 and INV-2027-0001 apart. A format
    // with no {year} has nothing to keep them apart, so resetting it printed
    // a second INV-0001 — a duplicate tax-invoice number — every January.
    if (fmt.indexOf('{year}') !== -1 && (settings.invNumYear || year) !== year) {
      settings.invNumYear = year;
      settings.invNumNext = 1;
    }
    catchUpInvoiceCounter(settings, year, orders);
    const prefix = settings.invNumPrefix || 'INV';
    const seq4 = String(settings.invNumNext || 1).padStart(4, '0');
    const number = fmt.replace('{prefix}', prefix).replace('{year}', year).replace('{seq4}', seq4);
    settings.invNumNext = (settings.invNumNext || 1) + 1;
    settings.invNumYear = year;
    return { number, seq4 };
  }

  /**
   * The next formal invoice number, advancing the counter.
   *
   * The counter resets on 1 January, which is what "{year}-0001" promises —
   * for a format WITH {year} in it. A format without one never resets: its
   * numbers carry no year to tell 2026's INV-0001 from 2027's. A shop that
   * keeps its own format gets it honoured; the default is the one every
   * existing invoice already carries.
   *
   * `orders`, when given, is the book: the counter first moves past every
   * number already in it (see `highestSeq`), so a number another computer
   * issued is not issued twice. Every caller that has the book should pass it.
   */
  function allocateInvoiceNumber(settings, year, orders) {
    return allocateInvoice(settings, year, orders).number;
  }

  /**
   * A new job's id: its readable number plus a short random tag.
   *
   * THE BUG THIS EXISTS FOR. The id used to BE the readable number,
   * `INV-2026-0042`, drawn from a counter each computer keeps for itself. Two
   * computers on one book both created INV-2026-0042, and when they synced,
   * the merge (lib/sync.js `applyDeltas`) saw one id and kept one record — a
   * whole job, with its payments and parts, silently replaced by another.
   *
   * The id is the key every other record points at (payments, credit notes,
   * portal and tracking links, the phone, the LAN API), so it must be unique
   * on its own, without asking the other computer. Four characters from a
   * 32-letter alphabet is about a million to one per same-numbered pair, and
   * same-numbered pairs are already rare because the counter reads the book.
   *
   * The readable number is kept whole in front, so every screen that shows
   * the id still shows the number the shop knows, and it is also stored on
   * its own as `jobNumber` — which is what an invoice prints (see
   * lib/invoice-document.js `documentNumber`). Ids already in a book are
   * never touched: they are referenced from everywhere.
   *
   * `bytes` is the random source (`ctx.tokens.id`), for the same reason the
   * tracking token takes one; without it `Math.random` is used.
   */
  const ID_TAG_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
  function idTag(bytes) {
    let out = '';
    for (let k = 0; k < 4; k++) {
      const b = bytes && bytes.length > k ? (Number(bytes[k]) & 0xff) : Math.floor(Math.random() * 256);
      out += ID_TAG_ALPHABET[b & 31];
    }
    return out;
  }
  function mintOrderId(jobNumber, bytes) { return `${jobNumber}-${idTag(bytes)}`; }

  /**
   * An offline job's id: `${prefix}-${year}-<ms since 1970>-<4 hex>`, exactly as the phone's offline
   * New order mints it (iOS `BookWriter.orderRecord`). No counter, nothing two devices hand out
   * twice. `bytes[0..1]` are the hex (`ctx.tokens.id`); without them, `Math.random`.
   */
  function offlineOrderId(prefix, year, now, bytes) {
    let hex = '';
    for (let k = 0; k < 2; k++) {
      const b = bytes && bytes.length > k ? (Number(bytes[k]) & 0xff) : Math.floor(Math.random() * 256);
      hex += b.toString(16).padStart(2, '0');
    }
    return `${prefix}-${year}-${now.getTime()}-${hex}`;
  }

  /**
   * The reference a person reads for a job: `jobNumber`, else the id. Every
   * screen, page, message and log line a person reads shows this; the id
   * stays the key. renderer/util.js `jobRef` and the Mac's `Order.reference`
   * are the same rule.
   */
  function jobRef(order) {
    if (!order || typeof order !== 'object') return '';
    return String((typeof order.jobNumber === 'string' && order.jobNumber) || order.id || '');
  }

  /**
   * Whether this job BEGAN AS A QUOTE, so its invoice is numbered by the
   * invoice counter rather than by its id.
   *
   * The markers are the customer's yes — `quoteAcceptedAt` (the shop pressed
   * Approve) or `clientApprovedAt` (the customer did, online) — or an id that
   * still wears the quote prefix. `hasQuote` is NOT one: a job held On hold
   * with a quote attached is a quote still waiting for its answer (the
   * approval page offers the Approve button for exactly that shape), and
   * counting it would number an invoice nobody has agreed to.
   *
   * A job that was never a quote is numbered by its id, which `newOrder`
   * builds from `settings.invPrefix` — the prefix the shop set — while the
   * invoice counter runs on `invNumPrefix`. The two differ the moment a shop
   * changes one, so a plain job must keep printing its id.
   */
  function beganAsQuote(order, settings) {
    if (!order || typeof order !== 'object') return false;
    if (order.quoteAcceptedAt || order.clientApprovedAt) return true;
    const prefix = ((settings && settings.quotePrefix) || 'QUO') + '-';
    return typeof order.id === 'string' && order.id.startsWith(prefix);
  }

  /**
   * A quote still waiting for the customer: in the quote column, or held On
   * hold with its quote attached and no yes recorded.
   */
  function awaitingApproval(order) {
    if (!order || typeof order !== 'object') return false;
    if (order.status === 'quote') return true;
    return order.status === 'on_hold' && !!order.hasQuote
      && !order.quoteAcceptedAt && !order.clientApprovedAt;
  }

  /**
   * Whether this job is owed an invoice number it does not have.
   *
   * A quote is created WITHOUT one (`newOrder` leaves `invoiceNum` null so a
   * quote never consumes a number the tax authority will ask about), and the
   * number is meant to arrive when the customer says yes. On the Mac nothing
   * gave it one — the approve paths stamped `quoteAcceptedAt` and moved on —
   * so an accepted quote was invoiced under its quote id, `QUO-…`.
   *
   * Owed when the job is not a quote still waiting for its answer
   * (`awaitingApproval`), was not cancelled, has neither spelling of the
   * number, and `beganAsQuote` — or carries `numberOwed` (a job a phone made
   * offline, Dev Hub Dec 18: its number comes from the computer that owns the
   * counter, `numberOnArrival`). Any other job that was never a quote is left
   * alone — its id IS its invoice number, and an older phone job, whose
   * invoice may already have gone out under that id, is never renumbered.
   */
  function invoiceNumberOwed(order, settings) {
    if (!order || typeof order !== 'object') return false;
    if (order.status === 'cancelled' || awaitingApproval(order)) return false;
    if (hasInvoiceNumber(order)) return false;
    return owedTo(order) != null || beganAsQuote(order, settings);
  }

  /** A computer's own id (lib/main/linked-folders.js computerId, the Mac's linkedComputerId). */
  const COMPUTER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

  /**
   * The computer a phone job's number is owed BY: `numberOwed` names it (Dev Hub, Dec 18), the one the
   * phone is paired with, whose counter the number comes from. Only that computer numbers the job
   * (`ensureInvoiceNumber`'s `opts.computer`); every other one keeps the number once it arrives. Null
   * for a job with no such mark.
   */
  function owedTo(order) {
    const v = order && typeof order === 'object' ? order.numberOwed : undefined;
    return typeof v === 'string' && COMPUTER_ID_RE.test(v) ? v : null;
  }

  /**
   * Give an accepted quote its invoice number, once.
   *
   * Writes both spellings (`invoiceNum` and `invoiceNumber`, as `newOrder`
   * does) onto `order` and advances `settings`' counter, in place. Returns the
   * number given, or null when none was owed — so a second call, or a call on
   * a job that already has one, changes nothing.
   *
   * The caller must run this INSIDE the store's write, on the newest book: the
   * counter is a read-modify-write, and two approvals that each read the same
   * `invNumNext` would print one number on two invoices. `orders`, the book,
   * moves the counter past numbers already in it (`allocateInvoiceNumber`).
   */
  function ensureInvoiceNumber(order, settings, year, orders, clients, opts) {
    // A PHONE JOB IS NUMBERED ONLY BY THE COMPUTER IT NAMES (`owedTo`): `opts.computer` is the caller's
    // own id. A caller that names none (an approval, a quote moved on, an invoice drawn) never numbers
    // one, nor does any other computer, whose counter would give a second sequence's number. A computer
    // the shop chose to number it instead (the named one retired) says so with `opts.adopt`.
    const o = opts && typeof opts === 'object' ? opts : {};
    const owner = owedTo(order);
    // A quote's yes does not lift this (Fable, #3446 re-review): a marked job, quote or not, is the
    // owner's to number, or an explicit adopt's.
    if (owner != null && o.adopt !== true && o.computer !== owner
      && invoiceNumberOwed(order, settings)) return null;
    if (!invoiceNumberOwed(order, settings)) {
      // Numbered while the settings were LOST (lib/invoice-document.js stampInvoiceTax held it): stamp
      // it now, when its number is next asked for — with real settings; still lost, it stays held.
      if (order && typeof order === 'object' && order.invoiceTaxHeld && !order.invoiceTax
        && hasInvoiceNumber(order)) stampIssued(order, settings, clients);
      return null;
    }
    // A PHONE JOB NUMBERED LATE IS ISSUED THE DAY IT IS NUMBERED (Dev Hub for Turki, Dec 21): its
    // number's year is that day's, never the day the phone made it, so a job made Dec 30 and numbered
    // Jan 2 is INV-2027-…, dated Jan 2 (lib/payment-terms.js invoiceDate reads `issueDate`), and never
    // lands in a quarter already filed. `opts.now` is the moment (ms or ISO); the clock without one.
    // Without a moment (an older caller) the caller's year stands, and the day is the clock's.
    let at = null;
    if (owner != null) {
      at = issueMoment(o.now);
      if (o.now != null && o.now !== '') year = at.getFullYear();
    }
    const n = allocateInvoiceNumber(settings, year, orders);
    order.invoiceNum = n;
    order.invoiceNumber = n;
    // NUMBERED ON ARRIVAL (PR C found the gap): the marker goes, and what it meant stays, so the paper
    // prints this number and not the phone's id (lib/invoice-document.js documentNumber). Kept across
    // sync with the number (keepIssuedFromDisk).
    if (owner != null) order.numberedOnArrival = true;
    delete order.numberOwed;
    stampNewlyIssued(order, settings, clients);
    if (at) {
      // When, and by which computer: what decides between two numbers given to one job by two
      // computers (keepNumbers), the first issued being the one that stands.
      order.issueDate = localDay(at);
      order.issuedAt = at.toISOString();
      const by = typeof o.by === 'string' && COMPUTER_ID_RE.test(o.by) ? o.by
        : (typeof o.computer === 'string' && COMPUTER_ID_RE.test(o.computer) ? o.computer : null);
      if (by) order.numberedBy = by; else delete order.numberedBy;
    } else stampNumbered(order, o.now, o.by || o.computer);
    return n;
  }

  /**
   * When a number was given to any other job, and by which computer (`by`, its id; none when not known): what
   * decides between two numbers given to one job by two computers (keepNumbers). No `issueDate`: the day on
   * its paper is the acceptance's, as before.
   */
  function stampNumbered(order, now, by) {
    order.issuedAt = issueMoment(now).toISOString();
    if (typeof by === 'string' && COMPUTER_ID_RE.test(by)) order.numberedBy = by; else delete order.numberedBy;
  }

  /** `now` (ms, ISO or Date) as a Date; the clock when it is missing or not a time. */
  function issueMoment(now) {
    const d = now instanceof Date ? new Date(now.getTime()) : (now != null && now !== '' ? new Date(now) : null);
    return d && Number.isFinite(d.getTime()) ? d : new Date();
  }

  /** The shop's own calendar day of `d`, YYYY-MM-DD (local time, as every day in the book). */
  function localDay(d) {
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  /** What a late number carries about its issue: the day, the moment, the computer. */
  const ISSUE_DATE_FIELDS = ['issueDate', 'issuedAt', 'numberedBy'];

  /**
   * PHONE JOBS NUMBERED ON ARRIVAL (Dev Hub, Dec 18). A job a phone made offline carries
   * `numberOwed` (newOrder `ctx.numberOwed`); the first computer that sees it — a phone's changes
   * folded, or the cloud's book merged — gives it the next number here, by the one rule
   * (`ensureInvoiceNumber`). Run INSIDE that computer's write, on the newest book, by the computer
   * that owns the counter: `book.settings` is advanced in place and `book.printLog` gets the numbered
   * jobs as new objects. Oldest first (the log is newest first), so the numbers follow the order the
   * jobs were made in. Returns the ids numbered, in that order.
   *
   * `opts.only` (ids): number ONLY these, the jobs this write brought in (Dev Hub for Turki, Dec 21).
   * Swept over the whole book, a phone's edit to one job numbered every job there waiting on this
   * computer, among them one a computer that stood in for it (adopt) had numbered meanwhile, while
   * this one was away and its book stale. `opts.now`: the moment of the write (the issue day).
   */
  function numberOnArrival(book, year, computer, opts) {
    if (typeof computer !== 'string' || !COMPUTER_ID_RE.test(computer)) return [];
    if (!book || typeof book !== 'object' || !Array.isArray(book.printLog)) return [];
    if (!book.settings || typeof book.settings !== 'object') return [];
    const op = opts && typeof opts === 'object' ? opts : {};
    const only = Array.isArray(op.only) || op.only instanceof Set ? new Set([...op.only].map((x) => String(x))) : null;
    const log = book.printLog;
    const given = [];
    for (let i = log.length - 1; i >= 0; i--) {
      const o = log[i];
      if (!o || typeof o !== 'object' || owedTo(o) !== computer || !invoiceNumberOwed(o, book.settings)) continue;
      if (only && !only.has(String(o.id))) continue;
      const next = Object.assign({}, o);
      if (ensureInvoiceNumber(next, book.settings, year, log, book.clients, { computer, now: op.now }) == null) continue;
      log[i] = next;
      given.push(next.id);
    }
    return given;
  }

  /**
   * A MARKER IS HONOURED ONLY ON A JOB NEW TO THE BOOK, OR ONE ALREADY MARKED (Fable, #3446 re-review).
   * An edit that adds `numberOwed` to a job the book held unmarked (an older job, whose invoice may
   * have gone out under its id) would have it numbered again. `held` is the log BEFORE the edit was
   * taken in (only `id` and `numberOwed` are read); `log` the log after, changed in place: such a
   * job's marker is dropped. Returns the ids unmarked.
   */
  function dropAddedMarkers(log, held) {
    if (!Array.isArray(log) || !Array.isArray(held)) return [];
    const was = new Map();
    for (const o of held) if (o && typeof o === 'object' && o.id != null && !was.has(String(o.id))) was.set(String(o.id), o);
    const dropped = [];
    for (let i = 0; i < log.length; i++) {
      const o = log[i];
      if (!o || typeof o !== 'object' || o.id == null || !Object.prototype.hasOwnProperty.call(o, 'numberOwed')) continue;
      const w = was.get(String(o.id));
      if (!w || owedTo(w) != null) continue;
      const next = Object.assign({}, o);
      delete next.numberOwed;
      log[i] = next;
      dropped.push(o.id);
    }
    return dropped;
  }

  /**
   * A phone job is offered for another computer to number only a day after THIS computer first saw
   * it waiting (Dev Hub, Dec 20; Fable on #3497). Not a day after the phone made it: a phone offline
   * for two days would make its jobs adoptable the moment they arrive, while the computer they name,
   * alive but behind, may number them too.
   */
  const ADOPT_AFTER_MS = 24 * 60 * 60 * 1000;

  const DAYS_IN = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  function realDay(y, m, d) {
    if (m < 1 || m > 12 || d < 1) return false;
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    return d <= (m === 2 && leap ? 29 : DAYS_IN[m - 1]);
  }
  const ISO_ZONED_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|([+-])(\d{2}):(\d{2}))$/;
  const PLAIN_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  /**
   * A time written as toISOString writes it, or with an offset, in ms; null for anything else. Read
   * by hand, not Date.parse, which rolls 2026-02-30 into March and takes 24:00: every engine (and the
   * Mac's port) reads the same instant. Seconds may be left out; a fraction of 1 to 9 digits is cut to
   * whole milliseconds.
   */
  function isoMs(str) {
    const m = typeof str === 'string' ? ISO_ZONED_RE.exec(str) : null;
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5], sec = m[6] == null ? 0 : +m[6];
    if (!realDay(y, mo, d) || h > 23 || mi > 59 || sec > 59) return null;
    const ms = m[7] == null ? 0 : +(m[7] + '00').slice(0, 3);
    let off = 0;
    if (m[8] !== 'Z') {
      const oh = +m[10], om = +m[11];
      if (oh > 23 || om > 59) return null;
      off = (m[9] === '-' ? -1 : 1) * (oh * 60 + om) * 60000;
    }
    return Date.UTC(y, mo - 1, d, h, mi, sec, ms) - off;
  }
  /** YYYY-MM-DD at 00:00 UTC, in ms; null for anything else, an impossible day included. */
  function dateMs(str) {
    const m = typeof str === 'string' ? PLAIN_DATE_RE.exec(str) : null;
    if (!m || !realDay(+m[1], +m[2], +m[3])) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  }

  /**
   * When a job was made, in ms: its `timestamp` (isoMs), else its `date` (dateMs). Null when it
   * carries neither. Shown ("waiting since"), never the gate: the gate is when this computer first
   * saw the job (`markSeen`).
   */
  function madeAt(order) {
    if (!order || typeof order !== 'object') return null;
    const ts = isoMs(order.timestamp);
    return ts != null ? ts : dateMs(order.date);
  }

  /** A Date from any realm (a window's, a VM's, the Mac's JSContext), or ms; NaN for anything else. */
  function msOf(now) {
    return now != null && typeof now === 'object' && typeof now.getTime === 'function' ? now.getTime() : (typeof now === 'number' ? now : NaN);
  }

  /** A job waiting for ANOTHER computer's number: the ones `adoptable` lists. */
  function waitingOnAnother(o, self, settings) {
    if (!o || typeof o !== 'object' || o.id == null) return null;
    const c = owedTo(o);
    return c == null || c === self || !invoiceNumberOwed(o, settings) ? null : c;
  }

  /**
   * WHEN THIS COMPUTER FIRST SAW EACH JOB WAITING ON ANOTHER (Fable on #3497). `seen` is this
   * computer's own record, `{ [job id]: ms }`, kept outside the synced book (a book is the same on
   * every computer; first sight is not). Every such job in `book` not yet in it is stamped `now`
   * (a job already waiting when this shipped included: never its creation time); a job no longer
   * waiting on another is dropped. Returns `{ seen, changed }`, a new object; `seen` is not changed.
   */
  function markSeen(seen, book, self, now) {
    const at = msOf(now);
    const was = seen && typeof seen === 'object' && !Array.isArray(seen) ? seen : {};
    const log = book && typeof book === 'object' && Array.isArray(book.printLog) ? book.printLog : [];
    const settings = book && book.settings && typeof book.settings === 'object' ? book.settings : {};
    const out = {};
    let changed = false;
    for (const o of log) {
      if (waitingOnAnother(o, self, settings) == null) continue;
      const k = String(o.id);
      if (Object.prototype.hasOwnProperty.call(out, k)) continue;
      const t = was[k];
      if (typeof t === 'number' && Number.isFinite(t)) out[k] = t;
      else if (Number.isFinite(at)) { out[k] = at; changed = true; }
    }
    for (const k of Object.keys(was)) if (!Object.prototype.hasOwnProperty.call(out, k)) changed = true;
    return { seen: out, changed };
  }

  /**
   * PHONE JOBS THIS COMPUTER MAY NUMBER INSTEAD (adopt; Dev Hub for Turki, Dec 20, Figma 396-151). A
   * job a phone made offline waits for the computer it names (`owedTo`); when that computer is gone,
   * the shop may number them here (`ensureInvoiceNumber` `opts.adopt`). One row per computer named
   * that is not `self`, in the order the log first reaches it, oldest job first:
   *   { computer, label, waiting, ready, since }
   * `label` what that computer called itself on its linked folders (`linked`, the shop's linked-folder
   * entries `{ path, computer, label }`, the last one that names it), else null; `waiting` the jobs
   * still owed by it; `ready` the ids among them this computer first saw (`seen`, from `markSeen`) a
   * day or more before `now`, oldest first, as `numberOnArrival` numbers (a job not in `seen` has not
   * been seen yet, so is not ready); `since` the oldest time a job was made (`madeAt`, ISO) or null.
   * `linked` is handed in by the caller, not read from `book.settings`: the linked folders sit in a
   * settings key the Mac keeps out of its rules (RuleSettingsGuardTests), and only the label needs it.
   */
  function adoptable(book, self, now, seen, linked) {
    const log = book && typeof book === 'object' && Array.isArray(book.printLog) ? book.printLog : [];
    const settings = book && book.settings && typeof book.settings === 'object' ? book.settings : {};
    const at = msOf(now);
    const firstSeen = seen && typeof seen === 'object' && !Array.isArray(seen) ? seen : {};
    const rows = new Map();
    const first = new Map();
    for (let i = log.length - 1; i >= 0; i--) {
      const o = log[i];
      const c = waitingOnAnother(o, self, settings);
      if (c == null) continue;
      let row = rows.get(c);
      if (!row) { row = { computer: c, label: null, waiting: 0, ready: [], since: null }; rows.set(c, row); }
      row.waiting++;
      const t = madeAt(o);
      if (t != null && (!first.has(c) || t < first.get(c))) first.set(c, t);
      const s = firstSeen[String(o.id)];
      if (typeof s === 'number' && Number.isFinite(s) && Number.isFinite(at) && at - s >= ADOPT_AFTER_MS) row.ready.push(o.id);
    }
    const folders = Array.isArray(linked) ? linked : [];
    for (const row of rows.values()) {
      row.since = first.has(row.computer) ? new Date(first.get(row.computer)).toISOString() : null;
      for (const e of folders) {
        if (e && typeof e === 'object' && e.computer === row.computer && typeof e.label === 'string' && e.label.trim() !== '') row.label = e.label.trim();
      }
    }
    return [...rows.values()];
  }

  /**
   * Number `ids`, jobs owed by `computer`, on this computer (`self`), as the shop chose. Run INSIDE
   * this computer's write, on the newest book, like `numberOnArrival`: `book.settings` is advanced in
   * place and `book.printLog` gets the numbered jobs as new objects, oldest first. Only jobs still
   * `ready` for that computer on THIS book (`seen` as in `adoptable`) are numbered (one numbered
   * meanwhile, cancelled, back in the quote column, or not yet a day in sight, is left); `ids` must
   * name them: nothing is numbered that the shop was not shown. Returns [{ id, number }] in order.
   */
  function adopt(book, self, computer, ids, year, now, seen) {
    if (typeof computer !== 'string' || !COMPUTER_ID_RE.test(computer) || computer === self) return [];
    if (!book || typeof book !== 'object' || !Array.isArray(book.printLog)) return [];
    if (!book.settings || typeof book.settings !== 'object' || !Array.isArray(ids)) return [];
    const row = adoptable(book, self, now, seen).find((r) => r.computer === computer);
    if (!row) return [];
    const asked = new Set(ids.map((x) => String(x)));
    const pick = new Set(row.ready.map((x) => String(x)).filter((x) => asked.has(x)));
    const log = book.printLog;
    const given = [];
    for (let i = log.length - 1; i >= 0 && pick.size; i--) {
      const o = log[i];
      if (!o || typeof o !== 'object' || o.id == null || !pick.has(String(o.id))) continue;
      const next = Object.assign({}, o);
      if (ensureInvoiceNumber(next, book.settings, year, log, book.clients, { adopt: true, by: self, now }) == null) continue;
      log[i] = next;
      pick.delete(String(o.id));
      given.push({ id: next.id, number: next.invoiceNumber || next.invoiceNum });
    }
    return given;
  }

  /**
   * THE NUMBER IS WRITE-ONCE ACROSS SYNC (Dev Hub, Dec 18). A device that edits a job before it has
   * pulled the number a computer gave it sends the whole job back without one; whichever host takes
   * that edit in (a fold, a merge) keeps the number and issue stamp the book held
   * (`keepIssuedFromDisk`, the window-save rule). `held` is the log BEFORE the edit was taken in;
   * `log` the log after, changed in place. ANY copy without a number is kept from, marked or not
   * (Dev Hub for Turki, #3446 re-review: write-once): a stale unmarked copy dropped INV-0008 and left
   * a gap. A number another computer CHANGED (the renumber tool) arrives as a number and is taken as
   * it comes. Returns the ids kept.
   *
   * TWO NUMBERS FOR ONE JOB (Dev Hub for Turki, Dec 21; Fable on #3520; any job since Dec 24, not only a
   * phone's). Two computers each numbered it: one stood in for the other (adopt), or a quote was approved
   * on both before they synced. One stands on every computer, whichever copy arrives first
   * (`settleTwoNumbers`), and the other is written down on the job, VOIDED as a duplicate
   * (`voidedNumbers`), never given again (`catchUpInvoiceCounter` reads it), so it shows as a gap; it
   * waits for the owner's OK (`voidedToCheck`). Not settled (`twoNumbers`): one copy is the other
   * RENUMBERED (its `renumberedFrom` names the other's number), or one computer's own two numbers
   * (the same `issuedAt` and `numberedBy`, which the renumber tool keeps); those are taken as they
   * come, as before. A renumbered copy meeting ANOTHER computer's number is settled like any other
   * (Fable's re-check on #3520: skipping every renumbered copy lost numbers unrecorded).
   *
   * A VOIDED NUMBER NEVER COMES BACK, on any path (Fable L10): a copy carrying a number voided on
   * either copy is settled, whatever its flag or `renumberedFrom`, so the number not voided stands.
   *
   * `opts.incoming`: the records the write brought, as they came. A copy that LOST on rev (the book's
   * stood) is still compared, so its number is voided here too and not only on a device that still
   * holds it (Fable L9). `opts.settled`: an array the ids settled are pushed to, for the notice.
   *
   * A SAME-NUMBER copy that lacks the flag or the issue fields (an older device's) gets them back from
   * the book's (Fable L8, #3493).
   */
  function keepNumbers(log, held, opts) {
    if (!Array.isArray(log) || !Array.isArray(held)) return [];
    const op = opts && typeof opts === 'object' ? opts : {};
    const settled = Array.isArray(op.settled) ? op.settled : [];
    const incoming = Array.isArray(op.incoming) ? op.incoming.filter((r) => r && typeof r === 'object' && r.id != null) : [];
    const was = new Map();
    for (const o of held) if (o && typeof o === 'object' && o.id != null && hasInvoiceNumber(o) && !was.has(String(o.id))) was.set(String(o.id), o);
    const kept = [];
    const keep = (id) => { if (!kept.includes(id)) kept.push(id); };
    // A job never numbered can have been sent or credited too (an older job, invoiced under its id).
    const proof = (i, other) => {
      const next = Object.assign({}, log[i]);
      if (carryProof(next, log[i], other)) { log[i] = next; keep(next.id); }
    };
    const bare = new Map();
    for (const o of held) if (o && typeof o === 'object' && o.id != null && !hasInvoiceNumber(o) && !bare.has(String(o.id))) bare.set(String(o.id), o);
    // Reported (for the notice) only when a number is voided that neither copy had voided yet: a
    // stale copy meeting the settled job again changes nothing the owner has not seen.
    const settle = (i, other) => {
      const had = new Set(mergeVoided(log[i].voidedNumbers, other.voidedNumbers).map((v) => v.number));
      log[i] = settleTwoNumbers(log[i], other);
      keep(log[i].id);
      const fresh = (log[i].voidedNumbers || []).some((v) => !had.has(v.number));
      if (fresh && !settled.includes(log[i].id)) settled.push(log[i].id);
    };
    // TWO NUMBERS NOT SETTLED (a renumber and the copy it came from, or one computer's own change) are
    // taken by rev, except that a renumber stands over the copy it came from (`renumberOf`). The one that
    // does not stand is WRITTEN DOWN (the gossip check on #3520): as the standing copy's `renumberedFrom`,
    // or else voided as `renumbered`.
    const record = (i, from) => {
      if (!hasInvoiceNumber(log[i]) || !hasInvoiceNumber(from) || numberOf(log[i]) === numberOf(from)) return;
      let other = from;
      if (renumberOf(from, log[i])) {
        // A NUMBER THE SHOP CHANGED IS NOT CHANGED BACK by an edit made on a copy from before (Dev Hub, Dec 24):
        // the paper with the new number may be with the customer, and the old one is mostly another job's too.
        other = log[i];
        log[i] = withNumberOf(other, from);
        keep(from.id);
      }
      const cur = log[i];
      // Sent under either number: the job was sent, whichever copy is kept.
      const sent = Object.assign({}, cur);
      if (carryProof(sent, cur, other)) { log[i] = sent; keep(cur.id); }
      if (String(cur.renumberedFrom || '') === numberOf(other)) return;
      const row = { number: numberOf(other), reason: 'renumbered' };
      if (typeof other.numberedBy === 'string') row.by = other.numberedBy;
      if (typeof other.issuedAt === 'string') row.issuedAt = other.issuedAt;
      markUsed(row, other);
      // The number IT replaced is written down with it, as a settled one's is (gossip check, Dec 24).
      if (typeof other.renumberedFrom === 'string' && other.renumberedFrom && other.renumberedFrom !== numberOf(cur)) row.replaced = other.renumberedFrom;
      // RESET ON PURPOSE (Dev Hub, Dec 24): the standing number came from the renumber tool, and the other
      // copy is the job from before it. Not a second number: written down, with nothing to check.
      if (!bothArrived(cur, other) && cur.renumberedFrom && (!other.renumberedFrom || oneIssue(cur, other))) row.ok = true;
      const had = new Set(mergeVoided(cur.voidedNumbers, other.voidedNumbers).map((v) => v.number));
      log[i] = Object.assign({}, log[i], { voidedNumbers: mergeVoided(cur.voidedNumbers, [row]) });
      keep(cur.id);
      if (row.ok !== true && !had.has(row.number) && !settled.includes(cur.id)) settled.push(cur.id);
    };
    for (let i = 0; i < log.length; i++) {
      const o = log[i];
      if (!o || typeof o !== 'object' || o.id == null) continue;
      const w = was.get(String(o.id));
      if (!w) { if (bare.has(String(o.id))) proof(i, bare.get(String(o.id))); continue; }
      if (hasInvoiceNumber(o) && numberOf(o) !== numberOf(w)) {
        if (toSettle(o, w)) settle(i, w);
        else record(i, w);   // the renumber tool's: taken as it comes, the other number written down
        continue;
      }
      if (hasInvoiceNumber(o)) {
        // THE SAME NUMBER WITHOUT THE FLAG OR THE ISSUE FIELDS (a copy from a device that never had
        // them): they come back, or the paper prints the phone's id again (Fable, #3493), or the
        // issue moment that decides between two numbers is lost (Fable L8).
        let next = null;
        if (w.numberedOnArrival === true && o.numberedOnArrival !== true) next = Object.assign({}, o, { numberedOnArrival: true });
        // Both carry an issue moment, and they differ: the first one's, whichever copy arrives first.
        const both = typeof o.issuedAt === 'string' && o.issuedAt && typeof w.issuedAt === 'string' && w.issuedAt && o.issuedAt !== w.issuedAt;
        const from = both && issueOrder(w, o) < 0 ? w : null;
        for (const k of ISSUE_DATE_FIELDS) {
          if (from) {
            if (from[k] !== (next || o)[k]) { next = next || Object.assign({}, o); if (from[k] === undefined) delete next[k]; else next[k] = from[k]; }
          } else if ((next || o)[k] === undefined && typeof w[k] === 'string' && w[k]) { next = next || Object.assign({}, o); next[k] = w[k]; }
        }
        // And what says the number was used: a copy edited elsewhere since doesn't undo a send.
        const proved = next || Object.assign({}, o);
        if (carryProof(proved, o, w)) next = proved;
        if (next) { log[i] = next; keep(o.id); }
        continue;
      }
      log[i] = keepIssuedFromDisk(o, w);
      keep(o.id);
      proof(i, w);
    }
    // THE COPY THAT LOST ON REV (Fable L9): the book's job stood, but the edit's copy carried another
    // number for it; compared all the same, so its number is voided here.
    const at = new Map();
    log.forEach((o, i) => { if (o && typeof o === 'object' && o.id != null && !at.has(String(o.id))) at.set(String(o.id), i); });
    for (const r of incoming) {
      const i = at.get(String(r.id));
      if (i === undefined) continue;
      const cur = log[i];
      if (toSettle(cur, r)) settle(i, r);
      else if (!hasInvoiceNumber(cur) || !hasInvoiceNumber(r) || numberOf(cur) === numberOf(r)) proof(i, r);
      else record(i, r);
    }
    // A voided number written down on any copy stays written down (the edit's copy may predate it).
    const voidedFrom = new Map();
    for (const w of was.values()) if (Array.isArray(w.voidedNumbers) && w.voidedNumbers.length) voidedFrom.set(String(w.id), [w.voidedNumbers]);
    for (const r of incoming) {
      if (!Array.isArray(r.voidedNumbers) || !r.voidedNumbers.length) continue;
      const k = String(r.id);
      voidedFrom.set(k, (voidedFrom.get(k) || []).concat([r.voidedNumbers]));
    }
    for (let i = 0; i < log.length; i++) {
      const o = log[i];
      if (!o || typeof o !== 'object' || o.id == null || !hasInvoiceNumber(o)) continue;
      const lists = voidedFrom.get(String(o.id));
      if (!lists) continue;
      let both = o.voidedNumbers || [];
      for (const l of lists) both = mergeVoided(both, l);
      // No row is ever dropped here (Fable L10 on the re-check): a number voided anywhere is settled away
      // above, so the number that stands is in no list unless the data says otherwise, and then it stays.
      if (JSON.stringify(both) === JSON.stringify(o.voidedNumbers || [])) continue;
      log[i] = Object.assign({}, o, { voidedNumbers: both });
      keep(o.id);
    }
    return kept;
  }

  /** A job's invoice number, either spelling, as text ('' for none). */
  function numberOf(o) {
    return String((o && (o.invoiceNumber || o.invoiceNum)) || '');
  }

  /**
   * Two copies of one job, numbered by two computers with different numbers: to be settled. NOT when one is the other renumbered (its `renumberedFrom` names the other's number), nor
   * when both carry the same `issuedAt` and `numberedBy` (one computer's own change: the renumber tool
   * keeps both, so a renumber twice in a row is this case). Fable M5, narrowed on the re-check.
   * A job NOT numbered on arrival may have been numbered before the moment was kept. A copy the renumber
   * tool changed is then settled only when both say when they were numbered: without that nobody knows it was
   * two computers, and the number that stands is the one the edit brought, the other written down (`record`).
   */
  const bothArrived = (a, b) => a.numberedOnArrival === true && b.numberedOnArrival === true;
  const oneIssue = (a, b) => typeof a.issuedAt === 'string' && !!a.issuedAt && a.issuedAt === b.issuedAt
    && String(a.numberedBy || '') === String(b.numberedBy || '');
  function twoNumbers(a, b) {
    if (!hasInvoiceNumber(a) || !hasInvoiceNumber(b) || numberOf(a) === numberOf(b)) return false;
    if (!bothArrived(a, b) && (a.renumberedFrom || b.renumberedFrom) && !(a.issuedAt && b.issuedAt)) return false;
    if (String(a.renumberedFrom || '') === numberOf(b) || String(b.renumberedFrom || '') === numberOf(a)) return false;
    return !oneIssue(a, b);
  }

  /**
   * Is `a` the job of `b` after the renumber tool changed its number, `b` a copy from before it? An undone
   * renumber leaves the withdrawn number voided on the job (undoRenumber), which `toSettle` answers first.
   * Two that each claim the other came first answer nothing: rev decides, as before, or they would swap for ever.
   */
  function renumberOf(a, b) {
    if (String(b.renumberedFrom || '') === numberOf(a)) return false;
    return String(a.renumberedFrom || '') === numberOf(b) || (!!a.renumberedFrom && !b.renumberedFrom && oneIssue(a, b));
  }
  /** `job` with the number of `from`, another copy of it, and all that goes with the number. */
  function withNumberOf(job, from) {
    const next = Object.assign({}, job, { invoiceNumber: from.invoiceNumber || from.invoiceNum, invoiceNum: from.invoiceNum || from.invoiceNumber });
    for (const k of ['jobNumber', 'numberedOnArrival'].concat(ISSUE_DATE_FIELDS, ['renumberedFrom'])) { if (from[k] !== undefined) next[k] = from[k]; }
    takeIssueStamp(next, from);
    return next;
  }

  /** Two different numbers to settle: `twoNumbers`, or either is voided on either copy (Fable L10). */
  function toSettle(a, b) {
    if (!hasInvoiceNumber(a) || !hasInvoiceNumber(b) || numberOf(a) === numberOf(b)) return false;
    if (twoNumbers(a, b)) return true;
    const voided = new Set(mergeVoided(a.voidedNumbers, b.voidedNumbers).map((v) => v.number));
    return voided.has(numberOf(a)) || voided.has(numberOf(b));
  }

  /**
   * A number already on paper (Fable M2): its invoice was accepted by ZATCA, or a credit note against
   * it was issued (a note with `issuedAt` is frozen to that invoice), it was printed or shared with its tax
   * QR (`invoiceQr`, kept at the first), or it went to the shop's accounts. A printed invoice without a QR
   * leaves no trace in the book.
   */
  function numberUsed(o) {
    const u = usedIn(o);
    return u.accounts || u.zatca || u.notes || !!(o && o.invoiceQr && typeof o.invoiceQr === 'object');
  }
  const zatcaAccepted = (o) => !!o.zatcaSubmission && typeof o.zatcaSubmission === 'object' && o.zatcaSubmission.status === 'accepted';
  const issuedNote = (n) => !!n && typeof n === 'object' && !!n.issuedAt;
  /**
   * Where this job's OWN number was used. A proof brought over from a voided number says whose it is
   * (`accountingPushedFor`, `zatcaSubmittedFor`, a note's `forInvoice`): the job was sent and must not be
   * sent again, but the number that stands was not.
   */
  function usedIn(o) {
    if (!o || typeof o !== 'object') return { accounts: false, zatca: false, notes: false };
    const mine = (n) => !n || n === numberOf(o);
    return {
      accounts: !!o.accountingPushedAt && mine(o.accountingPushedFor),
      zatca: zatcaAccepted(o) && mine(o.zatcaSubmittedFor),
      notes: (Array.isArray(o.creditNotes) && o.creditNotes.some((n) => issuedNote(n) && mine(n.forInvoice))) || rowsOf(o.creditNotesUndone).some((u) => !!u.number),
    };
  }

  /**
   * THE PROOF THAT A NUMBER WAS USED TRAVELS WITH IT (Fable F1, Dev Hub Dec 24): what either copy says of the
   * accounts and ZATCA goes on `next`, in place, whichever copy the merge kept, so a job already sent is never
   * sent again and the used number still stands when a third computer's copy arrives. Of two proofs: the one of
   * the number that stands, then the earlier, so every computer ends with the same one.
   * Both copies' credit notes are joined: one missing from a copy is a copy made before it (an older phone's,
   * sent later). A note TAKEN BACK is in the job's second list, `creditNotesUndone` (keepUndone), which is only
   * ever added to: it is joined first, and no note in it comes back.
   * True when `next` changed.
   */
  function carryProof(next, a, b) {
    const was = JSON.stringify(next);
    const stands = numberOf(next);
    const ofCopy = (o, named) => String(named || numberOf(o) || stands);   // no number yet: the one the job has now
    const best = (rows) => rows.sort((x, y) => (y.own - x.own) || (x.at < y.at ? -1 : x.at > y.at ? 1 : 0) || (x.of < y.of ? -1 : x.of > y.of ? 1 : 0))[0];
    const proof = (o, of, at, value) => ({ own: +(of === stands), of, at: String(at || ''), value });
    const sent = best([a, b].filter((o) => o.accountingPushedAt).map((o) => proof(o, ofCopy(o, o.accountingPushedFor), o.accountingPushedAt, o.accountingPushedAt)));
    if (sent) {
      next.accountingPushedAt = sent.value;
      if (sent.own) delete next.accountingPushedFor; else next.accountingPushedFor = sent.of;
      delete next.accountingPushFailedAt; delete next.accountingPushError;
    }
    const reported = best([a, b].filter(zatcaAccepted).map((o) => proof(o, ofCopy(o, o.zatcaSubmittedFor), o.zatcaSubmission.at, o)));
    if (reported) {
      next.zatcaSubmission = JSON.parse(JSON.stringify(reported.value.zatcaSubmission));
      if (reported.value.zatcaUuid) next.zatcaUuid = reported.value.zatcaUuid;
      if (reported.own) delete next.zatcaSubmittedFor; else next.zatcaSubmittedFor = reported.of;
    }
    {
      const undone = joinUndone(a.creditNotesUndone, b.creditNotesUndone);
      if (undone.length) next.creditNotesUndone = undone;
      const list = (o) => rowsOf(o.creditNotes).filter((n) => !undone.some((u) => sameNote(u, n)));
      const all = [];
      for (const o of [a, b]) {
        const before = all.slice();   // only the other copy's: two notes of one copy are two, unless one id says otherwise
        for (const n of list(o)) {
          const of = ofCopy(o, n.forInvoice);
          const had = before.find((r) => !(o === b && r.met) && sameNote(r.n, n)) || all.find((r) => n.id != null && r.n.id === n.id);
          if (!had) { all.push({ n, of }); continue; }
          had.met = true;
          if (of < had.of) had.of = of;
          if (had.n.id == null && n.id != null) had.n = n;   // the copy that knows its id
        }
      }
      const joined = all.map(({ n, of }) => {
        const row = Object.assign({}, n);
        if (of === stands) delete row.forInvoice; else row.forInvoice = of;
        return row;
      });
      // In the order they were issued, the same on every computer: a note's figures count the ones before it.
      if (all.length > list(a).length) {
        const day = (n) => String(n.issuedAt || n.at || ''), key = (n) => String(n.id != null ? n.id : n.number || JSON.stringify([n.issuedAt, n.amount]));
        joined.sort((x, y) => (day(x) < day(y) ? -1 : day(x) > day(y) ? 1 : key(x) < key(y) ? -1 : 1));
        // Credited in full on the other copy: the day of it comes with the note.
        const full = [a, b].map((o) => o.creditedAt).filter((v) => typeof v === 'string' && v).sort()[0];
        if (full) next.creditedAt = full;
      }
      if (joined.length || (undone.length && Array.isArray(next.creditNotes))) next.creditNotes = joined;
      if (undone.length) { takeBackCredit(next, undone); creditedMoney(next, a, b, undone); }
    }
    return JSON.stringify(next) !== was;
  }
  /* ---- A CREDIT NOTE TAKEN BACK (Dev Hub, Dec 25) ----
   * Undo takes the note out of `creditNotes`, so no sum has to know of it and an older version counts right,
   * and writes `{ id, number, amount, currency, at }` in `creditNotesUndone`: joined copies never bring it back,
   * its number stays used (lib/invoice-reversal.js highestCreditNoteSeq), and the job page lists it as cancelled.
   */
  const rowsOf = (v) => (Array.isArray(v) ? v : []).filter((n) => n && typeof n === 'object' && !Array.isArray(n));
  const textOf = (v) => (v === undefined || v === null ? '' : String(v));
  const milliOf = (v) => Math.round((Number.isFinite(+v) ? +v : 0) * 1000);
  /** One note in two copies: by id; where one has none, by number and amount; without a number, by amount and the day it was issued. */
  function sameNote(x, y) {
    if (textOf(x.id) && textOf(y.id)) return textOf(x.id) === textOf(y.id);
    if (textOf(x.number) !== textOf(y.number) || milliOf(x.amount) !== milliOf(y.amount)) return false;
    return !!textOf(x.number) || textOf(x.issuedAt) === textOf(y.issuedAt);
  }
  /** Both lists of undone notes as one: each note once, the first undo of it, in the order they were undone. */
  function joinUndone(a, b) {
    const out = [];
    for (const u of rowsOf(a).concat(rowsOf(b))) {
      const i = out.findIndex((x) => sameNote(x, u));
      if (i < 0) { out.push(u); continue; }
      const less = (x, y) => textOf(x.at) < textOf(y.at) || (textOf(x.at) === textOf(y.at) && JSON.stringify(x) < JSON.stringify(y));
      const first = less(u, out[i]) ? u : out[i], rest = first === u ? out[i] : u;
      out[i] = !textOf(first.id) && textOf(rest.id) ? Object.assign({}, first, { id: rest.id }) : first;
    }
    const word = (x) => textOf(x.at) + '|' + textOf(x.id) + '|' + textOf(x.number);
    return out.sort((x, y) => (word(x) < word(y) ? -1 : word(x) > word(y) ? 1 : 0));
  }
  /**
   * AFTER AN UNDO, in place: `order` as the undo left it, `was` as it stood before. Every note `was` had and
   * `order` has not is written down as undone, with what was undone before. `opts`: { now, currency } (the
   * job's own currency wins).
   * A NOTE PUT BACK (Redo) IS A NEW NOTE, with a new id and the next number: the undone id and number stay on
   * the cancelled one, and a row that has them back in `creditNotes` is dropped where two copies meet.
   */
  function keepUndone(order, was, opts) {
    if (!order || typeof order !== 'object') return order;
    const o = opts || {}, had = was && typeof was === 'object' ? was : {};
    const left = rowsOf(order.creditNotes);
    const gone = rowsOf(had.creditNotes).filter((n) => !left.some((m) => sameNote(m, n))).map((n) => {
      const row = {};
      if (textOf(n.id)) row.id = n.id;
      if (textOf(n.number)) row.number = n.number;
      row.amount = n.amount;
      const cur = textOf(order.currency) || textOf(o.currency);
      if (cur) row.currency = cur;
      if (!row.id && !row.number && n.issuedAt) row.issuedAt = n.issuedAt;
      row.at = o.now;
      return row;
    });
    const all = joinUndone(joinUndone(had.creditNotesUndone, order.creditNotesUndone), gone);
    if (all.length) order.creditNotesUndone = all;
    return order;
  }
  /**
   * What an undone note left on a copy that still had it, in place: "credited in full" while something is left to
   * credit, and the money it moved to owed back (receipt `credit:<id>`), back to paid on the day of the undo.
   * Not once some of it was refunded: that money has left, and what is owed back stays as it is.
   * LIVE AGAIN AFTER A FULL CREDIT, the invoice owes what the credit gave away (Dev Hub, Dec 25): a gift card
   * that got its part back keeps it (`giftCardDiscount` goes down by it), and a refund stays recorded
   * (lib/order-payment.js liveAgain). Never paid with no money there.
   */
  function takeBackCredit(next, undone) {
    const Pay = sibling('KhaytOrderPayment', './order-payment.js');
    const R = sibling('KhaytInvoiceReversal', './invoice-reversal.js');   // not in Bed Ready, which has no credit notes
    if (next.creditedAt && R && R.creditRoom(next) > 0) {
      const creditDay = textOf(next.creditedAt).slice(0, 10) || null;
      delete next.creditedAt;
      if (!next.voidedAt) {
        const num = (v) => (Number.isFinite(+v) ? +v : 0);
        const carried = next.carriedFrom && typeof next.carriedFrom === 'object' ? num(next.carriedFrom.amount) : 0;
        const room = () => Math.max(0, R.creditRoom(next) - num(next.giftCardDiscount) - carried);
        if (num(next.giftCardRestored) > 0) {
          next.giftCardDiscount = Math.max(0, Math.round((num(next.giftCardDiscount) - num(next.giftCardRestored)) * 1000) / 1000);
          for (const k of ['giftCardRestored', 'giftCardRestoredAt', 'giftCardRestores']) delete next[k];
          if (Pay && Pay.liveStatus) next.paymentStatus = Pay.liveStatus(next, room());
        }
        if (next.paidAfterVoid && Pay && Pay.liveAgain) {
          const last = undone[undone.length - 1];
          Pay.liveAgain(next, { room: room(), creditDay,
            day: textOf(last.at).slice(0, 10) || null, ref: textOf(last.id) || textOf(last.number) || textOf(last.at),
            credits: undone.filter((u) => textOf(u.id)).map((u) => 'credit:' + u.id) });
          return;
        }
        delete next.paidAtVoid; delete next.paidAtVoidAt;
      }
    }
    if (!Pay || !Pay.reverseKeptReceipt || next.creditedAt || next.voidedAt || (next.overpaid && rowsOf(next.overpaid.refunds).length)) return;
    for (const u of undone) {
      if (!textOf(u.id)) continue;
      const day = textOf(u.at).slice(0, 10) || null;
      const back = Pay.reverseKeptReceipt(next, 'credit:' + u.id, day, 'shrunk');
      if (!(back > 0)) continue;
      const before = +next.paidAmount || 0;
      if (Array.isArray(next.paymentLog)) next.paymentLog = next.paymentLog.slice();
      next.paidAmount = Math.round((before + back) * 1000) / 1000;
      Pay.logPaymentChange(next, before, next.paidAmount, day, next.paymentMethod, next.paidAt, { why: 'credit_undone', key: 'undone:' + u.id });
    }
  }
  /**
   * THE COPY THAT STANDS IS THE UNDONE ONE, and the other was still credited when money moved on it: a refund, a
   * receipt after the credit, a gift card that got its part back. Kept as it stands, the invoice would read paid
   * without that money. So, in place, `next` takes the other copy's money, live again, when both held the same
   * money before the credit; when they didn't, a payment was changed here since, and that is not guessed at.
   */
  const MONEY_FIELDS = ['paidAmount', 'paidAt', 'paymentMethod', 'paymentStatus', 'paymentLog', 'overpaid', 'giftCardDiscount'];
  function creditedMoney(next, a, b, undone) {
    if (next.creditedAt || next.voidedAt || next.paidAfterVoid) return;
    const their = [a, b].find((o) => o && o.creditedAt && !o.voidedAt && (o.paidAfterVoid || +o.giftCardRestored > 0)
      && rowsOf(o.creditNotes).some((n) => undone.some((u) => sameNote(u, n))));
    const Pay = sibling('KhaytOrderPayment', './order-payment.js');
    if (!their || !Pay || !Pay.paidBeforeVoidOf) return;
    const credit = (r) => undone.some((u) => textOf(u.id) && textOf(r.key) === 'credit:' + u.id);
    const held = (o, paid) => {
      const op = o.overpaid && typeof o.overpaid === 'object' ? o.overpaid : {}, kept = rowsOf(op.receipts);
      return JSON.stringify([milliOf(paid) + kept.filter(credit).reduce((s, r) => s + milliOf(r.amount), 0), milliOf(o.giftCardDiscount),
        kept.filter((r) => !credit(r) && milliOf(r.amount) > 0), rowsOf(op.refunds),
        rowsOf(o.paymentLog).filter((e) => milliOf(e.amount) > 0 && e.why !== 'credit_undone')]);
    };
    // A copy that met the credited one before already has the card's part taken off: less what went back, it is the same.
    const lessCard = Object.assign({}, their, { giftCardDiscount: Math.max(0, num(their.giftCardDiscount) - num(their.giftCardRestored)) });
    const here = held(next, next.paidAmount);
    if (![their, lessCard].some((o) => held(o, Pay.paidBeforeVoidOf(their)) === here)) return;
    const live = Object.assign(JSON.parse(JSON.stringify(their)), { price: next.price, creditNotes: next.creditNotes, carriedFrom: next.carriedFrom });
    takeBackCredit(live, undone);
    if (live.creditedAt) return;
    for (const k of MONEY_FIELDS) { if (live[k] === undefined) delete next[k]; else next[k] = live[k]; }
  }
  /** Anything on the job that says it was sent or credited (what a merge must not drop). */
  const hasProof = (o) => !!o && (!!o.accountingPushedAt || zatcaAccepted(o) || (Array.isArray(o.creditNotes) && o.creditNotes.length > 0) || rowsOf(o.creditNotesUndone).length > 0);
  /** On a voided number's own row: was it on paper, and where it was sent. */
  function markUsed(row, o) {
    if (!numberUsed(o)) return;
    row.used = true;
    const u = usedIn(o);
    if (u.accounts) row.accounts = true;
    if (u.zatca) row.zatca = true;
  }

  /**
   * Which of two numbered copies of one job was issued first: < 0 when `a`. The earlier `issuedAt`;
   * a copy without one, or with one that is not a time, was numbered by an older build, BEFORE any
   * that carries one (Fable M3); then the lower computer id (`numberedBy`, none last); then the lower
   * number. The same answer on every computer.
   */
  function issueOrder(a, b) {
    const t = (x) => { const ms = typeof x.issuedAt === 'string' ? Date.parse(x.issuedAt) : NaN; return Number.isFinite(ms) ? ms : -Infinity; };
    const ta = t(a), tb = t(b);
    if (ta !== tb) return ta < tb ? -1 : 1;
    const ca = typeof a.numberedBy === 'string' ? a.numberedBy : '￿';
    const cb = typeof b.numberedBy === 'string' ? b.numberedBy : '￿';
    if (ca !== cb) return ca < cb ? -1 : 1;
    const na = numberOf(a), nb = numberOf(b);
    return na === nb ? 0 : (na < nb ? -1 : 1);
  }

  /**
   * Voided numbers from two lists, once each (by number); an OK, or a note that the number was used
   * on paper, given on either is kept. Sorted by number.
   */
  function mergeVoided(a, b) {
    const by = new Map();
    for (const v of [].concat(Array.isArray(a) ? a : [], Array.isArray(b) ? b : [])) {
      if (!v || typeof v !== 'object' || typeof v.number !== 'string' || !v.number) continue;
      const had = by.get(v.number);
      if (!had) { by.set(v.number, Object.assign({}, v)); continue; }
      const next = Object.assign({}, had);
      if (v.ok === true) next.ok = true;
      for (const k of ['used', 'accounts', 'zatca']) if (v[k] === true) next[k] = true;
      if (!next.replaced && typeof v.replaced === 'string' && v.replaced) next.replaced = v.replaced;
      by.set(v.number, next);
    }
    return [...by.values()].sort((x, y) => (x.number < y.number ? -1 : x.number > y.number ? 1 : 0));
  }

  /**
   * `base` (the copy the merge kept) and `other`, each numbered on arrival with its own number: which
   * stands, on `base` as it otherwise is.
   *   1. A number already voided on either copy never comes back (Fable L10).
   *   2. A number already on paper (`numberUsed`) stands over one that is not (Fable M2).
   *   3. Otherwise, and when both are on paper, the first issued (`issueOrder`). A voided number that
   *      was on paper says so (`used`, and `accounts` or `zatca` for where it was sent): the owner has a
   *      document to deal with.
   * The number's own fields come from the one that stands: the flag, the issue day, moment and
   * computer, `renumberedFrom`, and the issue stamp.
   */
  function settleTwoNumbers(base, other) {
    const voided = new Set(mergeVoided(base.voidedNumbers, other.voidedNumbers).map((v) => v.number));
    let first;
    if (voided.has(numberOf(other)) && !voided.has(numberOf(base))) first = base;
    else if (voided.has(numberOf(base)) && !voided.has(numberOf(other))) first = other;
    else if (numberUsed(base) !== numberUsed(other)) first = numberUsed(base) ? base : other;
    else first = issueOrder(base, other) <= 0 ? base : other;
    const loser = first === base ? other : base;
    const next = Object.assign({}, base);
    next.invoiceNumber = first.invoiceNumber || first.invoiceNum;
    next.invoiceNum = first.invoiceNum || first.invoiceNumber;
    // Every field of the number from the one that stands, `renumberedFrom` included, so the answer never
    // hangs on which copy arrived first (Fable L11).
    for (const k of ['numberedOnArrival'].concat(ISSUE_DATE_FIELDS, ['renumberedFrom'])) { if (first[k] !== undefined) next[k] = first[k]; else delete next[k]; }
    takeIssueStamp(next, first);
    carryProof(next, base, other);
    const row = { number: numberOf(loser), reason: 'duplicate' };
    if (typeof loser.numberedBy === 'string') row.by = loser.numberedBy;
    if (typeof loser.issuedAt === 'string') row.issuedAt = loser.issuedAt;
    markUsed(row, loser);
    // A voided number that was itself a renumber keeps the number IT replaced, which is written down
    // nowhere else once it is voided (the gossip check, #3520): never given again either.
    if (typeof loser.renumberedFrom === 'string' && loser.renumberedFrom && loser.renumberedFrom !== numberOf(first)) row.replaced = loser.renumberedFrom;
    next.voidedNumbers = mergeVoided(mergeVoided(base.voidedNumbers, other.voidedNumbers), [row])
      .filter((v) => v.number !== numberOf(next));
    return next;
  }

  /**
   * The numbers voided as duplicates that still wait for the owner's OK: [{ id, kept, number, by, used, accounts, zatca }],
   * newest job first, as the log is.
   */
  function voidedToCheck(log) {
    const out = [];
    for (const o of Array.isArray(log) ? log : []) {
      if (!o || typeof o !== 'object' || o.id == null || !Array.isArray(o.voidedNumbers)) continue;
      for (const v of o.voidedNumbers) {
        if (v && typeof v === 'object' && typeof v.number === 'string' && v.ok !== true) {
          out.push({ id: o.id, kept: numberOf(o), number: v.number, by: typeof v.by === 'string' ? v.by : null, used: v.used === true, accounts: v.accounts === true, zatca: v.zatca === true });
        }
      }
    }
    return out;
  }

  /**
   * Every number voided as a duplicate in the book, for the reports (Fable M6): the gap list and the
   * accountant's export say which gaps these are. [{ number, id, kept, ok, used }], sorted by number.
   */
  function voidedNumbersIn(log) {
    const out = [];
    for (const o of Array.isArray(log) ? log : []) {
      if (!o || typeof o !== 'object' || o.id == null || !Array.isArray(o.voidedNumbers)) continue;
      for (const v of o.voidedNumbers) {
        if (v && typeof v === 'object' && typeof v.number === 'string' && v.number) {
          out.push({ number: v.number, id: o.id, kept: numberOf(o), ok: v.ok === true, used: v.used === true });
        }
      }
    }
    return out.sort((x, y) => (x.number < y.number ? -1 : x.number > y.number ? 1 : 0));
  }

  /** The owner has seen voided `number` on `order`: marked OK, in place. True when it changed. */
  function okVoided(order, number) {
    if (!order || typeof order !== 'object' || !Array.isArray(order.voidedNumbers)) return false;
    let changed = false;
    order.voidedNumbers = order.voidedNumbers.map((v) => {
      if (v && v.number === String(number) && v.ok !== true) { changed = true; return Object.assign({}, v, { ok: true }); }
      return v;
    });
    return changed;
  }

  /**
   * What a job carries about its invoice's issue: the buyer, the kind, the tax and seller, the QR it
   * was printed with (lib/zatca-qr.js invoiceQr), and the hold for lost settings (lib/invoice-document.js). Every stamper numbers first, so on a job with
   * NO number none of these is ever what was issued: one there is early (#2930's Subscriptions window
   * stamped the newest job, quotes included), and stamp-once would freeze it at the issue.
   */
  const ISSUE_STAMP_FIELDS = ['invoiceBuyer', 'invoiceTax', 'invoiceType', 'invoiceTaxHeld', 'invoiceQr'];

  /** Either spelling of the job's invoice number (`invoiceNumber`, `invoiceNum`). */
  /**
   * WAITING FOR ITS INVOICE NUMBER (`pendingNumber`, asked for again until it is given), since when, and which
   * computer asks (`computer`, its id; none when not known). Marked once: a later mark changes nothing.
   */
  function markNumberPending(order, atIso, computer) {
    if (!order || order.pendingNumber === true) return false;
    order.pendingNumber = true;
    order.pendingNumberAt = atIso;
    if (typeof computer === 'string' && COMPUTER_ID_RE.test(computer)) order.pendingNumberBy = computer;
    else delete order.pendingNumberBy;
    return true;
  }
  function clearNumberPending(order) {
    if (!order) return;
    delete order.pendingNumber; delete order.pendingNumberAt; delete order.pendingNumberBy; delete order.pendingNumberClaim; delete order.pendingNumberSeen;
  }
  /** A computer that stands in for the one that was to ask: `pendingNumberClaim` says whose mark it took over. */
  const NUMBER_WAIT_MS = 86400000;
  const markKey = (o) => `${(o && o.pendingNumberBy) || ''}|${(o && o.pendingNumberAt) || ''}`;
  /**
   * WHOSE TURN IS IT TO ASK for the number a job waits for (Dev Hub Dec 24)? The mark syncs, and two computers
   * asking at once give one job two numbers. `computer`: this one's id. `sync`: { on, syncedAt }: whether this shop
   * syncs, and when the last completed sync of this computer STARTED (what was in the book then is in the cloud). A
   * claim is confirmed by a sync OTHER than the last one it saw (`pendingNumberSeen`): a time noted while the
   * clock was wrong confirms nothing.
   *   'ask'    ask now
   *   'claim'  write this computer's name on it first (claimNumber); asked for once a sync has taken that name up
   *            and it still stands (keepWaits: the one the cloud had first does)
   *   'date'   the mark is dated in the future (another clock): date it now, so a day from now is the most it holds
   *   ''       not this computer's turn (yet)
   * The computer that marked it asks at once. A mark naming nobody (a phone that knows no computer, an older
   * version) or left for a day, by this computer too, is claimed first. Without sync there is nobody to ask first.
   */
  function numberTurn(order, computer, nowMs, sync) {
    if (!order || order.pendingNumber !== true || hasInvoiceNumber(order)) return '';
    const s = sync && typeof sync === 'object' ? sync : {};
    const me = typeof computer === 'string' && COMPUTER_ID_RE.test(computer) ? computer : null;
    const at = Date.parse(order.pendingNumberAt);
    const by = order.pendingNumberBy || null;
    const ahead = at > nowMs;
    const old = !Number.isFinite(at) || nowMs - at >= NUMBER_WAIT_MS;
    const claimed = typeof order.pendingNumberClaim === 'string';
    if (by && by !== me && !old) return ahead ? 'date' : '';
    if (by && by === me && !old && !claimed) return 'ask';
    if (s.on !== true) return 'ask';
    if (!me) return '';
    if (by === me && !old && !ahead) {
      const synced = s.syncedAt === (order.pendingNumberSeen || null) ? NaN : Date.parse(s.syncedAt);
      return synced >= at && synced <= nowMs ? 'ask' : '';
    }
    return 'claim';
  }
  /** Write this computer's name on a waiting job, in place. `syncedAt`: its last completed sync, as numberTurn's. */
  function claimNumber(order, computer, atIso, syncedAt) {
    const was = markKey(order);
    order.pendingNumberBy = computer; order.pendingNumberAt = atIso; order.pendingNumberClaim = was;
    if (syncedAt) order.pendingNumberSeen = String(syncedAt); else delete order.pendingNumberSeen;
  }
  /**
   * Another computer's name is on this waiting job, for less than a day (or by a clock that runs ahead): nothing
   * here numbers it by itself. A person who asks for the invoice gets a number (Dev Hub, Dec 24).
   */
  function numberHeldElsewhere(order, computer, nowMs) {
    if (!order || order.pendingNumber !== true || hasInvoiceNumber(order)) return false;
    if (!order.pendingNumberBy || order.pendingNumberBy === computer) return false;
    return nowMs - Date.parse(order.pendingNumberAt) < NUMBER_WAIT_MS;
  }
  /**
   * The jobs that have waited over an hour for a number while this computer's syncing isn't going through (no
   * completed sync in the last hour): said where sync trouble is said. A person can still number one, by asking
   * for its invoice. `sync` as numberTurn's. A claim counts from the mark it took over.
   */
  const NUMBER_STUCK_MS = 3600000;
  function numbersStuck(log, settings, nowMs, sync) {
    const s = sync && typeof sync === 'object' ? sync : {};
    if (s.on !== true || nowMs - Date.parse(s.syncedAt) < NUMBER_STUCK_MS) return [];
    return (Array.isArray(log) ? log : []).filter((o) => {
      if (!o || typeof o !== 'object' || o.pendingNumber !== true || !invoiceNumberOwed(o, settings)) return false;
      const since = [o.pendingNumberAt, String(o.pendingNumberClaim || '').split('|')[1]].map((x) => Date.parse(x)).filter(Number.isFinite);
      return !since.length || nowMs - Math.min(...since) >= NUMBER_STUCK_MS;
    });
  }
  /**
   * The jobs another computer is to number, for over an hour, though syncing works here: that computer is off,
   * and the shop would hear nothing for a day (Fable, Dec 24). [{ job, computer, label }], `label` what it called
   * itself on its linked folders (`linked`, as adoptable's), else null. A phone's job goes by the computer it
   * names (numberOwed) and has its own place (adoptable).
   */
  function numbersElsewhere(log, settings, nowMs, sync, self, linked) {
    const s = sync && typeof sync === 'object' ? sync : {};
    if (s.on !== true || !(nowMs - Date.parse(s.syncedAt) < NUMBER_STUCK_MS)) return [];
    const since = (o) => {
      const at = [o.pendingNumberAt, String(o.pendingNumberClaim || '').split('|')[1]].map((x) => Date.parse(x)).filter(Number.isFinite);
      return at.length ? Math.min(...at) : -Infinity;
    };
    return (Array.isArray(log) ? log : []).filter((o) => o && typeof o === 'object' && owedTo(o) == null
      && numberHeldElsewhere(o, self, nowMs) && invoiceNumberOwed(o, settings) && nowMs - since(o) >= NUMBER_STUCK_MS)
      .map((job) => {
        const named = (Array.isArray(linked) ? linked : []).filter((e) => e && typeof e === 'object' && e.computer === job.pendingNumberBy
          && typeof e.label === 'string' && e.label.trim() !== '').pop();
        return { job, computer: job.pendingNumberBy, label: named ? named.label.trim() : null };
      });
  }
  const WAIT_FIELDS = ['pendingNumberBy', 'pendingNumberAt', 'pendingNumberClaim', 'pendingNumberSeen'];
  /** Of two marks on one waiting job, this book's and the cloud's: true when this book's stands. */
  function ourMarkStands(ours, theirs) {
    if (!theirs.pendingNumberBy) return !!ours.pendingNumberBy;     // an older version dropped the name
    if (!ours.pendingNumberBy) return false;
    const weClaim = typeof ours.pendingNumberClaim === 'string', theyClaim = typeof theirs.pendingNumberClaim === 'string';
    if (weClaim !== theyClaim) return weClaim;                      // a claim is never undone by the mark before it
    return weClaim && ours.pendingNumberClaim === markKey(theirs);  // ours replaced it; else the cloud had theirs first
  }
  /**
   * AFTER A MERGE FROM THE CLOUD: a waiting job's number and claim don't go by revision. `held`: the waiting jobs
   * as this book had them (heldWaits, before the merge); `incoming`: the cloud's copies. In `log`, in place:
   *   - a number the cloud's copy carries is taken, whichever copy stood: a claim is a newer edit than the number
   *     another computer gave meanwhile, and would have thrown it away and asked for a second;
   *   - of two claims the one the cloud had first stands, and no copy without it (an older version's) removes it;
   *   - a copy without the mark (an older phone's) removes it only from a job owed no number. Asked of the job
   *     alone, never of a computer's settings: two computers that answer differently would undo each other.
   * Returns { numbered, marks }: the ids changed. The cloud's copy differs, so the host stamps them.
   */
  function heldWaits(log) {
    return (Array.isArray(log) ? log : []).filter((o) => o && typeof o === 'object' && o.id != null && o.pendingNumber === true && !hasInvoiceNumber(o))
      .map((o) => Object.assign({}, o));
  }
  const owedByItself = (o) => o.status !== 'cancelled' && !awaitingApproval(o) && !!(owedTo(o) != null || o.quoteAcceptedAt || o.clientApprovedAt);
  function keepWaits(log, held, incoming) {
    const out = { numbered: [], marks: [] };
    if (!Array.isArray(log) || !Array.isArray(held) || !held.length || !Array.isArray(incoming)) return out;
    const theirs = new Map(incoming.filter((r) => r && typeof r === 'object' && r.id != null).map((r) => [String(r.id), r]));
    const ours = new Map(held.map((o) => [String(o.id), o]));
    for (let i = 0; i < log.length; i++) {
      const o = log[i];
      if (!o || typeof o !== 'object' || o.id == null || hasInvoiceNumber(o)) continue;
      const h = ours.get(String(o.id)), r = theirs.get(String(o.id));
      if (!h || !r) continue;
      if (hasInvoiceNumber(r)) {
        log[i] = keepIssuedFromDisk(o, r);
        clearNumberPending(log[i]);
        out.numbered.push(o.id);
        continue;
      }
      const dropped = o.pendingNumber !== true && r.pendingNumber !== true;
      if (dropped ? !owedByItself(o) : (o.pendingNumber !== true || r.pendingNumber !== true)) continue;
      const stands = dropped || ourMarkStands(h, r) ? h : r;
      if (!dropped && WAIT_FIELDS.every((k) => o[k] === stands[k])) continue;
      const next = Object.assign({}, o, { pendingNumber: true });
      for (const k of WAIT_FIELDS) { if (stands[k] === undefined) delete next[k]; else next[k] = stands[k]; }
      log[i] = next;
      out.marks.push(o.id);
    }
    return out;
  }

  function hasInvoiceNumber(order) {
    return !!(order && typeof order === 'object' && (order.invoiceNumber || order.invoiceNum));
  }

  /**
   * Issued, though it holds neither number field (#3255 review): a job with a credit note. Its first
   * note stamps the invoice's tax (renderer/invoicing.js, the Mac, the phone), so its stamp is what was
   * issued, and a number given now keeps it. That is the ONLY legitimate stamp on an unnumbered job:
   * an invoice-prefixed id or a job that never began as a quote proves nothing about a stamp, and kept
   * a stray one (a storefront order, a quote whose prefix is the invoice prefix; #3255 re-review).
   * The number fields are not read, so this answers the same before and after one is given.
   * `settings` is not read today; it stays in the signature with wasIssued's.
   */
  function issuedWithoutNumber(order, settings) {
    if (!order || typeof order !== 'object') return false;
    return (Array.isArray(order.creditNotes) && order.creditNotes.length > 0) || rowsOf(order.creditNotesUndone).length > 0;
  }

  /** An invoice was issued for this job: it has a number, or it was issued before numbers were kept. */
  function wasIssued(order, settings) {
    return hasInvoiceNumber(order) || issuedWithoutNumber(order, settings);
  }

  /**
   * A number was just given to a job that had NONE: drop what it carried and stamp it as issued now
   * (#3251 review). Every place a first number is given calls this; a job already numbered keeps its
   * stamp (stampIssued, once), and nothing is swept at load. A job issued without a number
   * (`issuedWithoutNumber`) keeps its stamp too: that one is what its paper and its credit notes say.
   */
  function stampNewlyIssued(order, settings, clients) {
    if (!order || typeof order !== 'object') return order;
    // A job issued without a number keeps the stamp it was issued with, unmarked if it was (#3396).
    if (issuedWithoutNumber(order, settings)) return stampIssued(order, settings, clients);
    for (const k of ISSUE_STAMP_FIELDS) delete order[k];
    return stampIssued(order, settings, clients, { newlyIssued: true });
  }

  /**
   * The window's copy of a job main just gave its FIRST number: main's stamp, whole (`fields`, as
   * lib/main/invoice-numbers.js answers), a field main does not have dropped. Filling only the
   * missing fields kept the window's early stamp, and its next save wrote that back.
   */
  function takeIssueStamp(order, fields) {
    if (!order || typeof order !== 'object') return order;
    const f = fields && typeof fields === 'object' ? fields : {};
    for (const k of ISSUE_STAMP_FIELDS) {
      const v = f[k];
      if (v === undefined || v === null) delete order[k];
      else order[k] = typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
    }
    // The issue day of a late number goes with it; never taken away by a source without one (a
    // renumber's answer does not carry it).
    for (const k of ISSUE_DATE_FIELDS) if (typeof f[k] === 'string' && f[k]) order[k] = f[k];
    return order;
  }

  /**
   * A window's copy of a job with NO number, saved over a book where main has numbered it (an approval
   * by link or API, lib/store-io.js keepIssuedNumbersFromDisk): the number from the book, and the
   * issue stamp WHOLE (takeIssueStamp), since what the copy carried before its number is early
   * (#3255 review). Filling only the gaps wrote the early buyer or kind back over main's fresh stamp.
   * Returns a new job; the copy itself is not changed. A copy with a number, or a book job without
   * one, is returned as it is.
   */
  function keepIssuedFromDisk(job, diskJob) {
    if (!job || typeof job !== 'object' || hasInvoiceNumber(job) || !hasInvoiceNumber(diskJob)) return job;
    const next = Object.assign({}, job);
    next.invoiceNumber = diskJob.invoiceNumber || diskJob.invoiceNum;
    next.invoiceNum = diskJob.invoiceNum || diskJob.invoiceNumber;
    delete next.numberOwed;   // numbered: owed nothing now (a phone job, numberOnArrival)
    clearNumberPending(next);   // nor waiting for one
    // A phone job numbered on arrival prints that number (documentNumber): the copy that left the
    // phone before it was numbered never carries the flag, so it comes back with the number.
    if (diskJob.numberedOnArrival === true) next.numberedOnArrival = true;
    if (Array.isArray(diskJob.voidedNumbers) && diskJob.voidedNumbers.length) {
      next.voidedNumbers = mergeVoided(next.voidedNumbers, diskJob.voidedNumbers);
    }
    return takeIssueStamp(next, diskJob);
  }

  /**
   * An invoice was just issued to `order` (its number given): stamp what it says about the buyer
   * and its kind (lib/invoice-document.js stampInvoiceParty), so a reprint prints what was issued
   * (#2930 read). Called by every way a number is given here: ensureInvoiceNumber, newOrder,
   * renumber, and lib/recurring-orders.js. With `clients` (the book's customers) the buyer's numbers
   * are stamped; without them only the kind is, and the buyer is read from the record as before.
   * Stamps once.
   */
  function stampIssued(order, settings, clients, opts) {
    if (!order || typeof order !== 'object') return order;
    const Doc = global.KhaytInvoiceDocument
      || (typeof require === 'function' ? (() => { try { return require('./invoice-document.js'); } catch (_) { return null; } })() : null);
    // The buyer only from the customer FOUND: no customers given, an empty list, or a job whose
    // customer is not in it stamps the kind alone, never an empty buyer that would hide the
    // customer's numbers for good (#2930 third read). The buyer is then read live, as before.
    const client = Array.isArray(clients) && order.clientId
      ? clients.find((c) => c && c.id === order.clientId) : null;
    if (client && Doc && typeof Doc.stampInvoiceParty === 'function') {
      Doc.stampInvoiceParty(order, client, settings || {}, opts);
    } else if (settings && settings.enableZatca && !order.invoiceType) {
      order.invoiceType = 'simplified';
    }
    // The tax and the seller as issued, whether or not the customer was found (invoice-document.js).
    // `opts.newlyIssued`: an invoice issued NOW, so it prints in the shop's own words (ownWords);
    // a job already issued is stamped without them (#3396 review).
    if (Doc && typeof Doc.stampInvoiceTax === 'function') Doc.stampInvoiceTax(order, settings || {}, opts);
    // The currency it was issued in, kept in the tax stamp, when only its CUSTOMER says it (Dec 2026):
    // its tax QR took the customer's dollars for riyals (lib/zatca-qr.js invoiceQr). Only on one issued
    // NOW: without this mark an invoice was issued before, and its QR is drawn as it was then.
    if (opts && opts.newlyIssued === true && order.invoiceTax && !order.currency && client
      && typeof client.currency === 'string' && client.currency
      && client.currency !== ((settings && settings.currency) || 'SAR')) order.invoiceTax.currency = client.currency;
    return order;
  }

  /**
   * The next quote sequence.
   *
   * A separate counter, because a quote is not an invoice and must not use
   * up an invoice number. `orders`, the book, moves it past every quote
   * number already there, as `allocateInvoiceNumber` does.
   */
  function allocateQuoteSeq(settings, year, orders) {
    if ((settings.quoteNumYear || year) !== year) {
      settings.quoteNumYear = year;
      settings.quoteNumNext = 1;
    }
    if (orders) {
      const seen = highestSeq(orders, [seriesPattern(settings.quotePrefix || 'QUO', year)], ['jobNumber', 'id']);
      if (seen >= (settings.quoteNumNext || 1)) settings.quoteNumNext = seen + 1;
    }
    const seq4 = String(settings.quoteNumNext || 1).padStart(4, '0');
    settings.quoteNumNext = (settings.quoteNumNext || 1) + 1;
    settings.quoteNumYear = year;
    return seq4;
  }

  /**
   * Hours a shop gets through in an average CALENDAR day.
   *
   * Divided by seven rather than by the number of open days, because this
   * estimates a delivery DATE and the customer's week has seven days in it.
   * Eight hours when the working week says nothing.
   */
  function avgDailyWorkingHours(settings) {
    const ww = workingWeek();
    if (!ww) return 8;
    const hours = Object.values(ww.workingHours(settings) || {});
    const weekly = hours.reduce((s, h) => s + (h > 0 ? h : 0), 0);
    return weekly > 0 ? weekly / 7 : 8;
  }

  /**
   * When this job can realistically be ready.
   *
   * Everything already queued, plus this job, divided by what a day gets
   * through. Quotes get no date: nothing is queued until somebody accepts.
   *
   * On hold is excluded because a held job is not consuming machine time, and
   * counting it would push every new due date out by work nobody is doing.
   */
  function estimateDueDate(orders, addedHours, settings, now) {
    const queued = arrayOf(orders)
      // A legacy `delivered` row is finished, not queued: counting it pushed
      // every new due date out by work that was handed over months ago.
      .filter(o => o && o.status !== 'completed' && o.status !== 'delivered' && o.status !== 'quote' && o.status !== 'on_hold')
      .reduce((s, o) => s + positive(o.printTime), 0);
    const total = queued + positive(addedHours);
    const daily = avgDailyWorkingHours(settings);
    if (daily <= 0 || total <= 0) return null;
    const d = new Date(now);
    d.setDate(d.getDate() + Math.ceil(total / daily));
    return localDateStr(d);
  }

  /**
   * The share of a job's parts that are priced at cost plus markup, by their
   * cost: 0 when every part has an agreed price, 1 when none has. A product's
   * labour and packaging (order-level) go into the PRICE only in this share,
   * never on top of what the customer agreed (money review of #2581); newOrder
   * and every edit (lib/order-edit.js) price them by this one rule.
   */
  function costedShare(parts) {
    // A frozen components line (lib/order-edit.js repriceFromParts) is not a
    // part: newOrder's share was over the parts alone.
    const list = arrayOf(parts).filter((p) => p && typeof p === 'object' && p.kind !== 'components');
    // No parts: nothing is agreed, so all of it is priced (money review: a
    // product with labour and no parts lost both). Shares by cost; where the
    // costed parts cost nothing on record but exist beside agreed ones, by
    // count, so a 0-cost part does not drop the labour to 0.
    if (list.length === 0) return 1;
    const open = list.filter((p) => !isAgreed(p));
    if (open.length === 0) return 0;
    const all = list.reduce((s, p) => s + Math.max(0, num(p.baseCost, 0)), 0);
    const costed = open.reduce((s, p) => s + Math.max(0, num(p.baseCost, 0)), 0);
    if (all > 0 && costed > 0) return costed / all;
    return open.length / list.length;
  }

  /** A part the customer has agreed a price for. Zero is a price; absent is not. */
  function isAgreed(p) {
    const v = p && p.agreedPrice;
    if (v === null || v === undefined || v === '') return false;
    const n = +v;
    return Number.isFinite(n) && n >= 0;
  }

  /**
   * The print hours the overhead line is charged on: each part's print time ×
   * its quantity (a part's `printTime` is per piece, exactly as its wear is),
   * over the parts priced at cost plus margin. A part the customer has agreed
   * a price for is charged that price and nothing else — its hours carry no
   * overhead, as they carry no margin. Nor does a part whose own price tier
   * applies at its quantity: the calculator stores it at the tier price backed
   * out to a cost, so the margin puts it back at exactly the tier price, and
   * overhead on top would sell it above the price the tier promised.
   *
   * And none at all on a job taken from a catalogue PRODUCT (`opts.productId`).
   * The product has one price — `lib/product-pricing.js`, the storefront feed
   * and a shelf sale all price it without the overhead line — and a job taken
   * from it that added the line sold the same product for two prices
   * (alpha.74 review). A shop that wants overhead in a product's price puts it
   * in the product.
   */
  function overheadHours(parts, opts) {
    if (opts && opts.productId) return 0;
    const P = pricing();
    let total = 0;
    for (const p of arrayOf(parts)) {
      if (!p || isAgreed(p)) continue;
      if (P && typeof P.activePriceTier === 'function' && P.activePriceTier(p.priceTiers, p.qty)) continue;
      total += positive(p.printTime) * Math.max(1, num(p.qty, 1));
    }
    return total;
  }

  /**
   * What a job's bought-in components cost: the catalogue's own figure for one
   * assembly (`computeComponentsCost`, the helper `lib/product-pricing.js`
   * prices a product with) times how many assemblies the job makes.
   *
   * The catalogue folds components into a product's cost before the margin;
   * a job taken from that product left them out, so it sold for less than the
   * catalogue said by exactly their cost plus margin. Times `assemblyQty`
   * because that is what the job DRAWS from the shelf
   * (`lib/order-deduction.js`: `qtyPerUnit × assemblyQty`) — one assembly is
   * the catalogue's figure exactly.
   *
   * `consumables` omitted reads the renderer's global shelf, as the helper
   * always has; the Mac passes its rows explicitly.
   */
  function componentsCost(components, assemblyQty, consumables) {
    const list = arrayOf(components).filter(x => x && x.consumableId);
    if (!list.length) return 0;
    const CC = calculatorCost();
    if (!CC || typeof CC.computeComponentsCost !== 'function') {
      throw new Error('KhaytOrderNew needs KhaytCalculatorCost to price components');
    }
    const each = +CC.computeComponentsCost(list, Array.isArray(consumables) ? consumables : undefined) || 0;
    const aq = num(assemblyQty, 0) > 0 ? num(assemblyQty, 1) : 1;
    return +(each * aq).toFixed(4);
  }

  /** `srv`-style hex from the bytes the caller supplies. */
  function hex(bytes) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * The currency a new job is billed in, and how to get there from the shop's.
   *
   * The calculator prices in the shop's own currency: every cost behind it
   * (spools, power, labour) is. The job used to be saved with that figure but
   * LABELLED with the quote's or the client's currency, so a 115 SAR job for a
   * EUR client invoiced as 115 EUR, and the books then counted it as 115 × the
   * EUR rate in SAR. Decided Nov 2 2026 (Turki): convert at save.
   *
   * - the job's currency is the one picked on the quote, else the client's,
   *   else the shop's;
   * - with a rate for it in Settings (`exchangeRates[code]` = shop currency per
   *   one unit, as `order-money.js` `convertToBase` reads it), every money
   *   figure is converted and the code is stamped on the job, so a later change
   *   of rate does not move what the customer was quoted;
   * - with NO rate the price cannot be converted, so the job is stamped with
   *   the shop's currency: an honest SAR price beats a SAR number wearing EUR.
   *
   * `fx` is shop currency per one unit of the job's currency (1 = no change).
   * `currency` is what goes on the record: undefined for an ordinary job in
   * the shop's currency with nothing picked, so its shape is unchanged.
   */
  function jobCurrency(i, settings, clients) {
    const base = settings.currency || 'SAR';
    let code = i.currency || '';
    if (!code && i.clientId) {
      const cl = arrayOf(clients).find((x) => x && x.id === i.clientId);
      code = (cl && cl.currency) || '';
    }
    if (!code || code === base) return { fx: 1, currency: i.currency || undefined };
    // A job that arrives already priced in `currency` brings the rate it was priced at (`fxRate`).
    const rate = (i.currency && num(i.fxRate, 0)) || num((settings.exchangeRates || {})[code], 0);
    if (rate > 0) return { fx: rate, currency: code };
    return { fx: 1, currency: base };
  }

  /**
   * The rate a saved job's parts are priced at: `{ code, rate }`, `code` null for a job in the shop's
   * currency. The job's own (`fxRate`), else today's; 0 when nobody has one: then a cost in riyals cannot
   * become a price in `code` (Dev Hub, Dec 24: 20.68 SAR was written on a job in pounds as 20.68 GBP).
   */
  function jobRate(order, settings, clients) {
    const o = ctxOf(order);
    const s = ctxOf(settings);
    let code = o.currency || '';
    if (!code && o.clientId) {
      const cl = arrayOf(clients).find((x) => x && x.id === o.clientId);
      code = (cl && cl.currency) || '';
    }
    if (!code || code === (s.currency || 'SAR')) return { code: null, rate: 1 };
    const own = num(o.fxRate, 0);
    const today = num((s.exchangeRates || {})[code], 0);
    return { code, rate: own > 0 ? own : today > 0 ? today : 0 };
  }

  /**
   * A PRICE TYPED OUTSIDE THE DESK, as the job will hold it (Dev Hub, Dec 24). `newOrder` takes a typed
   * total as the JOB's money, so 100 typed in riyals for a customer in dollars became 100 USD. `typed` is
   * the currency it was typed in; missing = the shop's. The job's own is `jobCurrency`'s.
   * → `{ price, currency }`: `price` for `priceOverride`; `currency` for newOrder's input only when the
   * job must keep the TYPED currency (it has no rate, so nothing can be converted): the number a person
   * typed never changes its currency. Vectors: test/fixtures/typed-price-vectors.json.
   */
  function typedPrice(price, typed, i, settings, clients) {
    const s = settings || {};
    const base = s.currency || 'SAR';
    const from = typed || base;
    const job = jobCurrency(i || {}, s, clients);
    const to = job.currency || base;
    if (from === to) return { price, currency: undefined };
    const rate = from === base ? 1 : num((s.exchangeRates || {})[from], 0);
    if (!(rate > 0)) return { price, currency: from };
    return { price: +(price * rate / job.fx).toFixed(2), currency: undefined };
  }

  /**
   * A saved job's money figures back in the SHOP's currency, for loading it
   * into the calculator again (a copy, a reprint). The calculator reads every
   * figure as the shop's, so a EUR job's 10 EUR shipping loaded as typed would
   * be read as 10 SAR and converted a second time on save. Uses today's rate,
   * else the one the job was taken at; a job in the shop's currency comes back
   * unchanged.
   *
   * Returns `{ fx, shippingCost, extraLines, parts }` — only what the copy
   * paths reload — and `noRate`, the job's currency, when there is no rate at
   * all and one of those figures is in it: 10 pounds of shipping is not 10
   * riyals, so nobody may price a copy from them (Dev Hub, Dec 24).
   */
  function inShopCurrency(order, settings) {
    const o = ctxOf(order);
    const st = ctxOf(settings);
    const base = st.currency || 'SAR';
    const foreign = !!o.currency && o.currency !== base;
    const today = foreign ? num((st.exchangeRates || {})[o.currency], 0) : 0;
    const rate = today > 0 ? today : foreign ? num(o.fxRate, 0) : 0;
    const fx = rate > 0 ? rate : 1;
    const back = (v) => +(num(v, 0) * fx).toFixed(2);
    const P = pricing();
    const inIt = foreign && !(rate > 0) && (num(o.shippingCost, 0) !== 0
      || arrayOf(o.extraLines).some((l) => l && !(P && P.isPercentLine(l)) && num(l.amount, 0) !== 0)
      || arrayOf(o.parts).some((p) => p && isAgreed(p)));
    return {
      ...(inIt ? { noRate: o.currency } : {}),
      fx,
      shippingCost: fx === 1 ? num(o.shippingCost, 0) : back(o.shippingCost),
      extraLines: arrayOf(o.extraLines).map((l) => (fx !== 1 && l && !(P && P.isPercentLine(l))
        ? Object.assign({}, l, { amount: back(l.amount) }) : Object.assign({}, l))),
      parts: arrayOf(o.parts).map((p) => (fx !== 1 && isAgreed(p)
        ? Object.assign({}, p, { agreedPrice: back(p.agreedPrice) }) : Object.assign({}, p))),
    };
  }

  /**
   * What a new job is PRICED at, and from what: the half of `newOrder` that
   * reads the cart and asks `KhaytPricing.quoteTotal`, before any number is
   * allocated. `newOrder` and `previewTotal` both come through here, so the
   * total a sheet shows while the job is being typed and the price the job is
   * recorded at cannot differ.
   */
  function priced(i, c) {
    const settings = c.settings || {};
    const cur = jobCurrency(i, settings, c.clients);
    // Its price was typed in a currency Settings has no rate for: kept in it, never relabelled.
    if (i.keepCurrency === true && i.currency && cur.currency !== i.currency) cur.currency = i.currency;
    const fx = cur.fx;
    const toJob = (v) => (fx === 1 ? v : +(num(v, 0) / fx).toFixed(4));

    const parts = arrayOf(i.parts).map(p => Object.assign({}, p, {
      partStatus: p.partStatus || 'pending',
    }, fx !== 1 && isAgreed(p) ? { agreedPrice: +toJob(p.agreedPrice).toFixed(2) } : {}));
    const totalBaseCost = parts.reduce((s, p) => s + num(p.baseCost, 0), 0);
    const totalPrintTime = parts.reduce((s, p) => s + num(p.printTime, 0), 0);
    // A percentage line is a share of the bill whatever its currency; a fixed
    // line is an amount typed in the shop's currency.
    const extraLines = arrayOf(i.extraLines).map((l) => (fx !== 1 && l && !pricing().isPercentLine(l)
      ? Object.assign({}, l, { amount: +toJob(l.amount).toFixed(2) }) : l));

    // The cart in two halves: what the customer has agreed a price for, and
    // what is priced at cost plus margin.
    const agreedAmount = parts.reduce((s, p) => s + (isAgreed(p)
      ? positive(p.agreedPrice) * Math.max(1, num(p.qty, 1)) : 0), 0);
    // The components ride with the costed half: the catalogue prices them at
    // cost plus margin, and no customer agreement names them.
    const components = arrayOf(i.components).filter(x => x && x.consumableId).map(x => Object.assign({}, x));
    const assemblyQty = num(i.assemblyQty, 0) > 0 ? num(i.assemblyQty, 1) : 1;
    const compCost = componentsCost(components, assemblyQty, c.consumables);
    // A product's labour and packaging, ONCE, at the ORDER level (lib/product-
    // pricing.js productJobParts): costed and marked up with the parts, as the
    // catalogue prices them, never a part of their own. Shop currency.
    const labourCost = positive(i.labourCost);
    const packagingCost = positive(i.packagingCost);
    const costedBase = parts.reduce((s, p) => s + (isAgreed(p) ? 0 : num(p.baseCost, 0)), 0) + compCost;
    // In the PRICE only in proportion to the parts that are costed (by their
    // cost), never on top of what the customer AGREED: a job whose every part
    // has an agreed price priced 300 at 419.63, its invoice lines still
    // summing to 300 (money review of #2581). Always stored as COST, whole.
    const costedAll = costedBase + (labourCost + packagingCost) * costedShare(parts);

    const P = pricing();
    if (!P) throw new Error('KhaytOrderNew needs KhaytPricing');
    const rushEnabled = !!i.rushEnabled;
    const quote = P.quoteTotal({
      baseCost: toJob(costedAll),
      agreedAmount,
      qty: 1,                    // the cart's parts already carry their own qty
      margin: positive(i.margin),
      priceTier: null,           // a tier never applies to a multi-line cart
      discountPct: Math.min(100, positive(i.discountPct)),
      rushEnabled,
      rushPct: rushEnabled ? num(settings.rushFeePct, 25) : 0,
      shippingCost: toJob(positive(i.shippingCost)),
      extraLines,
      priceRound: i.priceRound || null,
      priceOverride: i.priceOverride,
      overheadPerHour: toJob(positive(i.overheadPerHour)),
      printHours: overheadHours(parts, { productId: i.productId }),
      business: true,
    });
    return { cur, fx, toJob, parts, totalPrintTime, extraLines, agreedAmount, components, assemblyQty, compCost, labourCost, packagingCost, costedBase: costedAll, P, quote };
  }

  /**
   * The total a new job WOULD be recorded at, for a screen that shows it while
   * the job is typed — `quoteTotal`'s result for exactly what `newOrder` would
   * price, plus the job's currency. Pure: no invoice or quote number is
   * allocated, no counter in `settings` moves, no token is needed.
   *
   * `input` and `ctx` as `newOrder` (only `settings` and `clients` are read).
   * Returns `{ total, currency, quote }`, `quote` being `quoteTotal`'s whole
   * answer (`computedTotal`, `priceSource`, `rushFee`…).
   */
  function previewTotal(input, ctx) {
    const p = priced(ctxOf(input), ctxOf(ctx));
    return { total: +p.quote.total.toFixed(2), currency: p.cur.currency, quote: p.quote };
  }

  /**
   * Whether a new job can be taken (or saved as a quote) as it stands:
   * `{ ok: true, reason: null }`, or `{ ok: false, reason }` —
   *   'no_parts'   the cart is empty: a job is made of at least one part.
   * A screen keeps its Take job / Save as quote off until `ok`.
   */
  function canTake(input) {
    const parts = arrayOf(ctxOf(input).parts).filter((p) => p && typeof p === 'object');
    if (parts.length === 0) return { ok: false, reason: 'no_parts' };
    return { ok: true, reason: null };
  }

  /**
   * A new job, as the book records it.
   *
   * `input`:
   *   `parts`        the cart, each already carrying its own cost fields
   *   `project`      what the job is called
   *   `clientId`, `clientRef`, `productId`, `machineId`, `currency`
   *   `margin`, `discountPct`, `shippingCost`, `depositAmount`
   *   `rushEnabled`, `extraLines`, `components`, `assemblyQty`
   *   `priceRound`   `{ step, mode }` — round the total, as a product's price is
   *   `priceOverride` a typed total, used as is — in the JOB's currency
   *   `asQuote`      a quote rather than an order
   *   `fromStock`    this piece came off the shelf; it was printed in a batch
   *                  weeks ago and is being SOLD now, not made now
   *   `overheadPerHour` the shop's fixed costs per print hour, as the screen
   *                  that took the job showed them (`lib/overhead-rate.js`
   *                  `perHour`) — absent or 0 unless the shop turned it on
   *
   * A part carrying `agreedPrice` (set by `lib/price-agreements.js` from the
   * customer's record) is priced at that figure per unit and NOT marked up;
   * the rest of the cart is cost plus margin. Each part's `baseCost` stays
   * the true cost of that part, agreed or not — it is what a margin is
   * measured against, and an agreed price that overwrote it would report the
   * part as sold at cost.
   *
   * Components are costed from `ctx.consumables` (see `componentsCost`) and
   * priced at cost plus margin with the rest of the cart, as the catalogue
   * prices them; their cost is frozen on the record as `componentsCost`.
   *
   * Every other money input (costs, shipping, deposit, fixed extra lines,
   * overhead, agreed prices) is in the SHOP's currency, as the calculator
   * shows it, and is converted to the job's currency (`jobCurrency`). Costs
   * stay in the shop's currency on the record (`baseCost`, `componentsCost`,
   * `overheadCost`), as every report reads them.
   *
   * `ctx`: `{ settings, orders, now, tokens, consumables, clients }`. `tokens` is
   * `{ tracking, quoteApproval, id }`: the first two 16 bytes each, `id` at
   * least 4 — the random tag on the job's id (`mintOrderId`).
   */
  /**
   * The paired slicer plugin's file this job was made from, as the Mac's
   * "From slicer" inbox knew it, or null. Copied field by field: the plugin's
   * Khayt tab shows that plugin its OWN file's name beside the job
   * (`lib/connector-queue.js fileOf`), and nothing else about the job.
   */
  function slicerOrigin(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const id = typeof v.connectorId === 'string' && /^dev_[A-Za-z0-9_-]{12,40}$/.test(v.connectorId) ? v.connectorId : null;
    // eslint-disable-next-line no-control-regex
    const name = typeof v.name === 'string' ? v.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200) : '';
    if (!id || !name) return null;
    const out = { connectorId: id, name };
    if (typeof v.sha256 === 'string' && /^[0-9a-f]{64}$/.test(v.sha256)) out.sha256 = v.sha256;
    if (typeof v.sliceId === 'string' && /^[A-Z2-7]{16}$/.test(v.sliceId)) out.sliceId = v.sliceId;
    return out;
  }

  function newOrder(input, ctx) {
    const i = ctxOf(input);
    const c = ctxOf(ctx);
    const settings = c.settings || {};
    const orders = arrayOf(c.orders);
    const now = c.now instanceof Date ? c.now : new Date(typeof c.now === 'number' ? c.now : Date.now());
    const tokens = ctxOf(c.tokens);
    const asQuote = !!i.asQuote;
    const { cur, fx, toJob, parts, totalPrintTime, extraLines, agreedAmount, components, assemblyQty, compCost, labourCost, packagingCost, costedBase, P, quote } = priced(i, c);

    const year = now.getFullYear();
    const prefix = asQuote ? (settings.quotePrefix || 'QUO') : (settings.invPrefix || 'INV');
    // Only the real invoice counter advances for an order; a quote is not an
    // invoice and must not consume a number the tax authority will ask about.
    // A number ALREADY ALLOCATED (`ctx.allocated`): the desktop's window takes its numbers from main's one
    // allocator, inside the write chain (lib/main/invoice-numbers.js, #3166 review), and hands them in;
    // nothing is allocated here then, and the window's settings are not touched. `{ invoice: { number,
    // seq4 } }` for an order, `{ quoteSeq }` for a quote. Without it, as before: from `settings`.
    const given = c.allocated && typeof c.allocated === 'object' ? c.allocated : null;
    const givenInv = given && given.invoice && typeof given.invoice.number === 'string' && given.invoice.seq4 ? given.invoice : null;
    const givenSeq = given && typeof given.quoteSeq === 'string' && given.quoteSeq ? given.quoteSeq : null;
    // OFFLINE (`ctx.offline === true`): a phone writing its own book, whose copy of `settings` it
    // never writes back (settings travel no outbox). A number taken from that copy would be handed
    // out again by the computer that owns the counter: a duplicated TAX invoice number. So nothing
    // is allocated and no counter moves. The id is the counter-free form the phone's offline New
    // order has always minted, `${prefix}-${year}-<ms>-<4 hex>` (iOS BookWriter.orderRecord), which
    // `highestSeq` never counts. A plain job's id is its invoice number (`invoiceNumberOwed`); a quote
    // gets its number when accepted (`ensureInvoiceNumber`), as for every phone-made job before.
    const offline = c.offline === true;
    const invoice = asQuote || offline ? null : (givenInv || allocateInvoice(settings, year, orders));
    const invoiceNum = invoice ? invoice.number : null;
    const seq = offline ? null : asQuote ? (givenSeq || allocateQuoteSeq(settings, year, orders)) : invoice.seq4;
    const jobNumber = offline ? undefined : `${prefix}-${year}-${seq}`;

    const deposit = toJob(positive(i.depositAmount));
    const finalPrice = +quote.total.toFixed(2);
    const discountPct = Math.min(100, positive(i.discountPct));
    const shippingCost = toJob(positive(i.shippingCost));
    const rushFee = quote.rushFee > 0 ? +quote.rushFee.toFixed(2) : 0;
    // Unique across computers; `jobNumber` is the readable half (mintOrderId).
    const id = offline ? offlineOrderId(prefix, year, now, tokens.id) : mintOrderId(jobNumber, tokens.id);
    // Every part leaves here with an id. A cart part without one used to be
    // stored without one, and the Mac then made one up on every read
    // (lib/part-ids.js says why that broke editing it).
    const PI = sibling('KhaytPartIds', './part-ids.js');
    if (PI && typeof PI.assignOrder === 'function') PI.assignOrder({ id, parts });

    const created = {
      id,
      jobNumber,
      invoiceNum,
      invoiceNumber: invoiceNum,
      date: localDateStr(now),
      timestamp: now.toISOString(),
      project: i.project || '',
      clientId: i.clientId || null,
      productId: i.productId || null,
      currency: cur.currency,
      // The rate the price was converted at (shop currency per one unit of
      // `currency`), kept so a document that must state the amount in the
      // shop's currency — the ZATCA QR's total and VAT are riyals
      // (lib/zatca-qr.js qrAmounts) — uses the rate the customer was quoted
      // at, not whatever Settings holds on the day it is reprinted. Only on a
      // converted job, so an ordinary job's shape is unchanged.
      ...(cur.fx !== 1 ? { fxRate: cur.fx } : {}),
      // NOT filtered for blanks. A part with no filament chosen contributes an
      // empty string, so a two-part job can read "PLA, " with a dangling comma.
      // That is what every record already in a shop's book carries, and a lift
      // whose job is to change nothing does not quietly tidy a display string.
      material: [...new Set(parts.map(p => p.material))].join(', '),
      printTime: +totalPrintTime.toFixed(1),
      price: finalPrice,
      discountPct: discountPct || 0,
      priceBeforeDiscount: discountPct > 0 ? +quote.priceBeforeDiscount.toFixed(2) : null,
      // How the price was reached, only when something other than the
      // arithmetic reached it — every record before this had none of these,
      // and a field that is always present is a field every reader must learn.
      ...(agreedAmount > 0 ? { agreedAmount: +agreedAmount.toFixed(2) } : {}),
      ...(quote.priceSource !== 'base' ? {
        computedPrice: +quote.computedTotal.toFixed(2),
        priceSource: quote.priceSource,
      } : {}),
      ...(quote.priceSource === 'rounded' ? { priceRound: { step: positive(i.priceRound.step), mode: i.priceRound.mode || 'nearest' } } : {}),
      ...(quote.priceSource === 'override' ? { priceOverride: finalPrice } : {}),
      shippingCost: shippingCost > 0 ? +shippingCost.toFixed(2) : 0,
      deliveredAt: null,
      carrier: null,
      trackingNumber: null,
      labelUrl: null,
      shippedAt: null,
      shippingStatus: null,
      shippingHistory: [],
      shippingService: null,
      shipmentMeta: null,
      attachedFiles: [],
      // `amount` is frozen at the resolved figure so an invoice never recomputes
      // a percentage against a base that has since changed. `pct` is kept beside
      // it so the row still reads as "6.5%" — pricing ignores `amount` on a
      // percentage line, so carrying both cannot double-charge.
      extraLines: extraLines.length > 0
        ? P.resolveExtraLines(extraLines, quote.extrasBase, quote.feeBase)
           .map((r, n) => Object.assign({}, extraLines[n], { label: r.label, amount: r.amount }))
        : undefined,
      // ── SOLD OFF THE SHELF, NOT MADE TO ORDER ────────────────────────
      //
      // A marker, never a calculation. The piece was printed in a batch weeks
      // ago and is being sold today, so its price, its cost AND its print
      // hours all land on the sale — which is the only combination that keeps
      // the existing figures true. Cost without hours would inflate revenue
      // per print-hour in `cost-trends.js`, which divides one by the other;
      // hours without cost would show a machine earning nothing.
      //
      // The KEY IS ABSENT on an ordinary job, rather than present and
      // undefined. `fromStock: undefined` reads the same through
      // `JSON.stringify` and is a different object — `Object.keys` sees it,
      // and so does the characterization test that pins this record against
      // the implementation it was lifted out of. A record shape that changes
      // for every job in every book was not what this field is for.
      ...(i.fromStock === true ? { fromStock: true } : {}),
      status: asQuote ? 'quote' : 'pending',
      statusHistory: [{ status: asQuote ? 'quote' : 'pending', at: now.toISOString() }],
      queuePos: orders.filter(o => o && o.status === 'pending').length + 1,
      machineId: i.machineId || null,
      materialDeducted: false,
      // The deposit as TAKEN — clamped to the bill like `paidAmount` below.
      // Stored as typed, a 200 deposit on a 115 bill read 200 here and 115
      // paid, and the deposit audit flagged the shop's own new order.
      depositAmount: depositFields(deposit, finalPrice, settings).paidAmount,
      // Derived here rather than taken, for the reason lib/order-payment.js
      // exists: a stored status that disagrees with the arithmetic is how an
      // order sits in receivables after it was settled.
      // and on a shop that adds tax on top, judged against price + tax — see
      // `depositFields`. `paidGross` is ABSENT on a job taken without one.
      ...depositFields(deposit, finalPrice, settings),
      // The deposit is the first entry of the job's payment log (lib/order-payment.js), dated the
      // day the job was taken. ABSENT on a job taken without one, as `paidGross` is.
      ...(depositFields(deposit, finalPrice, settings).paidAmount > 0
        ? { paymentLog: [{ at: localDateStr(now), amount: depositFields(deposit, finalPrice, settings).paidAmount, method: null }] }
        : {}),
      paymentMethod: null,
      paidAt: null,
      // Empty for a job taken fresh. A COPY of a job (`lib/record-duplicate.js`)
      // carries what was written about the work; nothing else passes notes.
      notes: typeof i.notes === 'string' ? i.notes : '',
      internalNotes: typeof i.internalNotes === 'string' ? i.internalNotes : '',
      invoiceNotes: typeof i.invoiceNotes === 'string' ? i.invoiceNotes : '',
      clientRef: i.clientRef || null,
      tags: [],
      // The day the shop PROMISED, when it said one ("by Thursday") — a
      // plain YYYY-MM-DD. Otherwise the estimate from the queue, as before.
      dueDate: asQuote ? null
        : (typeof i.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(i.dueDate) ? i.dueDate
          : estimateDueDate(orders, totalPrintTime, settings, now)),
      // Normal unless the shop said otherwise when taking it. `priorityLevel`
      // is written only then, as `order-edit.js priorityFrom` writes it, so a
      // job taken the ordinary way keeps the shape it always had.
      ...(i.priorityLevel === 'high' || i.priorityLevel === 'urgent'
        ? { priority: true, priorityLevel: i.priorityLevel } : { priority: false }),
      // The percentage the shop typed on cost (its markup), kept so a later
      // edit shows what was typed instead of working it back from the total
      // (`order-edit.js marginOf`). ABSENT where it priced nothing: a typed
      // total, or a cart whose every part has an agreed price.
      ...(quote.priceSource !== 'override' && costedBase > 0
        ? { marginPct: +positive(i.margin).toFixed(2) } : {}),
      printPhotos: [],
      parts,
      components,
      assemblyQty,
      // What the components cost when the job was taken, frozen like a part's
      // `baseCost` — the price above includes them, so the cost beside it has
      // to. ABSENT on a job with none, so every other record keeps its shape.
      ...(compCost > 0 ? { componentsCost: +compCost.toFixed(2) } : {}),
      // A product's labour and packaging, once, frozen like componentsCost
      // (shop currency). ABSENT unless the job was taken from a product with
      // its own rates, so every other record keeps its shape.
      ...(labourCost > 0 ? { labourCost: +labourCost.toFixed(4) } : {}),
      ...(packagingCost > 0 ? { packagingCost: +packagingCost.toFixed(4) } : {}),
      // The share of the shop's fixed costs this job was priced to carry
      // (lib/overhead-rate.js). Beside the parts' cost, NEVER inside it: the
      // P&L and the break-even target count the fixed costs themselves, and a
      // part cost holding a slice of them would count them twice. Absent when
      // the line is off, so every other record keeps its shape.
      // Not when the price was TYPED (`priceOverride`): that figure is what the
      // customer pays whatever the cost lines say, so nothing of it was priced
      // to carry the overhead, and a record claiming it was would misreport.
      ...(quote.overhead > 0 && quote.priceSource !== 'override'
        ? { overheadCost: +(quote.overhead * fx).toFixed(2) } : {}),
      actualPrintTime: null,
      actualWeight: null,
      quoteSentAt: asQuote ? localDateStr(now) : null,
      rushFee: rushFee > 0 ? rushFee : undefined,
      rushFeeAmount: rushFee,
      quoteExpiresAt: asQuote
        ? localDateStr(new Date(now.getTime() + num(settings.quoteValidityDays, 7) * 86400000))
        : null,
      quoteApprovalToken: asQuote && tokens.quoteApproval ? hex(tokens.quoteApproval) : undefined,
      quoteAcceptedAt: null,
      quoteVersion: asQuote ? 1 : undefined,
      // This app stamps `quoteSharedAt` when the quote goes out, so a quote
      // without that stamp is known to be a draft (order-edit.js quoteIsDraft).
      // A quote from an older app has neither and is treated as seen.
      ...(asQuote ? { quoteShareStamped: true } : {}),
      quoteRevisions: asQuote ? [] : undefined,
      trackingToken: tokens.tracking ? hex(tokens.tracking) : undefined,
      // Made from a file a paired slicer plugin sent (the Mac's inbox). ABSENT
      // otherwise, so every other record keeps its shape.
      ...(slicerOrigin(i.fromSlicer) ? { fromSlicer: slicerOrigin(i.fromSlicer) } : {}),
    };
    // Issued here (a real invoice, not a quote): stamped as newly issued (stampIssued).
    // Offline: no number, so no issue stamp either; a stamp on an unnumbered job is a stray one
    // (`issuedWithoutNumber`, #3255). It is stamped when it is first numbered or invoiced.
    if (invoice) stampIssued(created, settings, c.clients, { newlyIssued: true });
    if (offline) delete created.jobNumber;
    // OWED A NUMBER (Dev Hub, Dec 18): made offline by a phone whose book has a computer that owns
    // the counter (`ctx.numberOwed`, the phone's say). That computer numbers it on arrival
    // (`numberOnArrival`); until then its invoice is not issued (`invoiceNumberOwed`). Without the
    // flag, an offline job is numbered by its id, as before.
    if (offline && !asQuote && typeof c.numberOwed === 'string' && COMPUTER_ID_RE.test(c.numberOwed)) created.numberOwed = c.numberOwed;
    return created;
  }

  /**
   * Give a job whose printed number another job already carries the next
   * free one. The id never changes: payments, links and the phone point at it.
   *
   * Two computers offline at once can both reach for the same next invoice
   * number (the counter reads the book, but only once the other job has
   * synced). `KhaytInvoiceDocument.duplicateNumbers` finds the pairs; this is
   * the one fix offered, and it is the shop's to press — a number may already
   * be on a paper in a customer's hands, and only the shop knows which.
   *
   * What changes is whatever that job PRINTS (`documentNumber`):
   *   - a quote: its `jobNumber`, from the quote counter;
   *   - a job that began as a quote: its invoice number;
   *   - any other job: its invoice number and its `jobNumber` together, as a
   *     new job takes them. An older job whose id is its number gains a
   *     `jobNumber`, which is what prints from then on.
   * `renumberedFrom` keeps what it printed before. Returns the new number.
   *
   * IN THE GROUP'S OWN YEAR. `year` is the year of the duplicate pair, not
   * today's: a 2025 pair gets a free 2025 number — the highest that year holds
   * in the book, plus one. The shop's counter moves only when `year` is the
   * year it is counting; a past year's renumber leaves it exactly as it was,
   * so this January's sequence is not reset to 2025's. When it does move,
   * `settings` IS MUTATED, as by `newOrder`, and the caller writes both.
   */
  function renumber(order, settings, orders, year, clients) {
    if (!order || typeof order !== 'object') return null;
    const live = settings || {};
    const quote = order.status === 'quote';
    // Numbered before (either spelling): its stamp is what was issued and stays. None: this is its
    // first number, and stampNewlyIssued stamps it now (keeping the stamp of one issued without one).
    const hadNumber = hasInvoiceNumber(order);
    // A phone job numbered on arrival, or marked for it, prints its invoice number as an accepted
    // quote does (documentNumber), so it is renumbered the same way: its invoice number only.
    const arrived = order.status !== 'quote' && (order.numberedOnArrival === true || owedTo(order) != null);
    const counting = quote ? live.quoteNumYear : live.invNumYear;
    // Another year's counter is a scratch copy started at 1: the book alone
    // (`highestSeq`) decides the number, and nothing is written back.
    const s = (!counting || counting === year)
      ? live
      : Object.assign({}, live, quote ? { quoteNumYear: year, quoteNumNext: 1 }
                                      : { invNumYear: year, invNumNext: 1 });
    const D = global.KhaytInvoiceDocument;
    const before = D && typeof D.documentNumber === 'function'
      ? D.documentNumber(order, s) : (order.invoiceNumber || order.jobNumber || order.id);
    let given;
    if (order.status === 'quote') {
      const seq = allocateQuoteSeq(s, year, orders);
      given = order.jobNumber = `${s.quotePrefix || 'QUO'}-${year}-${seq}`;
    } else if (beganAsQuote(order, s) || arrived) {
      given = allocateInvoiceNumber(s, year, orders);
      order.invoiceNum = given;
      order.invoiceNumber = given;
      if (arrived) order.numberedOnArrival = true;
    } else {
      const inv = allocateInvoice(s, year, orders);
      order.invoiceNum = inv.number;
      order.invoiceNumber = inv.number;
      given = order.jobNumber = `${s.invPrefix || 'INV'}-${year}-${inv.seq4}`;
    }
    if (order.status !== 'quote') (hadNumber ? stampIssued : stampNewlyIssued)(order, s, clients);
    // Numbered: owed nothing now, on any computer (Fable, #3446 re-review). The undo puts it back.
    if (order.status !== 'quote') delete order.numberOwed;
    if (before && before !== given) order.renumberedFrom = before;
    return given;
  }

  /**
   * What `renumber` may change, taken BEFORE it runs, so a misclick can be
   * undone (`undoRenumber`). The job's number fields and the two counters, and the tax stamp
   * `renumber` gives a job issued before stamps existed (stampIssued, #3120 review): an undo takes
   * it back off, as it was.
   */
  // The buyer and the kind too (#3251 review): a first number drops and restamps them, and the undo
  // puts them back as they were.
  const RENUMBER_FIELDS = ['jobNumber', 'invoiceNumber', 'invoiceNum', 'renumberedFrom', 'invoiceTax', 'invoiceTaxHeld',
    'invoiceBuyer', 'invoiceType', 'invoiceQr', 'numberOwed', 'numberedOnArrival', 'voidedNumbers'];
  const COUNTER_FIELDS = ['invNumNext', 'invNumYear', 'quoteNumNext', 'quoteNumYear'];
  function renumberSnapshot(order, settings) {
    const pick = (src, keys) => {
      const out = {};
      for (const k of keys) out[k] = (src && Object.prototype.hasOwnProperty.call(src, k)) ? src[k] : null;
      return out;
    };
    return { order: pick(order, RENUMBER_FIELDS), settings: pick(settings, COUNTER_FIELDS) };
  }

  /**
   * Put a renumbered job back as it was. `before` is the snapshot taken
   * before `renumber`. The job's fields come back; THE COUNTER NEVER DOES
   * (Dev Hub for Turki, #3446): the number the renumber gave stays used, and
   * leaves a gap. A duplicate invoice number is never acceptable and a gap is:
   * the withdrawn number may already be on another device's copy of the job
   * (keepNumbers keeps it there, write-once), so giving it back to the counter
   * could print it on a second job. It is written on the job as voided and seen, so a copy that still
   * carries it doesn't bring it back (`renumberOf`). Mutates `order` only; `settings` is taken for the
   * callers' sake and left alone.
   */
  function undoRenumber(order, settings, before, after) {
    if (!order || !before) return false;
    const gave = numberOf(after && after.order), voided = order.voidedNumbers;   // rows added since stay
    for (const k of RENUMBER_FIELDS) {
      const v = before.order ? before.order[k] : null;
      if (v === null || v === undefined) delete order[k]; else order[k] = v;
    }
    const rows = mergeVoided(voided, gave && gave !== numberOf(order) ? [{ number: gave, reason: 'renumbered', ok: true }] : []);
    if (rows.length) order.voidedNumbers = rows; else delete order.voidedNumbers;
    return true;
  }

  /** How many random bytes each token needs. */
  const TOKEN_BYTES = 16;

  const api = {
    costedShare, TOKEN_BYTES,
    allocateInvoice, allocateInvoiceNumber, allocateQuoteSeq, mintOrderId, jobRef, renumber, renumberSnapshot, undoRenumber, avgDailyWorkingHours,
    estimateDueDate, newOrder, previewTotal, canTake, componentsCost, jobCurrency, jobRate, typedPrice, inShopCurrency, overheadHours, isAgreed,
    invoiceNumberOwed, stampIssued, stampNewlyIssued, takeIssueStamp, ISSUE_STAMP_FIELDS,
    hasInvoiceNumber, issuedWithoutNumber, wasIssued, keepIssuedFromDisk, ensureInvoiceNumber, beganAsQuote,
    awaitingApproval, hasInvoiceNumber, markNumberPending, clearNumberPending, numberTurn, claimNumber, numberHeldElsewhere, numbersStuck, numbersElsewhere, usedIn, hasProof, keepUndone, joinUndone, sameNote, heldWaits, keepWaits, RENUMBER_FIELDS, numberOnArrival, keepNumbers, dropAddedMarkers, owedTo,
    ISSUE_DATE_FIELDS, issueOrder, stampNumbered, voidedToCheck, okVoided, numberUsed, twoNumbers, toSettle, spentNumbers, voidedNumbersIn,
    adoptable, adopt, markSeen, madeAt, isoMs, dateMs, ADOPT_AFTER_MS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytOrderNew = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
