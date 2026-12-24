import Foundation

/// Does a slice have settings that somebody chose, or would the slicer use its built-in defaults, which are
/// for no printer the shop has? (Dev Hub, Dec 25 2026: such a file isn't sliced, by any slicer.)
///
/// Not asked where Khayt puts the settings in itself: an Orca fork run with Khayt's own arguments
/// (`SlicerRun.sliceInput`).
public enum SlicerOwnSettings {
    /// The shop's arguments name a profile or a configuration. Any other arguments are not a choice of one.
    public static func named(in args: String) -> Bool {
        args.firstMatch(of: /(?:^|\s)["']?(?:--load(?:-settings)?|--(?:printer|print|material)-profile|--(?:config|profile)|-[cj])(?=[=\s"']|$)/) != nil
    }

    /// `family`: `slicerFamily`'s word. `entries`: the names inside a 3MF, nil for anything else.
    /// `projectHasSettings`: an Orca or Bambu project that carries its own.
    public static func missing(family: String, args: String, entries: [String]?, projectHasSettings: Bool) -> Bool {
        if named(in: args) { return false }
        return switch family {
        case "orca": !projectHasSettings
        // PrusaSlicer passes over another slicer's project settings and slices the shape bare.
        case "prusa": !(entries ?? []).contains { $0.firstMatch(of: /(?i)(?:^|\/)Metadata\/Slic3r_PE\.config$/) != nil }
        default: true
        }
    }
}
