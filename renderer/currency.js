/**
 * Multi-currency catalogue and conversion (uses global settings, clients, fmtMoney).
 */
(function (global) {
  // The table is lib/currencies.js, because the invoice formats against it
  // and the Mac app prints the invoice with no renderer to read it from.
  const CURRENCIES = ((typeof globalThis !== 'undefined' && globalThis.KhaytCurrencies)
    || (() => { try { return require('../lib/currencies.js'); } catch (e) { return { CURRENCIES: {} }; } })()).CURRENCIES;

  const fmtMoney = (n) => global.fmtMoney(n);

  function fmtPrice(n) {
    const cur = CURRENCIES[global.settings?.currency] || CURRENCIES.SAR;
    const num = fmtMoney(n);
    return cur.pos === 'before' ? `${cur.symbol}\u202f${num}` : `${num}\u202f${cur.symbol}`;
  }

  /** As fmtPrice, UNGROUPED ("15605.00 SAR"): for the printed statements, which print as the Mac's do. */
  function fmtPricePlain(n) {
    const cur = CURRENCIES[global.settings?.currency] || CURRENCIES.SAR;
    const num = (typeof global.fmtMoneyPlain === 'function' ? global.fmtMoneyPlain : global.fmtMoney)(n);
    return cur.pos === 'before' ? `${cur.symbol}\u202f${num}` : `${num}\u202f${cur.symbol}`;
  }

  function currencySymbol() {
    return (CURRENCIES[global.settings?.currency] || CURRENCIES.SAR).symbol;
  }

  /**
   * As fmtMoneyIn, at the currency's OWN minor digits (lib/currencies.js minorDigits): a Kuwaiti
   * dinar's 10.125 stays 10.125, a yen has none. For the money screens whose figures are compared
   * (owed back, the payment sheet's cap): a figure shown at 2 places that the rule then refuses is a
   * lie (#3069 review).
   */
  function fmtMoneyMinor(n, currencyCode) {
    // The shared rule (lib/currencies.js formatMoney), which the Mac is held to by the same vectors.
    const L = (typeof globalThis !== 'undefined' && globalThis.KhaytCurrencies) || null;
    const code = currencyCode || global.settings?.currency || 'SAR';
    // The shared rule writes it ungrouped (its vectors say so: the Mac reads them); on screen it is grouped
    // here, as every other figure (UI review Dec 13).
    const group = typeof global.groupDigits === 'function' ? global.groupDigits : (x) => x;
    if (L && typeof L.formatMoney === 'function') return group(L.formatMoney(n, code));
    const cur = CURRENCIES[code] || { symbol: String(code), pos: 'after' };
    const val = group((Math.round((+n || 0) * 100) / 100).toFixed(2));
    return cur.pos === 'before' ? `${cur.symbol} ${val}` : `${val} ${cur.symbol}`;
  }

  function fmtMoneyIn(n, currencyCode) {
    const cur = CURRENCIES[currencyCode] || CURRENCIES[global.settings?.currency] || CURRENCIES.SAR;
    const val = fmtMoney(n);
    // U+202F, as `fmtPrice` joins them: a plain space let "€ 100.00" wrap
    // between the mark and the figure in a narrow cell.
    return cur.pos === 'before' ? `${cur.symbol} ${val}` : `${val} ${cur.symbol}`;
  }

  /* The rules moved to lib/order-money.js so the Mac app could use the same
   * ones — it needed "what did this order earn" for its dashboard, and the
   * alternative was a second implementation of revenue. These wrappers keep the
   * names and signatures every call site already uses, and supply the globals
   * that module deliberately does not reach for. */
  /* require() under Node and the test suite; the global under the renderer,
   * where lib/ modules arrive as <script> tags and order-money.js is loaded
   * first. Same shape as lib/nozzle-wear.js, and for the same reason: a file
   * that works in one runtime and throws in the other is not shared code. */
  let _money;
  const M = () => {
    if (_money) return _money;
    if (global.KhaytOrderMoney) { _money = global.KhaytOrderMoney; return _money; }
    try { _money = require('../lib/order-money.js'); } catch (e) { _money = null; }
    return _money;
  };
  // The book, passed as ctx.orders so a carry from a voided invoice counts (lib/order-payment.js
  // effectiveCarry). `printLog` is a top-level `let` (app-state.js): a global binding, NOT a
  // property of window, so it is read by name.
  const theBook = () => (typeof printLog !== 'undefined' && Array.isArray(printLog) ? printLog : undefined);
  const ctx = () => ({ settings: global.settings || {}, clients: global.clients || [], orders: theBook() });

  function clientCurrency(clientId) {
    return M().clientCurrency(clientId, ctx());
  }

  /** Resolve an order's currency: an explicit per-order override wins, else the
   *  client's currency, else the shop base. Lets a single quote be priced in a
   *  currency that differs from the client default (or for a client-less quote). */
  function orderCurrency(o) {
    return M().orderCurrency(o, ctx(), CURRENCIES);
  }

  /**
   * One of a JOB's own figures (its price, what it still owes), written in
   * the job's currency. `fmtPrice` puts the SHOP's mark on whatever it is
   * handed, and since a job is converted into the client's currency when it
   * is saved (lib/order-new.js jobCurrency) a EUR job's 100 read "100.00 SAR"
   * in the orders log, on the board and in a customer's history. The shop's
   * own currency still goes through `fmtPrice`, so those rows are unchanged.
   */
  function fmtOrderPrice(n, o) {
    const code = orderCurrency(o || {});
    const base = global.settings?.currency || 'SAR';
    return !code || code === base ? fmtPrice(n) : fmtMoneyIn(n, code);
  }

  /** Is this job's price still to be set (lib/part-from-print-file.js priceNeeded)? */
  function priceIsTbd(o) {
    const F = global.KhaytPartFromPrintFile;
    return !!(o && o.priceToSet === true && F && F.priceNeeded(o));
  }

  /** "Price to be set", as a label of its own (the words are also used inside a sentence). */
  function priceTbdText() {
    const s = String(global.t('job.price_tbd'));
    const lang = (typeof global.localeTag === 'function' && global.localeTag()) || 'en';
    return s.charAt(0).toLocaleUpperCase(lang) + s.slice(1);
  }

  /** What a list or a card writes for a job's price: the amount, or that nobody has set it. As text. */
  const fmtJobPrice = (o) => (priceIsTbd(o) ? priceTbdText() : fmtOrderPrice(o.price, o));

  /** The mark a job's own figures are written in — for a label beside a
   *  field that takes an amount in the job's currency (a credit note). */
  function orderCurrencySymbol(o) {
    const code = orderCurrency(o || {});
    return (CURRENCIES[code] || CURRENCIES[global.settings?.currency] || CURRENCIES.SAR).symbol;
  }

  /**
   * A total across jobs in the shop's currency — the reports' own figure
   * (lib/order-money.js earnedTotalBase): each job at the rate it was saved
   * at, one saved before rates were kept at today's.
   */
  function fmtJobsTotal(orders) {
    return fmtPrice(M().earnedTotalBase(orders, ctx(), CURRENCIES));
  }

  function convertToBase(amount, fromCurrency) {
    return M().convertToBase(amount, fromCurrency, ctx());
  }

  /** One of an ORDER's amounts in the shop's currency, at its saved rate when
   *  it has one (lib/order-money.js orderToBase). Prefer this to
   *  `convertToBase` whenever the amount belongs to an order. */
  function orderToBase(amount, o) {
    return M().orderToBase(amount, o, ctx(), CURRENCIES);
  }

  function orderRevenueBase(o) {
    return M().orderRevenueBase(o, ctx(), CURRENCIES);
  }

  /** Total credit notes issued against an order, in the ORDER's own currency. */
  function orderCreditedRaw(o) {
    return M().orderCreditedRaw(o);
  }

  /** Total credit notes issued against an order, in the shop's base currency. */
  function orderCreditedBase(o) {
    return M().orderCreditedBase(o, ctx(), CURRENCIES);
  }

  /**
   * Revenue actually EARNED on an order: the price less any credit notes.
   *
   * orderRevenueBase is the gross invoiced figure and is right for reproducing a
   * document (the invoice, a statement's charges line, a journal's invoice
   * entry). It is wrong for any question of the form "how much did the shop
   * earn", because a refund never touches price or paidAmount —
   * generateCreditNote records the credit only in creditNotes[], and sets
   * creditedAt only on a FULL credit. A PARTIAL refund therefore leaves a plain
   * completed order with no voidedAt and no other marker, so a status filter
   * books the full price as revenue and the full VAT with it.
   *
   * giftCardDiscount is deliberately NOT subtracted. Issuing a gift card does
   * not create an order (giftCards[] is its own collection), so redemption is
   * the only moment that money can be recognised as revenue — netting it here
   * would make it revenue nowhere at all. Every other path already treats it as
   * a tender, not a discount: payStatus adds it to cash paid, the client
   * statement totals it as its own settlement line, and the journal clears it
   * against the gift-card liability. Credit notes are the opposite: a genuine
   * reduction of the sale.
   */
  function orderNetRevenueBase(o) {
    return M().orderNetRevenueBase(o, ctx(), CURRENCIES);
  }

  /**
   * What is still outstanding, in the ORDER'S OWN currency.
   *
   * Same rules as orderOwedBase — credit notes, gift-card redemption and cash
   * all pay an order down — but without converting to base, because the caller
   * is writing amounts BACK onto the order. An instalment plan denominated in
   * the shop's base currency on an order priced in another is a second bug.
   *
   * The instalment generator passed the gross price, so a job with a deposit
   * already taken produced a schedule that billed the deposit a second time:
   * SAR 3,000 across three payments on a job with SAR 2,000 left to pay.
   */
  function orderOwedRaw(o) {
    // ctx() carries the shop's settings: a tax-added shop is owed the tax too.
    return M().orderOwedRaw(o, ctx());
  }

  /**
   * What an order EARNED the shop: its revenue in base currency, net of the
   * tax collected for the government (lib/order-money.js orderEarnedBase).
   * For profit and margin screens. Revenue and cash screens keep
   * orderNetRevenueBase, which is what the customer was charged.
   */
  function orderEarnedBase(o) {
    return M().orderEarnedBase(o, ctx(), CURRENCIES);
  }

  function orderOwedBase(o) {
    return M().orderOwedBase(o, ctx(), CURRENCIES);
  }

  /**
   * Write on a new job the currency its figures are in (`code`, else the
   * shop's). A job with no `currency` is read in its customer's, so a request
   * priced in riyals for a customer who bills in EUR read as EUR, and changing
   * a customer's currency later revalued every such job. Left off only where
   * it changes nothing: shop currency, for a customer who bills in it (so an
   * ordinary job's shape is unchanged). A job that already says is left alone.
   */
  function stampJobCurrency(job, code) {
    if (!job || typeof job !== 'object' || job.currency) return job;
    const base = global.settings?.currency || 'SAR';
    const cur = code || base;
    if (cur === base && clientCurrency(job.clientId) === base) return job;
    job.currency = cur;
    return job;
  }

  function refreshCurrencyLabels() {
    const sym = currencySymbol();
    document.querySelectorAll('[data-i18n="common.currency"]').forEach((el) => {
      el.textContent = sym;
    });
  }

  const api = {
    CURRENCIES,
    fmtPrice,
    fmtPricePlain,
    currencySymbol,
    fmtMoneyIn,
    fmtMoneyMinor,
    fmtOrderPrice,
    fmtJobPrice,
    priceIsTbd,
    priceTbdText,
    orderCurrencySymbol,
    fmtJobsTotal,
    clientCurrency,
    orderCurrency,
    convertToBase,
    orderToBase,
    orderRevenueBase,
    orderCreditedRaw,
    orderCreditedBase,
    orderNetRevenueBase,
    orderEarnedBase,
    orderOwedBase,
    orderOwedRaw,
    stampJobCurrency,
    refreshCurrencyLabels,
  };

  global.CURRENCIES = CURRENCIES;
  Object.assign(global, api);
  global.refreshCurrencyLabels = refreshCurrencyLabels;
  global.KhaytCurrency = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
