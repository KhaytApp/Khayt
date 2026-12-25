import XCTest
import CryptoKit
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
        PendingRoutes.directoryForTesting = dir
        PendingRoutes.clearAll()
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
        PendingRoutes.clearAll()
        PendingRoutes.directoryForTesting = nil
    }

    private func client(role: String) -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        // Saved once: a second client in the same test must not save what the first one set.
        if saved == nil { saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.deviceRole, s.pairedByCode) }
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

    /// A payment as a new TOTAL is the owner's book edit: a manager's phone
    /// records the money received instead (`recordPaymentReceived`).
    func testAnEditWithNoRouteSaysItIsTheOwnersAndChangesNothing() async throws {
        let api = client(role: "manager")
        let before = try book.read()
        do {
            try await api.recordPayment(orderId: "J-1", totalPaid: 50, method: "cash")
            XCTFail("a manager's phone set a payment total")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("role.needs_owner_phone"))
        }
        XCTAssertEqual(try book.read(), before)
    }

    /// #2914 D1 and its test gap: EVERY edit no role-checked route takes yet
    /// says it is the owner's phone's, writes nothing and sends nothing. Since
    /// #2941 the rest go by route (`testAManagersEditsGoByTheirRoutes`); these
    /// wait for part 2 (revise, connector fields, the edit sheet), and a
    /// payment as a total is the owner's for good.
    func testEveryEditWithNoRouteIsTheOwnersAndChangesNothing() async throws {
        let api = client(role: "manager")
        let before = try book.read()
        let waiting = try JSONDecoder().decode(WaitingListItem.self, from: Data(#"{"id":"WL-1"}"#.utf8))
        let edits: [(String, () async throws -> Void)] = [
            ("payment total", { try await api.recordPayment(orderId: "J-1", totalPaid: 50, method: "cash") }),
            ("quote revise", { _ = try await api.reviseQuote(orderId: "J-1", fields: ["price": .number(9)]) }),
            ("connector fields", {
                try await api.setConnectorFields(ConnectorsTests.connector(granted: nil), at: .order("J-1"),
                                                 values: ["x": .string("y")])
            }),
            ("edit sheet", { _ = try await api.editOrder(orderId: "J-1", fields: ["price": .number(9)]) }),
            // A void and a credit note are the owner's (security review, Dec 9, LOW 5).
            ("void invoice", { try await api.voidInvoice(orderId: "J-1", reason: "x", logWaste: false) }),
            ("credit note", { try await api.issueCreditNote(orderId: "J-1", amount: 10, reason: "x", seenRoom: 10) }),
            // A payment plan's writes are the owner's, as Record payment is (#3192 review).
            ("plan save", { try await api.savePlan(orderId: "J-1", rows: [PlanRow(id: "P1", amount: 10, dueDate: "2027-01-01")], opened: []) }),
            ("plan cover", { try await api.coverPlanRow(orderId: "J-1", rows: [], opened: [], rowId: "P1") }),
            ("plan record", { try await api.recordPlanRow(orderId: "J-1", rows: [], opened: [], rowId: "P1", method: "cash", paidAt: "2026-12-09") }),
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
        try book.appendRecord(.test, collection: "wasteLog", record: ["id": .string("W-1"), "date": .string("2026-12-01")])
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
        try book.appendRecord(.test, collection: "wasteLog", record: ["id": .string("W-1"), "date": .string("2026-12-01")])
        await api.deliverPending()
        XCTAssertTrue(RoleMac.asked.contains("POST /api/store/deltas"), "the edit was sent")
        XCTAssertNotNil(api.macRefused, "the refusal reaches the screen")
    }
}

// MARK: - The manager's routes (#2941, manager-routes-contract.md)

extension ManagerWritesTests {
    /// Each edit part 1 serves goes to its route with its own key and the
    /// body the rule reads; the book is left for the Mac's copy, nothing is
    /// sent as a delta, nothing is left pending.
    func testAManagersEditsGoByTheirRoutes() async throws {
        let api = client(role: "manager")
        let before = try book.read()
        let waiting = try JSONDecoder().decode(WaitingListItem.self, from: Data(#"{"id":"WL-1","project":"Vase"}"#.utf8))
        let routes: [(String, [String: JSONValue], () async throws -> Void)] = [
            ("POST /api/orders/J-1/payment", ["amount": .number(50), "method": .string("cash")],
             { try await api.recordPaymentReceived(orderId: "J-1", amount: 50, method: "cash") }),
            ("POST /api/waiting-list/WL-1/take", [:], { try await api.takeWaiting(waiting) }),
            ("POST /api/orders/J-1/shared", [:], { try await api.markQuoteShared(orderId: "J-1") }),
            ("POST /api/machines/care/T-1/done", [:], { try await api.markCareTaskDone(taskId: "T-1") }),
            ("POST /api/machines/care/T-1/defer", [:], { try await api.deferCareTask(taskId: "T-1") }),
            ("POST /api/suppliers", ["name": .string("Filaments Co"), "vatNumber": .string("300")],
             { try await api.addSupplier(name: "Filaments Co", vatNumber: "300") }),
            ("POST /api/orders/J-1/shipped", [:], { try await api.markShipped(orderId: "J-1") }),
            ("POST /api/orders/J-1/ship", ["carrier": .string("smsa"), "tracking": .string("123")],
             { try await api.ship(orderId: "J-1", carrier: "smsa", service: nil, tracking: "123") }),
        ]
        for (route, _, _) in routes { RoleMac.answers[route] = (200, #"{"ok":true}"#) }
        for (route, body, edit) in routes {
            try await edit()
            guard let sent = RoleMac.sent.last(where: { $0.name == route }) else { XCTFail("\(route) not asked"); continue }
            XCTAssertEqual(sent.body, body, route)
            XCTAssertNotNil(sent.key, "\(route) carried no Idempotency-Key")
            XCTAssertEqual(try book.read(), before, "\(route): written into the book")
        }
        XCTAssertEqual(Set(RoleMac.sent.compactMap(\.key)).count, routes.count, "two actions shared a key")
        XCTAssertFalse(RoleMac.asked.contains("POST /api/store/deltas"))
        XCTAssertEqual(api.pendingCount, 0)
    }

    /// #2941 D2: the money received, never a total — and never a total
    /// worked out from this phone's copy, which a second phone's would
    /// overwrite. Nothing to add is refused here, and nothing is asked.
    func testAManagersPaymentIsTheMoneyReceived() async throws {
        let api = client(role: "manager")
        RoleMac.answers["POST /api/orders/J-1/payment"] = (200, #"{"ok":true,"paymentId":"pay_1"}"#)
        try await api.recordPaymentReceived(orderId: "J-1", amount: 20.0044, method: "card")
        let paid = RoleMac.sent.last { $0.name == "POST /api/orders/J-1/payment" }
        // Thousandths, not cents (#3509, lan-payment-places-vectors): the Mac
        // keeps it to the job currency's places.
        XCTAssertEqual(paid?.body, ["amount": .number(20.004), "method": .string("card")])
        XCTAssertNil(paid?.body["totalPaid"])
        XCTAssertTrue(RoleMac.asked.contains("GET /api/store"), "the Mac's copy was not pulled after")
        // #2975 read (LOW): the pull after did not come back (this stub has no
        // book): saved, and said so, so nobody sends it again.
        XCTAssertTrue(api.savedNotShown)
        RoleMac.sent = []
        do {
            try await api.recordPaymentReceived(orderId: "J-1", amount: 0, method: "cash")
            XCTFail("nothing received was sent")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("pay.positive_only"))
        }
        XCTAssertFalse(RoleMac.sent.contains { $0.name == "POST /api/orders/J-1/payment" })
        // A fils is money: the KWD vector's whole 10.345 goes as 10.345.
        try await api.recordPaymentReceived(orderId: "J-1", amount: 10.345, method: "cash", currency: "KWD")
        XCTAssertEqual(RoleMac.sent.last { $0.name == "POST /api/orders/J-1/payment" }?.body["amount"], .number(10.345))
        // Under half a fils is nothing received.
        RoleMac.sent = []
        do {
            try await api.recordPaymentReceived(orderId: "J-1", amount: 0.0004, method: "cash")
            XCTFail("under half a fils was sent")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("pay.positive_only"))
        }
        XCTAssertFalse(RoleMac.sent.contains { $0.name == "POST /api/orders/J-1/payment" })
    }

    /// The Mac's refusals, in this app's words: more than owed (with the
    /// balance), nothing to add, a job that takes no payment, a role or an
    /// older Mac without the route, a request already taken.
    func testTheRoutesRefusalsAreSaid() async throws {
        let api = client(role: "manager")
        let path = "POST /api/orders/J-1/payment"
        let cases: [(Int, String, String)] = [
            (409, #"{"error":"More than is owed on this job.","code":"over_balance","balance":20}"#,
             L10n.format("pay.over_balance", Money.text(20, "SAR"))),
            (400, #"{"error":"x","code":"positive_only"}"#, L10n.tr("pay.positive_only")),
            (409, #"{"error":"x","code":"not_payable"}"#, L10n.tr("pay.not_payable")),
            (403, #"{"error":"x","reason":"role-scope","required":"invoicing:write"}"#, L10n.tr("role.needs_owner_phone")),
            // A Mac before #2941: no such route, so the owner's.
            (403, #"{"reason":"role-scope","required":"owner"}"#, L10n.tr("route.mac_update")),
            (404, #"{"error":"Order not found"}"#, "Order not found"),
        ]
        for (status, body, said) in cases {
            RoleMac.answers[path] = (status, body)
            do {
                try await api.recordPaymentReceived(orderId: "J-1", amount: 50, method: "cash", currency: "SAR")
                XCTFail("\(status) read as saved")
            } catch {
                XCTAssertEqual(error.localizedDescription, said, body)
            }
        }
        RoleMac.answers["POST /api/waiting-list/WL-1/take"] = (409, #"{"error":"x","code":"already"}"#)
        let waiting = try JSONDecoder().decode(WaitingListItem.self, from: Data(#"{"id":"WL-1","project":"Vase"}"#.utf8))
        do {
            try await api.takeWaiting(waiting)
            XCTFail("a request already taken read as taken")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("intake.take.already"))
        }
    }

    /// A lost answer: the retry carries the SAME key, so the Mac replays its
    /// first answer rather than taking the money twice. Once answered, the
    /// next payment is a new one, with a new key.
    func testARetryAfterNoAnswerIsTheSamePayment() async throws {
        let api = client(role: "manager")
        RoleMac.answers["POST /api/orders/J-1/payment"] = (200, #"{"ok":true}"#)
        RoleMac.dropNext = true
        do { try await api.recordPaymentReceived(orderId: "J-1", amount: 50, method: "cash") } catch {}
        try await api.recordPaymentReceived(orderId: "J-1", amount: 50, method: "cash")
        try await api.recordPaymentReceived(orderId: "J-1", amount: 50, method: "cash")
        let keys = RoleMac.sent.filter { $0.name == "POST /api/orders/J-1/payment" }.map(\.key)
        XCTAssertEqual(keys.count, 3)
        XCTAssertEqual(keys[0], keys[1], "the retry was a second payment")
        XCTAssertNotEqual(keys[1], keys[2], "a new payment replayed the last one")
    }

    private struct Pull: Encodable {
        let whole: Bool
        let scope: BookScope.Taken
        let store: [String: JSONValue]
    }

    /// The Mac's book, as `GET /api/store` answers it: J-1 at `paid`.
    private func macBook(paid: Double, audit: [JSONValue]? = nil) throws -> String {
        var job: [String: JSONValue] = ["id": .string("J-1"), "status": .string("completed"), "project": .string("Arm"),
                                        "date": .string("2026-12-01"), "price": .number(100),
                                        "paidAmount": .number(paid), "rev": .number(4)]
        if let audit { job["paymentAudit"] = .array(audit) }
        let store: [String: JSONValue] = [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([.object(job)]),
            "inventory": .array([]), "wasteLog": .array([]), "machines": .array([]),
        ]
        let taken = BookScope.take(from: store)
        let data = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
        return String(decoding: data, as: UTF8.self)
    }

    /// A payment whose answer was lost.
    private func lostPayment(_ api: KhaytAPIClient, amount: Double = 50) async {
        RoleMac.answers["POST /api/orders/J-1/payment"] = (200, #"{"ok":true}"#)
        RoleMac.dropNext = true
        do { try await api.recordPaymentReceived(orderId: "J-1", amount: amount, method: "cash") } catch {}
    }

    /// A Mac's audit line for a phone payment (#2941).
    private func auditLine(_ id: String, device: String, added: Double, at: Date = Date()) -> JSONValue {
        .object(["id": .string(id), "at": .string(ISO8601DateFormatter.withFractions.string(from: at)),
                 "device": .string(device), "role": .string("manager"), "added": .number(added),
                 "total": .number(added), "method": .string("cash")])
    }

    /// This phone, enrolled: the id the Mac's audit names it by.
    private func enrolled(_ api: KhaytAPIClient) {
        settings?.device = DeviceKey.Credential(deviceId: "dev-me", key: "a2V5", identityKey: settings?.macIdentityKey ?? "")
    }

    /// #2975 third read: exact. This device's line for this amount, new
    /// since it was sent: landed, and let go.
    func testCheckFindsThisPhonesAuditLine() async throws {
        let api = client(role: "manager")
        enrolled(api)
        defer { settings?.device = nil }
        await lostPayment(api)
        RoleMac.answers["GET /api/store"] = (200, try macBook(paid: 50, audit: [auditLine("pay_1", device: "dev-me", added: 50)]))
        let result = await api.checkPayment(orderId: "J-1")
        XCTAssertEqual(result, .landed)
        XCTAssertNil(api.pendingPayment(orderId: "J-1"))
    }

    /// #2975 third read: another phone took the same money on this job in
    /// between. The paid total matches, but no line is THIS device's: not
    /// landed, so the customer's payment is not lost unrecorded.
    func testAnotherPhonesPaymentInBetweenIsNotThisOne() async throws {
        let api = client(role: "manager")
        enrolled(api)
        defer { settings?.device = nil }
        await lostPayment(api)
        RoleMac.answers["GET /api/store"] = (200, try macBook(paid: 50, audit: [auditLine("pay_9", device: "dev-other", added: 50)]))
        guard case .notLanded = await api.checkPayment(orderId: "J-1") else { return XCTFail("another phone's payment read as this one") }
        XCTAssertNotNil(api.pendingPayment(orderId: "J-1"))
        // Nor a line of this device's the phone already knew when it sent.
        api.discardPendingRoute(form: "pay:J-1")
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([.object(["id": .string("J-1"), "status": .string("completed"), "project": .string("Arm"),
                                         "date": .string("2026-12-01"), "price": .number(100), "paidAmount": .number(50),
                                         "paymentAudit": .array([auditLine("pay_1", device: "dev-me", added: 50)]),
                                         "rev": .number(5)])]),
            "inventory": .array([]), "wasteLog": .array([]), "machines": .array([]),
        ], scope: nil)
        await lostPayment(api)
        RoleMac.answers["GET /api/store"] = (200, try macBook(paid: 50, audit: [auditLine("pay_1", device: "dev-me", added: 50)]))
        guard case .notLanded = await api.checkPayment(orderId: "J-1") else { return XCTFail("an earlier payment read as this one") }
        // And no audit at all on a job: not landed (a Mac that took it wrote one).
        RoleMac.answers["GET /api/store"] = (200, try macBook(paid: 100))
        guard case .notLanded = await api.checkPayment(orderId: "J-1") else { return XCTFail("no audit read as landed") }
    }

    /// A phone that does not know its device id falls back to the paid
    /// total: what it saw before, plus the amount.
    func testCheckLetsGoAPaymentThatLanded() async throws {
        let api = client(role: "manager")
        await lostPayment(api)
        XCTAssertNotNil(api.pendingPayment(orderId: "J-1"))
        RoleMac.answers["GET /api/store"] = (200, try macBook(paid: 50))
        let landed = await api.checkPayment(orderId: "J-1")
        XCTAssertEqual(landed, .landed)
        XCTAssertNil(api.pendingPayment(orderId: "J-1"), "landed, and still held: Resend would pay again")
    }

    /// Not there on the Mac: kept, and Resend is the way on. The Mac not
    /// answering is unknown, never landed.
    func testCheckKeepsAPaymentThatDidNotLand() async throws {
        let api = client(role: "manager")
        await lostPayment(api)
        RoleMac.answers["GET /api/store"] = (200, try macBook(paid: 0))
        guard case .notLanded(let state) = await api.checkPayment(orderId: "J-1") else { return XCTFail("read as landed") }
        XCTAssertEqual(state?.paid, 0)
        XCTAssertNotNil(api.pendingPayment(orderId: "J-1"))
        RoleMac.answers["GET /api/store"] = (404, #"{"error":"Not found"}"#)
        let unknown = await api.checkPayment(orderId: "J-1")
        XCTAssertEqual(unknown, .unreachable)
        XCTAssertNotNil(api.pendingPayment(orderId: "J-1"), "unknown, and let go")
    }

    /// "It's saved — discard": let go, and the next payment is a new one.
    func testDiscardLetsTheNextPaymentGo() async throws {
        let api = client(role: "manager")
        await lostPayment(api)
        api.discardPendingRoute(form: "pay:J-1")
        XCTAssertNil(api.pendingPayment(orderId: "J-1"))
        try await api.recordPaymentReceived(orderId: "J-1", amount: 70, method: "card")
        let keys = RoleMac.sent.filter { $0.name == "POST /api/orders/J-1/payment" }.map(\.key)
        XCTAssertEqual(keys.count, 2)
        XCTAssertNotEqual(keys[0], keys[1])
    }

    /// #2975 second read (MED): another shop's J-1 is not this one's. Held per
    /// Mac identity; cleared outright on unpair, a forgotten Mac and a book
    /// switch (`PendingRoutes.clearAll`).
    func testAnUnansweredPaymentBelongsToItsShop() async throws {
        let api = client(role: "manager")
        let keptIdentity = settings?.macIdentityKey ?? ""
        defer { settings?.macIdentityKey = keptIdentity }
        settings?.macIdentityKey = "mac-A"
        await lostPayment(api)
        XCTAssertNotNil(api.pendingPayment(orderId: "J-1"))
        settings?.macIdentityKey = "mac-B"
        XCTAssertNil(api.pendingPayment(orderId: "J-1"), "another shop's sheet locked onto this one's payment")
        RoleMac.answers["POST /api/orders/J-1/payment"] = (200, #"{"ok":true}"#)
        try await api.recordPaymentReceived(orderId: "J-1", amount: 70, method: "cash")
        settings?.macIdentityKey = "mac-A"
        XCTAssertEqual(api.pendingPayment(orderId: "J-1")?.amount, 50, "the other shop's answer let this one go")
        PendingRoutes.clearAll()
        XCTAssertNil(api.pendingPayment(orderId: "J-1"))
    }

    /// A parcel sent and never answered: only the same parcel goes again; a
    /// different tracking number is refused and not sent; discard lets it go.
    /// Kept as a digest: the tracking number is not on disk.
    func testAnUnansweredShipmentIsHeldLikeAPayment() async throws {
        let api = client(role: "manager")
        let path = "POST /api/orders/J-1/ship"
        RoleMac.answers[path] = (200, #"{"ok":true}"#)
        RoleMac.dropNext = true
        do { try await api.ship(orderId: "J-1", carrier: "smsa", service: nil, tracking: "TRK-123") } catch {}
        XCTAssertNotNil(api.pendingRoute(form: "ship:J-1"))
        let onDisk = try String(contentsOf: PendingRoutes.file, encoding: .utf8)
        XCTAssertFalse(onDisk.contains("TRK-123"), "the tracking number was kept on disk")
        let before = RoleMac.sent.count
        do {
            try await api.ship(orderId: "J-1", carrier: "smsa", service: nil, tracking: "TRK-999")
            XCTFail("a different parcel went while the first may be saved")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("route.pending_differs"))
        }
        XCTAssertEqual(RoleMac.sent.count, before)
        api.discardPendingRoute(form: "ship:J-1")
        try await api.ship(orderId: "J-1", carrier: "smsa", service: nil, tracking: "TRK-999")
        XCTAssertNil(api.pendingRoute(form: "ship:J-1"))
    }

    /// The owner's phone is unchanged: its edits go into the book, no route.
    func testAnOwnersPhoneStillWritesItsBook() async throws {
        let api = client(role: "owner")
        XCTAssertTrue(api.mayWriteBook)
        try await api.addSupplier(name: "Filaments Co", vatNumber: "300")
        guard case .array(let rows)? = try book.read()["suppliers"] else { return XCTFail("no supplier in the book") }
        XCTAssertEqual(rows.count, 1, "the owner's supplier was not written into the book")
        XCTAssertFalse(RoleMac.asked.contains("POST /api/suppliers"))
    }

    /// Who may take money: the owner (its book) and a manager (the route),
    /// never an operator — the sheet is not offered there.
    func testOnlyAnOwnerOrAManagerTakesPayment() {
        XCTAssertTrue(client(role: "owner").mayTakePayment)
        XCTAssertTrue(client(role: "manager").mayTakePayment)
        XCTAssertFalse(client(role: "operator").mayTakePayment)
    }

    /// #2975 read (HIGH): still running on the Mac when the phone gave up
    /// (409 in flight) — and a 5xx — keep the key: Save again is the SAME
    /// payment, never a second one.
    func testStillRunningOnTheMacKeepsTheKey() async throws {
        let api = client(role: "manager")
        let path = "POST /api/orders/J-1/payment"
        RoleMac.answers[path] = (409, #"{"error":"idempotency_in_flight"}"#)
        do {
            try await api.recordPaymentReceived(orderId: "J-1", amount: 50, method: "cash")
            XCTFail("in flight read as saved")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("route.in_flight"))
        }
        RoleMac.answers[path] = (503, #"{"error":"busy"}"#)
        do { try await api.recordPaymentReceived(orderId: "J-1", amount: 50, method: "cash") } catch {}
        RoleMac.answers[path] = (200, #"{"ok":true}"#)
        try await api.recordPaymentReceived(orderId: "J-1", amount: 50, method: "cash")
        let keys = RoleMac.sent.filter { $0.name == path }.map(\.key)
        XCTAssertEqual(keys.count, 3)
        XCTAssertEqual(Set(keys).count, 1, "a payment still running was sent again as a new one")
        XCTAssertNil(api.pendingPayment(orderId: "J-1"), "answered, and still held")
    }

    /// A double tap: both sends are the same payment, one key.
    func testADoubleTapIsOnePayment() async throws {
        let api = client(role: "manager")
        let path = "POST /api/orders/J-1/payment"
        RoleMac.answers[path] = (200, #"{"ok":true}"#)
        // The first send's answer waits for the second send: the two overlap
        // every time, so the test cannot pass or fail on load (Dev Hub, Dec 14).
        RoleMac.holdUntil[path] = 2
        async let first: Void = api.recordPaymentReceived(orderId: "J-1", amount: 50, method: "cash")
        async let second: Void = api.recordPaymentReceived(orderId: "J-1", amount: 50, method: "cash")
        _ = try await (first, second)
        let keys = RoleMac.sent.filter { $0.name == path }.map(\.key)
        XCTAssertEqual(keys.count, 2)
        XCTAssertEqual(Set(keys).count, 1, "a double tap was two payments")
    }

    /// #2975 read (MED): a lost reply, then the app killed. Reopened, the
    /// payment is still known as unanswered: only the same one may go (same
    /// key, so the Mac replays it), a different amount is refused and not
    /// sent, and an answer lets it go.
    func testAnUnansweredPaymentOutlivesARestart() async throws {
        let path = "POST /api/orders/J-1/payment"
        RoleMac.answers[path] = (200, #"{"ok":true}"#)
        RoleMac.dropNext = true
        do {
            try await client(role: "manager").recordPaymentReceived(orderId: "J-1", amount: 50, method: "cash")
        } catch {}
        let reopened = client(role: "manager")
        XCTAssertEqual(reopened.pendingPayment(orderId: "J-1")?.amount, 50)
        XCTAssertEqual(reopened.pendingPayment(orderId: "J-1")?.method, "cash")
        let sentBefore = RoleMac.sent.count
        do {
            try await reopened.recordPaymentReceived(orderId: "J-1", amount: 70, method: "cash")
            XCTFail("a different amount went while the first may be saved")
        } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("route.pending_differs"))
        }
        XCTAssertEqual(RoleMac.sent.count, sentBefore, "the different amount was sent")
        try await reopened.recordPaymentReceived(orderId: "J-1", amount: 50, method: "cash")
        let keys = RoleMac.sent.filter { $0.name == path }.map(\.key)
        XCTAssertEqual(keys.count, 2)
        XCTAssertEqual(keys[0], keys[1], "the resend after a restart was a new payment")
        XCTAssertNil(reopened.pendingPayment(orderId: "J-1"))
    }
}

final class RoleMac: URLProtocol, @unchecked Sendable {
    static let host = "khayt-role.invalid"
    nonisolated(unsafe) static var asked: [String] = []
    /// A route's answer, by "METHOD /path": (status, body).
    nonisolated(unsafe) static var answers: [String: (Int, String)] = [:]
    /// A route's answer worked out from what the request carried (before `answers`).
    nonisolated(unsafe) static var respond: [String: ([String: JSONValue]) -> (Int, String)] = [:]
    /// What each request carried, in order: its name, JSON body, Idempotency-Key.
    nonisolated(unsafe) static var sent: [(name: String, body: [String: JSONValue], key: String?)] = []
    /// The next request gets no answer at all (a lost reply).
    nonisolated(unsafe) static var dropNext = false
    /// The device key this Mac signs its answers to a SIGNED request with
    /// (`x-khayt-reply-mac`, as `LanServer.signedForPhone`); nil signs nothing.
    nonisolated(unsafe) static var signKey: Data?
    /// Routes ("METHOD /path") whose answers go unsigned anyway (forged on the way).
    nonisolated(unsafe) static var unsigned: Set<String> = []
    /// Routes whose answers carry a reply MAC under the WRONG key (forged, not just stripped).
    nonisolated(unsafe) static var wrongMac: Set<String> = []
    /// Routes answered once with the Mac's signed `device-clock` 401 before their real answer.
    nonisolated(unsafe) static var clockFirst: Set<String> = []
    /// The nonce each request was signed with, in order.
    nonisolated(unsafe) static var nonces: [(name: String, nonce: String)] = []
    /// Routes whose answers are held until this many requests to them have
    /// arrived: two sends that must overlap DO overlap, whatever the load.
    /// After 5 s the held ones are answered anyway, so a send that never
    /// comes fails the test instead of hanging it.
    nonisolated(unsafe) static var holdUntil: [String: Int] = [:]
    private static let heldLock = NSLock()
    nonisolated(unsafe) private static var held: [String: [() -> Void]] = [:]
    static func reset() {
        asked = []; answers = [:]; respond = [:]; sent = []; dropNext = false; signKey = nil; unsigned = []
        wrongMac = []; clockFirst = []; nonces = []; holdUntil = [:]
        heldLock.withLock { held = [:] }
    }

    /// Answers now, or holds the answer until `holdUntil[name]` requests have come.
    private static func answer(_ name: String, _ send: @escaping () -> Void) {
        guard let need = holdUntil[name] else { return send() }
        let ready: [() -> Void]? = heldLock.withLock {
            held[name, default: []].append(send)
            guard held[name]!.count >= need else { return nil }
            defer { held[name] = nil }
            return held[name]
        }
        if let ready { ready.forEach { $0() }; return }
        DispatchQueue.global().asyncAfter(deadline: .now() + 5) {
            let late = heldLock.withLock { defer { held[name] = nil }; return held[name] ?? [] }
            late.forEach { $0() }
        }
    }

    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == host }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let path = request.url?.path ?? "", method = request.httpMethod ?? "GET"
        Self.asked.append("\(method) \(path)")
        var payload = request.httpBody
        if payload == nil, let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var data = Data(); var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; data.append(buf, count: n) }
            payload = data
        }
        var fields: [String: JSONValue] = [:]
        if let payload, case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: payload) { fields = o }
        Self.sent.append(("\(method) \(path)", fields, request.value(forHTTPHeaderField: "Idempotency-Key")))
        if Self.dropNext {
            Self.dropNext = false
            client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
            return
        }
        if let nonce = request.value(forHTTPHeaderField: "x-khayt-nonce") { Self.nonces.append(("\(method) \(path)", nonce)) }
        var status = 404, body = #"{"error":"Not found"}"#
        if Self.clockFirst.remove("\(method) \(path)") != nil {
            status = 401
            body = #"{"error":"clock","reason":"device-clock","now":\#(Int(Date().timeIntervalSince1970))}"#
        }
        else if let answer = Self.respond["\(method) \(path)"] { (status, body) = answer(fields) }
        else if let answer = Self.answers["\(method) \(path)"] { (status, body) = answer }
        else { switch (method, path) {
        case ("POST", "/api/store/deltas"):
            // As the Mac answers a phone without book:write (every manager;
            // the owner test sets it to see the refusal said).
            status = 403; body = #"{"error":"This phone's role cannot do that.","reason":"role-scope","required":"book:write"}"#
        case ("POST", "/api/waste"): status = 201; body = #"{"ok":true,"id":"W-9"}"#
        case ("PATCH", "/api/orders/J-1"): status = 200; body = #"{"ok":true}"#
        default: break
        } }
        var headerFields = ["Content-Type": "application/json"]
        if let key = Self.signKey, !Self.unsigned.contains("\(method) \(path)"),
           request.value(forHTTPHeaderField: "x-khayt-device") != nil,
           let nonce = request.value(forHTTPHeaderField: "x-khayt-nonce") {
            headerFields["x-khayt-reply-mac"] = Data(HMAC<SHA256>.authenticationCode(
                for: DeviceKey.replyText(nonce: nonce, status: status, body: Data(body.utf8)),
                using: SymmetricKey(data: Self.wrongMac.contains("\(method) \(path)")
                                    ? Data(repeating: 9, count: 32) : key))).base64EncodedString()
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: headerFields)!
        let client = client, payloadOut = Data(body.utf8)
        Self.answer("\(method) \(path)") { [self] in
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: payloadOut)
            client?.urlProtocolDidFinishLoading(self)
        }
    }
}
