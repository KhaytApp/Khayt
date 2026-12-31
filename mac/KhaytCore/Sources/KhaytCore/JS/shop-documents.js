'use strict';

/**
 * The shop's other papers: the packing slip, the delivery note, the work order
 * and a customer's account statement.
 *
 * Each lived as a template string inside a renderer handler, so only the
 * Electron window could print one. The native Mac app could invoice a job and
 * could not hand anybody the slip that goes in the box with it. The bodies
 * moved here UNCHANGED and their renderer globals became one argument, `ctx`,
 * the way `lib/invoice-document.js` was lifted before them — so the desktop
 * prints exactly what it printed, and the Mac prints the same paper.
 *
 * RETURNS STRINGS. Printing is each app's own business: the desktop writes the
 * packing slip into a window of its own and the other three into
 * `#invoice-print-area`; the Mac draws them in WebKit and saves a PDF.
 *
 * PURE: no globals beyond the sibling modules every host loads first
 * (`KhaytInvoiceLanguage`), no clock beyond what `ctx` hands in.
 *
 * `ctx`:
 *   t(key, vars)             the interface language's words
 *   tIn(lang, key, vars)     another language's words (bilingual documents)
 *   lang                     the interface language, `i18n.current`
 *   escapeHtml(s)
 *   settings, clients, machines, inventory
 *   docs                     this order's product documents (`docsForOrder`)
 *   shopName                 the shop's name in its content language
 *   safeBizLogo              the shop's logo as a base64 `data:image/` URL, or '' (checked again here, isDataImageUrl)
 *   brandMark                the mark printed when there is no logo
 *   safeCssColor(v, fb)
 *   jobRef(order)            the job's readable number
 *   localName(client)
 *   formatPrintDate(iso)
 *   today                    `YYYY-MM-DD`, in the shop's calendar
 *   localeTag                the BCP 47 tag dates are written in
 *   fmtPrice(n)              money in the shop's currency
 *   orderRevenueBase(o), orderOwedBase(o), orderToBase(n, o), payStatus(o)
 */
