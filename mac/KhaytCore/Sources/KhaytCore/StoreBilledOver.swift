import Foundation

/// A Salla or Zid order from before Dec 2026, priced at the platform's total,
/// which has the tax in it, in a shop that adds tax on top: it MAY be billed
/// with the tax twice. `lib/store-order-job.js billedOver` and `overChecked`,
/// held to `test/fixtures/store-billed-over-vectors.json`.
///
/// It is only said; nothing about the job is changed.
public enum StoreBilledOver {
    typealias F = OrderFiguresRule

    public struct Found: Sendable, Equatable {
        /// `salla` | `zid`
        public let platform: String
        /// The price it came in with, before the first change of price.
        public let reported: Double
        public let billed: Double
        public let over: Double
        /// An invoice was already issued for it.
        public let invoiced: Bool

        public init(platform: String, reported: Double, billed: Double, over: Double, invoiced: Bool) {
            self.platform = platform; self.reported = reported; self.billed = billed
            self.over = over; self.invoiced = invoiced
        }
    }

    /// The mark "I've checked it" leaves on the job.
    public static let checkedKey = "storeTotalCheckedAt"

    /// Can this job be one at all? Cheap, for a pass over the whole book.
    public static func mayBe(_ o: [String: JSONValue]) -> Bool {
        guard case .string(let source)? = o["source"], source == "salla" || source == "zid",
              isNothing(o["platformTotal"]), !F.truthy(o[checkedKey]) else { return false }
        return !F.truthy(o["voidedAt"]) && !F.isString(o["status"], "cancelled") && o["nonBusiness"] != .bool(true)
    }

    /// `orders`: the book, asked for only for a split job, whose parts carry the bill. `clients`: the bill is
    /// asked with the shop's customers, as every other bill is, for the day it reads the currency's decimals.
    public static func found(_ o: [String: JSONValue], settings: [String: JSONValue], clients: [JSONValue],
                             orders: @autoclosure () -> [JSONValue]) -> Found? {
        guard mayBe(o), case .string(let platform)? = o["source"] else { return nil }
        var history: [JSONValue] = []
        if case .array(let rows)? = o["editHistory"] { history = rows }
        // Only the last 100 edits are kept: the first price is gone.
        if history.count >= 100 { return nil }
        let change = history.lazy.compactMap { row -> JSONValue? in
            let price = F.field(F.field(row, "fields"), "price")
            return F.truthy(price) ? price : nil
        }.first
        let reported = finite(change.map { F.field($0, "from") } ?? o["price"])
        guard reported > 0 else { return nil }
        var jobs: [JSONValue] = [.object(o)]
        if F.isString(o["status"], "split") {
            var ids: [JSONValue] = []
            if case .array(let list)? = o["splitInto"] { ids = list }
            jobs = orders().filter { row in F.truthy(row) && ids.contains { F.same($0, F.field(row, "id")) } }
            if ids.isEmpty || jobs.count != ids.count { return nil }
            jobs = jobs.filter { !F.truthy(F.field($0, "voidedAt")) && !F.isString(F.field($0, "status"), "cancelled") }
        }
        let c = F.Ctx(settings: settings, clients: clients, orders: nil)
        guard jobs.contains(where: { row in
            let p = F.taxProfileOf(row, c)
            return p.mode == "exclusive" && !p.rates.isEmpty
        }) else { return nil }
        let billed = twoPlaces(jobs.reduce(0.0) { sum, row in
            var credited = 0.0
            if case .array(let notes)? = F.field(row, "creditNotes") {
                credited = notes.reduce(0) { $0 + finite(F.field($1, "amount")) }
            }
            return sum + F.grossRaw(row, c) - credited
        })
        let over = twoPlaces(billed - reported)
        // A price of two decimals can miss the total by a cent.
        guard over >= 0.02 else { return nil }
        return Found(platform: platform, reported: reported, billed: billed, over: over,
                     invoiced: jobs.contains(where: wasIssued))
    }

    /// "I've checked it": never listed again. Nothing else changes; asked
    /// again, the first day stays.
    public static func checked(_ o: [String: JSONValue], nowIso: String) -> [String: JSONValue] {
        guard !F.truthy(o[checkedKey]) else { return o }
        var out = o
        out[checkedKey] = .string(nowIso)
        return out
    }

    /// `lib/order-new.js wasIssued`: a number, or a credit note (also one taken back).
    static func wasIssued(_ row: JSONValue) -> Bool {
        func any(_ key: String) -> Bool {
            if case .array(let list)? = F.field(row, key) { return !list.isEmpty }
            return false
        }
        return F.truthy(F.field(row, "invoiceNumber")) || F.truthy(F.field(row, "invoiceNum"))
            || any("creditNotes") || any("creditNotesUndone")
    }

    private static func isNothing(_ v: JSONValue?) -> Bool { v == nil || v == .null }

    /// `Number.isFinite(+v) ? +v : 0`.
    private static func finite(_ v: JSONValue?) -> Double {
        let n = JSSemantics.number(v)
        return n.isFinite ? n : 0
    }

    /// `+x.toFixed(2)`.
    static func twoPlaces(_ x: Double) -> Double { toFixed(x, 2) }

    /// `+x.toFixed(places)`: the nearest, and an exact tie away from zero. A double is one only when it is an
    /// odd count of 1/2^(places + 1): 0.125 at two places, 0.0625 at three.
    static func toFixed(_ x: Double, _ places: Int) -> Double {
        guard x.isFinite else { return x }
        let size = abs(x), halves = size * pow(2, Double(places + 1)), unit = pow(10, Double(places))
        if size < 1e12, halves == halves.rounded(), halves.truncatingRemainder(dividingBy: 2) == 1 {
            let up = ((size * unit).rounded(.down) + 1) / unit
            return x < 0 ? -up : up
        }
        // No locale: with one, Foundation rounds the shortest spelling (117.175 → 117.18, JavaScript 117.17).
        return Double(String(format: "%.\(places)f", x)) ?? x
    }
}
