import Foundation
import KhaytCore

/// A job from an online store whose payment only the store knows (paid with
/// no amount, reserved, part paid, refunded, cancelled…): may the phone ask
/// this customer for money?
///
/// ── WHY ──────────────────────────────────────────────────────────────────
///
/// The job reads as unpaid here, so a reminder, an invoice or a payment
/// connector would ask somebody for money they have paid. The answer is the
/// shared `StorePaymentAnswer`; this file only says it in the phone's words.
/// Everything here goes out by hand, so "ask" is a question, never a silence.
enum StoreGate: Equatable {
    case allow
    /// It does not go out; the sentence says why.
    case refuse(String)
    /// The sentence to answer before it goes out ("Ask anyway").
    case ask(String)

    init(_ a: StorePaymentAnswer, amount: String) {
        switch a.answer {
        case .allow: self = .allow
        case .refuse: self = .refuse(L10n.tr(a.key))
        case .ask: self = .ask(L10n.format(a.key, amount))
        }
    }
}

/// What the job page and Owed say about it: the state in words, a sentence
/// under it while the shop has to answer, and whether a reminder is offered.
struct StoreSaid: Equatable, Sendable {
    let words: String
    let hint: String?
    let mayRemind: Bool
    /// The store said paid or reserved and the shop has not answered: "It
    /// wasn't paid" is offered.
    let waits: Bool
    /// Whether the customer's page may be handed over: it asks for the balance.
    let mayShowPage: Bool

    init?(_ order: [String: JSONValue]) {
        // `.statement` names the state in words, whatever is about to happen.
        let a = StorePaymentAnswer.of(.object(order), act: .statement)
        guard !a.state.isEmpty else { return nil }
        words = L10n.tr(a.key)
        waits = StorePaymentAnswer.paidWaits(order)
        let remind = StorePaymentAnswer.of(.object(order), act: .reminder)
        mayRemind = remind.answer != .refuse
        mayShowPage = StorePaymentAnswer.of(.object(order), act: .auto).answer == .allow
        hint = remind.answer == .refuse ? L10n.tr(remind.key) : nil
    }
}

extension OrderLogEntry {
    /// What the shared rule reads, from a job sent over Wi-Fi. A payment the
    /// computer counts but gives no figure for means nothing is waiting.
    var storeFields: [String: JSONValue] {
        var o: [String: JSONValue] = ["id": .string(id), "status": .string(status)]
        if let paymentStatus { o["paymentStatus"] = .string(paymentStatus) }
        if let paidAmount { o["paidAmount"] = .number(paidAmount) }
        else if ["paid", "partial"].contains(paymentStatus ?? "") { return o }
        if voidedAt?.present == true { o["voidedAt"] = .bool(true) }
        if storePaidUnknown?.on == true { o["storePaidUnknown"] = .bool(true) }
        if storePaidReserved?.on == true { o["storePaidReserved"] = .bool(true) }
        if let word = storePaymentState?.text, !word.isEmpty { o["storePaymentState"] = .string(word) }
        return o
    }
}

extension KhaytAPIClient {
    private func storeOrder(_ id: String) -> [String: JSONValue]? {
        guard let book, book.exists, let store = try? book.read() else { return nil }
        return ImportHold.row(store, "printLog/" + id)
    }

    func storeSaid(orderId: String) -> StoreSaid? { storeOrder(orderId).flatMap(StoreSaid.init) }

    /// The job as the shop's computer sends it, for a phone that holds no
    /// book. Nil with a book; nil too when the computer did not answer or the
    /// job is not among its newest 200: then nothing is known of it
    /// (`storeUnknown`), which is not the same as nothing being in the way.
    func wiFiJob(orderId: String) async -> OrderLogEntry? {
        guard book?.exists != true else { return nil }
        return (try? await fetchRecentOrders(limit: 200))?.first { $0.id == orderId }
    }

    /// Without a book and without the job: nobody is asked for its money.
    static var storeUnknown: StoreGate { .refuse(L10n.tr("reversal.needs_book")) }

