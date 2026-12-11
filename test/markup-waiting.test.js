'use strict';
// The waiting list on html`…` (#128): a value is text once, the icons stay markup (renderer/icons.js
// iconHtml), and a record id is escaped into its attribute like every other value.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupDom } = require('./helpers/dom.js');

const H = '<b>&"\'x</b>';   // synthetic: every character the tag escapes

test('the waiting list and its funnel: names as text, icons as SVG, an id with a quote kept whole', () => {
  const dom = setupDom();
  try {
    dom.loadI18n();
    for (const f of ['../lib/intake-queue.js', '../renderer/format.js', '../renderer/currency.js', '../renderer/app-helpers.js', '../renderer/icons.js']) require(f);
    dom.seedState({
      settings: { currency: 'SAR', mode: 'professional' },
      clients: [{ id: 'c1', nameEn: 'Ann ' + H }],
      waitingList: [
        { id: 'w"1', project: H, clientId: 'c1', notes: H, priority: 'urgent', status: 'reminded', estimatedValue: 120, addedAt: '2026-12-01T00:00:00Z' },
        { id: 'w2', project: 'Plain', priority: 'low', status: 'active', addedAt: '2026-12-02T00:00:00Z' },
      ],
      waitingListHistory: [{ id: 'h1', status: 'converted', project: 'x', estimatedValue: 50 }],
    });
    globalThis.renderWaitingOnlinePanel = () => {};
    dom.window.KhaytIcons = globalThis.KhaytIcons;
    require('../renderer/waiting-list.js');
    globalThis.renderWaitingList();

    const list = document.querySelector('#waitingListSection');
    const items = list.querySelectorAll('.waiting-item');
    assert.equal(items.length, 2, 'rows joined with nothing');
    const first = items[0];
    assert.equal(first.dataset.id, 'w"1', 'the id whole, not cut at its quote');
    assert.equal(first.querySelector('[data-act="waiting-promote"]').dataset.id, 'w"1');
    assert.ok(first.querySelector('.waiting-item-project').textContent.startsWith(H));
    assert.equal(first.querySelector('.waiting-item-notes').textContent, H);
    assert.ok(first.querySelector('.waiting-item-client').textContent.includes('Ann ' + H));
    assert.equal(list.querySelector('b'), null, 'no element made from a name');
    assert.ok(first.querySelector('.pf-ico svg.khayt-ico'), 'the icons are SVG, not text');
    assert.ok(!list.textContent.includes('<svg'), 'no icon escaped into text');
    assert.match(first.querySelector('.danger').getAttribute('aria-label'), /<b>&"'x<\/b>$/);

    const funnel = document.querySelector('#waitingFunnelSection');
    assert.ok(funnel.querySelector('.card-head'));
    assert.equal(funnel.querySelectorAll('[title^="Converted"]').length, 1);
  } finally { dom.teardown(); }
});
