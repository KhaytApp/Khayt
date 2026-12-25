#!/usr/bin/env node
'use strict';
/**
 * Shared vectors for retrying a portal republish that failed (lib/portal-refresh.js republishFailed,
 * republishSettled, republishDue), for the Mac's port. Each step is a failure (with its HTTP status,
 * or none for no answer) or a success, applied to the job in turn; the expected fields after it are
 * what the JavaScript does. Every sequence states the state it is FOR at its end; the generator
 * refuses to write otherwise.
 *
 *   node scripts/write-portal-republish-vectors.js          write test/fixtures/portal-republish-vectors.json
 *   node scripts/write-portal-republish-vectors.js --check  exit 1 if the file is not what the rule says
 */
const fs = require('fs');
const path = require('path');
require('../lib/tax.js');
require('../lib/content-languages.js');
const R = require('../lib/portal-refresh.js');
const S = require('../lib/sync.js');
const L = require('../lib/lan-store-deltas.js');

const OUT = path.join(__dirname, '..', 'test', 'fixtures', 'portal-republish-vectors.json');
const T0 = Date.parse('2026-12-05T10:00:00.000Z');
const MIN = 60 * 1000;

const fail = (status, at) => ({ step: 'failed', status: status == null ? null : status, at });
const ok = (at) => ({ step: 'published', at });

const SEQS = [
  { name: 'no answer: retried after 1 min', steps: [fail(null, T0)], for: { owed: true, tries: 1, nextAt: T0 + MIN, gaveUp: false } },
  { name: 'the wait doubles: 1, 2, 4, 8 min', steps: [fail(500, T0), fail(500, T0), fail(500, T0), fail(500, T0)],
    for: { owed: true, tries: 4, nextAt: T0 + 8 * MIN, gaveUp: false } },
  { name: 'the wait caps at 1 h', steps: Array.from({ length: 9 }, () => fail(503, T0)), for: { owed: true, tries: 9, nextAt: T0 + 60 * MIN, gaveUp: false } },
  { name: 'refused (403) four times: still retried', steps: Array.from({ length: 4 }, () => fail(403, T0)), for: { owed: true, tries: 4, nextAt: T0 + 8 * MIN, gaveUp: false } },
  { name: 'refused (4xx) five times running: given up, nothing owed', steps: Array.from({ length: 5 }, () => fail(422, T0)), for: { owed: false, tries: 0, nextAt: null, gaveUp: true } },
  { name: '429 and 408 are not refusals: never given up for them', steps: [fail(429, T0), fail(408, T0), fail(429, T0), fail(408, T0), fail(429, T0), fail(408, T0)],
    for: { owed: true, tries: 6, nextAt: T0 + 32 * MIN, gaveUp: false } },
  { name: 'a non-refusal restarts the refusal count', steps: [fail(403, T0), fail(403, T0), fail(403, T0), fail(403, T0), fail(500, T0), fail(403, T0)],
    for: { owed: true, tries: 6, nextAt: T0 + 32 * MIN, gaveUp: false } },
  { name: 'a success settles everything', steps: [fail(500, T0), fail(403, T0), ok(T0)], for: { owed: false, tries: 0, nextAt: null, gaveUp: false } },
  { name: 'a success after giving up clears the mark', steps: [...Array.from({ length: 5 }, () => fail(400, T0)), ok(T0)], for: { owed: false, tries: 0, nextAt: null, gaveUp: false } },
  { name: 'given up, then refused again: STILL given up, nothing owed (the mark does not flicker)', steps: [...Array.from({ length: 5 }, () => fail(400, T0)), fail(403, T0)],
    for: { owed: false, tries: 0, nextAt: null, gaveUp: true } },
  { name: 'given up, then no answer: retried with the wait, the mark KEPT until a success', steps: [...Array.from({ length: 5 }, () => fail(400, T0)), fail(null, T0)],
    for: { owed: true, tries: 1, nextAt: T0 + MIN, gaveUp: true } },
  { name: 'given up, a 5xx, then a refusal: still given up', steps: [...Array.from({ length: 5 }, () => fail(400, T0)), fail(500, T0), fail(403, T0)],
    for: { owed: false, tries: 0, nextAt: null, gaveUp: true } },
];

