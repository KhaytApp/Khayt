'use strict';
/**
 * The document a customer is handed.
 *
 * `renderInvoice` was 425 lines of template string inside the renderer, so the
 * only thing that could produce an invoice was the Electron window. A wrong
 * character in it is not a crash — it is a customer's invoice with a missing
 * VAT line, found by an auditor months later.
 *
 * So the HTML it produced BEFORE the move is written down in
 * test/fixtures/invoices, for ten orders that between them reach both
 * languages and directions, a shop with and without a tax registration,
 * inclusive and exclusive tax, a discount, a rush fee, shipping, a paid stamp,
 * a bank block, a quote, the ZATCA QR, and the case where the QR could not be
 * drawn and has to say so.
 *
 * The fixtures are regenerated deliberately and never to make this pass:
 * `node scripts/invoice-fixtures.mjs --write`, with the diff read.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { render } = require('./helpers/invoice-harness.js');
const { CASES } = require('./helpers/invoice-cases.js');

const DIR = path.join(__dirname, 'fixtures', 'invoices');

test('the document is the same document, byte for byte', () => {
  for (const { name, order, opts, money } of CASES) {
    const expected = fs.readFileSync(path.join(DIR, `${name}.html`), 'utf8');
    const actual = render(order, opts, money);
    assert.equal(actual, expected,
      `the ${name} invoice changed. If that was deliberate, read the diff and `
      + `regenerate with: node scripts/invoice-fixtures.mjs --write`);
  }
});

test('every case is covered by a fixture, and every fixture by a case', () => {
  // A fixture with no case is dead weight; a case with no fixture silently
  // asserts nothing, which is the failure this whole file is about.
  const onDisk = fs.readdirSync(DIR).filter((f) => f.endsWith('.html'))
    .map((f) => f.replace(/\.html$/, '')).sort();
  assert.deepEqual(onDisk, CASES.map((c) => c.name).sort());
});

/* ── Who the invoice is addressed to ──────────────────────────────────────────
   It used to be the JOB. `order.project` is the free-text field the order
   editor labels "Description" and the print log labels "Project / Client", and
   the bill-to read it — so an invoice for a job linked to a customer printed

       BILLED TO: Turbine bracket
                  +966 50 123 4567

   which is that customer's phone under somebody else's name, on a tax document.
   The fallback chain below is arranged so every invoice that was already right
   stays byte-for-byte identical: nine of the ten fixtures did not move. */

const { SHOP, ORDER } = require('./helpers/invoice-cases.js');

/** The text inside the bill-to block, and the meta rows beside the number. */
function addressee(html) {
  const block = html.match(/<div class="bill-to">[\s\S]*?<\/div>\s*<\/div>/);
  const name = (block ? block[0] : '').match(/<div class="name">([^<]*)</);
  // Up to the closing </div>, and then the tags out: the contact line holds a
  // `<bdi>` per datum now, so reading to the first `<` returned nothing at all.
  const subBlock = (block ? block[0] : '').match(/<div class="name-sub">([\s\S]*?)<\/div>/);
  const sub = subBlock ? [subBlock[0], subBlock[1].replace(/<[^>]*>/g, '')] : null;
  const meta = [...html.matchAll(/<span class="k">([^<]*)<\/span>\s*<span class="v">([^<]*)</g)]
    .map((m) => [m[1], m[2]]);
  return { name: name ? name[1] : '', sub: sub ? sub[1] : '', meta };
}

const ACME = { id: 'C1', name: 'Acme Prototyping',
               phone: '+966 50 123 4567', email: 'shop@acme.example' };

test('a job billed to a customer is addressed to the CUSTOMER', () => {
  const out = addressee(render(Object.assign({}, ORDER, { clientId: 'C1' }),
                               { settings: SHOP, clients: [ACME] }));
  assert.equal(out.name, 'Acme Prototyping');
  assert.match(out.sub, /\+966 50 123 4567/, 'and their own contact line under it');
});

/**
 * A phone number is not a sentence, and Arabic does not reverse it.
 *
 * `+966 50 123 4567` has no strongly-directional character in it — digits,
 * spaces and a plus sign are all neutral — so inside the `dir="rtl"` invoice
 * the bidi algorithm laid its runs out right to left and the document printed
 *
 *     0000 000 50 966+
 *
 * on the customer's copy. Same for the email, the CR and the VAT number. The
 * fix is `<bdi>`, which is the element for exactly this, and the assertion is
 * on the markup rather than on the pixels because the reordering happens in
 * the renderer where a string test cannot see it.
 */
test('Latin contact details are isolated from the direction around them', () => {
  const arabic = Object.assign({}, SHOP, {
    contentLangs: ['ar', 'en'], phone: '+966 50 000 0000',
    email: 'hello@tuwaiq.example', vat: '300000000000003',
  });
  const html = render(Object.assign({}, ORDER, { clientId: 'C1' }),
                      { settings: arabic, language: 'ar', clients: [ACME] });

  assert.match(html, /dir="rtl"/, 'the document really is the right-to-left one');
  for (const datum of ['+966 50 000 0000', 'hello@tuwaiq.example',
                       'VAT 300000000000003', '+966 50 123 4567',
                       'shop@acme.example']) {
    assert.ok(html.includes(`<bdi>${datum}</bdi>`),
              `${datum} reaches the page unisolated, so Arabic will reorder it`);
  }
});

