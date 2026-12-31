/// What a printer care task is called, apart from its level (`statusWord`, lib/maintenance.js).
///
/// The level only turns `overdue` at one and a half intervals, and keeps deciding order, colour
/// and counts. A shop reads "Due" as "now", so a task past its interval says Overdue. Due is for
/// a task just on it: under a tenth of an hour over, or less than a whole day over for a date.
public enum MaintenanceWord {
    public static func of(status: String, hoursRemaining: Double?, daysRemaining: Double?) -> String {
        guard status == "due" else { return status.isEmpty ? "ok" : status }
        let over = (hoursRemaining.map { $0 <= -0.1 } ?? false) || (daysRemaining.map { $0 <= -1 } ?? false)
        return over ? "overdue" : "due"
    }
}

extension KhaytEngine.MaintenanceCard.Task {
    /// The word for the badge; `status` stays the level.
    public var word: String {
        MaintenanceWord.of(status: status, hoursRemaining: hoursRemaining, daysRemaining: daysRemaining)
    }
}
