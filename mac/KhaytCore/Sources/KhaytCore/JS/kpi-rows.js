'use strict';

/**
 * Which orders count towards a period's figures, and what "completed" and
 * "on time" mean.
 *
 * `lib/kpi.js` adds the numbers up. It takes rows that have already been scoped
 * to a date range, converted to one currency and marked completed and on-time —
 * and that scoping and marking lived inside `openExecutiveSummary` in
 * `renderer/analytics.js`, where nothing else could reach it.
 *
 * That mattered the moment a second app existed. The Mac app called
 * `computeKpis({orders, settings})`, which is not its signature, and got every
 * figure back as ZERO — a dashboard reading "0 SAR revenue" beside a toolbar
 * reading 52,691.57. The alternative to sharing this was a second Swift opinion
 * about what counts as revenue, which is how two apps come to disagree about a
 * shop's year.
 *
 * ── WHAT IS HERE AND WHAT IS NOT ───────────────────────────────────────────
 * Here: the date bounds, the exclusions, and the completed/on-time rules. Those
 * are the parts a second implementation gets subtly wrong.
 *
 * Not here: money. Converting an order to the shop's base currency needs the
 * rates in `settings` and the client's own currency, and that lives in
 * `renderer/currency.js` with the rest of the multi-currency machinery. So the
 * caller passes a function per order. PURE: no globals, no clock of its own —
 * `bounds` takes the day it should treat as today.
 */