test("and the job's name is kept, beside the invoice number", () => {
  // Dropping it would take the one line saying WHAT was made off a document
  // whose line items are individual parts.
  const out = addressee(render(Object.assign({}, ORDER, { clientId: 'C1' }),
                               { settings: SHOP, clients: [ACME] }));
  assert.deepEqual(out.meta.find((m) => m[0] === 'Project'), ['Project', 'Bracket set']);
});

test('a job with no customer is addressed exactly as it always was', () => {
  const out = addressee(render(ORDER, { settings: SHOP }));
  assert.equal(out.name, 'Bracket set', 'the dual-purpose field is what a shop typed');
  assert.equal(out.meta.find((m) => m[0] === 'Project'), undefined,
               'and it is not said twice');
});

test('a job with neither is a walk-in, and says so', () => {
  const out = addressee(render(Object.assign({}, ORDER, { project: '' }), { settings: SHOP }));
  // `inv.walk_in` and `doc.no_specific_client`, spelled out: the harness's `t`
  // returns Khayt's own English, and these are what a customer would read.
  assert.equal(out.name, 'Walk-in customer');
  assert.equal(out.sub, 'No specific client');
});

test('a linked customer with no name falls back rather than printing nothing', () => {
  const nameless = { id: 'C1', phone: '+966 50 123 4567' };
  const out = addressee(render(Object.assign({}, ORDER, { clientId: 'C1' }),
                               { settings: SHOP, clients: [nameless] }));
  assert.equal(out.name, 'Bracket set');
  assert.equal(out.meta.find((m) => m[0] === 'Project'), undefined);
});

test('a customer whose name IS the job name is not printed twice', () => {
  const same = { id: 'C1', name: 'Bracket set' };
  const out = addressee(render(Object.assign({}, ORDER, { clientId: 'C1' }),
                               { settings: SHOP, clients: [same] }));
  assert.equal(out.name, 'Bracket set');
  assert.equal(out.meta.find((m) => m[0] === 'Project'), undefined);
});

/**
 * The same rule as `localName` in the renderer, and it matters here more than
 * anywhere: this is the document the customer keeps. A shop writing Arabic
 * billed in the stale English name left over from setup, on paper.
 */
test("the customer's name is read in the language the shop writes", () => {
  const bilingual = { id: 'C1', nameEn: 'Acme Prototyping', nameAr: 'أكمي للنماذج' };
  const arabicShop = Object.assign({}, SHOP, { contentLanguages: ['ar', 'en'] });

  const ar = addressee(render(Object.assign({}, ORDER, { clientId: 'C1' }),
                              { settings: arabicShop, clients: [bilingual], language: 'ar' }));
  assert.equal(ar.name, 'أكمي للنماذج');

  const en = addressee(render(Object.assign({}, ORDER, { clientId: 'C1' }),
                              { settings: Object.assign({}, SHOP, { contentLanguages: ['en', 'ar'] }),
                                clients: [bilingual], language: 'en' }));
  assert.equal(en.name, 'Acme Prototyping');
});

/* ── What the document must never stop saying ─────────────────────────────────
   The fixtures prove nothing CHANGED. These prove the right things are there
   in the first place, so a regenerated fixture cannot quietly bless a document
   that has lost its tax line. */

const html = (name) => {
  const c = CASES.find((x) => x.name === name);
  return render(c.order, c.opts, c.money);
};

test('a tax invoice names the tax, the registration and the total', () => {
  const doc = html('plain-en');
  assert.match(doc, /300000000000003/, 'the seller VAT number');
  assert.match(doc, /1,150\.00/, 'the total, grouped as paper money is (item A)');
  assert.match(doc, /150\.00/, 'the tax');
  assert.match(doc, /INV-2026-0021/, 'the invoice number');
});

test('a shop with no tax registration does not print a tax line', () => {
  const doc = html('no-tax-registration');
  assert.doesNotMatch(doc, /300000000000003/,
    'an unregistered shop must not show a registration number');
});

test('a refused ZATCA QR says what is missing rather than leaving a gap', () => {
  const doc = html('zatca-qr-refused');
  assert.match(doc, /VAT registration number/,
    'a code that will not scan is better than one that scans and is invalid — '
    + 'but the document must say which');
  assert.doesNotMatch(doc, /id="zatca-qr"/, 'and must not draw one anyway');
});

test('a paid invoice is stamped paid, and an unpaid one is not', () => {
  assert.notEqual(html('paid-with-bank'), html('plain-en'));
  // Printed in four-character groups, the way an IBAN is read aloud and typed
  // into a banking app — not as the unbroken string it is stored as.
  assert.match(html('paid-with-bank'), /SA03 8000 0000 6080 1016 7519/,
    'the bank details for a transfer, grouped so they can be typed');
});

test('an Arabic document reads right to left', () => {
  assert.match(html('plain-ar'), /dir="rtl"/);
  assert.match(html('plain-en'), /dir="ltr"/);
});

