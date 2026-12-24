import Foundation

/// What a printer that reports no heads is sliced with (`lib/head-map.js needWithoutHeads`).
public enum SliceMaterial {
    public struct Need: Equatable, Sendable {
        public let type: String, preset: String
        public init(type: String, preset: String = "") { self.type = type; self.preset = preset }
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
