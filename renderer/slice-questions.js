'use strict';
/**
 * WHAT SLICE & PRINT ASKS A PERSON (Figma 7Iqw0GcrLLRW7CLDEhTa1P page 438:169, approved Dec 24 2026).
 * Khayt never guesses the nozzle, the material or the filament settings. Where it used to stop with a
 * sentence, it asks:
 *   nozzle    which size is in the printer; kept on the printer until its model changes (N1, N2)
 *   material  what is loaded, when neither the job nor the printer says; for this print only (N3)
 *   filament  which of the slicer's filament settings to use, when none is for this material (F1 to F4)
 * Nothing is ever chosen beforehand, and Enter never says yes to another material's settings.
 *
 *   question(r)      the question in an answer of main's (hub:slice-plan, hub:slice-for-send, hub:slice), or null
 *   listState(...)   the filament lists for the choices so far: may it go, and which need a yes (pure; tested)
 *   questionHtml(..) one question's dialog
 *   answer(r, ctx)   asks. { machine } | { material } | { heads: { head: material } } | { byHand }, null: stopped here, false: nothing to ask
 */
(function (global) {

const tr = (k, v) => (typeof t === 'function' ? t(k, v) : k);
const view = () => global.KhaytSendChecksView;
const esc = (s) => view().esc(s);
const bdi = (s) => view().bdi(s);
const say = (k, v) => view().say(k, v);
const lang = () => (typeof i18n !== 'undefined' && i18n.current) || 'en';
/** "2 and 4", in the language's own way. */
const listed = (list) => { try { return new Intl.ListFormat(lang(), { style: 'long', type: 'conjunction' }).format(list.map(String)); } catch (_) { return joined(list); } };
const joined = (list) => list.join(lang() === 'ar' ? '، ' : lang() === 'ja' || lang() === 'zh' ? '、' : ', ');

/** May this person's answer be kept on the printer? As its other settings (renderer/machines.js). */
const mayKeep = () => typeof operatorCan !== 'function' || operatorCan('inventory', 'edit');

function question(r) {
  const q = r && (r.ask ? r : r.presetError);
  if (!q || !q.ask) return null;
  if (q.ask === 'nozzle') return Array.isArray(q.sizes) && q.sizes.length ? q : null;
  if (q.ask === 'material') return Array.isArray(q.materials) && q.materials.length ? q : null;
  return q.ask === 'filament' && Array.isArray(q.lists) && q.lists.length ? q : null;
}

/** Shown and not to be chosen: it would leave the bed cold, or the send checks stop it for what the head holds. */
const off = (c) => !!(c.cold || c.holds);
/** A list nobody can choose from: every preset is missing, or can't be used. */
const hopeless = (q) => q.lists.some((l) => l.choices.every(off));

/** `picked`: { slot: preset name }, `yes`: { slot: true }. A yes is to one preset: another one asks again. */
function listState(q, picked, yes) {
  const byHand = {}, differs = {};
  let open = 0;
  for (const l of q.lists) {
    const c = l.choices.find((x) => x.name === picked[l.slot] && !off(x));
    if (!c) { open++; continue; }
    if (c.differs) { differs[l.slot] = { job: l.material, chosen: c.material }; if (!yes[l.slot]) open++; }
    // The yes names what it was shown for: main asks again when the job's material or the settings' own is another by then.
    byHand[l.slot] = c.differs ? { name: c.name, sure: { job: l.material, chosen: c.material } } : { name: c.name };
  }
  return { ready: !open, differs, byHand };
}

const option = (name, value, title, sub, off) => `<label class="sq-opt${off ? ' is-off' : ''}">
    <input type="radio" name="${esc(name)}" value="${esc(value)}"${off ? ' disabled' : ''}>
    <span><b>${title}</b>${sub ? `<span class="sq-sub">${sub}</span>` : ''}</span></label>`;

function presetLine(c) {
  const material = bdi(c.material) + (c.fast ? ' · ' + esc(tr('slice.preset_fast')) : '');
  const deg = (n) => bdi(n === null || n === undefined ? '?' : String(n));
  if (c.holds && !c.cold) return say('slice.preset_other_loaded', { material: bdi(c.material), loaded: bdi(c.holds) });
  return c.cold ? say('slice.preset_cold', { material: bdi(c.material) }) : say('slice.preset_temps', { material, nozzle: deg(c.nozzle), bed: deg(c.bed) });
}

/** Only `list` scrolls: the title, the warning above it, the yes below it (`foot`) and the buttons stay in view. */
function frame(title, top, list, foot, button) {
  return `<div class="modal sc-dialog sq-dialog" role="dialog" aria-modal="true" aria-labelledby="sqTitle">
      <h3 id="sqTitle" class="sc-head">${title}</h3>
      ${top}
      ${list ? `<div class="sq-scroll">${list}</div>` : ''}
      ${foot}
      <div class="btn-row sc-actions">
        <button type="button" class="btn ghost" data-act="cancel">${esc(tr(button ? 'common.cancel' : 'common.close'))}</button>
        ${button ? `<button type="button" class="btn primary" data-act="go" disabled aria-disabled="true">${esc(button)}</button>` : ''}
      </div>
    </div>`;
}

/** Arabic says two heads in a form of its own. */
const headsKey = (n) => (n === 2 && lang() === 'ar' ? 'slice.no_profile_heads_two' : 'slice.no_profile_heads');

/** ctx: { machine, order, file, heads (what each holds), quote } */
function questionHtml(q, ctx) {
  const c = ctx || {}, printer = (c.machine && c.machine.name) || (q.params && q.params.printer) || '';
  const note = (html) => `<div class="sq-note">${html}</div>`;
  if (q.ask === 'nozzle') {
    return frame(say('slice.ask_nozzle', { printer: bdi(printer) }), note(say('slice.ask_nozzle_why'))
      + (q.hint ? note(say('slice.nozzle_hint', { size: bdi(q.hint) })) : '')
      + `<div class="sq-label">${say('slice.nozzle_sizes')}</div>`, `<div class="sq-opts" role="radiogroup" aria-labelledby="sqTitle">`
      + q.sizes.map((n) => option('sq', n, bdi(tr('sc.mm', { n })))).join('') + `</div>`, note(say('slice.nozzle_other')), tr('fwn.continue'));
  }
  if (q.ask === 'material') {
    // One answer for the print: a head is named only when it is the only one nobody knows.
    const one = (q.askHeads || []).length === 1;
    return frame(one ? say('slice.ask_material', { n: bdi(q.askHeads[0] + 1) }) : say('slice.ask_material_any'), note(say('slice.ask_material_why', { printer: bdi(printer) })),
      `<div class="sq-opts" role="radiogroup" aria-labelledby="sqTitle">` + q.materials.map((m) => option('sq', m, bdi(m))).join('') + `</div>`,
      c.order ? note(say('slice.ask_material_foot')) : '', tr('fwn.continue'));
  }
  const many = q.lists.length > 1, none = hopeless(q), profile = bdi((q.params && q.params.printer) || printer);
  const stop = many ? say(headsKey(q.lists.length), { heads: bdi(listed(q.lists.map((l) => l.slot + 1))), printer: profile }) : say('slice.no_profile', { material: bdi(q.lists[0].material), printer: profile });
  const held = (l) => { const h = (c.heads || []).find((x) => x && x.slot === l.slot), S = global.KhaytSliceChoiceSheet; return h && S ? S.spoolName(h.hex, l.material) : l.material; };
  const file = [c.file, c.order && (c.order.jobNumber || c.order.id), c.order && c.order.project].filter(Boolean).map(bdi).join(' · ');
  return frame(c.quote ? esc(tr('slicer.slice_btn')) : say('scs.title', { printer: bdi(printer) }), (file ? `<div class="sc-file">${file}</div>` : '')
    + `<div class="scs-banner scs-warn">${stop}${none ? ' ' + say('slice.by_hand_none') : ''}</div>`,
    (none ? '' : q.lists.map((l) => `<div class="sq-label" id="sqHead${l.slot}">${many ? say('slice.by_hand_head', { n: bdi(l.slot + 1), material: bdi(held(l)) }) : say('slice.by_hand')}</div>
      <div class="sq-opts" role="radiogroup" aria-labelledby="sqHead${l.slot}" data-slot="${l.slot}">${l.choices.map((x, i) => (x.differs && i && !l.choices[i - 1].differs ? `<div class="sq-other">${say('slice.other_material')}</div>` : '') + option('sq' + l.slot, x.name, bdi(x.name), presetLine(x), off(x))).join('')}</div>`).join('') + (c.order ? note(say('slice.by_hand_foot')) : '')),
    none ? '' : q.lists.map((l) => `<div class="sq-differs" data-differs="${l.slot}" hidden><div class="scs-banner scs-warn" data-says></div>${view().tickHtml('yes' + l.slot, say('slice.by_hand_anyway'))}</div>`).join(''), none ? '' : c.quote ? tr('fwn.continue') : tr('scs.slice_check'));
}

function goOn(go, on) { go.disabled = !on; go.setAttribute('aria-disabled', String(!on)); }

/** A line above and below the list while part of it is out of sight. */
const edges = (overlay) => { const s = overlay.querySelector('.sq-scroll'); if (s) s.classList.toggle('is-cut', s.scrollHeight > s.clientHeight + 1); };

/** The dialog, live. Resolves what was chosen (a size, a material, or byHand), or null. */
function show(q, ctx) {
  return view().ask(questionHtml(q, ctx), (overlay, done) => {
    const go = overlay.querySelector('[data-act="go"]');
    if (!go) return null;
    edges(overlay);
    if (q.ask !== 'filament') {
      const on = () => (overlay.querySelector('input[type="radio"]:checked') || {}).value;
      overlay.addEventListener('change', () => goOn(go, !!on()));
      go.addEventListener('click', () => { if (on()) done(on()); });
      return go;
    }
    const picked = {}, yes = {};
    const draw = () => {
      const st = listState(q, picked, yes);
      for (const l of q.lists) {
        const box = overlay.querySelector(`[data-differs="${l.slot}"]`), d = st.differs[l.slot];
        box.hidden = !d;
        // As text: each name keeps its own direction by the isolate marks around it.
        if (d) {
          const says = tr('slice.by_hand_differs', { job: `\u2068${d.job}\u2069`, chosen: `\u2068${d.chosen}\u2069` });
          // The yes stands below the lists, so with more than one it says whose it is.
          box.querySelector('[data-says]').textContent = q.lists.length > 1 ? tr('scs.head_opt', { n: l.slot + 1, spool: says }) : says;
        }
        box.querySelector('input').checked = !!yes[l.slot];
      }
      goOn(go, st.ready);
      edges(overlay);
      return st;
    };
    overlay.addEventListener('change', (e) => {
      const tick = e.target.dataset.scTick, list = e.target.closest('[data-slot]');
      if (tick) yes[tick.slice(3)] = e.target.checked;
      // Another preset: the yes was to the one before it.
      else if (list) { picked[list.dataset.slot] = e.target.value; yes[list.dataset.slot] = false; }
      draw();
      // The yes takes room from the list: what was just chosen stays in sight.
      const row = list && e.target.closest('.sq-opt');
      if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
    });
    // Another material's settings are never confirmed by Enter: a click, or Space on the button.
    go.addEventListener('keydown', (e) => { if (e.key === 'Enter' && Object.keys(draw().differs).length) e.preventDefault(); });
    go.addEventListener('click', () => { const st = draw(); if (st.ready) done(st.byHand); });
    return go;
  });
}

/** The size, kept on the printer and written before main reads the book again. The printer as it is now, or null. */
async function keepNozzle(machine, size) {
  const i = typeof machines === 'undefined' ? -1 : machines.findIndex((m) => m && machine && m.id === machine.id);
  if (i < 0 || typeof KhaytMachineEdit === 'undefined') return null;
  machines[i] = KhaytMachineEdit.sayNozzle(Object.assign({}, machines[i]), size);
  if (typeof saveAll === 'function') saveAll();
  if (typeof flushSave === 'function') await flushSave();
  if (typeof renderMachines === 'function') renderMachines();
  return machines[i];
}

async function answer(r, ctx) {
  const q = question(r);
  if (!q || (q.ask === 'nozzle' && !mayKeep())) return false;
  // No job: the sentence it always had, which speaks of the spool and the slicer.
  if (q.ask === 'filament' && hopeless(q) && !ctx.order) return false;
  const said = await show(q, ctx);
  if (said === null || said === undefined) return null;
  if (q.ask === 'material') return (q.askHeads || []).length ? { heads: Object.fromEntries(q.askHeads.map((h) => [h, said])) } : { material: said };
  if (q.ask === 'filament') return { byHand: said };
  const machine = await keepNozzle(ctx.machine, Number(said));
  return machine ? { machine } : false;
}

/** The line for the job or the quote: which settings a person chose. '' when none were. */
function noteOf(names) {
  const list = Array.isArray(names) ? Array.from(new Set(names.filter((n) => typeof n === 'string' && n))) : [];
  return list.length ? tr('slice.by_hand_note', { preset: joined(list) }) : '';
}

const api = { question, listState, questionHtml, answer, noteOf };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytSliceQuestions = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
