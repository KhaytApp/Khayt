import Foundation

/// Pay-later payments the shop should look at, and what a refund of one is in the money it came in.
/// Native ports of lib/bnpl-confirm.js `bookedBare`, `askedShortLinks`, `reviewBooked` and
/// `refundHint`, held to test/fixtures/payment-currency-vectors.json. Nothing here changes money:
/// an older Khayt booked 100 SAR as 100 USD, and only the shop knows whether it was put right since.
public enum BnplReview {
    public typealias Link = [String: JSONValue]

    /// What the rules need of the job: its currency, the shop's, and the rate it was saved at.
    public struct Money: Sendable, Equatable {
        public let job: String
        public let shop: String
        public let fxRate: Double
        public init(job: String, shop: String, fxRate: Double) {
            self.job = BnplReview.code(job)
            self.shop = BnplReview.code(shop).isEmpty ? "SAR" : BnplReview.code(shop)
            self.fxRate = fxRate
        }

        /// What came in is worth this in the job's currency; nil when that is not known. For a link
        /// from before rates were kept on it (`cameIn` without a kept rate).
        public func worth(_ amount: Double, _ currency: String) -> Double? {
            let paidIn = BnplReview.code(currency)
            guard BnplReview.isCode(paidIn), amount > 0 else { return nil }
            let into = job.isEmpty ? paidIn : job
            let unit = pow(10, Double(CurrencyDigits.minor(into)))
            let round = { (v: Double) in JSSemantics.round((v + .ulpOfOne) * unit) / unit }
            if paidIn == into { return round(amount) }
            guard paidIn == shop, fxRate > 0 else { return nil }
            return round(amount / fxRate)
        }
    }

    /// A payment an older version booked at the bare number.
    public struct Bare: Hashable, Sendable {
        public let provider: String
        public let id: String
        public let got: Double
        public let gotCurrency: String
        public let booked: Double
        /// What came in is worth, in the job's currency; nil without a saved rate.
        public let worth: Double?
    }

    static func num(_ v: JSONValue?) -> Double {
        let n = JSSemantics.number(v)
        return n.isFinite ? n : 0
    }
    static func code(_ v: String) -> String { v.trimmingCharacters(in: .whitespaces).uppercased() }
    static func isCode(_ v: String) -> Bool { v.wholeMatch(of: /[A-Z]{3}/) != nil }

    /// The provider did not say how much it took, or says only a part (`cameIn`'s held 'amount'): what the
    /// customer was asked for is then no worth to show. Tamara's `fully_captured` is all of it.
    static func tookLess(_ l: Link) -> Bool {
        let status = JSSemantics.text(l["remoteStatus"]).lowercased()
        if l["provider"] == .string("tamara"), status == "fully_captured" { return false }
        return l["received"] == .null || l["heldFor"] == .string("amount") || status.hasPrefix("partially_")
    }

    /// `bookedBare(order)`: paid, booked by a version that kept neither what came in nor what was
    /// asked, in a currency that is not the job's, and not yet checked by the shop.
    public static func bookedBare(_ links: [Link], money: Money) -> [Bare] {
        guard !money.job.isEmpty else { return [] }
        return links.compactMap { l in
            guard l["state"] == .string("paid"),
                  !["received", "unapplied", "dismissedAt", "reviewedAt"].contains(where: { JSSemantics.truthy(l[$0]) }),
                  !(num(l["askedAmount"]) > 0) else { return nil }
            let paidIn = code(JSSemantics.text(l["currency"]))
            guard isCode(paidIn), paidIn != money.job else { return nil }
            let got = num(l["amount"]), recorded = num(l["recordedAmount"])
            return Bare(provider: JSSemantics.text(l["provider"]), id: JSSemantics.text(l["id"]), got: got, gotCurrency: paidIn,
                        booked: recorded != 0 ? recorded : got, worth: tookLess(l) ? nil : money.worth(got, paidIn))
        }
    }

    /// `askedShortLinks(order)`, before its question "does the job still owe": the caller has that figure.
    public static func askedShort(_ links: [Link]) -> [Link] {
        links.filter { $0["askedShort"] == .bool(true) && !JSSemantics.truthy($0["unapplied"]) }
    }

    /// Whether Apply on a held payment can work now. One held for `no_rate` can, once the job has a
    /// rate; one whose amount or currency the provider did not say never can.
    public static func canApply(heldFor: String?, amount: Double, currency: String, money: Money) -> Bool {
        guard let heldFor, !heldFor.isEmpty else { return true }
        return heldFor == "no_rate" && money.worth(amount, currency) != nil
    }

    /// `refundHint(order, amount)`: what giving `amount` (the job's currency) back is in the money that
    /// came in, at the rate it came in at. Nil unless exactly one such payment is on the job: two may
    /// have two rates, and which one is refunded is not known.
    public static func refundHint(_ links: [Link], amount: Double) -> (amount: Double, currency: String)? {
        let at = links.filter {
            JSSemantics.truthy($0["recordedAt"]) && !JSSemantics.truthy($0["unapplied"])
                && !JSSemantics.truthy($0["dismissedAt"]) && JSSemantics.truthy($0["received"])
        }
        guard at.count == 1, amount > 0, case .object(let got)? = at[0]["received"] else { return nil }
        let recorded = num(at[0]["recordedAmount"]), rate = num(at[0]["recordedRate"]), came = num(got["amount"])
        guard amount <= recorded + 0.0005, rate > 0, rate != 1 else { return nil }
        // All of it back is exactly what came in.
        let back = abs(amount - recorded) < 0.0005 ? came : min(JSSemantics.round(amount * rate * 100) / 100, came)
        return (back, JSSemantics.text(got["currency"]))
    }

    /// `reviewBooked(order, linkId, now)`: "I've checked it". No money moves. Nil when there is no such
    /// link, or it was checked already (another computer).
    public static func reviewed(_ order: JSONValue, linkId: String, now: String) -> JSONValue? {
        guard case .object(var o) = order, case .array(var list)? = o["bnplLinks"],
              let i = list.firstIndex(where: {
                  if case .object(let l) = $0 { return JSSemantics.text(l["id"]) == linkId }
                  return false
              }),
              case .object(var l) = list[i], !JSSemantics.truthy(l["reviewedAt"]) else { return nil }
        l["reviewedAt"] = .string(now)
        list[i] = .object(l)
        o["bnplLinks"] = .array(list)
        return .object(o)
    }
}
