import Foundation

/// A job's due date on the job page: how late it is. Whether what it owes is
/// overdue is its PAYMENT date's (`PastPaymentDate`), not this. The next step
/// itself is the shared rule's (`JobSteps`).
enum JobDue {
    /// Whole calendar days a due date has gone by, on the Gregorian calendar;
    /// nil when it has not (or there is none).
    static func daysLate(due: String?, today: Date = Date()) -> Int? {
        guard let raw = due, let day = DueDateParser.parse(raw) else { return nil }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = .current
        let n = cal.dateComponents([.day], from: cal.startOfDay(for: day), to: cal.startOfDay(for: today)).day ?? 0
        return n > 0 ? n : nil
    }
}
