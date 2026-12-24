import Foundation
import KhaytCore

/// The shop's library on the phone, for when the Mac cannot be reached.
///
/// ── WHY ──────────────────────────────────────────────────────────────────
///
/// A customer asks for a price while the owner is out on mobile data. The
/// library routes (`GET /api/library`) need the shop's Wi-Fi, but the library
/// is already on its way to this phone: every whole-book pull from Khayt Cloud
/// carries `printFiles`, and the phone used to throw it away at
/// `BookScope.take`. Now it keeps the part a price needs — a few hundred bytes
/// a model, about 2.5 MB for a ten-thousand-model shop — beside the book.
///
/// ── THE SAME FIGURES THE MAC USES ────────────────────────────────────────
///
/// A model's weight and time come from the slicer when it recorded them
/// (`KhaytPartFromPrintFile.partPatch`, the Mac's rule), and otherwise from
/// its measured geometry — `geometryKey`'s volume and box, and the surface
/// area the overhang check saved — through `estimateMeshes`, which is what the
/// Mac's library runs on the same fields (`LoadFigures.meshInputs`). The price
/// is the phone calculator's, at the shop's default margin, on the spool of
/// the model's material. The one difference from the Mac: a model sliced in
/// several colours is costed on one spool, as the desktop does.
enum LibraryCopy {
    /// The fields a model keeps on the phone. `rev` and `updatedAt` so cloud
    /// changes fold in by the sync's own rule; `licence` and `licenceExpires`
    /// for "Not licensed for sale" on a job (`ModelLicence.saleProblems`).
    static let kept: Set<String> = [
        "id", "rev", "updatedAt", "name", "originalName", "folder", "tags", "category", "material",
        "favorite", "timesPrinted", "lastPrinted", "parsed", "colors", "setups", "consumables",
        "geometryKey", "testedNotes", "sourceFile", "figuresStaleFor", "licence", "licenceExpires",
        // For the File type filter (`ModelFileType.type(of:)`): a model in an
        // archive, or linked from a folder, has a file without a `sourceFile`.
        "archiveMember", "externalPath",
        // When it was added, for "Newest first"; its filament swaps.
        "createdAt", "swapCount", "swapsKnown",
        // Which reader worked its colours and shape out (`lib/sync.js` derivedWins).
        "coloursReader", "geometryReader",
        // The files it is made of, each cut down (`slimFile`).
        "files",
    ]

    /// What a file keeps, by name: what it is called and is, and the figures
    /// of its own as the apps agreed them (Dec 23 2026; none is sent yet).
    /// Nothing else, so no path, note or link added to a file later comes to
    /// rest on the phone without anyone deciding it.
    private static let fileTexts: Set<String> = [
        "filename", "originalName", "ext", "kind", "figuresFrom", "filamentType",
        // Figures whose hash is not the file's do not count.
        "contentHash", "figuresFor",
    ]
    private static let fileNumbers: Set<String> = ["filamentGrams", "printTimeMins"]

    /// One of a print's files, small. Nil for a row that is no file
    /// (`lib/print-file-parts.js` isFile).
    static func slimFile(_ row: JSONValue) -> JSONValue? {
        guard case .object(let f) = row, SeveralFiles.name(row) != nil else { return nil }
        var out = f.filter { key, value in
            switch value {
            case .string: fileTexts.contains(key)
            case .number: fileNumbers.contains(key)
            default: false
            }
        }
        // A missing quantity counts as 1 and a wrong one makes the total not
        // known, so a wrong one is never dropped: it is kept as `false`.
        if let qty = f["qty"], qty != .null { if case .number = qty { out["qty"] = qty } else { out["qty"] = .bool(false) } }
        if out["originalName"] == out["filename"] { out["originalName"] = nil }
        return .object(out)
    }

    /// Every model the Mac's library shows, slimmed. A model put aside on the
    /// Mac (`archivedAt`) is left out, as the Mac's own list and its
    /// `/api/library` leave it out — the phone's two libraries, at the shop
    /// and away from it, list the same models. Sync carries whole records, so
    /// one brought back on the Mac arrives again with its next change.
    static func slimAll(_ printFiles: JSONValue?) -> [JSONValue] {
        guard case .array(let rows)? = printFiles else { return [] }
        return rows.filter { !isArchived($0) }.compactMap(slim)
    }

