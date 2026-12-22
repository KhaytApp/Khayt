import Foundation

/// SEND TO PRINTER FROM A PHONE (Dev Hub, Dec 20; contract #3503, docs/LAN_API.md).
///
/// The phone never holds the file and never talks to a printer: it names a
/// printer, a job and a file id the computer listed, and the computer sends its
/// own bytes over its own connection. This is what both ends agree on,
/// `lib/phone-printer-send.js` in Swift, held to
/// test/fixtures/phone-printer-send-vectors.json (the Mac does not run that file):
///
/// - `fileRows`: what the files list says, in its order;
/// - `readBody`: a send request read strictly (an unknown or loose field is refused);
/// - `startGate`: whether a print may be STARTED from a phone: only a printer that
///   is idle AND whose bed was said clear after its last print;
/// - `replyKey`: the phone's words for each answer.
///
/// In KhaytCore so the phone can ask the same questions. Pure: times are the caller's.
public enum PhonePrinterSend {

    // MARK: - Ids

    static func matches(_ s: String, _ allowed: (Unicode.Scalar) -> Bool, _ range: ClosedRange<Int>) -> Bool {
        let scalars = s.unicodeScalars
        return range.contains(scalars.count) && scalars.allSatisfy(allowed)
    }
    static func alnum(_ c: Unicode.Scalar) -> Bool {
        ("A"..."Z").contains(c) || ("a"..."z").contains(c) || ("0"..."9").contains(c)
    }
    /// A send id: made by the phone once per tap, sent again on a retry.
    public static func isSendId(_ s: String) -> Bool { matches(s, { alnum($0) || $0 == "-" }, 16...64) }
    /// A file id: the computer's own handle from the files list, never a path.
    public static func isFileId(_ s: String) -> Bool { matches(s, { alnum($0) || $0 == "_" || $0 == "-" }, 1...64) }
    /// A job id the book could hold.
    public static func isJobId(_ s: String) -> Bool {
        matches(s, { alnum($0) || $0 == "_" || $0 == "." || $0 == ":" || $0 == "-" }, 1...64)
    }

    public static let bodyKeys = ["sendId", "jobId", "file", "start"]
    public static let states = ["sending", "sent", "printing", "failed"]

    // MARK: - How long a send is remembered

    /// How long a send of the file alone is remembered.
    public static let keepFile: Double = 24 * 3600
    /// How long a send with a start is: a phone that asks again weeks later must
    /// not start the print a second time.
    public static let keepStart: Double = 30 * 24 * 3600

    /// Whether a send made at `at` is still remembered at `now` (seconds; the lib's
    /// `remembers`). With no readable time a start is remembered, a file alone is not.
    public static func remembers(start: Bool, at: Double?, now: Double) -> Bool {
        guard let at, at.isFinite else { return start }
        return now - at < (start ? keepStart : keepFile)
    }

    /// The answer when the send could not be written down (the lib's `NOT_SAVED`).
    public static let notSavedStatus = 500
    public static let notSavedReason = "send-failed"
    /// Its `why`, for a phone to say in the shop's language: the log could not be
    /// written, or its contents are damaged and it must be cleared.
    public static let whyNotSaved = "not-saved"
    public static let whyLogDamaged = "log-damaged"
    /// The list is there and cannot be read (locked, no permission).
    public static let whyLogUnreadable = "log-unreadable"
    public static let notSavedMessage = "This computer could not save its record of the send, so it sent nothing to the printer. Check that its disk is not full, then send again."

    // MARK: - The files list

    /// What kind of file a name is (`printer-upload kindOf`): bgcode, 3mf, gcode, or nil.
    public static func kindOf(_ name: String) -> String? {
        let n = name.lowercased()
        if n.hasSuffix(".bgcode") { return "bgcode" }
        if n.hasSuffix(".3mf") { return "3mf" }
        for ext in [".gcode", ".gco", ".g", ".nc"] where n.hasSuffix(ext) { return "gcode" }
        return nil
    }

