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

    /// Why a folder is refused, for the sentence the shop reads (Turki, Dec 15).
    public enum VaultRefusal: String, Sendable {
        /// The library's own folder, or one in it: "it is indexed already".
        case inside
        /// A folder around the library's: "link a folder inside it instead".
        case holds
    }

    /// `lib/linked-folders.js vaultRefusal`: refused exactly when
    /// `refusedAsVault` is; inside wins when both hold (the same folder).
    public static func vaultRefusal(_ folder: String, roots: [String], platform: Platform = .mac) -> VaultRefusal? {
        let list = roots.filter { !$0.isEmpty }
        if list.contains(where: { under(folder, $0, platform: platform) }) { return .inside }
        if list.contains(where: { under($0, folder, platform: platform) }) { return .holds }
        return nil
    }

    /// The folder a linked entry names: a plain string (the Mac's) or an object's `path`.
    public static func root(of link: JSONValue?) -> String? {
        switch link {
        case .string(let s)? where !s.isEmpty:
            return s
        case .object(let o)?:
            if case .string(let p)? = o["path"], !p.isEmpty { return p }
            return nil
        default:
            return nil
        }
    }

    /// A file's path under the linked folder it was found in, with `/`
    /// between the parts, or nil when it is not inside that folder (or is the
    /// folder itself). Case is kept: whether it counts is `sameModel`'s question.
    public static func relative(_ path: String?, in root: String?, platform: Platform = .mac) -> String? {
        guard let path, let root else { return nil }
        let pt = path.trimmingCharacters(in: .whitespacesAndNewlines)
        let rt = root.trimmingCharacters(in: .whitespacesAndNewlines)
        guard absolute(pt, platform: platform), absolute(rt, platform: platform),
              under(pt, rt, platform: platform) else { return nil }
        let rel: String
        if platform == .win {
            func strip(_ s: String) -> String {
                var w = s.replacingOccurrences(of: "/", with: "\\")
                while w.count > 3, w.hasSuffix("\\") { w.removeLast() }
                return w
            }
            let f = strip(pt), r = strip(rt)
            let base = r.hasSuffix("\\") ? r : r + "\\"
            rel = String(f.dropFirst(base.count)).replacingOccurrences(of: "\\", with: "/")
        } else {
            let f = URL(fileURLWithPath: pt).standardizedFileURL.path
            let r = URL(fileURLWithPath: rt).standardizedFileURL.path
            let base = r.hasSuffix("/") ? r : r + "/"
            rel = String(f.dropFirst(base.count))
        }
        return rel.isEmpty ? nil : rel
    }

    /// One library entry as `sameModel` reads it: the platform whose rules
    /// apply, the linked entry it was found under (a plain string or
    /// `{path, computer, label}`), its path there and its content hash.
    public struct LinkedCopy: Sendable, Equatable {
        public var platform: Platform
        public var link: JSONValue?
        public var path: String?
        public var hash: String?
        public init(platform: Platform, link: JSONValue?, path: String?, hash: String?) {
            self.platform = platform; self.link = link; self.path = path; self.hash = hash
        }
    }

    /// Turki's rule (b), Dec 15 2026: a NAS or shared folder linked on two
    /// computers is ONE set of models. Two entries are the same model when
    /// their paths under the folder each was linked from are equal
    /// (separators made `/`; case folded when either side is Windows or a Mac,
    /// whose disks ignore case by default; as-is only Linux to Linux) AND the
    /// content hash is equal. A missing hash, a path outside its link or a
    /// link that names no folder is never the same: the library shows both
    /// rather than hide one. `lib/linked-folders.js sameModel` is the
    /// desktop's, held to the same `sameModel` vectors.
    public static func sameModel(_ a: LinkedCopy, _ b: LinkedCopy) -> Bool {
        let ha = (a.hash ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let hb = (b.hash ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !ha.isEmpty, ha == hb,
              let ra = relative(a.path, in: root(of: a.link), platform: a.platform),
              let rb = relative(b.path, in: root(of: b.link), platform: b.platform) else { return false }
        // String == is canonical: é as one letter (a PC) equals e + accent (a Mac).
        let fold = a.platform != .linux || b.platform != .linux
        return fold ? ra.lowercased() == rb.lowercased() : ra == rb
    }

    // MARK: - Hidden on one computer

    /// The book goes to other computers, also while signed out: what is written now is sent later.
    public static func syncs(_ cloud: JSONValue?) -> Bool {
        guard case .object(let c)? = cloud, case .string(let id)? = c["shopId"] else { return false }
        return !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Linked models a computer no longer shows, in a shop that syncs; the book keeps them for the others.
    /// `settings.printLibrary.forgottenHere` is [{computer, ids}], one row per computer, so a backup restored
    /// on another computer hides nothing there. Other computers' rows stay as they are.
    public static func hiddenHere(_ rows: [JSONValue], computer: String) -> [String] {
        sorted(rows.compactMap(row).filter { $0.computer == computer }.flatMap(\.ids))
    }

    public static func hide(_ rows: [JSONValue], _ more: [String], computer: String) -> [JSONValue] {
        rewritten(rows, computer, hiddenHere(rows, computer: computer) + more.filter { !$0.isEmpty })
    }

    /// The list after `folder` is linked here (again): the models in it show again.
    public static func showAgain(_ rows: [JSONValue], records: [(id: String, path: String)], folder: String,
                                 platform: Platform = .mac, computer: String) -> [JSONValue] {
        let back = Set(records.filter { under($0.path, folder, platform: platform) }.map(\.id))
        return rewritten(rows, computer, hiddenHere(rows, computer: computer).filter { !back.contains($0) })
    }

    /// Everything hidden on this computer shows again, or only `some`.
    public static func showAll(_ rows: [JSONValue], computer: String, some: [String]? = nil) -> [JSONValue] {
        rewritten(rows, computer, some.map { s in hiddenHere(rows, computer: computer).filter { !s.contains($0) } } ?? [])
    }

    /// What an unlink of `folder` does to its models. Where the shop doesn't sync, this computer's own `leave`
    /// the book (`found`: another computer's, that a scan found in it). In a shop that syncs none leaves it,
    /// for another computer may link the same path and share the record; they are hidden here, except those
    /// that `still`, folders linked here, hold. `hidden`: those hidden already.
    public static func unlinked(_ records: [(id: String, path: String, found: Bool)], folder: String,
                                platform: Platform = .mac, cloud: JSONValue?, hidden: [String] = [],
                                still: [String] = []) -> (leave: [String], hide: [String]) {
        let inside = records.filter { under($0.path, folder, platform: platform) }
        guard syncs(cloud) else { return (inside.filter { !$0.found }.map(\.id), []) }
        let kept = Set(records.filter { r in still.contains { under(r.path, $0, platform: platform) } }.map(\.id))
        let gone = Set(hidden)
        return ([], sorted(inside.map(\.id).filter { !gone.contains($0) && !kept.contains($0) }))
    }

    /// A list of plain ids, as one test version of the Mac wrote it: read once, as this computer's row.
    public static func adoptingPlainIds(_ rows: [JSONValue], computer: String) -> [JSONValue] {
        let plain = rows.compactMap { v -> String? in if case .string(let s) = v, !s.isEmpty { s } else { nil } }
        return plain.isEmpty ? rows : hide(rows, plain, computer: computer)
    }

    private static func row(_ v: JSONValue) -> (computer: String, ids: [String])? {
        guard case .object(let o) = v, case .string(let c)? = o["computer"], !c.isEmpty else { return nil }
        guard case .array(let ids)? = o["ids"] else { return (c, []) }
        return (c, ids.compactMap { if case .string(let s) = $0, !s.isEmpty { s } else { nil } })
    }
    private static func rewritten(_ rows: [JSONValue], _ computer: String, _ next: [String]) -> [JSONValue] {
        let others = rows.filter { r in row(r).map { $0.computer != computer } ?? false }
        guard !computer.isEmpty, !next.isEmpty else { return others }
        return others + [.object(["computer": .string(computer), "ids": .array(sorted(next).map(JSONValue.string))])]
    }
    private static func sorted(_ ids: [String]) -> [String] {
        Set(ids).sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }
    }
}
