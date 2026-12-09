#!/usr/bin/env node
/**
 * The help articles' Windows/Linux screenshots (khayt-website draft #210: 23 slots, 7 of them the
 * desktop's), captured from the desktop app with DEMO DATA in a THROWAWAY profile, EN and AR.
 * Never someone's live app: the profile is a temp dir, deleted at the end.
 *
 * Runs on CI (.github/workflows/help-screenshots.yml, manual dispatch) under xvfb:
 *   xvfb-run -a node scripts/capture-help-screenshots.mjs
 * Writes <out>/<lang>/<slot>.png and <out>/manifest.json (slot → article, caption, files, sizes),
 * so the Website lane can give each slot its `img`. KHAYT_SHOTS_OUT sets <out>; KHAYT_SHOTS_LANGS
 * and KHAYT_SHOTS_KEYS narrow it for iterating.
 *
 * The 16 Mac and iPhone slots are not here: they need the native apps (the Mac's sample shop, an
 * iPhone simulator paired to it).
 */
import { _electron as electron } from 'playwright-core';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildScreenshotDemoStore } from './screenshot-demo-store.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outRoot = process.env.KHAYT_SHOTS_OUT || path.join(os.tmpdir(), 'khayt-help-shots');
const VIEWPORT = { width: 1440, height: 940 };

/** The seven desktop slots of #210, by the article they illustrate and the screen it names. */
export const SLOTS = [
  { key: 'setup-business-details', article: 'help/setup', screen: 'The setup wizard: Your business details', fresh: true },
  { key: 'job-new-order-form', article: 'help/job', screen: 'The new order form' },
  { key: 'order-flow-production-board', article: 'help/order-flow', screen: 'The production board, with jobs in each column' },
  { key: 'spools-low-stock', article: 'help/spools', screen: 'Inventory with the Low stock alert' },
  { key: 'invoice-tax-qr', article: 'help/invoice', screen: 'A tax invoice with its QR code' },
  { key: 'credit-note', article: 'help/credit-note', screen: 'A credit note, showing the invoice it reverses' },
  { key: 'vat-return-figures', article: 'help/vat-return', screen: 'The VAT return figures for a period' },
];

const pick = (name, all, id) => {
  const raw = process.env[name];
  if (!raw) return all;
  const want = raw.split(',').map((s) => s.trim());
  return all.filter((x) => want.includes(id(x)));
};
const langs = pick('KHAYT_SHOTS_LANGS', ['en', 'ar'], (l) => l);
const slots = pick('KHAYT_SHOTS_KEYS', SLOTS, (s) => s.key);

const manifest = { generatedAt: new Date().toISOString(), app: 'desktop', viewport: VIEWPORT, slots: [] };
const notes = [];

async function launch(userData) {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userData}`], cwd: root,
    env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1', KHAYT_USER_DATA: userData },
    timeout: 120_000,
  });
  const page = await app.firstWindow();
  await page.setViewportSize(VIEWPORT);
  await page.waitForSelector('.khayt-app', { timeout: 90_000 });
  // A print dialog would block the window under xvfb: the documents are shown, never printed.
  await page.evaluate(() => { window.print = () => {}; });
  return { app, page };
}

async function setLang(page, lang) {
  await page.evaluate((l) => {
    if (typeof settings !== 'undefined' && settings) settings.lang = l;
    if (typeof i18n !== 'undefined' && typeof i18n.set === 'function') i18n.set(l, { silent: true });
    if (typeof applyTheme === 'function' && settings) applyTheme(settings.theme || 'light');
    if (typeof applyDesignSettings === 'function') applyDesignSettings();
    if (typeof initialRender === 'function' && document.querySelector('#setup-wizard')?.style.display === 'none') initialRender();
    document.querySelector('#toastContainer')?.replaceChildren();
  }, lang);
  await page.waitForTimeout(600);
}

function record(slot, lang, file, size) {
  let entry = manifest.slots.find((s) => s.key === slot.key);
  if (!entry) { entry = { key: slot.key, article: slot.article, screen: slot.screen, files: {} }; manifest.slots.push(entry); }
  entry.files[lang] = { file: path.relative(outRoot, file), width: size.width, height: size.height };
}

/** Width and height from a PNG's IHDR chunk (bytes 16–23, big-endian). */
function pngSize(file) {
  const head = Buffer.alloc(24);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, head, 0, 24, 0); } finally { fs.closeSync(fd); }
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}

async function shoot(page, slot, lang, target) {
  const dir = path.join(outRoot, lang);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${slot.key}.png`);
  const loc = target ? page.locator(target).first() : null;
  if (loc) await loc.screenshot({ path: file, type: 'png' });
  else await page.screenshot({ path: file, type: 'png' });
  // The size the PNG really has (its IHDR), not the element's box, which can round a pixel off
  // (Website lane: invoice-tax-qr listed 762, the file was 763).
  record(slot, lang, file, pngSize(file));
  console.log(`  ${lang}/${slot.key}.png`);
}