    /// A file beside the job's models, as the computer found it.
    public struct File: Equatable, Sendable {
        public let id: String
        public let name: String
        public let slicedAt: String?
        public init(id: String, name: String, slicedAt: String?) {
            self.id = id; self.name = name; self.slicedAt = slicedAt
        }
    }

    /// One row of the list, judged for one printer.
    public struct Row: Equatable, Sendable {
        public let id: String
        public let name: String
        public let kind: String?
        public let slicedAt: String?
        public let sendable: Bool
        public let code: String?

        public init(id: String, name: String, kind: String?, slicedAt: String?, sendable: Bool, code: String?) {
            self.id = id; self.name = name; self.kind = kind; self.slicedAt = slicedAt
            self.sendable = sendable; self.code = code
        }

        public var json: JSONValue {
            var o: [String: JSONValue] = ["id": .string(id), "name": .string(name), "kind": kind.map(JSONValue.string) ?? .null,
                                          "slicedAt": slicedAt.map(JSONValue.string) ?? .null, "sendable": .bool(sendable)]
            if let code { o["code"] = .string(code) }
            return .object(o)
        }
    }

    /// The shared fit check (`printer-upload check`): ok, or the code why not.
    public typealias Fit = @Sendable (_ printerType: String, _ name: String) async throws -> (ok: Bool, code: String?)

    /// `Date.parse` for the times a computer writes: ISO 8601, or a plain day.
    static func parseMs(_ s: String?) -> Double? {
        guard let s else { return nil }
        return OwedAdopt.isoMs(s) ?? OwedAdopt.dateMs(.string(s))
    }

    /// JavaScript's `a < b` on strings: UTF-16 code units.
    static func jsLess(_ a: String, _ b: String) -> Bool { Array(a.utf16).lexicographicallyPrecedes(Array(b.utf16)) }

    /// The files list for one job and one printer (`fileRows`): sliced files first,
    /// newest first, then models (which a phone cannot send: it does not slice),
    /// each by name. A file whose id is not a file id, or with no name, is left out.
    public static func fileRows(_ printerType: String, _ files: [File], fit: Fit) async rethrows -> [Row] {
        var rows: [Row] = []
        for f in files where isFileId(f.id) && !f.name.isEmpty {
            let verdict = try await fit(printerType, f.name)
            let at = parseMs(f.slicedAt) != nil ? f.slicedAt : nil
            rows.append(Row(id: f.id, name: f.name, kind: kindOf(f.name), slicedAt: at, sendable: verdict.ok,
                            code: verdict.ok ? nil : (verdict.code ?? "unsupported")))
        }
        // `Date.parse(x || 0)`: a row with no time reads as V8's "0", the year 2000.
        let none: Double = 946_684_800_000
        func model(_ r: Row) -> Int { r.code == "not_sliced" ? 1 : 0 }
        func when(_ r: Row) -> Double { parseMs(r.slicedAt) ?? none }
        return rows.enumerated().sorted { x, y in
            let (a, b) = (x.element, y.element)
            if model(a) != model(b) { return model(a) < model(b) }
            if when(a) != when(b) { return when(a) > when(b) }
            if a.name != b.name { return jsLess(a.name, b.name) }
            return x.offset < y.offset
        }.map(\.element)
    }

    // MARK: - The request

    /// A send request, read.
    public struct Body: Equatable, Sendable {
        public let sendId: String
        public let jobId: String
        public let file: String
        public let start: Bool
        public init(sendId: String, jobId: String, file: String, start: Bool) {
            self.sendId = sendId; self.jobId = jobId; self.file = file; self.start = start
        }
        public var json: JSONValue {
            .object(["sendId": .string(sendId), "jobId": .string(jobId), "file": .string(file), "start": .bool(start)])
        }
    }

    public enum Read: Equatable, Sendable {
        case ok(Body)
        /// `400 bad-body`, naming the field (nil: not an object).
        case bad(field: String?)