test('a job with no parts still produces a document', () => {
  // A quote for work not yet broken down is a real thing to hand somebody.
  const doc = html('no-parts');
  assert.ok(doc.length > 500);
  assert.match(doc, /INV-2026-0021/);
});

test('print time is written the way a person reads it, not the way a slicer reports it', () => {
  // ── WHY THIS CASE DID NOT EXIST ──────────────────────────────────────────
  //
  // Every fixture carried a round print time, so the sixteen tests above all
  // passed against a document that said "PETG-CF · 8.745 hrs · 559 g" — the
  // grams rounded, the hours beside them not. The case the fixtures could not
  // reach was never drawn, so nobody saw it. This reaches it.
  const c = CASES.find((x) => x.name === 'plain-en');
  const order = Object.assign({}, c.order, {
    parts: [{ name: 'Turbine bracket', material: 'PETG-CF', printTime: 8.745,
              printWeight: 559.4, baseCost: 100, qty: 1 }],
  });
  const doc = render(order, c.opts, c.money);

  assert.match(doc, /8\.7 hrs/, 'one decimal — a shop knows a print time to about six minutes');
  assert.doesNotMatch(doc, /8\.745/,
    'three decimals claim a precision nothing in the shop measured, on a '
    + 'document a customer keeps');
  // Its neighbour, unchanged: the point is that the two now agree.
  assert.match(doc, /559 g/, 'the grams were always rounded');
});

test('a whole number of hours does not grow a decimal point', () => {
  const c = CASES.find((x) => x.name === 'plain-en');
  const order = Object.assign({}, c.order, {
    parts: [{ name: 'Turbine bracket', material: 'PLA', printTime: 6,
              printWeight: 120, baseCost: 100, qty: 1 }],
  });
  const doc = render(order, c.opts, c.money);
  assert.match(doc, /6 hrs/, '"6 hrs" is what a person writes');
  assert.doesNotMatch(doc, /6\.0 hrs/, '"6.0 hrs" is what a spreadsheet writes');
});

/* ── A part the customer agreed a price for ───────────────────────────────────
   The pool of the price was shared among the parts by cost, so an agreed
   bracket at 50 would have printed at whatever its cost share came to — the
   one line on the document the customer can check against what they were told,
   wrong. The agreed part prints its agreed figure; the rest share the rest. */
test('an agreed part is billed at its agreed figure and the others share what is left', () => {
  const agreed = CASES.find((c) => c.name === 'agreed-part');
  const html = render(agreed.order, agreed.opts, agreed.money);
  const amounts = [...html.matchAll(/class="amount">([0-9.]+) /g)].map((m) => m[1]);
  assert.deepEqual(amounts.slice(0, 2), ['100.00', '32.50'], '2 × 50 agreed, and 132.50 − 100 for the lid');
  // No agreed part: every other fixture is byte-identical, which the first test
  // proves; here the two sums are shown to be the old ones.
  const plain = CASES.find((c) => c.name === 'plain-en');
  const before = [...render(plain.order, plain.opts).matchAll(/class="amount">([0-9.]+) /g)].map((m) => m[1]);
  // The fixture's parts carry no baseCost, so the pool is split equally — as it always was.
  assert.deepEqual(before.slice(0, 2), ['575.00', '575.00']);
});

// ── THE RULE MUST NOT REACH FOR A GLOBAL ───────────────────────────────────
//
// Every ingredient this document needs is named in its context — except one.
// `getClientTier` was called as a free variable, so it found the renderer's
// global in Electron and threw `ReferenceError` everywhere else. The native
// Mac app could not build an invoice AT ALL for a job with a customer once
// loyalty was switched on; the sheet read "This job's invoice could not be
// built".
//
// Nothing caught it because no invoice test has ever enabled loyalty, and the
// branch is behind `order.clientId && settings.loyaltyEnabled`. These call the
// rule directly, in plain Node, where no renderer global exists — which is the
// cheapest place this could ever have been found.

const DOC = require('../lib/invoice-document.js');
const { CURRENCIES: CURR } = require('../lib/currencies.js');
// The document reads its sibling rules off the global the way both apps load
// them — the Mac bundles every module and the renderer loads every script, so
// requiring them here is what "no renderer in sight" actually means: the
// shared rules, and nothing of the window.
require('../lib/invoice-language.js');

function bareContext(extra = {}) {
  return Object.assign({
    qrSvg: '', qrProblem: null, payQrSvg: '', total: '100.00',
    vatAmount: '0.00', subtotal: '100.00', vatRate: 0,
    settings: { loyaltyEnabled: true, currency: 'SAR' },
    CURRENCIES: CURR,
    clients: [{ id: 'c1', name: 'Najd Architects' }],
    i18n: { current: 'en' },
  }, extra);
}

const TIER_ORDER = { id: 'ORD-1', clientId: 'c1', project: 'Turbine bracket', price: 100, date: '2026-01-01T00:00:00.000Z' };

test('the document builds with loyalty on and no renderer in sight', () => {
  // Before the fix this threw ReferenceError: getClientTier is not defined.
  const out = DOC.invoiceHtml(TIER_ORDER, bareContext());
  assert.ok(out && typeof out.html === 'string' && out.html.length > 0);
});

