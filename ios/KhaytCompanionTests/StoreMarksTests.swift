import XCTest
import KhaytCore
@testable import KhaytCompanion

/// A store order's customer is never asked for money the store may already
/// have. Which answer is the shared rule's (its own vectors hold it); here,
/// that the phone asks the rule at every door and says it in words.
@MainActor
final class StoreMarksTests: XCTestCase {
    private var dir: URL!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "store-marks-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        L10n.setLanguage(.en)
    }

    override func tearDownWithError() throws {
        L10n.setLanguage(.system)
        try? FileManager.default.removeItem(at: dir)
    }

    private func job(_ marks: [String: JSONValue], status: String = "pending") -> [String: JSONValue] {
        ["id": .string("J-1"), "project": .string("Lantern"), "status": .string(status), "price": .number(100),
         "paidAmount": .number(0), "paymentStatus": .string("unpaid"), "currency": .string("SAR"),
         "clientId": .string("C-1"), "date": .string("2026-12-20")].merging(marks) { $1 }
    }

    private func api(_ order: [String: JSONValue]) throws -> KhaytAPIClient {
        let book = CompanionBook(directory: dir)
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]), "printLog": .array([.object(order)]),
            "clients": .array([.object(["id": .string("C-1"), "name": .string("Sara"), "phone": .string("+966500000000")])]),
        ], scope: nil)
        return KhaytAPIClient(settings: ConnectionSettings(), book: book)
    }

    func testAPaidOrderWithNoAmountAsksForNothing() async throws {
        let api = try api(job(["storePaidUnknown": .bool(true)]))
        let said = try XCTUnwrap(api.storeSaid(orderId: "J-1"))
        XCTAssertEqual(said.words, "Paid at the store, amount unknown")
        XCTAssertFalse(said.mayRemind)
        XCTAssertNotNil(said.hint)
        for act in [StorePaymentAnswer.Act.reminder, .webhook, .followUp] {
            let gate = await api.storeGate(orderId: "J-1", act: act)
            XCTAssertEqual(gate, .refuse(L10n.tr("store.paid_hint")), "\(act)")
        }
        let invoice = await api.storeGate(orderId: "J-1", act: .invoice)
        XCTAssertEqual(invoice, .refuse("Record what was paid at the store first, then share the invoice."))
    }

    private func row(_ api: KhaytAPIClient) throws -> [String: JSONValue] {
        try XCTUnwrap(ImportHold.row(try XCTUnwrap(api.book).read(), "printLog/J-1"))
    }

    /// Figma 613:3. The mark goes and nothing else: an ordinary unpaid job.
    func testItWasntPaidLeavesAnOrdinaryUnpaidJob() async throws {
        for marks in [["storePaidUnknown": JSONValue.bool(true), "storePaidAt": .string("2026-12-20")],
                      ["storePaidUnknown": .bool(true), "storePaidReserved": .bool(true)]] {
            let api = try api(job(marks))
            XCTAssertEqual(api.storeSaid(orderId: "J-1")?.waits, true)
            try await api.storeNotPaid(orderId: "J-1")
            XCTAssertNil(api.storeSaid(orderId: "J-1"))
            let gate = await api.storeGate(orderId: "J-1", act: .reminder)
            XCTAssertEqual(gate, .allow)
            let after = try row(api)
            for key in ["storePaidUnknown", "storePaidReserved", "storePaidAt"] { XCTAssertNil(after[key], key) }
            for (key, value) in job([:]) { XCTAssertEqual(after[key], value, key) }
        }
    }

    /// A published job's page asks for the balance again: a computer is told to
    /// publish it. One with no page is not marked, nor one where nothing changed.
    func testItWasntPaidOwesThePublishedPage() async throws {
        let page: [String: JSONValue] = ["cloudPublished": .bool(true), "trackingToken": .string("tok1"), "portalRepublishTries": .number(2)]
        let published = try api(job(["storePaidUnknown": .bool(true)]).merging(page) { $1 })
        try await published.storeNotPaid(orderId: "J-1")
        XCTAssertEqual(try row(published)["portalRepublishOwed"], .bool(true))
        XCTAssertEqual(try row(published)["portalRepublishTries"], .number(2), "the computer's own field")

        let answered = try api(job(page))
        try await answered.storeNotPaid(orderId: "J-1")
        XCTAssertNil(try row(answered)["portalRepublishOwed"])

        let unpublished = try api(job(["storePaidUnknown": .bool(true), "trackingToken": .string("tok1")]))
        try await unpublished.storeNotPaid(orderId: "J-1")
        XCTAssertNil(try row(unpublished)["portalRepublishOwed"])
    }

    /// A payment recorded since, or an answer given on a computer, stands: the
    /// tap writes nothing, not even a new revision, and is no error.
    func testItWasntPaidWritesNothingOnAJobThatChanged() async throws {
        let paid = try api(job(["storePaidUnknown": .bool(true)]).merging(["paidAmount": .number(40), "paymentStatus": .string("partial")]) { $1 })
        let before = try row(paid)
        try await paid.storeNotPaid(orderId: "J-1")
        XCTAssertEqual(try row(paid), before)

        let answered = try api(job([:]))
        let same = try row(answered)
        try await answered.storeNotPaid(orderId: "J-1")
        XCTAssertEqual(try row(answered), same)
    }

    /// Nobody knows yet what a paid or reserved order owes: it is never late,
    /// until the shop says it wasn't paid.
    func testAnOrderPaidAtTheStoreIsNeverOverdue() async throws {
        let old: [String: JSONValue] = ["date": .string("2026-01-01"), "dueDate": .string("2026-01-02"), "status": .string("completed")]
        for marks in [["storePaidUnknown": JSONValue.bool(true)],
                      ["storePaidUnknown": .bool(true), "storePaidReserved": .bool(true)]] {
            let api = try api(job(marks).merging(old) { $1 })
            let state = await api.paymentState(orderId: "J-1")
            XCTAssertEqual(state?.pastPaymentDate, false)
            XCTAssertNil(state?.daysPastPayment)
            let line = try XCTUnwrap(await api.fetchOwing()?.first)
            XCTAssertFalse(line.overdue, "Today's count")
            XCTAssertNotNil(line.store, "still in Owed, with its words")
            try await api.storeNotPaid(orderId: "J-1")
            let now = await api.paymentState(orderId: "J-1")
            XCTAssertEqual(now?.pastPaymentDate, true)
            let owing = await api.fetchOwing()
            XCTAssertEqual(owing?.first?.overdue, true)
        }
    }

    func testAReservedOrderIsNotRemindedButItsInvoiceAsks() async throws {
        let api = try api(job(["storePaidUnknown": .bool(true), "storePaidReserved": .bool(true)]))
        XCTAssertEqual(api.storeSaid(orderId: "J-1")?.words, "Reserved at the store, not collected yet")
        XCTAssertEqual(api.storeSaid(orderId: "J-1")?.mayRemind, false)
        guard case .ask(let text) = await api.storeGate(orderId: "J-1", act: .invoice) else { return XCTFail("asks") }
        XCTAssertTrue(text.contains("100"), text)
    }

    func testARefundedOrderAsksWithTheAmountAndHasNoQuoteToFollowUp() async throws {
        let api = try api(job(["storePaymentState": .string("refunded")], status: "quote"))
        XCTAssertEqual(api.storeSaid(orderId: "J-1")?.mayRemind, true)
        let gate = await api.storeGate(orderId: "J-1", act: .reminder, amount: "SAR 100")
        XCTAssertEqual(gate, .ask(L10n.format("store.ask_refunded", "SAR 100")))
        do {
            _ = try await api.followUpQuote(orderId: "J-1")
            XCTFail("no quote is waiting")
        } catch { XCTAssertEqual(ErrorWords.say(error), L10n.tr("store.follow_up_gone")) }
    }

    func testAMessageAsksOnlyWhenItNamesThePrice() async throws {
        let api = try api(job(["storePaymentState": .string("partly_paid")]))
        let price = try XCTUnwrap(api.values("J-1")?["price"])
        let silent = await api.storeGate(orderId: "J-1", message: "Your lantern is ready.")
        XCTAssertEqual(silent, .allow)
        guard case .ask = await api.storeGate(orderId: "J-1", message: "Ready. Total \(price) SAR") else { return XCTFail("asks") }
    }

    /// Paid or reserved at the store: the text is refused for its price, and
    /// the sheet says that it can go without it. Elsewhere the hints stay.
    func testARefusedMessageSaysItCanGoWithoutThePrice() async throws {
        let paid: [String: JSONValue] = ["storePaidUnknown": .bool(true)]
        for (marks, key) in [(paid, "store.message_price"),
                             (paid.merging(["storePaidReserved": .bool(true)]) { $1 }, "store.message_price_reserved")] {
            let api = try api(job(marks))
            let price = try XCTUnwrap(api.values("J-1")?["price"])
            let refused = await api.storeGate(orderId: "J-1", message: "Ready. Total \(price) SAR")
            XCTAssertEqual(refused, .refuse(L10n.tr(key)))
            XCTAssertNotEqual(L10n.tr(key), key, "a sentence, not its key")
            let without = await api.storeGate(orderId: "J-1", message: "Your lantern is ready.")
            XCTAssertEqual(without, .allow)
            let reminder = await api.storeGate(orderId: "J-1", act: .reminder)
            XCTAssertNotEqual(reminder, refused)
        }
    }

    /// "Your order is ready" with another figure in it is not refused.
    func testThePriceIsFoundOnlyAsAFigureOfItsOwn() {
        for text in ["Total 5.00 SAR", "5.00", "(5.00)", "Pay 5.00.", "115.00 before, now 5.00", "المبلغ 5.00 ريال"] {
            XCTAssertTrue(KhaytAPIClient.names(text, figure: "5.00"), text)
        }
        for text in ["115.00", "1,005.00", "1.5.00", "0,5.00", "5.005", "5", "Your order is ready", ""] {
            XCTAssertFalse(KhaytAPIClient.names(text, figure: "5.00"), text)
        }
        XCTAssertFalse(KhaytAPIClient.names("Ready", figure: ""))
    }

    func testARecordedPaymentOrAnOrdinaryJobIsLeftAlone() async throws {
        for order in [job([:]), job(["storePaymentState": .string("partly_paid"), "paidAmount": .number(40)])] {
            let api = try api(order)
            XCTAssertNil(api.storeSaid(orderId: "J-1"))
            let gate = await api.storeGate(orderId: "J-1", act: .invoice)
            XCTAssertEqual(gate, .allow)
        }
    }

    /// The phone's edits keep marks it does not write.
    func testEditingTheJobKeepsTheMarks() throws {
        let marks: [String: JSONValue] = ["storePaidUnknown": .bool(true), "storePaidReserved": .bool(true),
                                          "storePaidFrom": .string("lines"), "storePaymentState": .string("refunded")]
        _ = try api(job(marks))
        let book = CompanionBook(directory: dir)
        try book.updateRecord(BookEdit(.test, "J-1"), collection: "printLog", id: "J-1") { $0["notes"] = .string("blue") }
        let row = try XCTUnwrap(ImportHold.row(try book.read(), "printLog/J-1"))
        for (key, value) in marks { XCTAssertEqual(row[key], value, key) }
        XCTAssertEqual(row["notes"], .string("blue"))
    }

    /// Every sentence the rule can name is in every language, with its amount.
    func testEverySentenceIsInEveryLanguage() throws {
        let states: [[String: JSONValue]] = [["storePaidUnknown": .bool(true)],
                                             ["storePaidUnknown": .bool(true), "storePaidReserved": .bool(true)],
                                             ["paidAmount": .number(100), "paymentStatus": .string("paid")]]
            + ["partly_paid", "partly_refunded", "refunded", "cancelled", "unknown"].map { ["storePaymentState": .string($0)] }
        for lang in ["en", "ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let path = try XCTUnwrap(Bundle.main.path(forResource: lang, ofType: "lproj"))
            let words = try XCTUnwrap(Bundle(path: path))
            for state in states {
                for act in StorePaymentAnswer.Act.allCases {
                    let a = StorePaymentAnswer.of(.object(job(state)), act: act)
                    guard !a.key.isEmpty else { continue }
                    let text = words.localizedString(forKey: a.key, value: "MISSING", table: nil)
                    XCTAssertNotEqual(text, "MISSING", "\(lang) \(a.key)")
                    XCTAssertEqual(text.contains("%@"), a.answer == .ask, "\(lang) \(a.key)")
                }
            }
            XCTAssertNotEqual(words.localizedString(forKey: "store.ask_go", value: "MISSING", table: nil), "MISSING", lang)
        }
    }
}