const DUE = [
  { name: 'nothing owed: not due', order: {}, now: T0, for: false },
  { name: 'owed, no wait set: due', order: { portalRepublishOwed: true }, now: T0, for: true },
  { name: 'owed, the wait not over: not due', order: { portalRepublishOwed: true, portalRepublishNextAt: T0 + MIN }, now: T0, for: false },
  { name: 'owed, the wait over to the ms: due', order: { portalRepublishOwed: true, portalRepublishNextAt: T0 }, now: T0, for: true },
  { name: 'given up: not due (nothing owed)', order: { portalRepublishGaveUp: true }, now: T0, for: false },
];

// Whose mark is it: a phone's change (a phone publishes nothing), or a publish that failed?
const OWED_BY_PHONE = [
  { name: 'marked, nothing tried: a phone\'s', order: { portalRepublishOwed: true }, for: true },
  { name: 'a publish that failed', order: { portalRepublishOwed: true, portalRepublishTries: 1, portalRepublishNextAt: T0 }, for: false },
  { name: 'nothing owed', order: {}, for: false },
];

// Whose turn it is once a page is due (`portalPageBy` on the job says who published it last).
const A = 'pc-aaaaaaaaaaaaaaaa', B = 'pc-bbbbbbbbbbbbbbbb';
const TURNS = [
  { name: 'nobody known, as on every page before this: at once', by: null, self: A, named: true, seenAt: null, now: T0, for: true },
  { name: 'nobody known and no shop name here: never', by: null, self: A, named: false, seenAt: T0, now: T0 + 600 * MIN, for: false },
  { name: 'this computer published it last: at once', by: A, self: A, named: true, seenAt: null, now: T0, for: true },
  { name: 'its own page and no shop name: at once', by: A, self: A, named: false, seenAt: null, now: T0, for: true },
  { name: 'another computer\'s page, just seen: not yet', by: B, self: A, named: true, same: true, seenAt: T0, now: T0, for: false },
  { name: 'another computer\'s page, still owed after 14:59', by: B, self: A, named: true, same: true, seenAt: T0, now: T0 + 15 * MIN - 1, for: false },
  { name: 'another computer\'s page, still owed after 15 min: sent', by: B, self: A, named: true, same: true, seenAt: T0, now: T0 + 15 * MIN, for: true },
  { name: 'another computer\'s page and no shop name here: never', by: B, self: A, named: false, same: true, seenAt: T0, now: T0 + 600 * MIN, for: false },
  { name: 'another computer\'s page, and this one doesn\'t know its own id: it waits', by: B, self: null, named: true, same: true, seenAt: T0, now: T0, for: false },
  { name: 'a phone\'s change: a millisecond before 5 minutes and this computer\'s extra', by: B, self: A, named: true, same: true, seenAt: T0, now: T0 + 5 * MIN + 102190, phone: true, for: false },
  { name: 'a phone\'s change: 5 minutes and this computer\'s extra: sent', by: B, self: A, named: true, same: true, seenAt: T0, now: T0 + 5 * MIN + 102191, phone: true, for: true },
  { name: 'another computer\'s page, built from other shop details: never', by: B, self: A, named: true, same: false, seenAt: T0, now: T0 + 600 * MIN, for: false },
  { name: 'the same for a phone\'s change', by: B, self: A, named: true, same: false, seenAt: T0, now: T0 + 600 * MIN, phone: true, for: false },
  { name: 'its own page, its details changed since: at once', by: A, self: A, named: true, same: false, seenAt: null, now: T0, for: true },
];
// This computer's own part of the 3 minutes added to a phone's 5 (phoneExtraOf).
const EXTRAS = [
  { name: 'one computer', self: A, for: 102191 },
  { name: 'another', self: B, for: 165887 },
  { name: 'the Mac\'s kind of id', self: 'mac-0123456789abcdef', for: 8610 },
  { name: 'not known', self: null, for: 4227 },
  { name: 'beyond ASCII', self: 'pc-ورشة😀', for: 16752 },
];
// The job page's line: owed, and nobody here will send it (republishLeft).
const LEFT = [
  { name: 'another computer\'s page and no shop name, after 15 min: the shop is told', by: B, self: A, named: false, same: true, seenAt: T0, now: T0 + 15 * MIN, for: true },
  { name: 'the same, its wait not over: nothing said yet', by: B, self: A, named: false, same: true, seenAt: T0, now: T0 + 15 * MIN - 1, for: false },
  { name: 'not seen owed', by: B, self: A, named: false, same: true, seenAt: null, now: T0, for: false },
  { name: 'with a shop name it is sent, so nothing is said', by: B, self: A, named: true, same: true, seenAt: T0, now: T0 + 60 * MIN, for: false },
  { name: 'its own page', by: A, self: A, named: false, same: true, seenAt: T0, now: T0 + 60 * MIN, for: false },
  { name: 'nobody known and a shop name: it was sent', by: null, self: A, named: true, same: false, seenAt: T0, now: T0 + 60 * MIN, for: false },
  { name: 'nobody known and no shop name, after 15 min: the shop is told', by: null, self: A, named: false, same: false, seenAt: T0, now: T0 + 15 * MIN, for: true },
  { name: 'the same, its wait not over', by: null, self: A, named: false, same: false, seenAt: T0, now: T0 + 15 * MIN - 1, for: false },
  { name: 'a phone\'s change and no shop name: others may still send it', by: B, self: A, named: false, same: true, seenAt: T0, now: T0 + 8 * MIN - 1, phone: true, for: false },
  { name: 'a phone\'s change and no shop name, after 8 minutes: the shop is told', by: B, self: A, named: false, same: true, seenAt: T0, now: T0 + 8 * MIN, phone: true, for: true },
  { name: 'other shop details here, after 15 min: the shop is told', by: B, self: A, named: true, same: false, seenAt: T0, now: T0 + 15 * MIN, for: true },
  { name: 'other shop details here, a phone\'s change, after 8 minutes: the shop is told', by: B, self: A, named: true, same: false, seenAt: T0, now: T0 + 8 * MIN, phone: true, for: true },
];
// The shop's details as two fingerprints (shopPrint). `as`: the same as the case it names; `not`: another one.
const SHOP = { bizEn: 'Shop', bizAr: 'ورشة', addrEn: '1 Street', vat: '300000000000003', pickupHours: '9 to 5', pickupMapUrl: 'https://m.example/1', currency: 'SAR',
  tax: { country: 'SA', name: 'VAT', mode: 'inclusive', registration: 'VAT No.', rates: [{ id: 'vat', label: 'VAT', percent: 15 }] }, cloud: { lastPayUrl: 'https://pay.example/1' } };
