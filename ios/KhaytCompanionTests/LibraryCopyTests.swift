import KhaytCore
import XCTest
@testable import KhaytCompanion

/// The library away from the shop: what the phone keeps of `printFiles` from
/// a cloud pull, and the price it works out from it.
final class LibraryCopyTests: XCTestCase {
    private func record(_ json: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
    }

    func testSlimKeepsWhatAPriceNeedsAndDropsTheRest() throws {
        let row = try record(#"""
        {"id":"PF-1","rev":4,"name":"Lantern","folder":"Home","parsed":{"printTimeMins":318,"filamentGrams":154},
         "geometryKey":"1200:52000.5:80x80x120","riskAnalysis":{"totalAreaMm2":18000.25,"overhangs":[1,2,3]},
         "thumbnail":"data:image/png;base64,AAAA","userPhoto":"x","contentHash":"abc"}
        """#)
        guard case .object(let o)? = LibraryCopy.slim(row) else { return XCTFail("kept nothing") }
        XCTAssertEqual(o["areaMm2"], .number(18000.25), "the surface area the overhang check paid for")
        XCTAssertNil(o["riskAnalysis"])
        XCTAssertNil(o["thumbnail"], "pictures stay on the Mac")
        XCTAssertNil(o["contentHash"])
        XCTAssertEqual(o["rev"], .number(4), "rev, so cloud changes fold in by the sync's rule")
        XCTAssertNil(LibraryCopy.slim(try record(#"{"name":"no id"}"#)))
    }

    /// A model joined from several parts, as a computer writes one
    /// (`library-parts-rule.md`). The phone's copy drops what says which part
    /// is which, so a record sent back would cost the shop its parts: it never
    /// goes, even with one in the book and a removal of one beside it. Read as
    /// it is today it has several files, so no price is made up for it.
    func testAModelJoinedFromPartsIsNeverSentBackAndHasNoPrice() async throws {
        let joined = try record(#"""
        {"id":"M","rev":2,"name":"Drone","parsed":{"printTimeMins":60,"filamentGrams":20},
         "files":[{"partId":"A","at":{"record":"A"},"filename":"A.stl"},
                  {"partId":"B","at":{"record":"B"},"filename":"B.stl","qty":2}],
         "sourceFile":{"partId":"A","at":{"record":"A"},"filename":"A.stl"},
         "join":{"run":"r1","at":"2026-12-28T10:00:00.000Z"}}
        """#)
        let engine = try KhaytEngine()
        let row = try XCTUnwrap(LibraryCopy.slim(joined))
        XCTAssertEqual(SeveralFiles.count(row), 2, "both parts are still counted")
        let priced = await LibraryCopy.figures(row, plate: nil, engine: engine, settings: [:], orders: [])
        XCTAssertNil(priced)

        let server = try record(#"{"clients":[{"id":"C","rev":1,"name":"Sara"}],"printFiles":[{"id":"M","rev":2,"name":"Drone"},{"id":"N","rev":1}],"tombstones":[]}"#)
        guard case .object(let before) = server, case .object(var slim) = row else { return XCTFail("no book") }
        slim["name"] = .string("Drone 2"); slim["rev"] = .number(3)
        var now = before
        now["clients"] = .array([.object(["id": .string("C"), "rev": .number(2), "name": .string("Sarah")])])
        now["printFiles"] = .array([.object(slim)])
        now["tombstones"] = .array([.object(["collection": .string("printFiles"), "id": .string("N"), "rev": .number(2)])])
        XCTAssertEqual(BookReader.neverSentEdits(local: now, server: before), ["printFiles"], "said to a developer")
        XCTAssertEqual(BookReader.neverSentEdits(local: before, server: before), [])
        let out = try await BookReader.outbox(engine, local: now, server: before)
        XCTAssertEqual(BookReader.sentKeys(of: out), ["clients/C"], "the customer goes, the library does not")
    }

    func testANewVersionTheMacHasNotMeasuredIsNotPricedFromTheOldOne() async throws {
        let engine = try KhaytEngine()
        let fresh = #"{"id":"PF-1","name":"Lantern","parsed":{"printTimeMins":318,"filamentGrams":154,"plates":[{"index":1,"printTimeMins":100,"filamentGrams":50},{"index":2,"printTimeMins":218,"filamentGrams":104}]},"geometryKey":"1200:52000.5:80x80x120"}"#
        let stale = fresh.replacingOccurrences(of: #""name":"Lantern""#, with: #""name":"Lantern","figuresStaleFor":"sha-of-v2""#)
        guard let row = LibraryCopy.slim(try record(stale)) else { return XCTFail("kept nothing") }

        let item = try XCTUnwrap(LibraryCopy.item(row))
        XCTAssertTrue(item.figuresStale)
        XCTAssertFalse(item.estimable)
        XCTAssertNil(item.printTimeMins, "the old file's time is not shown as this one's")
        XCTAssertNil(item.grams)
        XCTAssertTrue(item.plates.isEmpty)
        let priced = await LibraryCopy.figures(row, plate: nil, engine: engine, settings: [:], orders: [])
        XCTAssertNil(priced, "neither the old slicer figures nor the old shape")

        // Measured again on the Mac: the field goes, and the model prices as before.
        let back = try XCTUnwrap(LibraryCopy.item(try XCTUnwrap(LibraryCopy.slim(try record(fresh)))))
        XCTAssertFalse(back.figuresStale)
        XCTAssertEqual(back.grams, 154)
        XCTAssertTrue(back.estimable)
    }

    /// The desktop's cases for a print of several files (#3573): how many, what
    /// a phone shows, and when no price is given. Read through the phone's own
    /// cut, so a field the copy drops fails here.
    func testAPrintOfSeveralFilesIsNotKnownAsTheDesktopSays() async throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let all = try record(String(contentsOf: root.appending(path: "test/fixtures/several-files-vectors.json"), encoding: .utf8))
        guard case .object(let o) = all, case .array(let cases)? = o["cases"] else { return XCTFail("no cases") }
        XCTAssertGreaterThanOrEqual(cases.count, 13)
        let engine = try KhaytEngine()
        for one in cases {
            guard case .object(let c) = one, case .string(let name)? = c["name"], let rec = c["rec"],
                  case .number(let files)? = c["files"], case .object(let phone)? = c["phone"],
                  case .object(let quote)? = c["quote"], let row = LibraryCopy.slim(rec) else { return XCTFail("a case the test cannot read") }
            XCTAssertEqual(Double(SeveralFiles.count(row)), files, name)
            let item = try XCTUnwrap(LibraryCopy.item(row), name)
            func number(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n } else { return nil } }
            XCTAssertEqual(item.files.map(Double.init), number(phone["files"]), name)
            XCTAssertEqual(item.printTimeMins, number(phone["printTimeMins"]), name)
            XCTAssertEqual(item.grams, number(phone["grams"]), name)
            XCTAssertEqual(Double(item.plates.count), number(phone["plates"]), name)
            if files > 0 { XCTAssertFalse(item.estimable, name) }
            let plate = number(c["plate"]).map { Int($0) }
            let figures = await LibraryCopy.figures(row, plate: plate, engine: engine, settings: [:], orders: [])
            XCTAssertEqual(figures == nil, quote["ok"] == .bool(false), name)
            if let figures {
                XCTAssertEqual(figures.grams, try XCTUnwrap(number(quote["grams"])), accuracy: 0.001, name)
                XCTAssertEqual(figures.hours, try XCTUnwrap(number(quote["hours"])), accuracy: 0.01, name)
            }
        }
    }

    /// Small, with the figures the apps agreed on, by name: a path, a note or
    /// a link on a file stays off the phone, however short.
    func testAFileKeepsItsAgreedFiguresAndNothingElse() throws {
        let row = try record(#"""
        {"id":"PF-1","createdAt":1767323045123.5,"swapCount":4,"swapsKnown":true,"files":[
          {"filename":"head.stl","originalName":"head.stl","size":120000,"ext":"stl","kind":"model",
           "thumbnail":"data:image/png;base64,\#(String(repeating: "A", count: 90))","notes":["x"]},
          {"filename":"arm-\#(String(repeating: "b", count: 60)).stl","originalName":"Arm.stl","kind":"model","qty":2,"filamentGrams":12.5,"printTimeMins":31,"figuresFrom":"slicer","filamentType":"PLA",
           "contentHash":"\#(String(repeating: "c", count: 64))","figuresFor":"\#(String(repeating: "d", count: 64))","notInventedYet":7,"externalPath":"/Volumes/A/b.stl","shareToken":"abc123","note":"for Sara","hidden":true,
           "parsed":{"printTimeMins":30,"filamentGrams":11,"filamentType":"PLA","plates":[1,2]}},
          null,{"size":5},"arm.gcode"]}
        """#)
        guard case .object(let o)? = LibraryCopy.slim(row) else { return XCTFail("kept nothing") }
        XCTAssertEqual(o["createdAt"], .number(1767323045123.5), "for Newest first")
        XCTAssertEqual(o["swapCount"], .number(4))
        XCTAssertEqual(o["swapsKnown"], .bool(true))
        XCTAssertEqual(o["files"], .array([
            .object(["filename": .string("head.stl"), "ext": .string("stl"), "kind": .string("model")]),
            .object(["filename": .string("arm-\(String(repeating: "b", count: 60)).stl"), "originalName": .string("Arm.stl"),
                     "kind": .string("model"), "qty": .number(2), "filamentGrams": .number(12.5), "printTimeMins": .number(31),
                     "figuresFrom": .string("slicer"), "filamentType": .string("PLA"),
                     "contentHash": .string(String(repeating: "c", count: 64)), "figuresFor": .string(String(repeating: "d", count: 64))]),
        ]))
        XCTAssertEqual(LibraryCopy.slim(.object(o)), .object(o), "cut again, the same: a change folds into what is kept")
        let item = try XCTUnwrap(LibraryCopy.item(.object(o)))
        XCTAssertEqual(item.swapCount, 4, "the swaps show away from the shop too")
        for (sent, kept) in [("[2]", JSONValue.bool(false)), (#"{"n":2}"#, .bool(false)), (#""two of these""#, .bool(false)),
                             ("0", .number(0)), ("2.5", .number(2.5))] {
            let file = try XCTUnwrap(LibraryCopy.slimFile(try record(#"{"filename":"a.stl","qty":\#(sent)}"#)))
            XCTAssertEqual(file, .object(["filename": .string("a.stl"), "qty": kept]),
                           "a wrong quantity must not read as a missing one, which is 1")
            XCTAssertEqual(LibraryCopy.slimFile(file), file)
        }
        // A list that is not one breaks nothing.
        XCTAssertEqual(SeveralFiles.count(try record(#"{"id":"x","files":{"filename":"a"}}"#)), 0)
        XCTAssertNotNil(LibraryCopy.item(try XCTUnwrap(LibraryCopy.slim(try record(#"{"id":"x","name":"X","files":"soon"}"#)))))
    }

    func testTheGeometryKeyReadsAsVolumeAndBox() {
        XCTAssertEqual(LibraryCopy.mesh("4295525:3487958.9:1141.57x757.09x207.37"),
                       .init(volume: 3487958.9, x: 1141.57, y: 757.09, z: 207.37))
        XCTAssertNil(LibraryCopy.mesh("12:0:1x1x1"), "no volume, nothing to estimate")
        XCTAssertNil(LibraryCopy.mesh("12:50:1x1"))
        XCTAssertNil(LibraryCopy.mesh(nil))
    }

    func testAKeptModelReadsAsTheMacSendsOne() throws {
        let unsliced = try XCTUnwrap(LibraryCopy.item(try record(#"""
        {"id":"PF-2","name":" ","originalName":"Bracket-v2.STL","geometryKey":"10:5000:40x20x10","tags":["parts"]}
        """#)))
        XCTAssertEqual(unsliced.name, "Bracket-v2.STL", "no title: the file's name")
        XCTAssertEqual(unsliced.ext, "stl")
        XCTAssertTrue(unsliced.estimable, "measured, so it can be priced from its shape")
        XCTAssertFalse(unsliced.thumb)

        let sliced = try XCTUnwrap(LibraryCopy.item(try record(#"""
        {"id":"PF-3","name":"Vase","sourceFile":{"ext":"3mf"},
         "parsed":{"printTimeMins":214,"filamentGrams":52,"plates":[{"index":1,"name":"A","printTimeMins":100,"filamentGrams":20}]}}
        """#)))
        XCTAssertEqual(sliced.grams, 52)
        XCTAssertEqual(sliced.plates.first?.grams, 20)
        XCTAssertTrue(sliced.estimable)

        let neither = try XCTUnwrap(LibraryCopy.item(try record(#"{"id":"PF-4","name":"Mystery.step"}"#)))
        XCTAssertFalse(neither.estimable)
    }

    func testTheSlicersFiguresComeFirstAndAPlateUsesItsOwn() async throws {
        let engine = try KhaytEngine()
        let row = try record(#"""
        {"id":"PF-5","name":"Lantern","material":"PLA Silk","geometryKey":"10:999999:200x200x200",
         "parsed":{"printTimeMins":318,"filamentGrams":154,"filamentType":"PLA",
                   "plates":[{"index":1,"name":"Body","printTimeMins":205,"filamentGrams":112},
                             {"index":2,"name":"Cap","printTimeMins":113,"filamentGrams":42}]}}
        """#)
        let whole = try await XCTUnwrapAsync(await LibraryCopy.figures(row, plate: nil, engine: engine, settings: [:], orders: []))
        XCTAssertEqual(whole.grams, 154)
        XCTAssertEqual(whole.hours, 5.3, accuracy: 0.001)
        XCTAssertTrue(whole.exact, "sliced, not the shape")
        let cap = try await XCTUnwrapAsync(await LibraryCopy.figures(row, plate: 2, engine: engine, settings: [:], orders: []))
        XCTAssertEqual(cap.grams, 42)
        XCTAssertEqual(cap.hours, 113.0 / 60, accuracy: 0.001)
        let missing = await LibraryCopy.figures(row, plate: 9, engine: engine, settings: [:], orders: [])
        XCTAssertNil(missing, "no such plate")
    }

    func testAnUnslicedModelIsPricedFromItsShapeAsTheMacWould() async throws {
        let engine = try KhaytEngine()
        let row = try record(#"{"id":"PF-6","name":"Cube","geometryKey":"12:64000:40x40x40","areaMm2":9600}"#)
        let here = try await XCTUnwrapAsync(await LibraryCopy.figures(row, plate: nil, engine: engine, settings: [:], orders: []))
        // The Mac's own call on the same fields (`LoadFigures.meshInputs`).
        let macs = try await engine.estimateMeshes(
            [KhaytEngine.MeshInput(volumeMm3: 64000, areaMm2: 9600, bbox: (x: 40, y: 40, z: 40))],
            settings: [:], orders: [])
        let mac = try XCTUnwrap(macs.first ?? nil)
        XCTAssertEqual(here.grams, mac.grams)
        XCTAssertEqual(here.hours, mac.hours)
        XCTAssertFalse(here.exact)
        XCTAssertEqual(here.reliable, !mac.shellUnreliable)
        let plate = await LibraryCopy.figures(row, plate: 1, engine: engine, settings: [:], orders: [])
        XCTAssertNil(plate, "one plate's share of a shape is not known")
    }

    func testTheSpoolIsTheModelsMaterialElseTheFirstWithAPrice() {
        func spool(_ id: String, _ material: String, _ cost: Double?) -> CalculatorShelf.Spool {
            .init(costing: .init(id: id, material: material, cost: cost, spoolWeight: 1000, color: nil), label: id, hex: nil)
        }
        let shelf = [spool("A", "PETG", nil), spool("B", "PETG", 25), spool("C", "PLA", 20)]
        XCTAssertEqual(LibraryCopy.spool(for: "PLA Silk", among: shelf)?.id, "C")
        XCTAssertEqual(LibraryCopy.spool(for: "petg", among: shelf)?.id, "B", "one with a price")
        XCTAssertEqual(LibraryCopy.spool(for: "Nylon", among: shelf)?.id, "B", "the first with a price")
        XCTAssertNil(LibraryCopy.spool(for: "PLA", among: [spool("A", "PLA", nil)]))
    }

    func testCloudChangesAndDeletionsFoldIntoTheCopy() async throws {
        let engine = try KhaytEngine()
        let rows = LibraryCopy.slimAll(try record(#"""
        [{"id":"PF-a","rev":1,"name":"Old title"},{"id":"PF-b","rev":1,"name":"Gone soon"}]
        """#))
        let delta = try JSONDecoder().decode([String: JSONValue].self, from: Data(#"""
        {"deltas":[{"collection":"printFiles","record":{"id":"PF-a","rev":2,"name":"New title","riskAnalysis":{"totalAreaMm2":5}}},
                   {"collection":"printFiles","record":{"id":"PF-c","rev":1,"name":"Added"}}],
         "tombstones":[{"id":"PF-b","collection":"printFiles","rev":2,"deletedAt":"2026-10-19T00:00:00Z"}]}
        """#.utf8))
        let folded = try await engine.foldDeltas(base: ["printFiles": .array(rows), "tombstones": .array([])], deltas: [delta])
        let items = LibraryCopy.items(LibraryCopy.slimAll(folded.store["printFiles"]))
        XCTAssertEqual(Set(items.map(\.id)), ["PF-a", "PF-c"])
        XCTAssertEqual(items.first { $0.id == "PF-a" }?.name, "New title")
        guard case .array(let kept)? = folded.store["printFiles"],
              case .object(let a)? = LibraryCopy.slimAll(.array(kept)).first(where: { if case .object(let o) = $0 { return o["id"] == .string("PF-a") } else { return false } })
        else { return XCTFail("PF-a missing") }
        XCTAssertEqual(a["areaMm2"], .number(5), "slimmed again after the fold")
    }

    func testAModelArchivedOnTheMacLeavesTheCopyAndComesBackWithIt() async throws {
        let engine = try KhaytEngine()
        let rows = LibraryCopy.slimAll(try record(#"""
        [{"id":"PF-a","rev":1,"name":"Lamp"},{"id":"PF-b","rev":1,"name":"Shelved","archivedAt":"2026-10-12T09:30:00.000Z"},
         {"id":"PF-c","rev":1,"name":"Kept","archivedAt":""}]
        """#))
        XCTAssertEqual(LibraryCopy.items(rows).map(\.id), ["PF-a", "PF-c"], "an empty archivedAt is not archived")

        func fold(_ base: [JSONValue], _ json: String) async throws -> [JSONValue] {
            let delta = try JSONDecoder().decode([String: JSONValue].self, from: Data(json.utf8))
            let folded = try await engine.foldDeltas(base: ["printFiles": .array(base), "tombstones": .array([])], deltas: [delta])
            return LibraryCopy.slimAll(folded.store["printFiles"])
        }
        let archived = try await fold(rows, #"""
        {"deltas":[{"collection":"printFiles","record":{"id":"PF-a","rev":2,"name":"Lamp","archivedAt":"2026-10-26T08:00:00.000Z"}}]}
        """#)
        XCTAssertEqual(LibraryCopy.items(archived).map(\.id), ["PF-c"])
        let back = try await fold(archived, #"""
        {"deltas":[{"collection":"printFiles","record":{"id":"PF-a","rev":3,"name":"Lamp"}}]}
        """#)
        XCTAssertEqual(Set(LibraryCopy.items(back).map(\.id)), ["PF-a", "PF-c"])
    }
}

private func XCTUnwrapAsync<T>(_ value: T?, file: StaticString = #filePath, line: UInt = #line) async throws -> T {
    try XCTUnwrap(value, file: file, line: line)
}
