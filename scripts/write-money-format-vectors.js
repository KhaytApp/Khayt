#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for how a money figure is SHOWN (lib/currencies.js formatMoney; the desktop's
 * fmtMoneyMinor), for the Mac's Money.text. Per (amount, currency): the text in English and in
 * Arabic (the same: the figure itself is not translated, only the words around it), and the
 * printed form for a shop that asks for Arabic-Indic digits on its documents (renderer/app-helpers.js
 * toArabicNumerals over the same text). Every case states what it is FOR; the generator refuses a
 * file where the rule says otherwise.
 *
 *   node scripts/write-money-format-vectors.js          write test/fixtures/money-format-vectors.json
 *   node scripts/write-money-format-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
const C = require('../lib/currencies.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'money-format-vectors.json');
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const arabicDigits = (s) => String(s).replace(/[0-9]/g, (d) => ARABIC_DIGITS[+d]);

// [amount, currency, the text it is for, why]
const CASES = [
  [1150, 'SAR', '1150.00 SAR', 'riyals: two digits, the code after, no grouping'],
  [10.125, 'SAR', '10.13 SAR', 'a tie the double holds exactly (1012.5 halalas): half away from zero'],
  [-10.125, 'SAR', '-10.13 SAR', 'the same tie negative: away from zero too (Math.round on the signed value would give -10.12)'],
  [1150.625, 'SAR', '1150.63 SAR', 'a tie in a larger figure'],
  [2.675, 'SAR', '2.68 SAR', '2.675 x 100 is 267.50000000000003 as a double: up'],
  [1.005, 'USD', '$ 1.00', '1.005 is 1.00499... as a double: 100 cents, as it is RECORDED (toMinor), so shown so'],
  [0.29, 'SAR', '0.29 SAR', '0.29 x 100 is 28.999...6: 29 halalas'],
  [10.124, 'SAR', '10.12 SAR', 'below a tie rounds down'],
  [-2.345, 'SAR', '-2.35 SAR', 'a negative tie away from zero'],
  [-0.004, 'SAR', '0.00 SAR', 'a negative that rounds to zero shows no minus'],
  [0, 'SAR', '0.00 SAR', 'zero'],
  [0, 'USD', '$ 0.00', 'zero, symbol before'],
  [10.125, 'KWD', '10.125 KWD', 'Kuwaiti dinar: three digits, nothing rounded'],
  [12.3456, 'KWD', '12.346 KWD', 'dinar: the fourth digit rounds'],
  [0.0005, 'KWD', '0.001 KWD', 'dinar: a tie in the last fils'],
  [-0.0005, 'KWD', '-0.001 KWD', 'dinar: the negative tie away from zero'],
  [7.25, 'BHD', '7.250 BHD', 'Bahraini dinar: three digits'],
  [3.1415, 'OMR', '3.142 OMR', 'Omani rial: three digits'],
  [12.5, 'JPY', '¥ 13', 'yen: no minor digits, a tie away from zero'],
  [-12.5, 'JPY', '¥ -13', 'yen: the negative tie away from zero; the minus with the figure'],
  [1234567.891, 'JPY', '¥ 1234568', 'yen: a large figure, no grouping'],
  [99.4, 'KRW', '₩ 99', 'won: no minor digits'],
  [1234567.5, 'SAR', '1234567.50 SAR', 'a large figure: no grouping separators'],
  [10000000, 'AED', '10000000.00 AED', 'ten million'],
  ['12.5', 'KWD', '12.500 KWD', 'a figure stored as plain decimal text reads the same'],
  ['1e3', 'SAR', '0.00 SAR', 'text that is not a plain decimal is not a number (toMinor): zero'],
  [NaN, 'SAR', '0.00 SAR', 'not a number shows zero'],
  [1e-7, 'SAR', '0.00 SAR', 'a figure JavaScript writes in exponent form'],
];

function build() {
  const vectors = CASES.map(([amount, code, forText, why]) => {
    const en = C.formatMoney(amount, code);
    if (en !== forText) throw new Error(`${amount} ${code}: shows ${en}, the case is for ${forText}`);
    const ar = C.formatMoney(amount, code);   // the figure is the same in Arabic
    return { amount: typeof amount === 'number' && !Number.isFinite(amount) ? 'NaN' : amount, currency: code,
      minorDigits: C.minorDigits(code), en, ar, arPrintedArabicDigits: arabicDigits(ar), why };
  });
  return {
    about: 'How a money figure is SHOWN: lib/currencies.js formatMoney(amount, code) (desktop fmtMoneyMinor). '
      + 'EXACTLY toMinor(amount, code), the minor units it is recorded and charged as (half away from zero on the IEEE double, '
      + 'as Swift (abs(x) * scale).rounded(), the sign after), written from that integer at the currency\'s own digits: '
      + 'a leading minus, none on zero; a dot for the decimal and NO grouping; the symbol before or after (CURRENCIES pos) with one '
      + 'U+0020 between. `en` and `ar` are the same: the figure is not translated. `arPrintedArabicDigits` is the same text '
      + 'with Arabic-Indic digits, which a shop may ask for on its printed documents. `amount: "NaN"` is NaN. '
      + 'Written by scripts/write-money-format-vectors.js; do not edit by hand.',
    vectors,
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('money-format-vectors.json is stale: run node scripts/write-money-format-vectors.js'); process.exit(1); }
  console.log('money-format vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + path.relative(process.cwd(), OUT));
}