const PRINTS = [
  { name: 'a shop', settings: SHOP },
  { name: 'spaces around a text, a letter written in two parts, an empty field: the same', settings: { ...SHOP, bizEn: ' Shop ', addr_fr: '', pickupHours: '9 to 5\n' }, as: 'a shop' },
  { name: 'another name in one language', settings: { ...SHOP, bizAr: 'ورشتي' }, not: 'a shop' },
  { name: 'another address', settings: { ...SHOP, addrEn: '2 Street' }, not: 'a shop' },
  { name: 'no VAT number', settings: { ...SHOP, vat: '' }, not: 'a shop' },
  { name: 'other pickup hours', settings: { ...SHOP, pickupHours: '10 to 5' }, not: 'a shop' },
  { name: 'another currency', settings: { ...SHOP, currency: 'KWD' }, not: 'a shop' },
  { name: 'tax on top', settings: { ...SHOP, tax: { ...SHOP.tax, mode: 'exclusive' } }, not: 'a shop' },
  { name: 'no tax', settings: { ...SHOP, tax: { ...SHOP.tax, rates: [] } }, not: 'a shop' },
  { name: 'the same tax in an older book\'s fields', settings: { ...SHOP, tax: undefined, enableVat: true, vatRate: 15 }, as: 'a shop' },
  { name: 'what is on no page: printers, theme, the switch beside the listed rate', settings: { ...SHOP, theme: 'dark', enableVat: false }, as: 'a shop' },
  { name: 'another pay link', settings: { ...SHOP, cloud: { lastPayUrl: 'https://pay.example/2' } }, as: 'a shop', pay: false },
  { name: 'an accent in one part', settings: { ...SHOP, biz_fr: 'Caf\u00e9' }, not: 'a shop' },
  { name: 'the same accent in two', settings: { ...SHOP, biz_fr: 'Cafe\u0301' }, as: 'an accent in one part' },
  { name: 'nothing set', settings: {}, not: 'a shop' },
  { name: 'its page in Arabic', settings: { ...SHOP, lang: 'ar' }, not: 'a shop' },
  { name: 'in English, said', settings: { ...SHOP, lang: 'en' }, as: 'a shop' },
  { name: 'a language with a region', settings: { ...SHOP, lang: 'pt-BR' }, not: 'a shop' },
  { name: 'the same, written small', settings: { ...SHOP, lang: 'pt-br' }, as: 'a language with a region' },
];
const P1 = R.shopPrint(SHOP), P2 = R.shopPrint({ ...SHOP, cloud: { lastPayUrl: 'https://pay.example/2' } }), P3 = R.shopPrint({ ...SHOP, vat: '' }), P4 = R.shopPrint({ ...SHOP, lang: 'ar' });
const from = (p) => ({ portalPageBy: { id: 'pc-bbbbbbbbbbbbbbbb', at: '2026-12-05T10:00:00.000Z', ...p } });
const SAME = [
  { name: 'the same details', order: from(P1), print: P1, for: true },
  { name: 'other details', order: from(P1), print: P3, for: false },
  { name: 'an Arabic page, an English computer', order: from(P4), print: P1, for: false },
  { name: 'another pay link', order: from(P1), print: P2, for: false },
  { name: 'another pay link, and the job has its own', order: { ...from(P1), cloudPayUrl: 'https://pay.example/job' }, print: P2, for: true },
  { name: 'a page of an older version, without fingerprints', order: from({}), print: P1, for: false },
  { name: 'no page mark', order: {}, print: P1, for: false },
  { name: 'a fingerprint that is none', order: from({ shop: true, pay: true }), print: { shop: true, pay: true }, for: false },
];
const at = (min) => new Date(T0 + min * MIN).toISOString();
const by = (id, min) => ({ portalPageBy: { id, at: at(min) } });
// What a publish writes on the job.
const PUBLISHES = [
  { name: 'the first publish', order: {}, self: A, now: T0, for: { id: A, at: at(0) } },
  { name: 'taken over from another computer', order: by(B, 0), self: A, now: T0 + MIN, for: { id: A, at: at(1) } },
  { name: 'a clock behind the last publish: still the newer one', order: by(B, 5), self: A, now: T0, for: { id: A, at: new Date(T0 + 5 * MIN + 1).toISOString() } },
  { name: 'a value nobody wrote is nobody', order: { portalPageBy: 'me' }, self: A, now: T0, for: { id: A, at: at(0) } },
  { name: 'a date past the year 9999 is nobody', order: { portalPageBy: { id: B, at: '+275760-09-13T00:00:00.000Z' } }, self: A, now: T0, for: { id: A, at: at(0) } },
  { name: 'with the shop\'s details', order: by(B, 0), self: A, now: T0 + MIN, print: P1, for: { id: A, at: at(1), ...P1 } },
  { name: 'this computer doesn\'t know its own id: no name', order: {}, self: null, now: T0, for: null },
];
// Two copies of the job meet through Khayt Cloud (lib/sync.js applyDeltas): the newer publish stays, whichever
// copy wins, and a copy without one never removes it. `rev` is the winner's: carrying it over is no edit.
const job = (rev, over) => ({ id: 'J1', rev, updatedAt: at(rev), status: 'pending', price: 100, ...over });
const MERGES = [
  { name: 'a phone\'s newer copy without it: kept', local: job(3, by(A, 0)), incoming: job(4, { status: 'printing' }), for: A, rev: 4 },
  { name: 'our copy wins and has none, theirs does: taken', local: job(4, { status: 'printing' }), incoming: job(3, by(B, 0)), for: B, rev: 4 },
  { name: 'their copy wins with an older publish: ours stays', local: job(3, by(A, 9)), incoming: job(4, { ...by(B, 1), status: 'printing' }), for: A, rev: 4 },
  { name: 'our copy wins with an older publish: theirs is taken', local: job(4, { ...by(A, 1), status: 'printing' }), incoming: job(3, by(B, 9)), for: B, rev: 4 },
  { name: 'the same job at the same version, only the publish differs: the newer, and no conflict', local: job(3, by(A, 1)), incoming: job(3, by(B, 9)), for: B, rev: 3 },
  { name: 'a date past the year 9999 never wins', local: job(3, by(A, 1)), incoming: job(4, { portalPageBy: { id: B, at: '+275760-09-13T00:00:00.000Z' } }), for: A, rev: 4 },
  { name: 'neither has one', local: job(3), incoming: job(4, { status: 'printing' }), for: null, rev: 4 },
];
// A phone's copy over Wi-Fi (lib/lan-store-deltas.js phoneNeverNumbers): the book's own stays.
const PHONES = [
  { name: 'the phone sends none', book: job(3, by(A, 5)), phone: job(4, { status: 'printing' }), for: A },
  { name: 'the phone sends an old one', book: job(3, by(A, 5)), phone: job(4, { ...by(B, 1), status: 'printing' }), for: A },
  { name: 'the phone sends a made-up newer one', book: job(3, by(A, 5)), phone: job(4, by('pc-made-up', 99)), for: A },
  { name: 'the book has none and the phone sends one', book: job(3), phone: job(4, by(B, 1)), for: null },
];