    /// The models behind a job that may not be sold today: non-commercial, or
    /// a bought licence past its last day — the Mac's own check
    /// (`ModelLicence.saleProblems`), on the job's parts and this copy. Empty
    /// without a book or a copy: unknown is not no. A phone that reaches the
    /// Mac only on Wi-Fi holds no copy, so says nothing here.
    ///
    /// Only that job's models are read from the copy, and off the main actor.
    static func saleProblems(orderId: String, book: CompanionBook, now: Date) async -> [ModelLicence.SaleProblem] {
        let named = try? await OffMain.run { () -> [String] in
            guard book.exists, book.showsLibrary, case .array(let rows)? = try book.read()["printLog"],
                  case .object(let order)? = rows.first(where: {
                      if case .object(let o) = $0, o["id"] == .string(orderId) { return true }
                      return false
                  }), case .array(let parts)? = order["parts"] else { return [] }
            return parts.compactMap {
                if case .object(let p) = $0, case .string(let id)? = p["printFileId"] {
                    return id.trimmingCharacters(in: .whitespacesAndNewlines)
                }
                return nil
            }
        }
        guard let ids = named, let models = try? await LibraryShelf.shared.rows(ids, of: book), !models.isEmpty
        else { return [] }
        return ModelLicence.saleProblems(ids, records: models, today: BookWriter.localDay(now))
    }

    // MARK: - The cloud's changes

    /// The models these changes write or delete.
    static func touched(_ payloads: [[String: JSONValue]]) -> Set<String> {
        var ids: Set<String> = []
        for payload in payloads {
            if case .array(let rows)? = payload["deltas"] {
                for case .object(let d) in rows where d["collection"] == .string("printFiles") {
                    if case .object(let r)? = d["record"], case .string(let id)? = r["id"] { ids.insert(id) }
                }
            }
            if case .array(let rows)? = payload["tombstones"] {
                for case .object(let t) in rows where t["collection"] == .string("printFiles") {
                    if case .string(let id)? = t["id"] { ids.insert(id) }
                }
            }
        }
        return ids
    }

    /// `rows` without the models that a change brings again at the revision held
    /// here. A computer that reads a model's colours again sends it at the same
    /// revision. The sync's rule sees that as a re-read only between two whole
    /// records: beside this cut-down one it is a tie, and the old colours could
    /// win. Nothing is edited here, so the incoming record is the one, unless an
    /// older reader made it (`withoutOlderReadings`).
    static func givingWay(_ rows: [JSONValue], to payloads: [[String: JSONValue]]) -> [JSONValue] {
        var incoming: [String: Set<Double>] = [:]
        for payload in payloads {
            guard case .array(let deltas)? = payload["deltas"] else { continue }
            for case .object(let d) in deltas where d["collection"] == .string("printFiles") {
                if case .object(let r)? = d["record"], case .string(let id)? = r["id"] {
                    incoming[id, default: []].insert(BookReader.rev(r))
                }
            }
        }
        return rows.filter {
            guard case .object(let held) = $0, let id = id($0) else { return true }
            return incoming[id]?.contains(BookReader.rev(held)) != true
        }
    }

    /// The changes without a model read by an OLDER reader than the one that
    /// read the copy held here, at the same revision (`lib/sync.js` derivedWins).
    /// Two computers of one shop can be on different versions, and the older
    /// one still sends its old reading. The change is left out, not only the
    /// held row kept: beside a cut-down row the sync's rule compares texts, and
    /// the old reading could still win there.
    static func withoutOlderReadings(_ payloads: [[String: JSONValue]], than rows: [JSONValue]) -> [[String: JSONValue]] {
        var held: [String: [String: JSONValue]] = [:]
        for case .object(let o) in rows { if case .string(let id)? = o["id"] { held[id] = o } }
        return payloads.map { payload in
            guard case .array(let deltas)? = payload["deltas"] else { return payload }
            var out = payload
            out["deltas"] = .array(deltas.filter {
                guard case .object(let d) = $0, d["collection"] == .string("printFiles"),
                      case .object(let r)? = d["record"], case .string(let id)? = r["id"],
                      let mine = held[id], BookReader.rev(mine) == BookReader.rev(r) else { return true }
                return !readBetter(mine, than: r)
            })
            return out
        }
    }

    /// The colour reader decides, then the shape's.
    private static func readBetter(_ a: [String: JSONValue], than b: [String: JSONValue]) -> Bool {
        func reader(_ r: [String: JSONValue], _ key: String) -> Double {
            if case .number(let n)? = r[key], n.isFinite { return n } else { return 0 }
        }
        for key in ["coloursReader", "geometryReader"] where reader(a, key) != reader(b, key) {
            return reader(a, key) > reader(b, key)
        }
        return false
    }

    /// `rows` with the touched models as they are now: each where it stood,
    /// the deleted ones gone, the new ones at the end.
    static func merged(_ rows: [JSONValue], touched: Set<String>, after: [JSONValue]) -> [JSONValue] {
        var waiting: [String: [JSONValue]] = [:]
        for row in after.reversed() { if let id = id(row) { waiting[id, default: []].append(row) } }
        var out: [JSONValue] = []
        out.reserveCapacity(rows.count + after.count)
        for row in rows {
            guard let id = id(row), touched.contains(id) else { out.append(row); continue }
            if let now = waiting[id]?.popLast() { out.append(now) }
        }
        for row in after { if let id = id(row), let now = waiting[id]?.popLast() { out.append(now) } }
        return out
    }

