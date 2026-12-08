import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Recording a payment on the phone runs the shop's own rule
/// (`KhaytOrderPayment.recordPayment`) — never arithmetic of its own.
final class RecordPaymentTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var reader: BookReader!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "pay-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        reader = BookReader(book: book)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func open(settings: [String: JSONValue] = [:], paid: Double = 0, extra: [String: JSONValue] = [:]) throws {
        var order: [String: JSONValue] = ["id": .string("O-1"), "status": .string("completed"), "price": .number(100),
                                          "paidAmount": .number(paid), "paymentStatus": .string("unpaid"),
                                          "clientId": .string("C-1"), "rev": .number(2)]
        for (k, v) in extra { order[k] = v }
        try book.replace(with: ["settings": .object(settings), "printLog": .array([.object(order)]),
                                "clients": .array([.object(["id": .string("C-1"), "name": .string("Maya")])])],
                         scope: nil)
    }

    private func order() throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let o)? = rows.first else { return [:] }
        return o
    }

    private func record(_ total: Double, method: String = "cash") async throws {
        try await BookWriter(book: book).recordPayment(orderId: "O-1", totalPaid: total, method: method,
                                                       engine: try await reader.sharedEngine())
    }

    func testPaidInFullIsTheRulesAnswerAndTravels() async throws {
        try open()
        try await record(100, method: "mada")
        let o = try order()
        XCTAssertEqual(o["paidAmount"], .number(100))
        XCTAssertEqual(o["paymentStatus"], .string("paid"))
        XCTAssertEqual(o["paymentMethod"], .string("mada"))
        XCTAssertEqual(o["paidGross"], .bool(true), "stamped as judged against the gross, as the rule does")
        XCTAssertEqual(o["rev"], .number(3), "stamped, so it reaches the Mac")
        let pending = try await reader.pendingChanges()
        XCTAssertEqual(try XCTUnwrap(pending).count, 1)
    }

    func testTheFigureIsTheTotalNotAnInstalment() async throws {
        try open(paid: 30)
        try await record(60)
        XCTAssertEqual(try order()["paidAmount"], .number(60), "the rule sets the total; it does not add")
        XCTAssertEqual(try order()["paymentStatus"], .string("partial"))
    }

    /// Typed above the bill on the sheet: REFUSED with what is owed, never
    /// clamped to the bill and saved (#3055, as the Mac's sheet; #3138).
    func testAnOverpaymentIsRefusedNotCapped() async throws {
        try open()
        do {
            try await record(150)
            XCTFail("150 on a 100 job was saved")
        } catch BookWriter.Refusal.paymentRefused(let code, let words) {
            XCTAssertEqual(code, "over_owed")
            XCTAssertTrue(words.contains("100.00"), words)
            XCTAssertFalse(words.contains("owed back"), "the phone cannot keep money as owed back: \(words)")
        }
        XCTAssertEqual(try order()["paidAmount"], .number(0), "nothing written")
    }

    private static func onTop(_ percent: Double) -> JSONValue {
        .object(["mode": .string("exclusive"),
                 "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"),
                                           "percent": .number(percent), "compound": .bool(false)])])])
    }

    /// The sheet's state for O-1, as `KhaytAPIClient.paymentState` builds it.
    private func sheetState(_ settings: [String: JSONValue]) async throws -> BookWriter.PaymentState {
        let engine = try await reader.sharedEngine()
        let o = try order()
        guard case .array(let rows)? = try book.read()["printLog"] else { throw CancellationError() }
        let due = try await engine.cashDue(order: .object(o), settings: settings, orders: rows)
        return try XCTUnwrap(BookWriter.paymentState(order: o, gross: due.gross, cash: due.cash, cap: due.cap,
                                                     places: BookWriter.moneyPlaces(order: o, settings: settings)))
    }

    /// "Paid in full" is ONE TAP in every currency (#3142 review, Fable): the
    /// box opens on exactly what is owed (never rounded above the cap), Save
    /// records it, and the job reads paid on the phone as lib says it is.
    /// A dinar's fils, a yen's tax decimals, a riyal figure with thousandths.
    func testPaidInFullIsOneTapInEveryCurrency() async throws {
        let cases: [(String, Double, Double?, Double, String)] = [
            ("KWD", 10.345, nil, 0, "10.345"), ("KWD", 10.335, nil, 0, "10.335"), ("KWD", 10.345, nil, 5, "10.345"),
            ("KWD", 10.342, nil, 0, "10.342"),
            ("JPY", 184, 15, 0, "211.6"), ("JPY", 1234, 10, 0, "1357.4"), ("JPY", 1500.5, nil, 0, "1500.5"),
            ("JPY", 1000, nil, 0, "1000"),
            ("SAR", 149.935, nil, 0, "149.935"), ("SAR", 100, nil, 40, "100.00"), ("SAR", 100, 15, 0, "115.00"),
        ]
        for (cur, price, tax, paid, box) in cases {
            let what = "\(cur) \(price) tax \(String(describing: tax)) paid \(paid)"
            var settings: [String: JSONValue] = ["currency": .string(cur)]
            if let tax { settings["tax"] = Self.onTop(tax) }
            try open(settings: settings, paid: paid, extra: ["price": .number(price), "currency": .string(cur)])
            let state = try await sheetState(settings)
            XCTAssertEqual(state.typed(state.paidInFull), box, what)
            let typed = try XCTUnwrap(SpoolDraft.price(state.typed(state.paidInFull)), what)
            XCTAssertLessThanOrEqual(typed, try XCTUnwrap(state.cap, what) + 1e-9, "\(what): never above the cap")
            try await record(typed)
            XCTAssertEqual(try order()["paymentStatus"], .string("paid"), what)
            let after = try await sheetState(settings)
            XCTAssertEqual(after.status, "paid", "\(what): the phone reads what lib says")
            XCTAssertEqual(after.owed, 0, what)
        }
    }

    /// Typed above a yen cap of 211.6: the refusal names 211.6, the figure
    /// Save takes, never 212.
    func testAYenRefusalNamesTheExactCap() async throws {
        let settings: [String: JSONValue] = ["currency": .string("JPY"), "tax": Self.onTop(15)]
        try open(settings: settings, extra: ["price": .number(184), "currency": .string("JPY")])
        do {
            try await record(212)
            XCTFail("212 over a 211.6 cap was saved")
        } catch BookWriter.Refusal.paymentRefused(let code, let words) {
            XCTAssertEqual(code, "over_owed")
            XCTAssertTrue(words.contains("211.6"), words)
            XCTAssertFalse(words.contains("212"), words)
        }
    }

    /// Short of the cap by a fils or a sen is partial on the phone, as in lib.
    func testShortOfTheCapIsPartial() async throws {
        // At least half a unit short (#3145): two fils, and a whole yen.
        for (cur, price, typed) in [("KWD", 10.342, 10.34), ("JPY", 1357.4, 1356.0)] {
            try open(settings: ["currency": .string(cur)], extra: ["price": .number(price), "currency": .string(cur)])
            try await record(typed)
            XCTAssertEqual(try order()["paymentStatus"], .string("partial"), cur)
            let state = try await sheetState(["currency": .string(cur)])
            XCTAssertEqual(state.status, "partial", cur)
            XCTAssertEqual(state.owed, price - typed, accuracy: 0.0005, cur)
        }
    }

    /// Less than half a yen short is paid (#3145): owed reads 0, and the
    /// job is paid in the book too.
    func testUnderHalfAUnitShortIsPaid() async throws {
        try open(settings: ["currency": .string("JPY")], extra: ["price": .number(1357.4), "currency": .string("JPY")])
        try await record(1357.0)
        XCTAssertEqual(try order()["paymentStatus"], .string("paid"))
        let state = try await sheetState(["currency": .string("JPY")])
        XCTAssertEqual(state.status, "paid")
        XCTAssertEqual(state.owed, 0)
    }

    /// For two-digit currencies too, the box never says more than the cap:
    /// a 10.005 credit note leaves 89.995, written as it is.
    func testTheBoxNeverOpensAboveTheCap() {
        for (cap, places) in [(89.995, 2), (149.935, 2), (211.6, 0), (10.345, 3), (100.0, 2), (0.0, 2)] {
            let s = BookWriter.PaymentState(billed: cap, cashDue: (cap * 100).rounded() / 100, paid: 0, places: places, cap: cap)
            let box = s.typed(s.paidInFull)
            XCTAssertLessThanOrEqual(Double(box) ?? .infinity, cap + 1e-9, "\(cap) → \(box)")
            XCTAssertEqual(Double(box) ?? -1, cap, accuracy: 1e-9, "\(cap) → \(box): exactly the cap")
        }
        let sar = BookWriter.PaymentState(billed: 100, cashDue: 100, paid: 40)
        XCTAssertEqual(sar.typed(sar.paidInFull), "100.00")
        XCTAssertEqual(sar.owed, 60)
    }

    /// A shop that adds 15% on top bills 115 for a 100 job: 100 is a part payment.
    func testTaxOnTopIsBilledAndJudgedGross() async throws {
        let tax: [String: JSONValue] = ["tax": .object(["mode": .string("exclusive"),
                                                        "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"),
                                                                                  "percent": .number(15), "compound": .bool(false)])])])]
        try open(settings: tax)
        let engine = try await reader.sharedEngine()
        let due = try await engine.cashDue(order: .object(try order()), settings: tax)
        XCTAssertEqual(due.gross, 115)
        XCTAssertEqual(BookWriter.paymentState(order: try order(), gross: due.gross, cash: due.cash)?.owed, 115)
        try await record(100)
        XCTAssertEqual(try order()["paymentStatus"], .string("partial"))
        try await record(115)
        XCTAssertEqual(try order()["paymentStatus"], .string("paid"))
    }

    /// The phone sends no webhook and no email, and neither does the Mac's fold
    /// of its change — so a payment that would owe one is refused, not silently
    /// recorded.
    func testAPaymentThatWouldSendAWebhookIsRefusedAndNothingIsWritten() async throws {
        try open(settings: ["webhooks": .object(["enabled": .bool(true)])])
        do {
            try await record(100)
            XCTFail("recorded a payment whose webhook nobody will send")
        } catch let refusal as BookWriter.Refusal {
            XCTAssertEqual(refusal, .paymentWouldReach(["webhooks"]))
        }
        XCTAssertEqual(try order()["paidAmount"], .number(0))
        XCTAssertEqual(try order()["rev"], .number(2))
    }

    func testAVoidedOrFreeJobHasNoPaymentCard() async throws {
        XCTAssertNil(BookWriter.paymentState(order: ["voidedAt": .string("2026-10-01")], gross: 100, cash: 100))
        XCTAssertNil(BookWriter.paymentState(order: [:], gross: 0, cash: 0))
        let state = try XCTUnwrap(BookWriter.paymentState(order: ["paidAmount": .number(40)], gross: 100, cash: 100))
        XCTAssertEqual(state.status, "partial"); XCTAssertEqual(state.owed, 60)
    }
}
