import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Two copies of one record at the same rev: a computer keeps one and sends it one rev up, once
/// every device of the shop has said that it can take that (`X-Tie-Stamp`). This phone says so on
/// every request for the book, and a copy that came back with nothing but a higher rev stops no
/// edit waiting here (Dev Hub, Dec 24).
@MainActor
final class TieStampTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var engine: KhaytEngine!
    private var cloud: CloudSyncTests.FakeCloud!
    private var session: CloudSession!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "tie-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        engine = try KhaytEngine()
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        cloud = CloudSyncTests.FakeCloud(dek: key)
        session = CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok", dek: key, role: "owner", seenRev: nil)
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    private static let customer: [String: JSONValue] = [
        "id": .string("C-1"), "name": .string("Maya"), "phone": .string("0500"),
        "rev": .number(5), "updatedAt": .string("2026-12-24T09:00:00.000Z"),
    ]

    private static let spool: [String: JSONValue] = [
        "id": .string("S-1"), "name": .string("PLA Black"), "weight": .number(800),
        "rev": .number(5), "updatedAt": .string("2026-12-24T09:00:00.000Z"),
    ]

    private func sync() -> CloudSync {
        var s = CloudSync(book: book, engine: engine)
        let fake = cloud!
        s.fetch = { try fake.answer($0) }
        s.macPaired = true
        return s
    }

    private func firstPull() async throws -> CloudSession {
        try cloud.setBase(["settings": .object(["shopName": .string("Ward")]), "printLog": .array([]),
                           "inventory": .array([.object(Self.spool)]), "clients": .array([.object(Self.customer)])], rev: 1)
        return try await sync().pull(session).0
    }

    /// The other device's copy, as a tie settled there sends it: one rev up.
    private func arrives(_ change: [String: JSONValue] = [:]) throws {
        let row = Self.customer.merging(["rev": .number(6), "updatedAt": .string("2026-12-24T09:30:00.000Z")]) { $1 }
            .merging(change) { $1 }
        try cloud.append(["deltas": .array([.object(["collection": .string("clients"), "record": .object(row)])]),
                          "tombstones": .array([]), "cursor": .object(["rev": .number(0), "ts": .string("")])])
    }

    private func inTheCloud() async throws -> [String: JSONValue] {
        let base = try SyncCrypto.store(XCTUnwrap(cloud.base), dek: cloud.dek)
        let deltas = try cloud.chain.map { try SyncCrypto.store($0.blob, dek: cloud.dek) }
        let folded = try await engine.foldDeltas(base: base, deltas: deltas).store
        return try XCTUnwrap(ImportHold.row(folded, "clients/C-1"))
    }

    func testEveryRequestForTheBookSaysIt() async throws {
        let s = try await firstPull()
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("calls first") }
        let (_, outcome) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .sent(count: 1, rev: 2))
        XCTAssertEqual(Set(cloud.requests.compactMap(\.httpMethod)), ["GET", "POST"], "a pull and a send")
        for r in cloud.requests {
            XCTAssertEqual(r.value(forHTTPHeaderField: "x-tie-stamp"), "1", r.url?.absoluteString ?? "")
        }
    }

    func testACopyRaisedWithNothingElseChangedStopsNoEdit() async throws {
        let s = try await firstPull()
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("calls first") }
        try arrives()
        let (_, outcome) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .sent(count: 1, rev: 3))
        let there = try await inTheCloud()
        XCTAssertEqual(there["notes"], .string("calls first"))
        XCTAssertEqual(there["phone"], .string("0500"))
        XCTAssertEqual(there["rev"], .number(7), "above the copy it moved onto")
    }

    /// The copy the computer kept says something else: never replaced from here.
    func testARaisedCopyThatSaysSomethingElseStillStopsIt() async throws {
        let s = try await firstPull()
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("calls first") }
        try arrives(["phone": .string("0599")])
        let (_, outcome) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .needsTheMac)
        let there = try await inTheCloud()
        XCTAssertEqual(there["phone"], .string("0599"))
        XCTAssertNil(there["notes"])
    }

    private func raised(_ collection: String, _ row: [String: JSONValue]) throws {
        let up = row.merging(["rev": .number(6), "updatedAt": .string("2026-12-24T09:30:00.000Z")]) { $1 }
        try cloud.append(["deltas": .array([.object(["collection": .string(collection), "record": .object(up)])]),
                          "tombstones": .array([]), "cursor": .object(["rev": .number(0), "ts": .string("")])])
    }

    private func store() async throws -> [String: JSONValue] {
        let base = try SyncCrypto.store(XCTUnwrap(cloud.base), dek: cloud.dek)
        return try await engine.foldDeltas(base: base, deltas: cloud.chain.map { try SyncCrypto.store($0.blob, dek: cloud.dek) }).store
    }

    func testASpoolsEditGoesUpAsWell() async throws {
        let s = try await firstPull()
        try book.updateRecord(.test, collection: "inventory", id: "S-1") { $0["weight"] = .number(640) }
        try raised("inventory", Self.spool)
        let (_, outcome) = try await sync().push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .sent(count: 1, rev: 3))
        let after = try await store()
        let there = try XCTUnwrap(ImportHold.row(after, "inventory/S-1"))
        XCTAssertEqual(there["weight"], .number(640))
        XCTAssertEqual(there["rev"], .number(7))
    }

    /// A delete has no copy to move: it is refused, and said, never gone in
    /// silence. Waiting for the shop's computer when there is one, named when not.
    func testADeleteIsNamedAndNeverTakesTheRecordInSilence() async throws {
        for paired in [true, false] {
            try? FileManager.default.removeItem(at: dir)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            cloud = CloudSyncTests.FakeCloud(dek: cloud.dek)
            let s = try await firstPull()
            try book.edit(.test) { root in
                guard case .array(var rows)? = root["clients"] else { return }
                rows.removeAll { if case .object(let o) = $0 { return o["id"] == .string("C-1") }; return false }
                root["clients"] = .array(rows)
            }
            try arrives()
            var said: Set<String> = []
            var round = sync()
            round.macPaired = paired
            round.withheldForMac = { said.formUnion($0) }
            round.notKeptNamed = { said.formUnion($0.map(\.key)) }
            let (_, outcome) = try await round.push(s, holdsAGrant: true)
            XCTAssertEqual(said, ["clients/C-1"], "paired \(paired), \(outcome)")
            let there = try await inTheCloud()
            XCTAssertEqual(there["phone"], .string("0500"), "the record is still there")
        }
    }

    /// An edit handed to the owner (import once) is not moved: held it stays
    /// as it is, and released it still starts from the older copy, so it waits.
    func testAHeldEditIsNotMoved() async throws {
        var s = try await firstPull()
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("calls first") }
        let digest = try XCTUnwrap(ImportHold.digest(try book.read(), "clients/C-1"))
        var request = ImportHold.Request(requestId: "r1", body: .object(["digests": .object(["clients:C-1": .string(digest)])]),
                                         macIdentityKey: "mac-A", sentAt: Date(), accepted: true, decision: nil, clearedHere: false)
        try ImportHold.write([request], to: book)
        try arrives()
        var withheld: Set<String> = []
        var round = sync()
        round.withheldForMac = { withheld.formUnion($0) }
        var outcome: CloudSync.Pushed
        (s, outcome) = try await round.push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .nothingToSend)
        XCTAssertEqual(ImportHold.row(try book.read(), "clients/C-1")?["notes"], .string("calls first"))
        request.released = true
        try ImportHold.write([request], to: book)
        (s, outcome) = try await round.push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .needsTheMac)
        XCTAssertEqual(withheld, ["clients/C-1"], "it waits, and is counted")
        let there = try await inTheCloud()
        XCTAssertNil(there["notes"])
        XCTAssertEqual(ImportHold.row(try book.read(), "clients/C-1")?["notes"], .string("calls first"))
    }
}