(function (global) {

  /** A material as it is shown: without the low-stock sign older versions saved with it (lib/invoice-document.js shownMaterial). */
  const shownMaterial = (m) => { const D = global.KhaytInvoiceDocument || (typeof require === 'function' ? require('./invoice-document.js') : null); return D ? D.shownMaterial(m) : m; };

  /*
   * ONE RULE FOR AN IMAGE DATA URL, everywhere a picture from the book is written into src="…": these
   * documents, the credit note (lib/invoice-reversal.js) and the window (renderer/util.js safeImageSrc,
   * which the logo goes through), so the app and its documents never disagree about which logo shows.
   * It lives here because this module is already loaded on every host (both windows, the Mac).
   *
   * The WHOLE string must be a base64 data URL of an image the apps show: png, jpeg/jpg, gif, webp or
   * svg+xml (case-insensitive). Base64 only, anchored at both ends against the base64 alphabet, so
   * nothing can follow the payload and no raw `<` or quote can be in it. An SVG is allowed (the logo
   * picker offers it) because these URLs are only ever an <img src>, where an SVG's scripts never run:
   * never inlined, never an <object>, never a CSS url().
   */
  const DATA_IMAGE_URL = /^data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/]*={0,2}$/i;
  function isDataImageUrl(s) {
    return typeof s === 'string' && DATA_IMAGE_URL.test(s);
  }
  // The logo as the host passed it, checked WHOLE here too.
  const logoOf = (ctx) => (isDataImageUrl(ctx.safeBizLogo) ? ctx.safeBizLogo : '');
  const language = () => (typeof global.KhaytInvoiceLanguage !== 'undefined')
    ? global.KhaytInvoiceLanguage
    : (function () {
        try { return require('./invoice-language.js'); } catch (e) { return null; }
      })();

  function docLanguage(ctx) {
    const settings = ctx.settings || {};
    const L = language();
    if (!L) return { bilingual: false, secondary: null };
    return L.resolveDocumentLanguage({
      mode: settings.invoiceBilingual, lang: ctx.lang,
      secondary: settings.invoiceSecondLang, enableZatca: settings.enableZatca,
    });
  }

  /** Who a paper is for: the CUSTOMER, as on the invoice (renderInvoice in
   *  lib/invoice-document.js). These two papers read `order.project` first,
   *  the free-text "Description", so a job linked to Sara was delivered to
   *  "Turbine bracket" with Sara's phone under it. Linked customer first,
   *  then a typed customer name, then the description (what a shop that
   *  types its customer there has always relied on), then walk-in. */
  function addresseeName(order, ctx) {
    const linked = clientOf(order, ctx);
    return (linked ? String(ctx.localName(linked) || '').trim() : '')
      || String(order.client || '').trim()
      || String(order.project || '').trim()
      || ctx.t('inv.walk_in');
  }

  function clientOf(order, ctx) {
    const list = Array.isArray(ctx.clients) ? ctx.clients : [];
    return order && order.clientId ? (list.find((c) => c && c.id === order.clientId) || null) : null;
  }

  // ── PACKING SLIP ───────────────────────────────────────────────────────
  //
  // A whole page of its own, with its own styles: the desktop opens it in a
  // window by itself rather than in the invoice's print area.
  function packingSlipHtml(order, ctx) {
    const { t, escapeHtml, jobRef } = ctx;
    const settings = ctx.settings || {};
    const client = clientOf(order, ctx);
    const clientName = client ? ctx.localName(client) : (order.client || '');
    const clientPhone = client?.phone || '';
    const deliveryAddr = order.deliveryAddress
      || (client?.addresses?.[0]?.address || '');
    const shopName = ctx.shopName || 'Khayt';
    const shopPhone = settings.phone || '';
    const shopEmail = settings.email || '';
    const accentColor = ctx.safeCssColor(settings.invAccentColor, '#5E2E14');
    const tag = ctx.localeTag;
    const dateStr = order.completedAt
      ? new Date(order.completedAt).toLocaleDateString(tag)
      : order.date || ctx.today;

    const parts = order.parts || [];
    const rowsHtml = parts.map(p => {
      const qty = p.qty || 1;
      const wt = Math.round((+p.printWeight || 0) * qty);
      return `<tr>
      <td>${escapeHtml(p.name || order.project || '—')}</td>
      <td>${escapeHtml(shownMaterial(p.material || order.material) || '—')}</td>
      <td>${escapeHtml(p.color || p.colour || '—')}</td>
      <td style="text-align:center;">${qty}</td>
      <td style="text-align:right;">${wt > 0 ? wt + 'g' : '—'}</td>
    </tr>`;
    }).join('');

    const totalWeight = parts.reduce((s, p) => s + (+p.printWeight || 0) * (p.qty || 1), 0);
    const totalQty = parts.reduce((s, p) => s + (p.qty || 1), 0);

    // Printed output must follow the shop's own language, not default to LTR English.
    const docLang = ctx.lang === 'ar' ? 'ar' : 'en';
    const docDir = docLang === 'ar' ? 'rtl' : 'ltr';
    return `<!DOCTYPE html>
<html lang="${docLang}" dir="${docDir}">
<head>
<meta charset="UTF-8">
<title>Packing Slip — ${escapeHtml(jobRef(order))}</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family:-apple-system,'Segoe UI',sans-serif; font-size:11pt; color:#111; background:#fff; padding:20mm; }
  .header { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:10mm; border-bottom:2px solid ${accentColor}; padding-bottom:6mm; }
  .shop-name { font-size:18pt; font-weight:800; color:${accentColor}; }
  .shop-sub { font-size:9pt; color:#666; margin-top:2mm; }
  .slip-title { font-size:22pt; font-weight:700; color:${accentColor}; text-align:right; text-transform:uppercase; letter-spacing:1pt; }
  .slip-meta { font-size:9.5pt; color:#444; text-align:right; margin-top:2mm; line-height:1.7; }
  .section { margin-bottom:8mm; }
  .section-label { font-size:8pt; text-transform:uppercase; letter-spacing:.5pt; color:#888; margin-bottom:1.5mm; font-weight:700; }
  .bill-to { font-size:11pt; line-height:1.6; }
  table { width:100%; border-collapse:collapse; margin-bottom:6mm; }
  thead tr { background:${accentColor}; color:#fff; }
  thead th { padding:3mm 4mm; text-align:left; font-size:9pt; font-weight:700; letter-spacing:.3pt; }
  thead th:last-child, thead th:nth-child(4) { text-align:right; }
  tbody tr:nth-child(even) { background:#f9fafb; }
  td { padding:2.5mm 4mm; font-size:10pt; border-bottom:0.3mm solid #e5e7eb; }
  td:last-child, td:nth-child(4) { text-align:right; }
  tfoot td { padding:3mm 4mm; font-size:10.5pt; font-weight:700; border-top:1.5px solid #111; }
  .notes { background:#fffbeb; border-inline-start:3mm solid #fbbf24; padding:3mm 4mm; font-size:10pt; border-radius:1mm; margin-bottom:8mm; }
  .footer { text-align:center; font-size:9pt; color:#888; border-top:0.5mm solid #e5e7eb; padding-top:4mm; margin-top:4mm; }
  @media print { body { padding:15mm; } }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="shop-name">${escapeHtml(shopName)}</div>
      <div class="shop-sub">${shopPhone ? escapeHtml(shopPhone) : ''}${shopPhone && shopEmail ? ' · ' : ''}${shopEmail ? escapeHtml(shopEmail) : ''}</div>
    </div>
    <div>
      <div class="slip-title">Packing Slip</div>
      <div class="slip-meta">
        <strong>${escapeHtml(t('common.date') || 'Date')}:</strong> ${escapeHtml(dateStr)}<br>
        <strong>${escapeHtml(t('log.order_id') || 'Order') || 'Order'}:</strong> ${escapeHtml(jobRef(order))}
        ${order.invoiceNum ? `<br><strong>${escapeHtml(t('ord.invoice_num') || 'Invoice')}:</strong> ${escapeHtml(String(order.invoiceNum))}` : ''}
      </div>
    </div>
  </div>

  ${(clientName || deliveryAddr || clientPhone) ? `
  <div class="section">
    <div class="section-label">${escapeHtml(t('ps.ship_to') || 'Ship / Bill To')}</div>
    <div class="bill-to">
      ${clientName ? `<strong>${escapeHtml(clientName)}</strong><br>` : ''}
      ${deliveryAddr ? escapeHtml(deliveryAddr).replace(/\\n/g, '<br>') + '<br>' : ''}
      ${clientPhone ? escapeHtml(clientPhone) : ''}
    </div>
  </div>` : ''}

  <table>
    <thead>
      <tr>
        <th>${escapeHtml(t('ps.item') || 'Item')}</th>
        <th>${escapeHtml(t('ps.material') || 'Material')}</th>
        <th>${escapeHtml(t('ps.color') || 'Color')}</th>
        <th style="text-align:right;">${escapeHtml(t('ps.qty') || 'Qty')}</th>
        <th style="text-align:right;">${escapeHtml(t('ps.weight') || 'Weight')}</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml || `<tr><td colspan="5" style="color:#888;text-align:center;">${escapeHtml(order.project || jobRef(order))}</td></tr>`}
    </tbody>
    <tfoot>
      <tr>
        <td colspan="3" style="text-align:right;font-weight:600;">${escapeHtml(t('ps.total') || 'Total')}</td>
        <td style="text-align:right;">${totalQty}</td>
        <td style="text-align:right;">${totalWeight > 0 ? Math.round(totalWeight) + 'g' : '—'}</td>
      </tr>
    </tfoot>
  </table>

  ${order.notes ? `<div class="notes"><strong>${escapeHtml(t('common.notes') || 'Notes')}:</strong> ${escapeHtml(order.notes)}</div>` : ''}

  <div class="footer">
    ${escapeHtml(t('ps.thank_you') || 'Thank you for your business!')}
    ${shopName ? ` · ${escapeHtml(shopName)}` : ''}
  </div>
</body>
</html>`;
  }

  // ── DELIVERY NOTE ──────────────────────────────────────────────────────
  //
  // Into the invoice's print area, in the invoice's stylesheet.
  function deliveryNoteHtml(order, ctx) {
    const { t, escapeHtml, jobRef } = ctx;
    const isAr = ctx.lang === 'ar';
    const dir  = isAr ? 'rtl' : 'ltr';
    // Same rule as the invoice — see renderInvoice(). A credit note and a delivery
    // note are customer-facing documents too, and were bilingual unconditionally.
    const _dl = docLanguage(ctx);
    const bi = _dl.bilingual;
    const secondLang = _dl.secondary;
    const bizPrimary = ctx.shopName;
    const linkedClient = clientOf(order, ctx);
    const clientName = addresseeName(order, ctx);
    const clientSub  = linkedClient ? [linkedClient.phone, linkedClient.email].filter(Boolean).join(' · ') : '';
    const lines = (order.parts && order.parts.length > 0) ? order.parts
      : [{ name: t('inv.services_default'), qty: 1 }];
    const logo = logoOf(ctx);

    return `
    <div class="inv-wrap">
    <div class="inv-top-bar" style="background:var(--primary);"></div>
    <div class="inv" dir="${dir}" lang="${ctx.lang}" style="--brand:#1a1a2e; --accent:#4a90e2; --highlight:#eef3fc;">
      <div class="inv-header">
        <div class="biz">
          <div class="mark">${logo ? `<img src="${logo}" style="max-height:60px; max-width:120px; object-fit:contain;" alt="logo">` : ctx.brandMark}</div>
          <div class="biz-name">
            <h1>${escapeHtml(bizPrimary || 'Khayt')}</h1>
          </div>
        </div>
        <div class="doc">
          <div class="title">${escapeHtml(t("doc.delivery_note"))}</div>
          ${bi ? `<div class="title-ar ${isAr ? 'ltr' : 'ar'}">${escapeHtml(ctx.tIn(secondLang, "doc.delivery_note"))}</div>` : ''}
          <div class="meta">
            <div class="meta-row"><span class="k">${escapeHtml(t("doc.ref"))}</span><span class="v">${escapeHtml(jobRef(order))}</span></div>
            <div class="meta-row"><span class="k">${escapeHtml(t("doc.date"))}</span><span class="v">${escapeHtml(ctx.formatPrintDate(order.date))}</span></div>
          </div>
        </div>
      </div>
      <div class="bill-to">
        <div class="label"><span>${escapeHtml(t("doc.deliver_to"))}</span></div>
        <div>
          <div class="name">${escapeHtml(clientName)}</div>
          ${clientSub ? `<div class="name-sub">${escapeHtml(clientSub)}</div>` : ''}
        </div>
      </div>
      ${(order.trackingNumber || order.courierName || order.deliveryAddress) ? `
      <div class="delivery-tracking">
        ${order.courierName ? `<div><strong>${escapeHtml(t("doc.courier"))}:</strong> ${escapeHtml(order.courierName)}</div>` : ''}
        ${order.trackingNumber ? `<div><strong>${escapeHtml(t("doc.tracking"))}:</strong> ${escapeHtml(order.trackingNumber)}</div>` : ''}
        ${order.deliveryAddress ? `<div><strong>${escapeHtml(t("doc.address"))}:</strong> ${escapeHtml(order.deliveryAddress)}</div>` : ''}
      </div>` : ''}
      ${(() => {
        // OUTSIDE the courier/tracking block on purpose. That block only renders
        // when there is shipping information, and a shop handing an order over
        // in person still puts the safety sheet in the box.
        //
        // Only the packable documents: this sheet goes to the customer, and a
        // machine setup sheet is not something to put in the box.
        const docs = (ctx.docs || []).filter((d) => d.packWithOrder);
        if (!docs.length) return "";
        return `<div class="delivery-docs" style="margin-top:8px;"><strong>${escapeHtml(t("pdoc.enclosed") || "Enclosed")}:</strong> ${docs.map((x) => escapeHtml(x.name)).join(", ")}</div>`;
      })()}
      <table class="lines">
        <thead>
          <tr>
            <th>${escapeHtml(t("doc.item"))}</th>
            <th style="text-align:center; width:60px;">${escapeHtml(t("doc.qty"))}</th>
            <th style="width:120px;">${escapeHtml(t("doc.notes"))}</th>
          </tr>
        </thead>
        <tbody>
          ${lines.map(p => `
            <tr>
              <td>${escapeHtml(p.name)}</td>
              <td class="center">${p.qty || 1}</td>
              <td></td>
            </tr>`).join('')}
        </tbody>
      </table>
      <div style="margin-top:32px; display:flex; justify-content:space-between; gap:32px;">
        <div style="flex:1; border-top:1px solid #ccc; padding-top:8px; font-size:12px; color:#888;">${escapeHtml(t("doc.received_by"))}</div>
        <div style="flex:1; border-top:1px solid #ccc; padding-top:8px; font-size:12px; color:#888;">${escapeHtml(t("doc.delivered_by"))}</div>
      </div>
      <div class="footer" style="margin-top:24px;">
        <div class="legal">${escapeHtml(t("doc.generated_by"))}</div>
      </div>
    </div>
    </div>`;
  }

  // ── WORK ORDER ─────────────────────────────────────────────────────────
  //
  // The shop floor's sheet. No prices on it.
  function workOrderHtml(order, ctx) {
    const { t, escapeHtml, jobRef } = ctx;
    const settings = ctx.settings || {};
    const isAr = ctx.lang === 'ar';
    const dir  = isAr ? 'rtl' : 'ltr';
    // The work order is a customer-facing-adjacent document printed for the shop
    // floor, and it was bilingual unconditionally like the rest. Same rule, same
    // resolver — see renderInvoice() in renderer/invoicing.js.
    const _dl = docLanguage(ctx);
    const bi = _dl.bilingual;
    const bizPrimary = ctx.shopName;
    const today = ctx.today;
    const linkedClient = clientOf(order, ctx);
    const clientName = addresseeName(order, ctx);
    const lines = (order.parts && order.parts.length > 0) ? order.parts
      : [{ name: order.project || jobRef(order), qty: 1, material: '', weight: '', printTime: order.printTime || 0 }];
    const machines = Array.isArray(ctx.machines) ? ctx.machines : [];
    const inventory = Array.isArray(ctx.inventory) ? ctx.inventory : [];
    const machine = order.machineId ? machines.find(m => m.id === order.machineId) : null;
    const customDataHtml = (settings.customFields || []).length > 0 && order.customData
      ? (settings.customFields || []).map(f => {
          const val = (order.customData || {})[f.id] || '';
          return val ? `<div class="meta-row"><span class="k">${escapeHtml(f.label)}</span><span class="v">${escapeHtml(val)}</span></div>` : '';
        }).join('')
      : '';
    const logo = logoOf(ctx);

    return `
    <div class="inv-wrap wo-wrap">
    <div class="inv-top-bar" style="background:#374151;"></div>
    <div class="inv" dir="${dir}" lang="${ctx.lang}" style="--brand:#1f2937; --accent:#374151; --highlight:#f3f4f6;">
      <div class="inv-header">
        <div class="biz">
          <div class="mark">${logo ? `<img src="${logo}" style="max-height:50px; max-width:100px; object-fit:contain;" alt="logo">` : ctx.brandMark}</div>
          <div class="biz-name"><h1>${escapeHtml(bizPrimary || 'Khayt')}</h1></div>
        </div>
        <div class="doc">
          <div class="title">${escapeHtml(t("doc.work_order"))}</div>
          ${bi ? `<div class="title-ar ${isAr ? 'ltr' : 'ar'}">${escapeHtml(ctx.tIn(_dl.secondary, "doc.work_order"))}</div>` : ''}
          <div class="meta">
            <div class="meta-row"><span class="k">${escapeHtml(t("doc.wo_no"))}</span><span class="v">WO-${escapeHtml(jobRef(order))}</span></div>
            <div class="meta-row"><span class="k">${escapeHtml(t("doc.date"))}</span><span class="v">${escapeHtml(ctx.formatPrintDate(today))}</span></div>
            <div class="meta-row"><span class="k">${escapeHtml(t("doc.due"))}</span><span class="v">${order.dueDate ? escapeHtml(ctx.formatPrintDate(order.dueDate)) : '—'}</span></div>
            ${machine ? `<div class="meta-row"><span class="k">${escapeHtml(t("doc.machine"))}</span><span class="v">${escapeHtml(machine.name)}</span></div>` : ''}
            ${customDataHtml}
          </div>
        </div>
      </div>

      <div class="bill-to">
        <div class="label"><span>${escapeHtml(t("doc.client"))}</span></div>
        <div>
          <div class="name">${escapeHtml(clientName)}</div>
          ${order.notes ? `<div class="name-sub">${escapeHtml(order.notes)}</div>` : ''}
        </div>
      </div>

      <table class="lines">
        <thead>
          <tr>
            <th>${escapeHtml(t("doc.part"))}</th>
            <th style="text-align:center; width:40px;">${escapeHtml(t("doc.qty"))}</th>
            <th style="width:120px;">${escapeHtml(t("doc.material"))}</th>
            <th style="width:80px;">${escapeHtml(t("doc.colour"))}</th>
            <th style="width:80px; text-align:center;">${escapeHtml(t("doc.weight_g"))}</th>
            <th style="width:80px; text-align:center;">${escapeHtml(t("doc.time_h"))}</th>
            <th style="width:100px;">${escapeHtml(t("doc.settings"))}</th>
            <th style="width:100px;">${escapeHtml(t("doc.file"))}</th>
          </tr>
        </thead>
        <tbody>
          ${lines.map(p => {
            const invItem = p.filamentId ? inventory.find(f => f.id === p.filamentId) : null;
            const filamentName = invItem?.material || (shownMaterial(p.material) || '');
            // Feature 4: Include spool print settings in work order
            const printSettingsStr = invItem && (invItem.printTemp || invItem.bedTemp)
              ? [
                  invItem.printTemp ? `${invItem.printTemp}°C` : '',
                  invItem.bedTemp   ? `Bed: ${invItem.bedTemp}°C` : '',
                  invItem.maxSpeed  ? `${invItem.maxSpeed}mm/s` : '',
                ].filter(Boolean).join(' / ')
              : '';
            const settings_str = [
              p.infill ? `${p.infill}%` : '',
              p.layerHeight ? `${p.layerHeight}mm` : '',
              p.supports ? (t("doc.supports")) : '',
              printSettingsStr
            ].filter(Boolean).join(', ');
            return `<tr>
              <td>${escapeHtml(p.name || order.project || '')}</td>
              <td class="center">${escapeHtml(String(p.qty || 1))}</td>
              <td>${escapeHtml(filamentName)}</td>
              <td style="font-size:11px;">${escapeHtml(p.colour || invItem?.colourVariant || '—')}</td>
              <td class="center">${p.weight ? escapeHtml(String(+p.weight)) : '—'}</td>
              <td class="center">${p.printTime ? escapeHtml((+p.printTime).toFixed(1)) : '—'}</td>
              <td style="font-size:10px;">${escapeHtml(settings_str)}</td>
              <td style="font-size:10px; color:#4a8ee8;">${escapeHtml(p.fileRef || '—')}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>

      ${(() => {
        // Everything attached to the product — the person making it should see
        // the setup sheet as well as the customer-facing instructions.
        const docs = ctx.docs || [];
        if (!docs.length) return "";
        return `<div class="wo-docs" style="margin-top:16px;">
          <div style="font-size:12px; font-weight:600; margin-bottom:6px;">${escapeHtml(t("pdoc.title") || "Documents")}</div>
          ${docs.map((d) => `<div style="font-size:12px; margin-bottom:3px;">• ${escapeHtml(d.name)}${d.packWithOrder ? "" : ` <span style="color:#888;">(${escapeHtml(t("pdoc.not_shipped") || "not shipped")})</span>`}</div>`).join("")}
        </div>`;
      })()}

      <div class="wo-checks" style="margin-top:20px;">
        ${(settings.postChecklist || []).length > 0 ? `
          <div style="font-size:12px; font-weight:600; margin-bottom:8px;">${escapeHtml(t("doc.post_checklist"))}</div>
          ${settings.postChecklist.map(ch => `
            <div style="display:flex; align-items:center; gap:8px; margin-bottom:5px;">
              <div style="width:14px;height:14px;border:1.5px solid #666;border-radius:3px;flex-shrink:0;"></div>
              <span style="font-size:12px;">${escapeHtml(ch.label)}</span>
            </div>`).join('')}` : ''}
      </div>

      <div style="margin-top:28px; display:flex; justify-content:space-between; gap:32px;">
        <div style="flex:1; border-top:1px solid #ccc; padding-top:8px; font-size:12px; color:#888;">${escapeHtml(t("doc.operator"))}</div>
        <div style="flex:1; border-top:1px solid #ccc; padding-top:8px; font-size:12px; color:#888;">${escapeHtml(t("doc.reviewed_by"))}</div>
        <div style="flex:1; border-top:1px solid #ccc; padding-top:8px; font-size:12px; color:#888;">${escapeHtml(t("doc.date_time"))}</div>
      </div>
    </div>
    </div>`;
  }

  // ── ACCOUNT STATEMENT ──────────────────────────────────────────────────

  /** A customer's jobs, oldest first — the rows a statement lists. */
  function statementOrders(clientId, orders) {
    return (Array.isArray(orders) ? orders : []).filter(o => o && o.clientId === clientId)
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  }

  /**
   * The statement's figures, every one in the shop's BASE currency so a
   * customer's rows and totals reconcile whatever currency each job was in.
   */
  function statementFigures(clientId, orders, ctx) {
    const list = statementOrders(clientId, orders);
    // Cash actually received (base). Falls back to price ONLY for legacy fully-paid
    // orders with no recorded amount AND no gift settlement — otherwise a gift-card
    // -settled order would be counted as both "paid" (price) and "gift".
    const cashPaidBase = (o) => {
      const recorded = +o.paidAmount || 0;
      if (recorded > 0) return ctx.orderToBase(recorded, o);
      return (ctx.payStatus(o) === 'paid' && !(+o.giftCardDiscount > 0)) ? ctx.orderToBase(+o.price || 0, o) : 0;
    };
    const rows = list.map((o) => (storeSaid(o) ? { order: o, charge: 0, paid: 0, balance: 0, said: storeSaid(o) } : {
      order: o, charge: ctx.orderRevenueBase(o), paid: cashPaidBase(o), balance: ctx.orderOwedBase(o),
    }));
    return {
      rows,
      totalCharges: rows.reduce((s, r) => s + r.charge, 0),
      totalPaid: rows.reduce((s, r) => s + r.paid, 0),
      // Gift-card redemptions settle part of the balance just like a payment.
      totalGift: list.reduce((s, o) => s + ctx.orderToBase(+o.giftCardDiscount || 0, o), 0),
      totalCredit: list.reduce((s, o) =>
        s + ctx.orderToBase((o.creditNotes || []).reduce((a, cn) => a + (+cn.amount || 0), 0), o), 0),
      outstanding: rows.reduce((s, r) => s + r.balance, 0),
    };
  }

  // ── A STATEMENT FOR A DATE RANGE (Dec 3 review, item 17; Figma 221:151) ──
  //
  // A dated LEDGER per job, every figure in the shop's base currency:
  //   invoice      + what is due (KhaytOrderMoney.orderDueRaw), on the job's date
  //   gift card    - the redemption, on the job's date
  //   credit note  - each note grossed up as orderCreditedDueRaw does, on ITS issuedAt
  //   payment      - on paidAt (the job's date when none was kept)
  //   void         - what the void took off, on voidedAt (or creditedAt for one credited in full)
  // A job's lines ADD UP TO orderOwedBase, the Owing report's own figure: the payment line is
  // what was applied (an overpayment beyond the bill is not carried, as owed is never below 0),
  // and a voided job's void line takes it to 0. So "All time" closes on the Owing figure.
  //
  // WHAT IT CANNOT SAY: a job keeps ONE running paid total and only the LATEST payment day, so a
  // job paid in parts shows one payment line on the last day. Money received AFTER a void (#2960,
  // `paidAfterVoid`) is not a payment on the invoice: it is left out of the balance and shown
  // beside it as owed back to the customer.
  //
  // Lines dated before `from` make the balance brought forward; after `to`, nothing.

  // The shop's own day (#2980 read, MED): a void, a credit note or a payment saved with a time is
  // an ISO moment in UTC, and its first ten characters are UTC's day — a void at 01:30 in Riyadh
  // on 2 March read as 1 March. A plain YYYY-MM-DD is already a local day and is kept as it is.
  const dayOf = (v) => {
    if (v == null || v === '') return '';
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(s);
    if (isNaN(d.getTime())) return s.slice(0, 10);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  const round2 = (n) => Math.round((+n || 0) * 100) / 100;

  // `book`: every job (#2981: what is owed back nets the carries other jobs point at).
  function owedBackOf(o, book) {
    const P = global.KhaytOrderPayment;
    if (P && typeof P.owedBackOf === 'function') return P.owedBackOf(o, Array.isArray(book) ? book : [o]);
    const pav = o && o.paidAfterVoid;
    if (!pav || typeof pav !== 'object') return 0;
    return Math.max(0, round2((+pav.amount || 0) - (+pav.refunded || 0)));
  }

  /** The words' key for a job whose money only the store knows (KhaytOrderPayment.storePaymentAnswer), or ''. */
  function storeSaid(o) {
    const P = global.KhaytOrderPayment;
    const a = P && typeof P.storePaymentAnswer === 'function' ? P.storePaymentAnswer(o, 'statement') : null;
    return a && a.answer !== 'allow' ? a.key : '';
  }

  /** Every dated line of one job. [] for a quote, a cancelled job, or one that never counted. */
  function jobLedgerLines(o, ctx) {
    const M = global.KhaytOrderMoney;
    if (!o || !M) return [];
    // A voided or credited job WAS an invoice: ask whether it would owe, the reversal set aside.
    if (!M.owesAtAll(Object.assign({}, o, { voidedAt: null, creditedAt: null }))) return [];
    // Paid, partly paid, refunded… at the store and not settled here: said in words, in no sum.
    const said = storeSaid(o);
    if (said) return [{ date: dayOf(o.date), kind: 'invoice', order: o, amount: 0, said }];
    const mctx = { settings: (ctx && ctx.settings) || {}, clients: (ctx && ctx.clients) || [] };
    const base = (n) => round2(ctx.orderToBase(+n || 0, o));
    const date = dayOf(o.date);
    const due = base(M.orderDueRaw(o, mctx));
    const gift = base(o.giftCardDiscount);
    const notes = Array.isArray(o.creditNotes) ? o.creditNotes.filter((n) => n && +n.amount > 0) : [];
    const rawCredit = notes.reduce((s, n) => s + (+n.amount || 0), 0);
    const dueCredit = M.orderCreditedDueRaw(o, mctx);
    const scale = rawCredit > 0 ? dueCredit / rawCredit : 1;
    const credits = notes.map((n) => ({ date: dayOf(n.issuedAt) || date, amount: base((+n.amount || 0) * scale), note: n }));
    const credited = round2(credits.reduce((s, c) => s + c.amount, 0));
    const afterVoid = o.paidAfterVoid && typeof o.paidAfterVoid === 'object' ? (+o.paidAfterVoid.amount || 0) : 0;
    const paidRaw = Math.max(0, (+o.paidAmount || 0) - afterVoid);
    const reversed = !!(o.voidedAt || o.creditedAt);
    const owedNow = round2(ctx.orderOwedBase(o));
    const lines = [{ date, kind: 'invoice', order: o, amount: due }];
    if (gift > 0) lines.push({ date, kind: 'gift', order: o, amount: -gift });
    for (const c of credits) lines.push({ date: c.date, kind: 'credit', order: o, amount: -c.amount });
    const reversedDay = reversed ? (dayOf(o.voidedAt || o.creditedAt) || date) : '';
    // Each payment IN FULL on its own day (#2980 read, MED: capping payments oldest-first against
    // a total that already took off LATER credits showed a January payment smaller than it was).
    // From the job's payment log when it adds up (paymentLogFor); otherwise one line, said as
    // "payments combined", on the last payment day — and on a voided job never after the void
    // (the paid date moves to a receipt after it; that money is paidAfterVoid, not this).
    const P = global.KhaytOrderPayment;
    const log = P && typeof P.paymentLogFor === 'function' ? P.paymentLogFor(o) : null;
    if (log) {
      for (const e of log) {
        const amt = base(e.amount);
        if (Math.abs(amt) < 0.005) continue;
        const line = { date: dayOf(e.at) || dayOf(o.paidAt) || date, kind: 'payment', order: o, amount: -amt, combined: e.combined };
        // A lowering is its own line on its own day (#3108 phase 2): "Payment cleared", "Payment lowered".
        if (amt < 0) line.lowered = e.why === 'cleared' ? 'cleared' : 'lowered';
        lines.push(line);
      }
    } else if (paidRaw > 0.005) {
      // On a voided job, the day the money before the void came in (paidAtVoidAt, kept by the void),
      // since a receipt after the void moves paidAt; an older record falls back as before.
      let d = (reversed && dayOf(o.paidAtVoidAt)) || dayOf(o.paidAt) || date;
      if (reversedDay && d > reversedDay) d = reversedDay;
      lines.push({ date: d, kind: 'payment', order: o, amount: -base(paidRaw), combined: true });
    }
    // Money CARRIED onto this job from a voided invoice (#2981) pays it down, on the carry's day,
    // as much of it as COUNTS (lib/order-payment.js effectiveCarry, with the book): "Carried from
    // INV-…". Without the book (a caller that has none) it is not shown, and Owing does not count it.
    const book = ctx && Array.isArray(ctx.book) ? ctx.book : null;
    let carriedRawAmt = 0;
    if (book && o.carriedFrom && P && typeof P.effectiveCarry === 'function') {
      carriedRawAmt = +P.effectiveCarry(o, book, mctx) || 0;
      const carried = base(carriedRawAmt);
      if (carried >= 0.005) {
        const from = book.find((x) => x && x.id === o.carriedFrom.jobId) || null;
        lines.push({ date: dayOf(o.carriedFrom.at) || date, kind: 'carry', order: o, amount: -carried, from });
      }
    }
    // Money paid BEFORE the void is owed back to the customer (Turki, Dec 4): on the void's day it
    // leaves the balance and is said beside it, in "owed back", as money received after the void
    // is. So the void below takes off the whole invoice still standing, and the job closes on 0.
    if (reversed && P && typeof P.paidBeforeVoidOf === 'function') {
      const before = base(P.paidBeforeVoidOf(o));
      if (before >= 0.005) lines.push({ date: reversedDay, kind: 'owed_back', order: o, amount: before });
    }
    const sum = () => round2(lines.reduce((s, l) => s + l.amount, 0));
    // The void (or full credit) takes off what was still OWED, never more: it is never a charge.
    if (reversed) {
      const off = round2(Math.max(0, sum() - owedNow));
      if (off >= 0.005) lines.push({ date: reversedDay, kind: o.voidedAt ? 'void' : 'credited', order: o, amount: -off });
    }
    // What is left between the lines and the Owing figure is SAID, on the job's latest day, never
    // folded into an earlier line: paid or credited beyond the bill ('over', which the Owing rule
    // does not carry: owed is never below 0), or a rounding / tax-rule adjustment ('adjust').
    let rest = round2(owedNow - sum());
    // A job the payment rule reads as PAID, whose lines miss 0 only because each line was rounded on its
    // own (an invoice of 100.004 shows 100.00 and its payment of 100 shows 100.00; one of 3583.49 yen paid
    // 3583): that remainder IS the payment, so it is carried on the latest payment line, never shown as
    // an 'adjust' line beside a settled job (#3156 review). BOTH must hold (#3164 review):
    //  - orderOwedRaw is 0: owed under half a minor unit of the JOB's currency (#3145). A job still
    //    owing 0.0045 riyal or 4 fils is PARTIAL, and its remainder stays said;
    //  - the UNROUNDED lines already net to under half a unit (in the shop's currency): a real cent
    //    paid over (SAR 100 paid 100.01) is money owed back, said as 'over', never folded away.
    // Then the shown remainder can be at most that half unit plus the cent each line's rounding adds.
    const Mo = global.KhaytOrderMoney, Cur = global.KhaytCurrencies;
    const code = Mo && typeof Mo.orderCurrency === 'function' ? Mo.orderCurrency(o, mctx) : '';
    const jd = Cur && typeof Cur.minorDigits === 'function' && code ? Cur.minorDigits(code) : 2;
    const halfInBase = Math.abs(ctx.orderToBase(0.5 / Math.pow(10, Number.isInteger(jd) ? jd : 2), o)) || 0.005;
    const toBaseRaw = (n) => +ctx.orderToBase(+n || 0, o) || 0;
    const rawNet = toBaseRaw(M.orderDueRaw(o, mctx)) - toBaseRaw(o.giftCardDiscount) - toBaseRaw(dueCredit)
      - toBaseRaw(paidRaw) - toBaseRaw(carriedRawAmt);
    const settledByRule = typeof M.orderOwedRaw === 'function' && M.orderOwedRaw(o, mctx) === 0;
    if (!reversed && owedNow === 0 && settledByRule && Math.abs(rawNet) < halfInBase - 1e-9
        && Math.abs(rest) >= 0.005 && Math.abs(rest) <= halfInBase + 0.01 + 1e-9) {
      const pays = lines.filter((l) => l.kind === 'payment');
      if (pays.length) {
        const latest = pays.reduce((m, l) => ((l.date || '') >= (m.date || '') ? l : m), pays[0]);
        latest.amount = round2(latest.amount + rest);
        rest = 0;
      }
    }
    if (Math.abs(rest) >= 0.005) {
      const last = lines.reduce((m, l) => ((l.date || '') > m ? l.date : m), date || '');
      lines.push({ date: last, kind: rest > 0 && sum() < 0 ? 'over' : 'adjust', order: o, amount: rest });
    }
    return lines;
  }

  const KIND_ORDER = { invoice: 0, gift: 1, credit: 2, payment: 3, carry: 3.2, owed_back: 3.5, void: 4, credited: 4, over: 5, adjust: 5 };

  /**
   * The statement for `range` ({ from, to }: 'YYYY-MM-DD', inclusive, either left out for open).
   * Returns the balance brought forward, the range's lines oldest first with a running balance,
   * the totals by kind, the closing balance, and what is owed back (not in the balance).
   */
  function statementLedger(clientId, orders, ctx, range) {
    const from = dayOf(range && range.from) || '';
    const to = dayOf(range && range.to) || '';
    const jobs = statementOrders(clientId, orders);
    const all = [];
    const withBook = Object.assign({}, ctx, { book: Array.isArray(orders) ? orders : [] });
    jobs.forEach((o, j) => jobLedgerLines(o, withBook).forEach((l) => all.push(Object.assign(l, { j }))));
    all.sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.j - b.j || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
    let broughtForward = 0;
    const lines = [];
    for (const l of all) {
      if (from && (l.date || '') < from) { broughtForward += l.amount; continue; }
      if (to && (l.date || '') > to) continue;
      lines.push(l);
    }
    broughtForward = round2(broughtForward);
    let run = broughtForward;
    const totals = { charges: 0, payments: 0, credits: 0, gifts: 0, voids: 0, carried: 0, toOwedBack: 0, adjustments: 0, plus: 0, minus: 0 };
    for (const l of lines) {
      run = round2(run + l.amount);
      l.balance = run;
      if (l.kind === 'invoice') totals.charges += l.amount;
      else if (l.kind === 'payment') totals.payments -= l.amount;
      else if (l.kind === 'credit') totals.credits -= l.amount;
      else if (l.kind === 'gift') totals.gifts -= l.amount;
      else if (l.kind === 'void' || l.kind === 'credited') totals.voids -= l.amount;
      else if (l.kind === 'owed_back') totals.toOwedBack += l.amount;
      else if (l.kind === 'carry') totals.carried -= l.amount;
      else totals.adjustments += l.amount;
      if (l.amount > 0) totals.plus += l.amount; else totals.minus -= l.amount;
    }
    for (const k of Object.keys(totals)) totals[k] = round2(totals[k]);
    const owedBack = round2(jobs.reduce((s, o) => s + ctx.orderToBase(owedBackOf(o, orders), o), 0));
    return { from: from || null, to: to || null, broughtForward, lines, totals, closing: run, owedBack };
  }

  /**
   * The statement dialog's presets (Figma 221:151): 'month', '3m', 'year' or 'all', ending today.
   * `today` is 'YYYY-MM-DD'. '3m' starts on the same day three months back (the last day of a
   * shorter month: 31 May back three is 28 or 29 Feb).
   */
  function statementRangeFor(preset, today) {
    const d = dayOf(today);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (!m || preset === 'all') return {};
    const y = +m[1], mo = +m[2], da = +m[3];
    const pad = (n) => String(n).padStart(2, '0');
    if (preset === 'month') return { from: `${y}-${pad(mo)}-01`, to: d };
    if (preset === 'year') return { from: `${y}-01-01`, to: d };
    if (preset === '3m') {
      let yy = y, mm = mo - 3;
      if (mm < 1) { mm += 12; yy -= 1; }
      const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
      return { from: `${yy}-${pad(mm)}-${pad(Math.min(da, last))}`, to: d };
    }
    return {};
  }

  // Thousands separators in the first run of digits of a money text (lib/invoice-document.js groupDigits,
  // the same rule, repeated here so this file needs no other module loaded first). Idempotent.
  function groupDigits(text) {
    if (typeof text !== 'string' && typeof text !== 'number') return text;
    return String(text).replace(/\d+/, (d) => d.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
  }

  function clientStatementHtml(client, orders, ctx) {
    const { t, escapeHtml, jobRef } = ctx;
    // Paper money is grouped (UI review Dec 13, item A), whichever host draws the statement.
    const fmtPrice = (n) => groupDigits(ctx.fmtPrice(n));
    const c = client;
    const displayName = ctx.localName(c);
    const bizPrimary = ctx.shopName || 'Khayt';
    const L = statementLedger(c.id, orders, ctx, ctx.range);
    const totalCharges = L.totals.charges;
    const totalPaid = L.totals.payments;
    const totalGift = L.totals.gifts;
    const totalCredit = L.totals.credits;
    const totalVoid = L.totals.voids;
    const outstanding = L.closing;
    const logo = logoOf(ctx);
    const td = 'padding:6px 8px; font-size:12px;';
    // A job whose price nobody has set says so in place of a charge.
    const F = global.KhaytPartFromPrintFile;
    const unpriced = (l) => l.kind === 'invoice' && !!(F && F.priceNeeded(l.order));
    const what = (l) => (l.kind === 'invoice' ? (l.order.project || '')
      : l.kind === 'carry' ? t('cl.stmt_line_carry', { ref: l.from ? jobRef(l.from) : '' })
      : t(l.kind === 'payment' && l.lowered ? 'cl.stmt_line_payment_' + l.lowered
        : l.kind === 'payment' && l.combined ? 'cl.stmt_line_payment_combined' : 'cl.stmt_line_' + l.kind));

    const rowsHtml = (L.from ? `<tr style="border-bottom:1px solid #eee; background:#f8f9fa;">
      <td style="${td} white-space:nowrap;">${escapeHtml(L.from)}</td>
      <td colspan="4" style="${td}">${escapeHtml(t('cl.stmt_brought_forward'))}</td>
      <td style="${td} text-align:end;">${fmtPrice(L.broughtForward)}</td>
    </tr>` : '') + L.lines.map((l) => `<tr style="border-bottom:1px solid #eee;">
      <td style="${td} white-space:nowrap;">${escapeHtml(l.date || '')}</td>
      <td style="${td}">${escapeHtml(jobRef(l.order))}</td>
      <td style="${td}">${escapeHtml(what(l))}</td>
      <td style="${td} text-align:end;">${l.amount > 0 ? fmtPrice(l.amount) : l.said ? escapeHtml(t(l.said)) : unpriced(l) ? escapeHtml(t('job.price_tbd')) : ''}</td>
      <td style="${td} text-align:end; color:#2a9d8f;">${l.amount < 0 ? fmtPrice(-l.amount) : ''}</td>
      <td style="${td} text-align:end; color:${l.balance > 0 ? '#e63946' : '#2a9d8f'};">${fmtPrice(l.balance)}</td>
    </tr>`).join('');
    const period = L.from || L.to
      ? `<div class="meta-row"><span class="k">${escapeHtml(t('cl.stmt_period'))}</span><span class="v">${escapeHtml((L.from || '…') + ' – ' + (L.to || ctx.today))}</span></div>`
      : '';

    return `
    <div class="inv-wrap">
    <div class="inv-top-bar" style="background:var(--primary);"></div>
    <div class="inv" style="--brand:#1a1a2e; --accent:#4a90e2; --highlight:#eef3fc;">
      <div class="inv-header">
        <div class="biz">
          <div class="mark">${logo ? `<img src="${logo}" style="max-height:60px; max-width:120px; object-fit:contain;" alt="logo">` : ctx.brandMark}</div>
          <div class="biz-name"><h1>${escapeHtml(bizPrimary)}</h1></div>
        </div>
        <div class="doc">
          <div class="title">${escapeHtml(t('cl.statement_title'))}</div>
          <div class="meta">
            <div class="meta-row"><span class="k">${escapeHtml(t('common.date'))}</span><span class="v">${escapeHtml(ctx.today)}</span></div>
            ${period}
          </div>
        </div>
      </div>
      <div class="bill-to">
        <div class="label"><span>${escapeHtml(t('inv.billed_to'))}</span></div>
        <div>
          <div class="name">${escapeHtml(displayName)}</div>
          ${c.phone ? `<div class="name-sub">${escapeHtml(c.phone)}</div>` : ''}
          ${c.email ? `<div class="name-sub">${escapeHtml(c.email)}</div>` : ''}
        </div>
      </div>
      <table style="width:100%; border-collapse:collapse; margin-top:16px; font-size:13px;">
        <thead>
          <tr style="border-bottom:2px solid #333; text-align:start;">
            <th style="padding:6px 8px;">${escapeHtml(t('common.date'))}</th>
            <th style="padding:6px 8px;">${escapeHtml(t('log.id') || 'Order ID')}</th>
            <th style="padding:6px 8px;">${escapeHtml(t('oe.project') || 'Description')}</th>
            <th style="padding:6px 8px; text-align:end;">${escapeHtml(t('cl.stmt_charges'))}</th>
            <th style="padding:6px 8px; text-align:end;">${escapeHtml(t('cl.stmt_col_credits'))}</th>
            <th style="padding:6px 8px; text-align:end;">${escapeHtml(t('cl.stmt_balance'))}</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
        <tfoot>
          <tr style="border-top:2px solid #333; font-weight:700;">
            <td colspan="3" style="padding:8px 8px;">${escapeHtml(t('cl.stmt_closing'))}</td>
            <td style="padding:8px 8px; text-align:end;">${fmtPrice(L.totals.plus)}</td>
            <td style="padding:8px 8px; text-align:end; color:#2a9d8f;">${fmtPrice(L.totals.minus)}</td>
            <td style="padding:8px 8px; text-align:end; color:${outstanding > 0 ? '#e63946' : '#2a9d8f'};">${fmtPrice(outstanding)}</td>
          </tr>
        </tfoot>
      </table>
      <div style="margin-top:20px; display:flex; gap:24px; flex-wrap:wrap;">
        <div style="background:#f8f9fa; padding:12px 16px; border-radius:6px; min-width:150px;">
          <div style="font-size:11px; color:#666;">${escapeHtml(t('cl.stmt_charges'))}</div>
          <div style="font-size:18px; font-weight:700;">${fmtPrice(totalCharges)}</div>
        </div>
        <div style="background:#f0fdf4; padding:12px 16px; border-radius:6px; min-width:150px;">
          <div style="font-size:11px; color:#666;">${escapeHtml(t('cl.stmt_paid'))}</div>
          <div style="font-size:18px; font-weight:700; color:#2a9d8f;">${fmtPrice(totalPaid)}</div>
        </div>
        ${totalGift > 0 ? `<div style="background:#f8f9fa; padding:12px 16px; border-radius:6px; min-width:150px;">
          <div style="font-size:11px; color:#666;">${escapeHtml(t('cl.stmt_gift') || 'Gift cards')}</div>
          <div style="font-size:18px; font-weight:700; color:#2a9d8f;">${fmtPrice(totalGift)}</div>
        </div>` : ''}
        ${totalCredit > 0 ? `<div style="background:#f8f9fa; padding:12px 16px; border-radius:6px; min-width:150px;">
          <div style="font-size:11px; color:#666;">${escapeHtml(t('cl.stmt_credit') || 'Credit notes')}</div>
          <div style="font-size:18px; font-weight:700; color:#2a9d8f;">${fmtPrice(totalCredit)}</div>
        </div>` : ''}
        ${totalVoid !== 0 ? `<div style="background:#f8f9fa; padding:12px 16px; border-radius:6px; min-width:150px;">
          <div style="font-size:11px; color:#666;">${escapeHtml(t('cl.stmt_voided'))}</div>
          <div style="font-size:18px; font-weight:700;">${fmtPrice(totalVoid)}</div>
        </div>` : ''}
        <div style="background:${outstanding > 0 ? '#fff5f5' : '#f0fdf4'}; padding:12px 16px; border-radius:6px; min-width:150px;">
          <div style="font-size:11px; color:#666;">${escapeHtml(t('cl.stmt_outstanding'))}</div>
          <div style="font-size:18px; font-weight:700; color:${outstanding > 0 ? '#e63946' : '#2a9d8f'};">${fmtPrice(outstanding)}</div>
        </div>
      </div>
      ${L.owedBack > 0 ? `<p style="margin-top:14px; font-size:12px; color:#b42318;">${escapeHtml(t('cl.stmt_owed_back', { amount: fmtPrice(L.owedBack) }))}</p>` : ''}
      <div class="footer" style="margin-top:24px;">
        <div class="legal">${escapeHtml(t('legal') || 'Generated by Khayt')}</div>
      </div>
    </div>
    </div>`;
  }

  /**
   * The jobs whose invoices "Export all invoices" writes: the customer's
   * FINISHED work, oldest first. `isFinished` is `KhaytOrderStatus.isFinished`.
   */
  function invoicesToExport(clientId, orders, isFinished) {
    return (Array.isArray(orders) ? orders : [])
      .filter(o => o && o.clientId === clientId && isFinished(o))
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  }

  const api = {
    isDataImageUrl, DATA_IMAGE_URL,
    packingSlipHtml,
    deliveryNoteHtml,
    workOrderHtml,
    clientStatementHtml,
    statementOrders,
    statementFigures,
    statementLedger,
    jobLedgerLines,
    statementRangeFor,
    invoicesToExport,
    groupDigits,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytShopDocuments = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
