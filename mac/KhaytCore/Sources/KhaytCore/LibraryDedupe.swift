import Foundation

/// Library duplicates: keep one copy of a model, delete the others, and point everything that used a
/// deleted copy at the kept one. The rule behind Library Health's side-by-side compare (#2952), natively:
/// the twin of `lib/library-dedupe.js`, held to test/fixtures/library-dedupe-vectors.json
/// (`LibraryDedupeVectorTests`), which scripts/write-library-dedupe-vectors.js writes from lib. In
/// KhaytCore, so the phone can run it too.
///
/// Pure: a book in, a new book out. Moving the deleted copies' FILES to the Trash, and the locked
/// write, are the app's. The answers are the same JSON lib returns (`ok`, `code`, `store`, `journal`, …).
///
/// JAVASCRIPT'S READING, ON PURPOSE: `String(x)` for ids (`undefined`, `null` and numbers as JS writes
/// them), truthiness for "has one", `+x || 0` for counters, UTF-16 order for "later" and for the sort.
/// Comparisons are key-order free on both sides: lib's `same()` and part signature sort every level's
/// keys (#2952 review), as this twin's do, so no record reads differently by which app wrote it last.
///
/// Undo runs ONCE (#2952 review): a restored copy carries `restoredFrom`, and a restore that finds any
/// deleted copy already back changes nothing (`alreadyUndone`). A journal names its book (`bookId`),
/// and a restore asked in another book is refused (`other_book`).
public enum LibraryDedupe {

    public typealias Book = [String: JSONValue]

    // MARK: - JavaScript's reading

    /// `String(v)`.
    static func str(_ v: JSONValue?) -> String {
        switch v {
        case .none: return "undefined"
        case .null?: return "null"
        default: return JSSemantics.text(v)
        }
    }
    static func truthy(_ v: JSONValue?) -> Bool { JSSemantics.truthy(v) }
    /// `v == null`: missing or null.
    static func absent(_ v: JSONValue?) -> Bool { v == nil || v == .null }
    static func obj(_ v: JSONValue?) -> Book? { if case .object(let o)? = v { return o }; return nil }
    static func arr(_ v: JSONValue?) -> [JSONValue]? { if case .array(let a)? = v { return a }; return nil }
    /// `idOf(r)`: an object's id as text, or "".
    static func idOf(_ r: JSONValue?) -> String {
        guard let o = obj(r), !absent(o["id"]) else { return "" }
        return str(o["id"])
    }
    static func list(_ store: Book, _ key: String) -> [JSONValue] { arr(store[key]) ?? [] }
    /// `+v || 0`.
    static func num(_ v: JSONValue?) -> Double {
        let n = JSSemantics.number(v)
        return n.isNaN || n == 0 ? 0 : n
    }
    static func less(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }
    static func eq(_ a: String, _ b: String) -> Bool { a.utf16.elementsEqual(b.utf16) }
    /// `String.prototype.trim`: ECMAScript's whitespace.
    static func trim(_ s: String) -> String { s.trimmingCharacters(in: jsWhitespace) }
    /// ECMAScript's WhiteSpace and LineTerminator (a BOM yes, NEL no).
    static let jsWhitespace: CharacterSet = {
        var set = CharacterSet(charactersIn: "\u{0009}\u{000B}\u{000C}\u{0020}\u{00A0}\u{FEFF}\u{000A}\u{000D}\u{2028}\u{2029}\u{1680}\u{202F}\u{205F}\u{3000}")
        set.insert(charactersIn: Unicode.Scalar(0x2000)!...Unicode.Scalar(0x200A)!)
        return set
    }()
    /// `JSON.stringify(a ?? null) === JSON.stringify(b ?? null)`.
    static func same(_ a: JSONValue?, _ b: JSONValue?) -> Bool { (a ?? .null) == (b ?? .null) }

