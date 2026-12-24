import Foundation
import KhaytCore

/// Send to printer from the phone (iPhone frame 563:3, approved Dec 20): the
/// Mac's Send to printer sheet, asked from here. docs/LAN_API.md, "Send to
/// printer from a phone", is the contract; test/fixtures/phone-printer-send-vectors.json
/// holds both ends to it.
///
/// The phone never holds the file and never talks to the printer. It names
/// a printer, a job and a file id the Mac listed; the Mac checks it with the
/// shared rules and sends its own bytes. Two roads, as Pause/Resume/Stop:
/// the Mac's signed LAN routes on the shop's Wi-Fi, Khayt Cloud's sealed
/// relay away from it.
///
/// STARTING A PRINT TAKES TWO EXPLICIT TAPS here (the switch, off on every
/// open, then the ask), and the Mac refuses a start on either road unless the
/// printer is idle and its bed was said clear after its last print. A body
/// says `start: true` only from the ask's own button.
enum PrinterSend {
    /// On `/api/devices/self` `can`: the Mac serves all three routes and the
    /// relay verbs. Without it the action is not offered.
    static let capability = "printer-send"

    /// One finding of the shared check for a file on a printer (`sendChecks`).
    struct Finding: Decodable, Equatable, Sendable {
        var code: String
        var severity: String
    }

    /// One row of the files list (`fileRows`), in the Mac's order.
    struct FileRow: Decodable, Equatable, Identifiable, Sendable {
        var id: String
        var name: String
        var kind: String?
        var slicedAt: String?
        var sendable: Bool
        var code: String?
        var findings: [Finding]?

        /// A `block` finding: the Mac will refuse it (`422 blocked`).
        var blocked: Bool { findings?.contains { $0.severity == "block" } ?? false }
        /// The Mac's check ran for this printer and found nothing at all: a
        /// positive answer (Dev Hub, Dec 20). Nil findings is a check that
        /// did not run, which says nothing.
        var checkedClean: Bool { findings?.isEmpty == true }
        /// Warnings to show before Send ("Send anyway").
        var warnings: [Finding] { findings?.filter { $0.severity == "warn" } ?? [] }
    }

    /// The chosen printer as the files list saw it.
    struct PrinterNow: Decodable, Equatable, Sendable {
        var state: String?
        var mayStart: Bool
        var why: String?
    }

    /// `GET …/files`, or the relay's `files` answer.
    struct FilesAnswer: Decodable, Equatable, Sendable {
        var ok: Bool
        var files: [FileRow]?
        var printer: PrinterNow?
        var reason: String?
        /// Over Khayt Cloud a list too long for the cloud's 3 KB keeps its
        /// rows from the top and says how many it left out (#3529, #3533).
        /// Read as a number of any shape, so an odd value never makes the
        /// whole answer unreadable.
        var filesLeftOut: Double?

        /// How many files the Mac left out, 0 when it sent them all.
        var leftOut: Int {
            guard let n = filesLeftOut, n.isFinite, n >= 1 else { return 0 }
            return Int(min(n, 1_000_000).rounded(.down))
        }

        static func failed(_ reason: String) -> FilesAnswer { FilesAnswer(ok: false, files: nil, printer: nil, reason: reason) }
    }

    /// `POST …/send`, `GET …/sends/{id}`, or their relay answers.
    struct Answer: Decodable, Equatable, Sendable {
        var ok: Bool
        var sendId: String?
        var state: String?
        var reason: String?
        var why: String?
        var message: String?
        var kind: String?

        static func failed(_ reason: String) -> Answer { Answer(ok: false, reason: reason) }
        init(ok: Bool, sendId: String? = nil, state: String? = nil, reason: String? = nil,
             why: String? = nil, message: String? = nil, kind: String? = nil) {
            self.ok = ok; self.sendId = sendId; self.state = state; self.reason = reason
            self.why = why; self.message = message; self.kind = kind
        }

