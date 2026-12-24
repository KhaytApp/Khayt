import KhaytCore
import UIKit
import XCTest
@testable import KhaytCompanion

/// The library away from the shop, at the size of a real one: read once,
/// searched in memory, and never on the main thread (library review, Dec 23
/// 2026). The book here is made up: 20,000 models in 400 folders.
@MainActor
final class LibraryShelfTests: XCTestCase {
    private nonisolated static let models = 20_000

    private final class Seen: @unchecked Sendable {
        private let lock = NSLock()
        private var steps: [(LibraryWork.Step, Bool)] = []
        func add(_ s: LibraryWork.Step, _ main: Bool) { lock.lock(); steps.append((s, main)); lock.unlock() }
        func count(_ s: LibraryWork.Step) -> Int { lock.lock(); defer { lock.unlock() }; return steps.filter { $0.0 == s }.count }
        var onMain: Int { lock.lock(); defer { lock.unlock() }; return steps.filter(\.1).count }
    }

    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings!
    private var saved: (String, Int, String, Bool, Bool)!
    private var seen: Seen!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "shelf-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        try book.replace(with: SampleShop.book(), scope: nil)
        settings = ConnectionSettings()
        saved = (settings.host, settings.port, settings.pin, settings.isPaired, settings.isSampleShop)
        settings.host = "khayt-away.invalid"; settings.port = 3219; settings.pin = "12345678"
        settings.isPaired = true; settings.isSampleShop = false
        LibraryShelf.shared.drop()
        let seen = Seen()
        self.seen = seen
        LibraryWork.watch = { seen.add($0, $1) }
    }

    override func tearDown() async throws {
        LibraryWork.watch = nil
        LibraryShelf.shared.drop()
        (settings.host, settings.port, settings.pin, settings.isPaired, settings.isSampleShop) = saved
        try? FileManager.default.removeItem(at: dir)
    }

    private func client() -> KhaytAPIClient { KhaytAPIClient(settings: settings, protocols: [ShelfAwayMac.self], book: book) }

    private nonisolated static func row(_ i: Int, name: String? = nil, rev: Int = 1) -> JSONValue {
        .object(["id": .string("PF-\(i)"), "rev": .number(Double(rev)), "name": .string(name ?? "Model \(i)"),
                 "originalName": .string("model_\(i)_final.stl"), "folder": .string("Group \(i % 400)/Part \(i % 7)"),
                 "geometryKey": .string("120:\(8000 + i):20x20x\(20 + i % 50)"),
                 "externalPath": .string("/Volumes/Models/Group \(i % 400)/Part \(i % 7)/model_\(i)_final.stl"),
                 "sourceFile": .object(["filename": .string("model_\(i)_final.stl"), "ext": .string("stl"), "size": .number(120_000)]),
                 "colors": .array(i % 3 == 0 ? [.object(["hex": .string("#D92D20")])] : [])])
    }

    private nonisolated static func rows(_ n: Int = models) -> [JSONValue] { (0..<n).map { row($0) } }

    func testASearchReadsTheCopyOnceAndNeverWorksOnTheMainThread() async throws {
        try book.replaceLibrary(Self.rows())
        let api = client()
        let clock = ContinuousClock()
        var start = clock.now
        let top = try await api.fetchLibrary(query: "", folder: "")
        let first = clock.now - start
        XCTAssertTrue(top.fromCopy)
        XCTAssertEqual(top.folders.count, 400)
        XCTAssertEqual(top.unfilteredTotal, Self.models)

        start = clock.now
        for q in ["m", "mo", "model", "model 19"] {
            let page = try await api.fetchLibrary(query: q, folder: "")
            XCTAssertEqual(page.items.count, 50)
        }
        let four = clock.now - start
        let red = try await api.fetchLibrary(query: "", folder: "Group 3", filter: LibraryFilter(colours: ["red"]))
        XCTAssertGreaterThan(red.matchedTotal ?? 0, 0)
        let more = try await api.fetchLibrary(query: "model", folder: "", offset: 50)
        XCTAssertEqual(more.items.count, 50)

        XCTAssertEqual(seen.count(.read), 1, "the file is read once, whatever is searched")
        XCTAssertEqual(seen.count(.index), 1)
        XCTAssertEqual(seen.count(.page), 7, "every page came from the shelf")
        XCTAssertEqual(seen.onMain, 0, "none of it on the main thread")
        print("LIBRARY SHELF: first page \(first), four searches \(four)")
    }

    func testAPriceAndALicenceReadTheirOwnModelsOnceAndOffTheMainThread() async throws {
        try book.replaceLibrary(Self.rows(2000))
        let one = try await LibraryShelf.shared.rows(["PF-7", "nope", "PF-3"], of: book)
        XCTAssertEqual(one, [Self.row(7), Self.row(3)], "in the order asked, without the one it does not hold")
        for _ in 1...3 { _ = try await LibraryShelf.shared.rows(["PF-7", "nope"], of: book) }
        XCTAssertEqual(seen.count(.read), 1, "each step of the quantity asks again")
        XCTAssertEqual(seen.onMain, 0)
    }

    func testAReplacedCopyIsReadAgain() async throws {
        let api = client()
        try book.replaceLibrary([Self.row(1, name: "Lamp")])
        var page = try await api.fetchLibrary(query: "", folder: "Group 1/Part 1")
        XCTAssertEqual(page.items.map(\.name), ["Lamp"])
        _ = try await LibraryShelf.shared.rows(["PF-1"], of: book)
        try book.replaceLibrary([Self.row(1, name: "Vase")])
        page = try await api.fetchLibrary(query: "", folder: "Group 1/Part 1")
        XCTAssertEqual(page.items.map(\.name), ["Vase"])
        let row = try await LibraryShelf.shared.rows(["PF-1"], of: book)
        XCTAssertEqual(row, [Self.row(1, name: "Vase")])
    }

    func testSignOutEmptiesItAndNoAnswerComesAfter() async throws {
        try book.replaceLibrary(Self.rows())
        let api = client()
        _ = try await api.fetchLibrary(query: "", folder: "")
        _ = try await LibraryShelf.shared.rows(["PF-1"], of: book)
        XCTAssertFalse(LibraryShelf.shared.isEmptyForTesting)
        LibraryShelf.shared.drop()
        // Signed out while the copy is being read: its answer is not given.
        let book = try XCTUnwrap(book)
        let late = Task { try await LibraryShelf.shared.page(of: book, query: "", folder: "", offset: 0, limit: 50, filter: LibraryFilter()) }
        for _ in 0..<500 where seen.count(.read) < 3 { try await Task.sleep(for: .milliseconds(2)) }
        book.forget()
        do {
            _ = try await late.value
            XCTFail("an answer after Sign out")
        } catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertTrue(LibraryShelf.shared.isEmptyForTesting, "nothing of the shop's is left in memory")
        do {
            _ = try await api.fetchLibrary(query: "", folder: "")
            XCTFail("a library after Sign out")
        } catch { XCTAssertEqual(error.localizedDescription, KhaytAPIError.server(L10n.tr("library.no_copy")).localizedDescription) }
    }

    func testTheBackgroundAndAMemoryWarningEmptyIt() async throws {
        try book.replaceLibrary(Self.rows(10))
        for name in [UIApplication.didReceiveMemoryWarningNotification, UIApplication.didEnterBackgroundNotification] {
            _ = try await LibraryShelf.shared.page(of: book, query: "", folder: "", offset: 0, limit: 50, filter: LibraryFilter())
            XCTAssertFalse(LibraryShelf.shared.isEmptyForTesting)
            NotificationCenter.default.post(name: name, object: nil)
            XCTAssertTrue(LibraryShelf.shared.isEmptyForTesting, name.rawValue)
        }
    }

    // MARK: - The cloud's changes

    private func payload(_ json: String) throws -> [String: JSONValue] {
        try JSONDecoder().decode([String: JSONValue].self, from: Data(json.utf8))
    }

    func testAPullThatNamesNoModelLeavesTheCopyAlone() async throws {
        try book.replaceLibrary(Self.rows(50))
        let before = try FileManager.default.attributesOfItem(atPath: book.libraryURL.path)[.systemFileNumber] as? Int
        try await CloudSync.foldLibrary([try payload(#"{"deltas":[{"collection":"clients","record":{"id":"PF-1","rev":2}}],"tombstones":[{"collection":"printLog","id":"PF-2","rev":3}]}"#)],
                                   into: book, engine: try KhaytEngine())
        XCTAssertEqual(seen.count(.read), 0)
        XCTAssertEqual(try FileManager.default.attributesOfItem(atPath: book.libraryURL.path)[.systemFileNumber] as? Int, before)
    }

    /// Handing the engine the touched models only must give what handing it
    /// the whole library gave.
    func testAPullsChangesFoldAsTheWholeLibraryWould() async throws {
        let engine = try KhaytEngine()
        let rows = Self.rows(60)
        try book.replaceLibrary(rows)
        let changes = [try payload(#"""
        {"deltas":[{"collection":"printFiles","record":{"id":"PF-5","rev":2,"name":"Renamed","riskAnalysis":{"totalAreaMm2":5}}},
                   {"collection":"printFiles","record":{"id":"PF-6","rev":0,"name":"Older than ours"}},
                   {"collection":"printFiles","record":{"id":"PF-new","rev":1,"name":"Added"}},
                   {"collection":"printFiles","record":{"id":"PF-9","rev":2,"name":"Shelved","archivedAt":"2026-12-01T00:00:00Z"}}],
         "tombstones":[{"collection":"printFiles","id":"PF-8","rev":2,"deletedAt":"2026-12-01T00:00:00Z"}]}
        """#), try payload(#"{"deltas":[{"collection":"printFiles","record":{"id":"PF-new","rev":2,"name":"Added, then named"}}]}"#)]
        let whole = try await engine.foldDeltas(base: ["printFiles": .array(rows), "tombstones": .array([])], deltas: changes)
        try await CloudSync.foldLibrary(changes, into: book, engine: engine)
        let now = try XCTUnwrap(book.library())
        XCTAssertEqual(now, LibraryCopy.slimAll(whole.store["printFiles"]))
        XCTAssertEqual(now.count, 59, "one added, one deleted, one archived")
    }

    /// A computer reads a model's colours again and sends it at the revision
    /// this phone holds. Whichever way the texts compare, the new ones show.
    func testColoursReadAgainAtTheSameRevisionReplaceTheOldOnes() async throws {
        let engine = try KhaytEngine()
        for (old, new) in [("#111111", "#EEEEEE"), ("#EEEEEE", "#111111")] {
            func model(_ colour: String, swaps: Int, reader: Int) -> String {
                #"{"id":"PF-1","rev":5,"updatedAt":"2026-12-01T00:00:00Z","name":"Vase","colors":["\#(colour)"],"swapCount":\#(swaps),"swapsKnown":true,"coloursReader":\#(reader),"notes":"kept on the computer"}"#
            }
            let held = LibraryCopy.slimAll(.array([.object(try payload(model(old, swaps: 0, reader: 1)))]))
            try book.replaceLibrary(held + [Self.row(2)])
            try await CloudSync.foldLibrary([try payload(#"{"deltas":[{"collection":"printFiles","record":\#(model(new, swaps: 2, reader: 2))}]}"#)],
                                            into: book, engine: engine)
            let now = try XCTUnwrap(book.library())
            XCTAssertEqual(now.count, 2)
            guard case .object(let vase)? = now.first else { return XCTFail("the model keeps its place") }
            XCTAssertEqual(vase["colors"], .array([.string(new)]))
            XCTAssertEqual(vase["swapCount"], .number(2))
        }
    }

    /// An older copy still loses, and one deleted after it came is gone.
    func testOnlyTheSameRevisionGivesWay() async throws {
        let engine = try KhaytEngine()
        try book.replaceLibrary([Self.row(1, name: "Ours", rev: 5), Self.row(2, rev: 5)])
        try await CloudSync.foldLibrary([try payload(#"""
        {"deltas":[{"collection":"printFiles","record":{"id":"PF-1","rev":4,"name":"Older"}},
                   {"collection":"printFiles","record":{"id":"PF-2","rev":5,"name":"Again"}}],
         "tombstones":[{"collection":"printFiles","id":"PF-2","rev":6,"deletedAt":"2026-12-01T00:00:00Z"}]}
        """#)], into: book, engine: engine)
        let now = try XCTUnwrap(book.library())
        XCTAssertEqual(now, LibraryCopy.slimAll(.array([Self.row(1, name: "Ours", rev: 5)])))
    }

    /// A computer on an older version sends its old reading again after the new
    /// one: the better reading stays, whichever way the texts compare. An edit
    /// made there raises the revision and is taken.
    func testAnOlderReaderArrivingLastDoesNotWin() async throws {
        let engine = try KhaytEngine()
        func model(_ colour: String, rev: Int = 5, colours: Int, shape: Int = 1) -> String {
            #"{"id":"PF-1","rev":\#(rev),"name":"Vase","colors":["\#(colour)"],"coloursReader":\#(colours),"geometryReader":\#(shape)}"#
        }
        func fold(_ records: String...) async throws -> JSONValue? {
            let deltas = records.map { #"{"collection":"printFiles","record":\#($0)}"# }.joined(separator: ",")
            try await CloudSync.foldLibrary([try payload(#"{"deltas":[\#(deltas)]}"#)], into: book, engine: engine)
            guard let rows = book.library(), rows.count == 1, case .object(let o) = rows[0] else { return nil }
            return o["colors"]
        }
        for (good, bad) in [("#111111", "#EEEEEE"), ("#EEEEEE", "#111111")] {
            for (mine, theirs) in [((2, 1), (1, 9)), ((2, 2), (2, 1))] {
                try book.replaceLibrary(LibraryCopy.slimAll(.array([.object(try payload(model(good, colours: mine.0, shape: mine.1)))])))
                let old = model(bad, colours: theirs.0, shape: theirs.1)
                var now = try await fold(old)
                XCTAssertEqual(now, .array([.string(good)]), "the older reading alone")
                now = try await fold(old, model(good, colours: mine.0, shape: mine.1))
                XCTAssertEqual(now, .array([.string(good)]), "both in one pull")
                now = try await fold(model(bad, rev: 6, colours: theirs.0, shape: theirs.1))
                XCTAssertEqual(now, .array([.string(bad)]), "a later edit counts")
            }
        }
    }

    // MARK: - A new version of the copy

    /// The copy the last version wrote, under its own name.
    private func leaveLastVersionsCopy(_ rows: [JSONValue]) throws -> URL {
        let old = dir.appending(path: "library-2.json")
        try JSONEncoder().encode(rows).write(to: old, options: .atomic)
        return old
    }

    /// Updated, and the whole book not here yet: the last copy is shown and
    /// priced from, asks for the whole book, takes no change, and goes only
    /// when the new one is written.
    func testTheLastVersionsCopyIsUsedUntilTheNewOneIsWritten() async throws {
        let old = try leaveLastVersionsCopy(Self.rows(10))
        XCTAssertFalse(book.hasLibrary, "so the next pull is whole")
        XCTAssertTrue(book.showsLibrary)
        let page = try await client().fetchLibrary(query: "", folder: "Group 1")
        XCTAssertEqual(page.matchedTotal, 1, "the library is not empty meanwhile")
        let kept = try await LibraryShelf.shared.rows(["PF-1"], of: book)
        XCTAssertEqual(kept, [Self.row(1)])

        try await CloudSync.foldLibrary([try payload(#"{"deltas":[{"collection":"printFiles","record":{"id":"PF-1","rev":9,"name":"Changed"}}]}"#)],
                                        into: book, engine: try KhaytEngine())
        XCTAssertFalse(book.hasLibrary, "the last copy never passes for this version's")
        XCTAssertTrue(FileManager.default.fileExists(atPath: old.path))

        try book.replaceLibrary([Self.row(1, name: "From the new one")])
        XCTAssertFalse(FileManager.default.fileExists(atPath: old.path))
        let now = try await LibraryShelf.shared.rows(["PF-1"], of: book)
        XCTAssertEqual(now, [Self.row(1, name: "From the new one")], "and the new one is read at once")
    }

    func testAFailedWriteKeepsTheLastVersionsCopy() throws {
        let old = try leaveLastVersionsCopy(Self.rows(10))
        // A folder where the file goes: the write fails.
        try FileManager.default.createDirectory(at: book.libraryURL.appending(path: "x"), withIntermediateDirectories: true)
        XCTAssertThrowsError(try book.replaceLibrary([Self.row(1)]))
        XCTAssertTrue(FileManager.default.fileExists(atPath: old.path))
    }

    func testSignOutClearsEveryVersionOfTheCopy() throws {
        let old = try leaveLastVersionsCopy(Self.rows(10))
        book.forget()
        XCTAssertFalse(FileManager.default.fileExists(atPath: old.path))
        XCTAssertFalse(book.showsLibrary)
    }

    /// Away from the shop, a print of several files: refused with how many,
    /// not priced from the first one.
    func testAPrintOfSeveralFilesIsNotPricedAwayFromTheShop() async throws {
        let rows = [#"{"id":"PF-kit","name":"Kit","parsed":{"printTimeMins":60,"filamentGrams":20,"plates":[{"index":1,"printTimeMins":60,"filamentGrams":20}]},"geometryKey":"12:8000:20x20x20","sourceFile":{"filename":"head.gcode","ext":"gcode"},"files":[{"filename":"head.gcode"},{"filename":"arm.gcode"},{"filename":"torso.gcode"}]}"#,
                    #"{"id":"PF-one","name":"One","parsed":{"printTimeMins":60,"filamentGrams":20},"sourceFile":{"filename":"head.gcode","ext":"gcode"}}"#]
            .compactMap { try? JSONDecoder().decode(JSONValue.self, from: Data($0.utf8)) }
        try book.replaceLibrary(LibraryCopy.slimAll(.array(rows)))
        let api = client()
        for plate in [nil, 1] as [Int?] {
            let answer = try await api.estimate(libraryId: "PF-kit", qty: 1, plate: plate)
            XCTAssertFalse(answer.ok)
            XCTAssertEqual(answer.reason, "several-files")
            XCTAssertEqual(answer.files, 3)
            XCTAssertNil(answer.price)
            XCTAssertEqual(LibraryItemPage.reason(answer.reason, files: answer.files),
                           L10n.format("library.reason.several-files", 3))
        }
        let one = try await api.estimate(libraryId: "PF-one", qty: 1, plate: nil)
        XCTAssertNotEqual(one.reason, "several-files")
    }

    /// At the shop, a computer not updated yet prices the first file: the
    /// phone refuses from its own copy without asking. A model the copy does
    /// not know is the computer's to answer.
    func testAnOlderComputerIsNotAskedForAPrintOfSeveralFiles() async throws {
        let rows = [#"{"id":"PF-kit","name":"Kit","files":[{"filename":"head.gcode"},{"filename":"arm.gcode"}]}"#,
                    #"{"id":"PF-one","name":"One","files":[{"filename":"head.gcode"}]}"#]
            .compactMap { try? JSONDecoder().decode(JSONValue.self, from: Data($0.utf8)) }
        try book.replaceLibrary(LibraryCopy.slimAll(.array(rows)))
        settings.host = "khayt-older.invalid"
        OlderMac.asked.reset()
        let api = KhaytAPIClient(settings: settings, protocols: [OlderMac.self], book: book)

        let kit = try await api.estimate(libraryId: "PF-kit", qty: 1, plate: nil)
        XCTAssertEqual(kit.reason, "several-files")
        XCTAssertEqual(kit.files, 2)
        XCTAssertNil(kit.price)
        XCTAssertEqual(OlderMac.asked.paths, [], "not asked")

        for id in ["PF-one", "PF-new"] {
            let answer = try await api.estimate(libraryId: id, qty: 1, plate: nil)
            XCTAssertEqual(answer.price, 40, id)
        }
        XCTAssertEqual(OlderMac.asked.paths.count, 2)
        XCTAssertEqual(seen.count(.read), 1, "the copy is read once for all of them")
        XCTAssertEqual(seen.onMain, 0)
    }
}

/// A computer from before the rule: any model has a price.
final class OlderMac: URLProtocol {
    final class Asked: @unchecked Sendable {
        private let lock = NSLock()
        private var all: [String] = []
        func add(_ p: String) { lock.lock(); all.append(p); lock.unlock() }
        func reset() { lock.lock(); all = []; lock.unlock() }
        var paths: [String] { lock.lock(); defer { lock.unlock() }; return all }
    }
    static let asked = Asked()
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "khayt-older.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        if request.url!.path.hasSuffix("/estimate") { Self.asked.add(request.url!.path) }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                                                              headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"ok":true,"price":40,"currency":"SAR","qty":1,"grams":20,"hours":1,"exact":true}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// A Mac that is not there: every request fails at once.
final class ShelfAwayMac: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "khayt-away.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost)) }
    override func stopLoading() {}
}