(function (global) {

  /** `YYYY-MM-DD` in LOCAL time, matching renderer/util.js localDateStr. */
  function ymd(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  /**
   * The first and last day of a named range, inclusive.
   *
   * Local months, not UTC: a shop closing its books on the 31st means its own
   * 31st. `all` is two empty strings rather than impossible dates, because the
   * filter below reads "no bound" from emptiness.
   *
   * @param {string} range  month | last_month | quarter | year | all
   * @param {Date} [now]    the day to treat as today
   * @returns {[string, string]}
   */
  function bounds(range, now) {
    // Any Date, from any realm: a vm context's or a frame's fails `instanceof`.
    const d = now && typeof now.getFullYear === 'function' ? now : new Date();
    const y = d.getFullYear();
    const m = d.getMonth();
    if (range === 'month') return [ymd(new Date(y, m, 1)), ymd(new Date(y, m + 1, 0))];
    if (range === 'last_month') return [ymd(new Date(y, m - 1, 1)), ymd(new Date(y, m, 0))];
    if (range === 'quarter') {
      const q = Math.floor(m / 3);
      return [ymd(new Date(y, q * 3, 1)), ymd(new Date(y, q * 3 + 3, 0))];
    }
    if (range === 'year') return [ymd(new Date(y, 0, 1)), ymd(new Date(y, 11, 31))];
    return ['', ''];
  }

  /** A date is in range when both open bounds allow it. Empty means unbounded. */
  function inRange(date, from, to) {
    const x = String(date || '').slice(0, 10);
    if (!x) return !from && !to;   // an undated order belongs only to "all"
    return (!from || x >= from) && (!to || x <= to);
  }

  /**
   * Does this order count at all?
   *
   * Voided orders are not revenue that later went away — they are entries that
   * should never have been counted. Quotes are not sales; a shop with a hundred
   * open quotes has not earned anything.
   */
  function counts(o) {
    if (!o || o.voidedAt || o.status === 'quote') return false;
    /* A CANCELLED JOB IS NOT AN ORDER. It never reached revenue (it is not
     * done), but `orderCount` is every row and `outstanding` is summed over
     * every row — so a cancelled 400 SAR job counted as an order and as 400
     * owed, money nobody will ever be asked for. */
    if (o.status === 'cancelled') return false;
    /* NOR IS WORK THAT IS NOT THE SHOP'S TRADE. The P&L and product profit
     * already leave out a job marked Not business (lib/business-scope.js),
     * and these tiles did not: a shop that marked its nineteen test prints
     * saw the P&L go to 28% while the dashboard kept its cost, its count and
     * a −495% margin. Read through the global so a host that has not loaded
     * business-scope counts as before rather than failing. */
    const scope = global.KhaytBusinessScope;
    if (scope && typeof scope.countsForBusiness === 'function' && !scope.countsForBusiness(o)) return false;
    return true;
  }

  /** Completed means the work is out of the shop, by either route. */
  function isDone(o) {
    return !!o && (o.status === 'completed' || o.status === 'delivered');
  }

  /**
   * The day the work left, for judging lateness.
   *
   * `completedAt` then `deliveredAt` then the order's own date. The fallback
   * chain matters: an order marked delivered without a delivery stamp still has
   * a day, and dropping it would count as "no due-date comparison possible"
   * rather than as late or on time.
   */
  function doneOn(o) {
    const raw = String((o && (o.completedAt || o.deliveredAt || o.date)) || '');
    return localDayOf(raw);
  }

  /**
   * The LOCAL day a stamp falls on. `completedAt` is an ISO instant, and its
   * first ten characters are the UTC day — in Riyadh, yesterday until 03:00.
   * A job finished at 01:30 on the 6th and due on the 5th was counted on time
   * here and late on the On-time card, which reads the local day. A bare
   * `YYYY-MM-DD` is already the shop's day and is read as written.
   */
  function localDayOf(raw) {
    const s = String(raw || '');
    if (s.length > 10 && /^\d{4}-\d{2}-\d{2}T/.test(s)) {
      const d = new Date(s);
      if (!isNaN(d.getTime())) return ymd(d);
    }
    return s.slice(0, 10);
  }

  /** Load a sibling module the way the host has it: a global, else require. */
  function sibling(name, file) {
    if (global[name]) return global[name];
    try { return require(file); } catch (_) { return null; }
  }

  /**
   * What a job cost to make, for the dashboard's cost and margin — ONE rule.
   *
   * The two apps had two: Khayt summed each part's computed cost
   * (`partTotalCost`) and added shipping; the Mac summed `unitCost × qty`,
   * which only a line priced from a product carries, and left shipping out.
   * So the same book showed two different margins.
   *
   * Per part: its cost as costed (`lib/calculator-cost.js`), or — a line with
   * no costing inputs, priced from a product's unit cost — `unitCost` (else the
   * frozen `baseCost`) × qty. Then the P&L's stocked share
   * (`lib/pnl-report.js stockShare`).
   *
   * NOT SHIPPING. `shippingCost` is what the job CHARGES for delivery — it is
   * inside the price (`lib/pricing.js quoteTotal`), so it is already in
   * revenue — and the P&L, the reference for every money figure, leaves it
   * out of cost of goods: what the courier was paid reaches the P&L once, as
   * a `shipping` expense, below gross profit. This rule added it as a cost,
   * so a 100 job with 20 of material and 15 of delivery read 65% here and 80%
   * on the P&L, both labelled "Gross margin" (beta.1 review). The cost of a
   * job is the same figure on both screens now.
   *
   * `ctx`: `{ settings, inventory, consumables }`. (`clients` and `known` were
   * for converting shipping; a host still passing them is harmless.)
   * `consumables` is the shelf a part's own consumables (magnets, inserts) are
   * priced from; a host without one in reach leaves it out and each line is
   * priced at the `unitCost` written on it (`calculator-cost`). The Mac hands
   * its shelf over, so the two apps cost the same job the same.
   *
   * NOT `order.componentsCost`. This is the dashboard's cost of goods, and a
   * product's components are bought as an EXPENSE (`lib/purchase-orders.js`
   * books a consumable purchase under `other`, not as stock) — so they reach
   * the P&L once, as what was paid, exactly as `pnl-report` counts them.
   */
  function orderCost(o, ctx) {
    const c = ctx || {};
    const order = o || {};
    const CC = sibling('KhaytCalculatorCost', './calculator-cost.js');
    const P = sibling('KhaytPnl', './pnl-report.js');
    const costCtx = { inventory: c.inventory || [], settings: c.settings || {} };
    if (Array.isArray(c.consumables)) costCtx.consumables = c.consumables;
    let parts = 0;
    // A product's labour and packaging carried ONCE at the order level: the
    // parts are re-costed without them, and they are added once below.
    const Mo = sibling('KhaytOrderMoney', './order-money.js');
    const onceFixed = Mo && Mo.jobFixedCost ? Mo.jobFixedCost(order, { components: false, overhead: false }) : 0;
    // As costed: the calculator leaves a product part's labour and packaging
    // out by its orderLevelCosts mark; a hand part keeps its own (release
    // money review H1). Never order-wide.
    const partOpts = undefined;
    // Cost of goods is only what is INVENTORIED (the 2026-09-28 decision): the
    // packaging, yes; the labour, no (it reaches the P&L as what was paid).
    const oncePackaging = onceFixed > 0 && Mo ? Mo.jobFixedCost(order, { components: false, overhead: false, labour: false }) : 0;
    for (const p of Array.isArray(order.parts) ? order.parts : []) {
      if (!p) continue;
      const qty = Math.max(1, +p.qty || 1);
      let each = 0;
      if (CC && typeof CC.partTotalCost === 'function') {
        try { each = CC.partTotalCost(p, costCtx, partOpts) / qty; } catch (_) { each = 0; }
      }
      // Packaging alone is not a costing: a product line has no inputs and
      // would otherwise read as a few halalas.
      const hasInputs = (+p.spoolCost || 0) > 0 || (+p.printTime || 0) > 0
        || (+p.prepTime || 0) > 0 || (+p.postTime || 0) > 0
        || (Array.isArray(p.extraMaterials) && p.extraMaterials.length > 0);
      if (!hasInputs || !(each > 0)) each = (+p.unitCost || 0) > 0 ? +p.unitCost : Math.max(0, +p.baseCost || 0);
      parts += each * qty;
    }
    // With `noteCtx`, a job with a part saved without its rates or its filament's price costs what the P&L
    // counts for it (lib/pnl-report.js stockedCost), so the two cannot disagree about that job.
    const N = c.noteCtx ? notesRule() : null;
    if (N && P && typeof P.stockedCost === 'function' && +order.costBasis > 0 && N.estimated(order, c.noteCtx)) {
      return P.stockedCost(order, Object.assign({}, costCtx, { noteCtx: c.noteCtx })) + oncePackaging;
    }
    const share = (P && typeof P.stockShare === 'function') ? P.stockShare(order, costCtx) : 1;
    return parts * share + oncePackaging;
  }

  /**
   * Was it on time? `null` — not `false` — when there is nothing to judge
   * against, so `computeKpis` leaves it out of the percentage instead of
   * counting it as a miss.
   */
  function onTime(o) {
    if (!isDone(o) || !o.dueDate) return null;
    const on = doneOn(o);
    return !!on && on <= o.dueDate;
  }

  const notesRule = () => {
    const N = (typeof global !== 'undefined' && global.KhaytReportNotes) || null;
    if (N) return N;
    const R = sibling('KhaytPrintRates', './print-rates.js');
    return (typeof global !== 'undefined' && global.KhaytReportNotes) || (R && R.reportNotes) || null;
  };

  /** The jobs a KPI view is about: its days, its location, its rules for what counts. */
  function inView(inp) {
    const from = inp.from || '';
    const to = inp.to || '';
    const locId = inp.locationId || '';
    const locationOf = typeof inp.locationOf === 'function' ? inp.locationOf : null;
    return (Array.isArray(inp.orders) ? inp.orders : []).filter((o) => {
      if (!counts(o)) return false;
      if (!inRange(o.date, from, to)) return false;
      // A location filter with no way to read an order's location matches
      // everything, rather than silently hiding the whole book.
      if (locId && locationOf && locationOf(o) !== locId) return false;
      return true;
    });
  }

  /** What to say under those KPIs (lib/print-rates.js KhaytReportNotes), about the finished jobs in them. */
  function kpiNotes(input) {
    const inp = input || {};
    const N = inp.noteCtx ? notesRule() : null;
    return N ? N.notesOf(inView(inp).filter(isDone), inp.noteCtx) : null;
  }

  /**
   * The rows `KhaytKpi.computeKpis` wants.
   *
   * @param {object} input
   * @param {object[]} input.orders
   * @param {string} [input.from] `YYYY-MM-DD`, inclusive; empty for unbounded
   * @param {string} [input.to]
   * @param {string} [input.locationId]  '' for every location
   * @param {(o: object) => string} [input.locationOf]  required to filter by location
   * @param {(o: object) => {revenue: number, cost: number, outstanding: number}} input.money
   *        per order, already in the shop's base currency
   * @param {(o: object) => string} [input.clientName]
   * @param {string} [input.unassigned]  what to call an order with no client
   * @param {object} [input.noteCtx]  with it, a finished job nobody has priced is left out; `kpiNotes` names it
   */
  function kpiRows(input) {
    const inp = input || {};
    const N = inp.noteCtx ? notesRule() : null;
    const money = typeof inp.money === 'function' ? inp.money : () => ({});
    const clientName = typeof inp.clientName === 'function' ? inp.clientName : () => '';
    const unassigned = inp.unassigned || '—';
    // The shop's tax profile, when the host knows it. Given one, the revenue a
    // row carries is NET OF TAX — see the note on `revenue` below. Resolved
    // here rather than by each host so the dashboard, the P&L and the best
    // lists cannot come to different answers about what revenue means.
    const tax = inp.tax || (typeof global !== 'undefined' ? global.KhaytTax : null);
    // EACH JOB's own tax (#3123): an issued invoice keeps the tax it was issued with (`invoiceTax`,
    // lib/tax.js profileForOrder), so a 115 job issued tax-inclusive at 15% is 100 net after the shop
    // moves to 20%, not 95.83. A host that hands one `taxProfile` still gets that one for every job.
    const profileOf = (o) => inp.taxProfile
      || (tax && inp.settings
        ? (typeof tax.profileForOrder === 'function' ? tax.profileForOrder(o, inp.settings) : tax.profileFromSettings(inp.settings))
        : null);

    return inView(inp).filter((o) => !(N && isDone(o) && N.unpriced(o))).map((o) => {
      const m = money(o) || {};
      const netRevenue = () => {
        const profile = profileOf(o);
        return (tax && profile) ? tax.netOfTax(+m.revenue || 0, profile) : (+m.revenue || 0);
      };
      return {
        // NET OF TAX. Tax collected on a sale is money held for the government
        // — a liability until it is remitted, never income — so it has no place
        // in revenue, a margin, or an average order value. ZATCA and IFRS 15
        // both say so and Khayt's own accountant export has always split it.
        //
        // `netOfTax` is mode-aware: an exclusive-VAT shop's price IS the net
        // figure and comes back unchanged. `outstanding` below stays GROSS on
        // purpose — what a customer owes is what they were charged, tax and all.
        revenue: netRevenue(),
        cost: +m.cost || 0,
        completed: isDone(o),
        onTime: onTime(o),
        outstanding: +m.outstanding || 0,
        clientName: clientName(o) || unassigned,
        productName: o.project || o.jobNumber || o.id,
      };
    });
  }

  /**
   * The shop's TRADE revenue over a span: what a monthly revenue goal is
   * measured against, in both apps.
   *
   * The same set the KPI tiles count (`counts` and `isDone`): finished, not
   * voided, not a quote, not cancelled, not marked Not business. Each job at
   * what it EARNED — net of credit notes and net of the tax collected on it
   * (`orderEarnedBase`), mode-aware, so an exclusive-VAT shop's price is read
   * as it stands. The desktop's goal bar summed `orderNetRevenueBase`, which
   * is gross of tax, while the Mac's read the KPIs, which are net: one month,
   * two figures, 15% apart.
   *
   * `input`: `{ orders, settings, clients, known, from, to }` — `from`/`to`
   * inclusive `YYYY-MM-DD`, empty for no bound; `known` the currency table
   * (`orderNetRevenueBase`'s third argument). Rounded to the halala.
   */
  function tradeRevenue(input) {
    const inp = input || {};
    const M = sibling('KhaytOrderMoney', './order-money.js');
    if (!M) return 0;
    const ctx = { settings: inp.settings || {}, clients: Array.isArray(inp.clients) ? inp.clients : [] };
    const known = inp.known && Object.keys(inp.known).length ? inp.known : undefined;
    let total = 0;
    for (const o of Array.isArray(inp.orders) ? inp.orders : []) {
      if (!counts(o) || !isDone(o) || !inRange(o.date, inp.from || '', inp.to || '')) continue;
      total += +M.orderEarnedBase(o, ctx, known) || 0;
    }
    return Math.round(total * 100) / 100;
  }

  /**
   * How a month is going against its goal: the share reached, the month-end
   * pace and the change from last month — the three figures on the goal bar.
   *
   * `input`: `{ revenue, previous, goal, day, days }` — this month so far,
   * last month whole, the target, today's day of the month and the month's
   * length. `forecast` is the daily rate so far carried to the month's end,
   * and null on its last day (the month is what it is) or before anything has
   * been earned. `deltaPct` is null when last month earned nothing: a change
   * from zero is not a percentage.
   */
  function goalPace(input) {
    const i = input || {};
    const revenue = +i.revenue || 0;
    const previous = +i.previous || 0;
    const goal = +i.goal || 0;
    const day = Math.max(0, Math.floor(+i.day || 0));
    const days = Math.max(0, Math.floor(+i.days || 0));
    return {
      revenue,
      goal,
      pct: goal > 0 ? Math.min(100, (revenue / goal) * 100) : 0,   // the bar
      earnedPct: goal > 0 ? (revenue / goal) * 100 : 0,             // what is said: 129%, not a full 100%
      reached: goal > 0 && revenue >= goal,
      forecast: day > 0 && day < days && revenue > 0 ? Math.round((revenue / day) * days) : null,
      deltaPct: previous > 0 ? ((revenue - previous) / previous) * 100 : null,
    };
  }

  const api = { bounds, inRange, counts, isDone, doneOn, localDayOf, onTime, orderCost, kpiRows, kpiNotes,
    tradeRevenue, goalPace };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytKpiRows = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
