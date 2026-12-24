import Foundation

/// What an order from outside is asked for, WHOLE or not at all (`lib/store-order-job.js`
/// `askingPrice`): a line nothing can price is named, and the price waits to be set, instead of the
/// other lines' total standing for it.
public enum AskingPrice {
    public struct Asked: Equatable, Sendable {
        /// nil: to be set by the shop.
        public let price: Double?
        /// The places of the lines nothing can price.
        public let unpriced: [Int]
        public init(price: Double?, unpriced: [Int]) { self.price = price; self.unpriced = unpriced }
    }

    /// `units`: each line's price for one (nil: nothing prices it) and the line's total, its own price
    /// first, then the product's published, typed or worked-out one. `anyPaid`: a line came with its
    /// own price. `paid`: `paidTotal`.
    public static func of(_ lines: [(unit: Double?, total: Double)], anyPaid: Bool, paid: Double?) -> Asked {
        let unpriced = lines.indices.filter { lines[$0].unit == nil }
        // An order that says only what was paid for all of it.
        if let paid, !anyPaid || !unpriced.isEmpty { return Asked(price: paid, unpriced: []) }
        guard !lines.isEmpty, unpriced.isEmpty else { return Asked(price: nil, unpriced: unpriced) }
        return Asked(price: cents(lines.reduce(0) { $0 + $1.total }), unpriced: [])
    }

    /// The order's own total. A total of 0 is "paid 0" only on an order that says it is paid; else
    /// nobody has said what it costs.
    public static func paidTotal(_ payload: JSONValue, saysPaid: Bool) -> Double? {
        guard case .object(let p) = payload, let raw = p["paidTotal"], raw != .null else { return nil }
        let said = JSSemantics.number(raw)
        guard said.isFinite, said > 0 || (said == 0 && saysPaid) else { return nil }
        return cents(said)
    }

    /// A product whose cost would leave something out: no parts, or a part without figures or without
    /// a price for its filament. A price worked out from it is not one.
    public static func costUnknown(_ product: JSONValue) -> Bool {
        guard case .object(let p) = product, case .array(let parts)? = p["parts"], !parts.isEmpty else { return true }
        return parts.contains(where: PartFigures.isBare)
    }

    private static func cents(_ n: Double) -> Double { (n * 100).rounded() / 100 }
}
