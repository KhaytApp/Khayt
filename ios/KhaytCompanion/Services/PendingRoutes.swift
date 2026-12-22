import CryptoKit
import Foundation

/// A manager's route actions sent and never answered (#2975 reads): the
/// Idempotency-Key each went with, so the same action can only go again as
/// the same request, and the Mac replays it rather than doing it twice.
///
/// - Per shop: keyed by the Mac's identity as well as the action
///   ("pay:J-1"), so another shop's J-1 never inherits this one's payment.
///   Cleared outright on unpair, a forgotten Mac and a book switch.
/// - What is kept: the key and a digest of the bytes, never the body: a
///   supplier's name and VAT number or a parcel's tracking stay in the form.
///   A payment also keeps its amount, method and what the phone saw paid
///   before, which "Check" needs to tell whether it landed. A copy of a job
///   keeps its body (at most a project name, a day and a machine): "Ask
///   again" sends exactly that, and the sheet shows it.
/// - Where: one small file with complete file protection, not UserDefaults.
enum PendingRoutes {
    struct Entry: Codable, Equatable {
        let shop: String
        let form: String
        let key: String
        let digest: String
        var amount: Double?
        var method: String?
        /// The job's paid total this phone saw when it sent the payment.
        var paidBefore: Double?
        /// When it was sent (this phone's clock), and the job's payment
        /// audit lines this phone already knew of: "Check" looks for a NEW
        /// line from this device with this amount (#2975 third read).
        var sentAt: Date?
        var auditSeen: [String]?
        /// The bytes sent, for a copy of a job only (`DuplicateAsk`).
        var body: Data?
    }

    #if DEBUG
    /// Tests point it elsewhere.
    nonisolated(unsafe) static var directoryForTesting: URL?
    #endif

    static var file: URL {
        #if DEBUG
        if let dir = directoryForTesting { return dir.appending(path: "pending-manager-routes.json") }
        #endif
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return support.appending(path: "pending-manager-routes.json")
    }

    static func digest(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    static func all() -> [Entry] {
        guard let data = try? Data(contentsOf: file),
              let entries = try? JSONDecoder().decode([Entry].self, from: data) else { return [] }
        return entries
    }

    static func entry(shop: String, form: String) -> Entry? {
        all().first { $0.shop == shop && $0.form == form }
    }

    static func hold(_ entry: Entry) {
        var entries = all().filter { !($0.shop == entry.shop && $0.form == entry.form) }
        entries.append(entry)
        write(entries)
    }

    static func clear(shop: String, form: String) {
        let entries = all()
        let kept = entries.filter { !($0.shop == shop && $0.form == form) }
        if kept.count != entries.count { write(kept) }
    }

    /// Every shop's: unpaired, the Mac forgotten, or the book replaced.
    static func clearAll() {
        try? FileManager.default.removeItem(at: file)
    }

    private static func write(_ entries: [Entry]) {
        if entries.isEmpty { clearAll(); return }
        guard let data = try? JSONEncoder().encode(entries) else { return }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: file, options: [.atomic, .completeFileProtection])
    }
}
