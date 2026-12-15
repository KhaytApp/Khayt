import XCTest
import SwiftUI
import KhaytCore
@testable import KhaytCompanion

/**
 * "Duplicate job" on the phone that keeps the book (duplicate-job-lan.md §6).
 *
 * The copy is made in the phone's own book by the Mac's own route
 * (`DuplicateJob.answer`) through the engine, with `newOrder` offline (#3392):
 * no invoice or quote number from the phone's copy of the counters, which it
 * never writes back. Swift computes no price, cost, currency or number.
 */
@MainActor
final class DuplicateOfflineTests: XCTestCase {

    private var dir: URL!
    private var book: CompanionBook!
    private var settings: ConnectionSettings?
    private var saved: (String, String, Bool, Bool, Bool, String?)?

    static let shopSettings: [String: JSONValue] = [
        "invPrefix": .string("KH"), "invNumNext": .number(42), "invNumYear": .number(2026),
        "quoteNumNext": .number(7), "quoteNumYear": .number(2026), "defaultMargin": .number(50),
        "currency": .string("SAR"),
    ]
    static func part(_ cost: Double) -> JSONValue {
        .object(["id": .string("P1"), "name": .string("Bracket"), "material": .string("PLA"), "printWeight": .number(100),
                 "spoolCost": .number(100), "spoolWeight": .number(1000),
                 "printTime": .number(2), "qty": .number(1), "baseCost": .number(cost), "partStatus": .string("printed")])
    }
    static let job: JSONValue = .object([
        "id": .string("KH-2026-0040-ab12"), "jobNumber": .string("KH-2026-0040"),
        "invoiceNumber": .string("KH-2026-0040"), "status": .string("completed"), "project": .string("Bracket"),
        "clientId": .string("C1"), "parts": .array([part(80)]), "price": .number(120), "margin": .number(50),
        "paidAmount": .number(120), "date": .string("2026-12-01"), "rev": .number(3),
    ])
    static let quote: JSONValue = .object([
        "id": .string("QUO-2026-0006-cd34"), "jobNumber": .string("QUO-2026-0006"), "status": .string("quote"),
        "project": .string("Stand"), "parts": .array([part(40)]), "price": .number(60), "rev": .number(1),
    ])

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appending(path: "dupoff-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        book = CompanionBook(directory: dir)
        try book.replace(with: [
            "settings": .object(Self.shopSettings),
            "printLog": .array([Self.job, Self.quote]),
            "clients": .array([.object(["id": .string("C1"), "name": .string("Faisal")])]),
            "machines": .array([.object(["id": .string("M-1"), "name": .string("Bambu X1C")])]),
            "inventory": .array([]), "consumables": .array([]),
        ], scope: nil)
        try book.markSynced(try book.read())
    }

    override func tearDownWithError() throws {
        if let saved, let s = settings {
            (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole) = saved
        }
        try? FileManager.default.removeItem(at: dir)
    }

    /// The owner's phone: unpaired by number, so it writes its own book.
    private func ownerPhone() -> KhaytAPIClient {
        let s = ConnectionSettings()
        settings = s
        saved = (s.host, s.pin, s.isPaired, s.isSampleShop, s.pairedByCode, s.deviceRole)
        s.host = ""; s.pin = ""; s.isPaired = true; s.isSampleShop = false; s.pairedByCode = false; s.deviceRole = nil
        return KhaytAPIClient(settings: s, book: book)
    }

    private func bytes() throws -> Data { try Data(contentsOf: book.url) }
    private func log() throws -> [[String: JSONValue]] {
        guard case .array(let rows)? = try book.read()["printLog"] else { return [] }
        return rows.compactMap { if case .object(let o) = $0 { return o }; return nil }
    }

