import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A payment plan on the S1 rule (iPhone parity phase 2b, Figma 408:3): the
/// phone's sheet asks `lib/payment-plan.js` for every figure and refusal,
/// through one crossing, and writes what the rule wrote.
final class PaymentPlanS1Tests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private static let sharedEngine = Result { try KhaytEngine() }
    private var engine: KhaytEngine!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "plan-s1-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        engine = try Self.sharedEngine.get()
        try book.replace(with: shop(webhooks: false), scope: nil)
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func shop(webhooks: Bool) -> [String: JSONValue] {
        func job(_ id: String, price: Double, paid: Double) -> JSONValue {
            .object(["id": .string(id), "status": .string("completed"), "project": .string("Drone arm set"),
                     "client": .string("Acme Robotics"), "date": .string("2026-11-28"), "price": .number(price),
                     "paidAmount": .number(paid), "paymentStatus": .string(paid > 0 ? "partial" : "unpaid"), "rev": .number(1)])
        }
        var settings: [String: JSONValue] = ["currency": .string("USD")]
        if webhooks { settings["webhooks"] = .object(["enabled": .bool(true)]) }
        return ["settings": .object(settings),
                "printLog": .array([job("J-1", price: 180, paid: 90), job("P-1", price: 50, paid: 50),
                                    job("Z-1", price: 0, paid: 0)])]
    }

    private var writer: BookWriter { BookWriter(book: book) }

    private func job(_ id: String) throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"] else { return [:] }
        for case .object(let o) in rows where o["id"] == .string(id) { return o }
        return [:]
    }

    private func num(_ v: JSONValue?) -> Double { if case .number(let n)? = v { return n }; return -1 }

    /// A three-payment plan saved on J-1 (owes 90 of 180).
    private func planned() async throws -> [PlanRow] {
        let rows = try await writer.monthlyRows(orderId: "J-1", rows: [], engine: engine)
        try await writer.savePlan(orderId: "J-1", rows: rows, engine: engine)
        return try await writer.planSheet(orderId: "J-1", engine: engine).rows
    }

    func testThreeMonthlyPaymentsCoverWhatIsOwedAndSavingNeverTouchesTheMoney() async throws {
        let rows = try await writer.monthlyRows(orderId: "J-1", rows: [], engine: engine)
        XCTAssertEqual(rows.count, 3)
        XCTAssertEqual(rows.reduce(0) { $0 + $1.amount }, 90, accuracy: 0.001, "what is OWED, never the price")
        XCTAssertEqual(Set(rows.map(\.id)).count, 3)
        let draft = try await writer.planSheet(orderId: "J-1", rows: rows, engine: engine)
        XCTAssertNil(draft.refusal)
        XCTAssertNil(try job("J-1")["instalments"], "a draft writes nothing")

        try await writer.savePlan(orderId: "J-1", rows: rows, engine: engine)
        let j = try job("J-1")
        guard case .array(let saved)? = j["instalments"] else { return XCTFail("no plan saved") }
        XCTAssertEqual(saved.count, 3)
        XCTAssertEqual(num(j["instalmentBase"]), 90, "the cash the job held when the plan was made")
        XCTAssertEqual(num(j["paidAmount"]), 90, "applyPlan never changes paidAmount")
    }

    func testNoPlanForASettledOrUnpricedJob() async throws {
        for (id, code) in [("P-1", "nothing_owed"), ("Z-1", "need_price")] {
            do {
                _ = try await writer.monthlyRows(orderId: id, rows: [], engine: engine)
                XCTFail(id)
            } catch let refused as BookWriter.PlanRefused {
                XCTAssertEqual(refused.code, code, id)
                XCTAssertFalse(refused.sentence.isEmpty)
            }
        }
    }

    func testAPlanOverWhatIsOwedIsRefusedAndTrimmedToIt() async throws {
        var rows = try await writer.monthlyRows(orderId: "J-1", rows: [], engine: engine)
        rows[0].amount += 40
        let s = try await writer.planSheet(orderId: "J-1", rows: rows, engine: engine)
        XCTAssertTrue(s.overOwed)
        XCTAssertNotNil(s.refusal)
        XCTAssertTrue(s.refusal?.contains("40") == true, "names how much too much: \(s.refusal ?? "")")
        do {
            try await writer.savePlan(orderId: "J-1", rows: rows, engine: engine)
            XCTFail("a plan over what is owed was saved")
        } catch let refused as BookWriter.PlanRefused {
            XCTAssertEqual(refused.code, "over_owed")
        }
        XCTAssertNil(try job("J-1")["instalments"], "refused: nothing written")

        let trimmed = try await writer.trimmedRows(orderId: "J-1", rows: rows, engine: engine)
        XCTAssertEqual(trimmed.reduce(0) { $0 + $1.amount }, 90, accuracy: 0.001)
        let afterTrim = try await writer.planSheet(orderId: "J-1", rows: trimmed, engine: engine)
        XCTAssertNil(afterTrim.refusal)
    }

    func testRecordingARowRecordsThePaymentWithItsLogRowAndLocksTheRow() async throws {
        let rows = try await planned()
        let first = rows[0]
        try await writer.recordPlanRow(orderId: "J-1", rows: rows, rowId: first.id, method: "mada",
                                       paidAt: "2026-12-09", engine: engine)
        let j = try job("J-1")
        XCTAssertEqual(num(j["paidAmount"]), 90 + first.amount, accuracy: 0.01, "recorded through recordPayment")
        guard case .array(let log)? = j["paymentLog"], !log.isEmpty else { return XCTFail("no payment log row") }
        let s = try await writer.planSheet(orderId: "J-1", engine: engine)
        let row = try XCTUnwrap(s.rows.first { $0.id == first.id })
        XCTAssertTrue(row.paid)
        XCTAssertTrue(row.recorded)
        XCTAssertEqual(row.method, "mada")
        XCTAssertEqual(s.state(of: row)?.state, "recorded")

        // Locked: removing or changing it is refused, nothing written.
        for edited in [Array(s.rows.dropFirst()), [PlanRow(id: row.id, amount: row.amount + 1, dueDate: row.dueDate)] + s.rows.dropFirst()] {
            do {
                try await writer.savePlan(orderId: "J-1", rows: edited, engine: engine)
                XCTFail("a paid row was changed")
            } catch let refused as BookWriter.PlanRefused {
                XCTAssertTrue(["paid_row_locked", "paid_needs_payment"].contains(refused.code), refused.code)
            }
        }
        // Recording it again is refused.
        do {
            try await writer.recordPlanRow(orderId: "J-1", rows: s.rows, rowId: first.id, method: "cash",
                                           paidAt: "2026-12-09", engine: engine)
            XCTFail("a paid row was recorded twice")
        } catch let refused as BookWriter.PlanRefused {
            XCTAssertEqual(refused.code, "already_paid")
        }
        XCTAssertEqual(num(try job("J-1")["paidAmount"]), 90 + first.amount, accuracy: 0.01)
    }

    func testMoneyRecordedOutsideThePlanCoversARowThatIsStampedWithNoMoneyMoving() async throws {
        let rows = try await planned()
        // A payment recorded as a total, outside the plan (Record payment).
        try await writer.recordPayment(orderId: "J-1", totalPaid: 90 + rows[0].amount, method: "cash", engine: engine)
        let s = try await writer.planSheet(orderId: "J-1", engine: engine)
        XCTAssertEqual(s.state(of: s.rows[0])?.state, "covered")
        do {
            try await writer.recordPlanRow(orderId: "J-1", rows: s.rows, rowId: s.rows[0].id, method: "cash",
                                           paidAt: "2026-12-09", engine: engine)
            XCTFail("a covered row was recorded again")
        } catch let refused as BookWriter.PlanRefused {
            XCTAssertEqual(refused.code, "use_recorded")
        }
        let paid = num(try job("J-1")["paidAmount"])
        try await writer.coverPlanRow(orderId: "J-1", rows: s.rows, rowId: s.rows[0].id, engine: engine)
        XCTAssertEqual(num(try job("J-1")["paidAmount"]), paid, "coverRow moves no money")
        let after = try await writer.planSheet(orderId: "J-1", engine: engine)
        XCTAssertTrue(after.rows[0].paid)
        XCTAssertEqual(after.rows[0].rest["covered"], .bool(true))
    }

    func testARowTheShopWouldAnnounceIsRefusedOnThePhone() async throws {
        let rows = try await planned()
        var store = try book.read()
        store["settings"] = .object(["currency": .string("USD"), "webhooks": .object(["enabled": .bool(true)])])
        try book.replace(with: store, scope: nil)
        do {
            try await writer.recordPlanRow(orderId: "J-1", rows: rows, rowId: rows[0].id, method: "cash",
                                           paidAt: "2026-12-09", engine: engine)
            XCTFail("a payment the shop announces was recorded where nothing announces it")
        } catch let refusal as BookWriter.Refusal {
            XCTAssertEqual(refusal, .paymentWouldReach(["webhooks"]))
        }
        XCTAssertEqual(num(try job("J-1")["paidAmount"]), 90)
        let unpaid = try await writer.planSheet(orderId: "J-1", engine: engine)
        XCTAssertFalse(unpaid.rows[0].paid)
    }

    func testARowFromAnOlderBookIsKeptByteForByte() async throws {
        // A legacy row ticked paid, its amount a string, no dueDate key.
        var store = try book.read()
        guard case .array(var jobs)? = store["printLog"], case .object(var j) = jobs[0] else { return XCTFail() }
        j["instalments"] = .array([.object(["id": .string("OLD-1"), "amount": .string("30"), "paid": .bool(true),
                                            "paidAt": .string("2026-11-01")])])
        j["instalmentBase"] = .number(60)
        jobs[0] = .object(j); store["printLog"] = .array(jobs)
        try book.replace(with: store, scope: nil)
        let s = try await writer.planSheet(orderId: "J-1", engine: engine)
        XCTAssertNil(s.refusal, "an untouched legacy row is not a change: \(s.refusal ?? "")")
        XCTAssertEqual(s.state(of: s.rows[0])?.state, "legacy")
        let more = try await writer.monthlyRows(orderId: "J-1", rows: s.rows, engine: engine)
        try await writer.savePlan(orderId: "J-1", rows: more, engine: engine)
        guard case .array(let saved)? = try job("J-1")["instalments"] else { return XCTFail() }
        XCTAssertEqual(saved.first, .object(["id": .string("OLD-1"), "amount": .string("30"), "paid": .bool(true),
                                             "paidAt": .string("2026-11-01")]))
    }

    /// A plan from before the base was kept: the sheet says so (it asks
    /// `ppd.no_base_q` before Mark paid or Record, as the desktop does), and
    /// saving sets the base to what is paid less the plan's paid rows.
    func testAPlanWithNoBaseIsAskedAboutAndSavingSetsIt() async throws {
        var store = try book.read()
        guard case .array(var jobs)? = store["printLog"], case .object(var j) = jobs[0] else { return XCTFail() }
        j["instalments"] = .array([.object(["id": .string("A"), "amount": .number(45), "dueDate": .string("2027-01-01"),
                                            "note": .string(""), "paid": .bool(false), "paidAt": .null])])
        jobs[0] = .object(j); store["printLog"] = .array(jobs)
        try book.replace(with: store, scope: nil)
        let s = try await writer.planSheet(orderId: "J-1", engine: engine)
        XCTAssertFalse(s.hasBase, "the sheet must ask before acting")
        XCTAssertFalse(L10n.tr("ppd.no_base_q").isEmpty)
        try await writer.savePlan(orderId: "J-1", rows: s.rows, engine: engine)
        XCTAssertEqual(num(try job("J-1")["instalmentBase"]), 90, "what is paid, less the plan's paid rows (none)")
        let after = try await writer.planSheet(orderId: "J-1", engine: engine)
        XCTAssertTrue(after.hasBase)
    }

    func testTheWordsAreInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let en = try XCTUnwrap(NSDictionary(contentsOf: root.appending(path: "KhaytCompanion/Resources/en.lproj/Localizable.strings")) as? [String: String])
        let keys = en.keys.filter { $0.hasPrefix("plan.") || $0.hasPrefix("ppd.") }
        XCTAssertGreaterThanOrEqual(keys.count, 30)
        for lang in ["ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            for key in keys {
                XCTAssertFalse((table[key] ?? "").isEmpty, "\(lang) \(key)")
                let pattern = try Regex("\\{[a-z]+\\}")
                let names = { (s: String) in Set(s.matches(of: pattern).map { String(s[$0.range]) }) }
                XCTAssertEqual(names(table[key] ?? ""), names(en[key] ?? ""), "\(lang) \(key): placeholders")
            }
        }
    }
}
