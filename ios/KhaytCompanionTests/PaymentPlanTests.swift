import XCTest
import KhaytCore
@testable import KhaytCompanion

/// Payment plans and the shop's payment link (iPhone parity phase 2, signed
/// frame 276:3): the Mac's records on the job (`instalments`,
/// `instalmentBase`, `paidAmount`), by the shared rules.
final class PaymentPlanTests: XCTestCase {
    private var dir: URL!
    private var book: CompanionBook!
    private var reader: BookReader!
    private static let sharedEngine = Result { try KhaytEngine() }
    private var engine: KhaytEngine!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appending(path: "plan-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        reader = BookReader(book: book)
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
                "printLog": .array([job("J-1", price: 180, paid: 90), job("P-1", price: 50, paid: 50), job("Z-1", price: 0, paid: 0)])]
    }

    private var writer: BookWriter { BookWriter(book: book) }

    private func plan(_ id: String) async throws -> PaymentPlanState {
        let p = try await reader.paymentPlan(orderId: id)
        return try XCTUnwrap(p)
    }

    private func job(_ id: String) throws -> [String: JSONValue] {
        guard case .array(let rows)? = try book.read()["printLog"] else { return [:] }
        for case .object(let o) in rows where o["id"] == .string(id) { return o }
        return [:]
    }

    func testAPlanCoversWhatIsOwedInThreePayments() async throws {
        let before = try await plan("J-1")
        XCTAssertTrue(before.rows.isEmpty)
        XCTAssertEqual(before.owed, 90, accuracy: 0.001)
        try await writer.makePlan(orderId: "J-1", engine: engine, nothingOwed: "paid", needPrice: "price")
        let p = try await plan("J-1")
        XCTAssertEqual(p.rows.count, 3)
        XCTAssertEqual(p.scheduled, 90, accuracy: 0.001, "what is owed, never the price")
        XCTAssertEqual(Set(p.rows.map(\.id)).count, 3)
        XCTAssertEqual(try job("J-1")["instalmentBase"], .number(90), "the cash the job held when the plan was made")
    }

    func testNoPlanForASettledOrUnpricedJob() async throws {
        for (id, sentence) in [("P-1", "paid"), ("Z-1", "price")] {
            do {
                try await writer.makePlan(orderId: id, engine: engine, nothingOwed: "paid", needPrice: "price")
                XCTFail(id)
            } catch {
                XCTAssertEqual(error.localizedDescription, sentence, id)
            }
        }
    }

    func testTickingAPaymentRecordsTheMoneyAndUntickingNeverTakesItBack() async throws {
        try await writer.makePlan(orderId: "J-1", engine: engine, nothingOwed: "", needPrice: "")
        let first = try await plan("J-1").rows[0]
        try await writer.collectInstalment(orderId: "J-1", rowId: first.id, collected: true, engine: engine)
        var p = try await plan("J-1")
        XCTAssertTrue(p.rows[0].paid)
        XCTAssertNotNil(p.rows[0].paidAt)
        guard case .number(let paid)? = try job("J-1")["paidAmount"] else { return XCTFail("no paidAmount") }
        XCTAssertEqual(paid, 90 + first.amount, accuracy: 0.01)

        try await writer.collectInstalment(orderId: "J-1", rowId: first.id, collected: false, engine: engine)
        p = try await plan("J-1")
        XCTAssertFalse(p.rows[0].paid)
        XCTAssertNil(p.rows[0].paidAt, "not collected, so no collection date")
        guard case .number(let after)? = try job("J-1")["paidAmount"] else { return XCTFail("no paidAmount") }
        XCTAssertGreaterThanOrEqual(after, paid - 0.001, "clearing a row never lowers the cash on the job")
    }

    func testATickTheShopWouldAnnounceIsRefusedOnThePhone() async throws {
        try book.replace(with: shop(webhooks: true), scope: nil)
        try await writer.makePlan(orderId: "J-1", engine: engine, nothingOwed: "", needPrice: "")
        let first = try await plan("J-1").rows[0]
        do {
            try await writer.collectInstalment(orderId: "J-1", rowId: first.id, collected: true, engine: engine)
            XCTFail("a payment the shop announces was recorded where nothing announces it")
        } catch let refusal as BookWriter.Refusal {
            XCTAssertEqual(refusal, .paymentWouldReach(["webhooks"]))
        }
        let p = try await plan("J-1")
        XCTAssertFalse(p.rows[0].paid)
    }

    func testRemovingThePlanKeepsTheMoney() async throws {
        try await writer.makePlan(orderId: "J-1", engine: engine, nothingOwed: "", needPrice: "")
        try await writer.dropPlan(orderId: "J-1")
        let j = try job("J-1")
        XCTAssertEqual(j["instalments"], .null)
        XCTAssertEqual(j["instalmentBase"], .null)
        XCTAssertEqual(j["paidAmount"], .number(90))
    }

    func testThePaymentLinkPageAndTheCloudsWords() {
        XCTAssertEqual(SettingsRoute.payLink.group, .shop)
        XCTAssertEqual(SettingsRoute.payLink.destination, .page)
        XCTAssertEqual(L10n.tr(SettingsRoute.payLink.titleKey), "Payment link")
        XCTAssertEqual(KhaytAPIClient.payLinkWords(status: 400, reason: "bad-pay-link", error: "Use https."), "Use https.",
                       "the cloud's own sentence, as it says it")
        XCTAssertEqual(KhaytAPIClient.payLinkWords(status: 403, reason: "role", error: ""), L10n.tr("paylink.role"))
        XCTAssertEqual(KhaytAPIClient.payLinkWords(status: 500, reason: "", error: "boom"), L10n.tr("paylink.failed"))
    }

    func testTheWordsAreInEveryLanguage() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        let en = try XCTUnwrap(NSDictionary(contentsOf: root.appending(path: "KhaytCompanion/Resources/en.lproj/Localizable.strings")) as? [String: String])
        let keys = en.keys.filter { $0.hasPrefix("plan.") || $0.hasPrefix("paylink.") }
        XCTAssertEqual(keys.count, 35)
        for lang in ["ar", "de", "es", "fr", "ja", "pt-BR", "tr", "zh-Hans"] {
            let url = root.appending(path: "KhaytCompanion/Resources/\(lang).lproj/Localizable.strings")
            let table = try XCTUnwrap(NSDictionary(contentsOf: url) as? [String: String], lang)
            for key in keys {
                XCTAssertFalse((table[key] ?? "").isEmpty, "\(lang) \(key)")
                XCTAssertEqual(table[key]?.components(separatedBy: "%").count, en[key]?.components(separatedBy: "%").count,
                               "\(lang) \(key): placeholders")
            }
        }
    }
}
