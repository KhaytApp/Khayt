import Foundation

/// Does a part hold anything to price it from? `partFigures` in
/// `lib/part-from-print-file.js`, held to `test/fixtures/part-figures-vectors.json`.
///
/// A printed part with neither weight nor print time still costs the shop's labour, which
/// looks like a real price; and a part whose cost was never written was read as 0. "Missing"
/// and "really 0" are told apart here, for Recalculate, Duplicate and the product sheet.
public enum PartFigures {

    public enum Figures: String, Sendable {
        case full, noTime = "no_time", noWeight = "no_weight"
        /// Neither, though it is printed.
        case none
        /// Neither, and nothing says it is printed: no file, no filament.
        case service
    }

    public struct Refusal: Sendable, Equatable {
        /// `nothing_to_price` or `parts_uncosted`.
        public let reason: String
        /// The parts' names, for `parts_uncosted`.
        public let parts: [String]
    }

    private static func object(_ v: JSONValue?) -> [String: JSONValue]? {
        if case .object(let o)? = v { return o }
        return nil
    }
    private static func list(_ v: JSONValue?) -> [JSONValue] {
        if case .array(let a)? = v { return a }
        return []
    }

    /// A real number: a blank, null, true or a word is not one.
    static func real(_ v: JSONValue?) -> Double? {
        switch v {
        case .number(let n)?: return n.isFinite ? n : nil
        case .string(let s)?:
            guard !DuplicateJob.trimJS(s).isEmpty else { return nil }
            let n = JSSemantics.number(.string(s))
            return n.isFinite ? n : nil
        default: return nil
        }
    }
    private static func above0(_ v: JSONValue?) -> Bool { (real(v) ?? 0) > 0 }
    private static func some(_ v: JSONValue?) -> Bool {
        switch v {
        case nil, .null?: return false
        case .string(let s)?: return !DuplicateJob.trimJS(s).isEmpty
        default: return true
        }
    }

    /// Agreed with the customer: 0 is an agreement too.
    private static func agreed(_ p: [String: JSONValue]) -> Bool { real(p["agreedPrice"]).map { $0 >= 0 } ?? false }

    public static func figures(_ part: JSONValue) -> Figures { figures(object(part) ?? [:]) }

    public static func figures(_ p: [String: JSONValue]) -> Figures {
        switch (above0(p["printWeight"]), above0(p["printTime"])) {
        case (true, true): return .full
        case (true, false): return .noTime
        case (false, true): return .noWeight
        case (false, false):
            return ["printFileId", "fileRef", "filamentId", "material"].contains { some(p[$0]) } ? .none : .service
        }
    }

    /// A part's name for a sentence: its own, else its file's, else its place in the list.
    static func name(_ p: [String: JSONValue], at i: Int) -> String {
        for key in ["name", "fileRef"] where JSSemantics.truthy(p[key]) {
            let said = DuplicateJob.trimJS(JSSemantics.text(p[key]))
            if !said.isEmpty { return said }
        }
        return "#\(i + 1)"
    }

    private static func named(_ parts: [JSONValue], where test: ([String: JSONValue]) -> Bool) -> [String] {
        parts.enumerated().compactMap { i, row in
            guard let p = object(row), test(p) else { return nil }
            return name(p, at: i)
        }
    }

    private static func isUncosted(_ p: [String: JSONValue]) -> Bool {
        if agreed(p) { return false }
        guard let cost = real(p["baseCost"]), cost >= 0 else { return true }
        return cost == 0 && figures(p) == .none
    }

    /// The parts that hold no cost a price can be made of, by name.
    public static func uncosted(_ parts: [JSONValue]) -> [String] { named(parts, where: isUncosted) }

    /// May the job be priced again from what it holds? nil when it may.
    public static func repriceRefusal(_ order: JSONValue) -> Refusal? {
        let o = object(order) ?? [:]
        let components = above0(o["componentsCost"]) || list(o["components"]).contains {
            guard let c = object($0) else { return false }
            return JSSemantics.truthy(c["consumableId"]) && above0(c["qty"])
        }
        let parts = list(o["parts"])
        if !components, !parts.contains(where: { object($0) != nil }) { return Refusal(reason: "nothing_to_price", parts: []) }
        let names = uncosted(parts)
        return names.isEmpty ? nil : Refusal(reason: "parts_uncosted", parts: names)
    }

    // MARK: - A copy, whose parts are costed again

    private static let rates = ["spoolCost", "wearRate", "powerDraw", "elecRate", "laborRate"]

    /// `original` with the cost each part's COPY can be priced from: the fresh one decides,
    /// never the one the original was sold at. `costed` has one entry for each part record.
    private static func judged(_ original: JSONValue, _ costed: [JSONValue]) -> [String: JSONValue] {
        var o = object(original) ?? [:]
        var next = 0
        o["parts"] = .array(list(o["parts"]).map { row in
            guard var p = object(row) else { return row }
            let fresh = costed.indices.contains(next) ? object(costed[next]) : nil
            let cost = real(fresh?["baseCost"])
            next += 1
            let bare = figures(p) == .none
            let counts: Bool
            if let cost, cost > 0 {
                counts = (!bare || above0(p["baseCost"])) && !materialUnknown(p, costed: fresh)
            } else {
                counts = cost == 0 && !bare && (rates.contains { real(p[$0]) != nil } || real(p["baseCost"]) == 0)
            }
            p["baseCost"] = counts ? .number(cost ?? 0) : .null
            return .object(p)
        })
        return o
    }

