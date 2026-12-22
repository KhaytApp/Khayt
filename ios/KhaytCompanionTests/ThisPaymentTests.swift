import XCTest
import KhaytCore
@testable import KhaytCompanion

/// "This payment" (Turki, Dec 13, every app; Figma iPhone 431:3): the owner's
/// Record payment box takes the money in hand today. The phone adds it to what
/// the book holds at Save and sends the total through the same rule
/// (`KhaytOrderPayment.recordPayment`, the figure rule), never arithmetic that
/// writes the book itself.
final class ThisPaymentTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var reader: BookReader!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "thispay-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        reader = BookReader(book: book)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func open(price: Double = 1000, paid: Double = 0, currency: String? = nil,
                      settings: [String: JSONValue] = [:], extra: [String: JSONValue] = [:]) throws {
        var order: [String: JSONValue] = ["id": .string("O-1"), "status": .string("completed"), "price": .number(price),
                                          "paidAmount": .number(paid), "paymentStatus": .string(paid > 0 ? "partial" : "unpaid"),
                                          "clientId": .string("C-1"), "rev": .number(2)]
        if let currency { order["currency"] = .string(currency) }
        for (k, v) in extra { order[k] = v }
        try book.replace(with: ["settings": .object(settings), "printLog": .array([.object(order)]),
                                "clients": .array([.object(["id": .string("C-1"), "name": .string("Maya")])])],
                         scope: nil)
    }

    private func order() throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let o)? = rows.first else { return [:] }
        return o
    }

    private func change(_ edit: (inout [String: JSONValue]) -> Void) throws {
        try book.updateRecord(.test, collection: "printLog", id: "O-1") { edit(&$0) }
    }

    /// The sheet's state, as `KhaytAPIClient.paymentState` reads it.
    private func state() async throws -> BookWriter.PaymentState {
        let store = try book.read()
        guard case .array(let rows)? = store["printLog"], case .object(let o)? = rows.first else { throw CocoaError(.fileReadCorruptFile) }
        var settings: [String: JSONValue] = [:]
        if case .object(let st)? = store["settings"] { settings = st }
        let due = try await reader.sharedEngine().cashDue(order: .object(o), settings: settings, orders: rows, clients: [])
        return try XCTUnwrap(BookWriter.paymentState(order: o, gross: due.gross, cash: due.cash, cap: due.cap,
                                                     places: BookWriter.moneyPlaces(order: o, settings: settings),
                                                     status: due.status, aboveBill: due.aboveBill, owedBack: due.owedBack))
    }

    @discardableResult
    private func pay(_ d: Double, shown: BookWriter.PaymentState? = nil) async throws -> BookWriter.PaymentOutcome {
        let s: BookWriter.PaymentState
        if let shown { s = shown } else { s = try await state() }
        return try await BookWriter(book: book).recordThisPayment(orderId: "O-1", thisPayment: d, shown: s, method: "cash",
                                                                  engine: try await reader.sharedEngine(),
                                                                  sheetKey: "manual:test", answer: nil)
    }

    private func paid() throws -> JSONValue? { try order()["paidAmount"] }

    func testThreeHundredThenTwoHundredIsFiveHundred() async throws {
        try open()
        try await pay(300)
        XCTAssertEqual(try paid(), .number(300))
        try await pay(200)
        XCTAssertEqual(try paid(), .number(500), "this payment is added, never the new total")
        XCTAssertEqual(try order()["paymentStatus"], .string("partial"))
        let s = try await state()
        XCTAssertEqual(s.paidSoFar, 500)
        XCTAssertEqual(s.owed, 500)
    }

    func testPaidInFullIsTheBill() async throws {
        try open(paid: 300)
        let s = try await state()
        XCTAssertEqual(s.owed, 700, "Paid in full fills what is owed now (manualCap owedNow)")
        try await pay(s.owed)
        XCTAssertEqual(try paid(), .number(1000))
        XCTAssertEqual(try order()["paymentStatus"], .string("paid"))
    }

    /// Added on lib's owedNow grid, not at whole yen: a yen job owing 111.6
    /// after 100 paid is paid in full at exactly 211.6, which the rule takes.
    func testPaidInFullOnAFractionalYenBillIsExactlyTheBill() async throws {
        try open(price: 211.6, paid: 100, currency: "JPY")
        let s = try await state()
        XCTAssertEqual(s.places, 0)
        XCTAssertEqual(s.owed, 111.6, accuracy: 1e-9)
        XCTAssertEqual(s.total(thisPayment: s.owed), 211.6, "211.6, not 212")
        XCTAssertEqual(s.owedAfter(s.owed), 0)
        try await pay(s.owed, shown: s)
        XCTAssertEqual(try paid(), .number(211.6))
        XCTAssertEqual(try order()["paymentStatus"], .string("paid"))
    }

    /// "Correct the total paid": the old box, the total, so a total can still
    /// be lowered.
    func testTheCorrectionLowersTheTotal() async throws {
        try open(paid: 500)
        try await BookWriter(book: book).recordPayment(orderId: "O-1", totalPaid: 200, method: "cash",
                                                       engine: try await reader.sharedEngine())
        XCTAssertEqual(try paid(), .number(200))
    }

    /// Fils: 7.245 + 3.1 = 10.345 exactly (no float drift), and paid in full.
    func testFilsDigits() async throws {
        try open(price: 10.345, paid: 7.245, currency: "KWD")
        let s = try await state()
        XCTAssertEqual(s.places, 3)
        XCTAssertEqual(s.total(thisPayment: 3.1), 10.345)
        try await pay(3.1, shown: s)
        XCTAssertEqual(try paid(), .number(10.345))
        XCTAssertEqual(try order()["paymentStatus"], .string("paid"))
    }

    private static let yenTenOnTop: [String: JSONValue] = [
        "currency": .string("JPY"),
        "tax": .object(["mode": .string("exclusive"),
                        "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"),
                                                  "percent": .number(10), "compound": .bool(false)])])]),
    ]

    /// #3289 Fable 1: Paid in full is never refused. JPY, 10% on top, 1005
    /// unpaid owes 1105.5; compared on the owedNow grid, never at whole yen.
    func testPaidInFullWithTaxOnTopInYenIsNeverRefused() async throws {
        try open(price: 1005, settings: Self.yenTenOnTop)
        let s = try await state()
        XCTAssertEqual(s.owed, 1105.5, accuracy: 1e-9)
        XCTAssertTrue(s.isPayment(s.owed))
        XCTAssertEqual(s.owedAfter(s.owed), 0, "never Above the bill")
        try await pay(s.owed, shown: s)
        XCTAssertEqual(try paid(), .number(1105.5))
        XCTAssertEqual(try order()["paymentStatus"], .string("paid"))
    }

    /// The same with 500 paid of 1015 + 10%: 616.5 owed, saved in full.
    func testPaidInFullWithTaxOnTopInYenAfterAPart() async throws {
        try open(price: 1015, paid: 500, settings: Self.yenTenOnTop)
        let s = try await state()
        XCTAssertEqual(s.owed, 616.5, accuracy: 1e-9)
        try await pay(s.owed, shown: s)
        XCTAssertEqual(try paid(), .number(1116.5))
        XCTAssertEqual(try order()["paymentStatus"], .string("paid"))
    }

    /// #3289 Fable 2: the base added to stays on the grid, unrounded.
    func testTheBaseStaysUnrounded() async throws {
        try open(price: 1000, paid: 211.6, currency: "JPY")
        try await pay(50)
        XCTAssertEqual(try paid(), .number(261.6), "JPY 211.6 + 50")
        try open(price: 1000, paid: 133.335)
        try await pay(50)
        XCTAssertEqual(try paid(), .number(183.335), "SAR 133.335 + 50")
    }

    /// Yen: whole yen add as whole yen.
    func testYenDigits() async throws {
        try open(price: 1000, paid: 300, currency: "JPY")
        let yen = try await state()
        XCTAssertEqual(yen.places, 0)
        try await pay(200, shown: yen)
        XCTAssertEqual(try paid(), .number(500))
    }

    /// The phone's door is lib's FIGURE rule (no keep-excess until item 80 B
    /// phase 2): a job keeping money owed back records paid + d, never
    /// opening + d, which would move the kept money into paid.
    func testAJobKeepingMoneyRecordsPaidPlusThisPayment() async throws {
        try open(paid: 300, extra: ["overpaid": .object(["receipts": .array([
            .object(["key": .string("manual:earlier:350"), "amount": .number(50), "at": .string("2026-12-01")]),
        ])])])
        let s = try await state()
        XCTAssertEqual(s.held, 50, "the job keeps 50 owed back")
        XCTAssertEqual(s.paidSoFar, 350, "Paid so far: paid and the kept money still held")
        try await pay(200, shown: s)
        XCTAssertEqual(try paid(), .number(500), "paid + this payment, not opening + this payment (550)")
    }

    /// The job moved while the sheet was open (a pull landed, another write):
    /// nothing is written, `changed`, and the sheet reads again.
    func testAStaleSheetIsRefusedAsChanged() async throws {
        try open(paid: 300)
        let shown = try await state()
        try change { $0["paidAmount"] = .number(400) }   // another device's 100, pulled in
        do {
            try await pay(200, shown: shown)
            XCTFail("a payment worked out from the old copy was saved")
        } catch BookWriter.Refusal.paymentRefused(let code, _) {
            XCTAssertEqual(code, "changed")
        }
        XCTAssertEqual(try paid(), .number(400), "the other device's payment stands")
        try await pay(200)   // read again: Paid so far 400
        XCTAssertEqual(try paid(), .number(600))
    }

    /// The price moved under the sheet: what is owed is another figure now.
    func testAPriceMovedUnderTheSheetIsRefusedAsChanged() async throws {
        try open(paid: 300)
        let shown = try await state()
        try change { $0["price"] = .number(800) }
        do {
            try await pay(200, shown: shown)
            XCTFail("saved against an old price")
        } catch BookWriter.Refusal.paymentRefused(let code, _) {
            XCTAssertEqual(code, "changed")
        }
        XCTAssertEqual(try paid(), .number(300))
    }

    /// The write-time guard: a record that moved after the rule read it (any
    /// field, rev and updatedAt aside: a payment, a credit note, a void) is
    /// not written over; a record gone is said as gone.
    func testTheWriteIsOnlyOverTheCopyTheRuleRead() throws {
        try open(paid: 300)
        let before = try order()
        var after = before
        after["paidAmount"] = .number(500)
        try change { $0["creditNotes"] = .array([.object(["id": .string("CN-1"), "amount": .number(50)])]) }
        XCTAssertEqual(try BookWriter.writeChanges(from: before, to: after, orderId: "O-1", book: book, as: .test, onlyIfUnchanged: true), .moved)
        XCTAssertEqual(try paid(), .number(300))
        // Unmoved, it writes; the rev alone moving is not a move.
        let now = try order()
        var next = now
        next["paidAmount"] = .number(600)
        XCTAssertEqual(try BookWriter.writeChanges(from: now, to: next, orderId: "O-1", book: book, as: .test, onlyIfUnchanged: true), .written)
        XCTAssertEqual(try paid(), .number(600))
        XCTAssertEqual(try BookWriter.writeChanges(from: now, to: next, orderId: "NOPE", book: book, as: .test, onlyIfUnchanged: true), .gone)
    }

    /// Release review, Dec 18 (MED): refund, the above-bill answer and the
    /// payment plan wrote over a payment pulled in while the rule ran. Their
    /// door refuses a moved record as `changed`, and a gone one as gone.
    func testTheOtherMoneyWritersRefuseAMovedRecord() throws {
        try open(paid: 300)
        let before = try order()
        var after = before
        after["paidAmount"] = .number(500)
        try change { $0["paidAmount"] = .number(350) }
        XCTAssertThrowsError(try BookWriter.writeOrRefuse(from: before, to: after, orderId: "O-1", book: book, as: .test)) {
            XCTAssertEqual($0 as? BookWriter.Refusal, .paymentRefused("changed", L10n.tr("above.changed")))
        }
        XCTAssertEqual(try paid(), .number(350), "the pulled payment stands")
        XCTAssertThrowsError(try BookWriter.writeOrRefuse(from: before, to: after, orderId: "NOPE", book: book, as: .test)) {
            XCTAssertEqual($0 as? BookWriter.Refusal, .noSuchOrder)
        }
    }

    /// Every money writer passes `onlyIfUnchanged` (or goes through
    /// `writeOrRefuse`/`writePlan`, which do): none writes a total worked out
    /// from a copy that moved.
    func testNoMoneyWriterSkipsTheUnchangedGuard() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        for file in ["KhaytCompanion/Services/BookWriter.swift", "KhaytCompanion/Services/PaymentPlan.swift"] {
            let text = try String(contentsOf: root.appending(path: file), encoding: .utf8)
            for (i, line) in text.components(separatedBy: "\n").enumerated()
            where line.contains("writeChanges(from:") && !line.contains("func writeChanges") {
                XCTAssertTrue(line.contains("onlyIfUnchanged: true"), "\(file):\(i + 1) writes without the guard")
            }
        }
    }

    /// #3293 Fable MED: a pull landing between the guard's read and the
    /// rule's is impossible now; the rule reads the guarded copy, and a book
    /// that moved after that copy is refused, never saved as 500.
    func testAPullBetweenTheReadsIsRefused() async throws {
        try open(paid: 300)
        let copy = try book.read()
        try change { $0["paidAmount"] = .number(400) }   // landed after the copy was read
        do {
            _ = try await BookWriter(book: book).recordPayment(orderId: "O-1", totalPaid: 500, method: "cash",
                                                               engine: try await reader.sharedEngine(),
                                                               sheetKey: "manual:test", answer: nil, store: copy)
            XCTFail("saved over a payment that landed in between")
        } catch BookWriter.Refusal.paymentRefused(let code, _) {
            XCTAssertEqual(code, "changed")
        }
        XCTAssertEqual(try paid(), .number(400))
    }

    /// A job deleted while saving is said as gone, never as saved.
    func testAJobGoneMidSaveIsNotSaved() async throws {
        try open(paid: 300)
        let copy = try book.read()
        try book.replace(with: ["settings": .object([:]), "printLog": .array([]), "clients": .array([])], scope: nil)
        do {
            _ = try await BookWriter(book: book).recordPayment(orderId: "O-1", totalPaid: 500, method: "cash",
                                                               engine: try await reader.sharedEngine(),
                                                               sheetKey: "manual:test", answer: nil, store: copy)
            XCTFail("said as saved")
        } catch BookWriter.Refusal.noSuchOrder {}
    }

    /// The money kept owed back moved under the sheet: refused as changed.
    func testHeldMoneyMovedUnderTheSheetIsRefused() async throws {
        try open(paid: 300, extra: ["overpaid": .object(["receipts": .array([
            .object(["key": .string("manual:earlier:350"), "amount": .number(50), "at": .string("2026-12-01")]),
        ])])])
        let shown = try await state()
        try change { $0["overpaid"] = .object(["receipts": .array([
            .object(["key": .string("manual:earlier:350"), "amount": .number(50), "at": .string("2026-12-01")]),
        ]), "refunds": .array([.object(["at": .string("2026-12-02"), "amount": .number(50), "method": .string("cash")])])]) }
        do {
            try await pay(200, shown: shown)
            XCTFail("saved against old held money")
        } catch BookWriter.Refusal.paymentRefused(let code, _) { XCTAssertEqual(code, "changed") }
        XCTAssertEqual(try paid(), .number(300))
    }

    /// A credit note pulled in under the sheet: what is due moved, refused.
    func testACreditNoteUnderTheSheetIsRefused() async throws {
        try open(paid: 300)
        let shown = try await state()
        try change { $0["creditNotes"] = .array([.object(["id": .string("CN-1"), "amount": .number(100), "at": .string("2026-12-09")])]) }
        do {
            try await pay(200, shown: shown)
            XCTFail("saved against an old bill")
        } catch BookWriter.Refusal.paymentRefused(let code, _) { XCTAssertEqual(code, "changed") }
        XCTAssertEqual(try paid(), .number(300))
    }

    /// A gift card's share is not owed in cash: Paid in full is the cash
    /// owed, and pays the job.
    func testAGiftCardJob() async throws {
        try open(paid: 300, extra: ["giftCardDiscount": .number(100)])
        let s = try await state()
        XCTAssertEqual(s.owed, 600, accuracy: 1e-9)
        try await pay(s.owed, shown: s)
        XCTAssertEqual(try paid(), .number(900))
        XCTAssertEqual(try order()["paymentStatus"], .string("paid"))
    }

    /// A payment plan's job: this payment ends exactly where the same total
    /// typed in the old box ends (the same rule, rows and all).
    func testAPlanJobEndsLikeTheTotal() async throws {
        let plan: [String: JSONValue] = ["instalmentBase": .number(0), "instalments": .array([
            .object(["id": .string("r1"), "amount": .number(500), "dueDate": .string("2026-12-01")]),
            .object(["id": .string("r2"), "amount": .number(500), "dueDate": .string("2027-01-01")]),
        ])]
        try open(paid: 0, extra: plan)
        try await pay(500)
        let viaThis = try order()
        try open(paid: 0, extra: plan)
        _ = try await BookWriter(book: book).recordPayment(orderId: "O-1", totalPaid: 500, method: "cash",
                                                           engine: try await reader.sharedEngine(),
                                                           sheetKey: "manual:test", answer: nil)
        let viaTotal = try order()
        for k in ["paidAmount", "paymentStatus", "instalments"] { XCTAssertEqual(viaThis[k], viaTotal[k], k) }
    }

    private func ask(_ shown: BookWriter.PaymentState) async throws -> BookWriter.PriceCutQuestion? {
        try await BookWriter(book: book).priceCutQuestion(orderId: "O-1", shown: shown, method: "cash",
                                                          engine: try await reader.sharedEngine(), sheetKey: "manual:test")
    }

    /// #3293 Fable re-check: the page read the job at price 1000, paid 1150;
    /// a pull made it 1300, paid 900. Opening the sheet reads the book again:
    /// the normal box, and nothing written, ever.
    func testAStalePageCopyOpensTheBoxAndWritesNothing() async throws {
        try open(price: 1000, paid: 1150)
        let page = try await state()
        XCTAssertTrue(RecordPaymentSheet.opensOnTheQuestion(page), "the page's copy says cut")
        try change { $0["price"] = .number(1300); $0["paidAmount"] = .number(900) }
        let before = try order()
        let fresh = try await state()
        XCTAssertFalse(RecordPaymentSheet.opensOnTheQuestion(fresh), "the book says owed 400: the box")
        let onFresh = try await ask(fresh), onPage = try await ask(page)
        XCTAssertNil(onFresh)
        XCTAssertNil(onPage, "asked on the stale copy: nothing")
        XCTAssertEqual(try order(), before, "opening never writes")
    }

    /// The milder case: price 1300, paid still 1150. No question, and paidAt
    /// and the method are not rewritten.
    func testAPriceRaisedAboveWhatWasPaidWritesNothing() async throws {
        try open(price: 1000, paid: 1150, extra: ["paidAt": .string("2026-11-01"), "paymentMethod": .string("mada")])
        try change { $0["price"] = .number(1300) }
        let before = try order()
        let fresh = try await state()
        XCTAssertFalse(RecordPaymentSheet.opensOnTheQuestion(fresh))
        let asked = try await ask(fresh)
        XCTAssertNil(asked)
        XCTAssertEqual(try order(), before)
    }

    /// A fresh cut: the question at once, with the book's figures, and
    /// nothing written until the shop answers; Keep then writes, guarded.
    func testAFreshCutAsksAndWritesOnlyOnTheAnswer() async throws {
        try open(price: 1000, paid: 1150)
        let before = try order()
        let fresh = try await state()
        XCTAssertTrue(RecordPaymentSheet.opensOnTheQuestion(fresh))
        let asked = try await ask(fresh)
        let q = try XCTUnwrap(asked)
        XCTAssertEqual(q.excess, 150, accuracy: 1e-9)
        XCTAssertEqual(q.paid, 1150, accuracy: 1e-9)
        XCTAssertEqual(try order(), before, "asking writes nothing")
        let outcome = try await BookWriter(book: book).recordThisPayment(
            orderId: "O-1", thisPayment: 0, shown: fresh, method: "cash", engine: try await reader.sharedEngine(),
            sheetKey: "manual:test", answer: KhaytEngine.PriceCutAnswer(choice: .keep, excess: q.excess))
        guard case .kept = outcome else { return XCTFail("not kept: \(outcome)") }
        XCTAssertNotEqual(try order(), before, "the answer writes")
    }

    /// The answer to a question whose job moved after it was asked: refused
    /// as changed, nothing written.
    func testAnAnswerAfterThePaidMovedIsRefused() async throws {
        try open(price: 1000, paid: 1150)
        let fresh = try await state()
        let asked = try await ask(fresh)
        let q = try XCTUnwrap(asked)
        try change { $0["paidAmount"] = .number(1200) }
        let before = try order()
        do {
            _ = try await BookWriter(book: book).recordThisPayment(
                orderId: "O-1", thisPayment: 0, shown: fresh, method: "cash", engine: try await reader.sharedEngine(),
                sheetKey: "manual:test", answer: KhaytEngine.PriceCutAnswer(choice: .keep, excess: q.excess))
            XCTFail("answered a moved job")
        } catch BookWriter.Refusal.paymentRefused(let code, _) { XCTAssertEqual(code, "changed") }
        XCTAssertEqual(try order(), before)
    }

    /// The box's text round trip: Paid in full writes owed as the box takes
    /// it, and reading it back is owed exactly, saveable; a unit above is not.
    func testTheBoxTextRoundTripAndSave() {
        for (places, cap, paid) in [(2, 1000.0, 300.0), (3, 10.345, 7.245), (0, 211.6, 100.0), (0, 1105.5, 0.0), (2, 133.335, 0.0)] {
            let s = BookWriter.PaymentState(billed: cap, cashDue: cap, paid: paid, places: places, cap: cap)
            let text = s.typed(s.owed)
            XCTAssertEqual(SpoolDraft.price(text) ?? -1, s.owed, accuracy: 1e-9, "\(places) \(cap): \(text)")
            XCTAssertTrue(RecordPaymentSheet.canSave(text, state: s, thisPayment: true, receivedNow: false), text)
            XCTAssertEqual(s.total(thisPayment: SpoolDraft.price(text)!), cap, accuracy: 1e-9)
            let over = s.typed(s.owed + 1)
            XCTAssertFalse(RecordPaymentSheet.canSave(over, state: s, thisPayment: true, receivedNow: false), over)
            XCTAssertTrue(RecordPaymentSheet.canSave(over, state: s, thisPayment: true, receivedNow: true), "a manager's: the Mac decides")
            XCTAssertTrue(RecordPaymentSheet.canSave(over, state: s, thisPayment: false, receivedNow: false), "the total: the rule decides")
        }
        let s = BookWriter.PaymentState(billed: 1000, cashDue: 1000, paid: 300, places: 2, cap: 1000)
        for empty in ["", "0", "-5", "abc"] {
            XCTAssertFalse(RecordPaymentSheet.canSave(empty, state: s, thisPayment: true, receivedNow: false), empty)
        }
    }

    /// Save is off on empty, 0 or below after rounding; above what is owed,
    /// the sheet says by how much.
    func testWhatSaveTakes() {
        let sar = BookWriter.PaymentState(billed: 1000, cashDue: 1000, paid: 300, places: 2, cap: 1000)
        XCTAssertFalse(sar.isPayment(nil))
        XCTAssertFalse(sar.isPayment(0))
        XCTAssertFalse(sar.isPayment(-5))
        XCTAssertFalse(sar.isPayment(0.0004), "under half a thousandth, lib's grid")
        XCTAssertTrue(sar.isPayment(0.001))
        XCTAssertEqual(sar.owedAfter(200), 500)
        XCTAssertEqual(sar.owedAfter(800), -100, "above the bill by 100")
        let yen = BookWriter.PaymentState(billed: 1000, cashDue: 1000, paid: 0, places: 0, cap: 1000)
        XCTAssertFalse(yen.isPayment(0.0004))
        XCTAssertTrue(yen.isPayment(0.5))
    }

    /// Every locale has the sheet's words (Dec 13 keys, Electron's names).
    func testEveryLocaleHasTheWords() throws {
        let res = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "KhaytCompanion/Resources")
        // C1 (Figma 454:3): Paid so far and Owed after this are the money
        // block's labels now, the figure beside them (`job.money.*`).
        let keys = ["pay.this_payment", "job.money.paid_so_far", "job.money.owed_after", "pay.above_bill_by", "pay.paid_in_full",
                    "pay.correct_total", "pay.total_paid_so_far", "pay.back_to_this_payment", "pay.over_owed_now"]
        for dir in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let table = try XCTUnwrap(NSDictionary(contentsOf: res.appending(path: "\(dir).lproj/Localizable.strings")), dir)
            for k in keys { XCTAssertNotNil(table[k], "\(dir): \(k)") }
            for k in ["pay.above_bill_by", "pay.over_owed_now"] {
                XCTAssertTrue((table[k] as? String)?.contains("%@") == true, "\(dir): \(k) takes the amount")
            }
        }
    }
}
