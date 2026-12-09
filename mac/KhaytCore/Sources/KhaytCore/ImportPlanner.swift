import Foundation

/// Which files of an import are ONE print, decided from names and sizes alone.
///
/// The Mac's own port of `lib/import-grouping.js` (Turki, Dec 4 2026: "Mac
/// should have Mac code"). The two apps agree because both are held to
/// `test/fixtures/import-grouping-vectors.json`: the desktop's node test and
/// `ImportPlannerVectorTests` read the same file, and a change to the rule on
/// either side fails the other's test until both move together. The fixture
/// is written by `scripts/import-grouping-vectors.js`.
///
/// Lives in KhaytCore, not KhaytApp, so the phone could use it too, and
/// imports Foundation only. It never reads a file's bytes: milliseconds on
/// 2,000 files.
///
/// Each step below names the lib function it mirrors. Where JavaScript's
/// semantics differ from Swift's defaults the port follows JavaScript: string
/// order is UTF-16 code units (`Array.prototype.sort`), `\b` is ASCII, and
/// `isNaN(Number(x))` is spelt out in `jsNumeric`.
public enum ImportPlanner {

    // MARK: - What it returns

    /// One file the walk found: its path relative to the chosen folder's
    /// PARENT ("/"-separated, the chosen folder's name first), and its size.
    public struct File: Codable, Sendable, Equatable {
        public let path: String
        public let size: Double
        public init(path: String, size: Double) { self.path = path; self.size = size }

