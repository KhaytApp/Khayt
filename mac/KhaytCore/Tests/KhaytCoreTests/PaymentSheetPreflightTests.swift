import Foundation
import Testing
@testable import KhaytCore

/// The sheet's preflight (`PaymentSheetPreflight`) agrees with the rule it warns about, case by case,
/// on test/fixtures/kept-money-once-vectors.json: what lib refuses is said (and Save is off) before Save,
/// and nothing lib would save is stopped.
struct PaymentSheetPreflightTests {
    static func num(_ v: JSONValue?) -> Double { if case .number(let n)? = v { return n }; return 0 }

    @Test("every r1 case: over_owed is over, below_kept is below the kept money, a save is never stopped")
    func agreesWithTheRule() throws {
        let f = try KeptMoneyOnceVectorTests.file()
        for c in f.cases {
            guard case .object(let job) = c.job else { continue }
            var kept = 0.0, refunded = 0.0, mine = 0.0
            if case .object(let op)? = job["overpaid"] {
                if case .array(let rs)? = op["receipts"] {
                    for case .object(let r) in rs {
                        kept += Self.num(r["amount"])
                        if case .string(let k)? = r["key"], k.hasPrefix("manual:") { mine += Self.num(r["amount"]) }
                    }
                }
                if case .array(let fs)? = op["refunds"] { for case .object(let r) in fs { refunded += Self.num(r["amount"]) } }
            }
            let digits = CurrencyDigits.minor(c.currency)
            let held = max(0, kept - refunded)
            let opening = PaymentSheetPreflight.opening(paid: Self.num(job["paidAmount"]), keptBack: held, digits: digits)
            #expect(abs(opening - c.opening) < 0.0005, "\(c.name): opens at \(opening), lib's opening \(c.opening)")
            let s = PaymentSheetPreflight.state(typed: c.typed, opening: c.opening, paidBefore: Self.num(job["paidAmount"]),
                                                cap: c.cap, keptBack: held, keptMine: mine, digits: digits, live: true)
            switch c.result {
            case "refused:over_owed":
                if case .over = s {} else { Issue.record("\(c.name): lib refuses over_owed, the sheet says \(s)") }
            case "refused:below_kept":
                #expect(s == .belowKept, "\(c.name): lib refuses below_kept, the sheet says \(s)")
            default:
                // Saved or nothing: the sheet may ask (lowers paid) but never refuses; over only with keep.
                #expect(s != .belowKept, "\(c.name): lib saves it, the sheet says below the kept money")
                if case .over = s { #expect(c.keepExcessAsOwedBack, "\(c.name): lib saves it plainly, the sheet says over") }
            }
        }
    }

    @Test("the frames' figures: B3 keeps 50, B4 lowers paid by 100, B5 is below the kept money")
    func frames() {
        // B3: 1,150 owed, nothing kept, 1,200 typed.
        #expect(PaymentSheetPreflight.state(typed: 1200, opening: 0, paidBefore: 0, cap: 1150, keptBack: 0, keptMine: 0,
                                            digits: 2, live: true) == .over(rest: 50))
        // B4: paid 1,150 and 50 kept online: opens at 1,200; 1,100 lowers paid by 100, the 50 stays.
        #expect(PaymentSheetPreflight.state(typed: 1100, opening: 1200, paidBefore: 1150, cap: 1150, keptBack: 50, keptMine: 0,
                                            digits: 2, live: true) == .lowersPaid(amount: 100, keptStays: 50))
        // B5: the same job, 40 typed: below the money kept online.
        #expect(PaymentSheetPreflight.state(typed: 40, opening: 1200, paidBefore: 1150, cap: 1150, keptBack: 50, keptMine: 0,
                                            digits: 2, live: true) == .belowKept)
        // The sheet's own 50 kept: lowering by 30 takes from it first, paid untouched, nothing to confirm.
        #expect(PaymentSheetPreflight.state(typed: 1170, opening: 1200, paidBefore: 1150, cap: 1150, keptBack: 50, keptMine: 50,
                                            digits: 2, live: true) == .none)
        // Untouched: nothing. A voided job: nothing (it takes no payment this way).
        #expect(PaymentSheetPreflight.state(typed: 1200, opening: 1200, paidBefore: 1150, cap: 1150, keptBack: 50, keptMine: 0,
                                            digits: 2, live: true) == .none)
        #expect(PaymentSheetPreflight.state(typed: 5000, opening: 0, paidBefore: 0, cap: 1150, keptBack: 0, keptMine: 0,
                                            digits: 2, live: false) == .none)
        // Half a fils is nothing in a dinar job.
        #expect(PaymentSheetPreflight.state(typed: 12.3454, opening: 0, paidBefore: 0, cap: 12.345, keptBack: 0, keptMine: 0,
                                            digits: 3, live: true) == .none)
    }
}
