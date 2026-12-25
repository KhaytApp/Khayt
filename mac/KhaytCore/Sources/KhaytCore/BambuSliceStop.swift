import Foundation

/// Why Khayt must not have a file sliced for a Bambu Lab printer (`lib/slicer-project.js
/// bambuSliceStop`, Dec 24 2026). `test/fixtures/bambu-slice-stop-vectors.json` holds both.
public enum BambuSliceStop: String, Sendable, Equatable {
    /// No settings of its own that count, so they would have to come from Khayt. Bambu Studio 2.9
    /// keeps a printer's start code in templates Khayt doesn't read, and drops the settings of a
    /// file it didn't sign, both without a word: the G-code came out with a bare "G28", or with
    /// one start code for every Bambu. Who signed the file changes nothing here.
    case model
    /// Another program saved the project, so Bambu Studio would drop its settings.
    case project

    /// The shared catalogue's sentence.
    public var key: String { self == .model ? "slicer.bambu_model" : "slicer.bambu_project" }

    /// `printers`: every name known for the printer it would be sliced for. `application`: the
    /// project's own signature. A shop's own arguments that load settings are its own choice.
    public static func reason(slicer path: String, args: String, needsSettings: Bool,
                              printers: [String], application: String) -> BambuSliceStop? {
        let file = path.replacingOccurrences(of: "\\", with: "/").split(separator: "/", omittingEmptySubsequences: false).last ?? ""
        let studio = file.firstMatch(of: /(?i)bambu[\s_-]*studio/) != nil
        guard needsSettings else {
            return studio && !application.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("BambuStudio-") ? .project : nil
        }
        if args.firstMatch(of: /--load-settings(?![A-Za-z0-9_-])/) != nil { return nil }
        return studio || printers.contains { $0.prefixMatch(of: /(?i)\s*Bambu ?Lab\b/) != nil } ? .model : nil
    }
}
