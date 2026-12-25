#!/usr/bin/env node
/**
 * E2E: the calculator's own example (150 g, 5.5 h) is no part of a job made from something else.
 *
 * Right after a start the form still holds it, and every road that filled the cart saved it as a second part:
 * a job of 16.00, copied, became a quote of 198.65. Each road here runs in an app of its own, because the form
 * is empty once a job was saved. A quote from the example alone, and one figure touched, stay as they were.
 *
 * Requires display (use xvfb-run on Linux CI).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dismissWizard, launchApp, makeUserDataDir } from './e2e/helpers.mjs';

async function open(dir) {
  const app = await launchApp(dir);
  await dismissWizard(app.window);
  return app;
}

/** A shop with one spool, one finished job, one product, one template. */
const fill = (w) => w.evaluate(async () => {
  settings.lang = 'en'; i18n.set('en'); settings.firstRun = false; settings.firstRunDone = true;
  settings.mode = 'professional'; settings.defaultMargin = 100; applyMode();
  const none = { wearRate: 0, powerDraw: 0, elecRate: 0, prepTime: 0, postTime: 0, laborRate: 0, failureRate: 0 };
  const part = { ...none, id: 'P1', name: 'One', qty: 1, material: 'PLA', filamentId: 'B', printWeight: 100, printTime: 1,
    spoolWeight: 1000, spoolCost: 80, baseCost: 8, unitCost: 8 };
  inventory.length = 0; inventory.push({ id: 'B', material: 'PLA', color: '#000000', cost: 80, weight: 900, spoolWeight: 1000 });
  products.length = 0; products.push({ id: 'PLAIN', name: 'Plain', parts: [{ ...part, id: 'A' }] },
    { id: 'OWN', name: 'Own price', priceOverride: 50, parts: [{ ...part, id: 'C' }] });
  templates.length = 0; templates.push({ id: 'T1', name: 'Template', build: [{ ...part, id: 'D' }], margin: 100 });
  printLog.unshift({ id: 'J1', project: 'Old job', status: 'completed', date: '2026-12-20', price: 16, costBasis: 8,
    paymentStatus: 'paid', paidAmount: 16, printTime: 1, parts: [part] });
  saveAll(); await flushSave();
});
const type = (w, id, v) => w.evaluate(([i, x]) => {
  const e = document.getElementById(i); e.value = x; e.dispatchEvent(new Event('input', { bubbles: true }));
}, [id, v]);

const copy = (w) => w.evaluate(() => duplicateOrder('J1'));
const ROADS = [
  { name: 'a copied job', go: copy, parts: 1, price: 16 },
  { name: 'a reprint', go: (w) => w.evaluate(() => createLinkedReprint(printLog.find((o) => o.id === 'J1'), 'manual', 'billable')), parts: 1 },
  { name: 'a product', go: (w) => w.evaluate(() => quoteFromProduct('PLAIN')), parts: 1 },
  { name: 'a product with its own price', go: (w) => w.evaluate(() => quoteFromProduct('OWN')), parts: 1, price: 50 },
  { name: 'a quote template', parts: 1, price: 16, go: (w) => w.evaluate(() => {
    switchTab('calculator-tab');
    const s = document.getElementById('quoteTplSelect');
    if (![...s.options].some((o) => o.value === 'T1')) s.add(new Option('Template', 'T1'));
    s.value = 'T1'; loadQuoteTemplate();
  }) },
  { name: 'a cart brought back at the start', go: copy, again: true, parts: 1, price: 16 },
  { name: 'a copied job, then 40 g typed', go: copy, then: (w) => type(w, 'printWeight', '40'), parts: 2 },
  { name: 'a copied job, then a name typed', go: copy, then: (w) => type(w, 'partName', 'Mine'), parts: 2 },
  { name: 'a copied job, then 150 typed over 150', go: copy, then: (w) => type(w, 'printWeight', '150'), parts: 2 },
  { name: 'a copied job, 150 typed over 150, and a restart', go: copy, before: (w) => type(w, 'printWeight', '150'), again: true, parts: 2 },
  { name: 'a copied job, the form emptied, then 150 g and 5.5 h typed', go: copy, parts: 2, then: async (w) => {
    await type(w, 'printWeight', ''); await type(w, 'printTime', '');
    await type(w, 'printWeight', '150'); await type(w, 'printTime', '5.5');
  } },
  { name: 'a copied job, the form emptied, and a restart', go: copy, again: true, parts: 1, price: 16, before: async (w) => {
    await type(w, 'printWeight', ''); await type(w, 'printTime', '');
  } },
  { name: 'a copied job, then a spool chosen', go: copy, parts: 1, price: 16, then: (w) => w.evaluate(() => {
    const s = document.getElementById('filamentSelect'); s.value = 'B'; s.dispatchEvent(new Event('change', { bubbles: true }));
  }) },
  { name: 'the example alone', go: (w) => w.evaluate(() => switchTab('calculator-tab')), parts: 1, weight: 150 },
];

for (const road of ROADS) {
  const dir = makeUserDataDir();
  let app;
  try {
    app = await open(dir);
    await fill(app.window);
    await road.go(app.window);
    await app.window.waitForTimeout(1000);
    if (road.before) await road.before(app.window);
    if (road.again) {
      await app.window.evaluate(async () => { saveBuildDraft(); await flushSave(); });
      await app.window.waitForTimeout(1000);
      await app.electronApp.close();
      app = await open(dir);
      await app.window.waitForFunction(() => currentBuild.length === 1);
    }
    if (road.then) await road.then(app.window);
    await app.window.evaluate(() => document.getElementById('btnSaveAsQuote').click());
    await app.window.waitForFunction(() => printLog.some((o) => o.id !== 'J1'), null, { timeout: 15000 });
    const made = await app.window.evaluate(() => {
      const o = printLog.find((x) => x.id !== 'J1');
      return { price: o.price, weights: o.parts.map((p) => p.printWeight) };
    });
    assert.equal(made.weights.length, road.parts, `${road.name}: ${JSON.stringify(made)}`);
    if (road.price) assert.equal(made.price, road.price, road.name);
    if (road.weight) assert.deepEqual(made.weights, [road.weight], road.name);
    console.log('  ok —', road.name);
  } finally {
    if (app) await app.electronApp.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
console.log('e2e-calculator-example: ok (%d roads)', ROADS.length);
