'use strict';
// #128, twelfth area: the settings tab (renderer/settings.js) on the html`` tag. Every settings screen and
// sheet is drawn in the app's own page (jsdom) with hostile values a shop or a server could hold: nothing
// becomes markup, every word and field value reads as written (escaped once, never twice), and the pieces
// built elsewhere and vouched for stay markup.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setupDom } = require('./helpers/dom.js');

const H = `<img src=x onerror=alert(1)>"'&`;
const clean = (root, label) => {
  assert.ok(root, label + ': drawn');
  assert.equal(root.querySelectorAll('img[src="x"]').length, 0, label + ': no element from a value');
  assert.equal(root.querySelectorAll('[onerror]').length, 0, label + ': no handler from a value');
  const txt = root.textContent;
  assert.ok(!/&(amp|lt|gt|quot|#39);/.test(txt), label + ': no entity shown as text: ' + (txt.match(/.{0,40}&(amp|lt|gt|quot|#39);.{0,40}/) || [''])[0]);
  assert.ok(!/<(span|div|button|svg|td|tr|option|strong|a|bdi|p|ul|li|label|input|select) /.test(txt), label + ': no markup shown as text: ' + (txt.match(/.{0,40}<(span|div|button|svg|td|tr|option|strong|a|bdi|p|ul|li|label|input|select) .{0,40}/) || [''])[0]);
  for (const e of root.querySelectorAll('*')) for (const a of e.attributes) {
    assert.ok(!/&(amp|lt|gt|quot|#39);/.test(a.value), `${label}: an attribute escaped twice: ${a.name}=${a.value.slice(0, 60)}`);
  }
};

// A settings sub-object that answers the hostile value for any field it is asked for (lists stay lists).
const LISTY = /s$|list|List|log|Log|rows|items|events|tokens|tiers|fields|checks|plans|history/;
const hostile = (seed) => new Proxy(Object.assign({}, seed || {}), {
  get(t, k) {
    if (typeof k !== 'string') return t[k];
    if (k in t) return t[k];
    if (k === 'toJSON' || k === 'then' || k === 'constructor') return undefined;
    return LISTY.test(k) ? [] : H;
  },
});
const SUBS = ['lanApi', 'ai', 'smsConfig', 'emailConfig', 'ntfy', 'telegram', 'shipping', 'printLibrary', 'bnpl', 'webhooks', 'privacy',
  'accountingSync', 'wipLimits', 'whatsappTemplates', 'tax', 'qc', 'paymentProviders', 'leadTime', 'expBudgets', 'exchangeRates',
  'eventWebhooks', 'estimator', 'emailDigest', 'zatcaPhase2', 'offsiteBackup', 'storefront', 'security', 'operatorLock', 'slicer'];

function page(extra) {
  const dom = setupDom();
  dom.loadI18n();
  const g = globalThis;
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'lib'))) { if (f.endsWith('.js')) { try { require('../lib/' + f); } catch (_) { /* Node-only */ } } }
  for (const f of ['../renderer/format.js', '../renderer/currency.js', '../renderer/util.js', '../renderer/app-helpers.js', '../renderer/notifications.js',
    '../renderer/integrations.js', '../renderer/app-security.js', '../renderer/cloud-shop-data.js']) {
    try { require(f); } catch (_) { /* not every helper is needed by every screen */ }
  }
  const settings = { currency: 'SAR', mode: 'professional', shopName: H, enableVat: true };
  for (const k of SUBS) settings[k] = hostile();
  settings.cloud = hostile({ enabled: true, shopId: 'S' + H });
  settings.telemetry = hostile({ crashOptIn: false, usageOptIn: false, asked: false, askedAt: null });
  Object.assign(settings, {
    holidays: [{ date: '2026-12-25', name: 'Hol' + H }],
    loyaltyTiers: [{ name: 'Gold' + H, minSpend: 100, discountPct: 5 }],
    fixedCosts: [{ id: 'F1', name: 'Rent' + H, amount: 100, period: 'monthly' }],
    customFields: [{ id: 'CF1', label: 'Field' + H, type: 'text' }],
    postChecklist: [{ id: 'P1', label: 'Check' + H }],
    savedFilters: [{ name: 'Filter' + H, query: H }],
    operators: [{ id: 'OP1', name: 'Op' + H, role: 'operator' }],
    apiTokens: [{ id: 'T1', name: 'Tok' + H, scopes: ['read'], createdAt: '2026-12-01' }],
  }, extra && extra.settings);
  dom.seedState(Object.assign({
    settings,
    locations: [{ id: 'L1' + H, name: 'Site' + H, address: 'Addr' + H }, { id: 'L2', name: 'Two' }],
    machines: [{ id: 'M1', name: 'Printer' + H }],
    clients: [{ id: 'C1', name: 'Client' + H }],
    printLog: [{ id: 'O1', project: 'Job' + H, status: 'pending', price: 10, date: '2026-12-01' }],
    inventory: [{ id: 'S1', material: 'PLA' + H, weight: 100 }],
  }, extra && extra.state));
  g.saveAll = () => {};
  g.toast = () => {};
  g.fetch = () => new Promise(() => {});
  g.confirmModal = async () => false;
  if (!g.CSS) g.CSS = { escape: (x) => String(x).replace(/[^\w-]/g, (c) => '\\' + c) };
  g.secretFieldPlaceholder = (v) => (v ? 'Leave blank to keep current' : '');
  g.secretInputValue = (v) => (v === '••••' ? '' : (v || ''));
  g.ensureDefaultLocation = () => {};
  g.migrateLanApiSettings = () => {};
  const HUB = Object.assign({
    cloudDigest: async () => ({ ok: true, serverEnabled: true, lastSentWeek: 'W' + H, enabled: true }),
    listBackups: async () => [{ filename: 'f' + H, name: 'b' + H, mtime: '2026-12-01T10:00:00Z', bytes: 100 }],
    offsiteList: async () => ({ ok: true, entries: [{ name: 'o' + H, bytes: 100, mtime: '2026-12-01T10:00:00Z' }] }),
  }, extra && extra.hub);
  g.hubAPI = g.window.hubAPI = new Proxy(HUB, { get: (t, k) => t[k] || (async () => ({ ok: false })) });
  g.window.__khaytAskTelemetry = true;
  for (const k of Object.keys(g)) { if (/^Khayt/.test(k) && !(k in g.window)) g.window[k] = g[k]; }
  for (const id of ['zatcaPhase2Section', 'cloudDigestBox', 'telemetrySection', 'mainContent']) {
    if (!document.getElementById(id)) { const d = document.createElement('div'); d.id = id; document.body.appendChild(d); }
  }
  const out = [];
  const mk = (o, body) => { const d = document.createElement('div'); d.className = 'overlay'; d.innerHTML = String(body); document.body.appendChild(d); out.push({ title: o && o.title, el: d }); try { if (o && o.onMount) o.onMount(d); } catch (_) { /* wiring not under test */ } return d; };
  g.openFormModal = (o) => mk(o, o.bodyHtml);
  g.appendStackedModal = (b) => mk(null, b);
  delete require.cache[require.resolve('../renderer/settings.js')];
  const S = require('../renderer/settings.js');
  // Renders start hubAPI calls; let them finish before the page goes away.
  const done = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); dom.teardown(); };
  return { dom, doc: document, S, out, done };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

