import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A job saved before records had a `rev` carries none (gap 3 of Dec 24's cloud check). The phone
/// noted no base for an edit to one, so once a pull brought the computer's payment (rev 1) the
/// edit looked made from that copy, went up at rev 2 and replaced the payment. No rev is rev 0,
/// as `lib/sync.js revOf` reads it.
final class NoRevJobTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var engine: KhaytEngine!
    private var cloud: CloudSyncTests.FakeCloud!
    private var session: CloudSession!

    override func setUp() async throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "norev-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        engine = try KhaytEngine()
        var key = Data(count: 32)
        _ = key.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        cloud = CloudSyncTests.FakeCloud(dek: key)
        session = CloudSession(url: "https://cloud.test", shopId: "shop_1", token: "tok",
                               dek: key, role: "owner", seenRev: nil)
    }

    override func tearDown() async throws { try? FileManager.default.removeItem(at: dir) }

    /// The job as an old book holds it: no `rev`, no `updatedAt`.
    private static let old: [String: JSONValue] = [
        "id": .string("J-1"), "project": .string("Bracket"), "status": .string("printing"),
        "date": .string("2026-12-20"), "price": .number(100), "paidAmount": .number(0),
    ]
    /// The same job after the computer took the payment: its first rev.
    private static var paid: [String: JSONValue] {
        var o = old
        o["paidAmount"] = .number(100); o["paymentStatus"] = .string("paid")
        o["rev"] = .number(1); o["updatedAt"] = .string("2026-12-24T09:00:00.000Z")
        return o
    }

    private static func shop(_ job: [String: JSONValue]) -> [String: JSONValue] {
        ["settings": .object(["shopName": .string("Ward"), "currency": .string("SAR")]),
         "printLog": .array([.object(job)]), "inventory": .array([]), "clients": .array([])]
    }

    @MainActor private func sync(macPaired: Bool) -> CloudSync {
        var s = CloudSync(book: book, engine: engine)
        let fake = cloud!
        s.fetch = { try fake.answer($0) }
        s.macPaired = macPaired
        return s
    }

    private func job(_ id: String = "J-1") throws -> [String: JSONValue]? {
        ImportHold.row(try book.read(), "printLog/" + id)
    }

    private func edit(_ notes: String) throws {
        try book.updateRecord(.test, collection: "printLog", id: "J-1") { $0["notes"] = .string(notes) }
    }

    private func thePaymentReachesTheCloud() throws {
        try cloud.append(["deltas": .array([.object(["collection": .string("printLog"), "record": .object(Self.paid)])]),
                          "tombstones": .array([]), "cursor": .object(["rev": .number(0), "ts": .string("")])])
    }

    /// What every device would read from the cloud now.
    private func inTheCloud(_ id: String = "J-1") async throws -> [String: JSONValue]? {
        let base = try SyncCrypto.store(XCTUnwrap(cloud.base), dek: cloud.dek)
        let deltas = try cloud.chain.map { try SyncCrypto.store($0.blob, dek: cloud.dek) }
        return ImportHold.row(try await engine.foldDeltas(base: base, deltas: deltas).store, "printLog/" + id)
    }

    /// Paired: the edit waits for the Mac, and the payment stays in the cloud, round after round.
    @MainActor
    func testTwoEditsToAJobWithNoRevNeverReplaceThePaymentInTheCloud() async throws {
        try cloud.setBase(Self.shop(Self.old), rev: 1)
        var (s, _) = try await sync(macPaired: true).pull(session)
        XCTAssertNotNil(try job()); XCTAssertNil(try job()?["rev"], "the case itself: no rev")
        try edit("phone"); try edit("phone, again")
        try thePaymentReachesTheCloud()

        for _ in 1...2 {
            var withheld: Set<String> = []
            var round = sync(macPaired: true)
            round.withheldForMac = { withheld = $0 }
            let outcome: CloudSync.Pushed
            (s, outcome) = try await round.push(s, holdsAGrant: true)
            XCTAssertEqual(outcome, .needsTheMac)
            XCTAssertEqual(withheld, ["printLog/J-1"])
            let there = try await inTheCloud()
            XCTAssertEqual(there?["paidAmount"], .number(100), "the payment was replaced")
            XCTAssertEqual(cloud.chain.count, 1, "nothing went up")
            XCTAssertEqual(try job()?["notes"], .string("phone, again"), "the edit is kept here")
            XCTAssertEqual(try book.baseRevs()["printLog/J-1"], 0)
        }
    }

    /// No Mac: the cloud's copy is taken, payment and all, and the edit is named.
    @MainActor
    func testWithNoMacThePaymentIsTakenAndTheEditNamed() async throws {
        try cloud.setBase(Self.shop(Self.old), rev: 1)
        let (s, _) = try await sync(macPaired: false).pull(session)
        try edit("phone"); try edit("phone, again")
        try thePaymentReachesTheCloud()

        var named: [BookReader.Dropped] = []
        var round = sync(macPaired: false)
        round.notKeptNamed = { named += $0 }
        let (_, outcome) = try await round.push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .nothingToSend)
        let there = try await inTheCloud()
        XCTAssertEqual(there?["paidAmount"], .number(100))
        XCTAssertEqual(try job()?["paidAmount"], .number(100))
        XCTAssertEqual(named.map(\.key), ["printLog/J-1"])
    }

    /// Nobody else changed the job: the edit goes up as before.
    @MainActor
    func testAnEditToAJobWithNoRevStillGoesUp() async throws {
        try cloud.setBase(Self.shop(Self.old), rev: 1)
        let (s, _) = try await sync(macPaired: true).pull(session)
        try edit("phone")
        let (_, outcome) = try await sync(macPaired: true).push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .sent(count: 1, rev: 2))
        let there = try await inTheCloud()
        XCTAssertEqual(there?["notes"], .string("phone"))
    }

    /// A job made on this phone has no copy in the cloud: it goes up, with no base, beside a
    /// held-back edit too.
    @MainActor
    func testANewJobStillGoesUp() async throws {
        try cloud.setBase(Self.shop(Self.old), rev: 1)
        let (s, _) = try await sync(macPaired: true).pull(session)
        try edit("phone"); try edit("phone, again")
        try book.appendRecord(.test, collection: "printLog",
                              record: ["id": .string("J-NEW"), "project": .string("New"), "status": .string("pending"),
                                       "date": .string("2026-12-24")])
        try thePaymentReachesTheCloud()
        let (_, outcome) = try await sync(macPaired: true).push(s, holdsAGrant: true)
        XCTAssertEqual(outcome, .sent(count: 1, rev: 3))
        let new = try await inTheCloud("J-NEW"), old = try await inTheCloud()
        XCTAssertEqual(new?["project"], .string("New"))
        XCTAssertEqual(old?["paidAmount"], .number(100))
        let sent = try SyncCrypto.store(XCTUnwrap(cloud.chain.last).blob, dek: cloud.dek)
        guard case .array(let rows)? = sent["deltas"], rows.count == 1, case .object(let d)? = rows.first else {
            return XCTFail("one delta")
        }
        XCTAssertNil(d["baseRev"], "nothing it was made from")
    }

    /// The Mac's own route: the send says rev 0, so the Mac refuses it once its copy has moved,
    /// also after a pull moved the baseline up.
    @MainActor
    func testTheSendToTheMacSaysRevZero() async throws {
        try book.replace(with: Self.shop(Self.old), scope: nil)
        try edit("phone"); try edit("phone, again")
        let reader = BookReader(book: book)
        try await reader.adopt(Self.shop(Self.paid), scope: nil)
        let snapshot = try await reader.pendingSnapshot()
        XCTAssertEqual(try XCTUnwrap(snapshot).baseRevs, ["printLog/J-1": 0])
    }
}
