import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Security review, Dec 9 (MEDIUM 2): the outbox went as one uncapped POST,
/// and the Mac refuses a body over 1 MB, so a long offline session was
/// refused every round and never went. It now goes in batches under
/// `deltaBodyLimit`, and a change too big alone is said.
@MainActor
final class OutboxBatchTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, String?, Bool)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "batches-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        RoleMac.reset()
        PendingRoutes.directoryForTesting = dir
        PendingRoutes.clearAll()
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([]), "clients": .array([]), "wasteLog": .array([]),
        ], scope: nil)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode) = saved
        }
        try? FileManager.default.removeItem(at: dir)
        PendingRoutes.clearAll()
        PendingRoutes.directoryForTesting = nil
    }

    private func owner() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode)
        s.host = RoleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = true; s.deviceRole = "owner"
        return KhaytAPIClient(settings: s, protocols: [RoleMac.self], book: book)
    }

    /// `n` waste rows of about `each` bytes, written offline.
    private func offline(_ n: Int, each: Int) throws {
        let note = String(repeating: "x", count: each)
        for i in 0..<n {
            try book.appendRecord(.test, collection: "wasteLog", record: ["id": .string("W-\(i)"), "date": .string("2026-12-09"),
                                                                    "notes": .string(note)])
        }
    }

    func testTheOverflowLeavesTheRestUnderTheLimit() {
        let note = String(repeating: "y", count: 50_000)
        let deltas: [JSONValue] = (0..<40).map {
            .object(["collection": .string("wasteLog"), "record": .object(["id": .string("W-\($0)"), "notes": .string(note)])])
        }
        let outbox = KhaytEngine.Outbox(deltas: deltas, tombstones: [.object(["collection": .string("clients"), "id": .string("C-9")])],
                                        cursor: .object([:]), settingsDiffer: false)
        let over = KhaytAPIClient.overflowKeys(outbox, baseRevs: [:], limit: 900_000)
        XCTAssertFalse(over.isEmpty)
        XCTAssertTrue(over.contains("clients/C-9"), "the deletion after the cut waits too")
        let kept = deltas.filter { d in
            guard case .object(let o) = d, case .object(let r)? = o["record"], case .string(let id)? = r["id"] else { return false }
            return !over.contains("wasteLog/" + id)
        }
        let body = try? JSONEncoder().encode(JSONValue.object(KhaytAPIClient.deltaBody(
            .init(deltas: kept, tombstones: [], cursor: .object([:]), settingsDiffer: false), baseRevs: [:])))
        XCTAssertLessThanOrEqual(body?.count ?? .max, 900_000)
        XCTAssertFalse(kept.isEmpty, "a batch always carries at least one change")
        XCTAssertEqual(KhaytAPIClient.overflowKeys(.init(deltas: Array(deltas.prefix(2)), tombstones: [], cursor: .object([:]),
                                                         settingsDiffer: false), baseRevs: [:], limit: 900_000), [],
                       "a small outbox goes whole")
    }

    func testALongOfflineSessionGoesInBatchesTheMacTakes() async throws {
        let api = owner()
        try offline(60, each: 30_000)   // about 1.8 MB
        RoleMac.answers["POST /api/store/deltas"] = (200, #"{"applied":1,"skipped":0,"dropped":0}"#)
        await api.deliverPending()
        let posts = RoleMac.sent.filter { $0.name == "POST /api/store/deltas" }
        XCTAssertGreaterThanOrEqual(posts.count, 2, "split, not one body over the Mac's 1 MB cap")
        var waste = 0
        for p in posts {
            let size = try JSONEncoder().encode(JSONValue.object(p.body)).count
            XCTAssertLessThan(size, 1_000_000, "every batch is under the Mac's cap")
            if case .array(let d)? = p.body["deltas"] { waste += d.count }
        }
        XCTAssertEqual(waste, 60, "every change went, once")
        XCTAssertEqual(api.pendingCount, 0, "nothing left behind")
    }

    func testAChangeTooBigAloneIsSaidAndKept() async throws {
        let api = owner()
        try offline(1, each: 1_200_000)
        RoleMac.answers["POST /api/store/deltas"] = (413, #"{"error":"Payload too large"}"#)
        do {
            _ = try await api.sendPendingChanges()
            XCTFail("a refused body reported as sent")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("sync.too_big"))
        }
        XCTAssertEqual(api.pendingCount, 1, "kept on the phone")
    }
}
