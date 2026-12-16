'use strict';
(function (global) {

/**
 * Where a model came from, and what its licence lets a shop do with it.
 *
 * ── WHY A SHOP NEEDS THIS ─────────────────────────────────────────────────
 *
 * A print shop's library holds two very different things: work it made or was
 * commissioned for, and models it downloaded. They look identical in a grid,
 * and the difference decides whether a print can be SOLD. Most of what is on
 * the model sites is Creative Commons, and a large share of that is
 * NonCommercial — which is exactly the licence that makes selling a print of it
 * a breach rather than a favour.
 *
 * Khayt recorded neither. A model arrived with a filename and nothing else.
 *
 * ── UNKNOWN IS NOT NO ─────────────────────────────────────────────────────
 *
 * The important design decision here, and the easy one to get wrong. A shop
 * that has not filled this in yet must not be told it may not sell its own
 * work, and must not be told it may either. `sellable` answers `true`, `false`,
 * or `null` — and `null` means nobody has said, which is a different sentence
 * on screen and a different colour beside it.
 *
 * PURE: no store, no DOM, no clock.
 */

const str = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * The licences a downloaded model actually carries, and what each permits.
 *
 * `commercial` is the shop's question — may a print of this be sold. `share`
 * is whether a modified version must carry the same licence, which matters the
 * moment a shop remixes something. `derivatives` is whether it may be modified
 * at all: an ND model may be printed and sold under some readings and may not
 * be altered, so it is kept separate rather than folded into `commercial`.
 */
const LICENCES = [
  { id: 'own',       commercial: true,  attribution: false, derivatives: true,  share: false },
  { id: 'cc0',       commercial: true,  attribution: false, derivatives: true,  share: false },
  { id: 'cc-by',     commercial: true,  attribution: true,  derivatives: true,  share: false },
  { id: 'cc-by-sa',  commercial: true,  attribution: true,  derivatives: true,  share: true  },
  { id: 'cc-by-nd',  commercial: true,  attribution: true,  derivatives: false, share: false },
  { id: 'cc-by-nc',  commercial: false, attribution: true,  derivatives: true,  share: false },
  { id: 'cc-by-nc-sa', commercial: false, attribution: true, derivatives: true, share: true  },
  { id: 'cc-by-nc-nd', commercial: false, attribution: true, derivatives: false, share: false },
  // A model site's own terms (MakerWorld's and Printables' "Standard Digital
  // File License"): print it for yourself; selling a printed copy — "in any
  // way whatsoever in which you charge money" — needs the designer's
  // permission, which is `commercial` once bought. Not Creative Commons.
  { id: 'sdfl',      commercial: false, attribution: false, derivatives: true,  share: false },
  // "For personal use only", in the designer's own words and under no named
  // licence: no sale, the same warning as NonCommercial.
  { id: 'personal',  commercial: false, attribution: false, derivatives: true,  share: false },
  // Bought from the designer, which overrides whatever the free licence said.
  { id: 'commercial', commercial: true, attribution: false, derivatives: true,  share: false },
  // Terms of the designer's own, written in `licenceNote`. Khayt cannot read
  // them, so it never answers "may be sold" for one: `commercial` and
  // `derivatives` are null — RECORDED, but unanswered — and the sale screens
  // show the note instead of a verdict (`customTerms`).
  { id: 'custom',    commercial: null,  attribution: false, derivatives: null,  share: false },
];

/** The longest `licenceNote` kept, in UTF-16 units (what `slice` counts). */
const NOTE_MAX = 500;

/**
 * A licence note as it is kept: trimmed, then cut to NOTE_MAX UTF-16 units,
 * stepping back one unit when the cut would leave half of a surrogate pair
 * (an emoji split in two). The Mac's `ModelLicence.capNote` is the same rule.
 */
function capNote(note) {
  let out = str(note).slice(0, NOTE_MAX);
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xD800 && last <= 0xDBFF) out = out.slice(0, -1);
  return out;
}

const byId = (id) => LICENCES.find((l) => l.id === str(id).toLowerCase()) || null;

/** Every licence, for a menu. Order is the order above: permissive first. */
function list() { return LICENCES.map((l) => ({ ...l })); }

/**
 * May a shop sell a print of this?
 *
 * @returns {boolean|null} `null` when nobody has recorded a licence — which is
 *   not the same as "no", and must not be shown as one.
 */
function sellable(licence) {
  const found = byId(licence);
  return found ? found.commercial : null;
}

/** Must the designer be credited when it is shown or sold? */
function needsAttribution(licence) {
  const found = byId(licence);
  return found ? found.attribution : false;
}

/** May it be modified — rescaled, remixed, cut up? */
function allowsDerivatives(licence) {
  const found = byId(licence);
  return found ? found.derivatives : null;
}

/**
 * What a shop should be told about one model, in facts rather than a sentence.
 *
 * `known` false means the record says nothing, and every other field is a
 * `null` the caller must not render as a refusal.
 */
function standing(record) {
  const r = record || {};
  const licence = str(r.licence).toLowerCase();
  const found = byId(licence);
  return {
    known: !!found,
    licence: found ? found.id : '',
    source: str(r.source),
    sellable: found ? found.commercial : null,
    attribution: found ? found.attribution : false,
    derivatives: found ? found.derivatives : null,
    share: found ? found.share : false,
  };
}

/**
 * The models a shop may NOT sell a print of.
 *
 * Only the ones actually recorded as non-commercial. A library where nothing
 * has been filled in returns an empty list rather than all of it — a warning
 * about every model is a warning nobody reads.
 */
function notForSale(records) {
  return (Array.isArray(records) ? records : []).filter((r) => sellable(r && r.licence) === false);
}

/**
 * Whether a BOUGHT licence has run out on `today` (`YYYY-MM-DD`).
 *
 * A designer's commercial licence is usually a subscription — a Patreon
 * merchant tier, a shop plan — and it covers sales only while it is paid. So a
 * `commercial` record may carry `licenceExpires`, the last day it covers, and
 * the day after it the model is no longer for sale. A Creative Commons licence
 * does not expire, and a record with no date, or one this cannot read, is
 * taken at its word rather than guessed at.
 */
function expired(record, today) {
  const r = record || {};
  if (str(r.licence).toLowerCase() !== 'commercial') return false;
  const until = str(r.licenceExpires);
  const day = str(today);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  return until < day;
}

/**
 * May a print of this be sold TODAY — `sellable`, and a bought licence that
 * has lapsed is a no. Still three-valued: `null` when nobody has said.
 */
function sellableOn(record, today) {
  const yes = sellable(record && record.licence);
  return yes === true && expired(record, today) ? false : yes;
}

/**
 * The models behind a sale that may not be sold today, in the order asked.
 *
 * `ids` are the library ids a job's parts or a product's parts point at;
 * `records` is the library. Only models recorded as not for sale come back —
 * `not-commercial`, or `expired` for a bought licence past its date. A model
 * nobody has filled in is NOT a problem here, for the reason this module
 * exists: unknown is not no, and a warning on every sale is one nobody reads.
 */
function saleProblems(ids, records, today) {
  const list = Array.isArray(records) ? records : [];
  const seen = new Set();
  const out = [];
  for (const id of Array.isArray(ids) ? ids : []) {
    const key = str(id);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const r = list.find((x) => x && str(x.id) === key);
    if (!r) continue;
    const plain = sellable(r.licence);
    if (plain === false) out.push({ id: key, name: str(r.name) || str(r.originalName), licence: str(r.licence).toLowerCase(), reason: 'not-commercial' });
    else if (plain === true && expired(r, today)) out.push({ id: key, name: str(r.name) || str(r.originalName), licence: 'commercial', reason: 'expired', until: str(r.licenceExpires) });
  }
  return out;
}

/**
 * Remixes whose ORIGINAL may not be sold, where the remix itself says nothing
 * that settles it.
 *
 * A remix carries its parent's terms (NC stays NC). So a model whose
 * `remixOf` names a library model — matched by its page address, `sourceUrl`,
 * ignoring case and a trailing slash — that is not for sale is a problem too,
 * unless the remix is the shop's to sell (`commercial`, bought) or already a
 * problem by itself. An original that is not in the library is not guessed at.
 * Comes back as `reason: 'remix'` with `until` = the original's name. Kept in
 * step with `Shop.remixProblems` in the Mac's Shop+Library.swift.
 */
function remixProblems(ids, records) {
  const list = Array.isArray(records) ? records : [];
  const url = (v) => str(v).toLowerCase().replace(/\/+$/, '');
  const title = (r) => str(r.name) || str(r.originalName) || str(r.id);
  const seen = new Set();
  const out = [];
  for (const id of Array.isArray(ids) ? ids : []) {
    const key = str(id);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const r = list.find((x) => x && str(x.id) === key);
    if (!r) continue;
    const parentUrl = url(r.remixOf);
    if (!parentUrl || sellable(r.licence) === false || str(r.licence).toLowerCase() === 'commercial') continue;
    const parent = list.find((x) => x && str(x.id) !== key && url(x.sourceUrl) === parentUrl);
    if (!parent || sellable(parent.licence) !== false) continue;
    out.push({ id: key, name: title(r), licence: str(parent.licence).toLowerCase(), reason: 'remix', until: title(parent) });
  }
  return out;
}

/**
 * "CC BY-SA" for `cc-by-sa`: how a credit line names the licence.
 */
function licenceName(id) {
  const key = str(id).toLowerCase();
  return key.startsWith('cc-') ? 'CC ' + key.slice(3).toUpperCase() : key.toUpperCase();
}

/**
 * The models behind a sale whose licence asks for the designer's credit
 * wherever a print is sold (every CC BY licence), in the order asked.
 *
 * Each comes back with `line`, the credit a listing carries:
 * `“Dragon” — Ana (CC BY), https://…`. No word of any language is in it,
 * because it goes into whichever language the listing is written in. Kept in
 * step with `ModelLicence.credits` in the Mac's KhaytCore.
 */
function credits(ids, records) {
  const list = Array.isArray(records) ? records : [];
  const seen = new Set();
  const out = [];
  for (const id of Array.isArray(ids) ? ids : []) {
    const key = str(id);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const r = list.find((x) => x && str(x.id) === key);
    const found = r ? byId(r.licence) : null;
    if (!found || !found.attribution) continue;
    const name = str(r.title) || str(r.name) || str(r.originalName);
    const source = str(r.source);
    const isAddress = source.toLowerCase().startsWith('http');
    const url = str(r.sourceUrl) || (isAddress ? source : '');
    const designer = isAddress ? '' : source;
    let line = `“${name}”`;
    if (designer) line += ` — ${designer}`;
    line += ` (${licenceName(found.id)})`;
    if (url) line += `, ${url}`;
    out.push({ id: key, name, designer, licence: found.id, url, line });
  }
  return out;
}

/**
 * The models behind a sale whose licence is `custom`, each with the shop's
 * own note on its terms (trimmed, at most NOTE_MAX), in the order asked. A
 * custom licence is never "may be sold" and never "may not": the screen shows
 * the note so the person selling reads the terms themselves. Kept in step
 * with `ModelLicence.customTerms` in the Mac's KhaytCore.
 */
function customTerms(ids, records) {
  const list = Array.isArray(records) ? records : [];
  const seen = new Set();
  const out = [];
  for (const id of Array.isArray(ids) ? ids : []) {
    const key = str(id);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const r = list.find((x) => x && str(x.id) === key);
    if (!r || str(r.licence).toLowerCase() !== 'custom') continue;
    out.push({ id: key, name: str(r.name) || str(r.originalName), note: capNote(r.licenceNote) });
  }
  return out;
}

// ── A designer's whole catalogue (Mac parity, Dec 2026) ─────────────────────
//
// A designer's commercial licence — a Patreon merchant tier, a shop plan — very
// often covers everything they made, not one model. The Mac's licence proof
// sheet can record one proof for all of them (Shop.sameDesigner /
// setLicenceProof in mac/…/Shop+Library.swift); these are the same rules, here
// so the desktop agrees with it to the letter.

/**
 * A comparison key for a designer name: trimmed, case-insensitive, and blind to
 * EVERY combining mark, not only the Latin accents. An Arabic name is written
 * with or without its vowel marks (مُحَمَّد and محمد are one designer), and the
 * Mac compares with .diacriticInsensitive, which folds them; stripping only
 * U+0300–036F left an Arabic shop's catalogue licence covering fewer models here
 * than on the Mac. test/fixtures/licence-proof-vectors.json holds both apps to it.
 */
function designerKey(s) {
  return str(s).trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * The OTHER library models by the designer `record` names, that one bought
 * licence could cover: the same `source` (a name, not a web address), never the
 * record itself, never the shop's own work (`licence: own`). Empty when the
 * record names no designer.
 */
function sameDesigner(record, records) {
  const designer = str(record && record.source).trim();
  if (!designer || /^http/i.test(designer)) return [];
  const key = designerKey(designer);
  return (Array.isArray(records) ? records : []).filter((r) =>
    r && r !== record && r.id !== (record && record.id)
    && str(r.licence).toLowerCase() !== 'own'
    && designerKey(r.source) === key);
}

/**
 * A proof link: http(s), a HOST, then an optional port and path, no spaces.
 * The host is what makes it a page the shop can open: 'http://:80' and
 * 'https://user@/x' have none, and the Mac (URL + host) refuses them too. A
 * regex, not `new URL`: the Mac's JavaScriptCore has no URL global.
 */
const LINK = /^https?:\/\/(?:[^\s/?#@]*@)?(?:\[[0-9a-f:.]+\]|[^\s/?#@:[\]]+)(?::\d*)?(?:[/?#]\S*)?$/i;

/**
 * Why a licence proof cannot be saved, or null. `widen` is how many OTHER
 * models it would also cover: widening turns NonCommercial and personal-use
 * models sellable, so it needs a code or a page — an end date alone proves
 * nothing. The link must be http(s); the date YYYY-MM-DD and a real day.
 */
function licenceProofProblem({ code, url, expires, widen }) {
  const c = str(code).trim(); const u = str(url).trim(); const e = str(expires).trim();
  if (u && !LINK.test(u)) return 'bad_link';
  if (e) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(e);
    // A real day: Date.UTC rolls 2027-02-30 over to March, so the parts must survive the round trip.
    const d = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (!d || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return 'bad_date';
  }
  if (widen > 0 && !c && !u) return 'whole_needs_proof';
  return null;
}

/**
 * One record's share of a licence proof: it becomes `commercial` (bought from
 * the designer, which overrides the free licence everywhere a sale asks) and
 * carries the proof. Empty fields are written as '' rather than deleted, so a
 * sync merge cannot bring an old value back from an older copy.
 */
function applyLicenceProof(record, { code, url, expires }, now) {
  record.licence = 'commercial';
  record.licenceCode = str(code).trim();
  record.licenceUrl = str(url).trim();
  record.licenceExpires = str(expires).trim();
  record.updatedAt = typeof now === 'number' ? now : Date.now();
  return record;
}

const api = { LICENCES, sameDesigner, licenceProofProblem, applyLicenceProof, designerKey, NOTE_MAX, capNote, customTerms, list, sellable, needsAttribution, allowsDerivatives, standing, notForSale,
              expired, sellableOn, saleProblems, remixProblems, licenceName, credits };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytModelLicence = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
