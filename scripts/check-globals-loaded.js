#!/usr/bin/env node
/**
 * A renderer global that nothing loads is a feature that quietly does nothing.
 *
 * This class of bug has now appeared three times in a week, and it never errors:
 *
 *   #578  renderer/printfiles.js read a global bare instead of through its
 *         accessor, so model matching SILENTLY never matched
 *   #581  the production queue's status buttons called a shim no-op, so they
 *         drew, the handler ran, and nothing moved
 *   #587  I referenced KhaytPollCache from order-flows.js before adding the
 *         script tag; it would have fallen back to "whatever finished last"
 *         forever. Caught only because I wrote an e2e for it by hand.
 *
 * Unit tests cannot see any of it: in Node, require() always succeeds. Only the
 * assembled HTML entry point knows what the renderer will really have.
 *
 * THE HARD PART: a guarded reference to a missing global is EXACTLY what
 * deliberate flavour gating looks like. `window.KhaytBedReadyUI?.init?.()` in a
 * shared file is correct and intentional — Khayt does not load Bed Ready's UI.
 * Structurally that is identical to the #587 bug. What separates them is not the
 * call site but the OWNER: a flavour-specific module is expected to be absent
 * from the other flavour's page, and anything else is not.
 */
'use strict';
const fs = require('fs');
const path = require('path');

/** Modules a page may legitimately reference without loading, by owner path. */
const FLAVOUR_DIRS = ['renderer/bedready/'];

const GLOBAL_DEF = new RegExp(
  '(?:global|window|globalThis|self|g)\\s*\\.\\s*(Khayt[A-Za-z0-9_]*)\\s*=' +
  '|Object\\.assign\\(\\s*(?:global|globalThis|window)\\s*,\\s*\\{\\s*(Khayt[A-Za-z0-9_]*)\\s*:',
  'g',
);
const GLOBAL_USE = /\b(Khayt[A-Z][A-Za-z0-9_]*)\b/g;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

/** global name -> the file that assigns it */
function findDefinitions(roots) {
  const defs = new Map();
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const file of walk(root)) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(GLOBAL_DEF)) {
        const g = m[1] || m[2];
        if (g && !defs.has(g)) defs.set(g, file.split(path.sep).join('/'));
      }
    }
  }
  return defs;
}

/** The scripts an HTML entry point loads, as repo-relative paths. */
function scriptsIn(htmlPath) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const dir = path.dirname(htmlPath);
  const out = new Set();
  for (const m of html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) {
    if (/^https?:/i.test(m[1])) continue;
    out.add(path.normalize(path.join(dir, m[1])).split(path.sep).join('/'));
  }
  return out;
}

const isFlavourOwned = (owner) => FLAVOUR_DIRS.some((d) => owner.startsWith(d));

/**
 * Gaps that already existed when this page was first checked. A RATCHET, not an
 * exemption: everything listed here is a feature Bed Ready silently does not
 * have, and the list may only shrink. A new gap is a failure.
 *
 * It started at 32 and is 12. The twelve that went were five modules Bed Ready
 * reads for and never loaded — the consumable category filter, the reorder
 * suggestions, the printer-state rule and two the theme dashboards need. Every
 * one of them was workshop logic that had simply never been given a script tag —
 * as was printer-relocate, and the three that let an estimate learn from what
 * the printer actually did. What is left is Khayt's own three themes, which Bed
 * Ready replaces with its own, and six modules reached from settings.js and the
 * customer intake — all commerce.
 *
 * `renderer/bedready.html` was outside this check until a shared module
 * (lib/order-deduction.js) was added to inventory.js without a matching script
 * tag there. Nothing errored at build time; the Bed Ready smoke failed on
 * "Cannot read properties of null (reading 'isLowStock')" — the fourth time
 * this class of bug has shipped. Checking the page with its known gaps written
 * down catches the fifth without a day spent closing the other thirty-two.
 *
 * Fixing one of these is a script tag away: add it, delete the line, and the
 * check will tell you if you were wrong.
 */
