'use strict';
/**
 * An issued invoice keeps the tax and the seller it was issued with (lib/invoice-document.js
 * invoiceTaxOf / stampInvoiceTax / issuedSettings; Dev Hub, Dec 7, before #3119).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const D = require('../lib/invoice-document.js');
const N = require('../lib/order-new.js');
const T = require('../lib/tax.js');

const SA = { enableVat: true, vatRate: 15, vat: '300000000000003', bizEn: 'Al-Athar', bizAr: 'الأثر', addrEn: 'Riyadh', currency: 'SAR' };

test('the vectors are what the rule says (regenerate with scripts/write-invoice-tax-stamp-vectors.js)', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'write-invoice-tax-stamp-vectors.js'), '--check'], { stdio: 'pipe' });
  const v = JSON.parse(read('test/fixtures/invoice-tax-stamp-vectors.json')).vectors;
  assert.ok(v.length >= 23);
  for (const c of v) assert.equal(c.xml.vatAmount, c.drawn.vat, `${c.name}: the submission states the printed VAT`);
});

test('every way a number is given stamps the tax: with the customer found, and without', () => {
  const a = { id: 'QUO-2026-0001', status: 'pending', quoteAcceptedAt: '2026-12-01', clientId: 'c1' };
  N.ensureInvoiceNumber(a, Object.assign({}, SA), 2026, [], [{ id: 'c1', name: 'X' }]);
  assert.equal(a.invoiceTax.vatNumber, '300000000000003');
  assert.equal(a.invoiceTax.rates[0].percent, 15);
  const b = { id: 'QUO-2026-0002', status: 'pending', quoteAcceptedAt: '2026-12-01', clientId: 'gone' };
  N.ensureInvoiceNumber(b, Object.assign({}, SA), 2026, [], []);
  assert.ok(b.invoiceNumber, 'numbered');
  assert.equal(b.invoiceTax && b.invoiceTax.seller.bizEn, 'Al-Athar', 'stamped though the customer was not found');
  // The renderer's and the LAN route's way in: stampInvoiceParty.
  const c = { id: 'J3' };
  D.stampInvoiceParty(c, null, SA);
  assert.deepEqual(c.invoiceTax.seller, { bizEn: 'Al-Athar', bizAr: 'الأثر', addrEn: 'Riyadh' });
});

test('stamped once: a later stamp, after the settings changed, changes nothing', () => {
  const o = { id: 'J1' };
  D.stampInvoiceTax(o, SA);
  const first = JSON.stringify(o.invoiceTax);
  D.stampInvoiceTax(o, Object.assign({}, SA, { vatRate: 20, vat: '399999999999993' }));
  assert.equal(JSON.stringify(o.invoiceTax), first);
});

test('issuedSettings: the stamp over today, everything else live; no stamp is the very object given', () => {
  const o = { id: 'J1' };
  D.stampInvoiceTax(o, SA);
  const later = Object.assign({}, SA, { vatRate: 20, iban: 'SA00', biz_tr: 'Yeni' });
  const S = D.issuedSettings(o, later);
  assert.equal(T.profileFromSettings(S).rates[0].percent, 15);
  assert.equal(S.iban, 'SA00', 'what the stamp does not hold stays live');
  assert.equal(S.biz_tr, undefined, 'a language added since is not on the old invoice');
  assert.equal(later.vatRate, 20, 'the live settings are not changed');
  assert.equal(D.issuedSettings({ id: 'J2' }, later), later);
  assert.equal(D.issuedSettings({ id: 'J2', invoiceTax: { mode: 'sideways', rates: [] } }, later), later, 'an unusable stamp draws live');
});

test('the desktop draws an issued invoice with its stamp, and a proforma live', () => {
  const s = read('renderer/invoicing.js');
  assert.match(s, /const S = proforma \? settings : InvoiceDocument\(\)\.issuedSettings\(order, settings\);/);
  const body = s.slice(s.indexOf('async function renderInvoiceForOrder('), s.indexOf('if (!proforma) maybeAutoSubmitZatca(order);'));
  const after = body.slice(body.indexOf('const S = proforma'));
  const code = after.replace(/const S = proforma \? settings : InvoiceDocument\(\)\.issuedSettings\(order, settings\);/, '')
    .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(code, /(?<![\w.])settings(?![\w]|\s*:)/, 'no live settings read past the overlay');
  assert.doesNotMatch(after, /shopName\(\)|shopField\('addr'\)/, 'the seller is the stamped one');
  assert.match(s, /const docSettings = \(money && money\.settings\) \|\| settings;/);
  assert.match(s, /settings: docSettings, clients, CURRENCIES/);
  assert.match(s, /shopField: docShopField, safeBizLogo/);
});

test('#3120 review: no stamp from absent or empty settings (it would print no VAT and no seller for good)', () => {
  for (const s of [undefined, null, {}, []]) {
    const o = { id: 'E' };
    D.stampInvoiceTax(o, s);
    assert.equal(o.invoiceTax, undefined, JSON.stringify(s));
  }
});

test('#3120 review: one rule takes or refuses a stamp for every reader (what is owed and the reprint agree)', () => {
  const bad = { mode: 'inclusive', rates: [{ id: 'vat', percent: 10 }], vatNumber: 300000000000003, seller: { bizEn: 'X' } };
  assert.equal(T.issuedProfile(bad), null, 'tax.js refuses it');
  assert.equal(D.issuedSettings({ invoiceTax: bad }, SA), SA, 'and so does the reprint');
  assert.equal(T.profileForOrder({ invoiceTax: bad }, SA).rates[0].percent, 15, 'today’s tax, for both');
});

test('#3120 review: undoing a renumber takes off the stamp it gave an older job', () => {
  const o = { id: 'INV-2026-0001', invoiceNumber: 'INV-2026-0001', invoiceNum: 'INV-2026-0001', status: 'pending' };
  const settings = Object.assign({ invNumYear: 2026, invNumNext: 2 }, SA);
  const before = N.renumberSnapshot(o, settings);
  N.renumber(o, settings, [o], 2026, []);
  assert.ok(o.invoiceTax, 'renumbering stamped it');
  const after = N.renumberSnapshot(o, settings);
  N.undoRenumber(o, settings, before, after);
  assert.equal(o.invoiceTax, undefined, 'the undo took it back off');
});

test('#3120 review: subscription jobs are stamped; split parts keep the parent’s stamp', () => {
  const c = read('renderer/clients.js');
  // Through lib/order-new.js stampIssued with the book's customers (#3251 review: never an empty buyer).
  assert.match(c, /ON\.stampIssued\(subJob, settings, clients, \{ newlyIssued: true \}\);\s*printLog\.unshift\(subJob\);/);
  const f = read('renderer/order-flows.js');
  assert.match(f, /for \(const k of \['invoiceTax', 'invoiceBuyer'\]\) \{\s*if \(order\[k\] && typeof order\[k\] === 'object'\) subOrder\[k\] = JSON\.parse\(JSON\.stringify\(order\[k\]\)\);/);
  assert.match(f, /if \(typeof stampIssuedInvoice === 'function'\) stampIssuedInvoice\(subOrder\);\s*printLog\.push\(subOrder\);/);
});

test('#3120 review: the printed and the submitted Phase 2 XML come from one builder', () => {
  const s = read('renderer/invoicing.js');
  assert.match(s, /function zatcaInvoiceXmlFields\(order, \{ uuid, invoiceCounter \}\) \{\s*return InvoiceDocument\(\)\.zatcaXmlFields\(order, settings,/);
  assert.match(s, /const xml = buildZatcaInvoiceXml\(zatcaInvoiceXmlFields\(order, \{ uuid, invoiceCounter: icv \}\)\);/);
  assert.match(s, /const xml = buildZatcaInvoiceXml\(zatcaInvoiceXmlFields\(order, \{\s*uuid: order\.zatcaUuid \|\| order\.id, invoiceCounter: \(z2\.invoiceCounter \|\| 0\) \+ 1 \}\)\);/);
  assert.doesNotMatch(s, /vatRate: settings\.enableVat \? rate : 0/, 'the submission no longer states 0% for a settings.tax shop');
});

test('#3120 re-review N1: the journal export splits each job in its own tax, so A/R is what is owed', () => {
  const s = read('renderer/integrations.js');
  assert.match(s, /const profile = KhaytTax\.profileForOrder\(o, settings\);\s*for \(const r of KhaytJournalRows\.journalRowsFor\(o, \{/);
  for (const c of JSON.parse(read('test/fixtures/invoice-tax-stamp-vectors.json')).vectors) assert.equal(c.journalAR, c.owed, c.name);
});

test('#3120 re-review N2: a shop that has deregistered keeps the VAT of what it issued while registered', () => {
  const VR = require('../lib/vat-return.js');
  require('../lib/pnl-report.js');
  const VS = require('../lib/vat-summary.js');
  const job = { id: 'J', price: 115, status: 'completed', date: '2026-12-01' };
  D.stampInvoiceTax(job, SA);
  const now = { bizEn: 'Al-Athar' };   // no VAT any more
  const r = VR.boxes([job], [], { settings: now, from: '2026-12-01', to: '2026-12-31', revenueOf: (o) => o.price });
  assert.equal(Math.round(r.box3 * 100) / 100, 15, 'the return keeps the 15 it charged');
  const sum = VS.summarize([{ vatCollected: 15, taxableSales: 100 }], { settings: now });
  assert.equal(sum.applies, true, 'the summary still shows it');
  assert.equal(sum.output, 15);
  const none = { id: 'K', price: 115, status: 'completed', date: '2026-12-01' };
  const r2 = VR.boxes([none], [], { settings: now, from: '2026-12-01', to: '2026-12-31', revenueOf: (o) => o.price });
  assert.equal(r2.box3, 0, 'an unstamped job of an unregistered shop carries none, as before');
  assert.equal(VS.summarize([{ vatCollected: 0, taxableSales: 100 }], { settings: now }).applies, false);
});

test('#3120 re-review N4: no stamp is written that every reader would ignore', () => {
  const many = { bizEn: 'X', tax: { mode: 'inclusive', rates: Array.from({ length: 11 }, (_, i) => ({ id: 'r' + i, percent: 1 })) } };
  const over = { bizEn: 'X', tax: { mode: 'inclusive', rates: [{ id: 'a', percent: 60 }, { id: 'b', percent: 50 }] } };
  for (const s of [many, over]) {
    assert.equal(D.invoiceTaxOf(s), null);
    const o = { id: 'Z' }; D.stampInvoiceTax(o, s); assert.equal(o.invoiceTax, undefined);
  }
});

test('#3120 re-review N2 + #3124: deregistering changes no adjustment; a filed job undone still reverses, stamped or not', () => {
  require('../lib/order-money.js'); require('../lib/business-scope.js');
  const P = require('../lib/pnl-report.js');
  const job = { id: 'INV-1', price: 115, status: 'completed', date: '2026-08-10' };
  const none = { currency: 'SAR', enableVat: false, vatFiledPeriods: [{ period: '2026-Q3', orders: { 'INV-1': [15, 100] }, filedAt: '2026-10-03T10:00:00Z' }] };
  // #3124: an unstamped filed job is read from its snapshot. Its entry today is 0 (the shop charges
  // nothing), so the filed period is HELD at what was filed by a filed row, and no adjustment is made.
  const kept = P.vatCorrections([{ ...job, updatedAt: '2026-11-01T00:00:00Z' }], { settings: none });
  assert.deepEqual(kept.map((r) => [r.kind, r.vat, r.sales]), [['filed', 15, 100]], 'an unstamped job edited after deregistering: held, no adjustment');
  // One gone from the book is reversed outright, at what was filed (#3124: main reversed nothing).
  const gone = P.vatCorrections([], { settings: none });
  assert.deepEqual(gone.map((r) => [r.kind, r.vat, r.sales]), [['filed', 15, 100], ['adjustment', -15, -100]]);
  const stamped = { ...job }; D.stampInvoiceTax(stamped, SA);
  assert.deepEqual(P.vatCorrections([stamped], { settings: none }), [], 'a stamped job untouched: nothing');
  const out = P.vatCorrections([{ ...stamped, status: 'cancelled', cancelledAt: '2026-11-01' }], { settings: none });
  assert.equal(out.find((r) => r.kind === 'adjustment').vat, -15, 'a stamped job cancelled: its 15 is reversed');
});

test('the Mac lane\'s #3120 find: a number given on unloaded settings stamps nothing (the counter written first does not count)', () => {
  const o = { id: 'QUO-1', jobNumber: 'QUO-2026-0001', status: 'pending', price: 1150, quoteAcceptedAt: '2026-12-01' };
  const s = {};
  N.ensureInvoiceNumber(o, s, 2026, [], []);
  assert.ok(o.invoiceNumber, 'numbered');
  assert.deepEqual(Object.keys(s).sort(), ['invNumNext', 'invNumYear'], 'the counter was written first');
  assert.equal(o.invoiceTax, undefined, 'and still no stamp');
  const r = { id: 'INV-2026-0001', invoiceNumber: 'INV-2026-0001', invoiceNum: 'INV-2026-0001', status: 'pending' };
  N.renumber(r, {}, [r], 2026, []);
  assert.equal(r.invoiceTax, undefined, 'renumber, the same');
  assert.equal(D.invoiceTaxOf({ invNumNext: 3, cnNumYear: 2026 }), null, 'counters alone are not settings');
});


test('settings the app saw LOST never stamp, even with real-looking keys beside the marker; the job is held, then stamped with real ones', () => {
  const lost = Object.assign({}, SA, { settingsLostAt: '2026-12-07T09:00:00Z' });
  assert.equal(D.invoiceTaxOf(lost), null, 'settingsLostAt alone refuses the stamp');
  const o = { id: 'J', invoiceNumber: 'INV-2026-0004', invoiceNum: 'INV-2026-0004', price: 1000 };
  D.stampInvoiceTax(o, lost);
  assert.equal(o.invoiceTax, undefined);
  assert.equal(o.invoiceTaxHeld, true);
  assert.equal(N.ensureInvoiceNumber(o, Object.assign({}, SA), 2026, [], []), null, 'no second number');
  assert.equal(o.invoiceTax.vatNumber, '300000000000003', 'stamped once the settings are real');
  assert.equal('invoiceTaxHeld' in o, false, 'and the mark goes');
});

test('a job from before the stamp (numbered, never held) is not stamped by asking for its number again', () => {
  const o = { id: 'J', invoiceNumber: 'INV-2025-0001', invoiceNum: 'INV-2025-0001', price: 100 };
  assert.equal(N.ensureInvoiceNumber(o, Object.assign({}, SA), 2026, [], []), null);
  assert.equal(o.invoiceTax, undefined, 'it draws live, as it always did');
});

test('the app writes settingsLostAt with the counters beside it, which is the case the rule refuses', () => {
  assert.match(read('renderer/app-state.js'), /settings\.settingsLostAt = new Date\(\)\.toISOString\(\)/);
});

test('#3135 review: the shop\'s settings save releases every held job, stamped with the restored settings', () => {
  const lost = { settingsLostAt: '2026-12-07T09:00:00Z', invNumNext: 4, invNumYear: 2026 };
  const ON_TOP = Object.assign({}, SA, { tax: { name: 'VAT', mode: 'exclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] } });
  const held = { id: 'H', invoiceNumber: 'INV-2026-0004', price: 1000 };
  const other = { id: 'O', invoiceNumber: 'INV-2025-0001', price: 100 };   // from before the stamp: never held
  const unnumbered = { id: 'U', price: 50, invoiceTaxHeld: true };
  D.stampInvoiceTax(held, lost);
  assert.equal(held.invoiceTaxHeld, true);
  assert.deepEqual(D.releaseHeldStamps([held, other, unnumbered], lost), [], 'settings still lost release nothing');
  assert.equal(held.invoiceTax, undefined);
  assert.deepEqual(D.releaseHeldStamps([held, other, unnumbered], ON_TOP), ['H']);
  assert.equal('invoiceTaxHeld' in held, false);
  assert.equal(other.invoiceTax, undefined, 'a job never held is not touched');
  const M = require('../lib/order-money.js');
  assert.equal(M.orderGrossRaw(held, { settings: Object.assign({}, ON_TOP, { tax: Object.assign({}, ON_TOP.tax, { rates: [{ id: 'vat', label: 'VAT', percent: 20 }] }) }) }), 1150,
    'released at 15% on top, it owes 1150 even after the rate moves to 20%');
  const src = read('renderer/settings.js');
  const fn = src.slice(src.indexOf('function saveSettingsFromForm('), src.indexOf('async function askVatRegisteredIfNowSaudi('));
  const call = 'KhaytInvoiceDocument.releaseHeldStamps(printLog, settings)';
  assert.ok(fn.indexOf(call) > fn.indexOf('KhaytSettingsEdit.apply('), 'released after the form is applied');
  assert.ok(fn.indexOf(call) < fn.indexOf('saveAll();'), 'and before the book is saved');
  assert.match(read('renderer/app-state.js'), /let printLog\b/, 'the jobs the desktop holds are printLog');
  // #3135 re-check: never on a load or a pull, where another computer's settings would freeze them.
  const calls = (read('renderer/app-state.js') + read('renderer/cloud-sync.js') + read('renderer/app-boot.js')).match(/releaseHeldStamps\(/g);
  assert.equal(calls, null, 'released only by the shop\'s own settings save');
  const fresh = { id: 'F', invoiceNumber: 'INV-2026-0009', price: 10, invoiceTaxHeld: true };
  for (const s of [{}, { currency: 'SAR', enableVat: true, vatRate: 15, invNumNext: 9 }, { tax: ON_TOP.tax, lang: 'en' }]) {
    assert.deepEqual(D.releaseHeldStamps([fresh], s), [], 'empty or default-only settings release nothing: ' + JSON.stringify(s));
  }
  assert.equal(fresh.invoiceTaxHeld, true);
  assert.ok(require('../lib/import-once.js').NEVER_SHOWN.includes('invoiceTaxHeld'), 'the mark is never shown as a field');
});
