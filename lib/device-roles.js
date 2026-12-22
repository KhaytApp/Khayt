'use strict';
/**
 * What a paired PHONE may do on the LAN server, by the role the shop gave it
 * when it approved the pairing (C1 + C9, ~/Khayt-proposals/phone-pairing-code-design.md,
 * decided by Turki Nov 22: all as recommended).
 *
 * Until now every phone was the owner: its key opened whatever the owner PIN
 * opens. A phone paired by code is given a role from the existing ladder
 * (lib/rbac.js ROLES: owner > manager > operator > viewer) and the SERVER
 * enforces it on every signed request, through scopes, the same shape the API
 * tokens already use (lib/api-token-scopes.js). The phone's screens follow
 * the role too, but that is a convenience; this is the check.
 *
 * THE CONTRACT (LanServer.swift, lib/lan-server.js, the iPhone):
 *
 *   roleOf(device)                → 'owner'|'manager'|'operator'|'viewer'
 *       The device's own `role` when it is exactly a role on the ladder.
 *       A PHONE (no `kind`) enrolled before roles, by the owner PIN, has
 *       neither `role` nor `rolesVersion`, and is the owner, which is what it
 *       is today. Everything else is a viewer: a device paired by code (it
 *       carries `rolesVersion`) whose role is missing, a slicer plugin or any
 *       other `kind`, and a role this build does not know (a newer app's).
 *       Swift: decode `role` as `String?`, never an enum that drops unknown
 *       values, and keep `rolesVersion` (security review of #2625).
 *   allowsDevice(device, path, method) = allows(roleOf(device), path, method)
 *   scopesFor(role)               → the role's scopes (a frozen array)
 *   requiredScope(path, method)   → the scope a request needs: a scope from
 *       SCOPES, null for a route any paired device may use, or 'owner' for a
 *       route this table does not name (fails closed: only the owner).
 *   allows(role, path, method)    → { ok, required, role }
 *       403 `{"reason":"role-scope","required":<required>}` when !ok.
 *   allowsRequest(role, path, method, body, job) → { ok, required, role }
 *       WHAT THE SERVERS CALL. `allows` with the body looked at where the
 *       route alone is not enough: a write to /api/orders or /api/orders/<id>
 *       can price a job, which is quote:write (a manager), not orders:write
 *       (Mac's security review of the phone-roles draft, MED). It needs
 *       quote:write when the body
 *         - creates a job with a `price`, or with status "quote";
 *         - sets a `price` on a job;
 *         - sets a `status` on a job that is a quote now (moving a quote on
 *           allocates an invoice number, stamps quoteAcceptedAt and messages
 *           the customer: what /approve does), or when `job` is not given;
 *         - cannot be read: `body` is the parsed object the route will read
 *           (or its JSON text); anything else counts as pricing.
 *       `job` is the stored job the path names (PATCH), or null.
 *   allowsDeviceRequest(device, path, method, body, job)
 *       = allowsRequest(roleOf(device), …)
 *   requiredScope / allows stay the ROUTE's answer, for the phone's screens
 *       and the vectors: never the server's whole check on the order routes.
 *   settableRoles(device, approverRole) → the roles that person may set on
 *       THIS device: a PIN-paired phone only 'owner' (it can send the PIN
 *       instead of its key), anything else grantable(approverRole)
 *   grantable(approverRole)       → the roles that person may give a phone
 *       (D-P3: a manager up to manager, only the owner may grant owner).
 *
 * PASS THE PATH THE ROUTER ROUTES ON (Node: the `pathname` the switch reads;
 * Mac: `request.path` in route()), never the raw request line. Both spellings
 * give the same answer anyway: each segment is percent-decoded here, and a
 * segment that decodes to something containing `/` or `\`, a control
 * character, `.` or `..`, or that does not decode, makes the whole request
 * owner-only. Without that, `POST /api/orders/x%2Fapprove` read as a job
 * update (orders:write) while the Mac, which routes on the decoded path,
 * approved a quote (reviews of #2625). Segments are compared exactly, case
 * included, as the servers route; with or without the `/v1` prefix
 * (`/v1/orders` is `/api/orders`). Methods: GET and HEAD read; POST, PATCH,
 * PUT and DELETE write; anything else is owner-only.
 *
 * Pure and JavaScriptCore-safe: no Node API, no clock, no I/O. Under Node it
 * is `module.exports`; under JavaScriptCore the `KhaytDeviceRoles` global.
 */
