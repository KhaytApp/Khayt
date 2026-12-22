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
                                KhaytAPIClient.notKeptNamesShopKey, KhaytAPIClient.notSavedKey]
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
        StaleMac.reset()
        try? FileManager.default.removeItem(at: dir)
    }

    private func client() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = StaleMac.host; s.port = 3219; s.pin = "12345678"; s.isPaired = true; s.isSampleShop = false
        s.pairedByCode = false; s.deviceRole = nil
        let api = KhaytAPIClient(settings: s, protocols: [StaleMac.self], book: book)
        api.setCloudForTesting(nil)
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
        // Either spool taken by the Mac: the order cannot hold half of them.
        for spool in ["INV-1", "INV-2"] {
            let mac = put(upstream, "inventory", rec(spool, rev: 30))
            let out = split(put(two, "inventory", rec(spool, rev: 30)), mac, [first, second])
            XCTAssertEqual(out.orders.count, 2)
            XCTAssertEqual(out.book, mac)
        }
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