    func testACopyIsWrittenFirstWithTheCounterFreeIdAndNoNumber() async throws {
        let before = try book.read()
        let engine = try BookReader.appWideEngine()
        let out = try await BookWriter(book: book).duplicate("KH-2026-0040-ab12", body: Data(), engine: engine)
        XCTAssertEqual(out.status, 201)
        let rows = try log()
        XCTAssertEqual(rows.count, 3)
        let copy = rows[0]
        guard case .string(let id)? = copy["id"] else { return XCTFail("no id") }
        XCTAssertNotNil(id.range(of: #"^KH-2026-\d{13}-[0-9a-f]{4}$"#, options: .regularExpression), id)
        XCTAssertNil(copy["jobNumber"], "offline: no number from the phone's copy of the counter")
        XCTAssertEqual(copy["invoiceNumber"], .null)
        XCTAssertNil(copy["invoiceTax"])
        XCTAssertEqual(copy["status"], .string("pending"))
        XCTAssertEqual(copy["project"], .string("Bracket"))
        XCTAssertEqual(copy["clientId"], .string("C1"))
        XCTAssertEqual(copy["client"], .string("Faisal"))
        XCTAssertEqual(copy["paidAmount"], .number(0), "payments are never copied")
        XCTAssertEqual(copy["marginPct"], .number(50), "the shop's default margin, not the original's")
        // Priced again by the engine: 100 g of a 100-per-kg spool is 10, at the shop's 50%.
        if case .number(let p)? = copy["price"] { XCTAssertGreaterThan(p, 0) } else { XCTFail("unpriced") }
        // The original, the quote and the settings are as they were: no counter moved.
        XCTAssertEqual(rows[1], { if case .object(let o) = Self.job { return o }; return [:] }())
        XCTAssertEqual(try book.read()["settings"], before["settings"])
        // It travels like any offline new job.
        let waiting = try await BookReader(book: book).pendingChanges()?.count ?? 0
        XCTAssertGreaterThan(waiting, 0)
    }

    func testAQuoteCopiesAsAQuoteWithNoQuoteNumber() async throws {
        let out = try await BookWriter(book: book).duplicate("QUO-2026-0006-cd34", body: Data(),
                                                              engine: try BookReader.appWideEngine())
        XCTAssertEqual(out.status, 201)
        let copy = try log()[0]
        guard case .string(let id)? = copy["id"] else { return XCTFail("no id") }
        XCTAssertNotNil(id.range(of: #"^QUO-2026-\d{13}-[0-9a-f]{4}$"#, options: .regularExpression), id)
        XCTAssertEqual(copy["status"], .string("quote"))
        XCTAssertNil(copy["jobNumber"])
        XCTAssertEqual(try book.read()["settings"], .object(Self.shopSettings), "the quote counter did not move")
    }

    func testTheBodysFieldsAreTaken() async throws {
        let body = try JSONEncoder().encode(JSONValue.object(["project": .string("Second batch"),
                                                              "dueDate": .string("2026-12-20"),
                                                              "machineId": .string("M-1")]))
        let out = try await BookWriter(book: book).duplicate("KH-2026-0040-ab12", body: body,
                                                              engine: try BookReader.appWideEngine())
        XCTAssertEqual(out.status, 201)
        let copy = try log()[0]
        XCTAssertEqual(copy["project"], .string("Second batch"))
        XCTAssertEqual(copy["dueDate"], .string("2026-12-20"))
        XCTAssertEqual(copy["machineId"], .string("M-1"))
    }

    /// Every refusal is the route's, and writes nothing: the file's bytes are the same.
    func testARefusalWritesNothing() async throws {
        let engine = try BookReader.appWideEngine()
        let cases: [(String, [String: JSONValue], Int)] = [
            ("gone", [:], 404),
            ("KH-2026-0040-ab12", ["price": .number(1)], 400),
            ("KH-2026-0040-ab12", ["machineId": .string("M-9")], 404),
            ("QUO-2026-0006-cd34", ["dueDate": .string("2026-12-20")], 400),
        ]
        for (id, body, status) in cases {
            let before = try bytes()
            let out = try await BookWriter(book: book).duplicate(id, body: try JSONEncoder().encode(JSONValue.object(body)),
                                                                  engine: engine)
            XCTAssertEqual(out.status, status, "\(id) \(body)")
            XCTAssertEqual(try bytes(), before, "a refusal wrote to the book: \(id) \(body)")
        }
    }

    /// Money fails closed: an overhead rate that cannot be worked out refuses the
    /// copy (never one priced without it, cheaper than the Mac's), book unchanged.
    func testAnOverheadThatCannotBeWorkedOutRefusesTheCopy() async throws {
        struct RateFailed: Error {}
        let before = try bytes()
        do {
            _ = try await BookWriter(book: book).duplicate("KH-2026-0040-ab12", body: Data(),
                                                            engine: try BookReader.appWideEngine(),
                                                            overheadPerHour: { _, _, _, _ in throw RateFailed() })
            XCTFail("a copy was made without its overhead")
        } catch is RateFailed {}
        XCTAssertEqual(try bytes(), before, "the book changed")
        // And the rate the engine gives is the one the copy is priced at.
        let out = try await BookWriter(book: book).duplicate("KH-2026-0040-ab12", body: Data(),
                                                              engine: try BookReader.appWideEngine(),
                                                              overheadPerHour: { _, _, _, _ in 0 })
        XCTAssertEqual(out.status, 201)
        let plain = try log()[0]["price"]
        try book.replace(with: try book.read(), scope: nil)
        let charged = try await BookWriter(book: book).duplicate("KH-2026-0040-ab12", body: Data(),
                                                                  engine: try BookReader.appWideEngine(),
                                                                  overheadPerHour: { _, _, _, _ in 10 })
        XCTAssertEqual(charged.status, 201)
        if case .number(let a)? = plain, case .number(let b)? = try log()[0]["price"] {
            XCTAssertGreaterThan(b, a, "the overhead is charged on the copy's print hours")
        } else { XCTFail("unpriced") }
    }

    /// Through the client, as the sheet's Save calls it: made here, no request to any host.
    func testTheOwnersPhoneMakesTheCopyItself() async throws {
        let api = ownerPhone()
        XCTAssertTrue(api.mayDuplicate(isQuote: false), "the phone that keeps the book offers Duplicate")
        XCTAssertTrue(api.mayDuplicate(isQuote: true))
        let made = try await api.duplicateJob("KH-2026-0040-ab12", change: .init(project: "Again"), isQuote: false)
        XCTAssertEqual(made.duplicateOf, "KH-2026-0040-ab12")
        XCTAssertEqual(made.project, "Again")
        XCTAssertEqual(made.id, { if case .string(let s)? = try? log()[0]["id"] { return s }; return "" }())
        do {
            _ = try await api.duplicateJob("gone", change: .init(), isQuote: false)
            XCTFail("a gone job is refused")
        } catch let p as KhaytAPIClient.DuplicateProblem {
            XCTAssertEqual(p, .refused(L10n.tr("dup.gone")))
        }
    }

    /// §6: the sheet only reads until Save. Opened and drawn, then Cancel: the
    /// book's bytes are the ones before it opened.
    func testCancelWritesNothing() throws {
        let api = ownerPhone()
        let before = try bytes()
        let order = try JSONDecoder().decode(QueueOrder.self, from: JSONEncoder().encode(Self.job))
        let sheet = DuplicateJobSheet(order: order, isQuote: false, machines: [], currency: "SAR")
            .environmentObject(api).environmentObject(OrdersNavigationState())
        // Hosted in a window (the test host's own scene, never on screen) and laid out, as when it opens.
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        window.rootViewController = UIHostingController(rootView: sheet)
        window.isHidden = false
        window.rootViewController?.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        // Then gone, as Cancel dismisses it.
        window.isHidden = true
        window.rootViewController = nil
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertEqual(try bytes(), before, "opening the sheet, or leaving it, wrote to the book")
    }
}
