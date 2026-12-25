import Foundation
import KhaytCore

/// A job's milestones on the phone (iPhone parity 5a, signed frames 397:2
/// A–E): "Deposit 30%", "Fabrication 40%", each asked for with its own
/// proforma. The book's `milestoneInvoices`, written by KhaytCore's
/// `Milestones` — the same shape the desktop and the Mac write, held to
/// test/fixtures/milestone-vectors.json — and sent to the Mac like any edit.
extension BookWriter {
    struct MilestoneGone: Error {}

    /// One change to a job's milestones, stamped and kept as an edit.
    /// `of`: the milestone it is about, refused when it is there no more.
    func changeMilestones(orderId: String, of milestone: String? = nil,
                          _ change: @Sendable (JSONValue) -> JSONValue) throws {
        var gone = false
        try book.updateRecord(BookEdit(.milestones, orderId), collection: "printLog", id: orderId) { job in
            if let milestone, !Milestones.read(.object(job)).contains(where: { $0.id == milestone }) { gone = true; return }
            guard case .object(let next) = change(.object(job)) else { return }
            job = next
        }
        if gone { throw MilestoneGone() }
    }
}

extension KhaytAPIClient {
    /// Owner and manager, as Credit note and Void: a phone that may write the
    /// shop's book. A floor phone never sees Milestones.
    func mayEditMilestones(_ settings: ConnectionSettings) -> Bool { mayReverseInvoices(settings) }

    /// The job's price and milestones as the book holds them now.
    func milestones(orderId: String) -> (price: Double, rows: [Milestone]) {
        guard let book, book.exists, let store = try? book.read(),
              case .array(let rows)? = store["printLog"],
              let job = rows.first(where: { if case .object(let o) = $0, o["id"] == .string(orderId) { return true }; return false }),
              case .object(let o) = job else { return (0, []) }
        return (Milestones.number(o["price"]), Milestones.read(job))
    }

    @discardableResult
    func addMilestone(orderId: String, label: String, percentage: Double, amount: Double) async -> Bool {
        let label = label.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !label.isEmpty, percentage > 0, amount > 0, percentage.isFinite, amount.isFinite else { return false }
        let made = Milestone(id: Milestones.newId(), label: label, percentage: percentage, amount: amount)
        return (try? await writeLocally { try $0.changeMilestones(orderId: orderId) { Milestones.adding(made, to: $0) } }) == true
    }

    @discardableResult
    func removeMilestone(orderId: String, milestone: String) async -> Bool {
        (try? await writeLocally { try $0.changeMilestones(orderId: orderId) { Milestones.removing(milestone, from: $0) } }) == true
    }

    /// When this part should be paid (what the payment reminder chases), or
    /// none (`day` nil). A book-calendar day, Gregorian.
    @discardableResult
    func setMilestoneDue(orderId: String, milestone: String, day: Date?) async -> Bool {
        let stamp = day.map { BookWriter.localDay($0) }
        return (try? await writeLocally {
            try $0.changeMilestones(orderId: orderId, of: milestone) { Milestones.settingDue(milestone, to: stamp, in: $0) }
        }) == true
    }

    /// A milestone's proforma. The day it was asked for is stamped FIRST, as
    /// the Mac does: a proforma shown but not recorded is a request for money
    /// the book does not know was made. A stamp that cannot be written shows
    /// nothing.
    func milestoneProforma(orderId: String, milestone: String, now: Date = Date()) async -> InvoiceBuild {
        guard let reader, holdsBookOnDisk else { return .refused(.missing) }
        let day = BookWriter.localDay(now)
        guard (try? await writeLocally({
            try $0.changeMilestones(orderId: orderId) { Milestones.stamping(milestone, on: day, in: $0) }
        })) == true else { return .refused(.failed) }
        return (try? await reader.invoice(orderId: orderId, language: L10n.contentLanguage,
                                          proforma: true, milestone: milestone)) ?? .refused(.failed)
    }
}

#if DEBUG
extension KhaytAPIClient {
    /// Frame 397:2's sample parts on a sample job, once, for screenshots.
    func seedMilestonesForScreenshots(orderId: String) async {
        guard settings.isSampleShop, milestones(orderId: orderId).rows.isEmpty else { return }
        let price = milestones(orderId: orderId).price
        guard price > 0 else { return }
        await addMilestone(orderId: orderId, label: "Deposit", percentage: 30, amount: Milestones.amount(percent: 30, of: price))
        await addMilestone(orderId: orderId, label: "Fabrication", percentage: 40, amount: Milestones.amount(percent: 40, of: price))
        await addMilestone(orderId: orderId, label: "Installation", percentage: 30, amount: Milestones.amount(percent: 30, of: price))
        let rows = milestones(orderId: orderId).rows
        guard rows.count == 3 else { return }
        _ = try? await writeLocally { try $0.changeMilestones(orderId: orderId) { Milestones.stamping(rows[0].id, on: "2026-12-01", in: $0) } }
        await setMilestoneDue(orderId: orderId, milestone: rows[1].id, day: BookDayText.date("2026-12-15"))
    }
}
#endif

/// How a book day (`YYYY-MM-DD`) is shown: Gregorian, in the app's language,
/// isolated so it keeps its order inside Arabic text.
enum BookDayText {
    static func shown(_ day: String) -> String {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return day }
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = .gmt
        guard let date = gregorian.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { return day }
        let style = Date.FormatStyle(locale: L10n.locale, calendar: gregorian, timeZone: .gmt).day().month(.abbreviated).year()
        return "\u{2068}" + date.formatted(style) + "\u{2069}"
    }

    /// The day as a date for the picker (noon, so no zone moves it a day).
    static func date(_ day: String?) -> Date? {
        guard let parts = day?.split(separator: "-").compactMap({ Int($0) }), parts.count == 3 else { return nil }
        return Calendar(identifier: .gregorian).date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12))
    }
}
