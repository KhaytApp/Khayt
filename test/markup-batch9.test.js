'use strict';
// #128, ninth area: the quote pay link (renderer/quote-pay-link.js), Settings › Connectors
// (renderer/plugins.js) and the expenses screen (renderer/expenses.js) on the html`` tag. The real files
// are drawn in the app's own page (jsdom) with hostile values: nothing a value holds becomes markup, the
// words still read, and the attribute fragments (checked, lang, data-outdated, data-kid) stay attributes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupDom } = require('./helpers/dom.js');

const H = `<img src=x onerror=alert(1)>"'&`;
const noInjected = (root, label) => {
  assert.equal(root.querySelectorAll('img').length, 0, label + ': no element from a value');
  assert.equal(root.querySelectorAll('[onerror]').length, 0, label + ': no handler from a value');
};

test('expenses: the table, the summary, the budgets and the recurring strip escape every value', () => {
  const dom = setupDom();
  try {
    dom.loadI18n();
    require('../lib/expense-book.js');
    require('../renderer/format.js');
    require('../renderer/currency.js');
    require('../lib/order-status.js');
    require('../renderer/app-helpers.js');
    dom.seedState({
      settings: { currency: 'SAR', expBudgets: { tools: 5 } },
      expenses: [
        { id: 'E1' + H, date: '2026-11-03', category: 'tools', amount: 10, note: 'note' + H, recurring: 'monthly', nextDue: '2026-11-01', editedAt: '2026-11-04T10:00:00Z', receiptPath: '/r/' + H + '.pdf' },
        { id: 'E2', date: '2026-11-04', category: 'tools', amount: 7, note: 'plain' },
      ],
    });
    globalThis.expRangeFilter = 'all';
    const E = require('../renderer/expenses.js');
    (E.renderExpenses || globalThis.renderExpenses)();
    const doc = globalThis.document;
    const body = doc.querySelector('#expenseTable tbody');
    noInjected(body, 'table');
    assert.equal(body.querySelectorAll('tr[data-expense-id]').length, 2, 'two rows, not one joined string');
    assert.ok(body.textContent.includes('note' + H), 'the note reads as written');
    assert.equal(body.querySelector('tr[data-expense-id]').getAttribute('data-expense-id').startsWith('E'), true);
    assert.ok([...body.querySelectorAll('[data-act="open-receipt"]')].some((b) => b.getAttribute('data-path') === '/r/' + H + '.pdf'), 'the path survives as an attribute');
    assert.ok(!body.textContent.includes(','), 'no commas from an array set as text');
    const summary = doc.getElementById('expenseSummary');
    if (summary) { noInjected(summary, 'summary'); assert.ok(summary.querySelector('.exp-budget-bar'), 'the budget bar is markup'); }
    const budgets = doc.getElementById('expenseBudgetSection');
    if (budgets) { noInjected(budgets, 'budgets'); assert.ok(budgets.querySelector('tbody tr'), 'a budget row'); }
    // The recurring strip: the due copy's note.
    globalThis.expenses = [{ id: 'R1', date: '2026-10-01', category: 'tools', amount: 3, note: 'rent' + H, recurring: 'monthly', nextDue: '2026-01-01' }];
    globalThis.localDateStr = () => '2026-12-11';
    if (typeof globalThis.renderRecurringStrip === 'function' && doc.getElementById('recurringStrip')) {
      globalThis.renderRecurringStrip();
      const strip = doc.getElementById('recurringStrip');
      noInjected(strip, 'strip');
      assert.ok(strip.textContent.includes('rent'), 'the note reads');
    }
  } finally { dom.teardown(); }
});

test('expenses: an empty book still says so in a real row', () => {
  const dom = setupDom();
  try {
    dom.loadI18n();
    require('../lib/expense-book.js');
    require('../renderer/format.js');
    require('../renderer/currency.js');
    require('../lib/order-status.js');
    require('../renderer/app-helpers.js');
    dom.seedState({ settings: { currency: 'SAR' }, expenses: [] });
    delete require.cache[require.resolve('../renderer/expenses.js')];
    const E = require('../renderer/expenses.js');
    (E.renderExpenses || globalThis.renderExpenses)();
    assert.ok(globalThis.document.querySelector('#expenseTable tbody td.empty-state'));
  } finally { dom.teardown(); }
});

function payLinkPage(extra) {
  const dom = setupDom();
  dom.seedState(Object.assign({ settings: { currency: 'SAR', quotePayLink: { storeUrl: 'https://s.example/' + H, secret: '••••', secretSetAt: '2026-11-01T00:00:00Z' } }, clients: [] }, extra || {}));
  globalThis.t = (k, v) => k + H + (v ? JSON.stringify(v) : '');
  globalThis.localeTag = () => 'en-US';
  globalThis.localName = (c) => c.name;
  globalThis.KhaytQuotePayLink = {
    stateOf: (o) => ({ state: o.__state, outdated: !!o.__outdated }),
    configured: () => true,
    sums: () => ({ total: 12345 }),
    canSendFrom: () => true,
    refOf: (o) => 'Q-' + o.id,
  };
  delete require.cache[require.resolve('../renderer/quote-pay-link.js')];
  require('../renderer/quote-pay-link.js');
  return dom;
}