test('a tier that is handed over is printed, and one that is not is not', () => {
  const withTier = DOC.invoiceHtml(TIER_ORDER, bareContext({ clientTier: { name: 'Gold' } }));
  assert.match(withTier.html, /Gold/, 'the tier badge is missing');

  const without = DOC.invoiceHtml(TIER_ORDER, bareContext());
  assert.doesNotMatch(without.html, /Gold/);
});

test('a tier record with no name prints nothing rather than an empty badge', () => {
  // The host looks this up; a half-filled record is its problem to have, and
  // an empty orange chip on a customer's invoice is the wrong way to say so.
  const out = DOC.invoiceHtml(TIER_ORDER, bareContext({ clientTier: { minOrders: 3 } }));
  assert.doesNotMatch(out.html, /background:#D88A3D/);
});

test('loyalty off means no badge, whatever the host passes', () => {
  const out = DOC.invoiceHtml(TIER_ORDER, bareContext({
    settings: { loyaltyEnabled: false }, clientTier: { name: 'Gold' } }));
  assert.doesNotMatch(out.html, /Gold/);
});

/* ── The shop's logo is a settings string, and it goes into an attribute ─────
   `safeBizLogo` checks only that the value STARTS with `data:image/`, so
   `data:image/png" onerror="…` passed it and closed the `src` attribute — a
   script on a document a customer opens. The document escapes it itself now,
   rather than trusting the host's `escapeHtml`, which defaults to the identity. */
test('a logo cannot close its own attribute', () => {
  const { context } = require('./helpers/invoice-harness.js');
  const evil = 'data:image/png;base64,AAAA" onerror="alert(1)';
  const { ctx, area } = context({ settings: SHOP });
  ctx.safeBizLogo = () => evil;
  ctx.renderInvoice(ORDER, { qrSvg: '', qrProblem: null, payQrSvg: '', total: '1', vatAmount: '0',
                             subtotal: '1', subtotalShown: '1', vatRate: 15, shipping: 0 });
  const html = area.innerHTML;
  assert.ok(!html.includes('" onerror="'), 'the logo broke out of its attribute');
  assert.ok(html.includes('src="data:image/png;base64,AAAA&quot; onerror=&quot;alert(1)"'));

  // A real logo comes out byte for byte.
  const good = 'data:image/png;base64,iVBORw0KGgo+/=';
  const again = context({ settings: SHOP });
  again.ctx.safeBizLogo = () => good;
  again.ctx.renderInvoice(ORDER, { qrSvg: '', qrProblem: null, payQrSvg: '', total: '1', vatAmount: '0',
                                   subtotal: '1', subtotalShown: '1', vatRate: 15, shipping: 0 });
  assert.ok(again.area.innerHTML.includes(`src="${good}"`));
});

test('a shop that adds tax on top prints it as added, not "(incl.)"', () => {
  assert.match(html('exclusive-tax'), /VAT \(8\.875%\)<\/span>/);
  assert.doesNotMatch(html('exclusive-tax'), /\(incl\.\)/);
  assert.match(html('plain-en'), /VAT \(15%\) \(incl\.\)/, 'an inclusive shop still says included');
});

test('on a discounted job the rows add up to the Subtotal, before the Discount row', () => {
  const doc = html('discount-rush-shipping');
  const rows = [...doc.matchAll(/<td class="amount">([\d.,]+) /g)].map((m) => +m[1].replace(/,/g, ''));
  const shown = [...doc.matchAll(/class="v">([−\d.,]+) /g)].map((m) => m[1]);
  // Subtotal, Discount, Rush, Shipping, VAT.
  assert.equal(shown[0], '1,162.50');
  assert.equal(shown[1], '−162.50');
  assert.ok(Math.abs(rows.reduce((s, n) => s + n, 0) - 1162.5) < 0.005, `rows ${rows}`);
  // The total is the price, unchanged.
  assert.match(doc, /1,150\.00<span class="unit">/);
  // And the rule agrees with the Subtotal the case prints.
  const { invoiceSummary } = require('../lib/invoice-document.js');
  require('../lib/tax.js');
  const order = { price: 1150, discountPct: 12.5, priceBeforeDiscount: 1300, rushFeeAmount: 90, shippingCost: 60 };
  assert.equal(invoiceSummary(order, globalThis.KhaytTax.profileFromSettings({ enableVat: true, vatRate: 15 })).itemsSubtotal, 1162.5);
});

/* PAYMENT TERMS (lib/payment-terms.js). A customer on net 30 is handed an
   invoice that says so and names the day it falls due — counted from the date
   printed above it. Due on receipt prints nothing, so every existing document
   is unchanged (the fixtures above prove that), and a quote prints nothing. */
test('a customer on terms gets "Payment terms" and "Due date" under the date', () => {
  const net30 = Object.assign({}, ACME, { paymentTermsDays: 30 });
  const { meta } = addressee(render(Object.assign({}, ORDER, { clientId: 'C1' }),
                                    { settings: SHOP, clients: [net30] }));
  const at = meta.findIndex((m) => m[0] === 'Payment terms');
  assert.ok(at > 0, 'the terms row is printed');
  assert.equal(meta[at][1], 'Net 30');
  assert.equal(meta[at + 1][0], 'Due date');
  // 2026-09-04 + 30 days = 4 October 2026, in whatever format the date prints.
  const printedDate = meta[meta.findIndex((m) => m[0] === 'Date')][1];
  assert.notEqual(meta[at + 1][1], printedDate);
  assert.match(meta[at + 1][1], /2026/);
  assert.match(meta[at + 1][1], /Oct|10/);
});

test('due on receipt, and a quote, print no terms at all', () => {
  const none = addressee(render(Object.assign({}, ORDER, { clientId: 'C1' }),
                                { settings: SHOP, clients: [ACME] }));
  assert.ok(!none.meta.some((m) => m[0] === 'Payment terms'));
  const net30 = Object.assign({}, ACME, { paymentTermsDays: 30 });
  const quote = addressee(render(Object.assign({}, ORDER, { clientId: 'C1', status: 'quote', id: 'QUO-1' }),
                                 { settings: SHOP, clients: [net30] }));
  assert.ok(!quote.meta.some((m) => m[0] === 'Payment terms'));
});

/* ── A proforma ────────────────────────────────────────────────────────────────
   The job's paper as a request for payment before it is invoiced. Not a tax
   invoice: no ZATCA QR, and the job's id under "No." rather than an invoice
   number, so printing one can never look like the invoice was issued. */

test('a proforma is titled and watermarked as one, with no QR and no invoice number', () => {
  const zatca = Object.assign({}, SHOP, { enableZatca: true });
  const numbered = Object.assign({}, ORDER, { id: 'JOB-77', invoiceNumber: 'INV-2026-0042', invoiceNum: 'INV-2026-0042' });
  const invoice = render(numbered, { settings: zatca });
  const proforma = render(numbered, { settings: zatca }, { proforma: true });
  assert.match(invoice, /id="zatca-qr"/, 'the invoice carries the QR');
  assert.doesNotMatch(proforma, /id="zatca-qr"|class="qr-box"/, 'the proforma does not');
  assert.match(proforma, /class="proforma-watermark"/);
  assert.doesNotMatch(invoice, /proforma-watermark/);
  const no = (html) => addressee(html).meta.find(([k]) => /No/i.test(k));
  assert.equal(no(proforma)[1], 'JOB-77', 'the job, not the invoice number');
  assert.doesNotMatch(proforma, /INV-2026-0042/);
  assert.match(proforma, /<div class="title">[^<]*PROFORMA[^<]*<\/div>/i);
});

test('without the flag the document is unchanged (the fixtures hold)', () => {
  assert.equal(render(ORDER, { settings: SHOP }, { proforma: false }), render(ORDER, { settings: SHOP }));
});

/* ── The stamp: VOID > CREDITED > PAID ────────────────────────────────────────
   A voided or fully credited invoice printed exactly like a live one, so the
   customer was handed a request for money nobody was owed. Turki, Nov 7:
   "should be stamped as void". */

const { invoiceStampOf } = require('../lib/invoice-document.js');

test('a void beats a credit, which beats paid', () => {
  assert.equal(invoiceStampOf({ voidedAt: '2026-11-02', creditedAt: '2026-11-03' }, true).kind, 'void');
  assert.equal(invoiceStampOf({ creditedAt: '2026-11-03' }, true).kind, 'credited');
  assert.equal(invoiceStampOf({}, true).kind, 'paid');
  assert.equal(invoiceStampOf({}, false), null);
  assert.equal(invoiceStampOf({ voidedAt: '  ' }, false), null, 'a blank stamp is no stamp');
});

test('the reversal rule\'s own placeholder reason is not printed', () => {
  assert.equal(invoiceStampOf({ voidedAt: '2026-11-02', voidedReason: 'Voided' }, false).reason, null);
  assert.equal(invoiceStampOf({ voidedAt: '2026-11-02', voidedReason: ' Wrong job ' }, false).reason, 'Wrong job');
});

test('a voided invoice says so at the head of the page and across it', () => {
  const html = render(Object.assign({}, ORDER, { voidedAt: '2026-11-02T09:00:00.000Z',
    voidedReason: '<b>dup</b>', paidAmount: 1150, paymentStatus: 'paid' }), { settings: SHOP });
  assert.match(html, /class="inv-reversal void"/);
  assert.match(html, /class="inv-reversal-mark void"/);
  assert.match(html, /data-stamp="void"/);
  assert.doesNotMatch(html, /class="inv-stamp paid"/, 'one stamp only');
  assert.doesNotMatch(html, /<b>dup<\/b>/, 'a typed reason is text, never markup');
});

test('a credited invoice carries CREDITED and no reason line', () => {
  const html = render(Object.assign({}, ORDER, { creditedAt: '2026-11-03T09:00:00.000Z' }), { settings: SHOP });
  assert.match(html, /data-stamp="credited"/);
  assert.match(html, /class="inv-reversal credited"/);
  assert.doesNotMatch(html, /inv-reversal-reason/);
});

test('the stamp look is in all three copies of invoice.css', () => {
  const root = path.join(__dirname, '..');
  const copies = ['renderer/invoice.css', 'ios/KhaytCompanion/Resources/invoice.css',
    'mac/KhaytCore/Sources/KhaytApp/Resources/invoice.css']
    .map((f) => fs.readFileSync(path.join(root, f), 'utf8'));
  for (const css of copies) {
    for (const rule of ['.inv .inv-stamp', '.inv .inv-stamp.paid', '.inv .inv-reversal', '.inv .inv-reversal-mark']) {
      assert.ok(css.includes(rule), `${rule} is missing from a copy of invoice.css`);
    }
  }
});

test('every language names the stamps', () => {
  for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', `${lang}.js`), 'utf8');
    for (const key of ['doc.void_stamp', 'doc.void_line', 'doc.void_reason', 'doc.credited_stamp', 'doc.credited_line']) {
      assert.ok(src.includes(`"${key}"`), `${lang} lacks ${key}`);
    }
  }
});

