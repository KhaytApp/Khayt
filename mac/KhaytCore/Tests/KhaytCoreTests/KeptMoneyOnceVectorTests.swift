import Foundation
import Testing
@testable import KhaytCore

/// Record payment's DELTA rule (money fuzz r1, #3187), on the Mac: every case in
/// test/fixtures/kept-money-once-vectors.json (scripts/write-kept-money-vectors.js) through the calls the
/// Mac's Record payment sheet makes — its cap from `cashDue` (the sheet's own crossing), and the save
/// through `recordPayment` with the opening the sheet passes (paid + kept still held), the sheet's key,
/// `overpaidWrites` and, when the case asks, `keepExcessAsOwedBack`.
@Suite struct KeptMoneyOnceVectorTests {
    struct File: Decodable { let today: String; let cases: [Case] }
    struct Case: Decodable {
        let name: String
        let currency: String
        let job: JSONValue
        let opening: Double
        let typed: Double
        let keepExcessAsOwedBack: Bool
        let cap: Double
        let result: String
        let after: After
        /// A shop that adds tax on top, at this percent (the #3304 review cases); nil for none.
        let taxOnTop: Double?
        /// The shop's settings the writer used: its currency, and tax on top when the case has it.
        var settings: [String: JSONValue] {
            var s: [String: JSONValue] = ["currency": .string(currency)]
            if let taxOnTop {
                s["tax"] = .object(["name": .string("VAT"), "mode": .string("exclusive"), "registration": .string("VAT No."),
                                    "rates": .array([.object(["id": .string("vat"), "label": .string("VAT"), "percent": .number(taxOnTop)])])])
            }
            return s
        }
    }
    struct After: Decodable { let paid: Double; let kept: Double; let refunded: Double }

    static func file() throws -> File {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/kept-money-once-vectors.json")
        return try JSONDecoder().decode(File.self, from: Data(contentsOf: url))
    }
    static func close(_ a: Double, _ b: Double) -> Bool { abs(a - b) < 0.0005 }
    /// JS `String(n)`, for the key the writer used (`manual:v:` + typed).
    static func jsNumber(_ n: Double) -> String { n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n) }

    @Test("every r1 case: the sheet's cap, then the save by its change from the opening")
    func cases() async throws {
        let f = try Self.file()
        #expect(f.cases.count >= 22, "the file lost cases")
        let engine = try KhaytEngine()
        for c in f.cases {
            let settings = c.settings
            let due = try await engine.cashDue(order: c.job, settings: settings, orders: [c.job])
            #expect(due.cap.map { Self.close($0, c.cap) } == true, "\(c.name): the sheet's cap \(due.cap ?? -1), want \(c.cap)")

            guard case .object(let o) = c.job else { Issue.record("\(c.name): no job"); continue }
            let paidAt: String = { if case .string(let s)? = o["paidAt"] { return s }; return f.today }()
            let r = try await engine.recordPayment(order: c.job, amount: c.typed, method: "cash", paidAt: paidAt,
                                                   today: f.today, settings: settings, orders: [c.job],
                                                   refuseOverCap: true, askOverCap: true, overpaidWrites: true,
                                                   keepExcessAsOwedBack: c.keepExcessAsOwedBack,
                                                   paymentKey: "manual:v:" + Self.jsNumber(c.typed),
                                                   opening: c.opening)
            let result = r.refused.map { "refused:" + $0 } ?? (r.repeat == true ? "nothing" : "saved")
            #expect(result == c.result, "\(c.name): \(result), want \(c.result)")

            let after = r.refused == nil ? r.order : c.job
            let facts = try await engine.carryFacts([after], settings: settings, clients: [])["J"]
            var paid = 0.0
            if case .object(let a) = after, case .number(let n)? = a["paidAmount"] { paid = n }
            #expect(Self.close(paid, c.after.paid), "\(c.name): paid \(paid), want \(c.after.paid)")
            #expect(Self.close(facts?.overpaidIn ?? 0, c.after.kept), "\(c.name): kept \(facts?.overpaidIn ?? 0), want \(c.after.kept)")
            #expect(Self.close(facts?.overpaidRefunded ?? 0, c.after.refunded), "\(c.name): refunded")
        }
    }

    @Test("without the opening, the same saves are read by the figure alone: the opening is what changes them")
    func openingMatters() async throws {
        let f = try Self.file()
        let engine = try KhaytEngine()
        var differs = 0
        for c in f.cases where c.result == "nothing" {
            let settings = c.settings
            let r = try await engine.recordPayment(order: c.job, amount: c.typed, method: "cash", paidAt: f.today,
                                                   today: f.today, settings: settings, orders: [c.job],
                                                   refuseOverCap: true, overpaidWrites: true,
                                                   paymentKey: "manual:v:" + Self.jsNumber(c.typed))
            if !(r.repeat == true) { differs += 1 }
        }
        // An untouched box that the figure rule would have read as a payment (or refused): the r1 bug.
        #expect(differs > 0)
    }
}
