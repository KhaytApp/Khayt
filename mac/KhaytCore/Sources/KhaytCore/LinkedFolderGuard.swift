import Foundation

/// What no computer may link, and what a link may ever hand to a slicer or
/// the system: `lib/linked-folders.js` `linkRefusal`, `systemFolders` and
/// `openableName` (#3394's guard, shared with the Mac Dec 16 2026), line for
/// line. `test/fixtures/linked-folders-vectors.json` holds both sides.
///
/// The book syncs and is restored from backups, so a linked folder named in
/// it was chosen by whoever wrote that book. Pure: the caller resolves real
/// paths (the Mac's `realpath`) and hands both forms in, so this file stays
/// portable (KhaytCore ships in the iPhone app too).
public enum LinkedFolderGuard {

    public typealias Platform = LinkedFolderList.Platform

    /// Why a folder may not be linked.
    public enum Refusal: String, Sendable, Equatable {
        /// The library's own folder, or one in it.
        case inside
        /// A system folder, the user's private folders, the app's own data
        /// folder, or a folder around one.
        case system
        /// A folder around the library's own.
        case around
    }

    /// The folders a platform guards. `exact`: refused only as themselves
    /// (everything is inside `/`). `tree`: refused in or around. `around`:
    /// refused only strictly around (Documents itself may be linked).
    public struct Folders: Sendable, Equatable {
        public var exact: [String]
        public var tree: [String]
        public var around: [String]
        public init(exact: [String], tree: [String], around: [String]) {
            self.exact = exact; self.tree = tree; self.around = around
        }
    }

    /// `MODEL` in lib: what a linked folder may hand to a slicer or the
    /// system, by name. Pictures are read, never opened.
    public static func openableName(_ path: String) -> Bool {
        guard let dot = path.lastIndex(of: ".") else { return false }
        let ext = path[path.index(after: dot)...].lowercased()
        return ["3mf", "stl", "obj", "gcode", "gco"].contains(ext)
    }

    /// `systemFolders(platform, home, env)`.
    public static func systemFolders(_ platform: Platform, home: String, env: [String: String] = [:]) -> Folders {
        if platform == .win {
            var drive = "C:"
            if let d = env["SystemDrive"], d.count == 2, d.first?.isASCII == true, d.first?.isLetter == true,
               d.last == ":" { drive = d }
            func given(_ k: String) -> String? { env[k].flatMap { $0.isEmpty ? nil : $0 } }
            var tree = [given("windir") ?? given("SystemRoot") ?? drive + "\\Windows",
                        given("ProgramFiles") ?? drive + "\\Program Files",
                        given("ProgramFiles(x86)") ?? drive + "\\Program Files (x86)",
                        given("ProgramData") ?? drive + "\\ProgramData"]
            if !home.isEmpty {
                tree += ["AppData", ".ssh", ".aws", ".gnupg", ".kube", ".docker", ".azure", ".config"].map { home + "\\" + $0 }
            }
            let around = home.isEmpty ? [] : ["Documents", "Desktop"].map { home + "\\" + $0 }
            return Folders(exact: [drive + "\\"], tree: tree.filter { !$0.isEmpty }, around: around)
        }
        var tree = platform == .mac
            ? ["/System", "/Library", "/private", "/usr", "/bin", "/sbin", "/etc", "/var", "/tmp", "/cores", "/dev", "/Applications"]
            : ["/etc", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/boot", "/proc", "/sys", "/dev", "/run", "/var", "/root", "/snap"]
        if !home.isEmpty {
            if platform == .mac { tree.append(home + "/Library") }
            tree += [".config", ".ssh", ".local", ".aws", ".gnupg", ".kube", ".docker", ".azure"].map { home + "/" + $0 }
        }
        // Linkable themselves (shops keep models there), never a folder around them.
        let around = home.isEmpty ? [] : ["Documents", "Desktop"].map { home + "/" + $0 }
        return Folders(exact: ["/"], tree: tree, around: around)
    }

    /// `linkRefusal(forms, guard, platform)`: inside the library, then
    /// system (exact, tree, around-only), then around the library. A home
    /// folder holds both the library and the private folders, and is refused
    /// as system.
    ///
    /// `forms`: the folder and its real path. Every list comes with its real
    /// paths already added, except `exact`, refused only as written.
    public static func linkRefusal(_ forms: [String], library: [String], guarding g: Folders,
                                   platform: Platform = .mac) -> Refusal? {
        func clean(_ a: [String]) -> [String] { a.filter { !$0.isEmpty } }
        let fs = clean(forms), lib = clean(library)
        let exact = clean(g.exact), tree = clean(g.tree), around = clean(g.around)
        func under(_ a: String, _ b: String) -> Bool { LinkedFolderList.under(a, b, platform: platform) }
        for f in fs { for r in lib where under(f, r) { return .inside } }
        for f in fs {
            if exact.contains(where: { under(f, $0) && under($0, f) }) { return .system }
            if tree.contains(where: { under(f, $0) || under($0, f) }) { return .system }
            if around.contains(where: { under($0, f) && !under(f, $0) }) { return .system }
        }
        for f in fs { for r in lib where under(r, f) { return .around } }
        return nil
    }
}