test('quote pay link: the job\'s line escapes values; data-outdated is an attribute, not text', () => {
  const dom = payLinkPage();
  try {
    const doc = globalThis.document;
    const box = doc.createElement('div');
    doc.body.appendChild(box);
    const order = { id: 'J1' + H, __state: 'sent', __outdated: true, payLink: { amount: 99, issuedAt: 1765000000, expiresAt: Math.floor(Date.now() / 1000) + 86400 * 3 } };
    box.innerHTML = String(globalThis.payLinkLineHtml(order));
    noInjected(box, 'line');
    const line = box.querySelector('.qpl-line');
    assert.equal(line.getAttribute('data-outdated'), 'true');
    assert.equal(line.getAttribute('data-id'), 'J1' + H);
    assert.equal(box.querySelector('.qpl-line-host').getAttribute('data-id'), 'J1' + H);
    assert.ok(box.querySelector('.qpl-line-outdated'), 'the outdated note is markup');
    assert.ok(box.querySelector('button.qpl-btn.primary'), 'outdated: the primary button');
    assert.ok(!line.textContent.includes('data-outdated'), 'never the fragment as text');
    // Not outdated: no attribute at all.
    box.innerHTML = String(globalThis.payLinkLineHtml(Object.assign({}, order, { __outdated: false })));
    assert.equal(box.querySelector('.qpl-line').hasAttribute('data-outdated'), false);
    // No state: an empty host.
    box.innerHTML = String(globalThis.payLinkLineHtml(Object.assign({}, order, { __state: null })));
    assert.equal(box.querySelector('.qpl-line-host').children.length, 0);
  } finally { dom.teardown(); }
});

test('quote pay link: the Settings card escapes the store address; the v2 keys list is one row per key with data-kid as an attribute', async () => {
  const dom = payLinkPage();
  try {
    const doc = globalThis.document;
    let el = doc.getElementById('quotePayLinkSection');
    if (!el) { el = doc.createElement('div'); el.id = 'quotePayLinkSection'; doc.body.appendChild(el); }
    globalThis.hubAPI = { qlkStatus: async () => ({
      enabled: true, cloud: true, ok: true, state: 'current',
      mine: { kid: 'kmine' + H, short: 'mine' + H },
      keys: [{ mine: true, kid: 'kmine', created: '2026-11-01T00:00:00Z' }, { kid: 'kother' + H, short: 'oth' + H, device: 'Laptop' + H, created: '2026-11-02T00:00:00Z' }],
      pending: [{ kid: 'kask' + H, short: 'ask' + H, device: 'Phone' + H, requested: '2026-11-03T00:00:00Z' }],
    }) };
    window.hubAPI = globalThis.hubAPI;
    globalThis.renderPayLinkSettings();
    noInjected(el, 'settings');
    assert.equal(el.querySelector('#qpl_storeUrl').value, 'https://s.example/' + H);
    for (let i = 0; i < 10 && el.querySelector('#qpl_v2').hidden; i++) await new Promise((r) => setTimeout(r, 0));
    const v2 = el.querySelector('#qpl_v2');
    assert.equal(v2.hidden, false);
    noInjected(v2, 'v2');
    assert.equal(v2.querySelectorAll('.qpl-key-row').length, 3, 'the ask, my key and the other key, each its own row');
    assert.ok([...v2.querySelectorAll('[data-qpl-v2="revoke"]')].some((b) => b.getAttribute('data-kid') === 'kother' + H));
    assert.ok([...v2.querySelectorAll('[data-qpl-v2="approve"]')].some((b) => b.getAttribute('data-kid') === 'kask' + H));
    assert.ok(v2.querySelector('[data-qpl-v2="rotate"]'), 'my row\'s two buttons are buttons, not text');
    assert.ok(!v2.textContent.includes('<button'), 'never markup as text');
  } finally { dom.teardown(); }
});

