'use strict';
/**
 * The currencies a shop can price in.
 *
 * A shared module because the invoice formats money against this table and
 * the Mac app prints the invoice: with the table in the renderer, the Mac had
 * a one-row stand-in that knew SAR and nothing else, so a shop pricing in
 * euros would have printed "EUR" where the document prints "€".
 *
 * PURE: data only. Formatting lives with whoever formats.
 */
(function (global) {

  const CURRENCIES = {
    SAR: { symbol: 'SAR', label: 'Saudi Riyal (SAR)', pos: 'after' },
    AED: { symbol: 'AED', label: 'UAE Dirham (AED)', pos: 'after' },
    KWD: { symbol: 'KWD', label: 'Kuwaiti Dinar (KWD)', pos: 'after' },
    BHD: { symbol: 'BHD', label: 'Bahraini Dinar (BHD)', pos: 'after' },
    QAR: { symbol: 'QAR', label: 'Qatari Riyal (QAR)', pos: 'after' },
    OMR: { symbol: 'OMR', label: 'Omani Rial (OMR)', pos: 'after' },
    EGP: { symbol: 'EGP', label: 'Egyptian Pound (EGP)', pos: 'after' },
    MAD: { symbol: 'MAD', label: 'Moroccan Dirham (MAD)', pos: 'after' },
    TND: { symbol: 'TND', label: 'Tunisian Dinar (TND)', pos: 'after' },
    DZD: { symbol: 'DZD', label: 'Algerian Dinar (DZD)', pos: 'after' },
    IQD: { symbol: 'IQD', label: 'Iraqi Dinar (IQD)', pos: 'after' },
    JOD: { symbol: 'JOD', label: 'Jordanian Dinar (JOD)', pos: 'after' },
    USD: { symbol: '$', label: 'US Dollar (USD)', pos: 'before' },
    EUR: { symbol: '€', label: 'Euro (EUR)', pos: 'before' },
    GBP: { symbol: '£', label: 'British Pound (GBP)', pos: 'before' },
    CAD: { symbol: 'CA$', label: 'Canadian Dollar (CAD)', pos: 'before' },
    AUD: { symbol: 'A$', label: 'Australian Dollar (AUD)', pos: 'before' },
    CHF: { symbol: 'CHF', label: 'Swiss Franc (CHF)', pos: 'before' },
    TRY: { symbol: '₺', label: 'Turkish Lira (TRY)', pos: 'before' },
    INR: { symbol: '₹', label: 'Indian Rupee (INR)', pos: 'before' },
    JPY: { symbol: '¥', label: 'Japanese Yen (JPY)', pos: 'before' },
    CNY: { symbol: '¥', label: 'Chinese Yuan (CNY)', pos: 'before' },
    KRW: { symbol: '₩', label: 'South Korean Won (KRW)', pos: 'before' },
    BRL: { symbol: 'R$', label: 'Brazilian Real (BRL)', pos: 'before' },
    MXN: { symbol: '$', label: 'Mexican Peso (MXN)', pos: 'before' },
    ZAR: { symbol: 'R', label: 'South African Rand (ZAR)', pos: 'before' },
    NGN: { symbol: '₦', label: 'Nigerian Naira (NGN)', pos: 'before' },
  };

  /**
   * Digits after the decimal point in each currency's MINOR unit (ISO 4217): a riyal is 100
   * halalas, a Kuwaiti dinar 1000 fils, a yen has none. Only the codes that differ from 2 are
   * listed. Money that leaves the app as an integer count of minor units (the portal's `due`,
   * payments design rev 3) is counted at this exponent; nothing here changes how any amount is
   * shown.
   */
  const MINOR_DIGITS = { KWD: 3, BHD: 3, OMR: 3, TND: 3, IQD: 3, JOD: 3, JPY: 0, KRW: 0 };

  /** The minor-unit exponent of `code`: 2 unless the table says otherwise. */
  function minorDigits(code) {
    const k = String(code || '').toUpperCase();
    return Object.prototype.hasOwnProperty.call(MINOR_DIGITS, k) ? MINOR_DIGITS[k] : 2;
  }

  /**
   * `amount` (a major-unit number, as the book stores money) as a whole count of `code`'s minor
   * units, or null when it is not a number. ONE portable rule: sign × round-half-away-from-zero of
   * |amount| × 10^digits, on the IEEE double, which is what Swift's `(abs(x) * scale).rounded()`
   * computes too. So 0.29 SAR is 29 halalas (28.999…6 rounds up) and 1.005 SAR is 100 (the double
   * is 1.00499…). Not `Math.round` on the signed value (it rounds -2.5 to -2), and not toFixed.
   */
  function toMinor(amount, code) {
    // A number, or the plain decimal text of one ("12.50"); nothing else (no "0x1F", "1e3", " 5 ").
    if (typeof amount === 'string' ? !/^-?\d+(\.\d+)?$/.test(amount) : typeof amount !== 'number') return null;
    const n = Number(amount);
    if (!Number.isFinite(n)) return null;
    const scaled = Math.abs(n) * Math.pow(10, minorDigits(code));
    const whole = Math.round(scaled);   // scaled >= 0: half away from zero, exactly (no +0.5 add to round twice)
    if (!Number.isSafeInteger(whole)) return null;
    return n < 0 ? -whole : whole;
  }

  /**
   * A money figure as the app SHOWS it, in `code`, at the currency's own minor digits: the symbol
   * on its side (U+0020 between), the digits plain (no grouping, a dot for the decimal, a leading
   * minus), the same in every language: Arabic-Indic digits are a document setting applied to the
   * printed page, never here. Ties round half AWAY FROM ZERO on the DECIMAL value as written, so
   * 10.125 shows 10.13 in riyals (multiplying the double, 10.125 × 100 = 1012.4999…, showed 10.12).
   * Shared so the Mac's Money.text can be held to test/fixtures/money-format-vectors.json.
   */
  function formatMoney(amount, code) {
    const c = String(code || 'SAR').toUpperCase();
    const d = minorDigits(c);
    const cur = CURRENCIES[c] || { symbol: c, pos: 'after' };
    const n = Number(amount);
    const v = Number.isFinite(n) ? n : 0;
    const neg = v < 0;
    // Shift the decimal point in the number's own text (1e2 of "10.125" is exactly 1012.5), round,
    // shift back: the rounding is of the decimal written, not of its binary neighbour.
    // (A number JavaScript writes in exponent form, 1e-7 or 1e21, has no such text: plain arithmetic.)
    const abs = Math.abs(v);
    const plain = !/e/i.test(String(abs));
    const shifted = plain ? Math.round(Number(abs + 'e' + d)) : Math.round(abs * Math.pow(10, d));
    const units = plain ? Number(shifted + 'e-' + d) : shifted / Math.pow(10, d);
    let text = d > 0 ? units.toFixed(d) : String(units);
    if (neg && units !== 0) text = '-' + text;
    return cur.pos === 'before' ? `${cur.symbol} ${text}` : `${text} ${cur.symbol}`;
  }

  const api = { CURRENCIES, MINOR_DIGITS, minorDigits, toMinor, formatMoney };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytCurrencies = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