/**
 * The rendered document in the print area, captured AS PRINTED: under print media the app hides
 * itself and the paper shows with its own print styles (on screen, the app's table styles bled into
 * it: dark rows, dark text).
 */
async function shootPrinted(page, slot, lang) {
  await page.emulateMedia({ media: 'print' });
  await page.waitForTimeout(500);
  try { await shoot(page, slot, lang, '#invoice-print-area'); }
  finally { await page.emulateMedia({ media: 'screen' }); }
}

/** An HTML document (the VAT return) in a frame sized to its content, on white. */
async function showDocument(page, html) {
  await page.evaluate((h) => new Promise((resolve) => {
    let host = document.getElementById('helpShotDoc');
    if (!host) { host = document.createElement('div'); host.id = 'helpShotDoc'; document.body.appendChild(host); }
    host.setAttribute('style', 'position:fixed;inset:0;z-index:2147483646;overflow:auto;background:#fff;padding:0;');
    host.innerHTML = '<iframe id="helpShotFrame" style="display:block;width:900px;height:400px;border:0;background:#fff"></iframe>';
    const f = document.getElementById('helpShotFrame');
    f.onload = () => { f.style.height = (f.contentDocument.documentElement.scrollHeight + 8) + 'px'; resolve(); };
    f.srcdoc = h;
  }), html);
  await page.waitForTimeout(400);
}
async function hideDocument(page) {
  await page.evaluate(() => { document.getElementById('helpShotDoc')?.remove(); const a = document.getElementById('invoice-print-area'); if (a) a.innerHTML = ''; });
}

