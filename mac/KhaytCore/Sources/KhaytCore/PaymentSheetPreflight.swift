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
        let half = 0.5 / scale
        // lib checks the typed figure against the plan's floor before anything else.
        if let planFloor, typed < planFloor - half { return .planRecorded(floor: planFloor) }
        // lib/order-payment.js paymentDelta (#3304 review, Dec 13): the change on the owedNow grid
        // (thousandths, or 0.0001 for a three-digit currency), never the unit. Rounded to the unit, an
        // off-unit paid (400.4 yen) paid in full (718.3 owed) read "over by 1".
        let d = delta(typed: typed, opening: opening, paidBefore: paidBefore, cap: cap, digits: digits)
        let mineHeld = min(keptMine, keptBack)
        if d.extra >= half { return .over(rest: d.extra) }
        if d.delta < 0, -d.delta > d.grid(mineHeld + paidBefore) + half { return .belowKept }
        let lowers = d.delta < 0 ? d.grid(-d.delta - mineHeld) : 0
        // #3206: the floor holds against the PAID the take-back leaves, not the typed box (paid + kept).
        if let planFloor, lowers >= half, d.grid(paidBefore - lowers) < planFloor - half {
            return .planRecorded(floor: planFloor)
        }
        if lowers >= half { return .lowersPaid(amount: lowers, keptStays: d.grid(keptBack - mineHeld)) }
        return .none
    }

    /// What the box opens at: paid + kept still held, on the owedNow grid (the desktop's `opening`,
    /// #3289 review MED / #3304 review): an off-unit paid of 211.6 yen opens at 211.6, never 212. A first
    /// payment's box starts at what is owed now (`firstFigure`), with any kept money added to it.
    public static func opening(paid: Double, keptBack: Double, digits: Int) -> Double {
        let grid = pow(10.0, Double(max(3, digits + 1)))
        return ((paid + keptBack) * grid).rounded() / grid
    }

    /// How a save reads a figure: lib/order-payment.js `paymentDelta`, the same sums, held to
    /// test/fixtures/kept-money-once-vectors.json.
    /// - delta: the change from the opening on the owedNow grid. - room: what the bill still takes.
    /// - toPaid: the room exactly when the change is within half a unit of it or above it (Paid in full
    ///   settles the job), else the change to the unit. - extra: above the room, to the unit; else 0.
    public struct Delta: Equatable, Sendable {
        public let delta: Double
        public let room: Double
        public let toPaid: Double
        public let extra: Double
        let gridScale: Double
        /// A figure on the owedNow grid.
        func grid(_ v: Double) -> Double { (v * gridScale).rounded() / gridScale }
    }

    public static func delta(typed: Double, opening: Double, paidBefore: Double, cap: Double, digits: Int) -> Delta {
        let d = digits >= 0 ? digits : 2
        let unit = pow(10.0, Double(d))
        let half = 0.5 / unit
        let gridScale = pow(10.0, Double(max(3, d + 1)))
        func grid(_ v: Double) -> Double { (v * gridScale).rounded() / gridScale }
        // To the unit FROM the grid's integer, so 1.005 is 1.01 (1.005 x 100 is 100.4999... as a Double).
        func gridToUnit(_ v: Double) -> Double { (((v * gridScale).rounded()) / (gridScale / unit)).rounded() / unit }
        let delta = grid(typed - grid(opening))
        let room = max(0, grid(cap - paidBefore))
        // Within (-half, +half] of the room settles: ¥1106 for a bill of 1105.5 settles it, 1105 stays
        // short by 0.5 (lib, #3305 review). The 1e-9 is float noise.
        let gap = delta - room
        let settles = gap > -half && gap <= half + 1e-9
        let toPaid = delta < half ? 0 : (settles || delta > room ? room : gridToUnit(delta))
        let extra = delta >= half && !settles && delta > room ? gridToUnit(delta - room) : 0
        return Delta(delta: delta, room: room, toPaid: toPaid, extra: extra, gridScale: gridScale)
    }
}