        /// Still uploading: the phone keeps asking.
        var isSending: Bool { ok && state == "sending" }
        /// The end of a send: on the printer, printing, or failed.
        var isDone: Bool { ok && (state == "sent" || state == "printing") }
        /// One computer's word about itself (busy, no such file, its record not
        /// saved, or it could not check whether another one has the send, and
        /// so sent nothing: `ok` with "failed"), which says nothing about
        /// another one sending the same file. Every other refusal is final:
        /// the bed, too late, blocked.
        var staysOpen: Bool {
            if ok { return state == "failed" && reason == "not-claimed" }
            return (reason == "busy" || reason == "no-file" || (reason == "send-failed" && why == "not-saved"))
        }
    }

    /// What the phone sends (`readBody` on the Mac). `start` is a real
    /// boolean, never left to the Mac to guess.
    struct Body: Codable, Equatable, Sendable {
        var sendId: String
        var jobId: String
        var file: String
        var start: Bool
    }

    /// A send id: made ONCE per tap and sent again unchanged on a retry, so
    /// the Mac sends (and starts) at most once (`[A-Za-z0-9-]{16,64}`).
    // MARK: What the Mac said it offers, kept for off the shop's Wi-Fi

    /// Kept per Mac identity: a phone paired to another Mac forgets it.
    private static let rememberKey = "khayt.printerSend.mac"

    /// The Mac's signed `/api/devices/self` answer: it offers sending (and
    /// its `computer`), or it does not. Only a signed answer reaches here.
    static func remember(can: Set<String>, computer: String?, identity: String,
                         defaults: UserDefaults = .standard) {
        guard !identity.isEmpty else { return }
        if can.contains(capability), let computer, !computer.isEmpty {
            defaults.set(["identity": identity, "computer": computer], forKey: rememberKey)
        } else {
            defaults.removeObject(forKey: rememberKey)
        }
    }

    /// The `computer` of the Mac that last said it sends, if that is still this phone's Mac.
    static func remembered(for identity: String, defaults: UserDefaults = .standard) -> String? {
        guard !identity.isEmpty, let kept = defaults.dictionary(forKey: rememberKey) as? [String: String],
              kept["identity"] == identity else { return nil }
        return kept["computer"]
    }

    /// How a send is doing. The Mac answers a send's state only on the road
    /// that made it (this device on the Wi-Fi, this account through Khayt
    /// Cloud): after the phone changes roads the status is 404 unknown-send,
    /// and the same send again (same id, body, printer) answers its state,
    /// never a second send (#3504).
    ///
    /// Only for `sameSendFor` after the tap. The Mac forgets a `sendId` after
    /// 24 hours, and the same send would then be a NEW one, a start included:
    /// a phone locked during an upload and opened a day later, its sheet still
    /// up, would have started the print again with nobody asking. Older than
    /// that, nothing is sent and the answer is "too-old": NOT that the Mac
    /// forgot it, since on another road it may still be uploading.
    static func state(of body: Body, askedAt: ContinuousClock.Instant, on machineId: String,
                      road: any PrinterSendRoad) async -> Answer {
        let now = await road.status(sendId: body.sendId)
        guard !now.ok, now.reason == "unknown-send" else { return now }
        guard isSameSend(body, askedAt) else { return tooLate(body) }
        return await road.send(machineId: machineId, body: body, askedAt: askedAt)
    }

    /// "Try again" after no answer: the same send while it may still go, else
    /// only a question (`status` sends nothing), so a Mac that did take it
    /// says so. With no word from the Mac, "too-old" says what is true.
    static func again(_ body: Body, askedAt: ContinuousClock.Instant, on machineId: String,
                      road: any PrinterSendRoad) async -> Answer {
        if isSameSend(body, askedAt) {
            let got = await road.send(machineId: machineId, body: body, askedAt: askedAt)
            if got.reason != tooOld { return got }
        }
        let now = await road.status(sendId: body.sendId)
        return now.ok ? now : tooLate(body)
    }

    /// The phone's own reason: too long after the tap, so nothing was sent.
    static let tooOld = "too-old"
    /// `why` "file": it was sent to wait on the printer, so whether the
    /// printer is printing says nothing about it.
    static func tooLate(_ body: Body) -> Answer {
        var a = Answer.failed(tooOld)
        if !body.start { a.why = "file" }
        return a
    }