// ── feature review, Dec 3 (+ #2930 read): what the invoice is called, and the buyer's numbers ──

const D = require('../lib/invoice-document');
const titleOf = (html) => { const m = html.match(/<div class="title">([^<]*)</); return m ? m[1] : ''; };
const titleArOf = (html) => { const m = html.match(/<div class="title-ar[^"]*">([^<]*)</); return m ? m[1] : ''; };
const B2B = { id: 'C2', name: 'Acme Trading', phone: '+966 50 111 2222', cr: '1010123456', vat: '300000000000003' };
const ZATCA = Object.assign({}, SHOP, { enableZatca: true });
const billTo = (html) => html.match(/<div class="bill-to">[\s\S]*?<\/div>\s*<\/div>/)[0];

test('the title is the type the ZATCA XML reports: simplified today, whoever the buyer is', () => {
  // renderer/invoicing.js writes InvoiceTypeCode 0200000 (simplified) for every invoice; the
  // title must never say "Tax invoice" on one reported as simplified.
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'invoicing.js'), 'utf8');
  assert.match(src, /0200000/, 'the XML still reports simplified');
  assert.doesNotMatch(src, /0100000/, 'if the XML ever reports standard, this test and the title rule change together');
  assert.equal(titleOf(render(Object.assign({}, ORDER, { clientId: 'C2' }), { settings: ZATCA, clients: [B2B] })), 'Simplified tax invoice', 'a buyer with a VAT number too');
  assert.equal(titleOf(render(Object.assign({}, ORDER), { settings: ZATCA, clients: [] })), 'Simplified tax invoice');
  assert.equal(titleOf(render(Object.assign({}, ORDER, { clientId: 'C2', invoiceType: 'standard' }), { settings: ZATCA, clients: [B2B] })), 'Tax invoice', 'only a job issued as standard (Phase 2)');
  assert.equal(D.invoiceTitleKeyOf({}, ZATCA), 'doc.simplified_tax_invoice');
});