(function (root) {

const ROLES = Object.freeze(['owner', 'manager', 'operator', 'viewer']);

/** Every scope a phone's role can hold. `owner` is not a scope: it is "only the owner". */
const SCOPES = Object.freeze([
  'queue:read', 'machines:read', 'orders:read', 'inventory:read',
  'orders:write', 'inventory:write', 'waste:write', 'machines:control',
  'clients:read', 'clients:write', 'expense:write', 'quote:write', 'book:read',
  'book:write', 'invoicing:write', 'import:write', 'orders:cancel',
]);

/*
 * GRANTS: scopes no role carries, which the OWNER ticks for one paired phone (J11 B2, Dec 16).
 * Today one: 'orders:cancel', cancelling a job that is not a quote (PATCH /api/orders/:id
 * {status:'cancelled'}; a quote's decline stays quote:write). Kept on the device record as
 * `grants`, and only ever written by the owner's own screen at the computer: no LAN route writes
 * it, pairing and re-pairing start without it, and a change of role clears it. HONOURED ONLY ON A
 * MANAGER (GRANT_ROLES): a viewer or operator holding one is read as holding none, so a record
 * that kept a grant through a demotion still cannot cancel. The owner holds every scope anyway.
 */
const GRANTS = Object.freeze(['orders:cancel']);
const GRANT_ROLES = Object.freeze(['manager']);

/** D-P4, as decided: each role is the one below it plus its own row. */
const VIEWER = ['queue:read', 'machines:read', 'orders:read', 'inventory:read'];
// `import:write` (Dec 5, item 12 "import once"): handing the owner the edits
// this phone made before it lost `book:write`, and reading the decision. Any
// phone that can write the floor may hold such edits; the owner decides.
const OPERATOR = VIEWER.concat(['orders:write', 'inventory:write', 'waste:write', 'machines:control', 'import:write']);
// `invoicing:write` (Dec 3): recording a payment on a job, separate from
// pricing it (quote:write). A manager has invoicing at the computer
// (lib/rbac.js); refunds stay the owner's (positive amounts only).
const MANAGER = OPERATOR.concat(['clients:read', 'clients:write', 'expense:write', 'quote:write', 'book:read',
  'invoicing:write']);
const OWNER = SCOPES.slice();   // every scope, the grants included
const BY_ROLE = Object.freeze({
  viewer: Object.freeze(VIEWER.slice()),
  operator: Object.freeze(OPERATOR.slice()),
  manager: Object.freeze(MANAGER.slice()),
  owner: Object.freeze(OWNER),
});

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
function roleOf(device) {
  if (!device || typeof device !== 'object' || Array.isArray(device)) return 'viewer';
  const role = own(device, 'role') ? device.role : undefined;
  if (typeof role === 'string' && ROLES.indexOf(role) !== -1) return role;
  // The legacy owner, and nothing else: a phone (no kind) with no role and no
  // mark of code pairing. A serializer that drops `role` on a code-paired
  // phone leaves `rolesVersion`, and it reads as a viewer, not the owner.
  const kind = own(device, 'kind') ? device.kind : undefined;
  const legacy = (role === undefined || role === null) && (kind === undefined || kind === null)
    && !own(device, 'rolesVersion');
  return legacy ? 'owner' : 'viewer';
}

function scopesFor(role) {
  return Object.prototype.hasOwnProperty.call(BY_ROLE, role) ? BY_ROLE[role] : BY_ROLE.viewer;
}

/**
 * The grants this device's record holds AND its role may hold: only known GRANTS, only on a
 * GRANT_ROLES role, each once, in GRANTS order. Anything else in `grants` is read as nothing.
 */
function grantsOf(device) {
  if (!device || typeof device !== 'object' || Array.isArray(device)) return [];
  // A phone's alone: a slicer plugin or any other kind holds none, whatever its record says.
  if (own(device, 'kind') && device.kind !== undefined && device.kind !== null) return [];
  if (GRANT_ROLES.indexOf(roleOf(device)) === -1) return [];
  const g = own(device, 'grants') ? device.grants : null;
  if (!Array.isArray(g)) return [];
  return GRANTS.filter((x) => g.indexOf(x) !== -1);
}

/** What this device may do: its role's scopes and the grants that count on it. */
function heldScopes(device) {
  const base = scopesFor(roleOf(device));
  const extra = grantsOf(device).filter((x) => base.indexOf(x) === -1);
  return extra.length ? base.concat(extra) : base.slice();
}

const MAX_PATH = 2048;
/** 'read' | 'write' | null (a method a phone has no business sending: owner-only). */
function direction(m) {
  const v = String(m == null ? '' : m).toUpperCase();
  if (v === 'GET' || v === 'HEAD') return 'read';
  if (v === 'POST' || v === 'PATCH' || v === 'PUT' || v === 'DELETE') return 'write';
  return null;
}

/** A segment percent-decoded, or null when it must not be routed on. */
function decodeSegment(seg) {
  let d;
  try { d = decodeURIComponent(seg); } catch (_) { return null; }
  if (d === '.' || d === '..') return null;
  for (let i = 0; i < d.length; i++) {
    const c = d.charCodeAt(i);
    if (c === 47 || c === 92 || c < 32 || c === 127) return null;   // '/', '\\', controls
  }
  return d;
}

/** The path's segments after `/api` (or `/v1`), percent-decoded, no query; null when it must not be routed on. */
function segmentsOf(path) {
  let p = String(path == null ? '' : path);
  if (p.length > MAX_PATH) return null;
  const q = p.indexOf('?');
  if (q !== -1) p = p.slice(0, q);
  // One leading slash and one trailing slash; an empty segment anywhere else
  // (`/api/orders//photos`) is not a route, rather than another route with
  // the gap closed up.
  const segs = p.split('/');
  if (segs[0] === '') segs.shift();
  if (segs.length && segs[segs.length - 1] === '') segs.pop();
  if (!segs.length || segs.indexOf('') !== -1) return null;
  const out = [];
  for (const raw of segs) {
    const d = decodeSegment(raw);
    if (d === null || d === '') return null;
    out.push(d);
  }
  if (out[0] !== 'api' && out[0] !== 'v1') return null;
  return out.slice(1);
}

/**
 * Every route a phone uses, mapped. Read top to bottom; the first match wins.
 * `id` stands for one segment of any value.
 */
const ROUTES = Object.freeze([
  // Any paired device: who is this computer, who am I.
  { path: ['status'], any: null },
  { path: ['identity'], any: null },
  { path: ['proof'], any: null },
  { path: ['devices', 'self'], any: null },   // reserved: served with the pairing PR (design note)
  // The queue and the printers.
  { path: ['queue'], read: 'queue:read' },
  { path: ['machines'], read: 'machines:read' },
  { path: ['machines', 'live'], read: 'machines:read' },
  // A printer's own recent prints, read by the computer for the phone (page 29, frame 6).
  { path: ['machines', 'id', 'history'], read: 'machines:read' },
  // Keep a printer's camera awake while the phone shows it (a Snapmaker U1 rewrites its picture only
  // while asked). Whoever may see the machines: it sends the printer camera.start_monitor and nothing
  // else (lib/webcam.js wsMethodAllowed), and a lease the Mac lets lapse; there is no stop.
  { path: ['machines', 'id', 'camera', 'awake'], write: 'machines:read' },
  { path: ['printer', 'id', 'pause'], write: 'machines:control' },
  { path: ['printer', 'id', 'resume'], write: 'machines:control' },
  { path: ['printer', 'id', 'stop'], write: 'machines:control' },
  { path: ['printer', 'id', 'cancel'], write: 'machines:control' },   // the Mac's other word for stop
  // "Bed is clear" / "Taken off": a person saying the plate is empty, so the
  // printer may be offered again. The floor's call, as pause and stop are.
  { path: ['printer', 'id', 'bed-clear'], write: 'machines:control' },
  // Send to printer (docs/LAN_API.md, Dec 2026): the files a job could send to
  // a printer, the send itself (which may start a print), and how a send went.
  // Whoever runs the printers, as pause and stop; the computer also asks the
  // shop's per-printer limit for "send". Served by the native Mac.
  { path: ['printer', 'id', 'files'], read: 'machines:control' },
  { path: ['printer', 'id', 'send'], write: 'machines:control' },
  { path: ['printer', 'sends', 'id'], read: 'machines:control' },
  // The spool tags a printer's heads read (a Snapmaker U1), matched against
  // the shelf, and saying which of the shop's spools is in a head. Reading
  // names the shop's spools; the write notes the link on the machine and may
  // add one spool from the tag. Stock's scopes: adding a spool is
  // inventory/create and linking is printers/edit at the computer, and an
  // operator has both (lib/rbac.js). Served by the native Mac.
  { path: ['printer', 'id', 'trays'], read: 'inventory:read' },
  { path: ['printer', 'id', 'trays', 'id', 'spool'], write: 'inventory:write' },
  // Jobs. A quote's customer link and approving a quote for the customer are
  // pricing, so they need quote:write (a manager), not orders:write.
  { path: ['orders'], read: 'orders:read', write: 'orders:write' },
  { path: ['orders', 'id'], read: 'orders:read', write: 'orders:write' },
  { path: ['orders', 'id', 'photos'], write: 'orders:write' },
  // A finished print's time-lapse: whether the job has one (kept, or still on
  // the printer), and "Keep as proof", which has the computer copy it into
  // the job's files. A job's file, not a printer control: whoever may edit
  // jobs (orders/edit at the computer). Served by the native Mac.
  { path: ['orders', 'id', 'timelapse'], read: 'orders:read' },
  { path: ['orders', 'id', 'timelapse', 'keep'], write: 'orders:write' },
  // Keep a print from the printer's history with the job: the job's printer and time-lapse.
  { path: ['orders', 'id', 'printed-outside'], write: 'orders:write' },
  // Another of a job, built by the computer from the job itself: priced by
  // the shop's rules, never typed, so a job's copy is whoever may make jobs.
  // A quote's copy is a new quote: pricing (requiredScopeFor).
  { path: ['orders', 'id', 'duplicate'], write: 'orders:write' },
  { path: ['orders', 'id', 'quote-url'], read: 'quote:write' },
  { path: ['orders', 'id', 'approve'], write: 'quote:write' },
  // The manager phone's routes (Dec 3, manager-routes-contract.md): edits a
  // phone without book:write used to make in the book, each by its own rule
  // in lib/lan-rest.js. Money is invoicing:write; sending a quote is pricing.
  { path: ['orders', 'id', 'payment'], write: 'invoicing:write' },
  { path: ['orders', 'id', 'shared'], write: 'quote:write' },
  { path: ['orders', 'id', 'ship'], write: 'orders:write' },
  { path: ['orders', 'id', 'shipped'], write: 'orders:write' },
  // Handed over (J11 B2): deliveredAt on a finished job, as Ship and Shipped are.
  { path: ['orders', 'id', 'delivered'], write: 'orders:write' },
  // Fail QC at the bench: the failure, its waste and the grams off the shelf, never a cancel
  // (lib/lan-rest.js orderQcFail). Whoever moves jobs; a signed phone only (lib/lan-server.js).
  { path: ['orders', 'id', 'qc-fail'], write: 'orders:write' },
  // Printer care is done at the machine: whoever runs the printers.
  { path: ['machines', 'care', 'id', 'done'], write: 'machines:control' },
  { path: ['machines', 'care', 'id', 'defer'], write: 'machines:control' },
  // A receipt's seller, added from the expense sheet.
  { path: ['suppliers'], write: 'expense:write' },
  // A customer's request becoming a job: the waiting list is customers'
  // names, so taking from it is clients:write (a manager), as editing it is.
  { path: ['waiting-list', 'id', 'take'], write: 'clients:write' },
  // Stock and the shop floor's logs.
  { path: ['inventory'], read: 'inventory:read', write: 'inventory:write' },
  { path: ['inventory', 'id'], read: 'inventory:read', write: 'inventory:write' },
  { path: ['waste'], write: 'waste:write' },
  { path: ['expense'], write: 'expense:write' },
  // Customers (the waiting list holds customers' names, as for API tokens).
  { path: ['clients'], read: 'clients:read' },
  { path: ['waiting-list'], read: 'clients:read' },
  { path: ['waiting-list', 'id'], read: 'clients:read', write: 'clients:write' },
  // Pricing: quotes, the library's estimate, the shop's own intake estimate.
  { path: ['quote'], write: 'quote:write' },
  { path: ['library'], read: 'quote:write' },
  { path: ['library', 'id', 'thumb'], read: 'quote:write' },
  { path: ['library', 'id', 'estimate'], write: 'quote:write' },
  { path: ['intake', 'estimate'], write: 'quote:write' },
  // The book itself: a local copy (manager up) and writing it back (owner).
  { path: ['store'], read: 'book:read' },
  { path: ['store', 'settings'], read: 'book:read' },
  { path: ['store', 'deltas'], write: 'book:write' },
  // Import once (item 12): a phone's refused edits handed to the owner once,
  // and the decision read back by the phone that sent them.
  { path: ['store', 'import-request'], write: 'import:write' },
  // DELETE: the phone confirms it has cleared a decided request (the stub stays).
  { path: ['store', 'import-request', 'id'], read: 'import:write', write: 'import:write' },
].map((r) => Object.freeze(Object.assign({}, r, { path: Object.freeze(r.path.slice()) }))));

function requiredScope(path, method) {
  const segs = segmentsOf(path);
  if (!segs) return 'owner';
  const dir = direction(method);
  if (!dir) return 'owner';
  const write = dir === 'write';
  // A write under an order (`/api/orders/<id>/<action>`) is a POST on both hosts. Any other write
  // method there is no route a host serves, so it is the owner's (#3409 review).
  if (write && segs[0] === 'orders' && segs.length >= 3 && String(method || '').toUpperCase() !== 'POST') return 'owner';
  for (const r of ROUTES) {
    if (r.path.length !== segs.length) continue;
    let match = true;
    for (let i = 0; i < r.path.length; i++) {
      if (r.path[i] === 'id') { if (!segs[i]) { match = false; break; } continue; }
      if (r.path[i] !== segs[i]) { match = false; break; }
    }
    if (!match) continue;
    if (Object.prototype.hasOwnProperty.call(r, 'any')) return r.any;
    const s = write ? r.write : r.read;
    return s || 'owner';   // a direction the route does not offer a phone
  }
  return 'owner';
}

function allows(role, path, method) {
  const who = ROLES.indexOf(role) !== -1 ? role : 'viewer';
  const required = requiredScope(path, method);
  if (who === 'owner') return { ok: true, required, role: who };
  if (required === null) return { ok: true, required, role: who };
  if (required === 'owner') return { ok: false, required, role: who };
  return { ok: scopesFor(who).indexOf(required) !== -1, required, role: who };
}

/** The parsed body, or null when it cannot be read as one plain object. */
function bodyOf(body) {
  let b = body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (_) { return null; } }
  return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
}
const given = (o, k) => own(o, k) && o[k] !== null && o[k] !== undefined;

/**
 * A quote still waiting for its customer: in the quote column, or held On hold
 * with its quote attached and no yes recorded. The same rule as
 * lib/order-new.js awaitingApproval (test/device-roles.test.js holds the two
 * together); copied, not required, because this module loads alone on every
 * host. A held quote moved on by status was a quote moved on unnumbered and
 * unaccepted (#3166 review).
 */
function awaitingQuote(j) {
  if (j.status === 'quote') return true;
  return j.status === 'on_hold' && !!j.hasQuote && !j.quoteAcceptedAt && !j.clientApprovedAt;
}

/** The scope this exact request needs (see allowsRequest). */
function requiredScopeFor(path, method, body, job) {
  const base = requiredScope(path, method);
  if (base !== 'orders:write') return base;
  const segs = segmentsOf(path);
  // A copy of a quote still waiting is a new quote, and with no job to judge
  // it is taken as one (duplicate-job-lan.md §4).
  if (segs && segs.length === 3 && segs[0] === 'orders' && segs[2] === 'duplicate') {
    const j = job && typeof job === 'object' ? job : null;
    return !j || awaitingQuote(j) ? 'quote:write' : base;
  }
  if (!segs || segs[0] !== 'orders' || segs.length > 2) return base;   // photos: orders:write as routed
  const b = bodyOf(body);
  if (!b) return 'quote:write';                                       // unreadable: pricing
  if (given(b, 'price') || given(b, 'priceOverride')) return 'quote:write';
  if (segs.length === 1) return b.status === 'quote' ? 'quote:write' : base;   // create
  if (given(b, 'status')) {
    const j = job && typeof job === 'object' ? job : null;
    // CANCELLING (J11 B2). A quote's decline is pricing, as any status on a quote is; any other
    // job needs orders:cancel, a scope no role but the owner carries (GRANTS). With no job to
    // judge it is the owner's: neither scope covers the other.
    if (b.status === 'cancelled') {
      if (!j) return 'owner';
      return awaitingQuote(j) ? 'quote:write' : 'orders:cancel';
    }
    if (!j || awaitingQuote(j) || b.status === 'quote') return 'quote:write';
  }
  return base;
}

function verdictFor(who, held, path, method, body, job) {
  const required = requiredScopeFor(path, method, body, job);
  if (who === 'owner') return { ok: true, required, role: who };
  if (required === null) return { ok: true, required, role: who };
  if (required === 'owner') return { ok: false, required, role: who };
  return { ok: held.indexOf(required) !== -1, required, role: who };
}

/** By role alone: a grant is the device's, so this never holds one (the vectors' call). */
function allowsRequest(role, path, method, body, job) {
  const who = ROLES.indexOf(role) !== -1 ? role : 'viewer';
  return verdictFor(who, scopesFor(who), path, method, body, job);
}

/** WHAT THE SERVERS CALL: the device's role and the grants that count on it (heldScopes). */
function allowsDeviceRequest(device, path, method, body, job) {
  return verdictFor(roleOf(device), heldScopes(device), path, method, body, job);
}

/** D-P3: the owner may give any role; a manager up to manager; nobody else any. */
function grantable(approverRole) {
  if (approverRole === 'owner') return ROLES.slice();
  if (approverRole === 'manager') return ['manager', 'operator', 'viewer'];
  return [];
}

/**
 * The roles an approver may set on THIS device now. A phone paired by the
 * owner PIN holds the PIN and can send it in place of its key, so no lesser
 * role can hold it: it may only be the owner, and a lesser role means pairing
 * it again by code (Mac lane, phone-roles review). Everything else: grantable.
 */
function settableRoles(device, approverRole) {
  const g = grantable(approverRole);
  const d = device && typeof device === 'object' && !Array.isArray(device) ? device : null;
  const pinPaired = !!d && !own(d, 'rolesVersion') && (d.kind === undefined || d.kind === null);
  return pinPaired ? g.filter((r) => r === 'owner') : g;
}

/** D-P2: the role the approve sheet starts on. */
const DEFAULT_ROLE = 'operator';

function allowsDevice(device, path, method) { return allows(roleOf(device), path, method); }

const api = Object.freeze({ ROLES, SCOPES, GRANTS, GRANT_ROLES, grantsOf, heldScopes, BY_ROLE, DEFAULT_ROLE, ROUTES, roleOf, scopesFor, requiredScope, allows, allowsDevice,
  requiredScopeFor, allowsRequest, allowsDeviceRequest, grantable, settableRoles, awaitingQuote });
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (root) root.KhaytDeviceRoles = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
