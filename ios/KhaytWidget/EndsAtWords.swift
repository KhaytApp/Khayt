import Foundation

/// "Ends 2:04 PM" / «تنتهي ⁨2:04 م⁩», beside a printing machine's time left:
/// the Mac's finish clock (#3260), on the phone, its cards and its Lock Screen.
///
/// WHAT is said is KhaytCore's `EndsAt` (shared, `test/fixtures/ends-at-vectors.json`):
/// `now + left` once, nothing while paused or with no time left, the day as
/// today / tomorrow / a weekday / a date, and "~" for an estimate. HOW it is
/// written is this file, the phone's side of the Mac's `EndsAtText`: the clock in
/// the PHONE's 12/24-hour setting (not the language's default), in the given
/// language with Western digits, every date in the Gregorian calendar.
///
/// Compiled into the app and the widget extension alike; each passes its own
/// strings (`words`), since the two bundles are separate. The extension does not
/// link KhaytCore, so this file takes the plan's facts (when, which day, an
/// estimate or not) and the app works them out with `EndsAt.plan`
/// (`EndsAtWords+Plan.swift`), handing them to a widget as plain values.
enum EndsAtWords {
    /// `EndsAt.Day`, by the same raw values, for a widget that cannot see KhaytCore.
    enum Day: String, Codable, Sendable { case today, tomorrow, weekday, date }

    /// The day `at` falls on, seen from `now`, as KhaytCore's `EndsAt.plan`
    /// decides it, for the widget, which works it out from a Live Activity's
    /// `endsAt` (a state pushed from the cloud carries no day). Pinned to
    /// `EndsAt.plan` case by case by `EndsAtVectorTests`.
    static func day(at: Date, now: Date, zone: TimeZone = .current) -> Day {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now),
                                           to: calendar.startOfDay(for: at)).day ?? 0
        return days <= 0 ? .today : days == 1 ? .tomorrow : days <= 6 ? .weekday : .date
    }

    /// In words: "Ends 2:04 PM", "Ends tomorrow 1:10 AM", "Ends ~Fri 9:00 AM".
    /// `digits` is the numbering system: `latn` everywhere on the phone (Khayt
    /// writes Western digits). It is a parameter so the shared vectors' `arab`
    /// phrases, which the Mac and the desktop write, are held here too.
    static func say(at: Date, day: Day, approx: Bool, locale: Locale,
                    hourCycle: Locale.HourCycle = Locale.current.hourCycle,
                    zone: TimeZone = .current, digits: String = "latn",
                    words: (String) -> String) -> String {
        var parts = Locale.Components(locale: locale)
        parts.hourCycle = hourCycle
        parts.numberingSystem = Locale.NumberingSystem(digits)
        let written = Locale(components: parts)
        func format(_ style: Date.FormatStyle) -> String {
            var style = style
            style.calendar = Calendar(identifier: .gregorian)
            style.timeZone = zone
            return at.formatted(style.locale(written))
        }
        let time = format(.dateTime.hour().minute())
        var when: String
        switch day {
        case .today: when = time
        case .tomorrow: when = fill(words("ends_at.tomorrow"), time)
        case .weekday: when = format(.dateTime.weekday(.abbreviated)) + " " + time
        case .date: when = format(.dateTime.day().month(.abbreviated)) + " " + time
        }
        if approx { when = "~" + when }
        return fill(words("ends_at.when"), when)
    }

    /// The template's one `%@`, filled. Not `String(format:)`: a `%` in a
    /// translation would be read as a directive.
    private static func fill(_ template: String, _ value: String) -> String {
        template.replacingOccurrences(of: "%@", with: value)
    }
}
