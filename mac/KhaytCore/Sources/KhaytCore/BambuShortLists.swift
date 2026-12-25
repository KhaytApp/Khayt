import Foundation

/// A project Bambu Studio's command line can't be trusted with (`lib/slicer-project.js studioListsShort`, Dec 25
/// 2026). It reads some lists of the project's settings once per filament without looking whether they are there:
/// one that is missing or too short gives whatever lay in memory, and the purge tower, the weight and the time
/// come out wrong. Its window fills the lists in and saves them; the command line doesn't.
/// `test/fixtures/studio-lists-vectors.json` holds both.
public enum BambuShortLists: String, Sendable, Equatable {
    /// A list is missing, or holds fewer values than the project has filaments, or an old name would go over it.
    case short
    /// The settings are there and Khayt can't read them (cut off, or very large), so nobody can say what the
    /// lists hold. Bambu Studio may read them all the same.
    case unread

    /// The shared catalogue's sentence.
    public var key: String { self == .short ? "slicer.bambu_lists" : "slicer.bambu_model" }

    static let lists = ["filament_prime_volume", "filament_prime_volume_nc", "filament_change_length",
                        "filament_change_length_nc", "filament_adhesiveness_category"]
    /// Old names it reads as filament_prime_volume: their one value goes over the whole list, complete or not. There
    /// at all is enough, whatever the value.
    static let oldNames = ["prime_volume", "wiping_volume"]
    /// Read the same way when the printer has two nozzles or more.
    static let withNozzles = "filament_printable"
    /// What says how many filaments a project has: the longest.
    static let counted = ["filament_colour", "filament_type", "filament_settings_id"]

    public static func isStudio(_ path: String) -> Bool {
        let file = path.replacingOccurrences(of: "\\", with: "/").split(separator: "/", omittingEmptySubsequences: false).last ?? ""
        return file.firstMatch(of: /(?i)bambu[\s_-]*studio/) != nil
    }

    /// By the project alone, whatever the shop's own arguments load. One value for all filaments is too short too.
    public static func isShort(_ project: JSONValue?, slicer path: String) -> Bool {
        guard isStudio(path), case .object(let o)? = project else { return false }
        func count(_ key: String) -> Int { if case .array(let a)? = o[key] { return a.count }; return 0 }
        let filaments = counted.map(count).max() ?? 0
        let needed = count("nozzle_diameter") > 1 ? lists + [withNozzles] : lists
        return filaments > 1 && (oldNames.contains { o[$0] != nil } || needed.contains { count($0) < filaments })
    }

    /// Why Bambu Studio is not started with this file, or nil. `members`: the names inside a 3MF, empty when it
    /// can't be opened; nil for any other file. `project`: its settings, nil when there are none or Khayt can't read them.
    public static func reason(_ project: JSONValue?, members: [String]?, slicer path: String) -> BambuShortLists? {
        guard isStudio(path), let members else { return nil }
        if case .object? = project { return isShort(project, slicer: path) ? .short : nil }
        let held = members.contains { $0.wholeMatch(of: /(?i)(?:.*\/)?Metadata\/project_settings\.config/) != nil }
        return members.isEmpty || held ? .unread : nil
    }
}
