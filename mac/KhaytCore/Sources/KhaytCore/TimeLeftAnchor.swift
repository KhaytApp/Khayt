import Foundation

/// Time left counted down from the last whole-percent step, not climbing between steps.
///
/// The Swift side of `lib/printer-poll-cache.js anchorTimeLeft`, held to the same
/// `test/fixtures/time-left-anchor-vectors.json`, so the Mac's printer card and the
/// desktop's say the same thing about the same print.
///
/// A slicer's `M73 P` moves Moonraker's progress in whole percents, and the time-left
/// figure past 25% is `elapsed / f × (1 − f)`: with `f` held while the clock runs it
/// CLIMBS until the next step drops it again (on a 12h45m job, for ~7.6 minutes at a
/// time). Anchored at the step, the Dec 13 jobs' mean error against when they really
/// ended went from 5.2 to 1.2 minutes on the long one; see the lib for all three.
///
/// Only for `progressSource == "m73"`: bytes move every poll, and the other protocols
/// report the printer's own countdown, which an anchor would freeze. A new anchor,
/// with the figure as read, whenever the percent or the file changes, the machine is
/// not printing (so a pause is never counted as printing), or the clock went back.
public enum TimeLeftAnchor {

    public struct Anchor: Equatable, Sendable {
        public let filename: String
        public let progress: Double
        public let left: Double
        public let at: Date

        public init(filename: String, progress: Double, left: Double, at: Date) {
            self.filename = filename; self.progress = progress; self.left = left; self.at = at
        }
    }

    /// printer-poll-cache's `PRINTING`: `^(printing|busy|running|working)`, any case.
    public static func isPrinting(_ state: String) -> Bool {
        let s = state.lowercased()
        return ["printing", "busy", "running", "working"].contains { s.hasPrefix($0) }
    }

    /// What the card says now, and the anchor to keep for the next poll.
    public static func apply(_ previous: Anchor?, state: String, progressSource: String?, filename: String,
                             progress: Double, timeRemaining: Double?, now: Date)
        -> (timeRemaining: Double?, anchor: Anchor?) {
        guard isPrinting(state), progressSource == "m73", let left = timeRemaining, left.isFinite else {
            return (timeRemaining, nil)
        }
        if let a = previous, a.filename == filename, a.progress == progress, a.left.isFinite, now >= a.at {
            // JavaScript's Math.round: floor(x + 0.5).
            let ticked = (a.left - now.timeIntervalSince(a.at) + 0.5).rounded(.down)
            return (max(0, ticked), a)
        }
        return (left, Anchor(filename: filename, progress: progress, left: left, at: now))
    }
}
