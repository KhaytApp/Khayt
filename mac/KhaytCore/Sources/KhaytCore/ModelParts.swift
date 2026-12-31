import Foundation

/// Which file of a model a job means, where that file is, and joining loose files into one model:
/// `lib/model-parts.js`, in Swift, held to `test/fixtures/model-parts-vectors.json`.
///
/// A model can be made of files that stay where they are. Joining makes ONE NEW record; the loose records are not
/// written at all. They are out of the library because a model holds them, and back when none does. The fields are
/// described at the top of the lib file.
///
/// Two things Swift would do differently, spelled out here:
/// - Ids are compared, sorted and looked up by UTF-16 code unit (`Id`). Swift's own `==` calls "é" composed and
///   decomposed one text; JavaScript doesn't, and two records may differ in just that.
/// - A FILE NAME is the opposite: compared in its composed form, stored and answered as it came.
///
/// Whoever writes a join (`join`, `addTo`, a merge of two copies, `linkFor` with a `modelPart`) passes the `Gate`, the
/// answer of the shared device rule at that moment. Without an open one nothing is written, and the caller does NOTHING
/// of what it was about to do. Always allowed: every undo, and mending a model whose file is gone and was linked again.
public enum ModelParts {
    public typealias Record = [String: JSONValue]
    static let separator = "\u{1F}"
    public static let undoDays = 30
    static let maxHops = 8

    /// May joins be written now? The device rule's answer; only its shape is known here.
    public struct Gate: Sendable, Equatable {
        public let open: Bool
        public let why: String?
        public init(open: Bool, why: String? = nil) { self.open = open; self.why = why }
        /// Why not, or nil when it's open.
        var shut: String? { open ? nil : (why.map(hasText) == true ? why : "gate") }
    }
    static func shut(_ gate: Gate?) -> String? { gate.map(\.shut) ?? "gate" }

    /// A text compared by its code units.
    struct Id: Hashable, Comparable {
        let text: String
        init(_ text: String) { self.text = text }
        static func == (a: Id, b: Id) -> Bool { a.text.utf8.elementsEqual(b.text.utf8) }
        static func < (a: Id, b: Id) -> Bool { a.text.utf16.lexicographicallyPrecedes(b.text.utf16) }
        func hash(into h: inout Hasher) { for b in text.utf8 { h.combine(b) }; h.combine(UInt8(0xFF)) }
    }
    static func same(_ a: String, _ b: String) -> Bool { a.utf8.elementsEqual(b.utf8) }

    // MARK: - Reading JavaScript's way

