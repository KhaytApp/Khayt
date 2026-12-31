import Foundation

/// The currency a new job is priced in, and what a product's own price is in it.
///
/// `lib/order-new.js jobCurrency` for a job with no currency picked: the
/// customer's when Settings has a rate for it, else the shop's. A typed price
/// (`priceOverride`) is read in THIS currency, so a figure kept in the shop's
/// money must be converted before it is handed over as one.
public struct JobCurrency: Equatable, Sendable {
    public let code: String
    /// Shop currency per one unit of `code`; 1 when nothing is converted.
    public let rate: Double
    /// The customer's currency, when Settings has no rate for it and the job
    /// therefore stays in the shop's. Nil otherwise.
    public let withoutRate: String?

    public init(code: String, rate: Double, withoutRate: String?) {
        self.code = code
        self.rate = rate
        self.withoutRate = withoutRate
    }

    public static func of(clientId: String?, settings: [String: JSONValue], clients: [JSONValue]) -> JobCurrency {
        let shop = shopCode(settings)
        let stays = JobCurrency(code: shop, rate: 1, withoutRate: nil)
        guard let clientId, !clientId.isEmpty else { return stays }
        var theirs = ""
        for case .object(let c) in clients where c["id"] == .string(clientId) {
            theirs = PortalPaymentQuestion.jsString(c["currency"])
            break
        }
        guard !theirs.isEmpty, theirs != shop else { return stays }
        var rate = 0.0
        if case .object(let rates)? = settings["exchangeRates"] {
            rate = PortalPaymentQuestion.jsNumber(rates[theirs]) ?? 0
        }
        guard rate.isFinite, rate > 0 else { return JobCurrency(code: shop, rate: 1, withoutRate: theirs) }
        return JobCurrency(code: theirs, rate: rate, withoutRate: nil)
    }

    public static func shopCode(_ settings: [String: JSONValue]) -> String {
        let code = PortalPaymentQuestion.jsString(settings["currency"])
        return code.isEmpty ? "SAR" : code
    }

    /// A price kept in the shop's currency, in the job's: `lib/product-price.js jobPrice` for one product.
    public func price(ofShopPrice amount: Double) -> Double {
        (amount / rate * 100 + 0.5).rounded(.down) / 100
    }
}