test('quote pay link: the Send sheet keeps its language radios and spans as markup', () => {
  const dom = payLinkPage();
  try {
    const doc = globalThis.document;
    globalThis._escHandlerStack = [];
    globalThis.appendStackedModal = (inner) => { const d = doc.createElement('div'); d.innerHTML = String(inner); doc.body.appendChild(d); return d; };
    globalThis.printLog = [{ id: 'J9', client: 'Cl' + H, quoteAcceptedAt: '2026-11-01T00:00:00Z' }];
    Object.assign(globalThis.KhaytQuotePayLink, {
      blockers: () => [],
      linesFor: () => ({ items: [{ title: 'Part' + H, spec: 'PLA' + H, quantity: 2, unit_amount: 500, weight_grams: 12 }] }),
      totalOf: () => 1000, deliveryOnQuote: () => 0, LIFETIME_S: 86400,
    });
    globalThis.openPayLinkSheet('J9');
    const sheet = doc.querySelector('.qpl-sheet');
    noInjected(sheet, 'sheet');
    const radios = sheet.querySelectorAll('input[name="qplLang"]');
    assert.equal(radios.length, 2);
    assert.equal([...radios].filter((r) => r.checked).length, 1, 'exactly one language checked');
    assert.equal(sheet.querySelector('span[lang="ar"]').getAttribute('dir'), 'rtl');
    assert.ok(sheet.querySelector('span[lang="en"]'));
    assert.equal(sheet.querySelectorAll('li.qpl-item').length, 1);
    assert.ok(sheet.querySelector('.qpl-item-title').textContent.includes('Part' + H));
  } finally { dom.teardown(); }
});

test('connectors: Settings › Connectors escapes the manifest\'s words, keys and options; fields stay fields', async () => {
  const dom = setupDom();
  try {
    dom.seedState({ settings: { plugins: [] } });
    globalThis.t = (k, v) => k + (v ? JSON.stringify(v) : '');
    const entry = {
      id: 'pl1' + H, version: '1.0.0', enabled: true, config: { mode: 'b' + H, note: 'n' + H, flag: true }, secrets: { tok: 'sec' + H },
      manifest: {
        name: { en: 'Conn' + H }, publisher: 'Pub' + H, version: '1.0.0', description: { en: 'Desc' + H },
        settings: [
          { key: 'mode', type: 'enum', label: { en: 'Mode' + H }, options: [{ value: 'a', label: { en: 'A' + H } }, { value: 'b' + H, label: { en: 'B' } }] },
          { key: 'note', type: 'text', label: { en: 'Note' + H }, required: true },
          { key: 'flag', type: 'bool', label: { en: 'Flag' + H } },
        ],
        secrets: [{ name: 'tok', label: { en: 'Token' + H } }],
      },
    };
    globalThis.settings.plugins = [entry];
    globalThis.KhaytPluginHost = {
      labelOf: (l) => (l && l.en) || '', stateOf: () => 'on', missingSecrets: () => [], failedQueued: () => [{ delivery: 'd' + H, id: entry.id, event: 'ev' + H, orderId: 'J1', failed: { message: 'boom' + H, at: '2026-11-01T00:00:00Z' } }],
    };
    globalThis.KhaytPluginUpdate = null;
    globalThis.printLog = [{ id: 'J1' }];
    globalThis.jobRef = (o) => '#' + o.id + H;
    globalThis.pluginUpdateState = () => ({});
    globalThis.pluginUpdateWaiting = () => null;
    window.hubAPI = { pluginsEnabled: async () => true, connectorConfirmed: async () => ({}), pluginReviewed: async () => ({}) };
    // A plain script, as the window runs it: its functions are the page's globals.
    const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'renderer', 'plugins.js'), 'utf8');
    require('node:vm').runInThisContext(src, { filename: 'renderer/plugins.js' });
    await globalThis.loadPluginsEnabled();
    await new Promise((r) => setTimeout(r, 0));
    const sec = globalThis.document.getElementById('pluginSection');
    noInjected(sec, 'settings');
    assert.equal(sec.querySelectorAll('.plg-row').length, 1);
    assert.equal(sec.querySelector('.plg-row').getAttribute('data-plugin'), 'pl1' + H);
    assert.ok(sec.querySelector('.plg-row strong').textContent.includes('Conn' + H));
    const sel = sec.querySelector('select[data-plugin-config="mode"]');
    assert.equal(sel.options.length, 3, 'blank + two options, each an option');
    assert.equal(sel.value, 'b' + H, 'the chosen option is selected');
    assert.equal(sec.querySelector('input[data-plugin-config="note"]').value, 'n' + H);
    assert.equal(sec.querySelector('input[type="checkbox"][data-plugin-config="flag"]').checked, true);
    assert.equal(sec.querySelector('input[data-plugin-secret="tok"]').value, 'sec' + H);
    assert.ok(sec.textContent.includes('Mode' + H + ' *') === false && sec.textContent.includes('Note' + H + ' *'), 'the required mark');
    assert.ok(!sec.textContent.includes('<label'), 'never markup as text');
    const failed = String(globalThis.pluginFailedHtml());
    const box = globalThis.document.createElement('div');
    box.innerHTML = failed;
    noInjected(box, 'failed list');
    assert.equal(box.querySelectorAll('.plg-failed-row').length, 1, 'one row, not a joined string');
    assert.equal(box.querySelector('[data-act="retry"]').getAttribute('data-plugin-failed'), 'd' + H);
    assert.ok(box.textContent.includes('boom' + H));
    assert.ok(box.textContent.includes('#J1' + H), 'the job, escaped once');
  } finally { dom.teardown(); }
});
