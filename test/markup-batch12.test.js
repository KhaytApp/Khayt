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
  settings.storefront = { shipping: [{ label: 'Ship' + H, price: 5 }], prices: {}, categories: {}, soldOut: {}, options: {}, stockQty: {},
    stockCountedAt: {}, promos: [{ code: 'P' + H, pct: 10 }], note: 'Note' + H, payUrl: 'https://pay.example/' + H, name: 'Shop' + H };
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
  // A sheet's onMount draws parts of it (the storefront's reviews and insights): its errors are kept, never
  // swallowed, so a sheet that cannot draw fails the test (#3284 review LOW 3).
  const mountErrors = [];
  const mk = (o, body) => {
    const d = document.createElement('div'); d.className = 'overlay'; d.innerHTML = String(body); document.body.appendChild(d);
    out.push({ title: o && o.title, el: d });
    try { const r = o && o.onMount && o.onMount(d); if (r && typeof r.catch === 'function') r.catch((e) => mountErrors.push((o.title || '') + ': ' + e.message)); }
    catch (e) { mountErrors.push((o && o.title || '') + ': ' + e.message); }
    return d;
  };
  g.openFormModal = (o) => mk(o, o.bodyHtml);
  g.appendStackedModal = (b) => mk(null, b);
  delete require.cache[require.resolve('../renderer/settings.js')];
  const S = require('../renderer/settings.js');
  // Renders start hubAPI calls; let them finish before the page goes away.
  const done = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); dom.teardown(); };
  return { dom, doc: document, S, out, done, mountErrors };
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
    assert.deepEqual(p.mountErrors, [], 'a sheet failed to draw');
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
    // The steps are drawn only by a build that sends (lib/zatca-submit.js ZATCA_SENDING).
    globalThis.KhaytZatcaSubmit.ZATCA_SENDING = true;
    p.S.renderZatcaPhase2Settings();
    const el = p.doc.getElementById('zatcaPhase2Section');
    const done = [...el.querySelectorAll('span')].find((s) => s.getAttribute('style') === 'color:var(--success)');
    assert.ok(done, 'the first step is marked done by its style');
    clean(el, 'zatca');
  } finally { globalThis.KhaytZatcaSubmit.ZATCA_SENDING = false; await p.done(); }
});

