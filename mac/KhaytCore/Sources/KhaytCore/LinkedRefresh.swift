import Foundation

/// Linked files stay right: `lib/linked-refresh.js`, in Swift, held to
/// `test/fixtures/linked-refresh-vectors.json` (`LinkedRefreshVectorTests`).
///
/// A file in a linked folder was read once and never again: replaced, it kept
/// the old figures; still being copied, half a file's; moved or renamed, its
/// record lost it. These are the rules for what to read again, when a file
/// has stopped changing, which record a new file belongs to, and what a fresh
/// reading may replace. Pure: the app walks, stats, hashes and writes.
public enum LinkedRefresh {

    /// FAT and some shares keep a date to 2 seconds: dates this near are one.
    public static let sameDateMs: Double = 2000

    /// A linked record of this computer's, as the rule needs it.
    public struct Record: Sendable {
        public var id: String, path: String, size: Double?, hash: String?, several: Bool
        /// The date of the file the record's figures were read from (`contentDate`).
        public var date: Double?
        /// Another computer read what the book says (`elsewhere`).
        public var other: Bool
        public init(id: String, path: String, size: Double?, hash: String?, several: Bool = false, date: Double? = nil, other: Bool = false) {
            self.id = id; self.path = path; self.size = size; self.hash = hash; self.several = several; self.date = date; self.other = other
        }
    }

    /// A model file as the walk listed it.
    public struct Listed: Sendable {
        public var path: String, size: Double, mtimeMs: Double, online: Bool
        public init(path: String, size: Double, mtimeMs: Double, online: Bool = false) {
            self.path = path; self.size = size; self.mtimeMs = mtimeMs; self.online = online
        }
    }

    /// What this computer last saw of a record's file. Kept outside the book.
    public struct Seen: Codable, Sendable, Equatable {
        public var path: String, size: Double, mtimeMs: Double, hash: String?
        public init(path: String, size: Double, mtimeMs: Double, hash: String?) {
            self.path = path; self.size = size; self.mtimeMs = mtimeMs; self.hash = hash
        }
    }

    public struct Answer: Sendable, Equatable {
        public var reread: [String] = [], remember: [String] = [], fresh: [String] = [], missing: [String] = []
        public init() {}
    }

    /// One path, however its accents or (on Windows) case and separators are written.
    static func key(_ p: String, _ platform: LinkedFolderList.Platform) -> String {
        let s = p.precomposedStringWithCanonicalMapping
        return platform == .win ? s.replacingOccurrences(of: "/", with: "\\").lowercased() : s
    }

    static func leaf(_ p: String, _ platform: LinkedFolderList.Platform) -> String {
        p.split(omittingEmptySubsequences: false) { $0 == "/" || (platform == .win && $0 == "\\") }.last.map(String.init) ?? p
    }

    private static func given(_ s: String?) -> String? {
        guard let s, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return s
    }

    // MARK: - What a walk means for the records

    public static func look(records: [Record], files: [Listed], roots: [String], remembered: [String: Seen],
                            unreadable: [String] = [], stopped: Bool = false,
                            platform: LinkedFolderList.Platform = .mac) -> Answer {
        let recs = records.filter { given($0.path) != nil }
        var at: [String: Listed] = [:]
        for f in files { at[key(f.path, platform)] = f }
        let known = Set(recs.map { key($0.path, platform) })
        var out = Answer()

        // Standardised once: ten thousand records against every folder.
        func inside(_ path: String, _ dir: String) -> Bool { LinkedFolderList.under(path, dir, platform: platform) }
        // A folder that suddenly lists nothing is a drive that is away, not a
        // shop that deleted it all.
        let alive = roots.filter { r in files.contains { inside($0.path, r) } }

        for r in recs {
            guard let f = at[key(r.path, platform)] else {
                if !stopped, alive.contains(where: { inside(r.path, $0) }), !unreadable.contains(where: { inside(r.path, $0) }) {
                    out.missing.append(r.id)
                }
                continue
            }
            if f.online || r.several { continue }
            if let was = remembered[r.id], key(was.path, platform) == key(r.path, platform) {
                // As this computer last saw it, and the book says another
                // content: read by another computer, this copy is behind.
                // Otherwise the book went back, and the file is read again.
                let bookMoved = given(was.hash) != nil && given(was.hash) != given(r.hash)
                let same = was.size == f.size && sameDate(was.mtimeMs, f.mtimeMs)
                    && !(bookMoved && (given(r.hash) == nil || !r.other))
                if !same { out.reread.append(r.id) }
                continue
            }
            // Never seen by this computer: its size, and its date when the
            // book has one.
            let otherSize = r.size.map { $0 > 0 && $0 != f.size } ?? false
            let otherDate = r.date.map { !sameDate($0, f.mtimeMs) } ?? false
            if otherSize || otherDate { out.reread.append(r.id) }
            else { out.remember.append(r.id) }
        }
        out.fresh = files.filter { !known.contains(key($0.path, platform)) }.map(\.path)
        return out
    }

