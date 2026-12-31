import Foundation
import CryptoKit
import KhaytCore

/// Telling the shop's people that something happened, through Khayt Cloud.
///
/// `POST /v1/shops/{id}/events` (khayt-cloud docs/api-contract.md, "Shop
/// events"): the cloud relays it to open `/live` streams and as a push to the
/// shop's iPhones, where the companion decrypts it and offers the next step.
/// The kind is in the clear so the cloud can route and rate it; everything
/// else is sealed with the shop's key and the cloud never reads it.
///
/// Best effort, always. A print that finished is not made to wait on a
/// notification, and a notification that could not be sent is not an error
/// anybody at the machine can do anything about — it is logged and dropped.
@MainActor
enum ShopEventPublisher {

    enum Outcome: Equatable {
        case sent
        /// 429: the shop's 60-an-hour allowance is spent. Dropped, not queued.
        case rateLimited
        /// 403: a viewer's sign-in.
        case readOnly
        /// 404: this Khayt Cloud does not take events.
        case notOffered
        /// 413: the sealed payload was over 3 KB.
        case tooLarge
        case failed(Int)
    }

    /// The only outcomes a phone in the field can read: `PrintFinished.Outcome`
    /// on the iPhone is a strict enum, and one other value fails the WHOLE
    /// alert to decode. Widen this only after a TestFlight that reads the new
    /// value is out (Dev Hub, Nov 14: `ended` waits for iPhone #2459).
    static let phoneOutcomes: Set<String> = ["finished", "failed", "cancelled"]

    /// The contract's ceiling on the serialized ciphertext.
    nonisolated static let maxCiphertextBytes = 3 * 1024

    private struct Body: Encodable {
        /// The same for every attempt at one event, so the cloud can drop a
        /// repeat: an alert is held and tried again (`Shop.flushPendingEvents`),
        /// and a post that timed out AFTER the cloud took it would otherwise
        /// reach the phones twice. Left out when nil.
        let id: String?
        let kind: String
        let at: String
        let ciphertext: SyncCrypto.Blob
    }

    /// A stable id for one event: a hash of what makes it that event, never
    /// of when it was sent. Not secret and not reversible: the cloud sees it
    /// in the clear beside `kind`, so it carries no name or file.
    static func eventId(kind: String, parts: [String]) -> String {
        let text = ([kind] + parts).joined(separator: "\u{1F}")
        return SHA256.hash(data: Data(text.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
    }

    /// The print-finished id: the machine, the job (or the file when the book
    /// names no job), and when the print ended.
    static func printFinishedId(_ ended: FinishCamera.Ended, at: String) -> String {
        eventId(kind: "print-finished", parts: [ended.machineId, ended.orderId ?? "", ended.filename, at])
    }

    /// What the iPhone decrypts for `print-finished` — payload v1, as agreed
    /// with the companion. `advancedTo` is always null: this Mac does not move
    /// a job on the finish edge, and the phone must not assume it did.
    static func printFinishedPayload(_ ended: FinishCamera.Ended, at: String,
                                     project: String?, client: String?) -> [String: JSONValue] {
        func text(_ s: String?) -> JSONValue {
            guard let s, !s.trimmingCharacters(in: .whitespaces).isEmpty else { return .null }
            return .string(s)
        }
        return [
            "v": .number(1),
            "kind": .string("print-finished"),
            "at": .string(at),
            "machineId": .string(ended.machineId),
            "machineName": .string(ended.machineName),
            "orderId": text(ended.orderId),
            "project": text(project),
            "client": text(client),
            "filename": text(ended.filename),
            "durationS": ended.durationS.map { .number($0.rounded()) } ?? .null,
            "outcome": .string(ended.outcome),
            "photo": .bool(ended.photoTaken),
            "advancedTo": .null,
        ]
    }

    /// How an event is written, and so how it is measured: as the cloud measures it
    /// (`JSON.stringify(ciphertext).length`), which leaves a "/" as it is. The default
    /// encoder writes it as two characters, and base64 has a random number of them,
    /// so one answer was under the cap when it was asked and over it when it was sent.
    nonisolated static var wire: JSONEncoder {
        let e = JSONEncoder()
        e.outputFormatting = [.withoutEscapingSlashes]
        return e
    }

    /// The payload sealed with its keys in one order: a dictionary's own order
    /// differs from run to run, and the packed size with it.
    nonisolated static func seal(_ payload: [String: JSONValue], dek: Data) throws -> SyncCrypto.Blob {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try SyncCrypto.sealBytes(try e.encode(payload), dek: dek)
    }

    /// Seal and send one event.
    static func send(_ connection: CloudReader.Connection, token: String, dek: Data,
                     kind: String, at: String, payload: [String: JSONValue], id: String? = nil,
                     fetch: (URLRequest) async throws -> (Data, URLResponse)) async throws -> Outcome {
        guard let (status, _) = try await post(connection, token: token, dek: dek, kind: kind, at: at,
                                               payload: payload, id: id, fetch: fetch) else { return .tooLarge }
        switch status {
        case 200: return .sent
        case 403: return .readOnly
        case 404: return .notOffered
        case 413: return .tooLarge
        case 429: return .rateLimited
        case let code: return .failed(code)
        }
    }

    /// Seal and post one event; what the cloud answered, or nil when it is over the cap
    /// and nothing was posted. For a caller that must read the answer: `duplicate` says
    /// the cloud already had this `id` (`RelayedSendTurn`).
    static func post(_ connection: CloudReader.Connection, token: String, dek: Data,
                     kind: String, at: String, payload: [String: JSONValue], id: String?, timeout: TimeInterval? = nil,
                     fetch: (URLRequest) async throws -> (Data, URLResponse)) async throws -> (status: Int, body: JSONValue?)? {
        let sealed = try seal(payload, dek: dek)
        guard try wire.encode(sealed).count <= maxCiphertextBytes else { return nil }
        var request = try CloudReader.request(connection, token: token, method: "POST", tail: "/events")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try wire.encode(Body(id: id, kind: kind, at: at, ciphertext: sealed))
        if let timeout { request.timeoutInterval = timeout }
        let (data, response) = try await fetch(request)
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, try? JSONDecoder().decode(JSONValue.self, from: data))
    }

    /// `at` as the contract stores it: UTC, second precision.
    static func stamp(_ date: Date) -> String {
        Date.ISO8601FormatStyle(includingFractionalSeconds: false).format(date)
    }
}