    /// How long after the tap a send may leave through Khayt Cloud. Both
    /// computers ignore, without an answer, a command said more than two
    /// minutes ago, and they look every 15 s or so.
    static let relayFor: Duration = .seconds(90)

    /// One send over the shop's Wi-Fi, else Khayt Cloud. The time since the
    /// tap is asked right before EACH: the Wi-Fi try can wait, and a phone
    /// asleep during it would otherwise send, and start, hours later on
    /// waking (review of #3538, F1). `cloud` is given how long ago the tap
    /// was, for the command's stamp: the tap's time, never the waking's.
    static func overTheRoads(_ body: Body, askedAt: ContinuousClock.Instant,
                             clock: () -> ContinuousClock.Instant = { .now },
                             lan: () async -> Answer?, cloud: (Duration) async -> Answer) async -> Answer {
        guard isSameSend(body, askedAt, now: clock()) else { return tooLate(body) }
        if let answer = await lan() { return answer }
        let now = clock()
        let age = askedAt.duration(to: now)
        guard isSameSend(body, askedAt, now: now), age < relayFor else { return tooLate(body) }
        return await cloud(age)
    }

    /// How long after the tap a send may go again under its own id, far
    /// shorter than the Mac's 24 hours: an hour for a file, 10 minutes for a
    /// start, where asking the person again costs little (Dev Hub, #3538).
    static func sameSendFor(start: Bool) -> Duration { .seconds(start ? 600 : 3600) }

    /// By a clock that runs while the phone sleeps and that nobody can set.
    static func isSameSend(_ body: Body, _ askedAt: ContinuousClock.Instant,
                           now: ContinuousClock.Instant = .now) -> Bool {
        askedAt.duration(to: now) < sameSendFor(start: body.start)
    }

    /// The time on this phone's clock `ago` before `now`.
    static func said(_ ago: Duration, before now: Date) -> Date {
        now.addingTimeInterval(-(ago / .seconds(1)))
    }

    static func newSendId() -> String { UUID().uuidString.lowercased() }

    // MARK: - The phone's words (`replyKey`)