    /// Has a file stopped changing between two looks? An empty one is a copy
    /// that has just begun.
    public static func settled(_ first: (size: Double, mtimeMs: Double)?, _ second: (size: Double, mtimeMs: Double)?) -> Bool {
        guard let first, let second else { return false }
        return second.size > 0 && first.size == second.size && first.mtimeMs == second.mtimeMs
    }

    /// Did ANOTHER computer read what the book says of this file? Only then can
    /// the copy here be the one that is behind. The record says who read it
    /// (`contentBy`): records sync through Khayt Cloud, the list of linked
    /// folders does not. A record from before that goes by the list. See
    /// lib/linked-refresh.js.
    public static func elsewhere(path: String, by: String?, links: [JSONValue], computer: String, reader: String, label: String,
                                 platform: LinkedFolderList.Platform = .mac) -> Bool {
        if let by = given(by) { return by != reader }
        return links.contains { row in
            guard case .object(let o) = row, let folder = string(o["path"]), let whose = string(o["computer"]),
                  whose != computer else { return false }
            if let name = string(o["label"]), name == label { return false }
            return LinkedFolderList.under(path, folder, platform: platform)
        }
    }

    static func sameDate(_ a: Double, _ b: Double) -> Bool { abs(a - b) <= sameDateMs }

    /// Is the copy on THIS computer the one that is behind? Two computers can
    /// have one path (a cloud folder, a share), and the one whose copy was old
    /// wrote the old file's figures over the new one's. True: write nothing,
    /// and wait for the file here to change. See lib/linked-refresh.js.
    public static func behind(_ record: Record, was: Seen?, now: Seen, platform: LinkedFolderList.Platform = .mac) -> Bool {
        guard record.other, let book = given(record.hash), now.hash != book else { return false }
        let seen = was.flatMap { key($0.path, platform) == key(record.path, platform) ? $0 : nil }
        let own = given(seen?.hash)
        let changed = seen.map { s in
            own.map { $0 != now.hash } ?? !(s.size == now.size && sameDate(s.mtimeMs, now.mtimeMs))
        } ?? false
        // Remembered: what happened here decides, whatever the file's date.
        if seen != nil { return !changed }
        // Never seen: only a later date than the figures' own.
        guard let read = record.date else { return true }
        return now.mtimeMs - read <= sameDateMs
    }

    // MARK: - Moved or renamed

    /// Which new files are records' files: the same content, one to one; with
    /// several of either, only a pair that also shares its file name.
    public static func moved(missing: [(id: String, path: String, hash: String?)], fresh: [(path: String, hash: String?)],
                             taken: [String], platform: LinkedFolderList.Platform = .mac) -> [(id: String, path: String)] {
        let used = Set(taken.map { key($0, platform) })
        var order: [String] = []
        var by: [String: (m: [(id: String, path: String)], f: [String])] = [:]
        func add(_ h: String, _ change: (inout (m: [(id: String, path: String)], f: [String])) -> Void) {
            if by[h] == nil { by[h] = ([], []); order.append(h) }
            change(&by[h]!)
        }
        for m in missing { if let h = given(m.hash), given(m.path) != nil { add(h) { $0.m.append((m.id, m.path)) } } }
        for f in fresh { if let h = given(f.hash), given(f.path) != nil, !used.contains(key(f.path, platform)) { add(h) { $0.f.append(f.path) } } }
        var out: [(id: String, path: String)] = []
        for h in order {
            guard let g = by[h] else { continue }
            if g.m.count == 1, g.f.count == 1 { out.append((g.m[0].id, g.f[0])); continue }
            for x in g.m {
                let name = key(leaf(x.path, platform), platform)
                let to = g.f.filter { key(leaf($0, platform), platform) == name }
                if to.count == 1, g.m.filter({ key(leaf($0.path, platform), platform) == name }).count == 1 {
                    out.append((x.id, to[0]))
                }
            }
        }
        return out
    }

    // MARK: - The record

    public typealias Row = [String: JSONValue]

