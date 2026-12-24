import Foundation
import KhaytCore

/// Duplicate a job from the phone: the computer that holds the book builds the
/// copy, by the shop's own rules, and the phone only names the job
/// (~/Khayt-proposals/duplicate-job-lan.md, approved Dec 15; Figma 455:372).
///
/// The phone sends `POST /api/orders/:id/duplicate` with at most three keys
/// (project, due date, machine). It never sends a price, a part or a margin:
/// a copy is priced on the host, and the total the phone shows is the one in
/// the host's SIGNED answer. Nothing here computes money.
/// Named `DuplicateAsk`, not `DuplicateJob`: KhaytCore's `DuplicateJob` (the
/// Mac's native jobInput, proven against duplicate-job-vectors.json) builds the
/// copy when this phone holds the book itself, and an app type of the same
/// name would hide it.
enum DuplicateAsk {
    /// In the signed `can` of `/api/devices/self` when the host serves the route.
    static let capability = "duplicate-job"

    static func path(_ id: String) -> String { "/api/orders/\(KhaytAPIClient.routeSegment(id))/duplicate" }

    /// The pending-route form one copy's key is kept under (`PendingRoutes`).
    static func form(_ id: String) -> String { "dup:\(id)" }

    /// What the person may change on the copy. Nil: as the original (the
    /// project), or the host's own choice (the due date from the queue).
    struct Change: Equatable, Sendable {
        var project: String?
        var dueDate: String?
        var machineId: String?
    }

    enum Problem: Error, Equatable {
        case badProject, badDue, quoteHasNoDue

        var message: String {
            switch self {
            case .badProject: return L10n.tr("dup.bad_project")
            case .badDue: return L10n.tr("dup.bad_due")
            case .quoteHasNoDue: return L10n.tr("dup.quote_has_no_due")
            }
        }
    }

    /// How long after the first try the same request may go again. The host
    /// answers a repeat with the first copy for 48 hours (a money key,
    /// docs/LAN_API.md) and would make a SECOND one after that.
    static let askAgainFor: TimeInterval = 24 * 3600

    /// Whether a held try may be sent again: its bytes are here and it is
    /// young enough. Never one from an app that kept no time or no bytes, nor
    /// one "sent" after now (the phone's clock was moved).
    static func mayAskAgain(_ held: PendingRoutes.Entry, now: Date = Date()) -> Bool {
        guard let body = held.body, PendingRoutes.digest(body) == held.digest, let sent = held.sentAt else { return false }
        let age = now.timeIntervalSince(sent)
        return age >= 0 && age < askAgainFor
    }

