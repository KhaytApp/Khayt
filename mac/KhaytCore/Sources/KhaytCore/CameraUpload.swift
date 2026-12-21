import Foundation

/// A printer's camera for a phone away from the shop, through Khayt Cloud
/// (khayt-cloud docs/api-contract.md, "Remote camera"; #295, #296).
///
/// The phone holds a watch lease; the shop's registered uploader, one computer,
/// sends a sealed still of that machine while a lease is live; the phone reads
/// the newest. Khayt Cloud holds only the newest frame, in memory, and cannot
/// open it: it is sealed with the shop's key in the printer snapshot's envelope.
///
/// Held to `test/fixtures/camera-upload-vectors.json`, which the iPhone's reader
/// reads too (the `read` section is the phone's side of the same seal).
///
/// Pure: no I/O, no clock (the reader is handed `now`).
public enum CameraUpload {

    /// The server's 413 line on `JSON.stringify(ciphertext)`.
    public static let maxCiphertext = 65_536
    /// One frame per machine every 2 s at most (the server's 429): 0.5 fps.
    public static let minInterval: TimeInterval = 2
    /// The reader's "live" window on the sealed `at`, and how far ahead of the
    /// phone's clock a Mac's may be and still count.
    public static let liveFor: TimeInterval = 30
    public static let clockAhead: TimeInterval = 5
    /// The longest a 429 is waited out, whatever it says.
    public static let maxWait: TimeInterval = 60

    // MARK: - The frame

    /// `{machine}` in the URL: 1–80 of `A-Z a-z 0-9 . _ : ~ -` (else the server's 400).
    /// A machine whose id is outside the set is never sent.
    public static func machineIdOK(_ id: String) -> Bool {
        guard (1...80).contains(id.unicodeScalars.count) else { return false }
        return id.unicodeScalars.allSatisfy { s in
            switch s {
            case "A"..."Z", "a"..."z", "0"..."9", ".", "_", ":", "~", "-": return true
            default: return false
            }
        }
    }

    /// What the sealed JSON says it is, so no other envelope sealed with the same key
    /// (the printer snapshot) can be opened and shown as a camera frame.
    public static let kind = "cam"

    /// What is sealed: `{ v: 1, kind: "cam", machine, at, w, h, jpeg }`, the JPEG in base64.
    public static func plaintext(machine: String, at: String, width: Int, height: Int,
                                 jpegBase64: String) -> [String: JSONValue] {
        ["v": .number(1), "kind": .string(kind), "machine": .string(machine), "at": .string(at),
         "w": .number(Double(width)), "h": .number(Double(height)), "jpeg": .string(jpegBase64)]
    }

    /// The upload body, `{ ciphertext, at }`, sealed under the shop's key. Nil when the
    /// sealed frame is over the server's line: the caller tries a smaller picture.
    public static func body(_ plain: [String: JSONValue], at: String, dek: Data) throws -> Data? {
        try LivePrinters.body(plaintexts: [plain], at: at, dek: dek)
    }

    // MARK: - What the upload's reply means

    public enum Answer: Equatable, Sendable {
        /// Taken. `until`: the latest lease on the machine. `roles`: who holds one now.
        case sent(until: String?, roles: [String])
        /// Nobody watches; the frame was dropped. Stop until a `camera` event starts it.
        case notWatched
        /// Another computer is the shop's uploader (`registered`), or nobody is and this
        /// credential may not take the place.
        case notUploader(registered: Bool)
        /// Any other 403: `role` (a viewer) and the rest.
        case refused(reason: String)
        /// 401: the sign-in has ended.
        case signIn
        /// 429: wait this long (held to `maxWait`).
        case slowDown(TimeInterval)
        /// 413: the caller sends a smaller picture next time.
        case tooLarge
        /// Anything else: a deploy, a 5xx. Tried again later, never in a loop.
        case later
    }

