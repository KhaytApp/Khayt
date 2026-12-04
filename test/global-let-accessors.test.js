'use strict';
/**
 * The window's state (renderer/app-state.js) is top-level `let`s: GLOBAL bindings, but NOT
 * properties of window. A module that reads `global.printLog` (its IIFE's `global` is globalThis)
 * gets undefined. On a voided job, job-page.js's "Record a refund you made…" and "New invoice" did
 * exactly that (#2960) and silently did nothing; jsdom tests did not see it because they seed the
 * state onto globalThis. app-state.js now gives such names a live accessor, as it already did for
 * settings and clients, and this holds every `global.X` / `window.X` read of a top-level let to one.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const R = path.join(__dirname, '..', 'renderer');
const state = fs.readFileSync(path.join(R, 'app-state.js'), 'utf8');
const lets = [...state.matchAll(/^let ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
const accessors = new Set([...state.matchAll(/Object\.defineProperty\(globalThis, '([\w$]+)'/g)].map((m) => m[1]));

test('a classic script\'s top-level let is not on the global object until app-state gives it an accessor', () => {
  const lines = state.split('\n').filter((l) => /^Object\.defineProperty\(globalThis, '(printLog|inventory)'/.test(l));
  assert.equal(lines.length, 2);
  const ctx = vm.createContext({});
  vm.runInContext('let printLog = [{ id: "J1" }]; let inventory = [{ id: "S1" }];', ctx);
  assert.equal(vm.runInContext('globalThis.printLog', ctx), undefined, 'as in the browser: a let is not a property');
  vm.runInContext(lines.join('\n'), ctx);
  assert.equal(vm.runInContext('globalThis.printLog[0].id', ctx), 'J1', 'read through the accessor');
  vm.runInContext('globalThis.printLog = [{ id: "J2" }]', ctx);
  assert.equal(vm.runInContext('printLog[0].id', ctx), 'J2', 'and written back to the binding');
  assert.equal(vm.runInContext('globalThis.inventory[0].id', ctx), 'S1');
});

test('every global.X / window.X read of a top-level let in the renderer has an accessor in app-state.js', () => {
  const missing = [];
  for (const f of fs.readdirSync(R).filter((x) => x.endsWith('.js') && x !== 'app-state.js')) {
    const src = fs.readFileSync(path.join(R, f), 'utf8');
    for (const name of lets) {
      const re = new RegExp(`\\b(?:global|window|globalThis)\\.${name.replace(/\$/g, '\\$')}\\b(?!\\s*=[^=])`);
      if (re.test(src) && !accessors.has(name)) missing.push(`${f}: global.${name}`);
    }
  }
  assert.deepEqual(missing, [], 'add Object.defineProperty(globalThis, NAME, …) in renderer/app-state.js, or read the binding by name');
});
