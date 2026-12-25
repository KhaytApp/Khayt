import Foundation

/// Which nozzle size Khayt may choose a slicer profile by (Dev Hub, Dec 24 2026): a shop with a
/// 0.6 must never get a 0.4's file from a guess. `test/fixtures/nozzle-size-vectors.json`.
/// Asked only where Khayt chooses the profile, never for a project with settings of its own.
public enum NozzleSize: Sendable, Equatable {
    case known(Double)
    /// Nobody said: the printer's form starts at 0.4, so a stored 0.4 alone is a guess.
    case unknown
    /// The printer's report, its name or a typed size contradict each other, or its heads differ.
    case disagree([Double])

    /// `reported`: the sizes the printer itself reports, one per head. `name`: its model as stored
    /// ("Bambu Lab P1S 0.4 nozzle"). `stored`: the size in its record; a 0.4 there alone is what picking a
    /// model fills in, unless a person said it for this model (`stated`). They all have to agree.
    public static func of(reported: [Double?], name: String, stored: Double?, stated: Bool = false) -> NozzleSize {
        var all = Set(reported.compactMap { $0.flatMap(size) })
        // A whole number only with its unit: "2 nozzle" counts heads.
        if let named = name.firstMatch(of: /(?i)([0-9]+[.,][0-9]+|[0-9]+(?=\s*mm))\s*(?:mm\s*)?nozzle\b/)
            .flatMap({ Double($0.output.1.replacing(",", with: ".")) }).flatMap(size) { all.insert(named) }
        if let typed = stored.flatMap(size), typed != 0.4 || stated { all.insert(typed) }
        return all.count > 1 ? .disagree(all.sorted()) : all.first.map { .known($0) } ?? .unknown
    }

    /// What Khayt knows of a printer in the book. `nozzleSaidFor` (lib/machine-edit.js `nozzleStated`): the
    /// model a person said the size for.
    public static func of(machine o: [String: JSONValue], reported: [Double?] = []) -> NozzleSize {
        func text(_ key: String) -> String {
            guard case .string(let s)? = o[key] else { return "" }
            return s.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        func model(_ first: String, _ second: String) -> String { text(first).isEmpty ? text(second) : text(first) }
        let stored: Double? = { if case .number(let n)? = o["nozzleDiameter"] { return n }
                                if case .string(let s)? = o["nozzleDiameter"] { return Double(s) }; return nil }()
        let said = model("printerModelName", "printerModel")
        return of(reported: reported, name: model("printerModel", "printerModelName"), stored: stored,
                  stated: !said.isEmpty && text("nozzleSaidFor") == said)
    }

    /// Two sizes that contradict each other: the printer's own, or its size and a slicer profile's that has
    /// no such nozzle. A profile for heads of different sizes is right for a printer that has one of them,
    /// and for one whose size nobody said. nil when nothing speaks against it.
    public func against(profile: JSONValue?) -> [Double]? {
        if case .disagree(let sizes) = self { return sizes }
        let given: [JSONValue] = { if case .array(let a)? = profile { return a }; return profile.map { [$0] } ?? [] }()
        let all = Set(given.compactMap { v -> Double? in
            switch v { case .number(let n): Self.size(n); case .string(let s): Double(s).flatMap(Self.size); default: nil }
        })
        guard case .known(let mine) = self, let other = all.min(), !all.contains(mine) else { return nil }
        return [mine, other].sorted()
    }

    /// To a hundredth of a millimetre; nothing that is no nozzle ("Voron 2.4 nozzle kit").
    private static func size(_ mm: Double) -> Double? {
        guard mm.isFinite, mm >= 0.1, mm <= 2 else { return nil }
        return (mm * 100).rounded() / 100
    }
}
