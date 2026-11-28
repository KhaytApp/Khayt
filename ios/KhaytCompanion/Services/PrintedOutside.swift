import Foundation
import KhaytCore

/// "Printed outside Khayt" (Mac #2751, Figma page 29 frame 6): a job printed
/// from the printer's own screen, or straight from a slicer, never went
/// through Khayt, so it has no printer and no time-lapse. The printer
/// remembers the print anyway.
///
/// The phone cannot reach a printer, so the paired Mac or desktop reads the
/// printer's history for it and does the write:
///
/// - `GET /api/machines/:id/history`: the printer's ended prints;
/// - `POST /api/orders/:id/printed-outside {machineId, historyId, finish}`:
///   the server reads the history and the camera folder again, matches the
///   time-lapse itself, and does ONE write: `machineId`, plus
///   `printerTimelapse` when the job has none. `finish` runs the ordinary
///   move to Completed.
///
/// Both are a signed, enrolled phone's only, and both answers are believed
/// only when the Mac signed them. A Mac or desktop that does not serve the
/// routes yet answers 404 and is said to, in so many words.
enum PrintedOutside {

    /// One ended print in the printer's own history. No paths: the server
    /// keeps those.
    struct Print: Decodable, Identifiable, Equatable, Sendable {
        let id: String
        let filename: String?
        /// Moonraker's word for how the PRINT ended (`completed`,
        /// `cancelled`, `error`), not a job's status.
        let status: String
        let endedAt: Date?
        let durationS: Double?
        let timelapse: Lapse?

        struct Lapse: Decodable, Equatable, Sendable { let sizeBytes: Int? }

        private enum CodingKeys: String, CodingKey { case id, filename, status, endedAt, durationS, timelapse }

        init(id: String, filename: String?, status: String, endedAt: Date?, durationS: Double?, timelapse: Lapse?) {
            self.id = id; self.filename = filename; self.status = status
            self.endedAt = endedAt; self.durationS = durationS; self.timelapse = timelapse
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            // Moonraker's job ids are hex strings; a number is read as one too.
            if let s = try? c.decode(String.self, forKey: .id) { id = s }
            else { id = String(try c.decode(Int.self, forKey: .id)) }
            filename = try? c.decodeIfPresent(String.self, forKey: .filename)
            status = (try? c.decodeIfPresent(String.self, forKey: .status)) ?? ""
            durationS = try? c.decodeIfPresent(Double.self, forKey: .durationS)
            timelapse = try? c.decodeIfPresent(Lapse.self, forKey: .timelapse)
            endedAt = Self.when(c)
        }

        /// Epoch seconds (Moonraker's `end_time`), epoch milliseconds, or ISO
        /// 8601: the route's shape is new, so any of the three is read.
        private static func when(_ c: KeyedDecodingContainer<CodingKeys>) -> Date? {
            if let n = try? c.decode(Double.self, forKey: .endedAt), n > 0 {
                return Date(timeIntervalSince1970: n > 100_000_000_000 ? n / 1000 : n)
            }
            if let s = try? c.decode(String.self, forKey: .endedAt) {
                let f = ISO8601DateFormatter()
                f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                if let d = f.date(from: s) { return d }
                f.formatOptions = [.withInternetDateTime]
                return f.date(from: s)
            }
            return nil
        }

        /// Ended prints only: a running one is not offered.
        var hasEnded: Bool { ["completed", "cancelled", "error"].contains(status) }