    /// A part as it is apart from its link (and its id): what Undo finds an id-less part by.
    static func partSig(_ part: Book) -> String {
        var o: Book = [:]
        for (k, v) in part where k != "printFileId" && k != "setupId" && k != "id" { o[k] = v }
        return StockLedger.canonical(.object(o))
    }
    static let pairs = [["printNextAt", "printNextFor"], ["makerrunListing", "makerrun"]]

    // MARK: - plan

    struct Choice {
        let keepId: String
        let deleteIds: [String]
        let bringAcross: Bool
        let elsewhere: Set<String>
        let bookId: JSONValue

        init(_ choice: JSONValue?, _ ctx: JSONValue?) {
            let c = obj(choice) ?? [:]
            keepId = absent(c["keepId"]) ? "" : str(c["keepId"])
            var seen = Set<String>(), ids: [String] = []
            for v in arr(c["deleteIds"]) ?? [] {
                let s = str(v)
                if seen.insert(s).inserted { ids.append(s) }
            }
            deleteIds = ids
            bringAcross = c["bringAcross"] != .bool(false)
            elsewhere = Set((arr(obj(ctx)?["linkedElsewhere"]) ?? []).map { str($0) })
            let b = obj(ctx)?["bookId"]
            bookId = absent(b) ? .null : .string(str(b))
        }
    }

    /// `plan(store, choice, ctx)`: what a merge would do, or why it cannot.
    public static func plan(_ store: Book, choice: JSONValue?, ctx: JSONValue?) -> JSONValue {
        plan(store, Choice(choice, ctx))
    }

    static func plan(_ store: Book, _ c: Choice) -> JSONValue {
        let files = list(store, "printFiles")
        var byId: [String: Book] = [:]
        for f in files { byId[idOf(f)] = obj(f) ?? [:] }
        let has = { (id: String) in files.contains { idOf($0) == id } }
        guard !c.keepId.isEmpty, has(c.keepId) else { return .object(["ok": .bool(false), "code": .string("keep_missing")]) }
        if c.deleteIds.isEmpty { return .object(["ok": .bool(false), "code": .string("nothing_to_delete")]) }
        if c.deleteIds.contains(c.keepId) { return .object(["ok": .bool(false), "code": .string("keep_is_deleted")]) }
        let missing = c.deleteIds.filter { !has($0) }
        if !missing.isEmpty {
            return .object(["ok": .bool(false), "code": .string("delete_missing"), "ids": .array(missing.map(JSONValue.string))])
        }
        let held = c.deleteIds.filter { c.elsewhere.contains($0) }
        if !held.isEmpty {
            return .object(["ok": .bool(false), "code": .string("lives_elsewhere"), "ids": .array(held.map(JSONValue.string))])
        }
        let gone = Set(c.deleteIds)
        let kept = byId[c.keepId] ?? [:]
        let inVault = c.deleteIds.filter { truthy(byId[$0]?["vaultFileId"]) }
        if !inVault.isEmpty {
            return .object(["ok": .bool(false), "code": .string("vault_listing"), "ids": .array(inVault.map(JSONValue.string))])
        }
        var conflicts: [JSONValue] = []
        for id in c.deleteIds where truthy(byId[id]?["makerrunListing"]) && truthy(kept["makerrunListing"]) {
            conflicts.append(.object(["id": .string(id), "code": .string("two_makerrun_listings")]))
        }
        if !conflicts.isEmpty {
            return .object(["ok": .bool(false), "code": .string("listings_conflict"), "conflicts": .array(conflicts)])
        }

        var jobs = 0, parts = 0, quoteFiles = 0, products = 0, superseded = 0
        for job in list(store, "printLog") {
            guard let j = obj(job) else { continue }
            var touched = false
            for p in arr(j["parts"]) ?? [] where obj(p) != nil && gone.contains(str(obj(p)?["printFileId"])) {
                parts += 1; touched = true
            }
            if let q = obj(j["quoteFile"]), gone.contains(str(q["printFileId"])) { quoteFiles += 1; touched = true }
            if touched { jobs += 1 }
        }
        for prod in list(store, "products") {
            if (arr(obj(prod)?["parts"]) ?? []).contains(where: { obj($0) != nil && gone.contains(str(obj($0)?["printFileId"])) }) {
                products += 1
            }
        }
        for f in files where obj(f) != nil && gone.contains(str(obj(f)?["supersededBy"])) { superseded += 1 }

        var tags: [JSONValue] = [], notes = 0, group = false, category = false, printNext = false, makerrun = false
        if c.bringAcross {
            var have = Set((arr(kept["tags"]) ?? []).map { str($0).lowercased() })
            for id in c.deleteIds {
                let f = byId[id] ?? [:]
                for t in arr(f["tags"]) ?? [] {
                    let k = str(t).lowercased()
                    if have.insert(k).inserted { tags.append(.string(str(t))) }
                }
                if truthy(f["notes"]), !trim(str(f["notes"])).isEmpty,
                   !eq(trim(str(f["notes"])), trim(truthy(kept["notes"]) ? str(kept["notes"]) : "")) { notes += 1 }
                if !truthy(kept["group"]) && truthy(f["group"]) { group = true }
                if !truthy(kept["category"]) && truthy(f["category"]) { category = true }
                if !truthy(kept["printNextAt"]) && truthy(f["printNextAt"]) { printNext = true }
            }
        }
        for id in c.deleteIds where truthy(byId[id]?["makerrunListing"]) && !truthy(kept["makerrunListing"]) { makerrun = true }
        return .object([
            "ok": .bool(true), "keepId": .string(c.keepId), "deleteIds": .array(c.deleteIds.map(JSONValue.string)),
            "bringAcross": .bool(c.bringAcross),
            "relinks": .object(["jobs": .number(Double(jobs)), "parts": .number(Double(parts)), "quoteFiles": .number(Double(quoteFiles)),
                                "products": .number(Double(products)), "superseded": .number(Double(superseded))]),
            "carried": .object(["tags": .array(tags), "notes": .number(Double(notes)), "group": .bool(group),
                                "category": .bool(category), "printNext": .bool(printNext), "makerrun": .bool(makerrun)]),
            "conflicts": .array([]),
        ])
    }

