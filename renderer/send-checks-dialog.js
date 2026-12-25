'use strict';
/**
 * Send to printer, checked against the printer before it goes (C8). Built to
 * Figma desktop page 129 (7Iqw0GcrLLRW7CLDEhTa1P): S1 the checks, S1b a stop
 * (too big on the PLACED extents: Send stays off), S1c a moves-only
 * measurement (a warning, never a stop); AR the same, right to left.
 *
 * It replaces the plain "Send to …?" confirm in machines.js. The findings are
 * lib/send-checks.js's, run over what main read from the file
 * (hub:printer-send-facts), the machine record, what the printer says is
 * loaded and its poll entry (the bed rule is lib/auto-dispatch.js bedState,
 * the dispatcher's own). This file only says them and asks.
 *
 *   rows(findings, ctx)          the lines to draw, in order (pure; tested)
 *   sendRuleFor(machine, facts, q) the shared rule for this machine and file
 *   dialogState(opts, ticks)      what the dialog shows for one state of its ticks
 *   openSendChecks(opts)          the dialog; resolves { start, seen, sure } to send
 *
 * A file made for another printer (Dec 22, lib/send-checks.js sendRule): a project is asked about
 * before it is sliced (askWhose), Khayt's own slice is stopped, and a file the shop sliced itself
 * goes with Start off until it is ticked.
 */
