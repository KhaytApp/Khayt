import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A job nobody has priced says so, and no customer is given a 0
/// (`priceToSet`, #3596).
final class PriceToSetTests: XCTestCase {
    private func order(_ more: [String: JSONValue] = [:]) -> [String: JSONValue] {
        ["id": .string("J-1"), "project": .string("Lantern"), "status": .string("pending"), "price": .number(0),
         "priceToSet": .bool(true), "parts": .array([])].merging(more) { $1 }
    }
    private let lid = JSONValue.array([.object(["name": .string("Lid"), "qty": .number(1)])])

    func testTypedZeroIsAPriceAndAnEmptyBoxIsNone() {
        XCTAssertEqual(PriceToSet.typed("0"), 0)
        XCTAssertEqual(PriceToSet.typed("٠"), 0)
        XCTAssertEqual(PriceToSet.typed("12,5"), 12.5)
        XCTAssertNil(PriceToSet.typed(""))
        XCTAssertNil(PriceToSet.typed("abc"))
    }

    func testThePartsAreNamedAndNoPartsStillMeansToBeSet() {
        XCTAssertEqual(PriceToSet.parts(order()), [])
        XCTAssertEqual(PriceToSet.parts(order(["parts": lid])), ["Lid"])
        XCTAssertNil(PriceToSet.parts(order(["priceToSet": .null])))
        XCTAssertTrue(PriceToSet.sentence(project: "Lantern", parts: ["Lid"]).contains("Lid"))
        XCTAssertEqual(PriceToSet.sentence(project: "Lantern", parts: []), L10n.format("job.price_to_set_bare", "\u{2068}Lantern\u{2069}"))
        // "#1" stays beside its name in an Arabic sentence.
        let two = PriceToSet.sentence(project: "Lantern", parts: ["Lid #1", "Base #2"])
        for name in ["Lantern", "Lid #1", "Base #2"] {
            XCTAssertTrue(two.contains("\u{2068}\(name)\u{2069}"), two)
        }
    }

    /// Edit job: whatever is typed on such a job is sent, 0 included; an
    /// untouched box sends nothing.
    func testEditingSendsATypedZero() {
        var start = KhaytAPIClient.OrderEditState(dueDate: nil, priorityLevel: "normal", price: 0)
        start.priceToSet = true
        func sent(_ price: Double?) -> [String: JSONValue] {
            EditOrderSheet.fields(start: start, due: nil, level: "normal", price: price)
        }
        XCTAssertEqual(sent(0), ["price": .number(0)])
        XCTAssertEqual(sent(40), ["price": .number(40)])
        XCTAssertEqual(sent(nil), [:])
        start.priceToSet = false
        XCTAssertEqual(sent(0), [:], "a price of 0 left as it was")
    }

