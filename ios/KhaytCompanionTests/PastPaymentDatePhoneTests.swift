import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The job page's red Owing is money past its PAYMENT date, the Mac's Today
/// count's rule (#3329): `BookWriter.pastPaymentDate`, which finds the
/// customer and the currency's digits and asks `KhaytCore.PastPaymentDate`.
/// Held to `test/fixtures/overdue-invoices-vectors.json`, the vectors every app's
/// overdue count reads. Not the delivery date.
final class PastPaymentDatePhoneTests: XCTestCase {
    private struct Vector {
        let name: String
        let today: String
        let order: [String: JSONValue]
        let owed: Double
        let client: [String: JSONValue]?
        let places: Int
        let expect: Bool
    }

    private func vectors() throws -> [Vector] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/overdue-invoices-vectors.json")
        guard case .object(let root) = try JSONValue.parse(Data(contentsOf: url)),
              case .array(let rows)? = root["vectors"] else { throw CocoaError(.fileReadCorruptFile) }
        return try rows.map { row in
            guard case .object(let v) = row, case .string(let name)? = v["name"],
                  case .string(let today)? = v["today"], case .object(let order)? = v["order"],
                  case .number(let owed)? = v["owed"], case .number(let places)? = v["places"],
                  case .bool(let expect)? = v["expect"] else { throw CocoaError(.fileReadCorruptFile) }
            var client: [String: JSONValue]?
            if case .object(let c)? = v["client"] { client = c }
            return Vector(name: name, today: today, order: order, owed: owed, client: client,
                          places: Int(places), expect: expect)
        }
    }

    /// Every vector, through the phone's own door: the customer found in the
    /// book's clients by the job's clientId, the digits from the shop's currency.
    func testEveryVectorThroughThePhonesDoor() throws {
        let all = try vectors()
        XCTAssertGreaterThanOrEqual(all.count, 30)
        for v in all {
            XCTAssertEqual(v.places, 2, v.name)
            var order = v.order
            var clients: [JSONValue] = []
            if let client = v.client {
                if order["clientId"] == nil { order["clientId"] = client["id"] }
                clients = [.object(["id": .string("someone-else"), "paymentTermsDays": .number(365)]), .object(client)]
            }
            let got = BookWriter.pastPaymentDate(order: order, owed: v.owed, settings: ["currency": .string("SAR")],
                                                 clients: clients, today: v.today)
            XCTAssertEqual(got, v.expect, v.name)
        }
    }

    /// The case the old red got wrong both ways: a job delivered late but
    /// invoiced on net 30 is not past; one due for delivery next week but
    /// invoiced on receipt last week is.
    func testTheDeliveryDateDoesNotDecide() {
        let net30: [JSONValue] = [.object(["id": .string("c30"), "paymentTermsDays": .number(30)])]
        let lateDelivery: [String: JSONValue] = ["id": .string("j1"), "status": .string("delivered"),
                                                 "date": .string("2026-12-01"), "dueDate": .string("2026-12-05"),
                                                 "clientId": .string("c30"), "price": .number(100)]
        XCTAssertFalse(BookWriter.pastPaymentDate(order: lateDelivery, owed: 100, settings: [:], clients: net30,
                                                  today: "2026-12-14"))
        let futureDelivery: [String: JSONValue] = ["id": .string("j2"), "status": .string("printing"),
                                                   "date": .string("2026-12-07"), "dueDate": .string("2026-12-21"),
                                                   "price": .number(100)]
        XCTAssertTrue(BookWriter.pastPaymentDate(order: futureDelivery, owed: 100, settings: [:], clients: [],
                                                 today: "2026-12-14"))
    }

    /// The card's flag defaults off: a state from a bridge that did not ask is
    /// never red.
    func testAStateThatWasNotAskedIsNotRed() {
        XCTAssertFalse(BookWriter.PaymentState(billed: 100, cashDue: 100, paid: 0).pastPaymentDate)
    }
}
