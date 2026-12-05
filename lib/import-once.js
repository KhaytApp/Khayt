'use strict';
/**
 * "Import once": a phone's refused edits, decided by the owner, once.
 *
 * Before the H1 fix, manager and operator phones wrote whole records into the
 * book. Some still hold those edits in their outbox, and the Mac refuses them
 * (403) on every send. Nothing may be dropped: the phone hands them over in
 * one request, and the owner decides on the Mac. The design is
 * ~/Khayt-proposals/import-once-design.md, revision 4, approved Dec 5.
 *
 * PURE. No clock, no I/O, no outward sends: `importApply` RETURNS the effects
 * a host may perform after its write commits, and the host decides. The
 * three steps that touch money or a job's stage are the routes' own rules,
 * reached through `opts.steps` (the defaults are lib/order-edit.js and
 * lib/lan-rest.js), so a payment is ADDED to the live total (`orderPayment`)
 * and never written over it.
 *
 * WHY NO ROW IS TRUSTED AS FRESH. The phone's `baseRev` moved up with every
 * pull, so a copy older than the Mac's can still look current. Every field
 * is shown against the Mac's record AS IT IS NOW, nothing is ticked by
 * default, and a ticked field changes only that field.
 *
 * The Mac runs the orchestration in Swift (KhaytCore ImportOnce.swift), held
 * to test/fixtures/import-once-vectors.json, which is generated from this
 * file by scripts/import-once-vectors.js. The desktop runs this file whole.
 */
