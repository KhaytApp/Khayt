import Foundation
import KhaytCore

/// A job whose price nobody has set yet (`priceToSet`, lib
/// `KhaytPartFromPrintFile.priceNeeded`): saved with the price left empty.
///
/// ── WHY ──────────────────────────────────────────────────────────────────
///
/// It was written down as 0, which reads as "free": on the page, on an
/// invoice, and in a message to the customer. Until somebody types a price (0
/// is one) the phone says it is still to be set, and gives the customer no
/// amount: no invoice, proforma, link, reminder or connector with a figure.
/// The rule is the shared one; nothing is decided here.
enum PriceToSet {
    /// Nil: the job has its price. Else the parts nobody could cost, by name;
    /// EMPTY when there is no part to name, which still means "to be set".
    static func parts(_ order: [String: JSONValue]) -> [String]? { PartFigures.priceNeeded(.object(order)) }

    static func isNeeded(_ order: [String: JSONValue]) -> Bool { parts(order) != nil }

    /// What the job page says, naming the parts when there are any.
    /// Each name stands by itself: in an Arabic sentence the "#1" of a part
    /// otherwise moves away from its name.
    static func sentence(project: String, parts: [String]) -> String {
        let job = PrintedOutside.isolated(project)
        guard !parts.isEmpty else { return L10n.format("job.price_to_set_bare", job) }
        let list = ListFormatter()
        list.locale = L10n.locale
        let names = parts.map(PrintedOutside.isolated)
        return L10n.format("job.price_to_set", job, list.string(from: names) ?? names.joined(separator: ", "))
    }

    /// A job's price as typed: 0 is a price ("free"), an empty box is none.
    static func typed(_ text: String) -> Double? {
        guard let v = PhoneCalculator.parse(text), v.isFinite, v >= 0 else { return nil }
        return v
    }

    /// The largest price the shop's computer takes (`lib/part-from-print-file.js
    /// PRICE_MAX`): it refuses one past it, or below 0, as `bad_price`.
    static let largest = 1e10

    /// What to say of a typed figure no price can be. Nil for a price and an
    /// empty box; a figure below 0 must not pass for an empty one.
    static func rangeProblem(_ text: String) -> String? {
        guard let v = signed(text), v < 0 || v > largest else { return nil }
        return L10n.format("job.price_range", largest.formatted(.number.locale(L10n.locale)))
    }

    /// A figure with its sign: the keypad's reader knows none, and "-5" is
    /// nothing to it.
    static func signed(_ text: String) -> Double? {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let sign = t.first, "-−".contains(sign) else { return PhoneCalculator.parse(t) }
        return PhoneCalculator.parse(String(t.dropFirst())).map { -$0 }
    }

    /// Whether a connector sends or shows the job's amount. The whole
    /// manifest is looked at, not one button: refusing one too many is better
    /// than telling a payment service 0.
    static func readsAmount(_ manifest: JSONValue) -> Bool {
        switch manifest {
        case .string(let s): return s.contains("order.total") || s.contains("order.amountDue")
        case .array(let rows): return rows.contains(where: readsAmount)
        case .object(let o): return o.contains { readsAmount(.string($0.key)) || readsAmount($0.value) }
        default: return false
        }
    }
}

extension KhaytAPIClient {
    /// The same of a job in this phone's book; nil also without a book.
    func priceNeeded(orderId: String) -> [String]? {
        guard let book, book.exists, let store = try? book.read(),
              let order = ImportHold.row(store, "printLog/" + orderId) else { return nil }
        return PriceToSet.parts(order)
    }
}
