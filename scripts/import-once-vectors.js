'use strict';
/**
 * Vectors for "import once" (item 12): lib/import-once.js importPlan,
 * importApply, hostEffects, the decided stub, restores and pruning, as inputs
 * and what the lib returns. The Mac's Swift ImportOnce (KhaytCore) is held to
 * the same file (ImportOnceVectorTests), its steps run through the engine's
 * existing rules (`applyJobEdit`, `lanRest`, `deleteOrders` / `deleteClients`).
 *
 * Run: node scripts/import-once-vectors.js
 */
const fs = require('fs');
const path = require('path');

// The rules the steps are: loaded as the desktop and the Mac's engine load them.
for (const m of ['order-money', 'order-payment', 'order-status', 'order-edit', 'order-new', 'pricing',
  'record-delete', 'invoice-document', 'content-languages', 'part-ids', 'spool-edit']) {
  try { require(`../lib/${m}.js`); } catch (_) { /* optional for these vectors */ }
}
const IO = require('../lib/import-once.js');
const LanRest = require('../lib/lan-rest.js');

const NOW = Date.parse('2026-12-05T09:00:00.000Z');
const TODAY = '2026-12-05';
const DAY = 86400000;

const job = (id, extra) => Object.assign({ id, project: `Job ${id}`, status: 'printing', price: 1000, paidAmount: 0,
  paymentStatus: 'unpaid', rev: 5, clientId: 'c1', createdAt: '2026-11-20T10:00:00.000Z' }, extra || {});
const spool = (extra) => Object.assign({ id: 's1', material: 'PLA', color: 'black', weight: 520, rev: 3 }, extra || {});
const baseRoot = (extra) => Object.assign({
  settings: { bookId: '00000000-0000-4000-8000-000000000001' },
  printLog: [],
  clients: [{ id: 'c1', name: 'Nora', phone: '+966 50 123 4567', rev: 2 }],
  inventory: [],
  expenses: [],
  waitingList: [],
  machines: [{ id: 'm1', name: 'Core One', rev: 1 }],
}, extra || {});
const delta = (collection, record, baseRev) => ({ collection, record, baseRev });
const tomb = (collection, id, baseRev) => ({ collection, id, baseRev });
const req = (requestId, deltas, tombstones, names) => ({ requestId, deltas: deltas || [], tombstones: tombstones || [], names: names || {} });
const opts = (extra) => Object.assign({ now: NOW, today: TODAY, device: 'phone-1', hostDevice: 'mac-1', approvedBy: 'owner-1' }, extra || {});
const edit = (mac, change, base) => delta('printLog', Object.assign({}, mac, change), base === undefined ? mac.rev : base);

