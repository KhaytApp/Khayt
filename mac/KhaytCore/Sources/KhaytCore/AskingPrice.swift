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

    public struct Line: Equatable, Sendable {
        /// The price for one; nil: nothing prices it.
        public let unit: Double?
        public let total: Double
        /// Where the price came from (`webStoreLinePrices`).
        public let source: String
        public init(unit: Double?, total: Double, source: String) {
            self.unit = unit; self.total = total; self.source = source
        }
        /// Its own price, or its product's published or typed one. One worked out here, or read back
        /// from the store, doesn't stand against what the order says was paid.
        var saysItsPrice: Bool { unit != nil && ["line", "published", "typed"].contains(source) }
    }

    /// `anyPaid`: a line came with its own price. `paid`: `paidTotal`.
    public static func of(_ lines: [Line], anyPaid: Bool, paid: Double?) -> Asked {
        let unpriced = lines.indices.filter { lines[$0].unit == nil }
        // An order that says what was paid for all of it, unless every line says its price.
        if let paid, !anyPaid || lines.contains(where: { !$0.saysItsPrice }) { return Asked(price: paid, unpriced: []) }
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
