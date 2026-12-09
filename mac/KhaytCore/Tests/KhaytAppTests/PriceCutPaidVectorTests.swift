import Foundation
import Testing
@testable import KhaytCore
@testable import KhaytApp

/// `test/fixtures/price-cut-paid-vectors.json` (#3138), written from the lib by
/// `scripts/write-price-cut-paid-vectors.js`, replayed through the Mac's own
/// `engine.recordPayment` (the call `Shop+Money` makes on the Record payment
/// sheet, `refuseOverCap: true`). Each case is built exactly as the script's
/// `run(c)` builds it. Then every `paid_above_bill` refusal is said through
/// `Shop.throwIfRefused`, in English and Arabic, with no `{placeholder}` left.
@MainActor
struct PriceCutPaidVectorTests {

    struct File: Decodable { let vectors: [Vector] }
    struct Vector: Decodable {
        let name: String
        let job: [String: JSONValue]
        let tax: JSONValue?
        let currency: String
        let carry: Double
        let cutTo: Double?
        let knownBug: Int?
        let typed: Double
        let keepExcess: Bool
        let overpaidWrites: Bool
        let received: Bool
        /// "bnpl": a confirmed Tabby/Tamara payment (#3141), not a sheet save.
        let via: String?
        let refused: String?
        let excess: Double?
        let bill: Double?
        let plan: Bool
        let paidAfter: Double
        let owedBack: Double
        let unchanged: Bool
    }