        public var json: JSONValue {
            switch self {
            case .ok(let b):
                return .object(["ok": .bool(true), "sendId": .string(b.sendId), "jobId": .string(b.jobId),
                                "file": .string(b.file), "start": .bool(b.start)])
            case .bad(let field):
                return .object(["ok": .bool(false), "reason": .string("bad-body"), "field": field.map(JSONValue.string) ?? .null])
            }
        }
    }

    /// `readBody`: strictly. `start` is false unless the body says JSON `true`;
    /// anything that is not a boolean is refused, so no loose value starts a print.
    /// Keys are checked in the order the body has them, as JavaScript's `Object.keys`.
    public static func readBody(_ value: JSONValue?, keyOrder: [String]? = nil) -> Read {
        guard case .object(let body)? = value else { return .bad(field: nil) }
        for k in keyOrder ?? body.keys.sorted() where !bodyKeys.contains(k) { return .bad(field: k) }
        guard case .string(let sendId)? = body["sendId"], isSendId(sendId) else { return .bad(field: "sendId") }
        guard case .string(let jobId)? = body["jobId"], isJobId(jobId) else { return .bad(field: "jobId") }
        guard case .string(let file)? = body["file"], isFileId(file) else { return .bad(field: "file") }
        var start = false
        if let s = body["start"] {
            guard case .bool(let b) = s else { return .bad(field: "start") }
            start = b
        }
        return .ok(Body(sendId: sendId, jobId: jobId, file: file, start: start))
    }

    // MARK: - Whether a phone may start a print

    /// `printer-activity` WORDS for the idle class: what a printer says when it is
    /// ready for the next print.
    static let idleWords: Set<String> = ["idle", "operational", "ready", "standby"]

    /// `printer-activity word`: lower case, `_` and `-` as spaces, spaces squeezed.
    static func word(_ s: String) -> String {
        var out = ""
        var space = false
        for ch in s.lowercased() {
            if ch == "_" || ch == "-" || ch.isWhitespace {
                space = true
            } else {
                if space && !out.isEmpty { out.append(" ") }
                space = false
                out.append(ch)
            }
        }
        return out
    }

    static func string(_ v: JSONValue?) -> String? { if case .string(let s)? = v { return s }; return nil }
    static func number(_ v: JSONValue?) -> Double? { if case .number(let n)? = v, n.isFinite { return n }; return nil }

    /// When each machine last finished a job, by the book (`auto-dispatch plan`):
    /// the latest `completedAt` of a job naming it.
    public static func lastFinishedByMachine(_ orders: [JSONValue]) -> [String: Double] {
        var out: [String: Double] = [:]
        for case .object(let o) in orders {
            guard let id = string(o["machineId"]), !id.isEmpty, let done = parseMs(string(o["completedAt"])) else { continue }
            if !(out[id].map { $0 >= done } ?? false) { out[id] = done }
        }
        return out
    }

    /// When a print was last STARTED on each machine (`lastStartedByMachine`): the
    /// jobs' print runs the printer was told to start, latest per machine.
    public static func lastStartedByMachine(_ orders: [JSONValue]) -> [String: Double] {
        var out: [String: Double] = [:]
        for case .object(let o) in orders {
            guard case .array(let runs)? = o["printRuns"] else { continue }
            for case .object(let r) in runs {
                guard r["started"] == .bool(true), let id = string(r["machineId"]), !id.isEmpty,
                      let at = parseMs(string(r["at"])) else { continue }
                if !(out[id].map { $0 >= at } ?? false) { out[id] = at }
            }
        }
        return out
    }

