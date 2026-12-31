'use strict';
/**
 * SLICE & PRINT: THE CHOICE SHEET (Figma 7Iqw0GcrLLRW7CLDEhTa1P page 143:151,
 * signed off by Turki, Nov 30). Opens on EVERY Slice & print, before slicing:
 * the printer (and the rule that chose it), the process, what is loaded now,
 * and each filament on the head it will print from.
 *
 *   - A filament no head can take stops the send, said in one sentence
 *     (lib/head-map.js say); choosing a head for it is a SUBSTITUTE, on
 *     purpose. Any loaded head may be chosen, any material (Turki); an empty
 *     or a taken head may not.
 *   - A swap is for this send only, unless "Use for this job too" is ticked:
 *     then it is saved to the job (order.filamentSubstitutes, with what it
 *     replaced, lib/head-map.js applySubstitutes).
 *
 *   sheetState(plan, chosen)  what to draw and whether Slice & check is on (pure; tested)
 *   openSliceChoiceSheet(o)   the sheet; resolves { chosen, saveToJob, substitutes } or null (cancelled)
 */
(function (global) {

const tr = (k, v) => (typeof t === 'function' ? t(k, v) : k);
const esc = (s) => (typeof escapeHtml === 'function' ? escapeHtml(String(s == null ? '' : s))
  : String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
const hex = (v) => { const m = /^#?([0-9a-f]{6})/i.exec(String(v || '')); return m ? '#' + m[1].toUpperCase() : null; };
const lang = () => (typeof i18n !== 'undefined' && i18n.current) || 'en';

/** "Black PLA SnapSpeed": the colour named (never a hex) and the material, as the send's own sentences say it. */
function spoolName(colour, material) {
  const CN = global.KhaytColourName;
  const name = (CN && hex(colour) && CN.colourName(hex(colour), lang())) || '';
  return name ? tr('slicer.head_spool', { colour: name, material: material || '' }).trim() : (material || '');
}

/**
 * What the sheet draws, from main's plan and the shop's choices so far.
 * `chosen`: { filamentIndex: head }. Pure: no DOM.
 * @returns {{ rows: Array, blocked: boolean, canSlice: boolean, substitutes: Array, asIs: boolean }}
 */
function sheetState(plan, chosen) {
  const p = plan || {};
  const pr = p.proposal;
  if (p.asIs || !pr) return { rows: [], blocked: false, canSlice: !p.presetError, substitutes: [], asIs: !!p.asIs };
  const ch = chosen || {};
  const heads = Array.isArray(pr.heads) ? pr.heads : [];
  const headOf = {};
  for (const a of pr.assign || []) headOf[a.index] = a.head;
  const problem = {};
  for (const q of pr.problems || []) problem[q.index] = q;
  // The heads as they stand: the shop's choice wins over the proposal.
  const final = {};
  for (const f of pr.filaments || []) final[f.index] = Object.prototype.hasOwnProperty.call(ch, f.index) ? Number(ch[f.index]) : headOf[f.index];
  const takenBy = {};
  for (const f of pr.filaments || []) if (Number.isInteger(final[f.index])) (takenBy[final[f.index]] = takenBy[final[f.index]] || []).push(f.index);
  const rows = [];
  const substitutes = [];
  let open = 0;
  for (const f of pr.filaments || []) {
    const head = final[f.index];
    const h = heads.find((x) => x.slot === head);
    const picked = Object.prototype.hasOwnProperty.call(ch, f.index);
    const clash = Number.isInteger(head) && (takenBy[head] || []).length > 1;
    let status;
    if (!h || clash) { status = 'none'; open++; }
    else if (f.assumed && Number.isInteger(head) && picked) status = 'same';   // nobody named it: it prints as what the head holds
    else if (picked && (problem[f.index] || head !== headOf[f.index])) {
      status = 'substitute';
      substitutes.push({ index: f.index, from: { type: f.type, colour: f.colour }, type: h.material || f.type, colour: h.hex });
    } else if (problem[f.index]) { status = 'none'; open++; }   // a far colour the shop has not answered
    else status = 'same';
    rows.push({ index: f.index, filament: f, head: h ? head : null, status,
      options: heads.map((x) => ({ head: x.slot, label: tr('scs.head_opt', { n: x.slot + 1, spool: spoolName(x.hex, x.material) }), hex: x.hex,
        taken: (takenBy[x.slot] || []).some((i) => i !== f.index) })) });
  }
  const blocked = open > 0;
  return { rows, blocked, canSlice: !blocked && !p.presetError, substitutes, asIs: false };
}

function sourceLine(from) {
  return tr(from === 'job' ? 'scs.from_job' : from === 'project' ? 'scs.from_project' : 'scs.from_last');
}

/**
 * The sheet. opts: { machine, plan, order? }. `plan` is hub:slice-plan's answer.
 * Resolves { chosen, saveToJob, substitutes } to slice, or null when cancelled.
 */
function openSliceChoiceSheet(opts) {
  const o = opts || {};
  const plan = o.plan || {};
  const printer = (o.machine && o.machine.name) || '';
  const chosen = {};
  let saveToJob = false;
  return new Promise((resolve) => {
    const mount = (typeof document !== 'undefined' && document.getElementById('modalMount')) || document.body;
    const overlay = document.createElement('div');
    overlay.className = 'modal-backdrop confirm-modal-overlay scs-overlay';
    overlay.style.zIndex = '10040';
    const done = (v) => { overlay.remove(); resolve(v); };
    const draw = () => {
      const st = sheetState(plan, chosen);
      const names = plan.names || null;
      const verdictLine = st.blocked && plan.proposal && plan.proposal.verdict && global.KhaytHeadMap
        ? global.KhaytHeadMap.say(plan.proposal.verdict, (k, v) => tr(k, v), lang(), printer) : '';
      const pr = plan.proposal;
      const loaded = pr && Array.isArray(pr.heads) ? pr.heads : [];
      const sw = (c) => `<span class="scs-swatch" style="background:${hex(c) || 'transparent'}"></span>`;
      const rowHtml = (r) => {
        const f = r.filament;
        // Nobody named its material: called by its number.
        const named = spoolName(f.colour, f.type), called = named || tr('scs.filament_n', { n: r.index + 1 });
        const opts = [`<option value="" ${r.head === null ? 'selected' : ''} disabled>${esc(tr('scs.choose_head', { spool: called }))}</option>`]
          .concat(r.options.map((x) => `<option value="${x.head}" ${x.head === r.head ? 'selected' : ''} ${x.taken ? 'disabled' : ''}>${esc(x.label)}${x.taken ? ' · ' + esc(tr('scs.taken')) : ''}</option>`)).join('');
        const status = r.status === 'same' ? (named ? `<div class="scs-ok">✓ ${esc(tr('scs.ok_same'))}</div>` : '')
          : r.status === 'substitute' ? `<div class="scs-sub">! ${esc(tr('scs.sub_line', { to: spoolName(r.options.find((x) => x.head === r.head).hex, (loaded.find((h) => h.slot === r.head) || {}).material), from: spoolName(f.colour, f.type) }))}</div>`
          : `<div class="scs-bad">✕ ${esc(tr('scs.no_head', { spool: called }))}</div>`;
        return `<div class="scs-row" data-index="${r.index}">
            <div class="scs-fil">${sw(f.colour)}<div><div class="scs-fil-name">${esc(called)}</div>
              ${named ? `<div class="scs-fil-sub">${esc(tr('scs.filament_n', { n: r.index + 1 }))}</div>` : ''}</div></div>
            <span class="scs-arrow">→</span>
            <select class="form-control scs-pick" data-index="${r.index}" aria-label="${esc(tr('scs.choose_head', { spool: called }))}">${opts}</select>
          </div>${status}`;
      };
      const subLine = st.substitutes.length
        ? `<div class="scs-banner scs-warn"><div>${esc(tr('scs.sub_banner', { from: spoolName(st.substitutes[0].from.colour, st.substitutes[0].from.type) }))}</div>
             ${saveToJob ? '' : `<div class="scs-banner-hint">${esc(tr('scs.sub_banner_hint', { from: spoolName(st.substitutes[0].from.colour, st.substitutes[0].from.type) }))}</div>`}</div>
           ${o.order ? `<label class="scs-tick"><input type="checkbox" class="scs-save" ${saveToJob ? 'checked' : ''}> <span><b>${esc(tr('scs.use_for_job'))}</b><br>
             <span class="scs-tick-hint">${esc(tr('scs.use_for_job_hint', { to: spoolName(st.substitutes[0].colour, st.substitutes[0].type) }))}</span></span></label>` : ''}`
        : '';
      overlay.innerHTML = `
        <div class="modal scs-modal" role="dialog" aria-modal="true" aria-labelledby="scsTitle" style="max-width:600px;">
          <h3 id="scsTitle">${esc(tr('scs.title', { printer }))}</h3>
          <div class="scs-file">${esc(plan.name || '')}${o.order ? ' · ' + esc(o.order.jobNumber || o.order.id) + (o.order.project ? ' · ' + esc(o.order.project) : '') : ''}</div>
          <div class="scs-eyebrow">${esc(tr('scs.eyebrow_printer'))}</div>
          ${names ? `<div class="scs-field"><span class="scs-label">${esc(tr('scs.printer'))}</span> <b>${esc(names.machine)}</b></div>
            <div class="scs-source">● ${esc(sourceLine(names.printerFrom))}</div>
            <div class="scs-field"><span class="scs-label">${esc(tr('scs.process'))}</span> <b>${esc(names.process)}</b></div>${names.filament ? `
            <div class="scs-field"><span class="scs-label">${esc(tr('calc.part.filament'))}</span> <b>${esc(names.filament)}</b></div>` : ''}` : ''}
          ${plan.presetError ? `<div class="scs-bad">✕ ${esc(plan.presetError.key ? tr(plan.presetError.key, plan.presetError.params) : plan.presetError.error)}</div>` : ''}
          ${st.asIs ? `<div class="scs-note">${esc(tr('scs.as_is'))}</div>` : ''}
          ${loaded.length ? `<div class="scs-eyebrow">${esc(tr('scs.eyebrow_loaded', { printer }))}</div>
            <div class="scs-strip">${(pr.heads || []).map((h) => `<span>${sw(h.hex)} ${esc(tr('scs.head_opt', { n: h.slot + 1, spool: spoolName(h.hex, h.material) }))}</span>`).join('')}</div>` : ''}
          ${st.rows.length ? `<div class="scs-eyebrow">${esc(tr('scs.eyebrow_filaments'))}</div>` : ''}
          ${st.blocked && verdictLine ? `<div class="scs-banner scs-stop" role="alert"><div>✕ ${esc(verdictLine)}</div><div class="scs-banner-hint">${esc(tr('scs.stop_hint'))}</div></div>` : ''}
          ${st.rows.map(rowHtml).join('')}
          ${subLine}
          <div class="btn-row">
            <button type="button" class="btn ghost" data-act="cancel">${esc(tr('common.cancel'))}</button>
            <button type="button" class="btn primary" data-act="slice"${st.canSlice ? '' : ' disabled aria-disabled="true"'}>${esc(tr('scs.slice_check'))}</button>
          </div>
        </div>`;
      overlay.querySelectorAll('.scs-pick').forEach((sel) => sel.addEventListener('change', () => {
        chosen[Number(sel.dataset.index)] = Number(sel.value);
        draw();
      }));
      const tick = overlay.querySelector('.scs-save');
      // Ticked, "for this send only" is no longer true: drawn again without it.
      if (tick) tick.addEventListener('change', () => { saveToJob = !!tick.checked; draw(); });
      overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => done(null));
      overlay.querySelector('[data-act="slice"]').addEventListener('click', () => {
        const now = sheetState(plan, chosen);
        if (!now.canSlice) return;
        done({ chosen: Object.keys(chosen).length ? Object.assign({}, chosen) : undefined, saveToJob: saveToJob && !!o.order, substitutes: now.substitutes });
      });
    };
    mount.appendChild(overlay);
    draw();
  });
}

const api = { sheetState, openSliceChoiceSheet, spoolName };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytSliceChoiceSheet = api;
global.openSliceChoiceSheet = openSliceChoiceSheet;
})(typeof globalThis !== 'undefined' ? globalThis : this);
