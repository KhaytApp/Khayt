import XCTest
import KhaytCore
@testable import KhaytCompanion

/// `test/fixtures/payment-status-vectors.json` (#3145) on the phone: a job is
/// paid when what is left is STRICTLY under half a minor unit of its currency
/// (SAR 0.005, KWD 0.0005, JPY 0.5); exactly half short is still partial. The
/// phone's `PaymentState` (the job's money card and the Record payment sheet)
/// must answer as lib's `statusOf` does, show 0 owed once paid, and so hide
/// Record payment. Reads only the fields #3145 wrote (job, currency, tax,
/// status); later fields are ignored.
final class PaymentStatusOnThePhoneTests: XCTestCase {
    struct File: Decodable { let vectors: [Vector] }
    struct Vector: Decodable {
        let name: String
        let job: [String: JSONValue]
        let currency: String
        let tax: String?
        let status: String
    }

    private static let sharedEngine = Result { try KhaytEngine() }

    static func vectors() throws -> [Vector] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/payment-status-vectors.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).vectors
    }

    /// The vectors' script's `tax(mode)`: 15% VAT.
    static func tax(_ mode: String) -> JSONValue {
        .object(["name": .string("VAT"), "mode": .string(mode), "registration": .string("VAT No."),
                 "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"), "percent": .number(15)])])])
    }

    /// What the phone shows for a job, through the same calls
    /// `KhaytAPIClient.paymentState` makes; and lib's own answer.
    static func phone(_ jobIn: [String: JSONValue], currency: String, tax: String?,
                      engine: KhaytEngine) async throws -> (state: BookWriter.PaymentState?, lib: String) {
        var job: [String: JSONValue] = ["id": .string("J"), "paidGross": .bool(true),
                                        "status": .string("completed"), "date": .string("2026-12-01")]
        job.merge(jobIn) { _, theirs in theirs }
        var settings: [String: JSONValue] = ["currency": .string(currency)]
        if let tax { settings["tax"] = Self.tax(tax) }
        let due = try await engine.cashDue(order: .object(job), settings: settings, orders: [.object(job)])
        let state = BookWriter.paymentState(order: job, gross: due.gross, cash: due.cash, cap: due.cap,
                                            places: BookWriter.moneyPlaces(order: job, settings: settings))
        let enc = { (v: JSONValue) in String(decoding: try JSONEncoder().encode(v), as: UTF8.self) }
        let lib = try await engine.raw("KhaytOrderPayment.statusOf(\(try enc(.object(job))), {settings: \(try enc(.object(settings)))})",
                                       as: String.self)
        return (state, lib)
    }

    func testEveryVectorReadsAsLibOnThePhone() async throws {
        let engine = try Self.sharedEngine.get()
        let all = try Self.vectors()
        XCTAssertGreaterThanOrEqual(all.count, 12)
        for v in all {
            let (state, lib) = try await Self.phone(v.job, currency: v.currency, tax: v.tax, engine: engine)
            XCTAssertEqual(lib, v.status, "\(v.name): the phone's lib copy")
            let s = try XCTUnwrap(state, v.name)
            XCTAssertEqual(s.status, v.status, v.name)
            if v.status == "paid" { XCTAssertEqual(s.owed, 0, "\(v.name): owed shown") }
            else { XCTAssertGreaterThan(s.owed, 0, "\(v.name): owed shown") }
        }
    }

    /// Dev Hub's two cases: yen 3412.05 due paid 3412, riyal 100.004 due paid
    /// 100. Both paid, nothing owed, so the money card offers no Record
    /// payment (`OrderDetailPage.canRecordPayment` keys on the status).
    func testUnderHalfAUnitShortIsPaidAndOwesNothing() async throws {
        let engine = try Self.sharedEngine.get()
        let cases: [([String: JSONValue], String, String?)] = [
            (["price": .number(2967), "paidAmount": .number(3412), "currency": .string("JPY")], "JPY", "exclusive"),
            (["price": .number(100.004), "paidAmount": .number(100)], "SAR", nil),
        ]
        for (job, cur, tax) in cases {
            let (state, lib) = try await Self.phone(job, currency: cur, tax: tax, engine: engine)
            XCTAssertEqual(lib, "paid", cur)
            let s = try XCTUnwrap(state, cur)
            XCTAssertEqual(s.status, "paid", cur)
            XCTAssertEqual(s.owed, 0, cur)
        }
    }

    /// The edge, by the model alone: exactly half a unit short is partial,
    /// a hair under is paid, in each digit count.
    func testExactlyHalfAUnitShortIsPartial() {
        for (places, half) in [(0, 0.5), (2, 0.005), (3, 0.0005)] {
            let at = BookWriter.PaymentState(billed: 10, cashDue: 10, paid: 10 - half, places: places, cap: 10)
            let under = BookWriter.PaymentState(billed: 10, cashDue: 10, paid: 10 - half * 0.8, places: places, cap: 10)
            if places == 3 {
                // Held in thousandths: 0.0004 short is 0.000, paid.
                XCTAssertEqual(under.status, "paid", "\(places)")
            } else {
                XCTAssertEqual(at.status, "partial", "\(places)")
                XCTAssertGreaterThan(at.owed, 0, "\(places)")
                XCTAssertEqual(under.status, "paid", "\(places)")
                XCTAssertEqual(under.owed, 0, "\(places)")
            }
        }
    }
}
