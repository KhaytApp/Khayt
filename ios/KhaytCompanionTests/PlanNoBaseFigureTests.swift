import XCTest
import KhaytCore
@testable import KhaytCompanion

/// The starting-point question for a plan with no `instalmentBase` (#3242): the
/// figure asked is the one `applyPlan` saves, so a paid row counts what it HOLDS
/// (`rowTaken`), not its amount.
final class PlanNoBaseFigureTests: XCTestCase {
    private func row(_ o: [String: JSONValue], at i: Int) -> PlanRow { PlanRow(.object(o), index: i) }

    func testARowCollectedShortCountsWhatItTook() {
        let rows = [row(["id": .string("A"), "amount": .number(500), "paid": .bool(true), "taken": .number(300)], at: 0),
                    row(["id": .string("B"), "amount": .number(500), "paid": .bool(false)], at: 1)]
        XCTAssertEqual(PaymentPlanSheet.noBaseFigure(paidAmount: 800, rows: rows), 500)
    }

    func testAnOddStampReadsTheAmountAndABigOneIsCapped() {
        let rows = [row(["id": .string("A"), "amount": .number(500), "paid": .bool(true), "taken": .string(" ")], at: 0),
                    row(["id": .string("B"), "amount": .number(200), "paid": .bool(true), "taken": .number(900)], at: 1)]
        XCTAssertEqual(PaymentPlanSheet.noBaseFigure(paidAmount: 1000, rows: rows), 300)
    }

    func testNeverBelowZeroAndAtAThousandth() {
        let rows = [row(["id": .string("A"), "amount": .number(1.2345), "paid": .bool(true)], at: 0)]
        XCTAssertEqual(PaymentPlanSheet.noBaseFigure(paidAmount: 1, rows: rows), 0)
        XCTAssertEqual(PaymentPlanSheet.noBaseFigure(paidAmount: 2, rows: rows), 0.766)
    }

    /// #3245: asked at applyPlan's precision, not the job's places (300.01 asked, 300.005 saved).
    func testAskedAsApplyPlanSavesIt() {
        let rows = [row(["id": .string("A"), "amount": .number(400), "paid": .bool(true)], at: 0)]
        XCTAssertEqual(PaymentPlanSheet.noBaseFigure(paidAmount: 700.005, rows: rows), 300.005)
    }
}
