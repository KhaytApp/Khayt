'use strict';
/** test/fixtures/material-words-vectors.json, for all apps: a part's or a job's material as it is shown, printed or sent
 *  (lib/invoice-document.js shownMaterial). Only the low-stock sign at the end of a material goes; the saved record never changes.
 *  Run: node scripts/write-material-words-vectors.js */
const fs = require('fs');
const path = require('path');
const { shownMaterial } = require('../lib/invoice-document.js');
const shown = [
  ['as the calculator saved it', 'PLA Black  \u26a0', 'PLA Black'],
  ['one space', 'PLA Black \u26a0', 'PLA Black'],
  ['the sign as a picture', 'PLA Black \u26a0\ufe0f', 'PLA Black'],
  ['a line break after it, as a list writes it', 'PLA Black  \u26a0\n    ', 'PLA Black'],
  ['no space', 'PLA\u26a0', 'PLA'],
  ['a job\'s own text joins its parts\'', 'PLA Black  \u26a0, PETG', 'PLA Black, PETG'],
  ['both parts low', 'PLA  \u26a0, PETG  \u26a0', 'PLA, PETG'],
  ['without the sign: as it is', 'PLA Black', 'PLA Black'],
  ['spaces of its own stay', ' PLA ', ' PLA '],
  ['Arabic', '\u062e\u0627\u0645\u0629 \u0633\u0648\u062f\u0627\u0621  \u26a0', '\u062e\u0627\u0645\u0629 \u0633\u0648\u062f\u0627\u0621'],
  ['the sign inside a name is the shop\'s own', 'PLA \u26a0 fragile', 'PLA \u26a0 fragile'],
  ['and at its beginning', '\u26a0 ABS', '\u26a0 ABS'],
  ['another sign stays', 'PLA \u2605', 'PLA \u2605'],
  ['nothing but the sign', '\u26a0', ''],
  ['empty', '', ''],
  ['none', null, null],
].map(([why, material, want]) => ({ why, material, want }));
const job = { id: 'J1', project: 'Vase', status: 'pending', date: '2026-12-24', material: 'PLA Black  \u26a0, PETG', parts: [{ name: 'Body', material: 'PLA Black  \u26a0' }, { name: 'Lid', material: 'PETG' }] };

const run = {
  list: (o) => require('../lib/lan-rest.js').ordersList({ printLog: [o] }, {})[0].material,
  connected: (o) => require('../lib/plugin-payload.js').valueOf({}, 'order.material', { order: o }),
  csv: (o) => { require('../lib/tax.js'); return require('../lib/csv-bundle.js').buildCsvBundle({ printLog: [o], settings: {}, clients: [], inventory: [], products: [], expenses: [] }); },
};
module.exports = { run };
if (require.main === module) {
  for (const c of shown) if (shownMaterial(c.material) !== c.want) throw new Error(c.why + ': ' + JSON.stringify(shownMaterial(c.material)));
  fs.writeFileSync(path.join(__dirname, '..', 'test/fixtures/material-words-vectors.json'), JSON.stringify({ shown, job }, null, 1) + '\n');
}
