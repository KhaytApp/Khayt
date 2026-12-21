'use strict';
/**
 * A CREDIT NOTE AT THE JOB'S OWN PLACES (Dev Hub for Turki, Dec 21).
 *
 * lib/invoice-reversal.js creditRoom and creditNote worked to the cent: a KWD job priced 1.234 credited
 * "in full" got a note of 1.23, stayed open (no creditedAt) and owed 0.004 with nothing left to credit.
 * Now the amount, the minimum, what the sheet saw and the room are at the job's currency's places
 * (amountPlaces). Held to test/fixtures/credit-note-places-vectors.json, which the Mac replays too
 * (KhaytCoreTests/CreditNotePlacesVectorTests.swift).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
global.KhaytCurrencies = require('../lib/currencies.js');
global.KhaytOrderMoney = require('../lib/order-money.js');
global.KhaytTax = require('../lib/tax.js');
global.KhaytOrderPayment = require('../lib/order-payment.js');
global.KhaytBusinessScope = require('../lib/business-scope.js');
const R = require('../lib/invoice-reversal.js');
const M = global.KhaytOrderMoney;
const V = require('./fixtures/credit-note-places-vectors.json');

const clone = (v) => JSON.parse(JSON.stringify(v));
let n = 0;

/** One note on `store`'s job o1, checked against `expect`. */
function issue(store, op, expect, at) {
  const o = store.printLog.find((x) => x.id === 'o1');
  const before = clone(o.creditNotes || []);
  const r = R.creditNote(o, Object.assign({ now: V.now, id: 'CN-' + (++n), reason: '', settings: store.settings, clients: store.clients, orders: store.printLog }, op));
  assert.equal(!!r.ok, expect.ok, at + ': ok');
  if (r.ok) assert.equal(r.note.amount, expect.amount, at + ': amount');
  else {
    assert.equal(r.error, expect.error, at + ': error');
    assert.equal(typeof r.room === 'number' ? r.room : null, expect.room, at + ': room');
  }
  assert.deepEqual((o.creditNotes || []).slice(0, before.length), before, at + ': a note already issued is never rewritten');
  assert.equal(!!o.creditedAt, expect.closed, at + ': closed');
  assert.equal(R.creditRoom(o, { settings: store.settings, clients: store.clients }), expect.room_after, at + ': room after');
  assert.equal(Math.round(M.orderOwedRaw(o, { settings: store.settings, clients: store.clients, orders: store.printLog }) * 1e6) / 1e6, expect.owed, at + ': owed');
}

for (const v of V.cases) {
  test(v.name, () => {
    const store = clone(v.book);
    if (!v.steps) { issue(store, v.op, v.expect, v.name); return; }
    v.steps.forEach((s, i) => issue(store, s.op, s.expect, v.name + ' [step ' + i + ']'));
  });
}

test('the headline: a full credit on a three-place job closes it exactly, and an old cent note\'s remainder is closable', () => {
  const at = (re) => { const c = V.cases.find((x) => re.test(x.name)); assert.ok(c, String(re)); return c.expect; };
  assert.deepEqual(at(/^KWD 1\.234, credited in full/), { ok: true, amount: 1.234, closed: true, room_after: 0, owed: 0 });
  const topUp = at(/0\.004 top-up closes it/);
  assert.equal(topUp.amount, 0.004);
  assert.equal(topUp.closed, true);
  assert.equal(topUp.owed, 0);
  assert.ok(V.cases.filter((c) => c.steps).length >= 2);
  for (const re of [/KWD shop/, /KWD customer/, /BHD/, /OMR/, /JPY/, /SAR/, /before places/]) assert.ok(V.cases.some((c) => re.test(c.name)), String(re));
});

test('amountPlaces: the job\'s currency, its customer\'s, the shop\'s; a number given outright; two otherwise', () => {
  assert.equal(R.amountPlaces({ currency: 'KWD' }), 3);
  assert.equal(R.amountPlaces({ currency: 'JPY' }, { settings: { currency: 'SAR' } }), 0);
  assert.equal(R.amountPlaces({ clientId: 'c1' }, { settings: { currency: 'SAR' }, clients: [{ id: 'c1', currency: 'BHD' }] }), 3);
  assert.equal(R.amountPlaces({}, { settings: { currency: 'OMR' } }), 3);
  assert.equal(R.amountPlaces({}, { settings: { currency: 'SAR' } }), 2);
  assert.equal(R.amountPlaces({ currency: 'KWD' }, 2), 2, 'a number of places given outright wins');
  assert.equal(R.amountPlaces({}, 7), 2, 'out of range is two');
  assert.equal(R.creditRoom({ price: 1.234, currency: 'KWD' }), 1.234);
  assert.equal(R.creditRoom({ price: 1.234 }), 1.23, 'no currency, no settings: two, as before');
});

test('seenRoomMoved: one unit moves it; a sheet that rounded to the cent is read at the cent', () => {
  assert.equal(R.seenRoomMoved(1.234, 1.234, 3), false);
  assert.equal(R.seenRoomMoved(1.234, 1.233, 3), true);
  assert.equal(R.seenRoomMoved(1.234, 1.23, 3), false, 'an older phone or Mac showed 1.23');
  assert.equal(R.seenRoomMoved(1.234, 1.22, 3), true);
  assert.equal(R.seenRoomMoved(100, 99.99, 2), true);
  assert.equal(R.seenRoomMoved(100, 100.004, 2), false, 'to the cent, as before');
  assert.equal(R.seenRoomMoved(1000, 999.6, 0), false);
});

test('every judge of a note uses the same places: main\'s numbering, the window, the Mac\'s engine', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const main = read('lib/main/invoice-numbers.js');
  assert.match(main, /const d = R\.amountPlaces\(job, \{ settings, clients \}\);/);
  assert.match(main, /R\.seenRoomMoved\(room, r\.seenRoom, d\)/);
  assert.doesNotMatch(main, /room >= 0\.01/);
  const win = read('renderer/invoicing.js');
  assert.match(win, /function creditAmountPlaces\(order\)/);
  assert.doesNotMatch(win, /creditRoom\(\w+, creditNoteDigits\(/, 'the room is never judged at the VAT\'s two places');
  assert.match(win, /Reversal\(\)\.seenRoomMoved\(roomNow, seenRoom, places\)/);
  const mac = read('mac/KhaytCore/Sources/KhaytCore/KhaytEngine.swift');
  assert.match(mac, /R\.amountPlaces\(o, \{ settings: s, clients: ARG17 \}\)/);
  assert.doesNotMatch(mac, /R\.creditRoom\(o\)\) >= 0\.01/);
});
