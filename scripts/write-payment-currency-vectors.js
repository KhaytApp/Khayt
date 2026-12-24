'use strict';
/**
 * Writes test/fixtures/payment-currency-vectors.json: what a pay-later link asks for a job priced in
 * another currency, and what its payment books. Both apps are held to it (test/payment-currency.test.js,
 * and the Mac's Swift test). The EXPECTED figures are typed here by hand; the run only checks them.
 *
 *   node scripts/write-payment-currency-vectors.js
 */
const fs = require('fs');
const path = require('path');

const SAR = { currency: 'SAR', bnpl: { tabby: { currency: 'SAR' }, tamara: { currency: 'SAR' } } };
const USD_JOB = { id: 'J', price: 100, currency: 'USD', fxRate: 3.75, paidAmount: 0, paidGross: true, status: 'completed', date: '2026-12-01' };
const job = (o) => Object.assign({}, USD_JOB, o || {});
const asked = (over) => Object.assign({ provider: 'tabby', id: 'pay_1', amount: 100, currency: 'SAR', askedAmount: 375, jobCurrency: 'USD', rate: 3.75, state: 'paid', remoteStatus: 'CLOSED' }, over || {});
const old = (over) => Object.assign({ provider: 'tabby', id: 'pay_1', amount: 100, currency: 'SAR', state: 'paid', remoteStatus: 'CLOSED' }, over || {});
const sar = (amount) => ({ amount, currency: 'SAR' });

const ask = [
  { name: 'a 100 USD job at 3.75 asks 375 SAR', job: job(), settings: SAR, currency: 'SAR', expect: { amount: 375, currency: 'SAR', jobAmount: 100, jobCurrency: 'USD', rate: 3.75 } },
  { name: 'only what is still owed', job: job({ paidAmount: 60 }), settings: SAR, currency: 'SAR', expect: { amount: 150, currency: 'SAR', jobAmount: 40, jobCurrency: 'USD', rate: 3.75 } },
  { name: 'the job in the shop\'s currency: as before', job: job({ currency: 'SAR', fxRate: 1 }), settings: SAR, currency: 'SAR', expect: { amount: 100, currency: 'SAR', jobAmount: 100, jobCurrency: 'SAR', rate: 1 } },
  { name: 'the provider takes the job\'s own currency: no rate needed', job: job({ fxRate: undefined }), settings: SAR, currency: 'usd', expect: { amount: 100, currency: 'USD', jobAmount: 100, jobCurrency: 'USD', rate: 1 } },
  { name: 'the job\'s saved rate, never today\'s', job: job(), settings: Object.assign({}, SAR, { exchangeRates: { USD: 4 } }), currency: 'SAR', expect: { amount: 375, currency: 'SAR', jobAmount: 100, jobCurrency: 'USD', rate: 3.75 } },
  { name: 'a dinar job keeps its fils in jobAmount', job: job({ price: 10.345, currency: 'KWD', fxRate: 12.2 }), settings: SAR, currency: 'SAR', expect: { amount: 126.21, currency: 'SAR', jobAmount: 10.345, jobCurrency: 'KWD', rate: 12.2 } },
  { name: 'no saved rate: no link', job: job({ fxRate: undefined }), settings: SAR, currency: 'SAR', expect: { refused: 'no_rate', jobCurrency: 'USD', currency: 'SAR' } },
  { name: 'a provider in neither the job\'s nor the shop\'s currency: no link', job: job(), settings: SAR, currency: 'AED', expect: { refused: 'no_rate', jobCurrency: 'USD', currency: 'AED' } },
  { name: 'nothing owed', job: job({ paidAmount: 100 }), settings: SAR, currency: 'SAR', expect: { refused: 'nothing_owed' } },
  { name: 'a voided invoice', job: job({ voidedAt: '2026-12-02' }), settings: SAR, currency: 'SAR', expect: { refused: 'voided' } },
];

