import XCTest
import KhaytCore
@testable import KhaytCompanion

/// `test/fixtures/price-cut-paid-vectors.json` (#3138) on the phone. The
/// Record payment sheet's save (`BookWriter.recordPayment`) passes
/// `refuseOverCap: true`, as the Mac's sheet does: a payment typed above what
/// is owed is refused (#3055), and a price cut below what was paid never drops
/// the money in silence (`paid_above_bill`). Each case is built as the
/// vectors' script's `run(c)` builds it; the refusal is said with its figures
/// at the job's own digits.
final class PriceCutPaidOnThePhoneTests: XCTestCase {
    struct File: Decodable { let vectors: [Vector] }
    struct Vector: Decodable {
        let name: String
        let job: [String: JSONValue]
        let tax: JSONValue?
        let currency: String
        let carry: Double
        let cutTo: Double?
        let typed: Double
        let received: Bool
        /// How the money came (#3141): "bnpl" stories are a provider's
        /// payment, which the phone does not record yet.
        let via: String?
        let refused: String?
        let excess: Double?
        let bill: Double?
        let plan: Bool
        let paidAfter: Double
        let unchanged: Bool
        /// The rule's own flags for the story (#3097, #3150): overpaid money
        /// kept (on unless false), and the sheet's "keep the rest".
        let overpaidWrites: Bool?
        let keepExcess: Bool?
        let owedBack: Double?
        let paidAt: String?
        /// Item 80 B: the same save asked (`askOverCap`), and the answer.
        let asked: Asked?
        let askedRefused: String?
        let choice: String?
        let choiceTwice: Bool?
        let refundCancelled: Bool?
        let askedExcess: Double?
        let cutAgainTo: Double?
        let answer: Answer?
        struct Asked: Decodable { let ask: String; let excess: Double; let bill: Double; let unchanged: Bool }
        struct Answer: Decodable {
            let choice: String
            let paidAfter: Double?
            let paidAt: String?
            let owedBack: Double?
            let refund: Double?
            let refundRecorded: Int?
            let refused: String?
            let excessNow: Double?
            let unchanged: Bool?
        }
        /// The sheet's key for this save, as the vectors' script files it.
        var key: String { "manual:sheet:" + (typed == typed.rounded() ? String(Int(typed)) : String(typed)) }
    }

    private static let sharedEngine = Result { try KhaytEngine() }

    /// A read-only sign-in another suite's client left behind refuses every
    /// edit (`CompanionBook.editsRefused`); these saves are a shop's own.
    override func setUp() { CompanionBook.editsRefused = nil }

    /// The phone's SHEET keeps no overpaid money yet (`overpaidWrites` off in
    /// the app until keep-excess, B3–B5, ships: item 80 phase 2), so these say
    /// `over_owed` there where the lib, with it, says `paid_above_bill`. Both
    /// refuse; the job is unchanged either way. Through the engine with each
    /// story's own flags they replay in full (`testEveryVectorThroughThePhonesCall`).
    static let needsOverpaidWrites: Set<String> = [
        "owed-back money kept on the sheet (150, manual), price cut to 900 with 1000 paid, re-saved at the prefilled 1150 with a new date: refused, 100 would be dropped and the 150 stays owed back",
        "the same with the 150 kept from the portal: refused, 100 would be dropped",
        // Item 80 B (#3150): kept money on the sheet, and keep-excess, both need overpaid money.
        "item 80 B review 1: 150 already kept owed back on the sheet, price cut to 900 with 1000 paid, re-saved at the prefilled 1150, Keep: paid 900, and BOTH the 150 and the new 100 stay owed back (250). It took the 150 back",
        "item 80 B review 2: price cut to 900 with 1000 paid, 1200 typed with \"keep the rest\" (keep-excess), Keep: paid 900, 100 + 200 owed back (300), nothing dropped. It dead-ended (no_question)",
    ]

