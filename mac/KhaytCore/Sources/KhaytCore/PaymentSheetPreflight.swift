import Foundation

/// What the Record payment sheet says BEFORE Save (Figma page 38, B/B3/B4/B5): the desktop's
/// `showOver` (renderer/order-flows.js), read by the SAME delta as the save (lib/order-payment.js
/// recordPayment `opening`, money fuzz r1, #3187). The sheet opens at what is HELD (paid + kept money
/// still held), and the figure is read by its change from that, never by the figure alone.
///
/// Pure, and held to test/fixtures/kept-money-once-vectors.json (`PaymentSheetPreflightTests`): every
/// case lib refuses `over_owed` is `over` here, every `below_kept` is `belowKept`, and nothing lib saves
/// is stopped here.
public enum PaymentSheetPreflight {

    public enum State: Equatable, Sendable {
        /// Nothing to say: Save as typed.
        case none
        /// More than the bill takes: `rest` is the new money above it, which the second button keeps as
        /// owed back ("Record {cap} and keep {rest} as owed back"). Save is off.
        case over(rest: Double)
        /// Lower than what can be taken back (this sheet's own kept money, then paid): the money kept that
        /// is not the sheet's own (online, above the bill) stays, so it is refused. Save is off.
        case belowKept
        /// A take-back that reaches PAID: said with its figure, and confirmed before Save. `keptStays` is
        /// the kept money that is not touched.
        case lowersPaid(amount: Double, keptStays: Double)
        /// The paid the save would leave is below what the job's payment plan recorded (lib's
        /// `plan_recorded`, #3206): refused in place, the plan's payments are corrected first. Save is off.
        case planRecorded(floor: Double)
    }

    /// A payment plan's floor (lib/order-payment.js recordPayment, #3206): the cash the job held when the
    /// plan was made (`instalmentBase`) plus every row paid by its own recorded payment (`paid`,
    /// `recorded === true`, not `covered`), at the currency's digits. Nil when the job has no plan: no
    /// base, or no rows. `recordedRows`: what each such row took (`Order.PlanRow.held`, lib rowTakenOf).
    ///
    /// The base is read as lib's `baseOf` (#3245): a finite number at or above 0, else 0, so a broken
    /// base neither lowers the floor (-50 made it 450) nor lifts it, and the rows' floor still stands.
    /// A base that is not a number at all is no plan, as lib's `typeof === 'number'` reads it.
    public static func planFloor(base: Double?, rowCount: Int, recordedRows: [Double], digits: Int) -> Double? {
        guard let base, rowCount > 0 else { return nil }
        let counted = base.isFinite && base >= 0 ? base : 0
        let scale = pow(10.0, Double(digits))
        return ((counted + recordedRows.reduce(0, +)) * scale).rounded() / scale
    }

    /// - typed: the box. - opening: what the sheet opened at (paid + kept still held).
    /// - paidBefore / cap: the rule's manualCap (`cashDue.cap`, `job.paidAmount`).
    /// - keptBack: kept money still held (overpaidIn − overpaidRefunded). - keptMine: this sheet's own
    ///   (`manual:` keys). - live: not voided or credited (a reversed job takes no payment this way).
    public static func state(typed: Double, opening: Double, paidBefore: Double, cap: Double,
                             keptBack: Double, keptMine: Double, digits: Int, live: Bool,
                             planFloor: Double? = nil) -> State {
        guard live else { return .none }
        let scale = pow(10.0, Double(digits))
        func unit(_ v: Double) -> Double { (v * scale).rounded() / scale }
        let half = 0.5 / scale
        // lib checks the typed figure against the plan's floor before anything else.
        if let planFloor, typed < planFloor - half { return .planRecorded(floor: planFloor) }
        // lib's own arithmetic (recordPayment's delta rule): the opening to the unit, then the change; the
        // new money goes to paid up to the room left to the unit, and only what is past that is above the
        // bill. `paidBefore + delta - cap` asked "keep ¥1" on a yen job owing 1,105.5 that lib records
        // whole (Fable on #3289): the delta was rounded up, the cap was not.
        let delta = unit(typed - unit(opening))
        let mineHeld = min(keptMine, keptBack)
        let rest = delta > 0 ? unit(delta - min(delta, max(0, unit(cap - paidBefore)))) : 0
        if rest >= half { return .over(rest: rest) }
        if delta < 0, -delta > unit(mineHeld + paidBefore) + half { return .belowKept }
        let lowers = delta < 0 ? unit(-delta - mineHeld) : 0
        // #3206: the floor holds against the PAID the take-back leaves, not the typed box (paid + kept).
        if let planFloor, lowers >= half, unit(paidBefore - lowers) < planFloor - half {
            return .planRecorded(floor: planFloor)
        }
        if lowers >= half { return .lowersPaid(amount: lowers, keptStays: unit(keptBack - mineHeld)) }
        return .none
    }

    /// What the box opens at: paid + kept still held, at the currency's digits (the desktop's
    /// `opening`). A first payment's box starts at what is owed now (`firstFigure`), with any kept money
    /// added to it.
    public static func opening(paid: Double, keptBack: Double, digits: Int) -> Double {
        let scale = pow(10.0, Double(digits))
        return ((paid + keptBack) * scale).rounded() / scale
    }
}