test('a shop without ZATCA still prints "Invoice"', () => {
  assert.equal(titleOf(render(Object.assign({}, ORDER, { clientId: 'C2' }), { settings: SHOP, clients: [B2B] })), 'Invoice');
});

test('Arabic and bilingual: the second title is the Arabic simplified tax invoice', () => {
  const html = render(Object.assign({}, ORDER), { settings: ZATCA, clients: [] });
  assert.equal(titleArOf(html), 'فاتورة ضريبية مبسطة');
});

test('the buyer\'s CR and VAT number print under their name, isolated for Arabic', () => {
  const block = billTo(render(Object.assign({}, ORDER, { clientId: 'C2' }), { settings: SHOP, clients: [B2B] }));
  assert.match(block, /<bdi>CR 1010123456<\/bdi>/);
  assert.match(block, /<bdi>VAT 300000000000003<\/bdi>/);
  const none = billTo(render(Object.assign({}, ORDER, { clientId: 'C1' }), { settings: SHOP, clients: [ACME] }));
  assert.doesNotMatch(none, /CR |VAT /, 'nothing printed for a customer without them');
});

test('a reprint after the customer\'s record changes prints what was issued (the stamp)', () => {
  const order = Object.assign({}, ORDER, { clientId: 'C2' });
  D.stampInvoiceParty(order, B2B, ZATCA);
  assert.deepEqual(order.invoiceBuyer, { cr: '1010123456', vat: '300000000000003' });
  assert.equal(order.invoiceType, 'simplified');
  const edited = Object.assign({}, B2B, { vat: '311111111111113', cr: '' });
  const block = billTo(render(order, { settings: ZATCA, clients: [edited] }));
  assert.match(block, /VAT 300000000000003/, 'the VAT number it was issued with');
  assert.doesNotMatch(block, /311111111111113/);
  D.stampInvoiceParty(order, edited, ZATCA);
  assert.equal(order.invoiceBuyer.vat, '300000000000003', 'a stamped invoice is never re-stamped');
  // An invoice issued before the stamp existed reads the record, as it always did.
  assert.match(billTo(render(Object.assign({}, ORDER, { clientId: 'C2' }), { settings: SHOP, clients: [edited] })), /VAT 311111111111113/);
});