        /// "Finished 28 Nov, 14:20 · 2 h 8 m": the Mac's words, how it ended,
        /// when, and how long it ran.
        func line(now: Date = Date()) -> String {
            let key = switch status {
            case "completed": "outside.finished"
            case "cancelled": "outside.cancelled"
            default: "outside.stopped"
            }
            let when = endedAt.map { $0.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened).locale(L10n.locale)) } ?? "—"
            let time = durationS.map { PrintedOutside.duration($0) } ?? "—"
            return L10n.format(key, PrintedOutside.isolated(when), PrintedOutside.isolated(time))
        }
    }

    /// A name, size or date set inside an Arabic sentence keeps its own order
    /// ("59 MB" never becomes «MB 59»): first-strong isolates, as the care
    /// pages and the expense sheet do.
    static func isolated(_ s: String) -> String { "\u{2068}" + s + "\u{2069}" }

    /// "2 h 8 m", in the app's own digits.
    static func duration(_ seconds: Double) -> String {
        let f = DateComponentsFormatter()
        f.allowedUnits = seconds >= 3600 ? [.hour, .minute] : [.minute]
        f.unitsStyle = .abbreviated
        var cal = Calendar(identifier: .gregorian)
        cal.locale = L10n.locale
        f.calendar = cal
        return f.string(from: max(60, seconds)) ?? "—"
    }

    /// "59 MB", and in Arabic the Mac's own unit: the same expression as the
    /// Mac's `TimelapseLine.size` (megabytes, abbreviated, no decimals, in the
    /// app's language), so the two apps write the same size the same way.
    static func size(_ bytes: Int, locale: Locale = L10n.locale) -> String {
        guard bytes > 0 else { return "—" }
        let mb = Measurement(value: Double(bytes) / 1_000_000, unit: UnitInformationStorage.megabytes)
        return mb.formatted(.measurement(width: .abbreviated, usage: .asProvided,
                                         numberFormatStyle: .number.precision(.fractionLength(0)))
                            .locale(locale))
    }

    /// What the history route answered.
    enum History: Equatable {
        case prints([Print])
        /// The Mac or desktop does not serve the route yet (404).
        case notServed
        /// The server could not read the printer, in its words.
        case unreadable(String)
        /// No answer, or one the Mac did not sign.
        case unreachable
    }

    /// What the write answered.
    enum Kept: Equatable {
        case kept
        case notServed
        /// The server refused it (a job that is a quote, a printer gone), in
        /// its words.
        case refused(String)
        case unreachable
    }

    /// Whether the sheet may be offered for a job at this stage. The server
    /// decides the rest (shipped, delivered), as it holds the job.
    static func offered(status: String) -> Bool {
        !["quote", "cancelled"].contains(status)
    }

    /// Whether "Mark the job finished" makes sense: not for a job already
    /// past printing.
    static func offersFinish(status: String) -> Bool {
        !["post", "qc", "completed"].contains(status)
    }

    /// The printers to choose from: in service and connected. The book says
    /// which protocol (only Moonraker keeps a history Khayt reads); the wire
    /// says only that a printer is connected, and the server answers for the
    /// rest.
    static func printers(_ machines: [MachineInfo]) -> [MachineInfo] {
        machines.filter { m in
            guard m.isAssignable, m.hasPrinterApi == true else { return false }
            return m.printerApiKind.map { $0 == "moonraker" } ?? true
        }
    }

    /// The server's own words from an error body, `{error}` or `{reason}`.
    static func reason(_ body: Data) -> String? {
        guard case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body) else { return nil }
        for k in ["error", "reason", "message"] { if case .string(let s)? = o[k], !s.isEmpty { return s } }
        return nil
    }

    /// The history route's answer, read.
    static func readHistory(status: Int, body: Data, signed: Bool) -> History {
        if status == 404 || status == 405 { return .notServed }
        guard signed else { return .unreachable }
        guard (200...299).contains(status) else { return .unreadable(reason(body) ?? "HTTP \(status)") }
        struct Wrapped: Decodable { let prints: [Print]? ; let history: [Print]? }
        let all: [Print]
        if let list = try? JSONDecoder().decode([Print].self, from: body) { all = list }
        else if let w = try? JSONDecoder().decode(Wrapped.self, from: body) { all = w.prints ?? w.history ?? [] }
        else { return .unreadable(reason(body) ?? "?") }
        return .prints(all.filter(\.hasEnded).sorted { ($0.endedAt ?? .distantPast) > ($1.endedAt ?? .distantPast) })
    }

    /// The write's answer, read.
    static func readKept(status: Int, body: Data, signed: Bool) -> Kept {
        if status == 405 { return .notServed }
        // A 404 with the server's generic "Not found" is a missing route; a
        // 404 naming the job or the print is the server's answer.
        if status == 404 {
            let why = reason(body)
            return (why == nil || why == "Not found") ? .notServed : .refused(why!)
        }
        guard signed else { return .unreachable }
        guard (200...299).contains(status) else { return .refused(reason(body) ?? "HTTP \(status)") }
        if case .object(let o)? = try? JSONDecoder().decode(JSONValue.self, from: body), o["ok"] == .bool(false) {
            return .refused(reason(body) ?? "?")
        }
        return .kept
    }
}

extension KhaytAPIClient {

    /// The printer's ended prints, newest first, read by the Mac or desktop.
    func printerHistory(machineId: String) async -> PrintedOutside.History {
        guard let id = machineId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(.init(charactersIn: "/?#"))),
              let answer = await signedLanAnswer(path: "/api/machines/\(id)/history", method: "GET") else { return .unreachable }
        return PrintedOutside.readHistory(status: answer.status, body: answer.body, signed: answer.signed)
    }

    /// Keep this print with the job: one write on the server, then the book
    /// is pulled so the phone shows it.
    func keepPrintedOutside(orderId: String, machineId: String, historyId: String, finish: Bool) async -> PrintedOutside.Kept {
        guard let id = try? encodeOrderIdForPath(orderId),
              let body = try? JSONSerialization.data(withJSONObject: ["machineId": machineId, "historyId": historyId, "finish": finish]),
              let answer = await signedLanAnswer(path: "/api/orders/\(id)/printed-outside", method: "POST", body: body)
        else { return .unreachable }
        let kept = PrintedOutside.readKept(status: answer.status, body: answer.body, signed: answer.signed)
        if kept == .kept, let book { _ = try? await pullBook(into: book) }
        return kept
    }
}