test('every settings screen and sheet escapes what it is given once', async () => {
  const p = page();
  try {
    const fns = Object.keys(p.S).filter((k) => /^(render|open)/.test(k) && typeof p.S[k] === 'function').sort();
    assert.ok(fns.length >= 40, 'the screens are all there: ' + fns.length);
    for (const k of fns) {
      await Promise.race([Promise.resolve(p.S[k]()), new Promise((r) => setTimeout(r, 50))]);
      await settle();
    }
    clean(p.doc.body, 'settings');
    for (const o of p.out) assert.ok(!/&(amp|lt|gt|quot|#39);/.test(String(o.title || '')), 'a title escaped before the modal escapes it: ' + o.title);
  } finally { await p.done(); }
});

test('field values read as written: ports, ids and the keys a shop pastes (escaped once, never twice)', async () => {
  const p = page();
  try {
    p.S.renderEmailNotificationSettings();
    p.S.renderLanApiSettings();
    p.S.renderLocationsSettings();
    p.S.renderSmsNotificationSettings();
    p.S.renderAccountingSyncSettings();
    const $ = (s) => p.doc.querySelector(s);
    // The two ports were written into value="" unescaped: a quote ended the attribute.
    assert.equal($('#emailSmtpPort').getAttribute('value'), H, 'the SMTP port field holds what was stored');
    assert.equal($('#lan_port').getAttribute('value'), H, 'the LAN port field holds what was stored');
    assert.equal($('[data-act="edit-loc"]').getAttribute('data-id'), 'L1' + H, 'a site id reads as written');
    // Escaped twice by the conversion's own helper until it was made plain.
    assert.equal($('#smsTwToken').getAttribute('value'), H, 'an SMS token reads as written');
    assert.equal($('#acctSecret').getAttribute('value'), H, 'the accounting secret reads as written');
    assert.equal($('#acctUrl').getAttribute('value'), H, 'the accounting URL reads as written');
  } finally { await p.done(); }
});

test('an empty list says so (an html`` array is truthy even when empty)', async () => {
  // The storefront with no product to publish.
  let p = page({ state: { products: [] }, settings: { cloud: hostile({ enabled: true, shopId: 'S1', token: 'tok', url: 'https://c.example' }) } });
  try {
    await p.S.openStorefrontModal();
    const el = p.out[0] && p.out[0].el;
    assert.ok(el, 'the storefront sheet opened');
    assert.ok(el.textContent.includes('Add products to your catalog first'), 'it says to add products first');
  } finally { await p.done(); }
  // The webhook log with nothing sent.
  p = page({ settings: { webhooks: { subscriptions: [], deliveries: [] } } });
  try {
    p.S.openWebhookDeliveryLog();
    const el = p.out[0].el;
    assert.equal(el.querySelectorAll('table').length, 0, 'no empty table');
    assert.ok(el.textContent.includes('Nothing has been sent yet.'), 'it says nothing was sent');
  } finally { await p.done(); }
  // Fixed costs with none added: a paragraph, not its markup as text.
  p = page({ settings: { fixedCosts: [] } });
  try {
    p.S.renderFixedCostSettings();
    const list = p.doc.getElementById('fixedCostList');
    assert.ok(list.querySelector('p'), 'the empty line is a paragraph');
    clean(list, 'fixed costs');
  } finally { await p.done(); }
});

test('an organisation\'s late line keeps its figures bold and joins them as markup', async () => {
  const p = page();
  try {
    const d = p.doc.createElement('div');
    d.innerHTML = String(p.S.orgLateLine({ overdue: 2, dueToday: 3 }));
    assert.equal(d.querySelectorAll('strong').length, 2, 'both figures are <strong>');
    assert.ok(!d.textContent.includes('<'), 'no markup as text: ' + d.textContent);
    assert.equal(String(p.S.orgLateLine({ overdue: 0, dueToday: 0 })), '', 'nothing to say: nothing drawn');
  } finally { await p.done(); }
});

test('ZATCA: a step done is coloured by a style attribute, not by its text', async () => {
  const p = page({ settings: { zatcaPhase2: hostile({ cn: 'shop', csid: '', pcsid: '' }) } });
  try {
    p.S.renderZatcaPhase2Settings();
    const el = p.doc.getElementById('zatcaPhase2Section');
    const done = [...el.querySelectorAll('span')].find((s) => s.getAttribute('style') === 'color:var(--success)');
    assert.ok(done, 'the first step is marked done by its style');
    clean(el, 'zatca');
  } finally { await p.done(); }
});

test('the per-language fields: Arabic is right to left, each value reads as written', async () => {
  const p = page({ settings: { contentLanguages: ['en', 'ar'], bizAr: 'Arabic' + H, bizEn: 'English' + H } });
  try {
    for (const id of ['bizNameFields', 'taglineFields', 'addressFields', 'footerFields', 'invTermsFields']) {
      if (!p.doc.getElementById(id)) { const d = p.doc.createElement('div'); d.id = id; p.doc.body.appendChild(d); }
    }
    try { p.S.loadSettingsIntoForm(); } catch (_) { /* the rest of the form is not under test */ }
    const box = p.doc.getElementById('bizNameFields');
    clean(box, 'content fields');
    const inputs = [...box.querySelectorAll('input')];
    assert.ok(inputs.length >= 1, 'the fields are drawn');
    const rtl = inputs.filter((i) => i.getAttribute('dir') === 'rtl');
    assert.equal(inputs.length, 2, 'one field per content language (en, ar)');
    assert.equal(rtl.length, 1, 'one field (Arabic) is right to left, as an attribute');
    assert.ok(inputs.some((i) => i.getAttribute('value') === 'Arabic' + H), 'the Arabic name reads as written');
    assert.ok(!box.innerHTML.includes('dir=&quot;'), 'dir is an attribute, never text');
  } finally { await p.done(); }
});

test('pieces built elsewhere stay markup: the cloud shop data block and Bed Ready\'s icons are vouched', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'settings.js'), 'utf8');
  assert.match(src, /rawHtml\(window\.KhaytCloudShopData\.html\(c\)\)/, 'cloud-shop-data.js builds and escapes its own markup');
  assert.equal((src.match(/rawHtml\(window\.BedReadyIcons\.get\(name, size \|\| 15\)\)/g) || []).length, 2, 'both icon helpers vouch for the fixed SVG');
  const p = page({ settings: { cloud: hostile({ enabled: true, shopId: 'S1', token: 'tok', url: 'https://c.example' }) } });
  try {
    p.S.renderCloudSettings();
    clean(p.doc.body, 'cloud settings');
  } finally { await p.done(); }
});

