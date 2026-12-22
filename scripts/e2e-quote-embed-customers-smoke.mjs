/**
 * E2E smoke — Settings › Online Store › "Quote form for your store" and
 * "Customers on your web store" (desktop parity with the Mac's Online pane),
 * against Figma 7Iqw0GcrLLRW7CLDEhTa1P page 160:151. Sample data only
 * (Sara Example, shop.example), a fake Khayt Cloud on 127.0.0.1.
 *
 *   A  the quote form: read, the switch saves itself (PUT /embed), a bad
 *      address is refused here with no request, the Salla warning as it is
 *      typed, the website list saved, "Quotes by Khayt" refused (402) and put
 *      back, the three snippets link first, Copy
 *   B  customer records: on by hand (PUT with enable), an erase sends at
 *      once without that customer, off by hand (DELETE ?scope=shop)
 *   C  the same cards in Arabic: no key shows through
 *
 * E2E_SHOTS=<dir> saves a screenshot of each card.
 * Run: npm run test:e2e:quoteembed   (CI wraps it in xvfb-run)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { launchApp, dismissWizard, makeUserDataDir } from './e2e/helpers.mjs';

const ok = (c, m) => { if (!c) throw new Error('ASSERT FAILED: ' + m); console.log('  ✓ ' + m); };
const shots = process.env.E2E_SHOTS || '';
const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

// ── The fake cloud ──────────────────────────────────────────────────────────
const seen = [];
let embed = {
  enabled: false, origins: ['https://shop.example'], priceAvailable: true, keepsFiles: true,
  files: { count: 3, maxCount: 50, bytes: 41 * 1048576, maxBytes: 2 * 1073741824, maxFileBytes: 32 * 1048576 },
  month: { month: '2026-12', quotes: 12, requests: 4 },
  footer: { hide: false, canHide: true, shown: true },
};
// Parity 9: one quote-form request with a kept file, and one store order that
// must never be imported by itself.
const MODEL = Buffer.from('solid e2e\nendsolid e2e\n');
const MODEL_SHA = (await import('node:crypto')).createHash('sha256').update(MODEL).digest('hex');
let intake = [
  { id: 'q1', createdAt: '2026-12-01T09:00:00Z', payload: { source: 'quote-form', title: 'Shelf bracket', name: 'Sara Example', contact: 'sara@example.com', file: { name: 'bracket.stl', bytes: MODEL.length, sha256: MODEL_SHA } } },
  { id: 's1', createdAt: '2026-12-01T09:01:00Z', payload: { source: 'salla', ref: 'S-1001', title: 'A store order' } },
];
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : null;
    seen.push({ method: req.method, url: req.url, body });
    const base = `http://${req.headers.host}`;
    const send = (status, b) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(b === undefined ? '' : JSON.stringify(b)); };
    // Links are https in production; the fake hands back https ones (never fetched).
    const withLinks = () => ({ ...embed, links: { page: 'https://cloud.example/q/shop1', frame: 'https://cloud.example/q/shop1/frame', script: 'https://cloud.example/embed.js' } });
    if (req.url === '/v1/shops/shop1/embed/footer' && req.method === 'PUT') return send(402, { error: 'Hiding needs a plan', reason: 'plan-required' });
    if (req.url === '/v1/shops/shop1/embed' && req.method === 'GET') return send(200, withLinks());
    if (req.url === '/v1/shops/shop1/embed' && req.method === 'PUT') { embed = { ...embed, enabled: body.enabled, origins: body.origins }; return send(200, withLinks()); }
    if (req.url.startsWith('/v1/shops/shop1/customers')) return send(204);
    if (req.url === '/v1/shops/shop1/intake' && req.method === 'GET') return send(200, { items: intake });
    if (/^\/v1\/shops\/shop1\/intake\/q[12]\/file$/.test(req.url) && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-content-sha256': MODEL_SHA }); return res.end(MODEL);
    }
    if (req.url.startsWith('/v1/shops/shop1/intake/') && req.method === 'DELETE') { intake = intake.filter((x) => !req.url.endsWith('/' + x.id)); return send(200, { ok: true }); }
    void base;
    send(200, { ok: true, items: [] });
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;

const userData = makeUserDataDir();
const { electronApp, window } = await launchApp(userData);
let failed = false;
const shot = async (name, sel) => { if (shots) { await window.waitForTimeout(500); await window.locator(sel).screenshot({ path: path.join(shots, name + '.png') }); } };
try {
  await electronApp.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1440, 1000); });
  await dismissWizard(window);
  // Never the LAN server: another Khayt on this computer may own its port. A fresh
  // profile has it off; this stops the run rather than ever start it.
  ok(await window.evaluate(() => !(settings.lanApi && settings.lanApi.enabled) && !settings.onlineEnabled), 'the LAN server is off in this profile');
  await window.evaluate((u) => {
    settings.cloud = { ...(settings.cloud || {}), enabled: true, shopId: 'shop1', url: u, token: 'tok1', role: 'owner' };
    clients.push({ id: 'c1', nameEn: 'Sara Example', email: 'sara@example.com', phone: '+966500000000' }, { id: 'c2', nameEn: 'Sam Sample', email: 'sam@example.com' });
    printLog.push({ id: 'j1', clientId: 'c1', client: 'Sara Example', status: 'completed', project: 'Desk organiser', price: 100, date: '2026-11-30' });
    // Online Store is a Professional pane; a fresh profile starts in Simple.
    settings.mode = 'professional';
    saveAll();
    applyMode();
    // What a Khayt Cloud sign-in does next (settings.js, after cloudLogin): the panes redraw.
    loadSettingsIntoForm();
    openSettingsSection('store');
  }, url);

  // ── A: the quote form ──
  ok(await waitFor(() => window.evaluate(() => !!document.querySelector('#quoteFormEmbedSection #qfe_enable'))), 'the quote form card reads the cloud and shows its switch');
  ok(seen.some((s) => s.method === 'GET' && s.url === '/v1/shops/shop1/embed'), 'GET /embed');
  const snips = await window.evaluate(() => [...document.querySelectorAll('#quoteFormEmbedSection .qfe-code')].map((p) => p.textContent));
  ok(snips.length === 3 && snips[0] === 'https://cloud.example/q/shop1?lang=en&theme=light', `three snippets, the link first (${snips[0]})`);
  ok(await window.evaluate(() => /12 prices given · 4 requests sent/.test(document.getElementById('quoteFormEmbedSection').textContent)), 'this month: prices given and requests sent');
  ok(await window.evaluate(() => /3 of 50 files/.test(document.getElementById('quoteFormEmbedSection').textContent)), 'files kept');

  await window.click('#qfe_enable');
  ok(await waitFor(() => seen.some((s) => s.method === 'PUT' && s.url === '/v1/shops/shop1/embed' && s.body.enabled === true)), 'the switch saves itself: PUT /embed { enabled: true }');
  ok(await waitFor(() => window.evaluate(() => document.getElementById('qfe_enable').getAttribute('aria-checked') === 'true')), 'and shows on');

  const puts = () => seen.filter((s) => s.method === 'PUT' && s.url === '/v1/shops/shop1/embed').length;
  const before = puts();
  await window.fill('#qfe_origins', 'https://shop.example/\nhttps://salla.sa');
  ok(await window.evaluate(() => /salla\.sa is shared by every store/.test(document.getElementById('qfe_shared').textContent)), 'the Salla warning appears as it is typed');
  await window.click('#quoteFormEmbedSection [data-qfe="save"]');
  ok(await window.evaluate(() => /Not an address the form can be framed on: https:\/\/shop\.example\//.test(document.getElementById('quoteFormEmbedSection').textContent)), 'a path is refused here, in the cloud\'s words');
  ok(puts() === before, 'and nothing was sent');
  await window.fill('#qfe_origins', 'https://shop.example\nhttps://shop.example:8443');
  await window.click('#quoteFormEmbedSection [data-qfe="save"]');
  ok(await waitFor(() => seen.some((s) => s.method === 'PUT' && s.url === '/v1/shops/shop1/embed' && s.body.origins.length === 2)), 'the website list saved: PUT /embed with both addresses');

  await window.click('#qfe_footer');
  ok(await waitFor(() => seen.some((s) => s.url === '/v1/shops/shop1/embed/footer' && s.body.hideFooter === true)), 'Hide "Quotes by Khayt": PUT /embed/footer');
  ok(await waitFor(() => window.evaluate(() => /needs the Studio plan/.test(document.getElementById('quoteFormEmbedSection').textContent))), 'refused (402) with the reason');
  ok(await window.evaluate(() => document.getElementById('qfe_footer').getAttribute('aria-checked') === 'false'), 'and the switch is put back');
  await shot('quote-form-en', '#quoteFormEmbedSection');

  // ── Parity 9: import requests as quotes automatically ──
  ok(await window.evaluate(() => document.getElementById('qfe_auto') && document.getElementById('qfe_auto').getAttribute('aria-checked') === 'false'), 'the auto-import switch is in the card, off');
  ok(await window.evaluate(async () => (await quoteFormAutoImportPass()) === 0), 'off: a pass imports nothing');
  ok(!seen.some((s) => s.url.startsWith('/v1/shops/shop1/intake')), 'off: the queue is not even read');
  await window.click('#qfe_auto');
  ok(await window.evaluate(() => localStorage.getItem('khayt.quoteForm.autoImport') === '1' && document.getElementById('qfe_auto').getAttribute('aria-checked') === 'true'), 'on, for this computer');
  // Unattended, a request is deleted only on a save the store CONFIRMS
  // (flushSave() === true, renderer/app-state.js since #2895).
  const confirms = await window.evaluate(async () => (await flushSave()) === true);
  ok(confirms, 'a save says it landed (flushSave resolves true)');
  ok(await window.evaluate(async () => (await quoteFormAutoImportPass()) === 1), 'a pass brings the quote-form request in');
  ok(seen.some((s) => s.method === 'GET' && s.url === '/v1/shops/shop1/intake/q1/file'), 'its file was downloaded');
  const fileAt = seen.findIndex((s) => s.url === '/v1/shops/shop1/intake/q1/file');
  const delAt = seen.findIndex((s) => s.method === 'DELETE' && s.url === '/v1/shops/shop1/intake/q1');
  ok(delAt > fileAt && fileAt >= 0, 'and only then the request deleted');
  ok(!seen.some((s) => s.method === 'DELETE' && s.url === '/v1/shops/shop1/intake/s1'), 'the store order is left alone');
  const q = await window.evaluate(() => { const o = printLog.find((x) => x.intakeId === 'q1'); return o && { status: o.status, sent: o.quoteSentAt, at: o.intakeAt, files: o.attachedFiles, note: o.internalNotes, client: o.clientId, suggest: o.contactSuggestion }; });
  ok(q && q.status === 'quote' && q.sent === null, 'a quote, not sent to anyone');
  ok(q && q.at === '2026-12-01T09:00:00.000Z', 'stamped with the request and when it was filed');
  ok(q && q.files.length === 1 && q.files[0].fromVisitor === true && q.files[0].size === MODEL.length, 'the checked file is attached, marked as the visitor\'s');
  ok(q && /imported automatically/.test(q.note), 'labelled as imported automatically');
  ok(q && q.client && q.client !== 'c1' && q.suggest && q.suggest.clientId === 'c1' && q.suggest.matched === 'email' && q.suggest.preselect === false, 'NOT put on Sara, whose email it gave: on a customer of its own, which looks like her');
  const onDisk = await window.evaluate(async () => { const s = await window.hubAPI.loadStore(); return !!(s && (s.printLog || []).some((o) => o.intakeId === 'q1')); });
  ok(onDisk, 'the quote is in the book on disk');
  ok(await waitFor(() => window.evaluate(() => /1 request came in as a quote/.test(document.getElementById('quoteFormEmbedSection').textContent))), 'the card says what came in');
  ok(await window.evaluate(async () => (await quoteFormAutoImportPass()) === 0) && (await window.evaluate(() => printLog.filter((x) => x.intakeId === 'q1').length)) === 1, 'a second pass makes nothing twice');
  await shot('quote-form-auto-en', '#quoteFormEmbedSection');

  // A save that really fails on disk (the book's path made a folder, so the
  // write cannot land) deletes nothing on Khayt Cloud: the request and the
  // customer's file stay.
  {
    intake.push({ id: 'q2', createdAt: '2026-12-01T10:00:00Z', payload: { source: 'quote-form', title: 'Hinge', name: 'Sam Sample', contact: 'sam@example.com', file: { name: 'bracket.stl', bytes: MODEL.length, sha256: MODEL_SHA } } });
    const book = path.join(userData, 'khayt-store.json');
    const kept = book + '.e2e-kept';
    fs.renameSync(book, kept);
    fs.mkdirSync(book); fs.writeFileSync(path.join(book, 'x'), 'not a book');
    try {
      ok(await window.evaluate(async () => (await flushSave()) === false), 'with the disk refusing, a save says false');
      ok(await window.evaluate(async () => (await quoteFormAutoImportPass()) === 0), 'a failed save: the pass counts nothing in');
      ok(!seen.some((s) => s.method === 'DELETE' && s.url === '/v1/shops/shop1/intake/q2'), 'and nothing is deleted on Khayt Cloud');
      ok(intake.some((x) => x.id === 'q2'), 'the request is still there, with its file');
      // The Import button, pressed while the disk still refuses: no delete either.
      ok((await window.evaluate((it) => importIntakeAsQuote(it, settings.cloud), intake.find((x) => x.id === 'q2'))) === false, 'Import pressed by hand while the disk still refuses: refused');
      ok(!seen.some((s) => s.method === 'DELETE' && s.url === '/v1/shops/shop1/intake/q2'), 'Import pressed by hand while the save fails deletes nothing either');
      ok(await window.evaluate(() => /could not be saved/.test(document.getElementById('quoteFormEmbedSection').textContent)), 'and the card says why');
    } finally {
      fs.rmSync(book, { recursive: true, force: true });
      fs.renameSync(kept, book);
    }
    ok(await window.evaluate(async () => (await flushSave()) === true), 'the disk back: saves land again');
    // Since the one allocator (#3178) a quote's number is a write in main, so with the disk refusing NO
    // quote was made at all (a failed save counts nothing in): the request stayed on Khayt Cloud, its
    // hold let go. With the disk back, the next pass takes it in, once.
    ok(await window.evaluate(async () => (await quoteFormAutoImportPass()) === 1), 'the disk back: the kept request comes in now');
    ok(await window.evaluate(() => printLog.filter((x) => x.intakeId === 'q2').length === 1), 'Sam\'s request is one quote, not two');
  }

  // The suggestion, answered by hand: the badge on the job in Orders, then
  // Link. The quote goes on Sara and the customer the import made is gone.
  {
    await window.evaluate(() => switchTab('logs-tab'));
    const badge = '[data-act="contact-suggest"]';
    ok(await waitFor(() => window.evaluate((sel) => [...document.querySelectorAll(sel)].some((b) => /Looks like Sara Example\?/.test(b.textContent)), badge)), 'the job shows "Looks like Sara Example?"');
    await shot('contact-suggest-badge-en', '#logs-tab');
    await window.evaluate((sel) => [...document.querySelectorAll(sel)].find((b) => /Sara Example/.test(b.textContent)).click(), badge);
    await window.waitForSelector('input[name="contactSuggest"][value="link"]');
    ok(await window.evaluate(() => !document.querySelector('input[name="contactSuggest"]:checked')), 'an email alone pre-selects nothing');
    ok(await window.evaluate(() => /gave the email address of Sara Example/.test(document.querySelector('.modal-body').textContent)), 'the question says why');
    await shot('contact-suggest-ask-en', '.modal');
    await window.check('input[name="contactSuggest"][value="link"]');
    await window.click('[data-act="save"]');
    const after = await window.evaluate((made) => { const o = printLog.find((x) => x.intakeId === 'q1'); return { client: o.clientId, pending: 'contactSuggestion' in o, made: clients.some((c) => c.id === made) }; }, q.client);
    ok(after.client === 'c1' && !after.pending && !after.made, 'Link: on Sara, the question gone, the made customer removed');
    // Sam's request (taken in once the disk came back) looks like Sam: linked too,
    // so the customer list below is the two it started with.
    ok(await window.evaluate(() => { const o = printLog.find((x) => x.intakeId === 'q2'); return !!(o && o.contactSuggestion && o.contactSuggestion.clientId === 'c2' && resolveContactSuggestion(o.id, true) && o.clientId === 'c2'); }), 'Sam\'s request, linked to Sam');
  }

  // Back to the store settings the customer-records switch is in: the
  // suggestion block above left the app on the Orders tab.
  await window.evaluate(() => openSettingsSection('store'));
  await window.waitForSelector('#cr_enable', { state: 'visible' });

  // ── B: customer records ──
  ok(await window.evaluate(() => document.getElementById('cr_enable').getAttribute('aria-checked') === 'false'), 'customer records start off');
  await window.click('#cr_enable');
  ok(await waitFor(() => seen.some((s) => s.method === 'PUT' && s.url === '/v1/shops/shop1/customers' && s.body.enable === true)), 'on by hand: PUT /customers with enable');
  const first = seen.find((s) => s.method === 'PUT' && s.url === '/v1/shops/shop1/customers');
  ok(first.body.customers.map((c) => c.email).join() === 'sara@example.com,sam@example.com', 'both customers with an email');
  ok(first.body.customers[0].orders[0].orderId === 'j1', 'with the job linked to her');
  ok(await waitFor(() => window.evaluate(() => /Sent to Khayt Cloud\. Customers: 2\./.test(document.getElementById('customerRecordsSection').textContent))), 'the card says it was sent');
  await shot('customer-records-en', '#customerRecordsSection');

  const putsC = () => seen.filter((s) => s.method === 'PUT' && s.url === '/v1/shops/shop1/customers');
  const n = putsC().length;
  await window.evaluate(() => { deleteClient('c1'); });   // she has a job, so the erase offers the full erase
  await window.waitForSelector('input[name="eraseMode"][value="full"]');
  await window.check('input[name="eraseMode"][value="full"]');
  await window.click('[data-act="save"]');
  ok(await waitFor(() => putsC().length > n), 'an erase sends at once, not in ten minutes');
  const last = putsC()[putsC().length - 1];
  ok(last.body.customers.map((c) => c.email).join() === 'sam@example.com', 'without the erased customer');
  ok(last.body.enable === undefined, 'and without enable (not a press of the switch)');

  await window.evaluate(() => openSettingsSection('store'));
  await window.click('#cr_enable');
  ok(await waitFor(() => seen.some((s) => s.method === 'DELETE' && s.url === '/v1/shops/shop1/customers?scope=shop')), 'off by hand: DELETE ?scope=shop');
  ok(await window.evaluate(() => settings.customerRecords && settings.customerRecords.enabled === false), 'written to the book');

  // ── C: Arabic ──
  await window.evaluate(() => { i18n.set('ar'); openSettingsSection('store'); });
  ok(await waitFor(() => window.evaluate(() => /نموذج التسعير لمتجرك/.test(document.getElementById('quoteFormEmbedSection').textContent))), 'the quote form card in Arabic');
  ok(await window.evaluate(() => /العملاء في متجرك الإلكتروني/.test(document.getElementById('customerRecordsSection').textContent)), 'customer records in Arabic');
  ok(await window.evaluate(() => !/\b(qfe|cr)\.[a-z_]+/.test(document.getElementById('quoteFormEmbedSection').textContent + document.getElementById('customerRecordsSection').textContent)), 'no key shows through');
  await shot('quote-form-ar', '#quoteFormEmbedSection');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await electronApp.close().catch(() => {});
  server.close();
}
if (failed) process.exit(1);
console.log('quote form + customer records e2e: all good');
