import Foundation

/// May this ask the customer for money? `lib/order-payment.js storePaymentAnswer`: one answer for
/// the Mac and the iPhone about a job made from a Salla, Zid or web store order whose payment only
/// the store knows. Held to `test/fixtures/store-payment-vectors.json` (`asks`).
public struct StorePaymentAnswer: Equatable, Sendable {
    public enum Answer: String, Sendable { case allow, ask, refuse }

    /// What is about to happen.
    public enum Act: String, CaseIterable, Sendable {
        /// By hand. A webhook only when it carries an amount.
        case payLink = "pay_link", reminder, webhook
        /// An invoice, proforma or quote given out: printed, saved as PDF, shared.
        case invoice
        /// Whatever goes out by itself: a reminder, the customer's page.
        case auto
        /// "Your quote is waiting", by hand and by itself.
        case followUp = "follow_up", autoFollowUp = "auto_follow_up"
        /// `refuse` here: the job stands on the statement with `key` as words, no amounts.
        case statement
    }

    public let answer: Answer
    /// The desktop catalogue's sentence; empty when allowed. An `ask` sentence takes `{amount}`,
    /// what is being asked for, and goes on with `store.ask_go`.
    public let key: String
    /// `paid` (at the store, amount unknown), `reserved`, `partly_paid`, `partly_refunded`,
    /// `refunded`, `cancelled`, `unknown`; empty when nothing is in the way.
    public let state: String

    public init(answer: Answer, key: String, state: String) {
        self.answer = answer; self.key = key; self.state = state
    }

    static let states: Set<String> = ["partly_paid", "partly_refunded", "refunded", "cancelled", "unknown"]

    public static func of(_ order: JSONValue, act: Act) -> StorePaymentAnswer {
        guard case .object(let o) = order else { return .init(answer: .allow, key: "", state: "") }
        let waits = paidWaits(o)
        let state = waits ? (o["storePaidReserved"] == .bool(true) ? "reserved" : "paid") : asksFirst(o)
        func say(_ answer: Answer, _ key: String) -> StorePaymentAnswer { .init(answer: answer, key: key, state: state) }
        if state.isEmpty {
            // A quote the store recorded as paid is not waiting for the customer.
            let paid = (act == .followUp || act == .autoFollowUp) && o["paymentStatus"] == .string("paid") && hasPaid(o)
            return paid ? say(.refuse, "store.follow_up_paid") : say(.allow, "")
        }
        let words = !waits ? "pay.store_state_" + state : state == "reserved" ? "pay.store_reserved" : "pay.store_unknown"
        if act == .auto || act == .autoFollowUp || act == .statement { return say(.refuse, words) }
        if act == .invoice, state == "paid" { return say(.refuse, "store.invoice_first") }
        if waits, act != .invoice { return say(.refuse, state == "reserved" ? "store.reserved_hint" : "store.paid_hint") }
        // Money given back, or an order called off: nobody is waiting for that quote.
        if act == .followUp, ["refunded", "partly_refunded", "cancelled"].contains(state) { return say(.refuse, "store.follow_up_gone") }
        return say(.ask, "store.ask_" + state)
    }

    /// Paid or reserved at the store, amount unknown, and nobody has answered yet (`storePaidWaits`).
    public static func paidWaits(_ order: [String: JSONValue]) -> Bool {
        order["storePaidUnknown"] == .bool(true) && stands(order)
    }

    /// "It wasn't paid": the shop answers the store's mark (`storeNotPaid`), for every state the store gave,
    /// refunded and cancelled too, or such a job could never be settled here. Every mark goes and nothing else
    /// changes; a job with nothing waiting comes back as it was. Ask `notPaidWords` first: only the owner says
    /// it, never Khayt by itself, and the customer's page is published again after it is saved.
    public static func notPaid(_ order: [String: JSONValue]) -> [String: JSONValue] {
        guard !notPaidWords(order).isEmpty else { return order }
        var out = order
        for field in ["storePaidUnknown", "storePaidReserved", "storePaymentState", "storePaidAt"] { out[field] = nil }
        return out
    }

    /// The question before it, as the desktop's keys (`storeNotPaidWords`): what the store said, then what
    /// follows from "it wasn't paid". Empty: nothing is waiting for an answer.
    public static func notPaidWords(_ order: [String: JSONValue]) -> [String] {
        if paidWaits(order) { return ["store.paid_not_body"] }
        let state = asksFirst(order)
        return state.isEmpty ? [] : ["store.not_paid_" + state, "store.not_paid_again"]
    }

    /// The state the store gave, while it still matters, else empty (`storeAsksFirst`). One this
    /// Khayt does not know is `unknown`.
    public static func asksFirst(_ order: [String: JSONValue]) -> String {
        guard JSSemantics.truthy(order["storePaymentState"]), stands(order) else { return "" }
        if case .string(let s)? = order["storePaymentState"], states.contains(s) { return s }
        return "unknown"
    }

    /// Nothing recorded as paid, and the job is not voided, credited, cancelled or split.
    private static func stands(_ o: [String: JSONValue]) -> Bool {
        !hasPaid(o) && !JSSemantics.truthy(o["voidedAt"]) && !JSSemantics.truthy(o["creditedAt"])
            && o["status"] != .string("cancelled") && o["status"] != .string("split")
    }

    private static func hasPaid(_ o: [String: JSONValue]) -> Bool {
        JSSemantics.number(o["paidAmount"]) > 0
    }
}
