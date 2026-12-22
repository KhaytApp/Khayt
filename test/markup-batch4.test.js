'use strict';
// #128, fourth area: six small screens on html`…`. Values are text once; the pieces built by helpers
// (the slot map, the accent options, the plan rows) stay elements, never escaped into text or joined
// with commas; an attribute built in a branch (the out-of-stock chip's title) stays an attribute.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupDom } = require('./helpers/dom.js');

const H = '<b>&"\'x</b>';   // synthetic: every character the tag escapes

test('tour, simple mode, quote form materials, accents, payment plan and colour planner on html``', () => {
  const dom = setupDom();
  try {
    dom.loadI18n();
    for (const f of ['tax', 'pricing', 'order-money', 'order-payment', 'part-ids', 'calculator-cost', 'order-new', 'order-edit',
      'payment-plan', 'color-mix', 'color-plan', 'colour-name']) require(`../lib/${f}.js`);
    for (const f of ['format', 'currency', 'app-helpers', 'themes/registry-core']) require(`../renderer/${f}.js`);
    let modal = null;
    globalThis.openFormModal = (o) => {
      modal = document.createElement('div');
      modal.innerHTML = `<div class="modal-body">${o.bodyHtml}</div><div class="modal-footer"><button data-act="save"></button></div>`;
      document.body.appendChild(modal);
      if (o.onMount) o.onMount(modal);
    };
    globalThis.toast = () => {};
    dom.seedState({
      settings: { currency: 'SAR', mode: 'professional', quoteFormMaterials: [] }, clients: [],
      inventory: [
        { id: 'f1', material: 'PLA ' + H, color: '#ff0000', colourVariant: 'Red', weight: 1000, cost: 80 },
        { id: 'f2', material: 'PLA ' + H, color: '#00ff00', colourVariant: 'Green', weight: 0, cost: 80 },
      ],
      printLog: [{ id: 'o1', project: 'P', price: 300, status: 'pending', date: '2026-12-01', payments: [],
        instalments: [{ id: 'r1', amount: 100, dueDate: '2026-12-20', note: H }, { id: 'r2', amount: 200, dueDate: '2027-01-20', note: '' }] }],
      printFiles: [],
    });
    // jsdom's window is not globalThis: files whose wrapper takes `window` read their helpers there.
    for (const k of Object.getOwnPropertyNames(globalThis)) {
      if (/^Khayt|^(printLog|settings|inventory|clients|openFormModal|toast|fmtMoney|fmtMoneyMinor|fmtOrderPrice|localDateStr|escapeHtml|t)$/.test(k)) dom.window[k] = globalThis[k];
    }

    // Quote form materials: the material as text; the out-of-stock chip disabled with a real title.
    require('../renderer/quote-form-materials.js');
    globalThis.renderQuoteFormMaterials();
    const qfm = document.getElementById('quoteFormMaterialsSection');
    assert.equal(qfm.querySelector('.qfm-name').textContent, 'PLA ' + H);
    const out = [...qfm.querySelectorAll('.qfm-chip')].find((c) => c.disabled);
    assert.ok(out, 'the out-of-stock chip is disabled');
    assert.ok(out.getAttribute('title') && !out.getAttribute('title').includes('"'), 'its title is an attribute, not text');
    assert.equal(typeof globalThis.KhaytQuoteFormMaterials.html(), 'string', 'the export stays a string');

    // Simple mode: the feature name as text, and the equivalent's button when there is one.
    const SM = require('../renderer/simple-mode.js');
    SM.EQUIVALENTS.__test = { line: 'sm.gated_body', name: 'sm.gated_switch' };
    const gate = document.createElement('div');
    SM.renderGated(gate, 'Feat ' + H, '__test');
    delete SM.EQUIVALENTS.__test;
    assert.ok(gate.querySelector('.sm-gate-title').textContent.includes('Feat ' + H));
    assert.ok(gate.querySelector('[data-act="sm-open-simple"]'), 'the equivalent\'s button');
    assert.equal(gate.querySelector('b'), null);

    // Accents: options, no commas between them.
    require('../renderer/themes.js');
    const sel = document.getElementById('set_accent') || document.body.appendChild(Object.assign(document.createElement('select'), { id: 'set_accent' }));
    dom.window.KhaytThemes.populateAccentSelect('khayt');
    assert.ok(sel.querySelectorAll('option').length >= 1);
    assert.ok(!/<\/option>,/.test(sel.innerHTML) && !sel.textContent.includes(','), 'joined with nothing');

    // Tour: a dialog element, the step count as text.
    require('../renderer/tour.js');
    globalThis.startTour();
    const tour = document.getElementById('khaytTourOverlay');
    assert.ok(tour, "the tour overlay"); {
      assert.ok(tour.querySelector('[role="dialog"]'));
      assert.match(tour.textContent, /1\/\d+/);
    }

    // Payment plan: one row per instalment, the note a value, no commas.
    require('../renderer/payment-plan-dialog.js');
    dom.window.openPaymentPlanDialog('o1');
    const rows = modal.querySelector('[data-pp="rows"]');
    assert.equal(rows.querySelectorAll('.pp-row').length, 2);
    assert.equal(rows.querySelector('[data-pp-note="0"]').value, H);
    assert.ok(!rows.textContent.includes('<div'), 'rows are elements');
    assert.ok(!/<\/div>,\s*<div class="js-part/.test(rows.innerHTML), 'joined with nothing');

    // Colour planner: the slot map is elements (it was joined with +, a plain string the sink escapes).
    require('../renderer/color-planner.js');
    globalThis.openColorPlanner({ id: 'p1', name: 'File', colors: [{ hex: '#ff0000', label: H, grams: 5 }, { hex: '#00ff00', grams: 3 }] });
    const map = modal.querySelector('#cpSlotMap');
    assert.ok(map.querySelector('.cp-slotmap-head') && map.querySelector('.cp-slots .cp-slot'), 'the slot map is elements');
    assert.ok(map.querySelector('.cp-slot .cs-swatch'), 'the swatch is an element');
    assert.ok(!map.textContent.includes('<div'), 'not escaped into text');
  } finally { dom.teardown(); }
});