const KNOWN_ABSENT = {
  'renderer/bedready.html': [
    ['KhaytFlow', 'renderer/dashboard.js'],
    ['KhaytFlowShell', 'renderer/themes.js'],
    ['KhaytForeman', 'renderer/dashboard.js'],
    ['KhaytForemanShell', 'renderer/themes.js'],
    ['KhaytIntakeView', 'renderer/wire-events.js'],
    // Khayt's refined Inventory (Dec 25); Bed Ready keeps the page inventory.js draws. Every read is guarded.
    ['KhaytInventoryView', 'renderer/inventory.js'],
    ['KhaytInventoryView', 'renderer/wire-events.js'],
    // Khayt's refined Calculator, the same way.
    ['KhaytCalculatorView', 'renderer/build.js'],
    ['KhaytCalculatorView', 'renderer/machines.js'],
    ['KhaytCalculatorView', 'renderer/wire-events.js'],
    ['KhaytMedusa', 'renderer/settings.js'],
    ['KhaytMeridian', 'renderer/dashboard.js'],
    ['KhaytMeridianShell', 'renderer/themes.js'],
    ['KhaytTelemetryScrub', 'renderer/settings.js'],
    // The desktop train (#2671): the "make no internet calls" screens and
    // pairing a phone by code are Khayt's, not yet Bed Ready's. Every read is
    // guarded, so Bed Ready simply has neither until its lane decides; main's
    // outbound gate applies to both flavours whatever the screen shows.
    ['KhaytInternetUse', 'renderer/app-state.js'],
    ['KhaytInternetUse', 'renderer/shell.js'],
    ['KhaytInternetUse', 'renderer/update-ui.js'],
    ['KhaytInternetUse', 'renderer/app-boot.js'],
    ['KhaytPhonePairing', 'renderer/settings.js'],
    // Help ▸ "Report a problem or idea…" is Khayt's beta thank-you (Khayt Cloud); Bed Ready's Help
    // keeps "Report an Issue" and never sends 'report-problem', and the read is guarded.
    ['KhaytReportSheet', 'renderer/app-boot.js'],
    // A LAN move's owed customer message (lib/lan-owed.js): customer updates
    // are Khayt's business feature; the drain's read is guarded, so Bed Ready
    // drains its deductions and webhooks and simply sends no customer update.
    ['KhaytCustomerUpdates', 'renderer/lan-owed-drain.js'],
    // Tabby/Tamara are Khayt's business feature (payment links); the dashboard's read of the held
    // payments is guarded, so Bed Ready lists none (#3141).
    ['KhaytBnplConfirm', 'renderer/dashboard.js'],
    // ZATCA is Khayt's business feature; the dashboard's read is guarded, so Bed Ready lists none.
    ['KhaytZatcaQr', 'renderer/dashboard.js'],
    // Credit notes (#3075/#3086): Bed Ready is hobbyist-only and issues none. Both reads are guarded:
    // the duplicate-numbers screen groups by the stored number when the module is absent, and its
    // "New number" button does nothing, so the money code is deliberately not loaded there.
    ['KhaytInvoiceReversal', 'lib/invoice-document.js'],
    ['KhaytInvoiceReversal', 'lib/order-new.js'],
    ['KhaytInvoiceReversal', 'renderer/settings.js'],
    // Gift cards are Khayt's business feature: Bed Ready holds none, so the cloud merge's gift-card
    // restore (#3211, restoreGiftCardsAfterMerge) is a guarded read that does nothing there.
    ['KhaytGiftCard', 'renderer/settings.js'],
    // USB printers (item 103) are a desktop preview behind a switch only index.html draws; every read in
    // machines.js is guarded, so Bed Ready shows no USB section until its lane decides (bedready-hobbyist).
    ['KhaytMarlinUsbUi', 'renderer/machines.js'],
    // "Use this computer for cameras" (renderer/cloud-cameras.js, Figma 403:151) is Khayt's: Bed Ready
    // never shows it (frame G). Both reads in renderCloudSettings are guarded, so the row is simply absent.
    ['KhaytCloudCameras', 'renderer/settings.js'],
    // ZATCA (lib/zatca-submit.js) is Khayt's: Bed Ready invoices nobody. Both reads are guarded, so its
    // hidden section stays empty and the "no longer sends" notice never opens.
    ['KhaytZatcaSubmit', 'renderer/settings.js'],
  ],
};

