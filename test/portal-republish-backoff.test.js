'use strict';
/**
 * A republish that fails is retried with a growing wait, and a cloud that REFUSES the page (a 4xx)
 * five times running is an answer: it stops, and the job page says the customer's page was not
 * updated (Dev Hub, Dec 5, after #3049). Shared rule, lib/portal-refresh.js; vectors for the Mac.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
require('../lib/tax.js');
require('../lib/content-languages.js');
const R = require('../lib/portal-refresh.js');
globalThis.shopField = (f) => (f === 'biz' ? 'Najd Prints' : '');   // a computer without a shop name sends no page nobody is known for
const V = require('./fixtures/portal-republish-vectors.json');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the vectors are what the rule says (regenerate with scripts/write-portal-republish-vectors.js)', { timeout: 60000 }, () => {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'write-portal-republish-vectors.js'), '--check'], { stdio: 'pipe' });
});

test('every sequence replays step by step, and every due answer', () => {
  for (const s of V.sequences) {
    const o = {};
    s.steps.forEach((st, i) => {
      const fields = st.step === 'published' ? R.republishSettled() : R.republishFailed(o, { status: st.status, now: st.at });
      for (const [k, v] of Object.entries(fields)) { if (v === undefined) delete o[k]; else o[k] = v; }
      const got = { owed: o.portalRepublishOwed === true, tries: o.portalRepublishTries || 0,
        nextAt: o.portalRepublishNextAt == null ? null : o.portalRepublishNextAt, gaveUp: o.portalRepublishGaveUp === true };
      assert.deepEqual(got, s.after[i], `${s.name}, step ${i + 1}`);
    });
  }
  for (const c of V.turns) assert.equal(R.republishTurn(c), c.expect, c.name);
  for (const c of V.left) assert.equal(R.republishLeft(c), c.expect, c.name);
  for (const c of V.prints) assert.deepEqual(R.shopPrint(c.settings), c.expect, c.name);
  for (const c of V.samePrints) assert.equal(R.samePrint(c.order, c.print), c.expect, c.name);
  for (const c of V.renews) assert.deepEqual(R.pagesToRenew(c.orders, c.self, c.settings, c.named).map((o) => o.id), c.expect, c.name);
  assert.equal(V.renews.length, 12);
  for (const c of V.renewTurns) assert.deepEqual([R.renewTurn(c.last, c.settings, c.due), R.renewPrint(c.settings)], [c.expect, c.now], c.name);
  assert.equal(V.renewTurns.length, 8);
  assert.deepEqual([V.turns.length, V.left.length, V.publishes.length, V.merges.length, V.phones.length, V.prints.length, V.samePrints.length], [14, 12, 7, 7, 4, 19, 8]);
  for (const d of V.due) assert.equal(R.republishDue(d.order, d.now), d.expect, d.name);
});

test('the HTTP status reaches the renderer: cloud-client puts it on the error, main hands it back', () => {
  assert.match(read('lib/cloud-client.js'), /throw Object\.assign\(new Error\(\(r\.body && r\.body\.error\) \|\| `HTTP \$\{r\.status\}`\), \{ status: r\.status \}\);/);
  assert.match(read('main.js'), /if \(e && Number\.isInteger\(e\.status\)\) out\.status = e\.status;/);
});

test('the desktop applies the rule: a failure through republishFailed with its status, a success settles, the look retries only what is due', () => {
  const inte = read('renderer/integrations.js');
  assert.match(inte, /settle\(KhaytPortalRefresh\.republishFailed\(order, \{ status: e && e\.status, now: Date\.now\(\) \}\)\);/);
  assert.match(inte, /\.then\(\(\) => \{\n\s+settle\(KhaytPortalRefresh\.republishSettled\(\)\);\n\s+return 'published';/);
  // publishing by hand from the portal sheet clears a given-up mark too
  assert.match(inte, /order\.cloudPublished = true;\n(?:\s+\/\/[^\n]*\n)*\s+for \(const \[k, v\] of Object\.entries\(KhaytPortalRefresh\.republishSettled\(\)\)\) if \(v === undefined\) delete order\[k\];/);
  assert.match(read('renderer/portal-watch.js'), /KhaytPortalRefresh\.republishDue\(o, at\)/);
});

test('the look retries only jobs whose wait is over', async () => {
  const W = require('../renderer/portal-watch.js');
  const g = globalThis;
  const saved = { p: g.printLog, r: g.republishPortalIfPublished, R: g.KhaytPortalRefresh };
  const asked = [];
  try {
    g.KhaytPortalRefresh = R;
    const now = Date.parse('2026-12-05T10:00:00.000Z');
    g.printLog = [
      { id: 'WAIT', portalRepublishOwed: true, portalRepublishNextAt: now + 60000 },
      { id: 'DUE', portalRepublishOwed: true, portalRepublishNextAt: now - 1 },
      { id: 'GAVEUP', portalRepublishGaveUp: true },
    ];
    g.republishPortalIfPublished = async (id) => { asked.push(id); return 'published'; };
    await W.retryOwedRepublishes(now);
    assert.deepEqual(asked, ['DUE']);
  } finally {
    g.printLog = saved.p; g.republishPortalIfPublished = saved.r; g.KhaytPortalRefresh = saved.R;
  }
});

test('the job page says the page was not updated, only when given up', () => {
  const jp = read('renderer/job-page.js');
  assert.match(jp, /o\.portalRepublishGaveUp === true \? html`<p class="jp-note jp-pav-excess">\$\{t\('jp\.portal_not_updated'\)\}<\/p>` : '',/);
  for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    assert.match(read(`renderer/locales/${lang}.js`), /"jp\.portal_not_updated": "[^"]+"/, lang);
  }
});

// ── #3054 review (Dev Hub, Dec 5) ─────────────────────────────────────────────
test('the expiry sweep goes through the backoff: a quote owed a retry, or given up, is not published by it', async () => {
  const W = require('../renderer/portal-watch.js');
  const g = globalThis;
  const saved = { p: g.printLog, r: g.republishPortalIfPublished, s: g.saveAll, R: g.KhaytPortalRefresh };
  const sent = [];
  try {
    g.KhaytPortalRefresh = R;
    const q = (over) => Object.assign({ status: 'quote', cloudPublished: true, trackingToken: 't', quoteExpiresAt: '2026-12-04' }, over);
    g.printLog = [q({ id: 'OWED', portalRepublishOwed: true, portalRepublishNextAt: 9e15 }), q({ id: 'GAVEUP', portalRepublishGaveUp: true }), q({ id: 'FRESH' })];
    g.republishPortalIfPublished = async (id) => { sent.push(id); return 'published'; };
    g.saveAll = () => {};
    await W.republishExpiredQuotes('2026-12-05');
    assert.deepEqual(sent, ['FRESH']);
  } finally {
    g.printLog = saved.p; g.republishPortalIfPublished = saved.r; g.saveAll = saved.s; g.KhaytPortalRefresh = saved.R;
  }
});

test('an expired quote that goes through on the RETRY path is stamped as its expiry republish', async () => {
  const W = require('../renderer/portal-watch.js');
  const g = globalThis;
  const saved = { p: g.printLog, r: g.republishPortalIfPublished, s: g.saveAll, R: g.KhaytPortalRefresh, l: g.localDateStr };
  try {
    g.KhaytPortalRefresh = R;
    g.localDateStr = () => '2026-12-05';
    g.printLog = [{ id: 'Q', status: 'quote', cloudPublished: true, trackingToken: 't', quoteExpiresAt: '2026-12-04', portalRepublishOwed: true }];
    g.republishPortalIfPublished = async () => 'published';
    g.saveAll = () => {};
    await W.retryOwedRepublishes(Date.now());
    assert.equal(g.printLog[0].portalExpiryPublished, '2026-12-04');
  } finally {
    g.printLog = saved.p; g.republishPortalIfPublished = saved.r; g.saveAll = saved.s; g.KhaytPortalRefresh = saved.R; g.localDateStr = saved.l;
  }
});

test('the owner is told where they look: the attention bar lists each given-up page (opt-in, desktop)', () => {
  const A = require('../lib/attention.js');
  const orders = [{ id: 'J1', project: 'Chess set', portalRepublishGaveUp: true }, { id: 'J2', project: 'Vase' }];
  const on = A.selectAttention({ machines: [], orders: [], portalNotUpdated: R.pagesNotUpdated(orders), now: Date.parse('2026-12-05T10:00:00Z') });
  assert.deepEqual(on.items.filter((i) => i.kind === 'portal'), [{ severity: 'warn', kind: 'portal', id: 'J1', name: 'Chess set' }]);
  const off = A.selectAttention({ machines: [], orders: [], now: Date.parse('2026-12-05T10:00:00Z') });
  assert.equal(off.items.filter((i) => i.kind === 'portal').length, 0, 'a host that does not pass it lists nothing, as before');
  const dash = read('renderer/dashboard.js');
  // EVERY place the bar is built passes it: the full render AND the telemetry refresh (#3054 re-check),
  // so a refresh never drops the item.
  const builds = (dash.match(/KhaytAttention\.selectAttention\(\{/g) || []).length;
  const passes = (dash.match(/portalNotUpdated: \(typeof KhaytPortalRefresh !== 'undefined' && KhaytPortalRefresh\.pagesNotUpdated\)/g) || []).length;
  assert.ok(builds >= 2);
  assert.equal(passes, builds, 'every selectAttention call in the dashboard passes the given-up pages');
  assert.match(dash, /if \(a\.kind === 'portal'\) return t\('dash\.attn_portal', \{ name: a\.name \|\| a\.id \}\);/);
  for (const lang of ['ar', 'de', 'en', 'es', 'fr', 'ja', 'pt-BR', 'tr', 'zh']) {
    assert.match(read(`renderer/locales/${lang}.js`), /"dash\.attn_portal": "[^"]*\{name\}[^"]*"/, lang);
  }
});

test('signing in to Khayt Cloud again clears every give-up and owes each one fresh try (a 401/403 may have been the old sign-in)', () => {
  assert.deepEqual(R.republishAfterSignIn({ portalRepublishGaveUp: true, portalRepublishRefusals: 5 }),
    { portalRepublishGaveUp: undefined, portalRepublishRefusals: undefined, portalRepublishTries: undefined, portalRepublishNextAt: undefined, portalRepublishOwed: true });
  assert.deepEqual(R.republishAfterSignIn({ portalRepublishOwed: true }), {}, 'only a given-up page');
  const s = read('renderer/settings.js');
  assert.match(s, /function clearPortalGiveUps\(\) \{[\s\S]{0,300}KhaytPortalRefresh\.republishAfterSignIn\(o\)/);
  // BOTH ways in: the owner's sign-in and joining a team (#3054 re-check)
  for (const anchor of ["shopId: lr.shopId, token: lr.token", "shopId: r.shopId, token: r.token, keyset: r.keyset"]) {
    const at = s.indexOf(anchor);
    assert.ok(at > 0, anchor);
    assert.match(s.slice(at, at + 400), /clearPortalGiveUps\(\);/, anchor);
  }
});
