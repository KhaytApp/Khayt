/**
 * Shared order/client helpers, tags, priorities, date filters, CSV import, locale.
 */
/* Make sure the working week is loaded, WITHOUT declaring a binding for it.
 *
 * lib/working-week.js assigns globalThis.KhaytWorkingWeek itself, so the script
 * tag has already done this in the renderer, and `require` does it under Node,
 * where these files are pulled in directly by tests.
 *
 * The obvious version — a shared `const` at the top of each file — is a trap.
 * Classic scripts share ONE global lexical scope, so the second file to declare
 * the same top-level const throws "already been declared" and kills every script
 * after it. That is what happened: settings.js never reached its export list,
 * and the app died wiring a button whose handler had silently ceased to exist. */
if (typeof KhaytWorkingWeek === 'undefined' && typeof require === 'function') {
  require('../lib/working-week.js');
}
// ── Shared helpers ────────────────────────────────────────────────────────────
/** Localised name — picks AR or EN depending on current language. */

/**
 * The shop's own text in a given language — business name, address, footer…
 *
 * These were read as `settings.bizEn || settings.bizAr` in eighteen files, which
 * is correct for a shop writing English and Arabic and returns an empty string
 * for one writing Turkish. The fallback runs the language asked for, then the
 * shop's chosen content languages, then anything filled in at all: an invoice
 * with a Turkish business name on it beats one with a blank where the name goes.
 */
function shopField(base, lang) {
  if (typeof KhaytContentLanguages === 'undefined') {
    const s = (typeof settings !== 'undefined' && settings) || {};
    return s[base + 'En'] || s[base + 'Ar'] || '';
  }
  return KhaytContentLanguages.read(
    (typeof settings !== 'undefined' ? settings : {}), base,
    lang || (typeof i18n !== 'undefined' ? i18n.current : 'en'),
    (typeof settings !== 'undefined' ? settings : null));
}

/** The shop's name in the current language, or the best one it has. */
/**
 * "{n} jobs": a count in the language's own plural (`key_one`, `key_few`, … else `key`). Plain
 * text; `shown` is put in the number's place when it isn't the bare number.
 */
function countPhrase(key, n, shown) {
  let form = 'other';
  try { form = new Intl.PluralRules(localeTag()).select(n); } catch (_) { form = n === 1 ? 'one' : 'other'; }
  const at = shown == null ? String(n) : shown;
  const own = t(`${key}_${form}`, { n: at });
  return own && own !== `${key}_${form}` ? own : t(key, { n: at });
}

/** The same for a status bar: escaped HTML with the number in bold. `numStyle` is ours, never a book's. */
function countPhraseHtml(key, n, numStyle) {
  const at = '\u0001'; // stands in for the number until the words are escaped
  const number = `<b${numStyle ? ` style="${numStyle}"` : ''}>${escapeHtml(String(n))}</b>`;
  return escapeHtml(countPhrase(key, n, at)).split(at).join(number);
}

function shopName(lang) { return shopField('biz', lang); }

function localName(obj) {
  // Reads through the content-language model so a shop writing Turkish or
  // German sees its own name rather than a blank: the fallback runs the
  // interface language, then the shop's chosen content languages, then anything
  // filled in at all. A Turkish name beats an empty space where a product goes.
  if (typeof KhaytContentLanguages !== 'undefined') {
    return KhaytContentLanguages.read(obj, 'name', i18n.current,
      (typeof settings !== 'undefined' ? settings : null));
  }
  return i18n.current === 'ar' ? (obj.nameAr || obj.nameEn) : (obj.nameEn || obj.nameAr);
}
/**
 * The name in the shop's OTHER content language, for the second line.
 *
 * Empty for a single-language shop, and empty when that language's field has
 * not been filled in — a blank second line is correct there, where repeating
 * the primary name would just look like a bug.
 */
function altLocalName(obj) {
  if (typeof KhaytContentLanguages === 'undefined') {
    // The pre-module fallback, kept in step with localName's: two languages only.
    return (i18n.current === 'ar' ? (obj && obj.nameEn) : (obj && obj.nameAr)) || '';
  }
  return KhaytContentLanguages.readAlt(obj, 'name', i18n.current,
    (typeof settings !== 'undefined' ? settings : null));
}
/** Normalise payment status with fallback, accounting for credit notes.
 *
 *  The rule moved to lib/order-payment.js. It was one of three answers to "is
 *  this paid" and the only complete one; the payment modal had its own, which
 *  is why an order could be WRITTEN as partial and READ as paid a line later.
 *  This name stays because sixty call sites use it. */
