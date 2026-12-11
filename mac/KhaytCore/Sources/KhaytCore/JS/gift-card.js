'use strict';
(function (global) {

/**
 * Gift cards: issuing one, and spending one against an order.
 *
 * ── WHY THIS IS IN lib/ ───────────────────────────────────────────────────
 *
 * It was in `renderer/operations-extras.js`, which is to say it existed only
 * inside Electron. The native Mac app cannot reach a renderer, and neither can
 * the LAN server, so a shop taking a gift card on the phone or on the Mac had
 * nowhere to take it. Two implementations of money is worse than one place that
 * cannot do it yet — `calculator-cost.js` says the same thing at greater length
 * and for the same reason.
 *
 * ── WHAT MOVING IT CHANGED ────────────────────────────────────────────────
 *
 * The renderer worked out what an order still owed as
 *
 *     price − paidAmount − giftCardDiscount
 *
 * which is `orderOwedRaw` with the CREDIT NOTES left out. On a 500 order
 * carrying a 300 credit note that reads 500 rather than 200, so redeeming a
 * card against it spent 300 of the customer's balance on money they did not
 * owe. The card is the customer's property; over-spending it is not a rounding
 * difference. This asks `KhaytOrderMoney` instead, which is where that question
 * has a single answer.
 *
 * PURE: no DOM, no store, no clock beyond the `today` and `now` it is handed.
 * Nothing here mutates its arguments — `redeem` returns the card and the order
 * as they should become, and the caller writes them.
 */

const money = () => (typeof global.KhaytOrderMoney !== 'undefined')
  ? global.KhaytOrderMoney
  : (() => { try { return require('./order-money.js'); } catch (e) { return null; } })();

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const str = (v) => (typeof v === 'string' ? v : (v == null ? '' : String(v)));

/** Codes are shouted and unpunctuated: they get read down a telephone. */
const CODE = /^[A-Z0-9]{3,20}$/;
/** Above this and it is a typo, not a gift card. */
const MAX_BALANCE = 100000;

const ACTIVE = 'active';
const USED = 'used';
const EXPIRED = 'expired';

function normaliseCode(raw) { return str(raw).trim().toUpperCase(); }

/**
 * What a card is today.
 *
 * EXPIRY BEATS AN EMPTY BALANCE, because "Expired" tells a shop why it cannot
 * be used and "Used" would suggest the customer had the benefit of it.
 * A card with no expiry date never expires; a blank one is not "expired today".
 */
function status(card, today) {
  // Trimmed: an expiry of spaces is no expiry, as a blank one is (#3226 review).
  const expires = str(card && card.expiresAt).trim();
  if (expires && str(today) && expires < str(today)) return EXPIRED;
  if (num(card && card.balance) <= 0) return USED;
  return ACTIVE;
}

function spendable(card, today) { return status(card, today) === ACTIVE; }

/*
 * A RESTORE ONTO AN EXPIRED CARD REOPENS IT (Turki, item 96 (a), Dec 10). Money a void or a full credit
 * note gives back to a card that has already expired would otherwise be unspendable: the customer's.
 * So the card is reopened for REOPEN_DAYS from the restore day, and its history says when, from which
 * date to which, and why. Expired means what status() means: expiresAt BEFORE the restore day, so a
 * card expiring that very day is still valid and keeps its date; a card with no expiry keeps none.
 */
const REOPEN_DAYS = 90;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** An ISO day plus n days, by the calendar (UTC, so no clock or zone moves it). */
function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  const pad = (v) => String(v).padStart(2, '0');
  return String(t.getUTCFullYear()).padStart(4, '0') + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate());
}
/** A real calendar day written YYYY-MM-DD: '2026-02-30' and '2026-13-45' are not (#3226 review). */
function isDay(s) {
  return typeof s === 'string' && DAY.test(s) && addDays(s, 0) === s;
}
/**
 * The card as a restore on `today` leaves its expiry. Pure. `why`: what gave the money back
 * ('void' | 'credit'), and `orderId`, both written into the note. Returns { card, reopened, from, to }:
 * the same card (not copied) when nothing changes.
 * REFUSED LOUDLY, never a quiet "not reopened" (#3226 review): a `today` that is not a real calendar
 * day written YYYY-MM-DD (a timestamp, a Date, '2026-02-30') returns { refused: 'bad_today' } with the
 * card unchanged, because a quiet false would strand restored money on a card status() calls expired.
 * An expiry of only spaces is no expiry, as status() reads it.
 */
