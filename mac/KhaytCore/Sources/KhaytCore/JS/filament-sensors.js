/**
 * Whether a Klipper machine has run out of filament, and which head did.
 *
 * ── WHY THIS IS NOT A HARDCODED OBJECT NAME ───────────────────────────────
 *
 * The obvious implementation, and the one another Moonraker client on GitHub
 * ships, is to query `filament_switch_sensor filament_sensor` and read
 * `filament_detected`. On the Snapmaker U1 on this bench that object DOES NOT
 * EXIST, and the query returns nothing at all — no error, no sensor, silence.
 * What the U1 actually publishes, from its own `/printer/objects/list`:
 *
 *     filament_motion_sensor e0_filament   { filament_detected, enabled }
 *     filament_motion_sensor e1_filament   …one per head, four of them
 *     filament_entangle_detect e0_filament { detect_factor: 1.0 }
 *     filament_detect                      { info: [ …RFID tray data… ] }
 *
 * Three lessons, each of which a hardcoded name gets wrong:
 *
 * 1. **Motion sensors count too.** Klipper has `filament_switch_sensor` and
 *    `filament_motion_sensor`; they publish the same two fields and mean the
 *    same thing to a shop. This printer has only the second kind.
 * 2. **`filament_entangle_detect` is not one of them.** It is Snapmaker's own,
 *    it reports a float rather than a boolean, and reading `filament_detected`
 *    off it gives `undefined` — which is not `false`, and must not become it.
 *    Nor is bare `filament_detect`, which is the RFID tray reader.
 * 3. **`enabled` is half the answer.** A sensor switched off still publishes
 *    `filament_detected`, and the value is meaningless. Ignoring `enabled` is
 *    how you tell a shop to go and load a spool that is already loaded.
 *
 * ── AND WHICH HEAD ────────────────────────────────────────────────────────
 *
 * A toolchanger has one sensor per head, and only the printing head's answer
 * is news: head 3 having no filament while the job prints happily on head 1 is
 * not a runout, it is an empty slot. Klipper names the live head in
 * `toolhead.extruder`, and the printer's own configuration says which head a
 * motion sensor watches (`extruder: extruder1`; both U1s here do, read Dec 24
 * 2026). Its name (`eN_filament`) is only the fallback. Where neither says, see
 * `runout`: an empty parked head is never news.
 *
 * ── THE THREE-WAY ANSWER ──────────────────────────────────────────────────
 *
 * `true` / `false` / **null**, and the null is load-bearing. A machine with no
 * sensor is not a machine with filament; it is a machine that cannot tell you.
 * Reporting `false` for it would put "filament fine" on a screen that has no
 * idea, which is the failure this codebase keeps finding in other shapes.
 */
