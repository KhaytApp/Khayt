'use strict';
/**
 * A machine, as the shop records it — and what picking a printer model fills in.
 *
 * The Electron editor mutates a draft through thirty separate event handlers,
 * so there is no single record to copy the way `newExpense` or `newSpool` were
 * copied. What IS a rule, and what is lifted here, is the part where a decision
 * gets made:
 *
 * * the colour a new machine gets, which is the palette by position;
 * * what picking a printer model fills in — `applySpecs`, lifted from the
 *   editor's `fillSpecs` and carrying its two hard-won rules verbatim;
 * * the nozzle block, whose threshold falls back to the material's expected
 *   life rather than to a number nobody chose.
 *
 * DOWNTIME BLOCKS are here now, and what a shop types is refused in ONE place:
 * a window missing an end, running backwards, or holding something that is not
 * a date is dropped rather than repaired. Three things read them — the band,
 * the scheduler and the delivery promise — so an unreadable one is not
 * cosmetic; it takes hours off a machine's capacity in all three.
 *
 * The printer's API and the webcam were on the not-offered list too, and the
 * Mac app offers both.
 * The reason given was that they "belong with the polling that app does not do
 * yet" — and it polls, watches, alerts, draws a band off live readings and
 * records what a finished print used. The condition kept from that sentence is
 * the one worth keeping: a screen that writes connection settings it cannot
 * test is worse than one that does not offer them. So the Mac's sheet asks the
 * real printer before the shop leaves it, and asks the real printer where its
 * camera is rather than making the shop know.
 *
 * PURE: no DOM, no clock. `KhaytNozzleWear` is consulted through the global it
 * assigns itself to, present in both apps.
 */
