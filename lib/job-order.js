'use strict';

/**
 * THE ONE ORDER OF OPEN JOBS, in all apps (Dev Hub, Dec 24 2026): what is late first, then today,
 * then what comes next, then what has no date; inside each, urgent, high, normal; then the due day;
 * then the older job; then the id. An urgent job with no date counts as due today. Held to
 * test/fixtures/job-order-vectors.json, which the Mac and the iPhone are held to as well.
 *
 * A DAY is the day in the shop. `YYYY-MM-DD` as written; with a time and Z or an offset, the day
 * that moment falls on here; with a time and neither, the day as written. Anything else is no date,
 * and the job stays, among those without one: never `new Date(text)`, which reads junk in places.
 *
 * Pure: `now` is given (milliseconds), and `zone` only where the shop is not where this runs.
 */
(function (global) {

  const LEVELS = ['urgent', 'high', 'normal'];
  const GROUPS = ['late', 'today', 'next', 'noDate'];
  const CLOSED = ['quote', 'split', 'completed', 'shipped', 'delivered', 'cancelled', 'canceled'];
  const WAITS = ['pending', 'queued'];
  const NO_DAY = '9999';

  const text = (v) => (typeof v === 'number' ? String(v) : v);
  const statusOf = (o) => (o.status == null || o.status === '' ? 'pending' : o.status);
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const two = (n) => String(n).padStart(2, '0');

  /** The day `ms` falls on, in `zone` or, without one, on this computer's clock. */
  function dayAt(ms, zone) {
    const d = new Date(ms);
    if (!zone) return `${String(d.getFullYear()).padStart(4, '0')}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(d).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  }

  const DAY = /^\d{4}-\d\d-\d\d$/;
  const MOMENT = /^(\d{4}-\d\d-\d\d)T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)?$/;

  /** The day a stored date names, or null when it names none. */
  function dayOf(value, zone) {
    if (typeof value !== 'string') return null;
    if (DAY.test(value)) {
      const d = new Date(value + 'T00:00:00Z');
      return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value ? value : null;
    }
    const m = MOMENT.exec(value);
    if (!m || !dayOf(m[1])) return null;
    return m[5] ? dayAt(Date.parse(value), zone) : m[1];
  }

  /** The level a job is at, as lib/order-edit.js priorityOf reads it. */
  function levelOf(o) {
    return LEVELS.includes(o.priorityLevel) ? o.priorityLevel : (o.priority ? 'high' : 'normal');
  }

  /** Is this job still to be done? A status nobody knows is: the job is shown rather than lost. */
  function isOpen(o) {
    return !!o && typeof o === 'object' && !o.voidedAt && !CLOSED.includes(o.status);
  }

  /** Where one job stands: its group, its due day (null without one), and what sorts it. */
  function placeOf(o, ctx) {
    const c = ctx || {};
    const today = dayAt(Number.isFinite(c.now) ? c.now : Date.now(), c.zone);
    return place(o, today, c.zone);
  }

  function place(o, today, zone) {
    const due = dayOf(o.dueDate, zone);
    const level = levelOf(o);
    // Urgent with no date is due today; its row says Urgent, not Today.
    const saysUrgent = !due && level === 'urgent';
    const by = saysUrgent ? today : due;
    return {
      order: o, due, level, saysUrgent,
      group: !by ? 'noDate' : by < today ? 'late' : by === today ? 'today' : 'next',
      by: by || '', made: dayOf(o.date, zone) || NO_DAY, id: text(o.id),
    };
  }

  function comparePlaces(a, b) {
    return GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group)
      || LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level)
      || compare(a.by, b.by) || compare(a.made, b.made) || compare(a.id, b.id);
  }

  /** Every open job with its place, in order. */
  function ordered(orders, ctx) {
    const c = ctx || {};
    const today = dayAt(Number.isFinite(c.now) ? c.now : Date.now(), c.zone);
    return (Array.isArray(orders) ? orders : []).filter(isOpen).map((o) => place(o, today, c.zone)).sort(comparePlaces);
  }

  /** Is this job given to that machine? By its id; by the name only for an old job with no id, and
   *  only while one machine has that name. */
  function isGivenTo(o, machine, machines) {
    if (!machine) return false;
    const given = text(o.machineId);
    if (given != null && given !== '') return given === text(machine.id);
    return !!machine.name && o.machine === machine.name
      && (Array.isArray(machines) ? machines : [machine]).filter((m) => m && m.name === machine.name).length === 1;
  }

  /** What waits for that machine, in order: pending or queued, and given to it. The first is next. */
  function waitingFor(machine, orders, machines, ctx) {
    return ordered(orders, ctx)
      .filter((p) => WAITS.includes(statusOf(p.order)) && isGivenTo(p.order, machine, machines))
      .map((p) => p.order);
  }

  const api = { GROUPS, LEVELS, dayOf, dayAt, levelOf, isOpen, placeOf, comparePlaces, ordered, isGivenTo, waitingFor };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (global) global.KhaytJobOrder = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