    /// What a held try asked for, for the sheet. Nil: this phone does not know.
    static func asked(_ held: PendingRoutes.Entry) -> Change? {
        guard let body = held.body,
              case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body) else { return nil }
        func s(_ k: String) -> String? { if case .string(let v)? = o[k] { return v }; return nil }
        return Change(project: s("project"), dueDate: s("dueDate"), machineId: s("machineId"))
    }

    /// The request's body, checked here by the host's own rules (§2), so the
    /// sheet says what is wrong before anything travels. Only the keys set.
    static func body(_ change: Change, isQuote: Bool) throws -> [String: JSONValue] {
        var out: [String: JSONValue] = [:]
        if let raw = change.project {
            let project = cleanName(raw)
            guard !project.isEmpty, project.count <= 200 else { throw Problem.badProject }
            out["project"] = .string(project)
        }
        if let due = change.dueDate {
            guard !isQuote else { throw Problem.quoteHasNoDue }
            guard due.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil,
                  isRealDay(due) else { throw Problem.badDue }
            out["dueDate"] = .string(due)
        }
        if let machine = change.machineId, !machine.isEmpty { out["machineId"] = .string(machine) }
        return out
    }

    /// The name as the host keeps it (`lib/lan-rest.js` PROJECT_STRIP, then
    /// trim): control characters and direction marks taken out, so a name of
    /// nothing but those is refused here, as the host refuses it (vectors 28, 29).
    static func cleanName(_ raw: String) -> String {
        let strip: (Unicode.Scalar) -> Bool = { u in
            switch u.value {
            case 0x00...0x1F, 0x7F...0x9F, 0x061C, 0x200E, 0x200F, 0x202A...0x202E, 0x2066...0x2069: return true
            default: return false
            }
        }
        var kept = String.UnicodeScalarView()
        kept.append(contentsOf: raw.unicodeScalars.filter { !strip($0) })
        // JS trim(): whitespace and line ends.
        return String(kept).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// A real calendar day written `YYYY-MM-DD` (not 2026-02-30).
    static func isRealDay(_ s: String) -> Bool {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        f.isLenient = false
        guard let d = f.date(from: s) else { return false }
        return f.string(from: d) == s
    }

    /// The copy, as the host's signed 201 describes it.
    struct Made: Equatable, Sendable {
        let id: String
        let project: String?
        let status: String?
        let price: Double?
        let duplicateOf: String?
    }

    /// What one answer means (§5, "What the phone trusts").
    enum Outcome: Equatable, Sendable {
        /// Signed 201: the copy exists.
        case made(Made)
        /// Signed refusal: nothing was made. The words to show.
        case refused(String)
        /// Signed 503 `busy` (the host's book not read yet) or 409
        /// `idempotency_in_flight`: nothing decided; the same key again after
        /// this many seconds.
        case wait(Double)
        /// 422 `idempotency_key_reused`: this phone's bug. Said, key dropped.
        case keyReused
        /// Unsigned, forged, no answer, another 5xx: it may have been made.
        /// Only the same request (same key) may go again.
        case unknown
    }

    /// Reads one answer. `verified`: its reply MAC verified over this try's nonce.
    static func outcome(status: Int, body: Data, verified: Bool, retryAfter: String?) -> Outcome {
        guard verified else { return .unknown }
        let o: [String: JSONValue]
        if case .object(let obj)? = try? JSONDecoder().decode(JSONValue.self, from: body) { o = obj } else { o = [:] }
        func text(_ k: String) -> String? { if case .string(let s)? = o[k] { return s }; return nil }
        let code = text("code") ?? text("reason") ?? text("error")
        let after = min(max(Double(retryAfter ?? "") ?? 2, 1), 10)
        switch status {
        case 201, 200:
            guard case .object(let order)? = o["order"], case .string(let id)? = order["id"], !id.isEmpty else {
                return .unknown
            }
            func s(_ k: String) -> String? { if case .string(let v)? = order[k] { return v }; return nil }
            var price: Double?
            if case .number(let n)? = order["price"], order["priceToSet"] != .bool(true) { price = n }
            return .made(Made(id: id, project: s("project"), status: s("status"), price: price,
                              duplicateOf: text("duplicateOf")))
        case 503 where code == "busy":
            return .wait(after)
        case 409 where code == "idempotency_in_flight":
            return .wait(after)
        case 422 where code == "idempotency_key_reused":
            return .keyReused
        case 400 where code == "bad_idempotency_key":
            return .keyReused
        case 400..<500:
            return .refused(refusal(status: status, code: code, body: body))
        default:
            return .unknown
        }
    }

    /// A signed refusal in this app's words.
    static func refusal(status: Int, code: String?, body: Data) -> String {
        if let scope = DeviceRole.refusedScope(status: status, body: body) {
            return scope == "owner" ? L10n.tr("route.mac_update") : L10n.tr("dup.needs_role")
        }
        switch code {
        case "device-key-required": return L10n.tr("dup.needs_key")
        case "gone", "Order not found": return L10n.tr("dup.gone")
        case "voided": return L10n.tr("dup.voided")
        case "no_parts": return L10n.tr("dup.no_parts")
        case "parts_uncosted":
            struct Uncosted: Decodable { let parts: [String]? }
            let names = (try? JSONDecoder().decode(Uncosted.self, from: body))?.parts ?? []
            guard !names.isEmpty else { return L10n.tr("dup.refused") }
            return L10n.format("dup.parts_uncosted", QcFailPhone.list(names))
        case "bad_project": return Problem.badProject.message
        case "bad_due": return Problem.badDue.message
        case "quote_has_no_due": return Problem.quoteHasNoDue.message
        case "Machine not found": return L10n.tr("dup.no_machine")
        case "bad_field": return L10n.tr("dup.bad_field")
        default:
            return status == 404 ? L10n.tr("dup.no_route") : L10n.tr("dup.refused")
        }
    }
}
