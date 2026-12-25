import Foundation

/// Does a slice have settings that somebody chose, or would the slicer use its built-in defaults, which are
/// for no printer the shop has? (Dev Hub, Dec 25 2026: such a file isn't sliced. A slicer Khayt doesn't know,
/// run with the shop's own arguments, goes on, and the shop is told that its settings can't be seen.)
///
/// Not asked where Khayt puts the settings in itself: an Orca fork run with Khayt's own arguments
/// (`SlicerRun.sliceInput`).
public enum SlicerOwnSettings {
    /// The shop's arguments name a profile or a configuration. Any other arguments are not a choice of one.
    public static func named(in args: String) -> Bool {
        args.firstMatch(of: /(?:^|\s)["']?(?:--load(?:-settings)?|--(?:printer|print|material)-profile|--(?:config|profile)|-[cj])(?=[=\s"']|$)/) != nil
    }

    /// `family`: `slicerFamily`'s word. `entries`: the names inside a 3MF, nil for anything else.
    /// `projectHasSettings`: an Orca or Bambu project that carries its own. `own`: the arguments are the shop's.
    public static func missing(family: String, args: String, own: Bool, entries: [String]?, projectHasSettings: Bool) -> Bool {
        if named(in: args) { return false }
        return switch family {
        case "orca": !projectHasSettings
        // PrusaSlicer passes over another slicer's project settings and slices the shape bare.
        case "prusa": !(entries ?? []).contains { $0.firstMatch(of: /(?i)(?:^|\/)Metadata\/(?:Slic3r_PE|PrusaSlicer|Prusa_Slicer)\.config$/) != nil }
        default: !own
        }
    }

    /// The slice runs, and nothing Khayt can read says on which settings.
    public static func unseen(family: String, args: String, own: Bool) -> Bool {
        own && family != "orca" && family != "prusa" && !named(in: args)
    }
}
