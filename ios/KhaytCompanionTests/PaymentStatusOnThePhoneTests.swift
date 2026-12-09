import XCTest
import KhaytCore
@testable import KhaytCompanion

/// `test/fixtures/payment-status-vectors.json` (#3145) on the phone: a job is
/// paid when what is left is STRICTLY under half a minor unit of its currency
/// (SAR 0.005, KWD 0.0005, JPY 0.5); exactly half short is still partial. The
/// phone's `PaymentState` (the job's money card and the Record payment sheet)
/// must answer as lib's `statusOf` does, show 0 owed once paid, and so hide
/// Record payment. A vector's `clients` reach `cashDue` as the phone's book
/// gives them, and a `carry` is built as lib builds one: a voided job of the
/// same customer, paid the carry, carried onto this job by `carryAfterVoid`.
final class PaymentStatusOnThePhoneTests: XCTestCase {
    struct File: Decodable { let vectors: [Vector] }
    struct Vector: Decodable {
        let name: String
        let job: [String: JSONValue]
        let currency: String
        let tax: String?
        let status: String
        /// Added after #3145 (Electron's follow-up): a customer's currency
        /// and a carry from a voided job.
        /// The shop's currency (#3156); older files gave only the job's.
        let shop: String?
        /// lib manualCap's owedNow: what the Record payment sheet asks.
        let owedNow: Double?
        /// lib's answer when the customers are not passed to the rule.
        let withoutClients: Without?
        struct Without: Decodable { let status: String }
        let clients: [JSONValue]?
        /// A figure, or `{amount, currency}` when the carry's currency is
        /// stated: the donor job is then in that currency.
        let carry: JSONValue?
        var carryAmount: Double? {
            switch carry {
            case .number(let n)?: return n
            case .object(let o)?: if case .number(let n)? = o["amount"] { return n }; return nil
            default: return nil
            }
        }
        var carryCurrency: String? {
            if case .object(let o)? = carry, case .string(let c)? = o["currency"] { return c }
            return nil
        }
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
                      clients: [JSONValue] = [], carry: Double? = nil, carryCurrency: String? = nil,
                      ruleClients: [JSONValue]? = nil, engine: KhaytEngine) async throws -> (state: BookWriter.PaymentState?, lib: String) {
        var job: [String: JSONValue] = ["id": .string("J"), "paidGross": .bool(true),
                                        "status": .string("completed"), "date": .string("2026-12-01")]
        job.merge(jobIn) { _, theirs in theirs }
        var settings: [String: JSONValue] = ["currency": .string(currency)]
        if let tax { settings["tax"] = Self.tax(tax) }
        let enc = { (v: JSONValue) in String(decoding: try JSONEncoder().encode(v), as: UTF8.self) }
        var orders: [JSONValue] = [.object(job)]
        if let carry, carry > 0 {
            // The donor: the same customer's job, paid `carry`, then voided.
            var donor: [String: JSONValue] = ["id": .string("V1"), "paidGross": .bool(true), "status": .string("completed"),
                                              "date": .string("2026-11-20"), "price": .number(carry),
                                              "paidAmount": .number(carry), "paidAtVoid": .number(carry),
                                              "voidedAt": .string("2026-12-01T09:00:00Z")]
            for k in ["clientId", "currency"] { if let v = job[k] { donor[k] = v } }
            if let carryCurrency { donor["currency"] = .string(carryCurrency) }
            let ctx = "{orders: B, settings: \(try enc(.object(settings))), clients: \(try enc(.array(clients)))}"
            let carried = try await engine.raw("""
                (function () { var B = [\(try enc(.object(donor))), \(try enc(.object(job)))];
                  var r = KhaytOrderPayment.carryAfterVoid(B[0], B[1], {id: "carry_1", amount: \(carry), at: "2026-12-02"}, \(ctx));
                  if (!(r.carried > 0)) throw new Error("carry refused: " + r.refused); return B[1]; })()
                """, as: JSONValue.self)
            guard case .object(let j) = carried else { XCTFail("carry gave no job"); return (nil, "") }
            job = j
            orders = [.object(donor), .object(job)]
        }
        // The carry is made with the customers; the rule may then be asked
        // without them (a vector's `withoutClients`).
        let clients = ruleClients ?? clients
        let due = try await engine.cashDue(order: .object(job), settings: settings, orders: orders, clients: clients)
        let state = BookWriter.paymentState(order: job, gross: due.gross, cash: due.cash, cap: due.cap,
                                            places: BookWriter.moneyPlaces(order: job, settings: settings, clients: clients),
                                            status: due.status)
        let lib = try await engine.raw("KhaytOrderPayment.statusOf(\(try enc(.object(job))), {settings: \(try enc(.object(settings))), orders: \(try enc(.array(orders))), clients: \(try enc(.array(clients)))})",
                                       as: String.self)
        return (state, lib)
    }

