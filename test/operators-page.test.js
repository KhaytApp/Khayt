'use strict';
// Settings › Team & Access: the people are there when the page opens, and its sentences agree with each other.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

const SETTINGS = fs.readFileSync(path.join(__dirname, '../renderer/settings.js'), 'utf8');

function page({ operators = [], settings = {} }) {
  const dom = setupDom('<div id="operatorsList"></div><div id="operatorLockSection"></div>');
  dom.loadI18n();
  dom.seedState({ operators, settings: { currency: 'SAR', ...settings } });
  globalThis.KhaytOperators = require('../lib/operators.js');
  Object.assign(globalThis, { html: (globalThis.KhaytHtml || require('../lib/html-tag.js')).html });
  delete require.cache[require.resolve('../renderer/ops-locations.js')];
  Object.assign(globalThis, require('../renderer/ops-locations.js'));
  const at = SETTINGS.indexOf('function renderOperatorLockSettings()');
  (0, eval)(SETTINGS.slice(at, SETTINGS.indexOf('\n}\n', at) + 3) + '\nglobalThis.renderOperatorLockSettings = renderOperatorLockSettings;');
  globalThis.renderOperatorsList(); globalThis.renderOperatorLockSettings();
  const said = [document.querySelector('#operatorsList').textContent, document.querySelector('#operatorLockSection').textContent];
  dom.teardown();
  return said;
}
const NOOR = { id: 'O1', name: 'Noor', role: 'Owner', roleKey: 'owner', active: true, pinHash: 'x' };

test('opening Settings draws the people, not only a change to them', () => {
  const at = SETTINGS.indexOf('function loadSettingsIntoForm');
  const body = SETTINGS.slice(at, SETTINGS.indexOf('\n}\n', at));
  assert.match(body, /renderOperatorsList\(\);/);
  assert.match(page({ operators: [NOOR] })[0], /Noor/);
});

test('nobody yet: it says operators, not printers', () => {
  assert.equal(page({})[0].trim(), 'No operators yet.');
});

test('the lock on and nobody signed in never says that everything is open', () => {
  const [, on] = page({ operators: [NOOR], settings: { operatorLockEnabled: true } });
  assert.match(on, /The lock is on and nobody is signed in/);
  assert.doesNotMatch(on, /all features accessible/);
  assert.match(page({ operators: [NOOR] })[1], /all features accessible/);
  assert.match(page({ operators: [NOOR], settings: { operatorLockEnabled: true, activeOperatorId: 'O1' } })[1], /Active operator: Noor/);
});
