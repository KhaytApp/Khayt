import Foundation
import Testing
import KhaytCore
@testable import KhaytApp

/// The Mac's overpaid screens (#3055, Figma p38 A / B / B2): what the job
/// reads from the book, what its Money card says, and when the Record payment
/// sheet refuses.
@MainActor
@Suite struct OverpaidScreensTests {

    static func order(_ extra: [String: JSONValue]) throws -> Order {
        var o: [String: JSONValue] = ["id": .string("A"), "project": .string("Lamp"), "status": .string("completed"),
                                      "price": .number(1150), "paidAmount": .number(1150), "currency": .string("SAR")]
        for (k, v) in extra { o[k] = v }
        return try JSONDecoder().decode(Order.self, from: JSONEncoder().encode(JSONValue.object(o)))
    }
    static func receipt(_ key: String?, _ amount: Double, at: String, method: String? = nil) -> JSONValue {
        var r: [String: JSONValue] = ["amount": .number(amount), "at": .string(at)]
        if let key { r["key"] = .string(key) }
        if let method { r["method"] = .string(method) }
        return .object(r)
    }

    @Test("the receipts are read as the lib counts them: one per key, the latest day, one receipt's method")
    func receiptsDecode() throws {
        let one = try Self.order(["overpaid": .object(["receipts": .array([
            Self.receipt("ref:moyasar:p1", 50, at: "2026-11-03T10:00:00.000Z")])])])
        #expect(one.overpaidReceipts == 1 && one.overpaidLatestAt == "2026-11-03T10:00:00.000Z" && one.overpaidMethod == nil)

        // The same key twice (two devices) counts once; a zero receipt not at all.
        let twice = try Self.order(["overpaid": .object(["receipts": .array([
            Self.receipt("ref:a", 50, at: "2026-11-03T10:00:00.000Z", method: "cash"),
            Self.receipt("ref:a", 50, at: "2026-11-03T10:00:00.000Z", method: "cash"),
            Self.receipt("ref:z", 0, at: "2026-11-09T10:00:00.000Z")])])])
        #expect(twice.overpaidReceipts == 1 && twice.overpaidMethod == "cash")
        #expect(twice.overpaidLatestAt == "2026-11-03T10:00:00.000Z", "a zero receipt is not a receipt")

        let many = try Self.order(["overpaid": .object(["receipts": .array([
            Self.receipt("ref:a", 50, at: "2026-11-03T10:00:00.000Z"),
            Self.receipt("ref:b", 20, at: "2026-11-07T10:00:00.000Z"),
            Self.receipt(nil, 5, at: "2026-11-05T10:00:00.000Z")])])])
        #expect(many.overpaidReceipts == 3 && many.overpaidLatestAt == "2026-11-07T10:00:00.000Z" && many.overpaidMethod == nil)

        let none = try Self.order([:])
        #expect(none.overpaidReceipts == 0 && none.mismatches.isEmpty)
    }

    @Test("a payment in another currency waits on the job until it is settled or dismissed")
    func mismatchesDecode() throws {
        let mm: JSONValue = .object(["key": .string("ref:moyasar:p9"), "outcome": .string("currency_mismatch"),
                                     "amount": .number(300), "paidIn": .string("USD"), "currency": .string("SAR"),
                                     "day": .string("2026-11-03")])
        let waiting = try Self.order(["portalPayments": .array([mm])])
        #expect(waiting.mismatches.map(\.paidIn) == ["USD"])
        let voided = try Self.order(["portalPayments": .array([mm]), "voidedAt": .string("2026-11-05T00:00:00Z")])
        #expect(voided.mismatches.isEmpty, "a voided job takes no money")
    }

    @Test("the Money card's overpaid line is the desktop's, with the shop's words")
    func overpaidLine() async throws {
        let en = try await ArabicDualTests.words("en")
        var job = try Self.order(["overpaid": .object(["receipts": .array([
            Self.receipt("ref:moyasar:p1", 50, at: "2026-11-03T10:00:00.000Z")])])])
        job.overpaidIn = 50
        let line = try #require(JobDetail.overpaidLine(job, words: en))
        #expect(line.contains("above the bill") && line.contains(en.callIt("jp.overpaid_online")))
        var cash = job
        cash.overpaidMethod = "cash"
        #expect(JobDetail.overpaidLine(cash, words: en)?.contains(en.callIt("pay.method.cash")) == true)
        var many = job
        many.overpaidReceipts = 3
        #expect(JobDetail.overpaidLine(many, words: en)?.contains("3") == true)
        #expect(JobDetail.overpaidLine(try Self.order([:]), words: en) == nil)
        #expect(JobDetail.jsNumber(300) == "300" && JobDetail.jsNumber(12.5) == "12.5")
    }

    @Test("the sheet is over exactly above the cap by more than half a fil, never on a voided job")
    func sheetOver() {
        #expect(!PaymentSheet.isOver(typed: 1150, cap: 1150, voided: false))
        #expect(!PaymentSheet.isOver(typed: 1150.0004, cap: 1150, voided: false))
        #expect(PaymentSheet.isOver(typed: 1150.001, cap: 1150, voided: false))
        #expect(PaymentSheet.isOver(typed: 12.346, cap: 12.345, voided: false), "a dinar's fils count")
        #expect(!PaymentSheet.isOver(typed: 5000, cap: nil, voided: false), "no cap known: nothing said")
        #expect(!PaymentSheet.isOver(typed: 5000, cap: 1150, voided: true))
    }

    @Test("the flag stays off until the screens ship, and every portal call passes the book and the flag")
    func wiring() throws {
        #expect(Shop.overpaidWrites == false, "turned on in its own last commit, after review")
        let dir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/KhaytApp")
        let code = try String(contentsOf: dir.appending(path: "PortalOwner.swift"), encoding: .utf8)
        #expect(code.components(separatedBy: "overpaidWrites: Self.overpaidWrites").count == 3,
                "both portalRecordPayment calls carry the flag")
        #expect(code.contains("portalUndoPayment(order: order, key: key, settings: Self.settings(root),\n")
                && code.contains("orders: Self.rows(root, \"printLog\"),\n")
                && code.contains("clients: Self.rows(root, \"clients\"))"), "the undo has the book and the customers")
        let sheet = try String(contentsOf: dir.appending(path: "PaymentSheet.swift"), encoding: .utf8)
        // `blocked` is over the cap, below the kept money, or a take-back not yet confirmed (#3097, #3187);
        // the keep button alone saves over the cap, and only when it is.
        #expect(sheet.contains("guard !blocked else { return }"), "nothing is saved over the cap")
        #expect(sheet.contains("if keep { guard over else { return } }"), "the keep button only over the cap")
        #expect(sheet.contains("|| blocked)"), "Save is off over the cap")
    }
}
