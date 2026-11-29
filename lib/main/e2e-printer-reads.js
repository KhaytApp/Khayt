'use strict';
/**
 * The e2e's stand-in for a printer's answers (KHAYT_E2E_PRINTER_READS): a JSON
 * file of { "<path>": <body> }, because an e2e has no printer and loopback is
 * refused as a printer host.
 *
 * DEAD IN A SHIPPED APP. Fake printer replies in a packaged build would let
 * anyone who can set an environment variable put words in a printer's mouth,
 * so this answers null whenever the app is packaged, whatever the variable
 * says, and main.js asks it on EVERY read, not once at start.
 *
 * @param {{ isPackaged: boolean, env: object }} where
 * @returns {string|null} the file to read, or null to ask the real printer
 */
function standInFile(where) {
  if (!where || where.isPackaged !== false) return null;   // anything but an explicit unpackaged build: the printer
  const f = where.env && where.env.KHAYT_E2E_PRINTER_READS;
  return typeof f === 'string' && f.trim() ? f : null;
}

/** A reader over the stand-in file: (path) → body, throwing like a printer that has no such path. */
function standInReader(file, readFile) {
  return async (p) => {
    const all = JSON.parse(await readFile(file, 'utf8'));
    if (!all || typeof all !== 'object' || !Object.prototype.hasOwnProperty.call(all, p)) throw new Error('Printer answered HTTP 404');
    return all[p];
  };
}

module.exports = { standInFile, standInReader };
