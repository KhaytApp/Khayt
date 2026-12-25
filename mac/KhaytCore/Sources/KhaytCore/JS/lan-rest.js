'use strict';
/**
 * The LAN REST API's rules: what `/api/orders`, `/api/clients`,
 * `/api/inventory`, `/api/waste`, `/api/waiting-list`, `/api/machines` and the
 * printer webhook READ out of a book and WRITE into one.
 *
 * ── WHY THIS IS A MODULE ──────────────────────────────────────────────────
 *
 * These lived inline in `lib/lan-server.js`, which cannot run on the Mac (it
 * wants `node:http` at module scope), so the native Mac answered every one of
 * them 404 and a script or a phone pointed at a shop running the Mac app had
 * nothing to talk to. What is a RULE moved here — the projection a GET sends,
 * the record a POST makes, what a PATCH may change and the refusals in
 * between. What is PLUMBING stayed with each server: reading the body, the
 * size cap, the PIN and API-token gate, the lockout, and the write chain. The
 * same split as `lib/carrier-webhook.js` and `lib/storefront-webhook.js`.
 *
 * ── HOW A WRITE IS SHAPED ─────────────────────────────────────────────────
 *
 * Every write is `fn(cur, input, ctx)` → `{ status, body, store?, emit? }`:
 *
 *   status, body  the HTTP answer, exactly as the Node route wrote it
 *   store         the WHOLE book to write, present only when something changed
 *   emit          `{ channel, payload }` for the desktop's renderer, which
 *                 learns of a LAN write over IPC; the Mac reloads from disk
 *
 * A server calls it TWICE: once on the book it holds, to answer a refusal
 * without a write, and again INSIDE the write on the book as it is then, so a
 * change computed from a stale copy can never put the stale copy back (see the
 * store write chain). The answer sent is the one from inside the write.
 *
 * Pure: no clock, no random, no disk. `ctx.nowMs` and `ctx.rand` (and the ids
 * built from them) are the caller's, so both servers and a test can say
 * exactly what they were.
 */