test('under ZATCA a malformed VAT number is never printed (15 digits, 3…3)', () => {
  assert.equal(D.isValidSaudiVat('300000000000003'), true);
  for (const bad of ['30000000000003', '3000000000000033', '100000000000003', '300000000000001', '3000000000O0003', '']) assert.equal(D.isValidSaudiVat(bad), false, bad);
  const bad = Object.assign({}, B2B, { vat: '12345' });
  assert.doesNotMatch(billTo(render(Object.assign({}, ORDER, { clientId: 'C2' }), { settings: ZATCA, clients: [bad] })), /VAT 12345/);
  assert.match(billTo(render(Object.assign({}, ORDER, { clientId: 'C2' }), { settings: SHOP, clients: [bad] })), /VAT 12345/, 'elsewhere it prints as entered');
  assert.deepEqual(D.buyerPartyOf(bad, ZATCA), { cr: '1010123456', vat: '' });
});

test('a ZATCA credit note mirrors the invoice it reverses: a simplified tax credit note', () => {
  const R = require('../lib/invoice-reversal');
  const t = (k) => ({ 'doc.credit_note': 'Credit Note', 'doc.simplified_tax_credit_note': 'Simplified tax credit note', 'doc.tax_credit_note': 'Tax credit note' }[k] || k);
  const note = { id: 'n1', amount: 10, issuedAt: '2026-12-03T00:00:00.000Z' };
  const zatca = R.creditNoteHtml({ id: 'J', project: 'P' }, note, { t, settings: { enableZatca: true } }).html;
  assert.match(zatca, /<div class="title"[^>]*>Simplified tax credit note</);
  const plain = R.creditNoteHtml({ id: 'J', project: 'P' }, note, { t, settings: {} }).html;
  assert.match(plain, /<div class="title"[^>]*>Credit Note</);
});

test('the titles and the VAT message exist in all nine languages', () => {
  for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    require(`../renderer/locales/${lang}.js`);
    const L = globalThis.KhaytLocales[lang];
    for (const k of ['doc.tax_invoice', 'doc.simplified_tax_invoice', 'doc.tax_credit_note', 'doc.simplified_tax_credit_note', 'ce.vat_not_saudi']) {
      assert.ok(typeof L[k] === 'string' && L[k].trim(), `${lang} ${k}`);
    }
  }
  assert.equal(globalThis.KhaytLocales.ar['doc.simplified_tax_credit_note'], 'إشعار دائن ضريبي مبسط');
});

// ── #2930 second read: every way a number is given stamps, the Mac included; a GCC number saves ──

const ON = require('../lib/order-new');

test('ensureInvoiceNumber stamps the buyer and the kind when it gives a number (with the book\'s customers)', () => {
  const order = { id: 'QUO-2026-0001', status: 'completed', clientId: 'C2', quoteAcceptedAt: '2026-12-01' };
  const settings = Object.assign({}, ZATCA, { invNumNext: 3, invNumYear: 2026 });
  const n = ON.ensureInvoiceNumber(order, settings, 2026, [], [B2B]);
  assert.ok(n);
  assert.deepEqual(order.invoiceBuyer, { cr: '1010123456', vat: '300000000000003' });
  assert.equal(order.invoiceType, 'simplified');
  const bare = { id: 'QUO-2026-0002', status: 'completed', clientId: 'C2', quoteAcceptedAt: '2026-12-01' };
  ON.ensureInvoiceNumber(bare, Object.assign({}, settings), 2026, []);
  assert.equal(bare.invoiceBuyer, undefined, 'without the customers: the buyer is read from the record as before');
  assert.equal(bare.invoiceType, 'simplified', 'the kind is stamped all the same');
});

test('the New Order path stamps: a new invoice carries the buyer as issued; a quote does not', () => {
  for (const f of ['pricing', 'calculator-cost', 'working-week']) require(`../lib/${f}`);
  const settings = Object.assign({}, ZATCA, { invNumNext: 1, invNumYear: 2026 });
  const input = { project: 'Brackets', clientId: 'C2', parts: [{ name: 'A', printTime: 1, weightG: 10, qty: 1 }] };
  const made = ON.newOrder(input, { settings, orders: [], clients: [B2B], now: new Date('2026-12-03T10:00:00') });
  assert.ok(made.invoiceNum);
  assert.deepEqual(made.invoiceBuyer, { cr: '1010123456', vat: '300000000000003' });
  assert.equal(made.invoiceType, 'simplified');
  const quote = ON.newOrder(Object.assign({}, input, { asQuote: true }), { settings, orders: [], clients: [B2B], now: new Date('2026-12-03T10:00:00') });
  assert.equal(quote.invoiceBuyer, undefined, 'a quote is not an invoice: nothing stamped');
});

test('a recurring order is stamped when it is made', () => {
  require('../lib/record-duplicate');
  const R = require('../lib/recurring-orders');
  const template = { id: 'T1', project: 'Monthly', clientId: 'C2', status: 'completed', parts: [], price: 50 };
  const client = Object.assign({}, B2B, { recurring: { enabled: true, interval: 'monthly', nextDue: '2026-12-01', templateOrderId: 'T1' } });
  const orders = [template];
  const out = R.run([client], orders, { settings: Object.assign({}, ZATCA, { invNumNext: 9, invNumYear: 2026 }), now: new Date('2026-12-03T10:00:00'), tokens: ['tok1', 'tok2'], uid: (p) => p + '1' });
  const made = (out.created || [])[0];
  assert.ok(made, 'a job is made: ' + JSON.stringify(Object.keys(out)));
  assert.deepEqual(made.invoiceBuyer, { cr: '1010123456', vat: '300000000000003' });
  assert.equal(made.invoiceType, 'simplified');
});

