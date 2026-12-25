import Foundation
import KhaytCore

/// Portal payments waiting for a person's answer (payments design rev 3, R1;
/// Figma page 31, frames D–F): a payment that came through the customer portal
/// for the same amount the shop had already typed in, within three days
/// (`PortalPaymentQuestion`). Nothing is recorded until somebody says "Same
/// payment" or "Another payment" — not even as `matched`, which would use up
/// the payment's key so that Another could never be recorded.
///
/// A SIDECAR beside the book, `portal-questions.json`, private (0600): it
/// survives a restart, and a question is never lost or answered by the timer.
/// It holds the portal's own item for the payment, so the answer can hand the
/// shared rule exactly what the portal said, on the job as it is THEN.
enum PortalQuestions {

    static let fileName = "portal-questions.json"

    struct Entry: Codable, Equatable, Sendable, Identifiable {
        var jobId: String
        /// The job's portal token the payment came through.
        var token: String
        /// `lib/portal-owner.js paymentKey`: what the payment is recorded under.
        var key: String
        var amount: Double
        var currency: String
        /// The day it came through, and the day the job's payment was recorded.
        var day: String
        var recordedOn: String?
        /// The portal's item for this payment, as the portal listed it.
        var item: JSONValue
        var askedAt: String
        /// The job's currency when the payment came in another one, else nil.
        var jobCurrency: String? = nil
        /// What the job had paid when "Same" found it CHANGED since the
        /// question was asked (#92): the question is asked again with this
        /// live figure, and "Same: it's already in the {paid}" notes it
        /// (`PortalPaymentQuestion.noteSame`). Nil while the job still matches.
        var paidNow: Double? = nil
        /// The currency `paidNow` is in: the job's, else its customer's, else
        /// the shop's (`KhaytOrderMoney.orderCurrency`), so a dinar customer's
        /// job is never said in riyals (#3099 review).
        var paidNowCurrency: String? = nil
        var id: String { jobId + "|" + key }
    }

    /// The portal's item with the payment alone: without the customer's answer and what they typed with it.
    /// All a question reads of it is the payment (`paymentKey`, `recordPortalDeposit`).
    static func paymentOnly(_ item: JSONValue) -> JSONValue {
        guard case .object(let o) = item else { return item }
        return .object(o.filter { ["kind", "payment", "token"].contains($0.key) })
    }

    struct File: Codable, Equatable, Sendable {
        var entries: [Entry] = []
    }

    static func url(beside storeURL: URL) -> URL {
        storeURL.deletingLastPathComponent().appending(path: fileName)
    }

    static func load(beside storeURL: URL) -> File {
        guard let data = try? Data(contentsOf: url(beside: storeURL)),
              let file = try? JSONDecoder().decode(File.self, from: data) else { return File() }
        return file
    }

    static func save(_ file: File, beside storeURL: URL) throws {
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        // A customer's payment and job: this user's only.
        try PrivateFile.write(try enc.encode(file), to: url(beside: storeURL))
    }

    /// The question held once: the same job and payment key is the same question.
    static func holding(_ file: File, _ entry: Entry) -> File {
        guard !file.entries.contains(where: { $0.id == entry.id }) else { return file }
        var next = file
        next.entries.append(entry)
        return next
    }

    /// The file with `entry` in place of the one with its id (asked again with
    /// live figures). Unchanged when it is not there.
    static func replacing(_ file: File, _ entry: Entry) -> File {
        var next = file
        guard let at = next.entries.firstIndex(where: { $0.id == entry.id }) else { return file }
        next.entries[at] = entry
        return next
    }

    static func removing(_ file: File, id: String) -> File {
        var next = file
        next.entries.removeAll { $0.id == id }
        return next
    }

    /// The portal's item for `token` in what the portal listed.
    static func item(in items: JSONValue, token: String) -> JSONValue? {
        guard case .array(let list) = items else { return nil }
        return list.first { if case .object(let o) = $0, case .string(let t)? = o["token"] { return t == token }; return false }
    }

    /// The payment provider a portal payment's reference names (`moyasar:pay_1` → Moyasar), or nil.
    static func provider(of item: JSONValue) -> String? {
        guard case .object(let o) = item, case .object(let p)? = o["payment"], case .string(let ref)? = p["ref"],
              let colon = ref.firstIndex(of: ":") else { return nil }
        let name = String(ref[..<colon])
        guard !name.isEmpty, name.allSatisfy({ $0.isLetter }) else { return nil }
        return name.prefix(1).uppercased() + name.dropFirst()
    }
}
