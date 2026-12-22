import Foundation
import KhaytCore
import KhaytWidgetData

/// "Ends 2:04 PM" / «ينتهي 2:04 م», beside a printing machine's time left (`EndsAt`).
///
/// The clock follows THIS MAC's 12/24-hour choice, not the language's default (an English shop on
/// a 24-hour Mac reads 14:04), in the shop's language and digits. The day as `EndsAt` decides:
/// nothing for today, "tomorrow", an abbreviated weekday, or a day and month.
enum EndsAtText {

    @MainActor
    static func line(left: Double?, paused: Bool, estimate: Bool, now: Date, words: Words,
                     calendar: Calendar = .book) -> String? {
        guard let plan = EndsAt.plan(left: left, paused: paused, estimate: estimate, now: now,
                                     calendar: calendar) else { return nil }
        return say(plan, words: words, calendar: calendar)
    }

    /// "Ends 2:04 PM" for a reading as it came (a card redrawn on every poll), or nil. A card draws
    /// it on a line of its own under the time left (Dec 11 design: joined, it squeezed the row).
    @MainActor
    static func reading(_ status: KhaytEngine.PrinterStatus, now: Date = Date(), words: Words) -> String? {
        line(left: status.timeRemaining, paused: FloorRead.isPaused(status.state), estimate: false,
             now: now, words: words)
    }

    /// " · Ends 2:04 PM" after a sentence (a tooltip), or "".
    @MainActor
    static func suffix(_ status: KhaytEngine.PrinterStatus, now: Date = Date(), words: Words) -> String {
        reading(status, now: now, words: words).map { " · " + $0 } ?? ""
    }

    /// In `calendar`'s zone (the shop's, `.book`), the Gregorian calendar as every date Khayt shows.
    @MainActor
    static func say(_ plan: EndsAt.Plan, words: Words, calendar: Calendar = .book) -> String {
        var parts = Locale.Components(locale: words.locale)
        parts.hourCycle = Locale.Components(locale: Digits.mac).hourCycle ?? Digits.mac.hourCycle
        let locale = Locale(components: parts)
        // The book's calendar (Gregorian), in `calendar`'s zone: a Mac set to Umm al-Qura still
        // reads "Mon" and "18 Dec" as the book does.
        let book = Calendar(identifier: .gregorian)
        func written(_ style: Date.FormatStyle, calendar book: Calendar) -> String {
            var style = style
            style.calendar = book
            style.timeZone = calendar.timeZone
            return plan.at.formatted(style.locale(locale))
        }
        let time = written(.dateTime.hour().minute(), calendar: book)
        var when: String
        switch plan.day {
        case .today: when = time
        case .tomorrow: when = words.callIt("mac.ends_tomorrow", ["time": .string(time)])
        case .weekday: when = written(.dateTime.weekday(.abbreviated), calendar: book) + " " + time
        case .date: when = written(.dateTime.day().month(.abbreviated), calendar: book) + " " + time
        }
        if plan.approx { when = "~" + when }
        return words.callIt("mac.ends_at", ["when": .string(when)])
    }
}