function payStatus(order) {
  const rules = (typeof globalThis !== 'undefined' && globalThis.KhaytOrderPayment)
    || (() => { try { return require('../lib/order-payment.js'); } catch (e) { return null; } })();
  // With the shop's settings, so a shop that adds tax on top is paid when the
  // customer has paid the price AND the tax (lib/order-money.js orderGrossRaw).
  return rules ? rules.statusOf(order, { settings: (typeof settings !== 'undefined') ? settings : undefined, orders: (typeof printLog !== 'undefined') ? printLog : undefined,
    clients: (typeof clients !== 'undefined') ? clients : undefined }) : 'unpaid';
}
/* csvFormulaNeutralize — renderer/format.js */
/** Escape a value for CSV (RFC 4180). */
function csvEsc(v) { return '"' + csvFormulaNeutralize(v).replace(/"/g, '""') + '"'; }
/** Trigger a file download from a Blob. */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}
/** Return printLog entries matching the current log filter UI state. */
/* getFilteredLogs, clearLogFilters, renderLogs, batch actions, exportOrdersCsv — renderer/logs.js */

/** Parse a comma-separated tags string into a sorted, deduped array of trimmed tags. */
function parseTags(str) {
  return [...new Set((str || '').split(',').map(t => t.trim()).filter(Boolean))].sort();
}

/** Render tag chips HTML for display in table rows and kanban cards. */
function renderTagChips(tags, clickable = false) {
  if (!tags || tags.length === 0) return '';
  return tags.map(tag => clickable
    ? `<button type="button" class="tag-chip" data-act="filter-tag" data-tag="${escapeHtml(tag)}" title="${escapeHtml(t('tag.filter_hint'))}">${escapeHtml(tag)}</button>`
    : `<span class="tag-chip">${escapeHtml(tag)}</span>`
  ).join('');
}

/** Collect all unique tags used across all orders (for filter dropdown). */
function getAllTags() {
  const all = new Set();
  for (const o of printLog) { for (const tag of (o.tags || [])) all.add(tag); }
  return [...all].sort();
}
/* uid — renderer/util.js */

/** Feature 2: Return normalised priority level for an order.
 *  Supports both legacy boolean and new string values. */
function getPriorityLevel(order) {
  const rules = (typeof globalThis !== 'undefined' && globalThis.KhaytOrderEdit)
    || (() => { try { return require('../lib/order-edit.js'); } catch (e) { return null; } })();
  return rules ? rules.priorityOf(order) : 'normal';
}
/** Feature 2: Sort comparator — urgent > high > normal, then by queuePos */
function prioritySortValue(order) {
  const lv = getPriorityLevel(order);
  return lv === 'urgent' ? 0 : lv === 'high' ? 1 : 2;
}
/** Feature 2: HTML badge for priority level (empty string if normal) */
function priorityBadgeHtml(order) {
  const lv = getPriorityLevel(order);
  if (lv === 'urgent') return `<span class="priority-label priority-urgent">${escapeHtml(t('ord.priority_urgent'))}</span>`;
  if (lv === 'high')   return `<span class="priority-label priority-high">${escapeHtml(t('ord.priority_high'))}</span>`;
  return '';
}
/**
 * What a sale's models' licences say, drawn where the sale is edited: the job
 * editor and the product editor. The Mac's LicenceWarning/LicenceCredits.
 *
 * Two things, both from the shared rule in lib/model-licence.js. A model
 * recorded as non-commercial, or whose bought licence has run out, gets "Not
 * licensed for sale". A CC BY model gets the credit line its licence asks for
 * wherever a print is sold. A model nobody recorded a licence for gets
 * nothing: unknown is not no, and a warning on every sale is one nobody reads.
 *
 * `creditButton` adds "Add the credit to the description" (the product editor
 * only, since a job has no listing). Its click is the caller's to wire, via
 * [data-act="licence-credit-add"].
 */
function licenceAtSaleHtml(printFileIds, { creditButton = false, written = '' } = {}) {
  const ML = typeof KhaytModelLicence !== 'undefined' ? KhaytModelLicence : null;
  const records = typeof printFiles !== 'undefined' && Array.isArray(printFiles) ? printFiles : [];
  if (!ML || !records.length) return '';
  const ids = (printFileIds || []).filter(Boolean);
  if (!ids.length) return '';
  const problems = ML.saleProblems(ids, records, localDateStr())
    .concat(typeof ML.remixProblems === 'function' ? ML.remixProblems(ids, records) : []);
  const credits = ML.credits(ids, records);
  // A custom licence is never "may be sold" and never "may not": the person
  // selling is shown the shop's own note on its terms instead.
  const custom = typeof ML.customTerms === 'function' ? ML.customTerms(ids, records) : [];
  let html = '';
  if (problems.length) {
    // Each model gets "I have a licence to sell prints": a free version may be
    // NonCommercial while the designer sells a commercial licence for the same
    // model (Turki, Nov 7). The click is wired once, below, for every caller.
    html += `<div class="licence-at-sale warn" role="alert" data-licence-ids="${escapeHtml(JSON.stringify(ids))}">
      <strong>⚠ ${escapeHtml(t('lic.not_for_sale'))}</strong>
      ${problems.map((p) => `<div>${escapeHtml(p.reason === 'expired'
        ? t('lic.expired_line', { name: p.name, until: p.until })
        : p.reason === 'remix'
        ? t('lic.remix_line', { name: p.name, parent: p.until })
        : t('lic.nc_line', { name: p.name }))}
        <button type="button" class="btn-link licence-have" data-act="licence-have" data-pf="${escapeHtml(p.id)}">${escapeHtml(t('lic.have'))}</button></div>`).join('')}
    </div>`;
  }
  if (custom.length) {
    html += `<div class="licence-at-sale custom">
      <strong>${escapeHtml(t('lic.custom_title'))}</strong>
      ${custom.map((c) => `<div dir="auto">${escapeHtml(c.name)}${c.note ? `: ${escapeHtml(c.note)}` : ''}</div>`).join('')}
    </div>`;
  }
  if (credits.length) {
    const missing = credits.filter((c) => !String(written || '').includes(c.line));
    html += `<div class="licence-at-sale credit">
      <strong>${escapeHtml(t('lic.credit_title'))}</strong>
      ${credits.map((c) => `<div class="licence-credit-line" dir="auto">${escapeHtml(c.line)}</div>`).join('')}
      ${creditButton && missing.length
        ? `<button type="button" class="btn small" data-act="licence-credit-add">${escapeHtml(t('lic.credit_add'))}</button>`
        : ''}
    </div>`;
  }
  return html;
}

/**
 * "I have a licence to sell prints" — record a bought licence on one library
 * model. The Mac's licence proof sheet, same fields: `licence` becomes
 * `commercial` (the existing bought-licence shape, so lib/model-licence.js
 * already reads it as sellable), with the optional `licenceCode`,
 * `licenceUrl` (http/https only) and `licenceExpires` (YYYY-MM-DD, the last
 * day it covers). On a remix the override is the remix's own.
 *
 * A DESIGNER'S WHOLE CATALOGUE (Dec 2026, Figma 7Iqw0GcrLLRW7CLDEhTa1P 174:151,
 * signed off by Turki): when the model names a designer (its Source) and the
 * library holds other models by them, "Also for the N other models by …"
 * records the same proof on all of them — a Patreon merchant tier or a shop
 * plan usually covers the whole catalogue. The Mac sheet's rules, from
 * lib/model-licence.js: never the shop's own models; widening needs a code or
 * a page (an end date alone proves nothing); the models it will make sellable
 * are named before saving.
 */
function openLicenceHave(printFileId, anchor) {
  const records = typeof printFiles !== 'undefined' && Array.isArray(printFiles) ? printFiles : [];
  const rec = records.find((r) => r && r.id === printFileId);
  if (!rec) return;
  const name = rec.name || rec.originalName || '';
  // INLINE, NOT A MODAL: this is clicked inside the job and product editors,
  // and openFormModal has one mount — a modal here would throw away the
  // editor and everything typed into it.
  const line = anchor && anchor.closest ? anchor.closest('div') : null;
  if (!line || line.querySelector('.licence-have-form')) return;
  const keepEnd = String(rec.licence || '').toLowerCase() === 'commercial' && /^\d{4}-\d{2}-\d{2}$/.test(rec.licenceExpires || '');
  const ML = typeof KhaytModelLicence !== 'undefined' ? KhaytModelLicence : null;
  const others = ML && ML.sameDesigner ? ML.sameDesigner(rec, records) : [];
  const designer = String(rec.source || '').trim();
  const wholeKey = others.length === 1 ? 'lic.whole_catalogue_one' : others.length === 2 ? 'lic.whole_catalogue_two' : 'lic.whole_catalogue';
  const othersList = others.map((r) => r.name || r.originalName || '').filter(Boolean).join(i18n.current === 'ar' ? '، ' : ', ');
  const form = document.createElement('div');
  form.className = 'licence-have-form';
  form.innerHTML = `
    <div class="licence-have-title">${escapeHtml(t('lic.proof'))}</div>
    <p class="licence-have-hint">${escapeHtml(t('lic.have_hint'))}</p>
    <label>${escapeHtml(t('lic.code'))}<input type="text" data-lh="code" maxlength="200" value="${escapeHtml(rec.licenceCode || '')}"></label>
    <label>${escapeHtml(t('lic.verify'))}<input type="url" data-lh="url" maxlength="500" placeholder="https://" value="${escapeHtml(rec.licenceUrl || '')}"></label>
    <label>${escapeHtml(t('lic.until'))}<input type="date" data-lh="until" value="${keepEnd ? escapeHtml(rec.licenceExpires) : ''}"></label>
    ${others.length ? `
    <label class="licence-have-whole"><input type="checkbox" data-lh="whole" disabled><span>${escapeHtml(t(wholeKey, { n: others.length, designer }))}</span></label>
    <p class="licence-have-hint" data-lh="whole-list" hidden><bdi>${escapeHtml(othersList)}</bdi></p>
    <p class="licence-have-hint" data-lh="whole-why">${escapeHtml(t('lic.whole_needs_proof'))}</p>` : ''}
    <p class="licence-have-hint">${escapeHtml(t('lic.proof_hint'))}</p>
    <p class="licence-have-error" role="alert" hidden></p>
    <div class="licence-have-actions">
      <button type="button" class="btn ghost small" data-lh="cancel">${escapeHtml(t('common.cancel'))}</button>
      <button type="button" class="btn primary small" data-lh="save">${escapeHtml(t('common.save'))}</button>
    </div>`;
  line.appendChild(form);
  if (anchor) anchor.hidden = true;
  form.querySelector('[data-lh="code"]').focus();
  // The catalogue option turns on only once there is a code or a page, and its
  // list of models shows only while it is ticked (the Mac sheet's behaviour).
  const whole = form.querySelector('[data-lh="whole"]');
  if (whole) {
    const sync = () => {
      const proof = !!(form.querySelector('[data-lh="code"]').value.trim() || form.querySelector('[data-lh="url"]').value.trim());
      whole.disabled = !proof;
      if (!proof) whole.checked = false;
      form.querySelector('[data-lh="whole-why"]').hidden = proof;
      form.querySelector('[data-lh="whole-list"]').hidden = !whole.checked;
    };
    form.querySelector('[data-lh="code"]').addEventListener('input', sync);
    form.querySelector('[data-lh="url"]').addEventListener('input', sync);
    whole.addEventListener('change', sync);
    sync();
  }
  form.querySelector('[data-lh="cancel"]').addEventListener('click', () => {
    form.remove();
    if (anchor) anchor.hidden = false;
  });
  form.querySelector('[data-lh="save"]').addEventListener('click', () => {
    const val = (k) => form.querySelector(`[data-lh="${k}"]`).value.trim();
    const code = val('code'); const url = val('url'); const until = val('until');
    const err = form.querySelector('.licence-have-error');
    const fail = (msg) => { err.textContent = msg; err.hidden = false; };
    const widen = whole && whole.checked ? others : [];
    const problem = ML && ML.licenceProofProblem
      ? ML.licenceProofProblem({ code, url, expires: until, widen: widen.length })
      : (url && !/^https?:\/\/\S+$/i.test(url) ? 'bad_link' : until && !/^\d{4}-\d{2}-\d{2}$/.test(until) ? 'bad_date' : null);
    if (problem) return fail(t('lic.' + problem));
    const now = Date.now();
    // '' rather than deleted (applyLicenceProof): an absent field is one a sync
    // merge can bring back from an older copy.
    for (const r of [rec, ...widen]) {
      if (ML && ML.applyLicenceProof) ML.applyLicenceProof(r, { code, url, expires: until }, now);
      else { r.licence = 'commercial'; r.licenceCode = code; r.licenceUrl = url; r.licenceExpires = until; r.updatedAt = now; }
    }
    saveAll();
    refreshLicenceWarnings();
    if (typeof renderPrintFiles === 'function') { try { renderPrintFiles(); } catch (_) {} }
    toast(t('lic.have_saved', { name }), 'success');
  });
}

/** Redraw every open "Not licensed for sale" box from the book as it is now. */
function refreshLicenceWarnings() {
  document.querySelectorAll('.licence-at-sale.warn[data-licence-ids]').forEach((box) => {
    let ids = [];
    try { ids = JSON.parse(box.dataset.licenceIds || '[]'); } catch (_) { ids = []; }
    const tpl = document.createElement('template');
    tpl.innerHTML = licenceAtSaleHtml(ids);
    const fresh = tpl.content.querySelector('.licence-at-sale.warn');
    if (fresh) box.replaceWith(fresh); else box.remove();
  });
}

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest && e.target.closest('[data-act="licence-have"]');
    if (!btn) return;
    e.preventDefault();
    openLicenceHave(btn.dataset.pf, btn);
  });
}

