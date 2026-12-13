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

    /// lib's paymentDelta, mirrored (#3304 review): on every saved payment that adds money, paid + toPaid
    /// is what lib stored and extra is what it kept, to the grid. 211.6 yen + 50 is 261.6, never 262;
    /// 400.4 + 718.3 in full is 1118.7, never "over by 1".
    @Test("every saved payment: paid + toPaid is what lib stored, extra what it kept (paymentDelta)")
    func deltaAgreesWithTheRule() throws {
        let f = try KeptMoneyOnceVectorTests.file()
        var checked = 0
        for c in f.cases where c.result == "saved" && c.typed > c.opening {
            guard case .object(let job) = c.job else { continue }
            let paidBefore = Self.num(job["paidAmount"])
            let d = PaymentSheetPreflight.delta(typed: c.typed, opening: c.opening, paidBefore: paidBefore,
                                                cap: c.cap, digits: CurrencyDigits.minor(c.currency))
            #expect(abs(paidBefore + d.toPaid - c.after.paid) < 0.00005, "\(c.name): paid \(paidBefore + d.toPaid)")
            // What lib kept above the bill on this save is extra, to the figure (not only its sign), and
            // only where it kept something: a case with keep on that stays inside the room keeps nothing.
            var keptBefore = 0.0
            if case .object(let op)? = job["overpaid"], case .array(let rs)? = op["receipts"] {
                for case .object(let r) in rs { keptBefore += Self.num(r["amount"]) }
            }
            let keptNow = c.after.kept - keptBefore
            #expect(abs(d.extra - max(0, keptNow)) < 0.5 / pow(10.0, Double(CurrencyDigits.minor(c.currency))),
                    "\(c.name): extra \(d.extra), lib kept \(keptNow)")
            checked += 1
        }
        #expect(checked >= 8)
        let yen = PaymentSheetPreflight.delta(typed: 261.6, opening: 211.6, paidBefore: 211.6, cap: 1000, digits: 0)
        #expect(abs(yen.toPaid - 50) < 0.00005 && abs(yen.extra) < 0.00005)
        let inFull = PaymentSheetPreflight.delta(typed: 1118.7, opening: 400.4, paidBefore: 400.4, cap: 1118.7, digits: 0)
        #expect(abs(inFull.toPaid - 718.3) < 0.00005 && abs(inFull.extra) < 0.00005)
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

    struct PlanFloorFile: Decodable { let vectors: [PlanFloorCase] }
    struct Held: Decodable { let paidAmount: Double; let kept: Double }
    struct PlanFloorCase: Decodable {
        let name: String; let planRecorded: Double; let before: Held; let opening: Double; let typed: Double
        let refused: String?; let after: Held
    }

    /// #3206: lib refuses `plan_recorded` when the take-back would leave paid below the plan's floor; the
    /// sheet says so before Save, and stops nothing lib saves (test/fixtures/plan-floor-delta-vectors.json:
    /// a 1000 job, paid 1000, a portal's 300 kept, so none of it is the sheet's own).
    @Test("the plan floor before Save: every case lib refuses plan_recorded, and none it saves")
    func planFloorVectors() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "test/fixtures/plan-floor-delta-vectors.json")
        let cases = try JSONDecoder().decode(PlanFloorFile.self, from: Data(contentsOf: url)).vectors
        #expect(cases.count >= 4)
        for c in cases {
            let got = PaymentSheetPreflight.state(typed: c.typed, opening: c.opening, paidBefore: c.before.paidAmount,
                                                  cap: 1000, keptBack: c.before.kept, keptMine: 0, digits: 2, live: true,
                                                  planFloor: c.planRecorded)
            if c.refused == "plan_recorded" {
                #expect(got == .planRecorded(floor: c.planRecorded), Comment(rawValue: c.name))
            } else {
                #expect(c.refused == nil, Comment(rawValue: c.name))
                switch got {
                case .none, .lowersPaid: break
                default: Issue.record(Comment(rawValue: "\(c.name): stopped \(got)"))
                }
                // The paid the save leaves is the one lib wrote.
                let lowers: Double = { if case .lowersPaid(let a, _) = got { return a }; return 0 }()
                #expect(abs(c.before.paidAmount - lowers - c.after.paidAmount) < 0.005, Comment(rawValue: c.name))
            }
        }
    }

    @Test("the plan's floor: base plus the rows paid by a recorded payment; none without a plan")
    func planFloorOf() {
        #expect(PaymentSheetPreflight.planFloor(base: 400, rowCount: 3, recordedRows: [300, 300], digits: 2) == 1000)
        #expect(PaymentSheetPreflight.planFloor(base: 0.1, rowCount: 1, recordedRows: [0.2], digits: 2) == 0.3)
        #expect(PaymentSheetPreflight.planFloor(base: nil, rowCount: 3, recordedRows: [300], digits: 2) == nil)
        #expect(PaymentSheetPreflight.planFloor(base: 400, rowCount: 0, recordedRows: [], digits: 2) == nil)
        // A floor stops a typed figure below it before any delta reading, as lib does first.
        #expect(PaymentSheetPreflight.state(typed: 500, opening: 1000, paidBefore: 1000, cap: 1000, keptBack: 0, keptMine: 0,
                                            digits: 2, live: true, planFloor: 600) == .planRecorded(floor: 600))
    }
}
