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
    public static func forCopy(_ part: [String: JSONValue], settings: [String: JSONValue]) -> [String: JSONValue] {
        guard ["printWeight", "printTime"].contains(where: { (PartFigures.real(part[$0]) ?? 0) > 0 }) else { return part }
        var out = part
        for (key, rate) in shopRates(settings) { out[key] = .number(PartFigures.real(part[key]) ?? rate) }
        return out
    }
}