(function (global) {

const tr = (k, v) => (typeof t === 'function' ? t(k, v) : k);
const esc = (s) => (typeof escapeHtml === 'function'
  ? escapeHtml(String(s == null ? '' : s))
  : String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const n1 = (v) => { const n = Number(v); return Number.isFinite(n) ? String(Math.round(n * 10) / 10) : '?'; };

/**
 * A sentence whose {slots} are already-safe HTML: the sentence is escaped,
 * then each slot put in. Every machine- or file-supplied value goes in a
 * <bdi>, so a Latin name or a size keeps its own direction in Arabic.
 */
function say(key, html) {
  const marks = {};
  for (const k of Object.keys(html || {})) marks[k] = `\u0000${k}\u0000`;
  let s = esc(tr(key, marks));
  for (const k of Object.keys(html || {})) s = s.split(`\u0000${k}\u0000`).join(html[k]);
  return s;
}
const bdi = (v) => `<bdi>${esc(v)}</bdi>`;
const mm = (v) => bdi(tr('sc.mm', { n: n1(v) }));
const area = (b) => bdi(tr('sc.mm_area', { x: n1(b.x), y: n1(b.y) }));
const hex = (v) => { const m = /^#?([0-9a-f]{6})/i.exec(String(v || '')); return m ? '#' + m[1].toUpperCase() : null; };

/** "PLA ■" — the material, and the colour as a swatch with its hex for a screen reader. */
function filament(material, colour) {
  const h = hex(colour);
  const bits = [];
  if (material) bits.push(bdi(String(material).toUpperCase()));
  if (h) bits.push(`<span class="sc-swatch" style="background:${h}" role="img" aria-label="${esc(h)}" title="${esc(h)}"></span>`);
  return bits.join(' ') || bdi('?');
}

/**
 * The lines to draw. `ctx`: { printer (name), bed {x,y,z}, bounds (the file's,
 * with source), time(ms) → string }. A "Fits the bed" line leads when the file
 * was measured, the machine's bed is known and no bed finding was made.
 * Each line: { kind: 'ok'|'block'|'warn'|'info', code, title, hint } (HTML).
 */
function rows(findings, ctx) {
  const c = isObj(ctx) ? ctx : {};
  const list = Array.isArray(findings) ? findings : [];
  const printer = bdi(c.printer || '');
  const bed = isObj(c.bed) && +c.bed.x > 0 && +c.bed.y > 0 ? c.bed : null;
  const b = isObj(c.bounds) && +c.bounds.x > 0 && +c.bounds.y > 0 ? c.bounds : null;
  const out = [];
  const bedCodes = ['bed-footprint', 'bed-height', 'bed-rotate'];
  if (b && bed && !list.some((f) => f && bedCodes.includes(f.code))) {
    out.push({ kind: 'ok', code: 'fits', title: say('sc.fits', { model: area(b), bed: area(bed) }), hint: null });
  }
  for (const f of list) {
    if (!f || !f.code) continue;
    const kind = f.severity === 'block' ? 'block' : f.severity === 'warn' ? 'warn' : 'info';
    const hard = kind === 'block';
    const tool = bdi(String(f.slot || '?'));
    const want = isObj(f.want) ? filament(f.want.type, f.want.colour) : bdi('?');
    const have = isObj(f.have) ? filament(f.have.material, f.have.colour) : null;
    let title = null, hint = null, act = null;
    switch (f.code) {
      case 'type-unsupported':
        title = f.reason === 'not_sliced' ? say('sc.not_sliced')
          : say('sc.wrong_type', { printer, kind: bdi('.' + (f.kind || '?')) });
        hint = say('sc.slice_for', { printer });
        break;
      case 'bed-footprint': {
        const sizes = { model: b ? area(b) : bdi('?'), bed: bed ? area(bed) : bdi('?') };
        title = say(hard ? 'sc.too_big' : 'sc.may_not_fit', sizes);
        hint = hard ? say('sc.too_big_hint', { printer })
          : say(b && b.source === 'toolpath' ? 'sc.moves_hint' : 'sc.may_not_fit_hint');
        break;
      }
      case 'bed-height': {
        const sizes = { model: b && b.z ? mm(b.z) : bdi('?'), bed: bed && bed.z ? mm(bed.z) : bdi('?') };
        // A stop with no tick: the saved height may be the one that is wrong, so it says where to change it.
        if (hard) act = 'edit-printer';
        if (f.listed) { title = say('sc.listed_too_tall', { height: bdi(n1(b && b.z)), listed: bdi(n1(f.listed)), stored: bdi(n1(f.stored)), printer }); break; }
        title = say(hard ? 'sc.too_tall' : 'sc.may_too_tall', sizes);
        hint = hard ? say('sc.too_big_hint', { printer }) + ' ' + say('sc.height_saved', { height: sizes.bed, printer }) : say('sc.may_not_fit_hint');
        break;
      }
      case 'bed-rotate':
        title = say('sc.rotate', { model: b ? area(b) : bdi('?'), bed: bed ? area(bed) : bdi('?') });
        hint = say('sc.rotate_hint');
        break;
      case 'sliced-for-other':
        // Khayt's own slice: a stop, and the way out is the project, not "send anyway".
        if (hard && f.model) { title = say('sc.sliced_other_stop', { model: bdi(f.model), name: printer }); break; }
        title = f.model ? say('sc.sliced_other', { model: bdi(f.model) })
          : say('sc.sliced_bigger', { bed: isObj(f.bed) ? area(f.bed) : bdi('?') });
        hint = say(hard ? 'sc.slice_for' : 'sc.sliced_other_hint', { printer });
        break;
      case 'material-mismatch':
        if (have) {
          title = say('sc.mismatch', { n: tool, have, want });
          hint = say('sc.load_hint', { n: tool, want });
        } else {
          title = say('sc.no_tool', { n: tool });
          hint = say('sc.slice_for', { printer });
        }
        break;
      case 'colour-far':
        title = say('sc.mismatch', { n: tool, have: have || bdi('?'), want });
        hint = say('sc.load_hint', { n: tool, want });
        break;
      // A head its sensor reports run out (P0, Nov 29): the Big U1 job went to
      // one and paused at 0.1%. Blocks; loading it is the only way on.
      case 'head-empty':
        title = say('sc.head_empty', { n: tool, want });
        hint = say('sc.load_hint', { n: tool, want });
        break;
      // Chosen on the choice sheet: said, both sides, never a stop.
      case 'substitute': {
        const from = isObj(f.sub && f.sub.from) ? filament(f.sub.from.type, f.sub.from.colour) : bdi('?');
        const to = isObj(f.sub && f.sub.to) ? filament(f.sub.to.material, f.sub.to.colour) : bdi('?');
        title = say('sc.substitute', { n: tool, from, to });
        hint = say('sc.substitute_hint');
        break;
      }
      case 'head-not-reported':
        title = say('sc.unreported', { n: tool });
        hint = say('sc.not_checked');
        break;
      case 'objects-unsure':
        title = say('sc.objects_unsure');
        hint = say('sc.objects_unsure_hint') + ' ' + say('sc.label_objects');
        break;
      case 'bed-not-cleared': {
        const at = Number(f.since);
        title = Number.isFinite(at) && at > 0 && typeof c.time === 'function'
          ? say('sc.bed_not_clear', { time: bdi(c.time(at)) })
          : say('sc.bed_not_clear_any');
        hint = say('sc.bed_not_clear_hint', { button: esc(tr('queue.bed_cleared')) });
        break;
      }
      case 'bed-unknown':
        title = say('sc.bed_unknown');
        hint = say('sc.bed_unknown_hint');
        break;
      case 'not-sliced':
        title = say('sc.not_sliced');
        hint = say('sc.slice_for', { printer });
        break;
      case 'no-start-code':
        title = say('sc.no_start');
        hint = say(f.start === 'none' ? 'sc.no_start_hint' : 'sc.basic_start_hint', { printer });
        break;
      // Nobody can tell whose file it is. `unread`: its contents were not read. A stop is Khayt's
      // own slice, or a project before it: `ask` when the shop's tick can answer it.
      case 'not-checked': {
        const name = { name: printer };
        if (f.unread) { title = hard ? say('sc.unread_slice') : say('sc.check_failed', name); break; }
        title = !hard ? say('sc.unnamed') : say(f.ask ? 'sc.unknown_here' : 'sc.unmatched', name);
        hint = says(f.says);
        const out = wayOut(c.recorded, !hard || f.ask);
        if (out) hint += '<br>' + say(out, name);
        break;
      }
      default: continue;
    }
    // A stop the shop's tick below can answer is amber: a red cross says there is no way on.
    out.push(Object.assign({ kind: hard && f.ask ? 'warn' : kind, code: f.code, title, hint }, act ? { act } : {}));
  }
  return out;
}

/** "This file says: …", the names it gives its printer. */
const says = (list) => (Array.isArray(list) && list.length ? say('sc.says', { model: list.map(bdi).join(' · ') }) : say('sc.says_none'));
/** The lasting way out: the printer's model in Khayt. Null when that cannot help. The Mac's ForeignPrinter.wayOut. */
const wayOut = (recorded, ask) => (recorded === 'none' ? 'sc.no_model' : recorded === 'unclear' && ask ? 'sc.set_model' : null);

/** "1 h 12 min · 38 g", or '' when the file says neither. */
function metaLine(facts) {
  const bits = [];
  const mins = Number(facts && facts.printTimeMins);
  if (Number.isFinite(mins) && mins > 0) {
    const h = Math.floor(mins / 60), m = Math.round(mins % 60);
    bits.push(h ? tr('sc.hm', { h: String(h), m: String(m) }) : tr('sc.m', { m: String(m) }));
  }
  const g = Number(facts && facts.filamentGrams);
  if (Number.isFinite(g) && g > 0) bits.push(tr('sc.g', { g: String(Math.round(g)) }));
  return bits.join(' · ');
}

/** 14:02 today, else the day and the time, in the app's language. */
function timeOf(ms) {
  const d = new Date(ms);
  const tag = typeof localeTag === 'function' ? localeTag() : undefined;
  const sameDay = new Date().toDateString() === d.toDateString();
  return sameDay
    ? d.toLocaleTimeString(tag, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString(tag, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** When each machine last finished a job, from the book (auto-dispatch's lastFinishedByMachine). */
function lastFinishedByMachine() {
  const out = {};
  const log = (typeof printLog !== 'undefined' && Array.isArray(printLog)) ? printLog : [];
  for (const o of log) {
    if (!o || !o.machineId) continue;
    const at = Date.parse(o.completedAt || '');
    if (Number.isFinite(at) && !(out[o.machineId] >= at)) out[o.machineId] = at;
  }
  return out;
}

/**
 * The shared rule for this file on this printer (lib/send-checks.js sendRule), with what the
 * printer says now, and `shown`: what the dialog draws. `q`: { route, sure?, seen? }.
 */
function sendRuleFor(machine, facts, q) {
  const SC = global.KhaytSendChecks;
  const cache = (typeof machineStatusCache !== 'undefined' && machineStatusCache) || {};
  const live = isObj(cache[machine.id]) ? cache[machine.id] : {};
  const loaded = Array.isArray(live.loaded) && live.loaded.length ? live.loaded
    : (Array.isArray(machine.loaded) ? machine.loaded : []);
  const file = SC.fileOf(facts), opts = { lastFinishedByMachine: lastFinishedByMachine() };
  const rule = SC.sendRule(Object.assign({ machine, loaded, live, opts, file }, q));
  let shown = rule.findings;
  if (!shown) {
    // Nobody read it: the printer's side is still checked, and it is said that the file was not.
    const known = SC.sendChecks({ name: file.name }, machine, loaded, live, opts);
    shown = known.concat(rule.blocked.filter((b) => !known.some((k) => k.code === b.code)));
    if (!shown.some((f) => f.code === 'not-checked')) shown.push({ code: 'not-checked', severity: 'warn' });
    shown = shown.map((f) => (f.code === 'not-checked' ? Object.assign({}, f, { unread: true }) : f));
    // Khayt's own slice is sliced: "slice it first" would only be a guess about a file nobody read.
    if (q.route === 'own-slice') shown = shown.filter((f) => f.code !== 'not-sliced' && f.reason !== 'not_sliced');
    // A stop first, as the rule orders what it did read.
    const at = { block: 0, warn: 1 };
    shown = shown.slice().sort((a, b) => (at[a.severity] ?? 2) - (at[b.severity] ?? 2));
  }
  // What the shop's tick would be about, if a tick can answer at all.
  const names = file.printerNames || [];
  const asks = SC.beforeSlice(names, machine, { route: 'window' });
  const ask = rule.findings && !file.carries && q.route === 'own-slice' && asks.code === 'not-checked' && asks.ask ? asks.says : null;
  shown = shown.map((f) => (f.code === 'not-checked' && !f.unread ? Object.assign({}, f, { ask: !!ask, says: names }) : f));
  return Object.assign({}, rule, { shown, ask });
}

/** The printer's editor, for whoever may change it (renderer/machines.js). */
const mayEditPrinter = () => typeof openMachineEditor === 'function' && (typeof operatorCan !== 'function' || operatorCan('inventory', 'edit'));
const ICON = { ok: '✓', warn: '!', block: '✕', info: '?' };
const linesHtml = (lines) => lines.map((r) => `<div class="sc-row is-${r.kind}" data-sc-code="${esc(r.code)}">
      <span class="sc-icon" aria-hidden="true">${ICON[r.kind]}</span>
      <div class="sc-text"><div class="sc-title">${r.title}</div>${r.hint ? `<div class="sc-hint">${r.hint}</div>` : ''}${r.act && mayEditPrinter() ? `<button type="button" class="btn small sc-act" data-act="${r.act}">${esc(tr('mach.edit'))}</button>` : ''}</div>
    </div>`).join('');
/** A tick, never on by itself. */
const tickHtml = (id, label, hint) => `<label class="scs-tick"><input type="checkbox" data-sc-tick="${id}"><span>${label}${hint ? `<br><span class="scs-tick-hint">${hint}</span>` : ''}</span></label>`;

/**
 * What the dialog shows for one state of its two ticks: { lines, stop, label, ask, askStart, answer }.
 * `answer` is what goes with the send: { start, seen, sure }. `ticks`: { sure, start }.
 */
function dialogState(opts, ticks) {
  const t = ticks || {}, { machine, facts } = opts;
  // The tick from before the slice, or this one's: each is the text it was shown with.
  const first = sendRuleFor(machine, facts, { route: opts.route, sure: opts.sure });
  const open = first.ask && first.shown.some((f) => f.code === 'not-checked') ? first.ask : null;
  const sure = open ? (t.sure ? open : undefined) : opts.sure;
  const r = open && t.sure ? sendRuleFor(machine, facts, { route: opts.route, sure }) : first;
  const findings = withSubstitutes(r.shown, opts.substituted)
    // Khayt's own slice of a plate with several objects, whose labels don't say they are all in it.
    .concat(opts.objectsUnsure ? [{ code: 'objects-unsure', severity: 'warn' }] : []);
  const lines = rows(findings, { printer: machine.name, bed: machine.bed, bounds: facts && facts.bounds, time: timeOf, recorded: global.KhaytSendChecks.recordedModel(machine) });
  const stop = global.KhaytSendChecks.blocks(findings), askStart = !stop && r.askStart;
  const start = !stop && (!askStart || t.start === true);
  const warned = start && lines.some((l) => l.kind === 'warn' || l.kind === 'block');
  return { lines, stop, askStart, ask: open, label: warned ? tr('sc.send_anyway') : tr('sc.send'), answer: { start, seen: askStart && start, sure } };
}

/** The dialog body (frames S1, S1b, S1c). */
function dialogHtml(opts) {
  const { machine, facts } = opts, st = dialogState(opts);
  const name = { name: bdi(machine.name || '') }, meta = metaLine(facts);
  return `<div class="modal sc-dialog" role="dialog" aria-modal="true" aria-labelledby="scTitle">
      <h3 id="scTitle" class="sc-head">${say('sc.title', { printer: bdi(machine.name || '') })}</h3>
      <div class="sc-file">${bdi((facts && facts.name) || '')}</div>
      ${meta ? `<div class="sc-meta">${esc(meta)}</div>` : ''}
      ${st.lines.length ? `<div class="sc-eyebrow">${esc(tr('sc.eyebrow'))}</div><div class="sc-list">${linesHtml(st.lines)}</div>` : ''}
      ${st.ask ? tickHtml('sure', say('sc.sure', name)) : ''}
      ${st.askStart ? tickHtml('start', say('sc.start'), say('sc.start_off', name)) : ''}
      <div class="btn-row sc-actions">
        <button type="button" class="btn ghost" data-act="cancel">${esc(tr('common.cancel'))}</button>
        <button type="button" class="btn primary" data-act="send"${st.stop ? ' disabled aria-disabled="true"' : ''}>${esc(st.label)}</button>
      </div>
    </div>`;
}

/**
 * The heads chosen on the choice sheet, ON PURPOSE (lib/head-map.js forSlice
 * `substituted`): a far colour or another material there is what the shop
 * picked, so it is SAID, both sides ("the file's filament → the head's"), and
 * never stops the send. Anything else on that tool still does.
 */
function withSubstitutes(findings, substituted) {
  const subs = Array.isArray(substituted) ? substituted : [];
  if (!subs.length) return findings;
  const said = new Set();
  const out = (Array.isArray(findings) ? findings : []).map((f) => {
    if (!f || (f.code !== 'colour-far' && f.code !== 'material-mismatch')) return f;
    const sub = subs.find((x) => x && Number(x.head) + 1 === Number(f.slot));
    if (!sub) return f;
    said.add(sub);
    return Object.assign({}, f, { code: 'substitute', severity: 'info', sub });
  });
  // A substitute is sliced as its head holds it, so the file usually MATCHES
  // the head and there is no finding to turn: it is still said, at the last
  // step before the print goes (seen in the app, Nov 30).
  for (const sub of subs) if (sub && !said.has(sub)) out.push({ code: 'substitute', severity: 'info', slot: Number(sub.head) + 1, sub });
  return out;
}

/** A stacked dialog. `wire(overlay, done)` binds it; Escape, Cancel and the backdrop answer null. */
function ask(html, wire) {
  return new Promise((resolve) => {
    // The shell's stacked modal: it traps Tab inside and gives focus back on close.
    const overlay = appendStackedModal(html);
    overlay.classList.add('sc-overlay');
    const stack = Array.isArray(global._escHandlerStack) ? global._escHandlerStack : null;
    const done = (v) => {
      document.removeEventListener('keydown', onKey);
      if (stack) { const i = stack.indexOf(onKey); if (i !== -1) stack.splice(i, 1); }
      overlay.remove();
      resolve(v);
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (stack && stack[stack.length - 1] !== onKey) return;
      done(null);
    };
    if (stack) stack.push(onKey);
    document.addEventListener('keydown', onKey);
    const cancel = overlay.querySelector('[data-act="cancel"]');
    cancel.addEventListener('click', () => done(null));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) done(null); });
    const main = wire(overlay, done);
    (!main || main.disabled ? cancel : main).focus();
  });
}

/**
 * Ask before a file goes. Resolves { start, seen, sure } to send, null to stop.
 * opts: { machine, facts (lib/main/send-facts.js), route: 'window' | 'own-slice', sure?, substituted?, objectsUnsure? }
 */
async function openSendChecks(opts) {
  for (;;) {
    const r = await askSend(opts);
    if (r !== 'again') return r;
  }
}
/** One showing. 'again': the printer said something new, so it is shown afresh with its ticks off. */
function askSend(opts) {
  const key = (l) => [l.kind, l.title, l.hint].join('\n');
  const shown = dialogState(opts).lines.map(key);
  return ask(dialogHtml(opts), (overlay, done) => {
    const send = overlay.querySelector('[data-act="send"]');
    const ticks = [...overlay.querySelectorAll('[data-sc-tick]')];
    const lines = [...overlay.querySelectorAll('[data-sc-code]')];
    /** The state now, or null: it holds a line that is not on screen. */
    const state = () => {
      const on = (id) => ticks.some((el) => el.dataset.scTick === id && el.checked);
      const st = dialogState(opts, { sure: on('sure'), start: on('start') });
      if (st.lines.every((l) => shown.includes(key(l)))) return st;
      done('again');
      return null;
    };
    ticks.forEach((el) => el.addEventListener('change', () => {
      const st = state();
      if (!st) return;
      // A tick only ever answers a line; it never adds one.
      const left = st.lines.map(key);
      lines.forEach((row, n) => { row.hidden = !left.includes(shown[n]); });
      send.disabled = st.stop;
      send.setAttribute('aria-disabled', String(st.stop));
      send.textContent = st.label;
    }));
    // Nothing is sent: the file is judged afresh the next time, by what is saved then.
    const edit = overlay.querySelector('[data-act="edit-printer"]');
    if (edit) edit.addEventListener('click', () => { done(null); openMachineEditor(opts.machine.id); });
    // Judged again on the press: the printer may have said something new since.
    send.addEventListener('click', () => { const st = state(); if (st && !st.stop) done(st.answer); });
    return send;
  });
}

/**
 * A project that is not this printer's, or does not say (main's `before`), asked BEFORE it is
 * sliced. Another printer's is never sliced as it stands: converting is offered. Resolves the names
 * that stood beside the shop's tick, or null: stop here.
 */
function beforeHtml(machine, held) {
  const SC = global.KhaytSendChecks, b = held.before, name = { name: bdi(machine.name || '') };
  const f = b.code === 'convert-first' ? null : { code: 'not-checked', severity: 'block', ask: b.ask, says: b.says };
  const line = f ? rows([f], { printer: machine.name, recorded: SC.recordedModel(machine) })
    : [{ kind: 'block', code: b.code, title: say('sc.convert_first', Object.assign({ model: bdi(b.model) }, name)), hint: null }];
  const act = !f ? `<button type="button" class="btn primary" data-act="convert">${esc(tr('sc.convert'))}</button>`
    : b.ask ? `<button type="button" class="btn primary" data-act="go" disabled aria-disabled="true">${esc(tr('fwn.continue'))}</button>` : '';
  return `<div class="modal sc-dialog" role="dialog" aria-modal="true" aria-labelledby="scTitle">
      <h3 id="scTitle" class="sc-head">${say('sc.title', { printer: name.name })}</h3>
      <div class="sc-file">${bdi(held.name || '')}</div>
      <div class="sc-list">${linesHtml(line)}</div>
      ${f && b.ask ? tickHtml('sure', say('sc.sure', name)) : ''}
      <div class="btn-row sc-actions">
        <button type="button" class="btn ghost" data-act="cancel">${esc(tr('common.cancel'))}</button>${act}
      </div>
    </div>`;
}
function askWhose(machine, held) {
  return ask(beforeHtml(machine, held), (overlay, done) => {
    const convert = overlay.querySelector('[data-act="convert"]'), go = overlay.querySelector('[data-act="go"]');
    if (convert) convert.addEventListener('click', () => { done(null); if (typeof openConverter === 'function') openConverter({ path: held.source, name: held.name }); });
    if (go) {
      const tick = overlay.querySelector('[data-sc-tick="sure"]');
      tick.addEventListener('change', () => { go.disabled = !tick.checked; go.setAttribute('aria-disabled', String(go.disabled)); });
      go.addEventListener('click', () => { if (tick.checked) done(held.before.says); });
      return tick;
    }
    return convert;
  });
}

/**
 * A project Bambu Studio would strip of its settings (main's `convert`, runSlice): Khayt can make it one
 * it reads, so that is offered instead of a refusal. True when the answer was one of those, and it is dealt with.
 */
async function offeredConvert(r) {
  const c = r && !r.ok && r.convert;
  if (!c || !c.path || typeof openConverter !== 'function' || typeof confirmModal !== 'function') return false;
  if (await confirmModal(tr('slicer.bambu_convert'), { okText: tr('sc.convert'), cancelText: tr('common.cancel') })) openConverter({ path: c.path, name: c.name });
  return true;
}

/** What the shop is told after a send: it is printing, it waits on the printer, or it went and was not started, and why. */
function sentText(machine, sent) {
  const name = { name: (machine && machine.name) || '' };
  if (sent && sent.notStarted) return tr('sc.not_started', name) + ' ' + tr('sc.check_failed', name);
  return tr(sent && sent.started ? 'slicer.sent' : 'sc.uploaded', name);
}

/** The job's own note names the filament settings a person chose for its print. It never fails a send that went. */
function noteByHand(order, names) {
  const line = global.KhaytSliceQuestions ? global.KhaytSliceQuestions.noteOf(names) : '';
  if (!order || !line) return;
  // Found again by id: a sync may have put another copy of the job in the book meanwhile.
  const job = (typeof printLog !== 'undefined' && printLog.find((x) => x && x.id === order.id)) || order;
  const notes = String(job.internalNotes || '');
  if (notes.split('\n').includes(line)) return;
  job.internalNotes = notes ? notes + '\n' + line : line;
  if (typeof saveAll === 'function') saveAll();
}

/**
 * EVERY SEND TO A PRINTER GOES THROUGH HERE (P0, Nov 29;
 * ~/Khayt-proposals/desktop-send-checks-wiring.md). A model is SLICED FIRST
 * and its checks are judged on what was sliced (hub:slice-for-send), then sent
 * by a one-use token (hub:printer-send-sliced). A G-code is checked on its own
 * facts, then sent as it is. Nothing is sent without the checks; a `block`
 * finding leaves no send button. Main asks the rule once more, of the bytes that go.
 *
 * opts: { machine, model: bool, path?: string (a picked file), orderFile?: string (a job's file),
 *         slicer?: { path, args } }
 * Resolves { ok:true, sent: <the upload's answer> }, { ok:false, cancelled:true },
 * or throws an Error with `said` (the parts sliceFailureText says) for a refusal,
 * and `refusal` (one sentence) when the printer's heads cannot take the job.
 * opts.material: the job's material, for a model that names none.
 */
async function sendToPrinterChecked(opts) {
  const o = opts || {};
  const api = (typeof window !== 'undefined' && window.hubAPI) || {};
  let machine = o.machine;
  // The printer's heads cannot take the job (lib/head-map.js verdict): ONE
  // sentence in the shop's words (`refusal`), said instead of "slicing
  // failed", because nothing failed: it was not sliced, on purpose.
  const fail = (r) => {
    const e = Object.assign(new Error((r && r.error) || 'failed'), { said: r && r.said, verdict: r && r.verdict });
    // Main's own look at the bytes stopped it: another printer's, or a file that changed since.
    if (r && Array.isArray(r.blocked)) {
      const other = r.blocked.find((f) => f && f.code === 'sliced-for-other' && f.model);
      e.refusal = other ? tr('sc.sliced_other_stop', { model: other.model, name: (machine && machine.name) || '' }) : tr('sc.unread_slice');
    }
    if (r && r.verdict && !r.verdict.ok && typeof KhaytHeadMap !== 'undefined') {
      const lang = (typeof i18n !== 'undefined' && i18n.current) || 'en';
      e.refusal = KhaytHeadMap.say(r.verdict, (k, p) => tr(k, p), lang, (machine && machine.name) || '');
    }
    return e;
  };
  if (o.model) {
    const sl = o.slicer || {};
    // THE CHOICE SHEET FIRST, on every Slice & print (Figma 143:151, Turki,
    // Nov 30): the printer, the process, each filament's head; a substitute
    // only on purpose. Nothing is sliced until the shop says Slice & check.
    let subs = o.order && Array.isArray(o.order.filamentSubstitutes) ? o.order.filamentSubstitutes : undefined;
    let choice = null;
    // Whose project is it, before anything is sliced. The tick is about this file and this printer, and
    // is forgotten with this send: the text it was shown with goes along, and main judges it.
    let sure;
    // What the shop answered for this print, when nobody named the material or no profile was for it.
    let material = o.material, byHand, saidHeads;
    const Q = global.KhaytSliceQuestions;
    const shown = { order: o.order };
    const whenOurs = async (call) => {
      let nozzleAsked = false;
      for (;;) {
        const r = await call();
        if (r && r.before) {
          sure = await askWhose(machine, r);
          if (!sure) return null;
          continue;
        }
        const q = Q && Q.question(r);
        // A nozzle that is still unknown after its answer was kept is not asked about again.
        if (!q || (q.ask === 'nozzle' && nozzleAsked)) return r;
        if (r.name) shown.file = r.name;
        if (r.proposal) shown.heads = r.proposal.heads;
        const a = await Q.answer(r, Object.assign({ machine }, shown));
        if (a === false) return r;
        if (!a) return null;
        if (a.machine) { machine = a.machine; nozzleAsked = true; }
        // About a head: what is on that head. Without heads: what the print is in.
        if (a.heads) saidHeads = Object.assign({}, saidHeads, a.heads);
        else if (a.material) material = a.material;
        if (a.byHand) byHand = Object.assign({}, byHand, a.byHand);
      }
    };
    if (api.slicePlan && typeof global.openSliceChoiceSheet === 'function') {
      const plan = await whenOurs(() => api.slicePlan({ modelPath: o.path, orderFile: o.orderFile, slicerPath: sl.path, args: sl.args, machine, material, saidHeads, substitutes: subs, byHand, sure }));
      if (plan === null || await offeredConvert(plan)) return { ok: false, cancelled: true };
      if (!plan || !plan.ok) throw fail(plan);
      shown.file = plan.name;
      shown.heads = plan.proposal && plan.proposal.heads;
      // Settings chosen by hand already: that dialog said Slice & check, and the sheet has nothing to add.
      choice = byHand && !plan.presetError ? {} : await global.openSliceChoiceSheet({ machine, plan, order: o.order });
      if (!choice) return { ok: false, cancelled: true };
      // "Use for this job too": saved to the job, with what each replaced, so
      // the next send maps it by itself (lib/head-map.js applySubstitutes).
      if (choice.saveToJob && o.order && Array.isArray(choice.substitutes) && choice.substitutes.length) {
        const kept = (subs || []).filter((x) => !choice.substitutes.some((n) => n.index === x.index));
        o.order.filamentSubstitutes = kept.concat(choice.substitutes);
        o.order.updatedAt = Date.now();
        subs = o.order.filamentSubstitutes;
        if (typeof saveAll === 'function') saveAll();
      }
    }
    const r = await whenOurs(() => api.sliceForSend({ modelPath: o.path, orderFile: o.orderFile, slicerPath: sl.path, args: sl.args, machine, material,
      saidHeads, chosen: choice && choice.chosen, substitutes: subs, byHand, sure }));
    if (r === null || await offeredConvert(r)) return { ok: false, cancelled: true };
    if (!r || !r.ok) throw fail(r);
    const ok = await openSendChecks({ machine, facts: r.facts, route: 'own-slice', sure, substituted: r.substituted, objectsUnsure: r.objectsUnsure });
    if (!ok) { try { await api.sliceDiscard({ token: r.token }); } catch (_) { /* gone anyway when it expires */ } return { ok: false, cancelled: true }; }
    const sent = await api.printerSendSliced({ token: r.token, machine, startPrint: ok.start, sure: ok.sure });
    if (!sent || !sent.ok) throw fail(sent);
    noteByHand(o.order, r.presets && r.presets.byHand);
    return { ok: true, sent };
  }
  const facts = (o.orderFile ? await api.printerSendFacts({ orderFile: o.orderFile }) : await api.printerSendFacts({ gcodePath: o.path }))
    || { name: String(o.path || o.orderFile || '').split(/[\\/]/).pop() };
  if (!facts.name) facts.name = String(o.path || o.orderFile || '').split(/[\\/]/).pop();
  const ok = await openSendChecks({ machine, facts, route: 'window' });
  if (!ok) return { ok: false, cancelled: true };
  const sent = o.orderFile
    ? await api.printOrderFile({ orderFile: o.orderFile, machine, startPrint: ok.start, seen: ok.seen, checked: facts.mark })
    : await api.printerSendGcode({ machine, gcodePath: o.path, startPrint: ok.start, seen: ok.seen, checked: facts.mark });
  if (!sent || !sent.ok) throw fail(sent);
  return { ok: true, sent };
}

const api = { esc, bdi, say, ask, tickHtml, rows, metaLine, sendRuleFor, dialogState, dialogHtml, beforeHtml, sentText, noteByHand, withSubstitutes, openSendChecks, offeredConvert, sendToPrinterChecked };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.KhaytSendChecksView = api;
global.openSendChecks = openSendChecks;
global.sendToPrinterChecked = sendToPrinterChecked;
global.offeredConvert = offeredConvert;

})(typeof globalThis !== 'undefined' ? globalThis : this);