test('a GCC VAT number (a UAE TRN) is kept and the customer saved, with a warning; it never prints on a ZATCA invoice', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'clients.js'), 'utf8');
  const at = src.indexOf("KhaytInvoiceDocument.isValidSaudiVat(vatTyped)");
  assert.ok(at > 0);
  const block = src.slice(at, src.indexOf('}', at) + 1);
  assert.match(block, /toast\(t\('ce\.vat_not_saudi'\), 'warning'/, 'a warning');
  assert.doesNotMatch(block, /return false/, 'not a refusal: the customer is saved');
  const uae = Object.assign({}, B2B, { vat: '100123456789003' });
  assert.equal(D.isValidSaudiVat(uae.vat), false);
  assert.equal(D.buyerPartyOf(uae, ZATCA).vat, '', 'kept on the record, not printed under ZATCA');
  assert.equal(D.buyerPartyOf(uae, SHOP).vat, '100123456789003', 'printed elsewhere');
});

test('no customers, an empty list or a customer not found stamps the kind only, never an empty buyer (#2930 third read)', () => {
  const S = () => Object.assign({}, ZATCA, { invNumNext: 5, invNumYear: 2026 });
  for (const clients of [undefined, [], [{ id: 'someone-else', vat: '300000000000003' }]]) {
    const order = { id: 'QUO-2026-0005', status: 'completed', clientId: 'C2', quoteAcceptedAt: '2026-12-01' };
    assert.ok(ON.ensureInvoiceNumber(order, S(), 2026, [], clients));
    assert.equal(order.invoiceBuyer, undefined, JSON.stringify(clients));
    assert.equal(order.invoiceType, 'simplified');
  }
});

test('one way of writing an amount, and no drawing code as text', () => {
  const html = (name) => { const c = CASES.find((x) => x.name === name); return render(c.order, c.opts, c.money); };
  const usd = html('dollars-ar');
  assert.equal((usd.match(/\$/g) || []).length, (usd.match(/<bdi dir="ltr">[−\d.,]+<\/bdi>\u00a0<bdi class="cur">\$<\/bdi>/g) || []).length, 'every $ is written the one way');
  assert.ok(usd.includes('<bdi dir="ltr">−'), 'the minus goes with its figure');
  const foreign = html('foreign-currency');
  assert.ok(!foreign.includes('&lt;svg'), 'the riyal sign is drawn');
  assert.match(foreign, /131\.25<span class="unit"><svg class="riyal"/);
  // It is the price at the job's rate: the total, or the total before a tax that is added on top.
  assert.ok(foreign.includes('>Total in SAR<'));
  const c = CASES.find((x) => x.name === 'foreign-currency');
  const onTop = render(c.order, { settings: Object.assign({}, SHOP, { tax: { name: 'VAT', mode: 'exclusive', rates: [{ id: 'v', label: 'VAT', percent: 15 }] } }) }, c.money);
  assert.ok(onTop.includes('>Total before tax in SAR<') && !onTop.includes('>Total in SAR<'));
  assert.match(onTop, /131\.25<span class="unit"><svg class="riyal"/, 'the figure is the same');
  for (const n of ['plain-en', 'plain-ar']) assert.ok(!html(n).includes('class="cur"'), 'the riyal is written as before');
  const riyalAr = render(CASES.find((x) => x.name === 'discount-rush-shipping').order, { settings: Object.assign({}, SHOP, { contentLangs: ['ar', 'en'] }), language: 'ar' });
  assert.match(riyalAr, /<bdi dir="ltr">−162\.50<\/bdi> <svg class="riyal"/, 'in Arabic the minus stands before its figure');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'invoice.css'), 'utf8'), /\.row \.v \.unit \{ margin-inline-start: 4px; \}/, 'a space before the riyal on Total and Paid');
});

test('invoice.css: the greys can be read, on paper and on the Modern band', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'invoice.css'), 'utf8');
  const lum = (h) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const base = css.slice(css.indexOf('.inv {'));
  const v = (name, from = base) => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(from)[1];
  for (const ground of ['#ffffff', v('cream'), v('highlight')]) assert.ok(ratio(v('ink-mute'), ground) >= 4.5, ground);
  const band = /\.inv-header > \* \{([^}]*)\}/.exec(css)[1];
  assert.match(band, /--brand: #fff; --ink: #fff; --ink-soft: #fff;/);
  assert.ok(ratio(v('ink-mute', band), v('brand')) >= 4.5);
  assert.match(css, /\.mark:empty \{ display: none; \}/);
  for (const copy of ['ios/KhaytCompanion/Resources', 'mac/KhaytCore/Sources/KhaytApp/Resources']) {
    assert.equal(fs.readFileSync(path.join(__dirname, '..', copy, 'invoice.css'), 'utf8'), css, `${copy} has the same invoice.css`);
  }
});
