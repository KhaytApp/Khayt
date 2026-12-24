import Foundation
import KhaytCore

/// WhatsApp updates to customers, from the phone — the Mac's "Send on WhatsApp"
/// (`KhaytApp/WhatsApp.swift`) on the shop floor.
///
/// The RULES are all `lib/whatsapp-message.js`, through KhaytCore: which
/// milestone a job is at, the customer's language, the shop's template or
/// Khayt's default words, the number made ready for `wa.me` (or refused with a
/// reason), and the line written to the customer's log. This file only reads
/// the book, opens a link, and writes that line.
///
/// No account and no API: WhatsApp opens with the message typed, and a person
/// presses send there. The log line is written when WhatsApp OPENS, because
/// that is the last thing the phone can see — the Mac does the same.
///
/// ── THE SHOP'S OWN TEMPLATES ──────────────────────────────────────────────
///
/// They are the book's `waTemplates`, which the phone's working set
/// (`BookScope.workingSet`) does not carry yet. Read when present; until then
/// the update is Khayt's default words in the customer's language, which the
/// sheet says and lets the shop edit.
extension KhaytAPIClient {

    struct WhatsAppOffer: Equatable {
        var milestone: String
        /// When this milestone's update was last opened in WhatsApp, ISO; nil if never.
        var sentAt: String?
    }

    private struct Rows {
        var order: [String: JSONValue]
        var client: [String: JSONValue]?
        var settings: [String: JSONValue]
        var templates: [JSONValue]
        /// The job's own, its customer's, else the shop's: what `price` is in.
        var currency: String?
        var places: Int
    }

    private func rows(for orderId: String) -> Rows? {
        guard let book, book.exists, let store = try? book.read(),
              case .array(let orders)? = store["printLog"],
              case .object(let order)? = orders.first(where: {
                  if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                  return false
              }) else { return nil }
        var client: [String: JSONValue]?
        var clients: [JSONValue] = []
        if case .array(let c)? = store["clients"] { clients = c }
        if case .string(let cid)? = order["clientId"], !cid.isEmpty,
           case .object(let c)? = clients.first(where: {
               if case .object(let o) = $0, o["id"] == .string(cid) { return true }
               return false
           }) { client = c }
        var settings: [String: JSONValue] = [:]
        if case .object(let s)? = store["settings"] { settings = s }
        var templates: [JSONValue] = []
        if case .array(let t)? = store["waTemplates"] { templates = t }
        return Rows(order: order, client: client, settings: settings, templates: templates,
                    currency: BookWriter.jobCurrency(order: order, settings: settings, clients: clients),
                    places: BookWriter.moneyPlaces(order: order, settings: settings, clients: clients))
    }

    /// The saved customer a job is for, to call or message from the job.
    /// Nil when the job is not linked to one.
    func customer(orderId: String) -> Client? {
        guard let c = rows(for: orderId)?.client,
              let data = try? JSONEncoder().encode(JSONValue.object(c)) else { return nil }
        return try? JSONDecoder().decode(Client.self, from: data)
    }

    /// What only this app formats — the Mac's own split: the price as a figure,
    /// the JOB's currency as its CODE, never the shop's for a job in another (the riyal sign may not exist on a customer's
    /// phone yet), the due date as the book has it.
    func values(_ orderId: String) -> [String: String]? { rows(for: orderId).map(values) }

    private func values(_ r: Rows) -> [String: String] {
        var price = 0.0
        if case .number(let n)? = r.order["price"] { price = n }
        var due = ""
        if case .string(let d)? = r.order["dueDate"] { due = d }
        return ["price": Money.figure(price, places: r.places), "currency": r.currency ?? "", "due": due]
    }

    /// The milestone a job owes its customer, and whether it was already sent.
    /// Nil for a quote or a cancelled job, or without a book.
    func whatsAppOffer(orderId: String) async -> WhatsAppOffer? {
        guard let r = rows(for: orderId), let reader, let engine = try? await reader.sharedEngine(),
              let milestone = (try? await engine.whatsAppMilestone(order: .object(r.order))) ?? nil else { return nil }
        var log: [JSONValue] = []
        if case .array(let l)? = r.client?["commLog"] { log = l }
        let sent = (try? await engine.whatsAppSentAt(commLog: log, orderId: orderId, milestone: milestone)) ?? nil
        return WhatsAppOffer(milestone: milestone, sentAt: sent)
    }