    // MARK: - apply

    /// `apply(store, choice, ctx)`: the book with the merge made, and a journal of exactly what it changed.
    public static func apply(_ store: Book, choice: JSONValue?, ctx: JSONValue?) -> JSONValue {
        let c = Choice(choice, ctx)
        let p = plan(store, c)
        guard case .object(let po) = p, po["ok"] == .bool(true) else { return p }
        var out = store
        let gone = Set(c.deleteIds)
        let keepId = c.keepId
        var files = list(out, "printFiles")
        guard let ki = files.firstIndex(where: { idOf($0) == keepId }), var kept = obj(files[ki]) else { return p }
        let keptSetups = Set((arr(kept["setups"]) ?? []).map { idOf($0) }.filter { !$0.isEmpty })
        var links: [JSONValue] = [], supersededJ: [JSONValue] = []
        var keptSuperseded: JSONValue = .null
        var keptSet: Book = [:], keptSetOrder: [String] = []
        var tagsAdded: [JSONValue] = [], notesAdded: [JSONValue] = [], counters: Book = [:]
        var removed: [JSONValue] = [], locatedHere: [JSONValue] = []
        var listingFrom: JSONValue = .null

        func relinkParts(_ coll: String, _ row: inout Book) {
            guard var all = arr(row["parts"]) else { return }
            for (index, v) in all.enumerated() {
                guard var part = obj(v), gone.contains(str(part["printFileId"])) else { continue }
                var entry: Book = ["coll": .string(coll), "id": .string(idOf(.object(row))),
                                   "part": absent(part["id"]) ? .null : .string(str(part["id"])),
                                   "index": .number(Double(index)), "count": .number(Double(all.count)),
                                   "sig": .string(partSig(part)), "from": .string(str(part["printFileId"]))]
                part["printFileId"] = .string(keepId)
                if !absent(part["setupId"]), !keptSetups.contains(str(part["setupId"])) {
                    entry["setupId"] = part["setupId"]
                    part["setupId"] = nil
                }
                all[index] = .object(part)
                links.append(.object(entry))
            }
            row["parts"] = .array(all)
        }
        var log = list(out, "printLog")
        for i in log.indices {
            guard var job = obj(log[i]) else { continue }
            if arr(job["parts"]) != nil { relinkParts("printLog", &job) }
            if var q = obj(job["quoteFile"]), gone.contains(str(q["printFileId"])) {
                links.append(.object(["coll": .string("printLog"), "id": .string(idOf(.object(job))), "quoteFile": .bool(true),
                                      "from": .string(str(q["printFileId"]))]))
                q["printFileId"] = .string(keepId)
                job["quoteFile"] = .object(q)
            }
            log[i] = .object(job)
        }
        if out["printLog"] != nil || !log.isEmpty, arr(out["printLog"]) != nil { out["printLog"] = .array(log) }
        var prods = list(out, "products")
        for i in prods.indices {
            guard var prod = obj(prods[i]) else { continue }
            if arr(prod["parts"]) != nil { relinkParts("products", &prod) }
            prods[i] = .object(prod)
        }
        if arr(out["products"]) != nil { out["products"] = .array(prods) }

        for i in files.indices where i != ki {
            guard var f = obj(files[i]), !gone.contains(idOf(files[i])), idOf(files[i]) != keepId else { continue }
            if gone.contains(str(f["supersededBy"])) {
                supersededJ.append(.object(["id": .string(idOf(files[i])), "from": .string(str(f["supersededBy"]))]))
                f["supersededBy"] = .string(keepId)
                files[i] = .object(f)
            }
        }
        if gone.contains(str(kept["supersededBy"])) {
            keptSuperseded = .string(str(kept["supersededBy"]))
            kept["supersededBy"] = nil
        }
        func set(_ field: String, _ value: JSONValue?) {
            if keptSet[field] == nil {
                keptSet[field] = .array([kept[field] ?? .null, .null]); keptSetOrder.append(field)
            }
            kept[field] = value
            if case .array(var pair)? = keptSet[field] { pair[1] = value ?? .null; keptSet[field] = .array(pair) }
        }
        for v in files {
            guard let f = obj(v), gone.contains(idOf(v)) else { continue }
            if c.bringAcross {
                var tags = arr(kept["tags"]) ?? []
                var have = Set(tags.map { str($0).lowercased() })
                for t in arr(f["tags"]) ?? [] where have.insert(str(t).lowercased()).inserted {
                    tags.append(t); tagsAdded.append(t)
                }
                if !tags.isEmpty { kept["tags"] = .array(tags) }
                let note = trim(truthy(f["notes"]) ? str(f["notes"]) : "")
                let keptNotes = truthy(kept["notes"]) ? str(kept["notes"]) : ""
                if !note.isEmpty, !eq(note, trim(keptNotes)), keptNotes.range(of: note, options: .literal) == nil {
                    kept["notes"] = .string(truthy(kept["notes"]) ? "\(str(kept["notes"]))\n\(note)" : note)
                    notesAdded.append(.string(note))
                }
                if !truthy(kept["group"]) && truthy(f["group"]) { set("group", f["group"]) }
                if !truthy(kept["folder"]) && truthy(f["folder"]) { set("folder", f["folder"]) }
                if !truthy(kept["category"]) && truthy(f["category"]) { set("category", f["category"]) }
                if !truthy(kept["printNextAt"]) && truthy(f["printNextAt"]) {
                    set("printNextAt", f["printNextAt"])
                    if truthy(f["printNextFor"]) { set("printNextFor", f["printNextFor"]) }
                }
                for field in ["timesPrinted", "timesFailed"] {
                    let n = num(f[field])
                    if n != 0 {
                        kept[field] = .number(num(kept[field]) + n)
                        counters[field] = .number(num(counters[field]) + n)
                    }
                }
                if truthy(f["lastPrinted"]), !truthy(kept["lastPrinted"]) || less(str(kept["lastPrinted"]), str(f["lastPrinted"])) {
                    set("lastPrinted", f["lastPrinted"])
                }
            }
            if truthy(f["makerrunListing"]) && !truthy(kept["makerrunListing"]) {
                listingFrom = .string(idOf(v))
                set("makerrunListing", f["makerrunListing"])
                if truthy(f["makerrun"]) { set("makerrun", f["makerrun"]) }
            }
            removed.append(v)
        }
        files[ki] = .object(kept)
        out["printFiles"] = .array(files.filter { !gone.contains(idOf($0)) })

        if var settings = obj(out["settings"]), var lib = obj(settings["printLibrary"]), let here = arr(lib["locatedHere"]) {
            locatedHere = here.filter { gone.contains(str($0)) }.map { .string(str($0)) }
            if !locatedHere.isEmpty {
                lib["locatedHere"] = .array(here.filter { !gone.contains(str($0)) })
                settings["printLibrary"] = .object(lib)
                out["settings"] = .object(settings)
            }
        }
        let journal: JSONValue = .object([
            "keepId": .string(keepId), "removed": .array(removed), "links": .array(links),
            "superseded": .array(supersededJ), "keptSuperseded": keptSuperseded, "keptSet": .object(keptSet),
            "tagsAdded": .array(tagsAdded), "notesAdded": .array(notesAdded), "counters": .object(counters),
            "locatedHere": .array(locatedHere), "listingFrom": listingFrom, "bookId": c.bookId,
        ])
        return .object(["ok": .bool(true), "store": .object(out), "removed": .array(removed), "journal": journal, "plan": p])
    }