    /// The Localizable.strings key for an answer. The same table as
    /// `lib/phone-printer-send.js replyKey`, held to its vectors.
    static func key(_ a: Answer) -> String {
        if a.ok {
            switch a.state {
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
    private static func refusalKey(_ a: Answer) -> String? {
        switch a.reason {
        case "start-refused":
            switch a.why {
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
            switch a.why {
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
        case tooOld: return a.why == "file" ? "send.why.too_old_file" : "send.why.too_old"
        // The phone's own: nothing came back, on either road.
        case "no-answer": return "printer.why.no_answer"
        case "unreachable": return "printer.why.unreachable"
        case "no-computer": return "send.why.no_computer"
        default: return nil
        }
    }

    /// The sentence to show, the printer's name or the printer's own words
    /// filled in where the key takes them.
    /// `start`: whether the send asked for one. A file sent alone never
    /// starts, so there the doubt is only whether it arrived.
    static func sentence(_ a: Answer, printer: String, start: Bool = true) -> String {
        var k = key(a)
        if k == "send.why.start_unknown", !start { k = "send.why.file_unknown" }
        switch k {
        case "send.done.sent", "send.done.printing", "send.sending": return L10n.format(k, printer)
        case "printer.refused": return L10n.format(k, a.message ?? "")
        case "send.why.wrong_kind": return L10n.format(k, a.kind ?? "")
        case "send.why.failed":
            let m = (a.message ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            // A send cut off by the Mac quitting comes back after relaunch
            // with the code word "interrupted", not a sentence (#3504):
            // the phone's own words for it. Any other message is the Mac's
            // sentence in the shop's language.
            if m == "interrupted" { return L10n.tr("send.why.interrupted") }
            return m.isEmpty ? L10n.tr(k) : L10n.tr(k) + " " + m
        default: return L10n.tr(k)
        }
    }

    /// The bed's reason a start may not go, or nil when the bed is not what
    /// stops it: from a send refused for it (on arrival, or at the last look
    /// before the start), else from the files list.
    static func bedWhy(_ result: Answer?, _ p: PrinterNow?) -> String? {
        if let result, result.reason == "start-refused", !result.ok || result.state == "failed",
           let why = result.why, isBed(why) { return why }
        guard let p, !p.mayStart, let why = p.why, isBed(why) else { return nil }
        return why
    }

    private static func isBed(_ why: String) -> Bool { why == "bed-not-clear" || why == "bed-unknown" }

    /// The words for `bedWhy`. "Tap Bed is clear" is said only where the
    /// button is; elsewhere, that it takes someone at the printer.
    static func bedNote(_ why: String, canClear: Bool) -> String {
        switch (why, canClear) {
        case ("bed-unknown", true): return L10n.tr("send.why.bed_unknown")
        case ("bed-unknown", false): return L10n.tr("send.bed.away_unknown")
        case (_, true): return L10n.tr("send.why.bed_not_clear")
        case (_, false): return L10n.tr("send.bed.away_changed")
        }
    }

    /// The file to show after asking the computer again: the one the person
    /// had chosen while it can still go, else the one the sheet opens on.
    static func fileAfterReload(_ chosen: String?, _ rows: [FileRow]) -> String? {
        rows.first { $0.id == chosen && $0.sendable && !$0.blocked }?.id ?? openingFile(rows)
    }

    /// Why the Start switch is off before anyone taps it (`printer.why` of
    /// the files list), or nil when the Mac said a start may go.
    static func startNote(_ p: PrinterNow?) -> String? {
        guard let p, !p.mayStart else { return nil }
        switch p.why {
        case "bed-not-clear": return L10n.tr("send.why.bed_not_clear")
        case "bed-unknown": return L10n.tr("send.why.bed_unknown")
        default: return L10n.tr("send.why.not_idle")
        }
    }

    /// A file row's line under its name: when it was sliced, or why it can't go.
    static func fileNote(_ r: FileRow) -> String {
        if !r.sendable {
            switch r.code {
            case "not_sliced": return L10n.tr("send.file.model")
            case "wrong_kind": return L10n.format("send.why.wrong_kind", r.kind ?? "")
            default: return L10n.tr("send.why.unsupported")
            }
        }
        guard let at = r.slicedAt, let date = Self.date(at) else { return "" }
        return L10n.format("send.file.sliced", date.formatted(.relative(presentation: .named).locale(L10n.locale)))
    }

    /// An ISO 8601 stamp, with or without its milliseconds.
    static func date(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }

    /// The printers a job can be sent to: in the shop (not retired, not under
    /// service) with a printer connection. The Mac's `sendablePrinters`.
    static func printers(_ machines: [MachineInfo]) -> [MachineInfo] {
        machines.filter { $0.isAssignable && $0.hasPrinterApi == true }
    }

    /// The job's own printer when it is one of them, else the first: what the
    /// Mac's sheet opens on.
    static func opening(machineId: String?, among printers: [MachineInfo]) -> String? {
        if let machineId, printers.contains(where: { $0.id == machineId }) { return machineId }
        return printers.first?.id
    }

    /// The file the sheet opens on: the newest sendable one (the Mac's list is
    /// newest first), never a model or one the printer can't run.
    /// The quiet line under the list when the Mac left files out, else nil.
    static func leftOutNote(_ a: FilesAnswer?) -> String? {
        guard let a, a.ok, a.leftOut > 0 else { return nil }
        return L10n.format("send.file.left_out", String(a.leftOut))
    }

    static func openingFile(_ rows: [FileRow]) -> String? {
        rows.first { $0.sendable && !$0.blocked }?.id
    }
}

/// The road a send takes, so the sheet can be tested and photographed
/// without a Mac.
protocol PrinterSendRoad: Sendable {
    func files(machineId: String, jobId: String) async -> PrinterSend.FilesAnswer
    /// `askedAt`: when the person tapped. Too long after it, nothing is sent.
    func send(machineId: String, body: PrinterSend.Body, askedAt: ContinuousClock.Instant) async -> PrinterSend.Answer
    func status(sendId: String) async -> PrinterSend.Answer
    /// After an answer that `staysOpen`: another computer's yes to the same
    /// send, when one comes; nil when there is nothing to wait for.
    func better(sendId: String) async -> PrinterSend.Answer?
}

extension PrinterSendRoad {
    func better(sendId: String) async -> PrinterSend.Answer? { nil }
}

extension KhaytAPIClient {

    /// Whether this phone offers Send to printer: the Mac said it serves it
    /// (signed `can`), and the phone's role controls machines.
    var maySendToPrinter: Bool {
        #if DEBUG
        if Self.debugSendRoad != nil { return true }
        #endif
        return !settings.isSampleShop && settings.can("machines:control")
            && (macCan.contains(PrinterSend.capability) || PrinterSend.remembered(for: settings.macIdentityKey) != nil)
    }

    /// The paired Mac's own id (`/api/devices/self` `computer`), from its last
    /// signed answer: a relayed `send` names it, so another Mac watching the
    /// same printer stays quiet (#3504). Nil until this phone has asked its Mac.
    var macComputer: String? { PrinterSend.remembered(for: settings.macIdentityKey) }

    /// The road for this send: the Mac's LAN routes when it answers, else the
    /// cloud relay (`LivePrinterSendRoad`).
    func printerSendRoad(macInReach: Bool) -> any PrinterSendRoad {
        #if DEBUG
        if let stub = Self.debugSendRoad { return stub }
        #endif
        return LivePrinterSendRoad(api: self, macInReach: macInReach)
    }

    /// "Bed is clear" for the sheet (Figma 581:2): where the printer card
    /// offers it, on the shop's Wi-Fi for a role that controls machines. Nil
    /// elsewhere, and the sheet then says who has to look.
    func sendBedClearer(macInReach: Bool) -> (@MainActor (String) async -> PrinterReply)? {
        #if DEBUG
        if let stub = Self.debugSendRoad {
            if (stub as? SampleSendRoad)?.scene == "away" { return nil }
            return { _ in PrinterReply(ok: true) }
        }
        #endif
        guard PrinterNeedsPanel.mayClear(canControl: settings.can("machines:control"), macInReach: macInReach,
                                         sampleShop: settings.isSampleShop) else { return nil }
        return { await self.clearBed(machineId: $0) }
    }

    // MARK: LAN

    /// One signed call to the Mac. Nil when the Mac could not be reached, so
    /// the cloud is tried. An answer the Mac did not sign is never believed:
    /// it comes back as "unreadable", never as a success.
    func printerSendOverLAN(path: String, method: String, body: Data? = nil) async -> (status: Int, body: Data)? {
        guard let answer = try? await signedLanCall(path: path, method: method, body: body) else { return nil }
        // A Mac from before the routes answers 404 with no body of ours, and
        // does not sign it: "update Khayt on the Mac".
        if !answer.signed {
            let old = answer.status == 404 && (try? JSONDecoder().decode(PrinterSend.Answer.self, from: answer.body)) == nil
            return (answer.status, Data(#"{"ok":false,"reason":"\#(old ? "not-offered" : "unreadable")"}"#.utf8))
        }
        return (answer.status, answer.body)
    }

    // MARK: Cloud

    /// One sealed `cmd-printer` through Khayt Cloud, answered by the Mac's
    /// sealed `cmd-result` with the same id. Nil with no answer in time.
    ///
    /// `saidAgo`: how long ago the person asked. It goes in the SEALED `at`
    /// only, and both computers judge a command by its oldest stamp. The
    /// envelope's `at` is now: the cloud lists events by it, and one dated
    /// back could fall behind the computer's cursor and never be read.
    ///
    /// `send`: the send this command asks for, which an answer can leave open
    /// (`PrinterReplies.betterAnswer`). `patient`: such an answer waits for
    /// another computer's until the time is up.
    func printerSendOverCloud(_ fields: [String: JSONValue], machineId: String?, seconds: Double, send: String? = nil, patient: Bool = false,
                              saidAgo: Duration = .zero, now: Date = Date()) async -> Data? {
        guard let session = cloudShop else { return nil }
        let id = BookWriter.lanId("cmd", now: now)
        var payload = fields
        payload["id"] = .string(id)
        payload["at"] = .string(StoreWriter.iso(PrinterSend.said(saidAgo, before: now)))
        if let machineId { payload["machineId"] = .string(machineId) }
        struct Envelope: Encodable { let kind: String; let at: String; let ciphertext: SyncCrypto.Blob }
        guard let sealed = try? SyncCrypto.seal(payload, dek: session.dek),
              var request = try? CloudReader.request(
                CloudReader.Connection(url: session.url, shopId: session.shopId, storedToken: ""),
                token: session.token, method: "POST", tail: "/events"),
              let body = try? JSONEncoder().encode(Envelope(kind: "cmd-printer", at: StoreWriter.iso(now), ciphertext: sealed))
        else { return nil }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        if let send { PrinterReplies.shared.openSend(send, command: id) }
        let answer = Task { await PrinterReplies.shared.waitRaw(for: id, seconds: seconds, patient: patient) }
        await Task.yield()
        let status = ((try? await ShopHTTP.session.data(for: request))?.1 as? HTTPURLResponse)?.statusCode ?? 0
        if status != 200 { PrinterReplies.shared.settleRaw(id) }
        return await answer.value
    }

    #if DEBUG
    /// Tests and `-KhaytSendShot`: a road that answers without a Mac.
    nonisolated(unsafe) static var debugSendRoad: (any PrinterSendRoad)?
    /// `-KhaytSendShot`: the printers the stub offers (the sample shop has none
    /// with a connection).
    nonisolated(unsafe) static var debugSendPrinters: [MachineInfo]?
    #endif
}

/// The real road: LAN when the Mac is in reach, else the relay.
struct LivePrinterSendRoad: PrinterSendRoad {
    let api: KhaytAPIClient
    let macInReach: Bool
    /// What time it is, asked before each request a send makes.
    var clock: @Sendable () -> ContinuousClock.Instant = { .now }
    /// Asks the Mac whether it is there, 3 s at most. Tests answer for it.
    var answersSoon: (@Sendable () async -> Bool)?

    /// Whether to try the shop's Wi-Fi now, asked again for every request:
    /// `macInReach` is up to 30 s old, and just after leaving the shop a
    /// request would wait 15 s for a Mac out of reach. Without the cloud
    /// there is no other way, so nothing is asked (as `PrinterRoads.run`).
    private func tryLan() async -> Bool {
        guard macInReach else { return false }
        guard await api.cloudShop != nil else { return true }
        if let answersSoon { return await answersSoon() }
        return await api.macAnswersSoon()
    }

    private static func path(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_."))) ?? s
    }

    func files(machineId: String, jobId: String) async -> PrinterSend.FilesAnswer {
        if await tryLan(), let lan = await api.printerSendOverLAN(
            path: "/api/printer/\(Self.path(machineId))/files?job=\(Self.path(jobId))", method: "GET") {
            return (try? JSONDecoder().decode(PrinterSend.FilesAnswer.self, from: lan.body)) ?? .failed("unreadable")
        }
        guard let data = await api.printerSendOverCloud(["verb": .string("files"), "jobId": .string(jobId)],
                                                        machineId: machineId, seconds: 45) else { return .failed("no-answer") }
        return (try? JSONDecoder().decode(PrinterSend.FilesAnswer.self, from: data)) ?? .failed("unreadable")
    }

    func send(machineId: String, body: PrinterSend.Body, askedAt: ContinuousClock.Instant) async -> PrinterSend.Answer {
        // Both first, so nothing is waited for between a check of the time and
        // the request it is for: the phone can sleep while the Mac is asked.
        let computer = await api.macComputer
        let near = await tryLan()
        return await PrinterSend.overTheRoads(body, askedAt: askedAt, clock: clock, lan: {
            guard near, let encoded = try? JSONEncoder().encode(body),
                  let lan = await api.printerSendOverLAN(path: "/api/printer/\(Self.path(machineId))/send", method: "POST", body: encoded)
            else { return nil }
            return (try? JSONDecoder().decode(PrinterSend.Answer.self, from: lan.body)) ?? .failed("unreadable")
        }, cloud: { age in await relay(body, to: machineId, computer: computer, saidAgo: age) })
    }

    private func relay(_ body: PrinterSend.Body, to machineId: String, computer: String?,
                       saidAgo: Duration) async -> PrinterSend.Answer {
        // Away from the shop the relay must say which Mac it is for; without
        // that the Mac answers 400, so say why here instead.
        guard let computer else { return .failed("no-computer") }
        let fields: [String: JSONValue] = ["verb": .string("send"), "sendId": .string(body.sendId),
                                           "jobId": .string(body.jobId), "file": .string(body.file), "start": .bool(body.start),
                                           "computer": .string(computer)]
        guard let data = await api.printerSendOverCloud(fields, machineId: machineId, seconds: 45, send: body.sendId, saidAgo: saidAgo) else { return .failed("no-answer") }
        return (try? JSONDecoder().decode(PrinterSend.Answer.self, from: data)) ?? .failed("unreadable")
    }

    func better(sendId: String) async -> PrinterSend.Answer? { await PrinterReplies.shared.betterAnswer(to: sendId) }

    func status(sendId: String) async -> PrinterSend.Answer {
        if await tryLan(), let lan = await api.printerSendOverLAN(path: "/api/printer/sends/\(Self.path(sendId))", method: "GET") {
            return (try? JSONDecoder().decode(PrinterSend.Answer.self, from: lan.body)) ?? .failed("unreadable")
        }
        guard let data = await api.printerSendOverCloud(["verb": .string("send-status"), "sendId": .string(sendId)],
                                                        machineId: nil, seconds: 30, patient: true) else { return .failed("no-answer") }
        return (try? JSONDecoder().decode(PrinterSend.Answer.self, from: data)) ?? .failed("unreadable")
    }
}

#if DEBUG
/// `-KhaytSendShot idle|busy|bed|away` (with the sample shop): a road that answers
/// as a Mac would, for the screenshots of frame 563:3. `-KhaytSendStep
/// start|ask|askbed|sent|printing|refused` puts the sheet in that state.
struct SampleSendRoad: PrinterSendRoad {
    let scene: String

    static let printers: [MachineInfo] = {
        let rows = #"[{"id":"M-1","name":"X1C-01","hasPrinterApi":true},{"id":"M-2","name":"P1S-02","hasPrinterApi":true},{"id":"M-3","name":"MK4-03","hasPrinterApi":true}]"#
        return (try? JSONDecoder().decode([MachineInfo].self, from: Data(rows.utf8))) ?? []
    }()

    func files(machineId: String, jobId: String) async -> PrinterSend.FilesAnswer {
        let now = Date()
        func at(_ minutes: Double) -> String { StoreWriter.iso(now.addingTimeInterval(-minutes * 60)) }
        let files = [
            PrinterSend.FileRow(id: "f3", name: "Dragon_0.2mm_PLA.gcode.3mf", kind: "3mf", slicedAt: at(12), sendable: true,
                                code: nil, findings: []),
            PrinterSend.FileRow(id: "f1", name: "Dragon_0.16mm_PLA.gcode", kind: "gcode", slicedAt: at(60 * 26), sendable: true, code: nil, findings: nil),
            PrinterSend.FileRow(id: "f2", name: "Dragon.stl", kind: nil, slicedAt: nil, sendable: false, code: "not_sliced", findings: nil),
        ]
        let printer: PrinterSend.PrinterNow
        switch scene {
        case "busy": printer = .init(state: "RUNNING", mayStart: false, why: "not-idle")
        case "bed", "away": printer = .init(state: "IDLE", mayStart: false, why: "bed-not-clear")
        default: printer = .init(state: "IDLE", mayStart: true, why: nil)
        }
        return PrinterSend.FilesAnswer(ok: true, files: files, printer: printer, reason: nil)
    }

    func send(machineId: String, body: PrinterSend.Body, askedAt: ContinuousClock.Instant) async -> PrinterSend.Answer {
        PrinterSend.Answer(ok: true, sendId: body.sendId, state: "sending")
    }

    func status(sendId: String) async -> PrinterSend.Answer {
        PrinterSend.Answer(ok: true, sendId: sendId, state: "sent")
    }
}
#endif