/** The text "Add the credit" appends: the lead, then each credit not already written. */
function licenceCreditText(printFileIds, written) {
  const ML = typeof KhaytModelLicence !== 'undefined' ? KhaytModelLicence : null;
  const records = typeof printFiles !== 'undefined' && Array.isArray(printFiles) ? printFiles : [];
  if (!ML) return '';
  const missing = ML.credits((printFileIds || []).filter(Boolean), records)
    .filter((c) => !String(written || '').includes(c.line));
  return missing.length ? `${t('lic.credit_lead')} ${missing.map((c) => c.line).join('; ')}` : '';
}

/* Invoicing — renderer/invoicing.js */

/**
 * A job status's tone in the shared status palette (the --st-* tokens in
 * styles.css): 'wait' steel, 'move' amber, 'done' green, 'late' red. The CSS
 * .badge.<status> rules say the same thing; this is for screens that colour a
 * chip from script (the theme dashboards).
 */
function statusToneOf(status) {
  switch (status) {
    case 'printing': case 'post': case 'qc': return 'move';
    case 'completed': case 'delivered': case 'shipped': return 'done';
    case 'overdue': case 'late': case 'failed': return 'late';
    default: return 'wait';   // pending, quote, on_hold, cancelled
  }
}

/**
 * The tone of a margin figure in the shared status palette: 'loss' (red) only
 * when the job loses money, 'thin' (amber) when it is under the shop's minimum
 * margin — or under 20% when the shop set none — and 'ok' (steel) otherwise.
 * A healthy margin is not a status, so it is never green or red.
 */