/** The cases. Each runs importPlan, then importApply with the ticks. */
function applyCases() {
  return [
    (() => {
      const mac = job('o1', { paidAmount: 700, paymentStatus: 'partial' });
      return { name: 'a payment is ADDED to the live total: Mac 700, owner types 40 → 740 (fields → status → payment)',
        root: baseRoot({ printLog: [mac] }),
        request: req('r1', [edit(mac, { paidAmount: 760, paidAt: '2026-12-02T10:00:00.000Z', dueDate: '2026-12-09', status: 'completed', notes: 'call first' })]),
        ticks: { 'printLog:o1': { fields: ['dueDate', 'notes'], status: true, payment: { amount: 40, day: '2026-12-02' }, planRev: 5 } } };
    })(),
    (() => {
      const mac = job('o1', { paidAmount: 700, paymentStatus: 'partial' });
      return { name: 'more than the phone holds: payment_changed, and the ticked fields are put back',
        root: baseRoot({ printLog: [mac] }), request: req('r2', [edit(mac, { paidAmount: 760, notes: 'x' })]),
        ticks: { 'printLog:o1': { fields: ['notes'], payment: { amount: 400, day: '2026-12-02' }, planRev: 5 } } };
    })(),
    (() => {
      const mac = job('o1', { price: 100, paidAmount: 90, paymentStatus: 'partial' });
      return { name: 'more than is owed: over_balance from orderPayment, never capped',
        root: baseRoot({ printLog: [mac] }), request: req('r2b', [edit(mac, { paidAmount: 140 })]),
        ticks: { 'printLog:o1': { payment: { amount: 50, day: '2026-12-02' }, planRev: 5 } } };
    })(),
    (() => {
      const mac = job('o1', { paidAmount: 700, paymentStatus: 'partial' });
      return { name: 'a price below what was paid is refused by applyJobEdit: the 700 received stays',
        root: baseRoot({ printLog: [mac] }), request: req('r3', [edit(mac, { price: 500 })]),
        ticks: { 'printLog:o1': { fields: ['price'], planRev: 5 } } };
    })(),
    (() => {
      const mac = job('o1');
      return { name: 'a discount re-prices the job forward through applyJobEdit',
        root: baseRoot({ printLog: [mac] }), request: req('r4', [edit(mac, { discountPct: 10 })]),
        ticks: { 'printLog:o1': { fields: ['discountPct'], planRev: 5 } } };
    })(),
    (() => {
      const mac = job('o1', { zatcaStatus: 'reported', zatcaUuid: 'u-1', invoiceNum: 'INV-2026-0007' });
      return { name: 'a job reported to ZATCA: its money does not move',
        root: baseRoot({ printLog: [mac] }), request: req('r5', [edit(mac, { shippingCost: 30 })]),
        ticks: { 'printLog:o1': { fields: ['shippingCost'], planRev: 5 } } };
    })(),
    (() => {
      const mac = job('o1');
      return { name: 'not on the allowlist: shown, never taken (gift card, carry, payment log, instalments)',
        root: baseRoot({ printLog: [mac] }),
        request: req('r6', [edit(mac, { giftCardDiscount: 200, carriedFrom: { amount: 50 }, paymentLog: [{ amount: 9 }], instalments: [1] })]),
        ticks: { 'printLog:o1': { fields: ['giftCardDiscount'], planRev: 5 } } };
    })(),
    (() => {
      const s = spool();
      return { name: 'a spool\'s weight is stock: information only; its colour is taken',
        root: baseRoot({ inventory: [s] }), request: req('r7', [delta('inventory', Object.assign({}, s, { weight: 400, color: 'jet black' }), 3)]),
        ticks: { 'inventory:s1': { fields: ['color', 'weight'], planRev: 3 } } };
    })(),
    { name: 'expenses wait for the filed-period rules: shown, not taken',
      root: baseRoot({ expenses: [{ id: 'e1', amount: 50, date: '2026-11-02', rev: 1 }] }),
      request: req('r8', [delta('expenses', { id: 'e1', amount: 60, date: '2026-11-02', rev: 1 }, 1), delta('expenses', { id: 'e2', amount: 9, date: '2026-12-01' })]),
      ticks: { 'expenses:e1': { fields: ['amount'], planRev: 1 }, 'expenses:e2': { create: true } } },
    (() => {
      const s = spool({ weight: 1000 });
      return { name: 'a new finished job: created pending (numbered there), its stage an ordinary move; paid only as a payment',
        root: baseRoot({ inventory: [s] }),
        request: req('r9', [delta('printLog', job('n1', { status: 'completed', paidAmount: 300, paymentStatus: 'partial', materialDeducted: true,
          giftCardDiscount: 50, creditNotes: [{ id: 'x' }], zatcaUuid: 'z', invoiceKind: 'simplified', rev: 1,
          parts: [{ id: 'PRT-arm', name: 'Arm', filamentId: 's1', printWeight: 40, qty: 1, material: 'PLA' }] }))]),
        ticks: { 'printLog:n1': { create: true, status: true, payment: { amount: 300, day: '2026-12-01' } } } };
    })(),
    (() => {
      const mac = job('q1', { status: 'quote' });
      return { name: 'a quote accepted in an import is numbered inside the write',
        root: baseRoot({ printLog: [mac] }), request: req('r10', [edit(mac, { status: 'pending' })]),
        ticks: { 'printLog:q1': { status: true, planRev: 5 } } };
    })(),
    (() => {
      const a = job('o1'); const b = job('o2', { rev: 9 });
      return { name: 'nothing ticked: declined, and stale when the phone says its copy is older',
        root: baseRoot({ printLog: [a, b] }), request: req('r11', [edit(a, { notes: 'a' }), edit(b, { notes: 'b' }, 7)]),
        ticks: {} };
    })(),
    (() => {
      const mac = job('o1');
      return { name: 'planRev is required for a record the book holds',
        root: baseRoot({ printLog: [mac] }), request: req('r12', [edit(mac, { notes: 'n' })]),
        ticks: { 'printLog:o1': { fields: ['notes'] } } };
    })(),
    (() => {
      const mac = job('o1', { rev: 6 });
      return { name: 'the record moved while the sheet was open: never forced',
        root: baseRoot({ printLog: [mac] }), request: req('r13', [edit(mac, { notes: 'n' })]),
        ticks: { 'printLog:o1': { fields: ['notes'], planRev: 5 } } };
    })(),
    (() => {
      const mac = job('o1');
      return { name: 'ticks that change nothing are never "taken"',
        root: baseRoot({ printLog: [mac] }), request: req('r14', [edit(mac, { notes: 'n' })]),
        ticks: { 'printLog:o1': { fields: ['paidAmount'], create: true, planRev: 5 } } };
    })(),
    (() => {
      const paid = job('o1', { paidAmount: 100, paymentStatus: 'partial' });
      const plain = job('o2');
      return { name: 'removals by record-delete: a paid job and a customer with jobs stay; an unpaid job goes; a waiting-list entry goes',
        root: baseRoot({ printLog: [paid, plain], waitingList: [{ id: 'w1', name: 'Enquiry', rev: 1 }],
          wasteLog: [{ id: 'wl1', orderId: 'o2', grams: 5 }] }),
        request: req('r15', [], [tomb('printLog', 'o1', 5), tomb('printLog', 'o2', 5), tomb('waitingList', 'w1', 1), tomb('clients', 'c1', 2)]),
        ticks: { 'printLog:o1': { remove: true, planRev: 5 }, 'printLog:o2': { remove: true, planRev: 5 },
          'waitingList:w1': { remove: true, planRev: 1 }, 'clients:c1': { remove: true, planRev: 2 } } };
    })(),
    { name: 'a waiting-list entry\'s status goes through waitingListPatch',
      root: baseRoot({ waitingList: [{ id: 'w1', name: 'Enquiry', status: 'active', rev: 1 }] }),
      request: req('r21', [delta('waitingList', { id: 'w1', name: 'Enquiry', status: 'reminded', reminderDate: '2026-12-09', rev: 1 }, 1)]),
      ticks: { 'waitingList:w1': { fields: ['status', 'reminderDate'], planRev: 1 } } },
    { name: 'a new customer is ticked by default; one that may already exist is not',
      root: baseRoot(),
      request: req('r16', [delta('clients', { id: 'c2', name: 'Acme Robotics', phone: '0501112222', tier: 'gold', creditBalance: 99 }),
        delta('clients', { id: 'c3', name: 'nora ', phone: '' })]),
      ticks: { 'clients:c2': { create: true } } },
    { name: 'a masked secret is never written',
      root: baseRoot(),
      request: req('r17', [delta('clients', { id: 'c1', name: 'Nora', rev: 2, email: 'n@x.sa', portalToken: '__KHAYT_MASKED__' }, 2),
        delta('suppliers', { id: 'p1', name: 'Filaments Co', apiKey: '__KHAYT_MASKED__' })]),
      ticks: { 'clients:c1': { fields: ['email', 'portalToken'], planRev: 2 }, 'suppliers:p1': { create: true } } },
    (() => {
      const mac = job('o1', { paidAmount: 100, paymentStatus: 'partial', paidAt: '2026-12-04' });
      return { name: 'an imported payment never moves paidAt backwards; the audit names the import and the owner',
        root: baseRoot({ printLog: [mac] }), request: req('r18', [edit(mac, { paidAmount: 150 })]),
        ticks: { 'printLog:o1': { payment: { amount: 50, day: '2026-11-30' }, planRev: 5 } } };
    })(),
    (() => {
      const mac = job('o1', { project: 'Old name' });
      return { name: 'the Mac\'s title, and a gone record\'s phone name without bidi controls',
        root: baseRoot({ printLog: [mac] }),
        request: req('r19', [edit(mac, { project: 'New name' })], [tomb('waitingList', 'w9')],
          { 'waitingList:w9': '‮evil‬ enquiry' }),
        ticks: {} };
    })(),
    (() => {
      const mac = job('o1');
      return { name: 'taken in part: what the owner left stays a loss',
        root: baseRoot({ printLog: [mac] }), request: req('r20', [edit(mac, { notes: 'n', dueDate: '2026-12-20' })]),
        ticks: { 'printLog:o1': { fields: ['notes'], planRev: 5 } } };
    })(),
    // ── The re-review at 5c3e30ea4 (R1–R6) ─────────────────────────────────
    { name: 'R2: a part-used new spool is created part-used: 750 of 1000',
      root: baseRoot(),
      request: req('r40', [delta('inventory', { id: 's9', material: 'PETG', color: 'red', weight: 750, weightTotal: 1000, usageHistory: [{ g: 250 }] })]),
      ticks: { 'inventory:s9': { create: true } } },
    { name: 'R1: new records carry their create allowlist; what they do not carry is a named loss',
      root: baseRoot(),
      request: req('r41', [
        delta('waitingList', { id: 'w5', project: 'Drone frame', name: 'Sami', phone: '0551234567', description: 'two arms', estimatedValue: 300, status: 'active', addedAt: '2026-12-01T08:00:00.000Z', mood: 'keen' }),
        delta('clients', { id: 'c7', name: 'Delta Labs', nameAr: 'دلتا', vatNumber: '300000000000003', crNumber: '1010', currency: 'SAR', tier: 'gold', creditBalance: 99 }),
        delta('consumables', { id: 'k1', name: 'Box S', unit: 'pcs', stock: 40, minStock: 10, isPackaging: true, lastCount: '2026-11-01' }),
        delta('printLog', job('n2', { status: 'pending', extraLines: [{ label: 'Rush', amount: 50 }], depositAmount: 100, quoteExpiresAt: '2026-12-30', rev: 1 })),
      ]),
      ticks: { 'waitingList:w5': { create: true }, 'clients:c7': { create: true }, 'consumables:k1': { create: true }, 'printLog:n2': { create: true } } },
    { name: 'R3/R4: a part that cannot be read fails ITS key only; the next key is still taken',
      root: baseRoot(),
      request: req('r42', [delta('printLog', job('n3', { parts: [null], rev: 1 })), delta('waitingList', { id: 'w6', project: 'Lamp', status: 'active' })]),
      ticks: { 'printLog:n3': { create: true }, 'waitingList:w6': { create: true } } },
    { name: 'R4: a phone part is cleaned to the part allowlist (no status, no delivered; its cost stays)',
      root: baseRoot(),
      request: req('r43', [delta('printLog', job('n4', { price: 200, rev: 1, parts: [{ id: 'PRT-x', name: 'Cap', filamentId: 's1', printWeight: 12, qty: 2,
        partStatus: 'done', delivered: true, baseCost: 3, additionalSpools: [{ weight: 5 }], junk: 'x' }] }))]),
      ticks: { 'printLog:n4': { create: true } } },
    { name: 'R4: a negative part weight refuses the job',
      root: baseRoot(),
      request: req('r44', [delta('printLog', job('n5', { rev: 1, parts: [{ id: 'PRT-y', printWeight: -5, qty: 1 }] }))]),
      ticks: { 'printLog:n5': { create: true } } },
    (() => {
      const mac = job('o1', { status: 'quote', paidAmount: 0 });
      return { name: 'R6: a payment without a confirmed day is not recorded',
        root: baseRoot({ printLog: [mac] }), request: req('r45', [edit(mac, { paidAmount: 50 })]),
        ticks: { 'printLog:o1': { payment: { amount: 50 }, planRev: 5 } } };
    })(),
    { name: 'R6: a failed key leaks no effects (moved, then its payment refused)',
      root: baseRoot({ inventory: [spool({ weight: 1000 })] }),
      request: req('r46', [delta('printLog', job('n6', { status: 'completed', price: 100, paidAmount: 500, rev: 1,
        parts: [{ id: 'PRT-z', filamentId: 's1', printWeight: 40, qty: 1 }] }))]),
      ticks: { 'printLog:n6': { create: true, status: true, payment: { amount: 400, day: '2026-12-01' } } } },
    { name: 'R6: the phone\'s invoice number is never copied',
      root: baseRoot(),
      request: req('r47', [delta('printLog', job('n7', { status: 'pending', invoiceNum: 'INV-PHONE-9', invoiceNumber: 'INV-PHONE-9', rev: 1 }))]),
      ticks: { 'printLog:n7': { create: true } } },
    (() => {
      const mac = job('o1', { paidAmount: 100, paymentStatus: 'partial' });
      return { name: 'R6: a reopened request offers no payment, so a payment tick is refused',
        root: baseRoot({ printLog: [mac] }), request: Object.assign(req('r48', [edit(mac, { paidAmount: 150 })]), { reopened: true }),
        ticks: { 'printLog:o1': { payment: { amount: 50, day: '2026-12-01' }, planRev: 5 } } };
    })(),
    (() => {
      const mac = job('o1', { status: 'completed' });
      return { name: 'R6: a stage a move cannot reach (delivered) says so',
        root: baseRoot({ printLog: [mac] }), request: req('r49', [edit(mac, { status: 'delivered' })]),
        ticks: { 'printLog:o1': { status: true, planRev: 5 } } };
    })(),
    { name: 'R6: a field of the wrong type is shown, not taken (spool, customer, supplier)',
      root: baseRoot({ inventory: [spool()], suppliers: [{ id: 'p2', name: 'Filaments Co', leadDays: 3, rev: 1 }] }),
      request: req('r50', [
        delta('inventory', Object.assign(spool(), { cost: 'abc' }), 3),
        delta('clients', { id: 'c1', name: 42, phone: '+966 50 123 4567', rev: 2 }, 2),
        delta('suppliers', { id: 'p2', name: 'Filaments Co', leadDays: 'soon', rev: 1 }, 1),
      ]),
      ticks: { 'inventory:s1': { fields: ['cost'], planRev: 3 }, 'clients:c1': { fields: ['name'], planRev: 2 },
        'suppliers:p2': { fields: ['leadDays'], planRev: 1 } } },
  ].map((c) => {
    const plan = IO.importPlan(c.root, c.request);
    const before = JSON.stringify(c.root);
    const out = IO.importApply(c.root, c.request, c.ticks, opts());
    if (JSON.stringify(c.root) !== before) throw new Error(`importApply changed its input: ${c.name}`);
    return Object.assign({}, c, { opts: opts(), plan, out: { root: out.root, outcome: out.outcome, losses: out.losses, effects: out.effects } });
  });
}