function reopenOnRestore(card, today, why, orderId) {
  const from = str(card && card.expiresAt).trim();
  const day = typeof today === 'string' ? today : '';
  if (!isDay(day)) return { card, reopened: false, refused: 'bad_today', from: from || null, to: from || null };
  if (!card || !from || status({ expiresAt: from, balance: 1 }, day) !== EXPIRED) {
    return { card, reopened: false, from: from || null, to: from || null };
  }
  const to = addDays(day, REOPEN_DAYS);
  const note = { at: day, from, to, why: str(why) || 'restore' };
  if (orderId != null && str(orderId)) note.orderId = str(orderId);
  return {
    card: { ...card, expiresAt: to, reopens: (Array.isArray(card.reopens) ? card.reopens : []).concat([note]) },
    reopened: true, from, to,
  };
}

/**
 * Issue one.
 *
 * @returns {{ok: true, card: object} | {ok: false, error: string}}
 *   `error` is a KEY, not a sentence — the app that called this owns the
 *   language. Every refusal happens before anything is built.
 */
function newCard(input, ctx) {
  const c = ctx || {};
  const code = normaliseCode(input && input.code);
  if (!code) return { ok: false, error: 'giftCardCodeRequired' };
  if (!CODE.test(code)) return { ok: false, error: 'giftCardCodeInvalid' };

  const taken = (c.existing || []).some((g) => normaliseCode(g && g.code) === code);
  if (taken) return { ok: false, error: 'giftCardCodeDuplicate' };

  const balance = Math.max(0, Math.min(MAX_BALANCE, num(input && input.initialBalance)));
  if (balance <= 0) return { ok: false, error: 'giftCardBalanceRequired' };

  return {
    ok: true,
    card: {
      id: str(c.id) || code,
      code,
      initialBalance: balance,
      balance,
      issuedTo: str(input && input.issuedTo) || null,
      issuedToName: str(input && input.issuedToName),
      issuedAt: str(c.now) || '',
      expiresAt: str(input && input.expiresAt) || null,
      redeemedOrders: [],
    },
  };
}

/**
 * Spend a card against an order.
 *
 * Returns what the card and the order SHOULD BECOME rather than editing them,
 * so a caller that cannot save has changed nothing. The amount is capped by
 * both sides — the card's balance and what the order actually owes — and a cap
 * that lands on zero is a refusal rather than a no-op write.
 *
 * @returns {{ok: true, amount: number, card: object, order: object}
 *          |{ok: false, reason: string}}
 */
