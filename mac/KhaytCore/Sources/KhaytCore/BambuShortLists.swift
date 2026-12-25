import Foundation

/// A project Bambu Studio's command line can't be trusted with (Dec 25 2026): it reads some lists of the
/// project's settings at each filament's place without looking how long they are. One that is missing or too
/// short gives whatever lay in memory, and the prime tower is a different size on every slice, so the weight,
/// the time and the print are wrong. Its window fills the lists in; the command line doesn't.
public enum BambuShortLists {
    /// The lists it reads that way, one value per filament.
    static let lists = ["filament_prime_volume", "filament_prime_volume_nc", "filament_change_length",
                        "filament_change_length_nc", "filament_adhesiveness_category"]
    /// What says how many filaments a project has.
    static let counted = ["filament_colour", "filament_type", "filament_settings_id"]

    public static func isStudio(_ path: String) -> Bool {
        let file = path.replacingOccurrences(of: "\\", with: "/").split(separator: "/", omittingEmptySubsequences: false).last ?? ""
        return file.firstMatch(of: /(?i)bambu[\s_-]*studio/) != nil
    }

    /// The lists `project` (its `project_settings.config`) lacks for a slice by `slicer`; none is a yes.
    /// One filament is never a reason: there is no prime tower.
    public static func missing(_ project: JSONValue?, slicer path: String) -> [String] {
        guard isStudio(path), case .object(let o)? = project else { return [] }
        func count(_ key: String) -> Int { if case .array(let a)? = o[key] { return a.count }; return 0 }
        let filaments = counted.map(count).max() ?? 0
        guard filaments > 1 else { return [] }
        return lists.filter { count($0) < filaments }
    }
}