    static func object(_ v: JSONValue?) -> Record? { if case .object(let o)? = v { return o }; return nil }
    static func array(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    static func hasText(_ s: String) -> Bool {
        // `trim()` also takes off the byte-order mark.
        s.unicodeScalars.contains { !CharacterSet.whitespacesAndNewlines.contains($0) && $0 != "\u{FEFF}" }
    }
    /// `str`: a text with something in it, as it came; else nil.
    static func text(_ v: JSONValue?) -> String? {
        if case .string(let s)? = v, hasText(s) { return s }
        return nil
    }
    /// `String(v)`, or nil for null and missing.
    static func said(_ v: JSONValue?) -> String? {
        switch v { case nil, .null?: return nil; default: return JSSemantics.text(v) }
    }
    static func idOf(_ r: Record?) -> String { said(r?["id"]) ?? "" }
    static func nfc(_ s: String) -> String { s.precomposedStringWithCanonicalMapping }
    static func aboveZero(_ v: JSONValue?) -> Double? {
        if case .number(let n)? = v, n.isFinite, n > 0 { return n }
        return nil
    }
    /// A moment in ms; infinity for one nobody can read, so it comes after all others. Only a full date and time with a
    /// zone can be read: JavaScript and Swift don't agree about looser forms, and local time differs per computer.
    static func time(_ v: JSONValue?) -> Double {
        guard case .string(let s)? = v else { return .infinity }
        // By hand: a regex took most of the time of reading a large book.
        let b = Array(s.utf8)
        var i = 0
        func number(_ digits: Int) -> Int? {
            guard i + digits <= b.count else { return nil }
            var n = 0
            for c in b[i..<(i + digits)] {
                guard (48...57).contains(c) else { return nil }
                n = n * 10 + Int(c - 48)
            }
            i += digits
            return n
        }
        func sign(_ c: Character) -> Bool {
            guard i < b.count, b[i] == c.asciiValue else { return false }
            i += 1
            return true
        }
        guard let y = number(4), sign("-"), let mo = number(2), sign("-"), let d = number(2), sign("T"),
              let h = number(2), sign(":"), let mi = number(2), sign(":"), let sec = number(2) else { return .infinity }
        var ms = 0
        if sign(".") {
            let from = i
            while i < b.count, (48...57).contains(b[i]) { i += 1 }
            guard (1...9).contains(i - from) else { return .infinity }
            for k in 0..<3 { ms = ms * 10 + (from + k < i ? Int(b[from + k] - 48) : 0) }
        }
        var zh = 0, zm = 0, west = false
        if !sign("Z") {
            west = sign("-")
            guard west || sign("+"), let a = number(2), sign(":"), let c = number(2) else { return .infinity }
            zh = a; zm = c
        }
        guard i == b.count else { return .infinity }
        guard (1...12).contains(mo), (1...31).contains(d), h <= 23, mi <= 59, sec <= 59, zh <= 23, zm <= 59 else { return .infinity }
        let days = LanCalendar.days(fromCivil: y, mo, d), back = LanCalendar.civil(fromDays: days)
        guard back.0 == y, back.1 == mo, back.2 == d else { return .infinity }
        let zone = (zh * 60 + zm) * (west ? -1 : 1)
        return Double(((days * 24 + h) * 60 + mi - zone) * 60_000 + sec * 1000 + ms)
    }
    static func stamp(_ at: String) -> String? {
        let ms = time(.string(at))
        return ms.isFinite ? OwedAdopt.isoString(ms) : nil
    }
    static func isLive(_ r: Record?) -> Bool { object(r?["join"]).map { text($0["undoneAt"]) == nil } ?? false }
    static func isUndone(_ r: Record?) -> Bool { object(r?["join"]).map { text($0["undoneAt"]) != nil } ?? false }

    /// cyrb53 (public domain, bryc) over UTF-16 code units, seed 0, base 36, padded to 11: as `lib/part-ids.js`.
    static func hash(_ s: String) -> String {
        var a: UInt32 = 0xDEAD_BEEF, b: UInt32 = 0x41C6_CE57
        for c in s.utf16 {
            a = (a ^ UInt32(c)) &* 2_654_435_761
            b = (b ^ UInt32(c)) &* 1_597_334_677
        }
        a = (a ^ (a >> 16)) &* 2_246_822_507
        a ^= (b ^ (b >> 13)) &* 3_266_489_909
        b = (b ^ (b >> 16)) &* 2_246_822_507
        b ^= (a ^ (a >> 13)) &* 3_266_489_909
        let n = 4_294_967_296 * UInt64(b & 2_097_151) + UInt64(a)
        return String((String(repeating: "0", count: 11) + String(n, radix: 36)).suffix(11))
    }

    // MARK: - The files of a record

    /// Where a part's file is; nil on a part means this record's own folder.
    enum At: Equatable {
        case record(String, part: String?)
        case path(String)
        /// The record, when the whole of it is meant.
        var whole: String? { if case .record(let r, nil) = self, !r.isEmpty { return r }; return nil }
        /// The record, whole or one file of it.
        var record: String? { if case .record(let r, _) = self, !r.isEmpty { return r }; return nil }
    }

    struct Part {
        let part: String
        let at: At?
        var file: Record
        /// How often the model needs it, as written; missing is 1.
        var need: JSONValue { switch file["qty"] { case nil, .null?: return .number(1); case let q?: return q } }
        /// That, when it is a whole number.
        var whole: Double? {
            if case .number(let n) = need, n.isFinite, n == n.rounded(.towardZero) { return n }
            return nil
        }
        var filename: String { ModelParts.nfc(JSSemantics.text(file["filename"])) }
        /// The content's hash: `partHash` where the file is somewhere else.
        var bytes: String { ModelParts.text(at == nil ? file["contentHash"] : file["partHash"]) ?? "" }
        var wholeRecord: String? { at?.whole }
    }

    /// Every file of a record, the primary first, each with its id and place.
    static func parts(_ rec: Record?) -> [Part] {
        guard let rec else { return [] }
        func file(_ v: JSONValue?) -> Record? {
            guard let f = object(v), text(f["filename"]) != nil || object(f["at"]) != nil else { return nil }
            return f
        }
        var files = array(rec["files"]).compactMap(file)
        func name(_ f: Record) -> String { nfc(JSSemantics.text(f["filename"])) }
        if let first = file(rec["sourceFile"]), !files.contains(where: { same(name($0), name(first)) }) { files.insert(first, at: 0) }
        let own = idOf(rec)
        return files.map { f in
            var at: At?
            if let a = object(f["at"]) {
                if let r = said(a["record"]) { at = .record(r, part: JSSemantics.truthy(a["part"]) ? JSSemantics.text(a["part"]) : nil) }
                else if let p = text(a["path"]) { at = .path(p) }
            }
            let id: String
            if let kept = text(f["partId"]) { id = kept }
            else if let r = at?.whole { id = r }
            else if case .path(let p)? = at { id = "FP-" + hash(own + separator + nfc(p)) }
            else { id = "FP-" + hash(own + separator + name(f)) }
            return Part(part: id, at: at, file: f)
        }
    }

    /// The one with this id; nil when there is none, or when different files share it. `twice`: more than one has it.
    static func pick(_ all: [Part], _ id: String) -> (part: Part?, twice: Bool) {
        let hits = all.filter { same($0.part, id) }
        guard let first = hits.first else { return (nil, false) }
        func equal(_ p: Part) -> Bool {
            switch (p.at, first.at) {
            case (nil, nil): return same(p.filename, first.filename)
            case (.path(let a)?, .path(let b)?): return same(a, b)
            case (.record(let a, let x)?, .record(let b, let y)?): return same(a, b) && (x == nil) == (y == nil) && same(x ?? "", y ?? "")
            default: return false
            }
        }
        return (hits.allSatisfy(equal) ? first : nil, hits.count > 1)
    }

    /// The ids of the models these deletions name.
    static func tombs(_ all: [JSONValue]) -> Set<Id> {
        Set(all.compactMap { t in
            guard let t = object(t), t["collection"] == .string("printFiles") else { return nil }
            return Id(JSSemantics.text(t["id"]))
        })
    }

    // MARK: - The book, read once

    struct Holder { let model: String; let part: String; let file: String?; let joined: Bool; let undone: Bool; let at: Double }

    /// The book by id, and who holds what: made once for many questions (18,000 records).
    public struct Index: Sendable {
        let order: [Id]
        let byId: [Id: Record]
        let holders: [Id: [Holder]]
        /// A gone id, and the one record it stands for now; "" when there are several.
        let moved: [Id: String]
        let gone: Set<Id>

        public init(book: Record) {
            var order: [Id] = [], byId: [Id: Record] = [:], holders: [Id: [Holder]] = [:], holderOrder: [Id] = []
            for case .object(let r) in ModelParts.array(book["printFiles"]) {
                let id = Id(ModelParts.idOf(r))
                if id.text.isEmpty { continue }
                if byId.updateValue(r, forKey: id) == nil { order.append(id) }
            }
            for id in order {
                guard let r = byId[id] else { continue }
                guard ([r["sourceFile"] ?? .null] + ModelParts.array(r["files"])).contains(where: { ModelParts.object(ModelParts.object($0)?["at"]) != nil }) else { continue }
                let join = ModelParts.object(r["join"])
                let live = ModelParts.isLive(r), undone = ModelParts.isUndone(r)
                let since = join == nil ? .infinity : ModelParts.time(join?["at"])
                for p in ModelParts.parts(r) {
                    guard case .record(let to, let file)? = p.at, !to.isEmpty, !ModelParts.same(to, id.text) else { continue }
                    if holders[Id(to)] == nil { holderOrder.append(Id(to)) }
                    holders[Id(to), default: []].append(Holder(model: id.text, part: p.part, file: file, joined: live, undone: undone, at: since))
                }
            }
            // Joined twice, on two computers that didn't know of each other: the older model leads, everywhere the same.
            for (key, rows) in holders where rows.count > 1 {
                holders[key] = rows.enumerated().sorted { a, b in
                    if a.element.at != b.element.at { return a.element.at < b.element.at }
                    let x = Id(a.element.model), y = Id(b.element.model)
                    return x == y ? a.offset < b.offset : x < y
                }.map(\.element)
            }
            var moved: [Id: String] = [:]
            func put(_ key: String, _ to: String) {
                let k = Id(key)
                guard byId[k] == nil else { return }
                if let was = moved[k], !ModelParts.same(was, to) { moved[k] = "" } else { moved[k] = to }
            }
            for key in holderOrder where byId[key] != nil { for h in holders[key] ?? [] where h.file == nil { put(h.part, key.text) } }
            for id in order { for w in ModelParts.array(ModelParts.object(byId[id]?["join"])?["was"]) { put(JSSemantics.text(w), id.text) } }
            self.order = order; self.byId = byId; self.holders = holders; self.moved = moved
            gone = ModelParts.tombs(ModelParts.array(book["tombstones"]))
        }

        subscript(_ id: String) -> Record? { byId[Id(id)] }
        var records: [Record] { order.compactMap { byId[$0] } }
        func movedTo(_ id: String) -> String? { moved[Id(id)].flatMap { $0.isEmpty ? nil : $0 } }
        /// The live model a whole record is a part of. A model itself is never swallowed by another.
        func heldBy(_ id: String) -> Holder? {
            if ModelParts.isLive(self[id]) { return nil }
            return holders[Id(id)]?.first { $0.joined && $0.file == nil }
        }
    }

    /// Is this record out of the library: a part of a model now, or a model that was undone?
    public static func hidden(_ ix: Index, _ id: String) -> Bool {
        guard let r = ix[id] else { return false }
        return isUndone(r) || ix.heldBy(id) != nil
    }

    // MARK: - Where a file is

    public enum Place: Sendable, Equatable {
        case own(record: String, filename: String)
        /// The record's own path, found on this computer as ever (located-here and all).
        case linked(record: String)
        case path(String)
        case gone(why: String, record: String?)

        public var isGone: Bool { if case .gone = self { return true }; return false }
        var json: JSONValue {
            switch self {
            case .own(let r, let f): return .object(["kind": .string("own"), "record": .string(r), "filename": .string(f)])
            case .linked(let r): return .object(["kind": .string("linked"), "record": .string(r)])
            case .path(let p): return .object(["kind": .string("path"), "path": .string(p)])
            case .gone(let why, let r):
                var o: Record = ["kind": .string("gone"), "why": .string(why)]
                if let r { o["record"] = .string(r) }
                return .object(o)
            }
        }
    }

    /// Where one part's file is. No part: the record's only file.
    public static func placeOf(_ ix: Index, model: String, part: String?) -> Place {
        var seen = Set<Id>(), id = model, want = part
        for _ in 0...maxHops {
            guard let rec = ix[id] else { return .gone(why: "record", record: id) }
            guard seen.insert(Id(id + separator + (want ?? "null"))).inserted else { return .gone(why: "loop", record: nil) }
            let all = parts(rec), outside = text(rec["externalPath"]) != nil
            var p: Part?
            if let want {
                let found = pick(all, want)
                if found.part == nil, found.twice { return .gone(why: "twice", record: id) }
                p = found.part
            } else {
                if all.count > 1 { return .gone(why: "several", record: id) }
                p = all.first
            }
            guard let p else { return want == nil && outside ? .linked(record: id) : .gone(why: "file", record: id) }
            switch p.at {
            case nil: return outside ? .linked(record: id) : .own(record: id, filename: JSSemantics.text(p.file["filename"]))
            case .path(let path)?: return .path(path)
            case .record(let r, let file)?: id = r; want = file
            }
        }
        return .gone(why: "loop", record: nil)
    }

    // MARK: - What a job means

    /// One file of a model, by the model's id and the part's.
    public struct PartOf: Sendable, Equatable {
        public let model: String, part: String
        public init(model: String, part: String) { self.model = model; self.part = part }
        var json: JSONValue { .object(["model": .string(model), "part": .string(part)]) }
    }

    /// The model fields of a job's or product's part. `printFileId` always counts first.
    public struct Link: Sendable, Equatable {
        public var printFileId: String?
        public var modelPart: PartOf?
        public init(printFileId: String? = nil, modelPart: PartOf? = nil) { self.printFileId = printFileId; self.modelPart = modelPart }
        public init(_ part: Record) {
            printFileId = ModelParts.said(part["printFileId"]).flatMap { $0.isEmpty ? nil : $0 }
            if let m = ModelParts.object(part["modelPart"]), let model = ModelParts.said(m["model"]), let p = ModelParts.text(m["part"]) {
                modelPart = PartOf(model: model, part: p)
            }
        }
    }

    public enum Meaning: Sendable, Equatable {
        case none
        /// One file with a record of its own; `partOf` says which model it is a part of now.
        case file(model: String, place: Place, partOf: PartOf?)
        /// One file of a model that has no record of its own.
        case part(PartOf, Place)
        /// The whole of a model. Which file to open is asked, or said: never quietly the first.
        case model(String, files: Int)
        case modelGone(String, part: String?)
        case partGone(PartOf)

        var json: JSONValue {
            switch self {
            case .none: return .object(["state": .string("none")])
            case .file(let m, let place, let of):
                var o: Record = ["state": .string("file"), "model": .string(m), "place": place.json]
                if let of { o["partOf"] = of.json }
                return .object(o)
            case .part(let p, let place): return .object(["state": .string("part"), "model": .string(p.model), "part": .string(p.part), "place": place.json])
            case .model(let m, let n): return .object(["state": .string("model"), "model": .string(m), "files": .number(Double(n))])
            case .modelGone(let m, let p):
                var o: Record = ["state": .string("model-gone"), "model": .string(m)]
                if let p { o["part"] = .string(p) }
                return .object(o)
            case .partGone(let p): return .object(["state": .string("part-gone"), "model": .string(p.model), "part": .string(p.part)])
            }
        }
    }

    /// What a job's or product's part means. A record that is gone while exactly one file is a model's part under its
    /// id (linked again, or one copy of two kept) means that part: no job is written for it.
    public static func resolve(_ ix: Index, _ link: Link) -> Meaning {
        if let id = link.printFileId, !id.isEmpty {
            guard let rec = ix[id] ?? ix.movedTo(id).flatMap({ ix[$0] }) else { return .modelGone(id, part: nil) }
            let all = parts(rec), own = idOf(rec)
            if all.count > 1 || object(rec["join"]) != nil || all.contains(where: { $0.need != .number(1) }) { return .model(own, files: all.count) }
            return .file(model: own, place: placeOf(ix, model: own, part: nil),
                         partOf: ix.heldBy(own).map { PartOf(model: $0.model, part: $0.part) })
        }
        guard let m = link.modelPart else { return .none }
        guard ix[m.model] != nil else { return .modelGone(m.model, part: m.part) }
        let place = placeOf(ix, model: m.model, part: m.part)
        return place.isGone ? .partGone(m) : .part(m, place)
    }

    public enum Choice: Sendable, Equatable {
        /// What the job's part is given; a nil field is taken away.
        case write(Link)
        case gone
        /// Only `modelPart` could say it, and another device doesn't know that field yet.
        case closed
    }

    /// The fields for this choice. No part: the whole model.
    public static func linkFor(_ ix: Index, model: String, part: String?, gate: Gate?) -> Choice {
        guard let rec = ix[model] else { return .gone }
        let own = idOf(rec)
        guard let part else { return .write(Link(printFileId: own)) }
        if case .file = resolve(ix, Link(printFileId: own)) { return .write(Link(printFileId: own)) }
        guard let p = pick(parts(rec), part).part else { return .gone }
        // The file's own record: an older app opens and prices exactly this file with it.
        if let r = p.wholeRecord, ix[r] != nil { return .write(Link(printFileId: r)) }
        guard let gate, gate.open else { return .closed }
        return .write(Link(modelPart: PartOf(model: own, part: p.part)))
    }

    /// What learned times and print history are kept under: the file's own record, or model and part.
    public static func historyKey(_ link: Link) -> String? {
        if let id = link.printFileId, !id.isEmpty { return id }
        return link.modelPart.map { $0.model + "#" + $0.part }
    }

    /// Every key this link's times may be under, its own first: also the ids the same file had before it was linked again.
    public static func historyKeys(_ ix: Index, _ link: Link) -> [String] {
        guard let own = historyKey(link) else { return [] }
        guard let id = link.printFileId, !id.isEmpty else { return [own] }
        var out = Set<Id>()
        if let now = ix[own] != nil ? own : ix.movedTo(own) {
            out.insert(Id(now))
            for h in ix.holders[Id(now)] ?? [] where h.file == nil && ix[h.part] == nil { out.insert(Id(h.part)) }
            for w in array(object(ix[now]?["join"])?["was"]) { out.insert(Id(JSSemantics.text(w))) }
        }
        out.remove(Id(own))
        return [own] + out.sorted().map(\.text)
    }

    // MARK: - Figures: money

    typealias Figures = (grams: Double?, mins: Double?)

    /// A single-file record's own figures; nil where nobody knows, or where they are from older bytes.
    static func figures(of rec: Record) -> Figures {
        if text(rec["figuresStaleFor"]) != nil || parts(rec).count > 1 { return (nil, nil) }
        let parsed = object(rec["parsed"]) ?? [:]
        let colours = array(rec["colors"]).reduce(0.0) { $0 + (aboveZero(object($1)?["grams"]) ?? 0) }
        return (aboveZero(parsed["filamentGrams"]) ?? (colours > 0 && colours.isFinite ? colours : nil), aboveZero(parsed["printTimeMins"]))
    }
    /// One part's. A file with a record of its own has them THERE, the same with and without the model.
    static func figures(_ ix: Index, _ rec: Record, _ p: Part, only: Bool) -> Figures {
        if let id = p.wholeRecord {
            guard let r = ix[id], !same(idOf(r), idOf(rec)) else { return (nil, nil) }
            return figures(of: r)
        }
        if let of = text(p.file["figuresFor"]), !p.bytes.isEmpty, !same(of, p.bytes) { return (nil, nil) }
        let own: Figures = (aboveZero(p.file["filamentGrams"]), aboveZero(p.file["printTimeMins"]))
        return only && own.grams == nil && own.mins == nil && p.at == nil ? figures(of: rec) : own
    }

    public struct Totals: Sendable, Equatable {
        public var files = 0
        public var pieces: Double? = 0, grams: Double? = 0, mins: Double? = 0
        /// The parts nobody knows the weight or the time of.
        public var noGrams: [String] = [], noMins: [String] = []
        var json: JSONValue {
            func n(_ v: Double?) -> JSONValue { v.map(JSONValue.number) ?? .null }
            return .object(["files": .number(Double(files)), "pieces": n(pieces), "grams": n(grams), "mins": n(mins),
                            "noGrams": .array(noGrams.map(JSONValue.string)), "noMins": .array(noMins.map(JSONValue.string))])
        }
    }

    /// What the whole model weighs and takes, each file times how often it's needed. One file nobody measured, or a
    /// quantity that isn't a whole number from 1: NOT KNOWN. Never a sum of the rest: that would be a low price.
    public static func totals(_ ix: Index, _ model: String) -> Totals? {
        guard let rec = ix[model] else { return nil }
        let all = parts(rec)
        var out = Totals()
        out.files = all.count
        for p in all {
            let q = p.whole.flatMap { $0 >= 1 && pick(all, p.part).part != nil ? $0 : nil }
            let f = figures(ix, rec, p, only: all.count == 1)
            out.pieces = q.flatMap { q in out.pieces.map { $0 + q } }
            if let q, let g = f.grams { out.grams? += g * q } else { out.noGrams.append(p.part) }
            if let q, let m = f.mins { out.mins? += m * q } else { out.noMins.append(p.part) }
        }
        if !out.noGrams.isEmpty || all.isEmpty { out.grams = nil }
        if !out.noMins.isEmpty || all.isEmpty { out.mins = nil }
        return out
    }

    /// `away` is everything between: its drive isn't connected, it's linked on another computer, it's only online, its
    /// folder is still being read.
    public enum Here: Sendable { case here, away, missing }
    public struct Presence: Sendable, Equatable {
        public var here: [String] = [], away: [String] = [], missing: [String] = []
        public var all: Bool { away.isEmpty && missing.isEmpty && !here.isEmpty }
    }
    /// Is the model on this computer?
    public static func presence(_ ix: Index, _ model: String, here: (Place) -> Here) -> Presence? {
        guard let rec = ix[model] else { return nil }
        var out = Presence()
        for p in parts(rec) {
            let place = placeOf(ix, model: idOf(rec), part: p.part)
            switch place.isGone ? .missing : here(place) {
            case .here: out.here.append(p.part)
            case .away: out.away.append(p.part)
            case .missing: out.missing.append(p.part)
            }
        }
        return out
    }

    // MARK: - Before anything is deleted

    /// A record, or one named file of it.
    public struct Wanted: Sendable, Equatable {
        public let record: String, part: String?
        public init(_ record: String, part: String? = nil) { self.record = record; self.part = part }
    }
    public struct Removable: Sendable, Equatable {
        public struct Blocked: Sendable, Equatable {
            public let item: Wanted
            public let models: [String]
            /// The files this model owns itself: they would go with it.
            public let strays: [Stray]
        }
        public var free: [Wanted] = [], blocked: [Blocked] = []
    }

    /// May these be deleted, purged, emptied from the archive or put in the online trash? `blocked` says which models
    /// still need it. A model deleted together with its parts holds nothing back, and neither does an undone one. A
    /// model that owns a file itself is blocked by itself: that file would go with it.
    /// To be asked before the FIRST file goes, here or online.
    public static func removable(_ ix: Index, _ wanted: [Wanted]) -> Removable {
        let going = Set(wanted.filter { $0.part == nil }.map { Id($0.record) }), own = strays(ix)
        var out = Removable()
        for w in wanted {
            var models: [String] = []
            for h in ix.holders[Id(w.record)] ?? [] where !h.undone && !going.contains(Id(h.model)) {
                if let part = w.part, let file = h.file, !same(part, file) { continue }
                if !models.contains(where: { same($0, h.model) }) { models.append(h.model) }
            }
            let left = w.part == nil ? own.filter { same($0.model, w.record) } : []
            if !left.isEmpty, !models.contains(where: { same($0, w.record) }) { models.append(w.record) }
            if models.isEmpty { out.free.append(w) } else { out.blocked.append(.init(item: w, models: models, strays: left)) }
        }
        return out
    }

    // MARK: - Lists of files

    public struct Owned: Sendable, Equatable {
        public let record: String, part: String, contentHash: String, shownIn: String
    }
    /// The bytes of a record of one file, by the hash it was given; "" when nobody worked it out.
    static func hashOf(_ r: Record) -> String {
        let all = parts(r)
        if all.count > 1 { return "" }
        if let b = all.first?.bytes, !b.isEmpty { return b }
        return text(r["contentHash"]) ?? ""
    }
    /// The last piece of a path, with either slash.
    static func lastPiece(_ path: JSONValue?) -> String {
        guard JSSemantics.truthy(path) else { return "" }
        return JSSemantics.text(path).split(omittingEmptySubsequences: false) { $0 == "/" || $0 == "\\" }.last.map(String.init) ?? ""
    }
    static func nameOf(_ r: Record) -> String {
        let f = parts(r).first?.file["filename"]
        return nfc(JSSemantics.truthy(f) ? JSSemantics.text(f) : lastPiece(r["externalPath"]))
    }

    /// Every file once, with the record that owns it and the model that shows it: for duplicates and Library Health.
    public static func filesOf(_ ix: Index) -> [Owned] {
        ix.records.flatMap { rec -> [Owned] in
            let own = idOf(rec), shown = ix.heldBy(own)?.model ?? own
            return parts(rec).compactMap { p in
                if case .record? = p.at { return nil }
                return Owned(record: own, part: p.part, contentHash: p.bytes.isEmpty ? hashOf(rec) : p.bytes, shownIn: shown)
            }
        }
    }

    /// Every linked path the library knows, for the scan of a linked folder: also of records that are a part now.
    public static func knownPaths(_ ix: Index) -> [String] {
        var seen = Set<Id>(), out: [String] = []
        func add(_ p: String) { if seen.insert(Id(p)).inserted { out.append(p) } }
        for rec in ix.records {
            if let p = text(rec["externalPath"]) { add(p) }
            for p in parts(rec) { if case .path(let path)? = p.at { add(path) } }
        }
        return out
    }

    public struct Found: Sendable, Equatable {
        public let model: String, part: String
        /// Exactly one loose record has the same bytes, and no other gone file had them too.
        public let sure: Bool
        public let choices: [String]
        /// The one to show ticked; nil for a name alone, as the bytes may differ.
        public let proposed: String?
    }

    /// Files a joined or undone model owns itself: put there by an app that doesn't know this rule. Each is given a record
    /// of its own, in the entry's place, first: `undo` and `removable` refuse the model until then.
    public struct Stray: Sendable, Equatable {
        public let model: String, part: String
        public let filename: String?, path: String?
    }
    public static func strays(_ ix: Index) -> [Stray] {
        ix.records.filter { object($0["join"]) != nil }.flatMap { r in
            parts(r).compactMap { p -> Stray? in
                switch p.at {
                case .record?: return nil
                case .path(let path)?: return Stray(model: idOf(r), part: p.part, filename: nil, path: path)
                case nil: return Stray(model: idOf(r), part: p.part, filename: JSSemantics.text(p.file["filename"]), path: nil)
                }
            }
        }
    }

    /// Parts whose record is gone while the library has the file again under a new id (a folder unlinked and linked
    /// again), of joined and of undone models. OFFERED, never taken by itself: once for the whole folder.
    public static func foundAgain(_ ix: Index) -> [Found] {
        var byHash: [Id: [Record]] = [:], byName: [Id: [Record]] = [:], out: [Found] = []
        for id in ix.order.sorted() {
            guard let r = ix.byId[id], object(r["join"]) == nil, parts(r).count <= 1, !hidden(ix, id.text) else { continue }
            let h = hashOf(r), n = nameOf(r)
            if !h.isEmpty { byHash[Id(h), default: []].append(r) }
            if !n.isEmpty { byName[Id(n), default: []].append(r) }
        }
        let made = ix.records.filter { object($0["join"]) != nil }
        var wanted: [Id: Set<Id>] = [:]
        for m in made { for p in parts(m) where !p.bytes.isEmpty {
            if let gone = p.wholeRecord, ix[gone] == nil { wanted[Id(p.bytes), default: []].insert(Id(gone)) }
        } }
        for m in made {
            var taken = Set<Id>()
            for p in parts(m) {
                guard let gone = p.wholeRecord, ix[gone] == nil else { continue }
                let alike = p.bytes.isEmpty ? [] : byHash[Id(p.bytes)] ?? []
                let choices = (alike.isEmpty ? byName[Id(p.filename)] ?? [] : alike).map(idOf)
                if choices.isEmpty { continue }
                let left = alike.filter { !taken.contains(Id(idOf($0))) }
                let first = left.first { same(nameOf($0), p.filename) } ?? left.first
                if let first { taken.insert(Id(idOf(first))) }
                out.append(Found(model: idOf(m), part: p.part, sure: alike.count == 1 && wanted[Id(p.bytes)]?.count == 1, choices: choices, proposed: first.map(idOf)))
            }
        }
        return out
    }

    // MARK: - One record takes another's place

    /// How one model held the file before, for the undo of a merge.
    public struct Back: Sendable, Equatable {
        public let model: String, part: String, record: String
        public let file: Record
        public let index: Int
        /// The part it was added to, when the model already held the kept file.
        public let into: String?

        public init(model: String, part: String, record: String, file: Record, index: Int, into: String?) {
            self.model = model; self.part = part; self.record = record; self.file = file; self.index = index; self.into = into
        }
        public init?(_ v: JSONValue) {
            guard let o = ModelParts.object(v), let model = ModelParts.said(o["model"]), let part = ModelParts.said(o["part"]),
                  let record = ModelParts.said(o["record"]), let file = ModelParts.object(o["file"]),
                  case .number(let i)? = o["index"], i >= 0 else { return nil }
            self.init(model: model, part: part, record: record, file: file, index: Int(saturating: i), into: ModelParts.said(o["into"]))
        }
        /// As it is kept with the merge's own undo.
        public var json: JSONValue {
            .object(["model": .string(model), "part": .string(part), "record": .string(record), "file": .object(file),
                     "index": .number(Double(index)), "into": into.map(JSONValue.string) ?? .null])
        }
    }
    /// Records to write in one save. `closed` or `badTarget` says why nothing is.
    public struct Change: Sendable, Equatable {
        public var write: [Record] = []
        public var back: [Back] = []
        public var closed: String?
        /// `to` can't be a part: not in the book, a joined model, or several files. Don't merge then either.
        public var badTarget = false
    }

    /// The model with these files, the first one leading.
    static func with(_ files: [Record], in rec: Record) -> Record {
        var out = rec
        out["files"] = .array(files.map(JSONValue.object))
        out["sourceFile"] = files.first.map(JSONValue.object) ?? .null
        return out
    }

    /// `to` takes the place of `from` in the models that hold it: the duplicates' merge, or a file found again. The part
    /// keeps its id, so its jobs and times stay its own. A model that already holds `to` needs it that much more often.
    /// While `from` is in the book this is a merge and asks for the gate; closed means do not merge at all. Once `from` is
    /// gone it mends a model that is there already, and is always allowed. One record in its own place is nothing to do.
    public static func repointed(_ ix: Index, from: String, to: String, gate: Gate?) -> Change {
        var out = Change(), models: [String] = []
        for h in ix.holders[Id(from)] ?? [] where h.file == nil && !models.contains(where: { same($0, h.model) }) { models.append(h.model) }
        if models.isEmpty || same(from, to) { return out }
        guard let target = ix[to], object(target["join"]) == nil, parts(target).count <= 1 else { out.badTarget = true; return out }
        if ix[from] != nil, let why = shut(gate) { out.closed = why; return out }
        for id in models {
            guard let rec = ix[id] else { continue }
            var rows = parts(rec)
            guard let i = rows.firstIndex(where: { $0.wholeRecord.map { same($0, from) } == true }) else { continue }
            let moved = rows[i], have = rows.firstIndex { $0.wholeRecord.map { same($0, to) } == true }
            let into = have.map { rows[$0].part }
            if let have {
                // A quantity nobody can add up: left as it is, and said by `totals`.
                guard let a = rows[have].whole, let b = moved.whole else { continue }
                rows[have].file["qty"] = .number(a + b)
                rows.remove(at: i)
            } else {
                rows[i].file["partId"] = .string(moved.part)
                rows[i].file["at"] = .object(["record": .string(to)])
            }
            out.write.append(with(rows.map(\.file), in: rec))
            out.back.append(Back(model: id, part: moved.part, record: from, file: moved.file, index: i, into: into))
        }
        return out
    }

    /// A merge undone: each model holds the file it held, with everything else as it is now.
    public static func repointBack(_ ix: Index, _ back: [Back]) -> [Record] {
        var now: [Id: Record] = [:], order: [Id] = []
        for b in back {
            let key = Id(b.model)
            guard let rec = now[key] ?? ix.byId[key] else { continue }
            let rows = parts(rec), wanted = b.into ?? b.part
            guard pick(rows, wanted).part != nil, let i = rows.firstIndex(where: { same($0.part, wanted) }) else { continue }
            var files = rows.map(\.file)
            if b.into != nil {
                let was = Part(part: b.part, at: nil, file: b.file).whole
                // Changed by a person since: that stands.
                guard let a = rows[i].whole, let was, a - was >= 1, pick(rows, b.part).part == nil else { continue }
                files[i]["qty"] = .number(a - was)
                files.insert(b.file, at: min(b.index, files.count))
            } else {
                files[i]["partId"] = .string(b.part)
                files[i]["at"] = .object(["record": .string(b.record)])
            }
            if now[key] == nil { order.append(key) }
            now[key] = with(files, in: rec)
        }
        return order.compactMap { now[$0] }
    }

    // MARK: - Joining

    static func stem(_ name: String) -> String { name.replacing(/\.[A-Za-z0-9]{1,8}$/, with: "") }

    /// Why this record can't become a part, or nil: one file, in the library, not a model that was joined.
    public static func notJoinable(_ ix: Index, _ id: String) -> String? {
        guard let r = ix[id] else { return "gone" }
        if object(r["join"]) != nil { return "model" }
        if text(r["archivedAt"]) != nil { return "archived" }
        if hidden(ix, id) { return "taken" }
        let n = parts(r).count
        return n > 1 ? "several" : n == 0 && text(r["externalPath"]) == nil ? "no-file" : nil
    }

    /// The next free id for a made record: a deleted one stays deleted on every computer.
    static func nextId(_ base: String, _ gone: (Id) -> Bool) -> String {
        var id = base, n = 2
        while gone(Id(id)) { id = "\(base)-\(n)"; n += 1 }
        return id
    }

    /// A record's entry in a model that takes it.
    static func entry(for r: Record, part: String, was: Record?) -> Record {
        let own = idOf(r), f = parts(r).first?.file ?? [:]
        let name = JSSemantics.truthy(f["filename"]) ? JSSemantics.text(f["filename"]) : lastPiece(r["externalPath"])
        let plain = JSSemantics.truthy(f["filename"]) ? stem(JSSemantics.text(f["filename"])) : ""
        var out: Record = ["partId": .string(part), "at": .object(["record": .string(own)]), "filename": .string(name.isEmpty ? own : name),
                           "name": .string(text(was?["name"]) ?? text(r["name"]) ?? plain)]
        let bytes = hashOf(r)
        if !bytes.isEmpty { out["partHash"] = .string(bytes) }
        if let q = was?["qty"], q != .null { out["qty"] = q }
        return out
    }

    public struct Group: Sendable, Equatable {
        public var name: String?
        /// The person typed that name now: it comes before the one an undone model had.
        public var named: Bool
        public var group: String?
        public var ids: [String]
        public init(name: String?, named: Bool = false, group: String? = nil, ids: [String]) {
            self.name = name; self.named = named; self.group = group; self.ids = ids
        }
    }
    public struct Joined: Sendable, Equatable {
        public struct Left: Sendable, Equatable { public let name: String; public let ids: [String]; public let why: String }
        public var write: [Record] = []
        public var left: [Left] = []
        public var closed: String?
    }

    /// The whole tidy-up, worked out and nothing changed. All of `write` goes into the book in ONE save, or none of it,
    /// worked out again against the book as it is then: whatever another computer took meanwhile is left alone and named.
    /// The same files make the same model on every computer. A group undone before is that model again.
    public static func join(_ ix: Index, _ groups: [Group], run: String, at: String, gate: Gate?) -> Joined {
        var out = Joined()
        if let why = shut(gate) { out.closed = why; return out }
        guard let when = stamp(at) else { out.closed = "date"; return out }
        func setOf(_ ids: [String]) -> String { ids.map(Id.init).sorted().map(\.text).joined(separator: separator) }
        // An undone model by the files it holds: also one whose file was linked again since, and has a new record.
        var before: [Id: Id] = [:]
        for r in ix.records where isUndone(r) {
            let key = Id(setOf(parts(r).compactMap(\.wholeRecord))), id = Id(idOf(r))
            before[key] = before[key].map { min($0, id) } ?? id
        }
        var used = Set<Id>()
        for g in groups {
            var seen = Set<Id>(), ok: [String] = []
            for id in g.ids where seen.insert(Id(id)).inserted {
                if let why = used.contains(Id(id)) ? "taken" : notJoinable(ix, id) { out.left.append(.init(name: g.name ?? "", ids: [id], why: why)) }
                else { ok.append(id) }
            }
            if ok.count < 2 {
                if !ok.isEmpty { out.left.append(.init(name: g.name ?? "", ids: ok, why: "alone")) }
                continue
            }
            let mine = Set(ok.map(Id.init)), key = setOf(ok), recs = ok.compactMap { ix[$0] }
            used.formUnion(mine)
            let id = before[Id(key)]?.text ?? nextId("PM-" + hash(key)) { ix.gone.contains($0) || isLive(ix.byId[$0]) }
            let old = ix[id], was = parts(old)
            var files: [Record] = recs.map { r in
                let own = idOf(r), w = was.first { $0.wholeRecord.map { same($0, own) } == true }
                // The id it had in this model, unless another of these files has that id for its own.
                return entry(for: r, part: w.flatMap { !same($0.part, own) && mine.contains(Id($0.part)) ? nil : $0.part } ?? own, was: w?.file)
            }
            // What an older app put in its own folder is still there (`strays`).
            files += was.filter { $0.at?.record == nil }.map(\.file)
            var model: Record
            let typed = text(g.name.map(JSONValue.string))
            if let old {
                model = old
                if g.named, let typed { model["name"] = .string(typed) }
            } else {
                model = ["id": .string(id), "createdAt": .string(when), "name": typed.map(JSONValue.string) ?? files[0]["name"] ?? .null]
                if let group = text(g.group.map(JSONValue.string)) { model["group"] = .string(group) }
                let tags = unique(recs.flatMap { array($0["tags"]) })
                if !tags.isEmpty { model["tags"] = .array(tags) }
            }
            var join: Record = ["run": .string(run), "at": .string(when)]
            if case .array(let ids)? = object(old?["join"])?["was"] { join["was"] = .array(ids) }
            model["join"] = .object(join)
            out.write.append(with(files, in: model))
        }
        return out
    }

    /// Records to write in one save, or why not.
    public enum Outcome: Sendable, Equatable {
        case write([Record]), refused(String)
        /// These models own files themselves: each needs a record of its own first.
        case strays([Stray])
    }

    /// Deletions arrive that this computer didn't know when it joined the same files: such a model gets the next id
    /// instead of vanishing. Written BEFORE the deletions are applied. Its old id is kept in `join.was`, so a job made
    /// for it still finds it. One joined before it was deleted stays deleted, by the two computers' clocks: there is
    /// nothing else to go by. A deletion whose time can't be read deletes no model.
    public static func reidentified(_ ix: Index, incoming: [JSONValue]) -> [Record] {
        var all = ix.gone.union(tombs(incoming)), out: [Record] = []
        // Asked twice before the deletions were applied: it has its new one already.
        let renamed = Set(ix.records.flatMap { array(object($0["join"])?["was"]).map { Id(JSSemantics.text($0)) } })
        for case .object(let t) in incoming where t["collection"] == .string("printFiles") {
            guard let r = ix[JSSemantics.text(t["id"])], isLive(r), var join = object(r["join"]) else { continue }
            let own = idOf(r), deleted = time(t["deletedAt"]), joined = time(join["at"])
            if renamed.contains(Id(own)) { continue }
            if deleted.isFinite, !(joined.isFinite && joined > deleted) { continue }
            let id = nextId(withoutNumber(own)) { all.contains($0) || ix.byId[$0] != nil }
            all.insert(Id(id))
            join["was"] = .array(array(join["was"]) + [.string(own)])
            var model = r
            model["id"] = .string(id)
            model["join"] = .object(join)
            out.append(model)
        }
        return out
    }
    /// The id without the "-2" that `nextId` gave it.
    static func withoutNumber(_ id: String) -> String {
        let digits = id.utf8.reversed().prefix { (48...57).contains($0) }.count
        let head = id.dropLast(digits)
        return digits > 0 && head.last == "-" ? String(head.dropLast()) : id
    }

    /// "Add a file" to a joined model: the file gets a record of its own first, as any new one, and the model holds it.
    /// Refused: `gone`, `not-joined` (a record of several files keeps its own way), `closed`, or why it can't be a part.
    public static func addTo(_ ix: Index, model: String, record: String, gate: Gate?) -> Outcome {
        guard let m = ix[model] else { return .refused("gone") }
        guard isLive(m) else { return .refused("not-joined") }
        if shut(gate) != nil { return .refused("closed") }
        if let why = notJoinable(ix, record) { return .refused(why) }
        guard let r = ix[record] else { return .refused("gone") }
        let all = parts(m), used = Set(all.map { Id($0.part) })
        return .write([with(all.map(\.file) + [entry(for: r, part: nextId(idOf(r)) { used.contains($0) }, was: nil)], in: m)])
    }

    /// Undo a whole run (30 days), or one model of it at any time. Refused: `nothing`, `date`, `too_late`,
    /// or the files these models own themselves.
    /// Only the models change (marked, not deleted); every loose record is back as it is NOW. No job or product is written.
    public static func undo(_ ix: Index, run: String?, model: String?, at: String) -> Outcome {
        let those = ix.records.filter { r in
            guard isLive(r) else { return false }
            if let model { return same(idOf(r), model) }
            return run.map { same(JSSemantics.text(object(r["join"])?["run"]), $0) } ?? false
        }
        if those.isEmpty { return .refused("nothing") }
        guard let when = stamp(at) else { return .refused("date") }
        let models = Set(those.map { Id(idOf($0)) }), own = strays(ix).filter { models.contains(Id($0.model)) }
        if !own.isEmpty { return .strays(own) }
        if model == nil {
            guard let run, let until = undoUntil(ix, run: run), time(.string(at)) <= time(.string(until)) else { return .refused("too_late") }
        }
        return .write(those.map { r in
            var out = r, join = object(r["join"]) ?? [:]
            join["undoneAt"] = .string(when)
            out["join"] = .object(join)
            return out
        })
    }

    /// Each tag once, in its order; texts by code unit.
    static func unique(_ all: [JSONValue]) -> [JSONValue] {
        var texts = Set<Id>(), out: [JSONValue] = []
        for v in all {
            if case .string(let s) = v { if texts.insert(Id(s)).inserted { out.append(v) } }
            else if !out.contains(v) { out.append(v) }
        }
        return out
    }

    /// Until when the whole run may be undone, or nil: nothing of it is left to undo.
    public static func undoUntil(_ ix: Index, run: String) -> String? {
        let at = ix.records.filter { isLive($0) && same(JSSemantics.text(object($0["join"])?["run"]), run) }
            .map { time(object($0["join"])?["at"]) }.filter(\.isFinite)
        return at.max().map { OwedAdopt.isoString($0 + Double(undoDays) * 86_400_000) }
    }

    // MARK: - The review list after a restart

    /// What a person chose for one group, kept on this computer.
    public struct Choices: Sendable, Equatable, Codable {
        public var together: Bool
        public var name: String?
        public var out: [String]
        public var seen: [String]
        public init(together: Bool, name: String? = nil, out: [String] = [], seen: [String]) {
            self.together = together; self.name = name; self.out = out; self.seen = seen
        }
    }
    public struct Reviewed: Sendable, Equatable {
        public let out: [String]
        /// A file turned up since: not decided by the old answer, and in only if the person says so.
        public let changed: Bool
        public let chosen: Bool
        public let together: Bool?
        public let name: String?
    }
    public static func reviewed(ids: [String], name: String?, saved: Choices?) -> Reviewed {
        guard let saved else { return Reviewed(out: [], changed: false, chosen: false, together: nil, name: name) }
        let seen = Set(saved.seen.map(Id.init)), out = Set(saved.out.map(Id.init))
        return Reviewed(out: ids.filter { out.contains(Id($0)) || !seen.contains(Id($0)) }, changed: ids.contains { !seen.contains(Id($0)) },
                        chosen: true, together: saved.together, name: text(saved.name.map(JSONValue.string)) ?? name)
    }
}