/** What reaches a host, from a step's raw effects. */
function effectCases() {
  const raw = [{ type: 'save' }, { type: 'render' }, { type: 'toast_saved' }, { type: 'webhook', event: 'payment_received' },
    { type: 'order_webhook', event: 'paid' }, { type: 'email', status: 'payment_received' }, { type: 'telegram', status: 'completed' },
    { type: 'accounting' }, { type: 'deduct_filament' }, { type: 'republish_portal' }, { type: 'ensure_survey_token' }];
  return [
    { name: 'default: no customer messages, no webhooks', effects: raw, opts: {}, out: IO.hostEffects(raw, {}) },
    { name: 'Also notify connected apps: webhooks, still no customer messages', effects: raw, opts: { notifyApps: true }, out: IO.hostEffects(raw, { notifyApps: true }) },
  ];
}

/** A route body carrying `quiet: true` still emits: there is no quiet flag. */
function quietCase() {
  const root = baseRoot({ printLog: [job('o1', { paidAmount: 100, paymentStatus: 'partial' })] });
  const r = LanRest.orderPayment(root, 'o1', { amount: 50, quiet: true }, { nowMs: NOW, today: TODAY, rand: '1', actor: { device: 'd', role: 'owner' } });
  return { name: 'orderPayment with quiet:true still emits its webhook and email', types: ((r.emit && r.emit.payload.effects) || []).map((e) => e.type) };
}