    static func id(_ row: JSONValue) -> String? {
        if case .object(let o) = row, case .string(let id)? = o["id"] { return id }
        return nil
    }

    static func isArchived(_ row: JSONValue) -> Bool {
        guard case .object(let o) = row, case .string(let at)? = o["archivedAt"] else { return false }
        return !at.isEmpty
    }

    static func slim(_ row: JSONValue) -> JSONValue? {
        guard case .object(let o) = row, case .string(let id)? = o["id"], !id.isEmpty else { return nil }
        var out = o.filter { kept.contains($0.key) }
        // The surface area the overhang check paid for, without the rest of
        // its analysis.
        if case .object(let risk)? = o["riskAnalysis"], case .number(let a)? = risk["totalAreaMm2"], a > 0 {
            out["areaMm2"] = .number(a)
        }
        if let files = o["files"] {
            if case .array(let rows) = files { out["files"] = .array(rows.compactMap(slimFile)) } else { out["files"] = nil }
        }
        return .object(out)
    }

    // MARK: - Reading it as the screen does

    struct Mesh: Equatable { let volume, x, y, z: Double }

    /// `triangles:volume:XxYxZ` (`lib/geometry-key.js`).
    static func mesh(_ key: String?) -> Mesh? {
        guard let parts = key?.split(separator: ":"), parts.count >= 3,
              let volume = Double(parts[1]), volume > 0 else { return nil }
        let box = parts[2].split(separator: "x").compactMap { Double($0) }
        guard box.count == 3, box.allSatisfy({ $0 > 0 }) else { return nil }
        return Mesh(volume: volume, x: box[0], y: box[1], z: box[2])
    }

    /// The kept models as the screen reads them, many to a decoder: one of
    /// its own for each model is slow at 18,562 of them.
    static func items(_ rows: [JSONValue]) -> [LibraryItem] {
        var out: [LibraryItem] = []
        out.reserveCapacity(rows.count)
        for start in stride(from: 0, to: rows.count, by: 1000) {
            autoreleasepool {
                let some = rows[start..<min(rows.count, start + 1000)].compactMap(shaped)
                guard let data = try? JSONEncoder().encode(some),
                      let read = try? JSONDecoder().decode([Lenient<LibraryItem>].self, from: data) else { return }
                out += read.compactMap(\.value)
            }
        }
        return out
    }

    static func item(_ row: JSONValue) -> LibraryItem? { items([row]).first }

    /// A kept model in the shape `GET /api/library` sends one, so there is
    /// one decoder for both.
    private static func shaped(_ row: JSONValue) -> JSONValue? {
        guard case .object(let o) = row else { return nil }
        // A new version the Mac has not measured yet: its figures and its
        // shape are the old file's, and the Mac sends none of them (#2077).
        let stale = figuresStale(row)
        // Nor the first file's as the whole print's.
        let files = SeveralFiles.count(row)
        let parsed: [String: JSONValue] = stale || files > 0 ? [:] : { if case .object(let p)? = o["parsed"] { return p } else { return [:] } }()
        var shaped: [String: JSONValue] = [:]
        for key in ["id", "folder", "category", "tags", "material", "favorite", "timesPrinted", "lastPrinted", "testedNotes"] {
            if let v = o[key] { shaped[key] = v }
        }
        var title = ""
        if case .string(let n)? = o["name"] { title = n }
        if title.trimmingCharacters(in: .whitespaces).isEmpty, case .string(let n)? = o["originalName"] { title = n }
        shaped["name"] = .string(title)
        var ext = ""
        if case .object(let src)? = o["sourceFile"], case .string(let e)? = src["ext"] { ext = e }
        if ext.isEmpty, case .string(let n)? = o["originalName"], let dot = n.lastIndex(of: ".") {
            ext = String(n[n.index(after: dot)...])
        }
        if !ext.isEmpty { shaped["ext"] = .string(ext.lowercased()) }
        shaped["thumb"] = .bool(false)
        // The filter menus: its colours as the Mac sends them, and its type
        // read from the whole record — which the Mac's answer cannot say.
        if case .array(let colours)? = o["colors"] { shaped["colors"] = .array(colours) }
        // Its swaps as the record holds them (`lib/lan-library.js` itemOf):
        // left out when it holds none, so the print-time rule applies.
        if case .number(let n)? = o["swapCount"], n >= 0, n == n.rounded() { shaped["swapCount"] = .number(n) }
        if case .bool(let known)? = o["swapsKnown"] { shaped["swapsKnown"] = .bool(known) }
        shaped["fileType"] = .string(ModelFileType.type(of: row).rawValue)
        shaped["printTimeMins"] = parsed["printTimeMins"] ?? .null
        shaped["grams"] = parsed["filamentGrams"] ?? .null
        var plates: [JSONValue] = []
        if case .array(let ps)? = parsed["plates"] {
            for case .object(let p) in ps {
                var row: [String: JSONValue] = [:]
                row["index"] = p["index"]; row["name"] = p["name"]
                row["printTimeMins"] = p["printTimeMins"]; row["grams"] = p["filamentGrams"]
                plates.append(.object(row))
            }
        }
        shaped["plates"] = .array(plates)
        let sliced = number(parsed["printTimeMins"]) != nil || number(parsed["filamentGrams"]) != nil
        shaped["estimable"] = .bool(!stale && files == 0 && (sliced || mesh(text(o["geometryKey"])) != nil))
        if files > 0 { shaped["files"] = .number(Double(files)) }
        if stale { shaped["figuresStale"] = .bool(true) }
        return .object(shaped)
    }