        /// A size is read as the lib reads it, `Number(f.size) || 0`, from
        /// whatever JSON a caller sent: a number, a numeric string, null, junk.
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            path = try c.decode(String.self, forKey: .path)
            let raw = try c.decodeIfPresent(JSONValue.self, forKey: .size) ?? .null
            size = ImportPlanner.jsNumberOrZero(raw)
        }
    }

    /// `Number(x) || 0` for a JSON value (NaN and 0 both give 0).
    static func jsNumberOrZero(_ v: JSONValue) -> Double {
        switch v {
        case .number(let n): return n.isNaN ? 0 : n
        case .bool(let b): return b ? 1 : 0
        case .string(let s):
            let t = s.trimmingCharacters(in: Re.jsSpace)
            if t.isEmpty || !Re.jsNumber.matches(t) { return 0 }
            let lower = t.lowercased()
            for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] where lower.hasPrefix(prefix) {
                return Double(UInt64(lower.dropFirst(2), radix: radix) ?? 0)
            }
            if t.hasSuffix("Infinity") { return t.hasPrefix("-") ? -.infinity : .infinity }
            let n = Double(t) ?? 0
            return n.isNaN ? 0 : n
        default: return 0   // null, an object, an array (close enough: a size is never one)
        }
    }

    public struct Group: Codable, Sendable, Equatable {
        public var key: String
        public var name: String
        public var unit: String
        public var groupPath: String?
        /// `single`, `parts` (one record with its files) or `variants` (one stack).
        public var kind: String
        public var files: [String]
        public var whole: [String]
        public var pictures: [String]
        public var notes: [String]
        public var leftInFolder: [String]
        /// `sure` or `unsure`; unsure defaults to Keep separate.
        public var confidence: String
        /// A reason code, worded by the app.
        public var why: String

        // `groupPath: null` must survive a round trip as `null`, not vanish,
        // so the plan encodes exactly as the lib's does.
        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(key, forKey: .key); try c.encode(name, forKey: .name); try c.encode(unit, forKey: .unit)
            try c.encode(groupPath, forKey: .groupPath); try c.encode(kind, forKey: .kind)
            try c.encode(files, forKey: .files); try c.encode(whole, forKey: .whole)
            try c.encode(pictures, forKey: .pictures); try c.encode(notes, forKey: .notes)
            try c.encode(leftInFolder, forKey: .leftInFolder)
            try c.encode(confidence, forKey: .confidence); try c.encode(why, forKey: .why)
        }
    }

    public struct Plan: Codable, Sendable, Equatable {
        public let groups: [Group]
        public let leftInFolder: [String]
        public let needsReview: Bool
        public let modelCount: Int
    }

    // MARK: - Words (the lib's constants, verbatim)

    static let modelExt: Set<String> = ["stl", "3mf", "obj", "step", "stp", "amf", "ply", "gcode", "bgcode"]
    static let imageExt: Set<String> = ["jpg", "jpeg", "png", "webp", "heic", "gif"]
    static let noteExt: Set<String> = ["txt", "md"]
    static let docExt: Set<String> = ["pdf", "doc", "docx", "rtf", "txt", "md", "odt", "pages"]
    /// A note at most this big is appended to the model's notes.
    public static let noteMaxBytes: Double = 8 * 1024
    /// More model files than this, with little in common, is a pack — asked.
    public static let many = 40

    static let notAName: Set<String> = [
        "stl", "stls", "3mf", "3mfs", "obj", "step", "stp", "gcode", "gcodes",
        "bgcode", "ctb", "lys", "amf", "ply", "chitubox", "lychee", "cbddlp",
        "bambu", "prusa", "cura", "orca", "elegoo", "anycubic", "creality",
        "supported", "presupported", "pre-supported", "pre supported",
        "unsupported", "supports", "support", "split", "whole", "solid",
        "hollow", "hollowed", "test", "tests", "sample", "samples",
        "files", "file", "models", "model", "parts", "part", "print", "prints",
        "printable", "printables", "printing", "output", "outputs", "export",
        "exports", "source", "sources", "src", "raw", "new", "final", "finals",
        "misc", "other", "others", "extra", "extras", "assets", "downloads",
        "images", "image", "photos", "photo", "renders", "render", "preview",
        "previews", "docs", "doc", "documents", "readme", "license", "licence",
        "textures", "texture", "scenes", "scene", "thumbnails", "thumbs",
    ]
    static let containerWords: Set<String> = [
        "stl", "stls", "3mf", "3mfs", "obj", "objs", "step", "stp", "gcode", "gcodes",
        "ply", "amf", "ctb", "lys", "files", "file", "folder", "folders",
        "single", "singles", "part", "parts", "non", "modified", "unmodified",
        "colored", "coloured", "uncolored", "uncoloured", "color", "colour",
        "multicolor", "multicolour", "multi", "mono",
        "pictures", "picture", "pics", "pic", "media", "images", "image",
        "photos", "photo", "renders", "render", "previews", "preview",
        "documentation", "docs", "doc", "instructions", "instruction", "gearlist",
        "model", "models", "print", "prints", "printable", "ready", "for", "and", "only",
        "supported", "presupported", "unsupported", "supports", "pre",
        "bambu", "prusa", "cura", "orca", "elegoo", "anycubic", "creality", "chitubox", "lychee",
    ]
    static let separateWords: Set<String> = ["collection", "collections", "set", "sets", "pack", "packs", "accessories",
        "accessory", "bundle", "bundles", "assortment", "catalogue", "catalog", "variety"]
    static let partWords: Set<String> = ["body", "base", "top", "bottom", "lid", "cap", "left", "right", "arm", "arms",
        "leg", "legs", "head", "tail", "wing", "wings", "tire", "tyre", "wheel", "wheels", "nail", "nails",
        "hand", "hands", "foot", "feet", "torso", "hair", "eye", "eyes", "ear", "ears", "mouth", "tongue",
        "front", "back", "side", "inner", "outer", "upper", "lower", "shell", "cover", "door", "roof",
        "stand", "mount", "bracket", "clip", "pin", "pins", "hinge", "knob", "handle", "part", "piece",
        "underbody", "chassis", "line", "insert", "plate", "frame", "panel", "a", "b", "c", "l", "r"]
    static let wholeWords: Set<String> = ["complete", "assembled", "assembly", "full", "whole", "combined", "merged"]
    static let variant = Re(#"^(?:v[0-9]+|ver[0-9]+|[0-9]+(?:\.[0-9]+)?(?:mm|cm|in|inch|inches|%|x)?|scaled?|small|medium|large|xl|mini|presupported|supported|unsupported|hollow|hollowed|solid)$"#)

    // MARK: - Names

    /// `extOf`
    static func ext(_ name: String) -> String {
        Re.extTail.firstGroup(name)?.lowercased() ?? ""
    }
    /// `baseName`
    static func baseName(_ path: String) -> String {
        guard let i = path.lastIndex(of: "/") else { return path }
        return String(path[path.index(after: i)...])
    }
    /// `stemOf`: `obj_22_GuideRail.stp.stl` → `obj_22_GuideRail`.
    static func stem(_ name: String) -> String {
        var s = Re.extTail.replace(name, with: "", first: true)
        if let inner = Re.extTail.firstGroup(s), modelExt.contains(inner.lowercased()) {
            s = String(s.dropLast(inner.count + 1))   // ".ext", ASCII: one Character per unit
        }
        return s
    }
    /// `strip`: `[FDM] 01 - Dragon (v2)` → `dragon`.
    static func strip(_ folder: String) -> String {
        var t = folder.lowercased()
        t = Re.brackets.replace(t, with: " ")
        t = Re.leadingNumber.replace(t, with: "", first: true)
        return Re.edgeSeparators.replace(t, with: "")
    }
    /// `words`
    static func words(_ name: String) -> [String] {
        Re.nonWord.split(strip(name))
    }
    /// `isContainer`
    static func isContainer(_ name: String) -> Bool {
        let w = words(name).filter { !jsNumeric($0) }
        return !w.isEmpty && w.allSatisfy { containerWords.contains($0) || notAName.contains($0) }
    }
    /// `meaningful`: a folder name that names something.
    public static func meaningful(_ folder: String) -> Bool {
        let trimmed = folder.trimmingCharacters(in: Re.jsSpace)
        if trimmed.isEmpty { return false }
        let bare = strip(trimmed)
        if bare.isEmpty || notAName.contains(bare) || jsNumeric(bare) { return false }
        return !isContainer(trimmed)
    }
    /// `display`: how a folder name reads as a model's name.
    public static func display(_ folder: String) -> String {
        var s = folder.replacingOccurrences(of: "+", with: " ")
        s = Re.formatTail.replace(s, with: "", first: true)
        if !s.contains(" ") {
            s = s.replacingOccurrences(of: "_", with: " ")
            if !s.contains(" "), s.filter({ $0 == "-" }).count >= 3 { s = s.replacingOccurrences(of: "-", with: " ") }
        } else {
            s = Re.underscoreBeforeCapital.replace(s, with: " ")
        }
        if let bar = s.range(of: " | "), bar.lowerBound > s.startIndex,
           !s[..<bar.lowerBound].trimmingCharacters(in: Re.jsSpace).isEmpty {
            s = String(s[..<bar.lowerBound])
        }
        s = Re.siteId.replace(s, with: "", first: true)
        s = Re.formatWord.replace(s, with: "", first: true)
        s = Re.spaces.replace(s, with: " ").trimmingCharacters(in: Re.jsSpace)
        return s.isEmpty ? folder.trimmingCharacters(in: Re.jsSpace) : s
    }
    /// `tokens`: lowercased, `obj_N_` gone, camelCase and separators split.
    static func tokens(_ stem: String) -> [String] {
        var s = Re.objPrefixI.replace(stem, with: "", first: true)
        s = Re.camel.replace(s, with: "$1 $2")
        return Re.nonToken.split(s.lowercased())
            .map { Re.edgeDots.replace($0, with: "") }
            .filter { !$0.isEmpty }
    }
    /// `sharedStem`: the longest prefix (≥ 4, cut where a word ends) shared by
    /// a share of the names. Counted in UTF-16 units, as the lib indexes.
    static func sharedStem(_ stems: [String], share: Double) -> String {
        let lows = stems.map { Array(Re.objPrefix.replace($0.lowercased(), with: "", first: true).utf16) }
        let need = Int((Double(lows.count) * share).rounded(.up))
        var counts: [[UInt16]: Int] = [:]
        var order: [[UInt16]] = []
        func alnum(_ u: UInt16) -> Bool { (u >= 0x61 && u <= 0x7A) || (u >= 0x30 && u <= 0x39) }
        func letter(_ u: UInt16) -> Bool { u >= 0x61 && u <= 0x7A }
        func digit(_ u: UInt16) -> Bool { u >= 0x30 && u <= 0x39 }
        for s in lows {
            var seen = Set<[UInt16]>()
            guard s.count >= 4 else { continue }
            for i in 4...s.count {
                guard i == s.count || !alnum(s[i]) || (letter(s[i - 1]) && digit(s[i])) else { continue }
                var p = Array(s[0..<i])
                while let last = p.last, !alnum(last) { p.removeLast() }
                if p.count >= 4, !seen.contains(p) {
                    seen.insert(p)
                    if counts[p] == nil { order.append(p) }
                    counts[p, default: 0] += 1
                }
            }
        }
        var best: [UInt16] = []
        for p in order where counts[p]! >= need && p.count > best.count { best = p }
        return String(decoding: best, as: UTF16.self)
    }

    // MARK: - Grouping

    /// `unitOf`: folders, root first, trailing format/state folders folded away.
    static func unitOf(_ dirs: [String]) -> [String] {
        var d = dirs
        while d.count > 1, !meaningful(d[d.count - 1]) { d.removeLast() }
        return d
    }

    struct Classified { let kind: String; let confidence: String; let why: String }

    /// `classifyUnit`
    static func classify(_ unitName: String, _ models: [File]) -> Classified {
        let stems = models.map { stem(baseName($0.path)) }
        let toks = stems.map(tokens)
        let n = models.count
        let ceil = { (x: Double) in Int((Double(n) * x).rounded(.up)) }
        let nameWords = Set(words(unitName).filter { $0.utf16.count >= 3 && !containerWords.contains($0) })
        let separateWord = words(unitName).contains { separateWords.contains($0) }

        let bases = toks.map { $0.filter { !variant.matches($0) }.joined(separator: " ") }
        let sameBase = bases.allSatisfy { $0 == bases[0] } && bases[0] != ""
        let differ = Set(toks.map { $0.filter { variant.matches($0) }.joined(separator: " ") }).count == n
        if n >= 2, sameBase, differ { return .init(kind: "variants", confidence: "sure", why: "versions") }

        let shared = sharedStem(stems, share: 0.7)
        let named = !nameWords.isEmpty && toks.filter { $0.contains(where: nameWords.contains) }.count >= ceil(0.7)
        let parted = toks.filter { $0.contains(where: partWords.contains) }.count >= ceil(0.5)
        let kit = stems.filter { Re.objPrefixI.matches($0, anchoredPrefix: true) }.count >= ceil(0.5)
        let whole = toks.contains { $0.contains(where: wholeWords.contains) }

        if separateWord { return .init(kind: "parts", confidence: "unsure", why: "collection-word") }
        if n > many, shared.isEmpty, !named, !kit { return .init(kind: "parts", confidence: "unsure", why: "many-unrelated") }
        if !shared.isEmpty { return .init(kind: "parts", confidence: "sure", why: "shared-stem") }
        if named { return .init(kind: "parts", confidence: "sure", why: "folder-name") }
        if kit { return .init(kind: "parts", confidence: "sure", why: "kit-numbers") }
        if whole { return .init(kind: "parts", confidence: "sure", why: "whole-file") }
        if parted { return .init(kind: "parts", confidence: "sure", why: "part-words") }
        return .init(kind: "parts", confidence: "unsure", why: "no-signal")
    }

    final class Unit {
        let dirs: [String]
        var models: [File] = [], pictures: [String] = [], notes: [String] = [], left: [String] = []
        init(_ dirs: [String]) { self.dirs = dirs }
    }

    /// `plan`: the plan for one import.
    public static func plan(_ files: [File]) -> Plan {
        var units: [String: Unit] = [:]
        var unitOrder: [String] = []
        func unitFor(_ dirs: [String]) -> Unit {
            let u = unitOf(dirs)
            let key = u.joined(separator: "/")
            if let have = units[key] { return have }
            let made = Unit(u); units[key] = made; unitOrder.append(key)
            return made
        }
        for f in files where !f.path.isEmpty {
            var path = f.path.replacingOccurrences(of: "\\", with: "/")
            while path.hasPrefix("/") { path.removeFirst() }
            let parts = path.components(separatedBy: "/")
            let name = parts[parts.count - 1]
            if name.hasPrefix(".") { continue }
            let e = ext(name)
            let u = unitFor(Array(parts.dropLast()))
            let size = f.size.isFinite ? f.size : 0
            if modelExt.contains(e) { u.models.append(File(path: path, size: size)) }
            else if imageExt.contains(e) { u.pictures.append(path) }
            else if noteExt.contains(e), size > 0, size <= noteMaxBytes { u.notes.append(path) }
            else if docExt.contains(e) { u.left.append(path) }
        }

        let withModels = unitOrder.compactMap { k in units[k].map { (k, $0) } }.filter { !$0.1.models.isEmpty }
        var groups: [Group] = []
        var left: [String] = []
        var collectionCount: [String: Int] = [:]
        for (_, u) in withModels { collectionCount[u.dirs.dropLast().joined(separator: "/"), default: 0] += 1 }

        func single(_ m: File, _ u: Unit, _ groupPath: String?) -> Group {
            Group(key: m.path, name: display(stem(baseName(m.path))), unit: u.dirs.joined(separator: "/"),
                  groupPath: groupPath, kind: "single", files: [m.path], whole: [], pictures: [], notes: [],
                  leftInFolder: [], confidence: "sure", why: "one-file")
        }

        for (key, u) in withModels {
            let sorted = u.models.sorted { numericLess($0.path, $1.path) }
            let unitName = u.dirs.last ?? ""
            let parentDirs = Array(u.dirs.dropLast())
            let parentName = parentDirs.last ?? ""
            let siblings = collectionCount[parentDirs.joined(separator: "/")] ?? 0

            var groupPath: String? = nil
            var name = display(unitName.isEmpty ? stem(baseName(sorted[0].path)) : unitName)
            if !parentName.isEmpty, meaningful(parentName) {
                if siblings >= 2 {
                    let p = parentDirs.filter(meaningful).map(display).joined(separator: "/")
                    groupPath = p.isEmpty ? nil : p
                } else if !meaningful(unitName) || Re.stlsOrFiles.matches(unitName) {
                    name = display(parentName)
                }
            }
            if !meaningful(unitName), !(!parentName.isEmpty && meaningful(parentName)) {
                // Loose files in a folder that names nothing (Downloads): each its own.
                for m in sorted { groups.append(single(m, u, nil)) }
                left.append(contentsOf: u.left)
                continue
            }
            if sorted.count == 1 {
                var g = single(sorted[0], u, groupPath)
                g.name = name
                groups.append(g)
                continue
            }
            let c = classify(unitName.isEmpty ? name : unitName, sorted)
            let whole = sorted.filter { tokens(stem(baseName($0.path))).contains(where: wholeWords.contains) }.map(\.path)
            groups.append(Group(key: key, name: name, unit: key, groupPath: groupPath, kind: c.kind,
                                files: sorted.map(\.path), whole: c.kind == "parts" ? whole : [],
                                pictures: jsSorted(u.pictures), notes: jsSorted(u.notes),
                                leftInFolder: jsSorted(u.left), confidence: c.confidence, why: c.why))
        }
        // Documents in folders that hold no model: the collection's, left in the folder.
        for k in unitOrder { if let u = units[k], u.models.isEmpty { left.append(contentsOf: u.left + u.notes) } }

        let needsReview = groups.contains { $0.kind != "single" || $0.groupPath != nil || $0.confidence == "unsure" }
        let partial = Plan(groups: groups, leftInFolder: jsSorted(left), needsReview: needsReview, modelCount: 0)
        return Plan(groups: groups, leftInFolder: partial.leftInFolder, needsReview: needsReview,
                    modelCount: modelCount(partial, choices: [:]))
    }

    /// `choiceOf`: the shop's answer, else Combine when sure, Keep separate when not.
    public static func choice(_ group: Group, _ choices: [String: String]) -> String {
        if let c = choices[group.key], c == "combine" || c == "separate" { return c }
        return group.confidence == "unsure" ? "separate" : "combine"
    }

    /// `modelCount`: the models the import makes with these choices.
    public static func modelCount(_ plan: Plan, choices: [String: String]) -> Int {
        plan.groups.reduce(0) { n, g in
            switch g.kind {
            case "single": return n + 1
            case "variants": return n + g.files.count
            default: return n + (choice(g, choices) == "combine" ? 1 : g.files.count)
            }
        }
    }

    /// `choiceKey`: FNV-1a over the folder and its sorted file names, by UTF-16 unit.
    public static func choiceKey(root: String, names: [String]) -> String {
        let text = root + "\n" + jsSorted(names).joined(separator: "\n")
        var h: UInt32 = 0x811c9dc5
        for u in text.utf16 { h ^= UInt32(u); h = h &* 0x01000193 }
        let hex = String(h, radix: 16)
        return String(repeating: "0", count: max(0, 8 - hex.count)) + hex
    }

    // MARK: - JavaScript semantics, spelt out

    /// `Array.prototype.sort()` with no comparator: UTF-16 code-unit order.
    static func jsSorted(_ a: [String]) -> [String] {
        a.sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }
    }
    /// `a.localeCompare(b, undefined, { numeric: true })`: ICU collation in the
    /// root locale with numeric runs (Arabic-Indic digits too, ٢ = 2), where a
    /// case-only difference puts lowercase first (`part` < `Part` < `PART`).
    /// Measured against node on 34 names (#3011 review): this matched all of
    /// them; `.caseInsensitive` and `localizedStandardCompare` did not.
    static func numericLess(_ a: String, _ b: String) -> Bool {
        let r = a.compare(b, options: [.numeric], range: nil, locale: Locale(identifier: ""))
        if r != .orderedSame { return r == .orderedAscending }
        return a.utf16.lexicographicallyPrecedes(b.utf16)
    }
    /// `!isNaN(Number(s))` for the strings these rules meet.
    static func jsNumeric(_ s: String) -> Bool {
        let t = s.trimmingCharacters(in: Re.jsSpace)
        if t.isEmpty { return true }
        return Re.jsNumber.matches(t)
    }

    /// A compiled pattern with the three operations the port needs.
    struct Re: @unchecked Sendable {
        let rx: NSRegularExpression
        init(_ pattern: String, _ options: NSRegularExpression.Options = []) {
            rx = try! NSRegularExpression(pattern: pattern, options: options)
        }
        private func whole(_ s: String) -> NSRange { NSRange(s.startIndex..., in: s) }
        func matches(_ s: String, anchoredPrefix: Bool = false) -> Bool {
            rx.firstMatch(in: s, options: anchoredPrefix ? [.anchored] : [], range: whole(s)) != nil
        }
        func firstGroup(_ s: String) -> String? {
            guard let m = rx.firstMatch(in: s, range: whole(s)), let r = Range(m.range(at: 1), in: s) else { return nil }
            return String(s[r])
        }
        func replace(_ s: String, with t: String, first: Bool = false) -> String {
            if first {
                guard let m = rx.firstMatch(in: s, range: whole(s)) else { return s }
                let rep = rx.replacementString(for: m, in: s, offset: 0, template: t)
                return (s as NSString).replacingCharacters(in: m.range, with: rep)
            }
            return rx.stringByReplacingMatches(in: s, range: whole(s), withTemplate: t)
        }
        /// `s.split(rx).filter(Boolean)`
        func split(_ s: String) -> [String] {
            var out: [String] = []
            var at = s.startIndex
            for m in rx.matches(in: s, range: whole(s)) {
                guard let r = Range(m.range, in: s) else { continue }
                if at < r.lowerBound { out.append(String(s[at..<r.lowerBound])) }
                at = r.upperBound
            }
            if at < s.endIndex { out.append(String(s[at...])) }
            return out.filter { !$0.isEmpty }
        }

        static let extTail = Re(#"\.([A-Za-z0-9]+)$"#)
        static let brackets = Re(#"\[[^\]]*\]|\([^)]*\)"#)
        static let leadingNumber = Re(#"^[\t\n\x{0B}\f\r\p{Zs}\x{2028}\x{2029}\x{FEFF}]*[0-9]+(?:[\t\n\x{0B}\f\r\p{Zs}\x{2028}\x{2029}\x{FEFF}]+|[\t\n\x{0B}\f\r\p{Zs}\x{2028}\x{2029}\x{FEFF}]*[-._)]+[\t\n\x{0B}\f\r\p{Zs}\x{2028}\x{2029}\x{FEFF}]*)"#)
        static let edgeSeparators = Re(#"^[ \-_.]+|[ \-_.]+$"#)
        static let nonWord = Re(#"[^\p{L}\p{N}]+"#)
        static let nonToken = Re(#"[^\p{L}\p{N}.%]+"#)
        static let edgeDots = Re(#"^\.+|\.+$"#)
        static let objPrefixI = Re(#"^obj_[0-9]+_"#, [.caseInsensitive])
        static let objPrefix = Re(#"^obj_[0-9]+_"#)
        static let camel = Re(#"([a-z])([A-Z])"#)
        static let formatTail = Re(#"[-_](?:model[-_])?files$|[-_]stls?$"#, [.caseInsensitive])
        static let underscoreBeforeCapital = Re(#"(?<=\p{L})_(?=\p{Lu})"#)
        static let siteId = Re(#"[-_ ][0-9]{5,}$"#)
        static let formatWord = Re(#"[\t\n\x{0B}\f\r\p{Zs}\x{2028}\x{2029}\x{FEFF}]+(?:stls?|3mfs?|objs?|files|models?)$"#, [.caseInsensitive])
        static let spaces = Re(#"[\t\n\x{0B}\f\r\p{Zs}\x{2028}\x{2029}\x{FEFF}]+"#)
        /// JavaScript's `\b(stls?|files)\b` with an ASCII word boundary.
        static let stlsOrFiles = Re(#"(?<![A-Za-z0-9_])(?:stls?|files)(?![A-Za-z0-9_])"#, [.caseInsensitive])
        /// What `Number()` accepts once trimmed (decimal, exponent, 0x/0o/0b, Infinity).
        static let jsNumber = Re(#"^(?:[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+|[+-]?Infinity)$"#)
        /// JavaScript's `\s` / `trim()` set (Unicode spaces and line ends).
        static let jsSpace = CharacterSet.whitespaces   // Zs and tab
            .union(CharacterSet(charactersIn: "\n\r\u{0B}\u{0C}\u{2028}\u{2029}\u{FEFF}"))   // not U+0085
    }
}