// The shop's details changed: this computer's own pages, once (pagesToRenew).
const was = (id, by, settings, more) => ({ id, status: 'pending', cloudPublished: true, trackingToken: 'tok-' + id, portalPageBy: { id: by, at: '2026-12-24T10:00:00.000Z', ...(settings && R.shopPrint(settings)) }, ...more });
const MOVED = { ...SHOP, addrEn: '2 Street' };
const RENEWS = [
  { name: 'a new address: its own pages, open jobs first', self: A, named: true, settings: MOVED, orders: [was('done', A, SHOP, { status: 'delivered' }), was('open', A, SHOP), was('quote', A, SHOP, { status: 'quote' }), was('void', A, SHOP, { voidedAt: '2026-12-01' })], for: ['open', 'quote', 'done', 'void'] },
  { name: 'nothing changed', self: A, named: true, settings: SHOP, orders: [was('a', A, SHOP)], for: [] },
  { name: 'one page has the new details already: owed once', self: A, named: true, settings: MOVED, orders: [was('a', A, MOVED), was('b', A, SHOP)], for: ['b'] },
  { name: 'another computer\'s page', self: A, named: true, settings: MOVED, orders: [was('a', B, SHOP)], for: [] },
  { name: 'a page from before the fingerprints, and one nobody is known for', self: A, named: true, settings: MOVED, orders: [was('a', A), was('b', A, SHOP, { portalPageBy: undefined })], for: [] },
  { name: 'only the app\'s language is another', self: A, named: true, settings: { ...SHOP, lang: 'ar' }, orders: [was('a', A, SHOP)], for: [] },
  { name: 'the language and the address', self: A, named: true, settings: { ...MOVED, lang: 'pt-BR' }, orders: [was('a', A, SHOP)], for: ['a'] },
  { name: 'back to English with nothing else changed', self: A, named: true, settings: SHOP, orders: [was('a', A, { ...SHOP, lang: 'pt-BR' })], for: [] },
  { name: 'only the remembered pay link is another', self: A, named: true, settings: { ...SHOP, cloud: { lastPayUrl: 'https://pay.example/2' } }, orders: [was('a', A, SHOP)], for: [] },
  { name: 'no shop name', self: A, named: false, settings: MOVED, orders: [was('a', A, SHOP)], for: [] },
  { name: 'this computer not known yet', self: null, named: true, settings: MOVED, orders: [was('a', A, SHOP)], for: [] },
  { name: 'waiting for a retry, given up, coming down, not published', self: A, named: true, settings: MOVED, orders: [was('a', A, SHOP, { portalRepublishOwed: true }), was('b', A, SHOP, { portalRepublishGaveUp: true }), was('c', A, SHOP, { portalTakedownPending: true }), was('d', A, SHOP, { cloudPublished: false })], for: [] },
];