let total = 0;
const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-help-fresh-'));
const demo = fs.mkdtempSync(path.join(os.tmpdir(), 'khayt-help-demo-'));
let app;
try {
  fs.mkdirSync(outRoot, { recursive: true });

  // ── 1. A fresh profile: the setup wizard, at "Your business details" ──
  const wiz = slots.find((s) => s.fresh);
  if (wiz) {
    ({ app } = await launch(fresh));
    const page = await app.firstWindow();
    await page.waitForFunction(() => document.querySelector('#setup-wizard')?.style.display === 'flex', { timeout: 60_000 });
    for (const lang of langs) {
      await page.evaluate((l) => {
        i18n.set(l, { silent: true });
        const w = document.getElementById('setup-wizard');
        i18n.applyToDom?.(w);
        w.querySelectorAll('.wizard-step').forEach((s) => { s.style.display = 'none'; });
        document.getElementById('wiz-step-5').style.display = '';
        w.querySelectorAll('.wizard-dot').forEach((d) => d.classList.toggle('active', parseInt(d.dataset.step, 10) <= 5));
        const name = document.getElementById('wizBizName');
        if (name) name.value = l === 'ar' ? 'استوديو الأثر للطباعة ثلاثية الأبعاد' : 'Al-Athar 3D Print Studio';
        const cur = document.getElementById('wizCurrency');
        if (cur && [...cur.options].some((o) => o.value === 'SAR')) cur.value = 'SAR';
      }, lang);
      await page.waitForTimeout(500);
      await shoot(page, wiz, lang, null);
      total += 1;
    }
    await app.close();
    app = null;
  }

  // ── 2. The demo shop ──
  const rest = slots.filter((s) => !s.fresh);
  if (rest.length) {
    ({ app } = await launch(demo));
    const page = await app.firstWindow();
    const store = buildScreenshotDemoStore();
    store.settings = Object.assign({}, store.settings, {
      firstRun: false, firstRunDone: true,
      // A VAT-registered Saudi shop, so the invoice is a TAX invoice with its QR code.
      // `vat` is the key the invoice reads (renderer/invoicing.js); Phase 2 needs a certificate,
      // so the help's picture is the Phase 1 QR every registered shop gets.
      enableVat: true, vatRate: 15, enableZatca: true, vat: '300000000000003',
      // The look a new shop gets: the default design, light.
      theme: 'light', designTheme: 'khayt',
      zatcaPhase2: Object.assign({}, (store.settings && store.settings.zatcaPhase2) || {}, { enabled: false }),
    });
    const saved = await page.evaluate(async (s) => window.hubAPI.saveStore(s), store);
    if (!saved || !saved.ok) throw new Error('saveStore failed: ' + JSON.stringify(saved));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.khayt-app', { timeout: 90_000 });
    await page.waitForFunction(() => typeof printLog !== 'undefined' && printLog.length > 5 && typeof window.KhaytShell?.switchTab === 'function', { timeout: 60_000 });
    await page.evaluate(() => { window.print = () => {}; const w = document.querySelector('#setup-wizard'); if (w) w.style.display = 'none'; });

    for (const lang of langs) {
      await setLang(page, lang);
      for (const slot of rest) {
        await hideDocument(page);
        await page.evaluate(() => { document.querySelector('#modalMount')?.replaceChildren(); document.querySelector('#toastContainer')?.replaceChildren(); });
        if (slot.key === 'job-new-order-form') {
          await page.evaluate(() => window.KhaytShell.switchTab('queue-tab'));
          await page.evaluate(() => { if (typeof openNewJobSheet === 'function') openNewJobSheet(); });
          await page.waitForTimeout(900);
          await shoot(page, slot, lang, null);
          await page.keyboard.press('Escape');
        } else if (slot.key === 'order-flow-production-board') {
          await page.evaluate(() => window.KhaytShell.switchTab('queue-tab'));
          await page.waitForTimeout(900);
          await shoot(page, slot, lang, '.khayt-app');
        } else if (slot.key === 'spools-low-stock') {
          await page.evaluate(() => window.KhaytShell.switchTab('inventory-tab'));
          await page.waitForTimeout(900);
          const shown = await page.evaluate(() => /low/i.test(document.getElementById('inventory-tab')?.innerHTML || ''));
          if (!shown) notes.push(`${lang}/${slot.key}: no low-stock alert found on the inventory screen`);
          await shoot(page, slot, lang, '.khayt-app');
        } else if (slot.key === 'invoice-tax-qr') {
          const ok = await page.evaluate(async () => {
            const o = printLog.find((x) => x && x.status === 'completed' && +x.price > 0);
            if (!o) return 'no completed job';
            await renderInvoiceForOrder(o);
            const a = document.getElementById('invoice-print-area');
            if (!a || !a.innerHTML) return 'nothing rendered';
            // The document's own "no ZATCA QR code" box, not merely the absence of an image (a logo is one).
            return a.textContent.includes(t('inv.qr_not_compliant')) ? 'the invoice says it has no ZATCA QR code' : 'ok';
          });
          if (ok !== 'ok') notes.push(`${lang}/${slot.key}: ${ok}`);
          await shootPrinted(page, slot, lang);
        } else if (slot.key === 'credit-note') {
          // Issued for the picture, then UNDONE (the job put back as it was, the shop's counter too),
          // so every language's shots, the VAT figures included, are of the same book.
          const ok = await page.evaluate(() => {
            const o = printLog.filter((x) => x && x.status === 'completed' && +x.price > 0)[1];
            if (!o || typeof generateCreditNote !== 'function') return 'no job to credit';
            window.__helpShotUndo = { id: o.id, job: JSON.parse(JSON.stringify(o)), next: settings.cnNumNext, year: settings.cnNumYear };
            generateCreditNote(o, Math.round(+o.price * 0.25), settings.lang === 'ar' ? 'قطعة وصلت مخدوشة' : 'One part arrived scratched');
            return 'ok';
          });
          if (ok !== 'ok') notes.push(`${lang}/${slot.key}: ${ok}`);
          await page.waitForTimeout(400);
          await page.evaluate(() => { document.querySelector('#modalMount')?.replaceChildren(); });
          await shootPrinted(page, slot, lang);
          await page.evaluate(() => {
            const u = window.__helpShotUndo;
            if (!u) return;
            const i = printLog.findIndex((x) => x && x.id === u.id);
            if (i !== -1) printLog[i] = u.job;
            settings.cnNumNext = u.next;
            settings.cnNumYear = u.year;
            delete window.__helpShotUndo;
            try { saveAll(); } catch (e) { /* the throwaway profile */ }
          });
        } else if (slot.key === 'vat-return-figures') {
          const html = await page.evaluate(() => {
            const year = new Date().getFullYear();
            const boxes = KhaytVatReturn.boxes(printLog, expenses || [], {
              settings, clients: (typeof clients !== 'undefined' ? clients : []),
              currencies: (typeof CURRENCIES !== 'undefined') ? CURRENCIES : undefined,
              from: `${year}-01-01`, to: `${year}-12-31`, revenueOf: orderNetRevenueBase,
            });
            return KhaytVatReturn.html(boxes, { shopName: shopName() || '', periodTitle: String(year), currencySymbol: currencySymbol(),
              // The export's own options (renderer/operations-extras.js): the summary in the shop's language.
              t, lang: (typeof i18n !== 'undefined' && i18n.current) || 'en', dir: document.documentElement.dir === 'rtl' ? 'rtl' : 'ltr' });
          });
          await showDocument(page, html);
          await shoot(page, slot, lang, '#helpShotFrame');
        }
        total += 1;
      }
    }
  }

  manifest.notes = notes;
  fs.writeFileSync(path.join(outRoot, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`\nDone: ${total} screenshots in ${outRoot}`);
  if (notes.length) console.log('Check these by eye:\n  ' + notes.join('\n  '));
} finally {
  if (app) await app.close().catch(() => {});
  fs.rmSync(fresh, { recursive: true, force: true });
  fs.rmSync(demo, { recursive: true, force: true });
}