    /// Every vector in the file. The count grows (#3140, #3141), so the tests
    /// assert a floor, never an exact number.
    static func allVectors() throws -> [Vector] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "test/fixtures/price-cut-paid-vectors.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).vectors
    }

    /// The vectors the phone replays. A `via: "bnpl"` story is a provider's
    /// payment (Tabby/Tamara), which the phone does not record yet; it waits
    /// for the iPhone BNPL follow-up and is skipped here, said once.
    static func vectors() throws -> [Vector] {
        let all = try allVectors()
        let bnpl = all.filter { $0.via == "bnpl" }
        if !bnpl.isEmpty {
            print("PriceCutPaidOnThePhoneTests: \(bnpl.count) via:\"bnpl\" vector(s) skipped until the iPhone BNPL follow-up")
        }
        return all.filter { $0.via != "bnpl" }
    }

    static func num(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }
    static func close(_ a: Double?, _ b: Double?) -> Bool {
        switch (a, b) {
        case (nil, nil): return true
        case let (x?, y?): return abs(x - y) < 0.0005
        default: return false
        }
    }
    static func json(_ v: JSONValue) throws -> String { String(decoding: try JSONEncoder().encode(v), as: UTF8.self) }

    /// The case's job and book, as `run(c)` builds them (a carry from a voided
    /// job through lib's own `carryAfterVoid`, then the price cut).
    static func build(_ v: Vector, engine: KhaytEngine) async throws -> (job: [String: JSONValue], book: [JSONValue],
                                                                         settings: [String: JSONValue]) {
        var job: [String: JSONValue] = ["id": .string("J1"), "paidGross": .bool(true),
                                        "status": .string("completed"), "date": .string("2026-12-01")]
        job.merge(v.job) { _, theirs in theirs }
        var settings: [String: JSONValue] = ["currency": .string(v.currency)]
        if let tax = v.tax, tax != .null { settings["tax"] = tax }
        var book: [JSONValue] = [.object(job)]
        if v.carry > 0 {
            let donor: JSONValue = .object([
                "id": .string("V1"), "price": .number(500), "paidAmount": .number(500), "paidGross": .bool(true),
                "status": .string("completed"), "date": .string("2026-11-20"),
                "voidedAt": .string("2026-11-25T10:00:00Z"), "paidAtVoid": .number(500)])
            let script = """
                (function () { var d = \(try json(donor)), j = \(try json(.object(job))), book = [j, d];
                  var k = KhaytOrderPayment.carryAfterVoid(d, j, { id: 'carry_1', amount: \(v.carry), at: '2026-12-02' },
                                                           { settings: \(try json(.object(settings))), orders: book }) || {};
                  return { refused: k.refused || null, job: j, donor: d }; })()
                """
            let k = try await engine.raw(script, as: JSONValue.self)
            guard case .object(let out) = k, case .object(let carried)? = out["job"], let d = out["donor"] else {
                throw CancellationError()
            }
            XCTAssertEqual(out["refused"], .null, "\(v.name): the carry was refused")
            job = carried
            book = [.object(carried), d]
        }
        if let cut = v.cutTo {
            job["price"] = .number(cut)
            book[0] = .object(job)
        }
        return (job, book, settings)
    }

    /// Every vector through the engine call the phone makes (the sheet's
    /// `refuseOverCap: true`; money received is never refused for it).
    func testEveryVectorThroughThePhonesCall() async throws {
        let engine = try Self.sharedEngine.get()
        XCTAssertGreaterThanOrEqual(try Self.allVectors().count, 20)
        let all = try Self.vectors()
        // A floor on the stories REPLAYED (bnpl skipped): #3138 wrote 20 and
        // #3141 re-cuts them to 19 hand-typed ones beside its bnpl stories.
        XCTAssertGreaterThanOrEqual(all.count, 19, "the sheet's stories")
        for v in all {
            let (job, book, settings) = try await Self.build(v, engine: engine)
            let before: JSONValue = .object(job)
            let done = try await engine.recordPayment(order: before, amount: v.typed, method: "cash",
                                                      paidAt: v.paidAt ?? "2026-12-08", today: "2026-12-08", settings: settings,
                                                      received: v.received, orders: book, refuseOverCap: !v.received,
                                                      overpaidWrites: v.overpaidWrites ?? true,
                                                      keepExcessAsOwedBack: v.keepExcess ?? false, paymentKey: v.key)
            XCTAssertEqual(done.refused, v.refused, v.name)
            XCTAssertNil(done.ask, "\(v.name): asked without askOverCap")
            if let owed = v.owedBack {
                var after = book; after[0] = done.order
                let o = try await Self.owedBack(done.order, book: after, settings: settings, engine: engine)
                XCTAssertTrue(Self.close(o, owed), "\(v.name): owed back \(o)")
            }
            XCTAssertTrue(Self.close(done.excess, v.excess), "\(v.name): excess \(String(describing: done.excess))")
            XCTAssertTrue(Self.close(done.bill, v.bill), "\(v.name): bill \(String(describing: done.bill))")
            XCTAssertEqual(done.plan ?? false, v.plan, v.name)
            var paid: Double?
            if case .object(let o) = done.order { paid = Self.num(o["paidAmount"]) }
            XCTAssertTrue(Self.close(paid, v.paidAfter), "\(v.name): paid \(String(describing: paid))")
            XCTAssertEqual(done.order == before, v.unchanged, v.name)
        }
    }

    static func owedBack(_ job: JSONValue, book: [JSONValue], settings: [String: JSONValue],
                         engine: KhaytEngine) async throws -> Double {
        try await engine.raw("KhaytOrderPayment.owedBackOf(\(try json(job)), \(try json(.array(book))), {settings: \(try json(.object(settings))), orders: \(try json(.array(book)))})",
                             as: Double.self)
    }

    /// Item 80 B through the phone's one call: with `askOverCap` the price
    /// cut is ASKED (nothing changed, the same figures), a plan's floor stays
    /// refused; then the shop's answer, with the figure asked about, and for
    /// Refund now the refund recorded through the phone's refund call. As the
    /// vectors' script runs them.
    func testEveryStoryAskedAndAnsweredThroughThePhonesCall() async throws {
        let engine = try Self.sharedEngine.get()
        var answered = 0
        for v in try Self.vectors() where !v.received {
            let (job, book, settings) = try await Self.build(v, engine: engine)
            let flags = (overpaid: v.overpaidWrites ?? true, keep: v.keepExcess ?? false)
            let paidAt = v.paidAt ?? "2026-12-08"
            let a = try await engine.recordPayment(order: .object(job), amount: v.typed, method: "cash", paidAt: paidAt,
                                                   today: "2026-12-08", settings: settings, orders: book,
                                                   refuseOverCap: true, askOverCap: true, overpaidWrites: flags.overpaid,
                                                   keepExcessAsOwedBack: flags.keep, paymentKey: v.key)
            if let asked = v.asked {
                XCTAssertEqual(a.ask, asked.ask, v.name)
                XCTAssertTrue(Self.close(a.excess, asked.excess), "\(v.name): asked excess")
                XCTAssertTrue(Self.close(a.bill, asked.bill), "\(v.name): asked bill")
                XCTAssertEqual(a.order == .object(job), asked.unchanged, "\(v.name): an ask changed the job")
                XCTAssertNil(a.refused, v.name)
            } else {
                XCTAssertNil(a.ask, "\(v.name): asked, with no question")
                XCTAssertEqual(a.refused, v.askedRefused, v.name)
            }
            guard let want = v.answer, let choiceName = v.choice,
                  let choice = KhaytEngine.PriceCutAnswer.Choice(rawValue: choiceName) else { continue }
            answered += 1
            var asked = job
            if let cut = v.cutAgainTo { asked["price"] = .number(cut) }
            var book2 = book; book2[0] = .object(asked)
            let answer = KhaytEngine.PriceCutAnswer(choice: choice, excess: v.askedExcess ?? v.asked?.excess)
            let res = try await engine.recordPayment(order: .object(asked), amount: v.typed, method: "cash", paidAt: paidAt,
                                                     today: "2026-12-08", settings: settings, orders: book2,
                                                     refuseOverCap: true, overpaidWrites: flags.overpaid,
                                                     keepExcessAsOwedBack: flags.keep, paymentKey: v.key, answer: answer)
            if let refused = want.refused {
                XCTAssertEqual(res.refused, refused, v.name)
                XCTAssertTrue(Self.close(res.excess, want.excessNow), "\(v.name): the difference now")
                XCTAssertEqual(res.order, .object(asked), "\(v.name): a refused answer wrote")
                continue
            }
            XCTAssertNil(res.refused, v.name)
            guard case .object(let after) = res.order else { XCTFail(v.name); continue }
            XCTAssertTrue(Self.close(Self.num(after["paidAmount"]), want.paidAfter), "\(v.name): paid after")
            if let at = want.paidAt { XCTAssertEqual(after["paidAt"], .string(at), "\(v.name): paid on") }
            XCTAssertTrue(Self.close(res.refund, want.refund), "\(v.name): refund \(String(describing: res.refund))")
            var current = res.order
            if v.choiceTwice == true {
                let again = try await engine.recordPayment(order: current, amount: v.typed, method: "cash", paidAt: paidAt,
                                                           today: "2026-12-08", settings: settings, orders: book2,
                                                           refuseOverCap: true, overpaidWrites: flags.overpaid,
                                                           keepExcessAsOwedBack: flags.keep, paymentKey: v.key, answer: answer)
                XCTAssertEqual(again.repeat, true, "\(v.name): the second answer")
                XCTAssertEqual(again.order, current, "\(v.name): the second answer changed the job")
            }
            if want.refundRecorded == 1, let refund = res.refund {
                var b = book2; b[0] = current
                let rf = try await engine.recordRefundAfterVoid(order: current, amount: refund, at: "2026-12-08",
                                                                method: "cash", orders: b, settings: settings)
                XCTAssertNil(rf.refused, "\(v.name): the refund")
                current = rf.order
            }
            var b = book2; b[0] = current
            let owed = try await Self.owedBack(current, book: b, settings: settings, engine: engine)
            XCTAssertTrue(Self.close(owed, want.owedBack), "\(v.name): owed back \(owed)")
        }
        XCTAssertGreaterThanOrEqual(answered, 9, "item 80 B's answered stories")
    }

    /// The sheet's own save, end to end on a book: a refused case writes
    /// nothing and says why with no `{placeholder}` left; any other saves what
    /// the vector says.
    func testTheSheetsSaveRefusesAndWritesAsTheVectorsSay() async throws {
        let engine = try Self.sharedEngine.get()
        for v in try Self.vectors() where !v.received {
            let (job, book, settings) = try await Self.build(v, engine: engine)
            let dir = FileManager.default.temporaryDirectory
                .appending(path: "pricecut-\(UUID().uuidString)", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: dir) }
            let store = CompanionBook(directory: dir)
            try store.replace(with: ["settings": .object(settings), "printLog": .array(book),
                                     "clients": .array([]), "wasteLog": .array([])], scope: nil)
            let expected = Self.needsOverpaidWrites.contains(v.name) ? "over_owed" : v.refused
            do {
                try await BookWriter(book: store).recordPayment(orderId: "J1", totalPaid: v.typed, method: "cash",
                                                                engine: engine)
                XCTAssertNil(expected, "\(v.name): saved")
                guard case .array(let rows)? = try store.read()["printLog"], case .object(let o)? = rows.first else {
                    return XCTFail("no job")
                }
                XCTAssertTrue(Self.close(Self.num(o["paidAmount"]), v.paidAfter), v.name)
            } catch BookWriter.Refusal.paymentRefused(let code, let words) {
                XCTAssertEqual(code, expected, v.name)
                XCTAssertFalse(words.contains("{") || words.contains("}"), "\(v.name): \(words)")
                XCTAssertFalse(words.hasPrefix("pay."), "\(v.name): the key, not its words")
                guard case .array(let rows)? = try store.read()["printLog"] else { return XCTFail("no book") }
                XCTAssertEqual(rows.first, .object(job), "\(v.name): a refusal wrote")
            }
        }
    }

    /// A `paid_above_bill` refusal names what was paid, what the job can take
    /// and what would be dropped, in the job's currency at its digits (a
    /// dinar's fils), in English and Arabic.
    func testTheRefusalIsSaidWithItsFiguresAtTheJobsDigits() async throws {
        let engine = try Self.sharedEngine.get()
        var sawKwd = false
        for lang in ["en", "ar"] {
            let words = try await engine.translations(language: lang)
            for v in try Self.vectors() where v.refused == "paid_above_bill" && !Self.needsOverpaidWrites.contains(v.name) {
                let (job, book, settings) = try await Self.build(v, engine: engine)
                let done = try await engine.recordPayment(order: .object(job), amount: v.typed, method: "cash",
                                                          paidAt: "2026-12-08", today: "2026-12-08", settings: settings,
                                                          orders: book, refuseOverCap: true)
                let key = try XCTUnwrap(done.refusedKey, v.name)
                let raw = try XCTUnwrap(words[key], "\(lang) \(key)")
                let said = BookWriter.refusalSentence(raw, done, settings: settings)
                XCTAssertFalse(said.contains("{") || said.contains("}"), "\(lang) \(v.name): \(said)")
                let places = v.currency == "KWD" ? 3 : (v.currency == "JPY" ? 0 : 2)   // yen has no minor unit (#3150)
                for figure in [done.paid, done.bill, done.excess] {
                    let f = try XCTUnwrap(figure, v.name)
                    XCTAssertTrue(said.contains(Money.figure(f, places: places)), "\(lang) \(v.name): \(said)")
                }
                if v.currency == "KWD" {
                    sawKwd = true
                    XCTAssertTrue(said.contains("0.345") && said.contains("10.000") && said.contains("10.345"),
                                  "\(lang): \(said)")
                }
            }
        }
        XCTAssertTrue(sawKwd, "a dinar case")
    }

    /// Typed above what is owed on a plain job: refused with the cap named,
    /// never clamped to the bill and saved.
    func testATypedOverpaymentIsRefusedNotClamped() async throws {
        let engine = try Self.sharedEngine.get()
        let dir = FileManager.default.temporaryDirectory
            .appending(path: "overcap-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = CompanionBook(directory: dir)
        let job: JSONValue = .object(["id": .string("J1"), "price": .number(100), "paidGross": .bool(true),
                                      "status": .string("completed"), "date": .string("2026-12-01")])
        try store.replace(with: ["settings": .object(["currency": .string("SAR")]), "printLog": .array([job]),
                                 "clients": .array([]), "wasteLog": .array([])], scope: nil)
        do {
            try await BookWriter(book: store).recordPayment(orderId: "J1", totalPaid: 120, method: "cash", engine: engine)
            XCTFail("120 on a 100 job was saved")
        } catch BookWriter.Refusal.paymentRefused(let code, let words) {
            XCTAssertEqual(code, "over_owed")
            XCTAssertTrue(words.contains("100.00"), words)
            XCTAssertFalse(words.contains("{cap}"), words)
        }
        guard case .array(let rows)? = try store.read()["printLog"] else { return XCTFail("no book") }
        XCTAssertEqual(rows.first, job, "nothing written")
    }
}