function redeem(card, order, ctx) {
  const c = ctx || {};
  if (!card || !order) return { ok: false, reason: 'giftCardInvalid' };
  if (num(card.balance) <= 0) return { ok: false, reason: 'giftCardInvalid' };
  if (status(card, c.today) === EXPIRED) return { ok: false, reason: 'giftCardExpired' };

  // THE ONE ANSWER TO "what is still owed", credit notes and all. Falling back
  // to the old arithmetic when the module is absent would quietly restore the
  // bug this move was made to fix, so an absent module refuses instead.
  const m = money();
  if (!m || typeof m.orderOwedRaw !== 'function') {
    return { ok: false, reason: 'giftCardNoMoneyRule' };
  }
  // With the shop's settings when the caller has them: an exclusive shop's
  // order is billed price + tax, and a card may pay the tax too. With the book
  // and the customers, so a carry-in and a customer's currency are counted.
  const mctx = Object.assign(c.settings ? { settings: c.settings } : {},
    { orders: c.orders, clients: Array.isArray(c.clients) ? c.clients : [] });
  const owed = Math.max(0, num(m.orderOwedRaw(order, mctx)));
  if (owed <= 0) return { ok: false, reason: 'orderFullyCovered' };

  // THE CARD IS THE SHOP'S MONEY, THE DEBT IS THE JOB'S (money fuzz g1, Dec 9). A card has no currency
  // of its own: its balance is in the shop's. What the job owes is in the job's currency, and was taken
  // off the card unconverted: 400 KWD owed (4,880 SAR) cost a riyal card 400, a 500 JPY debt (12.50 SAR)
  // emptied a 500 SAR card. Now the debt is converted at the job's own rate (orderToBase: its saved
  // fxRate, else Settings') and the card pays in its own money: the card falls by the shop's value, the
  // job's debt by the same value in its currency, each at its currency's digits. A card that covers the
  // whole debt clears it exactly (no remainder of rounding left owing). A foreign job with no rate at all
  // is refused, never read 1:1.
  const base = String((c.settings && c.settings.currency) || 'SAR').toUpperCase();
  const cur = typeof m.orderCurrency === 'function' ? String(m.orderCurrency(order, mctx) || '').toUpperCase() : '';
  const C = global.KhaytCurrencies;
  const digitsOf = (code) => (C && typeof C.minorDigits === 'function' ? C.minorDigits(code) : 2);
  const at = (x, d) => Math.round(x * Math.pow(10, d)) / Math.pow(10, d);
  const balance = num(card.balance);
  let amount;       // off the job's debt, in the job's currency
  let cardAmount;   // off the card, in the shop's currency
  if (!cur || cur === base) {
    // At the shop's digits, as the balance is (#3208 review 1): a yen shop's 22,732.5 owed on a 50,000
    // card left 27,267.5, half a yen no one can hold.
    amount = at(Math.min(balance, owed), digitsOf(base));
    cardAmount = amount;
  } else {
    // A rate MISSING is refused; a genuine 1:1 one is a rate (#3208 review 3). The job's own saved rate
    // for its own code, else Settings' for the code, as orderToBase reads them.
    const saved = Number(order.fxRate);
    const set = Number(c.settings && c.settings.exchangeRates && c.settings.exchangeRates[cur]);
    const hasRate = (String(order.currency || '').toUpperCase() === cur && Number.isFinite(saved) && saved > 0)
      || (Number.isFinite(set) && set > 0);
    if (!hasRate) return { ok: false, reason: 'giftCardNoRate' };
    const owedBase = num(m.orderToBase(owed, order, mctx));
    const rate = owedBase / owed;
    if (!(rate > 0) || !Number.isFinite(rate)) return { ok: false, reason: 'giftCardNoRate' };
    const bd = digitsOf(base);
    const jd = digitsOf(cur);
    const owedOnCard = at(owedBase, bd);
    if (balance >= owedOnCard) {
      amount = owed;
      cardAmount = owedOnCard;
    } else {
      cardAmount = at(balance, bd);
      amount = Math.min(owed, at(cardAmount / rate, jd));
    }
  }
  if (amount <= 0 || cardAmount <= 0) return { ok: false, reason: 'orderFullyCovered' };
  const entry = { orderId: str(order.id), amount: cardAmount, at: str(c.now) };
  if (cur && cur !== base) { entry.orderAmount = amount; entry.orderCurrency = cur; }

  return {
    ok: true,
    amount,
    cardAmount,
    card: {
      ...card,
      balance: Math.max(0, at(balance - cardAmount, digitsOf(base))),
      // Cards imported or made before this field existed would throw on push.
      redeemedOrders: (Array.isArray(card.redeemedOrders) ? card.redeemedOrders : []).concat([entry]),
    },
    order: {
      ...order,
      giftCardCode: card.code,
      // Accumulated, so a second card on one order keeps the first's credit. In the job's currency.
      giftCardDiscount: num(order.giftCardDiscount) + amount,
    },
  };
}

/**
 * A JOB VOIDED, OR CREDITED IN FULL, GIVES ITS GIFT-CARD MONEY BACK TO THE CARDS IT CAME FROM (money
 * fuzz r6, Dec 9). The card's balance was never given back and the amount was not owed back either, so
 * the customer lost it and the journal kept the job's receivable in credit by it for good. Each card
 * gets back what it paid on this job (its redeemedOrders, less what was already given back), in its own
 * money, as a negative entry (`restored: true`); the job records what it gave back in its own currency
 * (`giftCardRestored`, `giftCardRestoredAt`), which the journal books on that day (lib/journal-rows.js).
 * ONCE, BY WHAT IS LEFT (Dev Hub #3211 review): each card gets back what it still has out on the job
 * (its entries for the job, net of earlier restores), so a second run gives back nothing more, and a
 * card that could not be reached before can be repaired later. Each run that gives something back is
 * its own dated entry on the job (`giftCardRestores`, booked one row each, never re-dated);
 * `giftCardRestored` is their total and `giftCardRestoredAt` the first.
 * A CARD DELETED since it paid (or one with no `redeemedOrders`) has nowhere to take its share: it is not
 * restored, the job records only what did go back, and `unreturned` (the job's currency) says what is
 * left, for the shop to be told. Nothing went back at all: refused (`cardGone`, or `alreadyRestored`
 * when it all went back before).
 * AN EXPIRED CARD IS REOPENED (item 96 (a), reopenOnRestore): one that gets money back after its expiry
 * date is good for REOPEN_DAYS from the restore day, so the money is spendable. ctx: { now, today }.
 *
 * @returns {{ok: true, cards: object[], order: object, restored: {code, amount}[], reopened: {code, from, to}[]}|{ok: false, reason}}
 */
