import XCTest
import KhaytCore
@testable import KhaytCompanion

/// J11 B2: a phone without the book cancels, declines and marks Delivered by
/// the Mac's keyed routes, only when the Mac lists it in `can` (signed
/// `/api/devices/self`), and says each refusal in words. Bodies are the
/// contract's, exactly (Dev Hub, Dec 16).
@MainActor
final class RouteCancelDeliveredTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, String?, Bool)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "b2-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        RoleMac.reset()
        PendingRoutes.directoryForTesting = dir
        PendingRoutes.clearAll()
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([
                .object(["id": .string("J-1"), "status": .string("printing"), "project": .string("Arm"),
                         "date": .string("2026-12-01"), "rev": .number(3)]),
                .object(["id": .string("Q-1"), "status": .string("quote"), "project": .string("Bracket"),
                         "date": .string("2026-12-02"), "rev": .number(1)]),
                .object(["id": .string("J-4"), "status": .string("completed"), "project": .string("Lamp"),
                         "date": .string("2026-12-03"), "rev": .number(2)]),
            ]),
            "inventory": .array([]), "wasteLog": .array([]), "machines": .array([]),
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

    private func manager(_ can: Set<String>) -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        if saved == nil { saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode) }
        s.host = RoleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = true; s.deviceRole = "manager"
        let api = KhaytAPIClient(settings: s, protocols: [RoleMac.self], book: book)
        api.debugSetMacCan(can)
        return api
    }

    private typealias G = KhaytAPIClient.RouteGrant
    private let cancelled = #"{"ok":true,"order":{"id":"J-1","status":"cancelled","machineId":null,"machine":null}}"#

    private func said(_ work: () async throws -> Void) async -> String? {
        do { try await work(); return nil } catch { return error.localizedDescription }
    }

    // MARK: - What is offered

    func testEachMoveIsOfferedOnlyWithItsOwnKey() {
        let none = manager([])
        XCTAssertFalse(none.mayWriteBook)
        XCTAssertFalse(none.mayCancelJob); XCTAssertFalse(none.mayDeclineQuote); XCTAssertFalse(none.mayMarkDelivered)

        let cancel = manager([G.cancelJob])
        XCTAssertTrue(cancel.mayCancelJob); XCTAssertFalse(cancel.mayDeclineQuote); XCTAssertFalse(cancel.mayMarkDelivered)
        let decline = manager([G.declineQuote])
        XCTAssertFalse(decline.mayCancelJob); XCTAssertTrue(decline.mayDeclineQuote); XCTAssertFalse(decline.mayMarkDelivered)
        let delivered = manager([G.markDelivered])
        XCTAssertFalse(delivered.mayCancelJob); XCTAssertFalse(delivered.mayDeclineQuote); XCTAssertTrue(delivered.mayMarkDelivered)
        // The keys the contract names, exactly.
        XCTAssertEqual([G.cancelJob, G.declineQuote, G.markDelivered], ["cancel-job", "decline-quote", "mark-delivered"])
    }

    // MARK: - Cancel and Decline: PATCH, keyed

    func testAGrantedCancelIsTheKeyedPatch() async throws {
        let api = manager([G.cancelJob])
        RoleMac.answers["PATCH /api/orders/J-1"] = (200, cancelled)
        let before = try book.read()
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "cancelled")
        let sent = try XCTUnwrap(RoleMac.sent.first { $0.name == "PATCH /api/orders/J-1" })
        XCTAssertEqual(sent.body, ["status": .string("cancelled")])
        XCTAssertNotNil(sent.key, "an Idempotency-Key")
        XCTAssertNil(api.pendingRoute(form: "cancel:J-1"), "answered: let go")
        XCTAssertEqual(try book.read(), before, "the manager's book waits for the Mac's copy")
        XCTAssertFalse(RoleMac.asked.contains("POST /api/store/deltas"))
    }

    func testADeclineGoesTheSameWayUnderItsOwnKey() async throws {
        let api = manager([G.declineQuote])
        RoleMac.answers["PATCH /api/orders/Q-1"] = (200, #"{"ok":true,"order":{"id":"Q-1","status":"cancelled","machineId":null,"machine":null}}"#)
        _ = try await api.updateOrderStatus(orderId: "Q-1", status: QuoteAnswer.decline.status)
        XCTAssertEqual(RoleMac.sent.first { $0.name == "PATCH /api/orders/Q-1" }?.body, ["status": .string("cancelled")])
    }

    func testALostReplyIsResentWithTheSameKey() async throws {
        let api = manager([G.cancelJob])
        RoleMac.answers["PATCH /api/orders/J-1"] = (200, cancelled)
        RoleMac.dropNext = true
        _ = await said { _ = try await api.updateOrderStatus(orderId: "J-1", status: "cancelled") }
        XCTAssertNotNil(api.pendingRoute(form: "cancel:J-1"), "kept: the Mac may have it")
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "cancelled")
        let keys = RoleMac.sent.filter { $0.name == "PATCH /api/orders/J-1" }.map(\.key)
        XCTAssertEqual(keys.count, 2)
        XCTAssertEqual(keys[0], keys[1], "the Mac replays its first answer")
    }

    func testWithoutTheKeyNothingIsSent() async {
        let api = manager([G.markDelivered])
        let words = await said { _ = try await api.updateOrderStatus(orderId: "J-1", status: "cancelled") }
        XCTAssertEqual(words, L10n.tr("job.cancel_on_mac.why"))
        XCTAssertFalse(RoleMac.asked.contains { $0.hasPrefix("PATCH") }, "\(RoleMac.asked)")
    }

    // MARK: - Refusals, in words

    func testEachRefusalIsSaidInWords() async {
        let cases: [(Int, String, String)] = [
            (403, #"{"reason":"role-scope","required":"orders:cancel"}"#, "job.cancel.not_granted"),
            (403, #"{"reason":"role-scope","required":"quote:write"}"#, "quote.decline.needs_manager"),
            (409, #"{"error":"Move refused","code":"qc_fail_not_cancel","params":{}}"#, "job.cancel_qc.why"),
            (409, #"{"error":"This job is voided or credited.","code":"not_cancellable"}"#, "job.cancel.not_cancellable"),
            (404, #"{"error":"Order not found"}"#, "route.order_gone"),
        ]
        for (status, body, key) in cases {
            RoleMac.reset()
            PendingRoutes.clearAll()
            let api = manager([G.cancelJob, G.declineQuote])
            RoleMac.answers["PATCH /api/orders/J-1"] = (status, body)
            let words = await said { _ = try await api.updateOrderStatus(orderId: "J-1", status: "cancelled") }
            XCTAssertEqual(words, L10n.tr(key), "\(status) \(body)")
            XCTAssertNotEqual(L10n.tr(key), key, "\(key) has words")
            XCTAssertNil(api.pendingRoute(form: "cancel:J-1"), "a refusal is definitive")
        }
    }

    // MARK: - Delivered: POST, keyed

    func testAGrantedDeliveredIsTheKeyedPost() async throws {
        let api = manager([G.markDelivered])
        RoleMac.answers["POST /api/orders/J-4/delivered"] =
            (200, #"{"ok":true,"order":{"id":"J-4","status":"completed","deliveredAt":"2026-12-16T09:00:00.000Z"}}"#)
        try await api.markDelivered(orderId: "J-4")
        let sent = try XCTUnwrap(RoleMac.sent.first { $0.name == "POST /api/orders/J-4/delivered" })
        XCTAssertEqual(sent.body, [:])
        XCTAssertNotNil(sent.key)
    }

    func testAlreadyDeliveredIsQuiet() async throws {
        let api = manager([G.markDelivered])
        RoleMac.answers["POST /api/orders/J-4/delivered"] =
            (200, #"{"ok":true,"unchanged":true,"order":{"id":"J-4","status":"completed","deliveredAt":"2026-12-15T09:00:00.000Z"}}"#)
        try await api.markDelivered(orderId: "J-4")
    }

    func testDeliveredRefusalsAreSaid() async {
        for (status, body, key) in [
            (409, #"{"error":"Only a finished job can be marked delivered.","code":"not_completed"}"#, "job.handover.refused"),
            (404, #"{"error":"Order not found"}"#, "route.order_gone"),
        ] {
            RoleMac.reset()
            PendingRoutes.clearAll()
            let api = manager([G.markDelivered])
            RoleMac.answers["POST /api/orders/J-1/delivered"] = (status, body)
            let words = await said { try await api.markDelivered(orderId: "J-1") }
            XCTAssertEqual(words, L10n.tr(key))
        }
    }

    func testDeliveredWithoutTheKeySendsNothing() async {
        let api = manager([G.cancelJob])
        let words = await said { try await api.markDelivered(orderId: "J-4") }
        XCTAssertEqual(words, L10n.tr("alert.print.needs_book"))
        XCTAssertFalse(RoleMac.asked.contains { $0.contains("/delivered") })
    }

    // MARK: - The screenshot flag is a debug build's alone

    /// `-KhaytGrants` (no book write, the grants set by hand) and the test
    /// seam `debugSetMacCan` exist only under `#if DEBUG`: every line naming
    /// them, in every source file, sits inside a DEBUG region, so a release
    /// build cannot read the flag (it would not compile a use outside one).
    func testTheGrantsFlagIsDebugOnly() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion")
        let files = try XCTUnwrap(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
            .compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
        var seen = 0
        for file in files {
            var stack: [Bool] = []   // per open #if: is this branch a DEBUG one?
            for (n, line) in try String(contentsOf: file, encoding: .utf8).components(separatedBy: "\n").enumerated() {
                let t = line.trimmingCharacters(in: .whitespaces)
                if t.hasPrefix("#if ") { stack.append(t == "#if DEBUG"); continue }
                if t.hasPrefix("#else") || t.hasPrefix("#elseif") { if !stack.isEmpty { stack[stack.count - 1] = false }; continue }
                if t.hasPrefix("#endif") { _ = stack.popLast(); continue }
                guard ["KhaytGrants", "debugGrants", "debugSetMacCan"].contains(where: { line.contains($0) }) else { continue }
                seen += 1
                XCTAssertTrue(stack.contains(true), "\(file.lastPathComponent):\(n + 1) outside #if DEBUG: \(t)")
            }
        }
        XCTAssertGreaterThanOrEqual(seen, 6, "the sweep found the flag's lines")
    }

    // MARK: - The page

    /// The page asks the Mac what it takes, and keeps the QC row and the
    /// confirm's second look on a phone without a writable book.
    func testThePageAsksTheMacAndKeepsTheQCRule() throws {
        let src = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views/OrderDetailPage.swift"), encoding: .utf8)
        XCTAssertTrue(src.contains(".task { if !api.mayWriteBook { await api.refreshMacCan() } }"))
        XCTAssertTrue(src.contains("api.cancelSnapshot(orderId: id, shown:"))
        XCTAssertFalse(OrderDetailPage.offersCancel(status: "qc", voided: false), "QC: failed on the Mac, whoever may cancel")
        // No book at all: the page's own copy is what is looked at again.
        let api = manager([G.cancelJob])
        XCTAssertEqual(api.cancelSnapshot(orderId: "J-1", shown: ("qc", false))?.status, "printing", "a held book is read")
        let bare = KhaytAPIClient(settings: ConnectionSettings(), protocols: [RoleMac.self],
                                  book: CompanionBook(directory: dir.appending(path: "none")))
        XCTAssertEqual(bare.cancelSnapshot(orderId: "J-1", shown: ("post", false))?.status, "post")
    }
}