    public static func answer(status: Int, body: JSONValue?) -> Answer {
        let o = object(body)
        switch status {
        case 200..<300:
            if o["watching"] == .bool(false) { return .notWatched }
            let roles: [String] = { if case .array(let a)? = o["roles"] { return a.compactMap(string) }; return [] }()
            return .sent(until: string(o["until"]), roles: roles)
        case 401: return .signIn
        case 403:
            let reason = string(o["reason"]) ?? ""
            if reason == "not-uploader" { return .notUploader(registered: o["registered"] == .bool(true)) }
            return .refused(reason: reason)
        case 413: return .tooLarge
        case 429:
            var wait = minInterval
            if case .number(let n)? = o["retryAfter"], n.isFinite, n >= 0 { wait = n }
            return .slowDown(min(wait, maxWait))
        default: return .later
        }
    }

    // MARK: - Who sends the shop's cameras

    public enum Holder: Equatable, Sendable {
        case nobody
        case thisComputer(since: String?)
        case another(device: String, since: String?)
    }

    /// `GET …/camera-uploader`: `{ uploader: null | { device, since, you } }`. Nil: unreadable.
    public static func holder(_ body: JSONValue?) -> Holder? {
        let o = object(body)
        guard let u = o["uploader"] else { return nil }
        if u == .null { return .nobody }
        guard case .object(let up) = u, let device = string(up["device"]) else { return nil }
        if up["you"] == .bool(true) { return .thisComputer(since: string(up["since"])) }
        return .another(device: device, since: string(up["since"]))
    }

    /// May this computer send now? The registered uploader may. A free place is taken
    /// by itself by the first OWNER's computer that sends (the server's rule), so an
    /// owner's computer sends into a free place unless the owner switched it off HERE
    /// (`declined`): otherwise switching off would undo itself at the next watch. A
    /// viewer never uploads; an unknown holder is not guessed at.
    ///
    /// DECLINED WINS EVEN OVER THE PLACE ITSELF (Fable, #3484): a frame that was already
    /// on its way when the owner switched off can land after the DELETE and take the
    /// free place back. Holding it while declined, this computer sends nothing and gives
    /// it up again (`mustGiveUp`).
    public static func maySend(holder: Holder?, role: String?, declined: Bool) -> Bool {
        guard role != "viewer", let holder else { return false }
        switch holder {
        case .thisComputer: return !declined
        case .nobody: return role == "owner" && !declined
        case .another: return false
        }
    }

    /// Holding the place though switched off here: give it up (DELETE …/camera-uploader).
    public static func mustGiveUp(holder: Holder?, role: String?, declined: Bool) -> Bool {
        guard declined, mayChange(role: role), case .thisComputer? = holder else { return false }
        return true
    }

    /// The longest lease end believed from the cloud: a lease is 75 s and is renewed
    /// every 30 s, so anything past this is a wrong clock or a wrong answer.
    public static let maxLease: TimeInterval = 120

    /// `until` as this computer will act on it: never past `now + maxLease`.
    public static func leaseEnd(_ until: String?, now: Date) -> Date? {
        guard let until, let d = date(until) else { return nil }
        return min(d, now.addingTimeInterval(maxLease))
    }

    /// The Settings switch, which says what this computer will do: the same rule.
    public static func switchOn(holder: Holder?, role: String?, declined: Bool) -> Bool {
        maySend(holder: holder, role: role, declined: declined)
    }

    /// Only the owner registers or clears the uploader (`owner-only` otherwise).
    public static func mayChange(role: String?) -> Bool { role == "owner" }

    // MARK: - /live

    /// One server-sent event.
    public struct Event: Equatable, Sendable {
        public let name: String
        public let data: String
        public init(name: String, data: String) { self.name = name; self.data = data }
    }

    /// Server-sent events, a line at a time: `event:` and `data:` gathered, sent on a
    /// blank line; a `:` line is a comment (the server's ping). Only what this app reads.
    ///
    /// What one event's `data:` lines may hold together is capped (`eventDataMax`):
    /// past it the event is dropped whole, so a stream that never sends a blank line
    /// cannot grow without end (desktop Fable review, #3531: `lib/camera-upload.js`
    /// EVENT_DATA_MAX). Counted as the desktop counts, in UTF-16 units, each line
    /// plus one for its newline.
    public struct EventLines: Sendable {
        /// The desktop's EVENT_DATA_MAX.
        public static let eventDataMax = 65_536
        private var name: String?
        private var data: [String] = []
        private var size = 0
        private var over = false
        public init() {}

