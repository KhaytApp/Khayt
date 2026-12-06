'use strict';
/**
 * What a book holds, in the counts a person checks before replacing one with another: jobs,
 * customers, products and expenses (desktop audit item 4: a restore or import used to replace the
 * book with no count at all). Pure; reads only the lengths of the lists, so it never needs a
 * secret decrypted. A list that is not a list counts 0.
 */
(function (global) {
  const len = (v) => (Array.isArray(v) ? v.length : 0);
  function summarize(book) {
    const b = book && typeof book === 'object' && !Array.isArray(book) ? book : {};
    return { jobs: len(b.printLog), customers: len(b.clients), products: len(b.products), expenses: len(b.expenses) };
  }
  const api = { summarize };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytBookSummary = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
