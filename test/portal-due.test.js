'use strict';
/**
 * The portal's `due` (payments design rev 3, B2): what the customer is asked to pay now, published
 * TOP-LEVEL beside customerEmail and never inside the public payload; held to the shared vectors
 * (test/fixtures/portal-due-vectors.json) the Mac's port reads too.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
require('../lib/tax.js');
require('../lib/currencies.js');
require('../lib/order-money.js');
require('../lib/order-payment.js');
const C = require('../lib/currencies.js');
const R = require('../lib/portal-refresh.js');
const { cleanDue } = require('../lib/cloud-client.js');
const V = require('./fixtures/portal-due-vectors.json');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const clone = (v) => JSON.parse(JSON.stringify(v));
/** A vector's job and its ctx: `today`, and the book a carried credit is read against. */
function caseOf(v) {
  const order = clone(v.order);
  const ctx = { settings: v.settings, clients: v.clients, orders: v.otherOrders ? clone(v.otherOrders).concat([order]) : [] };
  if (v.today) ctx.today = v.today;
  return { order, ctx };
}

test('the vectors are what the rule says (regenerate with scripts/write-portal-due-vectors.js)', { timeout: 60000 }, () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-portal-due-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('every due vector replays, and rides on payloadFor top-level, never in the payload', () => {
  for (const v of V.vectors) {
    const { order, ctx } = caseOf(v);
    assert.deepEqual(R.dueFor(order, ctx), v.expect, v.name);
    const built = R.payloadFor(caseOf(v).order, caseOf(v).ctx);
    assert.deepEqual(built.due === undefined ? null : built.due, v.expect, v.name + ' (payloadFor)');
    assert.ok(!/"due"|"minor"/.test(JSON.stringify(built.payload)), v.name + ': nothing of it in the public payload');
  }
});

test('the minor-unit table and toMinor replay', () => {
  assert.deepEqual(C.MINOR_DIGITS, V.minorDigits);
  for (const m of V.minor) {
    assert.equal(C.minorDigits(m.code), m.digits, m.code);
    assert.equal(C.toMinor(m.amount, m.code), m.expect, `${m.code} ${m.amount}`);
  }
});

test('the page shows what it always showed: a completed job still owing gets due, and still no balanceDue', () => {
  const v = V.vectors.find((x) => x.name.startsWith('pay on delivery: completed'));
  const built = R.payloadFor(clone(v.order), { settings: v.settings, clients: v.clients, orders: [] });
  assert.equal(built.payload.balanceDue, undefined);
  assert.deepEqual(built.due, { kind: 'balance', minor: 100000, code: 'SAR' });
  // and an order still owing shows the same figure on the page as `due` counts
  const live = V.vectors.find((x) => x.name.startsWith('an order printing'));
  const p = R.payloadFor(clone(live.order), { settings: live.settings, clients: live.clients, orders: [] });
  assert.equal(Math.round(+p.payload.balanceDue * 100), p.due.minor);
});

test('the page\'s own balanceDue is the same CASH figure: a gift card or a credit note that settled the job is not asked for again', () => {
  for (const v of V.vectors.filter((x) => !['quote', 'completed', 'delivered', 'cancelled'].includes(x.order.status))) {
    const { order, ctx } = caseOf(v);
    const p = R.payloadFor(order, ctx).payload;
    if (v.expect && v.expect.code === 'SAR' && v.expect.kind !== 'deposit') {
      assert.equal(Math.round(+p.balanceDue * 100), v.expect.minor, v.name + ': the page and due agree');
    } else if (!v.expect) {
      assert.equal(p.balanceDue, undefined, v.name + ': nothing asked on the page');
    }
  }
});

test('requestFor carries due to the auto-refresh, as payloadFor does', () => {
  const v = V.vectors.find((x) => x.name.startsWith('an order printing'));
  const order = Object.assign(clone(v.order), { cloudPublished: true, trackingToken: 'tok1' });
  const req = R.requestFor(order, { settings: Object.assign({}, v.settings, { cloud: { enabled: true, shopId: 's' } }), clients: v.clients, orders: [] });
  assert.ok(req, 'a published job owes a refresh');
  assert.deepEqual(req.due, v.expect);
  assert.equal(req.pubToken, 'tok1');
});

test('the transport sends a well-formed due and drops anything else', () => {
  assert.deepEqual(cleanDue({ kind: 'deposit', minor: 30000, code: 'SAR', extra: 1 }), { kind: 'deposit', minor: 30000, code: 'SAR' });
  assert.deepEqual(cleanDue({ kind: 'balance', minor: 1e12, code: 'SAR' }), { kind: 'balance', minor: 1e12, code: 'SAR' }, 'the cap itself is allowed');
  for (const bad of [null, undefined, 'x', { kind: 'refund', minor: 1, code: 'SAR' }, { kind: 'balance', minor: 0, code: 'SAR' },
    { kind: 'balance', minor: -5, code: 'SAR' }, { kind: 'balance', minor: 1.5, code: 'SAR' }, { kind: 'balance', minor: '100', code: 'SAR' },
    { kind: 'balance', minor: 100, code: 'sar' }, { kind: 'balance', minor: 100, code: '﷼' }, { kind: 'balance', minor: 2 ** 60, code: 'SAR' },
    { kind: 'balance', minor: 1e12 + 1, code: 'SAR' }]) {
    assert.equal(cleanDue(bad), null, JSON.stringify(bad));
  }
  const src = read('lib/cloud-client.js');
  assert.match(src, /const cleanedDue = cleanDue\(due\);\n  if \(cleanedDue\) body\.due = cleanedDue;/, 'top-level on the PUT body');
  assert.doesNotMatch(src, /payload\.due|payload\['due'\]/);
});

test('both desktop publish paths pass due through, and main hands it to the transport', () => {
  const r = read('renderer/integrations.js');
  assert.match(r, /customerEmail: req\.customerEmail, intakeId: req\.intakeId, due: req\.due,/);
  assert.equal((r.match(/orders: printLog, today: localDateStr\(\),/g) || []).length, 2, 'both pass the shop\'s day, for a quote\'s expiry');
  assert.match(r, /const \{ kind, payload, customerEmail, intakeId, due \} = buildPortalPayload\(order\);/);
  assert.match(r, /cloudPublish\(\{ url: c\.url, shopId: c\.shopId, token: c\.token, pubToken, kind, payload, customerEmail, intakeId, due \}\)/);
  assert.match(read('main.js'), /publishPortal\(url, shopId, token, pubToken, kind, payload, customerEmail, intakeId, due\)/);
});