// expect: paid and owedBack on the job in ITS currency, owed what is left; heldFor / unapplied / askedShort as said.
const book = [
  { name: 'the asked 375 SAR closes the 100 USD job exactly', job: job(), link: asked(), received: sar(375), expect: { paid: 100, owedBack: 0, owed: 0 } },
  { name: 'a rate that does not divide evenly closes it exactly too', job: job({ price: 33.33, fxRate: 3.7567 }), link: asked({ amount: 33.33, askedAmount: 125.21, rate: 3.7567 }), received: sar(125.21), expect: { paid: 33.33, owedBack: 0, owed: 0 } },
  { name: 'part of what was asked: at the link\'s rate', job: job(), link: asked(), received: sar(150), expect: { paid: 40, owedBack: 0, owed: 60 } },
  { name: 'the job\'s rate changed after the link was made: the link\'s rate counts', job: job({ fxRate: 4 }), link: asked(), received: sar(150), expect: { paid: 40, owedBack: 0, owed: 60 } },
  { name: 'the price was cut after the link was made: the rest is owed back', job: job({ price: 80 }), link: asked(), received: sar(375), expect: { paid: 80, owedBack: 20, owed: 0 } },
  { name: 'another payment came in after the link was made', job: job({ paidAmount: 30 }), link: asked(), received: sar(375), expect: { paid: 100, owedBack: 30, owed: 0 } },
  { name: 'the price went up after the link was made', job: job({ price: 120 }), link: asked(), received: sar(375), expect: { paid: 100, owedBack: 0, owed: 20 } },
  { name: 'a link for a deposit only', job: job(), link: asked({ amount: 40, askedAmount: 150 }), received: sar(150), expect: { paid: 40, owedBack: 0, owed: 60 } },
  { name: 'two links open, both paid: the second is held, not booked', job: job(), link: asked(), received: sar(375), second: asked({ id: 'pay_2', provider: 'tamara', remoteStatus: 'fully_captured' }), expect: { paid: 100, owedBack: 0, owed: 0, secondUnapplied: true } },
  { name: 'the same payment said twice: once', job: job(), link: asked(), received: sar(150), twice: true, expect: { paid: 40, owedBack: 0, owed: 60 } },
  { name: 'an old link (100 SAR for a 100 USD job): what arrived, the rest still owed', job: job(), link: old(), received: sar(100), expect: { paid: 26.67, owedBack: 0, owed: 73.33, askedShort: true } },
  { name: 'an old link, the amount not passed on by the host: what the link asked', job: job(), link: old(), expect: { paid: 26.67, owedBack: 0, owed: 73.33, askedShort: true } },
  { name: 'an old link on a job in the shop\'s currency: as before', job: job({ currency: 'SAR', fxRate: 1 }), link: old(), received: sar(100), expect: { paid: 100, owedBack: 0, owed: 0 } },
  { name: 'an old link and no saved rate: held', job: job({ fxRate: undefined }), link: old(), received: sar(100), expect: { paid: 0, owedBack: 0, owed: 100, heldFor: 'no_rate' } },
  { name: 'an old link in neither currency: held', job: job(), link: old({ currency: 'AED' }), received: { amount: 100, currency: 'AED' }, expect: { paid: 0, owedBack: 0, owed: 100, heldFor: 'no_rate' } },
  { name: 'a payment without a readable currency: held', job: job(), link: asked(), received: { amount: 375, currency: '' }, expect: { paid: 0, owedBack: 0, owed: 100, heldFor: 'currency' } },
  { name: 'Tamara did not say how much, only authorised: held', job: job(), link: asked({ provider: 'tamara', remoteStatus: 'authorised' }), received: null, expect: { paid: 0, owedBack: 0, owed: 100, heldFor: 'amount' } },
  { name: 'Tamara did not say how much, but took all of it: the asked amount', job: job(), link: asked({ provider: 'tamara', remoteStatus: 'fully_captured' }), received: null, expect: { paid: 100, owedBack: 0, owed: 0 } },
  { name: 'Tabby did not say how much: held, for a payment closed with nothing captured is closed too', job: job(), link: asked(), received: null, expect: { paid: 0, owedBack: 0, owed: 100, heldFor: 'amount' } },
  { name: 'a part captured, and an app that does not pass on how much: held', job: job(), link: asked({ provider: 'tamara', remoteStatus: 'partially_captured' }), expect: { paid: 0, owedBack: 0, owed: 100, heldFor: 'amount' } },
];

// Giving money back, at the rate it came in at. amount: the job's currency.
const refund = [
  { name: 'all of it: exactly what came in', link: { received: sar(125.21), recordedAmount: 33.33, recordedRate: 3.7567 }, amount: 33.33, expect: sar(125.21) },
  { name: 'part of it', link: { received: sar(375), recordedAmount: 100, recordedRate: 3.75 }, amount: 20, expect: sar(75) },
  { name: 'the same currency: nothing to say', link: { received: sar(375), recordedAmount: 375, recordedRate: 1 }, amount: 20, expect: null },
];

// Payments an older version booked at the bare number: listed, never changed.
const bare = [
  { name: '100 SAR booked as 100 USD', job: job({ paidAmount: 100, bnplLinks: [old({ recordedAt: '2026-12-02', recordedAmount: 100 })] }), settings: SAR, expect: [{ got: sar(100), booked: { amount: 100, currency: 'USD' }, worth: 26.67 }] },
  { name: 'without a saved rate its worth is not known', job: job({ fxRate: undefined, paidAmount: 100, bnplLinks: [old({ recordedAt: '2026-12-02', recordedAmount: 100 })] }), settings: SAR, expect: [{ got: sar(100), booked: { amount: 100, currency: 'USD' }, worth: null }] },
  { name: 'checked by the shop', job: job({ paidAmount: 100, bnplLinks: [old({ recordedAt: '2026-12-02', recordedAmount: 100, reviewedAt: '2026-12-24' })] }), settings: SAR, expect: [] },
  { name: 'the job in the shop\'s currency', job: job({ currency: 'SAR', fxRate: 1, paidAmount: 100, bnplLinks: [old({ recordedAt: '2026-12-02', recordedAmount: 100 })] }), settings: SAR, expect: [] },
  { name: 'booked by this version', job: job({ paidAmount: 26.67, bnplLinks: [old({ recordedAt: '2026-12-24', recordedAmount: 26.67, recordedRate: 3.75, received: sar(100) })] }), settings: SAR, expect: [] },
];

const out = path.join(__dirname, '..', 'test', 'fixtures', 'payment-currency-vectors.json');
fs.writeFileSync(out, JSON.stringify({ note: 'Written by scripts/write-payment-currency-vectors.js. Do not edit by hand.', settings: SAR, today: '2026-12-24', ask, book, refund, bare }, null, 2) + '\n');