    func testEveryVectorReadsAsLibOnThePhone() async throws {
        let engine = try Self.sharedEngine.get()
        let every = try Self.vectors()
        XCTAssertGreaterThanOrEqual(every.count, 12)
        for v in every {
            let shop = v.shop ?? v.currency
            let (state, lib) = try await Self.phone(v.job, currency: shop, tax: v.tax,
                                                    clients: v.clients ?? [], carry: v.carryAmount,
                                                    carryCurrency: v.carryCurrency, engine: engine)
            if let without = v.withoutClients {
                let (bare, bareLib) = try await Self.phone(v.job, currency: shop, tax: v.tax,
                                                           clients: v.clients ?? [], carry: v.carryAmount,
                                                           carryCurrency: v.carryCurrency, ruleClients: [], engine: engine)
                XCTAssertEqual(bareLib, without.status, "\(v.name): lib without customers")
                XCTAssertEqual(bare?.status, without.status, "\(v.name): the phone without customers")
            }
            if let owedNow = v.owedNow, let s = state {
                XCTAssertEqual(s.owed, owedNow, accuracy: 0.0005, "\(v.name): the sheet's owed is lib's owedNow")
            }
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

    /// lib `underHalfUnit` (#3156) rounds what is short to a grid finer than
    /// the currency (thousandths for SAR and JPY) before comparing it with
    /// half a unit. 0.0046 riyal and 0.4996 yen round to exactly half: still
    /// owed, and the sheet asks for that half unit.
    func testShortRoundingToExactlyHalfAUnitIsStillOwed() async throws {
        let engine = try Self.sharedEngine.get()
        let cases: [([String: JSONValue], String, Double)] = [
            (["price": .number(100.0046), "paidAmount": .number(100)], "SAR", 0.005),
            (["price": .number(2150.4996), "paidAmount": .number(2150), "currency": .string("JPY")], "JPY", 0.5),
        ]
        for (job, cur, owed) in cases {
            let (state, lib) = try await Self.phone(job, currency: cur, tax: nil, engine: engine)
            XCTAssertEqual(lib, "partial", cur)
            let s = try XCTUnwrap(state, cur)
            XCTAssertEqual(s.status, "partial", cur)
            XCTAssertEqual(s.owed, owed, accuracy: 1e-9, cur)
        }
    }

    /// The edge, by the model alone (a bridge that gives no lib status):
    /// exactly half a unit short is partial, a hair under is paid. Dinars are
    /// held in thousandths, so a fils short is partial and none is paid.
    func testExactlyHalfAUnitShortIsPartialWithoutLib() {
        for (places, half) in [(0, 0.5), (2, 0.005)] {
            let at = BookWriter.PaymentState(billed: 10, cashDue: 10, paid: 10 - half, places: places, cap: 10)
            let under = BookWriter.PaymentState(billed: 10, cashDue: 10, paid: 10 - half * 0.8, places: places, cap: 10)
            XCTAssertEqual(at.status, "partial", "\(places)")
            XCTAssertGreaterThan(at.owed, 0, "\(places)")
            XCTAssertEqual(under.status, "paid", "\(places)")
            XCTAssertEqual(under.owed, 0, "\(places)")
        }
        let fils = BookWriter.PaymentState(billed: 10, cashDue: 10, paid: 9.999, places: 3, cap: 10)
        XCTAssertEqual(fils.status, "partial"); XCTAssertEqual(fils.owed, 0.001, accuracy: 1e-9)
        // Without a cap, a dinar job a fils short is not rounded away to cents.
        let noCap = BookWriter.PaymentState(billed: 10, cashDue: 10.004, paid: 10, places: 3)
        XCTAssertEqual(noCap.status, "partial")
    }

    /// When the bridge gives lib's answer, the phone says it: owed 0 once paid.
    func testLibsStatusWins() {
        let s = BookWriter.PaymentState(billed: 100.0046, cashDue: 100, paid: 100, places: 2, cap: 100.005, libStatus: "paid")
        XCTAssertEqual(s.status, "paid"); XCTAssertEqual(s.owed, 0)
    }

    /// A job in no currency of its own, for a customer who pays in dinars,
    /// in a riyal shop: dinars decide. 0.0006 short is partial (half a fils is
    /// 0.0005), which it would not be at the shop's halalas. Before the
    /// phone passed the book's clients, it read this paid.
    func testTheCustomersCurrencyDecides() async throws {
        let engine = try Self.sharedEngine.get()
        let kwd: [JSONValue] = [.object(["id": .string("c1"), "name": .string("C"), "currency": .string("KWD")])]
        let job: [String: JSONValue] = ["price": .number(10.3416), "paidAmount": .number(10.341), "clientId": .string("c1")]
        let (state, lib) = try await Self.phone(job, currency: "SAR", tax: nil, clients: kwd, engine: engine)
        XCTAssertEqual(lib, "partial")
        let s = try XCTUnwrap(state)
        XCTAssertEqual(s.status, "partial"); XCTAssertGreaterThan(s.owed, 0)
        let (noClients, _) = try await Self.phone(job, currency: "SAR", tax: nil, engine: engine)
        XCTAssertEqual(noClients?.status, "paid", "without the customer the shop's halalas decide")
        XCTAssertEqual(BookWriter.moneyPlaces(order: job, settings: ["currency": .string("SAR")], clients: kwd), 3)
    }

    /// A carry from the customer's voided job pays this one down: 60 cash and
    /// 40 carried on a 100 job is paid, nothing owed.
    func testACarryFromAVoidedJobCounts() async throws {
        let engine = try Self.sharedEngine.get()
        let client: [JSONValue] = [.object(["id": .string("c1"), "name": .string("C")])]
        let job: [String: JSONValue] = ["price": .number(100), "paidAmount": .number(60), "clientId": .string("c1")]
        let (state, lib) = try await Self.phone(job, currency: "SAR", tax: nil, clients: client, carry: 40, engine: engine)
        XCTAssertEqual(lib, "paid")
        let s = try XCTUnwrap(state)
        XCTAssertEqual(s.status, "paid"); XCTAssertEqual(s.owed, 0)
    }

    /// The same, through the money card's own read of the phone's book: the
    /// book's clients reach the rule.
    @MainActor
    func testThePhonesBookHandsTheRuleItsCustomers() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "pay-clients-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let book = CompanionBook(directory: dir)
        try book.replace(with: [
            "settings": .object(["currency": .string("SAR")]),
            "printLog": .array([.object([
                "id": .string("K"), "status": .string("completed"), "date": .string("2026-12-01"), "project": .string("K"),
                "price": .number(10.3416), "paidAmount": .number(10.341), "paidGross": .bool(true),
                "priority": .bool(false), "clientId": .string("c1"), "client": .string("C"),
            ])]),
            "clients": .array([.object(["id": .string("c1"), "name": .string("C"), "currency": .string("KWD")])]),
        ], scope: nil)
        let api = KhaytAPIClient(settings: ConnectionSettings(), protocols: [], book: book)
        let read = await api.paymentState(orderId: "K")
        let state = try XCTUnwrap(read)
        XCTAssertEqual(state.status, "partial", "dinars decide, not the shop's halalas")
        XCTAssertGreaterThan(state.owed, 0)
        XCTAssertEqual(state.places, 3)

        // Save stamps the same status the card shows (review: it stamped
        // "paid" by halalas).
        let engine = try await BookReader(book: book).sharedEngine()
        try await BookWriter(book: book).recordPayment(orderId: "K", totalPaid: 10.341, method: "cash", engine: engine,
                                                       now: ISO8601DateFormatter().date(from: "2026-12-08T12:00:00Z")!)
        guard case .array(let rows)? = try book.read()["printLog"], case .object(let saved)? = rows.first else {
            return XCTFail("no job")
        }
        XCTAssertEqual(saved["paymentStatus"], .string("partial"))

        // A refusal names the figure in the customer's dinars.
        do {
            try await BookWriter(book: book).recordPayment(orderId: "K", totalPaid: 50, method: "cash", engine: engine)
            XCTFail("50 dinars on a 10.3416 job is refused")
        } catch BookWriter.Refusal.paymentRefused(let code, let sentence) {
            XCTAssertEqual(code, "over_owed")
            XCTAssertFalse(sentence.contains("SAR"), sentence)
            if L10n.engineLanguage == "en" { XCTAssertTrue(sentence.contains("KWD"), sentence) }
        }
    }

    /// The phone's own "under half a unit" (used when the bridge gives no
    /// status) is lib's `underHalfUnit` (#3156): the same grid, the same edges.
    func testUnderHalfUnitIsLibs() async throws {
        let cases: [(Double, Int, Bool)] = [
            (0.0046, 2, false), (0.0044, 2, true), (0.005, 2, false),
            (0.49, 0, true), (0.4999999999999, 0, false), (0.5, 0, false),
            (0.0005, 3, false), (0.00049, 3, false), (0.00044, 3, true), (0, 3, true),
        ]
        for (amount, places, under) in cases {
            XCTAssertEqual(BookWriter.PaymentState.underHalfUnit(amount, places: places), under, "\(amount) at \(places)")
        }
        let engine = try Self.sharedEngine.get()
        guard try await engine.raw("typeof KhaytOrderMoney.underHalfUnit", as: String.self) == "function" else {
            throw XCTSkip("this lib has no underHalfUnit yet (#3156)")
        }
        for (amount, places, under) in cases {
            let lib = try await engine.raw("KhaytOrderMoney.underHalfUnit(\(amount), \(places))", as: Bool.self)
            XCTAssertEqual(lib, under, "lib: \(amount) at \(places)")
        }
    }
}