function marginToneOf(pct, minPct) {
  const p = Number(pct);
  if (!Number.isFinite(p)) return 'ok';
  if (p < 0) return 'loss';
  const floor = Number(minPct) > 0 ? Number(minPct) : 20;
  return p < floor ? 'thin' : 'ok';
}

function formatDueDateBadge(dueDate) {
  if (!dueDate) return '';
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const due   = new Date(dueDate + 'T00:00:00');
  const diff  = Math.round((due - today) / 86400000);
  let cls, label;
  if (diff < 0)       { cls = 'overdue';   label = t('oe.due_overdue', { n: Math.abs(diff) }); }
  else if (diff === 0){ cls = 'due-today'; label = t('oe.due_today'); }
  else if (diff <= 3) { cls = 'due-soon';  label = t('oe.due_soon',  { n: diff }); }
  else                { cls = 'due-ok';    label = t('oe.due_in',    { n: diff }); }
  return `<span class="due-badge ${cls}">${escapeHtml(label)}</span>`;
}
/* escapeHtml, parseCsvString — renderer/util.js */

/**
 * Reusable CSV import modal.
 * @param {object} opts
 * @param {string}   opts.title    — Modal title
 * @param {Array}    opts.fields   — [{ key, label, required?, type? }]
 * @param {Function} opts.onImport — (objects) => { imported, skipped }
 */