    /// `startGate`: nil when a phone may start a print on this printer now;
    /// otherwise the `why` of a `409 start-refused`: `not-idle`, `bed-not-clear`
    /// or `bed-unknown`. The bed rule is auto-dispatch `bedState`; a printer that
    /// clears its own bed passes it. `busy`: the computer is sending to or
    /// commanding it now (`not-idle`). A print STARTED after the last clear is on
    /// the bed (`lastStartedByMachine`), finished or not. `live["lastActivityAt"]`
    /// (ms): when the printer last changed what it was doing, for any reason.
    public static func startGate(machine: [String: JSONValue], live: [String: JSONValue],
                                 lastFinishedByMachine: [String: Double],
                                 lastStartedByMachine: [String: Double] = [:], busy: Bool = false) -> String? {
        if busy { return "not-idle" }
        guard let state = string(live["state"]), !state.isEmpty, idleWords.contains(word(state)) else { return "not-idle" }
        if machine["clearsOwnBed"] == .bool(true) { return nil }
        // An idle printer is never "finished", so bedState's ended-print branch does not apply.
        guard let cleared = parseMs(string(machine["bedClearedAt"])) else { return "bed-unknown" }
        // WHATEVER THE PRINTER DID SINCE (the beta.48 review's HIGH, Dec 22): a print
        // started from the printer card, a slicer or the touchscreen is on no job, and
        // a printer that goes back to idle after it says nothing. The clear counts
        // only when it was said after the printer last changed what it was doing.
        // No known time of change is not known to be clear.
        guard case .number(let changed)? = live["lastActivityAt"], changed.isFinite, cleared > changed else {
            return "bed-not-clear"
        }
        var finished: [Double] = []
        if let t = parseMs(string(live["lastFinishedAt"])) { finished.append(t) }
        if let t = parseMs(string(machine["lastFinishedAt"])) { finished.append(t) }
        if let id = string(machine["id"]), let t = lastFinishedByMachine[id] { finished.append(t) }
        if let id = string(machine["id"]), let t = lastStartedByMachine[id] { finished.append(t) }
        if let last = finished.max(), cleared < last { return "bed-not-clear" }
        return nil
    }

    // MARK: - The phone's words

    /// `replyKey`: a Localizable.strings key for an answer.
    public static func replyKey(_ answer: JSONValue?) -> String {
        guard case .object(let a)? = answer else { return "send.why.unreadable" }
        if a["ok"] == .bool(true) {
            switch string(a["state"]) {
            case "printing": return "send.done.printing"
            case "sent": return "send.done.sent"
            case "sending": return "send.sending"
            // A send that ended badly, a refused start kept under its id
            // included: the words of its reason. A reason this table does not
            // know says neither that it started nor that it did not.
            case "failed": return refusalKey(a) ?? "send.why.start_unknown"
            default: return "send.why.unreadable"
            }
        }
        return refusalKey(a) ?? "send.why.unreadable"
    }

    /// The key for a refusal's reason and why, nil for one this table does not know.
    private static func refusalKey(_ a: [String: JSONValue]) -> String? {
        switch string(a["reason"]) {
        case "start-refused":
            switch string(a["why"]) {
            case "bed-not-clear": return "send.why.bed_not_clear"
            case "bed-unknown": return "send.why.bed_unknown"
            // Taken, then too late at the last look before the start.
            case "stale": return "send.why.stale"
            default: return "send.why.not_idle"
            }
        case "blocked": return "send.why.blocked"
        case "not_sliced": return "send.why.not_sliced"
        case "wrong_kind": return "send.why.wrong_kind"
        case "unsupported": return "send.why.unsupported"
        case "no-file": return "send.why.no_file"
        case "no-job": return "send.why.no_job"
        case "changed": return "send.why.changed"
        case "not-found": return "printer.why.not_found"
        case "not-connected", "not-watched": return "printer.why.not_connected"
        case "refused": return "printer.refused"
        case "send-failed":
            // Refused before any upload: the computer could not record the send.
            switch string(a["why"]) {
            case "not-saved": return "send.why.not_saved"
            case "log-damaged": return "send.why.log_damaged"
            case "log-unreadable": return "send.why.log_unreadable"
            default: return "send.why.failed"
            }
        case "device-key-required": return "printer.why.device"
        case "role-scope": return "printer.why.role"
        case "read-only": return "printer.why.read_only"
        case "busy": return "printer.why.busy"
        case "not-offered": return "printer.why.old_mac"
        case "unknown-send": return "send.why.unknown_send"
        case "stale": return "send.why.stale"
        default: return nil
        }
    }
}
