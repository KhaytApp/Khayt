import Foundation
import Testing
@testable import KhaytCore

/// #129: payments as dated facts in the Mac's native cash flow (lib/order-payment.js paymentLogFor,
/// lib/journal-rows.js paymentLogRows). Every story in test/fixtures/payment-log-vectors.json is
/// replayed through `CashFlow.report` on the job as it stands (`record`): the same months, collected
/// and paid out, as lib's cash flow, and the log used exactly when lib uses it. A voided job's whole
/// log is read even when it nets to 0.
struct PaymentLogCashFlowTests {
    static func stories() throws -> [JSONValue] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/payment-log-vectors.json")
        guard case .object(let v) = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url)),
              case .array(let s)? = v["stories"] else { return [] }
        return s
    }
    static func obj(_ v: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = v { return o }; return [:] }
    static func list(_ v: JSONValue?) -> [JSONValue] { if case .array(let a)? = v { return a }; return [] }
    /// `+x.toFixed(3)`, which the vectors hold.
    static func fixed3(_ x: Double) -> Double { (x * 1000).rounded() / 1000 }

    @Test("every story: the cash flow's months are lib's, and the log is used exactly when lib uses it")
    func everyStory() throws {
        let stories = try Self.stories()
        #expect(stories.count >= 11)
        var voided = 0
        for s in stories {
            let st = Self.obj(s)
            let name = Comment(rawValue: JSSemantics.text(st["name"]))
            let record = Self.obj(st["record"])
            #expect(!record.isEmpty, name)
            if JSSemantics.truthy(record["voidedAt"]) { voided += 1 }
            #expect((CashFlow.paymentLogFor(record) != nil) == (st["logUsed"] == .bool(true)), name)
            let price = CashFlow.num(record["price"])
            let report = CashFlow.report(orders: [.object(record)], revenues: [price], billed: [price],
                                         expenses: [], endMonth: "2026-12", months: 3,
                                         countsForBusiness: { _ in true })
            let want = Self.list(st["cashFlow"]).map(Self.obj)
            #expect(report.rows.map(\.month) == want.map { JSSemantics.text($0["month"]) }, name)
            for (row, w) in zip(report.rows, want) {
                let label = Comment(rawValue: "\(JSSemantics.text(st["name"])) · \(row.month)")
                #expect(Self.fixed3(row.collected) == JSSemantics.number(w["collected"]), label)
                #expect(Self.fixed3(row.paidOut) == JSSemantics.number(w["paidOut"]), label)
            }
        }
        #expect(voided >= 4, "the voided stories are what this port is checked on")
    }

    @Test("a voided job whose log nets to 0 still books each entry in its month")
    func voidedNetZero() throws {
        let story = try #require(try Self.stories().map(Self.obj).first {
            JSSemantics.text($0["name"]).hasPrefix("void after a cleared payment")
        })
        let record = Self.obj(story["record"])
        #expect(CashFlow.paidBeforeVoid(record) == 0)
        let rows = try #require(CashFlow.paymentLogRows(record, cash: 0))
        #expect(rows.map(\.amount) == [400, -400])
    }

    @Test("dayOnly: a plain day is itself, an unreadable stamp its first ten characters, nothing is nil")
    func dayOnly() {
        #expect(CashFlow.dayOnly(.string("2026-11-20")) == "2026-11-20")
        #expect(CashFlow.dayOnly(.string("")) == nil)
        #expect(CashFlow.dayOnly(.null) == nil)
        #expect(CashFlow.dayOnly(nil) == nil)
        #expect(CashFlow.dayOnly(.string("not a date at all")) == "not a date")
        // A stamp with a time is the shop's local day, as `new Date(s).getDate()` reads it.
        let stamp = "2026-11-20T12:00:00.000Z"
        let ms = try! #require(JSDate.parse(stamp))
        var cal = Calendar(identifier: .gregorian); cal.timeZone = .current
        let d = cal.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: ms / 1000))
        #expect(CashFlow.dayOnly(.string(stamp)) == String(format: "%04d-%02d-%02d", d.year!, d.month!, d.day!))
    }
}