function openCsvImportModal({ title, fields, onImport }) {
  let parsedHeaders = [];
  let parsedRows = [];

  // The column matching, the parse and the row rules are lib/csv-import.js,
  // shared with the Mac's File ▸ Import CSV….
  const CSV = KhaytCsvImport;
  function autoMapIdx(fieldKey, fieldLabel, headers) {
    const idx = CSV.autoMap([{ key: fieldKey, label: fieldLabel }], headers)[fieldKey];
    return idx >= 0 ? String(idx) : '';
  }

  function buildMappingHtml(headers, rows) {
    if (!headers.length) return '';
    return `
      <div style="margin-top:12px;">
        <p style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">${rows.length} ${escapeHtml(t('csv.rows_found') || 'rows found')}. ${escapeHtml(t('csv.map_hint') || 'Map CSV columns to fields:')}</p>
        <table style="width:100%;font-size:12px;border-collapse:collapse;">
          <thead>
            <tr style="background:var(--bg-alt);">
              <th style="padding:6px 8px;text-align:start;">${escapeHtml(t('csv.field') || 'Field')}</th>
              <th style="padding:6px 8px;text-align:start;">${escapeHtml(t('csv.column') || 'CSV Column')}</th>
              <th style="padding:6px 8px;text-align:start;color:var(--text-muted);">${escapeHtml(t('csv.preview') || 'Preview')}</th>
            </tr>
          </thead>
          <tbody>
            ${fields.map(f => {
              const autoIdx = autoMapIdx(f.key, f.label, headers);
              const optHtml = `<option value="">(${escapeHtml(t('csv.skip') || 'skip')})</option>` +
                headers.map((h, i) => `<option value="${i}"${String(i) === autoIdx ? ' selected' : ''}>${escapeHtml(h)}</option>`).join('');
              const previewVal = autoIdx !== '' ? (rows[0]?.[+autoIdx] || '—') : '—';
              return `<tr style="border-bottom:1px solid var(--border);">
                <td style="padding:6px 8px;font-weight:${f.required ? '600' : '400'};">${escapeHtml(f.label)}${f.required ? ' <span style="color:var(--danger);">*</span>' : ''}</td>
                <td style="padding:6px 8px;"><select class="csv-map-sel" data-field="${escapeHtml(f.key)}" style="width:100%;font-size:12px;padding:3px;">${optHtml}</select></td>
                <td class="csv-map-preview" data-field="${escapeHtml(f.key)}" style="padding:6px 8px;color:var(--text-muted);font-size:11px;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(String(previewVal))}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
        <p id="csvImportCount" style="margin-top:8px;font-size:12px;color:var(--primary);font-weight:600;"></p>
      </div>`;
  }

  function updatePreviewsAndCount() {
    $$('.csv-map-sel').forEach(sel => {
      const field = sel.dataset.field;
      const idx = sel.value !== '' ? +sel.value : -1;
      const previewEl = $(`.csv-map-preview[data-field="${field}"]`);
      if (previewEl) previewEl.textContent = idx >= 0 ? (parsedRows[0]?.[idx] || '—') : '—';
    });
    const required = fields.filter(f => f.required);
    const mappings = {};
    $$('.csv-map-sel').forEach(sel => { mappings[sel.dataset.field] = sel.value !== '' ? +sel.value : -1; });
    const validCount = parsedRows.filter(row => required.every(f => mappings[f.key] >= 0 && row[mappings[f.key]]?.trim())).length;
    const countEl = $('#csvImportCount');
    if (countEl) countEl.textContent = `${validCount} ${t('csv.rows_to_import') || 'rows will be imported'}`;
  }

  function parseAndRender(text) {
    const { headers, rows } = CSV.parse(text);
    parsedHeaders = headers;
    parsedRows = rows;
    const area = $('#csvMappingArea');
    if (area) {
      area.innerHTML = buildMappingHtml(headers, rows);
      $$('.csv-map-sel').forEach(sel => sel.addEventListener('change', updatePreviewsAndCount));
      updatePreviewsAndCount();
    }
  }

  openFormModal({
    title,
    sizeLg: true,
    bodyHtml: `
      <div>
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;">
          <label class="btn small ghost" style="cursor:pointer;margin:0;">
            ${escapeHtml(t('csv.choose_file') || 'Choose CSV file')}
            <input type="file" id="csvFileInput" accept=".csv,.txt" style="display:none;">
          </label>
          <span style="font-size:12px;color:var(--text-muted);" id="csvFileName">${escapeHtml(t('csv.no_file') || 'No file chosen')}</span>
          <button class="btn small ghost" id="csvPasteToggle" style="margin-inline-start:auto;">${escapeHtml(t('csv.paste') || 'Paste CSV')}</button>
        </div>
        <textarea id="csvPasteArea" rows="4" class="form-control" placeholder="${escapeHtml(t('csv.paste_ph') || 'Paste CSV text here…')}" style="display:none;font-size:11px;font-family:monospace;"></textarea>
        <div id="csvMappingArea"></div>
      </div>`,
    saveLabel: t('csv.import_btn') || 'Import',
    onSave: () => {
      if (!parsedRows.length) { toast(t('csv.no_data') || 'No data to import', 'error'); return false; }
      const mappings = {};
      $$('.csv-map-sel').forEach(sel => { mappings[sel.dataset.field] = sel.value !== '' ? +sel.value : -1; });
      const objects = CSV.objects(parsedRows, fields, mappings);

      if (!objects.length) { toast(t('csv.no_valid_rows') || 'No valid rows found — check required fields', 'error'); return false; }
      const result = onImport(objects);
      toast(`${result.imported} ${t('csv.imported') || 'imported'}${result.skipped ? `, ${result.skipped} ${t('csv.skipped') || 'skipped'}` : ''}`, 'success', 4000);
      return true;
    }
  });

  requestAnimationFrame(() => {
    $('#csvFileInput')?.addEventListener('change', e => {
      const file = e.target.files?.[0];
      if (!file) return;
      const nameEl = $('#csvFileName');
      if (nameEl) nameEl.textContent = file.name;
      const reader = new FileReader();
      reader.onload = ev => parseAndRender(ev.target.result);
      reader.readAsText(file, 'UTF-8');
    });
    $('#csvPasteToggle')?.addEventListener('click', () => {
      const ta = $('#csvPasteArea');
      if (!ta) return;
      ta.style.display = ta.style.display === 'none' ? 'block' : 'none';
    });
    $('#csvPasteArea')?.addEventListener('input', e => {
      if (e.target.value.trim()) parseAndRender(e.target.value);
    });
  });
}

/* safeCssColor, initials — renderer/util.js */
function safeBizLogo() {
  // The WHOLE string checked (renderer/util.js safeImageSrc → lib/shop-documents.js isDataImageUrl), not just its start, and
  // a data URL only: a logo is printed into documents whose policy loads images from data: alone. SVG
  // is allowed (the picker offers it); the logo is only ever an <img src>, where an SVG runs nothing.
  const v = safeImageSrc(settings.bizLogo);
  return v.startsWith('data:image/') ? v : '';
}


/* ============================================================
   Date helpers (filtering by month/quarter/year)
   ============================================================ */
// Custom range state — set when any filter select changes to 'custom'
let customRangeFrom = { log: '', analytics: '', expenses: '' };
let customRangeTo   = { log: '', analytics: '', expenses: '' };

/**
 * Whether a record's date falls in a range picker's period.
 *
 * The rule is lib/date-range.js, shared with the Mac app; this hands it the
 * clock and the page's custom span for the list asking.
 */
function inRange(dateStr, range, ctx) {
  const DR = (typeof globalThis !== 'undefined' && globalThis.KhaytDateRange)
    || require('../lib/date-range.js');
  return DR.inRange(dateStr, range, {
    now: new Date(),
    from: ctx ? customRangeFrom[ctx] : '',
    to:   ctx ? customRangeTo[ctx]   : '',
  });
}

/* ============================================================
   New Feature 7: Working-hours helpers
   ============================================================ */
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Count available working hours from now until targetDate (exclusive), using
 *  settings.workingHours per day-of-week and skipping settings.holidays. */
function availableHoursUntil(targetDate) {
  const wh = KhaytWorkingWeek.workingHours(settings);
  const holidays = new Set(settings.holidays || []);
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  const end = new Date(targetDate);
  end.setHours(0, 0, 0, 0);
  let total = 0;
  while (cursor < end) {
    const iso = localDateStr(cursor);
    if (!holidays.has(iso)) {
      const key = DAY_KEYS[cursor.getDay()];
      total += Math.max(0, +(wh[key] || 0));
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return total;
}

/** Get daily working hours for today (used in clearDays forecast) */
function avgDailyWorkingHours() {
  const wh = KhaytWorkingWeek.workingHours(settings);
  const days = Object.values(wh);
  const totalWeeklyHours = days.reduce((s, h) => s + (h > 0 ? h : 0), 0);
  // Divide by 7 to get calendar-day average (correct for delivery-date estimation)
  return totalWeeklyHours > 0 ? totalWeeklyHours / 7 : 8;
}

/* ============================================================
   Feature 2 (new): Machine downtime helpers
   ============================================================ */
/** Sum hours of overlap between [fromDate, toDate] and machine.downtimeBlocks */
function machineDowntimeHoursInRange(machine, fromDate, toDate) {
  const blocks = machine.downtimeBlocks || [];
  if (blocks.length === 0) return 0;
  const from = new Date(fromDate).getTime();
  const to   = new Date(toDate).getTime();
  let total = 0;
  for (const b of blocks) {
    if (!b.from || !b.to) continue;
    const bFrom = new Date(b.from).getTime();
    const bTo   = new Date(b.to).getTime();
    const overlapStart = Math.max(from, bFrom);
    const overlapEnd   = Math.min(to,   bTo);
    if (overlapEnd > overlapStart) {
      total += (overlapEnd - overlapStart) / 3600000;
    }
  }
  return total;
}

/* ============================================================
   Feature 6 (new): Client credit limit helpers
   ============================================================ */
function clientOutstandingBalance(clientId) {
  return printLog
    .filter(o => o.clientId === clientId && o.status !== 'quote' && payStatus(o) !== 'paid')
    .reduce((s, o) => s + orderOwedBase(o), 0);
}

/** True when moving orderId into newStatus would meet or exceed the configured WIP limit.
 *
 *  The rule moved to lib/order-status.js with the rest of the status rules, so
 *  the Mac app can grey out a full column by the same arithmetic. This name
 *  stays because bedready-queue.js and the queue view both call it. */
function wouldExceedWipLimit(orders, orderId, newStatus, wipLimits) {
  const rules = (typeof globalThis !== 'undefined' && globalThis.KhaytOrderStatus)
    || (() => { try { return require('../lib/order-status.js'); } catch (e) { return null; } })();
  return rules ? rules.wouldExceedWipLimit(orders, orderId, newStatus, wipLimits) : false;
}


/* ============================================================
   Locale helpers — Hijri date + Arabic numerals
   ============================================================ */
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
function toArabicNumerals(s) {
  return String(s ?? '').replace(/[0-9]/g, d => ARABIC_DIGITS[+d]);
}
// Converts an ISO date string to a Saudi Hijri (Umm al-Qura) display string,
// e.g. "٤ ذو القعدة ١٤٤٧" or "1447/11/04". Defaults to short numeric.
// The rule is lib/hijri-date.js, shared with the Mac's invoice engine.
function hijriDate(isoDate, format = 'short') {
  const rules = (typeof globalThis !== 'undefined' && globalThis.KhaytHijriDate)
    || (() => { try { return require('../lib/hijri-date.js'); } catch (e) { return null; } })();
  return rules ? rules.format(isoDate, format) : '';
}





/* ============================================================
   Team activity log — append-only "who did what, when"
   ============================================================ */

/** Append an entry to the team activity log, attributed to the active operator.
 *  Never throws (must not break the underlying action). Capped locally. */
function logActivity(action, detail, ref) {
  try {
    if (typeof auditLog === 'undefined') return;
    const opId = (typeof settings !== 'undefined' && settings.activeOperatorId) || null;
    const op = opId && typeof operators !== 'undefined' ? operators.find((o) => o.id === opId) : null;
    auditLog.push({
      id: uid('AL'),
      at: new Date().toISOString(),
      action: String(action || ''),
      detail: String(detail || ''),
      ref: ref ? String(ref) : '',
      operatorId: opId,
      operatorName: op ? op.name : '',
    });
    if (auditLog.length > 2000) auditLog = auditLog.slice(-2000);
  } catch (e) { /* logging must never break the action */ }
}

/** View the team activity log (newest first), optionally filtered by member. */
function openActivityLog() {
  if (typeof openFormModal !== 'function') return;
  let opFilter = '';
  const fmtWhen = (iso) => { try { return new Date(iso).toLocaleString(localeTag(), { dateStyle: 'medium', timeStyle: 'short' }); } catch (e) { return iso; } };
  const actionLabel = (a) => t('audit.act_' + a) || a;
  const render = (modal) => {
    const entries = (typeof auditLog !== 'undefined' ? auditLog : [])
      .filter((e) => !opFilter || e.operatorId === opFilter)
      .slice().reverse().slice(0, 300);
    const ops = (typeof operators !== 'undefined' ? operators : []);
    const rows = entries.length ? entries.map((e) => `
      <div style="display:flex;gap:10px;padding:7px 0;border-bottom:1px solid var(--border-soft);font-size:13px;">
        <div style="flex:1;"><strong>${escapeHtml(actionLabel(e.action))}</strong> ${escapeHtml(e.detail || '')}</div>
        <div style="text-align:end;color:var(--text-muted);font-size:11.5px;white-space:nowrap;">${escapeHtml(e.operatorName || t('audit.system') || '—')}<br>${escapeHtml(fmtWhen(e.at))}</div>
      </div>`).join('') : `<div style="text-align:center;color:var(--text-muted);padding:20px 0;">${escapeHtml(t('audit.empty') || 'No activity yet.')}</div>`;
    modal.querySelector('#auditBody').innerHTML = `
      <select id="auditOp" style="font-size:12.5px;margin-bottom:10px;width:auto;">
        <option value="">${escapeHtml(t('audit.all_members') || 'All members')}</option>
        ${ops.map((o) => `<option value="${escapeHtml(o.id)}"${o.id === opFilter ? ' selected' : ''}>${escapeHtml(o.name)}</option>`).join('')}
      </select>
      ${rows}`;
    modal.querySelector('#auditOp')?.addEventListener('change', (e) => { opFilter = e.target.value; render(modal); });
  };
  openFormModal({
    title: '🧾 ' + (t('audit.title') || 'Activity log'),
    noSave: true,
    bodyHtml: `<div id="auditBody"></div>`,
    onMount(modal) { render(modal); },
  });
}



/* ============================================================
   A spool's colour, in words (Turki, Nov 27: "dont want the color code,
   the actual color showing, and color name if known").
   ============================================================ */
/**
 * The words for a spool's colour, in the window's language: the spool's own
 * name (the catalogue's `colourVariant`, a tag's `colorName`) when it has
 * one, else the nearest everyday name (lib/colour-name.js), else ''. Never a
 * hex code. `spool` may also be `{ hex, known }`.
 */
function spoolColourWord(spool) {
  if (!spool || typeof spool !== 'object') return '';
  const hex = spool.hex != null ? spool.hex : spool.color;
  const known = spool.known != null ? spool.known : (spool.colourVariant || spool.colorName || '');
  const CN = (typeof globalThis !== 'undefined' && globalThis.KhaytColourName)
    || (typeof require === 'function' ? (() => { try { return require('../lib/colour-name.js'); } catch (_) { return null; } })() : null);
  const lang = (typeof i18n !== 'undefined' && i18n && i18n.current) || 'en';
  const k = typeof known === 'string' ? known.trim() : '';
  if (!CN) return k && !/^#?[0-9a-f]{6}$/i.test(k) ? k : '';
  return CN.colourName(hex, lang, { known: k }) || '';
}

/**
 * A colour swatch with an outline, so white, black and a colour close to the
 * page's own stay visible. Hidden from screen readers: the colour's NAME next
 * to it is what is read, never its code.
 */
function colourSwatchHtml(hex, size) {
  const s = Number(size) > 0 ? Number(size) : 10;
  const bg = typeof safeCssColor === 'function' ? safeCssColor(hex, '#888888') : '#888888';
  return `<span class="colour-swatch" aria-hidden="true" style="display:inline-block;width:${s}px;height:${s}px;border-radius:50%;background:${bg};`
    + 'box-shadow:0 0 0 1px var(--border-strong, rgba(127,127,127,0.6));flex-shrink:0;vertical-align:middle;"></span>';
}

/**
 * Why a slice failed, in the shop's language (#2758). main.js runSlice
 * returns `said`: parts that are either { key, params } (Khayt's own
 * sentence, one of the slicer.* keys) or { text } (the slicer's own line,
 * kept as the slicer wrote it: it is in the slicer's language, not guessed
 * at). Without `said` (an older answer, or a failure that is not a slice's)
 * the English `fallback` is said as before.
 */
function sliceFailureText(said, fallback) {
  const tr = typeof t === 'function' ? t : (k) => k;
  const parts = (Array.isArray(said) ? said : [])
    .map((p) => (p && typeof p.key === 'string' && p.key.startsWith('slicer.') ? tr(p.key, (p.params && typeof p.params === 'object') ? p.params : {})
      : (p && typeof p.text === 'string' ? p.text : '')))
    .filter(Boolean);
  return parts.length ? parts.join(' ') : String(fallback || '');
}

(function (global) {
  const api = {
    logActivity,
    openActivityLog,
    localName,
    altLocalName,
    // Declared above the IIFE, like localName, so they are globals in the
    // browser — but a module required under Node sees only what this list
    // exports, which is how renderInvoice threw "shopField is not defined"
    // in test/render-paths.test.js and not in the app.
    shopField,
    shopName,
    countPhrase,
    countPhraseHtml,
    payStatus,
    csvEsc,
    downloadBlob,
    parseTags,
    renderTagChips,
    getAllTags,
    getPriorityLevel,
    prioritySortValue,
    priorityBadgeHtml,
    formatDueDateBadge,
    statusToneOf,
    marginToneOf,
    licenceAtSaleHtml,
    openLicenceHave,
    licenceCreditText,
    openCsvImportModal,
    safeBizLogo,
    inRange,
    availableHoursUntil,
    avgDailyWorkingHours,
    machineDowntimeHoursInRange,
    clientOutstandingBalance,
    wouldExceedWipLimit,
    toArabicNumerals,
    hijriDate,
    // A spool's colour by name, never its code (lib/colour-name.js).
    spoolColourWord,
    colourSwatchHtml,
    // Why a slice failed, in the shop's language (slicer.* keys, #2758).
    sliceFailureText,
  };
  Object.assign(global, api);
  global.KhaytAppHelpers = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ...api, customRangeFrom, customRangeTo, DAY_KEYS };
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
