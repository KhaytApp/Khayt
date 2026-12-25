import Foundation

/// What a printer that reports no heads is sliced with (`lib/head-map.js needWithoutHeads`).
public enum SliceMaterial {
    public struct Need: Equatable, Sendable {
        public let type: String, preset: String
        public init(type: String, preset: String = "") { self.type = type; self.preset = preset }
    }

    /// The material a slicer's settings are written for ("PLA+" is PLA, "PETG-CF" isn't PETG); empty when the
    /// name says none Khayt knows, or two of them (`lib/loaded-colours.js kind`).
    public static func kind(_ material: String) -> String {
        // "PET-G" is PETG. "Support for PLA" is what comes off the part, not the part's PLA.
        let s = material.uppercased().replacing(/(^|[^A-Z])PET[ -]G(?=$|[^A-Z])/, with: { $0.output.1 + "PETG" })
        let all = NSRange(s.startIndex..., in: s)
        func found(_ pattern: String) -> [String] {
            guard let r = try? NSRegularExpression(pattern: "(?:^|[^A-Z])(" + pattern + ")(?=$|[^A-Z])") else { return [] }
            return r.matches(in: s, range: all).compactMap { Range($0.range(at: 1), in: s).map { String(s[$0]) } }
        }
        if s.contains(/(?:^|[^A-Z])SUPPORT/) { return "" }
        var bases = Set(found("PETG|PCTG|PET|PLA|ABS|ASA|TPU|PC|PAHT|PPA|PPS|PA[ -]?(?:612|66|6|11|12)|PA|NYLON|PVA|BVOH|HIPS|PP|PE")
            .map { $0 == "NYLON" ? "PA" : $0.filter { $0 != " " && $0 != "-" } })
        // "PA6 Nylon" and "Nylon PA12" say one material twice.
        if bases.count == 2, bases.contains(where: { $0.contains(/^PA[0-9]/) }) { bases.remove("PA") }
        guard bases.count == 1, let base = bases.first else { return "" }
        // "Carbon" and "Glass" alone are colours ("PLA Carbon Black"): filled only when the name says so.
        if !found("CF\\d*|CARBON[ -]?(?:FIB(?:RE|ER)S?|FILLED)").isEmpty { return base + "-CF" }
        if !found("GF\\d*|GLASS[ -]?(?:FIB(?:RE|ER)S?|FILLED)").isEmpty { return base + "-GF" }
        return base + (found("AERO|LW|FOAM(?:ING)?").isEmpty ? "" : "-AERO")
    }

    /// Another printer's project says it itself, else the job does; nil when nobody says (the slicer's own
    /// last choice, as before). A project of several materials cannot be one preset: its type names them
    /// all, which no preset answers to.
    public static func withoutHeads(plan: String, filaments: [KhaytEngine.ProjectFilament], used: [Int], painted: Bool, job: String?) -> Need? {
        if plan == "replace-config" {
            let mine = painted ? filaments : filaments.filter { used.contains($0.index) }
            var types: [String] = []
            for t in mine.map({ $0.type.trimmingCharacters(in: .whitespacesAndNewlines) }) where !t.isEmpty && !types.contains(t) { types.append(t) }
            if !types.isEmpty { return Need(type: types.joined(separator: " + "), preset: types.count == 1 ? mine[0].preset : "") }
        }
        let own = (job ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return own.isEmpty ? nil : Need(type: own)
    }
}