(function (global) {

  /** The two Klipper sections that are runout sensors, and nothing else. */
  const KINDS = ['filament_switch_sensor', 'filament_motion_sensor'];

  /**
   * The sensor object names in a `/printer/objects/list` reply.
   *
   * @param {object} listReply the parsed body of `/printer/objects/list`
   * @returns {string[]} full object names, e.g. `filament_motion_sensor e1_filament`
   */
  function sensorNames(listReply) {
    const all = listReply && listReply.result && listReply.result.objects;
    if (!Array.isArray(all)) return [];
    return all.filter((name) => typeof name === 'string'
      && KINDS.some((k) => name.startsWith(k + ' ')));
  }

  /** Those names as a query string fragment, URL-encoded (the space matters). */
  function queryFor(names) {
    return (names || []).map((n) => encodeURIComponent(n)).join('&');
  }

  /**
   * The bare sensor name without its section — `e1_filament`.
   */
  function shortName(objectName) {
    const i = String(objectName).indexOf(' ');
    return i < 0 ? String(objectName) : String(objectName).slice(i + 1);
  }

  /**
   * The sensor belonging to the live head, or null when the pairing does not
   * hold. `extruder` → `e0_…`, `extruder2` → `e2_…`.
   */
  function sensorForHead(names, activeExtruder) {
    const head = String(activeExtruder || 'extruder');
    const m = /^extruder(\d*)$/.exec(head);
    if (!m) return null;
    const n = m[1] === '' ? '0' : m[1];
    const want = 'e' + n + '_';
    return (names || []).find((full) => shortName(full).startsWith(want)) || null;
  }

  /** The config query that says which head each sensor watches. Large (about 100 KB on a U1): once per machine. */
  const HEADS_PATH = '/printer/objects/query?configfile=settings';

  /** Whether that question is worth asking: only where there is a head, or a sensor, to mistake for another. */
  function needsHeads(names, heads) {
    const n = (names || []).length;
    return n > 1 || (n > 0 && heads > 1);
  }

  /**
   * Which head each sensor watches, as the printer's own configuration says:
   * `{ 'filament_motion_sensor e1_filament': 'extruder1' }`. Klipper requires
   * `extruder` on every `filament_motion_sensor`; a `filament_switch_sensor`
   * has none, and is left out. Klipper lowercases nothing in a section's name
   * but some hosts do, so the match ignores case.
   */
  function sensorHeads(configReply, names) {
    const st = configReply && configReply.result && configReply.result.status;
    const settings = st && st.configfile && st.configfile.settings;
    const out = {};
    if (!settings || typeof settings !== 'object') return out;
    const byName = new Map(Object.keys(settings).map((k) => [k.toLowerCase(), settings[k]]));
    for (const name of names || []) {
      const section = byName.get(String(name).toLowerCase());
      const head = section && typeof section === 'object' ? section.extruder : null;
      if (typeof head === 'string' && head.trim()) out[name] = head.trim();
    }
    return out;
  }

  /**
   * Has this machine run out?
   *
   * The printing head's own sensor answers: the one the printer says watches
   * it (`ctx.sensorHeads`), else the one named for it. With neither, a sensor
   * known to be another head's is never news. What is left may be any head's,
   * so on a machine with several it counts only when every one says no: an
   * empty PARKED head must not stop a print that is going well (Dec 24 2026).
   * With one head, any sensor that says no is a runout.
   *
   * @param {object} statusObjects the `result.status` of an objects query
   * @param {string[]} names       the sensor object names being watched
   * @param {string} [activeExtruder] `toolhead.extruder`, when known
   * @param {{sensorHeads?: object, heads?: number}} [ctx]
   * @returns {{out: boolean|null, sensor: string|null, watched: number}}
   *          `out` is null when nothing can answer: no sensors, every one
   *          of them switched off, or none that can be the printing head's.
   */
  function runout(statusObjects, names, activeExtruder, ctx) {
    const status = statusObjects || {};
    const c = ctx || {};
    const said = c.sensorHeads && typeof c.sensorHeads === 'object' ? c.sensorHeads : {};
    const all = (names || []).filter((n) => status[n] && typeof status[n] === 'object');
    // A sensor that is off publishes a reading that means nothing.
    const live = all.filter((n) => status[n].enabled !== false
      && typeof status[n].filament_detected === 'boolean');
    if (!live.length) return { out: null, sensor: null, watched: 0 };
    const watched = live.length;
    const empty = (n) => status[n].filament_detected === false;
    const head = String(activeExtruder || 'extruder');

    // The printing head's sensors are the only ones whose answer is news. A
    // head can have two (a switch and a motion sensor): either one saying no counts.
    const own = live.filter((n) => said[n] === head);
    if (own.length) {
      const gone = own.find(empty);
      return { out: !!gone, sensor: gone || own[0], watched };
    }
    const unsaid = (names || []).filter((n) => !said[n]);
    const mine = sensorForHead(unsaid.filter((n) => live.includes(n)), head);
    if (mine) return { out: empty(mine), sensor: mine, watched };

    const elsewhere = (n) => !!said[n] || (c.heads > 1 && /^e\d+_/.test(shortName(n)));
    const rest = live.filter((n) => !elsewhere(n));
    if (!rest.length) return { out: null, sensor: null, watched };
    const gone = rest.filter(empty);
    if (!gone.length) return { out: false, sensor: null, watched };
    if (c.heads > 1 && gone.length < rest.length) return { out: null, sensor: null, watched };
    return { out: true, sensor: gone[0], watched };
  }

  const api = { KINDS, HEADS_PATH, sensorNames, queryFor, shortName, sensorForHead, needsHeads, sensorHeads, runout };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytFilamentSensors = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