// Do they go out again at all (renewTurn)? `last`: the settings this computer last finished for, or a text as it stands.
const RENEW_TURNS = [
  { name: 'the first look ever: only remembered', settings: MOVED, due: 3, for: 'remember' },
  { name: 'nothing changed here, though pages carry other details (another computer with the same id sent them)', last: SHOP, settings: SHOP, due: 3, for: 'none' },
  { name: 'a new address here', last: SHOP, settings: MOVED, due: 3, for: 'begin' },
  { name: 'a new address, and no page to send', last: SHOP, settings: MOVED, due: 0, for: 'remember' },
  { name: 'only the app\'s language', last: SHOP, settings: { ...SHOP, lang: 'ar' }, due: 3, for: 'none' },
  { name: 'the language and the address', last: SHOP, settings: { ...MOVED, lang: 'ar' }, due: 1, for: 'begin' },
  { name: 'only the remembered pay link', last: SHOP, settings: { ...SHOP, cloud: { lastPayUrl: 'https://pay.example/2' } }, due: 3, for: 'none' },
  { name: 'what was kept can\'t be read', last: 'not a print', settings: MOVED, due: 3, for: 'remember' },
];

function apply(order, fields) {
  for (const [k, v] of Object.entries(fields)) { if (v === undefined) delete order[k]; else order[k] = v; }
}
const stateOf = (o) => ({ owed: o.portalRepublishOwed === true, tries: o.portalRepublishTries || 0,
  nextAt: o.portalRepublishNextAt == null ? null : o.portalRepublishNextAt, gaveUp: o.portalRepublishGaveUp === true });