    /// Would a cost worked out for this part leave its material out (`materialUnknown`)? `p` as saved,
    /// `costed` as costed again. A weight without a price for its filament (a saved 0 is one, the
    /// book's counts), or a print time alone on a part that says no rate either.
    static func materialUnknown(_ p: [String: JSONValue], costed: [String: JSONValue]?) -> Bool {
        if above0(p["printWeight"]) || above0(p["supportWeight"]) {
            return real(p["spoolCost"]) == nil && !above0(costed?["spoolCost"])
        }
        return figures(p) == .noWeight && !rates.contains { $0 != "spoolCost" && real(p[$0]) != nil }
    }

    /// A PRODUCT's (or a cart's) part with a weight and no price saved for its filament.
    private static func noMaterialPrice(_ p: [String: JSONValue]) -> Bool {
        !agreed(p) && (above0(p["printWeight"]) || above0(p["supportWeight"])) && real(p["spoolCost"]) == nil
    }

    /// The parts whose cost isn't known because their filament has no price, by name, for the
    /// catalogue to say (`withoutMaterialPrice`).
    public static func withoutMaterialPrice(_ parts: [JSONValue]) -> [String] { named(parts, where: noMaterialPrice) }

    /// A part just costed from a PRODUCT that carries no cost (`bareMarked`): printed without either
    /// figure, or a weight without a price for its filament. An agreed price needs neither.
    public static func isBare(_ part: JSONValue) -> Bool {
        guard let p = object(part), !agreed(p) else { return false }
        return figures(p) == .none || noMaterialPrice(p)
    }

    /// Why `original` can't be copied at a price; nil when it can.
    public static func copyRefusal(_ original: JSONValue, costed: [JSONValue]) -> Refusal? {
        repriceRefusal(.object(judged(original, costed)))
    }

    /// Which of `costed` the refusal names: for a screen where they can still be completed.
    public static func copyMarked(_ original: JSONValue, costed: [JSONValue]) -> [Bool] {
        let parts = list(judged(original, costed)["parts"]).compactMap(object)
        return costed.indices.map { parts.indices.contains($0) && isUncosted(parts[$0]) }
    }

    // MARK: - A product

    /// `none`: printed parts with neither figure, so a worked-out price is labour alone;
    /// `one`: parts with only one of the two, worth a warning.
    public static func missing(_ parts: [JSONValue]) -> (none: [String], one: [String]) {
        (named(parts) { !agreed($0) && figures($0) == .none },
         named(parts) { !agreed($0) && [.noTime, .noWeight].contains(figures($0)) })
    }

    /// A price somebody typed; 0 is a decision.
    public static func typedPrice(_ product: JSONValue) -> Bool {
        real(object(product)?["priceOverride"]).map { $0 >= 0 } ?? false
    }

    /// Its price was worked out from labour alone.
    public static func labourOnly(_ product: JSONValue) -> Bool {
        !typedPrice(product) && !missing(list(object(product)?["parts"])).none.isEmpty
    }

    /// The parts of a JOB whose cost is labour alone, for a warning; none when its price was typed.
    public static func labourOnlyParts(_ order: JSONValue) -> [String] {
        let o = object(order) ?? [:]
        if o["priceSource"] == .string("override") || typedPrice(order) { return [] }
        return named(list(o["parts"])) { !agreed($0) && figures($0) == .none && above0($0["baseCost"]) }
    }

    /// A job whose price nobody has set (`priceNeeded`): the parts without a cost, possibly none
    /// of them; nil when it has a price, 0 included. A job from the phone with neither a price nor
    /// a cost carries `priceToSet` until somebody types one or it is priced from its parts. Until
    /// then no invoice, link or quote goes out.
    public static func priceNeeded(_ order: JSONValue) -> [String]? {
        guard let o = object(order), o["priceToSet"] == .bool(true) else { return nil }
        if o["priceSource"] == .string("override"), above0(o["price"]) { return nil }
        // A store order's lines nothing could price, as the shop knows them.
        let lines = list(o["storeLines"]).compactMap(object).filter { $0["unpriced"] == .bool(true) }
            .map { JSSemantics.truthy($0["name"]) ? DuplicateJob.trimJS(JSSemantics.text($0["name"])) : "" }
            .filter { !$0.isEmpty }
        let parts = lines.isEmpty ? uncosted(list(o["parts"])) : lines
        return parts.isEmpty && workedOutElsewhere(o) ? nil : parts
    }

    /// A price an older version worked out from the job's parts, keeping the mark it doesn't know
    /// (4.0.0-beta.49, desktop 4.17.1): its edit history has a price above 0 in one entry with the parts, or
    /// with the markup (Recalculate). An added
    /// charge or shipping leaves no such entry, and is still no price. The newest entry decides: worked
    /// out and then back to 0, a charge added later is not a price.
    private static func workedOutElsewhere(_ o: [String: JSONValue]) -> Bool {
        guard above0(o["price"]), !list(o["parts"]).isEmpty else { return false }
        let priced = list(o["editHistory"]).compactMap { object(object($0)?["fields"]) }
            .filter { object($0["price"]) != nil }
        func above(_ fields: [String: JSONValue]?) -> Bool { above0(object(fields?["price"])?["to"]) }
        return above(priced.last) && above(priced.last { object($0["parts"]) != nil || object($0["marginPct"]) != nil })
    }
}
