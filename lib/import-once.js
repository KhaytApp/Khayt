'use strict';
/**
 * "Import once": a phone's refused edits, decided by the owner, once.
 *
 * Before the H1 fix, manager and operator phones wrote whole records into the
 * book. Some still hold those edits in their outbox, and the Mac refuses them
 * (403) on every send. Nothing may be dropped: the phone hands them over in
 * one request, and the owner decides on the Mac. The design is
 * ~/Khayt-proposals/import-once-design.md, revision 4, approved Dec 5, and its
 * money review (review-3038-import-once-rules.md).
 *
 * PURE. No clock, no I/O, no outward sends: `importApply` RETURNS the effects
 * a host may perform after its write commits. Every change goes through the
 * rule the route would run — nothing is copied onto a record by this file
 * except the plain fields its allowlist names:
 *   a job's fields        lib/order-edit.js applyJobEdit (refuses a bill
 *                         below what was paid, and a job whose invoice has
 *                         left the shop; recomputes the money)
 *   a job's machine/stage lib/lan-rest.js orderPatch (the gate, the invoice
 *                         number a quote earns; the host deducts)
 *   a payment             lib/lan-rest.js orderPayment — ADDED to the live total
 *   a new job             lib/lan-rest.js orderImport — at a pre-production
 *                         stage; its real stage is then an ordinary move
 *   a new spool           lib/lan-rest.js inventoryCreate
 *   a waiting-list entry  lib/lan-rest.js waitingListPatch
 *   a removal             lib/record-delete.js (jobs, customers)
 *
 * ALLOWLISTS, never denylists. A field not named for its collection is shown
 * to the owner and not taken ("make this change on the Mac"). Stock is shown
 * for information only: the move is the only deduction. A masked secret is
 * never written. Expenses wait for the filed-period rules in Swift (Dev Hub,
 * Dec 5): until then every expense row is shown and not taken.
 *
 * The Mac runs the orchestration in Swift (KhaytCore ImportOnce.swift), held
 * to test/fixtures/import-once-vectors.json, which scripts/import-once-vectors.js
 * writes from this file. The desktop runs this file whole.
 */