(function (global) {
  const req = (name, path) => global[name] || (typeof require === 'function' ? require(path) : null);
  const OrderEdit = () => { try { return req('KhaytOrderEdit', './order-edit.js'); } catch (_) { return null; } };
  const LanRest = () => { try { return req('KhaytLanRest', './lan-rest.js'); } catch (_) { return null; } };

  /** What a phone may write at all: the Mac's `LanServer.phoneWritable`. */
  const PHONE_WRITABLE = Object.freeze(['printLog', 'inventory', 'waitingList', 'expenses', 'wasteLog', 'clients',
    'suppliers', 'machMaintTasks', 'machMaintLog', 'waitingListHistory', 'consumables']);

  /**
   * Never offered as a field. The money a job has received is a running
   * total with a derived status: it comes in only as a payment the owner
   * types (`payment` on the row). The rest are the book's own bookkeeping.
   */
  const NEVER_OFFERED = Object.freeze(['id', 'rev', 'updatedAt', 'createdAt', 'paidAmount', 'paymentStatus', 'paidAt',
    'paymentAudit', 'invoiceNum', 'invoiceNumber', 'invoiceParty', 'invoiceKind', 'voidedAt', 'creditedAt',
    'creditNotes', 'editHistory', 'statusHistory', 'zatca', 'status']);

  /** Fields that move a job's money. Marked on the sheet, unticked by default. */
  const PHONE_MONEY_FIELDS = Object.freeze({
    printLog: Object.freeze(['price', 'discountPct', 'shippingCost', 'extraCharges', 'depositAmount', 'computedPrice',
      'priceOverride', 'priceSource', 'vatRate', 'taxRate', 'paymentPlan']),
    expenses: Object.freeze(['amount', 'vatAmount', 'total', 'vatRate', 'currency']),
    inventory: Object.freeze(['cost', 'price', 'costPerKg']),
    consumables: Object.freeze(['cost', 'unitCost']),
    suppliers: Object.freeze([]),
  });

  /**
   * A job's money field the import takes through the job edit rule. The
   * others re-price the job forward from its parts (the editor's sum), which
   * an old copy's figure cannot do correctly: they are shown and not taken.
   */
  const EDIT_RULE_FIELDS = Object.freeze(['price', 'dueDate', 'priorityLevel', 'priority', 'project']);
  const REPRICE_FIELDS = Object.freeze(['discountPct', 'shippingCost', 'extraCharges', 'depositAmount',
    'computedPrice', 'priceOverride', 'priceSource', 'vatRate', 'taxRate', 'paymentPlan']);

  /** Stock: shown for information only. `applyMove` is the only deduction. */
  const STOCK_FIELDS = Object.freeze({
    inventory: Object.freeze(['remaining', 'remainingWeight', 'weightRemaining', 'used', 'usedWeight']),
    consumables: Object.freeze(['stock', 'qty', 'quantity']),
  });

  /** Effects that reach a customer. An import never performs them: these are old events. */
  const CUSTOMER_MESSAGES = Object.freeze(['email', 'telegram', 'whatsapp', 'sms', 'ensure_survey_token']);
  /** Effects that reach connected apps: performed only when the owner ticks "Also notify connected apps". */
  const WEBHOOKS = Object.freeze(['webhook', 'order_webhook']);
  /** The desk's own screen: nothing for a host to do. */
  const SCREEN_ONLY = /^(save|render|toast.*)$/;

  const MS_DAY = 86400000;
  const KEEP_REQUEST_DAYS = 90;
  const KEEP_STUB_DAYS = 365;
  const DUPLICATE_DAYS = 7;

  const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const deepCopy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  /** JSON with object keys sorted: two copies of one value compare equal however their keys were written. */
  const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
    : (v && typeof v === 'object') ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
      : JSON.stringify(v === undefined ? null : v));
  const same = (a, b) => canonical(a === undefined ? null : a) === canonical(b === undefined ? null : b);
  const list = (root, key) => (root && Array.isArray(root[key]) ? root[key] : []);
  const revOf = (r) => { const n = Number(r && r.rev); return Number.isFinite(n) ? n : 0; };
  const cents = (n) => Math.round(n * 100) / 100;
  const utf16 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  /** The key a request, a decision and a loss name a record by. */
  const keyOf = (collection, id) => `${collection}:${id}`;

  /** Bidi controls (U+202A–202E, U+2066–2069) out of anything a phone named. */
  function stripBidi(s) {
    return String(s == null ? '' : s).replace(/[‪-‮⁦-⁩]/g, '');
  }

  function findRow(root, collection, id) {
    const rows = list(root, collection);
    const i = rows.findIndex((r) => r && r.id === id);
    return i === -1 ? null : { i, record: rows[i] };
  }

  /** The Mac's title for a record, else the phone's name for it (the record is gone). */
  function titleOf(record, collection, phoneName) {
    const r = record || {};
    const t = r.project || r.name || r.title || r.description || r.vendor || r.label || r.jobNumber || '';
    return stripBidi(t || phoneName || '').slice(0, 200);
  }

  /** The request, made whole: one entry per key, deltas and tombstones together, in UTF-16 key order. */
  function entriesOf(request) {
    const out = new Map();
    const names = (request && request.names) || {};
    for (const d of (request && Array.isArray(request.deltas) ? request.deltas : [])) {
      if (!d || typeof d.collection !== 'string' || !d.record || typeof d.record.id !== 'string') continue;
      const key = keyOf(d.collection, d.record.id);
      out.set(key, { key, collection: d.collection, id: d.record.id, phone: d.record, baseRev: d.baseRev, deleted: false, name: names[key] });
    }
    for (const t of (request && Array.isArray(request.tombstones) ? request.tombstones : [])) {
      if (!t || typeof t.collection !== 'string' || typeof t.id !== 'string') continue;
      const key = keyOf(t.collection, t.id);
      out.set(key, { key, collection: t.collection, id: t.id, phone: null, baseRev: t.baseRev, deleted: true, name: names[key] });
    }
    return [...out.values()].sort((a, b) => utf16(a.key, b.key));
  }

  const numberOrNull = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null; };

  /** The phone's copy is older than the Mac's (it says so itself). Information for the phone, never a reason to refuse. */
  function staleOf(entry, mac) {
    if (!mac) return false;
    const base = numberOrNull(entry.baseRev);
    return base !== null && base !== revOf(mac);
  }

  function isMoney(collection, path) {
    return (PHONE_MONEY_FIELDS[collection] || []).indexOf(path) !== -1;
  }
  function isStock(collection, path) {
    return (STOCK_FIELDS[collection] || []).indexOf(path) !== -1;
  }

  /** Why a field can't be taken, or null. */
  function fieldBlock(collection, path) {
    if (isStock(collection, path)) return 'stock_information';
    if (collection === 'printLog' && REPRICE_FIELDS.indexOf(path) !== -1) return 'reprices_on_mac';
    if (collection === 'printLog' && path === 'clientId') return null;   // the customer rule decides at apply
    if (collection === 'printLog' && path === 'machineId') return null;  // the move rule decides at apply
    return null;
  }

  /** The fields that differ between the Mac's record now and the phone's copy. */
  function fieldsOf(entry, mac) {
    if (!entry.phone || !mac) return [];
    const keys = new Set([...Object.keys(entry.phone), ...Object.keys(mac)]);
    const out = [];
    for (const path of [...keys].sort(utf16)) {
      if (NEVER_OFFERED.indexOf(path) !== -1 || path.charAt(0) === '_') continue;
      if (entry.collection === 'printLog' && path === 'machine') continue;   // follows machineId
      if (entry.collection === 'printLog' && path === 'priority') continue;  // follows priorityLevel
      if (!has(entry.phone, path)) continue;   // a field the phone does not hold is not a removal it asked for
      if (same(entry.phone[path], mac[path])) continue;
      const block = fieldBlock(entry.collection, path);
      out.push({
        path,
        mac: mac[path] === undefined ? null : deepCopy(mac[path]),
        phone: deepCopy(entry.phone[path]),
        money: isMoney(entry.collection, path),
        stock: isStock(entry.collection, path),
        takeable: !block,
        block: block || null,
      });
    }
    return out;
  }

  /** What the phone has received on a job that this Mac has not: offered as ONE payment the owner types. */
  function paymentOffer(entry, mac) {
    if (entry.collection !== 'printLog' || !entry.phone) return null;
    const phonePaid = cents(Math.max(0, Number(entry.phone.paidAmount) || 0));
    const macPaid = mac ? cents(Math.max(0, Number(mac.paidAmount) || 0)) : 0;
    if (!(phonePaid > macPaid)) return null;
    const macIds = new Set((mac && Array.isArray(mac.paymentAudit) ? mac.paymentAudit : []).map((p) => p && p.id).filter(Boolean));
    const entries = (Array.isArray(entry.phone.paymentAudit) ? entry.phone.paymentAudit : [])
      .filter((p) => p && !(p.id && macIds.has(p.id)))
      .map((p) => ({ id: p.id || null, at: p.at || null, added: Number(p.added) || null, method: p.method || null }));
    const day = (typeof entry.phone.paidAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(entry.phone.paidAt))
      ? entry.phone.paidAt.slice(0, 10) : null;
    return { phonePaid, macPaid, suggested: cents(phonePaid - macPaid), day, entries, method: entry.phone.paymentMethod || null };
  }

  /** A deletion the book can't take: money or an invoice hangs on it, or other records point at it. */
  function deleteBlock(root, entry, mac) {
    if (!mac) return null;
    if (entry.collection === 'printLog') {
      if (Number(mac.paidAmount) > 0 || Number(mac.depositAmount) > 0) return 'has_payments';
      if (mac.invoiceNum || mac.invoiceNumber) return 'has_invoice';
    }
    if (entry.collection === 'clients' && list(root, 'printLog').some((o) => o && o.clientId === entry.id)) return 'has_jobs';
    if (entry.collection === 'expenses' && mac.vatClaimed) return 'in_vat_return';
    return null;
  }

  const norm = (s) => stripBidi(s).trim().toLowerCase().replace(/\s+/g, ' ');
  const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
  const msOf = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : null; };
  const near = (a, b) => { const x = msOf(a); const y = msOf(b); return x !== null && y !== null && Math.abs(x - y) <= DUPLICATE_DAYS * MS_DAY; };

  /** A new record that may already be in the book: the existing record's id, or null. */
  function maybeDuplicateOf(root, entry) {
    const p = entry.phone || {};
    const rows = list(root, entry.collection).filter((r) => r && r.id !== entry.id);
    let hit = null;
    if (entry.collection === 'clients') {
      const name = norm(p.name);
      const phone = digits(p.phone);
      const email = norm(p.email);
      hit = rows.find((r) => (name && norm(r.name) === name)
        || (phone.length >= 6 && digits(r.phone) === phone)
        || (email && norm(r.email) === email));
    } else if (entry.collection === 'printLog') {
      const name = norm(p.project);
      hit = rows.find((r) => name && norm(r.project) === name && (r.clientId || null) === (p.clientId || null)
        && near(r.createdAt || r.date, p.createdAt || p.date));
    } else if (entry.collection === 'expenses') {
      hit = rows.find((r) => Number(r.amount) === Number(p.amount)
        && norm(r.description || r.vendor) === norm(p.description || p.vendor)
        && near(r.date || r.createdAt, p.date || p.createdAt));
    }
    return hit ? hit.id : null;
  }

  /** A new record carries money: unticked by default (the sheet's rule). */
  function newHasMoney(entry) {
    const p = entry.phone || {};
    if (entry.collection === 'printLog') return Number(p.price) > 0 || Number(p.paidAmount) > 0;
    if (entry.collection === 'expenses') return true;
    return false;
  }

  /** One row of the plan, for one key. */
  function planRow(root, entry) {
    const found = findRow(root, entry.collection, entry.id);
    const mac = found ? found.record : null;
    const row = {
      key: entry.key,
      collection: entry.collection,
      id: entry.id,
      kind: entry.deleted ? 'delete' : (mac ? 'edit' : 'new'),
      title: titleOf(mac || entry.phone, entry.collection, entry.name),
      macRev: mac ? revOf(mac) : null,
      macUpdatedAt: (mac && mac.updatedAt) || null,
      phoneUpdatedAt: (entry.phone && entry.phone.updatedAt) || null,
      stale: staleOf(entry, mac),
      fields: [],
      status: null,
      payment: null,
      stock: [],
      maybeDuplicateOf: null,
      untakeable: null,
      defaultTick: false,
    };
    if (PHONE_WRITABLE.indexOf(entry.collection) === -1) { row.untakeable = 'not_phone_writable'; return row; }
    if (entry.deleted) {
      if (!mac) { row.untakeable = 'already_gone'; return row; }
      row.untakeable = deleteBlock(root, entry, mac);
      return row;
    }
    if (!mac) {
      row.maybeDuplicateOf = maybeDuplicateOf(root, entry);
      row.defaultTick = !row.maybeDuplicateOf && !newHasMoney(entry);
      row.payment = paymentOffer(entry, null);
      return row;
    }
    row.fields = fieldsOf(entry, mac);
    row.stock = row.fields.filter((f) => f.stock).map((f) => ({ path: f.path, mac: f.mac, phone: f.phone }));
    row.fields = row.fields.filter((f) => !f.stock);
    if (entry.collection === 'printLog' && typeof entry.phone.status === 'string' && entry.phone.status !== mac.status) {
      row.status = { mac: mac.status || null, phone: entry.phone.status };
    }
    row.payment = paymentOffer(entry, mac);
    return row;
  }

  /* ── THE STEPS: the routes' own rules ────────────────────────────────────
   *
   * Each takes the root and returns `{ ok, root, effects, code }`. The
   * defaults run in Node and the desktop; the Mac's Swift orchestration
   * passes the same calls through its engine (`lanRest`).
   */
  function defaultSteps() {
    return {
      /** Plain and tracked fields on one record. */
      edit(root, collection, id, next, ctx) {
        const out = Object.assign({}, root);
        const rows = list(root, collection).slice();
        const i = rows.findIndex((r) => r && r.id === id);
        if (i === -1) return { ok: false, code: 'gone' };
        const rec = deepCopy(rows[i]);
        const E = OrderEdit();
        const settings = (root && root.settings) || {};
        // The customer first, by its own rule: changeable until the invoice has
        // left the shop (#2375), always for a job that has none.
        if (collection === 'printLog' && has(next, 'clientId')) {
          if (!E || typeof E.changeCustomer !== 'function') return { ok: false, code: 'rules_not_loaded' };
          const r = E.changeCustomer(rec, next.clientId, { now: ctx.now, id: ctx.editId, clients: list(root, 'clients'), settings });
          if (!r || !r.ok) return { ok: false, code: (r && r.reason) || 'customer_locked' };
        }
        const tracked = {};
        for (const [k, v] of Object.entries(next)) {
          if (collection === 'printLog' && k === 'clientId') continue;
          if (collection === 'printLog' && EDIT_RULE_FIELDS.indexOf(k) !== -1) tracked[k] = v;
          else if (v === null || v === undefined) delete rec[k];
          else rec[k] = deepCopy(v);
        }
        if (Object.keys(tracked).length) {
          if (!E || typeof E.applyEdit !== 'function') return { ok: false, code: 'rules_not_loaded' };
          // The context the Mac's engine wrapper (`editJob`) gives the same rule.
          E.applyEdit(rec, tracked, { now: ctx.now, id: ctx.editId, settings });
        }
        rows[i] = rec;
        out[collection] = rows;
        return { ok: true, root: out, effects: [] };
      },
      /** A job's stage, by the LAN route's rule (`orderPatch`: gate, invoice number, then the move). */
      move(root, id, status, ctx) {
        const R = LanRest();
        if (!R) return { ok: false, code: 'rules_not_loaded' };
        const r = R.orderPatch(root, id, { status }, { nowMs: ctx.now, today: ctx.today });
        if (r.status !== 200) return { ok: false, code: (r.body && r.body.code) || 'move_refused' };
        return { ok: true, root: r.store, effects: (r.emit && r.emit.payload && r.emit.payload.effects) || [] };
      },
      /** A payment ADDED to the live total (`orderPayment`), dated the day the owner confirmed. */
      payment(root, id, amount, ctx) {
        const R = LanRest();
        if (!R) return { ok: false, code: 'rules_not_loaded' };
        const r = R.orderPayment(root, id, { amount, method: ctx.method || null },
          { nowMs: ctx.now, today: ctx.day, rand: ctx.rand, actor: { device: ctx.device || null, role: 'owner' } });
        if (r.status !== 200) return { ok: false, code: (r.body && r.body.code) || 'payment_refused', balance: r.body && r.body.balance };
        return { ok: true, root: r.store, effects: (r.emit && r.emit.payload && r.emit.payload.effects) || [], paymentId: r.body.paymentId };
      },
    };
  }

  /**
   * The plan: what the sheet shows. It is `importApply` on a COPY of the book
   * with nothing ticked, plus every row's options, so the sheet never shows
   * something Apply would not do.
   */
  function importPlan(root, request) {
    const rows = entriesOf(request).map((e) => planRow(root, e));
    return { requestId: (request && request.requestId) || null, rows };
  }

  /** The effects the host may perform after commit, in order. */
  function hostEffects(effects, opts) {
    const out = [];
    for (const e of effects || []) {
      if (!e || typeof e.type !== 'string' || SCREEN_ONLY.test(e.type)) continue;
      if (CUSTOMER_MESSAGES.indexOf(e.type) !== -1) continue;
      if (WEBHOOKS.indexOf(e.type) !== -1 && !(opts && opts.notifyApps)) continue;
      out.push(e);
    }
    return out;
  }

  /**
   * Apply the owner's ticks in ONE write.
   *
   * `ticks[key]`: `{ fields: [path], status: true, payment: { amount, day, method }, create: true, remove: true, planRev }`.
   * Within a key: fields, then status, then payment. A step that fails marks
   * the key `couldNotApply` and the key's later steps do not run; what it
   * already changed is put back, so a key is taken whole or not at all.
   *
   * Returns `{ root, outcome: { taken, declined, stale, couldNotApply }, losses, effects }`.
   * Every key of the request is in exactly one list of `outcome`.
   */
  function importApply(root, request, ticks, opts) {
    const o = opts || {};
    const steps = Object.assign(defaultSteps(), o.steps || {});
    const ctx = { now: typeof o.now === 'number' ? o.now : 0, today: o.today || null, device: o.device || null };
    const T = ticks || {};
    let book = root;
    const outcome = { taken: [], declined: [], stale: [], couldNotApply: [] };
    const losses = [];
    const effects = [];
    const lose = (entry, row, reason) => {
      losses.push({ key: entry.key, collection: entry.collection, id: entry.id, reason,
        phone: entry.phone ? deepCopy(entry.phone) : null, deleted: entry.deleted, title: row.title });
    };
    let n = 0;
    for (const entry of entriesOf(request)) {
      const row = planRow(book, entry);
      const t = T[entry.key] || null;
      const asked = !!t && ((Array.isArray(t.fields) && t.fields.length > 0) || t.status === true || !!t.payment || t.create === true || t.remove === true);
      if (!asked) {
        (row.stale ? outcome.stale : outcome.declined).push(entry.key);
        lose(entry, row, row.stale ? 'stale' : 'declined');
        continue;
      }
      const fail = (code) => { outcome.couldNotApply.push(entry.key); lose(entry, row, code); };
      if (row.untakeable) { fail(row.untakeable); continue; }
      // The record moved while the sheet was open: never forced.
      if (t.planRev !== undefined && t.planRev !== null && row.macRev !== null && Number(t.planRev) !== row.macRev) { fail('changed_since_shown'); continue; }
      let work = book;
      const got = [];
      let failed = null;
      n += 1;
      const stepCtx = Object.assign({}, ctx, { editId: `imp-${(request && request.requestId) || ''}-${n}` });
      if (row.kind === 'delete') {
        if (t.remove !== true) { failed = 'not_ticked'; }
        else {
          const rows = list(work, entry.collection).filter((r) => !(r && r.id === entry.id));
          work = Object.assign({}, work, { [entry.collection]: rows });
        }
      } else if (row.kind === 'new') {
        if (t.create !== true) failed = 'not_ticked';
        else {
          const rec = deepCopy(entry.phone);
          for (const k of ['paidAmount', 'paymentStatus', 'paidAt', 'paymentAudit', 'invoiceNum', 'invoiceNumber', 'invoiceParty', 'rev']) delete rec[k];
          work = Object.assign({}, work, { [entry.collection]: [...list(work, entry.collection), rec] });
        }
      } else if (Array.isArray(t.fields) && t.fields.length) {
        const next = {};
        for (const path of t.fields) {
          const f = row.fields.find((x) => x.path === path);
          if (!f) continue;   // nothing differs any more: nothing to take
          if (!f.takeable) { failed = f.block; break; }
          next[path] = deepCopy(entry.phone[path]);
          if (path === 'priorityLevel') next.priority = deepCopy(entry.phone.priority);
        }
        if (!failed && Object.keys(next).length) {
          const machine = has(next, 'machineId') ? next.machineId : undefined;
          delete next.machineId;
          if (Object.keys(next).length) {
            const r = steps.edit(work, entry.collection, entry.id, next, stepCtx);
            if (!r.ok) failed = r.code; else { work = r.root; got.push(...(r.effects || [])); }
          }
          if (!failed && machine !== undefined) {
            const R = LanRest();
            const r = R ? R.orderPatch(work, entry.id, { machineId: machine }, { nowMs: ctx.now }) : { status: 500, body: { code: 'rules_not_loaded' } };
            if (r.status !== 200) failed = (r.body && r.body.code) || 'machine_refused'; else work = r.store;
          }
        }
      }
      if (!failed && t.status === true && row.status) {
        const r = steps.move(work, entry.id, row.status.phone, stepCtx);
        if (!r.ok) failed = r.code; else { work = r.root; got.push(...(r.effects || [])); }
      }
      if (!failed && t.payment) {
        const amount = Number(t.payment.amount);
        const day = typeof t.payment.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.payment.day) ? t.payment.day : null;
        if (!(entry.collection === 'printLog') || !Number.isFinite(amount) || !(cents(amount) > 0) || !day) failed = 'payment_not_confirmed';
        else {
          const r = steps.payment(work, entry.id, cents(amount), Object.assign({}, stepCtx, { day, method: t.payment.method || null, rand: String(n) }));
          if (!r.ok) failed = r.code; else { work = r.root; got.push(...(r.effects || [])); }
        }
      }
      if (failed) { fail(failed); continue; }
      book = work;
      outcome.taken.push(entry.key);
      // A key taken in part: what the owner left is still a loss to show.
      const left = row.fields.filter((f) => !(t.fields || []).includes(f.path)).map((f) => f.path);
      if (left.length || (row.status && t.status !== true) || (row.payment && !t.payment)) {
        losses.push({ key: entry.key, collection: entry.collection, id: entry.id, reason: 'partly_taken',
          fields: left, phone: deepCopy(entry.phone), deleted: false, title: row.title });
      }
      for (const e of hostEffects(got, o)) effects.push(Object.assign({ key: entry.key }, e));
    }
    return { root: book, outcome, losses, effects };
  }

  /**
   * What Apply WOULD do with these ticks: `importApply` itself, on the book
   * as it is, with its book thrown away. The sheet asks this as the owner
   * ticks, so a row that would fail (`over_balance`, a locked customer, a
   * refused move) says so before Apply, and the two can never differ. It
   * consumes nothing: no invoice number is given, because the numbered book
   * is the one thrown away.
   */
  function importPreview(root, request, ticks, opts) {
    const r = importApply(root, request, ticks, opts);
    return { outcome: r.outcome, losses: r.losses, effects: r.effects };
  }

  /* ── THE DECIDED STUB, RESTORES, PRUNING ─────────────────────────────── */

  /**
   * What the decision set in the book: each taken key's rev (null for a
   * removal). Taken on the book AS WRITTEN, after the host's write has
   * stamped its revs, so a restored copy from before the decision is older.
   */
  function bookStampOf(root, outcome) {
    const revs = {};
    for (const key of (outcome && outcome.taken) || []) {
      const at = key.indexOf(':');
      const found = findRow(root, key.slice(0, at), key.slice(at + 1));
      revs[key] = found ? revOf(found.record) : null;
    }
    return { bookId: (root && root.settings && root.settings.bookId) || null, revs };
  }

  /**
   * The book still holds what was taken: every taken record is there at its
   * stamped rev or later, and every taken removal is still gone. A restored
   * book that lost the decision fails this, and the request reopens.
   */
  function stampSurvives(root, stamp) {
    if (!stamp || !stamp.revs) return true;
    for (const [key, rev] of Object.entries(stamp.revs)) {
      const at = key.indexOf(':');
      const found = findRow(root, key.slice(0, at), key.slice(at + 1));
      if (rev === null) { if (found) return false; continue; }
      if (!found || revOf(found.record) < rev) return false;
    }
    return true;
  }

  /** The decided stub: what a phone needs to clear, kept a year after the full request goes. */
  function importStub(request, outcome, bookStamp, now) {
    return {
      requestId: (request && request.requestId) || null,
      status: 'decided',
      decidedAt: new Date(now).toISOString(),
      taken: ((outcome && outcome.taken) || []).slice(),
      declined: ((outcome && outcome.declined) || []).slice(),
      stale: ((outcome && outcome.stale) || []).slice(),
      couldNotApply: ((outcome && outcome.couldNotApply) || []).slice(),
      stamp: bookStamp || null,
    };
  }

  /**
   * One pass over the sidecar's entries: `{ request, stub, stampOkSince }`.
   *
   * - A decided entry whose stamp no longer holds REOPENS (`status: 'waiting'`),
   *   with the full request when it is still kept, else keys only.
   * - The full request goes once decided AND its stamp has held for 90 days.
   * - The stub goes 365 days after the decision.
   */
  function importPrune(entries, root, now) {
    const out = [];
    const reopened = [];
    for (const e0 of entries || []) {
      if (!e0) continue;
      const e = Object.assign({}, e0);
      const stub = e.stub;
      if (!stub || stub.status !== 'decided') { out.push(e); continue; }
      const decided = msOf(stub.decidedAt);
      if (decided !== null && now - decided >= KEEP_STUB_DAYS * MS_DAY) continue;
      if (!stampSurvives(root, stub.stamp)) {
        const keysOnly = !e.request;
        reopened.push({ requestId: stub.requestId, keysOnly });
        out.push({ request: e.request || null, stub: Object.assign({}, stub, { status: 'waiting', reopened: true, keysOnly }), stampOkSince: null });
        continue;
      }
      if (e.stampOkSince == null) e.stampOkSince = now;
      if (e.request && now - e.stampOkSince >= KEEP_REQUEST_DAYS * MS_DAY) e.request = null;
      out.push(e);
    }
    return { entries: out, reopened };
  }

  /** The answer to `GET …/import-request/<id>` for a stub whose request is gone: 410 with the key lists. */
  function prunedAnswer(stub) {
    return { status: 410, body: { status: 'decided', pruned: true, taken: stub.taken, declined: stub.declined,
      stale: stub.stale, couldNotApply: stub.couldNotApply, decidedAt: stub.decidedAt } };
  }

  /**
   * The requests' split: keys in UTF-16 order, at most 2,000 records and
   * 4 MB a request, so a resend rebuilds the same requests.
   */
  /** UTF-8 bytes, counted by hand: JavaScriptCore has no Buffer, and the phone counts the same way. */
  function utf8Length(s) {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }

  function splitKeys(entries, maxRecords, maxBytes) {
    const cap = maxRecords || 2000;
    const bytes = maxBytes || 4 * 1024 * 1024;
    const sorted = (entries || []).slice().sort((a, b) => utf16(a.key, b.key));
    const out = [];
    let cur = [];
    let size = 0;
    for (const e of sorted) {
      const s = utf8Length(JSON.stringify(e));
      if (cur.length && (cur.length >= cap || size + s > bytes)) { out.push(cur); cur = []; size = 0; }
      cur.push(e); size += s;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  const api = {
    PHONE_WRITABLE, NEVER_OFFERED, PHONE_MONEY_FIELDS, EDIT_RULE_FIELDS, REPRICE_FIELDS, STOCK_FIELDS,
    CUSTOMER_MESSAGES, WEBHOOKS, KEEP_REQUEST_DAYS, KEEP_STUB_DAYS,
    keyOf, stripBidi, importPlan, importApply, importPreview, hostEffects,
    bookStampOf, stampSurvives, importStub, importPrune, prunedAnswer, splitKeys,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytImportOnce = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
