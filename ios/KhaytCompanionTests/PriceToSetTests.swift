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
        XCTAssertEqual(PriceToSet.sentence(project: "Lantern", parts: []), L10n.format("job.price_to_set_bare", "Lantern"))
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
}