test('ZATCA while nothing is sent: the sentence, no switch, and the kept results open their jobs', async () => {
  const p = page({ settings: { zatcaPhase2: hostile({ enabled: true, cn: 'shop' }) },
    state: { printLog: [{ id: 'O1' + H, status: 'completed', zatcaSubmission: { status: 'rejected', at: '2026-12-01T10:00:00Z', invoiceNumber: 'INV-1' + H } }, { id: 'O2', status: 'completed' }] } });
  const opened = [];
  const before = globalThis.window.openJobPage;
  try {
    globalThis.invoiceDocNumber = globalThis.invoiceDocNumber || ((o) => o.id);
    globalThis.window.openJobPage = (id) => opened.push(id);
    p.S.renderZatcaPhase2Settings();
    const el = p.doc.getElementById('zatcaPhase2Section');
    clean(el, 'zatca off');
    assert.equal(el.querySelector('#z2_enabled'), null);
    const rows = [...el.querySelectorAll('[data-zatca-job]')];
    assert.equal(rows.length, 1);
    rows[0].click();
    assert.deepEqual(opened, ['O1' + H]);
  } finally { globalThis.window.openJobPage = before; await p.done(); }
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

test('repo-wide: an html`` piece is never added to a string or put in a plain template (the string is escaped as text) (#3284 HIGH)', () => {
  // `funnel = stat(…) + stat(…)` made one plain string of four html`` pieces, and the storefront insights
  // showed "<span>…<b>10</b> views…" as text. Use an array (the tag joins it) or one html`` template. A
  // string that goes straight into innerHTML or a modal's bodyHtml renders as markup, so only those are let be.
  const acorn = require('acorn'), walk = require('acorn-walk');
  // Unconverted files whose plain strings still reach bodyHtml through another template: their own batch.
  const LEFT = new Map([['renderer/color-planner.js', /const rowHtml = \(p, i\) => `/]]);
  const scan = (src) => {
    const ast = acorn.parse(src, { ecmaVersion: 'latest', locations: true });
    const isTag = (n) => n && n.type === 'TaggedTemplateExpression' && n.tag.type === 'Identifier' && n.tag.name === 'html';
    const isFn = (n) => n && /Function/.test(n.type);
    const scopes = new Map();
    const chain = (anc) => { const out = []; for (let i = anc.length - 1; i >= 0; i--) if (isFn(anc[i]) || anc[i].type === 'Program') out.push(anc[i]); return out; };
    const lookup = (name, anc) => { for (const s of chain(anc)) { const m = scopes.get(s); if (m && m.has(name)) return m.get(name); } return null; };
    const bind = (anc, name, kind) => { const s = chain(anc)[0]; if (!scopes.has(s)) scopes.set(s, new Map()); scopes.get(s).set(name, kind); };
    let isH;
    const returnsH = (fn, anc) => {
      if (fn.body.type !== 'BlockStatement') return isH(fn.body, anc);
      let yes = false;
      walk.simple(fn.body, { ReturnStatement(r) { if (r.argument && isH(r.argument, anc)) yes = true; } }, { ...walk.base, Function() {} });
      return yes;
    };
    isH = (n, anc) => {
      if (!n) return false;
      if (isTag(n)) return true;
      if (n.type === 'ConditionalExpression') return isH(n.consequent, anc) || isH(n.alternate, anc);
      if (n.type === 'LogicalExpression') return isH(n.left, anc) || isH(n.right, anc);
      if (n.type === 'Identifier') return lookup(n.name, anc) === 'val';
      if (n.type === 'CallExpression' && n.callee.type === 'Identifier') return lookup(n.callee.name, anc) === 'fn';
      return false;
    };
    for (let pass = 0; pass < 2; pass++) {
      walk.ancestor(ast, {
        FunctionDeclaration(n, anc) { if (n.id && returnsH(n, anc)) bind(anc.slice(0, -1), n.id.name, 'fn'); },
        VariableDeclarator(n, anc) {
          if (n.id.type !== 'Identifier' || !n.init) return;
          if (isFn(n.init)) { if (returnsH(n.init, anc)) bind(anc, n.id.name, 'fn'); } else if (isH(n.init, anc)) bind(anc, n.id.name, 'val');
        },
      });
    }
    const direct = (n, anc) => {
      let i = anc.length - 2, child = n;
      while (i >= 0 && anc[i].type === 'BinaryExpression' && anc[i].operator === '+') { child = anc[i]; i--; }
      const p = anc[i];
      if (!p) return false;
      if (p.type === 'AssignmentExpression' && p.right === child && p.left.type === 'MemberExpression' && p.left.property.name === 'innerHTML') return true;
      return p.type === 'Property' && p.value === child && (p.key.name === 'bodyHtml' || p.key.value === 'bodyHtml');
    };
    const found = [];
    walk.ancestor(ast, {
      BinaryExpression(n, anc) { if (n.operator === '+' && (isH(n.left, anc) || isH(n.right, anc)) && !direct(n, anc)) found.push(n); },
      AssignmentExpression(n, anc) { if (n.operator === '+=' && isH(n.right, anc)) found.push(n); },
      TemplateLiteral(n, anc) {
        const parent = anc[anc.length - 2];
        if (parent && parent.type === 'TaggedTemplateExpression') return;
        if (n.expressions.some((e) => isH(e, anc)) && !direct(n, anc)) found.push(n);
      },
    });
    return found;
  };
  const root = path.join(__dirname, '..');
  const files = [];
  (function list(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'locales') list(p); } else if (e.name.endsWith('.js')) files.push(p); } })(path.join(root, 'renderer'));
  const bad = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const rel = path.relative(root, f);
    for (const n of scan(src)) {
      const left = LEFT.get(rel);
      const lineStart = src.lastIndexOf('\n', n.start) + 1;
      if (left && left.test(src.slice(lineStart, src.indexOf('\n', n.start) + 1))) continue;
      bad.push(rel + ':' + n.loc.start.line);
    }
  }
  assert.deepEqual(bad, [], 'an html`` piece turned into a plain string:\n' + bad.join('\n'));
});

const CLOUD = () => ({ cloud: hostile({ enabled: true, shopId: 'S1', token: 'tok', url: 'https://c.example', role: 'owner' }) });
const until = async (fn) => { for (let i = 0; i < 20; i++) { const v = fn(); if (v) return v; await settle(); } return fn(); };

test('the storefront sheet draws its reviews and its insights from hostile replies: figures bold, words as written (#3284 HIGH, LOW 3, 5)', async () => {
  const p = page({
    settings: CLOUD(),
    state: { products: [{ id: 'P1', nameEn: 'Prod' + H, price: 5, storefront: true }] },
    hub: {
      cloudListReviews: async () => ({ ok: true, reviews: [{ id: 'R' + H, rating: 4, comment: 'Comment' + H, name: 'Name' + H, createdAt: '2026-12-01' }] }),
      cloudStorefrontStats: async () => ({ ok: true, stats: { views: 10, carts: 3, orders: 1, items: [{ id: 'I1', name: 'Top' + H, orders: 2 }] } }),
    },
  });
  try {
    await p.S.openStorefrontModal();
    const el = p.out[0].el;
    const ins = await until(() => { const x = el.querySelector('#storeInsights'); return x && x.querySelector('b') && x; });
    assert.ok(ins, 'the insights are drawn');
    clean(ins, 'insights');
    assert.deepEqual([...ins.querySelectorAll('b')].map((b) => b.textContent), ['10', '3', '1', '10%'], 'the funnel figures are bold, as markup');
    assert.ok(ins.textContent.includes('Top' + H), 'a top product reads as written');
    assert.ok(el.querySelector('.rev-del'), 'the reviews are drawn');
    const box = el.querySelector('.rev-del').parentNode.parentNode;
    clean(box, 'reviews');
    assert.ok(box.textContent.includes('Comment' + H) && box.textContent.includes('Name' + H), 'a review reads as written');
    assert.equal(el.querySelector('.rev-del').getAttribute('data-rid'), 'R' + H, 'its id escaped once');
    assert.ok(el.textContent.includes('Prod' + H), 'a product reads as written');
    clean(el, 'storefront');
    assert.deepEqual(p.mountErrors, [], 'the sheet drew whole');
  } finally { await p.done(); }
  // No top product: no empty box under the funnel.
  const q = page({ settings: CLOUD(), hub: { cloudStorefrontStats: async () => ({ ok: true, stats: { views: 4, carts: 1, orders: 1, items: [] } }) } });
  try {
    await q.S.openStorefrontModal();
    const ins = await until(() => { const x = q.out[0].el.querySelector('#storeInsights'); return x && x.querySelector('b') && x; });
    assert.equal(ins.children.length, 1, 'only the funnel, no empty bordered box');
  } finally { await q.done(); }
});

test('hostile cloud and webhook replies read as written: deliveries, team, PIN phones, snapshots, an organisation\'s error (#3284 LOW 4)', async () => {
  // The webhook log: an event, an error and an id from a delivery.
  let p = page({ settings: { webhooks: { subscriptions: [{ id: 'W1', url: 'https://h.example/x' }],
    deliveries: [{ id: 'D' + H, subscriptionId: 'W1', event: 'ev' + H, status: 'failed', httpStatus: 500, error: 'err' + H, at: '2026-12-01T10:00:00Z', attempts: 2 }] } } });
  try {
    p.S.openWebhookDeliveryLog();
    const el = p.out[0].el;
    clean(el, 'webhook log');
    assert.ok(el.textContent.includes('ev' + H) && el.textContent.includes('err' + H), 'event and error read as written');
    assert.equal(el.querySelector('[data-resend]').getAttribute('data-resend'), 'D' + H);
  } finally { await p.done(); }
  // The team: a member's email.
  p = page({ settings: CLOUD(), hub: { cloudMembersList: async () => ({ ok: true, members: [{ email: 'e' + H, role: 'manager', verified: false }] }) } });
  try {
    p.S.renderCloudSettings();
    p.doc.getElementById('btnCloudTeam').click();
    const el = await until(() => p.out.map((o) => o.el).find((x) => x.querySelector('[data-mem]')));
    assert.ok(el, 'the team sheet opened');
    clean(el, 'team');
    assert.ok(el.textContent.includes('e' + H), 'the email reads as written');
    assert.equal(el.querySelector('[data-mem]').getAttribute('data-mem'), 'e' + H);
  } finally { await p.done(); }
  // The phones still sending the PIN: an address and a build.
  p = page({ hub: { lanPinPhones: async () => ({ ok: true, pairBy: '2026-12-20T00:00:00Z', phones: [{ address: '10.0.0.9' + H, build: 'b' + H, lastSeen: '2026-12-10T10:00:00Z' }] }) } });
  try {
    p.S.renderLanApiSettings();
    const box = await until(() => { const x = p.doc.getElementById('lanPinPhones'); return x && !x.hidden && x.textContent.includes('10.0.0.9') && x; });
    assert.ok(box, 'the phones are listed');
    clean(box, 'pin phones');
    assert.ok(box.textContent.includes('10.0.0.9' + H) && box.textContent.includes('b' + H), 'address and build read as written');
  } finally { await p.done(); }
  // Snapshots: an id, and a refusal's words.
  p = page({ hub: { cloudSnapshotsList: async () => ({ ok: true, snapshots: [{ id: 'X' + H, rev: 3, createdAt: '2026-12-01T10:00:00Z', bytes: 10 }] }) } });
  try {
    await p.S.openCloudSnapshotsModal();
    const btn = await until(() => p.doc.querySelector('.csRestore'));
    assert.ok(btn, 'a snapshot row');
    assert.equal(btn.getAttribute('data-id'), 'X' + H, 'its id escaped once');
    clean(btn.closest('.overlay') || p.doc.body, 'snapshots');
  } finally { await p.done(); }
  p = page({ hub: { cloudSnapshotsList: async () => ({ ok: false, error: 'boom' + H }) } });
  try {
    await p.S.openCloudSnapshotsModal();
    const el = await until(() => [...p.doc.querySelectorAll('div')].find((d) => d.textContent === 'boom' + H));
    assert.ok(el, 'the refusal reads as written');
    clean(p.doc.body, 'snapshots refused');
  } finally { await p.done(); }
  // An organisation overview the server refused.
  p = page({ settings: CLOUD(), hub: {
    orgGet: async () => ({ ok: true, org: { id: 'G1', name: 'Org', role: 'owner' } }), orgMembers: async () => ({ ok: true, members: [] }),
    orgStatus: async () => ({ unlocked: true }), orgOverview: async () => ({ ok: false, error: 'boom' + H }) } });
  try {
    p.S.renderCloudSettings();
    p.doc.getElementById('btnCloudOrg').click();
    const ov = await until(() => p.out.map((o) => o.el.querySelector('#orgOverviewBtn')).find(Boolean));
    ov.click();
    const body = await until(() => { const b = p.out.map((o) => o.el.querySelector('#orgOvBody')).find(Boolean); return b && b.textContent.includes('boom') && b; });
    assert.ok(body, 'the refusal is drawn');
    clean(body, 'organisation refused');
    assert.ok(body.textContent.includes('boom' + H), 'it reads as written');
  } finally { await p.done(); }
});

test('strings that are not markup stay strings: the install id and the ntfy topic are joined text (#3284 queue E2E)', async () => {
  const p = page({ settings: { telemetry: { crashOptIn: false, usageOptIn: false } } });
  try {
    assert.equal(await p.S.setTelemetryConsent(true, false), true, 'consent is taken');
    const tm = globalThis.settings.telemetry;
    assert.equal(typeof tm.installId, 'string', 'the install id is a string, not a list of bytes');
    assert.match(tm.installId, /^[0-9a-f]{16}$/, 'sixteen hex digits');
    assert.ok(tm.consentAt, 'with the consent time');

    p.S.renderNtfySettings();
    const box = document.getElementById('ntfySettingsContainer');
    box.querySelector('#btnNtfyMakeTopic').click();
    assert.match(box.querySelector('#ntfyTopic').value, /^khayt-[0-9a-z]{16}$/, 'a made topic is one word, no commas');
  } finally { await p.done(); }
});