    /// "It wasn't paid" (Figma 613:3): the store's mark goes, by the shared rule
    /// the desktop and the Mac use. The rule reads the job as it is when it is
    /// written: a payment recorded since, or an answer given on a computer,
    /// leaves nothing to answer, and then nothing is written.
    func storeNotPaid(orderId: String) async throws {
        try requireBookWrite()
        guard let book, book.exists else { throw KhaytAPIError.server(L10n.tr("alert.print.needs_book")) }
        guard storeOrder(orderId).map(StorePaymentAnswer.paidWaits) == true else { return }
        try book.updateRecord(BookEdit(.editJob, orderId), collection: "printLog", id: orderId) {
            $0 = StorePaymentAnswer.notPaid($0)
        }
        await refreshPendingCount()
        await deliverPending()
    }

    /// Who can answer a waiting order, where this phone can't: it holds no
    /// book to write the answer in, or it is a manager's.
    func storeAnswerElsewhere(_ said: StoreSaid?) -> String? {
        guard said?.waits == true else { return nil }
        if !mayWriteBook { return L10n.tr("store.ask_owner") }
        return book?.exists == true ? nil : L10n.tr("reversal.needs_book")
    }

    /// Before `act` on this job. Without a book, what the computer sends of it
    /// is asked; an older one sends no mark, and then nothing is in the way.
    /// A job it does not send is not known, and nothing goes out.
    /// `amount`: what is about to be asked for; nil is what the job owes.
    func storeGate(orderId: String, act: StorePaymentAnswer.Act, amount: String? = nil) async -> StoreGate {
        var found = storeOrder(orderId)
        if found == nil, book?.exists != true {
            guard let job = await wiFiJob(orderId: orderId) else { return Self.storeUnknown }
            found = job.storeFields
        }
        guard let order = found else { return .allow }
        let answer = StorePaymentAnswer.of(.object(order), act: act)
        // Only the owner's phone can say that it wasn't paid.
        if answer.answer == .refuse, !mayWriteBook, StorePaymentAnswer.paidWaits(order) {
            return .refuse(L10n.tr(answer.key) + "\n\n" + L10n.tr("store.ask_owner"))
        }
        guard answer.answer == .ask else { return StoreGate(answer, amount: "") }
        var asked = amount
        if asked == nil { asked = await storeAmount(orderId) }
        return StoreGate(answer, amount: asked ?? "")
    }

    /// What the job owes, in its own currency; a quote owes nothing yet, so
    /// its price.
    private func storeAmount(_ orderId: String) async -> String {
        if let state = await paymentState(orderId: orderId), state.owed > 0 {
            return state.shown(state.owed, await orderCurrency(orderId: orderId))
        }
        let v = values(orderId) ?? [:]
        return [v["price"] ?? "", v["currency"] ?? ""].filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// Before a message typed for WhatsApp goes out: only one that names the
    /// job's price, written as the phone writes it, asks for anything. A text
    /// typed by hand that names only what is left to pay, or "115" where the
    /// price is "115.00", goes out without a question: accepted (Dev Hub, Dec 24).
    func storeGate(orderId: String, message: String) async -> StoreGate {
        guard let price = values(orderId)?["price"], Self.names(message, figure: price) else { return .allow }
        // Refused only for its price: the same text can go without it, so say so.
        if let order = storeOrder(orderId) {
            let answer = StorePaymentAnswer.of(.object(order), act: .reminder)
            if answer.answer == .refuse {
                return .refuse(L10n.tr(answer.state == "reserved" ? "store.message_price_reserved" : "store.message_price"))
            }
        }
        return await storeGate(orderId: orderId, act: .reminder)
    }

    /// Is `figure` in the text as a figure of its own? "5.00" is not in "115.00"
    /// or "1,005.00", nor in "5.005".
    static func names(_ text: String, figure: String) -> Bool {
        guard !figure.isEmpty else { return false }
        var from = text.startIndex
        while let hit = text.range(of: figure, range: from..<text.endIndex) {
            let before = hit.lowerBound > text.startIndex ? text[text.index(before: hit.lowerBound)] : " "
            let after = hit.upperBound < text.endIndex ? text[hit.upperBound] : " "
            if !before.isNumber, !".,٫٬".contains(before), !after.isNumber { return true }
            from = text.index(after: hit.lowerBound)
        }
        return false
    }
}