(function (global) {

  /** The machine palette, in order. A new machine takes the next one along. */
  const COLORS = ['#5b9cf0', '#2bb673', '#f5a623', '#ef4d5e', '#a78bfa', '#fb923c', '#34d399', '#f472b6'];

  const wear = () => (typeof global.KhaytNozzleWear !== 'undefined') ? global.KhaytNozzleWear : null;
  const num = (v, fallback) => { const n = parseFloat(v); return Number.isFinite(n) ? n : fallback; };
  const trim = (v) => String(v == null ? '' : v).trim();

  /**
   * A new machine: an id, a name, and the next colour along.
   *
   * `ctx`: `{ id, count }` — how many machines the shop already has, which is
   * what decides the colour. Two machines added in a row are two colours.
   */
  function newMachine(input, ctx) {
    const i = input || {};
    const c = ctx || {};
    const name = trim(i.name);
    if (!name) return { refused: 'name' };
    return {
      machine: {
        id: c.id,
        name,
        color: i.color || COLORS[(+c.count || 0) % COLORS.length],
      },
    };
  }

  /**
   * THE NOZZLE SIZE A PERSON SAID (Dev Hub, Dec 24 2026; test/fixtures/printer-nozzle-vectors.json, shared
   * with the Mac). A stored 0.4 is what picking a model fills in, so Khayt doesn't slice by it. Once a person
   * has said the size it counts, for that model: another model asks again. `sayNozzle` MUTATES the machine.
   */
  const modelOf = (m) => trim(m && (m.printerModelName || m.printerModel));
  function sayNozzle(machine, size) {
    const n = Math.round(num(size, 0) * 100) / 100;
    if (!(n > 0 && n <= 5)) { delete machine.nozzleSaidFor; return machine; }
    machine.nozzleDiameter = n;
    if (modelOf(machine)) machine.nozzleSaidFor = modelOf(machine); else delete machine.nozzleSaidFor;
    return machine;
  }
  function nozzleStated(machine) {
    const m = machine || {};
    return !!modelOf(m) && trim(m.nozzleSaidFor) === modelOf(m) && num(m.nozzleDiameter, 0) > 0;
  }

  /**
   * What picking a printer model fills in. MUTATES the machine.
   *
   * `entry` is `KhaytPrinterCatalog.toMachineSpecs(...)`.
   *
   * THE NOZZLE MATERIAL IS THE POINT OF THE CATALOG KNOWING IT. A Bambu X1C
   * ships hardened steel and a Prusa MK4S ships brass — a ten-fold difference
   * in expected life — and without it both land on the brass default, so the
   * whole printer-facts sweep changes nothing a shop can see.
   *
   * FILL AN EMPTY THRESHOLD. NEVER REWRITE ONE THAT IS SET. This used to
   * overwrite any value that MATCHED A SUGGESTION, on the theory that such a
   * value must be untouched. It is not a safe theory: a shop that deliberately
   * typed 5,000 has typed the same number brass suggests, and the old table's
   * brass default of 2,000 is still sitting in stores from before that figure
   * changed. The app cannot tell a default from a decision, so it was guessing
   * — about a maintenance setting, silently.
   */
  function applySpecs(machine, entry, name, ctx) {
    const m = machine;
    const s = entry || {};
    const c = ctx || {};
    // The same model chosen again: what the shop has there stays (Dev Hub, Dec 24 2026). Its power goes into prices.
    const again = !!trim(m.printerModelName) && trim(m.printerModelName).toLowerCase() === trim(name).toLowerCase();
    const keep = (v) => again && num(v, 0) > 0;
    const said = again && nozzleStated(m);
    m.printerModel = s.printerModel || name;
    m.printerModelName = name;
    if (s.vendor) m.vendor = s.vendor;
    if (s.bed) m.bed = s.bed;
    if (s.maxColors && !keep(m.maxColors)) m.maxColors = s.maxColors;
    if (s.powerDraw != null && !keep(m.powerDraw)) m.powerDraw = s.powerDraw;
    // The model's name, only into an empty name field.
    if (!trim(m.name)) m.name = name;
    if (s.nozzleDiameter && !said) m.nozzleDiameter = s.nozzleDiameter;
    if (said) m.nozzleSaidFor = modelOf(m);
    if (s.extruderType) m.extruderType = s.extruderType;
    if (s.nozzle && s.nozzle.material) {
      m.nozzle = Object.assign({ installedAt: '', gramsAtInstall: 0 }, m.nozzle,
                               { material: s.nozzle.material });
      if (!(num(m.nozzle.gramsThreshold, 0) > 0)) {
        const W = wear();
        if (W) m.nozzle.gramsThreshold = W.defaultThresholdFor(s.nozzle.material, c.settings);
      }
    }
    // Carried so a machine card can offer the vendor's support page, and so the
    // checked specs are on the machine rather than only in a table.
    if (s.support) m.support = s.support;
    for (const f of ['maxHotendC', 'maxBedC', 'chamber', 'maxChamberC', 'filamentMm', 'feed', 'toolheads']) {
      if (s[f] != null) m[f] = s[f];
    }
    return m;
  }

  /**
   * What the catalog knows about a model, as one line a shop can read — and,
   * just as usefully, what it does not know.
   *
   * `labels`: `{ chamber }`, because the word is the app's, not the rule's.
   */
  function specsLine(entry, labels) {
    const s = entry || {};
    const L = labels || {};
    const bits = [];
    if (s.bed) bits.push(`${s.bed.x}×${s.bed.y}×${s.bed.z} mm`);
    if (s.nozzleDiameter) bits.push(`${s.nozzleDiameter} mm`);
    if (s.maxColors > 1) bits.push(`${s.maxColors}×`);
    if (s.powerDraw != null) bits.push(`~${s.powerDraw} W`);
    if (s.nozzle && s.nozzle.material) bits.push(s.nozzle.material);
    if (s.maxHotendC) bits.push(`${s.maxHotendC}°C`);
    if (s.chamber === 'active') bits.push(`${s.maxChamberC || '?'}°C ${L.chamber || 'chamber'}`);
    if (s.filamentMm && s.filamentMm !== 1.75) bits.push(`${s.filamentMm} mm`);
    return bits.join(' · ');
  }

  /**
   * Correct a machine. MUTATES it. Only the fields `input` carries.
   *
   * The nozzle is a block rather than four fields: a shop changing a nozzle
   * changes what it is made of, when it went in and what it had printed by
   * then, and half of that written down is a wear figure that lies.
   */
  function applyEdit(machine, input, ctx) {
    const m = machine;
    const i = input || {};
    const c = ctx || {};
    const has = (key) => Object.prototype.hasOwnProperty.call(i, key) && i[key] !== undefined;

    if (has('name')) {
      const name = trim(i.name);
      if (!name) return { refused: 'name' };
      m.name = name;
    }
    if (has('color')) m.color = i.color || COLORS[0];
    /* What kind of machine this is — filament, resin, UV flatbed, laser, CNC.
     *
     * `KhaytMachineKinds` owns the vocabulary and is asked rather than trusted:
     * a word it does not know would otherwise be written into the book and read
     * back as FDM for ever, which is a silent way to lose a shop's answer. An
     * unrecognised kind is refused into `fdm` HERE, where the value is written,
     * rather than at every screen that reads it.
     *
     * Absent leaves the machine alone: a caller editing only a nozzle must not
     * blank the kind, and every machine written before this field existed is a
     * filament printer by the module's own rule. */
    if (has('kind')) {
      const K = (typeof globalThis !== 'undefined') && globalThis.KhaytMachineKinds;
      m.kind = K ? K.kindOf({ kind: i.kind }) : (trim(i.kind) || 'fdm');
    }
    if (has('vendor')) m.vendor = trim(i.vendor) || undefined;
    if (has('nozzleDiameter')) m.nozzleDiameter = num(i.nozzleDiameter, 0) || null;
    // `nozzleSaid`: a person typed it or answered the question, so it counts even at 0.4.
    if (i.nozzleSaid === true) sayNozzle(m, m.nozzleDiameter);
    if (has('extruderType')) m.extruderType = trim(i.extruderType) || null;
    if (has('powerDraw')) m.powerDraw = num(i.powerDraw, 0) || null;
    if (has('maxColors')) m.maxColors = Math.max(1, Math.round(num(i.maxColors, 1)));
    if (has('targetHoursPerDay')) m.targetHoursPerDay = Math.max(0, num(i.targetHoursPerDay, 0)) || null;
    if (has('locationId')) m.locationId = trim(i.locationId) || '';
    /* The shop says this printer clears its own plate: a belt printer, a plate
     * changer, or an end routine that pushes the part off. lib/auto-dispatch.js
     * then offers it work without waiting for "Bed is clear". Only a real
     * `true` sets it, and anything else REMOVES it, so a machine never ends up
     * self-clearing by a value nobody chose. */
    if (has('clearsOwnBed')) {
      if (i.clearsOwnBed === true) m.clearsOwnBed = true;
      else delete m.clearsOwnBed;
    }
    /* ── WHEN THIS MACHINE IS OUT OF ACTION ──────────────────────────────
     *
     * `downtimeBlocks` is `[{ from, to, reason }]`, and it is no longer a note
     * to itself: the band draws the window, the scheduler counts it against a
     * machine's load, and the delivery promise a storefront quotes stops
     * offering those hours. Three things read it, so what gets written matters
     * more than it did when a badge was the only consumer.
     *
     * ── LOCAL WALL-CLOCK, THE SHAPE KHAYT'S OWN MODAL WRITES ─────────────
     *
     * `YYYY-MM-DDTHH:mm`, no zone — what a `datetime-local` input produces.
     * "Thursday 2pm" is what a shop means by a maintenance window, and both
     * apps have to write one shape or a window set on the Mac and read in
     * Khayt would be a different four hours. The trap is real and is the
     * lesser one: a naive time read in another timezone moves. A shop that
     * services its printers from two continents has a better problem.
     *
     * A row missing an end, or running backwards, is DROPPED rather than
     * repaired — a maintenance window nobody can read is not one to guess at,
     * and it would otherwise silently take hours off a machine's capacity.
     */
    if (has('downtimeBlocks')) {
      const rows = Array.isArray(i.downtimeBlocks) ? i.downtimeBlocks : [];
      const clean = [];
      for (const b of rows) {
        if (!b) continue;
        const from = trim(b.from);
        const to = trim(b.to);
        if (!from || !to) continue;
        const a = new Date(from).getTime();
        const z = new Date(to).getTime();
        if (!Number.isFinite(a) || !Number.isFinite(z) || z <= a) continue;
        clean.push({ from, to, reason: trim(b.reason || b.note).slice(0, 120) });
      }
      // Oldest first, so a list a shop scrolls reads like a calendar.
      clean.sort((x, y) => new Date(x.from) - new Date(y.from));
      // A cap, because this rides in every sync and every backup of the record
      // it sits on. Fifty windows is years of servicing.
      m.downtimeBlocks = clean.slice(0, 50);
    }
    /* ── WHAT IS LOADED, WHEN THE PRINTER CANNOT SAY ─────────────────────
     *
     * `loaded` is `[{ slot, hex, material }]`, one per head holding a spool,
     * typed by the shop for a printer that does not report it (a U1 does, and
     * its own reading wins). The library's "Ready on" chip reads it through
     * lib/loaded-colours.js, which is also what cleans it here: a colour that
     * is not one is dropped rather than guessed, and the list is capped at
     * sixteen (not at `maxColors`, which is often unknown and would silently
     * drop heads the shop typed). An empty list means "nothing loaded". */
    if (has('loaded')) {
      const LC = (typeof require === 'function')
        ? (() => { try { return require('./loaded-colours.js'); } catch (e) { return null; } })()
        : (typeof globalThis !== 'undefined' ? globalThis.KhaytLoadedColours : null);
      const rows = Array.isArray(i.loaded) ? i.loaded : [];
      const clean = LC ? LC.normalizeLoaded(rows) : [];
      m.loaded = clean.slice(0, 16).map((x) => ({
        slot: x.slot, hex: x.hex, material: x.material.slice(0, 40),
      }));
    }
    if (has('compatMaterials') && Array.isArray(i.compatMaterials)) {
      m.compatMaterials = i.compatMaterials.slice();
    }
    if (has('bed')) {
      const bed = i.bed || {};
      const x = num(bed.x, 0), y = num(bed.y, 0), z = num(bed.z, 0);
      m.bed = (x > 0 && y > 0 && z > 0) ? { x, y, z } : undefined;
    }
    /* How Khayt reaches this machine.
     *
     * ── A CREDENTIAL IS ONLY WRITTEN WHEN ONE IS SENT ──────────────────────
     *
     * `apiKey` and `accessCode` are registered secret paths
     * (`lib/store-secret-paths.js`), so what is on the record is the SEALED
     * string. A screen must never be handed the plaintext just to hand it
     * back, so a caller that is not changing the key sends nothing at all —
     * `undefined` — and what is stored is carried through untouched.
     *
     * That distinction is the whole safety of this block. Reading `a.apiKey`
     * with a `|| ''` fallback would blank a working credential every time
     * somebody corrected a typo in the host, and would do it silently.
     *
     * An empty STRING is different from absent, and means the shop cleared it.
     */
    if (has('printerApi')) {
      const a = i.printerApi || {};
      const was = m.printerApi || {};
      const port = Math.round(num(a.port, 0));
      const next = {
        // EVERYTHING STORED IS CARRIED, then the fields this edit owns are
        // written over it. The record was rebuilt from a fixed list, which
        // dropped `serial` — the one thing a Bambu or an Elegoo is addressed
        // by — so correcting a Bambu's host on the Mac silently cut it off.
        ...was,
        type: trim(a.type),
        host: trim(a.host),
        // A TCP port is 1-65535. 88830 was stored as typed and crashed the Mac
        // app's printer poll on every launch.
        port: port > 0 && port <= 65535 ? port : undefined,
        // Which printer on a Repetier-Server. Absent keeps what is stored.
        printerSlug: a.printerSlug === undefined ? (was.printerSlug || '') : trim(a.printerSlug),
        apiKey: a.apiKey === undefined ? (was.apiKey || '') : String(a.apiKey),
        accessCode: a.accessCode === undefined ? (was.accessCode || '') : String(a.accessCode),
      };
      // The serial (Bambu) or mainboard id (Elegoo SDCP), when the form sends
      // one; otherwise the stored one is carried by the spread above.
      if (a.serial !== undefined) next.serial = trim(a.serial);
      // Switching a printer off must not throw its credentials away — a shop
      // that unplugs a machine for a week should not have to find its key
      // again to plug it back in.
      m.printerApi = next;
    }
    /* ── THE CAMERA ────────────────────────────────────────────────────
     *
     * The Mac's machine sheet saves its camera through here, and until this
     * branch existed the block was IGNORED: "Found a camera" → Save reported
     * success and the book kept the old camera (a Snapmaker U1 stayed off on
     * a `:8080` guess nothing answers). The desktop writes `draft.webcam`
     * itself, which is why only the Mac lost it.
     *
     * Through lib/webcam.js `sanitizeWebcam`, against the printer address just
     * written above: a path becomes absolute on the printer's host, a URL that
     * is not http(s) is dropped, and the rotation is one of the four. What the
     * input does not carry is KEPT from the stored block — the Mac sheet sends
     * no stream address, timelapse mode or cloud relay, and must not wipe them. */
    if (has('webcam')) {
      const c = i.webcam;
      const W = (typeof require === 'function')
        ? (() => { try { return require('./webcam.js'); } catch (e) { return null; } })()
        : (typeof globalThis !== 'undefined' ? globalThis.KhaytWebcam : null);
      if (c && typeof c === 'object' && !Array.isArray(c) && W && typeof W.sanitizeWebcam === 'function') {
        const was = (m.webcam && typeof m.webcam === 'object' && !Array.isArray(m.webcam)) ? m.webcam : {};
        const next = { ...was, ...W.sanitizeWebcam({ ...was, ...c }, m.printerApi || {}) };
        // A NEW still on another address, and no stream sent: when the stored
        // stream sat on the OLD still's address it was that camera's (on a U1,
        // the `:8080` guess pair), and would be offered as live video that
        // never plays — cleared. A stream on its OWN address is a camera of
        // its own and is kept: a Crowsnest pair (still on :80, stream on
        // :8080) and an RTSP camera both look like that, and the Mac sheet
        // sends no stream, so wiping one could only be undone on the desktop.
        const origin = (u) => { try { const o = new URL(String(u)).origin; return o === 'null' ? '' : o; } catch (e) { return ''; } };
        const oldStill = origin(was.snapshotUrl);
        if (c.streamUrl === undefined && next.streamUrl && next.snapshotUrl
            && next.snapshotUrl !== was.snapshotUrl && !/^rtsp:/i.test(String(next.streamUrl))
            && oldStill && origin(was.streamUrl) === oldStill && origin(next.snapshotUrl) !== oldStill) {
          next.streamUrl = '';
        }
        m.webcam = next;
      }
    }
    /* ── THE SMART PLUG ────────────────────────────────────────────────
     *
     * Same safety as printerApi above: everything stored is carried, a secret
     * that is ABSENT keeps what is stored, and an empty string clears it. A
     * kind lib/smart-plug.js does not speak is written as no plug at all, so
     * nothing is ever switched through a guess. */
    if (has('smartPlug')) {
      const p = i.smartPlug || {};
      const was = m.smartPlug || {};
      const SP = (typeof require === 'function')
        ? (() => { try { return require('./smart-plug.js'); } catch (e) { return null; } })()
        : (typeof globalThis !== 'undefined' ? globalThis.KhaytSmartPlug : null);
      const kinds = (SP && SP.KINDS) || ['shelly', 'shelly-rpc', 'tasmota', 'homeassistant'];
      const type = kinds.includes(trim(p.type)) ? trim(p.type) : 'none';
      const delay = num(p.delayMin, NaN);
      m.smartPlug = {
        ...was,
        type,
        host: trim(p.host),
        entity: trim(p.entity),
        user: trim(p.user),
        token: p.token === undefined ? (was.token || '') : String(p.token),
        password: p.password === undefined ? (was.password || '') : String(p.password),
        autoOff: p.autoOff === true,
        delayMin: Number.isFinite(delay) && delay >= 0 ? Math.min(Math.round(delay), 240) : (was.delayMin ?? 10),
      };
    }
    /* ── WHAT THE MACHINE COST, AND HOW LONG IT SHOULD LAST ─────────────
     *
     * `depreciation` is `{ price, purchaseDate, life, lifeUnit, residual,
     * method, monthlyHours }`, cleaned by lib/depreciation.js — the same rule
     * that turns it into a wear rate, so what is stored is what it can read.
     * No price means no depreciation, and the block is REMOVED rather than kept
     * half-filled: a machine without one is quoted at its flat wear rate, and a
     * leftover life with no price would say otherwise on the machine card. */
    if (has('depreciation')) {
      const D = (typeof require === 'function')
        ? (() => { try { return require('./depreciation.js'); } catch (e) { return null; } })()
        : (typeof globalThis !== 'undefined' ? globalThis.KhaytDepreciation : null);
      const next = D ? D.clean(i.depreciation) : null;
      if (next) m.depreciation = next;
      else delete m.depreciation;
    }
    if (has('nozzle')) {
      const n = i.nozzle || {};
      const material = trim(n.material) || 'brass';
      const W = wear();
      m.nozzle = {
        material,
        installedAt: n.installedAt || '',
        gramsThreshold: num(n.gramsThreshold, 0) > 0
          ? num(n.gramsThreshold, 0)
          : (W ? W.defaultThresholdFor(material, c.settings) : 0),
        gramsAtInstall: Math.max(0, num(n.gramsAtInstall, 0)),
      };
    }
    return {};
  }

  /**
   * WHICH PRINTER A RECORD IS: how it is reached, and its model. "Bed is clear" is said of a
   * printer, not of a record: a record turned into another printer, or given another address,
   * still carried the stamp, and a phone could start a print onto a bed nobody had looked at.
   */
  function machineIdentity(machine) {
    const m = machine && typeof machine === 'object' ? machine : {};
    const a = m.printerApi && typeof m.printerApi === 'object' ? m.printerApi : {};
    const word = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
    const type = word(a.type);
    const port = typeof a.port === 'number' || typeof a.port === 'string' ? Number(a.port) : 0;
    return {
      type: type === 'none' ? '' : type,
      host: word(a.host),
      port: Number.isFinite(port) ? port : 0,
      slug: word(a.printerSlug),
      serial: word(a.serial),
      mac: word(a.mac),
      model: word(m.printerModelName) || word(m.printerModel),
    };
  }

  /**
   * Whether two identities are the same printer. Any other way of reaching it is another printer,
   * even one that only moved: asking again costs a tap. The serial, network card and model count
   * only when both are known, because Khayt learns them later (lib/printer-relocate.js).
   */
  function sameMachine(a, b) {
    if (['type', 'host', 'port', 'slug'].some((k) => a[k] !== b[k])) return false;
    return !['serial', 'mac', 'model'].some((k) => a[k] && b[k] && a[k] !== b[k]);
  }

  /**
   * Called where an edited machine is written: `next` loses "Bed is clear" when it is no longer the
   * printer `was` is. MUTATES next. True when a stamp went. Vectors: machine-identity-vectors.json;
   * the Mac's is MachineIdentity.swift.
   */
  function keepBedClear(was, next) {
    if (!was || !next || next.bedClearedAt === undefined) return false;
    if (sameMachine(machineIdentity(was), machineIdentity(next))) return false;
    delete next.bedClearedAt;
    return true;
  }

  const api = { COLORS, newMachine, sayNozzle, nozzleStated, applySpecs, specsLine, applyEdit, machineIdentity, sameMachine, keepBedClear };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytMachineEdit = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
