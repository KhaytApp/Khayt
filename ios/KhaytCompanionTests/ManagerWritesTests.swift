import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Audit Dec 2, sync H1: a manager's phone (paired by code) holds the book to
/// READ, but `POST /api/store/deltas` is the owner's (`book:write`). An edit
/// written into its book was refused 403 on every send, swallowed, and folded
/// back on top by each pull: saved on the phone, never on the Mac. A manager
/// writes through the role-checked routes instead, and its book is not touched.
@MainActor
final class ManagerWritesTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, String?, Bool)?

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "manager-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        RoleMac.reset()
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([.object(["id": .string("J-1"), "status": .string("printing"), "project": .string("Arm"),
                                         "date": .string("2026-12-01"), "rev": .number(3)])]),
            "inventory": .array([]), "wasteLog": .array([]), "machines": .array([]),
        ], scope: nil)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    private func client(role: String) -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode)
        s.host = RoleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = true; s.deviceRole = role
        return KhaytAPIClient(settings: s, protocols: [RoleMac.self], book: book)
    }

    private func waste() throws -> [JSONValue] {
        guard case .array(let rows)? = try book.read()["wasteLog"] else { return [] }
        return rows
    }

    func testAManagersWasteGoesByItsRouteNotIntoTheBook() async throws {
        let api = client(role: "manager")
        XCTAssertFalse(api.mayWriteBook)
        try await api.logWaste(WasteEntry(material: "PLA", failureType: "spaghetti", weight: 12, cost: 0, reason: "spaghetti", notes: "", machineId: nil, deduct: false))
        XCTAssertEqual(try waste(), [], "not written into a book the Mac will not take from this phone")
        XCTAssertTrue(RoleMac.asked.contains("POST /api/waste"))
        XCTAssertFalse(RoleMac.asked.contains("POST /api/store/deltas"))
        XCTAssertEqual(api.pendingCount, 0, "nothing stranded")
    }

    func testAManagersStageMoveIsTheMacsPatch() async throws {
        let api = client(role: "manager")
        _ = try await api.updateOrderStatus(orderId: "J-1", status: "post")
        XCTAssertTrue(RoleMac.asked.contains("PATCH /api/orders/J-1"))
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let job)? = rows.first else { return XCTFail() }
        XCTAssertEqual(job["status"], .string("printing"), "the book waits for the Mac's copy")
        XCTAssertEqual(api.pendingCount, 0)
    }

    func testAnEditWithNoRouteSaysItIsTheOwnersAndChangesNothing() async throws {
        let api = client(role: "manager")
        let before = try book.read()
        do {
            try await api.recordPayment(orderId: "J-1", totalPaid: 50, method: "cash")
            XCTFail("a manager's payment has no route yet")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("role.needs_owner_phone"))
        }
        XCTAssertEqual(try book.read(), before)
    }

    /// #2914 D1 and its test gap: EVERY edit no role-checked route takes yet —
    /// the six the audit named and the three the read found (mark shipped,
    /// the job's edit sheet, hand to a carrier) — says it is the owner's
    /// phone's, writes nothing and sends nothing.
    func testEveryEditWithNoRouteIsTheOwnersAndChangesNothing() async throws {
        let api = client(role: "manager")
        let before = try book.read()
        let waiting = try JSONDecoder().decode(WaitingListItem.self, from: Data(#"{"id":"WL-1"}"#.utf8))
        let edits: [(String, () async throws -> Void)] = [
            ("payment", { try await api.recordPayment(orderId: "J-1", totalPaid: 50, method: "cash") }),
            ("take from waiting list", { try await api.takeWaiting(waiting) }),
            ("quote shared", { try await api.markQuoteShared(orderId: "J-1") }),
            ("quote revise", { _ = try await api.reviseQuote(orderId: "J-1", fields: ["price": .number(9)]) }),
            ("care done", { try await api.markCareTaskDone(taskId: "T-1") }),
            ("care deferred", { try await api.deferCareTask(taskId: "T-1") }),
            ("supplier", { try await api.addSupplier(name: "Filaments Co", vatNumber: "") }),
            ("connector fields", {
                try await api.setConnectorFields(ConnectorsTests.connector(granted: nil), at: .order("J-1"),
                                                 values: ["x": .string("y")])
            }),
            ("mark shipped", { try await api.markShipped(orderId: "J-1") }),
            ("edit sheet", { _ = try await api.editOrder(orderId: "J-1", fields: ["price": .number(9)]) }),
            ("ship", { try await api.ship(orderId: "J-1", carrier: "smsa", service: nil, tracking: "123") }),
        ]
        for (name, edit) in edits {
            do {
                try await edit()
                XCTFail("\(name): a manager's phone wrote it")
            } catch {
                XCTAssertEqual(error.localizedDescription, L10n.tr("role.needs_owner_phone"), name)
            }
            XCTAssertEqual(try book.read(), before, "\(name): the book was changed")
        }
        XCTAssertFalse(RoleMac.asked.contains("POST /api/store/deltas"))
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// #2914 test gap: a MANAGER's edit stranded from before a demotion is
    /// still sent; the Mac's role refusal is said in the role's own words,
    /// and the edit is kept, not dropped.
    func testAManagersStrandedEditIsRefusedInTheRolesWords() async throws {
        let api = client(role: "manager")
        try book.appendRecord(collection: "wasteLog", record: ["id": .string("W-1"), "date": .string("2026-12-01")])
        await api.deliverPending()
        XCTAssertTrue(RoleMac.asked.contains("POST /api/store/deltas"))
        XCTAssertEqual(api.macRefused, L10n.tr("role.needs_owner_phone"))
        XCTAssertEqual(api.pendingCount, 1, "kept on the phone, not dropped")
    }

    func testAnOwnersEditStillGoesIntoTheBook() async throws {
        let api = client(role: "owner")
        XCTAssertTrue(api.mayWriteBook)
        try await api.logWaste(WasteEntry(material: "PLA", failureType: "spaghetti", weight: 12, cost: 0, reason: "spaghetti", notes: "", machineId: nil, deduct: false))
        XCTAssertEqual(try waste().count, 1)
    }

    /// A signed 403 on the delta route is said, not retried silently.
    func testADeltaRefusedForTheRoleIsSaid() async throws {
        let api = client(role: "owner")
        try book.appendRecord(collection: "wasteLog", record: ["id": .string("W-1"), "date": .string("2026-12-01")])
        await api.deliverPending()
        XCTAssertTrue(RoleMac.asked.contains("POST /api/store/deltas"), "the edit was sent")
        XCTAssertNotNil(api.macRefused, "the refusal reaches the screen")
    }
}

final class RoleMac: URLProtocol, @unchecked Sendable {
    static let host = "khayt-role.invalid"
    nonisolated(unsafe) static var asked: [String] = []
    static func reset() { asked = [] }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let path = request.url?.path ?? "", method = request.httpMethod ?? "GET"
        Self.asked.append("\(method) \(path)")
        var status = 404, body = #"{"error":"Not found"}"#
        switch (method, path) {
        case ("POST", "/api/store/deltas"):
            // As the Mac answers a phone without book:write (every manager;
            // the owner test sets it to see the refusal said).
            status = 403; body = #"{"error":"This phone's role cannot do that.","reason":"role-scope","required":"book:write"}"#
        case ("POST", "/api/waste"): status = 201; body = #"{"ok":true,"id":"W-9"}"#
        case ("PATCH", "/api/orders/J-1"): status = 200; body = #"{"ok":true}"#
        default: break
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
