'use strict';
/**
 * The three connector IPC handlers that gate a send on THIS computer's confirmation (connectors
 * v1.1, gap 3), as plain functions so they can be tested by behaviour (main.js registers them).
 *
 * Main decides with what is ON DISK: the entry, its grant and the shop it belongs to. The window
 * passes an id, and for a confirm the grant the sheet SHOWED; main confirms only when the grant
 * on disk asks for no more than that (grantWithin), so a grant that widened between the sheet and
 * the press is never confirmed unseen (the window gets the disk's grant back and asks again).
 *
 * THREAT MODEL: the window is trusted code. A window that is not (a compromised renderer) could
 * call confirm with any id and the grant it reads from the book, without ever drawing the sheet;
 * this gate protects the shop from SENDING unconfirmed, not from its own window. It still cannot
 * confirm more than the book's grant, cannot see a secret, and cannot send without main.
 */
const M = require('../plugin-manifest.js');

const BOOK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * deps: { on, readDisk() → book|null, updateStoreOnDisk(mutate) → book, confirmations
 *   (lib/main/connector-confirmations.js), pluginSend ({ send }), openExternal(url),
 *   isAllowedExternalUrl(url), newId() }
 */
function createConnectorIpc(deps) {
  const shopKey = (settings) => M.connectorShopKey(settings);
  const settingsOf = (book) => ((book && book.settings) || {});
  const pluginsOf = (settings) => (Array.isArray(settings.plugins) ? settings.plugins : []);
  const confirmedHere = (entry, settings) =>
    !!(entry && typeof entry.id === 'string' && deps.confirmations.isConfirmed(shopKey(settings), entry.id, entry.granted));

  /** Which installed connectors this computer has confirmed: { [id]: true|false }. Prunes the rest. */
  async function confirmed() {
    if (!deps.on) return {};
    try {
      const settings = settingsOf(deps.readDisk());
      const plugins = pluginsOf(settings);
      const ids = plugins.filter((p) => p && typeof p.id === 'string').map((p) => p.id);
      try { deps.confirmations.prune(shopKey(settings), ids); } catch (_) { /* never blocks the answer */ }
      const out = {};
      for (const p of plugins) if (p && typeof p.id === 'string') out[p.id] = confirmedHere(p, settings);
      return out;
    } catch (_) { return {}; }
  }

  /**
   * The shop pressed Send / Confirm on this computer, on a sheet that showed `shownGrant`.
   * Confirmed only when the grant on disk is within it; otherwise { refused: 'changed' } with the
   * disk's manifest and grant, so the window shows the sheet again for what it really is.
   */
  async function confirm(req) {
    if (!deps.on) return { ok: false, refused: 'off' };
    try {
      const r = req && typeof req === 'object' ? req : {};
      const id = typeof r.id === 'string' ? r.id : '';
      let settings = settingsOf(deps.readDisk());
      const plugins = pluginsOf(settings);
      const entry = plugins.find((p) => p && p.id === id);
      if (!entry) return { ok: false, refused: 'missing' };
      if (!M.grantWithin(entry.granted, r.grant)) {
        return { ok: false, refused: 'changed', manifest: entry.manifest, granted: entry.granted, version: entry.version };
      }
      // Off the cloud and no id yet: the book gets its own, ONCE, inside the store's write chain
      // (an id already there, from any writer, is kept), and handed back to the window.
      if (!shopKey(settings)) {
        const next = await deps.updateStoreOnDisk((cur) => {
          const st = (cur && cur.settings) || {};
          if (typeof st.bookId === 'string' && BOOK_ID_RE.test(st.bookId)) return cur;
          return { ...cur, settings: { ...st, bookId: deps.newId() } };
        });
        settings = settingsOf(next) || settingsOf(deps.readDisk());
      }
      const shop = shopKey(settings);
      if (!shop) return { ok: false, refused: 'no_shop' };
      const live = plugins.filter((p) => p && typeof p.id === 'string').map((p) => p.id);
      // The DISK's grant is what is kept: it is within what the shop saw, so it asks for no more.
      if (!deps.confirmations.confirm(shop, entry.id, entry.granted, live)) return { ok: false, refused: 'no_grant' };
      return { ok: true, bookId: typeof settings.bookId === 'string' ? settings.bookId : undefined };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  }

  /** One send. Not confirmed on this computer: nothing is built, nothing goes out. */
  async function send(req) {
    if (!deps.on) return { ok: false, refused: 'off' };
    try {
      const r = req && typeof req === 'object' ? req : {};
      const disk = deps.readDisk();
      const settings = settingsOf(disk);
      const entry = pluginsOf(settings).find((p) => p && p.id === r.id);
      if (entry && !confirmedHere(entry, settings)) return { ok: false, refused: 'not_confirmed' };
      const trigger = r.action ? { action: String(r.action) } : { event: String(r.event || '') };
      const out = await deps.pluginSend.send({ entry, trigger, records: r.records || {}, delivery: r.delivery, settings: disk && disk.settings });
      if (out.ok && out.method === 'OPEN') {
        if (!deps.isAllowedExternalUrl(out.url)) return { ok: false, refused: 'url' };
        await deps.openExternal(out.url);
      }
      return out;
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  return { confirmed, confirm, send };
}

module.exports = { createConnectorIpc };
