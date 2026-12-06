'use strict';
/**
 * The expense book: what one expense IS, when a recurring one comes round
 * again, and whether a month has overspent its budget.
 *
 * Lifted from renderer/expenses.js, where the record was built inline from
 * seven form controls — which is why only the Electron window could record an
 * expense. Both apps write the same record by the same rule now.
 *
 * PURE: no DOM, no clock. The id and today's date are passed in.
 *
 * TWO DELIBERATE TIGHTENINGS over the original, each closing a hole the form
 * happened to cover: a category the book does not know becomes `other`, and a
 * recurrence that is not monthly, quarterly or annually is not a recurrence.
 * The page's selects only ever offered those values, so nothing a shop has
 * recorded changes; a second app with a typo in a picker cannot write a
 * category no report will ever total.
 */
(function (global) {

  // `equipment` is something BOUGHT to keep — a printer, a laser, a dryer.
  // lib/pnl-report.js leaves one out of operating expenses only when it
  // matches a machine whose depreciation already carries it (A MACHINE IS
  // PAID FOR ONCE); any other equipment purchase is an ordinary expense.
  const CATEGORIES = ['filament', 'electricity', 'maintenance', 'tools', 'equipment', 'shipping', 'other'];
  const RECURRING = ['monthly', 'quarterly', 'annually'];

  /* ── CATEGORIES A BOOK HOLDS THAT THIS LIST NEVER HAD ─────────────────────
   *
   * The iPhone's expense sheet offered `power`, `rent`, `resin` and `parts`
   * until it was fixed, and saved them as typed. None of them is in
   * CATEGORIES, so every reader grouped such a row under its own unknown key:
   * it counted in the total and matched no picker, no budget and no chart
   * bucket — a phone's electricity bill was never set against the
   * electricity budget.
   *
   * They are read as what they meant, not rewritten: a row on disk keeps what
   * it was saved with, and every reader asks `categoryOf` instead of reading
   * `.category`. So a book synced from the phone reads right the first time
   * it is opened, and nothing about a store changes by opening it.
   *
   * `resin` is NOT filament. Filament is stock (lib/pnl-report.js FILAMENT IS
   * COUNTED WHEN IT IS USED): it is left out of operating expenses and costed
   * as a job uses it. Resin is not tracked as stock anywhere, so reading it as
   * filament would take it out of the P&L and never put it back. It is an
   * ordinary expense, `other`, where it already counted. `rent` likewise has
   * no category of its own, and `parts` are what a printer is maintained with.
   *
   * Mirrored by mac/KhaytCore ExpenseCategory.swift; a test holds the two
   * maps to each other. */
  const CATEGORY_ALIASES = Object.freeze({
    power: 'electricity',
    parts: 'maintenance',
    rent: 'other',
    resin: 'other',
  });

  /**
   * What a stored category MEANS: one of CATEGORIES when it is one (in any
   * case, with any surrounding spaces) or an alias of one. Anything else is
   * handed back exactly as it was — not `other` — because that is how every
   * reader has always treated a category it does not know (its own bucket,
   * or the reader's own fallback for an empty one), and that is not this
   * rule's to change.
   */
  function normaliseCategory(raw) {
    if (typeof raw !== 'string') return raw;
    const key = raw.trim().toLowerCase();
    if (CATEGORIES.includes(key)) return key;
    if (Object.prototype.hasOwnProperty.call(CATEGORY_ALIASES, key)) return CATEGORY_ALIASES[key];
    return raw;
  }

  /** An expense's category, as every reader should read it. */
  function categoryOf(expense) {
    return normaliseCategory(expense == null ? undefined : expense.category);
  }

  const pad = (n) => String(n).padStart(2, '0');
  const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
  const trim = (v) => String(v == null ? '' : v).trim();

  /**
   * When a recurring expense is next due.
   *
   * Built, advanced and read on the SAME calendar. This used to construct the
   * date in UTC, advance it in UTC, then format it locally — and west of UTC
   * those disagree by a day, so every cycle lost one: an expense anchored on
   * the 15th went 14th, 13th, 12th. Invisible in CI, which runs in UTC.
   *
   * A day the next month does not have is CLAMPED to its last day (#2951 read): the 31st monthly
   * falls on 28 Feb, not 3 Mar. `anchor` (a `YYYY-MM-DD`, the expense's own date) says which day of
   * the month the schedule is ON, so after 28 Feb it goes back to 31 Mar instead of staying on the
   * 28th; without one, `fromDate`'s own day is the day.
   */
  function nextDueDate(fromDate, recurring, anchor) {
    if (!fromDate || !recurring) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fromDate).trim());
    if (!m) return null;
    const step = { monthly: 1, quarterly: 3, annually: 12 }[recurring];
    if (!step) return null;
    const a = /^\d{4}-\d{2}-(\d{2})$/.exec(String(anchor || '').trim());
    const want = a ? +a[1] : +m[3];
    const months = (+m[2] - 1) + step;
    const y = +m[1] + Math.floor(months / 12);
    const mo = months % 12;
    const last = new Date(y, mo + 1, 0).getDate();
    return localDay(new Date(y, mo, Math.min(want, last)));
  }

  /**
   * One expense, as the book records it.
   *
   * `input`: `{ amount, date, category, note, orderId, recurring, receiptPath, locationId }`
   * `ctx`:   `{ id, today }` — today as `YYYY-MM-DD`.
   * Returns `{ expense }`, or `{ refused: 'amount_required' }` for an amount
   * that is not positive — the one thing the form refuses.
   */
  function newExpense(input, ctx) {
    const i = input || {};
    const c = ctx || {};
    const amount = Math.max(0, num(i.amount));
    if (amount <= 0) return { refused: 'amount_required' };
    // THE TAX ON THE RECEIPT, as the supplier's invoice states it.
    //
    // An amount and not a rate: rates differ line by line, an import or an
    // exempt purchase carries none, and a receipt with two rates on it has no
    // single percentage to type. A shop copies the figure in front of it.
    //
    // Never more than was paid and never negative — a clamp rather than a
    // refusal, because a mistyped tax must not stop somebody recording what
    // they spent. Absent is zero, which is what every expense written before
    // this field existed carries, and it reclaims nothing.
    const vatAmount = Math.min(amount, Math.max(0, num(i.vatAmount)));
    const date = i.date || c.today;
    const recurring = RECURRING.includes(i.recurring) ? i.recurring : null;
    // An alias is written as what it means, so a picker that still offers
    // one writes a category every report knows.
    const asked = normaliseCategory(i.category);
    const category = CATEGORIES.includes(asked) ? asked : 'other';
    return {
      expense: {
        id: c.id,
        date,
        category,
        amount,
        vatAmount,
        note: trim(i.note),
        orderId: trim(i.orderId) || null,
        receiptPath: i.receiptPath || null,
        // Which supplier receipt this was filed from, when it was read off the
        // receipt's ZATCA QR (lib/zatca-qr.js `receiptRef`): how the same
        // receipt scanned twice is caught instead of filed twice.
        receiptRef: trim(i.receiptRef) || null,
        recurring,
        nextDue: recurring ? nextDueDate(date, recurring) : null,
        locationId: i.locationId || '',
      },
    };
  }

  /**
   * An expense CHANGED (Dec 3 review; Figma 215:151): the same fields and the same refusals as
   * `newExpense`, applied to one already in the book, so both apps edit it alike.
   *
   * `expense`: the record as it is. `input`: the form's fields, as `newExpense` reads them.
   * `ctx`: `{ now, today, expenses, settings }` — `today`, the shop's local day (YYYY-MM-DD); `expenses`, the book, so a receipt already filed on
   * ANOTHER expense is refused (`receipt_duplicate`) as Add refuses it; `settings`, the shop's, for
   * its filed VAT returns. When a filed return covers the expense's date now or the one it would
   * move to (`filedMarkOn`: by the MARK's own dates, so a monthly return filed before the shop
   * went quarterly still counts), the date, amount, VAT and category are refused
   * (`{ refused: 'filed_period', period }`, Dev Hub, Dec 3): the return sent to ZATCA must keep the
   * figures it was filed with. A note, a receipt, a linked job, a repeat or a location may still
   * change.
   * A category the app does not list (an old or imported one, `marketing`) is KEPT when the form
   * sends it back unchanged, so a note-only edit does not refile it as `other`.
   * Returns `{ expense }` (a new record, the id and anything the form does not edit kept), or
   * `{ refused }`. An unchanged repeat keeps the schedule where it stands. A changed one keeps a
   * cycle that is already due and unanswered (`nextDue` on or before today) as it is, and
   * otherwise counts forward on the new repeat to the first day after today (`nextAfter`), so no
   * past cycle is asked again. A repeating expense is the one that holds the schedule; the
   * copies it filed are records of their own, and this never touches them.
   */
  /** lib/vat-periods.js, where it is loaded (the window's global, or required in Node). */
  function vatPeriodsModule() {
    if (typeof global !== 'undefined' && global.KhaytVatPeriods) return global.KhaytVatPeriods;
    if (typeof require === 'function') {
      try { return require('./vat-periods.js'); } catch (e) { return null; }
    }
    return null;
  }

  /**
   * The filed VAT return that covers `day` (`{ period, from, to }`), or null: lib/vat-periods.js
   * `coveringMark`, read by the mark's OWN dates, so a return filed monthly before the shop went
   * quarterly still protects its month.
   */
  function filedMarkOn(settings, day) {
    const VP = vatPeriodsModule();
    return VP && settings ? VP.coveringMark(settings, day) : null;
  }

  /** The first cycle day after `today`, counted on `recurring` from `from`, on `anchor`'s day of the month. */
  function nextAfter(from, recurring, today, anchor) {
    let d = nextDueDate(from, recurring, anchor);
    for (let i = 0; i < 1200 && d && d <= today; i++) d = nextDueDate(d, recurring, anchor);
    return d;
  }

  /**
   * May this expense be deleted? Not when a filed VAT return covers its date (Dev Hub, Dec 3):
   * deleting it and adding it again would get round editExpense's guard. → null, or
   * `{ refused: 'filed_period', period }`. FAILS CLOSED (#2951 read): with no settings to read the
   * filed returns from, or no lib/vat-periods.js to read them with, `{ refused: 'no_settings' }`.
   */
  /**
   * The shop's settings are DEFAULTS that replaced ones lost on load (corrupt, or missing from a
   * book that holds records): which VAT returns were filed is unknown (#3000 read, Dev Hub, Dec 4).
   * `settings.settingsLostAt` is set by the app that saw the loss and cleared when the shop saves
   * its settings again; `ctx.settingsLoaded === false` says the same for this run only.
   */
  /**
   * A REAL calendar day in the YYYY-MM-DD form (Dev Hub, Dec 5): not "2026-13-10", not "2026-02-31",
   * not an instant, not empty. An expense's date decides which VAT return it belongs to, so one
   * that is not a day cannot be placed, and is refused rather than let past the filed-period check.
   */
  function isExpenseDay(d) {
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const y = +d.slice(0, 4), m = +d.slice(5, 7), day = +d.slice(8, 10);
    if (m < 1 || m > 12 || day < 1) return false;
    const t = new Date(Date.UTC(y, m - 1, day));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === day;
  }

  /**
   * The filed mark a stored date that is NOT a real day still falls in, read EXACTLY as the VAT return
   * reads an expense (lib/vat-return.js: the raw string, `e.date >= from && e.date <= to`): "2026-08",
   * "2026-08-1" and "2026-08-" all sort inside a filed Q3, so they ARE in that return, while
   * coveringMark (a day's first ten characters) does not see them. Null for anything else.
   */
  function rawFiledMarkOn(settings, raw) {
    const VP = vatPeriodsModule();
    if (!VP || !settings || typeof raw !== 'string') return null;
    for (const m of VP.filedMarks(settings)) if (raw >= m.from && raw <= m.to) return m;
    return null;
  }

  /** Is a stored date in a filed return either way it can be read (its first ten characters, or raw)? */
  function heldByFiled(settings, raw) {
    return filedMarkOn(settings, raw) || rawFiledMarkOn(settings, raw);
  }

  /** Does the shop have any filed VAT return (a readable one)? */
  function hasFiledPeriods(settings) {
    const VP = vatPeriodsModule();
    return !!(VP && settings && VP.filedMarks(settings).length);
  }

  function settingsLost(settings, ctx) {
    return (ctx && ctx.settingsLoaded === false) || !!(settings && settings.settingsLostAt);
  }

  function deleteRefusal(expense, ctx) {
    if (!expense) return null;
    const settings = (ctx || {}).settings;
    if (!settings || typeof settings !== 'object' || !vatPeriodsModule()) return { refused: 'no_settings' };
    if (settingsLost(settings, ctx)) return { refused: 'settings_lost' };
    // A date that is not a day, in a shop that has filed returns. Inside a filed return as the
    // return itself reads it (raw), or by its first ten characters (an instant): that return, said
    // as filed_period. Otherwise where it belongs cannot be told, so the owner fixes the date first
    // (an edit to a valid open day is allowed). With nothing filed the delete goes ahead as before.
    if (!isExpenseDay(expense.date) && hasFiledPeriods(settings)) {
      const held = heldByFiled(settings, expense.date);
      return held ? { refused: 'filed_period', period: held.period } : { refused: 'bad_date' };
    }
    const mark = filedMarkOn(settings, expense.date);
    return mark ? { refused: 'filed_period', period: mark.period } : null;
  }

  /**
   * May an expense dated `day` be ADDED (#3000 read, Dev Hub, Dec 4)? A phone's capture over the
   * LAN, or any other add, must not land inside a VAT return already filed, or the books drift
   * from what was filed. → null, or `{ refused: 'filed_period', period }`, `'settings_lost'`,
   * `'no_settings'` (fails closed, as editExpense does).
   */
  function addRefusal(day, ctx) {
    const c = ctx || {};
    // An expense needs a real date, filed returns or not (Dev Hub, Dec 5): checked first.
    if (!isExpenseDay(day)) return { refused: 'bad_date' };
    const settings = c.settings;
    if (!settings || typeof settings !== 'object' || !vatPeriodsModule()) return { refused: 'no_settings' };
    if (settingsLost(settings, c)) return { refused: 'settings_lost' };
    const mark = filedMarkOn(settings, day);
    return mark ? { refused: 'filed_period', period: mark.period } : null;
  }

  function editExpense(expense, input, ctx) {
    const c = ctx || {};
    if (!expense || typeof expense !== 'object') return { refused: 'gone' };
    const made = newExpense(input, { id: expense.id, today: expense.date });
    if (made.refused) return made;
    const e = made.expense;
    // The date it would have after this edit must be a real day. An expense whose stored date is
    // not one is fixed exactly this way: an edit to a valid day (an open one; a filed one is still
    // refused below), so the old bad date alone never blocks the edit that repairs it.
    if (!isExpenseDay(e.date)) return { refused: 'bad_date' };
    const was = expense.category;
    if (typeof was === 'string' && was && trim(input && input.category) === was && !CATEGORIES.includes(normaliseCategory(was))) {
      e.category = was;
    }
    // An expense with NO category (absent, null or blank) STAYS uncategorised when the edit leaves the
    // category blank or 'other' — what newExpense defaults to and the form shows for none (Mac lane via
    // Dev Hub, Dec 5). Blank is not 'other' everywhere: lib/accounting-export.js books a blank category to
    // no account and 'other' to the other-expenses account, so writing 'other' here would re-account an
    // expense, in a period that may already be exported, on an edit that only changed its note. Kept
    // absent, a note or link edit inside a filed return moves no money and is allowed; choosing a NAMED
    // category is a real change, and inside a filed return it is still refused below.
    const uncategorised = was === undefined || was === null || (typeof was === 'string' && !was.trim());
    const askedCategory = trim(input && input.category).toLowerCase();
    if (uncategorised && (askedCategory === '' || askedCategory === 'other')) {
      if (was === undefined) delete e.category; else e.category = was;
    }
    if (e.receiptRef && Array.isArray(c.expenses)
      && c.expenses.some((x) => x && x.id !== expense.id && x.receiptRef === e.receiptRef)) {
      return { refused: 'receipt_duplicate' };
    }
    const moneyMoved = e.date !== expense.date
      || Math.round(num(e.amount) * 100) !== Math.round(num(expense.amount) * 100)
      || Math.round(num(e.vatAmount) * 100) !== Math.round(num(expense.vatAmount) * 100)
      || e.category !== categoryOf(expense);
    if (moneyMoved) {
      // Fails closed (#2951 read): a caller that cannot say which returns are filed may not move money.
      if (!c.settings || typeof c.settings !== 'object' || !vatPeriodsModule()) return { refused: 'no_settings' };
      if (settingsLost(c.settings, c)) return { refused: 'settings_lost' };
      // The OLD date as the filed return reads it too: a truncated "2026-08" is in a filed Q3, and
      // moving it out (or changing its amount) would change a return already sent.
      const mark = heldByFiled(c.settings, expense.date) || filedMarkOn(c.settings, e.date);
      if (mark) return { refused: 'filed_period', period: mark.period };
    }
    // The SHOP's day, as the caller keeps it (`ctx.today`, YYYY-MM-DD): a UTC slice of `now` is
    // still yesterday at 00:30 in Riyadh, and a cycle due today would be counted past (#2951 read).
    const today = /^\d{4}-\d{2}-\d{2}$/.test(String(c.today || '')) ? c.today : localDay(new Date());
    const sameRepeat = (expense.recurring || null) === e.recurring;
    let nextDue = null;
    if (e.recurring) {
      if (sameRepeat && expense.nextDue) nextDue = expense.nextDue;
      else if (expense.recurring && expense.nextDue && expense.nextDue <= today) nextDue = expense.nextDue;   // due, unanswered: stays due
      else nextDue = nextAfter(expense.nextDue || e.date, e.recurring, today, e.date);
    }
    const next = Object.assign({}, expense, e, {
      nextDue,
      createdAt: expense.createdAt,
      editedAt: typeof c.now === 'string' ? c.now : new Date().toISOString(),
    });
    if (next.createdAt === undefined) delete next.createdAt;
    return { expense: next };
  }

  /**
   * The copy a recurring expense spawns when it comes round: today's date, the
   * same amount and note, and NOT itself recurring — the original keeps the
   * schedule. Returns the copy; the caller advances the original's `nextDue`.
   */
  function recurrence(expense, ctx) {
    const c = ctx || {};
    return {
      id: c.id,
      date: c.today,
      // A new row, so it is written as what the old one meant: a phone's
      // monthly `power` bill comes round as electricity. The original is
      // left as it is.
      category: categoryOf(expense),
      amount: expense.amount,
      note: expense.note || '',
      recurring: null,
      orderId: null,
    };
  }

  /**
   * Answer a recurring expense that has come due: Add files this cycle's copy
   * and moves the schedule on; Skip moves the schedule on and files nothing.
   *
   * `ctx`: `{ add, id, today }` — `id` names the copy. Returns the whole list,
   * the copy first (newest first, as the book keeps it); the original is
   * replaced by one with its `nextDue` advanced from where it stood, so a
   * cycle answered late does not drift. `null` when `expenseId` names nothing
   * due on `today` — answered already, on this computer or the other.
   *
   * The copy carries the original's reclaimable tax and its location. The
   * desktop's copy dropped both, so a monthly rent with VAT on it was
   * reclaimed in its first month only.
   */
  function comeRound(expenses, expenseId, ctx) {
    const c = ctx || {};
    const list = Array.isArray(expenses) ? expenses : [];
    const at = list.findIndex((e) => e && e.id === expenseId);
    if (at < 0) return null;
    const original = list[at];
    if (!due([original], c.today).length) return null;
    const advanced = { ...original, nextDue: nextDueDate(original.nextDue || c.today, original.recurring, original.date) };
    const out = list.slice();
    out[at] = advanced;
    if (!c.add) return out;
    const copy = recurrence(original, { id: c.id, today: c.today });
    const vat = Math.min(num(copy.amount), Math.max(0, num(original.vatAmount)));
    if (vat > 0) copy.vatAmount = vat;
    if (original.locationId) copy.locationId = original.locationId;
    return [copy, ...out];
  }

  /** The recurring expenses due on or before today. */
  function due(expenses, today) {
    return (expenses || []).filter((e) => e && e.recurring && e.nextDue && e.nextDue <= today);
  }

  /**
   * Whether a category is over its monthly budget, AFTER the expense is in.
   *
   * `month` is the shop's calendar month, `YYYY-MM`, in local time — expense
   * dates are written locally, and a UTC month mismatches for the first hours
   * of the 1st east of London: a Riyadh shop logging 200 at 01:00 on the 1st
   * was told it had blown a 5,000 budget, because the sum was still counting
   * last month. Returns `{ spent, budget }` when over, null otherwise.
   */
  function overBudget(expenses, category, month, budgets) {
    const cat = normaliseCategory(category);
    const budget = num((budgets || {})[cat]);
    if (budget <= 0) return null;
    const spent = (expenses || [])
      .filter((e) => e && categoryOf(e) === cat && String(e.date || '').startsWith(month))
      .reduce((s, e) => s + num(e.amount), 0);
    return spent > budget ? { spent, budget } : null;
  }

  /** What a list of expenses comes to, in total and by category. */
  function totals(expenses) {
    const byCategory = {};
    CATEGORIES.forEach((c) => { byCategory[c] = 0; });
    let total = 0;
    for (const e of expenses || []) {
      if (!e) continue;
      const amt = num(e.amount);
      const cat = categoryOf(e);
      byCategory[cat] = (byCategory[cat] || 0) + amt;
      total += amt;
    }
    return { total, byCategory };
  }

  /**
   * Budget against actual, one row per category that has a budget.
   * `pct` is capped at 100 for a bar; `over` says whether it went past.
   */
  function budgetProgress(byCategory, budgets) {
    const b = budgets || {};
    return CATEGORIES.filter((c) => num(b[c]) > 0).map((c) => {
      const budget = num(b[c]);
      const spent = num((byCategory || {})[c]);
      return {
        category: c, budget, spent,
        remaining: budget - spent,
        pct: Math.min(100, (spent / budget) * 100),
        over: spent > budget,
      };
    });
  }

  const api = { CATEGORIES, CATEGORY_ALIASES, RECURRING, normaliseCategory, categoryOf, nextDueDate, newExpense, editExpense, deleteRefusal, addRefusal, isExpenseDay, heldByFiled, hasFiledPeriods, recurrence, comeRound, due, overBudget, totals, budgetProgress };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  // The file is named for the global it assigns, which is the rule KhaytCore's
  // loader checks. Both this and the Expenses TAB wanted the obvious name, and
  // two modules assigning one global is a silent overwrite decided by script
  // order — so the rule is the book and the screen is the tab.
  global.KhaytExpenseBook = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