        public mutating func feed(_ raw: String) -> Event? {
            let line = raw.hasSuffix("\r") ? String(raw.dropLast()) : raw
            if line.isEmpty {
                defer { name = nil; data = []; size = 0; over = false }
                guard name != nil || !data.isEmpty, !over else { return nil }
                return Event(name: name ?? "message", data: data.joined(separator: "\n"))
            }
            if line.hasPrefix(":") { return nil }
            let parts = line.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            let field = String(parts[0])
            var value = parts.count > 1 ? String(parts[1]) : ""
            if value.hasPrefix(" ") { value.removeFirst() }
            switch field {
            case "event": name = value
            case "data" where !over:
                size += value.utf16.count + 1
                if size > Self.eventDataMax { over = true; data = [] } else { data.append(value) }
            default: break
            }
            return nil
        }
    }

    /// A `camera` event: `{ machine, watching, until, role }`.
    public struct Watch: Equatable, Sendable {
        public let machine: String
        public let watching: Bool
        public let until: String?
        public let role: String?
    }

    public static func watch(_ event: Event) -> Watch? {
        guard event.name == "camera", let data = event.data.data(using: .utf8),
              let v = try? JSONDecoder().decode(JSONValue.self, from: data) else { return nil }
        let o = object(v)
        guard let machine = string(o["machine"]), machineIdOK(machine) else { return nil }
        return Watch(machine: machine, watching: o["watching"] == .bool(true),
                     until: string(o["until"]), role: string(o["role"]))
    }

    /// `GET …/camera`, read when `/live` (re)connects: every machine watched now, and
    /// until when.
    public static func watched(_ body: JSONValue?) -> [String: String] {
        guard case .array(let rows)? = object(body)["machines"] else { return [:] }
        var out: [String: String] = [:]
        for row in rows {
            let o = object(row)
            guard let m = string(o["machine"]), machineIdOK(m), let until = string(o["until"]) else { continue }
            out[m] = until
        }
        return out
    }

    // MARK: - The phone's side

    public enum Seen: String, Equatable, Sendable {
        /// Show it as the camera now.
        case live
        /// A real frame, older than the live window: shown as the last one, never as live.
        case stale
        /// Not shown: another machine's, another time's, another version, or no picture.
        case refused
    }

    /// An opened frame, judged at the reader's own clock. `urlMachine`: the machine asked
    /// for; `bodyAt`: the reply's `at`, outside the seal. `receivedAt` is never used.
    public static func read(_ plain: JSONValue, urlMachine: String, bodyAt: String, now: Date) -> Seen {
        let o = object(plain)
        guard o["v"] == .number(1), o["kind"] == .string(kind), string(o["machine"]) == urlMachine,
              let at = string(o["at"]), at == bodyAt,
              case .string(let jpeg)? = o["jpeg"], isJPEG(jpeg),
              let when = date(at) else { return .refused }
        let age = now.timeIntervalSince(when)
        return age <= liveFor && age >= -clockAhead ? .live : .stale
    }

    /// The picture is base64 of a JPEG: it decodes, and starts with the JPEG marker
    /// FF D8 FF. Anything else is never handed to an image decoder (Fable, #3499).
    public static func isJPEG(_ base64: String) -> Bool {
        guard !base64.isEmpty, let bytes = Data(base64Encoded: base64), bytes.count >= 3 else { return false }
        return bytes.prefix(3) == Data([0xFF, 0xD8, 0xFF])
    }

    // MARK: -

    /// An ISO 8601 stamp, with or without fractional seconds.
    public static func date(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }

    static func object(_ v: JSONValue?) -> [String: JSONValue] {
        if case .object(let o)? = v { return o }
        return [:]
    }

    static func string(_ v: JSONValue?) -> String? {
        if case .string(let s)? = v { return s }
        return nil
    }
}
