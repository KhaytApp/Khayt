'use strict';
(function (global) {
/**
 * Text as a search compares it: the desktop's port of the Mac's `SearchText`
 * (mac/KhaytCore/Sources/KhaytCore/SearchText.swift).
 *
 * Both sides of a search are folded first, so case, width, Latin accents,
 * Arabic short vowels and the tatweel, the alef forms (أ إ آ ٱ → ا), ة → ه,
 * ى → ي and Arabic-Indic digits (٠–٩, ۰–۹ → 0–9) do not decide what is found.
 * An Arabic shop types hamza and tā' marbūṭa inconsistently in file names,
 * tags and the search box; a search that cares which one was typed finds half
 * the shelf. A saved search written on the Mac ("احمد") must find on the
 * desktop what it finds on the Mac ("أحمد").
 *
 * Foundation's caseInsensitive/diacriticInsensitive/widthInsensitive is done
 * here as NFKD (width and composed letters apart), dropping every combining
 * mark, and lower case. The Arabic table is the Mac's, scalar for scalar.
 * test/fixtures/library-saved-searches.json `fold` holds the cases both apps
 * are tested on.
 */

const MARK = /\p{M}/gu;

function foldChar(cp) {
  if ((cp >= 0x064B && cp <= 0x065F) || cp === 0x0670 || cp === 0x0640) return '';
  if (cp === 0x0622 || cp === 0x0623 || cp === 0x0625 || cp === 0x0671) return 'ا';
  if (cp === 0x0629) return 'ه';
  if (cp === 0x0649) return 'ي';
  if (cp >= 0x0660 && cp <= 0x0669) return String.fromCharCode(cp - 0x0660 + 0x30);
  if (cp >= 0x06F0 && cp <= 0x06F9) return String.fromCharCode(cp - 0x06F0 + 0x30);
  return null;
}

/** `text` folded for comparing. */
function fold(text) {
  if (text == null) return '';
  // NFKD splits أ into ا + a combining hamza (dropped with the marks, the same
  // answer as the table); ٱ, ة, ى and the digits have no decomposition, so the
  // table below sees them as they are.
  // Lower case first: "İ".toLowerCase() adds a combining dot, which the strip then drops.
  const s = String(text).toLowerCase().normalize('NFKD').replace(MARK, '');
  let out = '';
  for (const ch of s) {
    const f = foldChar(ch.codePointAt(0));
    out += f === null ? ch : f;
  }
  return out;
}

/** Whether `text` holds `query`, both folded. An empty query matches. */
function contains(text, query) {
  return containsFolded(text, fold(String(query == null ? '' : query).trim()));
}

/** The same, for a query already folded (fold it once, not once per row). */
function containsFolded(text, foldedQuery) {
  if (!foldedQuery) return true;
  return fold(text).includes(foldedQuery);
}

const api = { fold, contains, containsFolded };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytSearchText = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