/** The book as the host's write leaves it: every taken record one rev on. */
function committed(root, outcome) {
  const out = Object.assign({}, root);
  for (const key of outcome.taken) {
    const at = key.indexOf(':');
    const coll = key.slice(0, at); const id = key.slice(at + 1);
    out[coll] = (out[coll] || []).map((r) => (r && r.id === id ? Object.assign({}, r, { rev: (Number(r.rev) || 0) + 1 }) : r));
  }
  return out;
}

function stubCases() {
  const mac = job('o1');
  const request = req('r30', [edit(mac, { notes: 'n' })]);
  const out = IO.importApply(baseRoot({ printLog: [mac] }), request, { 'printLog:o1': { fields: ['notes'], planRev: 5 } }, opts());
  // The host's write stamps a new rev on each record it changed; the stamp is
  // taken on the book AS WRITTEN.
  const applied = { outcome: out.outcome, root: committed(out.root, out.outcome) };
  const stamp = IO.bookStampOf(applied.root, applied.outcome);
  const stub = IO.importStub(request, applied.outcome, stamp, NOW);
  const entry = { request, stub, stampOkSince: null };
  const restored = baseRoot({ printLog: [mac] });   // a backup from before the decision
  const sameRevOtherContent = baseRoot({ printLog: [Object.assign({}, applied.root.printLog[0], { notes: 'something else' })] });
  const deletedSince = baseRoot({ printLog: [] });
  const movedOn = baseRoot({ printLog: [Object.assign({}, applied.root.printLog[0], { rev: 9, notes: 'later' })] });
  const otherBook = Object.assign({}, restored, { settings: { bookId: '00000000-0000-4000-8000-000000000002' } });
  const lostRemoval = IO.bookStampOf(baseRoot(), { taken: ['printLog:o1'] });
  const at = (days) => NOW + days * DAY;
  const first = IO.importPrune([entry], applied.root, at(1));
  const ninety = IO.importPrune(first.entries, applied.root, at(91));
  const unreadable = { request, stub: Object.assign({}, stub, { decidedAt: 'not a date' }), stampOkSince: null };
  const reopenedRequest = Object.assign({}, request, { reopened: true, deltas: [edit(mac, { notes: 'n', paidAmount: 50 })] });
  return {
    inputs: { request, outcome: applied.outcome, now: NOW, committedRoot: applied.root, restoredRoot: restored, entry,
      sameRevOtherContent, deletedSince, movedOn, otherBook, unreadable, reopenedRequest,
      lostRemovalStamp: lostRemoval, days: { d1: at(1), d91: at(91), d366: at(366), d2: at(2), d100: at(100) } },
    stamp, stub,
    prunedAnswer: IO.prunedAnswer(stub),
    lost: {
      committed: IO.stampLost(applied.root, stamp),
      restored: IO.stampLost(restored, stamp),
      sameRevOtherContent: IO.stampLost(sameRevOtherContent, stamp),
      deletedSince: IO.stampLost(deletedSince, stamp),
      movedOn: IO.stampLost(movedOn, stamp),
      otherBook: IO.stampLost(otherBook, stamp),
      removalUndone: IO.stampLost(baseRoot({ printLog: [mac] }), lostRemoval),
    },
    pruneDay1: first,
    pruneDay91: ninety,
    pruneDay366: IO.importPrune(ninety.entries, applied.root, at(366)),
    reopenRestored: IO.importPrune([entry], restored, at(2)),
    reopenAfterRequestPruned: IO.importPrune(ninety.entries, restored, at(100)),
    pruneUnreadable: IO.importPrune([unreadable], applied.root, at(1)),
    reopenedPlan: IO.importPlan(restored, reopenedRequest),
  };
}

