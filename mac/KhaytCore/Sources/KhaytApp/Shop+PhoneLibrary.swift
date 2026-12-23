import Foundation
import KhaytCore

/// The library, as the paired phone asks for it over the LAN: a page of it, a
/// model's picture, and a model's price (docs/LAN_API.md, "GET /api/library").
///
/// ── WHY THE MAC ANSWERS AND THE PHONE DOES NOT KEEP A COPY ─────────────────
///
/// `printFiles` is a quarter of a real book (10,176 models in 823 folders on
/// the shop's), so it stays out of the phone's working set, and the files
/// themselves are on this Mac's disk. A shop owner asked for a price at the
/// counter could not give one from the phone. Now the phone searches here and
/// is priced here.
///
/// ── ONE PRICE, THE MAC'S ───────────────────────────────────────────────────
///
/// A model is priced through `calculator(for:plate:)`, the same path as the
/// library's "Quote this model…" and the calculator's "From a model…": the
/// shop's spools, rates, margin and rounding, with the slicer's figures where
/// there are some and the measured mesh where there are not. The phone is
/// shown the number this Mac would show, not the public intake form's figure,
/// which follows the customer quote settings and is off on a shop that has not
/// opened quoting to customers.
extension Shop {

    /// The readers a library file can be measured with when nothing has
    /// sliced it.
    nonisolated static let phoneMeasurable: Set<String> = ["stl", "obj", "3mf"]
    /// The largest library file measured on a phone's request. Reading the
    /// geometry streams, but a model this size takes long enough that the
    /// phone would give up first.
    nonisolated static let phoneMeasureLimit = 150 * 1024 * 1024

    /// A folder path as the library files it: trimmed components, no empties.
    nonisolated static func folderPath(_ raw: String?) -> String {
        (raw ?? "").split(separator: "/")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
            .joined(separator: "/")
    }

    /// Which models a page shows, and the folders beside them. Pure, so the
    /// search and the folder counts are tested without a server.
    /// The two filter menus the phone draws: which keys are chosen.
    ///
    /// `colour=blue,black&type=3mf,stl`. A key nobody knows is ignored, not an
    /// error, so a newer phone asking for a row this Mac has not heard of
    /// still gets its list.
    struct PhoneLibraryFilter: Sendable, Equatable {
        var colours: [String] = []
        var types: [String] = []

        init() {}
        init(colour: String?, type: String?) {
            func keys(_ text: String?, _ known: [String]) -> [String] {
                let want = Set((text ?? "").lowercased().split(separator: ",")
                    .map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty })
                return known.filter(want.contains)
            }
            colours = keys(colour, ColourFamily.tokens)
            types = keys(type, ModelFileType.allCases.map(\.rawValue))
        }