    /// The language the WhatsApp sheet opens in: the customer's own when the
    /// shop set one (`messageLang`), else the app's (review W10). The shared
    /// rule's guess from which name is filled in is NOT used for the first
    /// pick — in the Arabic app a customer written down only in English
    /// opened in English, though nobody had said they want English.
    nonisolated static func whatsAppStartLanguage(client: [String: JSONValue]?, appLanguage: String) -> String {
        if case .string(let set)? = client?["messageLang"], ["ar", "en"].contains(set) { return set }
        return appLanguage == "en" ? "en" : "ar"
    }

    func whatsAppStartLanguage(orderId: String) -> String {
        Self.whatsAppStartLanguage(client: rows(for: orderId)?.client, appLanguage: L10n.contentLanguage)
    }

    /// The update's text and recipient, by the shared rule. `lang` nil is the
    /// customer's own language.
    func whatsAppUpdate(orderId: String, lang: String? = nil) async -> WhatsAppUpdate? {
        guard let r = rows(for: orderId), let reader, let engine = try? await reader.sharedEngine() else { return nil }
        return try? await engine.whatsAppUpdate(
            order: .object(r.order), client: r.client.map(JSONValue.object), settings: r.settings,
            templates: r.templates, milestone: nil, lang: lang,
            shopLang: L10n.contentLanguage, values: values(r))
    }

    /// What a payment reminder from the Owed list says is owed. The list is in
    /// the shop's currency, so its figure (`listed`) is written only for a job
    /// that is billed in it; any other says what is owed in its own, as the
    /// job page's reminder does. Nil when that cannot be told, or when nothing
    /// is due on it now (a payment plan): the job page shows which.
    func reminderAmount(orderId: String, listed: Double, shopCurrency: String?) async -> String? {
        let own = await orderCurrency(orderId: orderId)
        if (own ?? "") == (shopCurrency ?? "") { return Money.text(listed, shopCurrency) }
        guard let own, let state = await paymentState(orderId: orderId), state.owed > 0 else { return nil }
        return state.shown(state.owed, own)
    }

    /// The `wa.me` link for this text — built AGAIN from the text as it stands,
    /// since the shop may have edited it — or the reason there is none.
    func whatsAppLink(orderId: String, text: String) async -> (url: URL?, reason: String) {
        guard let r = rows(for: orderId) else { return (nil, "no_customer") }
        guard let client = r.client else { return (nil, "no_customer") }
        var phone = ""
        if case .string(let p)? = client["phone"] { phone = p }
        guard !phone.trimmingCharacters(in: .whitespaces).isEmpty else { return (nil, "no_phone") }
        guard let reader, let engine = try? await reader.sharedEngine(),
              let chat = try? await engine.whatsAppChat(phone: phone, text: text) else { return (nil, "no_phone") }
        guard chat.ok, let url = URL(string: chat.link) else { return (nil, chat.reason) }
        return (url, "")
    }

    /// WhatsApp has opened with this text: write it to the customer's log, in
    /// the shared shape, so both apps list it and the job stops offering an
    /// update it has sent.
    func logWhatsApp(orderId: String, text: String, milestone: String?, lang: String?, now: Date = Date()) async {
        // Logged in the book only where this phone writes it (sync H1).
        guard mayWriteBook, let book, let r = rows(for: orderId), case .string(let cid)? = r.client?["id"],
              let reader, let engine = try? await reader.sharedEngine(),
              let entry = try? await engine.whatsAppCommEntry(id: BookWriter.lanId("CMM", now: now), at: now, text: text,
                                                              orderId: orderId, milestone: milestone, lang: lang)
        else { return }
        try? BookWriter(book: book).addCommEntry(clientId: cid, entry: entry)
        await refreshPendingCount()
        await deliverPending()
    }
}