test('the organisation overview reads the server\'s branch names and figures as written', async () => {
  const p = page({
    settings: { cloud: hostile({ enabled: true, shopId: 'S1', token: 'tok', url: 'https://c.example', role: 'owner' }) },
    hub: {
      orgGet: async () => ({ ok: true, org: { id: 'G1', name: 'Org' + H, role: 'owner' } }),
      orgMembers: async () => ({ ok: true, members: [] }),
      orgStatus: async () => ({ unlocked: true }),
      orgOverview: async () => ({ ok: true,
        branches: [{ shopId: 'B' + H, isSelf: true, summary: { inFlight: '1' + H, printing: 2, quotes: 0, onHold: 0, overdue: 1, dueToday: 0 } },
          { shopId: 'E' + H, error: 'refused' + H }],
        total: { inFlight: '7' + H, printing: 3, branches: 2, reachable: 1, overdue: 1 } }),
    },
  });
  try {
    p.S.renderCloudSettings();
    const btn = p.doc.getElementById('btnCloudOrg');
    assert.ok(btn, 'the organisation button');
    btn.click();
    for (let i = 0; i < 5; i++) await settle();
    const ov = p.out.map((o) => o.el.querySelector('#orgOverviewBtn')).find(Boolean);
    assert.ok(ov, 'the organisation sheet offers the overview');
    ov.click();
    for (let i = 0; i < 5; i++) await settle();
    const body = p.out.map((o) => o.el.querySelector('#orgOvBody')).find(Boolean);
    assert.ok(body && body.textContent.trim(), 'the overview is drawn');
    clean(body, 'organisation overview');
    for (const w of ['B' + H, 'E' + H, 'refused' + H, '7' + H]) assert.ok(body.textContent.includes(w), 'reads as written: ' + w.slice(0, 4));
  } finally { await p.done(); }
});