function restoreOnReversal(cards, order, ctx) {
  const c = ctx || {};
  if (!order || !(order.voidedAt || order.creditedAt)) return { ok: false, reason: 'notReversed' };
  if (!(num(order.giftCardDiscount) > 0)) return { ok: false, reason: 'noGiftCard' };
  const id = str(order.id);
  const restored = [];
  // A card given money back after it expired is reopened (reopenOnRestore, item 96 (a)) on the restore
  // DAY: ctx.today (the shop's own day) when it is one, else the day of ctx.now. With neither, a card that
  // has an expiry cannot be judged, so the restore is refused (bad_today) rather than leaving money on a
  // card that may be expired; a card with no expiry needs no day.
  const day = isDay(str(c.today)) ? str(c.today) : str(c.now).slice(0, 10);
  const why = order.voidedAt ? 'void' : 'credit';
  const reopened = [];
  let badDay = false;
  let onJob = 0;   // what went back, in the job's currency
  // One date for the card's restore entry and the job's restore row, so they can be matched later (#3243).
  const at = str(c.now) || str(order.voidedAt || order.creditedAt);
  const out = (Array.isArray(cards) ? cards : []).map((card) => {
    const entries = card && Array.isArray(card.redeemedOrders) ? card.redeemedOrders : [];
    const mine = entries.filter((e) => e && str(e.orderId) === id);
    const net = mine.reduce((s, e) => s + num(e.amount), 0);
    const back = Math.round(net * 1000) / 1000;
    if (!(back > 0)) return card;
    // In the job's currency: what this card paid on the job, net of what it already got back (a restore
    // entry carries negative amounts). An entry's orderAmount is the job's side; without one the card's
    // and the job's money are the same.
    const jobNet = Math.round(mine.reduce((s, e) => s + num(e.orderAmount != null ? e.orderAmount : e.amount), 0) * 1000) / 1000;
    onJob += jobNet;
    restored.push({ code: card.code, amount: back });
    const given = {
      ...card,
      balance: Math.round((num(card.balance) + back) * 1000) / 1000,
      redeemedOrders: entries.concat([Object.assign({ orderId: id, amount: -back, at, restored: true },
        mine.some((e) => e.orderCurrency) ? { orderAmount: -jobNet } : {})]),
    };
    const ro = reopenOnRestore(given, day, why, id);
    if (ro.refused) { if (str(card.expiresAt).trim()) badDay = true; return given; }
    if (ro.reopened) reopened.push({ code: card.code, from: ro.from, to: ro.to });
    return ro.card;
  });
  const before = num(order.giftCardRestored);
  const discount = num(order.giftCardDiscount);
  if (!restored.length) return { ok: false, reason: before > 0 && before >= discount - 0.0005 ? 'alreadyRestored' : 'cardGone',
    unreturned: Math.round(Math.max(0, discount - before) * 1000) / 1000 };
  if (badDay) return { ok: false, reason: 'bad_today', unreturned: Math.round(Math.max(0, discount - before) * 1000) / 1000 };
  const now = Math.round(Math.min(Math.max(0, discount - before), onJob) * 1000) / 1000;
  const total = Math.round((before + now) * 1000) / 1000;
  return {
    ok: true,
    cards: out,
    restored,
    // Cards that had expired and were reopened for this money: [{ code, from, to }] (item 96 (a)).
    reopened,
    unreturned: Math.round(Math.max(0, discount - total) * 1000) / 1000,
    // The job already counts this money (its flag stood while the cards' entry was lost, #3243 review):
    // the cards get it back, and the job gets no restore row of nothing.
    order: now > 0.0005
      ? { ...order, giftCardRestored: total, giftCardRestoredAt: order.giftCardRestoredAt || at,
        giftCardRestores: (Array.isArray(order.giftCardRestores) ? order.giftCardRestores : []).concat([{ at, amount: now }]) }
      : { ...order },
  };
}