        /// Does this model pass both menus as chosen? True for every model
        /// when nothing is.
        func passes(_ file: LibraryFile, tokens: (LibraryFile) -> [String]) -> Bool {
            if !colours.isEmpty, !tokens(file).contains(where: colours.contains) { return false }
            return types.isEmpty || types.contains(file.fileType.rawValue)
        }
    }

    /// The menus counted and applied: `lib/lan-library.js narrow`, natively.
    ///
    /// Several rows of one menu are OR, the two menus narrow together and
    /// with the search or the folder, and each menu is counted over
    /// everything EXCEPT its own choice, so choosing Blue does not zero the
    /// other colours. Every key is always counted, zeros included. `tokens`
    /// is handed in because the shop keeps each model's colour rows
    /// (`Shop.libraryColourTokens`); working them out again per request is
    /// the whole cost of this on a large library.
    nonisolated static func libraryNarrow(_ files: [LibraryFile], _ filter: PhoneLibraryFilter,
                                          tokens: (LibraryFile) -> [String])
        -> (files: [LibraryFile], colour: [String: Int], type: [String: Int]) {
        var colour = Dictionary(uniqueKeysWithValues: ColourFamily.tokens.map { ($0, 0) })
        var type = Dictionary(uniqueKeysWithValues: ModelFileType.allCases.map { ($0.rawValue, 0) })
        var kept: [LibraryFile] = []
        for file in files {
            let rows = tokens(file), kind = file.fileType.rawValue
            let colourOk = filter.colours.isEmpty || rows.contains(where: filter.colours.contains)
            let typeOk = filter.types.isEmpty || filter.types.contains(kind)
            if typeOk { for row in rows { colour[row, default: 0] += 1 } }
            if colourOk { type[kind, default: 0] += 1 }
            if colourOk && typeOk { kept.append(file) }
        }
        return (kept, colour, type)
    }

    /// `passes` and `narrow` are the two filter menus, for `phoneLibrary`:
    /// `passes` says whether one model passes both as chosen (it decides which
    /// sub-folders are listed, and at what count), and `narrow` is handed what
    /// the search or the folder matched and returns what is left of it.
    nonisolated static func libraryPage(_ files: [LibraryFile], q: String, folder: String,
                                        offset: Int, limit: Int,
                                        passes: ((LibraryFile) -> Bool)? = nil,
                                        narrow: (([LibraryFile]) -> [LibraryFile])? = nil,
                                        scope: (([LibraryFile]) -> Void)? = nil)
        -> (total: Int, files: [LibraryFile], folders: [(path: String, name: String, count: Int)]) {
        let live = files.filter { !$0.isArchived }
        let words = SearchText.fold(q).split(whereSeparator: \.isWhitespace).map(String.init)
        let here = folderPath(folder)
        var chosen: [LibraryFile]
        var folders: [(path: String, name: String, count: Int)] = []
        if !words.isEmpty {
            chosen = live.filter { file in
                let fields = file.searchFields + [file.groupName ?? "", file.category ?? ""]
                return words.allSatisfy { w in fields.contains { !$0.isEmpty && SearchText.containsFolded($0, w) } }
            }
            scope?(chosen)
        } else {
            chosen = live.filter { folderPath($0.groupName) == here }
            // What the menus and "N of M" are counted over: the folder AND
            // everything under it, the same reach as its sub-folders' counts
            // (`lib/lan-library.js list` says why they must agree).
            if let scope {
                let under = here.isEmpty ? "" : here + "/"
                scope(live.filter { let p = folderPath($0.groupName); return p == here || p.hasPrefix(under) })
            }
            var counts: [String: Int] = [:]
            let prefix = here.isEmpty ? "" : here + "/"
            for file in live {
                let path = folderPath(file.groupName)
                guard !path.isEmpty, path.hasPrefix(prefix), path != here else { continue }
                // The sub-folders follow the two menus, so a tap never opens
                // a folder the filter has emptied (`lib/lan-library.js list`).
                if let passes, !passes(file) { continue }
                let child = path.dropFirst(prefix.count).split(separator: "/").first.map(String.init) ?? ""
                if !child.isEmpty { counts[child, default: 0] += 1 }
            }
            folders = counts.map { (path: prefix + $0.key, name: $0.key, count: $0.value) }
                .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        }
        // After the search or the folder, before the page is cut.
        if let narrow { chosen = narrow(chosen) }
        chosen.sort { a, b in
            if a.isFavourite != b.isFavourite { return a.isFavourite }
            let order = a.title.localizedStandardCompare(b.title)
            return order == .orderedSame ? a.id < b.id : order == .orderedAscending
        }
        let start = min(max(0, offset), chosen.count)
        let end = min(chosen.count, start + max(1, min(200, limit)))
        return (chosen.count, Array(chosen[start..<end]), folders)
    }

    /// The file in the library folder, when it is on this Mac's disk now.
    func libraryFileOnDisk(_ file: LibraryFile) -> URL? {
        // A member's extracted copy, never the compressed file itself.
        if file.inArchive {
            guard let path = file.archivePath, linkedFolders.contains(where: { LibraryMove.under(path, $0) })
            else { return nil }
            return Self.archiveCopy(of: file)
        }
        if let path = file.externalPath, !path.isEmpty {
            // Only under a folder this book links or keeps its library in:
            // `externalPath` arrives by sync, and a path anywhere else on this
            // Mac is not read for a phone (as `fillNowLocal`, `OnlineMeasure`).
            // The full gate (#3416 review): a plain model file, inside one of
            // these by its REAL path too, so a link inside a trusted folder
            // that leads out is not served. The real path is what is read.
            let places = (linkedFolders + (libraryRoots.map { $0.roots + [$0.primary] } ?? [])).filter { !$0.isEmpty }
            return Self.linkedOpenURL(path, trusted: places)
        }
        guard let roots = libraryRoots, let name = file.sourceFile?.filename, !name.isEmpty,
              let dir = LibraryLocation.directory(for: file.id, roots: roots.roots) else { return nil }
        let url = dir.appending(path: name)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    nonisolated static func libraryExt(_ file: LibraryFile) -> String {
        let named = file.sourceFile?.ext ?? (file.sourceFile?.filename as NSString?)?.pathExtension
            ?? (file.externalPath as NSString?)?.pathExtension ?? ""
        return named.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
    }

    /// `GET /api/library`'s answer.
    ///
    /// The page — the search, the folder, the filters, their counts, the sort —
    /// is worked out OFF the main thread, on a snapshot of the library: it held
    /// the window 290-714 ms for every page a paired phone asked for (hang plan
    /// E, `phoneLibraryPage`, a 15,930-model book). Only the page's own models
    /// are described here, on the main actor.
    func phoneLibrary(q: String, folder: String, offset: Int, limit: Int,
                      filter: PhoneLibraryFilter = .init()) async -> JSONValue {
        let all = files
        let worked = await PinWork.run { () -> (page: (total: Int, files: [LibraryFile],
                                                        folders: [(path: String, name: String, count: Int)]),
                                                 colour: [String: Int], type: [String: Int],
                                                 unfiltered: Int, inScope: Int) in
            var colourCounts: [String: Int] = [:], typeCounts: [String: Int] = [:], unfiltered = 0, inScope = 0
            // Each model's own tokens: the same rule the memo keeps
            // (`libraryColourTokens` is `file.colourTokens`, cached).
            let tokens: (LibraryFile) -> [String] = { $0.colourTokens }
            let page = Shop.libraryPage(all, q: q, folder: folder, offset: offset, limit: limit,
                                        passes: { filter.passes($0, tokens: tokens) },
                                        narrow: { Shop.libraryNarrow($0, filter, tokens: tokens).files },
                                        scope: { scope in
                unfiltered = scope.count
                let narrowed = Shop.libraryNarrow(scope, filter, tokens: tokens)
                colourCounts = narrowed.colour; typeCounts = narrowed.type; inScope = narrowed.files.count
            })
            return (page, colourCounts, typeCounts, unfiltered, inScope)
        }
        let page = worked.page
        let colourCounts = worked.colour, typeCounts = worked.type
        let unfiltered = worked.unfiltered, inScope = worked.inScope
        let items: [JSONValue] = page.files.map { file in
            var o: [String: JSONValue] = [
                "id": .string(file.id), "name": .string(file.title),
                "folder": .string(Self.folderPath(file.groupName)),
                "favorite": .bool(file.isFavourite),
                "thumb": .bool(thumbnail(for: file) != nil),
            ]
            if let c = file.category, !c.isEmpty { o["category"] = .string(c) }
            if let t = file.tags, !t.isEmpty { o["tags"] = .array(t.map(JSONValue.string)) }
            if let m = file.material ?? file.parsed?.filamentType, !m.isEmpty { o["material"] = .string(m) }
            let ext = Self.libraryExt(file)
            if !ext.isEmpty { o["ext"] = .string(ext) }
            if let size = file.sourceFile?.size, size > 0 { o["size"] = .number(size) }
            // With what the jobs say (`LibraryFile.printed`), as
            // `lib/lan-library.js` itemOf sends it; a model no job names is
            // sent exactly as its record stands.
            if file.printed != nil || file.timesPrinted != nil { o["timesPrinted"] = .number(Double(file.printCount)) }
            if let d = file.printedLast, !d.isEmpty { o["lastPrinted"] = .string(d) }
            if let notes = file.testedNotes, !notes.isEmpty { o["testedNotes"] = .string(notes) }
            // Figures from an older version's bytes are not sent as this
            // model's (beta.8 review M1): the phone asks for an estimate,
            // which comes back `exact: false`. `lib/lan-library.js` itemOf.
            let stale = file.figuresStale
            let mins = stale ? 0 : file.parsed?.printTimeMins ?? 0, grams = stale ? 0 : file.parsed?.filamentGrams ?? 0
            o["printTimeMins"] = mins > 0 ? .number(mins) : .null
            o["grams"] = grams > 0 ? .number(grams) : .null
            let plates = stale ? [] : plates(of: file)
            if plates.count > 1 {
                o["plates"] = .array(plates.map { p in
                    var row: [String: JSONValue] = ["index": .number(Double(p.index)),
                                                    "printTimeMins": .number(p.minutes), "grams": .number(p.grams)]
                    if let name = p.name, !name.isEmpty { row["name"] = .string(name) }
                    return .object(row)
                })
            }
            let colours: [JSONValue] = file.palette.compactMap { c in
                guard let hex = c.hex, !hex.isEmpty else { return nil }
                var row: [String: JSONValue] = ["hex": .string(hex)]
                if let g = c.grams, g > 0 { row["grams"] = .number(g) }
                return .object(row)
            }
            if !colours.isEmpty { o["colors"] = .array(colours) }
            // The swap count and whether a slicer counted it, as the record
            // holds them (`lib/lan-library.js` itemOf, #2515), so the phone
            // says "about N swaps" the way this Mac's card does. Left out
            // when the record has none; never guessed here.
            if let swaps = file.swapCount, swaps >= 0 { o["swapCount"] = .number(Double(swaps)) }
            if let known = file.swapsKnown { o["swapsKnown"] = .bool(known) }
            let measurable = Self.phoneMeasurable.contains(ext)
            // No figure, no plates (above, `LibraryFile.read`) and nothing to ask for.
            let several = file.severalFiles
            if several > 0 { o["files"] = .number(Double(several)) }
            o["estimable"] = .bool(several == 0 && ((mins > 0 && grams > 0) || estimates[file.id] != nil
                                   || (measurable && libraryFileOnDisk(file) != nil)))
            return .object(o)
        }
        return .object([
            "total": .number(Double(page.total)), "offset": .number(Double(max(0, offset))),
            "folders": .array(page.folders.map {
                .object(["path": .string($0.path), "name": .string($0.name), "count": .number(Double($0.count))])
            }),
            // "26 of 312": the models in scope that pass both menus, of all
            // in scope. `total` pages `items`, which in a folder is only the
            // models filed directly in it.
            "matchedTotal": .number(Double(inScope)),
            "unfilteredTotal": .number(Double(unfiltered)),
            // An older Mac sends no `facets`; that is how a phone knows not
            // to draw the two menus (docs/LAN_API.md).
            "facets": .object([
                "colour": .object(colourCounts.mapValues { .number(Double($0)) }),
                "type": .object(typeCounts.mapValues { .number(Double($0)) }),
            ]),
            "items": .array(items),
        ])
    }

    /// `GET /api/library/{id}/thumb`: the picture's bytes and type, or nil.
    func phoneLibraryThumb(_ id: String) async -> (Data, String)? {
        guard let file = libraryFile(id: id), let source = thumbnail(for: file) else { return nil }
        switch source {
        case .inlineData(let uri):
            // `data:image/jpeg;base64,…`
            guard let comma = uri.firstIndex(of: ","), uri.hasPrefix("data:") else { return nil }
            let head = uri[uri.index(uri.startIndex, offsetBy: 5)..<comma]
            let mime = head.split(separator: ";").first.map(String.init) ?? "image/jpeg"
            guard let data = Data(base64Encoded: String(uri[uri.index(after: comma)...])) else { return nil }
            return (data, mime)
        case .file(let url):
            let data: Data? = await withCheckedContinuation { done in
                LanServer.measureQueue.async { done.resume(returning: try? Data(contentsOf: URL(fileURLWithPath: url.path))) }
            }
            guard let data else { return nil }
            let mime = switch url.pathExtension.lowercased() {
            case "png": "image/png"
            case "webp": "image/webp"
            default: "image/jpeg"
            }
            return (data, mime)
        }
    }

    /// `POST /api/library/{id}/estimate`: the status and body.
    func phoneLibraryEstimate(_ id: String, plate: Int?, qty: Int) async -> (Int, String) {
        func refuse(_ status: Int, _ reason: String) -> (Int, String) {
            (status, #"{"ok":false,"reason":"\#(reason)"}"#)
        }
        guard let file = libraryFile(id: id), !file.isArchived else { return refuse(404, "not-found") }
        if let plate, !recordedPlates(of: file).contains(where: { $0.index == plate }) { return refuse(404, "not-found") }
        // Before anything is measured: the mesh on disk is the first file's.
        if file.severalFiles > 0 {
            return (200, #"{"ok":false,"reason":"\#(SeveralFiles.reason)","files":\#(file.severalFiles)}"#)
        }
        // The calculator path says what went wrong on the window. A phone's
        // question is not the shop's screen: put back what it showed.
        let shown = productProblem
        defer { productProblem = shown }

        var calc = await calculator(for: file, plate: plate)
        if calc == nil, plate == nil, estimates[file.id] == nil {
            // Nothing sliced it and nothing has measured it: measure the file
            // in the library folder, as the intake form measures an upload.
            let ext = Self.libraryExt(file)
            guard let url = libraryFileOnDisk(file) else { return refuse(409, "no-file") }
            guard Self.phoneMeasurable.contains(ext) else { return refuse(415, "unsupported") }
            let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            guard size <= Self.phoneMeasureLimit else { return refuse(413, "too-large") }
            // Asked BEFORE the read below, which is what makes a drive fetch it.
            let wasOnline = linkedIsOnline(url)
            // Handed back to the drive here unless `rememberMeasured` took the
            // file on — whatever went wrong between, a price asked from the
            // phone does not leave a drive's model downloaded (alpha.84 review).
            var handedOn = false
            let evict = linkedEvict
            defer { if wasOnline, !handedOn { Task { await PinWork.run { evict(url) } } } }
            let measured: (volume: Double, area: Double, x: Double, y: Double, z: Double)? =
                await withCheckedContinuation { done in
                    LanServer.measureQueue.async {
                        let m = try? Zip.$inflateBudget.withValue(LanServer.maxInflate) {
                            try Mesh.readGeometry(url, ext: ext)
                        }
                        guard let m, m.volumeMm3 > 0 else { done.resume(returning: nil); return }
                        var area = 0.0
                        if size <= LanServer.maxRiskBytes, let walked = try? Mesh.overhangs(of: url),
                           case .number(let a)? = walked["totalAreaMm2"], a > 0 { area = a }
                        done.resume(returning: (m.volumeMm3, area, m.x, m.y, m.z))
                    }
                }
            guard let measured, let engine else { return refuse(200, "no-numbers") }
            let input = KhaytEngine.MeshInput(volumeMm3: measured.volume, areaMm2: measured.area,
                                              bbox: (x: measured.x, y: measured.y, z: measured.z))
            if let estimate = (try? await engine.estimateMeshes([input], settings: settingsDict,
                                                                orders: orderRows))?.first ?? nil {
                // The library shows this figure too, until the next load works
                // the figures out again: it is the one the Mac would measure.
                estimates[file.id] = estimate
                calc = await calculator(for: file, plate: plate)
                if rememberMeasured(file, at: url, wasOnline: wasOnline) { handedOn = true }
            }
        }
        guard let calc else {
            return libraryFileOnDisk(file) == nil && estimates[file.id] == nil
                ? refuse(409, "no-file") : refuse(200, "no-numbers")
        }
        calc.qty = max(1, min(1000, qty))
        await calc.recompute(self)
        guard let total = calc.quoted?.total, total > 0 else { return refuse(200, "no-price") }
        let source = calc.filled?.source ?? .estimated
        let answer: [String: JSONValue] = [
            "ok": .bool(true), "price": .number(total), "currency": .string(currency),
            "qty": .number(Double(calc.qty)),
            "grams": .number(calc.gramsValue), "hours": .number(calc.hoursValue),
            "exact": .bool(source == .sliced),
            // A slice is always stood behind; a measured mesh only when the
            // estimator says its shell model describes it.
            "reliable": .bool(source == .sliced || !(estimates[file.id]?.shellUnreliable ?? false)),
        ]
        let body = (try? String(decoding: JSONEncoder().encode(JSONValue.object(answer)), as: UTF8.self)) ?? "{}"
        return (200, body)
    }

    /// The phone's measurement, kept: written to the book the way a model
    /// brought down by hand is (`fillDownloaded`), so a model is fetched and
    /// measured once rather than on every price asked — and handed back to
    /// its drive when it was online only, so pricing from the phone leaves
    /// the disk as it found it (`OnlineMeasure`). Best-effort, in the
    /// background: the phone has its answer already.
    /// True when it took the file on (and will hand it back to its drive).
    /// One at a time: a write still going means this model is measured again
    /// the next time it is priced, not that a second whole read runs beside it.
    @discardableResult
    func rememberMeasured(_ file: LibraryFile, at url: URL, wasOnline: Bool) -> Bool {
        guard (file.geometryKey ?? "").isEmpty, phoneMeasureWriting == false, let build = source.build,
              StoreLock.weOwnIt(build), let engine, let roots = libraryRoots else { return false }
        // A linked model's picture goes in its vault folder, never the shop's.
        let pictures = file.externalPath.map { _ in Self.vaultFolder(file.id, roots: roots) }
        let evict = linkedEvict
        phoneMeasureWriting = true
        phoneMeasureWrite = Task {
            defer { phoneMeasureWriting = false }
            if let pictures { try? FileManager.default.createDirectory(at: pictures, withIntermediateDirectories: true) }
            // lock: system — a model the library already lists, measured for a phone's price.
            _ = try? await Self.fillDownloaded(id: file.id, file: url, pictures: pictures, storeURL: build.storeURL,
                                               engine: engine, owns: { StoreLock.weOwnIt(build) },
                                               whoHasIt: { StoreLock.describe(StoreLock.verdict(for: build)) })
            if wasOnline { await PinWork.run { evict(url) } }
        }
        return true
    }
}