    // MARK: - restore

    /// `restore(store, applied, ids, opts)`: put a merge back, only what it changed and only where the
    /// book still holds what the merge wrote; each deleted copy under the id `ids` gives it. Once only,
    /// and only in the book the journal names (`bookId`).
    public static func restore(_ store: Book, applied: JSONValue?, ids: [String: String], bookId: String? = nil) -> JSONValue {
        let a = obj(applied)
        let j = obj(truthy(a?["journal"]) ? a?["journal"] : applied)
        guard let j, let removedList = arr(j["removed"]) else {
            return .object(["store": .object(store), "ids": .object([:])])
        }
        if !absent(j["bookId"]), let bookId, !eq(bookId, str(j["bookId"])) {
            return .object(["store": .object(store), "ids": .object([:]), "listingStayed": .bool(false), "refused": .string("other_book")])
        }
        do {
            var there = Set<String>()
            for r in list(store, "printFiles") {
                guard let o = obj(r) else { continue }
                there.insert(idOf(r))
                if !absent(o["restoredFrom"]) { there.insert(str(o["restoredFrom"])) }
            }
            if removedList.contains(where: { there.contains(idOf($0)) }) {
                return .object(["store": .object(store), "ids": .object([:]), "listingStayed": .bool(false), "alreadyUndone": .bool(true)])
            }
        }
        var out = store
        var map: [String: String] = [:]
        for r in removedList {
            let old = idOf(r)
            if let given = ids[old], !given.isEmpty { map[old] = given } else { map[old] = old }
        }
        func now(_ old: String) -> String { if let m = map[old], !m.isEmpty { return m }; return old }
        let keepId = str(j["keepId"])

        var files = list(out, "printFiles")
        let back: [JSONValue] = removedList.map { r in
            var c = obj(r) ?? [:]
            c["id"] = .string(now(idOf(r)))
            c["restoredFrom"] = .string(idOf(r))
            if !absent(c["supersededBy"]), let m = map[str(c["supersededBy"])], !m.isEmpty { c["supersededBy"] = .string(m) }
            return .object(c)
        }
        files += back

        var collections: [String: [JSONValue]] = ["printLog": list(out, "printLog"), "products": list(out, "products")]
        func rowIndex(_ coll: String) -> [String: Int] {
            var m: [String: Int] = [:]
            for (i, r) in (collections[coll] ?? []).enumerated() where obj(r) != nil { m[idOf(r)] = i }
            return m
        }
        let index: [String: [String: Int]] = ["printLog": rowIndex("printLog"), "products": rowIndex("products")]
        for lv in arr(j["links"]) ?? [] {
            guard let l = obj(lv), let coll = l["coll"].flatMap({ if case .string(let s) = $0 { return s } else { return nil } }),
                  let ri = index[coll]?[str(l["id"])], var row = obj(collections[coll]?[ri]) else { continue }
            if truthy(l["quoteFile"]) {
                if var q = obj(row["quoteFile"]), eq(str(q["printFileId"]), keepId) {
                    q["printFileId"] = .string(now(str(l["from"])))
                    row["quoteFile"] = .object(q)
                    collections[coll]![ri] = .object(row)
                }
                continue
            }
            var parts = arr(row["parts"]) ?? []
            var pi: Int?
            if !absent(l["part"]) {
                pi = parts.firstIndex { obj($0) != nil && eq(str(obj($0)?["id"]), str(l["part"])) }
            } else if Double(parts.count) == JSSemantics.number(l["count"]), let i = integer(l["index"]), i >= 0, i < parts.count,
                      let part = obj(parts[i]), eq(partSig(part), str(l["sig"])) {
                pi = i
            }
            guard let i = pi, var part = obj(parts[i]), eq(str(part["printFileId"]), keepId) else { continue }
            part["printFileId"] = .string(now(str(l["from"])))
            if !absent(l["setupId"]), absent(part["setupId"]) { part["setupId"] = l["setupId"] }
            parts[i] = .object(part)
            row["parts"] = .array(parts)
            collections[coll]![ri] = .object(row)
        }
        if arr(out["printLog"]) != nil { out["printLog"] = .array(collections["printLog"]!) }
        if arr(out["products"]) != nil { out["products"] = .array(collections["products"]!) }

        var models: [String: Int] = [:]
        for (i, r) in files.enumerated() where obj(r) != nil { models[idOf(r)] = i }
        for sv in arr(j["superseded"]) ?? [] {
            guard let s = obj(sv), let mi = models[str(s["id"])], var m = obj(files[mi]), eq(str(m["supersededBy"]), keepId) else { continue }
            m["supersededBy"] = .string(now(str(s["from"])))
            files[mi] = .object(m)
        }

        var listingBack = true
        var listingStayed = false
        let ki = models[keepId]
        if let ki, var kept = obj(files[ki]) {
            if truthy(j["keptSuperseded"]), absent(kept["supersededBy"]) { kept["supersededBy"] = .string(now(str(j["keptSuperseded"]))) }
            let set = obj(j["keptSet"]) ?? [:]
            var groups = pairs.map { $0.filter { set[$0] != nil } }.filter { !$0.isEmpty }
            let paired = Set(pairs.flatMap { $0 })
            for f in set.keys.sorted() where !paired.contains(f) { groups.append([f]) }
            for g in groups {
                let untouched = g.allSatisfy { same(kept[$0], arr(set[$0])?[safe: 1]) }
                if g[0] == "makerrunListing" { listingBack = untouched }
                if !untouched { continue }
                for f in g {
                    let was = arr(set[f])?[safe: 0]
                    if absent(was) { kept[f] = nil } else { kept[f] = was }
                }
            }
            let tagsAdded = arr(j["tagsAdded"]) ?? []
            if let tags = arr(kept["tags"]), !tagsAdded.isEmpty {
                let added = Set(tagsAdded.map { str($0) })
                let left = tags.filter { !added.contains(str($0)) }
                kept["tags"] = left.isEmpty ? nil : .array(left)
            }
            for nv in arr(j["notesAdded"]) ?? [] {
                let note = str(nv)
                let text = truthy(kept["notes"]) ? str(kept["notes"]) : ""
                if eq(trim(text), note) { kept["notes"] = nil }
                else if let r = text.range(of: "\n" + note, options: .literal) {
                    var t = text; t.removeSubrange(r); kept["notes"] = .string(t)
                }
            }
            for (cName, nValue) in obj(j["counters"]) ?? [:] {
                let n = JSSemantics.number(nValue)
                let have = num(kept[cName])
                if have < n { continue }
                if have == n { kept[cName] = nil } else { kept[cName] = .number(have - n) }
            }
            files[ki] = .object(kept)
        }

        let jl = arr(j["locatedHere"]) ?? []
        if var settings = obj(out["settings"]), var lib = obj(settings["printLibrary"]), !jl.isEmpty {
            var here = arr(lib["locatedHere"]) ?? []
            for old in jl {
                let id = JSONValue.string(now(str(old)))
                if !here.contains(id) { here.append(id) }
            }
            lib["locatedHere"] = .array(here)
            settings["printLibrary"] = .object(lib)
            out["settings"] = .object(settings)
        }
        if truthy(j["listingFrom"]), !listingBack {
            if let ri = models[now(str(j["listingFrom"]))], var restored = obj(files[ri]) {
                restored["makerrunListing"] = nil; restored["makerrun"] = nil
                files[ri] = .object(restored)
            }
            if let ki { listingStayed = truthy(obj(files[ki])?["makerrunListing"]) }
        }
        out["printFiles"] = .array(files)
        return .object(["store": .object(out), "ids": .object(map.mapValues(JSONValue.string)), "listingStayed": .bool(listingStayed)])
    }