(function (global) {

  /** A material as it is shown: without the low-stock sign older versions saved with it (lib/invoice-document.js shownMaterial). */
  const shownMaterial = (m) => { const D = global.KhaytInvoiceDocument || (typeof require === 'function' ? require('./invoice-document.js') : null); return D ? D.shownMaterial(m) : m; };
  // Siblings, reached at CALL time: in the Mac's one JavaScriptCore context
  // they are globals loaded in whatever order the bundle lists them, so a
  // lookup at load time would find nothing for a module listed after this one.
  const req = (name, path) => global[name] || (typeof require === 'function' ? require(path) : null);
  const ContentLanguages = () => req('KhaytContentLanguages', './content-languages.js');
  const SpoolEdit = () => req('KhaytSpoolEdit', './spool-edit.js');
  const OrderStatus = () => req('KhaytOrderStatus', './order-status.js');
  /** order-new reads its pricing siblings as globals: under Node, load them first. */
  const OrderNew = () => {
    if (!global.KhaytOrderNew && typeof require === 'function') {
      for (const f of ['./pricing.js', './calculator-cost.js', './working-week.js']) { try { require(f); } catch (_) { /* absent: order-new says so */ } }
    }
    return req('KhaytOrderNew', './order-new.js');
  };
  const StoreValidate = () => req('KhaytStoreValidate', './store-validate.js');
  const QuotePage = () => req('KhaytLanQuotePage', './lan-quote-page.js');
  // Printed outside Khayt (Figma page 29, frame 6). Loaded lazily: a host
  // whose bundle does not carry it answers "not served" rather than failing.
  const QcFailure = () => { try { return req('KhaytQcFailure', './qc-failure.js'); } catch (_) { return null; } };
  const PrintedOutside = () => { try { return req('KhaytPrintedOutside', './printed-outside.js'); } catch (_) { return null; } };
  const OrderPayment = () => { try { return req('KhaytOrderPayment', './order-payment.js'); } catch (_) { return null; } };
  const KhaytRates = () => req('KhaytPrintRates', './print-rates.js');
  const PartFigures = () => req('KhaytPartFromPrintFile', './part-from-print-file.js');
  const OrderEdit = () => { try { return req('KhaytOrderEdit', './order-edit.js'); } catch (_) { return null; } };
  const Shipment = () => { try { return req('KhaytShipment', './shipment.js'); } catch (_) { return null; } };
  const Maintenance = () => { try { return req('KhaytMaintenance', './maintenance.js'); } catch (_) { return null; } };
  const Reprint = () => { try { return req('KhaytReprint', './reprint.js'); } catch (_) { return null; } };
  const FailedCost = () => { try { return req('KhaytFailedPrintCost', './failed-print-cost.js'); } catch (_) { return null; } };

  /** The shop's calendar day for a moment — never UTC's. */
  function localDay(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  const nowOf = (ctx) => (ctx && typeof ctx.nowMs === 'number' ? ctx.nowMs : Date.now());
  const isoOf = (ctx) => new Date(nowOf(ctx)).toISOString();
  const todayOf = (ctx) => (ctx && ctx.today) || localDay(nowOf(ctx));
  /** `${prefix}-${nowMs}-${hex}` — the Node server's `uniqueLanId`, with the random part handed in. */
  const lanId = (prefix, ctx) => `${prefix}-${nowOf(ctx)}-${String((ctx && ctx.rand) || '0000')}`;

  /** A JSON body, with no prototype keys in it; `null` for anything that is not an object. */
  function cleanBody(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const V = StoreValidate();
    return V && V.sanitisePlainObject ? V.sanitisePlainObject(raw) : raw;
  }
  /** An id off the wire: a non-empty string or number, as a string, capped — or null. */
  function wireId(v, max = 128) {
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (typeof v !== 'string') return null;
    const s = v.trim().slice(0, max);
    return s || null;
  }
  const str = (v, max = 500) => String(v || '').trim().slice(0, max);
  const pos = (v) => Math.max(0, Number.isFinite(+v) ? +v : 0);
  const list = (store, key) => (store && Array.isArray(store[key]) ? store[key] : []);
  const err = (status, error) => ({ status, body: { error } });
  /**
   * A record about to be changed by a rule that MUTATES (`order-status.apply`
   * pushes onto `statusHistory`, `spool-edit.applyEdit` onto `priceHistory`).
   * A spread copies the top level only, so the push landed on the array the
   * caller's book still held — and a server that asks twice (once to answer,
   * once inside the write) pushed twice. Every decision here must leave the
   * book it was handed exactly as it was. JSON, because a record is JSON.
   */
  const deepCopy = (record) => JSON.parse(JSON.stringify(record));
  /** The top-level fields of `after` that differ from `before`. */
  const changedKeys = (before, after) => {
    const out = {};
    for (const k of Object.keys(after || {})) if (JSON.stringify(after[k]) !== JSON.stringify((before || {})[k])) out[k] = after[k];
    return out;
  };

  // ── Spools on the wire ──────────────────────────────────────────────────

  /**
   * What the write path TAKES OFF THE WIRE. Not the same list as the fields a
   * spool ends up with: `id` and `purchasedAt` are the server's to decide, not
   * the caller's — the shop's clock outranks the phone's.
   */
  const LAN_SPOOL_FIELDS = new Set([
    'material', 'brand', 'color', 'colour', 'cost', 'weight', 'weightTotal', 'weightRemaining',
    'vendor', 'notes', 'materialType', 'lot', 'filament', 'reorderPoint', 'colourVariant',
    // Off the label or the NFC tag. The companion has a camera and a tag reader
    // largely to read these three, sent them from the first version, and had them
    // dropped every time because this list never named them.
    'sku', 'printTemp', 'bedTemp',
    // The product barcode (UPC/EAN) off the box. The companion scans it and looks
    // the filament up — first on this shop's own shelf, by this field — so a
    // roll booked in without it is a roll the next identical box cannot find.
    'barcode',
  ]);

  function pickLanSpoolFields(raw) {
    const spool = {};
    for (const key of LAN_SPOOL_FIELDS) {
      const v = raw[key];
      if (v === undefined || v === null) continue;
      if (typeof v === 'string') spool[key] = v.trim().slice(0, 500);
      else if (typeof v === 'number' && Number.isFinite(v)) spool[key] = v;
    }
    // A GTIN is 8 to 14 digits and nothing else. Anything else stored here would
    // be matched against every future scan, so it is dropped rather than kept.
    if (spool.barcode !== undefined && !/^\d{8,14}$/.test(String(spool.barcode))) delete spool.barcode;
    return spool;
  }

  /**
   * What a spool looks like on the way OUT: what the API accepts, plus the few
   * extra fields the companion reads. A field the API never accepted is not
   * something a caller can be relying on having written, and "whatever happens
   * to be on the record" is the wrong default for a route behind one PIN.
   */
  const LAN_SPOOL_READ_FIELDS = new Set([
    ...LAN_SPOOL_FIELDS,
    'id', 'remaining', 'purchasedAt', 'spoolWeight', 'addedAt',
  ]);

  function pickLanSpoolRead(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const out = {};
    for (const key of LAN_SPOOL_READ_FIELDS) {
      const v = raw[key];
      if (v === undefined) continue;
      out[key] = v;
    }
    return out;
  }

  // ── Reads ───────────────────────────────────────────────────────────────

  /** `GET /api/orders` — `query`: `{ limit, status }` as strings off the address. */
  function ordersList(store, query) {
    const q = query || {};
    const limit = Math.min(parseInt(q.limit || '50', 10), 200);
    let orders = list(store, 'printLog');
    if (q.status) orders = orders.filter((o) => o && o.status === q.status);
    orders = orders.slice(0, limit);
    return orders.filter((o) => o && typeof o === 'object').map((o) => ({
      id: o.id, project: o.project, client: o.client, status: o.status,
      material: shownMaterial(o.material), price: o.price, dueDate: o.dueDate, date: o.date,
      paymentStatus: o.paymentStatus,
      quoteExpiresAt: o.quoteExpiresAt,
      quoteAcceptedAt: o.quoteAcceptedAt,
      // The reference a person reads (lib/order-new.js `jobRef`), only on jobs
      // that have one, as /api/queue sends it.
      ...(o.jobNumber ? { jobNumber: o.jobNumber } : {}),
      // The currency `price` is in, when the job names one.
      ...(o.currency ? { currency: o.currency } : {}),
      // A voided invoice is not live work: without this a phone on Wi-Fi alone
      // could not tell, and showed a voided job as late.
      ...(o.voidedAt ? { voidedAt: o.voidedAt } : {}),
      ...(o.creditedAt ? { creditedAt: o.creditedAt } : {}),
      // What keeps a phone from calling a job unpaid, late or free when it is none of these: still
      // waiting for its price, or a store order whose payment is unknown, reserved or in a state of
      // its own. Only when they say something, so an ordinary row keeps its shape.
      ...(o.priceToSet === true ? { priceToSet: true } : {}),
      ...(o.storePaidUnknown === true ? { storePaidUnknown: true } : {}),
      ...(o.storePaidReserved === true ? { storePaidReserved: true } : {}),
      ...(typeof o.storePaymentState === 'string' && o.storePaymentState ? { storePaymentState: o.storePaymentState } : {}),
      // Whoever gets this list gets `price` with it, so what is paid of it goes to the same readers.
      ...(Number.isFinite(+o.paidAmount) && +o.paidAmount !== 0 ? { paidAmount: +o.paidAmount } : {}),
    }));
  }

  /** `GET /api/machines`. */
  function machinesList(store) {
    return list(store, 'machines').filter((m) => m && typeof m === 'object').map((m) => ({
      id: m.id, name: m.name, type: m.type, status: m.status,
      hasPrinterApi: !!(m.printerApi && m.printerApi.type && m.printerApi.type !== 'none'),
    }));
  }

  /** `GET /api/inventory` — projected, not dumped (see `pickLanSpoolRead`). */
  function inventoryList(store) {
    return list(store, 'inventory').map(pickLanSpoolRead).filter(Boolean);
  }

  /** `GET /api/waiting-list` — a declined entry is history, not the list. */
  function waitingList(store) {
    return list(store, 'waitingList').filter((w) => w && w.status !== 'declined').map((w) => ({
      id: w.id,
      project: w.project,
      clientName: w.clientName,
      notes: w.notes,
      email: w.email,
      phone: w.phone,
      material: w.material,
      priority: w.priority || 'normal',
      status: w.status || 'active',
      estValue: w.estValue ?? w.estimatedValue ?? 0,
      reminderDate: w.reminderDate,
      source: w.source,
      submittedAt: w.submittedAt || w.addedAt || w.createdAt,
    }));
  }

  /**
   * `GET /api/clients`. `name` is the canonical one, resolved through the
   * shop's own content languages. nameEn/nameAr stay because the shipped
   * companion decodes those two; where the shop writes NEITHER, the resolved
   * name goes in nameEn so that build shows something.
   */
  function clientsList(store) {
    const settings = (store && store.settings) || {};
    const lang = settings.lang || 'en';
    const nameOf = (c) => ContentLanguages().read(c, 'name', lang, settings);
    return list(store, 'clients').filter((c) => c && typeof c === 'object').map((c) => {
      // Whether the shop wrote either of the two the shipped companion reads.
      const hasEnAr = Boolean(c.nameEn) || Boolean(c.nameAr);
      return {
        id: c.id,
        name: nameOf(c),
        nameEn: hasEnAr ? c.nameEn : nameOf(c),
        nameAr: c.nameAr,
        phone: c.phone,
        email: c.email,
      };
    });
  }

  /** `GET /api/orders/:id/quote-url`. `base` is `http://<the Host header>`. */
  function orderQuoteUrl(store, orderId, base, ctx) {
    const order = list(store, 'printLog').find((o) => o && o.id === orderId);
    if (!order) return err(404, 'Order not found');
    // No link to a quote whose price nobody has set: the customer would read 0 and could accept it.
    const needed = PartFigures().priceNeeded(order);
    if (needed) return { status: 409, body: { error: 'This job has no price yet.', code: 'price_to_set', parts: needed.parts } };
    const expired = QuotePage().isQuoteExpired(order, ctx && ctx.today);
    const canApprove = order.status === 'quote' || (order.status === 'on_hold' && order.hasQuote);
    return {
      status: 200,
      body: {
        quoteUrl: `${base}/order/${encodeURIComponent(orderId)}/quote`,
        statusUrl: `${base}/order/${encodeURIComponent(orderId)}/status`,
        canApprove: canApprove && !expired,
        expired,
        quoteExpiresAt: order.quoteExpiresAt || null,
        alreadyApproved: order.status !== 'quote' && !!(order.quoteAcceptedAt || order.clientApprovedAt),
      },
    };
  }

  // ── Writes ──────────────────────────────────────────────────────────────

  /**
   * `POST /api/orders` — a job or a quote raised from outside the desk.
   *
   * The record is `lib/order-new.js newOrder`'s — the one the desk's
   * calculator, a reprint and the Mac's own new-job sheet all make — so a job
   * taken over the LAN is numbered from the shop's counter (`invPrefix-YYYY-
   * NNNN`, and its invoice number with it), gets a due date estimated from the
   * queue, a quote its validity, and every field a job has. The counters it
   * advances are in `settings`, written back in the same write. What the LAN
   * sends that the calculator does not (a typed customer name with no record,
   * the material, a due date it already knows) is laid over the record.
   *
   * Everything is read off `cur`, the book inside the write. `ctx.tokens`
   * (`{ tracking, quoteApproval, id }`, random bytes) is the host's to give;
   * without it the job has no tracking token and its id tag is Math.random's.
   */
  function orderCreate(cur, raw, ctx) {
    const parsed = cleanBody(raw) || {};
    const project = str(parsed.project, 200);
    if (!project) return err(400, 'project is required');
    const asQuote = parsed.status === 'quote';
    const nowMs = nowOf(ctx);
    const settings = deepCopy((cur && cur.settings) || {});
    let clientName = str(parsed.client, 200) || null;
    const clientId = wireId(parsed.clientId);
    if (clientId) {
      const cl = list(cur, 'clients').find((c) => c && c.id === clientId);
      if (cl) clientName = ContentLanguages().read(cl, 'name', settings.lang || 'en', settings) || clientName;
    }
    const machineId = wireId(parsed.machineId);
    let machineName = null;
    if (machineId) {
      const m = list(cur, 'machines').find((x) => x && x.id === machineId);
      if (!m) return err(404, 'Machine not found');
      machineName = m.name;
    }
    const price = PartFigures().givenPrice(parsed.price);
    if (price !== null && !PartFigures().canBePrice(price)) {
      return { status: 400, body: { error: price < 0 ? 'The price cannot be below 0.' : 'The price is too high.', code: 'bad_price' } };
    }
    const dueDate = typeof parsed.dueDate === 'string' && parsed.dueDate.trim() ? parsed.dueDate.trim().slice(0, 32) : null;
    const N = OrderNew();
    if (!N || typeof N.newOrder !== 'function') return err(500, 'The order rules could not be loaded');
    // The price was TYPED in `currency` (absent: the shop's, as every phone before Dec 2026 meant it),
    // and the job holds it in its own: lib/order-new.js typedPrice.
    const said = wireMoney(parsed.currency, undefined, settings);
    const typedIn = said.currency;
    const asked = price === null ? { price, currency: undefined }
      : N.typedPrice(price, typedIn, { clientId }, settings, list(cur, 'clients'));
    const order = N.newOrder({
      parts: [],
      project,
      clientId,
      machineId,
      notes: str(parsed.notes, 500) || '',
      priceOverride: asked.price,
      ...(asked.currency ? { currency: asked.currency, keepCurrency: true } : {}),
      asQuote,
    }, {
      settings,
      orders: list(cur, 'printLog'),
      clients: list(cur, 'clients'),
      now: nowMs,
      tokens: (ctx && ctx.tokens) || {},
    });
    // A host that hands in `rand` and no id bytes (the Mac's LAN server) gets
    // the tag it gave, as before — `jobNumber-rand`, still unique per job.
    const tok = (ctx && ctx.tokens) || {};
    if (!tok.id && ctx && typeof ctx.rand === 'string' && /^[0-9a-z]{4}$/.test(ctx.rand)) order.id = `${order.jobNumber}-${ctx.rand}`;
    order.client = clientName;
    order.machine = machineName;
    const material = str(parsed.material, 120);
    if (material) order.material = material;
    if (price === null && typedIn && typedIn !== (settings.currency || 'SAR')) said.lines.push(`Sent in ${typedIn}, without a price.`);
    if (said.lines.length) order.internalNotes = said.lines.join('\n');
    if (dueDate && !asQuote) order.dueDate = dueDate;
    // Sent without a price (an empty box on a phone with no book of its own): still to be set, not free.
    const unpriced = PartFigures().leftUnpriced(price, order);
    if (unpriced) Object.assign(order, { price: 0, priceToSet: true });
    return {
      status: 201,
      body: {
        ok: true,
        order: {
          id: order.id, project: order.project, client: order.client,
          status: order.status, price: order.price, material: shownMaterial(order.material) || null,
          dueDate: order.dueDate, quoteExpiresAt: order.quoteExpiresAt,
          ...(unpriced ? { priceToSet: true, uncosted: unpriced } : {}),
        },
      },
      store: { ...cur, settings, printLog: [order, ...list(cur, 'printLog')] },
      // The counters it advanced travel with the job: a window holding its own
      // copy of settings would otherwise save the old ones back.
      emit: { channel: 'lan-order-created', payload: { order, settingsChanged: changedKeys((cur && cur.settings) || {}, settings) } },
    };
  }

  /** What a phone may change on a copy (docs/LAN_API.md). Anything else is refused. */
  const DUPLICATE_FIELDS = ['project', 'dueDate', 'machineId'];

  /**
   * `POST /api/orders/:id/duplicate` — another of a job, built by the computer
   * that holds the book (~/Khayt-proposals/duplicate-job-lan.md). The phone
   * names the job and nothing else about its money: the input is
   * `lib/record-duplicate.js jobInput` (the desk's Duplicate and the Mac's ⌘D
   * save the same), the record `newOrder`'s, numbered like `orderCreate`'s.
   *
   * `raw` may set `project`, `dueDate` (a job copy only) and `machineId`; any
   * other key is 400 `bad_field` and nothing is written — a price, a margin
   * or a customer is never the phone's to give. A voided original copies like
   * any other: the desk's own "New invoice" after a void is this copy.
   *
   * `ctx`: `{ nowMs, rand, tokens, viaToken, today?, overheadPerHour? }`, as
   * `orderCreate`'s; the overhead is the book's own unless pinned. Pure.
   */
  // C0/C1 controls, and the bidi embeddings, overrides, isolates and marks.
  const PROJECT_STRIP = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
  function orderDuplicate(cur, orderId, raw, ctx) {
    const original = list(cur, 'printLog').find((o) => o && o.id === orderId);
    if (!original) return { status: 404, body: { error: 'Order not found', code: 'gone' } };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { status: 400, body: { error: 'Invalid body', code: 'bad_body' } };
    // The keys AS SENT, before cleanBody quietly drops one (`__proto__`, a
    // `constructor`): a key the copy does not take is refused, never ignored.
    for (const k of Object.keys(raw)) {
      if (!DUPLICATE_FIELDS.includes(k)) return { status: 400, body: { error: 'Not a field a copy takes', code: 'bad_field', field: String(k).slice(0, 64) } };
    }
    const parsed = cleanBody(raw);
    if (!parsed) return { status: 400, body: { error: 'Invalid body', code: 'bad_body' } };
    // A quote copies as a quote, and a new quote is pricing: an API token holds
    // no quote scope (orderPatch's rule, the same answer).
    const waiting = original.status === 'quote'
      || (original.status === 'on_hold' && !!original.hasQuote && !original.quoteAcceptedAt && !original.clientApprovedAt);
    if (ctx && ctx.viaToken === true && waiting) {
      return { status: 403, body: { error: 'insufficient_scope', required: 'quotes:write' } };
    }
    const asQuote = waiting;
    let project = null;
    if (parsed.project !== undefined) {
      // Control and direction-override characters are taken out first: a name
      // that reads one way on the invoice and is stored another (Fable, #3373).
      project = typeof parsed.project === 'string' ? parsed.project.replace(PROJECT_STRIP, '').trim() : '';
      if (!project || project.length > 200) return { status: 400, body: { error: 'The name must be 1 to 200 characters', code: 'bad_project' } };
    }
    let dueDate = null;
    if (parsed.dueDate !== undefined) {
      if (asQuote) return { status: 400, body: { error: 'A quote has no due date', code: 'quote_has_no_due' } };
      const d = typeof parsed.dueDate === 'string' ? parsed.dueDate : '';
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
      const real = m && (() => { const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return t.getUTCFullYear() === +m[1] && t.getUTCMonth() === +m[2] - 1 && t.getUTCDate() === +m[3]; })();
      if (!real) return { status: 400, body: { error: 'The due date must be YYYY-MM-DD', code: 'bad_due' } };
      dueDate = d;
    }
    let machine = null;
    if (parsed.machineId !== undefined) {
      const machineId = wireId(parsed.machineId);
      machine = machineId ? list(cur, 'machines').find((x) => x && String(x.id) === machineId) : null;
      if (!machine) return err(404, 'Machine not found');
    }
    const N = OrderNew();
    const D = req('KhaytRecordDuplicate', './record-duplicate.js');
    if (!N || typeof N.newOrder !== 'function' || !D || typeof D.jobInput !== 'function') return err(500, 'The order rules could not be loaded');
    const settings = deepCopy((cur && cur.settings) || {});
    const clients = list(cur, 'clients');
    // The shop's overhead per print hour, as both desks' new-job sheets charge
    // it (lib/public-quote.js overheadPerHourFor, the rule quotePart reads):
    // without it a phone's copy invoiced below the shop's own price (Fable on
    // #3373 measured 10.33 against the desk's 64.33). `ctx.overheadPerHour`
    // pins it for the vectors.
    let overheadPerHour = 0;
    if (ctx && Number.isFinite(+ctx.overheadPerHour) && ctx.overheadPerHour != null) overheadPerHour = Math.max(0, +ctx.overheadPerHour);
    else {
      const PQ = req('KhaytPublicQuote', './public-quote.js');
      if (PQ && typeof PQ.overheadPerHourFor === 'function') overheadPerHour = PQ.overheadPerHourFor(cur, todayOf(ctx));
    }
    const input = D.jobInput(deepCopy(original), {
      settings, inventory: list(cur, 'inventory'), consumables: list(cur, 'consumables'), clients, overheadPerHour,
      rates: KhaytRates() ? KhaytRates().newJobPreset(list(cur, 'printers')) : null,   // the shop's own, where a part says none
    });
    // A job with no parts was priced by a typed figure (a phone's thin job),
    // which a copy never carries: it would be a new invoice for 0. Refused.
    if (!input.parts.length) return { status: 409, body: { error: 'A job with no parts cannot be priced again', code: 'no_parts' } };
    const refused = D.refusal(original, input);
    if (refused && refused.reason === 'no_rate') return { status: 409, body: { error: `This job has amounts in ${refused.currency}, and there is no rate for it in Settings`, code: 'no_rate', currency: refused.currency } };
    if (refused) return { status: 409, body: { error: 'These parts have no cost to price a copy from', code: 'parts_uncosted', parts: refused.parts || [] } };
    // `onceGroup` is the cart's bookkeeping, not the job's (the desk's Save strips it too).
    input.parts = input.parts.map((p) => { if (!p.onceGroup) return p; const { onceGroup, ...rest } = p; return rest; });
    if (project) input.project = project;
    if (dueDate) input.dueDate = dueDate;
    if (machine) input.machineId = String(machine.id);
    const tok = (ctx && ctx.tokens) || {};
    const order = N.newOrder(input, {
      settings, orders: list(cur, 'printLog'), clients, consumables: list(cur, 'consumables'),
      now: nowOf(ctx), tokens: tok,
    });
    if (!tok.id && ctx && typeof ctx.rand === 'string' && /^[0-9a-z]{4}$/.test(ctx.rand)) order.id = `${order.jobNumber}-${ctx.rand}`;
    const cl = order.clientId ? clients.find((c) => c && c.id === order.clientId) : null;
    order.client = cl ? (ContentLanguages().read(cl, 'name', settings.lang || 'en', settings) || null) : null;
    order.machine = machine ? (machine.name || null) : null;
    return {
      status: 201,
      body: {
        ok: true,
        order: {
          id: order.id, project: order.project, client: order.client,
          status: order.status, price: order.price, material: shownMaterial(order.material) || null,
          dueDate: order.dueDate, quoteExpiresAt: order.quoteExpiresAt,
        },
        duplicateOf: original.id,
      },
      store: { ...cur, settings, printLog: [order, ...list(cur, 'printLog')] },
      emit: { channel: 'lan-order-created', payload: { order, settingsChanged: changedKeys((cur && cur.settings) || {}, settings) } },
    };
  }

  /**
   * "Import once" (lib/import-once.js): a job a phone made before the H1 fix,
   * created here as the owner approves it. AT A PRE-PRODUCTION STAGE — a quote
   * stays a quote, anything else is `pending` — from an ALLOWLIST of its
   * fields, priced by `newOrder` as `orderCreate` prices (the phone's figure
   * as the override). Its real stage comes after, as an ordinary move, so the
   * filament comes off once and a quote is numbered once. Never copied: what
   * was paid (a payment the owner confirms), invoice and credit fields, the
   * stock already deducted, gift cards, instalments.
   *
   * `raw` is the phone's record; its `id` is kept, so the phone finds the job
   * under the key it handed over. A job already in the book is 409 `already`.
   */
  /**
   * The part fields an imported job carries: what pricing and the deduction
   * read (order-new, order-deduction, pricing). Never a part's status
   * or the grams another spool already gave it (`additionalSpools`).
   */
  const IMPORT_PART_TEXT = ['id', 'name', 'filamentId', 'material', 'kind', 'notes', 'fileName', 'fileId'];
  const IMPORT_PART_NUMBERS = ['qty', 'printWeight', 'supportWeight', 'printTime', 'agreedPrice'];
  /** What the phone costed it at. One that isn't a figure is not said, and worked out here. */
  const IMPORT_PART_COSTS = ['spoolCost', 'spoolWeight', 'wearRate', 'powerDraw', 'elecRate', 'prepTime', 'postTime', 'laborRate', 'failureRate', 'baseCost'];

  /** A phone's part as an import may write it, or null when it cannot be read. */
  function importPart(p) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
    const out = {};
    for (const k of IMPORT_PART_TEXT) {
      if (p[k] === undefined || p[k] === null) continue;
      if (typeof p[k] !== 'string') return null;
      const v = str(p[k], 500);
      if (v) out[k] = v;
    }
    for (const k of IMPORT_PART_NUMBERS) {
      if (p[k] === undefined || p[k] === null || p[k] === '') continue;
      if (typeof p[k] !== 'number' || !Number.isFinite(p[k]) || p[k] < 0) return null;
      out[k] = p[k];
    }
    for (const k of IMPORT_PART_COSTS) if (typeof p[k] === 'number' && Number.isFinite(p[k]) && p[k] >= 0) out[k] = p[k];
    if (p.labourPerLine === true) out.labourPerLine = true;
    if (Array.isArray(p.colours)) out.colours = deepCopy(p.colours.filter((c) => c && typeof c === 'object'));
    if (Array.isArray(p.consumables)) out.consumables = deepCopy(p.consumables.filter((c) => c && typeof c === 'object'));
    return out;
  }

  /** How far a rate off the wire may be from the shop's own for the same currency, either way. */
  const RATE_FACTOR = 100;

  /**
   * The currency (and rate) a record off the wire says, as `{ currency, fxRate, lines }`.
   *
   * `currency`: the code; '' when none was sent, or when what was sent isn't one. That is the shop's
   * currency, and never a refusal: an integration that has always sent "Riyal" must not lose its orders
   * (Dev Hub, Dec 24). `fxRate`: only a plain decimal number, within RATE_FACTOR of the shop's own rate, or
   * from 0.00001 to 100000 when the shop has none: 0.0000001 made a job of 26 USD worth nothing in every
   * report. Else null: the shop's.
   * `lines`: what was sent and not used, for the job's internal notes. Vectors: wire-money-vectors.json.
   */
  function wireMoney(currency, fxRate, settings) {
    const s = settings || {};
    const sent = (v) => (typeof v === 'string' ? v : String(JSON.stringify(v))).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 40);
    const none = (v) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
    const base = s.currency || 'SAR';
    if (none(currency)) return { currency: '', fxRate: null, lines: [] };
    if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency.trim())) {
      return { currency: '', fxRate: null, lines: [`Currency sent as "${sent(currency)}" could not be read. Taken as ${base}.`] };
    }
    const code = currency.trim().toUpperCase();
    if (code === base || none(fxRate)) return { currency: code, fxRate: null, lines: [] };
    const rate = typeof fxRate === 'number' ? fxRate : typeof fxRate === 'string' && /^\d+(\.\d+)?$/.test(fxRate.trim()) ? +fxRate : NaN;
    const own = Number((s.exchangeRates || {})[code]);
    const near = own > 0 ? rate <= own * RATE_FACTOR && rate >= own / RATE_FACTOR : rate >= 0.00001 && rate <= 100000;
    if (Number.isFinite(rate) && rate > 0 && near) return { currency: code, fxRate: rate, lines: [] };
    return { currency: code, fxRate: null, lines: [`Exchange rate sent as "${sent(fxRate)}" was not used${own > 0 ? `. The shop's rate is ${own}` : ''}.`] };
  }

  /**
   * An imported part with its cost. The phone's own (its copy's line total) is taken only when the price
   * of the filament came with it: else it may hold nothing but hours and labour (Dev Hub, Dec 24). From a
   * phone a filament price of 0 is "not known": nobody can type one there. Without the phone's, it is
   * worked out from the figures at the rates it says and today's where it says none, with the spool's price
   * from the book (lib/print-rates.js forCopy). What is left without its material has no cost, and is named.
   */
  function costImported(part, cur, settings, rates) {
    const PR = KhaytRates(), CC = req('KhaytCalculatorCost', './calculator-cost.js');
    const has = (v) => typeof v === 'number' && v > 0;
    const qty = Math.max(1, part.qty || 1);
    const sent = Object.assign({}, part);
    if (!has(sent.spoolCost)) delete sent.spoolCost;
    if (!PR || !CC) { if (!has(sent.spoolCost)) delete sent.baseCost; return sent; }
    const p = PR.forCopy(sent, { settings, preset: rates, inventory: list(cur, 'inventory') });
    if (has(sent.spoolCost) && has(sent.baseCost)) { p.unitCost = +(p.baseCost / qty).toFixed(4); return p; }
    delete p.baseCost;
    if (!PartFigures().measured(sent) || PartFigures().materialUnknown(sent, p)) return p;
    const cost = CC.partTotalCost(p, { inventory: list(cur, 'inventory'), settings, consumables: list(cur, 'consumables') });
    p.baseCost = +cost.toFixed(4); p.unitCost = +(cost / qty).toFixed(4);
    return p;
  }

  function orderImport(cur, raw, ctx) {
    const p = cleanBody(raw) || {};
    const id = wireId(p.id);
    if (!id) return err(400, 'id is required');
    if (list(cur, 'printLog').some((o) => o && o.id === id)) {
      return { status: 409, body: { error: 'This job is already in the book.', code: 'already' } };
    }
    const project = str(p.project, 200);
    if (!project) return err(400, 'project is required');
    const asQuote = p.status === 'quote';
    const settings = deepCopy((cur && cur.settings) || {});
    const clients = list(cur, 'clients');
    const clientIn = wireId(p.clientId);
    const client = clientIn ? clients.find((c) => c && c.id === clientIn) : null;
    const machineIn = wireId(p.machineId);
    const machine = machineIn ? list(cur, 'machines').find((m) => m && m.id === machineIn) : null;
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
    // The job's price may come as text ("40"), as on POST /api/orders; below 0 or too high is no price.
    const given = PartFigures().givenPrice(p.price);
    // The parts, each through the part allowlist: one that cannot be read
    // refuses the job (the owner sees why), never half of it.
    const parts = [];
    const filled = [];   // costed at today's rates, for the job's history
    for (const raw0 of Array.isArray(p.parts) ? p.parts : []) {
      const part = importPart(raw0);
      if (!part) return { status: 400, body: { error: 'A part of this job cannot be read.', code: 'bad_part' } };
      if (!part.name) part.name = project;   // its line on the invoice would be blank
      const made = costImported(part, cur, settings, (ctx && ctx.rates) || (KhaytRates() ? KhaytRates().newJobPreset(list(cur, 'printers')) : null));
      const own = part.spoolCost > 0 && part.baseCost > 0;
      if (!own && made.baseCost > 0 && KhaytRates().missing(part)) filled.push(PartFigures().nameOf(part, parts.length));
      parts.push(made);
    }
    const N = OrderNew();
    const E = OrderEdit();
    if (!N || typeof N.newOrder !== 'function' || !E || typeof E.applyJobEdit !== 'function') {
      return err(500, 'The order rules could not be loaded');
    }
    // THE RECORD'S OWN MONEY (Dev Hub, Dec 24): the phone sends the whole job, already in `currency` at
    // `fxRate`, so nothing is converted and no rate of this computer replaces its own. Read without them,
    // 26.67 USD became 26.67 SAR here, or 100 SAR became 100 USD. A record that says no currency is in
    // the shop's, and a typed price is converted for the customer like any other.
    const said = wireMoney(p.currency, p.fxRate, settings);
    const own = said.currency;
    const jobIn = { clientId: client ? client.id : null, ...(own ? { currency: own, keepCurrency: true } : {}),
      ...(said.fxRate ? { fxRate: said.fxRate } : {}) };
    const typed = PartFigures().canBePrice(given) ? given : null;
    const price = typed === null || own ? typed : N.typedPrice(typed, '', jobIn, settings, clients).price;
    const fx = own ? N.jobCurrency(jobIn, settings, clients).fx : 1;
    const order = N.newOrder({
      parts: [],
      project,
      ...jobIn,
      machineId: machine ? machine.id : null,
      notes: str(p.notes, 2000) || '',
      priceOverride: price,
      discountPct: num(p.discountPct) || 0,
      // newOrder reads it in the shop's currency and converts it; the record's is in the job's own.
      shippingCost: (num(p.shippingCost) || 0) * fx,
      asQuote,
    }, { settings, orders: list(cur, 'printLog'), clients, now: nowOf(ctx), tokens: {} });
    // Then the parts through the job sheet's own rule (applyJobEdit's parts
    // step): the phone's price kept when it set one.
    if (parts.length) {
      const r = E.applyJobEdit(order, { parts }, { keepPrice: price !== null, clients, settings,
        // Priced here: at the shop's own markup, as a new job is.
        marginPct: num(settings.defaultMargin) === null ? 30 : settings.defaultMargin,
        now: nowOf(ctx), id: `${id}-import`, priceId: `${id}-import`, ids: [] });
      if (!r.ok) return { status: 400, body: { error: 'The parts of this job were refused.', code: r.reason || 'bad_part' } };
    }
    // No price given, and nothing one can be made of: the price is still to be set, never a 0 that
    // reads as free, nor the price of the other parts (lib/part-from-print-file.js leftUnpriced).
    const noCost = PartFigures().leftUnpriced(price, order);
    // In a currency nobody here has a rate for, the parts' cost says riyals and the job says pounds:
    // 20.68 SAR became 20.68 GBP. That price is still to be set too.
    const noRate = !!own && own !== (settings.currency || 'SAR') && !(order.fxRate > 0);
    const toSet = !!noCost || (price === null && noRate);
    if (toSet) Object.assign(order, { price: 0, priceToSet: true });
    if (filled.length) order.editHistory = [...(order.editHistory || []), KhaytRates().filledEntry(filled, `${id}-rates`, new Date(nowOf(ctx)).toISOString())];
    order.id = id;
    // The phone gave the id, so two computers can each make this job: the host gives the code they both work
    // out (lib/customer-code.js), or a random one. Without one, the job gets it when it is first needed.
    if (ctx && /^[0-9a-f]{32}$/.test(ctx.trackingToken)) order.trackingToken = ctx.trackingToken;
    order.client = client ? (ContentLanguages().read(client, 'name', settings.lang || 'en', settings) || null) : null;
    order.machine = machine ? machine.name : null;
    for (const k of ['internalNotes', 'invoiceNotes', 'deliveryAddress', 'material']) {
      const v = str(p[k], 2000);
      if (v) order[k] = v;
    }
    if (said.lines.length) order.internalNotes = [order.internalNotes].concat(said.lines).filter(Boolean).join('\n');
    if (Array.isArray(p.tags)) {
      const tags = [...new Set(p.tags.map((t) => str(t, 60)).filter(Boolean))].sort();
      if (tags.length) order.tags = tags;
    }
    if (p.customData && typeof p.customData === 'object' && !Array.isArray(p.customData)) {
      const cd = {};
      for (const k of Object.keys(p.customData)) { const v = str(p.customData[k], 500); if (v) cd[k] = v; }
      if (Object.keys(cd).length) order.customData = cd;
    }
    if (typeof p.priorityLevel === 'string' && ['normal', 'high', 'urgent'].includes(p.priorityLevel)) {
      order.priorityLevel = p.priorityLevel;
      order.priority = p.priorityLevel !== 'normal';
    }
    if (!asQuote && typeof p.dueDate === 'string' && p.dueDate.trim()) order.dueDate = p.dueDate.trim().slice(0, 32);
    return {
      status: 201,
      body: { ok: true, order: Object.assign({ id: order.id, status: order.status, jobNumber: order.jobNumber },
        toSet ? { priceToSet: true, uncosted: noCost || [] } : {}) },
      store: { ...cur, settings, printLog: [order, ...list(cur, 'printLog')] },
      emit: { channel: 'lan-order-created', payload: { order, settingsChanged: changedKeys((cur && cur.settings) || {}, settings) } },
    };
  }

  // 'cancelled' since J11 B2: a quote's decline (quote:write) or any other job's cancel
  // (orders:cancel, a grant the owner ticks), both decided by lib/device-roles.js requiredScopeFor
  // before this runs, and both through the status gate below (a job in QC is refused there).
  const ORDER_STATUSES = ['pending', 'printing', 'post', 'qc', 'completed', 'on_hold', 'cancelled'];

  /**
   * What a status move over the LAN hands its host to perform. The rule's
   * money and messaging effects, without the ones that only make sense to a
   * person at the desk (the toasts, the Undo — the caller is not looking at a
   * board) or that the write itself already is (save).
   */
  const LAN_SKIPPED_EFFECTS = new Set(['toast_updated', 'toast_updated_undoable', 'toast_delivered', 'toast_shipped', 'save']);

  /**
   * `PATCH /api/orders/:id` — `{ status?, machineId? }`, nothing else.
   *
   * A status change goes through `lib/order-status.js`, exactly as a move on
   * the board does: `gate()` first (a paused shop, a hard WIP limit, an
   * unfinished assembly are each a 409 with the rule's code), then `apply()`
   * on a COPY — statusHistory, completedAt, the timer, quoteAcceptedAt. The
   * effects it asks for (deduct the filament, the webhooks, the customer's
   * message) are returned in `emit.payload.effects` for the host to run; the
   * rule cannot run them, and neither can this file. A move to the status the
   * job already has changes nothing and asks for nothing.
   */
  function orderPatch(cur, orderId, raw, ctx) {
    const parsed = cleanBody(raw) || {};
    const { status } = parsed;
    const machineIn = parsed.machineId;
    if (!status && machineIn === undefined) return err(400, 'status or machineId required');
    if (status && !ORDER_STATUSES.includes(status)) return err(400, 'Invalid status');
    const log = [...list(cur, 'printLog')];
    const idx = log.findIndex((o) => o && o.id === orderId);
    if (idx === -1) return err(404, 'Order not found');
    const updated = deepCopy(log[idx]);
    let effects = [];
    let settingsOut = null;
    if (status === 'cancelled') {
      // CANCELLING OVER THE LAN (J11 B2). Already cancelled, a quote already declined included:
      // the same answer and nothing written, so a reply lost on the way is safe to ask again.
      if (updated.status === 'cancelled' && machineIn === undefined) {
        return { status: 200, body: { ok: true, order: { id: updated.id, status: updated.status, machineId: updated.machineId, machine: updated.machine } } };
      }
      // A voided or credited invoice is already reversed in the books: not cancelled on top.
      if (updated.status !== 'cancelled' && (updated.voidedAt || updated.creditedAt)) {
        return { status: 409, body: { error: 'This job is voided or credited.', code: 'not_cancellable' } };
      }
      // A token never holds orders:cancel (lib/api-token-scopes.js SCOPES); a quote is refused
      // to a token below, as any status on a quote is.
      const NQ0 = OrderNew();
      const quoteNow = NQ0 && typeof NQ0.awaitingApproval === 'function'
        ? NQ0.awaitingApproval(updated)
        : (updated.status === 'quote' || (updated.status === 'on_hold' && !!updated.hasQuote));
      if (ctx && ctx.viaToken === true && !quoteNow) {
        return { status: 403, body: { error: 'insufficient_scope', required: 'orders:cancel' } };
      }
      // JUDGED AGAIN ON THE JOB AS IT IS NOW (#3409 review). The gate read the job before the
      // write: a manager's Decline (quote:write) racing the customer's yes would cancel an
      // accepted, numbered order. `ctx.mayCancel` is the host's: true for the owner (the PIN, an
      // owner's phone) and a phone holding orders:cancel; absent is refused.
      if (!quoteNow && !(ctx && ctx.viaToken === true) && !(ctx && ctx.mayCancel === true)) {
        return { status: 403, body: { reason: 'role-scope', required: 'orders:cancel' } };
      }
    }
    if (status && status !== updated.status) {
      // AN API TOKEN DOES NOT PRICE (#3154 review, Fable): a quote that leaves
      // the quote column becomes an order and takes an invoice NUMBER below,
      // and sending a job back to quote un-prices it. A phone needs
      // `quote:write` (a manager) for either (lib/device-roles.js
      // requiredScopeFor); a token's scopes are one per collection, and
      // `orders:write` is not pricing. Refused as a scope no token can hold,
      // like the manager routes' `orders:manage`. `ctx.viaToken` is set by the
      // host for a request a token authorised, never by the body.
      //
      // "A quote" is every quote still waiting for its customer, not only the
      // quote column: one held On hold with its quote attached and no yes
      // recorded (lib/order-new.js awaitingApproval) moved on unnumbered and
      // unaccepted (#3166 review). The customer's yes goes through
      // `/approve` (orderApprove), which records it.
      const NQ = OrderNew();
      const waiting = NQ && typeof NQ.awaitingApproval === 'function'
        ? NQ.awaitingApproval(updated)
        : (updated.status === 'quote' || (updated.status === 'on_hold' && !!updated.hasQuote));
      if (ctx && ctx.viaToken === true && (waiting || status === 'quote')) {
        return { status: 403, body: { error: 'insufficient_scope', required: 'quotes:write' } };
      }
      const S = OrderStatus();
      const ruleCtx = { now: nowOf(ctx), settings: (cur && cur.settings) || {}, orders: log, inventory: list(cur, 'inventory') };
      const g = S.gate(updated, status, ruleCtx);
      if (!g.ok) return { status: 409, body: { error: 'Move refused', code: g.block && g.block.code, params: (g.block && g.block.params) || {} } };
      // A QUOTE THAT LEAVES THE QUOTE COLUMN IS AN ORDER, and an order's
      // invoice carries a number — given here, inside the write and on the
      // newest book, as the board gives it (renderer/invoicing.js
      // ensureOrderInvoiceNumber). Not for a cancelled quote, and never a
      // second number for a job that has one (either spelling).
      if (updated.status === 'quote' && status !== 'cancelled' && !(updated.invoiceNum || updated.invoiceNumber)) {
        const N = OrderNew();
        if (N && typeof N.allocateInvoiceNumber === 'function') {
          settingsOut = deepCopy((cur && cur.settings) || {});
          const n = N.allocateInvoiceNumber(settingsOut, new Date(nowOf(ctx)).getFullYear(), log);
          updated.invoiceNum = n;
          updated.invoiceNumber = n;
          if (typeof N.stampNumbered === 'function') N.stampNumbered(updated, nowOf(ctx));
          // Issued here, its first number: what it carried dropped and stamped as issued now, the
          // buyer only from a customer found (lib/order-new.js stampNewlyIssued, #3251 review).
          if (typeof N.stampNewlyIssued === 'function') N.stampNewlyIssued(updated, (cur && cur.settings) || {}, list(cur, 'clients'));
        }
      } else if (updated.status === 'quote' && (updated.invoiceNum || updated.invoiceNumber)) {
        const had = updated.invoiceNum || updated.invoiceNumber;
        updated.invoiceNum = had;
        updated.invoiceNumber = had;
      }
      const r = S.apply(updated, status, ruleCtx) || {};
      effects = (r.effects || []).filter((e) => e && !LAN_SKIPPED_EFFECTS.has(e.type));
    }
    // null (what the phone sends) or an empty string unassigns; anything that
    // is not a string or a number is refused rather than read as "unassign".
    if (machineIn !== undefined && machineIn !== null && typeof machineIn !== 'string'
        && !(typeof machineIn === 'number' && Number.isFinite(machineIn))) {
      return err(400, 'Invalid machineId');
    }
    if (machineIn !== undefined) {
      const machineId = machineIn === null ? null : wireId(machineIn);
      if (!machineId) {
        updated.machineId = null;
        updated.machine = null;
      } else {
        const machine = list(cur, 'machines').find((m) => m && m.id === machineId);
        if (!machine) return err(404, 'Machine not found');
        updated.machineId = machineId;
        updated.machine = machine.name;
      }
    }
    // What the move changed, field by field, so a host holding its own copy
    // of the job (the desktop window) takes those and nothing else — an edit
    // it has not saved yet is not put back by the disk's older copy.
    const before = log[idx];
    const changed = {};
    for (const k of Object.keys(updated)) if (JSON.stringify(updated[k]) !== JSON.stringify(before[k])) changed[k] = updated[k];
    const removed = Object.keys(before).filter((k) => !(k in updated));
    log[idx] = updated;
    return {
      status: 200,
      body: { ok: true, order: { id: updated.id, status: updated.status, machineId: updated.machineId, machine: updated.machine } },
      store: settingsOut ? { ...cur, settings: settingsOut, printLog: log } : { ...cur, printLog: log },
      // `changed`, `removed` and `effects` are additions: a host reading only the first
      // four fields sees what it always saw.
      emit: { channel: 'lan-order-updated', payload: { id: orderId, status: updated.status, machineId: updated.machineId, machine: updated.machine, changed, removed, effects, settingsChanged: settingsOut ? changedKeys((cur && cur.settings) || {}, settingsOut) : {} } },
    };
  }

  /**
   * `POST /api/orders/:id/approve` — the owner (or a token holding
   * `orders:write`) approves a quote, by the customer page's own rule.
   *
   * AN EXPIRED QUOTE IS 410. The route used to fall through for one: it
   * answered 200 `ok` with the quote unchanged, because the write refused it
   * and the answer did not look.
   */
  function orderApprove(cur, orderId, ctx) {
    const probe = { ...cur, printLog: [...list(cur, 'printLog')] };
    const result = QuotePage().applyQuoteApprovalToStore(probe, orderId, ctx && ctx.nowIso);
    if (!result) return err(404, 'Order not found');
    if (result.error === 'expired') return err(410, 'Quote has expired');
    if (result.error === 'cannot_approve') return err(409, 'Quote cannot be approved in its current state');
    const approved = result.order;
    // THE YES IS WHEN THE INVOICE IS NUMBERED (#3166 review): given here,
    // inside the write and on the newest book, by the one rule every path
    // uses (lib/order-new.js ensureInvoiceNumber: once, never a second number,
    // nothing for a job that was never a quote). The desktop used to leave it
    // to its window, so an approval with no window open stayed unnumbered;
    // the Mac's own write (applyQuoteApproval) numbers it itself.
    let settingsOut = null;
    const N = OrderNew();
    if (N && typeof N.ensureInvoiceNumber === 'function') {
      const next = deepCopy((cur && cur.settings) || {});
      const year = new Date(ctx && ctx.nowIso ? ctx.nowIso : nowOf(ctx)).getFullYear();
      if (N.ensureInvoiceNumber(approved, next, year, probe.printLog, list(cur, 'clients')) != null) {
        settingsOut = next;
        probe.settings = next;
      }
    }
    return {
      status: 200,
      body: { ok: true, order: { id: approved.id, status: approved.status, quoteAcceptedAt: approved.quoteAcceptedAt,
        invoiceNumber: approved.invoiceNumber || approved.invoiceNum || null } },
      store: probe,
      order: approved,
      emit: {
        channel: 'lan-order-updated',
        payload: {
          id: orderId, status: approved.status, clientApprovedAt: approved.clientApprovedAt,
          quoteAcceptedAt: approved.quoteAcceptedAt, quoteApproved: true,
          settingsChanged: settingsOut ? changedKeys((cur && cur.settings) || {}, settingsOut) : {},
        },
      },
    };
  }

  /**
   * `POST /api/inventory` — a roll booked in at the shelf, made by the shelf's
   * own rule (`lib/spool-edit.js`) so it is the same object as one typed at
   * the desk. `ctx`: `{ id, today, nowMs }`.
   */
  function inventoryCreate(cur, raw, ctx) {
    const rawSpool = cleanBody(raw);
    if (!rawSpool) return err(400, 'Invalid inventory payload');
    const wire = pickLanSpoolFields(rawSpool);
    const settingsNow = (cur && cur.settings) || {};
    const today = todayOf(ctx);
    // A full roll arrives with one weight sent three times; a part-used one
    // with two. `weightTotal` is what it weighed on arrival; `weightRemaining`
    // is what is left.
    const arrived = wire.weightTotal ?? wire.weight ?? wire.weightRemaining;
    const left = wire.weightRemaining ?? wire.weightTotal ?? wire.weight;
    const made = SpoolEdit().newSpool({
      material: wire.material, cost: wire.cost, weight: arrived,
      color: wire.color || wire.colour, materialType: wire.materialType, lot: wire.lot,
    }, { id: (ctx && ctx.id) || lanId('spool', ctx), today, activeLocation: settingsNow.activeLocationId });
    if (made.refused) return err(400, 'A spool needs a material');
    const spool = made.spool;
    // A scratch settings object: `applyEdit` teaches the colour library by
    // MUTATING what it is handed, and the library is merged below.
    const { colourAdded } = SpoolEdit().applyEdit(spool, {
      weight: left, printTemp: wire.printTemp, bedTemp: wire.bedTemp,
      colourVariant: wire.colourVariant, reorderPoint: wire.reorderPoint,
    }, { today, settings: {} });
    for (const key of ['brand', 'vendor', 'notes', 'filament', 'sku', 'barcode']) {
      if (wire[key] !== undefined) spool[key] = wire[key];
    }
    // `weight` is the store's word for what is left; `remaining` and
    // `weightRemaining` are the companion's. All three say the same thing.
    spool.remaining = spool.weight;
    spool.weightRemaining = spool.weight;
    spool.spoolWeight = Math.max(spool.spoolWeight, spool.weight);
    spool.weightTotal = spool.spoolWeight;
    spool.addedAt = isoOf(ctx);
    const next = { ...cur, inventory: [...list(cur, 'inventory'), spool] };
    if (colourAdded) {
      const settings = { ...settingsNow };
      const library = { ...(settings.filamentColours || {}) };
      const known = library[spool.material] || [];
      if (!known.includes(colourAdded)) {
        library[spool.material] = [...known, colourAdded];
        settings.filamentColours = library;
        next.settings = settings;
      }
    }
    return { status: 201, body: { ok: true, spool }, store: next, emit: { channel: 'lan-spool-added', payload: spool } };
  }

  /** `PATCH /api/inventory/:id` — a spool reweighed: `{ remaining }` or `{ weightRemaining }`. */
  function inventoryPatch(cur, spoolId, raw, ctx) {
    if (!spoolId || String(spoolId).includes('..')) return err(400, 'Invalid spool ID');
    const parsed = cleanBody(raw) || {};
    const remaining = parsed.remaining ?? parsed.weightRemaining;
    if (remaining === undefined || remaining === null || Number.isNaN(Number(remaining))) return err(400, 'remaining is required');
    const grams = Math.max(0, Math.min(50000, Math.round(Number(remaining))));
    const inv = [...list(cur, 'inventory')];
    const i = inv.findIndex((s) => s && s.id === spoolId);
    if (i === -1) return err(404, 'Spool not found');
    // What is LEFT, in all three of its names — `weight` is what every piece
    // of arithmetic reads, and the one this endpoint once forgot to write.
    const next = deepCopy(inv[i]);
    SpoolEdit().applyEdit(next, { weight: grams }, { today: todayOf(ctx) });
    next.remaining = next.weight;
    next.weightRemaining = next.weight;
    inv[i] = next;
    return { status: 200, body: { ok: true, spool: next }, store: { ...cur, inventory: inv }, emit: { channel: 'lan-spool-updated', payload: next } };
  }

  /** `DELETE /api/inventory/:id`. */
  function inventoryDelete(cur, spoolId) {
    if (!spoolId || String(spoolId).includes('..')) return err(400, 'Invalid spool ID');
    const inv = list(cur, 'inventory');
    const removed = inv.find((s) => s && s.id === spoolId);
    if (!removed) return err(404, 'Spool not found');
    return {
      status: 200,
      body: { ok: true, id: spoolId, spool: removed },
      store: { ...cur, inventory: inv.filter((s) => !(s && s.id === spoolId)) },
      emit: { channel: 'lan-spool-deleted', payload: { id: spoolId } },
    };
  }

  const WAITING_STATUSES = ['active', 'reminded', 'declined'];

  /** `YYYY-MM-DD`, and a day the calendar has (no 2026-02-30). */
  function isCalendarDay(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  }

  /**
   * `PATCH /api/waiting-list/:id` — `{ status }`. A DECLINED entry leaves the
   * list for `waitingListHistory`, stamped `declinedAt`; every reader handles
   * both shapes (`lib/intake-view.js`). The entry leaving `waitingList` is a
   * delete as far as sync is concerned, and each app's write path tombstones
   * it, so a stale copy on another device cannot bring it back.
   */
  function waitingListPatch(cur, itemId, raw, ctx) {
    const parsed = cleanBody(raw) || {};
    const { status } = parsed;
    if (!WAITING_STATUSES.includes(status)) return err(400, 'Invalid status');
    // When to remind the customer — the field the desktop's own editor writes
    // (renderer/waiting-list.js, lib/intake-queue.js saveItem): a calendar day,
    // `YYYY-MM-DD`, or '' to clear it. Absent leaves it alone.
    const hasReminder = Object.prototype.hasOwnProperty.call(parsed, 'reminderDate');
    let reminderDate;
    if (hasReminder) {
      const r = parsed.reminderDate;
      if (r === null || r === '') reminderDate = '';
      else if (typeof r === 'string' && isCalendarDay(r.trim())) reminderDate = r.trim();
      else return err(400, 'Invalid reminderDate');
    }
    const entries = [...list(cur, 'waitingList')];
    const i = entries.findIndex((w) => w && w.id === itemId);
    if (i === -1) return err(404, 'Waiting list item not found');
    let next;
    if (status === 'declined') {
      next = {
        ...cur,
        waitingListHistory: [...list(cur, 'waitingListHistory'), { ...entries[i], status: 'declined', declinedAt: isoOf(ctx) }],
        waitingList: entries.filter((w) => !(w && w.id === itemId)),
      };
    } else {
      entries[i] = { ...entries[i], status };
      if (hasReminder) entries[i].reminderDate = reminderDate;
      next = { ...cur, waitingList: entries };
    }
    // `entry` (as it now stands) and `declined` let a host holding its own
    // copy of the list take the change rather than save over it.
    const entry = status === 'declined'
      ? next.waitingListHistory[next.waitingListHistory.length - 1]
      : next.waitingList[i];
    return { status: 200, body: { ok: true }, store: next, emit: { channel: 'lan-waiting-updated', payload: { id: itemId, status, entry, declined: status === 'declined' } } };
  }

  /**
   * `POST /api/waste` — a failed print, logged at the machine. With
   * `deduct`, the grams come off the first spool of that material, computed
   * on `cur` so a second deduction never undoes the first.
   */
  function wasteCreate(cur, raw, ctx) {
    const body = cleanBody(raw);
    if (!body) return err(400, 'Invalid waste payload');
    const material = str(body.material, 200);
    if (!material) return err(400, 'Material is required');
    const entry = {
      id: (ctx && ctx.id) || lanId('w', ctx),
      date: todayOf(ctx),
      material,
      failureType: QcFailure() && QcFailure().canonicalFailureType ? QcFailure().canonicalFailureType(str(body.failureType, 60)) : (str(body.failureType, 60) || 'other'),
      weight: pos(body.weight),
      cost: pos(body.cost),
      reason: str(body.reason),
      notes: str(body.notes),
      orderId: str(body.orderId, 128) || null,
      machineId: str(body.machineId, 128) || null,
    };
    const next = { ...cur, wasteLog: [entry, ...list(cur, 'wasteLog')] };
    let deducted = null;
    if (body.deduct && entry.weight > 0) {
      const inv = [...list(cur, 'inventory')];
      const i = inv.findIndex((f) => f && f.material === material);
      if (i !== -1) {
        inv[i] = { ...inv[i], weight: Math.max(0, (+inv[i].weight || 0) - entry.weight) };
        next.inventory = inv;
        deducted = { id: inv[i].id, weight: inv[i].weight };
      }
    }
    return { status: 201, body: { ok: true, entry, deducted }, store: next, emit: { channel: 'lan-waste-logged', payload: { entry, deducted } } };
  }

  // ── The printer webhook ─────────────────────────────────────────────────

  /** What a printer (OctoPrint, Moonraker, a plugin) says happened, as one of three events. */
  function normalizePrinterEvent(body) {
    const b = body || {};
    if (typeof b.topic === 'string') {
      const t = b.topic.toLowerCase();
      if (t.includes('done') || t.includes('finished') || t.includes('complete')) return 'print_done';
      if (t.includes('started') || t.includes('start')) return 'print_started';
      if (t.includes('cancel') || t.includes('fail') || t.includes('error')) return 'print_cancelled';
    }
    if (typeof b.event === 'string') {
      const e = b.event.toLowerCase();
      if (e.includes('done') || e.includes('complete') || e.includes('finish')) return 'print_done';
      if (e.includes('start')) return 'print_started';
      if (e.includes('cancel') || e.includes('fail') || e.includes('error')) return 'print_cancelled';
      return b.event;
    }
    if (typeof b.state === 'string') {
      const s = b.state.toLowerCase();
      // Not 'standby': a printer that was switched on, or idles after a cancel, has finished nothing.
      if (s === 'complete' || s === 'completed') return 'print_done';
      if (s === 'printing') return 'print_started';
      if (s === 'cancelled' || s === 'error') return 'print_cancelled';
    }
    return null;
  }

  /** Every file name a printer's message carries, as the last part of its path in small letters: OctoPrint's
   *  `extra` and `job.file`, Moonraker's `filename` and `print_stats`, or a plain `file` / `path`. */
  const fileLeaf = (v) => (typeof v === 'string' ? v.trim().toLowerCase().split(/[\\/]/).pop() || '' : '');
  function printerEventFiles(body) {
    const at = (o, ...path) => path.reduce((x, k) => (x && typeof x === 'object' ? x[k] : undefined), o);
    const names = ['filename', 'file', 'path'].map((k) => at(body, k))
      .concat(at(body, 'file', 'name'), at(body, 'file', 'path'), at(body, 'extra', 'name'), at(body, 'extra', 'path'),
        at(body, 'job', 'file', 'name'), at(body, 'job', 'file', 'path'), at(body, 'print_stats', 'filename'));
    return [...new Set(names.map(fileLeaf).filter(Boolean))];
  }
  /** What a job calls its file: what Khayt named it on THIS printer when it sent it, then what its parts say. */
  function jobFiles(job, machineId) {
    const rows = (v) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object');
    return rows(job.printRuns).filter((r) => String(r.machineId || '') === machineId).map((r) => fileLeaf(r.sentAs) || fileLeaf(r.file))
      .concat(rows(job.parts).map((p) => fileLeaf(p.fileRef))).filter(Boolean);
  }
  // Only endings a print file has: "bracket.v2" is a whole name.
  const stem = (name) => name.replace(/\.(gcode\.3mf|gcode|bgcode|3mf|stl)$/, '');
  /** A file's name for comparing: its first 255 characters (code points), `%20` read, small letters, no ending (".stl.3mf" is
   *  one too), no copy mark " (2)", and one space for any run of space, _ and -. */
  const plainName = (name) => [...String(name).slice(0, 510)].slice(0, 255).join('').replace(/(%[0-9a-f]{2})+/gi, (x) => { try { return decodeURIComponent(x); } catch (_) { return x; } })
    .normalize('NFC').toLowerCase().trim().replace(/(\.(gcode|bgcode|gco|g|3mf|stl|step|stp|obj|amf))+$/, '')
    .replace(/[\s_-]+/g, ' ').trim().replace(/ \(\d+\)$/, '');
  /** "plate_1", "20261224", or the short name an old printer makes of any file ("CUSTOM~1.GCO", eight characters at most) names no model. */
  const saysNothing = (name) => /^(plate ?\d+|[\d ]*)$/.test(plainName(name)) || /^(?=[^.]{1,8}\.)[^.\s~]+~\d+\.gco$/i.test(name);
  const letterOrDigit = (code) => code >= 0 && /[\p{L}\p{M}\p{N}]/u.test(String.fromCodePoint(code));
  /**
   * Could the printer's file be this job's? Both are plainName's. A slicer adds to the model's name, before or
   * after it ("body 0.2mm pla", "ce3pro body"), and never shortens it: so the job's whole name inside the printer's,
   * no letter or digit beside it. Or the printer cut a long name off: 12 characters at least, and the job's begins with them.
   */
  function nameFits(job, printer) {
    if (job === printer || ([...printer].length >= 12 && job.startsWith(printer))) return true;
    for (let i = printer.indexOf(job); i >= 0; i = printer.indexOf(job, i + 1)) {
      const before = /[\udc00-\udfff]/.test(printer[i - 1] || '') ? i - 2 : i - 1, after = i + job.length;
      if (!(i && letterOrDigit(printer.codePointAt(before))) && !(after < printer.length && letterOrDigit(printer.codePointAt(after)))) return true;
    }
    return false;
  }
  /** true or false, or null when one of the two names no model at all. */
  function filesFit(jobs, printers) {
    const [j, p] = [jobs, printers].map((l) => l.filter((x) => !saysNothing(x)).map(plainName));
    return j.length && p.length ? j.some((x) => p.some((y) => nameFits(x, y))) : null;
  }

  /**
   * WHICH job a printer's message is about (Dev Hub, Dec 24 2026). It was the first in the book's order, and a
   * repeated "printing" moved one more job each time: the wrong job got the stock and the time.
   *   1. the one job that names the file; the same name with another ending counts when none has it exactly. A start
   *      of a file that a job already printing there names is a repeat, or a print that goes on: nothing;
   *   2. else, for a start with nothing printing, a job on hold here whose file it is, unless a waiting one's it is too: `held`. It is never moved, a hold can be
   *      for a payment: Today says so (lib/attention.js), and doesn't ask about a job that only waits;
   *   3. else the only job it can be, unless both the message and that job name a file and they don't fit (nameFits):
   *      a test print is no customer's job;
   *   4. else none, and `unsure` says which it could be (Today asks, lib/attention.js).
   * A start with a job already printing there changes nothing, unless a waiting job names the file.
   * @returns {{ job: object|null, unsure: string[], held?: string }}  the ids it could be, when nobody can tell
   */
  function printerEventJob(log, machines, machineId, event, body) {
    const id = String(machineId || ''), all = (Array.isArray(machines) ? machines : []).filter((m) => m && typeof m === 'object');
    // By the machine's name only where a job has no machine id, and never when two machines share that name.
    const mine = all.find((m) => m.id === machineId), name = mine && mine.name && all.filter((m) => m.name === mine.name).length === 1 ? mine.name : '';
    const here = (Array.isArray(log) ? log : []).filter((o) => o && typeof o === 'object' && o.id
      && (o.machineId ? String(o.machineId) === id : !!name && o.machine === name));
    const starts = event === 'print_started';
    const could = here.filter((o) => (starts ? !o.status || o.status === 'pending' || o.status === 'queued' : o.status === 'printing'));
    const files = printerEventFiles(body);
    const printing = starts ? here.filter((o) => o.status === 'printing') : [];
    const by = (same) => could.concat(printing).filter((o) => jobFiles(o, id).some((f) => files.some((x) => same(f, x))));
    const exact = by((a, b) => a === b), alike = exact.length ? exact : by((a, b) => !!stem(a) && stem(a) === stem(b));
    if (alike.some((o) => printing.includes(o))) return { job: null, unsure: [] };
    if (alike.length === 1) return { job: alike[0], unsure: [] };
    if (printing.length) return { job: null, unsure: [] };
    const fits = (o) => filesFit(jobFiles(o, id), files) === true;
    // "plate_1" on hold is named only when nothing waits: it says nothing about whose it is.
    const held = starts && !alike.length && !could.some(fits)
      ? here.find((o) => o.status === 'on_hold' && (fits(o) || (!could.length && jobFiles(o, id).some((f) => files.some((x) => stem(f) === stem(x)))))) : null;
    if (held) return { job: null, unsure: [], held: String(held.id) };
    if (could.length === 1 && filesFit(jobFiles(could[0], id), files) !== false) return { job: could[0], unsure: [] };
    return { job: null, unsure: (alike.length ? alike : could).map((o) => String(o.id)) };
  }

  /**
   * `POST /api/webhook/printer/:machineId` — moves the job it is about (printerEventJob) through the status
   * rule, as a move on the board does (timer, history). Always 200 `{ ok, event, advanced }`. When nobody can
   * tell which job it is, none moves: `unsure: true`, and the machine keeps `printUnsure { event, at, jobs, file?, held? }`,
   * which Today shows while all of `jobs` still stand where they stood. `held: true`: `jobs` is the one on hold whose file it is.
   */
  function printerEvent(cur, machineId, raw, ctx) {
    const parsed = cleanBody(raw) || {};
    const event = normalizePrinterEvent(parsed);
    const machine = list(cur, 'machines').find((m) => m && m.id === machineId);
    let advanced = null, unsure = false;
    let store, emit;
    if (event === 'print_done' || event === 'print_started' || event === 'print_cancelled') {
      const to = event === 'print_done' ? 'post' : event === 'print_started' ? 'printing' : 'on_hold';
      const log = [...list(cur, 'printLog')];
      const found = printerEventJob(log, list(cur, 'machines'), machineId, event, parsed);
      const i = found.job ? log.indexOf(found.job) : -1;
      const jobs = found.held ? [found.held] : found.unsure;
      unsure = jobs.length > 0;
      if (unsure && machine) {
        const was = machine.printUnsure, file = printerEventFiles(parsed)[0];
        // A printer that repeats itself every few seconds writes nothing new; the same question ten minutes later is a new one.
        const age = was ? nowOf(ctx) - Date.parse(was.at) : NaN;
        if (!(age >= 0 && age < 600000) || was.event !== event || !!was.held !== !!found.held || JSON.stringify(was.jobs) !== JSON.stringify(jobs)) {
          const printUnsure = Object.assign({ event, at: new Date(nowOf(ctx)).toISOString(), jobs }, file ? { file: file.slice(0, 120) } : {}, found.held ? { held: true } : {});
          store = { ...cur, machines: list(cur, 'machines').map((m) => (m === machine ? { ...m, printUnsure } : m)) };
          emit = { channel: 'lan-book-updated', payload: { collections: ['machines'] } };
        }
      }
      if (i !== -1) {
        const from = log[i].status || 'pending';
        const moved = deepCopy(log[i]);
        OrderStatus().apply(moved, to, { now: nowOf(ctx) });
        log[i] = moved;
        store = { ...cur, printLog: log };
        advanced = { id: moved.id, from, to, project: moved.project };
        emit = { channel: 'lan-kanban-advanced', payload: advanced };
      }
    }
    const out = { status: 200, body: Object.assign({ ok: true, event, advanced }, unsure ? { unsure: true } : {}) };
    if (store) { out.store = store; out.emit = emit; }
    return out;
  }

  /**
   * `POST /api/quote` — cost one part from the phone, with the shop's own
   * maths (`calculator-cost.js`, `pricing.js`) against the live book, so the
   * phone can never quote a different number from the computer it is paired
   * to. Cost, the price tier that applies, and cost → price by the same
   * function the calculator screen calls. Reads only.
   *
   * The desktop's server has carried this inline since the phone could ask;
   * the Mac did not serve it at all, so the phone's "ask the Mac" calculator
   * always failed there (the Nov 10 2026 review). This is that route's rule,
   * for both to call.
   *
   * `ctx.overheadPerHour` is the shop's fixed costs per print hour when the
   * caller has already worked it out; otherwise `public-quote.js` resolves it
   * from the book for `ctx.today`.
   */
  function quotePart(store, raw, ctx) {
    const part = cleanBody(raw);
    if (!part) return err(400, 'Invalid part payload');
    const Cost = req('KhaytCalculatorCost', './calculator-cost.js');
    const Pricing = req('KhaytPricing', './pricing.js');
    if (!Cost || !Pricing) return err(500, 'Could not cost this part');
    try {
      const book = store || {};
      const c = ctx || {};
      const settings = book.settings || {};
      const costCtx = { inventory: book.inventory || [], settings };
      const qty = Math.max(1, Math.min(100000, +part.qty || 1));
      // A part being quoted is new: prep once, post per piece (labourPerLine).
      const unitCost = Cost.computePartBaseCost(Object.assign({}, part, { qty, labourPerLine: true }), costCtx);
      const breakdown = Cost.computePartBreakdown(Object.assign({}, part, { qty, labourPerLine: true }), costCtx);
      const tier = Pricing.activePriceTier(part.priceTiers, qty);
      let overheadPerHour = 0;
      if (!tier) {
        if (Number.isFinite(+c.overheadPerHour) && c.overheadPerHour != null) overheadPerHour = Math.max(0, +c.overheadPerHour);
        else {
          const PQ = req('KhaytPublicQuote', './public-quote.js');
          if (PQ && PQ.overheadPerHourFor) {
            // `todayOf`, not `localDay()`: with no argument that is
            // `new Date(undefined)` and the day came out "NaN-NaN-NaN".
            overheadPerHour = PQ.overheadPerHourFor(book, todayOf(c));
          }
        }
      }
      const price = Pricing.quoteTotal({
        baseCost: unitCost * qty,
        qty,
        margin: part.margin,
        overheadPerHour,
        printHours: tier ? 0 : Math.max(0, +part.printTime || 0) * qty,
        priceTier: tier,
        discountPct: part.discountPct,
        rushEnabled: !!part.rush,
        rushPct: settings.rushFeePct == null ? 25 : settings.rushFeePct,
        shippingCost: part.shippingCost,
        extraLines: part.extraLines,
      });
      const round = (n) => Math.round((Number.isFinite(n) ? n : 0) * 10000) / 10000;
      return { status: 200, body: {
        ok: true,
        qty,
        unitCost: round(unitCost),
        totalCost: round(unitCost * qty),
        breakdown: {
          material: round(breakdown.material), machine: round(breakdown.machine),
          labor: round(breakdown.labor), buffer: round(breakdown.buffer),
        },
        priceTier: tier ? { minQty: +tier.minQty, pricePerUnit: +tier.pricePerUnit } : null,
        price: {
          beforeDiscount: round(price.priceBeforeDiscount), discount: round(price.discountAmount),
          subtotal: round(price.subtotal), rushFee: round(price.rushFee), shipping: round(price.shipping),
          extras: round(price.extras), overhead: round(price.overhead), total: round(price.total),
        },
        currency: settings.currency || null,
      } };
    } catch (_) {
      return err(400, 'Could not cost this part');
    }
  }

  /**
   * POST /api/printer/{id}/bed-clear: a person saying the plate is empty
   * (docs/LAN_API.md; the Mac's Shop+PhonePrinter). The same write as the
   * desk's "Bed is clear" button: `bedClearedAt` stamped now. The shared rules
   * read it (auto-dispatch, waiting-at-machine). Not refused while printing:
   * a stamp older than the print's end is ignored by them. A retired printer
   * is not "in use", so it is not found.
   */
  function machineBedClear(cur, machineId, ctx) {
    const machines = Array.isArray(cur && cur.machines) ? cur.machines : [];
    const i = machines.findIndex((m) => m && typeof m === 'object' && m.id === machineId);
    const m = i === -1 ? null : machines[i];
    const retired = m && (String(m.status || '') === 'retired' || !!String(m.retiredAt || ''));
    if (!machineId || !m || retired) return { status: 404, body: { ok: false, reason: 'not-found' } };
    const at = new Date(Number.isFinite(ctx && ctx.nowMs) ? ctx.nowMs : Date.now()).toISOString();
    const next = machines.slice();
    next[i] = { ...m, bedClearedAt: at };
    return {
      status: 200, body: { ok: true, bedClearedAt: at }, store: { ...cur, machines: next },
      emit: { channel: 'lan-machine-bed-cleared', payload: { id: machineId, bedClearedAt: at } },
    };
  }

  /* ── PRINTED OUTSIDE KHAYT, FROM A PHONE (Figma page 29, frame 6) ──────────
   *
   * The phone cannot reach a printer, so the computer reads the printer's own
   * history for it. Both routes are for a signed, enrolled phone only, and
   * the phone never hands over a path or a URL: it names a machine, a print
   * (the printer's own job id) and an order, and the HOST re-reads the
   * history and camera folder itself and matches the time-lapse
   * (lib/printed-outside.js prints → lib/webcam.js matchTimelapse). These
   * rules are pure: the host does the two GETs and passes the list in.
   *
   * GET  /api/machines/:id/history         → historyTarget, then historyBody
   * POST /api/orders/:id/printed-outside   → printedOutside
   */

  /** The machine a history may be read from, or the answer refusing it. */
  function historyTarget(store, machineId) {
    const PO = PrintedOutside();
    if (!PO) return { status: 404, body: { error: 'Not found' } };
    const id = wireId(machineId);
    const m = id ? list(store, 'machines').find((x) => x && x.id === id) : null;
    const MS = req('KhaytMachineStatus', './machine-status.js');
    if (!m || (MS && MS.isRetired(m))) return { status: 404, body: { error: 'Machine not found' } };
    if (!PO.historyPrinters([m]).length) {
      return { status: 409, body: { error: 'This printer does not keep a history Khayt can read. Klipper printers (Moonraker) do, while in service.', code: 'no-history' } };
    }
    return { machine: m };
  }

  /**
   * What the phone is told of a printer's recent prints: the ended ones,
   * newest first, each time-lapse by its SIZE only (never a name or a path).
   *   { prints: [{ id, filename, status, endedAt: ISO|null, durationS: int|null, timelapse: { sizeBytes }|null }] }
   */
  function historyBody(prints) {
    const out = (Array.isArray(prints) ? prints : []).map((p) => ({
      id: String(p.id),
      filename: String(p.filename),
      status: String(p.status),
      endedAt: Number.isFinite(p.endedAt) ? new Date(p.endedAt * 1000).toISOString() : null,
      durationS: Number.isFinite(p.seconds) ? Math.round(p.seconds) : null,
      timelapse: p.lapse ? { sizeBytes: Number.isFinite(Number(p.lapse.bytes)) && p.lapse.bytes != null ? Math.round(Number(p.lapse.bytes)) : null } : null,
    }));
    return { status: 200, body: { prints: out } };
  }

  /**
   * POST /api/orders/:id/printed-outside {machineId, historyId, finish}: keep
   * a print from the printer's history with this order. ONE write: the
   * printer on the job, the time-lapse when the job has none, and, when
   * `finish`, the ordinary move to completed (orderPatch: the same gate and
   * effects as any status move from the phone).
   *
   * @param ctx.prints  the host's FRESH read of that machine (lib/printed-outside.js prints)
   * @param ctx.nowMs
   */
  function printedOutside(cur, orderId, raw, ctx) {
    const PO = PrintedOutside();
    if (!PO) return { status: 404, body: { error: 'Not found' } };
    const body = cleanBody(raw) || {};
    const log = list(cur, 'printLog');
    const job = log.find((o) => o && o.id === orderId);
    if (!job) return err(404, 'Order not found');
    if (PO.NOT_FOR.indexOf(String(job.status || '')) >= 0) {
      return { status: 409, body: { error: 'A quote, or a cancelled, shipped or delivered job, cannot be given a print.', code: 'not-for-this-job' } };
    }
    if (typeof body.finish !== 'undefined' && typeof body.finish !== 'boolean') return err(400, 'finish must be true or false');
    const target = historyTarget(cur, body.machineId);
    if (!target.machine) return target;
    const print = PO.printById(ctx && ctx.prints, body.historyId);
    if (!print) {
      return { status: 409, body: { error: 'That print is not in the printer\'s recent history any more.', code: 'not-in-history' } };
    }
    const S = OrderStatus();
    const finish = body.finish === true && !(S && S.isFinished(job));
    const r = orderPatch(cur, orderId, finish ? { machineId: target.machine.id, status: 'completed' } : { machineId: target.machine.id }, ctx);
    if (!r.store) return r;
    // The time-lapse, in the same write, only when the job has none yet.
    const record = !job.printerTimelapse && print.lapse
      ? PO.record(target.machine.id, print.lapse, new Date(nowOf(ctx)).toISOString()) : null;
    if (record) {
      const next = r.store.printLog.slice();
      const i = next.findIndex((o) => o && o.id === orderId);
      next[i] = Object.assign({}, next[i], { printerTimelapse: record });
      r.store = Object.assign({}, r.store, { printLog: next });
      r.emit.payload.changed = Object.assign({}, r.emit.payload.changed, { printerTimelapse: record });
    }
    r.body = Object.assign({}, r.body, { timelapseKept: !!record });
    return r;
  }

  // ── THE MANAGER PHONE'S ROUTES (Dec 3, manager-routes-contract.md) ──────
  //
  // A phone without `book:write` cannot send its edits as whole records
  // (/api/store/deltas is the owner's). Each edit it used to make in the book
  // has a route here instead, gated by `lib/device-roles.js` and running the
  // rule the owner's phone and the desk already run.

  /** The effects a LAN caller's host runs: none of the desk's own (toasts, render, save). */
  const forHost = (effects) => (effects || []).filter((e) => e && e.type
    && e.type !== 'save' && e.type !== 'render' && e.type !== 'number' && !/^toast/.test(e.type));

  /** Who did it, as the host verified it — never taken from the body. */
  const actorOf = (ctx) => ({
    device: (ctx && ctx.actor && typeof ctx.actor.device === 'string') ? ctx.actor.device.slice(0, 128) : null,
    role: (ctx && ctx.actor && typeof ctx.actor.role === 'string') ? ctx.actor.role.slice(0, 16) : null,
  });

  const PAYMENT_AUDIT_MAX = 50;
  /**
   * Money to the JOB's own minor unit (iPhone week-52 review): a KWD, BHD or OMR job owing 10.345 is
   * paid 10.345, not 10.35. The places are the payment rule's (`minorDigitsOf`: the job's currency,
   * else its customer's, else the shop's), so this route and the owner's sheet agree. Two places, the
   * same sum as before for every two-place shop.
   */
  const placesOf = (P, order, ctx) => {
    const d = P && typeof P.minorDigitsOf === 'function' ? P.minorDigitsOf(order, ctx) : 2;
    return Number.isInteger(d) && d >= 0 && d <= 3 ? d : 2;
  };
  const toPlaces = (n, d) => { const u = Math.pow(10, d); return Math.round(n * u) / u; };

  /**
   * `POST /api/orders/:id/payment` — `{ totalPaid, method }`, `invoicing:write`.
   *
   * `totalPaid` is the order's NEW total received, as the phone's payment sheet
   * sends it, and the rule is `KhaytOrderPayment.recordPayment`. Three limits
   * the owner's own sheet does not have (Dev Hub, Dec 3):
   *   - MORE money only. A total at or below what is already paid would be a
   *     refund or a correction, which is the owner's (the credit route), so
   *     it is `400 positive_only` and nothing changes.
   *   - Not past what is due. A total above the order's cash due is
   *     `409 over_balance` with the balance, never capped in silence.
   *   - Who recorded it: `paymentAudit` on the order gains `{ at, device,
   *     role, added, total, method }` from the host's verified actor.
   */
  function orderPayment(cur, orderId, raw, ctx) {
    const body = cleanBody(raw) || {};
    // THE AMOUNT ADDED, not a new total (#2941's read, D2). Two phones holding
    // stale copies each sent the total THEY worked out (20 → 70, 20 → 90), and
    // the second overwrote the first: 90 recorded where 140 was received. The
    // money is added to what the LIVE book holds, inside the locked write. The
    // old shape is refused outright, so it can never be read the old way.
    if (Object.prototype.hasOwnProperty.call(body, 'totalPaid')) {
      return { status: 400, body: { error: 'Send the amount received now, as amount; totalPaid is no longer read.', code: 'amount_required' } };
    }
    const added = Number(body.amount);
    if (typeof body.amount !== 'number' || !Number.isFinite(added)) return err(400, 'amount must be a number');
    if (!(added > 0)) {
      return { status: 400, body: { error: 'A payment adds money. A refund is recorded by the owner.', code: 'positive_only' } };
    }
    const method = str(body.method, 40) || null;
    const log = [...list(cur, 'printLog')];
    const idx = log.findIndex((o) => o && o.id === orderId);
    if (idx === -1) return err(404, 'Order not found');
    const P = OrderPayment();
    if (!P) return err(500, 'Payment rules are not loaded');
    const settings = (cur && cur.settings) || {};
    const before = log[idx];
    // With the customers (#3159 review): a customer-currency job at its own digits, its carry counted.
    const clients = list(cur, 'clients');
    const d = placesOf(P, before, { settings, clients });
    const cents = (n) => toPlaces(n, d);
    // The payment as recorded, to the job's places: the one figure the total is built from and the
    // audit says (Fable on #3509, L1).
    const add = cents(added);
    if (!(add > 0)) {
      return { status: 400, body: { error: 'A payment adds money. A refund is recorded by the owner.', code: 'positive_only' } };
    }
    if (before.voidedAt || before.creditedAt || before.status === 'cancelled') {
      return { status: 409, body: { error: 'This job is cancelled or credited.', code: 'not_payable' } };
    }
    // What the job holds, as stored, and only the sum rounded (Fable on #3509, L3): a stored figure off
    // the grid (JPY 100.4) is not rounded down before the payment is added to it.
    const paid = Math.max(0, Number(before.paidAmount) || 0);
    const total = cents(paid + add);
    // Unrounded (cashDueRaw), then to the job's places: cashDue rounds to two, so a KWD job owing
    // 10.345 had a ceiling of 10.35 and took a fils more than it was owed.
    const dueRaw = typeof P.cashDueRaw === 'function' ? P.cashDueRaw(before, { settings, clients, orders: log }).cash
      : P.cashDue(before, { settings, clients, orders: log }).cash;
    const due = cents(dueRaw);
    if (total > due) {
      return { status: 409, body: { error: 'More than is owed on this job.', code: 'over_balance', balance: cents(Math.max(0, due - paid)) } };
    }
    const updated = deepCopy(before);
    // What settles an order paid at the store has the store's day, as the button does.
    const day = total >= due && P.storePaidDay ? P.storePaidDay(before, { today: todayOf(ctx) }) : todayOf(ctx);
    const r = P.recordPayment(updated, { amount: cents(total), method, paidAt: day }, { settings, clients, today: todayOf(ctx), now: nowOf(ctx), orders: log }) || {};
    if (r.refused) {
      return { status: 409, body: { error: 'A payment plan already recorded more than this.', code: r.refused, floor: r.floor } };
    }
    const who = actorOf(ctx);
    const audit = Array.isArray(updated.paymentAudit) ? updated.paymentAudit.slice() : [];
    // Its own id: what the host keys this payment's outward sends on.
    const paymentId = lanId('pay', ctx);
    // `total` what the job now holds, as recorded (Fable on #3509, L2): never above its paidAmount.
    audit.push({ id: paymentId, at: isoOf(ctx), device: who.device, role: who.role, added: add, total: updated.paidAmount, method });
    updated.paymentAudit = audit.slice(-PAYMENT_AUDIT_MAX);
    // A store order this settled is a job now (lib/order-payment.js filedAsJob): numbered here, in the same write.
    let next = null;
    if (r.filed) {
      const N = OrderNew();
      next = deepCopy(settings);
      if (N.ensureInvoiceNumber(updated, next, new Date(nowOf(ctx)).getFullYear(), log, clients) == null) next = null;
      if (N.hasInvoiceNumber(updated)) N.clearNumberPending(updated);
    }
    log[idx] = updated;
    const changed = {};
    for (const k of Object.keys(updated)) if (JSON.stringify(updated[k]) !== JSON.stringify(before[k])) changed[k] = updated[k];
    const removed = Object.keys(before).filter((k) => !(k in updated));
    return {
      status: 200,
      body: { ok: true, paymentId, order: { id: updated.id, paidAmount: updated.paidAmount, paymentStatus: updated.paymentStatus,
        ...(r.filed ? { status: updated.status, invoiceNumber: updated.invoiceNumber || null } : {}) } },
      store: { ...cur, printLog: log, ...(next ? { settings: next } : {}) },
      emit: { channel: 'lan-order-updated', payload: { id: orderId, paymentId, status: updated.status, machineId: updated.machineId, machine: updated.machine, changed, removed,
        ...(next ? { settingsChanged: changedKeys(settings, next) } : {}), effects: forHost(r.effects) } },
    };
  }

  /**
   * One job, changed on a copy by `change(copy)` and written back. `change`
   * returns `{ refuse }` (an error reply), `{ same: true }` (nothing to
   * write: 200 and no store), or `{ effects }`.
   */
  function rewriteJob(cur, orderId, change, reply) {
    const log = [...list(cur, 'printLog')];
    const idx = log.findIndex((o) => o && o.id === orderId);
    if (idx === -1) return err(404, 'Order not found');
    const before = log[idx];
    const updated = deepCopy(before);
    const r = change(updated) || {};
    if (r.refuse) return r.refuse;
    if (r.same) return { status: 200, body: { ok: true, unchanged: true, order: reply(before) } };
    const changed = {};
    for (const k of Object.keys(updated)) if (JSON.stringify(updated[k]) !== JSON.stringify(before[k])) changed[k] = updated[k];
    log[idx] = updated;
    return {
      status: 200,
      body: { ok: true, order: reply(updated) },
      store: { ...cur, printLog: log },
      emit: { channel: 'lan-order-updated', payload: { id: orderId, status: updated.status, machineId: updated.machineId, machine: updated.machine, changed, removed: [], effects: forHost(r.effects) } },
    };
  }
  const refused = (status, code, error, extra) => ({ refuse: { status, body: Object.assign({ error, code }, extra || {}) } });

  /** `POST /api/orders/:id/shipped` — `KhaytOrderStatus.markShipped`, `orders:write`. */
  function orderShipped(cur, orderId, ctx) {
    return rewriteJob(cur, orderId, (o) => {
      // Already in the post: no second stamp, no second history line, and so
      // no second "shipped" sent outward (#2941's read, D3) — the owner path's
      // first-ship edge (`Shop.shippedDeliveries`).
      if (o.shippedAt && o.status === 'completed' && !o.deliveredAt) return { same: true };
      const r = OrderStatus().markShipped(o, { now: nowOf(ctx) });
      if (!r.ok) return refused(409, (r.block && r.block.code) || 'not_shippable', 'This job cannot be marked shipped.');
      // The edge into shipped owes `order_shipped` (the desk's Ship dialog,
      // the Mac's `shippedDeliveries`); every host reads it from here.
      return { effects: (r.effects || []).concat([{ type: 'webhook', event: 'order_shipped' }]) };
    }, (o) => ({ id: o.id, status: o.status, shippedAt: o.shippedAt || null }));
  }

  /**
   * `POST /api/orders/:id/delivered` — `KhaytOrderStatus.markDelivered`, `orders:write` (J11 B2).
   * Handed over: `deliveredAt` on a finished job, the status left `completed`. Already delivered
   * is the same answer with `unchanged`, nothing written and nothing sent again.
   */
  function orderDelivered(cur, orderId, ctx) {
    return rewriteJob(cur, orderId, (o) => {
      if (o.deliveredAt && o.status === 'completed') return { same: true };
      const r = OrderStatus().markDelivered(o, { now: nowOf(ctx) });
      if (!r.ok) return refused(409, (r.block && r.block.code) || 'not_completed', 'Only a finished job can be marked delivered.');
      // What the desk's own Delivered does (#3409 review): the activity line, and the customer's
      // update, which runStatusEffects sends after its save. The host drops the save (forHost), so
      // the update is owed by name: recorded with the write (lib/lan-owed.js), sent by the window.
      // The Mac sends its WhatsApp from its own owed write (applyLanOwedWrite).
      return { effects: (r.effects || []).concat([{ type: 'customer_update' }]) };
    }, (o) => ({ id: o.id, status: o.status, deliveredAt: o.deliveredAt || null }));
  }

  /**
   * `POST /api/orders/:id/qc-fail` — `{ failureType, severity, reason, weight,
   * inspector, outcome }`, `orders:write`, a signed phone only (the host
   * checks that). The desktop's Fail QC, as ONE write: what may happen is
   * `KhaytQcFailure.plan` (its refusals, 400 / 409 with a `code`); then the
   * failure on the job, its waste row with the whole cost beside the filament
   * (`KhaytFailedPrintCost.costingFor`, from the book alone: this host keeps no
   * printer readings), the grams off the shelf (`KhaytQcFailure.record`), and
   * the ending: QC on, kept as a scrapped record (`KhaytReprint.markScrapped`);
   * QC off, back to Pending by the status move (`KhaytOrderStatus.apply`, its
   * history line noted 'QC failed'). Never cancelled. A reprint is not made
   * here: a new job is priced, and pricing stays at the computer.
   *
   * The `qc_failed` webhook first, as the desk fires it, then what the move owes.
   * The window takes the waste row and the spools that changed with the job
   * (app-boot.js onLanOrderUpdated), or its next save would write them back
   * without them.
   */
  function orderQcFail(cur, orderId, raw, ctx) {
    const Q = QcFailure();
    const S = OrderStatus();
    const R = Reprint();
    if (!Q || typeof Q.plan !== 'function' || !S || !R) return err(500, 'QC rules are not loaded');
    const log = [...list(cur, 'printLog')];
    const idx = log.findIndex((o) => o && o.id === orderId);
    if (idx === -1) return { status: 404, body: { error: 'Order not found', code: 'gone' } };
    const before = log[idx];
    const settings = (cur && cur.settings) || {};
    const gate = (o, to) => S.gate(o, to, { orders: log, settings });
    // The roster the pickers offer: the book's operators, absent `active` meaning active.
    const roster = list(cur, 'operators').filter((o) => o && o.active !== false && typeof o.id === 'string' && o.id).map((o) => o.id);
    const p = Q.plan(before, cleanBody(raw), { settings, gate, roster });
    if (!p.ok) {
      const body = { error: 'This job cannot be failed.', code: p.code };
      if (p.params) body.params = p.params;
      return { status: p.status, body };
    }
    const updated = deepCopy(before);
    const inventory = deepCopy(list(cur, 'inventory'));
    const wasteLog = [...list(cur, 'wasteLog')];
    const machines = list(cur, 'machines');
    const out = Q.record(updated, p.failure, {
      now: nowOf(ctx), today: todayOf(ctx), wasteId: lanId('WASTE', ctx),
      inventory, wasteLog, settings, machines, defaultReason: 'QC failed',
    });
    const FC = FailedCost();
    if (FC && typeof FC.costingFor === 'function' && out && out.waste) {
      const { costing } = FC.costingFor(updated, { machines, settings, inspected: true });
      FC.attach(out.waste, updated, costing, { machine: costing.machine || null, preset: null, settings: costing.settings || null });
    }
    // `newStatus: 'qc'`: the inspection failed in QC. The hooks run after the move, and a
    // requeued job is Pending by then; the desk and the Mac both report 'qc' (Fable on #3432, L4).
    let effects = [{ type: 'webhook', event: 'qc_failed', newStatus: 'qc' }];
    if (p.ending === 'scrap') {
      R.markScrapped(updated, isoOf(ctx));
    } else {
      const r = S.apply(updated, 'pending', { now: nowOf(ctx), settings, orders: log, inventory, consumables: list(cur, 'consumables') }) || {};
      const last = updated.statusHistory && updated.statusHistory[updated.statusHistory.length - 1];
      if (last && last.status === 'pending') last.note = 'QC failed';
      effects = effects.concat((r.effects || []).filter((e) => e && !LAN_SKIPPED_EFFECTS.has(e.type)));
    }
    const changed = {};
    for (const k of Object.keys(updated)) if (JSON.stringify(updated[k]) !== JSON.stringify(before[k])) changed[k] = updated[k];
    const removed = Object.keys(before).filter((k) => !(k in updated));
    log[idx] = updated;
    const was = new Map(list(cur, 'inventory').filter((x) => x && x.id != null).map((x) => [x.id, JSON.stringify(x)]));
    const spools = inventory.filter((x) => x && x.id != null && was.get(x.id) !== JSON.stringify(x));
    const store = { ...cur, printLog: log, wasteLog };
    if (spools.length) store.inventory = inventory;
    return {
      status: 200,
      body: {
        ok: true,
        ending: p.ending,
        order: { id: updated.id, status: updated.status, qcStatus: updated.qcStatus, scrapped: !!updated.scrapped },
        waste: out.waste,
        deducted: out.deducted || 0,
      },
      store,
      emit: { channel: 'lan-order-updated', payload: {
        id: orderId, status: updated.status, machineId: updated.machineId, machine: updated.machine,
        changed, removed, effects: forHost(effects), waste: out.waste, spools,
      } },
    };
  }

  /**
   * `POST /api/orders/:id/ship` — `{ carrier, service?, tracking }`,
   * `KhaytShipment.create`, `orders:write`. Only a finished job not yet
   * delivered, as the phone's own sheet checks.
   */
  function orderShip(cur, orderId, raw, ctx) {
    const body = cleanBody(raw) || {};
    const carrier = str(body.carrier, 40);
    const tracking = str(body.tracking, 120);
    if (!carrier) return err(400, 'carrier is required');
    if (!tracking) return err(400, 'tracking is required');
    const service = str(body.service, 80) || null;
    const Ship = Shipment();
    if (!Ship) return err(500, 'Shipping rules are not loaded');
    return rewriteJob(cur, orderId, (o) => {
      if (o.status !== 'completed' || o.deliveredAt) return refused(409, 'not_shippable', 'Only a finished job that has not been delivered can be shipped.');
      const firstParcel = !o.shippedAt;
      Ship.create(o, { carrier, service, trackingNumber: tracking, source: 'manual' }, isoOf(ctx));
      // `order_shipped` only on the edge into shipped: a tracking number added
      // to a parcel already out is not a second parcel. The customer's page
      // shows the carrier, so it is republished either way.
      const effects = [{ type: 'portal_republish' }];
      if (firstParcel) effects.unshift({ type: 'webhook', event: 'order_shipped' });
      return { effects };
    }, (o) => ({ id: o.id, carrier: o.carrier, trackingNumber: o.trackingNumber, shippedAt: o.shippedAt || null }));
  }

  /**
   * `POST /api/orders/:id/shared` — the quote was sent to the customer,
   * `quote:write`. The first share is kept: a second is no change.
   */
  function orderQuoteShared(cur, orderId, ctx) {
    return rewriteJob(cur, orderId, (o) => {
      if (o.status !== 'quote') return refused(409, 'not_a_quote', 'Only a quote can be marked shared.');
      if (o.quoteSharedAt) return { same: true };
      o.quoteSharedAt = isoOf(ctx);
      return { effects: [] };
    }, (o) => ({ id: o.id, quoteSharedAt: o.quoteSharedAt || null }));
  }

  /**
   * `POST /api/machines/care/:taskId/done` and `/defer` — a printer care
   * task, `machines:control` (an operator does the care). The rules are
   * `KhaytMaintenance.markDone` / `deferTask` at the machine's hours as the
   * book counts them (`hoursMeter` over the whole print log, which the
   * computer holds). Done also logs the service: `{ id, machineId, date,
   * note, cost: 0 }`, newest first, as the Mac's own button does.
   */
  function careTask(cur, taskId, action, ctx) {
    const M = Maintenance();
    if (!M) return err(500, 'Care rules are not loaded');
    const tasks = [...list(cur, 'machMaintTasks')];
    const i = tasks.findIndex((t) => t && String(t.id) === String(taskId));
    if (i === -1) return err(404, 'Care task not found');
    const task = deepCopy(tasks[i]);
    const machineId = task.machineId == null ? '' : String(task.machineId);
    const hours = M.hoursMeter(list(cur, 'printLog'), machineId);
    const nowIso = isoOf(ctx);
    const patch = action === 'done' ? M.markDone(task, hours, nowIso) : M.deferTask(task, hours, nowIso);
    Object.assign(task, patch || {});
    tasks[i] = task;
    const next = { ...cur, machMaintTasks: tasks };
    let entry = null;
    if (action === 'done') {
      entry = {
        id: `MAINT-${nowOf(ctx).toString(36)}${String((ctx && ctx.rand) || '000').slice(0, 3).toUpperCase()}`,
        machineId, date: todayOf(ctx), cost: 0, note: str(task.name, 200),
      };
      next.machMaintLog = [entry, ...list(cur, 'machMaintLog')];
    }
    return {
      status: 200,
      body: { ok: true, task: { id: task.id, machineId }, logged: entry ? entry.id : null },
      store: next,
      emit: { channel: 'lan-book-updated', payload: { collections: entry ? ['machMaintTasks', 'machMaintLog'] : ['machMaintTasks'] } },
    };
  }

  /**
   * `POST /api/suppliers` — `{ name, vatNumber }`, `expense:write`: the seller
   * a receipt named, as the phone's expense sheet adds it. A VAT number the
   * book already holds is `409 already`: two rows for one seller would split
   * its purchases.
   */
  function supplierCreate(cur, raw, ctx) {
    const body = cleanBody(raw) || {};
    const vat = String(body.vatNumber == null ? '' : body.vatNumber).replace(/\D/g, '').slice(0, 20);
    const name = str(body.name, 200);
    if (!name && !vat) return err(400, 'name or vatNumber is required');
    const rows = list(cur, 'suppliers');
    if (vat && rows.some((s) => s && s.vat === vat)) {
      return { status: 409, body: { error: 'A supplier with this VAT number is already in the book.', code: 'already' } };
    }
    const record = {
      id: lanId('sup', ctx), name: name || vat, vat, category: 'other', phone: '', website: '', notes: '',
      priceList: [], leadDays: null, purchases: [],
    };
    return {
      status: 201,
      body: { ok: true, supplier: { id: record.id, name: record.name, vat } },
      store: { ...cur, suppliers: [...rows, record] },
      emit: { channel: 'lan-book-updated', payload: { collections: ['suppliers'] } },
    };
  }

  /**
   * `POST /api/waiting-list/:id/take` — a request becomes a job, `orders:write`
   * and `clients:write`. ONE write: the job (`orderCreate`, the phone's own
   * draft: project, client, material, the estimate as its price) and the
   * request leaving the list for `waitingListHistory` as `converted` — the
   * desktop's `promoteWaitingItem`. A request already gone is `409 already`,
   * so two phones taking it make one job.
   */
  function waitingTake(cur, itemId, ctx) {
    const entries = list(cur, 'waitingList');
    const item = entries.find((w) => w && w.id === itemId);
    if (!item) return { status: 409, body: { error: 'This request has already been taken or declined.', code: 'already' } };
    const project = str(item.project || item.title || item.description, 200);
    if (!project) return err(400, 'The request has no project to make a job of.');
    const est = Number(item.estValue);
    const made = orderCreate(cur, {
      project, client: item.clientName || '', material: item.material || '',
      price: Number.isFinite(est) && est > 0 ? est : null,
    }, ctx);
    if (!made.store) return made;
    const at = isoOf(ctx);
    const converted = { ...item, status: 'converted', convertedAt: at };
    delete converted.rev;
    const store = {
      ...made.store,
      waitingList: entries.filter((w) => !(w && w.id === itemId)),
      waitingListHistory: [...list(cur, 'waitingListHistory'), converted],
    };
    made.emit.payload.waiting = { id: itemId, entry: converted, converted: true };
    return { status: 201, body: Object.assign({}, made.body, { waitingId: itemId }), store, emit: made.emit };
  }

  /* ── A JOB'S TIME-LAPSE, FROM A PHONE (the Mac's Shop+TimelapseKeep.swift) ──
   *
   * GET  /api/orders/:id/timelapse       → timelapsePath, then KhaytTimelapseAttach.phoneState
   * POST /api/orders/:id/timelapse/keep  → timelapsePath, the host's copy, then timelapseKept
   *
   * A signed, enrolled phone only (lib/lan-server.js); its role was asked first
   * (lib/device-roles.js: orders:read, orders:write). The phone names a job and
   * nothing else: the video, the printer and the file name all come from the
   * BOOK's record, never from the request.
   */

  /**
   * `/api/orders/<id>/timelapse` → { id, keep: false }; `…/timelapse/keep` →
   * { id, keep: true }; anything else → null. The Mac's timelapseReadPath /
   * timelapseKeepPath: exactly five or six segments, the id decoded and not
   * empty. An id that decodes to a slash or a dot segment is refused here,
   * before the book is looked at.
   */
  function timelapsePath(pathname) {
    const parts = String(pathname || '').split('/');
    if (parts[0] !== '' || parts[1] !== 'api' || parts[2] !== 'orders' || parts[4] !== 'timelapse') return null;
    const keep = parts.length === 6 && parts[5] === 'keep';
    if (!(parts.length === 5 || keep)) return null;
    let id;
    try { id = decodeURIComponent(parts[3]); } catch (_) { return null; }
    if (!id || id.length > 128 || /[/\\\u0000-\u001f]/.test(id) || id === '.' || id === '..') return null;
    return { id, keep };
  }

  /**
   * The kept copy onto the job, as the Mac's appendKept: once per video and
   * printer. `row` is the host's (lib/timelapse-attach.js timelapseAttach's row,
   * its `size` what was really written).
   *   → { status: 201, kept: true, store, emit }    appended
   *   → { status: 200, already: true }              the video was kept meanwhile
   *   → { status: 404, gone: true }                 the job left the book meanwhile
   * The host deletes its copy unless `kept`.
   */
  function timelapseKept(cur, orderId, row) {
    const log = list(cur, 'printLog');
    const i = log.findIndex((o) => o && o.id === orderId);
    if (i === -1 || !row || typeof row !== 'object') return { status: 404, gone: true, body: {} };
    const from = row.from && typeof row.from === 'object' ? row.from : {};
    const video = String(from.video || '');
    const machineId = String(from.machineId || '');
    const files = Array.isArray(log[i].attachedFiles) ? log[i].attachedFiles : [];
    const have = files.some((f) => f && f.kind === 'timelapse' && f.from && String(f.from.video || '') === video
      && String(f.from.machineId || '') === machineId);
    if (have) return { status: 200, already: true, body: {} };
    const attachedFiles = files.concat([row]);
    const next = log.slice();
    next[i] = Object.assign({}, log[i], { attachedFiles });
    return {
      status: 201, kept: true, body: {},
      store: Object.assign({}, cur, { printLog: next }),
      emit: { channel: 'lan-order-updated', payload: { id: orderId, status: next[i].status, machineId: next[i].machineId, machine: next[i].machine, changed: { attachedFiles }, removed: [], effects: [], quiet: true } },
    };
  }

  /** Every collection a rule here reads or writes. */
  const BOOK_KEYS = ['printLog', 'waitingList', 'waitingListHistory', 'settings', 'machines',
    'clients', 'inventory', 'wasteLog', 'machMaintTasks', 'machMaintLog', 'suppliers'];

  const api = {
    BOOK_KEYS,
    LAN_SPOOL_FIELDS, LAN_SPOOL_READ_FIELDS, pickLanSpoolFields, pickLanSpoolRead,
    ORDER_STATUSES, WAITING_STATUSES,
    ordersList, machinesList, inventoryList, waitingList, clientsList, orderQuoteUrl, quotePart,
    wireMoney, orderCreate, orderDuplicate, orderImport, orderPatch, orderApprove,
    inventoryCreate, inventoryPatch, inventoryDelete,
    waitingListPatch, wasteCreate, machineBedClear,
    historyTarget, historyBody, printedOutside, timelapsePath, timelapseKept,
    orderPayment, orderShipped, orderDelivered, orderQcFail, orderShip, orderQuoteShared, careTask, supplierCreate, waitingTake,
    normalizePrinterEvent, printerEventJob, printerEvent,
    localDay,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytLanRest = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
