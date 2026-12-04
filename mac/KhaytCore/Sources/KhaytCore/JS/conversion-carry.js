/**
 * What a converted model keeps of the model it was converted from.
 *
 * A conversion writes a NEW file — retargeted to another printer, split by
 * plate, normalised — and the library imports it as a new record. That record
 * started blank: the shop's photo of the printed part, its tags, its group,
 * where it came from and under what licence were all on the original and none
 * on the copy, so converting a model the shop had already filed and
 * photographed undid that filing (Dec 4).
 *
 * The carry is an ALLOW-LIST, field by field, because most of a record is
 * about ITS file and would be a lie on another one:
 *   - never ids, hashes, sizes, the source file, parsed figures or colours —
 *     the converted file has its own, read from its own bytes;
 *   - never print history or statistics — the copy has not been printed;
 *   - never the file's own preview, vault, archive or link fields;
 *   - never stack, archive or supersede state — those are the original's.
 * What IS carried describes the MODEL rather than the file: the shop's photo
 * (which every screen already prefers over a file's embedded preview), tags,
 * group, category, material, the favourite mark, the tested notes, and where
 * it came from (source, licence, MakerRun).
 *
 * The converted record's own values win: a field is filled only where the
 * new record has nothing. `{ retargeted: true }` (converted for another
 * printer) leaves the tested notes behind: they describe the old slice.
 * Tags are the one merge, compared without case — the copy's first, then
 * the original's, each once.
 *
 * Shared, so any app that files a conversion as a NEW record uses one rule:
 * `carryOver` is the whole of it, and the app only reads the two records and
 * writes the result.
 *
 * HOW EACH APP FILES A CONVERSION (Dec 2026; which shape to keep is Turki's
 * call): the Mac makes a NEW model per conversion (single, plates, batch) and
 * carries onto it with this rule. The desktop keeps a conversion made from a
 * library model INSIDE that model (`converted[]`, renderer/printfiles.js
 * attachConverted), so nothing leaves it; its new-record path
 * (importConvertedAsNew) only takes files with no library original (from
 * disk, STL, cloud), which have nothing to carry.
 */
(function (global) {
'use strict';

/** Strings carried as they are, trimmed and bounded. */
const TEXT = Object.freeze({
  group: 200, folder: 200, category: 120, material: 120, testedNotes: 4000,
  source: 300, sourceUrl: 2000, sourceSite: 200, remixOf: 2000, sourceLicenceText: 4000,
  sourceNote: 2000, licence: 120, licenceCode: 200, licenceUrl: 2000, licenceExpires: 40,
});

/** Every field this module may write. Anything else is left alone. */
const CARRIED = Object.freeze(['userPhoto', 'tags', 'favorite', 'makerrun', ...Object.keys(TEXT)]);

/** A photo is carried only as the inline picture the store keeps. */
const PHOTO_RE = /^data:image\/(?:jpeg|jpg|png|webp|heic|gif);base64,/i;
/** The store's own ceiling on an inline photo would be the import's; this one
 *  only stops a damaged value being copied into a second record. */
const PHOTO_MAX = 12 * 1024 * 1024;
const TAG_MAX = 80;
const TAGS_MAX = 100;

function isObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

function cleanText(v, max) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

/** A tag's identity: tags compare without case, as every screen does. */
function tagKey(t) { return t.toLocaleLowerCase(); }

/** Cleaned tags, each once ignoring case, the first spelling kept. */
function cleanTags(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  const seen = new Set();
  for (const t of v) {
    const s = cleanText(t, TAG_MAX);
    if (s && !seen.has(tagKey(s))) { seen.add(tagKey(s)); out.push(s); }
  }
  return out;
}

function cleanPhoto(v) {
  return typeof v === 'string' && v.length <= PHOTO_MAX && PHOTO_RE.test(v) ? v : null;
}

function cleanMakerrun(v) {
  if (!isObject(v) || typeof v.slug !== 'string' || !v.slug.trim()) return null;
  return {
    slug: v.slug.trim().slice(0, 200),
    license: typeof v.license === 'string' ? v.license.slice(0, 120) : null,
    creator: typeof v.creator === 'string' ? v.creator.slice(0, 120) : null,
  };
}

/** Nothing there: absent, null, blank, false or an empty list. */
function isEmpty(v) {
  return v === undefined || v === null || v === false
    || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && v.length === 0);
}

/**
 * The converted record with the original's model details filled in.
 * Returns `{ record, carried }`: a new object (neither input is changed) and
 * the names of the fields it filled, in `CARRIED` order. Not a record either
 * side → the converted one back as it was, carrying nothing.
 */
function carryOver(original, converted, options) {
  if (!isObject(converted)) return { record: converted, carried: [] };
  const record = Object.assign({}, converted);
  const carried = [];
  if (!isObject(original)) return { record, carried };
  // Retargeted to another printer: the tested notes were about the OLD
  // slice — its settings, its supports — and would mislead on this one.
  const retargeted = !!(options && options.retargeted);

  const photo = cleanPhoto(original.userPhoto);
  if (photo && isEmpty(record.userPhoto)) { record.userPhoto = photo; carried.push('userPhoto'); }

  const mine = cleanTags(record.tags);
  const have = new Set(mine.map(tagKey));
  const theirs = cleanTags(original.tags).filter((t) => !have.has(tagKey(t)));
  if (theirs.length) {
    record.tags = mine.concat(theirs).slice(0, TAGS_MAX);
    carried.push('tags');
  }

  if (original.favorite === true && isEmpty(record.favorite)) { record.favorite = true; carried.push('favorite'); }

  const mr = cleanMakerrun(original.makerrun);
  if (mr && isEmpty(record.makerrun)) { record.makerrun = mr; carried.push('makerrun'); }

  for (const key of Object.keys(TEXT)) {
    if (key === 'testedNotes' && retargeted) continue;
    const v = cleanText(original[key], TEXT[key]);
    if (v && isEmpty(record[key])) { record[key] = v; carried.push(key); }
  }
  return { record, carried };
}

const api = { carryOver, CARRIED };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytConversionCarry = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