    static func vectors() throws -> [Vector] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/price-cut-paid-vectors.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).vectors
    }

    /// Cases whose expectation depends on overpaid money kept on the job
    /// (`ctx.overpaidWrites` / `keepExcessAsOwedBack`), which the Mac's
    /// PAYMENT_SCRIPT does not pass: the Mac has no overpaid writes until its
    /// port (#90). With the flag off, a typed 1150 over a job paid 1000 that
    /// kept 150 as owed back is above the cap, so the Mac says `over_owed`
    /// where the lib (flag on) says `paid_above_bill`. Both are refusals; the
    /// job is unchanged either way.
    static let needsOverpaidWrites: Set<String> = [
        "owed-back money kept on the sheet (150, manual), price cut to 900 with 1000 paid, re-saved at the prefilled 1150 with a new date: refused, 100 would be dropped and the 150 stays owed back",
        "the same with the 150 kept from the portal: refused, 100 would be dropped",
        // Item 80 B (#3150): kept money on the sheet, and keep-excess, both need overpaid money.
        "item 80 B review 1: 150 already kept owed back on the sheet, price cut to 900 with 1000 paid, re-saved at the prefilled 1150, Keep: paid 900, and BOTH the 150 and the new 100 stay owed back (250). It took the 150 back",
        "item 80 B review 2: price cut to 900 with 1000 paid, 1200 typed with \"keep the rest\" (keep-excess), Keep: paid 900, 100 + 200 owed back (300), nothing dropped. It dead-ended (no_question)",
    ]

    static func num(_ v: JSONValue?) -> Double? { if case .number(let n)? = v { return n }; return nil }
    static func close(_ a: Double?, _ b: Double?) -> Bool {
        switch (a, b) {
        case (nil, nil): return true
        case let (x?, y?): return abs(x - y) < 0.0005
        default: return false
        }
    }

    /// One case, as `run(c)` builds it, through the Mac's payment path.
    static func replay(_ v: Vector, engine: KhaytEngine) async throws -> (before: JSONValue, done: PaymentRecorded) {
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
            let k = try await engine.carryAfterVoidForTests(donor: donor, job: .object(job), amount: v.carry,
                                                            settings: settings)
            #expect(k.refused == nil, Comment(rawValue: "\(v.name): the carry was refused (\(k.refused ?? ""))"))
            guard case .object(let carried) = k.job else { throw CancellationError() }
            job = carried
            book = [k.job, k.donor]
        }
        if let cut = v.cutTo {
            job["price"] = .number(cut)
            book[0] = .object(job)
        }
        let before: JSONValue = .object(job)
        let done = try await engine.recordPayment(
            order: before, amount: v.typed, method: "cash", paidAt: "2026-12-08", today: "2026-12-08",
            settings: settings, received: v.received, orders: book, refuseOverCap: !v.received)
        return (before, done)
    }

    @Test("every price-cut vector, through the Mac's recordPayment")
    func everyVector() async throws {
        let engine = try KhaytEngine()
        let all = try Self.vectors()
        // The pay-later stories (#3141, `via: "bnpl"`) are lib/bnpl-confirm.js
        // recordPaid's, not the Record payment sheet's: they are replayed by the
        // Mac's BNPL port (follow-up to #3141), not here. Counted, so a fixture
        // that loses either kind is noticed.
        let bnpl = all.filter { $0.via == "bnpl" }
        let sheet = all.filter { $0.via != "bnpl" }
        #expect(all.count >= 20, "the stories")
        #expect(sheet.count >= 19, "the sheet stories")
        if !bnpl.isEmpty { print("PriceCutPaidVectorTests: \(bnpl.count) pay-later stories skipped here; replayed by the Mac BNPL port (follow-up to #3141)") }
        var ran = 0
        for v in sheet {
            let (before, done) = try await Self.replay(v, engine: engine)
            // Skipped: see `needsOverpaidWrites`. Pinned to what the Mac does instead, so the
            // port (#90) is told when it changes.
            if Self.needsOverpaidWrites.contains(v.name) {
                #expect(done.refused == "over_owed", Comment(rawValue: "\(v.name): \(done.refused ?? "nil")"))
                #expect(done.order == before)
                continue
            }
            ran += 1
            let what = Comment(rawValue: v.name)
            #expect(done.refused == v.refused, what)
            #expect(Self.close(done.excess, v.excess), Comment(rawValue: "\(v.name): excess \(String(describing: done.excess))"))
            #expect(Self.close(done.bill, v.bill), Comment(rawValue: "\(v.name): bill \(String(describing: done.bill))"))
            #expect((done.plan ?? false) == v.plan, what)
            let paidAfter = Self.num(Shop.asObject(done.order)?["paidAmount"])
            #expect(Self.close(paidAfter, v.paidAfter), Comment(rawValue: "\(v.name): paid \(String(describing: paidAfter))"))
            #expect((done.order == before) == v.unchanged, what)
            if v.refused == "paid_above_bill" {
                #expect(done.refusedKey == (v.plan ? "pay.paid_above_bill_plan" : "pay.paid_above_bill"), what)
                #expect(done.paid != nil)
            }
        }
        #expect(ran == sheet.count - Self.needsOverpaidWrites.count)
    }

    @Test("a paid_above_bill refusal is said with its figures, in the job's digits, in English and Arabic")
    func saidInFull() async throws {
        let engine = try KhaytEngine()
        var sawKwd = false
        for lang in ["en", "ar"] {
            let words = Words()
            await words.load(lang, engine: engine)
            for v in try Self.vectors() where v.refused == "paid_above_bill" && !Self.needsOverpaidWrites.contains(v.name) {
                let (_, done) = try await Self.replay(v, engine: engine)
                let paid = try #require(done.paid), bill = try #require(done.bill), excess = try #require(done.excess)
                let digits = v.currency == "KWD" ? 3 : (v.currency == "JPY" ? 0 : 2)   // yen has no minor unit (#3150)
                do {
                    try Shop.throwIfRefused(done, words: words, settings: ["currency": .string(v.currency)])
                    Issue.record("\(v.name): a refused payment went through")
                } catch let r as Shop.MoveRefused {
                    let what = Comment(rawValue: "\(lang) \(v.name): \(r.sentence)")
                    #expect(r.code == "paid_above_bill", what)
                    #expect(!r.sentence.contains("{") && !r.sentence.contains("}"), what)
                    #expect(r.sentence != words.callIt("mac.payment_refused"), what)
                    for figure in [paid, bill, excess] {
                        #expect(r.sentence.contains(Money.text(figure, v.currency, digits: digits)), what)
                    }
                    if v.currency == "KWD" {
                        sawKwd = true
                        #expect(r.sentence.contains("0.345") && r.sentence.contains("10.000")
                                && r.sentence.contains("10.345"), what)
                    }
                }
            }
        }
        #expect(sawKwd)
    }

    @Test("Money.text writes a currency's own minor digits when asked, two otherwise")
    func moneyDigits() {
        #expect(Money.text(0.345, "KWD", digits: 3).hasPrefix("0.345"))
        #expect(Money.text(10, "KWD", digits: 3).hasPrefix("10.000"))
        #expect(Money.text(10, "USD") == Money.text(10, "USD", digits: 2))
        #expect(Money.text(-0.0004, "KWD", digits: 3).hasPrefix("0.000"))
    }
}

extension KhaytEngine {
    struct CarriedForTests: Decodable { let refused: String?; let job: JSONValue; let donor: JSONValue }

    /// lib/order-payment.js `carryAfterVoid`, as the vectors' script builds a
    /// carry. Not in Sources: the Mac's own carry has its own bridge.
    func carryAfterVoidForTests(donor: JSONValue, job: JSONValue, amount: Double,
                                settings: [String: JSONValue]) throws -> CarriedForTests {
        try runtime.call2("""
            (function () {
              var d = ARG0, j = ARG1, book = [j, d];
              var k = KhaytOrderPayment.carryAfterVoid(d, j, { id: 'carry_1', amount: ARG2, at: '2026-12-02' },
                                                       { settings: ARG3, orders: book }) || {};
              return { refused: k.refused || null, job: j, donor: d };
            })()
            """, [donor, job, .number(amount), .object(settings)], as: CarriedForTests.self)
    }
}
