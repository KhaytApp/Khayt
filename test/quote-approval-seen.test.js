'use strict';
/**
 * The quote page on the shop's own Wi-Fi: an approval counts only for the price and currency the page
 * showed (Dev Hub, Dec 24). The rule against its vectors, then the real server over HTTP.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const Q = require('../lib/lan-quote-page.js');
const { registerLanServer } = require('../lib/lan-server.js');
const { now, cases } = require('./fixtures/quote-approval-seen-vectors.json');

for (const c of cases) {
  test('approval from the page: ' + c.name, () => {
    const store = JSON.parse(JSON.stringify(c.store));
    assert.equal(Q.quoteCurrency(store.printLog[0], store), c.shows);
    const r = Q.applyQuoteApprovalToStore(store, 'Q', now, c.seen === null ? undefined : c.seen);
    assert.equal(r.error || 'approved', c.want);
    assert.equal(store.printLog[0].status, c.want === 'approved' ? 'pending' : c.store.printLog[0].status);
  });
}

const LANGS = ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh'];
test('the sentence for a changed price is there in every language, and in the page', () => {
  assert.deepEqual(Object.keys(Q.PRICE_CHANGED).sort(), [...LANGS].sort());
  for (const lang of LANGS) {
    const html = Q.renderLanQuoteApprovalPage({ order: { id: 'Q', price: 100 }, shopName: 'S', approvePath: '/x', currencyLabel: 'USD', lang });
    assert.ok(html.includes(Q.PRICE_CHANGED[lang]), lang);
    assert.ok(Q.notice('price_changed', { lang }).includes(`<p>${Q.PRICE_CHANGED[lang]}</p>`), lang);
    assert.match(html, /seenPrice: 100, seenCurrency: "USD"/);
  }
});

// ── The server ──
const PORT = 4873;
const BASE = `http://127.0.0.1:${PORT}`;
const handlers = new Map();
let store = { settings: {}, printLog: [], clients: [] };
let onWrite = null;
const book = (order) => ({ inventory: [], machines: [], clients: [], waitingList: [], tombstones: [], settings: { currency: 'SAR' },
  printLog: [{ id: 'Q', status: 'quote', project: 'Gear', price: 100, quoteApprovalToken: 'tok', parts: [], ...order }] });

before(async () => {
  const noop = () => {};
  registerLanServer({
    fs, ipcMain: { handle: (n, f) => handlers.set(n, f) }, BrowserWindow: class { static getAllWindows() { return []; } },
    safeJsonParse: (s, f) => { try { return JSON.parse(s); } catch { return f; } },
    syncLanServerStoreFromDisk: noop, resolveStoreSecret: (v) => v, isStoreSecretMasked: () => false, migrateLanApiSecrets: noop,
    ensureLanIntakeToken: () => ({ token: 'tok', generated: false }), ensureLanIntakePin: () => ({ pin: '1234', generated: false }),
    ensureLanCalendarToken: () => ({ token: 'cal', generated: false }), writeStoreToDisk: async () => {}, persistLanStoreUpdate: async () => {},
    updateStoreOnDisk: async (fn) => { if (onWrite) store = onWrite(store); store = fn(store); return store; },
    getLanServerStore: () => store, setLanServerStore: (s) => { store = s; }, getMainWindow: () => null,
    statusPagesDir: path.join(ROOT, 'status-pages'), appRoot: ROOT, getPrinterStatusCache: () => ({}),
  });
  const r = await handlers.get('hub:start-lan-server')(null, { port: PORT, pin: '43218765', bindLan: 'loopback' });
  assert.ok(r && r.ok, JSON.stringify(r));
});
after(async () => { const stop = handlers.get('hub:stop-lan-server'); if (stop) await stop(null, {}); });

/** The customer opens the page, `between` happens, and they tap Approve with what the page put in its button. */
async function open(path2, between) {
  const html = await (await fetch(`${BASE}/order/Q/quote?token=tok`)).text();
  const m = html.match(/seenPrice: ([^,]+), seenCurrency: ("[^"]*")/);
  assert.ok(m, 'the page has its button');
  if (between) between();
  const r = await fetch(`${BASE}${path2}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'approve', approvalToken: 'tok', seenPrice: JSON.parse(m[1]), seenCurrency: JSON.parse(m[2]) }) });
  return { html, status: r.status, text: await r.text() };
}

for (const route of ['/order/Q/approve', '/order/Q']) {
  test(route + ': the price stands, and the job moves on', async () => {
    store = book(); onWrite = null;
    assert.equal((await open(route)).status, 200);
    assert.equal(store.printLog[0].status, 'pending');
  });
  test(route + ': raised while the page was open, the job stays a quote and the page says why', async () => {
    store = book(); onWrite = null;
    const r = await open(route, () => { store = book({ price: 200 }); });
    assert.equal(r.status, 412);
    assert.match(r.text, /has changed since you opened it/);
    assert.equal(store.printLog[0].status, 'quote');
  });
  test(route + ': raised between the check and the write', async () => {
    store = book(); onWrite = () => book({ price: 200 });
    const r = await open(route);
    onWrite = null;
    assert.equal(r.status, 412);
    assert.equal(store.printLog[0].status, 'quote');
  });
}

test('a quote in dollars says dollars, and is approved at that', async () => {
  store = book({ currency: 'USD' }); onWrite = null;
  const r = await open('/order/Q/approve');
  assert.match(r.html, />100 USD</);
  assert.equal(r.status, 200);
});

test('the refusal page is in the customer\'s language, else the shop\'s', () => {
  const store = { settings: { lang: 'de' }, clients: [{ id: 'C', messageLang: 'ar' }, { id: 'D' }] };
  assert.equal(Q.pageLang({ clientId: 'C' }, store), 'ar');
  assert.equal(Q.pageLang({ clientId: 'D' }, store), 'de');
  assert.equal(Q.pageLang({}, {}), 'en');
  assert.match(Q.notice('price_changed', { lang: 'ar' }), /<html lang="ar" dir="rtl">/);
  assert.match(Q.notice('price_changed', { lang: '"><script>' }), /<html lang="en" dir="ltr">/);
  const server = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'lib', 'lan-server.js'), 'utf8');
  assert.equal((server.match(/notice\('price_changed', \{ lang: LanQuotePage\.pageLang\(/g) || []).length, 2);
});