    /// Read off the wire, a mark in any shape leaves the list standing; only `true` is one.
    func testAMarkInAnotherShapeNeverEmptiesTheList() throws {
        for (json, on) in [("true", true), ("false", false), ("1", false), (#""yes""#, false), ("{}", false), ("[]", false)] {
            let rows = try JSONDecoder().decode([OrderLogEntry].self, from: Data(
                #"[{"id":"J-1","status":"quote","price":0,"priceToSet":\#(json)},{"id":"J-2","status":"quote"}]"#.utf8))
            XCTAssertEqual(rows.count, 2, json)
            XCTAssertEqual(rows[0].priceToSet?.on, on, json)
            XCTAssertNil(rows[1].priceToSet)
        }
    }

    /// No road to the customer page is offered until the price was read and is there: the send
    /// step and the Customer page card, whose share stamps a quote as sent.
    func testTheCustomerPageWaitsForThePrice() throws {
        let views = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Views")
        let card = try String(contentsOf: views.appending(path: "PortalCard.swift"), encoding: .utf8)
        XCTAssertEqual(card.components(separatedBy: "customerLink(token:").count - 1, 1)
        XCTAssertTrue(card.contains("if canShare, let link = api.customerLink(token: token) {"))
        let page = try String(contentsOf: views.appending(path: "OrderDetailPage.swift"), encoding: .utf8)
        XCTAssertEqual(page.components(separatedBy: "PortalCard(token: token, canShare: mayShareLink,").count,
                       page.components(separatedBy: "PortalCard(").count)
        XCTAssertTrue(page.contains("private var mayShareLink: Bool { hasPrice && "), "the price first, then the store's say")
        let load = try XCTUnwrap(page.range(of: "private func loadPayment() async {"))
        let read = try XCTUnwrap(page.range(of: "priceNeeded = api.priceNeeded(", range: load.upperBound..<page.endIndex))
        XCTAssertFalse(page[load.upperBound..<read.lowerBound].contains("await"), "read before anything waits")
    }

    func testNothingIsBilledAndNoProformaIsOffered() {
        XCTAssertNil(BookWriter.paymentState(order: order(["shippingCost": .number(5)]), gross: 5, cash: 5))
        XCTAssertFalse(BookReader.offersProforma(order(["price": .number(5)])), "only shipping is in it")
        XCTAssertTrue(BookReader.offersProforma(order(["price": .number(5), "priceToSet": .null])))
    }

    func testTheFollowUpNamesNoAmount() {
        func said(_ o: [String: JSONValue]) -> String {
            BookReader.reference(o).isEmpty ? "" :
                KhaytAPIClient.followUpMessage(template: "{project}: {total}", order: o, customerName: "Sara",
                                               currency: "SAR", noPrice: "price to be set")
        }
        XCTAssertEqual(said(order()), "Lantern: price to be set")
        XCTAssertFalse(said(order(["priceToSet": .null])).contains("price to be set"), "a real 0 is a price")
    }

    func testAConnectorThatReadsTheAmountIsFound() {
        XCTAssertTrue(PriceToSet.readsAmount(.object(["body": .array([.string("{order.amountDueMinor}")])])))
        XCTAssertTrue(PriceToSet.readsAmount(.object(["map": .object(["order.total": .string("x")])])))
        XCTAssertFalse(PriceToSet.readsAmount(.object(["body": .string("{order.id}")])))
    }

    func testTheRefusedMoveIsSaid() {
        let refused = BookWriter.MoveRefused.fromWire(status: 409, body: Data(
            #"{"error":"Move refused","code":"price_to_set","params":{"parts":"Lid","count":1}}"#.utf8))
        XCTAssertEqual(refused?.errorDescription, L10n.tr("job.blocked.price_to_set"))
        XCTAssertNotEqual(L10n.tr("job.blocked.price_to_set"), "job.blocked.price_to_set")
    }

    /// The computer's limits (`bad_price`): said at the form, never saved here.
    func testAFigureNoPriceCanBeIsSaid() async throws {
        for fine in ["", "0", "12.5", "10000000000"] { XCTAssertNil(PriceToSet.rangeProblem(fine), fine) }
        for wrong in ["-1", "10000000001", "100000000000000000000"] {
            XCTAssertEqual(PriceToSet.rangeProblem(wrong), "Type a price from 0 to 10,000,000,000.", wrong)
        }
        let dir = FileManager.default.temporaryDirectory.appending(path: "price-range-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object(["currency": .string("SAR")]), "printLog": .array([])], scope: nil)
        var draft = NewOrderDraft()
        draft.project = "Lantern"
        draft.price = "20000000000"
        do {
            try await KhaytAPIClient(settings: ConnectionSettings(), book: book).createOrder(draft)
            XCTFail("a price past the limit is refused")
        } catch { XCTAssertEqual(ErrorWords.say(error), "Type a price from 0 to 10,000,000,000.") }
        XCTAssertEqual(try book.read()["printLog"], .array([]))
    }

    /// A credit line from before the limits: its due date still moves, with the
    /// price left as it is; a new figure below 0 is refused.
    func testAnOldJobsPriceOutsideTheLimitsStopsNoOtherChange() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "price-old-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: ["settings": .object(["currency": .string("SAR")]), "clients": .array([]), "inventory": .array([]),
                                "printLog": .array([.object(["id": .string("J-1"), "project": .string("Credit"), "status": .string("pending"),
                                                             "date": .string("2026-12-01"), "price": .number(-50), "parts": .array([])])])], scope: nil)
        let start = KhaytAPIClient.OrderEditState(dueDate: nil, priorityLevel: "normal", price: -50)
        let shown = Money.figure(start.price, places: start.places)
        XCTAssertNil(EditOrderSheet.priceProblem(start: start, typed: shown), shown)
        let fields = EditOrderSheet.fields(start: start, due: "2026-12-30", level: "normal", price: SpoolDraft.price(shown))
        XCTAssertEqual(fields, ["dueDate": .string("2026-12-30")])
        try await KhaytAPIClient(settings: ConnectionSettings(), book: book).editOrder(orderId: "J-1", fields: fields)
        let job = try XCTUnwrap(ImportHold.row(try book.read(), "printLog/J-1"))
        XCTAssertEqual(job["dueDate"], .string("2026-12-30"))
        XCTAssertEqual(job["price"], .number(-50))

        XCTAssertEqual(EditOrderSheet.priceProblem(start: start, typed: "-60"), "Type a price from 0 to 10,000,000,000.")
        XCTAssertNil(EditOrderSheet.priceProblem(start: start, typed: "40"))
        // Shown to two places, kept to more: still not a change.
        let finer = KhaytAPIClient.OrderEditState(dueDate: nil, priorityLevel: "normal", price: -50.1254)
        XCTAssertNil(EditOrderSheet.priceProblem(start: finer, typed: Money.figure(finer.price, places: finer.places)))
    }
}