    private static func object(_ v: JSONValue?) -> Row? { if case .object(let o)? = v { return o }; return nil }
    private static func array(_ v: JSONValue?) -> [JSONValue]? { if case .array(let a)? = v { return a }; return nil }
    private static func string(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return given(s) }; return nil }
    private static func several(_ r: Row) -> Bool { (array(r["files"])?.count ?? 0) > 1 }

    private static func withFile(_ rec: Row, _ change: Row) -> Row {
        var out = rec
        out["sourceFile"] = .object((object(rec["sourceFile"]) ?? [:]).merging(change) { $1 })
        if let files = array(rec["files"]), files.count == 1 {
            out["files"] = .array([.object((object(files[0]) ?? [:]).merging(change) { $1 })])
        }
        return out
    }

    /// The active version mirrors the record (`syncActive`, lib/print-versions.js).
    private static func mirrored(_ rec: Row) -> Row {
        guard let versions = array(rec["versions"]), !versions.isEmpty else { return rec }
        let own = array(rec["files"]) ?? []
        let files = own.isEmpty ? [rec["sourceFile"] ?? .null] : own
        let active = string(rec["activeVersionId"]) ?? string(object(versions[0])?["id"]) ?? ""
        var out = rec
        out["versions"] = .array(versions.map { v in
            guard var o = object(v), string(o["id"]) == active else { return v }
            o["files"] = .array(files)
            o["parsed"] = rec["parsed"] ?? .object([:])
            return .object(o)
        })
        return out
    }

    /// The record at its file's new path. The name the shop sees stays.
    public static func relocated(_ rec: Row, path: String, platform: LinkedFolderList.Platform = .mac) -> Row {
        var out = rec
        out["externalPath"] = .string(path)
        let name = leaf(path, platform)
        if several(rec) || name == leaf(string(rec["externalPath"]) ?? "", platform) { return out }
        out["originalName"] = .string(name)
        return mirrored(withFile(out, ["filename": .string(name), "originalName": .string(name)]))
    }

    /// The record after its file was read again, or nil when there is nothing
    /// to write. Only what came out of the file is replaced, and all of it;
    /// what a person typed or chose is never touched. `read` has the record's
    /// own field names; `thumbFile` left out means the picture stays.
    public static func refreshed(_ rec: Row, read: Row) -> Row? {
        guard let hash = string(read["hash"]), !several(rec) else { return nil }
        let size: JSONValue? = { if case .number? = read["size"] { return read["size"] }; return nil }()
        let sized: Row = size.map { ["size": $0] } ?? [:]
        if hash == { if case .string(let s)? = rec["contentHash"] { return s }; return nil }() {
            guard let size, object(rec["sourceFile"])?["size"] != size else { return nil }
            return mirrored(withFile(rec, sized))
        }
        var out = withFile(rec, sized)
        func put(_ k: String, _ v: JSONValue?) { out[k] = v == .null ? nil : v }
        out["contentHash"] = .string(hash)
        let measured = string(read["geometryKey"])
        out["geometryKey"] = measured.map(JSONValue.string) ?? .null
        put("geometryReader", read["geometryReader"])
        put("meshTried", measured == nil ? read["meshTried"] : nil)
        out["parsed"] = .object(object(read["parsed"]) ?? [:])
        out["colors"] = .array(array(read["colors"]) ?? [])
        if case .number? = read["swapCount"] { out["swapCount"] = read["swapCount"] } else { out["swapCount"] = .number(0) }
        put("swapsKnown", read["swapsKnown"])
        put("coloursReader", read["coloursReader"])
        out["figuresStaleFor"] = nil
        out["indexedOnline"] = nil
        let from = string(rec["thumbSource"])
        if let thumb = read["thumbFile"], from == nil || from == "embedded" || from == "mesh" {
            out["thumbFile"] = string(thumb).map(JSONValue.string) ?? .null
            out["thumbSource"] = string(thumb) == nil ? .null : .string("embedded")
        }
        put("contentDate", { if case .number? = read["mtimeMs"] { return read["mtimeMs"] }; return nil }())
        put("contentBy", { if case .number? = read["mtimeMs"], string(read["by"]) != nil { return read["by"] }; return nil }())
        // The designer and licence the OLD file named go with it when another
        // model took its name; what a person typed stays. A record from before
        // `fromFile` cannot tell them apart: they stay, to be checked.
        let sameModel = measured != nil && string(rec["geometryKey"]) == measured
        let said = object(rec["fromFile"])
        var fileSays: Row = [:], unsure: [String] = []
        for k in ["source", "licence"] {
            let has = string(rec[k]), next = string(read[k])
            let files = has != nil && said != nil && has == string(said?[k])
            if next != nil ? (has == nil || files) : (files && !sameModel) { out[k] = .string(next ?? "") }
            else if has != nil, said == nil, !sameModel, has != next { unsure.append(k) }
            fileSays[k] = .string(next ?? (files && sameModel ? has ?? "" : ""))
        }
        out["fromFile"] = .object(fileSays)
        let still = (array(rec["provenanceUnsure"]) ?? []).compactMap(string).filter { string(rec[$0]) != nil && out[$0] == rec[$0] }
        let check = still + unsure.filter { !still.contains($0) }
        put("provenanceUnsure", check.isEmpty ? nil : .array(check.map(JSONValue.string)))
        return mirrored(out)
    }
}
