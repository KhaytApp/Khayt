import KhaytCore
import XCTest
@testable import KhaytCompanion

/// A list this phone doesn't know, and rows of a known list it never shows
/// (`testPrints`): it must send nothing about them, a deletion least of all.
/// Deletions win for the whole shop.
@MainActor
final class UnknownListTests: XCTestCase {

    private var dir: URL!
    private var book: CompanionBook!
    private var engine: KhaytEngine!
    private var cloud: CloudSyncTests.FakeCloud!
    private var session: CloudSession!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "unknown-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        engine = try KhaytEngine()
        let key = Data((0..<32).map { _ in UInt8.random(in: 0...255) })
        cloud = CloudSyncTests.FakeCloud(dek: key)
        session = CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok", dek: key, role: "owner", seenRev: nil)
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    private func sync() -> CloudSync {
        var s = CloudSync(book: book, engine: engine)
        let fake = cloud!
        s.fetch = { try fake.answer($0) }
        return s
    }

    private func mark(_ id: String, rev: Double = 1) -> JSONValue {
        .object(["id": .string(id), "kind": .string("library-marks"), "rev": .number(rev),
                 "updatedAt": .string("2026-12-25T00:00:00.000Z"), "pc": .string("pc-1"),
                 "has": .object(["1": .array([.string("PF-1")])])])
    }

    private func shop() -> [String: JSONValue] {
        ["settings": .object(["shopName": .string("Ward")]),
         "printLog": .array([.object(["id": .string("O-0"), "status": .string("printing"), "project": .string("Job"),
                                      "date": .string("2026-12-20"), "rev": .number(1)])]),
         "inventory": .array([]), "clients": .array([]), "tombstones": .array([]),
         "libraryMarks": .array([mark("LM-1"), mark("LM-2")]),
         "testPrints": .array([mark("lm.pc-1.f.0"), mark("lm.pc-1.f.1")])]
    }

    private static let quiet: Set<String> = ["libraryMarks", "testPrints"]

    /// Everything the phone put on the chain after `from`, by collection.
    private func sent(after from: Int) throws -> (deltas: [String], stones: [String], text: String) {
        var deltas: [String] = [], stones: [String] = [], text = ""
        for link in cloud.chain where link.rev > from {
            let p = try SyncCrypto.store(link.blob, dek: cloud.dek)
            text += String(decoding: try JSONEncoder().encode(JSONValue.object(p)), as: UTF8.self)
            func names(_ key: String) -> [String] {
                guard case .array(let rows)? = p[key] else { return [] }
                return rows.compactMap { if case .object(let o) = $0, case .string(let c)? = o["collection"] { return c }; return "?" }
            }
            deltas += names("deltas"); stones += names("tombstones")
        }
        return (deltas, stones, text)
    }

    private func check(_ what: String, after from: Int) throws {
        let up = try sent(after: from)
        XCTAssertEqual(Set(up.deltas), ["printLog"], what)
        XCTAssertTrue(Self.quiet.isDisjoint(with: up.stones), "\(what): deletions for \(up.stones)")
        for word in ["libraryMarks", "testPrints", "library-marks", "LM-", "lm.pc"] {
            XCTAssertFalse(up.text.contains(word), "\(what): \(word) went up")
        }
        XCTAssertFalse(cloud.requests.contains { $0.httpMethod == "PUT" }, "\(what): a whole book went up")
    }

    /// In the base, then as changes, with a job edited after each.
    func testNothingGoesUpAboutThemOverTheCloud() async throws {
        try cloud.setBase(shop(), rev: 1)
        var (s, _) = try await sync().pull(session)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
        (s, _) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(cloud.chain.count, 1)
        try check("base", after: 1)

        var changes: [JSONValue] = []
        for c in Self.quiet.sorted() {
            for id in ["LM-1", "NEW-1"] { changes.append(.object(["collection": .string(c), "record": mark(id, rev: 2)])) }
        }
        try cloud.append(["deltas": .array(changes), "tombstones": .array([
            .object(["collection": .string("libraryMarks"), "id": .string("LM-2"), "deletedAt": .string("2026-12-25T01:00:00.000Z")])])])
        let head = cloud.head
        (s, _) = try await sync().pull(s)
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "qc", engine: engine)
        (s, _) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(cloud.head, head + 1)
        try check("changes", after: head)

        // A computer folds the chain into a new base, an older chain gone, while an edit waits here.
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
        var folded = shop()
        if case .array(var rows)? = folded["printLog"], case .object(var o) = rows[0] {
            o["status"] = .string("qc"); o["rev"] = .number(3); rows[0] = .object(o); folded["printLog"] = .array(rows)
        }
        try cloud.setBase(folded, rev: cloud.head + 5)
        let base = cloud.head
        (s, _) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(cloud.head, base + 1, "the waiting edit went up")
        try check("compaction", after: base)

        // The whole book once more (a second pull from nothing), with nothing of its own to say.
        s.seenRev = nil
        (s, _) = try await sync().pull(s)
        let (_, pushed) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(pushed, .nothingToSend)
        let held = try book.read()
        let list = try await BookReader(book: book).pendingChanges()
        XCTAssertTrue(list?.isEmpty ?? true)
        print("UNKNOWN held:", held["libraryMarks"] == nil ? "no libraryMarks" : "libraryMarks",
              held["testPrints"] == nil ? "no testPrints" : "testPrints")
    }

    /// A whole book over Wi-Fi: with the lists in it, and then without them.
    func testNothingGoesUpAboutThemAfterAWholeBookFromAComputer() async throws {
        var plain = shop(); for c in Self.quiet { plain[c] = nil }
        for (first, second) in [(shop(), plain), (plain, shop())] {
            try book.replace(with: first, scope: nil)
            try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
            try book.replace(with: second, scope: nil)
            try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "qc", engine: engine)
            let out = try await BookReader(book: book).pendingChanges()
            let text = String(describing: out)
            XCTAssertTrue(text.contains("O-0"), "the edit is there")
            for word in Self.quiet.sorted() + ["LM-", "lm.pc"] { XCTAssertFalse(text.contains(word), "\(word) in \(text)") }
        }
    }

    /// A shop without a computer whose chain is full: the phone sends no whole book in its place.
    func testAFullChainIsNeverAnsweredWithAWholeBook() async throws {
        try cloud.setBase(shop(), rev: 1)
        var (s, _) = try await sync().pull(session)
        cloud.chainFull = true
        try await BookWriter(book: book).setOrderStatus(orderId: "O-0", to: "post", engine: engine)
        let pushed: CloudSync.Pushed
        (s, pushed) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(pushed, .needsTheMac)
        XCTAssertTrue(cloud.chain.isEmpty)
        XCTAssertFalse(cloud.requests.contains { $0.httpMethod == "PUT" })
    }
}
