/// A whole number out of a figure nobody here chose.
///
/// `Int(_: Double)` ends the app on NaN, on infinity and on anything past
/// `Int.max`, and the shop's book, a printer, a server or a file can hand over
/// all three: one field from another app, an import or a hand edit, and every
/// window that draws it quits, at every start. The Mac app has had this since
/// the machine band; it is here so the rules use it too, and the phone with them.
///
/// `NoBareWholeNumberTests` reads the sources and fails on the common shapes of
/// converting a figure without it; its comment says which it does not see.
///
/// NOT FOR A BOX SOMEBODY EDITS: a capped figure there would be saved over the
/// real one. Write that one with `JSSemantics.string`. NOT FOR AN IDENTITY
/// either (a stock record's place, a tax paper's number): two of them held at
/// the limit would be one. `Int(exactly:)`, and refuse or skip.
extension Int {
    /// The biggest figure a time, a weight, a size or a count is turned into:
    /// far past anything a shop has, far inside `Int` and inside what a `Double`
    /// holds exactly. The phone's own guard stops at the same figure.
    public static let saturationLimit = 1_000_000_000_000_000

    /// `Int(value)`, without the trap: 0 when it is not finite, otherwise held to
    /// ±`saturationLimit`. The fraction is dropped, as `Int` does; round first
    /// where that is meant.
    public init(saturating value: Double) {
        guard value.isFinite else { self = 0; return }
        let limit = Double(Int.saturationLimit)
        self = Int(Swift.min(Swift.max(value, -limit), limit))
    }
}
