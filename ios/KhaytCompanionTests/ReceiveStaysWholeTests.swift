import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A delivery booked in on the phone is one edit in several records: the
/// order, the spool (or the new lot's), the expense. The Mac takes or refuses
/// it whole; the phone must too (review of Dec 22, H2). Sent in part, the
/// order read received and its cost was booked while the grams never arrived;
/// or, received on the Mac as well, one delivery was paid for twice.
@MainActor
final class ReceiveStaysWholeTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, Int, String, Bool, Bool, Bool, String?)?
    private let defaultsKeys = [KhaytAPIClient.notKeptKey, KhaytAPIClient.notKeptNamesKey,
                                KhaytAPIClient.notKeptNamesShopKey, KhaytAPIClient.notSavedKey,
                                KhaytAPIClient.takesOrdersKey]
    private static let ok = #"{"applied":3,"skipped":0,"removed":0,"dropped":0}"#

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "whole-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        StaleMac.reset()
        SyncGuardDefaults.reset()
        for key in defaultsKeys { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.en)
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        for key in defaultsKeys { UserDefaults.standard.removeObject(forKey: key) }
        L10n.setLanguage(.system)
        CompanionBook.swapLosesForTesting = nil
        StaleMac.reset()
        try? FileManager.default.removeItem(at: dir)
    }

    /// `takesOrders`: what an earlier pull from this Mac showed; nil, none yet.
    private func client(takesOrders: Bool? = true) -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        if saved == nil { saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) }
        s.host = StaleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, protocols: [StaleMac.self], book: book)
        api.setCloudForTesting(nil)
        if let takesOrders {
            api.noteTakesOrders(takesOrders ? BookScope.take(from: [:]).taken : .init(collections: [:], omitted: [], takenAt: ""))
        }
        return api
    }

    // MARK: - The shop

    private func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { o } else { [:] } }
    private func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { a } else { [] } }
    private func num(_ v: JSONValue?) -> Double { if case .number(let n)? = v { n } else { 0 } }

    /// PO-1 open for spool INV-1: the shared fixture's `top-up` book.
    private func shop() throws -> [String: JSONValue] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/po-phone-write-vectors.json")
        let root = obj(try JSONValue.parse(Data(contentsOf: url)))
        let c = try XCTUnwrap(arr(root["cases"]).map(obj).first { $0["name"] == .string("top-up") })
        var book = obj(c["book"])
        book["settings"] = .object(["currency": .string("SAR")])
        return book
    }

    private func row(_ store: [String: JSONValue], _ key: String) -> [String: JSONValue]? { ImportHold.row(store, key) }

    private func with(_ store: [String: JSONValue], _ key: String,
                      _ change: (inout [String: JSONValue]) -> Void) -> [String: JSONValue] {
        let parts = key.split(separator: "/", maxSplits: 1).map(String.init)
        var out = store
        out[parts[0]] = .array(arr(store[parts[0]]).map { v in
            guard case .object(var o) = v, o["id"] == .string(parts[1]) else { return v }
            change(&o)
            return .object(o)
        })
        return out
    }

    /// The Mac's own change to a record, `revs` writes later.
    private func onTheMac(_ store: [String: JSONValue], _ key: String, revs: Double = 1,
                          _ change: (inout [String: JSONValue]) -> Void) -> [String: JSONValue] {
        with(store, key) { o in
            change(&o)
            o["rev"] = .number(self.num(o["rev"]) + revs)
            o["updatedAt"] = .string("2026-12-22T09:00:00.000Z")
        }
    }

    private struct Pull: Encodable {
        let whole: Bool
        let scope: BookScope.Taken
        let store: [String: JSONValue]
    }

    private func macHolds(_ store: [String: JSONValue]) throws {
        let taken = BookScope.take(from: store)
        StaleMac.store = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
    }

    /// The phone marks PO-1 received, as the sheet does: one journalled write.
    @discardableResult
    private func receiveOnThePhone(lot: String = "", expense: String = "EXP-1") async throws -> [String: JSONValue] {
        let before = try book.read()
        var after = before
        _ = try await PurchaseOrderBook.receive(
            &after, orderId: "PO-1", quantity: 600, notes: "", lot: lot, bill: .init(), engine: try KhaytEngine(),
            today: "2026-12-22", ids: .init(expense: expense, newSpool: "INV-NEW"), expenseLabel: "PO receive")
        XCTAssertTrue(try book.swap(from: before, to: after, as: BookEdit(.receiveGoods, "PO-1")))
        return try book.read()
    }

    private func stale(_ rows: [(String, Double)]) -> String {
        let named = rows.map { key, rev in
            let p = key.split(separator: "/", maxSplits: 1)
            return #"{"collection":"\#(p[0])","id":"\#(p[1])","baseRev":1,"rev":\#(Int(rev))}"#
        }
        return #"{"error":"stale","stale":[\#(named.joined(separator: ","))]}"#
    }

    /// Nothing of the phone's receive is left, here or on its way.
    private func assertTakenBack(_ api: KhaytAPIClient, mac: [String: JSONValue], sends: Int,
                                 file: StaticString = #filePath, line: UInt = #line) throws {
        let now = try book.read()
        XCTAssertNil(row(now, "expenses/EXP-1"), "the expense stayed", file: file, line: line)
        XCTAssertNil(row(now, "inventory/INV-NEW"), "the new lot's spool stayed", file: file, line: line)
        XCTAssertEqual(row(now, "purchaseOrders/PO-1"), row(mac, "purchaseOrders/PO-1"), "the order is not the Mac's", file: file, line: line)
        XCTAssertEqual(row(now, "inventory/INV-1"), row(mac, "inventory/INV-1"), "the spool is not the Mac's", file: file, line: line)
        XCTAssertEqual(StaleMac.posted.count, sends, "part of a delivery was sent", file: file, line: line)
        XCTAssertEqual(api.pendingCount, 0, file: file, line: line)
        let name = try XCTUnwrap(PhonePurchaseOrder(row: .object(try XCTUnwrap(row(mac, "purchaseOrders/PO-1"))))?.itemName)
        XCTAssertTrue(api.notSavedOnMac?.contains(name) == true, "not said by name: \(api.notSavedOnMac ?? "nothing")", file: file, line: line)
    }

    // MARK: - It comes back whole

    /// H2, first half: a job took 50 g off the spool on the Mac.
    func testAStaleSpoolTakesTheOrderAndTheExpenseBackWithIt() async throws {
        let shop = try shop()
        try book.replace(with: shop, scope: nil)
        try await receiveOnThePhone()
        let mac = onTheMac(shop, "inventory/INV-1") { $0["weight"] = .number(self.num($0["weight"]) - 50) }
        try macHolds(mac)
        StaleMac.replies = [(409, stale([("inventory/INV-1", num(row(mac, "inventory/INV-1")?["rev"]))])), (200, Self.ok)]
        let api = client()
        _ = try? await api.sendPendingChanges()
        try assertTakenBack(api, mac: mac, sends: 1)
    }

    /// H2, second half: the same order received on the Mac too. One delivery,
    /// one expense.
    func testAnOrderReceivedOnTheMacTooIsPaidForOnce() async throws {
        let shop = try shop()
        try book.replace(with: shop, scope: nil)
        try await receiveOnThePhone()
        var mac = onTheMac(shop, "inventory/INV-1") { $0["weight"] = .number(self.num($0["weight"]) + 600) }
        mac = onTheMac(mac, "purchaseOrders/PO-1") { $0["receivedSoFar"] = .number(600); $0["status"] = .string("partial") }
        mac["expenses"] = .array(arr(mac["expenses"]) + [.object([
            "id": .string("EXP-MAC"), "poId": .string("PO-1"), "amount": .number(30), "date": .string("2026-12-22"), "rev": .number(1)])])
        try macHolds(mac)
        StaleMac.replies = [(409, stale([("purchaseOrders/PO-1", num(row(mac, "purchaseOrders/PO-1")?["rev"])),
                                         ("inventory/INV-1", num(row(mac, "inventory/INV-1")?["rev"]))])), (200, Self.ok)]
        let api = client()
        _ = try? await api.sendPendingChanges()
        try assertTakenBack(api, mac: mac, sends: 1)
        XCTAssertNotNil(row(try book.read(), "expenses/EXP-MAC"))
    }

    /// A pull before the send folds record by record: a spool written twice
    /// on the Mac outranks the phone's without any 409.
    func testAPullThatReplacesTheSpoolTakesTheReceiveBack() async throws {
        let shop = try shop()
        try book.replace(with: shop, scope: nil)
        try await receiveOnThePhone()
        let mac = onTheMac(shop, "inventory/INV-1", revs: 4) { $0["weight"] = .number(self.num($0["weight"]) - 50) }
        try macHolds(mac)
        let api = client()
        _ = try await api.pullBook(into: book)
        _ = try? await api.sendPendingChanges()
        try assertTakenBack(api, mac: mac, sends: 0)
    }

    /// `po_unchecked` names the order alone.
    func testAnUncheckedOrderTakesTheWholeReceiveBack() async throws {
        let shop = try shop()
        try book.replace(with: shop, scope: nil)
        try await receiveOnThePhone()
        let mac = onTheMac(shop, "purchaseOrders/PO-1") { $0["notes"] = .string("call first") }
        try macHolds(mac)
        StaleMac.replies = [(409, #"{"error":"po_unchecked","reason":"no_base_rev","records":[{"collection":"purchaseOrders","id":"PO-1"}]}"#),
                            (200, Self.ok)]
        let api = client()
        _ = try? await api.sendPendingChanges()
        try assertTakenBack(api, mac: mac, sends: 1)
    }

    /// A different lot is a spool made here: it leaves with the rest.
    func testANewLotsSpoolLeavesWithTheRest() async throws {
        let shop = with(try shop(), "inventory/INV-1") { $0["lot"] = .string("A"); $0["weight"] = .number(300) }
        try book.replace(with: shop, scope: nil)
        let after = try await receiveOnThePhone(lot: "B")
        XCTAssertNotNil(row(after, "inventory/INV-NEW"), "the fixture's receive made no new spool")
        let mac = onTheMac(shop, "purchaseOrders/PO-1") { $0["notes"] = .string("call first") }
        try macHolds(mac)
        StaleMac.replies = [(409, stale([("purchaseOrders/PO-1", num(row(mac, "purchaseOrders/PO-1")?["rev"]))])), (200, Self.ok)]
        let api = client()
        _ = try? await api.sendPendingChanges()
        try assertTakenBack(api, mac: mac, sends: 1)
    }

    /// The person's other edits are not part of the delivery: they still go.
    func testAnUnrelatedEditStillGoes() async throws {
        var shop = try shop()
        shop["clients"] = .array([.object(["id": .string("C-1"), "name": .string("Sara"), "rev": .number(1)])])
        try book.replace(with: shop, scope: nil)
        try await receiveOnThePhone()
        try book.updateRecord(.test, collection: "clients", id: "C-1") { $0["notes"] = .string("phone") }
        let mac = onTheMac(shop, "inventory/INV-1") { $0["weight"] = .number(self.num($0["weight"]) - 50) }
        try macHolds(mac)
        StaleMac.replies = [(409, stale([("inventory/INV-1", num(row(mac, "inventory/INV-1")?["rev"]))])), (200, Self.ok)]
        let api = client()
        _ = try? await api.sendPendingChanges()
        try assertTakenBack(api, mac: mac, sends: 2)
        let resent = StaleMac.posted.last ?? ""
        XCTAssertTrue(resent.contains("\"C-1\""))
        XCTAssertFalse(resent.contains("EXP-1") || resent.contains("PO-1"), "part of the delivery went")
    }

    /// Cut into halves by a 413, the delivery stays in one of them.
    func testABatchCutInHalfKeepsTheReceiveInOnePiece() async throws {
        var shop = try shop()
        shop["clients"] = .array((1...3).map { .object(["id": .string("C-\($0)"), "name": .string("Client \($0)"), "rev": .number(1)]) })
        try book.replace(with: shop, scope: nil)
        try await receiveOnThePhone()
        for i in 1...3 { try book.updateRecord(.test, collection: "clients", id: "C-\(i)") { $0["notes"] = .string("phone") } }
        try macHolds(shop)
        StaleMac.replies = [(413, #"{"error":"Payload too large"}"#)] + Array(repeating: (200, Self.ok), count: 6)
        let api = client()
        _ = try? await api.sendPendingChanges()
        XCTAssertGreaterThan(StaleMac.posted.count, 1)
        for (i, body) in StaleMac.posted.enumerated() {
            let parts = ["\"EXP-1\"", "\"INV-1\"", "purchaseOrders"].filter(body.contains)
            XCTAssertTrue(parts.isEmpty || parts.count == 3, "send \(i) carried only \(parts)")
        }
        XCTAssertEqual(api.pendingCount, 0)
    }

    // MARK: - Only the delivery comes back (#3545 F1)

    /// The Mac's 409 names the order; the phone had already changed the spool.
    private func orderStale(_ shop: [String: JSONValue]) throws -> [String: JSONValue] {
        let mac = onTheMac(shop, "purchaseOrders/PO-1") { $0["notes"] = .string("call first") }
        try macHolds(mac)
        StaleMac.replies = [(409, stale([("purchaseOrders/PO-1", num(row(mac, "purchaseOrders/PO-1")?["rev"]))])), (200, Self.ok)]
        return mac
    }

    func testFilamentUsedBeforeTheDeliveryIsStillUsed() async throws {
        let shop = try shop()
        try book.replace(with: shop, scope: nil)
        let left = num(row(shop, "inventory/INV-1")?["weight"]) - 25
        try book.updateRecord(.test, collection: "inventory", id: "INV-1") { $0["weight"] = .number(left) }
        let used = try XCTUnwrap(row(try book.read(), "inventory/INV-1"))
        try await receiveOnThePhone()
        _ = try orderStale(shop)
        let api = client()
        _ = try? await api.sendPendingChanges()
        XCTAssertEqual(row(try book.read(), "inventory/INV-1"), used, "the grams used came back with the delivery")
        XCTAssertNil(row(try book.read(), "expenses/EXP-1"))
        XCTAssertEqual(StaleMac.posted.count, 2)
        let resent = StaleMac.posted.last ?? ""
        XCTAssertTrue(resent.contains("INV-1"))
        XCTAssertFalse(resent.contains("EXP-1") || resent.contains("PO-1"), "part of the delivery went")
        XCTAssertFalse(api.notSavedOnMac?.contains("undone with it") == true)
    }

    func testASpoolWeighedAfterTheDeliveryIsNamed() async throws {
        let shop = try shop()
        try book.replace(with: shop, scope: nil)
        try await receiveOnThePhone()
        try book.updateRecord(.test, collection: "inventory", id: "INV-1") { $0["weight"] = .number(777) }
        let mac = try orderStale(shop)
        let api = client()
        _ = try? await api.sendPendingChanges()
        try assertTakenBack(api, mac: mac, sends: 1)
        XCTAssertTrue(api.notSavedOnMac?.contains("undone with it") == true, api.notSavedOnMac ?? "nothing said")
    }

    /// Closed between the message and the write: said, never lost (F5).
    func testTheMessageIsKeptBeforeTheDeliveryLeaves() async throws {
        let shop = try shop()
        try book.replace(with: shop, scope: nil)
        try await receiveOnThePhone()
        _ = try orderStale(shop)
        let api = client()
        nonisolated(unsafe) var saidFirst: Bool?
        CompanionBook.swapLosesForTesting = { next in
            if saidFirst == nil, ImportHold.row(next, "expenses/EXP-1") == nil {
                saidFirst = !KhaytAPIClient.storedNotSaved().isEmpty
            }
            return false
        }
        _ = try? await api.sendPendingChanges()
        XCTAssertEqual(saidFirst, true)
        XCTAssertEqual(KhaytAPIClient.storedNotSaved().count, 1)
    }

    /// The sheet that is receiving says this delivery's own line (F6).
    func testTheSheetIsToldItsOwnDeliveryCameBack() async throws {
        let shop = try shop()
        try book.replace(with: shop, scope: nil)
        try macHolds(shop)
        StaleMac.up = true
        let api = client()
        let mac = onTheMac(shop, "purchaseOrders/PO-1") { $0["notes"] = .string("call first") }
        let taken = BookScope.take(from: mac)
        let later = try JSONEncoder().encode(Pull(whole: false, scope: taken.taken, store: taken.store))
        StaleMac.whileSending = { StaleMac.store = later }
        StaleMac.replies = [(409, stale([("purchaseOrders/PO-1", num(row(mac, "purchaseOrders/PO-1")?["rev"]))]))]
        do {
            try await api.receiveGoods(orderId: "PO-1", quantity: 600, notes: "", lot: "", bill: .init())
            XCTFail("said received")
        } catch let back as KhaytAPIClient.ReceiveTakenBack {
            XCTAssertEqual(back.line, api.notSavedOnMac)
        }
        XCTAssertEqual(api.pendingCount, 0)
    }

    // MARK: - A Mac that does not check deliveries (beta.47 and before)

    /// It books the grams and the expense and drops the order.
    func testAnOldMacIsNeverSentADelivery() async throws {
        let shop = try shop()
        try book.replace(with: shop, scope: nil)
        let taken = BookScope.take(from: shop)
        var collections = taken.taken.collections, store = taken.store
        collections["purchaseOrders"] = nil
        store["purchaseOrders"] = nil
        StaleMac.store = try JSONEncoder().encode(Pull(
            whole: false, scope: .init(collections: collections, omitted: [], takenAt: taken.taken.takenAt), store: store))
        StaleMac.up = true
        let api = client(takesOrders: nil)
        XCTAssertNil(api.ordersBlocked(onWifi: true), "not asked yet: the tap asks")
        do {
            try await api.receiveGoods(orderId: "PO-1", quantity: 600, notes: "", lot: "", bill: .init())
            XCTFail("received")
        } catch { XCTAssertEqual(error.localizedDescription, L10n.tr("po.old_mac")) }
        XCTAssertEqual(api.ordersBlocked(onWifi: true), L10n.tr("po.old_mac"))
        // One already waiting on this phone stays here, and the rest goes.
        try book.replace(with: shop, scope: nil)
        try await receiveOnThePhone()
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(StaleMac.posted, [])
        XCTAssertNotNil(row(try book.read(), "expenses/EXP-1"))
        // Updated: its next pull says so.
        try macHolds(shop)
        _ = try await api.pullBook(into: book)
        XCTAssertNil(api.ordersBlocked(onWifi: true))
    }

    /// Windows and Linux send the phone no book, whatever their version:
    /// refused at the tap, and not told to update.
    func testAComputerThatSendsNoBookIsNotToldToUpdate() async throws {
        try book.replace(with: try shop(), scope: nil)
        StaleMac.store = nil
        StaleMac.up = true
        let api = client(takesOrders: nil)
        do {
            try await api.receiveGoods(orderId: "PO-1", quantity: 600, notes: "", lot: "", bill: .init())
            XCTFail("received")
        } catch { XCTAssertEqual(error.localizedDescription, L10n.tr("po.old_computer")) }
        XCTAssertEqual(api.ordersBlocked(onWifi: true), L10n.tr("po.old_computer"))
        XCTAssertNotEqual(L10n.tr("po.old_computer"), L10n.tr("po.old_mac"))
        XCTAssertNil(row(try book.read(), "expenses/EXP-1"))
        XCTAssertEqual(StaleMac.posted, [])
    }

    /// No pull has said yet (the first send after this phone's update): the
    /// delivery waits and the rest goes; once a pull says, it goes too.
    func testADeliveryWaitsUntilThisMacIsKnownToTakeIt() async throws {
        let shop = try shop()
        try book.replace(with: shop, scope: nil)
        try await receiveOnThePhone()
        try book.appendRecord(.test, collection: "wasteLog", record: ["id": .string("W-9"), "date": .string("2026-12-22")])
        let api = client(takesOrders: nil)
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(StaleMac.posted.count, 1)
        XCTAssertTrue(StaleMac.posted.first?.contains("W-9") == true, "the rest did not go")
        XCTAssertFalse(StaleMac.posted.first?.contains("PO-1") == true, "sent to a Mac not known to take it")
        XCTAssertFalse(StaleMac.posted.first?.contains("EXP-1") == true)
        XCTAssertNotNil(row(try book.read(), "expenses/EXP-1"))
        var mac = shop
        mac["wasteLog"] = try book.read()["wasteLog"]
        try macHolds(mac)
        _ = try await api.pullBook(into: book)
        _ = try await api.sendPendingChanges()
        XCTAssertTrue(StaleMac.posted.last?.contains("EXP-1") == true, "it never went")
        XCTAssertTrue(StaleMac.posted.last?.contains("PO-1") == true)
    }

    /// A void or a credit note goes by itself: a delivery waiting beside it
    /// stays here whole, whatever this Mac takes, and does not count against it.
    func testAStrictSendLeavesAWaitingDeliveryHere() async throws {
        for takes in [false, true, nil] {
            StaleMac.reset()
            UserDefaults.standard.removeObject(forKey: KhaytAPIClient.takesOrdersKey)
            let fresh = dir.appending(path: "\(String(describing: takes))", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: fresh, withIntermediateDirectories: true)
            book = CompanionBook(directory: fresh)
            try book.replace(with: try shop(), scope: nil)
            try await receiveOnThePhone()
            try book.appendRecord(.test, collection: "wasteLog", record: ["id": .string("W-9"), "date": .string("2026-12-22")])
            let api = client(takesOrders: takes)
            StaleMac.replies = [(200, #"{"applied":1,"skipped":0,"removed":0,"dropped":0}"#)]
            let sent = try await api.sendPendingChanges(holder: nil, strict: true)
            XCTAssertEqual(sent, 1, "\(String(describing: takes))")
            XCTAssertEqual(StaleMac.posted.count, 1)
            XCTAssertTrue(StaleMac.posted.first?.contains("W-9") == true)
            for key in ["PO-1", "EXP-1"] {
                XCTAssertFalse(StaleMac.posted.first?.contains(key) == true, "\(key) went with it, \(String(describing: takes))")
            }
            XCTAssertNotNil(row(try book.read(), "expenses/EXP-1"))
            XCTAssertGreaterThan(api.pendingCount, 0, "the delivery is no longer waiting")
        }
    }

    // MARK: - What landed is not taken back

    /// The reply was lost, but the Mac took it, and then used the spool. The
    /// delivery stands: nothing says to receive it again.
    func testADeliveryTheMacAlreadyTookIsNotCalledUnsaved() async throws {
        let shop = try shop()
        try book.replace(with: shop, scope: nil)
        let sent = try await receiveOnThePhone()
        let mac = onTheMac(sent, "inventory/INV-1") { $0["weight"] = .number(self.num($0["weight"]) - 50) }
        try macHolds(mac)
        let api = client()
        _ = try await api.pullBook(into: book)
        _ = try? await api.sendPendingChanges()
        XCTAssertNil(api.notSavedOnMac)
        let now = try book.read()
        XCTAssertNotNil(row(now, "expenses/EXP-1"))
        XCTAssertEqual(row(now, "purchaseOrders/PO-1"), row(sent, "purchaseOrders/PO-1"))
    }

    /// Delivered, then the spool weighed here: an edit of its own.
    func testASpoolWeighedAfterTheDeliveryLandedIsSent() async throws {
        let shop = try shop()
        try book.replace(with: shop, scope: nil)
        let sent = try await receiveOnThePhone()
        try macHolds(sent)
        StaleMac.replies = [(200, Self.ok), (200, Self.ok)]
        let api = client()
        _ = try await api.sendPendingChanges()
        try book.updateRecord(.test, collection: "inventory", id: "INV-1") { $0["weight"] = .number(777) }
        _ = try await api.sendPendingChanges()
        XCTAssertEqual(StaleMac.posted.count, 2)
        XCTAssertTrue(StaleMac.posted.last?.contains("777") == true)
        XCTAssertNil(api.notSavedOnMac)
        XCTAssertNotNil(row(try book.read(), "expenses/EXP-1"))
    }
}

/// The rule itself, on small books (`PurchaseOrderBook.takingBackSplitReceives`).
final class SplitReceiveRuleTests: XCTestCase {
    private typealias Store = [String: JSONValue]

    private func rec(_ id: String, rev: Double, _ more: Store = [:]) -> JSONValue {
        .object(more.merging(["id": .string(id), "rev": .number(rev)]) { a, _ in a })
    }
    /// An order and a spool, as upstream has them.
    private var upstream: Store {
        ["purchaseOrders": .array([rec("PO-1", rev: 1, ["itemName": .string("PLA Black")])]),
         "inventory": .array([rec("INV-1", rev: 4, ["weight": .number(400)]), rec("INV-2", rev: 1)]),
         "expenses": .array([])]
    }
    private func put(_ store: Store, _ collection: String, _ row: JSONValue) -> Store {
        guard case .array(var rows)? = store[collection], case .object(let r) = row else { return store }
        if let i = rows.firstIndex(where: { if case .object(let o) = $0 { o["id"] == r["id"] } else { false } }) { rows[i] = row } else { rows.append(row) }
        var out = store
        out[collection] = .array(rows)
        return out
    }
    private func without(_ store: Store, _ collection: String, _ id: String) -> Store {
        guard case .array(let rows)? = store[collection] else { return store }
        var out = store
        out[collection] = .array(rows.filter { if case .object(let o) = $0 { o["id"] != .string(id) } else { true } })
        return out
    }
    /// A delivery of `grams` into `spool`, and its journal entry.
    private func receive(_ store: Store, _ seq: Int, spool: String = "INV-1", order: String = "PO-1",
                         rev: Double) throws -> (Store, EditJournal.Entry) {
        var after = put(store, "purchaseOrders", rec(order, rev: rev, ["itemName": .string("PLA Black"), "receivedSoFar": .number(Double(seq) * 100)]))
        after = put(after, "inventory", rec(spool, rev: 10 + Double(seq), ["weight": .number(400 + Double(seq) * 100)]))
        after = put(after, "expenses", rec("EXP-\(seq)", rev: 1, ["amount": .number(48)]))
        return (after, try XCTUnwrap(EditJournal.entry(for: BookEdit(.receiveGoods, order), before: store, after: after, seq: seq)))
    }
    private func split(_ local: Store, _ baseline: Store, _ journal: [EditJournal.Entry], held: Set<String> = []) -> (book: Store, orders: [String]) {
        let out = PurchaseOrderBook.takingBackSplitReceives(local: local, baseline: baseline, journal: journal, held: held)
        return (out.book, out.taken.map(\.name))
    }

    func testWholeOrLandedOrHeldIsLeftAlone() throws {
        let (local, entry) = try receive(upstream, 1, rev: 2)
        XCTAssertEqual(split(local, upstream, [entry]).orders, [], "all of it still waits")
        XCTAssertEqual(split(local, local, [entry]).orders, [], "all of it landed")
        // Landed, the order changed upstream since, and the spool weighed here.
        let theirs = put(local, "purchaseOrders", rec("PO-1", rev: 9))
        let weighed = put(theirs, "inventory", rec("INV-1", rev: 12, ["weight": .number(777)]))
        XCTAssertEqual(split(weighed, theirs, [entry]).orders, [])
        // Part of it with the owner to decide: not this rule's.
        let mac = put(upstream, "inventory", rec("INV-1", rev: 30))
        let folded = put(local, "inventory", rec("INV-1", rev: 30))
        XCTAssertEqual(split(folded, mac, [entry], held: ["expenses/EXP-1"]).orders, [])
        XCTAssertEqual(split(folded, mac, [entry]).orders, ["PLA Black"])
        // The person deleted the expense: the rest is still theirs to send.
        let deleted = without(local, "expenses", "EXP-1")
        let gone = try XCTUnwrap(EditJournal.entry(for: BookEdit(.closeOrder), before: local, after: deleted, seq: 2))
        XCTAssertEqual(split(deleted, upstream, [entry, gone]).orders, [])
        XCTAssertEqual(split(deleted, upstream, [entry]).orders, ["PLA Black"], "gone, and not by the person")
    }

    func testTwoDeliveriesOnOneOrderComeBackTogether() throws {
        let (one, first) = try receive(upstream, 1, rev: 2)
        let (two, second) = try receive(one, 2, spool: "INV-2", rev: 3)
        // The first one's spool taken by the Mac: the second stands on the
        // same order, so both come back.
        var theirs = put(upstream, "inventory", rec("INV-1", rev: 30))
        var both = split(put(two, "inventory", rec("INV-1", rev: 30)), theirs, [first, second])
        XCTAssertEqual(both.orders.count, 2)
        XCTAssertEqual(both.book, theirs)
        // Only the second's: the first still stands whole, and still waits.
        theirs = put(upstream, "inventory", rec("INV-2", rev: 30))
        both = split(put(two, "inventory", rec("INV-2", rev: 30)), theirs, [first, second])
        XCTAssertEqual(both.orders.count, 1)
        XCTAssertEqual(both.book, put(one, "inventory", rec("INV-2", rev: 30)))
        // The first landed: only the second comes back, onto what landed.
        let mac = put(one, "inventory", rec("INV-2", rev: 30))
        let out = split(put(two, "inventory", rec("INV-2", rev: 30)), mac, [first, second])
        XCTAssertEqual(out.orders.count, 1)
        XCTAssertEqual(out.book, mac)
    }

    func testAnOrderDraftedHereGoesBackToADraftNotAway() throws {
        let drafted = put(upstream, "purchaseOrders", rec("PO-9", rev: 1, ["itemName": .string("PETG")]))
        let (one, first) = try receive(drafted, 1, order: "PO-9", rev: 2)
        let (two, second) = try receive(one, 2, spool: "INV-2", order: "PO-9", rev: 3)
        let mac = put(upstream, "inventory", rec("INV-1", rev: 30))
        let out = split(put(two, "inventory", rec("INV-1", rev: 30)), mac, [first, second])
        XCTAssertEqual(out.orders.count, 2)
        XCTAssertEqual(out.book, put(mac, "purchaseOrders", rec("PO-9", rev: 1, ["itemName": .string("PETG")])))
    }

    /// Only the receive is undone (#3545 F1).
    func testOtherWaitingEditsOnTheSameRecordsSurvive() throws {
        let macs = put(upstream, "purchaseOrders", rec("PO-1", rev: 9))
        func spool(_ store: Store) -> Store? { ImportHold.row(store, "inventory/INV-1") }
        func back(_ local: Store, _ journal: [EditJournal.Entry], baseline: Store? = nil, noted: [String: Double] = [:]) -> (Store?, [String]) {
            let folded = put(local, "purchaseOrders", rec("PO-1", rev: 9))
            let out = PurchaseOrderBook.takingBackSplitReceives(local: folded, baseline: baseline ?? macs, journal: journal, held: [], noted: noted)
            XCTAssertEqual(out.taken.count, 1)
            return (spool(out.book), out.taken.flatMap(\.undone))
        }
        // Filament used before it: still used.
        let used = put(upstream, "inventory", rec("INV-1", rev: 5, ["weight": .number(350)]))
        let (onUsed, second) = try receive(used, 2, rev: 2)
        var got = back(onUsed, [second])
        XCTAssertEqual(got.0, spool(used)); XCTAssertEqual(got.1, [])
        // And the Mac's copy moved on meanwhile: kept with the rev it began from, for the Mac to judge.
        let moved = put(macs, "inventory", rec("INV-1", rev: 9, ["weight": .number(1)]))
        got = back(onUsed, [second], baseline: moved, noted: ["inventory/INV-1": 4])
        XCTAssertEqual(got.0, spool(used))
        // Nothing waited before it: the Mac's newer copy, never the older one.
        let (one, first) = try receive(upstream, 1, rev: 2)
        got = back(one, [first], baseline: moved, noted: ["inventory/INV-1": 4])
        XCTAssertEqual(got.0, spool(moved))
        // A shelf written on it since: kept, without the delivery's grams.
        let shelved = put(one, "inventory", rec("INV-1", rev: 12, ["weight": .number(500), "location": .string("B2")]))
        let shelf = try XCTUnwrap(EditJournal.entry(for: BookEdit(.moveJob), before: one, after: shelved, seq: 2))
        got = back(shelved, [first, shelf])
        XCTAssertEqual(got.0, ["id": .string("INV-1"), "rev": .number(12), "weight": .number(400), "location": .string("B2")])
        XCTAssertEqual(got.1, [])
        // Weighed since: made on grams that are not there, so named.
        let weighed = put(one, "inventory", rec("INV-1", rev: 12, ["weight": .number(777)]))
        let scale = try XCTUnwrap(EditJournal.entry(for: BookEdit(.spoolRemaining), before: one, after: weighed, seq: 2))
        got = back(weighed, [first, scale])
        XCTAssertEqual(got.0, spool(upstream)); XCTAssertEqual(got.1, ["INV-1"])
        // Only stamped again, by a pull that kept it: nobody edited it (R3).
        let again = put(one, "inventory", rec("INV-1", rev: 31, ["weight": .number(500), "updatedAt": .string("2026-12-22T10:00:00.000Z")]))
        got = back(again, [first])
        XCTAssertEqual(got.0, spool(upstream)); XCTAssertEqual(got.1, [])
        // Until it is taken back, that spool does not go up Khayt Cloud alone (F3).
        let folded = put(weighed, "purchaseOrders", rec("PO-1", rev: 9))
        let gone = without(folded, "expenses", "EXP-1")
        XCTAssertEqual(PurchaseOrderBook.lanOnlyKeys(local: gone, baseline: macs, journal: [first, scale]).contains("inventory/INV-1"), true)
        XCTAssertEqual(PurchaseOrderBook.lanOnlyKeys(local: weighed, baseline: one, journal: [first, scale]), [])
    }

    /// The delete's own entry leaves the journal once it is sent (F4).
    func testAnExpenseThePersonDeletedIsKnownByItsTombstone() throws {
        let (local, entry) = try receive(upstream, 1, rev: 2)
        let stone: JSONValue = .object(["collection": .string("expenses"), "id": .string("EXP-1"), "deletedAt": .string("2026-12-22T09:00:00.000Z")])
        var deleted = without(local, "expenses", "EXP-1")
        XCTAssertEqual(split(deleted, upstream, [entry]).orders, ["PLA Black"])
        var mac = upstream
        mac["tombstones"] = .array([stone])
        XCTAssertEqual(split(deleted, mac, [entry]).orders, [])
        deleted["tombstones"] = .array([stone])
        XCTAssertEqual(split(deleted, upstream, [entry]).orders, [])
    }

    func testABatchIsNeverCutThroughADelivery() throws {
        let (one, first) = try receive(upstream, 1, rev: 2)
        let (_, second) = try receive(one, 2, spool: "INV-2", rev: 3)
        let a = ["purchaseOrders/PO-1", "inventory/INV-1", "expenses/EXP-1"], b = ["inventory/INV-2", "expenses/EXP-2"]
        func waiting(_ w: [String], of keys: [String]) -> Set<String> {
            PurchaseOrderBook.waitingWhole(Set(w), of: keys, journal: [first, second])
        }
        XCTAssertEqual(waiting(["clients/C-2"], of: a + b + ["clients/C-1", "clients/C-2"]), ["clients/C-2"])
        XCTAssertEqual(waiting(["expenses/EXP-1"], of: ["clients/C-1"] + a), Set(a))
        // Joined by the order: both deliveries wait.
        XCTAssertEqual(waiting(["expenses/EXP-2"], of: ["clients/C-1"] + a + b), Set(a + b))
        // Nothing left to send: the first change's delivery goes, the rest waits.
        XCTAssertEqual(waiting(["clients/C-1", "expenses/EXP-1"], of: a + ["clients/C-1"]), ["clients/C-1"])
        XCTAssertEqual(waiting(["expenses/EXP-1"], of: a), [], "one delivery cannot be cut")
    }
}