/**
 * What the cards say about one job (#3243 review: the CARDS are the truth, not the job's flag). `out`:
 * what the cards still have out on it, in the job's money (each card's entries for it, net of its
 * restores, never below nothing). `back`: the restores the cards hold for it, one per date, in the
 * job's money, oldest first; `backTotal` their sum. `paid`: what the cards still here paid on it.
 */
function cardsOnJob(cards, id) {
  let out = 0;
  let paid = 0;
  const byAt = new Map();
  for (const card of Array.isArray(cards) ? cards : []) {
    const mine = (card && Array.isArray(card.redeemedOrders) ? card.redeemedOrders : []).filter((e) => e && str(e.orderId) === id);
    if (!mine.length) continue;
    const jobOf = (e) => num(e.orderAmount != null ? e.orderAmount : e.amount);
    out += Math.max(0, mine.reduce((sum, e) => sum + jobOf(e), 0));
    for (const e of mine) {
      if (e.restored !== true) { if (jobOf(e) > 0) paid += jobOf(e); continue; }
      const at = str(e.at);
      byAt.set(at, (byAt.get(at) || 0) - jobOf(e));
    }
  }
  const back = [...byAt.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([at, amount]) => ({ at, amount: Math.round(amount * 1000) / 1000 })).filter((x) => x.amount > 0.0005);
  return { out: Math.round(out * 1000) / 1000, paid: Math.round(paid * 1000) / 1000, back, backTotal: Math.round(back.reduce((sum, x) => sum + x.amount, 0) * 1000) / 1000 };
}

/** The job's own restore rows ({ at, amount }); a job with a total and no rows reads as one row. */
function jobRestoreRows(o) {
  const rows = (Array.isArray(o && o.giftCardRestores) ? o.giftCardRestores : []).filter((r) => r && num(r.amount) > 0)
    .map((r) => ({ at: str(r.at), amount: num(r.amount) }));
  if (!rows.length && num(o && o.giftCardRestored) > 0) rows.push({ at: str(o.giftCardRestoredAt), amount: num(o.giftCardRestored) });
  return rows;
}
/**
 * The cards' restores for the job that its own rows do not count. WHAT IT SHOULD COUNT is the restores
 * on the cards still here, plus what its own rows hold for cards deleted since, which can be no more than
 * the discount less what the cards still here paid (#3243 review: by totals alone a deleted card's row
 * hid another card's uncounted one; by dates alone two hosts restoring the same money counted it twice).
 * The shortfall is taken from the card rows its own rows do not match by date, oldest first.
 */
function uncountedRestores(o, held) {
  const counted = num(o.giftCardRestored);
  const fromGone = Math.min(counted, Math.max(0, num(o.giftCardDiscount) - held.paid));
  let need = Math.round((Math.min(num(o.giftCardDiscount), held.backTotal + fromGone) - counted) * 1000) / 1000;
  if (!(need > 0.0005)) return [];
  const have = new Map();
  for (const r of jobRestoreRows(o)) have.set(r.at, (have.get(r.at) || 0) + r.amount);
  const missing = [];
  for (const b of held.back) {
    const gap = Math.round((b.amount - (have.get(b.at) || 0)) * 1000) / 1000;
    if (!(gap > 0.0005) || !(need > 0.0005)) continue;
    const take = Math.min(gap, need);
    missing.push({ at: b.at, amount: Math.round(((have.get(b.at) || 0) + take) * 1000) / 1000 });
    need = Math.round((need - take) * 1000) / 1000;
  }
  return missing;
}
/** The job with the cards' uncounted restores added to its rows (never above its gift-card discount). */
function withRestores(o, missing) {
  const byAt = new Map();
  for (const r of jobRestoreRows(o)) byAt.set(r.at, (byAt.get(r.at) || 0) + r.amount);
  for (const m of missing) byAt.set(m.at, Math.max(byAt.get(m.at) || 0, m.amount));
  const rows = [...byAt.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([at, amount]) => ({ at, amount: Math.round(amount * 1000) / 1000 }));
  const total = Math.min(num(o.giftCardDiscount), Math.round(rows.reduce((sum, r) => sum + r.amount, 0) * 1000) / 1000);
  return { ...o, giftCardRestored: total, giftCardRestoredAt: rows[0].at, giftCardRestores: rows };
}

