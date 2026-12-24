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

    /// `reported`: the sizes the printer itself reports, one per head. `name`: its model as
    /// stored ("Bambu Lab P1S 0.4 nozzle"). `stored`: the size in its record.
    public static func of(reported: [Double?], name: String, stored: Double?) -> NozzleSize {
        let said = Set(reported.compactMap { $0.flatMap(size) })
        let named = name.firstMatch(of: /(?i)([0-9]+(?:\.[0-9]+)?)\s*(?:mm\s*)?nozzle\b/).flatMap { Double($0.output.1) }.flatMap(size)
        if let first = said.first {
            let all = named.map { said.union([$0]) } ?? said
            return all.count == 1 ? .known(first) : .disagree(all.sorted())
        }
        // A 0.4 in the record says nothing; any other size somebody typed, perhaps after
        // changing the nozzle, so it isn't passed over for the name.
        let typed = stored.flatMap(size).flatMap { $0 == 0.4 ? nil : $0 }
        if let named, let typed, named != typed { return .disagree([named, typed].sorted()) }
        return (named ?? typed).map { .known($0) } ?? .unknown
    }

    /// To a hundredth of a millimetre; nothing that is no size.
    private static func size(_ mm: Double) -> Double? {
        guard mm.isFinite, mm > 0, mm < 100 else { return nil }
        let r = (mm * 100).rounded() / 100
        return r > 0 ? r : nil
    }
}