(function (global) {
  const req = (name, path) => global[name] || (typeof require === 'function' ? require(path) : null);
  const OrderEdit = () => { try { return req('KhaytOrderEdit', './order-edit.js'); } catch (_) { return null; } };
  const LanRest = () => { try { return req('KhaytLanRest', './lan-rest.js'); } catch (_) { return null; } };
  const RecordDelete = () => { try { return req('KhaytRecordDelete', './record-delete.js'); } catch (_) { return null; } };

  /** What a phone may write at all: the Mac's `LanServer.phoneWritable`. */
  const PHONE_WRITABLE = Object.freeze(['printLog', 'inventory', 'waitingList', 'expenses', 'wasteLog', 'clients',
    'suppliers', 'machMaintTasks', 'machMaintLog', 'waitingListHistory', 'consumables', 'purchaseOrders']);

  /**
   * THE FIELDS AN IMPORT MAY TAKE, per collection. A job's are exactly what
   * `applyJobEdit` understands, plus its machine (`orderPatch`); a spool's are
   * the LAN route's (`LAN_SPOOL_FIELDS`) without its stock; a waiting-list
   * entry's are `waitingListPatch`'s. Anything else is shown and not taken.
   */
  const IMPORTABLE = Object.freeze({
    printLog: Object.freeze(['clientId', 'project', 'price', 'discountPct', 'shippingCost', 'extraLines', 'dueDate',
      'priorityLevel', 'notes', 'tags', 'internalNotes', 'invoiceNotes', 'courierName', 'trackingNumber',
      'deliveryAddress', 'operatorId', 'nonBusiness', 'customData', 'machineId']),
    clients: Object.freeze(['name', 'phone', 'email', 'address', 'city', 'company', 'notes', 'tags', 'whatsapp']),
    inventory: Object.freeze(['material', 'brand', 'color', 'colour', 'cost', 'vendor', 'notes', 'materialType', 'lot',
      'filament', 'reorderPoint', 'colourVariant', 'sku', 'printTemp', 'bedTemp', 'barcode']),
    waitingList: Object.freeze(['status', 'reminderDate']),
    suppliers: Object.freeze(['name', 'phone', 'email', 'website', 'notes', 'category', 'leadDays']),
    consumables: Object.freeze(['name', 'unit', 'notes', 'reorderLevel', 'supplier', 'cost']),
  });

  /** The collections whose new records an import may create, and how. */
  const CREATABLE = Object.freeze(['printLog', 'clients', 'inventory', 'waitingList', 'suppliers', 'consumables']);

  /**
   * WHAT A NEW RECORD CARRIES, per collection — wider than what an edit may
   * change, because a new record has nothing on this Mac to keep. A job's are
   * what `orderImport` takes (its stage comes after, as a move; what was paid,
   * as a payment); a spool's are `inventoryCreate`'s. Anything else the phone's
   * copy held is named in a `partly_taken` loss, never dropped in silence.
   */
  const CREATE = Object.freeze({
    printLog: Object.freeze(['project', 'clientId', 'machineId', 'notes', 'price', 'discountPct', 'shippingCost', 'parts',
      'internalNotes', 'invoiceNotes', 'deliveryAddress', 'material', 'tags', 'customData', 'priorityLevel', 'dueDate',
      'currency', 'fxRate']),
    clients: Object.freeze(['name', 'nameEn', 'nameAr', 'phone', 'email', 'whatsapp', 'address', 'city', 'country',
      'company', 'vatNumber', 'crNumber', 'currency', 'notes', 'tags', 'source']),
    inventory: Object.freeze(['material', 'brand', 'color', 'colour', 'cost', 'vendor', 'notes', 'materialType', 'lot',
      'filament', 'reorderPoint', 'colourVariant', 'sku', 'printTemp', 'bedTemp', 'barcode',
      'weight', 'weightRemaining', 'weightTotal', 'spoolWeight', 'remaining']),
    waitingList: Object.freeze(['project', 'name', 'clientName', 'clientId', 'phone', 'email', 'description', 'notes',
      'priority', 'estimatedValue', 'reminderDate', 'status', 'addedAt', 'source', 'material']),
    suppliers: Object.freeze(['name', 'vat', 'vatNumber', 'phone', 'email', 'website', 'address', 'contactName', 'notes',
      'category', 'leadDays']),
    consumables: Object.freeze(['name', 'unit', 'notes', 'category', 'supplier', 'cost', 'stock', 'minStock',
      'reorderLevel', 'usagePerHour', 'isPackaging']),
  });

  /** A job's own fields, and the money received, that a new job's loss does not name: they come another way. */
  const CREATE_ELSEWHERE = Object.freeze(['id', 'rev', 'updatedAt', 'createdAt', 'status', 'machine', 'client', 'priority',
    'paidAmount', 'paymentStatus', 'paidAt', 'paymentAudit']);

  /**
   * The type each plain field must have. A value of another type is shown and
   * not taken (`bad_type`); text is anything else. A job's fields are typed by
   * `applyJobEdit`; a waiting-list entry's by `waitingListPatch`.
   */
  const TYPES = Object.freeze({
    inventory: Object.freeze({ cost: 'number', reorderPoint: 'number', printTemp: 'number', bedTemp: 'number',
      weight: 'number', weightRemaining: 'number', weightTotal: 'number', spoolWeight: 'number', remaining: 'number',
      barcode: 'barcode' }),
    consumables: Object.freeze({ cost: 'number', stock: 'number', minStock: 'number', reorderLevel: 'number',
      usagePerHour: 'number', isPackaging: 'bool' }),
    suppliers: Object.freeze({ leadDays: 'number' }),
    clients: Object.freeze({ tags: 'tags' }),
    waitingList: Object.freeze({ estimatedValue: 'number' }),
  });

  /** The stages a move may take a job to (`lib/lan-rest.js ORDER_STATUSES`). */
  const MOVABLE = Object.freeze(['pending', 'printing', 'post', 'qc', 'completed', 'on_hold']);
  /** The collections whose records an import may remove. */
  const REMOVABLE = Object.freeze(['printLog', 'clients', 'waitingList', 'suppliers', 'consumables']);

  /** Marked on the sheet as money, unticked by default. */
  const PHONE_MONEY_FIELDS = Object.freeze({
    printLog: Object.freeze(['price', 'discountPct', 'shippingCost', 'extraLines', 'nonBusiness']),
    inventory: Object.freeze(['cost']),
    consumables: Object.freeze(['cost']),
  });

  /** Stock, shown for information only: `weight` is what a spool holds (order-deduction.js). */
  const STOCK_FIELDS = Object.freeze({
    inventory: Object.freeze(['weight', 'weightRemaining', 'weightTotal', 'remaining', 'spoolWeight', 'usageHistory',
      'used', 'usedWeight']),
    consumables: Object.freeze(['stock', 'qty', 'quantity', 'usageHistory']),
  });

  /** Never shown as a field: the record's own bookkeeping, and the money received (offered as a payment). */
  const NEVER_SHOWN = Object.freeze(['id', 'rev', 'updatedAt', 'createdAt', 'paidAmount', 'paymentStatus', 'paidAt',
    'paymentAudit', 'paymentLog', 'editHistory', 'statusHistory', 'invoiceNum', 'invoiceNumber', 'invoiceTaxHeld', 'invoiceQr']);
  /**
   * A job's fields shown another way: its stage is the status tick (a move),
   * and the names that follow an id (`machine`, `client`) and the boolean that
   * follows `priorityLevel` move with them.
   */
  const JOB_SHOWN_ELSEWHERE = Object.freeze(['status', 'machine', 'priority', 'client']);

  /** A masked secret, as /api/store sends one: never written into the book. */
  const MASK = '__KHAYT_MASKED__';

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
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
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
  const DAY = /^\d{4}-\d{2}-\d{2}$/;

  /** The key a request, a decision and a loss name a record by. */
  const keyOf = (collection, id) => `${collection}:${id}`;

  /** Bidi controls (U+202A–202E, U+2066–2069) out of anything a phone named. */
  function stripBidi(s) {
    return String(s == null ? '' : s).replace(/[‪-‮⁦-⁩]/g, '');
  }

  /** At most `max` UTF-16 units, never cutting a surrogate pair in half. */
  function cut(s, max) {
    if (s.length <= max) return s;
    const code = s.charCodeAt(max - 1);
    return s.slice(0, code >= 0xD800 && code <= 0xDBFF ? max - 1 : max);
  }

  /**
   * A plain field's value as it may be written, or `undefined` when it has the
   * wrong type. `null` clears a field on an edit. Text is at most 2,000 units.
   */
  function typed(collection, path, v) {
    if (v === null) return null;
    const t = (TYPES[collection] || {})[path] || 'text';
    if (t === 'number') return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
    if (t === 'bool') return typeof v === 'boolean' ? v : undefined;
    if (t === 'barcode') return typeof v === 'string' && /^\d{8,14}$/.test(v.trim()) ? v.trim() : undefined;
    if (t === 'tags') {
      if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) return undefined;
      return [...new Set(v.map((x) => x.trim()).filter(Boolean))].sort();
    }
    return typeof v === 'string' ? cut(v.trim(), 2000) : undefined;
  }

  /** Whether a value holds a masked secret anywhere inside it. */
  function masked(v) {
    if (typeof v === 'string') return v.indexOf(MASK) !== -1;
    if (Array.isArray(v)) return v.some(masked);
    if (v && typeof v === 'object') return Object.keys(v).some((k) => masked(v[k]));
    return false;
  }

  function findRow(root, collection, id) {
    const rows = list(root, collection);
    const i = rows.findIndex((r) => r && r.id === id);
    return i === -1 ? null : { i, record: rows[i] };
  }

  /** The Mac's title for a record, else the phone's name for it (the record is gone). */
  function titleOf(record, phoneName) {
    const r = record || {};
    const t = r.project || r.name || r.title || r.description || r.vendor || r.label || r.jobNumber || '';
    return cut(stripBidi(t || phoneName || ''), 200);
  }

  /** The request, made whole: one entry per key, deltas and tombstones together, in UTF-16 key order. */
  // A phone-supplied id is held to the store's safe-id rule before it is wired into anything
  // (lib/store-validate.js isSafeRecordId, markup hardening PR A item 4): an entry whose id fails is
  // left out of the request, as one with no id is.
  const StoreValidate = global.KhaytStoreValidate
    || (typeof require === 'function' ? (() => { try { return require('./store-validate.js'); } catch (e) { return null; } })() : null);
  const safeId = (id) => typeof id === 'string' && (!StoreValidate || !StoreValidate.isSafeRecordId || StoreValidate.isSafeRecordId(id));

  function entriesOf(request) {
    const out = new Map();
    const names = (request && request.names) || {};
    for (const d of (request && Array.isArray(request.deltas) ? request.deltas : [])) {
      if (!d || typeof d.collection !== 'string' || !d.record || !safeId(d.record.id)) continue;
      const key = keyOf(d.collection, d.record.id);
      out.set(key, { key, collection: d.collection, id: d.record.id, phone: d.record, baseRev: d.baseRev, deleted: false, name: names[key] });
    }
    for (const t of (request && Array.isArray(request.tombstones) ? request.tombstones : [])) {
      if (!t || typeof t.collection !== 'string' || !safeId(t.id)) continue;
      const key = keyOf(t.collection, t.id);
      out.set(key, { key, collection: t.collection, id: t.id, phone: null, baseRev: t.baseRev, deleted: true, name: names[key] });
    }
    return [...out.values()].sort((a, b) => utf16(a.key, b.key));
  }

  const numberOrNull = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null; };

  /** The phone's copy is older than the Mac's (it says so itself): a badge on the sheet, never a refusal. */
  function staleOf(entry, mac) {
    if (!mac) return false;
    const base = numberOrNull(entry.baseRev);
    return base !== null && base !== revOf(mac);
  }

  const inList = (table, collection, path) => (table[collection] || []).indexOf(path) !== -1;
  /** The collections whose fields this file writes itself (every other goes through a route's rule). */
  const PLAIN = Object.freeze(['clients', 'inventory', 'suppliers', 'consumables']);

  /** The fields that differ between the Mac's record now and the phone's copy. */
  function fieldsOf(entry, mac) {
    if (!entry.phone || !mac) return { fields: [], stock: [] };
    const keys = new Set([...Object.keys(entry.phone), ...Object.keys(mac)]);
    const fields = [];
    const stock = [];
    for (const path of [...keys].sort(utf16)) {
      if (NEVER_SHOWN.indexOf(path) !== -1 || path.charAt(0) === '_') continue;
      if (entry.collection === 'printLog' && JOB_SHOWN_ELSEWHERE.indexOf(path) !== -1) continue;
      if (!has(entry.phone, path)) continue;   // a field the phone does not hold is not a removal it asked for
      if (same(entry.phone[path], mac[path])) continue;
      if (inList(STOCK_FIELDS, entry.collection, path)) {
        stock.push({ path, mac: mac[path] === undefined ? null : deepCopy(mac[path]), phone: deepCopy(entry.phone[path]) });
        continue;
      }
      const hidden = masked(entry.phone[path]);
      let block = hidden ? 'masked' : (inList(IMPORTABLE, entry.collection, path) ? null : 'not_importable');
      if (!block && PLAIN.indexOf(entry.collection) !== -1 && typed(entry.collection, path, entry.phone[path]) === undefined) block = 'bad_type';
      fields.push({
        path,
        mac: mac[path] === undefined ? null : deepCopy(mac[path]),
        phone: hidden ? null : deepCopy(entry.phone[path]),
        money: inList(PHONE_MONEY_FIELDS, entry.collection, path),
        takeable: !block,
        block,
      });
    }
    return { fields, stock };
  }

  /** What the phone has received on a job that this Mac has not: offered as ONE payment the owner types. */
  function paymentOffer(entry, mac) {
    if (entry.collection !== 'printLog' || !entry.phone) return null;
    const phonePaid = cents(Math.max(0, Number(entry.phone.paidAmount) || 0));
    const macPaid = mac ? cents(Math.max(0, Number(mac.paidAmount) || 0)) : 0;
    if (!(phonePaid > macPaid)) return null;
    const macIds = new Set((mac && Array.isArray(mac.paymentAudit) ? mac.paymentAudit : [])
      .map((p) => (isObj(p) && typeof p.id === 'string' ? p.id : null)).filter(Boolean));
    const entries = (Array.isArray(entry.phone.paymentAudit) ? entry.phone.paymentAudit : [])
      .filter((p) => isObj(p) && !(typeof p.id === 'string' && p.id && macIds.has(p.id)))
      .map((p) => ({ id: typeof p.id === 'string' && p.id ? p.id : null, at: typeof p.at === 'string' && p.at ? p.at : null,
        added: typeof p.added === 'number' && Number.isFinite(p.added) && p.added !== 0 ? p.added : null,
        method: typeof p.method === 'string' && p.method ? p.method : null }));
    const day = (typeof entry.phone.paidAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(entry.phone.paidAt))
      ? entry.phone.paidAt.slice(0, 10) : null;
    return { phonePaid, macPaid, suggested: cents(phonePaid - macPaid), day, entries,
      method: typeof entry.phone.paymentMethod === 'string' && entry.phone.paymentMethod ? entry.phone.paymentMethod : null };
  }

  /** A removal the book can't take: the routes' own refusals (record-delete.js). */
  function deleteBlock(root, entry, mac) {
    if (!mac) return null;
    if (REMOVABLE.indexOf(entry.collection) === -1) return 'make_on_mac';
    const RD = RecordDelete();
    if (entry.collection === 'printLog') {
      if (!RD) return 'rules_not_loaded';
      const v = RD.canDeleteOrder(mac);
      return v.ok ? null : v.reason;
    }
    if (entry.collection === 'clients') {
      if (!RD) return 'rules_not_loaded';
      const v = RD.canDeleteClient(mac, { orders: list(root, 'printLog'), giftCards: list(root, 'giftCards') });
      return v.ok ? null : v.reason;
    }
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
    } else if (entry.collection === 'suppliers') {
      const name = norm(p.name);
      hit = rows.find((r) => name && norm(r.name) === name);
    }
    return hit ? hit.id : null;
  }

  /** A new record carries money: unticked by default (the sheet's rule). */
  function newHasMoney(entry) {
    const p = entry.phone || {};
    if (entry.collection === 'printLog') return Number(p.price) > 0 || Number(p.paidAmount) > 0;
    return false;
  }

  /** The stage a new job is created at: a quote stays a quote, anything else is `pending`. */
  const createdStage = (phone) => (phone && phone.status === 'quote' ? 'quote' : 'pending');

  /** One row of the plan, for one key. */
  function planRow(root, entry, opts) {
    const found = findRow(root, entry.collection, entry.id);
    const mac = found ? found.record : null;
    const row = {
      key: entry.key,
      collection: entry.collection,
      id: entry.id,
      kind: entry.deleted ? 'delete' : (mac ? 'edit' : 'new'),
      title: titleOf(mac || entry.phone, entry.name),
      macRev: mac ? revOf(mac) : null,
      macUpdatedAt: (mac && typeof mac.updatedAt === 'string' && mac.updatedAt) || null,
      phoneUpdatedAt: (entry.phone && typeof entry.phone.updatedAt === 'string' && entry.phone.updatedAt) || null,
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
    if (entry.collection === 'expenses') { row.untakeable = 'expense_on_mac'; return row; }
    if (entry.deleted) {
      if (!mac) { row.untakeable = 'already_gone'; return row; }
      row.untakeable = deleteBlock(root, entry, mac);
      return row;
    }
    const noPayment = !!(opts && opts.noPayments);
    if (!mac) {
      if (CREATABLE.indexOf(entry.collection) === -1) { row.untakeable = 'make_on_mac'; return row; }
      if (masked(entry.phone)) { row.untakeable = 'masked'; return row; }
      row.maybeDuplicateOf = maybeDuplicateOf(root, entry);
      row.defaultTick = !row.maybeDuplicateOf && !newHasMoney(entry);
      if (entry.collection === 'printLog') {
        const at = createdStage(entry.phone);
        if (typeof entry.phone.status === 'string' && entry.phone.status !== at) row.status = { mac: at, phone: entry.phone.status };
        row.payment = noPayment ? null : paymentOffer(entry, null);
      }
      return row;
    }
    if (!IMPORTABLE[entry.collection]) row.untakeable = 'make_on_mac';
    const f = fieldsOf(entry, mac);
    row.fields = f.fields;
    row.stock = f.stock;
    if (entry.collection === 'printLog' && typeof entry.phone.status === 'string' && entry.phone.status !== mac.status) {
      row.status = { mac: typeof mac.status === 'string' && mac.status ? mac.status : null, phone: entry.phone.status };
    }
    if (!noPayment) row.payment = paymentOffer(entry, mac);
    return row;
  }

  /* ── THE STEPS: the routes' own rules ────────────────────────────────────
   *
   * Each takes the book and returns `{ ok, root, effects, code }`. The
   * defaults run in Node and the desktop; the Mac's Swift orchestration
   * passes the same calls through its own write path.
   */
  function defaultSteps() {
    return {
      /** A job's fields, by `applyJobEdit`: all or nothing, and never a bill below what was paid. */
      jobEdit(root, id, next, ctx) {
        const E = OrderEdit();
        if (!E || typeof E.applyJobEdit !== 'function') return { ok: false, code: 'rules_not_loaded' };
        const rows = list(root, 'printLog').slice();
        const i = rows.findIndex((r) => r && r.id === id);
        if (i === -1) return { ok: false, code: 'gone' };
        const rec = deepCopy(rows[i]);
        const r = E.applyJobEdit(rec, next, { clients: list(root, 'clients'), settings: (root && root.settings) || {},
          now: ctx.now, id: ctx.editId, priceId: ctx.editId, ids: [] });
        if (!r.ok) return { ok: false, code: r.reason || 'refused' };
        if (!r.changed) return { ok: true, root, changed: false, effects: [] };
        rows[i] = rec;
        return { ok: true, root: Object.assign({}, root, { printLog: rows }), changed: true, effects: [] };
      },
      /** `lib/lan-rest.js` by name. */
      rest(op, root, args) {
        const R = LanRest();
        if (!R) return { ok: false, code: 'rules_not_loaded' };
        const r = R[op](root, ...args);
        if (r.status !== 200 && r.status !== 201) return { ok: false, code: (r.body && r.body.code) || `${op}_refused` };
        return { ok: true, root: r.store || root, body: r.body, effects: (r.emit && r.emit.payload && r.emit.payload.effects) || [] };
      },
      /** A removal by record-delete: the job or customer leaves, what pointed at it is unlinked. */
      remove(root, collection, id) {
        const RD = RecordDelete();
        if (!RD) return { ok: false, code: 'rules_not_loaded' };
        const book = deepCopy(root);
        const r = collection === 'printLog' ? RD.deleteOrders(book, [id]) : RD.deleteClients(book, [id]);
        if (r.skipped.length) return { ok: false, code: r.skipped[0].reason || 'refused' };
        return { ok: true, root: Object.assign({}, root, r.book) };
      },
    };
  }

  /**
   * The plan: what the sheet shows. Every row's options; `importPreview` says
   * what Apply would do with a set of ticks.
   */
  function importPlan(root, request) {
    const o = { noPayments: !!(request && request.reopened) };
    const rows = entriesOf(request).map((e) => planRow(root, e, o));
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

  /** A new plain record's fields: its create allowlist, typed, never a mask. */
  function createdFields(collection, phone) {
    const out = {};
    for (const p of CREATE[collection] || []) {
      if (!has(phone, p) || phone[p] === null || masked(phone[p])) continue;
      const v = typed(collection, p, phone[p]);
      if (v !== undefined) out[p] = v;
    }
    return out;
  }

  /** What the phone's copy of a NEW record held that the created record did not take. */
  function notCarried(collection, phone, created) {
    const out = [];
    for (const k of Object.keys(phone || {}).sort(utf16)) {
      if (k.charAt(0) === '_' || CREATE_ELSEWHERE.indexOf(k) !== -1) continue;
      if (collection === 'printLog' ? CREATE.printLog.indexOf(k) === -1 : !has(created, k)) out.push(k);
    }
    return out;
  }

  /**
   * Apply the owner's ticks in ONE pass over the book.
   *
   * `ticks[key]`: `{ planRev, fields: [path], status: true, payment: { amount, day, method }, create: true, remove: true }`.
   * `planRev` is REQUIRED for a record the book holds: the rev the sheet was
   * built on. Within a key: create or fields, then status, then payment. A step
   * that fails marks the key `couldNotApply`, and what the key already changed
   * is put back, so a key is taken whole or not at all. A key whose ticks
   * change nothing is `couldNotApply` (`nothing_to_take`), never `taken`.
   *
   * `opts`: `{ now, today, device (the phone), hostDevice, approvedBy, notifyApps, steps }`.
   * Returns `{ root, outcome: { taken, declined, stale, couldNotApply }, losses, effects }`.
   * Every key of the request is in exactly one list of `outcome`.
   */
  function importApply(root, request, ticks, opts) {
    const o = opts || {};
    const steps = Object.assign(defaultSteps(), o.steps || {});
    const ctx = { now: typeof o.now === 'number' ? o.now : 0, today: o.today || null, device: o.device || null };
    const T = ticks || {};
    const planOpts = { noPayments: !!(request && request.reopened) };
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
      const row = planRow(book, entry, planOpts);
      const t = isObj(T[entry.key]) ? T[entry.key] : null;
      const tickedFields = t && Array.isArray(t.fields) ? t.fields.filter((p) => typeof p === 'string') : [];
      const asked = !!t && (tickedFields.length > 0 || t.status === true || isObj(t.payment) || t.create === true || t.remove === true);
      if (!asked) {
        (row.stale ? outcome.stale : outcome.declined).push(entry.key);
        lose(entry, row, row.stale ? 'stale' : 'declined');
        continue;
      }
      const fail = (code) => { outcome.couldNotApply.push(entry.key); lose(entry, row, code); };
      if (row.untakeable) { fail(row.untakeable); continue; }
      // The rev the sheet was built on, for every record the book holds:
      // a record that moved while the sheet was open is never forced.
      if (row.macRev !== null) {
        if (t.planRev === undefined || t.planRev === null) { fail('plan_required'); continue; }
        if (Number(t.planRev) !== row.macRev) { fail('changed_since_shown'); continue; }
      }
      n += 1;
      const stepCtx = Object.assign({}, ctx, { editId: `imp-${(request && request.requestId) || ''}-${n}` });
      let work = book;
      const got = [];
      let failed = null;
      let did = 0;
      let created = null;
      // A step that throws (a malformed record the rule cannot read) fails ITS
      // key, never the whole Apply: every other key still has its answer.
      const guard = (fn) => { try { return fn(); } catch (_) { return { ok: false, code: 'step_failed' }; } };
      const run = (r) => {
        if (!r || !r.ok) { failed = (r && r.code) || 'refused'; return false; }
        work = r.root || work;
        got.push(...(r.effects || []));
        return true;
      };

      if (row.kind === 'delete') {
        if (t.remove !== true) failed = 'nothing_to_take';
        else if (entry.collection === 'printLog' || entry.collection === 'clients') { if (run(guard(() => steps.remove(work, entry.collection, entry.id)))) did += 1; }
        else { work = Object.assign({}, work, { [entry.collection]: list(work, entry.collection).filter((r) => !(r && r.id === entry.id)) }); did += 1; }
      } else if (row.kind === 'new') {
        if (t.create !== true) failed = 'nothing_to_take';
        else if (entry.collection === 'printLog') {
          if (run(guard(() => steps.rest('orderImport', work, [entry.phone, { nowMs: ctx.now }])))) did += 1;
        } else if (entry.collection === 'inventory') {
          // What the spool HOLDS and what it held when full: a part-used spool
          // is created part-used (inventoryCreate reads weightRemaining first).
          const body = createdFields('inventory', entry.phone);
          for (const k of ['weight', 'weightRemaining', 'weightTotal', 'spoolWeight', 'remaining']) delete body[k];
          const num = (k) => typed('inventory', k, entry.phone[k]);
          const left = [num('weightRemaining'), num('remaining'), num('weight')].find((v) => typeof v === 'number');
          const full = [num('weightTotal'), num('spoolWeight'), num('weight')].find((v) => typeof v === 'number');
          if (typeof full === 'number') body.weightTotal = full;
          if (typeof left === 'number') body.weightRemaining = left;
          if (run(guard(() => steps.rest('inventoryCreate', work, [body, { nowMs: ctx.now, today: ctx.today, id: entry.id }])))) {
            did += 1;
            created = Object.assign({}, body, { weight: left, remaining: left, spoolWeight: full });
          }
        } else {
          const rec = Object.assign({ id: entry.id }, createdFields(entry.collection, entry.phone));
          work = Object.assign({}, work, { [entry.collection]: [...list(work, entry.collection), rec] });
          did += 1;
          created = rec;
        }
      } else {
        // Ticked fields the row offers, and nothing else.
        const next = {};
        for (const path of tickedFields) {
          const f = row.fields.find((x) => x.path === path);
          if (!f) continue;   // nothing differs any more, or never offered: nothing to take
          if (!f.takeable) { failed = f.block; break; }
          next[path] = deepCopy(entry.phone[path]);
        }
        if (!failed && Object.keys(next).length) {
          if (entry.collection === 'printLog') {
            const machine = has(next, 'machineId') ? next.machineId : undefined;
            delete next.machineId;
            if (Object.keys(next).length) {
              const r = guard(() => steps.jobEdit(work, entry.id, next, stepCtx));
              if (run(r) && r.changed !== false) did += 1;
            }
            if (!failed && machine !== undefined) {
              if (run(guard(() => steps.rest('orderPatch', work, [entry.id, { machineId: machine }, { nowMs: ctx.now }])))) did += 1;
            }
          } else if (entry.collection === 'waitingList') {
            const cur = findRow(work, 'waitingList', entry.id);
            const body = { status: has(next, 'status') ? next.status : (cur && cur.record.status) };
            if (has(next, 'reminderDate')) body.reminderDate = next.reminderDate;
            if (run(guard(() => steps.rest('waitingListPatch', work, [entry.id, body, { nowMs: ctx.now }])))) did += 1;
          } else {
            const rows = list(work, entry.collection).slice();
            const at = rows.findIndex((r) => r && r.id === entry.id);
            const rec = Object.assign({}, rows[at]);
            for (const [k, v] of Object.entries(next)) {
              const value = typed(entry.collection, k, v);
              if (value === null) delete rec[k]; else rec[k] = value;
            }
            rows[at] = rec;
            work = Object.assign({}, work, { [entry.collection]: rows });
            did += 1;
          }
        }
      }
      if (!failed && t.status === true && row.status) {
        if (MOVABLE.indexOf(row.status.phone) === -1) failed = 'status_not_movable';
        else if (run(guard(() => steps.rest('orderPatch', work, [entry.id, { status: row.status.phone }, { nowMs: ctx.now, today: ctx.today }])))) did += 1;
      }
      if (!failed && isObj(t.payment)) {
        const amount = Number(t.payment.amount);
        const day = typeof t.payment.day === 'string' && DAY.test(t.payment.day) ? t.payment.day : null;
        // The offer is re-read on the book as it is now: a payment the Mac has
        // since recorded is not offered again, and never more than the phone holds.
        const live = planRow(work, entry, planOpts).payment || (row.kind === 'new' ? row.payment : null);
        if (entry.collection !== 'printLog' || !Number.isFinite(amount) || !(cents(amount) > 0) || !day) failed = 'payment_not_confirmed';
        else if (!live || cents(amount) > cents(live.suggested) + 0.005) failed = 'payment_changed';
        else {
          const before = findRow(work, 'printLog', entry.id);
          const kept = before && typeof before.record.paidAt === 'string' ? before.record.paidAt : null;
          const r = guard(() => steps.rest('orderPayment', work, [entry.id, { amount: cents(amount), method: t.payment.method || null },
            { nowMs: ctx.now, today: day, rand: String(n), actor: { device: o.hostDevice || null, role: 'owner' } }]));
          if (run(r)) {
            did += 1;
            work = stampPayment(work, entry.id, { kept, day, phoneDevice: ctx.device, approvedBy: o.approvedBy || null });
          }
        }
      }
      if (!failed && did === 0) failed = 'nothing_to_take';
      if (failed) { fail(failed); continue; }
      book = work;
      outcome.taken.push(entry.key);
      // A key taken in part: what the owner left is still a loss to show.
      const left = row.kind === 'new'
        ? notCarried(entry.collection, entry.phone, created || {})
        : row.fields.filter((f) => tickedFields.indexOf(f.path) === -1).map((f) => f.path);
      // The stage and the payment, when they were offered and not taken, are named too.
      if (row.status && t.status !== true) left.push('status');
      if (row.payment && !isObj(t.payment)) left.push('payment');
      if (left.length) {
        losses.push({ key: entry.key, collection: entry.collection, id: entry.id, reason: 'partly_taken',
          fields: left, phone: deepCopy(entry.phone), deleted: false, title: row.title });
      }
      for (const e of hostEffects(got, o)) effects.push(Object.assign({ key: entry.key }, e));
    }
    return { root: book, outcome, losses, effects };
  }

  /**
   * After an imported payment: the job's `paidAt` never moves BACKWARDS (a
   * later day already recorded stays), and the audit line says it was an
   * import, the day the owner confirmed, the phone it came from and who
   * approved it — not the phone as the owner.
   */
  function stampPayment(root, id, s) {
    const rows = list(root, 'printLog').slice();
    const i = rows.findIndex((r) => r && r.id === id);
    if (i === -1) return root;
    const rec = Object.assign({}, rows[i]);
    if (s.kept && typeof rec.paidAt === 'string' && s.kept.slice(0, 10) > rec.paidAt.slice(0, 10)) rec.paidAt = s.kept;
    if (Array.isArray(rec.paymentAudit) && rec.paymentAudit.length) {
      const audit = rec.paymentAudit.slice();
      audit[audit.length - 1] = Object.assign({}, audit[audit.length - 1],
        { via: 'import', day: s.day, phoneDevice: s.phoneDevice || null, approvedBy: s.approvedBy || null });
      rec.paymentAudit = audit;
    }
    rows[i] = rec;
    return Object.assign({}, root, { printLog: rows });
  }

  /**
   * What Apply WOULD do with these ticks: `importApply` itself, on the book
   * as it is, with its book thrown away. The sheet asks this as the owner
   * ticks, so a row that would fail says so before Apply, and the two can
   * never differ. It consumes nothing: no invoice number is given, because
   * the numbered book is the one thrown away.
   */
  function importPreview(root, request, ticks, opts) {
    const r = importApply(root, request, ticks, opts);
    return { outcome: r.outcome, losses: r.losses, effects: r.effects };
  }

  /* ── THE DECIDED STUB, RESTORES, PRUNING ─────────────────────────────── */

  /** A short content fingerprint (FNV-1a over canonical JSON, without the rev and the clock). */
  function fingerprint(record) {
    const r = Object.assign({}, record);
    delete r.rev; delete r.updatedAt;
    const s = canonical(r);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
  }

  const bookIdOf = (root) => (root && root.settings && typeof root.settings.bookId === 'string' && root.settings.bookId) || null;

  /**
   * What the decision set in the book: each taken key's rev and content
   * fingerprint (null for a removal), and the book's id. Taken on the book AS
   * WRITTEN, after the host's write has stamped its revs.
   */
  function bookStampOf(root, outcome) {
    const revs = {};
    for (const key of (outcome && outcome.taken) || []) {
      const at = key.indexOf(':');
      const found = findRow(root, key.slice(0, at), key.slice(at + 1));
      revs[key] = found ? { rev: revOf(found.record), fp: fingerprint(found.record) } : null;
    }
    return { bookId: bookIdOf(root), revs };
  }

  /**
   * Whether a restore lost the decision. Only on the SAME book (its id), and
   * only on evidence: a taken record back at an OLDER rev, or at the stamped
   * rev with other content; a taken removal back in the book. A taken record
   * since deleted, or moved on, is not a reason to ask again.
   *
   * KNOWN RESIDUAL (money review R5): a restored book whose record was then
   * edited past the stamped rev looks "moved on", not lost — only the same rev
   * is fingerprinted. So the host runs `importPrune` straight after a restore,
   * before anyone edits the restored book (import-once PR 2).
   */
  function stampLost(root, stamp) {
    if (!stamp || !stamp.revs) return false;
    const bookId = bookIdOf(root);
    if (stamp.bookId && bookId && stamp.bookId !== bookId) return false;
    for (const [key, at] of Object.entries(stamp.revs)) {
      const colon = key.indexOf(':');
      const found = findRow(root, key.slice(0, colon), key.slice(colon + 1));
      if (at === null) { if (found) return true; continue; }
      if (!found) continue;
      const rev = revOf(found.record);
      if (rev < at.rev) return true;
      if (rev === at.rev && fingerprint(found.record) !== at.fp) return true;
    }
    return false;
  }

  /** Whether the book still holds what was decided (the inverse of `stampLost`). */
  const stampSurvives = (root, stamp) => !stampLost(root, stamp);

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
   * - A decided entry whose stamp shows a restore lost it REOPENS
   *   (`status: 'waiting'`, `reopened`), with the full request when it is
   *   still kept, else keys only. A reopened request offers no payment again:
   *   money already counted is the owner's to check, never re-taken by a tick.
   * - The full request goes once decided AND its stamp has held for 90 days.
   * - The stub goes 365 days after the decision; a stub whose date cannot be
   *   read goes too (it could never be aged).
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
      if (decided === null || now - decided >= KEEP_STUB_DAYS * MS_DAY) continue;
      if (stampLost(root, stub.stamp)) {
        const keysOnly = !e.request;
        reopened.push({ requestId: stub.requestId, keysOnly });
        const request = e.request ? Object.assign({}, e.request, { reopened: true }) : null;
        out.push({ request, stub: Object.assign({}, stub, { status: 'waiting', reopened: true, keysOnly }), stampOkSince: null });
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

  /**
   * The requests' split: keys in UTF-16 order, at most 2,000 records and
   * 4 MB a request, so a resend rebuilds the same requests.
   */
  function splitKeys(entries, maxRecords, maxBytes) {
    const capN = maxRecords || 2000;
    const bytes = maxBytes || 4 * 1024 * 1024;
    const sorted = (entries || []).slice().sort((a, b) => utf16(a.key, b.key));
    const out = [];
    let cur = [];
    let size = 0;
    for (const e of sorted) {
      const s = utf8Length(JSON.stringify(e));
      if (cur.length && (cur.length >= capN || size + s > bytes)) { out.push(cur); cur = []; size = 0; }
      cur.push(e); size += s;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  const api = {
    PHONE_WRITABLE, IMPORTABLE, CREATABLE, CREATE, CREATE_ELSEWHERE, TYPES, MOVABLE, REMOVABLE, PHONE_MONEY_FIELDS, STOCK_FIELDS, NEVER_SHOWN, JOB_SHOWN_ELSEWHERE, MASK,
    CUSTOMER_MESSAGES, WEBHOOKS, KEEP_REQUEST_DAYS, KEEP_STUB_DAYS,
    keyOf, stripBidi, masked, typed, fingerprint, importPlan, importApply, importPreview, hostEffects,
    bookStampOf, stampLost, stampSurvives, importStub, importPrune, prunedAnswer, splitKeys,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytImportOnce = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