function splitCase() {
  const entries = ['printLog:b', 'clients:z', 'printLog:a', 'clients:é', 'clients:Z'].map((key) => ({ key, record: { id: key, pad: 'x'.repeat(40) } }));
  return { entries, byTwo: IO.splitKeys(entries, 2), byBytes: IO.splitKeys(entries, 100, 150) };
}

function build() {
  return {
    about: 'lib/import-once.js, generated by scripts/import-once-vectors.js. The Mac\'s KhaytCore ImportOnce is held to this file.',
    constants: {
      PHONE_WRITABLE: IO.PHONE_WRITABLE, IMPORTABLE: IO.IMPORTABLE, CREATABLE: IO.CREATABLE, REMOVABLE: IO.REMOVABLE, CREATE: IO.CREATE, CREATE_ELSEWHERE: IO.CREATE_ELSEWHERE, TYPES: IO.TYPES, MOVABLE: IO.MOVABLE,
      PHONE_MONEY_FIELDS: IO.PHONE_MONEY_FIELDS, STOCK_FIELDS: IO.STOCK_FIELDS, NEVER_SHOWN: IO.NEVER_SHOWN, JOB_SHOWN_ELSEWHERE: IO.JOB_SHOWN_ELSEWHERE, MASK: IO.MASK,
      CUSTOMER_MESSAGES: IO.CUSTOMER_MESSAGES, WEBHOOKS: IO.WEBHOOKS,
      KEEP_REQUEST_DAYS: IO.KEEP_REQUEST_DAYS, KEEP_STUB_DAYS: IO.KEEP_STUB_DAYS,
    },
    apply: applyCases(),
    effects: effectCases(),
    quiet: quietCase(),
    stub: stubCases(),
    split: splitCase(),
  };
}

if (require.main === module) {
  const file = path.join(__dirname, '..', 'test/fixtures/import-once-vectors.json');
  fs.writeFileSync(file, JSON.stringify(build(), null, 2) + '\n');
  console.log('wrote', path.relative(process.cwd(), file));
}

module.exports = { build, applyCases, opts, baseRoot, job, spool, req, delta, tomb, edit };