const absentKey = (v) => `${v.global}|${v.user}`;
const knownAbsentFor = (entry) => new Set(
  (KNOWN_ABSENT[entry.split(path.sep).join('/')] || []).map(([g, user]) => `${g}|${user}`),
);

/**
 * @returns {{entry: string, violations: Array<{global,owner,user}>}}
 */
function audit(htmlPath, defs) {
  const loaded = scriptsIn(htmlPath);
  const violations = [];
  const seen = new Set();
  for (const file of loaded) {
    if (!file.endsWith('.js') || !fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(GLOBAL_USE)) {
      const g = m[1];
      const owner = defs.get(g);
      if (!owner) continue;              // not ours, or defined elsewhere
      if (loaded.has(owner)) continue;   // present — fine
      if (isFlavourOwned(owner)) continue; // deliberately absent from this flavour
      const key = `${g}|${file}`;
      if (seen.has(key)) continue;
      seen.add(key);
      violations.push({ global: g, owner, user: file });
    }
  }
  return { entry: htmlPath, violations };
}

/*
 * PLAIN FUNCTION GLOBALS (Dec 2). The check above follows `Khayt*` names only, so a call
 * to a plain function another script defines was invisible: #2785 made machines.js and
 * kanban.js call `sendToPrinterChecked` (renderer/send-checks-dialog.js), index.html loaded
 * it and bedready.html did not, and Bed Ready's Send to printer threw a ReferenceError
 * and sent nothing. A plain global here is a name a file EXPORTS onto the window, at the
 * start of a line (`global.foo = foo`, `window.foo = …`, `globalThis.foo = …`): the way a
 * shared module hands a function to the others. (Old-style top-level functions are not
 * followed: hundreds of them, reached only from screens a flavour does not show.)
 * A file that CALLS one (`foo(`, not `.foo(`) on a page that never loads
 * its owner is a failure, unless the caller defines that name itself or guards it with
 * `typeof foo` (a deliberate "if this page has it").
 */
const PLAIN_DEF_ASSIGN = /^\s*(?:global|window|globalThis)\s*\.\s*([a-z_$][A-Za-z0-9_$]*)\s*=(?!=)/gm;
const BUILTINS = new Set(['require', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'fetch', 'alert', 'confirm', 'prompt', 'open', 'close', 'print', 'postMessage', 'onerror', 'onload', 'onunload', 'onbeforeunload', 'module', 'exports', 'define']);

/** plain global name -> the file that defines it (first found) */
function findPlainDefinitions(roots) {
  const defs = new Map();
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const file of walk(root)) {
      const rel = file.split(path.sep).join('/');
      const src = fs.readFileSync(file, 'utf8');
      const names = new Set();
      for (const m of src.matchAll(PLAIN_DEF_ASSIGN)) names.add(m[1]);
      for (const n of names) if (!BUILTINS.has(n) && !n.startsWith('Khayt') && !defs.has(n)) defs.set(n, rel);
    }
  }
  return defs;
}

