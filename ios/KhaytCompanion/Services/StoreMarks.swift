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

    init?(_ order: [String: JSONValue]) {
        // `.statement` names the state in words, whatever is about to happen.
        let a = StorePaymentAnswer.of(.object(order), act: .statement)
        guard !a.state.isEmpty else { return nil }
        words = L10n.tr(a.key)
        let remind = StorePaymentAnswer.of(.object(order), act: .reminder)
        mayRemind = remind.answer != .refuse
        hint = remind.answer == .refuse ? L10n.tr(remind.key) : nil
    }
}

extension KhaytAPIClient {
    private func storeOrder(_ id: String) -> [String: JSONValue]? {
        guard let book, book.exists, let store = try? book.read() else { return nil }
        return ImportHold.row(store, "printLog/" + id)
    }

    func storeSaid(orderId: String) -> StoreSaid? { storeOrder(orderId).flatMap(StoreSaid.init) }

    /// Before `act` on this job. Without a book the phone knows no mark.
    /// `amount`: what is about to be asked for; nil is what the job owes.
    func storeGate(orderId: String, act: StorePaymentAnswer.Act, amount: String? = nil) async -> StoreGate {
        guard let order = storeOrder(orderId) else { return .allow }
        let answer = StorePaymentAnswer.of(.object(order), act: act)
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