/**
 * The job marked waiting for a card (`giftCardRestorePending: true`) while some of its gift-card money is
 * still to go back, and unmarked once it has all gone back. The same object when nothing changes.
 */
function settled(o, done) {
  if (done) {
    if (o.giftCardRestorePending === undefined) return o;
    const { giftCardRestorePending, ...rest } = o;
    void giftCardRestorePending;
    return rest;
  }
  return o.giftCardRestorePending === true ? o : { ...o, giftCardRestorePending: true };
}

/**
 * THE HOST RESTORES ONLY REVERSALS FROM THE DAY RESTORES BEGAN (#3243 review, item 104). A job voided or
 * credited before GIFT_RESTORE_FROM (the day #3211 merged) was never given back, and whether it is now is
 * the shop's decision, not a side effect of a merge touching it (a note, a tie stamp, its card used
 * elsewhere). Its reversal day is the earlier of voidedAt and creditedAt; one that is not a date is not
 * restored here either. A pending mark on such a job is ignored.
 */
const GIFT_RESTORE_FROM = '2026-12-11';
function reversalDay(o) {
  const days = [o && o.voidedAt, o && o.creditedAt].map((v) => str(v).slice(0, 10)).filter((d) => isDay(d)).sort();
  return days.length ? days[0] : null;
}
/** A reversed job a card paid on, reversed on or after GIFT_RESTORE_FROM. */
function reversedWithCard(o) {
  if (!(o && o.id != null && (o.voidedAt || o.creditedAt) && num(o.giftCardDiscount) > 0)) return false;
  const day = reversalDay(o);
  return !!day && day >= GIFT_RESTORE_FROM;
}

/**
 * The reversed gift-card jobs whose job and cards disagree about a restore that WAS made: the job counts
 * money given back that a card still has out (the card lost the tie), or the cards hold restores the job
 * does not count (the job lost it). For a one-time pass over a whole book. A job never restored at all
 * (an old void, from before #3211) is not one: giving that back now is the shop's decision, not a sweep's.
 */
function unsettledJobIds(book) {
  const cards = book && Array.isArray(book.giftCards) ? book.giftCards : [];
  const ids = [];
  for (const o of (book && Array.isArray(book.printLog) ? book.printLog : [])) {
    if (!reversedWithCard(o)) continue;
    const held = cardsOnJob(cards, str(o.id));
    const counted = num(o.giftCardRestored);
    if ((counted > 0.0005 && held.out > 0.0005) || uncountedRestores(o, held).length) ids.push(str(o.id));
  }
  return ids;
}

/**
 * THE HOST GIVES THE GIFT-CARD MONEY BACK (Dev Hub, #3211): a job voided or credited in full on another
 * device arrives here with its gift-card money still out on the cards, because the device that reversed
 * it may not hold the cards. The host, which holds them, looks at each reversed gift-card job THIS WRITE
 * CHANGED, or that a card this write changed paid on (in `after`, not the same in `before`). Jobs the
 * write did not touch are left for their own write.
 * WHAT IS DONE IS DECIDED BY THE CARDS, NOT THE JOB'S FLAG (#3243 review): a merge can keep one side of a
 * restore and lose the other.
 *  - money still out on a card: given back (restoreOnReversal), even when the job says it was (the card
 *    lost the tie); the job gets no second restore row;
 *  - nothing out, but the cards hold restores the job does not count (the job lost the tie, or came back
 *    from a copy made before the restore): the job's restore fields are REBUILT from the cards' entries
 *    (`reason: 'rebuilt'`, nothing to tell the shop), so the journal still books them;
 *  - nothing out and nothing to rebuild: a job that counts it all is left alone; one that does not is
 *    told as before (cardGone, with what could not go back).
 * Repeat-safe. `after` is the book about to be saved; it is changed in place (its giftCards and the jobs).
 * ctx: { now, today } (an ISO time, the restore entries' date; the shop's day, for reopening an expired card).
 * Returns [{ id, restored, unreturned, reopened, reason }]: one per job acted on or refused.
 */
