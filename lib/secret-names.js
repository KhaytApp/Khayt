/**
 * Each secret, named the way the shop finds it in Settings (both apps).
 *
 * A restore that cannot carry a secret forward (the book it replaces could not
 * be read, nor its rollback copy) leaves that secret EMPTY rather than write a
 * backup's mask over it as if it were the secret, and the shop is told which
 * to set again: "Email", "Tabby", "Printer: Big U1". This maps every path of
 * lib/store-secret-paths.js SECRET_PATHS to the i18n key of its settings
 * area (`secret.area.*`, real keys in every renderer locale; the Mac resolves
 * desktop keys through its own dictionary), and lists what to set again.
 *
 *   secretArea(path)            → the area's i18n key
 *   listToReenter(book, found)  → [{ area, machine?:{id,name}, connector?:{id,name} }]
 *
 * Never a value: only where a secret lives. Pure, no require(): loaded as is
 * in the Mac's JavaScriptCore context (global.KhaytSecretNames).
 */
(function (global) {
  'use strict';

  var AREA = {
    'settings.emailConfig.apiKey': 'secret.area.email',
    'settings.emailConfig.smtpPassword': 'secret.area.email',
    'settings.smsConfig.authToken': 'secret.area.sms',
    'settings.smsConfig.token': 'secret.area.sms',
    'settings.smsConfig.appSid': 'secret.area.sms',
    'settings.smsConfig.secret': 'secret.area.sms',
    'settings.accountingSync.secret': 'secret.area.accounting',
    'settings.printLibrary.s3.secretAccessKey': 'secret.area.s3',
    'settings.printLibrary.gdrive.refreshToken': 'secret.area.gdrive',
    'settings.printLibrary.gdrive.clientSecret': 'secret.area.gdrive',
    'machines[].printerApi.apiKey': 'secret.area.printer',
    'machines[].printerApi.accessCode': 'secret.area.printer',
    'machines[].smartPlug.token': 'secret.area.smart_plug',
    'machines[].smartPlug.password': 'secret.area.smart_plug',
    'settings.zatcaPhase2.csid': 'secret.area.zatca',
    'settings.zatcaPhase2.pcsid': 'secret.area.zatca',
    'settings.bnpl.tabby.apiKey': 'secret.area.tabby',
    'settings.bnpl.tamara.apiKey': 'secret.area.tamara',
    'settings.bnpl.tamara.notificationToken': 'secret.area.tamara',
    'settings.bnpl.stripe.apiKey': 'secret.area.stripe',
    'settings.telegram.botToken': 'secret.area.telegram',
    'settings.ntfy.token': 'secret.area.ntfy',
    'settings.shipping.smsa.apiKey': 'secret.area.smsa',
    'settings.shipping.smsa.webhookSecret': 'secret.area.smsa',
    'settings.shipping.aramex.apiKey': 'secret.area.aramex',
    'settings.shipping.aramex.webhookSecret': 'secret.area.aramex',
    'settings.shipping.spl.apiKey': 'secret.area.spl',
    'settings.shipping.spl.webhookSecret': 'secret.area.spl',
    'settings.lanApi.webhookToken': 'secret.area.lan',
    'settings.lanApi.sallaWebhookSecret': 'secret.area.salla',
    'settings.lanApi.zidWebhookSecret': 'secret.area.zid',
    'settings.lanApi.pin': 'secret.area.lan',
    'settings.lanApi.intakeToken': 'secret.area.lan',
    'settings.lanApi.intakePin': 'secret.area.lan',
    'settings.lanApi.calendarToken': 'secret.area.lan',
    'settings.webhooks.secret': 'secret.area.webhooks',
    'settings.eventWebhooks.secret': 'secret.area.webhooks',
    'settings.ai.apiKey': 'secret.area.ai',
    'settings.cloud.token': 'secret.area.cloud',
    'settings.plugins[].secrets{}': 'secret.area.connectors',
    'settings.quotePayLink.secret': 'secret.area.quote_links',
    'settings.quoteLinkKey.seed': 'secret.area.quote_links',
  };
  var OTHER = 'secret.area.other';

  /** The i18n key of the settings area a secret path belongs to. */
  function secretArea(path) {
    return Object.prototype.hasOwnProperty.call(AREA, path) ? AREA[path] : OTHER;
  }

  function who(item) {
    if (!item || typeof item !== 'object') return null;
    var id = item.id == null ? '' : String(item.id);
    var name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id;
    return { id: id, name: name };
  }

  /**
   * What to set again, once per area (and per machine or connector), in the
   * order first met. `found`: the secrets left empty, as paths or as
   * { path, item } (forEachSecret's third argument: the machine or connector
   * a `[]` path is in). `book` is accepted for symmetry with the Mac and not
   * read. Never a value.
   */
  function listToReenter(book, found) {
    var out = [];
    var seen = {};
    var list = Array.isArray(found) ? found : [];
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      var path = typeof f === 'string' ? f : (f && f.path);
      if (typeof path !== 'string') continue;
      var area = secretArea(path);
      var entry = { area: area };
      var item = typeof f === 'object' ? who(f.item) : null;
      if (item && path.indexOf('machines[]') === 0) entry.machine = item;
      else if (item && path.indexOf('settings.plugins[]') === 0) entry.connector = item;
      var key = area + '|' + (entry.machine ? 'm:' + entry.machine.id : '') + (entry.connector ? 'c:' + entry.connector.id : '');
      if (seen[key]) continue;
      seen[key] = true;
      out.push(entry);
    }
    return out;
  }

  var api = { secretArea: secretArea, listToReenter: listToReenter, AREA: AREA };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.KhaytSecretNames = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