    /// `figuresStaleFor`: the new file's hash, until the Mac re-measures it.
    static func figuresStale(_ row: JSONValue) -> Bool {
        guard case .object(let o) = row, case .string(let hash)? = o["figuresStaleFor"] else { return false }
        return !hash.isEmpty
    }

    private static func text(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s } else { return nil } }
    private static func number(_ v: JSONValue?) -> Double? {
        if case .number(let n)? = v, n.isFinite, n > 0 { return n }
        return nil
    }

    // MARK: - Pricing it here

    /// A model's weight (g) and time (h) for one piece: the slicer's when it
    /// recorded them, else the shape's.
    struct Figures: Equatable {
        let grams: Double
        let hours: Double
        let exact: Bool
        let reliable: Bool
        let material: String?
    }

    static func figures(_ row: JSONValue, plate: Int?, engine: KhaytEngine,
                        settings: [String: JSONValue], orders: [JSONValue]) async -> Figures? {
        guard case .object(var o) = row, !figuresStale(row), SeveralFiles.count(row) == 0 else { return nil }
        // One plate: the record as the shared rule reads it, with that plate's
        // own figures in place of the whole file's — the Mac's `modelPart`.
        if let plate {
            guard case .object(var parsed)? = o["parsed"], case .array(let ps)? = parsed["plates"],
                  let p = ps.first(where: { if case .object(let x) = $0 { return number(x["index"]) == Double(plate) } else { return false } }),
                  case .object(let chosen) = p else { return nil }
            parsed["printTimeMins"] = chosen["printTimeMins"] ?? .null
            parsed["filamentGrams"] = chosen["filamentGrams"] ?? .null
            if let t = chosen["filamentType"] { parsed["filamentType"] = t }
            parsed.removeValue(forKey: "plates")
            o["parsed"] = .object(parsed)
        }
        let patch = try? await engine.partFieldsFromFile(.object(o))
        var grams = number(patch?.fields["printWeight"]) ?? 0
        var hours = number(patch?.fields["printTime"]) ?? 0
        let material = text(patch?.fields["material"]) ?? text(o["material"])
        if grams > 0 && hours > 0 {
            return Figures(grams: grams, hours: hours, exact: true, reliable: true, material: material)
        }
        // Not for a plate: one plate's share of the whole shape is not known.
        guard plate == nil, let m = mesh(text(o["geometryKey"])) else { return nil }
        let input = KhaytEngine.MeshInput(volumeMm3: m.volume, areaMm2: number(o["areaMm2"]) ?? 0,
                                          bbox: (x: m.x, y: m.y, z: m.z))
        guard let e = (try? await engine.estimateMeshes([input], settings: settings, orders: orders))?.first ?? nil
        else { return nil }
        if grams <= 0 { grams = e.grams }
        if hours <= 0 { hours = e.hours }
        guard grams > 0 else { return nil }
        return Figures(grams: grams, hours: hours, exact: false, reliable: !e.shellUnreliable, material: material)
    }

    /// The spool a model is costed on: one of its material, else the first
    /// with a price — the Mac's and the desktop's rule.
    static func spool(for material: String?, among spools: [CalculatorShelf.Spool]) -> CalculatorShelf.Spool? {
        let want = (material ?? "").trimmingCharacters(in: .whitespaces).lowercased()
        if !want.isEmpty, let same = spools.first(where: { s in
            let m = s.costing.material.lowercased()
            return s.hasPrice && !m.isEmpty && (m == want || want.hasPrefix(m) || m.hasPrefix(want))
        }) { return same }
        return spools.first { $0.hasPrice }
    }

    /// The shop's default margin, as the Mac reads it (`Shop.defaultMargin`).
    static func defaultMargin(_ settings: [String: JSONValue]) -> Double {
        if case .number(let m)? = settings["defaultMargin"], m.isFinite { return m }
        return 30
    }
}
