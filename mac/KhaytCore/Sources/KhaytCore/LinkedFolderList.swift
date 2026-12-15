import Foundation

/// The book's list of linked folders, `settings.printLibrary.linked`, read and
/// written by more than one computer (parity item 7, Dec 15 2026).
///
/// A library that links a NAS or a Drive folder indexes it where it is. The
/// list used to be plain paths, all of them the Mac's. Once the desktop links
/// folders too, one book can hold several computers' entries, and a path from
/// one means nothing on another. So an entry is now
///
///     {"path": "/Volumes/NAS/Prints", "computer": "mac-…", "label": "Studio Mac"}
///
/// and the rules here say which entries are THIS computer's:
///
///   * a plain non-empty string is the MAC's — the old shape, which only the
///     Mac ever wrote. On a PC or Linux it is always someone else's;
///   * an object is this computer's when its `computer` is this computer's id
///     (a random id kept OUTSIDE the book, so a restored book does not make
///     two computers one);
///   * everything else — another computer's entry, a shape this version does
///     not know — is someone else's, and a write keeps it untouched in place.
///
/// Before this, a link or unlink rewrote the list as this Mac's paths alone,
/// so the next one would have erased every entry the desktop had made.
///
/// `test/fixtures/linked-folders-vectors.json` holds the cases; the desktop's
/// lib side is proved against the same file.
public enum LinkedFolderList {

    /// Whose rules a path is read by. The Mac is always `.mac`; the cases
    /// for the desktop's platforms live in the shared vectors.
    public enum Platform: String, Sendable, Codable {
        case mac, win, linux
    }

    /// The paths among `rows` that are this computer's, in the book's order.
    public static func own(_ rows: [JSONValue], computer: String, platform: Platform = .mac) -> [String] {
        rows.compactMap { mine($0, computer: computer, platform: platform) }
    }

    /// The path of an entry that is this computer's, or nil.
    public static func mine(_ row: JSONValue, computer: String, platform: Platform = .mac) -> String? {
        switch row {
        case .string(let s) where !s.isEmpty && platform == .mac:
            return s
        case .object(let o):
            guard case .string(let p)? = o["path"], !p.isEmpty,
                  case .string(let c)? = o["computer"], !c.isEmpty, c == computer else { return nil }
            return p
        default:
            return nil
        }
    }

    /// The list after this computer's paths become `paths` (a link adds one,
    /// an unlink drops one). Every entry that is not this computer's stays
    /// exactly as it was, where it was. This computer's entries that are kept
    /// stay as they were too, an old plain string included; the ones dropped
    /// go; a new path is added at the end with this computer's id and label.
    public static func written(_ rows: [JSONValue], computer: String, label: String,
                               paths: [String], platform: Platform = .mac) -> [JSONValue] {
        var out: [JSONValue] = []
        var kept = Set<String>()
        for row in rows {
            guard let p = mine(row, computer: computer, platform: platform) else { out.append(row); continue }
            if paths.contains(p), !kept.contains(p) {
                out.append(row)
                kept.insert(p)
            }
        }
        for p in paths where !p.isEmpty && !kept.contains(p) {
            var entry: [String: JSONValue] = ["path": .string(p), "computer": .string(computer)]
            if !label.isEmpty { entry["label"] = .string(label) }
            out.append(.object(entry))
            kept.insert(p)
        }
        return out
    }

    /// `convert-paths.js under`: the folder itself, or inside it, matched
    /// on whole path parts (`/a/bc` is not under `/a/b`). Paths are
    /// standardised first: surrounding spaces and a trailing separator go,
    /// and on the Mac and Linux `..` is resolved. Windows matches without
    /// regard to case, with `\` and `/` both separators, so
    /// `\\nas\s\x` is under `\\NAS\s`.
    public static func under(_ child: String, _ dir: String, platform: Platform = .mac) -> Bool {
        let sep: Character = platform == .win ? "\\" : "/"
        let c = norm(child, platform), d = norm(dir, platform)
        guard !c.isEmpty, !d.isEmpty else { return false }
        return c == d || c.hasPrefix(d.last == sep ? d : d + String(sep))
    }

    private static func norm(_ p: String, _ platform: Platform) -> String {
        let t = p.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return "" }
        guard platform == .win else { return URL(fileURLWithPath: t).standardizedFileURL.path }
        var w = t.replacingOccurrences(of: "/", with: "\\").lowercased()
        // A trailing separator goes, but not a drive's own (`c:\`).
        while w.count > 3, w.hasSuffix("\\") { w.removeLast() }
        return w
    }

    /// An absolute path on that platform: `/…` on the Mac and Linux; a drive
    /// (`C:\…`) or a share (`\\NAS\…`) on Windows.
    public static func absolute(_ path: String, platform: Platform = .mac) -> Bool {
        guard platform == .win else { return path.hasPrefix("/") }
        let c = Array(path)
        if c.count >= 3, c[0].isLetter, c[0].isASCII, c[1] == ":", c[2] == "\\" || c[2] == "/" { return true }
        return path.hasPrefix("\\\\") || path.hasPrefix("//")
    }

    /// Is a linked record's path this computer's: an absolute path on this
    /// platform inside one of this computer's linked folders. A PC's `C:\…`
    /// is never the Mac's, and a Mac's `/Users/…` never a PC's.
    public static func linkedHere(_ path: String?, linked: [String], platform: Platform = .mac) -> Bool {
        guard let path, !path.isEmpty, absolute(path, platform: platform) else { return false }
        return linked.contains { !$0.isEmpty && under(path, $0, platform: platform) }
    }

    /// A folder that may not be linked: inside the library's own folders or
    /// around them. Those are the vault, and linking them would index every
    /// model twice.
    public static func refusedAsVault(_ folder: String, roots: [String], platform: Platform = .mac) -> Bool {
        roots.contains { !$0.isEmpty && (under(folder, $0, platform: platform) || under($0, folder, platform: platform)) }
    }
}
