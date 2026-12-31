'use strict';
/**
 * Send quote dead-ended when the LAN server was off (UI review Dec 13, bug 7): the sheet said the server
 * was not running and offered Settings, nothing else. It now says why the link would not open and offers the
 * other ways to send the quote: a cloud link (when Khayt Cloud is connected and the job can be published),
 * the quote as a PDF, or starting the LAN server. Drives the real renderer/integrations.js sheet in a DOM.
 */
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const opened = [];
after(() => { for (const w of opened) w.close(); });

async function send({ cloud, order, lanOk = false } = {}) {
  const dom = new JSDOM('<!doctype html><div id="modalMount"></div>', { runScripts: 'outside-only', url: 'https://khayt.local/' });
  const w = dom.window;
  opened.push(w);
  const job = Object.assign({ id: 'J1', status: 'quote', price: 100, trackingToken: 'tok' }, order || {});
  w.eval('var settings = {}, printLog = [], clients = [];');
  w.settings.cloud = cloud || {};
  w.printLog.push(job);
  Object.assign(w, {
    t: (k) => k,
    escapeHtml: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    toast: () => {},
    CSS: { escape: (v) => String(v) },
  });
  w.eval('var $ = (sel) => document.querySelector(sel); var $$ = (sel) => Array.from(document.querySelectorAll(sel));');
  w.eval(read('renderer/shell.js'));
  w.eval(read('renderer/integrations.js'));
  const calls = [];
  w.publishOrderToCloudPortal = (id) => calls.push(['cloud', id]);
  w.exportInvoicePDF = (id, opts) => calls.push(['pdf', id, opts]);
  w.buildLanQuoteApprovalUrl = (base, o) => `${base}/quote/${o.id}`;
  w.hubAPI = { getLanUrl: async () => (lanOk ? { ok: true, url: 'http://192.0.2.10:8080' } : { ok: false }), generateQR: async () => '' };
  await w.openQuoteApprovalLinkModal('J1');
  const doc = w.document;
  return { w, doc, calls, body: () => doc.querySelector('#modalMount').textContent, open: () => !!doc.querySelector('#modalMount .modal, #modalMount [data-act="cancel"]') };
}
const CLOUD = { enabled: true, shopId: 'S1' };

test('LAN off, Cloud connected: it says why, and the cloud link comes first', async () => {
  const s = await send({ cloud: CLOUD });
  assert.match(s.body(), /lan\.not_running/);
  assert.match(s.body(), /quote\.lan_off_why/);
  const cloudBtn = s.doc.getElementById('quoteLanOffCloud');
  assert.ok(cloudBtn, 'a cloud link is offered');
  assert.ok(cloudBtn.classList.contains('primary'));
  assert.equal(s.doc.getElementById('quoteLanOffCloudHint'), null, 'no "connect Cloud" hint when it is connected');
  cloudBtn.click();
  assert.deepEqual(s.calls, [['cloud', 'J1']]);
  assert.equal(s.doc.getElementById('quoteLanOffCloud'), null, 'the sheet closed');
});

test('LAN off, no Cloud: the PDF is the way, and it says how to get a link that works anywhere', async () => {
  const s = await send({ cloud: {} });
  assert.equal(s.doc.getElementById('quoteLanOffCloud'), null);
  const pdf = s.doc.getElementById('quoteLanOffPdf');
  assert.ok(pdf.classList.contains('primary'), 'the PDF is the main way when there is no cloud');
  assert.ok(s.doc.getElementById('quoteLanOffCloudHint'));
  pdf.click();
  assert.deepEqual(JSON.parse(JSON.stringify(s.calls)), [['pdf', 'J1', { askWhere: true, openAfter: true }]]);
});

test('no cloud link for a job it cannot publish: a page still coming down', async () => {
  for (const order of [{ portalTakedownPending: true }]) {
    const s = await send({ cloud: CLOUD, order });
    assert.equal(s.doc.getElementById('quoteLanOffCloud'), null, JSON.stringify(order));
    assert.ok(s.doc.getElementById('quoteLanOffPdf'));
  }
  const fresh = await send({ cloud: CLOUD, order: { trackingToken: '' } });
  assert.ok(fresh.doc.getElementById('quoteLanOffCloud'), 'a job without a code gets one when it is published');
  const off = await send({ cloud: { enabled: false, shopId: 'S1' } });
  assert.equal(off.doc.getElementById('quoteLanOffCloud'), null, 'Cloud switched off');
});

test('Settings stays one press away, with its own label', async () => {
  const s = await send({ cloud: {} });
  const b = s.doc.querySelector('[data-act="open-settings-from-modal"]');
  assert.equal(b.textContent.trim(), 'quote.start_lan');
});

test('LAN on: the link sheet as before', async () => {
  const s = await send({ cloud: CLOUD, lanOk: true });
  assert.equal(s.doc.getElementById('quoteLanOffPdf'), null);
  assert.match(s.body(), /192\.0\.2\.10/);
});

test('every locale has the five keys', () => {
  for (const lang of ['en', 'ar', 'fr', 'de', 'es', 'ja', 'zh', 'tr', 'pt-BR']) {
    const src = read(`renderer/locales/${lang}.js`);
    for (const k of ['quote.lan_off_why', 'quote.lan_off_choose', 'quote.send_cloud', 'quote.cloud_hint', 'quote.start_lan']) {
      assert.ok(src.includes(`"${k}": "`), `${lang} ${k}`);
    }
  }
});
