'use strict';
/**
 * Vectors for "import once" (item 12): lib/import-once.js importPlan,
 * importApply, hostEffects, the decided stub, restores and pruning, as inputs
 * and what the lib returns. The Mac's Swift ImportOnce (KhaytCore) is held to
 * the same file (ImportOnceVectorTests), with its money and status steps run
 * through the engine's existing `lanRest` rules.
 *
 * Run: node scripts/import-once-vectors.js
 */
const fs = require('fs');
const path = require('path');

// The rules the steps are: loaded as the desktop and the Mac's engine load them.
for (const m of ['order-money', 'order-payment', 'order-status', 'order-edit', 'order-new', 'pricing',
  'record-delete', 'invoice-document', 'content-languages']) {
  try { require(`../lib/${m}.js`); } catch (_) { /* optional for these vectors */ }
}
const IO = require('../lib/import-once.js');
const LanRest = require('../lib/lan-rest.js');

const NOW = Date.parse('2026-12-05T09:00:00.000Z');
const TODAY = '2026-12-05';
const DAY = 86400000;

const job = (id, extra) => Object.assign({ id, project: `Job ${id}`, status: 'printing', price: 1000, paidAmount: 0,
  paymentStatus: 'unpaid', rev: 5, clientId: 'c1', createdAt: '2026-11-20T10:00:00.000Z' }, extra || {});
