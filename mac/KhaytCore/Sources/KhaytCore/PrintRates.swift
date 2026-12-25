import Foundation

/// The rates a part taken again is costed at: `forCopy` in `lib/print-rates.js`, held to
/// `test/fixtures/copy-rates-vectors.json`.
///
/// A part saved before parts carried their rates was costed on its filament alone when it was
/// copied: 5.20 for a job of 105.58. What the part says, a 0 included, stays; what it does not
/// say is filled with the shop's own figures and kept on the new part.
public enum PrintRates {

    /// Khayt's opening figures (`DEFAULTS`).
    static let defaults: [String: Double] = [
        "wearRate": 0.75, "powerDraw": 150, "elecRate": 0.18, "prepTime": 0.25,
        "postTime": 0.5, "laborRate": 90, "failureRate": 10,
    ]
    /// The most a kWh can cost, in the shop's own currency (`MAX_ELEC_RATE`).
    static let maxElecRate: Double = 10000

    /// The opening figures with the shop's own tariff over them (`defaultsFor`).
    static func shopRates(_ settings: [String: JSONValue]) -> [String: Double] {
        var out = defaults
        if let tariff = PartFigures.real(settings["elecRate"]), tariff >= 0 { out["elecRate"] = min(tariff, maxElecRate) }
        return out
    }

    /// `part` with the rates it does not say. One with neither weight nor print time is left as it
    /// is: rates would make a labour-only cost of it, and it is named instead (`PartFigures`).
    /// `preset`: the rates a new job in this app would get, when it has others than Khayt's.
    /// `inventory`: a part that says no price for its filament gets the one its spool has.
    public static func forCopy(_ part: [String: JSONValue], settings: [String: JSONValue],
                               preset: [String: JSONValue]? = nil, inventory: [JSONValue] = []) -> [String: JSONValue] {
        guard ["printWeight", "printTime"].contains(where: { (PartFigures.real(part[$0]) ?? 0) > 0 }) else { return part }
        var out = part
        for (key, rate) in shopRates(settings) {
            out[key] = .number(PartFigures.real(part[key]) ?? PartFigures.real(preset?[key]) ?? rate)
        }
        if PartFigures.real(part["spoolCost"]) == nil {
            out.merge(shelfPrice(part, settings: settings, inventory: inventory)) { $1 }
        }
        return out
    }

    // MARK: - The price of a spool

    private static func object(_ v: JSONValue?) -> [String: JSONValue]? {
        if case .object(let o)? = v { return o }
        return nil
    }
    private static func list(_ v: JSONValue?) -> [JSONValue] {
        if case .array(let a)? = v { return a }
        return []
    }
    private static func spool(_ id: JSONValue?, in inventory: [JSONValue]) -> [String: JSONValue]? {
        guard JSSemantics.truthy(id) else { return nil }
        return inventory.lazy.compactMap(object).first { OrderFiguresRule.same($0["id"], id) }
    }

    /// Several spools blended are not one spool's price.
    private static func shelfPrice(_ part: [String: JSONValue], settings: [String: JSONValue],
                                   inventory: [JSONValue]) -> [String: JSONValue] {
        guard list(part["colours"]).isEmpty, let spool = spool(part["filamentId"], in: inventory) else { return [:] }
        return spoolPrice(spool, settings: settings)
    }

    /// What choosing this spool writes on a part: `spoolCost` and `spoolWeight`, or nothing when the
    /// book has no price for it. A 0 written there read as free filament, and the part was never named.
    public static func spoolPrice(_ spool: [String: JSONValue], settings: [String: JSONValue]) -> [String: JSONValue] {
        func amount(_ v: JSONValue?) -> Double {
            let n = JSSemantics.number(v)
            return n.isFinite ? max(0, n) : 0
        }
        let paid = amount(spool["cost"])
        let reclaims = !OrderFiguresRule.profileFromSettings(settings).rates.isEmpty
        let price = reclaims ? max(0, paid - min(paid, amount(spool["vatAmount"]))) : paid
        guard price > 0 else { return [:] }
        let size = JSSemantics.number(spool["spoolWeight"])
        return ["spoolCost": .number(price), "spoolWeight": .number(size.isFinite && size != 0 ? max(1, size) : 1000)]
    }

    /// What one gram of a spool costs a job (`gramPrice`): its price, without a tax the shop gets back,
    /// over the spool's SIZE, never what is left on it; 0 without a price.
    public static func gramPrice(_ spool: [String: JSONValue], settings: [String: JSONValue]) -> Double {
        let p = spoolPrice(spool, settings: settings)
        guard case .number(let cost)? = p["spoolCost"], case .number(let size)? = p["spoolWeight"] else { return 0 }
        return cost / size
    }

    /// The spools that leave these parts without a filament price, by name, each once: the part's own
    /// when the part says no price, and each extra colour's.
    public static func unpricedSpools(_ parts: [JSONValue], inventory: [JSONValue],
                                      settings: [String: JSONValue]) -> [String] {
        var names: [String] = []
        func add(_ id: JSONValue?) {
            guard let row = spool(id, in: inventory), spoolPrice(row, settings: settings).isEmpty else { return }
            let name = JSSemantics.text(JSSemantics.truthy(row["material"]) ? row["material"] : row["id"])
            if !names.contains(name) { names.append(name) }
        }
        for p in parts.compactMap(object) {
            if PartFigures.real(p["spoolCost"]) == nil { add(p["filamentId"]) }
            let lines = list(p["colourLines"]).isEmpty ? list(p["colours"]) : list(p["colourLines"])
            for l in lines.compactMap(object) where JSSemantics.number(l["grams"]) > 0 { add(l["filamentId"]) }
        }
        return names
    }
}
