import Foundation
import KhaytCore

/// The app's side of the finish clock: KhaytCore's shared `EndsAt.plan` decides
/// what is said (the widget extension cannot link KhaytCore, so it is handed
/// these facts as plain values), and `EndsAtWords.say` writes it.
extension EndsAtWords {
    /// The plan's facts for a reading: nil while paused or with no time left.
    static func plan(left: Double?, paused: Bool, estimate: Bool, now: Date = Date(),
                     zone: TimeZone = .current) -> (at: Date, day: Day, approx: Bool)? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        guard let plan = EndsAt.plan(left: left, paused: paused, estimate: estimate, now: now,
                                     calendar: calendar),
              let day = Day(rawValue: plan.day.rawValue) else { return nil }
        return (plan.at, day, plan.approx)
    }

    /// "Ends 2:04 PM" for a reading, or nil when nothing is to be said.
    static func line(left: Double?, paused: Bool, estimate: Bool, now: Date = Date(),
                     locale: Locale, hourCycle: Locale.HourCycle = Locale.current.hourCycle,
                     zone: TimeZone = .current, digits: String = "latn",
                     words: (String) -> String) -> String? {
        guard let p = plan(left: left, paused: paused, estimate: estimate, now: now, zone: zone) else { return nil }
        return say(at: p.at, day: p.day, approx: p.approx, locale: locale, hourCycle: hourCycle,
                   zone: zone, digits: digits, words: words)
    }

    /// In the app's language (Western digits) and the phone's 12/24-hour setting.
    static func line(_ live: MachineLiveStatus, estimate: Bool, now: Date = Date()) -> String? {
        line(left: live.timeRemaining.map(Double.init), paused: false, estimate: estimate, now: now,
             locale: L10n.locale, words: L10n.tr)
    }
}
