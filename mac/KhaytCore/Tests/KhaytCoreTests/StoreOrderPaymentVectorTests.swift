import Foundation
import Testing
@testable import KhaytCore

/// `test/fixtures/store-payment-vectors.json` `cases` and `store-paid-job-vectors.json` `days`: the
/// payment and the price of a web store's order, worked as the import works them.
struct StoreOrderPaymentVectorTests {
    typealias V = DuplicateJobVectorTests

    static func file(_ name: String) throws -> [String: JSONValue] {
        V.obj(try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: CrossAppFixtureTests.fixture(name))))
    }

    @Test("every store order is priced, paid and marked as the desktop does")
    func cases() async throws {
        let file = try Self.file("store-payment-vectors.json")
        let products = V.rows(file["products"]), cases = V.rows(file["cases"]).map { V.obj($0) }
        #expect(cases.count >= 80)
        let engine = try KhaytEngine()
        for c in cases {
            let why = V.str(c["why"]), want = V.obj(c["want"]), settings = V.obj(c["settings"]), payload = c["payload"] ?? .null
            #expect(StoreOrderPayment.paidState(payload) == V.str(want["state"]), "\(why)")
            #expect(try await engine.webStoreDecision(payload).reason == V.str(want["reason"]), "\(why)")

            // The price, as `Shop.onlineAsking` asks for it.
            let ours = StoreOrderPayment.linePricesCount(payload, settings: settings)
            let lines = V.rows(V.obj(payload)["lines"]).map { row -> JSONValue in
                var line = V.obj(row)
                if !ours { line["unitPrice"] = nil }
                return .object(line)
            }
            let price: Double?
            if let got = StoreOrderPayment.receivedPrice(payload, settings: settings) { price = got } else {
                let rows = try await engine.webStoreLinePrices(lines: lines, products: products,
                                                               settings: .object(settings), computed: [:]).lines
                price = AskingPrice.of(rows.map { .init(unit: $0.unit, total: $0.total, source: $0.source) },
                                       anyPaid: lines.contains { V.obj($0)["unitPrice"] != nil },
                                       paid: StoreOrderPayment.totalPrice(payload, settings: settings)).price
            }
            #expect(price.map(JSONValue.number) ?? .null == want["price"], "\(why): \(String(describing: price))")

            // The payment, through the shared payment rule.
            var job: [String: JSONValue] = ["id": .string("J"), "status": .string("quote"), "price": .number(price ?? 0),
                                            "paidAmount": .number(0), "paymentStatus": .string("unpaid"),
                                            "currency": settings["currency"] ?? .string("SAR")]
            let said = StoreOrderPayment.said(payload, order: .object(job), settings: settings, clients: [])
            let answer = V.obj(want["payment"])
            var recorded = false
            switch said {
            case .nothing: #expect(V.str(answer["action"]) == "none", "\(why)")
            case .flag(let reason):
                #expect(V.str(answer["action"]) == "flag" && V.str(answer["reason"]) == reason.rawValue, "\(why)")
            case .record(let amount, let fromLines):
                #expect(V.str(answer["action"]) == "record" && answer["amount"] == .number(amount), "\(why): \(amount)")
                #expect(V.str(answer["from"]) == (fromLines ? "lines" : "store"), "\(why)")
                let done = try await engine.recordPayment(order: .object(job), amount: amount, method: "other",
                                                          paidAt: "2026-12-24", today: "2026-12-24", settings: settings)
                #expect(done.refused == nil, "\(why)")
                job = V.obj(done.order)
                recorded = true
            }
            job = StoreOrderPayment.mark(job, said, recorded: recorded, payload: payload)
            #expect(job["paidAmount"] == want["paid"], "\(why)")
            let marks = job.filter { ["storePaidUnknown", "storePaidReserved", "storePaidFrom", "storePaymentState", "storePaidAt"].contains($0.key) }
            #expect(marks == V.obj(want["marks"]), "\(why): \(marks)")
        }
    }

    @Test("the day a store order was paid")
    func days() throws {
        let days = V.rows(try Self.file("store-paid-job-vectors.json")["days"]).map { V.obj($0) }
        #expect(days.count >= 14)
        for c in days {
            let zone = try #require(TimeZone(identifier: V.str(c["timeZone"])))
            let got = StoreOrderPayment.dayPaid(c["paidAt"], c["filedAt"], today: V.str(c["today"]), zone: zone)
            #expect(got == V.str(c["want"]), "\(V.str(c["why"]))")
        }
    }
}
