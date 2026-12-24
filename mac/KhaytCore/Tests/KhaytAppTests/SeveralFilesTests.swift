import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// A print of several files has no known weight, time or price on this Mac: not
/// from the first file's slice, not from its plate, not from its mesh.
/// `test/fixtures/several-files-vectors.json` is the desktop's own answer.
@MainActor
struct SeveralFilesTests {
    typealias Row = [String: JSONValue]
    static let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    static func cases() throws -> [Row] {
        let data = try Data(contentsOf: repo.appending(path: "test/fixtures/several-files-vectors.json"))
        guard case .object(let all) = try JSONDecoder().decode(JSONValue.self, from: data),
              case .array(let rows)? = all["cases"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { o } else { nil } }
    }
    static func number(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { n } else { nil } }
    static func object(_ v: JSONValue?) -> Row { if case .object(let o)? = v { o } else { [:] } }
    static func text(_ v: JSONValue?) -> String { if case .string(let s)? = v { s } else { "" } }
    static func positive(_ v: Double?) -> Double? { (v ?? 0) > 0 ? v : nil }

    /// The sample shop with this record in place of one of its models, and an
    /// estimate of its mesh on hand: the figure that must not be used.
    static func shop(_ rec: Row) async throws -> (Shop, LibraryFile) {
        let shop = Shop()
        await shop.load(.sample)
        let id = "PF-sample-dallah"
        let estimate = try #require(shop.estimates.values.first { $0.grams > 0 && $0.hours > 0 })
        shop.showEdit([id]) { r in
            var next = rec
            next["id"] = .string(id)
            r = next
        }
        shop.estimates[id] = estimate
        return (shop, try #require(shop.files.first { $0.id == id }))
    }

    @Test("the count, the part, the phone's row and the library's figures, as the desktop has them")
    func vectors() async throws {
        let engine = try KhaytEngine()
        let all = try Self.cases()
        #expect(all.count >= 13)
        for c in all {
            let name = Self.text(c["name"]), rec = Self.object(c["rec"])
            let files = Int(Self.number(c["files"]) ?? -1)
            #expect(SeveralFiles.count(.object(rec)) == files, "\(name)")

            let patch = try await engine.partFieldsFromFile(.object(rec))
            let part = Self.object(c["part"])
            #expect(patch.files == files, "\(name)")
            #expect(Self.number(patch.fields["printWeight"]) == Self.number(part["printWeight"]), "\(name)")
            #expect(Self.number(patch.fields["printTime"]) == Self.number(part["printTime"]), "\(name)")

            let file = try LibraryFile.read(JSONEncoder().encode(JSONValue.object(rec)), with: JSONDecoder())
            #expect(file.severalFiles == files, "\(name)")
            let facts = LibraryFacts.sliced(file), ranges = Self.object(c["ranges"])
            #expect(facts.minutes == Self.number(ranges["minutes"]), "\(name)")
            #expect(facts.grams == Self.number(ranges["grams"]), "\(name)")
            let phone = Self.object(c["phone"])
            #expect(Self.positive(file.parsed?.printTimeMins) == Self.number(phone["printTimeMins"]), "\(name)")
            #expect(Self.positive(file.parsed?.filamentGrams) == Self.number(phone["grams"]), "\(name)")
            if files > 0 { #expect(file.palette.allSatisfy { $0.grams == nil }, "\(name)") }
        }
    }

    @Test("a part, a plate, a job and a quote refuse it before any estimate, and say why")
    func refusedBeforeAnyEstimate() async throws {
        for c in try Self.cases() where (Self.number(c["files"]) ?? 0) > 0 {
            let name = Self.text(c["name"])
            let (shop, file) = try await Self.shop(Self.object(c["rec"]))
            let why = shop.severalFilesText(file.severalFiles)
            #expect(why.contains(String(file.severalFiles)), "the shared sentence: \(why)")
            for plate in [nil, 1, 2] as [Int?] {
                let made = try #require(await shop.modelPart(from: file, plate: plate))
                #expect(made.part["printWeight"] == nil, "\(name), plate \(plate ?? 0)")
                #expect(made.part["printTime"] == nil, "\(name), plate \(plate ?? 0)")
                #expect(made.part["plate"] == nil, "\(name)")
                #expect(made.estimated.isEmpty)
                #expect(made.files == file.severalFiles)
                #expect(made.note?.contains(why) == true, "\(name): \(made.note ?? "")")
                let calc = CalculatorModel()
                let said = await calc.fillFromModel(file, plate: plate, shop: shop)
                #expect(said == why, "\(name)")
            }
            #expect(shop.plates(of: file).isEmpty, "\(name)")
            // The estimate still on hand is read by nobody.
            #expect(shop.estimates[file.id] != nil && shop.estimate(of: file) == nil, "\(name)")
            let total = Shop.totals([file], estimates: shop.estimates, onlineOnly: { _ in false }, present: { _ in true })
            #expect(total.hours == 0 && total.grams == 0 && total.withFigures == 0, "\(name)")
            #expect(shop.libraryFacts(file).grams == nil, "\(name)")
            let job = await shop.jobFromModels([file], asQuote: true)
            #expect(job == nil, "\(name)")
            #expect(shop.productProblem?.contains(why) == true, "\(name)")
        }
    }

    @Test("the phone gets no figure and no estimate for it; a plate that is not there is still not found")
    func phone() async throws {
        let c = try #require(try Self.cases().first { Self.text($0["name"]) == "several files, one with plates" })
        let (shop, file) = try await Self.shop(Self.object(c["rec"]))
        for plate in [nil, 2] as [Int?] {
            let (status, body) = await shop.phoneLibraryEstimate(file.id, plate: plate, qty: 1)
            #expect(status == 200)
            #expect(body == #"{"ok":false,"reason":"several-files","files":2}"#)
        }
        let missing = await shop.phoneLibraryEstimate(file.id, plate: 9, qty: 1)
        #expect(missing.0 == 404)

        let page = Self.object(await shop.phoneLibrary(q: file.title, folder: "", offset: 0, limit: 50))
        guard case .array(let items)? = page["items"] else { Issue.record("no items"); return }
        let item = try #require(items.map { Self.object($0) }.first { $0["id"] == .string(file.id) })
        #expect(item["files"] == .number(2))
        #expect(item["estimable"] == .bool(false))
        #expect(item["grams"] == .null)
        #expect(item["printTimeMins"] == .null)
        #expect(item["plates"] == nil)
    }

    @Test("a mesh of several files is never estimated, and one file still is")
    func neverEstimated() throws {
        func file(_ names: [String]) throws -> LibraryFile {
            let rows = names.map { #"{"filename":"\#($0)"}"# }.joined(separator: ",")
            let json = #"{"id":"a","name":"a","geometryKey":"12:1000:10x10x10","sourceFile":{"filename":"head.stl"},"files":[\#(rows)]}"#
            return try LibraryFile.read(Data(json.utf8), with: JSONDecoder())
        }
        #expect(LoadFigures.meshInputs([try file(["head.stl"])]).count == 1)
        #expect(LoadFigures.meshInputs([try file(["head.stl", "arm.stl"])]).isEmpty)
    }

    @Test("every record reaches the app through LibraryFile.read")
    func oneWayIn() throws {
        let dir = Self.repo.appending(path: "mac/KhaytCore/Sources/KhaytApp")
        for name in try FileManager.default.contentsOfDirectory(atPath: dir.path) where name.hasSuffix(".swift") {
            let source = try String(contentsOf: dir.appending(path: name), encoding: .utf8)
            let n = source.components(separatedBy: "decode(LibraryFile.self").count - 1
            #expect(n == (name == "LibraryFile.swift" ? 1 : 0), "\(name) reads a record without the several-files rule")
        }
    }
}

/// The figures leave the screen, never the book: the rule that will add the
/// files up needs the first one's. In the serialised suite that may point the
/// app at a temp book.
extension LibraryEditPerfTests {

    static func severalRow() -> [String: JSONValue] {
        func f(_ n: String) -> JSONValue { .object(["filename": .string(n), "size": .number(1000), "ext": .string("3mf")]) }
        return ["id": .string("PF-several"), "name": .string("Figure"), "rev": .number(3),
                "sourceFile": f("head.3mf"), "files": .array([f("head.3mf"), f("arm.3mf")]),
                "parsed": .object(["printTimeMins": .number(61.25), "filamentGrams": .number(20.37), "filamentType": .string("PLA"),
                                   "platesRead": .number(Shop.platesReadVersion), "costFromElsewhere": .number(4.5)]),
                "colors": .array([.object(["hex": .string("#FF0000"), "grams": .number(12.12)]),
                                  .object(["hex": .string("#0000FF"), "grams": .number(8.25)])]),
                "colorPlan": .array([.object(["hex": .string("#FF0000"), "filamentId": .string("S1"), "grams": .number(140)])])]
    }

    /// The kept fields' bytes.
    static func figureBytes(_ row: [String: JSONValue]) throws -> Data {
        let e = JSONEncoder()
        e.outputFormatting = .sortedKeys
        return try e.encode(JSONValue.object(row.filter { ["parsed", "colors", "colorPlan", "files", "sourceFile"].contains($0.key) }))
    }

    @Test("a print of several files keeps its first file's figures in the book: through an edit, a sync round and another launch")
    func severalFilesKeepTheirFigures() async throws {
        let row = Self.severalRow()
        let kept = try Self.figureBytes(row)
        try await Self.withLinkedBook([], rows: [.object(row)]) { shop, url in
            func onDisk() throws -> [String: JSONValue] {
                try #require(try diskRows(url).compactMap { if case .object(let o) = $0 { o } else { nil } }.first)
            }
            let file = try #require(shop.files.first)
            #expect(file.severalFiles == 2)
            #expect(file.parsed?.printTimeMins == nil && file.parsed?.filamentGrams == nil, "the screen has no figure")

            let edited = shop.editFiles(["PF-several"], named: "test") { r in
                r["name"] = .string("Renamed"); r["tags"] = .array([.string("gift")])
            }
            #expect(edited)
            await shop.settleLibraryWrites()
            #expect(try onDisk()["name"] == .string("Renamed"))
            #expect(try Self.figureBytes(onDisk()) == kept, "an edit took them")

            // A round in which another computer renamed it.
            var theirs = try onDisk()
            theirs["rev"] = .number(50)
            theirs["name"] = .string("Theirs")
            let report = try await CloudMergeTests.merge(into: url, from: ["printFiles": .array([.object(theirs)])])
            #expect(report.applied == 1)
            #expect(try onDisk()["name"] == .string("Theirs"))
            #expect(try Self.figureBytes(onDisk()) == kept, "a sync took them")

            await shop.load(.store(.shipped))
            #expect(try Self.figureBytes(onDisk()) == kept, "a launch took them")
            #expect(shop.files.first?.parsed?.filamentGrams == nil)
        }
    }
}

/// "Add each to the catalogue" never saves a product at a price of 0 nobody
/// typed: a new product is listed on the web store.
extension LibraryEditPerfTests {

    @Test("add each to the catalogue leaves out, and names, a model with no weight, time or price")
    func addEachNeedsAPrice() async throws {
        func model(_ name: String, _ ext: String, _ parsed: [String: JSONValue]) -> JSONValue {
            .object(["id": .string("PF-" + name), "name": .string(name), "rev": .number(1),
                     "sourceFile": .object(["filename": .string(name + "." + ext), "ext": .string(ext), "kind": .string("model")]),
                     "parsed": .object(parsed)])
        }
        let rows = [.object(Self.severalRow()), model("Bracket", "step", [:]),
                    model("OnlyTime", "3mf", ["printTimeMins": .number(60), "platesRead": .number(Shop.platesReadVersion)]),
                    model("Priced", "3mf", ["printTimeMins": .number(60), "filamentGrams": .number(30),
                                            "platesRead": .number(Shop.platesReadVersion)])]
        try await Self.withLinkedBook([], rows: rows) { shop, url in
            #expect(shop.files.count == 4)
            func products() throws -> [[String: JSONValue]] {
                let root = try JSONDecoder().decode([String: JSONValue].self, from: Data(contentsOf: url))
                guard case .array(let list)? = root["products"] else { return [] }
                return list.compactMap { if case .object(let o) = $0 { o } else { nil } }
            }
            let before = try products().count
            await shop.addEachToCatalogue(shop.files)
            let made = Array(try products())
            #expect(made.count == before + 1, "only the one with a weight and a time")
            let new = made.filter { String(describing: $0["parts"]).contains("PF-Priced") }
            #expect(new.count == 1)
            #expect((Shop.plainNumber(new.first?["basePrice"]) ?? 0) > 0)
            let said = try #require(shop.moveProblem, "the banner says nothing")
            for name in ["Figure", "Bracket", "OnlyTime"] { #expect(said.contains(name), "\(name) left out without a word") }
            #expect(!said.contains("Priced"))
            #expect(said.contains(shop.severalFilesText(2)))
            #expect(shop.productProblem == nil, "it would stand on the next product's sheet")
            #expect(shop.importNote != nil)

            // None could be added: nothing claims one was.
            await shop.addEachToCatalogue(shop.files.filter { $0.id == "PF-Bracket" })
            #expect(try products().count == before + 1)
            #expect(shop.importNote == nil)
            #expect(shop.moveProblem?.contains("Bracket") == true)

            // A weight and a time, and nothing that costs money: no price either.
            let free: [String: JSONValue] = ["printWeight": .number(10), "printTime": .number(1), "qty": .number(1), "spoolCost": .number(0),
                                             "laborRate": .number(0), "elecRate": .number(0), "wearRate": .number(0), "failureRate": .number(0)]
            let priced = await shop.hasCataloguePrice([.object(free)], margin: 0)
            #expect(!priced)
            // Labour alone makes a price that looks real; without a weight and
            // a time it is no price for the print.
            let labour: [String: JSONValue] = ["qty": .number(1), "laborRate": .number(60), "prepTime": .number(0.5), "postTime": .number(0.5)]
            let looksReal = await shop.priceProduct(parts: [.object(labour)], margin: 0, components: nil)
            #expect((looksReal?.price ?? 0) > 0)
            let labourOnly = await shop.hasCataloguePrice([.object(labour)], margin: 0)
            #expect(!labourOnly)
            // Nothing here typed a price, so none is written as typed.
            #expect(!made.contains { Shop.plainNumber($0["priceOverride"]) != nil })
        }
    }

    @Test("a save that fails stops the run, and names that model and the ones not reached")
    func failedSaveNamesTheRest() async throws {
        let shop = Shop()
        await shop.load(.sample)   // the sample cannot be written: every save fails
        let vase = try #require(shop.files.first { $0.id == "PF-sample-vase" })
        let pen = try #require(shop.files.first { $0.id == "PF-sample-arc-pen" })
        await shop.addEachToCatalogue([vase, pen])
        let said = try #require(shop.moveProblem)
        #expect(said.hasPrefix(shop.words.callIt("mac.move_sample")), "\(said)")
        #expect(said.contains(vase.title) && said.contains(pen.title), "\(said)")
        #expect(shop.importNote == nil)
        #expect(shop.productProblem == nil)
    }

    @Test("a long list of names is cut, with how many more")
    func namesAreCut() {
        #expect(Shop.namesShown(["a", "b"]) == "a, b")
        #expect(Shop.namesShown((1...14).map(String.init)).hasSuffix("12 +2"))
    }
}

/// Reading the slicer's figures again, and the colour plan.
struct SeveralFilesFiguresTests {
    @Test("reading the slicer's figures again never makes them the whole print's")
    func readAgain() async throws {
        let found: [String: JSONValue] = ["printTimeMins": .number(30), "filamentGrams": .number(9),
                                          "platesRead": .number(Shop.platesReadVersion)]
        func after(_ row: [String: JSONValue]) throws -> [String: JSONValue] {
            var book: [String: JSONValue] = ["printFiles": .array([.object(row)])]
            Shop.applySlicerFigures(["PF-several": found], extOf: ["PF-several": "3mf"], to: &book)
            guard case .array(let rows)? = book["printFiles"], case .object(let o)? = rows.first else { return [:] }
            return o
        }
        // Already read: not touched at all.
        let row = await LibraryEditPerfTests.severalRow()
        #expect(try after(row) == row)
        // Never read: the first file's are kept in the book, and still not shown as the print's.
        var never = row
        never["parsed"] = nil
        let read = try after(never)
        guard case .object(let parsed)? = read["parsed"] else { Issue.record("not kept"); return }
        #expect(parsed["filamentGrams"] == .number(9))
        let file = try LibraryFile.read(JSONEncoder().encode(JSONValue.object(read)), with: JSONDecoder())
        #expect(file.parsed?.filamentGrams == nil)
        #expect(file.parsed?.printTimeMins == nil)
        #expect(LibraryFacts.sliced(file).grams == nil)
    }

    @Test("the colour plan starts without the first file's grams, and keeps the ones the shop saved")
    func colourPlan() async throws {
        let row = await LibraryEditPerfTests.severalRow()
        let colours = ColourPlanSheet.colours(of: row)
        #expect(colours.count == 2)
        guard case .array(let saved)? = row["colorPlan"] else { Issue.record("no plan"); return }
        let plan = try await KhaytEngine().initialColourPlan(colours: colours, saved: saved, inventory: [])
        #expect(plan.map(\.grams) == [140, 0])
        // One file: as before.
        var one = row
        one["files"] = nil
        #expect(ColourPlanSheet.colours(of: one) == { if case .array(let c)? = row["colors"] { c } else { [] } }())
    }
}