/** Calls of plain globals whose owner this page never loads (unguarded, not defined by the caller). */
function auditPlain(htmlPath, plainDefs) {
  const loaded = scriptsIn(htmlPath);
  const violations = [];
  // Every name a loaded file makes global, however: exported onto the window, or a top-level
  // function / variable of a classic script. A name defined by ANY loaded file is present
  // (saveAll is a top-level function in one file and re-exported by another).
  const present = new Set();
  for (const file of loaded) {
    if (!file.endsWith('.js') || !fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(PLAIN_DEF_ASSIGN)) present.add(m[1]);
    for (const m of src.matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(|^(?:let|const|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm)) present.add(m[1] || m[2]);
  }
  for (const file of loaded) {
    if (!file.endsWith('.js') || !fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    for (const [name, owner] of plainDefs) {
      if (present.has(name) || loaded.has(owner) || owner === file || isFlavourOwned(owner) || owner.startsWith('renderer/bedready-')) continue;
      const esc = name.replace(/\$/g, '\\$');
      if (!new RegExp('(^|[^.\\w$])' + esc + '\\s*\\(').test(src)) continue;
      if (new RegExp('typeof\\s+(?:(?:global|window|globalThis|self)\\s*\\.\\s*)?' + esc + '\\b').test(src)) continue;   // guarded
      if (new RegExp('(?:function\\s+|(?:const|let|var)\\s+)' + esc + '\\b|[(,]\\s*' + esc + '\\s*[,)=]').test(src)) continue;   // its own
      violations.push({ global: name, owner, user: file });
    }
  }
  return { entry: htmlPath, violations };
}

module.exports = { audit, auditPlain, findDefinitions, findPlainDefinitions, scriptsIn, isFlavourOwned, FLAVOUR_DIRS, KNOWN_ABSENT };

if (require.main === module) {
  const defs = findDefinitions(['lib', 'renderer']);
  const plainDefs = findPlainDefinitions(['lib', 'renderer']);
  const entries = process.argv.slice(2);
  const targets = entries.length ? entries : ['renderer/index.html', 'renderer/bedready.html'];

  let bad = 0;
  for (const entry of targets) {
    if (!fs.existsSync(entry)) { process.stdout.write(`skipped ${entry} (not found)\n`); continue; }
    const { violations: khayt } = audit(entry, defs);
    const { violations: plain } = auditPlain(entry, plainDefs);
    const violations = khayt.concat(plain);
    const known = knownAbsentFor(entry);
    const fresh = violations.filter((v) => !known.has(absentKey(v)));

    // A gap that has been closed must leave the list, or the list stops meaning
    // "these are the ones we know about" and starts meaning nothing.
    const stillMissing = new Set(violations.map(absentKey));
    const closed = [...known].filter((k) => !stillMissing.has(k));
    if (closed.length) {
      process.stderr.write(
        `\n${entry}: ${closed.length} entr(ies) in KNOWN_ABSENT are no longer missing.\n` +
        `Delete them from scripts/check-globals-loaded.js — the list only ratchets down.\n`);
      for (const k of closed) process.stderr.write(`  ${k.replace('|', ' — used by ')}\n`);
      bad += closed.length;
    }

    if (!fresh.length) {
      const note = known.size ? ` (${known.size} known gap(s))` : '';
      process.stdout.write(`globals ok — ${entry}${note}\n`);
      continue;
    }
    bad += fresh.length;
    process.stderr.write(`\n${entry}: ${fresh.length} global(s) referenced but never loaded\n`);
    for (const v of fresh) {
      process.stderr.write(`  ${v.global} — defined in ${v.owner}, used by ${v.user}\n`);
    }
  }

  if (bad) {
    process.stderr.write(
      `\nEach of these reads a global the page never loads. A guarded read fails\n` +
      `SILENTLY — the feature is simply absent, with no error anywhere. Add a\n` +
      `<script> tag for the owning file, or move the owner under one of:\n` +
      FLAVOUR_DIRS.map((d) => `  ${d}\n`).join('') +
      `if it is meant to be absent from this flavour.\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`globals check ok — ${targets.length} entry point(s)\n`);
}
