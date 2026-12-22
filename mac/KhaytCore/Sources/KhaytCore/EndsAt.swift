import Foundation

/// When a print ends, on the clock: "Ends 2:04 PM", "Ends tomorrow 1:10 AM", "Ends ~Fri 9:00 AM".
///
/// THE RULE (shared, `test/fixtures/ends-at-vectors.json`; the desktop and the iPhone follow it):
/// - From the same time left the card shows: `now + left`, once. No second estimate.
/// - Nothing when there is no time left (none, not a finite number, at or below 0) or the print is
///   paused: a paused print has no end on the clock, and its card already says Paused.
/// - The day, in the shop's calendar and zone: `today`, `tomorrow`, a `weekday` up to six days
///   on, else a `date`.
/// - `approx` when the time left is an estimate (counted down here between readings, or a reading
///   older than two polls): the clock is drawn with "~".
///
/// The words (the clock in the Mac's 12/24-hour choice and the shop's digits, "tomorrow", the
/// weekday or date) are the app's; this decides only what is said.
public enum EndsAt {

    public enum Day: String, Sendable, Equatable { case today, tomorrow, weekday, date }

    public struct Plan: Sendable, Equatable {
        public let at: Date
        public let day: Day
        public let approx: Bool
    }

    public static func plan(left: Double?, paused: Bool, estimate: Bool, now: Date,
                            calendar: Calendar) -> Plan? {
        guard !paused, let left, left.isFinite, left > 0 else { return nil }
        let at = now.addingTimeInterval(left)
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now),
                                           to: calendar.startOfDay(for: at)).day ?? 0
        let day: Day = days <= 0 ? .today : days == 1 ? .tomorrow : days <= 6 ? .weekday : .date
        return Plan(at: at, day: day, approx: estimate)
    }
}
