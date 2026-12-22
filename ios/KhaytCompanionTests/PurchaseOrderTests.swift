import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Purchase orders on the phone (parity 5b, Figma 558:3), held to the Mac's
/// `test/fixtures/po-phone-write-vectors.json` (#3500): each case's book goes
/// through the phone's OWN write (`PurchaseOrderBook`), and what it leaves must
/// be the batch the Mac folds, record for record, rev for rev.
@MainActor
final class PurchaseOrderTests: XCTestCase {

    private static let today = "2026-12-20"

    private func vectors() throws -> [[String: JSONValue]] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/po-phone-write-vectors.json")
        guard case .object(let root) = try JSONValue.parse(Data(contentsOf: url)),
              case .array(let cases)? = root["cases"] else { throw CocoaError(.fileReadCorruptFile) }
        return cases.compactMap { if case .object(let o) = $0 { o } else { nil } }
    }

    private func engine() throws -> KhaytEngine { try KhaytEngine() }

    private func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { o } else { [:] } }
    private func arr(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { a } else { [] } }
    private func str(_ v: JSONValue?) -> String { if case .string(let s)? = v { s } else { "" } }
    private func num(_ v: JSONValue?) -> Double { if case .number(let n)? = v { n } else { 0 } }

    /// A record as the Mac compares it: the stamp's time aside.
    private func plain(_ row: JSONValue) -> JSONValue {
        guard case .object(var o) = row else { return row }
        o.removeValue(forKey: "updatedAt")
        return .object(o)
    }

    private func deltas(_ c: [String: JSONValue], _ collection: String) -> [[String: JSONValue]] {
        arr(obj(c["batch"])["deltas"]).map(obj).filter { str($0["collection"]) == collection }.map { obj($0["record"]) }
    }

    /// The four receive cases: every collection the Mac ends with, through the
    /// phone's receive, equal record for record (updatedAt aside).
    func testEveryReceiveCaseWritesTheBatchTheMacFolds() async throws {
        let engine = try engine()
        var ran = 0
        for c in try vectors() where !["raise", "delete"].contains(str(c["name"])) {
            let name = str(c["name"])
            var book = obj(c["book"])
            if book["settings"] == nil { book["settings"] = .object([:]) }
            let po = try XCTUnwrap(deltas(c, "purchaseOrders").first, name)
            let before = arr(book["purchaseOrders"]).map(obj).first { $0["id"] == po["id"] } ?? [:]
            let quantity = num(po["receivedSoFar"]) - num(before["receivedSoFar"])
            let held = Set(arr(book["inventory"]).compactMap { PurchaseOrderBook.recordId($0) })
            let spool = deltas(c, "inventory").first
            let fresh = deltas(c, "inventory").first { !held.contains(str($0["id"])) }
            let lot = spool.flatMap { arr($0["usageHistory"]).last }.map { str(obj($0)["lot"]) } ?? ""
            let expense = try XCTUnwrap(deltas(c, "expenses").first, name)
            let note = str(expense["note"]).components(separatedBy: " — ").dropFirst().first ?? ""

            let done = try await PurchaseOrderBook.receive(
                &book, orderId: str(po["id"]), quantity: quantity, notes: note, lot: lot, bill: .init(),
                engine: engine, today: Self.today,
                ids: .init(expense: str(expense["id"]), newSpool: fresh.map { str($0["id"]) } ?? "INV-unused"),
                expenseLabel: "PO receive")
            XCTAssertTrue(done.bookedExpense, name)
            for (collection, rows) in obj(c["after"]) {
                XCTAssertEqual(arr(book[collection]).map(plain), arr(rows).map(plain), "\(name) · \(collection)")
            }
            ran += 1
        }
        XCTAssertEqual(ran, 4)
    }

    /// A new lot's spool is minted at rev 1, never the old roll's rev it was
    /// cloned from (Mac, #3500); a changed record goes one past the book's.
    func testANewLotSpoolStartsAtRevOne() async throws {
        let c = try XCTUnwrap(try vectors().first { str($0["name"]) == "new-lot" })
        var book = obj(c["book"]); book["settings"] = .object([:])
        _ = try await PurchaseOrderBook.receive(
            &book, orderId: "PO-1", quantity: 250, notes: "", lot: "L-200", bill: .init(), engine: try engine(),
            today: Self.today, ids: .init(expense: "EXP-2", newSpool: "INV-1-PO-1-a"), expenseLabel: "PO receive")
        let made = arr(book["inventory"]).map(obj).first { $0["id"] == .string("INV-1-PO-1-a") }
        XCTAssertEqual(made?["rev"], .number(1))
        let order = arr(book["purchaseOrders"]).map(obj).first
        XCTAssertEqual(order?["rev"], .number(2))
        XCTAssertNotNil(order?["updatedAt"], "a changed record is stamped as this phone's edit")
    }

    /// Raised on the phone: one whole record, rev 1, first in the list.
    func testARaisedOrderIsOneWholeRecordAtRevOne() async throws {
        let c = try XCTUnwrap(try vectors().first { str($0["name"]) == "raise" })
        var book = obj(c["book"])
        let spool = try XCTUnwrap(arr(book["inventory"]).first)
        let drafted = try await engine().draftOrder(
            item: spool, ask: ["qty": .number(1000), "unitPrice": .number(0.08), "supplierName": .string("Filament Co")],
            id: "PO-9", today: Self.today, supplierName: "Filament Co")
        PurchaseOrderBook.place(&book, drafted)
        for (collection, rows) in obj(c["after"]) {
            XCTAssertEqual(arr(book[collection]).map(plain), arr(rows).map(plain), collection)
        }
    }

    /// Draft an order from a spool: a DRAFT, priced per gram, first in the list.
    func testDraftAnOrderFromASpoolIsADraft() async throws {
        var book: [String: JSONValue] = [
            "inventory": .array([.object(["id": .string("INV-1"), "material": .string("PLA"), "weight": .number(100),
                                          "spoolWeight": .number(1000), "cost": .number(80), "rev": .number(3)])]),
            "purchaseOrders": .array([]), "suppliers": .array([]),
        ]
        try await PurchaseOrderBook.draft(&book, itemId: "INV-1", consumable: false, engine: try engine(),
                                          id: "PO-1", today: Self.today)
        let po = obj(arr(book["purchaseOrders"]).first)
        XCTAssertEqual(po["status"], .string("draft"))
        XCTAssertEqual(po["itemId"], .string("INV-1"))
        XCTAssertEqual(po["rev"], .number(1))
        XCTAssertEqual(PhonePurchaseOrder(row: .object(po))?.isDraft, true)
        do {
            try await PurchaseOrderBook.draft(&book, itemId: "INV-gone", consumable: false, engine: try engine(),
                                              id: "PO-2", today: Self.today)
            XCTFail("a spool that is gone drafts nothing")
        } catch let r as PurchaseOrderBook.Refusal { XCTAssertEqual(r, .gone) }
    }

    // MARK: - Refused whole, before any write

    private func topUpBook(settings: [String: JSONValue] = [:]) throws -> [String: JSONValue] {
        let c = try XCTUnwrap(try vectors().first { str($0["name"]) == "top-up" })
        var book = obj(c["book"]); book["settings"] = .object(settings)
        return book
    }

    private func receive(_ book: inout [String: JSONValue], order: String = "PO-1",
                         quantity: Double = 600) async throws {
        _ = try await PurchaseOrderBook.receive(
            &book, orderId: order, quantity: quantity, notes: "", lot: "", bill: .init(), engine: try engine(),
            today: Self.today, ids: .init(expense: "EXP-1", newSpool: "INV-x"), expenseLabel: "PO receive")
    }

    func testAReceiveInAFiledVatPeriodChangesNothing() async throws {
        let filed: [String: JSONValue] = [
            "enableVat": .bool(true), "vatFilingFrequency": .string("quarterly"),
            "vatFiledPeriods": .array([.object(["period": .string("2026-Q4"), "filedAt": .string("2026-12-19T09:00:00.000Z")])]),
        ]
        var book = try topUpBook(settings: filed)
        let was = book
        do {
            try await receive(&book)
            XCTFail("a receive into a filed return was written")
        } catch let r as PurchaseOrderBook.Refusal {
            XCTAssertEqual(r, .expense(ExpenseRefusals.Refusal("filed_period", period: "2026-Q4")))
        }
        XCTAssertEqual(book, was, "refused whole: nothing changed")
        let said = await KhaytAPIClient.sentence(for: .expense(.init("filed_period", period: "2026-Q4")),
                                                 engine: try engine())
        XCTAssertTrue(said.contains("2026-Q4"), said)
    }

    func testAnOrderWhoseSpoolIsGoneIsRefused() async throws {
        var book = try topUpBook()
        book["inventory"] = .array([])
        let was = book
        do { try await receive(&book); XCTFail() } catch let r as PurchaseOrderBook.Refusal { XCTAssertEqual(r, .itemGone) }
        XCTAssertEqual(book, was)
    }

    func testNothingReceivedForNoAmountOrAGoneOrder() async throws {
        var book = try topUpBook()
        let was = book
        do { try await receive(&book, quantity: 0); XCTFail() } catch let r as PurchaseOrderBook.Refusal { XCTAssertEqual(r, .noAmount) }
        do { try await receive(&book, order: "PO-gone"); XCTFail() } catch let r as PurchaseOrderBook.Refusal { XCTAssertEqual(r, .gone) }
        XCTAssertEqual(book, was)
    }

    /// An id with `'` or `&` is never received or closed (Fable on #3500).
    func testAnIdTheMacRefusesIsNeverWritten() async throws {
        var book = try topUpBook()
        var orders = arr(book["purchaseOrders"])
        guard case .object(var o) = orders[0] else { return XCTFail() }
        o["id"] = .string("PO-1'&x"); orders[0] = .object(o)
        book["purchaseOrders"] = .array(orders)
        let was = book
        do { try await receive(&book, order: "PO-1'&x"); XCTFail() } catch let r as PurchaseOrderBook.Refusal { XCTAssertEqual(r, .unsafeId) }
        do {
            try await PurchaseOrderBook.close(&book, orderId: "PO-1'&x", engine: try engine(), today: Self.today)
            XCTFail()
        } catch let r as PurchaseOrderBook.Refusal { XCTAssertEqual(r, .unsafeId) }
        XCTAssertEqual(book, was)
        XCTAssertFalse(PurchaseOrderBook.safeId("a&b"))
        XCTAssertFalse(PurchaseOrderBook.safeId("a'b"))
        XCTAssertTrue(PurchaseOrderBook.safeId("PO-1734-ab12"))
    }

    // MARK: - Close, the card, and the money edit

    func testCloseTakesTheOrderOffTheCard() async throws {
        var book = try topUpBook()
        XCTAssertEqual(PhonePurchaseOrder.open(in: book).map(\.id), ["PO-1"])
        try await PurchaseOrderBook.close(&book, orderId: "PO-1", engine: try engine(), today: Self.today)
        XCTAssertEqual(PhonePurchaseOrder.open(in: book), [])
        XCTAssertEqual(obj(arr(book["purchaseOrders"]).first)["rev"], .number(2))
    }

    func testTheCardSaysWhatIsStillToCome() {
        let row: JSONValue = .object(["id": .string("PO-1"), "itemName": .string("PLA"), "qty": .number(1000),
                                      "receivedSoFar": .number(250), "status": .string("partial"),
                                      "orderedAt": .string("2026-12-10"), "supplierName": .string("Filament Co")])
        let po = try! XCTUnwrap(PhonePurchaseOrder(row: row))
        XCTAssertEqual(po.outstanding, 750)
        let line = OnOrderCard.said(po)
        XCTAssertTrue(!line.contains("2026-12-10") && line.contains("Filament Co"), line)
        let draft = PhonePurchaseOrder(row: .object(["id": .string("PO-2"), "status": .string("draft")]))!
        XCTAssertTrue(OnOrderCard.said(draft).hasPrefix(L10n.tr("po.status.draft")))
        // The order day in the phone's words, never the stored ISO string.
        XCTAssertEqual(OnOrderCard.said(po).contains(DueDateParser.display("2026-12-10")!), true)
        XCTAssertEqual(PhonePurchaseOrder.say(12, unit: "pcs"), 12.formatted(.number.locale(L10n.locale)) + " pcs")
    }

    /// The sheet's preview is the figure the receive then books, to the cent
    /// (it was rounded in Swift; week-52 review).
    func testThePreviewIsTheExpenseTheReceiveBooks() async throws {
        func priced(_ price: Double, qty: Double) throws -> PhonePurchaseOrder {
            try XCTUnwrap(PhonePurchaseOrder(row: .object([
                "id": .string("PO-1"), "itemId": .string("INV-1"), "qty": .number(qty),
                "unitPrice": .number(price), "status": .string("ordered")])))
        }
        let rules = try engine()
        // A real receive, and the preview of it.
        var book = try topUpBook()
        let order = try XCTUnwrap(PhonePurchaseOrder.open(in: book).first { $0.id == "PO-1" })
        let before = arr(book["expenses"]).count
        try await receive(&book, quantity: 333)
        let booked = arr(book["expenses"]).dropFirst(before).map(obj).first
        let preview = await PurchaseOrderBook.receiptCost(order: order, quantity: 333, engine: rules)
        XCTAssertEqual(preview, booked.map { num($0["amount"]) })
        // The rule's rounding of a half cent, never this app's.
        let half = await PurchaseOrderBook.receiptCost(order: try priced(0.335, qty: 10), quantity: 3, engine: rules)
        XCTAssertEqual(half, 1.01)
        // No amount yet, or no price: nothing is booked.
        let none = await PurchaseOrderBook.receiptCost(order: try priced(0.08, qty: 10), quantity: 0, engine: rules)
        XCTAssertEqual(none, 0)
        let free = await PurchaseOrderBook.receiptCost(order: try priced(0, qty: 10), quantity: 5, engine: rules)
        XCTAssertEqual(free, 0)
    }

    /// The sheet opens with the amount already in it, so the discard guard's
    /// first look is the sheet as it opened, not an empty field filled later.
    func testTheReceiveSheetOpensOnWhatIsStillToCome() throws {
        func order(_ qty: Double, _ soFar: Double) throws -> PhonePurchaseOrder {
            try XCTUnwrap(PhonePurchaseOrder(row: .object([
                "id": .string("PO-1"), "qty": .number(qty), "receivedSoFar": .number(soFar), "status": .string("partial")])))
        }
        XCTAssertEqual(ReceiveGoodsSheet.opening(try order(1500, 400)), "1100")
        XCTAssertEqual(ReceiveGoodsSheet.opening(try order(2.5, 1)), "1.5")
        XCTAssertEqual(ReceiveGoodsSheet.opening(try order(1000, 1000)), "")
        let text = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views/PurchaseOrderViews.swift"), encoding: .utf8)
        XCTAssertFalse(text.contains(" amountText = "), "set after the sheet opens, the amount reads as typed")
    }

    func testAReceiveIsAMoneyEditWithNoUndo() {
        XCTAssertTrue(BookEdit.Kind.receiveGoods.isMoney)
        XCTAssertFalse(BookEdit.Kind.draftOrder.isMoney)
        XCTAssertFalse(BookEdit.Kind.closeOrder.isMoney)
        XCTAssertEqual(WaitingEditsSection.group(.receiveGoods), "purchase_order")
    }

    /// Every PO batch the phone sends says it takes a stale and a refused 409
    /// (Dev Hub on #3500): the one body every send uses.
    func testTheSendSaysItHandlesStaleAndRefused() {
        let outbox = KhaytEngine.Outbox(deltas: [], tombstones: [], cursor: .null, settingsDiffer: false)
        let body = KhaytAPIClient.deltaBody(outbox, baseRevs: [:])
        XCTAssertEqual(body["handlesStale"], .bool(true))
        XCTAssertEqual(body["handlesRefused"], .bool(true))
    }

    // MARK: - On the shop's Wi-Fi only (Dev Hub, Dec 20)

    /// A phone paired by PIN (book:write) whose Mac does not answer: port 9
    /// on this machine refuses at once.
    private func awayFromTheShop(_ book: CompanionBook) -> (KhaytAPIClient, () -> Void) {
        let s = ConnectionSettings()
        let saved = (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = "127.0.0.1"; s.port = 9; s.pin = "12345678"; s.isPaired = true
        s.isSampleShop = false; s.pairedByCode = false; s.deviceRole = nil
        return (KhaytAPIClient(settings: s, book: book), {
            (s.host, s.port, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        })
    }

    func testAwayFromTheShopNothingIsWrittenOrQueued() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "po-away-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: try topUpBook(), scope: nil)
        let was = try book.read()
        let (api, restore) = awayFromTheShop(book)
        defer { restore() }
        XCTAssertTrue(api.mayOrderStock, "the buttons stay; they say why they wait")
        do {
            try await api.receiveGoods(orderId: "PO-1", quantity: 600, notes: "", lot: "", bill: .init())
            XCTFail("received away from the shop")
        } catch { XCTAssertEqual(error.localizedDescription, L10n.tr("po.wifi.receive")) }
        do {
            try await api.draftOrder(spoolId: "INV-1")
            XCTFail("drafted away from the shop")
        } catch { XCTAssertEqual(error.localizedDescription, L10n.tr("po.wifi.draft")) }
        do { try await api.closeOrder("PO-1"); XCTFail() } catch {
            XCTAssertEqual(error.localizedDescription, L10n.tr("po.wifi.receive"))
        }
        XCTAssertEqual(try book.read(), was, "nothing written, so nothing to queue")
        XCTAssertFalse(EditJournal.read(book).contains { $0.kind.hasPrefix("receive") || $0.kind.hasSuffix("Order") })
    }

    /// The cloud chain never carries a PO edit: every record a PO edit wrote
    /// (its journal entry: the spool too), and any order or PO expense that
    /// differs from the baseline even without one.
    func testTheCloudLeavesPurchaseOrderEditsForTheMac() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "po-cloud-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        let baseline = try topUpBook()
        try book.replace(with: baseline, scope: nil)
        var after = baseline
        _ = try await PurchaseOrderBook.receive(
            &after, orderId: "PO-1", quantity: 600, notes: "", lot: "", bill: .init(), engine: try engine(),
            today: Self.today, ids: .init(expense: "EXP-1", newSpool: "INV-x"), expenseLabel: "PO receive")
        XCTAssertTrue(try book.swap(from: baseline, to: after, as: BookEdit(.receiveGoods, "PO-1")))
        let keys = PurchaseOrderBook.lanOnlyKeys(local: after, baseline: baseline, journal: EditJournal.read(book))
        XCTAssertTrue(keys.isSuperset(of: ["purchaseOrders/PO-1", "inventory/INV-1", "expenses/EXP-1"]), "\(keys)")
        let unjournalled = PurchaseOrderBook.lanOnlyKeys(local: after, baseline: baseline, journal: [])
        // The spool it received into too: no journal must not let the stock
        // go up the chain without its order and expense (week-52 review).
        XCTAssertTrue(unjournalled.isSuperset(of: ["purchaseOrders/PO-1", "expenses/EXP-1", "inventory/INV-1"]), "\(unjournalled)")
        // An edit that is not a PO's still goes.
        var other = baseline
        other["inventory"] = .array(arr(baseline["inventory"]).map { row in
            guard case .object(var o) = row else { return row }
            o["weight"] = .number(1); return .object(o)
        })
        XCTAssertEqual(PurchaseOrderBook.lanOnlyKeys(local: other, baseline: baseline, journal: []), [])
    }

    /// Held for the Mac's route, never held for ever (Dev Hub): sent, refused
    /// and taken back, or edited since by something else, it is released.
    func testAHeldPurchaseOrderEditIsReleased() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "po-release-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        let baseline = try topUpBook()
        try book.replace(with: baseline, scope: nil)
        var after = baseline
        _ = try await PurchaseOrderBook.receive(
            &after, orderId: "PO-1", quantity: 600, notes: "", lot: "", bill: .init(), engine: try engine(),
            today: Self.today, ids: .init(expense: "EXP-1", newSpool: "INV-x"), expenseLabel: "PO receive")
        XCTAssertTrue(try book.swap(from: baseline, to: after, as: BookEdit(.receiveGoods, "PO-1")))
        let journal = EditJournal.read(book)
        XCTAssertFalse(PurchaseOrderBook.lanOnlyKeys(local: after, baseline: baseline, journal: journal).isEmpty)

        // The Wi-Fi send landed: the baseline is the book.
        XCTAssertEqual(PurchaseOrderBook.lanOnlyKeys(local: after, baseline: after, journal: journal), [])
        // Refused: the Mac's copy is taken back over the edit.
        XCTAssertEqual(PurchaseOrderBook.lanOnlyKeys(local: baseline, baseline: baseline, journal: journal), [])
        // Sent, then the spool weighed on the phone: that edit goes by cloud.
        var weighed = after
        weighed["inventory"] = .array(arr(after["inventory"]).map { row in
            guard case .object(var o) = row else { return row }
            o["weight"] = .number(950); return .object(o)
        })
        XCTAssertEqual(PurchaseOrderBook.lanOnlyKeys(local: weighed, baseline: after, journal: journal), [])
        // And through the book itself: once marked sent, nothing is pending.
        try book.markSynced(after)
        XCTAssertEqual(PurchaseOrderBook.lanOnlyKeys(local: try book.read(), baseline: try XCTUnwrap(book.baseline()),
                                                    journal: EditJournal.read(book)), [])
    }

    // MARK: - The Mac's PO gate (#3500): the batch the phone sends, and its answers

    private func keyed(_ deltas: [JSONValue]) -> [String: JSONValue] {
        var out: [String: JSONValue] = [:]
        for case .object(var d) in deltas {
            if case .object(var r)? = d["record"] { r.removeValue(forKey: "updatedAt"); d["record"] = .object(r) }
            out[str(d["collection"]) + "/" + str(obj(d["record"])["id"])] = .object(d)
        }
        return out
    }

    /// Book → the phone's own receive → the engine's outbox → `deltaBody`:
    /// the deltas, their baseRev, and both handles equal the Mac's batch, and
    /// the Mac's own gate (`PurchaseOrderBatch.refusal`) takes it.
    func testThePhoneSendsTheBatchTheMacsGateTakes() async throws {
        let engine = try engine()
        var ran = 0
        for c in try vectors() where !["raise", "delete"].contains(str(c["name"])) {
            let name = str(c["name"])
            let book = obj(c["book"])
            var after = book
            let po = try XCTUnwrap(deltas(c, "purchaseOrders").first, name)
            let before = arr(book["purchaseOrders"]).map(obj).first { $0["id"] == po["id"] } ?? [:]
            let held = Set(arr(book["inventory"]).compactMap { PurchaseOrderBook.recordId($0) })
            let spool = deltas(c, "inventory").first
            let fresh = deltas(c, "inventory").first { !held.contains(str($0["id"])) }
            let expense = try XCTUnwrap(deltas(c, "expenses").first, name)
            _ = try await PurchaseOrderBook.receive(
                &after, orderId: str(po["id"]), quantity: num(po["receivedSoFar"]) - num(before["receivedSoFar"]),
                notes: str(expense["note"]).components(separatedBy: " — ").dropFirst().first ?? "",
                lot: spool.flatMap { arr($0["usageHistory"]).last }.map { str(obj($0)["lot"]) } ?? "",
                bill: .init(), engine: engine, today: Self.today,
                ids: .init(expense: str(expense["id"]), newSpool: fresh.map { str($0["id"]) } ?? "INV-unused"),
                expenseLabel: "PO receive")
            let outbox = try await BookReader.outbox(engine, local: after, server: book)
            let revs = BookReader.baseRevs(of: outbox, baseline: book, held: [:])
            let body = KhaytAPIClient.deltaBody(outbox, baseRevs: revs)
            let batch = obj(c["batch"])
            XCTAssertEqual(body["handlesStale"], .bool(true), name)
            XCTAssertEqual(body["handlesRefused"], .bool(true), name)
            XCTAssertEqual(keyed(arr(body["deltas"])), keyed(arr(batch["deltas"])), name)
            XCTAssertNil(PurchaseOrderBatch.refusal(body, root: book), "\(name): the Mac's gate refuses it")
            ran += 1
        }
        XCTAssertEqual(ran, 4)
    }

    private func refusal(_ name: String) throws -> Data {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/po-phone-write-vectors.json")
        guard case .object(let root) = try JSONValue.parse(Data(contentsOf: url)) else { throw CocoaError(.fileReadCorruptFile) }
        let r = try XCTUnwrap(arr(root["refusals"]).map(obj).first { str($0["name"]) == name }, name)
        XCTAssertEqual(r["status"], .number(409), name)
        return try JSONEncoder().encode(r["body"] ?? .null)
    }

    /// Each of the Mac's eight refusal bodies is read for what it is.
    func testEveryRefusalTheMacSendsIsRead() throws {
        XCTAssertEqual(KhaytAPIClient.poUnchecked(try refusal("no-handles"), status: 409), .some(nil),
                       "no_handles: never this phone's; read as no answer")
        XCTAssertEqual(KhaytAPIClient.poUnchecked(try refusal("no-base-rev"), status: 409), .some(["inventory/INV-1"]))
        XCTAssertEqual(KhaytAPIClient.poUnchecked(try refusal("order-deleted-no-base"), status: 409), .some(["purchaseOrders/PO-1"]))
        XCTAssertEqual(KhaytAPIClient.poUnchecked(try refusal("delete-no-base"), status: 409), .some(["purchaseOrders/PO-1"]))
        XCTAssertNil(KhaytAPIClient.poUnchecked(try refusal("stale-spool"), status: 409))
        XCTAssertEqual(KhaytAPIClient.staleRecords(try refusal("stale-spool"), status: 409),
                       [.init(key: "inventory/INV-1", gone: false)])
        XCTAssertEqual(KhaytAPIClient.staleRecords(try refusal("order-deleted"), status: 409),
                       [.init(key: "purchaseOrders/PO-1", gone: true)])
        let (refused, _) = try XCTUnwrap(KhaytAPIClient.refusedRecords(try refusal("filed-expense"), status: 409))
        XCTAssertEqual(refused, [.init(key: "expenses/EXP-9", reason: "filed_period", period: "2026-Q3")])
        let unsafe = try refusal("unsafe-id")
        XCTAssertEqual(KhaytAPIClient.errorCode(unsafe), "unsafe_id")
        XCTAssertEqual(KhaytAPIClient.doorRefusedKeys(unsafe, sent: ["expenses/EXP'1", "inventory/INV-1"]),
                       ["expenses/EXP'1": "unsafe_id"])
    }

    /// A receive's expense refused: the order and the spool it wrote go back
    /// with it, so a delivery never lands without its cost.
    func testARefusedReceiveExpenseTakesTheWholeReceiveBack() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "po-refused-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        let baseline = try topUpBook()
        try book.replace(with: baseline, scope: nil)
        var after = baseline
        _ = try await PurchaseOrderBook.receive(
            &after, orderId: "PO-1", quantity: 600, notes: "", lot: "", bill: .init(), engine: try engine(),
            today: Self.today, ids: .init(expense: "EXP-1", newSpool: "INV-x"), expenseLabel: "PO receive")
        XCTAssertTrue(try book.swap(from: baseline, to: after, as: BookEdit(.receiveGoods, "PO-1")))
        let whole = KhaytAPIClient.withTheirPurchaseOrderEdit(
            [.init(key: "expenses/EXP-1", reason: "filed_period", period: "2026-Q4")], journal: EditJournal.read(book))
        XCTAssertEqual(Set(whole.map(\.key)), ["expenses/EXP-1", "purchaseOrders/PO-1", "inventory/INV-1"])
        XCTAssertTrue(whole.allSatisfy { $0.reason == "filed_period" && $0.period == "2026-Q4" })
        // Not a PO edit's: refused alone, as before.
        let alone = KhaytAPIClient.withTheirPurchaseOrderEdit(
            [.init(key: "expenses/EXP-7", reason: "filed_period", period: nil)], journal: EditJournal.read(book))
        XCTAssertEqual(alone.map(\.key), ["expenses/EXP-7"])
    }
}