function restoreChangedJobs(before, after, ctx) {
  const c = ctx || {};
  const out = [];
  if (!after || !Array.isArray(after.printLog)) return out;
  // Only reversed gift-card jobs are ever candidates: nothing else is compared (#3243 review LOW, cost).
  const reversed = [];
  for (let i = 0; i < after.printLog.length; i++) if (reversedWithCard(after.printLog[i])) reversed.push(i);
  if (!reversed.length) return out;
  const wanted = new Set(reversed.map((i) => str(after.printLog[i].id)));
  const prevJobs = new Map();
  for (const o of (before && Array.isArray(before.printLog) ? before.printLog : [])) {
    if (o && o.id != null && wanted.has(str(o.id))) prevJobs.set(str(o.id), o);
  }
  const keyOfCard = (card) => str(card && (card.id != null ? card.id : card.code));
  const prevCards = new Map();
  for (const card of (before && Array.isArray(before.giftCards) ? before.giftCards : [])) if (card) prevCards.set(keyOfCard(card), card);
  // Jobs a card changed by this write paid on (its restore entry may be what the write lost).
  const byCard = new Set();
  for (const card of Array.isArray(after.giftCards) ? after.giftCards : []) {
    const ids = (card && Array.isArray(card.redeemedOrders) ? card.redeemedOrders : []).map((e) => str(e && e.orderId)).filter((id) => wanted.has(id));
    if (!ids.length) continue;
    const p = prevCards.get(keyOfCard(card));
    if (p === card || (p && JSON.stringify(p) === JSON.stringify(card))) continue;
    for (const id of ids) byCard.add(id);
  }
  for (const i of reversed) {
    let o = after.printLog[i];
    const id = str(o.id);
    const p = prevJobs.get(id);
    const jobChanged = !(p === o || (p && JSON.stringify(p) === JSON.stringify(o)));
    if (!jobChanged && !byCard.has(id)) continue;   // not this write's
    const held = cardsOnJob(after.giftCards, id);
    // REACHED ONLY THROUGH A CARD (#3243 review MED): acts only on a restore that was already started:
    // the job counts some, the cards hold some, or an earlier pass marked it waiting for a card
    // (giftCardRestorePending). An old void never restored is left alone: refunding it is the shop's
    // decision (item 104), not a side effect of the card being used elsewhere.
    if (!jobChanged && !(num(o.giftCardRestored) > 0.0005 || held.backTotal > 0.0005 || o.giftCardRestorePending === true)) continue;
    // The cards' restores the job does not count, matched by date: added to its rows first.
    const missing = uncountedRestores(o, held);
    // Reached only through a card, with nothing out and nothing new to count (#3243 review LOW): what
    // could not go back was said when the job itself changed; a card used elsewhere does not say it again.
    if (!jobChanged && !(held.out > 0.0005) && !missing.length) continue;
    if (missing.length) o = withRestores(o, missing);
    const counted = num(o.giftCardRestored);
    const discount = num(o.giftCardDiscount);
    if (!(held.out > 0.0005) && (missing.length || counted >= discount - 0.0005)) {
      // Nothing out on the cards: the job now counts what they gave back. Rebuilt (nothing to tell), or
      // already agreed (nothing to do).
      if (missing.length) {
        after.printLog[i] = settled(o, counted >= discount - 0.0005);
        out.push({ id, restored: [], unreturned: 0, reopened: [], reason: 'rebuilt' });
      }
      continue;
    }
    const r = restoreOnReversal(Array.isArray(after.giftCards) ? after.giftCards : [], o, { now: str(c.now), today: str(c.today) });
    const unreturned = r.unreturned == null ? null : r.unreturned;
    if (r.ok) {
      after.giftCards = r.cards;
      after.printLog[i] = settled(r.order, !(unreturned > 0.0005));
      out.push({ id, restored: r.restored, unreturned, reopened: r.reopened, reason: null });
    } else {
      // Not given back (a card gone, no day): marked, so the card arriving in a later write finishes it.
      after.printLog[i] = settled(o, !(unreturned > 0.0005));
      out.push({ id, restored: [], unreturned, reopened: [], reason: r.reason });
    }
  }
  return out;
}

const api = {
  ACTIVE, USED, EXPIRED, CODE, MAX_BALANCE,
  normaliseCode, status, spendable, reopenOnRestore, REOPEN_DAYS, newCard, redeem, restoreOnReversal, restoreChangedJobs,
  cardsOnJob, unsettledJobIds, GIFT_RESTORE_FROM,
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytGiftCard = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