    static func integer(_ v: JSONValue?) -> Int? {
        guard case .number(let d)? = v, d.isFinite, d == d.rounded(.towardZero) else { return nil }
        return Int(saturating: d)
    }

    // MARK: - suggest

    /// `suggest(store, ids, kind, uses, ctx)`: for Same-file copies, keep the most used (prints, then
    /// jobs, then the oldest) and delete the rest, except copies another computer links. Nothing for
    /// Looks-the-same copies.
    public static func suggest(_ store: Book, ids: [JSONValue], kind: String, uses: Book, ctx: JSONValue?) -> (keepId: String?, deleteIds: [String]) {
        let group = ids.map { str($0) }
        guard kind == "sameFile", group.count >= 2 else { return (nil, []) }
        var files: [String: Book] = [:]
        for f in list(store, "printFiles") { files[idOf(f)] = obj(f) ?? [:] }
        let elsewhere = Set((arr(obj(ctx)?["linkedElsewhere"]) ?? []).map { str($0) })
        func use(_ id: String, _ k: String) -> Double { num(obj(uses[id])?[k]) }
        func day(_ id: String) -> String {
            let f = files[id] ?? [:]
            if truthy(f["addedAt"]) { return str(f["addedAt"]) }
            if truthy(f["createdAt"]) { return str(f["createdAt"]) }
            return ""
        }
        let ranked = group.filter { files[$0] != nil }.sorted { a, b in
            if use(b, "prints") != use(a, "prints") { return use(b, "prints") < use(a, "prints") }
            if use(b, "jobs") != use(a, "jobs") { return use(b, "jobs") < use(a, "jobs") }
            let da = day(a), db = day(b)
            if !eq(da, db) { return less(da, db) }
            return less(a, b)
        }
        guard let keep = ranked.first, !keep.isEmpty else { return (nil, []) }
        return (keep, ranked.dropFirst().filter { !elsewhere.contains($0) })
    }
}

extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}