function build() {
  const sequences = SEQS.map((s) => {
    const order = {};
    const after = [];
    for (const st of s.steps) {
      apply(order, st.step === 'published' ? R.republishSettled() : R.republishFailed(order, { status: st.status, now: st.at }));
      after.push(stateOf(order));
    }
    const end = after[after.length - 1];
    if (JSON.stringify(end) !== JSON.stringify(s.for)) throw new Error(`${s.name}: ended ${JSON.stringify(end)}, the case is for ${JSON.stringify(s.for)}`);
    return { name: s.name, steps: s.steps, after };
  });
  const due = DUE.map((d) => {
    const got = R.republishDue(d.order, d.now);
    if (got !== d.for) throw new Error(`${d.name}: the rule answered ${got}`);
    return { name: d.name, order: d.order, now: d.now, expect: got };
  });
  const same = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${name}: ${JSON.stringify(got)}, the case is for ${JSON.stringify(want)}`); };
  const turns = TURNS.map(({ for: want, ...t }) => { same(t.name, R.republishTurn(t), want); return { ...t, expect: want }; });
  const left = LEFT.map(({ for: want, ...t }) => { same(t.name, R.republishLeft(t), want); return { ...t, expect: want }; });
  const publishes = PUBLISHES.map(({ for: want, ...p }) => { same(p.name, R.publishedBy(p.order, p.self, p.now, p.print).portalPageBy || null, want); return { ...p, expect: want }; });
  const byName = new Map();
  const prints = PRINTS.map(({ name, settings, as, not, pay }) => {
    const got = R.shopPrint(settings);
    byName.set(name, got);
    if (as && got.shop !== byName.get(as).shop) throw new Error(`${name}: not the same as ${as}`);
    if (not && got.shop === byName.get(not).shop) throw new Error(`${name}: the same as ${not}`);
    if (pay === false && got.pay === byName.get(as).pay) throw new Error(`${name}: the same pay link`);
    return JSON.parse(JSON.stringify({ name, settings, expect: got }));
  });
  const samePrints = SAME.map(({ for: want, ...c }) => { same(c.name, R.samePrint(c.order, c.print), want); return { ...c, expect: want }; });
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const renews = RENEWS.map(({ for: want, ...c }) => { same(c.name, R.pagesToRenew(c.orders, c.self, c.settings, c.named).map((o) => o.id), want); return clone({ ...c, expect: want }); });
  const renewTurns = RENEW_TURNS.map(({ for: want, last, ...c }) => {
    const print = last && typeof last === 'object' ? R.renewPrint(last) : last === undefined ? null : last;
    same(c.name, R.renewTurn(print, c.settings, c.due), want);
    return clone({ ...c, last: print, now: R.renewPrint(c.settings), expect: want });
  });
  const merges = MERGES.map(({ for: want, rev, ...m }, i) => {
    S.setScope('page-by-' + i);
    const book = { printLog: [clone(m.local)], tombstones: [] };
    S.seedIndex(book);
    const r = S.applyDeltas(book, { deltas: [{ collection: 'printLog', record: clone(m.incoming) }], tombstones: [] }, {});
    const won = book.printLog[0];
    same(m.name, [(won.portalPageBy || {}).id || null, won.rev, r.conflicts.length], [want, rev, 0]);
    return { ...m, expect: { record: won, conflicts: 0 } };
  });
  const phones = PHONES.map(({ for: want, ...p }) => {
    const guarded = { deltas: [{ collection: 'printLog', record: clone(p.phone) }] };
    const stamped = L.phoneNeverNumbers(guarded, { printLog: [clone(p.book)] });
    const got = guarded.deltas[0].record.portalPageBy;
    same(p.name, [(got || {}).id || null, stamped], [want, []]);
    return { ...p, expect: got || null };
  });
  return {
    about: 'lib/portal-refresh.js republishFailed / republishSettled / republishDue / republishTurn. Written by scripts/write-portal-republish-vectors.js; do not edit by hand. '
      + 'A failed republish waits 1 min, doubling to a 1 h cap. A refusal is an HTTP 4xx other than 408 and 429; after ' + R.REPUBLISH_GIVE_UP_AFTER
      + ' refusals in a row it stops (gaveUp, owed off); any non-refusal restarts that count. GIVEN UP stays given up until a SUCCESS: a later refusal keeps it (nothing owed), a later non-refusal is retried with the mark kept. A success settles every field. '
      + '`after` is the state after each step: owed, tries, nextAt (ms, null when none), gaveUp. '
      + '`turns`: republishTurn, asked once a page is due: `by` the computer that published it last (null: nobody known), `self` this one, `named` it has a shop name, `same` (samePrint) its shop details are those the page was built from, `seenAt` when it first saw the page owed, `phone` (owedByPhone) the page is owed for a phone\'s change: 5 minutes, not 15. '
      + '`prints`: shopPrint, the shop\'s details a page is built from as two fingerprints (the text they are made of is described in lib/portal-refresh.js). `samePrints`: samePrint. '
      + '`renews`: pagesToRenew, the ids: the shop\'s details changed, and this computer publishes its own pages once more, a few per minute. `renewTurns`: renewTurn, asked first: `last` the renewPrint this computer last finished for (kept beside the book), `now` the present one, `due` how many pages `renews` names. '
      + '`left`: republishLeft, the same input: the job page says the page wasn\'t updated and that publishing it here fixes it. '
      + '`publishes`: what publishedBy writes as portalPageBy. `merges`: two copies through Khayt Cloud; carrying it over changes no version and is no conflict. `phones`: a phone\'s copy over Wi-Fi keeps the book\'s own, and is not stamped for it.',
    giveUpAfter: R.REPUBLISH_GIVE_UP_AFTER,
    othersWaitMs: R.REPUBLISH_OTHERS_WAIT_MS,
    phoneWaitMs: R.REPUBLISH_PHONE_WAIT_MS,
    phoneExtraMs: R.REPUBLISH_PHONE_EXTRA_MS,
    phoneExtraOf: EXTRAS.map(({ for: want, ...c }) => { same(c.name, R.phoneExtraOf(c.self), want); return { ...c, ms: want }; }),
    owedByPhone: OWED_BY_PHONE.map(({ for: want, ...c }) => { same(c.name, R.owedByPhone(c.order), want); return { ...c, expect: want }; }),
    sequences,
    due,
    prints,
    samePrints,
    renews,
    renewTurns,
    turns,
    left,
    publishes,
    merges,
    phones,
  };
}

const text = JSON.stringify(build(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const now = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (now !== text) { console.error('portal-republish-vectors.json is stale: run node scripts/write-portal-republish-vectors.js'); process.exit(1); }
  console.log('portal-republish vectors ok');
} else {
  fs.writeFileSync(OUT, text);
  console.log('wrote ' + path.relative(process.cwd(), OUT));
}