const baseRoot = (extra) => Object.assign({
  settings: { invoiceNumberNext: 1, bookId: '00000000-0000-4000-8000-000000000001' },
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
const opts = (extra) => Object.assign({ now: NOW, today: TODAY, device: 'phone-1' }, extra || {});

/** The cases. Each runs importPlan, then importApply with the ticks. */
function applyCases() {
  return [
    (() => {
      const mac = job('o1', { paidAmount: 700, paymentStatus: 'partial' });
      const phone = Object.assign({}, mac, { paidAmount: 760, paidAt: '2026-12-02T10:00:00.000Z', dueDate: '2026-12-09', status: 'completed', notes: 'call first' });
      return { name: 'a payment is ADDED to the live total: Mac 700, owner types 40 → 740 (fields → status → payment)',
        root: baseRoot({ printLog: [mac] }), request: req('r1', [delta('printLog', phone, 5)]),
        ticks: { 'printLog:o1': { fields: ['dueDate', 'notes'], status: true, payment: { amount: 40, day: '2026-12-02' }, planRev: 5 } } };
    })(),
    (() => {
      const mac = job('o1', { paidAmount: 700, paymentStatus: 'partial' });
      const phone = Object.assign({}, mac, { paidAmount: 760, notes: 'x' });
      return { name: 'more than is owed: over_balance, the key could not be applied, and its fields are put back',
        root: baseRoot({ printLog: [mac] }), request: req('r2', [delta('printLog', phone, 5)]),
        ticks: { 'printLog:o1': { fields: ['notes'], payment: { amount: 400, day: '2026-12-02' } } } };
    })(),
    (() => {
      const a = job('o1'); const b = job('o2', { rev: 9 });
      return { name: 'nothing ticked: declined, and stale when the phone says its copy is older',
        root: baseRoot({ printLog: [a, b] }),
        request: req('r3', [delta('printLog', Object.assign({}, a, { notes: 'a' }), 5), delta('printLog', Object.assign({}, b, { notes: 'b' }), 7)]),
        ticks: {} };
    })(),
    { name: 'a new customer: ticked by default; one that may already exist is not',
      root: baseRoot(),
      request: req('r4', [delta('clients', { id: 'c2', name: 'Acme Robotics', phone: '0501112222' }),
        delta('clients', { id: 'c3', name: 'nora ', phone: '' })]),
      ticks: { 'clients:c2': { create: true } } },
    { name: 'a new job with a price: unticked by default; created without the phone\'s paid total',
      root: baseRoot(),
      request: req('r5', [delta('printLog', job('n1', { paidAmount: 300, paymentStatus: 'partial', paidAt: '2026-12-01', rev: 1 }))]),
      ticks: { 'printLog:n1': { create: true } } },
    (() => {
      const paid = job('o1', { paidAmount: 100, paymentStatus: 'partial' });
      const plain = { id: 'w1', name: 'Enquiry', rev: 1 };
      return { name: 'deletions: a paid job cannot be removed; a waiting-list entry can; a customer with jobs cannot',
        root: baseRoot({ printLog: [paid], waitingList: [plain] }),
        request: req('r6', [], [tomb('printLog', 'o1', 5), tomb('waitingList', 'w1', 1), tomb('clients', 'c1', 2)]),
        ticks: { 'printLog:o1': { remove: true }, 'waitingList:w1': { remove: true }, 'clients:c1': { remove: true } } };
    })(),
    (() => {
      const mac = job('o1', { discountPct: 0 });
      return { name: 'a discount re-prices the job on the Mac: shown, not taken',
        root: baseRoot({ printLog: [mac] }), request: req('r7', [delta('printLog', Object.assign({}, mac, { discountPct: 10 }), 5)]),
        ticks: { 'printLog:o1': { fields: ['discountPct'] } } };
    })(),
    (() => {
      const spool = { id: 's1', name: 'PLA Black', remaining: 520, color: 'black', rev: 3 };
      return { name: 'stock is information only: never a field to take',
        root: baseRoot({ inventory: [spool] }),
        request: req('r8', [delta('inventory', Object.assign({}, spool, { remaining: 400, color: 'jet black' }), 3)]),
        ticks: { 'inventory:s1': { fields: ['color', 'remaining'] } } };
    })(),
    (() => {
      const mac = job('o1', { rev: 6 });
      return { name: 'the record moved while the sheet was open: never forced',
        root: baseRoot({ printLog: [mac] }), request: req('r9', [delta('printLog', Object.assign({}, mac, { notes: 'n' }), 6)]),
        ticks: { 'printLog:o1': { fields: ['notes'], planRev: 5 } } };
    })(),
    { name: 'a collection a phone may not write: untakeable',
      root: baseRoot(), request: req('r10', [delta('machines', { id: 'm1', name: 'Renamed', rev: 1 }, 1)]),
      ticks: { 'machines:m1': { fields: ['name'] } } },
    (() => {
      const mac = job('o1', { paidAmount: 1000, paymentStatus: 'paid' });
      return { name: 'a paid job\'s customer is locked (#2375)',
        root: baseRoot({ printLog: [mac], clients: [{ id: 'c1', name: 'Nora' }, { id: 'c9', name: 'Other' }] }),
        request: req('r11', [delta('printLog', Object.assign({}, mac, { clientId: 'c9' }), 5)]),
        ticks: { 'printLog:o1': { fields: ['clientId'] } } };
    })(),
    (() => {
      const mac = job('q1', { status: 'quote' });
      return { name: 'a quote accepted in an import is numbered inside the write',
        root: baseRoot({ printLog: [mac] }), request: req('r12', [delta('printLog', Object.assign({}, mac, { status: 'pending' }), 5)]),
        ticks: { 'printLog:q1': { status: true } } };
    })(),
    (() => {
      const mac = job('o1');
      return { name: 'taken in part: what the owner left stays a loss',
        root: baseRoot({ printLog: [mac] }),
        request: req('r13', [delta('printLog', Object.assign({}, mac, { notes: 'n', dueDate: '2026-12-20' }), 5)]),
        ticks: { 'printLog:o1': { fields: ['notes'] } } };
    })(),
    (() => {
      const mac = job('o1', { project: 'Old name' });
      return { name: 'the Mac\'s title, and a gone record\'s phone name without bidi controls',
        root: baseRoot({ printLog: [mac] }),
        request: req('r14', [delta('printLog', Object.assign({}, mac, { project: 'New name' }), 5)], [tomb('expenses', 'e9')],
          { 'expenses:e9': '‮evil‬ receipt' }),
        ticks: {} };
    })(),
    (() => {
      const mac = job('o1', { status: 'quote', paidAmount: 0 });
      return { name: 'a payment without a confirmed day is not recorded',
        root: baseRoot({ printLog: [mac] }), request: req('r15', [delta('printLog', Object.assign({}, mac, { paidAmount: 50 }), 5)]),
        ticks: { 'printLog:o1': { payment: { amount: 50 } } } };
    })(),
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
  const request = req('r20', [delta('printLog', Object.assign({}, mac, { notes: 'n' }), 5)]);
  const out = IO.importApply(baseRoot({ printLog: [mac] }), request, { 'printLog:o1': { fields: ['notes'] } }, opts());
  // The host's write stamps a new rev on each record it changed; the stamp is
  // taken on the book AS WRITTEN.
  const applied = { outcome: out.outcome, root: committed(out.root, out.outcome) };
  const stamp = IO.bookStampOf(applied.root, applied.outcome);
  const stub = IO.importStub(request, applied.outcome, stamp, NOW);
  const entry = { request, stub, stampOkSince: null };
  const restored = baseRoot({ printLog: [mac] });   // a backup from before the decision
  const lostRemoval = IO.bookStampOf(baseRoot(), { taken: ['printLog:o1'] });
  const at = (days) => NOW + days * DAY;
  const first = IO.importPrune([entry], applied.root, at(1));
  const ninety = IO.importPrune(first.entries, applied.root, at(91));
  return {
    inputs: { request, outcome: applied.outcome, now: NOW, committedRoot: applied.root, restoredRoot: restored, entry,
      lostRemovalStamp: lostRemoval, days: { d1: at(1), d91: at(91), d366: at(366), d2: at(2), d100: at(100) } },
    stamp, stub,
    prunedAnswer: IO.prunedAnswer(stub),
    survives: IO.stampSurvives(applied.root, stamp),
    survivesRestored: IO.stampSurvives(restored, stamp),
    survivesRemovalUndone: IO.stampSurvives(baseRoot({ printLog: [mac] }), lostRemoval),
    pruneDay1: first,
    pruneDay91: ninety,
    pruneDay366: IO.importPrune(ninety.entries, applied.root, at(366)),
    reopenRestored: IO.importPrune([entry], restored, at(2)),
    reopenAfterRequestPruned: IO.importPrune(ninety.entries, restored, at(100)),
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
      PHONE_WRITABLE: IO.PHONE_WRITABLE, NEVER_OFFERED: IO.NEVER_OFFERED, PHONE_MONEY_FIELDS: IO.PHONE_MONEY_FIELDS,
      EDIT_RULE_FIELDS: IO.EDIT_RULE_FIELDS, REPRICE_FIELDS: IO.REPRICE_FIELDS, STOCK_FIELDS: IO.STOCK_FIELDS,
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

module.exports = { build };
